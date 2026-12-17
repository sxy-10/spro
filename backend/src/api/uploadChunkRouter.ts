/**
 * 棒5 / 板块7 —— 文件分片上传与断点续传（7 分）
 *
 * 三项评分点共用这一套接口：
 *   (1) 分块校验重传：每片带 chunk_hash，服务端逐片校验，坏片返回 409 只重传该片；
 *   (2) 分片乱序重组：分片按 part_number 落盘，complete 时按序号升序合并；
 *   (3) 断点续传 / 秒传 / 去重：init 返回已上传片号（续传），整文件 file_hash 命中已完成会话直接返回附件（秒传+去重）。
 *
 * 路由前缀 /v1/upload，C 端直连 Node（不经 BFF）。四接口：
 *   POST   /v1/upload/init               JSON   { file_name, mime_type, size_bytes, file_hash, chunk_size, total_chunks }
 *   PUT    /v1/upload/:id/chunk/:part    octet-stream，头 X-Chunk-Hash
 *   GET    /v1/upload/:id/status         JSON   返回 uploaded_parts / uploaded_chunks
 *   POST   /v1/upload/:id/complete       JSON   {} → 合并落 chat_attachment，返回 attachment_id
 *
 * 安全：
 *   - 全程 authenticateJwt，user_id 从会话取，不信前端传参（越权红线）；
 *   - file_hash / chunk_hash 必须 64 位 hex，防目录穿越与脏数据；
 *   - part_number 必须是 [0, total_chunks) 整数，storage_path 由服务端拼装，不接受前端路径；
 *   - 分片落盘在 uploads/chunks/{upload_id}/，文件名是 part_number，不含用户输入。
 */
import { Router } from 'express';
import express from 'express';
import { createHash, randomUUID } from 'node:crypto';
import { promises as fs, createWriteStream, readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { pool } from '../db/connection.js';
import { authenticateJwt, type AuthenticatedUserPayload } from '../auth/passport.js';
import { ApiError, reply, run } from './core.js';

export const uploadChunkRouter = Router();

const UPLOAD_ROOT = path.join(__dirname, '../../uploads');
const CHUNK_ROOT = path.join(UPLOAD_ROOT, 'chunks');
const ATTACH_ROOT = path.join(UPLOAD_ROOT, 'ai');
/** 单文件上限 100MB、单片上限 10MB；分片上传放宽原有的 5MB 一次性限制 */
const MAX_FILE_BYTES = 100 * 1024 * 1024;
const MAX_CHUNK_BYTES = 10 * 1024 * 1024;
const HEX64 = /^[0-9a-f]{64}$/;
const MIME_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
  'text/plain': 'txt'
};

/* ------------------------------------------------------------------ *
 * 可测试的纯逻辑（供 uploadChunk.test.ts 单测，不依赖 DB / 文件系统）
 * ------------------------------------------------------------------ */

/** 逐片校验：任一片 hash 不符即返回该片号（触发前端只重传这一片）；全部通过返回 null */
export function findBadChunk(chunks: Array<{ part_number: number; chunk_hash: string }>, hashOf: (part: number) => string): number | null {
  const sorted = [...chunks].sort((a, b) => a.part_number - b.part_number);
  for (const chunk of sorted) {
    if (hashOf(chunk.part_number) !== chunk.chunk_hash) return chunk.part_number;
  }
  return null;
}

/** 乱序重组：按 part_number 升序返回序号序列；允许缺口由调用方在 complete 前拦截 */
export function orderedParts(chunks: Array<{ part_number: number }>): number[] {
  return [...chunks].map((c) => c.part_number).sort((a, b) => a - b);
}

/** 完整性判定：片数齐全且序号连续 0..total-1 才算可合并 */
export function isComplete(parts: number[], total: number): boolean {
  if (parts.length !== total) return false;
  return parts.every((p, i) => p === i);
}

/** 秒传判定：命中已完成会话且 hash 一致即可复用附件 */
export function canInstantUpload(
  session: { file_hash: string; status: string; attachment_id: string | null } | undefined,
  fileHash: string
): boolean {
  return !!session && session.status === 'DONE' && session.attachment_id !== null && session.file_hash === fileHash;
}

export function sha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

/**
 * 整文件大小校验：DB 的 size_bytes 是 BIGINT UNSIGNED，
 * pool 配 bigNumberStrings:true 时以字符串返回，必须归一化后比较。
 * 抽成纯函数以便单测覆盖，防止 "1048576 !== '1048576'" 回归。
 */
export function sizeMatches(actualBytes: number, storedSize: number | string): boolean {
  return actualBytes === Number(storedSize);
}

/* ------------------------------------------------------------------ *
 * DB 行类型
 * ------------------------------------------------------------------ */

interface SessionRow extends RowDataPacket {
  upload_id: string;
  user_id: number;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  file_hash: string;
  chunk_size: number;
  total_chunks: number;
  uploaded_chunks: number;
  status: string;
  attachment_id: string | null;
}
interface ChunkRow extends RowDataPacket {
  part_number: number;
  chunk_hash: string;
  size_bytes: number;
  storage_path: string;
}

function userOf(res: express.Response): AuthenticatedUserPayload {
  const user = (res.locals as { user?: AuthenticatedUserPayload }).user;
  if (!user) throw new ApiError(401, 20012, '请先登录');
  return user;
}

function chunkDir(uploadId: string): string {
  return path.join(CHUNK_ROOT, uploadId);
}
function chunkPath(uploadId: string, part: number): string {
  return path.join(chunkDir(uploadId), `${part}.part`);
}

/* ------------------------------------------------------------------ *
 * 1. init —— 建会话 / 秒传 / 断点续传
 * ------------------------------------------------------------------ */
const initSchema = z.object({
  file_name: z.string().trim().min(1).max(255),
  mime_type: z.string().refine((v) => v in MIME_EXT, '不支持的附件类型'),
  size_bytes: z.number().int().positive().max(MAX_FILE_BYTES),
  file_hash: z.string().regex(HEX64, 'file_hash 必须是 64 位 SHA-256'),
  chunk_size: z.number().int().positive().max(MAX_CHUNK_BYTES),
  total_chunks: z.number().int().positive().max(10000)
}).strict();

uploadChunkRouter.post('/init', authenticateJwt, run(async (req, res) => {
  const body = initSchema.parse(req.body);
  const userId = Number(userOf(res).id);
  // 一致性：total_chunks 必须与 size_bytes/chunk_size 推算一致，防止伪造进度跳过分片
  const expectedChunks = Math.ceil(body.size_bytes / body.chunk_size);
  if (body.total_chunks !== expectedChunks) {
    throw new ApiError(400, 10001, `total_chunks 与文件大小不符，应为 ${expectedChunks}`);
  }

  // 秒传：同用户同 hash 已有 DONE 会话 → 直接复用附件，前端不传任何分片
  const [doneRows] = await pool.query<SessionRow[]>(
    `SELECT * FROM upload_session WHERE user_id=? AND file_hash=? AND status='DONE' AND attachment_id IS NOT NULL
     ORDER BY updated_at DESC LIMIT 1`,
    [userId, body.file_hash]
  );
  if (canInstantUpload(doneRows[0], body.file_hash)) {
    const done = doneRows[0];
    reply(res, {
      upload_id: done.upload_id,
      instant: true,
      attachment_id: done.attachment_id,
      url: `/uploads/ai/${done.attachment_id}.${MIME_EXT[done.mime_type]}`,
      uploaded_parts: [],
      total_chunks: done.total_chunks
    });
    return;
  }

  // 断点续传：同用户同 hash 有未完成会话 → 复用 upload_id，返回已传片号
  const [pendingRows] = await pool.query<SessionRow[]>(
    `SELECT * FROM upload_session WHERE user_id=? AND file_hash=? AND status='UPLOADING'
     ORDER BY created_at DESC LIMIT 1`,
    [userId, body.file_hash]
  );
  if (pendingRows[0]) {
    const pending = pendingRows[0];
    const [chunkRows] = await pool.query<ChunkRow[]>(
      `SELECT part_number FROM upload_chunk WHERE upload_id=? ORDER BY part_number`,
      [pending.upload_id]
    );
    reply(res, {
      upload_id: pending.upload_id,
      instant: false,
      attachment_id: null,
      uploaded_parts: chunkRows.map((r) => r.part_number),
      total_chunks: pending.total_chunks
    });
    return;
  }

  // 全新会话
  const uploadId = randomUUID();
  await pool.query(
    `INSERT INTO upload_session
       (upload_id, user_id, file_name, mime_type, size_bytes, file_hash, chunk_size, total_chunks, status)
     VALUES (?,?,?,?,?,?,?,?,'UPLOADING')`,
    [uploadId, userId, body.file_name, body.mime_type, body.size_bytes, body.file_hash, body.chunk_size, body.total_chunks]
  );
  await fs.mkdir(chunkDir(uploadId), { recursive: true });
  reply(res, { upload_id: uploadId, instant: false, attachment_id: null, uploaded_parts: [], total_chunks: body.total_chunks }, 201);
}));

/* ------------------------------------------------------------------ *
 * 2. chunk —— 接收单片（乱序、可重复），逐片校验
 * ------------------------------------------------------------------ */
const partSchema = z.coerce.number().int().min(0).max(9999);

uploadChunkRouter.put(
  '/:id/chunk/:part',
  express.raw({ type: 'application/octet-stream', limit: '12mb' }),
  authenticateJwt,
  run(async (req, res) => {
    const uploadId = z.string().uuid().parse(req.params.id);
    const part = partSchema.parse(req.params.part);
    const chunkHash = z.string().regex(HEX64, 'X-Chunk-Hash 必须是 64 位 SHA-256')
      .parse(req.header('X-Chunk-Hash'));
    const userId = Number(userOf(res).id);

    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      throw new ApiError(400, 10001, '分片请求体为空或格式不正确');
    }
    if (req.body.length > MAX_CHUNK_BYTES) {
      throw new ApiError(413, 10001, '单片不能超过 10MB');
    }

    const [rows] = await pool.query<SessionRow[]>(
      `SELECT * FROM upload_session WHERE upload_id=? AND user_id=? AND status='UPLOADING'`,
      [uploadId, userId]
    );
    const session = rows[0];
    if (!session) throw new ApiError(404, 20013, '上传会话不存在或已结束');
    if (part >= session.total_chunks) throw new ApiError(400, 10001, '分片序号越界');

    // (1) 分块校验重传：hash 不符返回 409，前端只重传这一片
    const actual = sha256(req.body);
    if (actual !== chunkHash) {
      throw new ApiError(409, 20015, `第 ${part} 片校验失败，请重传该片`);
    }

    // 乱序 + 幂等：按 part 命名落盘，UPSERT 保证重复上传同一片不增加进度
    await fs.mkdir(chunkDir(uploadId), { recursive: true });
    const stored = chunkPath(uploadId, part);
    await fs.writeFile(stored, req.body);
    await pool.query(
      `INSERT INTO upload_chunk (upload_id, part_number, chunk_hash, size_bytes, storage_path)
       VALUES (?,?,?,?,?)
       ON DUPLICATE KEY UPDATE chunk_hash=VALUES(chunk_hash), size_bytes=VALUES(size_bytes), storage_path=VALUES(storage_path)`,
      [uploadId, part, chunkHash, req.body.length, `chunks/${uploadId}/${part}.part`]
    );
    // 重算已传片数（UPSERT 后按实际记录数，避免重复片导致计数虚高）
    const [[countRow]] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS cnt FROM upload_chunk WHERE upload_id=?`, [uploadId]
    );
    await pool.query(`UPDATE upload_session SET uploaded_chunks=? WHERE upload_id=?`, [countRow.cnt, uploadId]);

    reply(res, {
      upload_id: uploadId,
      part_number: part,
      received: true,
      uploaded_chunks: Number(countRow.cnt),
      total_chunks: session.total_chunks
    });
  })
);

/* ------------------------------------------------------------------ *
 * 3. status —— 断点续传进度查询
 * ------------------------------------------------------------------ */
uploadChunkRouter.get('/:id/status', authenticateJwt, run(async (req, res) => {
  const uploadId = z.string().uuid().parse(req.params.id);
  const userId = Number(userOf(res).id);
  const [rows] = await pool.query<SessionRow[]>(
    `SELECT total_chunks, uploaded_chunks, status FROM upload_session WHERE upload_id=? AND user_id=?`,
    [uploadId, userId]
  );
  const session = rows[0];
  if (!session) throw new ApiError(404, 20013, '上传会话不存在');
  const [chunkRows] = await pool.query<ChunkRow[]>(
    `SELECT part_number FROM upload_chunk WHERE upload_id=? ORDER BY part_number`,
    [uploadId]
  );
  reply(res, {
    upload_id: uploadId,
    status: session.status,
    total_chunks: session.total_chunks,
    uploaded_chunks: session.uploaded_chunks,
    uploaded_parts: chunkRows.map((r) => r.part_number)
  });
}));

/* ------------------------------------------------------------------ *
 * 4. complete —— 按序合并、整文件校验、写附件表
 * ------------------------------------------------------------------ */
uploadChunkRouter.post('/:id/complete', authenticateJwt, run(async (req, res) => {
  const uploadId = z.string().uuid().parse(req.params.id);
  const userId = Number(userOf(res).id);
  const [rows] = await pool.query<SessionRow[]>(
    `SELECT * FROM upload_session WHERE upload_id=? AND user_id=? AND status='UPLOADING'`,
    [uploadId, userId]
  );
  const session = rows[0];
  if (!session) throw new ApiError(404, 20013, '上传会话不存在或已完成');

  const [chunkRows] = await pool.query<ChunkRow[]>(
    `SELECT part_number, chunk_hash, size_bytes, storage_path FROM upload_chunk WHERE upload_id=? ORDER BY part_number`,
    [uploadId]
  );
  const parts = orderedParts(chunkRows);
  // (2) 乱序重组的前提：片数齐全且序号连续
  if (!isComplete(parts, session.total_chunks)) {
    throw new ApiError(409, 20015, `分片未传齐：${parts.length}/${session.total_chunks}`);
  }

  // (1) 第二道校验：逐片读盘比对 hash，定位坏片（防止落盘后损坏）
  // 路径由服务端按 uploadId + part 约定拼装，不接受 DB 里的 storage_path 原文，防目录穿越。
  const bad = findBadChunk(chunkRows, (part) => sha256(readFileSync(chunkPath(uploadId, part))));
  if (bad !== null) throw new ApiError(409, 20015, `第 ${bad} 片磁盘校验失败，请重传该片`);

  // (2) 按 part_number 升序流式合并，避免一次性载入整文件到内存
  const attachmentId = randomUUID();
  const ext = MIME_EXT[session.mime_type] ?? 'bin';
  await fs.mkdir(ATTACH_ROOT, { recursive: true });
  const finalPath = path.join(ATTACH_ROOT, `${attachmentId}.${ext}`);
  const output = createWriteStream(finalPath);
  try {
    for (const part of parts) {
      const buf = await fs.readFile(chunkPath(uploadId, part));
      await new Promise<void>((resolve, reject) => output.write(buf, (err) => (err ? reject(err) : resolve())));
    }
    await new Promise<void>((resolve, reject) => {
      output.once('error', reject);
      output.end(() => resolve());
    });
  } catch (error) {
    output.destroy();
    await fs.unlink(finalPath).catch(() => undefined);
    throw error;
  }

  // (3) 整文件 hash 校验：合并结果必须等于 init 时的 file_hash
  const merged = await fs.readFile(finalPath);
  if (sha256(merged) !== session.file_hash) {
    await fs.unlink(finalPath).catch(() => undefined);
    throw new ApiError(409, 20015, '合并后文件校验失败，请重新上传');
  }
  if (!sizeMatches(merged.length, session.size_bytes)) {
    await fs.unlink(finalPath).catch(() => undefined);
    throw new ApiError(409, 20015, '合并后文件大小不符，请重新上传');
  }

  // 写附件表（与一次性上传共用 chat_attachment），会话置 DONE 并记 attachment_id 供秒传
  await pool.query(
    `INSERT INTO chat_attachment (attachment_id, user_id, message_id, file_name, mime_type, size_bytes, url)
     VALUES (?, ?, NULL, ?, ?, ?, ?)`,
    [attachmentId, userId, session.file_name, session.mime_type, merged.length, `/uploads/ai/${attachmentId}.${ext}`]
  );
  await pool.query(
    `UPDATE upload_session SET status='DONE', attachment_id=?, uploaded_chunks=? WHERE upload_id=?`,
    [attachmentId, session.total_chunks, uploadId]
  );
  // 分片临时文件用完即删，避免磁盘堆积（失败保留，供排查）
  await fs.rm(chunkDir(uploadId), { recursive: true, force: true }).catch(() => undefined);

  reply(res, {
    attachment_id: attachmentId,
    url: `/uploads/ai/${attachmentId}.${ext}`,
    size_bytes: merged.length,
    upload_id: uploadId
  }, 201);
}));
