/**
 * 棒3 · binlog 订阅器（Canal 订阅的轻量等价实现）
 *
 * 课程/本机环境没有 Canal Server 时，用这个订阅器完成同一件事：
 * 记住上次读到的位点（checkpoint：binlog 文件 + 偏移），定时用 mysqlbinlog
 * 从位点开始拉取新增的 RowChange，解析成 { INSERT/UPDATE/DELETE, 表, 变更列 } 事件，
 * 写进结构化日志（logs/node.log，随后被 Logstash 收进 ELK，可在 Kibana 按事件检索）。
 *
 * 生产部署路径见 deploy/canal/：启用 docker-compose.canal.yml 的 canal-server 后，
 * Canal 消费到的 RowChange JSON 与这里 parse 出的事件结构同源（after/before 镜像一致）。
 */

import fs from 'node:fs';
import path from 'node:path';
import type { Pool } from 'mysql2/promise';
import { logger } from '../lib/logger.js';
import { displayValue, parseMysqlbinlogOutput, type RowChange } from './parser.js';
import { runMysqlbinlog } from './reader.js';
import {
  getMasterStatus,
  listBinaryLogs,
  tableFilterMatches,
  type DbConnectionInfo,
} from './recovery.js';

export interface BinlogCheckpoint {
  file: string;
  position: number;
  updatedAt: string;
}

export interface BinlogChangeEvent {
  event: 'binlog.change';
  binlogFile: string;
  position?: number;
  timestamp?: string;
  type: RowChange['type'];
  schema: string;
  table: string;
  /** 变更前镜像（UPDATE/DELETE） */
  before?: Record<string, string>;
  /** 变更后镜像（INSERT/UPDATE） */
  after?: Record<string, string>;
}

export interface SubscriberOptions {
  info: DbConnectionInfo;
  checkpointFile: string;
  /** 只订阅这些表（schema.table 或 schema.*）；不传则全部业务表 */
  tables?: string[];
  /** 忽略已有 checkpoint，从现存最早 binlog 的开头读（会把历史全吐出来，慎用） */
  fromStart?: boolean;
}

export interface PollResult {
  checkpoint: BinlogCheckpoint;
  events: BinlogChangeEvent[];
  filesRead: string[];
}

function readCheckpoint(file: string): BinlogCheckpoint | null {
  try {
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as BinlogCheckpoint;
    if (typeof parsed.file === 'string' && Number.isFinite(parsed.position)) return parsed;
    return null;
  } catch {
    return null;
  }
}

function writeCheckpoint(file: string, checkpoint: BinlogCheckpoint): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(checkpoint, null, 2), 'utf8');
}

function toRecord(values: RowChange['after'], columns?: Map<number, string>): Record<string, string> | undefined {
  if (!values || values.length === 0) return undefined;
  const record: Record<string, string> = {};
  for (const value of values) {
    const name = columns?.get(value.index) ?? `@${value.index}`;
    record[name] = displayValue(value.raw, 120);
  }
  return record;
}

export class BinlogSubscriber {
  private columnCache = new Map<string, Map<number, string>>();

  constructor(private readonly options: SubscriberOptions) {}

  private async loadColumns(pool: Pool, schema: string, table: string): Promise<Map<number, string>> {
    const key = `${schema}.${table}`;
    const cached = this.columnCache.get(key);
    if (cached) return cached;
    const [rows] = await pool.query(
      `SELECT COLUMN_NAME, ORDINAL_POSITION FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION`,
      [schema, table]
    );
    const map = new Map<number, string>();
    for (const row of rows as Array<{ COLUMN_NAME: string; ORDINAL_POSITION: number }>) {
      map.set(Number(row.ORDINAL_POSITION), String(row.COLUMN_NAME));
    }
    this.columnCache.set(key, map);
    return map;
  }

  /** 拉取一次：从上次位点读到当前 master 位点，返回新事件并推进 checkpoint */
  async pollOnce(pool: Pool): Promise<PollResult> {
    const { info, checkpointFile, tables, fromStart } = this.options;
    const master = await getMasterStatus(pool);
    const logs = await listBinaryLogs(pool);
    if (logs.length === 0) throw new Error('没有可用的 binlog 文件');

    const stored = fromStart ? null : readCheckpoint(checkpointFile);
    let start: { file: string; position: number };
    if (fromStart) {
      start = { file: logs[0], position: 4 };
    } else if (stored && logs.includes(stored.file)) {
      start = { file: stored.file, position: stored.position };
    } else {
      // 首次启动（或旧 binlog 已被清理）：从当前最新位点开始订阅，不重放历史
      start = { file: master.file, position: master.position };
    }

    const currentCheckpoint: BinlogCheckpoint = { file: master.file, position: master.position, updatedAt: new Date().toISOString() };
    if (start.file === master.file && start.position >= master.position) {
      writeCheckpoint(checkpointFile, currentCheckpoint);
      return { checkpoint: currentCheckpoint, events: [], filesRead: [] };
    }

    const startIndex = logs.indexOf(start.file);
    const endIndex = logs.indexOf(master.file);
    const slice = startIndex >= 0 && endIndex >= startIndex ? logs.slice(startIndex, endIndex + 1) : [master.file];

    const events: BinlogChangeEvent[] = [];
    const filesRead: string[] = [];
    for (const file of slice) {
      const isFirst = file === slice[0];
      const isLast = file === slice[slice.length - 1];
      const output = await runMysqlbinlog({
        host: info.host,
        port: info.port,
        user: info.user,
        password: info.password,
        files: [file],
        startPosition: isFirst ? start.position : undefined,
        stopPosition: isLast ? master.position : undefined,
      });
      filesRead.push(file);
      const parsed = parseMysqlbinlogOutput(output, { binlogFile: file });
      for (const change of parsed.changes) {
        if (!tableFilterMatches(tables, change.schema, change.table)) continue;
        if (!/^[A-Za-z0-9_]+$/.test(change.schema) || !/^[A-Za-z0-9_]+$/.test(change.table)) continue;
        const columns = await this.loadColumns(pool, change.schema, change.table);
        const event: BinlogChangeEvent = {
          event: 'binlog.change',
          binlogFile: file,
          position: change.position,
          timestamp: change.timestamp,
          type: change.type,
          schema: change.schema,
          table: change.table,
          before: change.type === 'INSERT' ? undefined : toRecord(change.before, columns),
          after: change.type === 'DELETE' ? undefined : toRecord(change.after, columns),
        };
        events.push(event);
      }
    }

    writeCheckpoint(checkpointFile, currentCheckpoint);
    for (const event of events) {
      logger.info(event, `binlog ${event.type} ${event.schema}.${event.table}`);
    }
    return { checkpoint: currentCheckpoint, events, filesRead };
  }
}