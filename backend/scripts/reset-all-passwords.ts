/**
 * 一次性运维脚本：把 sys_user 全表密码统一重置为指定明文（默认 88888888）
 *
 * 用法：cd backend && npx tsx scripts/reset-all-passwords.ts [明文]
 * 说明：BCRYPT_SALT_ROUNDS 与登录链路一致（bcryptjs），改完直接用手机号+新密码登录即可。
 */
import 'dotenv/config';
import mysql from 'mysql2/promise';
import bcrypt from 'bcryptjs';

const plain = process.argv[2] ?? '88888888';
const rounds = Number(process.env.BCRYPT_SALT_ROUNDS ?? 10);

async function main() {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST ?? '127.0.0.1',
    port: Number(process.env.DB_PORT ?? 3306),
    user: process.env.DB_USER ?? 'root',
    password: process.env.DB_PASSWORD ?? '',
    database: process.env.DB_NAME ?? 'travel_agent_db'
  });

  const passwordHash = await bcrypt.hash(plain, rounds);

  const [before] = await conn.query<mysql.RowDataPacket[]>(
    `SELECT COUNT(*) AS total FROM sys_user WHERE status<>'DELETED'`);
  const [result] = await conn.query<mysql.ResultSetHeader>(
    `UPDATE sys_user SET password_hash=? WHERE status<>'DELETED'`, [passwordHash]);

  // 抽 3 个账号直接比对，确认新密文可用（避免改完登录才发现 rounds 对不上）
  const [sample] = await conn.query<mysql.RowDataPacket[]>(
    `SELECT id, username, phone, password_hash FROM sys_user WHERE status<>'DELETED' ORDER BY id LIMIT 3`);
  const verified: Array<{ account: string; ok: boolean }> = [];
  for (const row of sample) {
    verified.push({ account: String(row.phone ?? row.username ?? row.id), ok: await bcrypt.compare(plain, String(row.password_hash)) });
  }

  console.log(JSON.stringify({
    users: Number(before[0]?.total ?? 0),
    updated: result.affectedRows,
    rounds,
    verified
  }, null, 2));
  await conn.end();
}

main().catch((error) => { console.error(error); process.exit(1); });
