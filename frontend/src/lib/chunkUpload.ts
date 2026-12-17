/**
 * 棒5 / 板块7 —— 文件分片上传客户端（C 端）
 *
 * 三项评分点的前端配合：
 *   (1) 分块校验重传：每片算 SHA-256 随 X-Chunk-Hash 发送，服务端 409 时只重传该片；
 *   (2) 分片乱序重组：并发上传，服务端按 part_number 落盘排序合并；
 *   (3) 断点续传/秒传/去重：init 返回 uploaded_parts（续传）与 instant（秒传跳过）。
 *
 * 流程：hash 整文件 → POST init → {秒传?直接返回 : 并发传缺失片} → POST complete。
 * 依赖：Web Crypto（crypto.subtle.digest，localhost/HTTPS 安全上下文可用）。
 */
import { API_BASE_URL } from './config';
import { getAccessToken } from './session';
import { renewToken } from './http';

const CHUNK_SIZE = 2 * 1024 * 1024; // 2MB/片
const CONCURRENCY = 3;              // 并发上传片数
const MAX_RETRY_PER_CHUNK = 3;      // 单片校验失败重试上限

export interface ChunkUploadResult {
  attachment_id: string;
  url: string;
  size_bytes: number;
  instant: boolean;
}

export interface ChunkUploadOptions {
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
}

interface InitResponse {
  upload_id: string;
  instant: boolean;
  attachment_id: string | null;
  url?: string;
  uploaded_parts: number[];
  total_chunks: number;
}

/** ArrayBuffer → 小写 hex SHA-256 */
async function sha256(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** 带 Bearer 的 fetch；401 时静默换票重试一次。二进制片也走这里。 */
async function authedFetch(url: string, init: RequestInit, retry = true): Promise<Response> {
  const token = getAccessToken();
  if (!token) throw new Error('登录后可上传附件');
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  const response = await fetch(url, { ...init, headers, signal: init.signal });
  if (response.status === 401 && retry) {
    const renewed = await renewToken();
    if (renewed) return authedFetch(url, init, false);
    throw new Error('登录已过期，请重新登录后再上传');
  }
  return response;
}

async function parseEnvelope<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body?.message || `上传失败（${response.status}）`);
  return body?.data as T;
}

/** 上传单个文件，返回 attachment_id。秒传时直接返回已有附件 id。 */
export async function uploadInChunks(file: File, options: ChunkUploadOptions = {}): Promise<ChunkUploadResult> {
  const { onProgress, signal } = options;
  if (signal?.aborted) throw new Error('上传已取消');

  // 1) 整文件 hash（秒传/去重依据）
  const fileBuf = await file.arrayBuffer();
  const fileHash = await sha256(fileBuf);
  const totalChunks = Math.max(1, Math.ceil(file.size / CHUNK_SIZE));

  // 2) init：秒传命中或拿断点续传进度
  const initResp = await authedFetch(`${API_BASE_URL}/upload/init`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      file_name: file.name,
      mime_type: file.type || 'application/octet-stream',
      size_bytes: file.size,
      file_hash: fileHash,
      chunk_size: CHUNK_SIZE,
      total_chunks: totalChunks
    }),
    signal
  });
  const session = await parseEnvelope<InitResponse>(initResp);
  if (session.instant && session.attachment_id) {
    onProgress?.(100);
    return {
      attachment_id: session.attachment_id,
      url: session.url ?? '',
      size_bytes: file.size,
      instant: true
    };
  }

  // 3) 切片；断点续传时跳过服务端已收到的片
  const uploaded = new Set<number>(session.uploaded_parts ?? []);
  const parts: Array<{ index: number; blob: Blob; hash: string }> = [];
  for (let i = 0; i < totalChunks; i++) {
    if (uploaded.has(i)) continue;
    const start = i * CHUNK_SIZE;
    const blob = file.slice(start, Math.min(start + CHUNK_SIZE, file.size));
    parts.push({ index: i, blob, hash: await sha256(await blob.arrayBuffer()) });
  }

  let done = uploaded.size;
  const report = () => onProgress?.(Math.round((done / totalChunks) * 100));
  report();

  // 4) 并发上传，单片校验失败（409）自动重试该片
  let cursor = 0;
  const worker = async () => {
    while (cursor < parts.length) {
      if (signal?.aborted) throw new Error('上传已取消');
      const part = parts[cursor++];
      let sent = false;
      for (let attempt = 0; attempt < MAX_RETRY_PER_CHUNK && !sent; attempt++) {
        const buf = await part.blob.arrayBuffer();
        const resp = await authedFetch(`${API_BASE_URL}/upload/${session.upload_id}/chunk/${part.index}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/octet-stream', 'X-Chunk-Hash': part.hash },
          body: buf,
          signal
        });
        if (resp.ok) { sent = true; done++; report(); }
        else if (resp.status === 409) {
          // 校验失败：重算该片 hash 再试；重算仍不符则由服务端最终拒绝
          part.hash = await sha256(await part.blob.arrayBuffer());
        } else {
          const body = await resp.json().catch(() => ({}));
          throw new Error(body?.message || `第 ${part.index} 片上传失败`);
        }
      }
      if (!sent) throw new Error(`第 ${part.index} 片多次校验失败，请重试`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, parts.length) }, () => worker()));

  // 5) complete：服务端按序合并 + 整文件校验
  const completeResp = await authedFetch(`${API_BASE_URL}/upload/${session.upload_id}/complete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
    signal
  });
  const result = await parseEnvelope<ChunkUploadResult>(completeResp);
  onProgress?.(100);
  return { ...result, instant: false };
}
