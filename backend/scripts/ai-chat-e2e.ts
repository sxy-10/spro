/**
 * S1 智能体接口 E2E：附件上传 → 发送消息 → 会话/消息/附件落库。
 *
 * 用法（服务已启动）：
 *   npx tsx scripts/ai-chat-e2e.ts
 *   set E2E_BASE=http://127.0.0.1:3001
 */
import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import { RowDataPacket } from 'mysql2/promise';
import { pool } from '../src/db/connection.js';

const BASE = process.env.E2E_BASE ?? `http://127.0.0.1:${process.env.PORT ?? 3001}`;
const USER_ID = Number(process.env.E2E_USER_ID ?? 2);
const secret = process.env.JWT_SECRET;
if (!secret || secret.length < 32) {
  console.error('JWT_SECRET 缺失或不足 32 位，无法签发测试 token');
  process.exit(1);
}

const results: Array<{ name: string; ok: boolean; detail: string }> = [];
const record = (name: string, ok: boolean, detail: string) => {
  results.push({ name, ok, detail });
  console.log(`${ok ? '✅' : '❌'} ${name} —— ${detail}`);
};

async function main() {
  const sessionId = randomUUID();
  await pool.query(
    'INSERT INTO api_session (session_id, user_id, expires_at) VALUES (?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 1 DAY))',
    [sessionId, USER_ID]
  );
  const token = jwt.sign({}, secret as string, {
    algorithm: 'HS256', subject: String(USER_ID), jwtid: sessionId,
    expiresIn: '10m', issuer: 'travel-agent', audience: 'travel-client'
  });

  // 1) 上传一个 1KB 文本附件
  const form = new FormData();
  form.append('file', new Blob([`S1 附件验收 ${new Date().toISOString()}`], { type: 'text/plain' }), 's1-check.txt');
  const upload = await fetch(`${BASE}/v1/ai/attachments`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form
  });
  const uploadBody: any = await upload.json();
  record('POST /v1/ai/attachments 返回附件 ID',
    upload.status === 201 && Boolean(uploadBody?.data?.attachments?.[0]?.attachment_id),
    `status=${upload.status} body=${JSON.stringify(uploadBody?.data)}`);
  const attachmentId = uploadBody?.data?.attachments?.[0]?.attachment_id as string;
  const attachmentUrl = uploadBody?.data?.attachments?.[0]?.url as string;

  // 2) 发送消息时带上附件 ID
  const chat = await fetch(`${BASE}/v1/ai/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      message: '我上传了一个附件，请确认收到并回复一句即可。',
      attachments: [attachmentId]
    })
  });
  const chatBody: any = await chat.json();
  record('POST /v1/ai/chat 返回 session_id/message_id/request_id',
    chat.status === 200 && Boolean(chatBody?.data?.session_id)
      && Boolean(chatBody?.data?.message_id) && Boolean(chatBody?.data?.request_id),
    `status=${chat.status} data=${JSON.stringify(chatBody?.data).slice(0, 400)}`);

  const chatSessionId = Number(chatBody?.data?.session_id);
  const userMessageId = Number(chatBody?.data?.user_message_id);

  // 3) 会话里有 USER + ASSISTANT 两条，附件挂到 USER 消息
  const [messages] = await pool.query<RowDataPacket[]>(
    'SELECT sender, content FROM chat_message WHERE session_id=? ORDER BY id ASC', [chatSessionId]);
  record('会话落库 USER + ASSISTANT 两条',
    messages.length === 2 && messages[0]?.sender === 'USER' && messages[1]?.sender === 'ASSISTANT',
    `messages=${messages.map((item) => `${item.sender}:${String(item.content).slice(0, 20)}`).join(' | ')}`);

  const [attachments] = await pool.query<RowDataPacket[]>(
    'SELECT message_id, file_name, mime_type, size_bytes FROM chat_attachment WHERE attachment_id=?', [attachmentId]);
  record('附件回填到 USER 消息',
    attachments.length === 1 && Number(attachments[0]?.message_id) === userMessageId,
    `attachment=${JSON.stringify(attachments[0])}`);

  // 4) 静态访问 URL 可取回文件
  const file = await fetch(`${BASE}${attachmentUrl}`);
  record('GET /uploads 可访问附件', file.status === 200, `url=${attachmentUrl} status=${file.status}`);

  // 5) 400/413/415 三个边界各打一次
  const noFile = await fetch(`${BASE}/v1/ai/attachments`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}` },
    body: new FormData()
  });
  record('空 multipart 返回 400', noFile.status === 400, `status=${noFile.status}`);

  const badForm = new FormData();
  badForm.append('file', new Blob(['<script>'], { type: 'text/html' }), 'x.html');
  const badType = await fetch(`${BASE}/v1/ai/attachments`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: badForm
  });
  record('不支持的附件类型返回 415', badType.status === 415, `status=${badType.status}`);

  const hugeForm = new FormData();
  hugeForm.append('file', new Blob([new Uint8Array(5 * 1024 * 1024 + 1)], { type: 'application/pdf' }), 'huge.pdf');
  const huge = await fetch(`${BASE}/v1/ai/attachments`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: hugeForm
  });
  record('单文件超过 5MB 返回 413', huge.status === 413, `status=${huge.status}`);

  // 清理：只删本次会话和附件，不碰任何历史数据
  await pool.query('DELETE FROM chat_attachment WHERE attachment_id=?', [attachmentId]);
  await pool.query('DELETE FROM chat_message WHERE session_id=?', [chatSessionId]);
  await pool.query('DELETE FROM chat_session WHERE id=?', [chatSessionId]);
  await pool.query('DELETE FROM api_session WHERE session_id=?', [sessionId]);
  if (attachmentUrl) {
    await fs.unlink(path.join(__dirname, '../uploads', attachmentUrl.replace(/^\/uploads\//, ''))).catch(() => undefined);
  }

  const failed = results.filter((item) => !item.ok);
  console.log(`\n共 ${results.length} 项，通过 ${results.length - failed.length} 项`);
  if (failed.length) process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error('智能体 E2E 失败：', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    try { await pool.end(); } catch { /* 忽略 */ }
    setTimeout(() => process.exit(process.exitCode ?? 0), 300);
  });
