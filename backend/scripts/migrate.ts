/**
 * scripts/migrate.ts —— 数据库迁移执行器（带 schema_migrations 账本）
 *
 * 用途：按执行顺序应用 database/ 下的 DDL / DML 脚本，不依赖 mysql CLI。
 * 运行：cd backend && npx tsx scripts/migrate.ts
 *      npx tsx scripts/migrate.ts --force        忽略账本，强制全部重跑
 *      npx tsx scripts/migrate.ts --db=xxx_verify 目标库换成别的名字（用于空库回归）
 *      npx tsx scripts/migrate.ts --encrypt-fields 补齐字段加密结构并加密既有手机号
 *
 * 设计要点（2026-12-07 改造）
 *   1) 账本：每成功应用一个脚本，就向 schema_migrations 写一条
 *      (filename, checksum, status, executed_at)。重复执行时 checksum 一致直接跳过；
 *      脚本被改过则 checksum 不一致，自动重跑并更新记录。这是"真幂等"的依据。
 *   2) 逐条执行：以前整个 .sql 文件作为一条多语句查询发送，MySQL 遇到第一个错误就
 *      停止后续所有语句，导致 04 / 06 这类文件"看起来跑了、其实第 2 条之后全没跑"。
 *      现在先按分号切分（跳过注释、引号内的分号），逐条执行，单条"已存在"只跳过该条。
 *   3) 库名重定向：脚本里写死的 USE / CREATE DATABASE / TABLE_SCHEMA='travel_agent_db'
 *      统一改写为目标库，使脚本可搬到 --db 指定的空库做回归验证。
 *
 * 仍由「保护性守卫」直接跳过、不记账的三个脚本：
 *   01_schema.sql（含 DROP TABLE 全量重建）、02_seed.sql、05_rbac_schema.sql（重建授权）。
 *   它们的目标是破坏性的，守卫每次运行都实时检查，一旦记账反而会让守卫失效。
 */
import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import mysql from 'mysql2/promise';
import { fieldKey, phoneIndex, privateUsername, protectPhone, readPhone } from '../src/lib/fieldCrypto.js';

const DB_HOST = process.env.DB_HOST || '127.0.0.1';
const DB_PORT = Number(process.env.DB_PORT) || 3306;
const DB_USER = process.env.DB_USER || 'root';
const DB_PASSWORD = process.env.DB_PASSWORD || '';

const cliDb = process.argv.find((arg) => arg.startsWith('--db='));
const DB_NAME = cliDb ? cliDb.slice('--db='.length) : process.env.DB_NAME || 'travel_agent_db';
const FORCE = process.argv.includes('--force');
const USER_CENTER_ONLY = process.argv.includes('--user-center');
const NOTIFICATIONS_ONLY = process.argv.includes('--notifications');
const ENCRYPT_FIELDS = process.argv.includes('--encrypt-fields');

/** 从当前工作目录（backend/）或仓库根目录定位 database/ */
const resolveScriptDir = (): string => {
  const candidates = [
    path.resolve(process.cwd(), '../database'),
    path.resolve(process.cwd(), 'database'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, '01_schema.sql'))) return dir;
  }
  return candidates[0];
};
const SCRIPT_DIR = resolveScriptDir();

const LEDGER_TABLE = 'schema_migrations';

/**
 * 主执行序列。顺序即依赖顺序：
 *   01 建表 → 02 种子 → 04 会话/幂等表 → 05 RBAC 基座 → 06 库存 →
 *   07_dict / 07_web_extension 扩展 → 08 权限补全 → 10 审计 → 11~13 IM
 *   → 18 平台分析权限（后置步骤另见 run()）
 */
const FILES = [
  '01_schema.sql',
  '02_seed.sql',
  '04_api_v1.sql',
  '05_rbac_schema.sql',
  '06_route_stock.sql',
  '07_dict.sql',
  '07_web_extension.sql',
  '08_rbac_complete.sql',
  '10_audit_log.sql',
  '11_im.sql',
  '12_im_perm.sql',
  '13_im_agent.sql',
  '18_platform_analytics_perm.sql',
  // S1：支付流水表（payment_record），只建表不依赖前面任何业务数据，放在序列末尾即可
  '19_payment.sql',
  // S1：订单用户侧权限码（order:add / order:query），下单/查单/支付/退款的前置条件
  '20_order_user_permissions.sql',
  // S1 补：退款审批（REFUNDING 中间态 + 审批人/时间/备注字段）
  '21_refund_approval.sql',
];
// 03_sample_queries.sql 为只读样例查询，不在迁移序列中

/** 这些错误视为「目标已存在」，跳过该条语句即可，不是失败 */
const BENIGN = [
  /ER_DB_CREATE_EXISTS/i,
  /ER_TABLE_EXISTS_ERROR/i,
  /ER_DUP_FIELDNAME/i,
  /duplicate column name/i,
  /duplicate key name/i,
  /ER_DUP_ENTRY/i,
  /ER_DUP_KEYNAME/i,
  /already exists/i,
];

/** MariaDB 等旧版本兼容：utf8mb4_0900_ai_ci 为 MySQL 8 独有排序规则 */
const sanitize = (sql: string) =>
  process.env.DB_COMPAT_COLLATION === '0'
    ? sql
    : sql.replace(/utf8mb4_0900_ai_ci/g, 'utf8mb4_general_ci');

/**
 * 按分号切分 SQL 语句：正确处理 -- 行注释、# 行注释、/* *\/ 块注释、
 * 单引号/双引号/反引号字符串（含反斜杠转义与 '' 双写）。
 */
const splitStatements = (sql: string): string[] => {
  const out: string[] = [];
  let buf = '';
  let i = 0;
  const n = sql.length;

  while (i < n) {
    const ch = sql[i];
    const next = sql[i + 1];

    // -- 行注释（MySQL 要求 -- 后面跟空白，否则是减法运算符）
    if (ch === '-' && next === '-' && (i + 2 >= n || /\s/.test(sql[i + 2]))) {
      while (i < n && sql[i] !== '\n') i++;
      buf += '\n';
      continue;
    }
    // # 行注释
    if (ch === '#') {
      while (i < n && sql[i] !== '\n') i++;
      buf += '\n';
      continue;
    }
    // /* */ 块注释
    if (ch === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      i = end === -1 ? n : end + 2;
      buf += ' ';
      continue;
    }
    // 引号字符串
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      buf += ch;
      i++;
      while (i < n) {
        const c = sql[i];
        if (c === '\\' && quote !== '`') {
          buf += c + (sql[i + 1] ?? '');
          i += 2;
          continue;
        }
        if (c === quote) {
          if (sql[i + 1] === quote) {
            buf += c + c;
            i += 2;
            continue;
          }
          buf += c;
          i++;
          break;
        }
        buf += c;
        i++;
      }
      continue;
    }
    if (ch === ';') {
      const stmt = buf.trim();
      if (stmt) out.push(stmt);
      buf = '';
      i++;
      continue;
    }
    buf += ch;
    i++;
  }
  const tail = buf.trim();
  if (tail) out.push(tail);
  return out;
};

/** 去掉 USE 语句、把建库语句与硬编码库名重定向到目标库 */
const prepareStatements = (raw: string): string[] =>
  splitStatements(sanitize(raw))
    .filter((stmt) => !/^USE\s+[`\w$]+$/i.test(stmt.trim()))
    .map((stmt) =>
      stmt
        .replace(
          /^CREATE\s+DATABASE\s+(IF\s+NOT\s+EXISTS\s+)?`?[\w$]+`?/i,
          (_m, ifNotExists: string | undefined) => `CREATE DATABASE ${ifNotExists ?? ''}\`${DB_NAME}\``,
        )
        .replace(/TABLE_SCHEMA\s*=\s*'travel_agent_db'/gi, `TABLE_SCHEMA = '${DB_NAME}'`),
    );

const checksumOf = (raw: string) => crypto.createHash('sha256').update(raw, 'utf8').digest('hex');

// ---------------------------------------------------------------------------
// 账本
// ---------------------------------------------------------------------------

const ensureLedger = async (conn: mysql.Connection) => {
  await conn.query(
    `CREATE TABLE IF NOT EXISTS \`${LEDGER_TABLE}\` (
      filename    VARCHAR(128)    NOT NULL                COMMENT '脚本文件名',
      checksum    CHAR(64)        NOT NULL                COMMENT '脚本原文 SHA-256，用于检出脚本变更',
      status      ENUM('APPLIED','SKIPPED','FAILED') NOT NULL DEFAULT 'APPLIED'
                                                          COMMENT 'APPLIED=已执行 SKIPPED=目标已存在 FAILED=中断',
      executions  INT UNSIGNED    NOT NULL DEFAULT 1      COMMENT '累计执行次数',
      applied_at  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '最近一次执行时间',
      note        VARCHAR(255)        NULL                COMMENT '跳过/失败原因',
      PRIMARY KEY (filename)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='迁移账本：一个脚本一条记录'`,
  );
};

type LedgerRow = {
  filename: string;
  checksum: string;
  status: 'APPLIED' | 'SKIPPED' | 'FAILED';
  executions: number;
  applied_at: Date;
  note: string | null;
};

const readLedger = async (conn: mysql.Connection, filename: string): Promise<LedgerRow | null> => {
  const [rows] = await conn.query<mysql.RowDataPacket[]>(
    'SELECT * FROM ?? WHERE filename = ? LIMIT 1',
    [LEDGER_TABLE, filename],
  );
  return (rows[0] as LedgerRow | undefined) ?? null;
};

const writeLedger = async (
  conn: mysql.Connection,
  filename: string,
  checksum: string,
  status: 'APPLIED' | 'SKIPPED' | 'FAILED',
  note: string | null,
) => {
  await conn.query(
    `INSERT INTO \`${LEDGER_TABLE}\` (filename, checksum, status, executions, note)
     VALUES (?, ?, ?, 1, ?) AS new
     ON DUPLICATE KEY UPDATE
       checksum   = new.checksum,
       status     = new.status,
       executions = \`${LEDGER_TABLE}\`.executions + 1,
       applied_at = CURRENT_TIMESTAMP,
       note       = new.note`,
    [filename, checksum, status, note],
  );
};

/** 账本判定：checksum 一致且上次不是 FAILED 就跳过 */
const shouldSkip = async (
  conn: mysql.Connection,
  filename: string,
  checksum: string,
): Promise<boolean> => {
  if (FORCE) return false;
  const row = await readLedger(conn, filename);
  if (!row) return false;
  if (row.status === 'FAILED') {
    console.log(`[migrate] ${filename} 上次执行失败，本次重试`);
    return false;
  }
  if (row.checksum !== checksum) {
    console.log(
      `[migrate] ${filename} 脚本内容已变更（${row.checksum.slice(0, 8)} → ${checksum.slice(0, 8)}），重新执行`,
    );
    return false;
  }
  console.log(
    `[migrate] ${filename} 跳过（账本 ${row.status}，已执行 ${row.executions} 次，${checksum.slice(0, 8)}）`,
  );
  return true;
};

// ---------------------------------------------------------------------------
// 通用执行器
// ---------------------------------------------------------------------------

/**
 * 逐条执行一个 .sql 文件。
 * 单条语句报「已存在」只跳过该条、继续往下跑——这是与旧版最大的区别：
 * 旧版整文件一条多语句查询，第一个 dup column 就让文件后半段全部不执行。
 */
const applyFile = async (conn: mysql.Connection, file: string, stopBefore?: string) => {
  const source = fs.readFileSync(path.join(SCRIPT_DIR, file), 'utf8');
  const end = stopBefore === undefined ? source.length : source.indexOf(stopBefore);
  if (end < 0) throw new Error(`[migrate] ${file} 缺少分隔标记 ${stopBefore}`);
  const raw = source.slice(0, end);
  const migrationName = stopBefore === undefined ? file : `${file}:schema`;
  const checksum = checksumOf(raw);
  if (await shouldSkip(conn, migrationName, checksum)) return;

  const statements = prepareStatements(raw);
  let executed = 0;
  let benign = 0;

  for (const stmt of statements) {
    try {
      await conn.query(stmt);
      executed++;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (BENIGN.some((re) => re.test(msg))) {
        benign++;
        continue;
      }
      await writeLedger(conn, migrationName, checksum, 'FAILED', msg.slice(0, 250));
      console.error(`[migrate] ${file} 中断于：${msg.trim()}`);
      console.error(`[migrate] 失败语句：${stmt.slice(0, 200)}`);
      throw err;
    }
  }

  const status = executed === 0 && benign > 0 ? 'SKIPPED' : 'APPLIED';
  await writeLedger(
    conn,
    migrationName,
    checksum,
    status,
    benign ? `良性跳过 ${benign} 条已存在语句` : null,
  );
  console.log(
    `[migrate] ${file} ✔ 执行 ${executed} 条${benign ? `，跳过 ${benign} 条已存在` : ''}（${status}）`,
  );
};

// ---------------------------------------------------------------------------
// 需要特殊处理的脚本
// ---------------------------------------------------------------------------

/**
 * 09_stock_version.sql —— 原文使用 `ADD COLUMN IF NOT EXISTS`，MySQL 8 不支持。
 * 先按原文试跑；失败则走兼容路径：查 information_schema 判存再逐列补。
 */
const apply09StockVersion = async (conn: mysql.Connection) => {
  const file = '09_stock_version.sql';
  const raw = fs.readFileSync(path.join(SCRIPT_DIR, file), 'utf8');
  const checksum = checksumOf(raw);
  if (await shouldSkip(conn, file, checksum)) return;

  let note: string;
  try {
    for (const stmt of prepareStatements(raw)) await conn.query(stmt);
    note = '原文直接执行';
  } catch {
    // 注意：version / seckill_* 属于 route_stock，req_id 属于 tour_order，
    // 必须分别取列清单。旧版统一用 route_stock 的列判断 req_id，导致重跑必报 1060。
    const [stockCols] = await conn.query<mysql.RowDataPacket[]>(
      `SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'route_stock'`,
      [DB_NAME],
    );
    const [orderCols] = await conn.query<mysql.RowDataPacket[]>(
      `SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'tour_order'`,
      [DB_NAME],
    );
    const hasStock = (name: string) => stockCols.some((c) => String(c.name) === name);
    const hasOrder = (name: string) => orderCols.some((c) => String(c.name) === name);
    const stmts: string[] = [];
    if (!hasStock('version'))
      stmts.push(
        "ALTER TABLE route_stock ADD COLUMN version INT UNSIGNED NOT NULL DEFAULT 0 COMMENT '乐观锁版本号'",
      );
    if (!hasStock('seckill_total_seats'))
      stmts.push(
        "ALTER TABLE route_stock ADD COLUMN seckill_total_seats INT UNSIGNED NOT NULL DEFAULT 0 COMMENT '秒杀总名额'",
      );
    if (!hasStock('seckill_sold_seats'))
      stmts.push(
        "ALTER TABLE route_stock ADD COLUMN seckill_sold_seats INT UNSIGNED NOT NULL DEFAULT 0 COMMENT '秒杀已售名额'",
      );
    if (!hasOrder('req_id'))
      stmts.push(
        "ALTER TABLE tour_order ADD COLUMN req_id VARCHAR(64) NULL COMMENT '秒杀请求ID（幂等键）'",
      );

    const [keys] = await conn.query<mysql.RowDataPacket[]>(
      `SELECT CONSTRAINT_NAME AS name FROM information_schema.TABLE_CONSTRAINTS
        WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'tour_order' AND CONSTRAINT_TYPE = 'UNIQUE'`,
      [DB_NAME],
    );
    if (!keys.some((k) => String(k.name) === 'uk_order_req')) {
      stmts.push('ALTER TABLE tour_order ADD UNIQUE KEY uk_order_req (req_id)');
    }
    for (const stmt of stmts) {
      try {
        await conn.query(stmt);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!BENIGN.some((re) => re.test(msg))) throw err;
      }
    }

    // 种子：只在不存在时补一条秒杀库存（2026-12-01 / 线路 1）
    // 若线路 1 不存在会触发外键错误，属演示数据缺失，降级为告警不阻断迁移
    try {
      await conn.query(
        `INSERT INTO route_stock (route_id, travel_date, total_seats, locked_seats, sold_seats, version, seckill_total_seats, seckill_sold_seats)
         SELECT 1, '2026-12-01', 50, 0, 0, 0, 10, 0 WHERE NOT EXISTS
           (SELECT 1 FROM (SELECT 1 FROM route_stock WHERE route_id = 1 AND travel_date = '2026-12-01') x)`,
      );
    } catch (err: unknown) {
      console.warn(
        `[migrate] 09_stock_version.sql 种子行未插入（线路 1 可能不存在）：${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
    note = `兼容路径：按需补列 ${stmts.length} 条`;
  }

  await writeLedger(conn, file, checksum, 'APPLIED', note);
  console.log(`[migrate] ${file} ✔（${note}）`);
};

/**
 * 14_logs.sql —— 文件末尾的 ALTER 用了 MySQL 不支持的批量写法，
 * 因此只执行 CREATE 部分，列缺失交给 ensureColumns 补。
 */
const apply14Logs = async (conn: mysql.Connection) => {
  const file = '14_logs.sql';
  const raw = fs.readFileSync(path.join(SCRIPT_DIR, file), 'utf8');
  const checksum = checksumOf(raw);
  if (await shouldSkip(conn, file, checksum)) return;

  const statements = prepareStatements(raw).filter(
    (stmt) => !/^ALTER\s+TABLE\s+sys_audit_log/i.test(stmt.trim()),
  );
  for (const stmt of statements) {
    try {
      await conn.query(stmt);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!BENIGN.some((re) => re.test(msg))) {
        await writeLedger(conn, file, checksum, 'FAILED', msg.slice(0, 250));
        throw err;
      }
    }
  }
  await ensureColumns(conn, 'sys_audit_log', [
    { name: 'client_ip', definition: 'VARCHAR(45) NULL' },
    { name: 'ua', definition: 'VARCHAR(500) NULL' },
    { name: 'result', definition: 'VARCHAR(16) NULL' },
  ]);
  await writeLedger(conn, file, checksum, 'APPLIED', 'CREATE 部分 + audit 列补全');
  console.log(`[migrate] ${file} ✔`);
};

/**
 * 15_seckill_window.sql —— 单条 ALTER 同时加 3 列 + 1 索引，
 * 只要其中一列已存在整条就失败（1060），所以拆成 ensureColumns + 索引判存。
 */
const apply15SeckillWindow = async (conn: mysql.Connection) => {
  const file = '15_seckill_window.sql';
  const raw = fs.readFileSync(path.join(SCRIPT_DIR, file), 'utf8');
  const checksum = checksumOf(raw);
  if (await shouldSkip(conn, file, checksum)) return;

  await ensureColumns(conn, 'route_stock', [
    { name: 'seckill_start_at', definition: 'DATETIME(3) NULL' },
    { name: 'seckill_end_at', definition: 'DATETIME(3) NULL' },
    { name: 'seckill_enabled', definition: 'TINYINT(1) NOT NULL DEFAULT 1' },
  ]);
  const [indexes] = await conn.query<mysql.RowDataPacket[]>(
    `SELECT INDEX_NAME AS name FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'route_stock' AND INDEX_NAME = 'idx_seckill_window'`,
    [DB_NAME],
  );
  if (!indexes.length) {
    await conn.query(
      'ALTER TABLE route_stock ADD INDEX idx_seckill_window (seckill_enabled, seckill_start_at, seckill_end_at)',
    );
  }
  await writeLedger(conn, file, checksum, 'APPLIED', '按列/索引判存补齐');
  console.log(`[migrate] ${file} ✔`);
};

/**
 * 06 重跑会被「route_stock 已存在」跳过，导致 tour_order 缺锁位列。
 * 这是兜底，每次运行都执行（仅两条 information_schema 查询，代价可忽略），故意不记账。
 */
const ensureOrderStockColumns = async (conn: mysql.Connection) => {
  const [cols] = await conn.query<mysql.RowDataPacket[]>(
    `SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'tour_order'`,
    [DB_NAME],
  );
  const has = (name: string) => cols.some((c) => String(c.name) === name);
  if (!has('is_stock_locked')) {
    await conn.query('ALTER TABLE tour_order ADD COLUMN is_stock_locked BOOLEAN NOT NULL DEFAULT FALSE');
    console.log('[migrate] 补列 tour_order.is_stock_locked ✔');
  }
  if (!has('expires_at')) {
    await conn.query('ALTER TABLE tour_order ADD COLUMN expires_at DATETIME NULL');
    console.log('[migrate] 补列 tour_order.expires_at ✔');
  }
  const [idx] = await conn.query<mysql.RowDataPacket[]>(
    `SELECT INDEX_NAME AS name FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'tour_order' AND INDEX_NAME = 'idx_order_expiry'`,
    [DB_NAME],
  );
  if (!idx.length) {
    await conn.query(
      'ALTER TABLE tour_order ADD INDEX idx_order_expiry (status, is_stock_locked, expires_at)',
    );
    console.log('[migrate] 补索引 tour_order.idx_order_expiry ✔');
  }
};

const ensureColumns = async (
  conn: mysql.Connection,
  table: string,
  columns: Array<{ name: string; definition: string }>,
) => {
  const [existing] = await conn.query<mysql.RowDataPacket[]>(
    `SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?`,
    [DB_NAME, table],
  );
  const names = new Set(existing.map((column) => String(column.name)));
  for (const column of columns) {
    if (!names.has(column.name)) {
      await conn.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${column.name}\` ${column.definition}`);
      console.log(`[migrate] 补列 ${table}.${column.name} ✔`);
    }
  }
};

const tableExists = async (conn: mysql.Connection, table: string): Promise<boolean> => {
  const [rows] = await conn.query<mysql.RowDataPacket[]>(
    'SELECT 1 FROM information_schema.tables WHERE table_schema = ? AND table_name = ? LIMIT 1',
    [DB_NAME, table],
  );
  return rows.length > 0;
};

async function encryptStoredPhones(conn: mysql.Connection) {
  const fields = [
    { table: 'sys_user', column: 'phone', username: true, lookup: 'phone_lookup' },
    { table: 'tour_order', column: 'contact_phone', lookup: 'contact_phone_lookup' },
    { table: 'tour_team_member', column: 'member_phone' }
  ];
  for (const table of ['sys_user', 'tour_order']) {
    if (!(await tableExists(conn, table))) throw new Error(`字段加密迁移需要基础表 ${table}`);
  }
  const available = await tableExists(conn, 'tour_team_member') ? fields : fields.slice(0, 2);
  // Check every encrypted value and detect plaintext/ciphertext duplicates before any update.
  const accountPhones = new Set<string>();
  for (const { table, column } of available) {
    let cursor = '0';
    for (;;) {
      const [rows] = await conn.query<mysql.RowDataPacket[]>(
        'SELECT CAST(id AS CHAR) AS id, ?? AS phone FROM ?? WHERE id>? AND ?? IS NOT NULL ORDER BY id LIMIT 500',
        [column, table, cursor, column]
      );
      for (const row of rows) {
        const index = phoneIndex(readPhone(row.phone));
        if (table === 'sys_user' && index) {
          if (accountPhones.has(index)) throw new Error('存在重复的账号手机号，请先处理重复账号');
          accountPhones.add(index);
        }
      }
      if (rows.length < 500) break;
      cursor = rows[rows.length - 1].id;
    }
  }
  await applyFile(conn, '41_sensitive_fields.sql');
  for (const { table, column, username, lookup } of available) {
    let total = 0;
    let cursor = '0';
    for (;;) {
      await conn.beginTransaction();
      try {
        const [rows] = await conn.query<mysql.RowDataPacket[]>(
          `SELECT CAST(id AS CHAR) AS id, ?? AS phone${username ? ',username' : ''}
           FROM ?? WHERE id>? AND ?? IS NOT NULL ORDER BY id LIMIT 100 FOR UPDATE`,
          [column, table, cursor, column]
        );
        for (const row of rows) {
          const plain = readPhone(row.phone);
          if (row.phone !== plain) continue;
          const changes: Record<string, string | null> = { [column]: protectPhone(plain) };
          if (lookup) changes[lookup] = phoneIndex(plain);
          if (username) changes.username = privateUsername(row.username, plain);
          await conn.query('UPDATE ?? SET ? WHERE id=?', [table, changes, row.id]);
          total++;
        }
        await conn.commit();
        if (rows.length < 100) break;
        cursor = rows[rows.length - 1].id;
      } catch (error) {
        await conn.rollback();
        throw error;
      }
    }
    console.log(`[migrate] ${table}.${column} 已加密 ${total} 行`);
  }
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

const run = async () => {
  if (process.env.DB_PASSWORD === undefined) {
    console.error('[migrate] 未读取到 DB_PASSWORD（.env 缺失或未加载），请先配置 backend/.env');
    process.exit(1);
  }
  if (!DB_PASSWORD) console.warn('[migrate] DB_PASSWORD 为空（本机 root 无密码场景）');
  if (FORCE) console.warn('[migrate] --force：忽略账本，全部脚本重跑');

  const conn = await mysql.createConnection({
    host: DB_HOST,
    port: DB_PORT,
    user: DB_USER,
    password: DB_PASSWORD,
    multipleStatements: true,
  });

  try {
    if (ENCRYPT_FIELDS) {
      if (!fieldKey()) throw new Error('--encrypt-fields 需要配置 FIELD_ENCRYPTION_KEY');
      await conn.query('USE ??', [DB_NAME]);
      await ensureLedger(conn);
      await encryptStoredPhones(conn);
      return;
    }
    if (NOTIFICATIONS_ONLY) {
      await conn.query('USE ??', [DB_NAME]);
      await ensureLedger(conn);
      await ensureOrderStockColumns(conn);
      await applyFile(conn, '09_fix_seckill_permission.sql');
      await applyFile(conn, '19_payment.sql');
      await applyFile(conn, '21_refund_approval.sql');
      await applyFile(conn, '22_seckill_activity.sql', '-- 演示场次：');
      await applyFile(conn, '23_notification.sql');
      await applyFile(conn, '26_user_center.sql');
      await applyFile(conn, '30_notification_history.sql');
      return;
    }
    if (USER_CENTER_ONLY) {
      await conn.query('USE ??', [DB_NAME]);
      for (const table of ['sys_user', 'sys_role', 'sys_permission', 'sys_role_permission', 'user_favorite', 'tour_order', 'chat_message']) {
        if (!(await tableExists(conn, table))) throw new Error(`S2 requires the existing ${table} table`);
      }
      await ensureLedger(conn);
      await applyFile(conn, '23_notification.sql');
      await applyFile(conn, '26_user_center.sql');
      await applyFile(conn, '27_place_subscriptions.sql');
      return;
    }
    const collation = process.env.DB_COMPAT_COLLATION === '0' ? 'utf8mb4_0900_ai_ci' : 'utf8mb4_general_ci';
    await conn.query(`CREATE DATABASE IF NOT EXISTS ?? DEFAULT CHARACTER SET utf8mb4 COLLATE ${collation}`, [
      DB_NAME,
    ]);
    await conn.query(`USE ??`, [DB_NAME]);
    await ensureLedger(conn);
    console.log(`[migrate] 目标库 ${DB_NAME}，账本 ${LEDGER_TABLE} 就绪`);

    for (const file of FILES) {
      // 破坏性脚本保持实时守卫，不依赖账本（否则守卫会被账本"冻住"）
      if (file === '01_schema.sql' && (await tableExists(conn, 'sys_user'))) {
        console.log('[migrate] 01_schema.sql 检测到现有用户表，跳过破坏性初始化');
        continue;
      }
      if (file === '02_seed.sql' && (await tableExists(conn, 'sys_user'))) {
        const [users] = await conn.query<mysql.RowDataPacket[]>('SELECT COUNT(*) AS count FROM sys_user');
        if (Number(users[0].count) > 0) {
          console.log('[migrate] 02_seed.sql 检测到已有用户数据，跳过演示数据导入');
          continue;
        }
      }
      if (file === '05_rbac_schema.sql' && (await tableExists(conn, 'sys_role'))) {
        console.log('[migrate] 05_rbac_schema.sql 检测到现有角色表，跳过会重建授权数据的初始化');
        continue;
      }
      await applyFile(conn, file);
    }

    // 后置步骤：依赖前面建好的表结构，顺序不可调换
    await applyFile(conn, '09_fix_seckill_permission.sql'); // order:seckill 权限码，依赖 08 的 sys_permission 数据
    await apply09StockVersion(conn); // 秒杀乐观锁列，依赖 06 的 route_stock
    await ensureOrderStockColumns(conn); // 06 被跳过时的列兜底
    await apply14Logs(conn); // 登录/操作日志表，依赖 10 的 sys_audit_log
    await apply15SeckillWindow(conn); // 秒杀时间窗列，依赖 09 的 route_stock
    await applyFile(conn, '16_fix_seckill_enabled.sql'); // 依赖 15 的 seckill_start_at / seckill_end_at
    await applyFile(conn, '17_search_sync.sql'); // 搜索 outbox / 日志 / 压测 / 同步状态
    // 22 的演示场次写入依赖 09 的 version 和 15 的秒杀时间窗。
    await applyFile(conn, '22_seckill_activity.sql');
    await applyFile(conn, '23_notification.sql');
    await applyFile(conn, '24_chat_attachment.sql');
    await applyFile(conn, '26_user_center.sql');
    await applyFile(conn, '27_place_subscriptions.sql');
    // S3：给 AGENCY_ADMIN 补 itinerary:plan:* 授权（B 端 AI 规划页透传 /v1/plans 的前置）
    await applyFile(conn, '28_agency_plan_permission.sql');
    // S4：补 comment:add 权限码（景点评价提交，两段码只能建成 MENU，见脚本头注释）
    await applyFile(conn, '29_fix_comment_permission.sql');
    await applyFile(conn, '30_notification_history.sql');
    if (fieldKey()) await encryptStoredPhones(conn);
    else await applyFile(conn, '41_sensitive_fields.sql');

    const [tables] = await conn.query<mysql.RowDataPacket[]>(
      'SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = ?',
      [DB_NAME],
    );
    const [ledger] = await conn.query<mysql.RowDataPacket[]>(
      `SELECT status, COUNT(*) AS n FROM \`${LEDGER_TABLE}\` GROUP BY status`,
    );
    const summary = ledger.map((row) => `${row.status}=${row.n}`).join(' ');
    console.log(`[migrate] 完成：${DB_NAME} 共 ${tables[0].n} 张表；账本 ${summary}`);
  } finally {
    await conn.end();
  }
};

run().catch((e) => {
  console.error('[migrate] 中止：', e instanceof Error ? e.message : e);
  process.exit(1);
});
