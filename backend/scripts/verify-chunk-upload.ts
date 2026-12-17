/**
 * 一次性真机验证：分片上传链路（真 MySQL + 真 HTTP 接口 + 真 JWT）。
 * 覆盖板块7三个评分点：
 *   (1) 分块校验重传 —— 故意传错一片 hash → 409，只重传该片
 *   (2) 分片乱序重组 —— 倒序/乱序传片，complete 按 part_number 合并还原
 *   (3) 断点续传/秒传 —— status 返回已传片、同文件二次 init 秒传
 * 用法：cd backend && npx tsx scripts/verify-chunk-upload.ts
 */
import { createHash, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import mysql from 'mysql2/promise';
import fs from 'node:fs';

const BASE = process.env.API_BASE ?? 'http://127.0.0.1:3001';
const env: Record<string, string> = {};
fs.readFileSync('.env', 'utf8').split(/\n/).forEach(line => {
  const m = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim());
  if (m) env[m[1]] = m[2];
});

const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const results: Array<[string, boolean, string]> = [];
function record(name: string, ok: boolean, detail: string): void {
  results.push([name, ok, detail]);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} — ${detail}`);
}

async function setupToken(userId: number): Promise<string> {
  const pool = await mysql.createPool({
    host: env.DB_HOST, port: Number(env.DB_PORT), user: env.DB_USER,
    password: env.DB_PASSWORD, database: env.DB_NAME
  });
  const sessionId = randomUUID();
  await pool.query(
    'INSERT INTO api_session (session_id, user_id, expires_at) VALUES (?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 1 DAY))',
    [sessionId, userId]
  );
  await pool.end();
  return jwt.sign({}, env.JWT_SECRET, {
    algorithm: 'HS256', subject: String(userId), jwtid: sessionId,
    expiresIn: '10m', issuer: 'travel-agent', audience: 'travel-client'
  } as jwt.SignOptions);
}

interface ApiResult { status: number; body: any }
async function api(method: string, path: string, token: string, opts: { body?: Buffer; hash?: string; json?: unknown } = {}): Promise<ApiResult> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  let payload: BodyInit | undefined;
  if (opts.body) {
    headers['Content-Type'] = 'application/octet-stream';
    if (opts.hash) headers['X-Chunk-Hash'] = opts.hash;
    payload = opts.body;
  } else if (opts.json !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(opts.json);
  } else if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
    // 前端 chunkUpload.ts 的 complete 发 Content-Type:application/json + body:'{}'
    // app.ts 强制 JSON 中间件要求非二进制写请求带 JSON 头，否则 400
    headers['Content-Type'] = 'application/json';
    payload = '{}';
  }
  const res = await fetch(BASE + path, { method, headers, body: payload });
  const text = await res.text();
  let body: any;
  try { body = JSON.parse(text); } catch { body = text; }
  return { status: res.status, body };
}

async function main(): Promise<void> {
  const token = await setupToken(1); // admin 用户
  console.log(`[verify] API=${BASE} user=admin(1)\n`);

  // 造一个 ~1MB 文件，切成 4 片（256KB），内容可校验
  const CHUNK = 256 * 1024;
  const parts = [
    Buffer.from('CHUNK-0-' + 'A'.repeat(CHUNK - 8)),
    Buffer.from('CHUNK-1-' + 'B'.repeat(CHUNK - 8)),
    Buffer.from('CHUNK-2-' + 'C'.repeat(CHUNK - 8)),
    Buffer.from('CHUNK-3-' + 'D'.repeat(CHUNK - 8))
  ];
  const whole = Buffer.concat(parts);
  const fileHash = sha256(whole);
  const mime = 'text/plain';

  // ---- 1. init 建会话 ----
  const init = await api('POST', '/v1/upload/init', token, { json: {
    file_name: 'verify-chunk.txt', mime_type: mime, size_bytes: whole.length,
    file_hash: fileHash, chunk_size: CHUNK, total_chunks: 4
  }});
  const uploadId = init.body?.data?.upload_id;
  record('init 建会话', init.status === 201 && !!uploadId && init.body.data.instant === false,
    `status=${init.status} upload_id=${uploadId} instant=${init.body?.data?.instant}`);
  if (!uploadId) throw new Error('init 失败，无法继续');

  // ---- 2. 坏片 409：第 1 片故意给错 hash ----
  const bad = await api('PUT', `/v1/upload/${uploadId}/chunk/1`, token, {
    body: parts[1], hash: '0'.repeat(64) // 错误 hash
  });
  record('(1) 坏片校验返回 409', bad.status === 409,
    `status=${bad.status} code=${bad.body?.code} msg=${bad.body?.message}`);

  // ---- 3. 乱序上传片 2→0→3→1（含刚才失败的那片用正确 hash 重传）----
  const order = [2, 0, 3, 1];
  for (const p of order) {
    const r = await api('PUT', `/v1/upload/${uploadId}/chunk/${p}`, token, {
      body: parts[p], hash: sha256(parts[p])
    });
    if (r.status !== 200) throw new Error(`上传片 ${p} 失败: ${r.status} ${JSON.stringify(r.body)}`);
  }
  record('(1) 坏片重传成功 + (2) 乱序上传 4 片', true, `顺序=${order.join('→')} 全部 200`);

  // ---- 4. status 断点续传进度 ----
  const status = await api('GET', `/v1/upload/${uploadId}/status`, token);
  const s = status.body?.data;
  record('(3) status 返回已传片', status.status === 200 && s?.uploaded_chunks === 4 && s?.status === 'UPLOADING',
    `uploaded=${s?.uploaded_chunks}/${s?.total_chunks} parts=${JSON.stringify(s?.uploaded_parts)}`);

  // ---- 5. complete 合并 + 校验 + 写附件表 ----
  const complete = await api('POST', `/v1/upload/${uploadId}/complete`, token);
  const att = complete.body?.data;
  record('(2) 乱序重组 + 整文件校验通过', complete.status === 201 && !!att?.attachment_id && att?.size_bytes === whole.length,
    `status=${complete.status} attachment_id=${att?.attachment_id} size=${att?.size_bytes}`);

  // 校验合并后的文件字节与原始完全一致（真乱序还原）
  if (att?.url) {
    const diskPath = `uploads/ai/${att.attachment_id}.txt`;
    const merged = fs.readFileSync(diskPath);
    record('(2) 合并文件字节级还原', merged.equals(whole),
      `disk=${diskPath} sha=${sha256(merged).slice(0, 16)} vs 原始=${fileHash.slice(0, 16)}`);
  }

  // ---- 6. 秒传：同文件再次 init 应命中 instant ----
  const init2 = await api('POST', '/v1/upload/init', token, { json: {
    file_name: 'verify-chunk-again.txt', mime_type: mime, size_bytes: whole.length,
    file_hash: fileHash, chunk_size: CHUNK, total_chunks: 4
  }});
  record('(3) 秒传命中', init2.status === 200 && init2.body?.data?.instant === true
    && init2.body?.data?.attachment_id === att?.attachment_id,
    `status=${init2.status} instant=${init2.body?.data?.instant} reuse=${init2.body?.data?.attachment_id === att?.attachment_id}`);

  // ---- 7. 断点续传：新会话传 2 片后 status，再 init 同 hash 应复用 ----
  // 先用一个不同 hash 的文件模拟"未完成的旧会话"
  const partX = Buffer.from('X'.repeat(1024));
  const partY = Buffer.from('Y'.repeat(1024));
  const file2 = Buffer.concat([partX, partY]);
  const hash2 = sha256(file2);
  const init3 = await api('POST', '/v1/upload/init', token, { json: {
    file_name: 'verify-resume.txt', mime_type: mime, size_bytes: file2.length,
    file_hash: hash2, chunk_size: 1024, total_chunks: 2
  }});
  const id3 = init3.body?.data?.upload_id;
  await api('PUT', `/v1/upload/${id3}/chunk/0`, token, { body: partX, hash: sha256(partX) });
  const resumeInit = await api('POST', '/v1/upload/init', token, { json: {
    file_name: 'verify-resume.txt', mime_type: mime, size_bytes: file2.length,
    file_hash: hash2, chunk_size: 1024, total_chunks: 2
  }});
  const r = resumeInit.body?.data;
  record('(3) 断点续传复用会话+已传片', resumeInit.status === 200 && r?.upload_id === id3
    && JSON.stringify(r?.uploaded_parts) === '[0]',
    `reuse=${r?.upload_id === id3} uploaded_parts=${JSON.stringify(r?.uploaded_parts)}`);

  const pass = results.filter(r => r[1]).length;
  console.log(`\n${pass}/${results.length} 项通过`);
  if (pass !== results.length) process.exitCode = 1;
}

main().catch(err => { console.error('[FAIL]', err); process.exitCode = 1; });
