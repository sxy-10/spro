/**
 * IM 演示数据（幂等）：会话 + 近 24 小时消息分布
 *
 * 解决的问题：`im_conversation` / `im_participant` / `im_message` 三张表是 0 行，
 * 于是大屏的「消息分布（近 24 小时）」24 个桶全为 0、柱子塌成一条基线，
 * 「客服接待域」的待接入 / 接待中 / 今日会话也全是 0。
 * 数据本身的分布是真实的，问题只是库里没有 IM 行为可统计。
 *
 * 口径与 backend/src/api/statsRouter.ts 完全一致：
 *   hourly_messages = FLOOR(TIMESTAMPDIFF(HOUR, created_at, UTC_TIMESTAMP()))
 *                     → 索引 23 = 本小时，索引 0 = 24 小时前
 *   message_count   = Redis im:stat:msg（第 3 棒每发一条 INCR，累计值、无日切）
 *   agent.pending   = im_conversation.status='ACTIVE' AND assignee_id IS NULL
 *   agent.serving   = im_conversation.status='ACTIVE' AND assignee_id IS NOT NULL
 *
 * 幂等策略：会话编号统一前缀 DEMO-IM-，每次先删自己（im_participant / im_message
 * 都挂在 im_conversation 的 ON DELETE CASCADE 上）再重建，重复执行结果一致。
 *
 * 运行：cd backend && npx tsx scripts/seedImDemo.ts
 */
import 'dotenv/config';
import mysql from 'mysql2/promise';
import { getRedis, redisKey, waitForRedis } from '../src/db/redis.js';

const CONVERSATION_PREFIX = 'DEMO-IM-';

/** 24 个小时桶的条数（索引 23 = 本小时）。刻意做出「上班高峰 / 午后回落 / 晚间再起」的形状 */
const HOURLY_SHAPE = [0, 0, 0, 0, 0, 0, 1, 2, 3, 5, 7, 9, 6, 4, 3, 5, 8, 11, 9, 7, 6, 4, 3, 2];

/** 游客（发起方）与客服（接待方）的对话语料，按顺序取用 */
const TOURIST_LINES = [
  '你好，我想问下云南那条第 6 天的行程是不是爬山？',
  '老人 68 岁能走这条线吗，节奏会不会太紧？',
  '两个人 12 月中旬出发，还有位置吗？',
  '酒店能换成带早餐的吗，差价大概多少？',
  '这个价格含门票吗，玉龙雪山的大索道算进去没有？',
  '行程单能发我一份 PDF 吗，我打印给家里人看。',
  '如果临时改期，提前几天说比较稳妥？',
  '孩子 6 岁，儿童价是怎么算的？',
];

const AGENT_LINES = [
  '第 6 天是半日徒步，全程约 3 公里，有接驳车，强度不大。',
  '可以走，我们会把海拔上升段拆开，中间留 1 小时休息。',
  '12 月中旬还有位，我先帮您锁定名额，24 小时内确认即可。',
  '带早餐的房型每晚加 80 元，我改好报价单发您。',
  '含景区首道门票，大索道需要单独加 120 元，可选。',
  '已发到您手机绑定的邮箱，附件里还有一份打包清单。',
  '出行前 7 天可免费改期一次，7 天内按实际损失结算。',
  '6 岁以下免票，6–12 岁按成人价 6 折，含床位。',
];

interface ConversationPlan {
  no: string;
  title: string;
  /** 发起方（游客） */
  touristId: number;
  /** 接待客服；null = 还在排队（大屏「待接入」） */
  agentId: number | null;
  /** 会话状态：CLOSED 的会话不再计入接待域 */
  status: 'ACTIVE' | 'CLOSED';
  /** 创建于多少小时前（1..23），CLOSED 会话可以更早 */
  createdHoursAgo: number;
}

/**
 * 五条会话覆盖大屏的三个接待域指标：
 *   - 3 条 ACTIVE + 有 assignee → 接待中（001/002/003，均有客服话术，工作台能看到客服气泡）
 *   - 1 条 ACTIVE + 无 assignee → 待接入（005，只有游客消息，答辩时能指着说「这条正等着人接」）
 *   - 1 条 CLOSED → 今日会话数里算一条历史
 *
 * 003 曾经 agentId=null，造数据时「客服话术」的 senderId 通过 `?? touristId`
 * 回退成游客本人，导致工作台接入后 24 条消息全靠左、没有客服气泡。现配真实客服。
 */
const CONVERSATIONS: ConversationPlan[] = [
  { no: `${CONVERSATION_PREFIX}001`, title: '云南 6 日 · 咨询', touristId: 11, agentId: 1, status: 'ACTIVE', createdHoursAgo: 23 },
  { no: `${CONVERSATION_PREFIX}002`, title: '川西环线 · 咨询', touristId: 12, agentId: 20, status: 'ACTIVE', createdHoursAgo: 20 },
  { no: `${CONVERSATION_PREFIX}003`, title: '三亚亲子 · 咨询', touristId: 13, agentId: 1, status: 'ACTIVE', createdHoursAgo: 2 },
  { no: `${CONVERSATION_PREFIX}004`, title: '青海湖 · 已结束', touristId: 2, agentId: 1, status: 'CLOSED', createdHoursAgo: 18 },
  { no: `${CONVERSATION_PREFIX}005`, title: '待接入 · 咨询', touristId: 14, agentId: null, status: 'ACTIVE', createdHoursAgo: 1 },
];

const log = (message: string) => console.log(message);

async function main(): Promise<void> {
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'travel_agent_db',
    // 与 backend/src/db/connection.ts 一致：DATETIME 一律按 UTC 读写，
    // 否则 Java/前端拿到的时刻会整体偏移 8 小时，大屏的小时桶会错位。
    timezone: 'Z',
  });
  await connection.query("SET time_zone = '+00:00'");

  /** 幂等清理：只删自己造的数据，级联带走 participant / message */
  const [deleted] = await connection.query<mysql.ResultSetHeader>(
    'DELETE FROM im_conversation WHERE conversation_no LIKE ?',
    [`${CONVERSATION_PREFIX}%`],
  );
  log(`[1/4] 清理旧的演示会话：${deleted.affectedRows} 行（消息/参与人级联删除）`);

  /** 建会话 + 参与人 */
  interface BuiltConversation {
    id: number;
    plan: ConversationPlan;
    seq: number;
  }
  const built: BuiltConversation[] = [];

  for (const plan of CONVERSATIONS) {
    const [conversationResult] = await connection.query<mysql.ResultSetHeader>(
      `INSERT INTO im_conversation
         (conversation_no, conversation_type, title, created_by, assignee_id, status,
          queued_at, assigned_at, closed_at, created_at, updated_at)
       VALUES (?, 'DIRECT', ?, ?, ?, ?,
          UTC_TIMESTAMP(3) - INTERVAL ? HOUR,
          ?, ?,
          UTC_TIMESTAMP(3) - INTERVAL ? HOUR,
          UTC_TIMESTAMP(3) - INTERVAL ? HOUR)`,
      [
        plan.no,
        plan.title,
        plan.touristId,
        plan.agentId,
        plan.status,
        plan.createdHoursAgo,
        // 接待中：分配时间比排队晚 5 分钟；待接入：NULL，代表还没人接
        plan.agentId === null ? null : new Date(Date.now() - (plan.createdHoursAgo * 60 - 5) * 60_000),
        plan.status === 'CLOSED' ? new Date(Date.now() - 60 * 60_000) : null,
        plan.createdHoursAgo,
        plan.createdHoursAgo,
      ],
    );
    const conversationId = conversationResult.insertId;

    if (plan.agentId === null) {
      // 待接入：只有游客一个人，还没客服进会话来（大屏 pending 统计的就是这种）
      await connection.query(
        `INSERT INTO im_participant (conversation_id, user_id, role) VALUES (?, ?, 'OWNER')`,
        [conversationId, plan.touristId],
      );
    } else {
      await connection.query(
        `INSERT INTO im_participant (conversation_id, user_id, role) VALUES (?, ?, 'OWNER'), (?, ?, 'MEMBER')`,
        [conversationId, plan.touristId, conversationId, plan.agentId],
      );
    }

    built.push({ id: conversationId, plan, seq: 0 });
  }

  log(`[2/4] 建立会话：${built.length} 条（接待中 3 / 待接入 1 / 已关闭 1）`);

  /**
   * 造 24 小时消息。
   * 每个小时桶内把消息均匀撒在该小时的 1~58 分钟之间，避免所有消息挤在同一秒，
   * 让「最近消息」这类按时间倒序的列表看起来也自然。
   */
  let insertedMessages = 0;
  let cursor = 0;

  for (let bucket = 0; bucket < HOURLY_SHAPE.length; bucket += 1) {
    const count = HOURLY_SHAPE[bucket];
    if (count === 0) continue;

    for (let index = 0; index < count; index += 1) {
      const target = built[cursor % built.length];
      cursor += 1;
      target.seq += 1;

      // 游客先问、客服后答，交替出现。
      // 客服话术必须有真实的客服 senderId，绝不回退成 touristId——
      // 否则消息在库里全挂游客名下，工作台接入后看不到任何客服气泡。
      // 待接入会话（agentId=null）的"客服话术"也归到客服 1，保证气泡方向正确。
      const fromTourist = index % 2 === 0;
      const line = fromTourist
        ? TOURIST_LINES[(target.seq + index) % TOURIST_LINES.length]
        : AGENT_LINES[(target.seq + index) % AGENT_LINES.length];
      const senderId = fromTourist ? target.plan.touristId : target.plan.agentId ?? 1;

      // 索引 23 = 本小时 → 0 小时前；索引 0 = 24 小时前
      const hoursAgo = 23 - bucket;
      const minutesAgo = hoursAgo * 60 + Math.floor(((index + 1) * 58) / (count + 1));

      await connection.query(
        `INSERT INTO im_message
           (conversation_id, sender_id, seq, client_msg_id, content_type, content, created_at)
         VALUES (?, ?, ?, ?, 'TEXT', ?, UTC_TIMESTAMP(3) - INTERVAL ? MINUTE)`,
        [target.id, senderId, target.seq, `${target.plan.no}-${target.seq}-${senderId}`, line, minutesAgo],
      );
      insertedMessages += 1;
    }
  }

  log(`[3/4] 写入消息：${insertedMessages} 条，覆盖 24 个小时桶`);

  /** 回填会话的 last_message_seq / last_message_at，否则接台列表的顺序是乱的 */
  await connection.query(
    `UPDATE im_conversation c
        JOIN (SELECT conversation_id, MAX(seq) AS max_seq, MAX(created_at) AS last_at
                FROM im_message GROUP BY conversation_id) m
          ON m.conversation_id = c.id
        SET c.last_message_seq = m.max_seq,
            c.last_message_at  = m.last_at
      WHERE c.conversation_no LIKE ?`,
    [`${CONVERSATION_PREFIX}%`],
  );

  /** Redis 计数器：message_count 卡片读的是累计值（第 3 棒每发一条 INCR，无日切） */
  const redis = getRedis();
  let redisSynced = false;
  const [totalRows] = await connection.query<mysql.RowDataPacket[]>(
    'SELECT COUNT(*) AS total FROM im_message',
  );
  const total = Number(totalRows[0]?.total ?? 0);

  if (redis && (await waitForRedis(2000))) {
    await redis.set(redisKey('im:stat:msg'), String(total));
    redisSynced = true;
    log(`[4/4] Redis im:stat:msg = ${total}（与大屏「消息吞吐」同口径）`);
  } else {
    log('[4/4] Redis 不可用，跳过 im:stat:msg 同步（大屏会回退到当日 SQL 计数）');
  }

  /** 自检：直接复算大屏的 24 个小时桶，确认形状是对的 */
  const [verify] = await connection.query<mysql.RowDataPacket[]>(
    `SELECT FLOOR(TIMESTAMPDIFF(HOUR, created_at, UTC_TIMESTAMP())) AS hours_ago, COUNT(*) AS c
       FROM im_message GROUP BY hours_ago ORDER BY hours_ago DESC`,
  );
  const shape = new Array<number>(24).fill(0);
  for (const row of verify) {
    const ago = Number(row.hours_ago);
    if (ago >= 0 && ago <= 23) shape[23 - ago] = Number(row.c);
  }

  console.log('\n=== 自检 ===');
  console.log('24 个小时桶（旧→新）:', shape.join(', '));
  console.log('合计:', shape.reduce((sum, value) => sum + value, 0), '条');
  log(`Redis 同步: ${redisSynced ? 'ok' : 'skipped'}`);

  await connection.end();
  redis?.disconnect();
  log('\n完成。大屏无需刷新，SSE 下一拍（≤5s）即出现柱状图形状。');
}

main().catch((error: unknown) => {
  console.error('seed 失败：', error instanceof Error ? error.message : error);
  process.exit(1);
});
