/**
 * 棒3 · 数据库恢复编排：取 binlog 列表 → 拉取区间事件 → 查表元数据 → 生成反向 SQL → 应用
 */

import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import { buildFlashbackStatements, type FlashbackResult, type TableColumn, type TableMeta } from './flashback.js';
import { parseMysqlbinlogOutput, type ParseResult, type RowChange } from './parser.js';
import { runMysqlbinlog } from './reader.js';

export interface DbConnectionInfo {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

export function dbInfoFromEnv(): DbConnectionInfo {
  return {
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'travel_agent_db',
  };
}

export async function listBinaryLogs(conn: Pool | PoolConnection): Promise<string[]> {
  const [rows] = await conn.query<RowDataPacket[]>('SHOW BINARY LOGS');
  return rows.map((row) => String(row.Log_name ?? row.log_name)).filter(Boolean);
}

export async function getMasterStatus(conn: Pool | PoolConnection): Promise<{ file: string; position: number }> {
  let rows: RowDataPacket[];
  try {
    const [result] = await conn.query<RowDataPacket[]>('SHOW MASTER STATUS');
    rows = result;
  } catch {
    // MySQL 8.4 起改名为 SHOW BINARY LOG STATUS
    const [result] = await conn.query<RowDataPacket[]>('SHOW BINARY LOG STATUS');
    rows = result;
  }
  if (rows.length === 0) {
    throw new Error('MySQL 没有开启 binlog（SHOW MASTER STATUS 为空）：请检查 log_bin=ON 与 binlog_format=ROW');
  }
  const row = rows[0];
  return { file: String(row.File ?? row.file), position: Number(row.Position ?? row.position) };
}

export async function loadTableMeta(conn: Pool | PoolConnection, tables: Array<{ schema: string; table: string }>): Promise<Map<string, TableMeta>> {
  const result = new Map<string, TableMeta>();
  for (const { schema, table } of tables) {
    const key = `${schema}.${table}`;
    if (result.has(key)) continue;
    const [rows] = await conn.query<RowDataPacket[]>(
      `SELECT COLUMN_NAME, ORDINAL_POSITION, COLUMN_KEY, EXTRA
         FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
        ORDER BY ORDINAL_POSITION`,
      [schema, table]
    );
    if (rows.length === 0) continue;
    const columns: TableColumn[] = rows.map((row) => ({
      ordinal: Number(row.ORDINAL_POSITION),
      name: String(row.COLUMN_NAME),
      isPrimaryKey: String(row.COLUMN_KEY) === 'PRI',
    }));
    result.set(key, { schema, table, columns });
  }
  return result;
}

export interface CollectOptions {
  files?: string[];
  startDatetime?: string;
  stopDatetime?: string;
  startPosition?: number;
  stopPosition?: number;
  timeoutMs?: number;
}

export interface CollectResult {
  changes: RowChange[];
  warnings: ParseResult['warnings'];
  files: string[];
}

/** 拉取并解析 binlog 区间事件；未指定 files 时读取当前全部 binlog（跨轮转也能恢复） */
export async function collectBinlogChanges(
  conn: Pool | PoolConnection,
  info: DbConnectionInfo,
  options: CollectOptions
): Promise<CollectResult> {
  const files = options.files && options.files.length > 0 ? options.files : await listBinaryLogs(conn);
  if (files.length === 0) throw new Error('没有可读的 binlog 文件');
  if (options.startPosition !== undefined && files.length > 1) {
    throw new Error('--start-position / --stop-position 只能配合单个 --binlog 文件使用');
  }
  const output = await runMysqlbinlog({
    host: info.host,
    port: info.port,
    user: info.user,
    password: info.password,
    files,
    startDatetime: options.startDatetime,
    stopDatetime: options.stopDatetime,
    startPosition: options.startPosition,
    stopPosition: options.stopPosition,
    timeoutMs: options.timeoutMs,
  });
  const parsed = parseMysqlbinlogOutput(output, { binlogFile: files.length === 1 ? files[0] : undefined });
  return { changes: parsed.changes, warnings: parsed.warnings, files };
}

/** 解析 --tables 参数：支持 db.t1,db.t2 或 db.* */
export function parseTableFilter(value: string | undefined): string[] | undefined {
  if (!value) return undefined;
  const list = value.split(',').map((item) => item.trim()).filter(Boolean);
  return list.length > 0 ? list : undefined;
}

export function tableFilterMatches(filter: string[] | undefined, schema: string, table: string): boolean {
  if (!filter) return true;
  return filter.some((item) => item === `${schema}.${table}` || item === `${schema}.*` || item === table);
}

export function buildRecovery(
  changes: RowChange[],
  metaByTable: Map<string, TableMeta>,
  onlyTables?: string[]
): FlashbackResult {
  return buildFlashbackStatements(changes, metaByTable, { onlyTables });
}

/**
 * 在一个事务里倒序执行反向 SQL。
 * 关闭当前会话的 binlog 记录（SET sql_log_bin=0），避免「恢复动作本身」又写进 binlog，
 * 否则下一次用时间区间重放时会把恢复语句再翻回去。
 */
export async function applyInTransaction(pool: Pool, statements: string[]): Promise<number> {
  const connection = await pool.getConnection();
  let binlogDisabled = false;
  try {
    try {
      await connection.query('SET sql_log_bin = 0');
      binlogDisabled = true;
    } catch {
      // 账号没有 SUPER 权限时保持 binlog 开启，仅告警（不影响恢复结果）
    }
    await connection.beginTransaction();
    let applied = 0;
    for (const sql of statements) {
      await connection.query(sql);
      applied += 1;
    }
    await connection.commit();
    return applied;
  } catch (error) {
    await connection.rollback().catch(() => undefined);
    throw error;
  } finally {
    if (binlogDisabled) {
      await connection.query('SET sql_log_bin = 1').catch(() => undefined);
    }
    connection.release();
  }
}