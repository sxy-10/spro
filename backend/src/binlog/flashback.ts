/**
 * 棒3 · 基于 binlog 的数据库恢复（flashback / 反向 SQL 生成）
 *
 * 原理：MySQL 开启 `binlog_format=ROW` + `binlog_row_image=FULL` 后，binlog 里的
 * Update_rows / Delete_rows / Write_rows 事件包含完整 before/after 行镜像。
 * 把区间内的事件**倒序**翻译成反向 DML，就能把误删/误改的数据恢复回去：
 *
 *   binlog INSERT  → 反向 DELETE（按主键定位）
 *   binlog DELETE  → 反向 INSERT（整行原值写回）
 *   binlog UPDATE  → 反向 UPDATE（SET 改回 before，WHERE 用 after 定位）
 *
 * 与 Canal 的关系：Canal 订阅的也是同一份 binlog RowChange（Canal 的 data/old 数组
 * 就是这里的 after/before 镜像）；直接解析 mysqlbinlog 输出不依赖额外中间件，
 * 课程环境一条命令即可演示「删数据 → 按日志恢复」。
 */

import type { ColumnValue, RowChange } from './parser.js';
import { toSqlLiteral } from './parser.js';

export interface TableColumn {
  /** 列在表中的序号（1 开始，对应 mysqlbinlog 的 @N） */
  ordinal: number;
  name: string;
  isPrimaryKey: boolean;
}

export interface TableMeta {
  schema: string;
  table: string;
  columns: TableColumn[];
}

export interface FlashbackStatement {
  /** 反向 SQL（单条，可直接执行） */
  sql: string;
  /** 原 binlog 事件的类型 */
  sourceType: RowChange['type'];
  schema: string;
  table: string;
  position?: number;
  timestamp?: string;
}

export interface FlashbackSummary {
  insertEvents: number;
  updateEvents: number;
  deleteEvents: number;
  statements: number;
  skippedTables: string[];
}

export interface FlashbackResult {
  statements: FlashbackStatement[];
  summary: FlashbackSummary;
}

export interface FlashbackOptions {
  /** 只处理这些表（schema.table），不给则处理全部能查到元数据的表 */
  onlyTables?: string[];
  /** 允许对没有主键的表生成反向 SQL（默认也允许，但用全部列 <=> 定位，效率低） */
  maxStatements?: number;
}

const tableKey = (schema: string, table: string): string => `${schema}.${table}`;
const quoteId = (name: string): string => '`' + name.replace(/`/g, '``') + '`';
const quoteTable = (schema: string, table: string): string => `${quoteId(schema)}.${quoteId(table)}`;

/** @N 的 N → 对应的列名（N 与 information_schema.ORDINAL_POSITION 一一对应） */
function columnOf(meta: TableMeta, value: ColumnValue): TableColumn {
  const column = meta.columns.find((item) => item.ordinal === value.index);
  if (!column) {
    throw new Error(
      `${meta.schema}.${meta.table} 的 binlog 列序号 @${value.index} 在 information_schema 中不存在` +
      `（当前表共 ${meta.columns.length} 列，可能表结构已变更或存在生成列）`
    );
  }
  return column;
}

function sortedValues(values: ColumnValue[] | undefined): ColumnValue[] {
  return [...(values ?? [])].sort((a, b) => a.index - b.index);
}

/** 用主键定位；无主键时退化为全列 <=> 定位（能处理 NULL 的安全等值判断） */
function buildWhere(meta: TableMeta, row: ColumnValue[]): string {
  const pkValues = row.filter((value) => columnOf(meta, value).isPrimaryKey);
  const locate = pkValues.length > 0 ? pkValues : row;
  return locate
    .map((value) => {
      const column = columnOf(meta, value);
      const literal = toSqlLiteral(value.raw);
      return pkValues.length > 0
        ? `${quoteId(column.name)} = ${literal}`
        : `${quoteId(column.name)} <=> ${literal}`;
    })
    .join(' AND ');
}

function buildInsert(meta: TableMeta, row: ColumnValue[]): string {
  const columns = row.map((value) => quoteId(columnOf(meta, value).name)).join(', ');
  const literals = row.map((value) => toSqlLiteral(value.raw)).join(', ');
  return `INSERT INTO ${quoteTable(meta.schema, meta.table)} (${columns}) VALUES (${literals})`;
}

function buildDelete(meta: TableMeta, row: ColumnValue[]): string {
  // LIMIT 1：binlog 的 INSERT 是一次一行，反向删除也只删这一行
  return `DELETE FROM ${quoteTable(meta.schema, meta.table)} WHERE ${buildWhere(meta, row)} LIMIT 1`;
}

function buildUpdate(meta: TableMeta, before: ColumnValue[], after: ColumnValue[]): string {
  const assignments = before
    .map((value) => `${quoteId(columnOf(meta, value).name)} = ${toSqlLiteral(value.raw)}`)
    .join(', ');
  // 定位用 after 镜像（当前行的样子）：PK 被改过时用新 PK 才能找到它
  const whereRow = after.length > 0 ? after : before;
  return `UPDATE ${quoteTable(meta.schema, meta.table)} SET ${assignments} WHERE ${buildWhere(meta, whereRow)} LIMIT 1`;
}

/**
 * 把正序的 binlog 行事件翻译成倒序的反向 SQL。
 * @param changes parseMysqlbinlogOutput 的输出（正序）
 */
export function buildFlashbackStatements(
  changes: RowChange[],
  metaByTable: Map<string, TableMeta>,
  options: FlashbackOptions = {}
): FlashbackResult {
  const allow = options.onlyTables ? new Set(options.onlyTables) : null;
  const skipped = new Set<string>();
  const statements: FlashbackStatement[] = [];
  const summary: FlashbackSummary = { insertEvents: 0, updateEvents: 0, deleteEvents: 0, statements: 0, skippedTables: [] };

  // 倒序遍历：最后发生的事件最先被撤销
  for (let i = changes.length - 1; i >= 0; i -= 1) {
    const change = changes[i];
    const key = tableKey(change.schema, change.table);
    if (allow && !allow.has(key)) continue;
    const meta = metaByTable.get(key);
    if (!meta) {
      skipped.add(key);
      continue;
    }

    let sql: string | null = null;
    if (change.type === 'INSERT') {
      summary.insertEvents += 1;
      sql = buildDelete(meta, sortedValues(change.after));
    } else if (change.type === 'DELETE') {
      summary.deleteEvents += 1;
      sql = buildInsert(meta, sortedValues(change.before));
    } else {
      summary.updateEvents += 1;
      sql = buildUpdate(meta, sortedValues(change.before), sortedValues(change.after));
    }
    if (sql) {
      statements.push({
        sql,
        sourceType: change.type,
        schema: change.schema,
        table: change.table,
        position: change.position,
        timestamp: change.timestamp,
      });
    }
    if (options.maxStatements && statements.length >= options.maxStatements) break;
  }

  summary.statements = statements.length;
  summary.skippedTables = [...skipped];
  return { statements, summary };
}