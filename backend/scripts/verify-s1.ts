/** S1 迁移后自检：确认秒杀字段、通知表、附件表、权限码都存在。 */
import 'dotenv/config';
import { pool } from '../src/db/connection.js';

const checks: Array<{ name: string; sql: string; expect: (rows: any[]) => boolean }> = [
  {
    name: 'route_stock 秒杀字段齐全',
    sql: `SHOW COLUMNS FROM route_stock WHERE Field IN
      ('seckill_total_seats','seckill_sold_seats','seckill_start_at','seckill_end_at',
       'seckill_enabled','seckill_price_rmb','seckill_per_user_limit','seckill_title')`,
    expect: (rows) => rows.length === 8
  },
  {
    name: 'tour_order 秒杀来源/单价字段',
    sql: `SHOW COLUMNS FROM tour_order WHERE Field IN ('order_source','unit_price_rmb')`,
    expect: (rows) => rows.length === 2
  },
  {
    name: 'user_notification 表存在',
    sql: `SHOW TABLES LIKE 'user_notification'`,
    expect: (rows) => rows.length === 1
  },
  {
    name: 'chat_attachment 表存在',
    sql: `SHOW TABLES LIKE 'chat_attachment'`,
    expect: (rows) => rows.length === 1
  },
  {
    name: '秒杀权限码已建并授权',
    sql: `SELECT p.code, COUNT(rp.role_id) AS roles
            FROM sys_permission p
            LEFT JOIN sys_role_permission rp ON rp.permission_id = p.id
           WHERE p.code LIKE 'seckill:activity%'
           GROUP BY p.code`,
    expect: (rows) => rows.length === 3
      && rows.filter((row) => row.code !== 'seckill:activity').every((row) => Number(row.roles) > 0)
  },
  {
    name: '演示秒杀场次已写入',
    sql: `SELECT COUNT(*) AS total FROM route_stock WHERE seckill_total_seats > 0`,
    expect: (rows) => Number(rows[0]?.total) >= 3
  }
];

const failed: string[] = [];
async function main() {
  for (const check of checks) {
    const [rows] = await pool.query(check.sql);
    const ok = check.expect(rows as any[]);
    console.log(`${ok ? 'PASS' : 'FAIL'} ${check.name} -> ${JSON.stringify(rows)}`);
    if (!ok) failed.push(check.name);
  }
  await pool.end();
  if (failed.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
  pool.end().catch(() => undefined);
});
