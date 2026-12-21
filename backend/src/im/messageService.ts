import { PoolConnection, RowDataPacket, ResultSetHeader } from 'mysql2/promise';
import { pool } from '../db/connection.js';
import { ApiError } from '../api/core.js';

export const CLOSED_CONVERSATION_ERROR = 20016;
export const CLOSED_CONVERSATION_MESSAGE = '本次咨询已结束，请发起新咨询。';

export async function listSince(conversationId: number, userId: number, sinceId: number) {
  return listAfter(conversationId, userId, 'id', sinceId);
}

export const IM_SYNC_BATCH_SIZE = 200;

export async function listSinceSeq(conversationId: number, userId: number, lastSeq: number) {
  return listAfter(conversationId, userId, 'seq', lastSeq);
}

async function listAfter(conversationId: number, userId: number, column: 'id' | 'seq', cursor: number) {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT CAST(m.id AS CHAR) AS message_id,
            CAST(m.conversation_id AS CHAR) AS conversation_id,
            CAST(m.sender_id AS CHAR) AS sender_id,
            m.seq,
            m.client_msg_id, m.content_type, m.content, m.status, m.created_at
       FROM im_message m
       JOIN im_participant p ON p.conversation_id=m.conversation_id
      WHERE m.conversation_id=? AND p.user_id=? AND m.${column}>?
      ORDER BY m.${column} ASC LIMIT ${IM_SYNC_BATCH_SIZE}`,
    [conversationId, userId, cursor]
  );
  return rows;
}

export async function send(
  conn: PoolConnection,
  conversationId: number,
  senderId: number,
  clientMsgId: string,
  content: string
) {
  const [conversations] = await conn.query<RowDataPacket[]>(
    `SELECT c.last_message_seq, c.status
       FROM im_conversation c
       JOIN im_participant p ON p.conversation_id=c.id
      WHERE c.id=? AND p.user_id=?
      FOR UPDATE`,
    [conversationId, senderId]
  );
  if (!conversations.length) throw new ApiError(404, 20016, '会话不存在或无权访问');
//会话加锁查重
  const [existing] = await conn.query<RowDataPacket[]>(
    'SELECT id, conversation_id, seq, content_type, content, status, created_at FROM im_message WHERE sender_id=? AND client_msg_id=?',
    [senderId, clientMsgId]
  );
  if (existing.length) {
    if (Number(existing[0].conversation_id) !== conversationId) {
      throw new ApiError(409, 20015, 'client_msg_id 已用于其他会话');
    }
    return { inserted: false, message: {
      message_id: String(existing[0].id),
      conversation_id: String(conversationId),
      sender_id: String(senderId),
      seq: Number(existing[0].seq),
      client_msg_id: clientMsgId,
      content_type: existing[0].content_type,
      content: existing[0].content,
      status: existing[0].status,
      created_at: existing[0].created_at
    } };
  }
  if (conversations[0].status === 'CLOSED') {
    throw new ApiError(409, CLOSED_CONVERSATION_ERROR, CLOSED_CONVERSATION_MESSAGE);
  }
//分配序号并写入
  const seq = Number(conversations[0].last_message_seq) + 1;
  const [result] = await conn.query<ResultSetHeader>(
    `INSERT INTO im_message (conversation_id,sender_id,seq,client_msg_id,content_type,content,status)
     VALUES (?, ?, ?, ?, 'TEXT', ?, 'SENT')`,
    [conversationId, senderId, seq, clientMsgId, content]
  );
  await conn.query(
    'UPDATE im_conversation SET last_message_seq=?, last_message_at=UTC_TIMESTAMP(3) WHERE id=?',
    [seq, conversationId]
  );
  await conn.query(
    'UPDATE im_participant SET last_read_seq=? WHERE conversation_id=? AND user_id=?',
    [seq, conversationId, senderId]
  );
  try {
    await conn.query(
      `INSERT INTO user_notification (user_id, category, title, content, biz_no, event_key)
       SELECT user_id, 'IM', '收到新的咨询消息', '打开人工咨询查看新消息。',
              CAST(conversation_id AS CHAR), CONCAT('im:', conversation_id, ':', ?, ':', user_id)
         FROM im_participant
        WHERE conversation_id=? AND user_id<>?
       ON DUPLICATE KEY UPDATE id=user_notification.id`,
      [seq, conversationId, senderId]
    );
  } catch (error) {
    console.warn(JSON.stringify({
      event: 'notification.write_failed', conversationId, seq,
      message: error instanceof Error ? error.message : String(error)
    }));
    // MySQL rolls back the whole transaction on a deadlock.
    if ((error as { code?: string }).code === 'ER_LOCK_DEADLOCK') throw error;
  }

  return { inserted: true, message: {
    message_id: String(result.insertId),
    conversation_id: String(conversationId),
    sender_id: String(senderId),
    seq,
    client_msg_id: clientMsgId,
    content_type: 'TEXT',
    content,
    status: 'SENT',
    created_at: new Date()
  } };
}
