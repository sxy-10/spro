import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { RowDataPacket } from 'mysql2/promise';
import { pool } from '../db/connection.js';
import { ApiError } from './core.js';

const UPLOAD_DIR = path.join(__dirname, '../../uploads/ai');
const MAX_FILES = 3;
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_BYTES = 12 * 1024 * 1024;
const ALLOWED: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
  'text/plain': 'txt'
};

export interface ParsedUpload {
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  data: Buffer;
}

interface MultipartPart {
  headers: string;
  body: Buffer;
}

function boundaryOf(contentType: string | undefined): string {
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType ?? '');
  const boundary = match?.[1] ?? match?.[2];
  if (!boundary) throw new ApiError(400, 10001, 'multipart 缺少 boundary');
  return boundary.trim();
}

function splitMultipart(buffer: Buffer, boundary: string): MultipartPart[] {
  const marker = Buffer.from(`--${boundary}`);
  const parts: MultipartPart[] = [];
  let start = buffer.indexOf(marker);
  if (start < 0) throw new ApiError(400, 10001, 'multipart 格式不合法');

  while (start >= 0) {
    let next = buffer.indexOf(marker, start + marker.length);
    if (next < 0) break;
    let slice = buffer.subarray(start + marker.length, next);
    if (slice.subarray(0, 2).toString() === '\r\n') slice = slice.subarray(2);
    if (slice.subarray(-2).toString() === '\r\n') slice = slice.subarray(0, -2);
    const headerEnd = slice.indexOf(Buffer.from('\r\n\r\n'));
    if (headerEnd >= 0) {
      parts.push({
        headers: slice.subarray(0, headerEnd).toString('utf8'),
        body: slice.subarray(headerEnd + 4)
      });
    }
    start = next;
  }
  return parts;
}

function fileNameFrom(headers: string, fallback: string): string {
  const disposition = /content-disposition:[^\r\n]*/i.exec(headers)?.[0] ?? '';
  const extended = /filename\*=(?:UTF-8'')?([^;\r\n]+)/i.exec(disposition)?.[1];
  if (extended) {
    try { return decodeURIComponent(extended.replace(/^"|"$/g, '')); } catch { /* fall through */ }
  }
  const plain = /filename="([^"]*)"/i.exec(disposition)?.[1] ?? /filename=([^;\r\n]+)/i.exec(disposition)?.[1];
  return (plain ?? fallback).trim().replace(/^"|"$/g, '').slice(0, 255) || fallback;
}

function mimeFrom(headers: string): string {
  return (/content-type:\s*([^\r\n;]+)/i.exec(headers)?.[1] ?? '').trim().toLowerCase();
}

export function parseMultipart(buffer: Buffer, contentType: string | undefined): ParsedUpload[] {
  const boundary = boundaryOf(contentType);
  const parts = splitMultipart(buffer, boundary);
  const uploads: ParsedUpload[] = [];
  let total = 0;

  for (const part of parts) {
    if (!/content-disposition:/i.test(part.headers)) continue;
    if (!/filename=/i.test(part.headers) && !/filename\*=/i.test(part.headers)) continue;
    if (part.body.length === 0) continue;
    total += part.body.length;
    if (part.body.length > MAX_BYTES) throw new ApiError(413, 10001, '单个附件不能超过 5MB');
    if (total > MAX_TOTAL_BYTES) throw new ApiError(413, 10001, '附件总大小超过 12MB');

    const mimeType = mimeFrom(part.headers);
    if (!ALLOWED[mimeType]) throw new ApiError(415, 10001, `不支持的附件类型：${mimeType || '未知'}`);
    uploads.push({
      fileName: fileNameFrom(part.headers, 'attachment'),
      mimeType,
      sizeBytes: part.body.length,
      data: part.body
    });
    if (uploads.length > MAX_FILES) throw new ApiError(415, 10001, `一次最多上传 ${MAX_FILES} 个附件`);
  }

  if (uploads.length === 0) throw new ApiError(400, 10001, '没有收到附件');
  return uploads;
}

export async function saveUploads(userId: number, uploads: ParsedUpload[]) {
  await fs.mkdir(UPLOAD_DIR, { recursive: true });
  const saved: Array<{
    attachment_id: string; file_name: string; mime_type: string; size_bytes: number; url: string;
  }> = [];

  for (const upload of uploads) {
    const attachmentId = randomUUID();
    const ext = ALLOWED[upload.mimeType];
    const storedName = `${attachmentId}.${ext}`;
    await fs.writeFile(path.join(UPLOAD_DIR, storedName), upload.data);
    const url = `/uploads/ai/${storedName}`;
    await pool.query(
      `INSERT INTO chat_attachment
         (attachment_id, user_id, message_id, file_name, mime_type, size_bytes, url)
       VALUES (?, ?, NULL, ?, ?, ?, ?)`,
      [attachmentId, userId, upload.fileName, upload.mimeType, upload.sizeBytes, url]
    );
    saved.push({
      attachment_id: attachmentId,
      file_name: upload.fileName,
      mime_type: upload.mimeType,
      size_bytes: upload.sizeBytes,
      url
    });
  }
  return saved;
}

/** 校验附件都属于当前用户，返回附件行；任何一条不属于就整批 403。 */
export async function loadOwnedAttachments(userId: number, attachmentIds: string[]) {
  if (attachmentIds.length === 0) return [];
  const placeholders = attachmentIds.map(() => '?').join(',');
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT id, attachment_id, message_id, file_name, mime_type, size_bytes, url
       FROM chat_attachment WHERE user_id=? AND attachment_id IN (${placeholders})`,
    [userId, ...attachmentIds]
  );
  if (rows.length !== attachmentIds.length) throw new ApiError(403, 20013, '附件不属于当前用户');
  const byId = new Map(rows.map(row=>[row.attachment_id,row]));
  return attachmentIds.map(attachmentId=>byId.get(attachmentId)!);
}

/** Read bounded excerpts from documents the authenticated user attached to this message. */
export async function readAttachmentText(id: string, mimeType: string): Promise<string> {
  if (!['text/plain','application/pdf'].includes(mimeType)) return '';
  const bytes=await fs.readFile(path.join(UPLOAD_DIR,`${id}.${ALLOWED[mimeType]}`));
  if (mimeType==='text/plain') {
    const utf8=new TextDecoder('utf-8').decode(bytes);
    return (utf8.includes('\uFFFD') ? new TextDecoder('gb18030').decode(bytes) : utf8).slice(0,6000).trim();
  }
  const {PDFParse}=await import('pdf-parse');
  const parser=new PDFParse({data:new Uint8Array(bytes),isEvalSupported:false});
  try {
    const result=await parser.getText({first:8});
    return result.pages.map(page=>page.text.trim()).filter(Boolean).join('\n\n').slice(0,6000);
  } finally {
    await parser.destroy();
  }
}
