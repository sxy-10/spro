/**
 * 当日演示订单（幂等）
 *
 * 解决的问题：大屏「今日订单」「今日成交额」按 UTC 日界统计，而 seedDemo.ts 的订单
 * 日期固定在 2026-12-03，跑完当天这两个数字恒为 0。答辩时四个数字里两个是 0，
 * 「数字在动」的说服力直接减半，也最容易被追问「为什么成交额是 0」。
 *
 * 口径必须与 backend/src/api/internalRouter.ts 的 dashboard-preagg 完全一致：
 *   today_orders   = COUNT(*) WHERE DATE(created_at)=UTC_DATE()
 *   today_revenue  = SUM(total_amount) WHERE DATE(created_at)=UTC_DATE()
 *                    AND status IN ('PAID','CONFIRMED','COMPLETED')
 *   pending_confirms = COUNT(*) WHERE status IN ('PENDING','PAID')   -- 全量，不限当天
 *
 * 幂等策略：订单号统一前缀 DEMO-TODAY-，每次先删自己再重建，重复执行结果一致。
 * 运行：cd backend && npx tsx scripts/seedTodayOrders.ts
 */
import 'dotenv/config';
import mysql from 'mysql2/promise';

/** 演示订单号前缀：只清理自己造的数据，不碰真实订单 */
const ORDER_NO_PREFIX = 'DEMO-TODAY-';

type DemoOrder = {
  seq: number;
  status: 'PENDING' | 'PAID' | 'CONFIRMED' | 'COMPLETED';
  travelers: number;
  /** 距当前时间多少分钟前下单，用于让列表时间错开、看起来自然 */
  minutesAgo: number;
  /** 出行日期 = 今天 + N 天 */
  travelInDays: number;
  contactName: string;
  contactPhone: string;
};

/**
 * 四笔订单覆盖大屏会用到的主要状态：
 * - PAID / CONFIRMED / COMPLETED 计入「今日成交额」
 * - PENDING / PAID 计入「待确认」
 * 刻意保留一笔 PENDING，让「待确认」有可见增量，也符合真实业务形态。
 */
const DEMO_ORDERS: DemoOrder[] = [
  { seq: 1, status: 'PAID', travelers: 2, minutesAgo: 75, travelInDays: 7, contactName: '王雅琴', contactPhone: '13811110001' },
  { seq: 2, status: 'CONFIRMED', travelers: 3, minutesAgo: 52, travelInDays: 10, contactName: '李振国', contactPhone: '13922220002' },
  { seq: 3, status: 'COMPLETED', travelers: 1, minutesAgo: 34, travelInDays: 3, contactName: '周敏', contactPhone: '13733330003' },
  { seq: 4, status: 'PENDING', travelers: 4, minutesAgo: 12, travelInDays: 14, contactName: '陈立文', contactPhone: '13644440004' },
];

(async () => {
  const c = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
  });

  try {
    await c.beginTransaction();

    // 1) 取可用的下单人：优先真实游客账号，不够则退回任意 ACTIVE 用户
    const [tourists] = await c.query<any[]>(
      `SELECT id FROM sys_user WHERE status='ACTIVE' AND username LIKE 'tourist%' ORDER BY id LIMIT 4`
    );
    let userIds: number[] = tourists.map((r) => Number(r.id));
    if (userIds.length < 4) {
      const [others] = await c.query<any[]>(
        `SELECT id FROM sys_user WHERE status='ACTIVE' ORDER BY id LIMIT 8`
      );
      userIds = others.map((r) => Number(r.id));
    }
    if (userIds.length === 0) throw new Error('没有可用的 ACTIVE 用户，先跑 seedDemo.ts');

    // 2) 取在售线路（大屏「在售线路」也读这张表，选 ON_SALE 才不会自相矛盾）
    const [products] = await c.query<any[]>(
      `SELECT id, title, base_price_rmb FROM travel_product
        WHERE status='ON_SALE' ORDER BY id LIMIT 8`
    );
    if (products.length === 0) throw new Error('没有 ON_SALE 线路，先跑 seedDemo.ts');

    // 3) 清理自己上次造的演示订单（幂等）
    const [del] = await c.query<any>(
      `DELETE FROM tour_order WHERE order_no LIKE ?`, [`${ORDER_NO_PREFIX}%`]
    );

    // 4) 重建
    const today = new Date();
    const ymd = `${today.getUTCFullYear()}${String(today.getUTCMonth() + 1).padStart(2, '0')}${String(today.getUTCDate()).padStart(2, '0')}`;
    let revenue = 0;

    for (const o of DEMO_ORDERS) {
      const product = products[(o.seq - 1) % products.length];
      const userId = userIds[(o.seq - 1) % userIds.length];
      const unitPrice = Number(product.base_price_rmb);
      const amount = Number((unitPrice * o.travelers).toFixed(2));
      const orderNo = `${ORDER_NO_PREFIX}${ymd}-${String(o.seq).padStart(2, '0')}`;

      // 时间一律用 UTC 表达式生成，避免容器时区与 UTC_DATE() 口径打架
      const paid = ['PAID', 'CONFIRMED', 'COMPLETED'].includes(o.status)
        ? 'DATE_ADD(UTC_TIMESTAMP(), INTERVAL 2 MINUTE)'
        : 'NULL';
      const confirmed = o.status === 'CONFIRMED' || o.status === 'COMPLETED'
        ? 'DATE_ADD(UTC_TIMESTAMP(), INTERVAL 5 MINUTE)'
        : 'NULL';

      await c.query(
        `INSERT INTO tour_order
           (order_no, user_id, product_id, traveler_count, total_amount, status,
            contact_name, contact_phone, created_at, paid_at, confirmed_at, travel_date)
         VALUES (?,?,?,?,?,?,?,?,
            DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? MINUTE),
            ${paid}, ${confirmed},
            DATE_ADD(UTC_DATE(), INTERVAL ? DAY))`,
        [orderNo, userId, product.id, o.travelers, amount, o.status,
         o.contactName, o.contactPhone, o.minutesAgo, o.travelInDays]
      );

      if (['PAID', 'CONFIRMED', 'COMPLETED'].includes(o.status)) revenue += amount;
      console.log(`  ${orderNo}  ${o.status.padEnd(9)} ¥${amount.toFixed(2).padStart(9)}  ${o.travelers} 人  ${product.title}`);
    }

    await c.commit();
    console.log(`\n已重建演示订单 ${DEMO_ORDERS.length} 笔（删除旧记录 ${(del as any).affectedRows ?? 0} 笔）`);
    console.log(`其中计入今日成交额：¥${revenue.toFixed(2)}`);

    // 5) 自检：用与 dashboard-preagg 完全相同的 SQL 复核，避免"以为对了"
    const [check] = await c.query<any[]>(`
      SELECT
        (SELECT COUNT(*) FROM tour_order WHERE DATE(created_at)=UTC_DATE()) AS today_orders,
        (SELECT COUNT(*) FROM tour_order WHERE status IN ('PENDING','PAID')) AS pending_confirms,
        (SELECT COALESCE(SUM(total_amount),0) FROM tour_order
          WHERE DATE(created_at)=UTC_DATE() AND status IN ('PAID','CONFIRMED','COMPLETED')) AS today_revenue,
        (SELECT COUNT(*) FROM travel_product WHERE status='ON_SALE') AS active_routes
    `);
    console.log('\n大屏四项自检（与预聚合同口径）:');
    console.log(`  在售线路 ${check[0].active_routes} / 今日订单 ${check[0].today_orders} / 待确认 ${check[0].pending_confirms} / 今日成交额 ¥${check[0].today_revenue}`);
    console.log('\n提示：大屏每 5 分钟才刷新一次快照，要看新数字请点页面上的「立即预聚合」，或等下一个周期。');
  } catch (e) {
    await c.rollback();
    console.log('失败已回滚:', (e as Error).message);
    process.exitCode = 1;
  } finally {
    await c.end();
  }
})();
