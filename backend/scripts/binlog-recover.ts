/**
 * scripts/binlog-recover.ts —— 据 binlog 日志恢复 MySQL 数据（flashback）
 *
 * 运行（在 backend/ 目录）：
 *   npx tsx scripts/binlog-recover.ts --since "2026-12-16 15:27:00" --until "2026-12-16 15:30:00" --tables binlog_probe.t_demo
 *   npx tsx scripts/binlog-recover.ts --since "..." --until "..." --tables binlog_probe.t_demo --apply
 *   npx tsx scripts/binlog-recover.ts --binlog LAPTOP-xxx-bin.000106 --start-position 910 --stop-position 1965 --apply
 *
 * 参数：
 *   --since / --until       时间区间（本地时间 YYYY-MM-DD HH:MM:SS，对应 mysqlbinlog --start/stop-datetime）
 *   --binlog <file>         只读指定 binlog 文件（不给则扫描所有现存 binlog，跨轮转也能恢复）
 *   --start-position N      起始事件位点（必须配合单个 --binlog）
 *   --stop-position N       结束事件位点
 *   --tables a.t1,a.t2      只恢复这些表（支持 db.*）
 *   --apply                 真正执行反向 SQL（默认只预览 dry-run）
 *   --allow-ddl             区间内出现命中目标库表的 DDL 时仍继续（默认拒绝，防止反向 SQL 跑在已变更的表结构上）
 *   --json                  输出机器可读 JSON
 */

import 'dotenv/config';
import { pool } from '../src/db/connection.js';
import {
  applyInTransaction,
  buildRecovery,
  collectBinlogChanges,
  dbInfoFromEnv,
  loadTableMeta,
  tableFilterMatches,
  type CollectOptions,
} from '../src/binlog/recovery.js';
import type { RowChange } from '../src/binlog/parser.js';

interface CliArgs {
  since?: string;
  until?: string;
  binlog?: string;
  startPosition?: number;
  stopPosition?: number;
  tables?: string[];
  apply: boolean;
  allowDdl: boolean;
  json: boolean;
  max?: number;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { apply: false, allowDdl: false, json: false };
  const valueOf = (name: string): string | undefined => {
    const index = argv.indexOf(name);
    if (index >= 0 && index + 1 < argv.length) return argv[index + 1];
    const prefixed = argv.find((item) => item.startsWith(`${name}=`));
    return prefixed ? prefixed.slice(name.length + 1) : undefined;
  };
  args.since = valueOf('--since');
  args.until = valueOf('--until');
  args.binlog = valueOf('--binlog');
  const startPosition = valueOf('--start-position');
  if (startPosition !== undefined) args.startPosition = Number(startPosition);
  const stopPosition = valueOf('--stop-position');
  if (stopPosition !== undefined) args.stopPosition = Number(stopPosition);
  const tables = valueOf('--tables');
  args.tables = tables ? tables.split(',').map((item) => item.trim()).filter(Boolean) : undefined;
  args.apply = argv.includes('--apply');
  args.allowDdl = argv.includes('--allow-ddl');
  args.json = argv.includes('--json');
  const max = valueOf('--max');
  if (max !== undefined) args.max = Number(max);
  return args;
}

function countByType(changes: RowChange[]): Record<string, number> {
  const counts: Record<string, number> = { INSERT: 0, UPDATE: 0, DELETE: 0 };
  for (const change of changes) counts[change.type] = (counts[change.type] ?? 0) + 1;
  return counts;
}

function ddlHitsTarget(message: string, args: CliArgs, changes: RowChange[]): boolean {
  if (!args.tables || args.tables.length === 0) return true;
  const schemas = new Set(changes.map((change) => change.schema));
  for (const schema of schemas) {
    if (args.tables.includes(`${schema}.*`) || args.tables.some((item) => item.startsWith(`${schema}.`))) {
      if (message.includes(schema)) return true;
    }
  }
  return false;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (!args.since && !args.until && args.startPosition === undefined && !args.binlog) {
    console.error('至少指定 --since/--until 时间区间，或 --binlog + --start-position');
    process.exitCode = 2;
    return;
  }
  const info = dbInfoFromEnv();
  const collectOptions: CollectOptions = {
    files: args.binlog ? [args.binlog] : undefined,
    startDatetime: args.since,
    stopDatetime: args.until,
    startPosition: args.startPosition,
    stopPosition: args.stopPosition,
  };

  const collected = await collectBinlogChanges(pool, info, collectOptions);
  const changes = collected.changes.filter((change) => tableFilterMatches(args.tables, change.schema, change.table));
  const meta = await loadTableMeta(
    pool,
    changes.map((change) => ({ schema: change.schema, table: change.table }))
  );
  const recovery = buildRecovery(changes, meta);
  if (args.max) recovery.statements.splice(args.max);

  const relevantDdl = collected.warnings.filter((warning) => warning.code === 'DDL' && ddlHitsTarget(warning.message, args, changes));
  const tableCounts: Record<string, Record<string, number>> = {};
  for (const change of changes) {
    const key = `${change.schema}.${change.table}`;
    tableCounts[key] = tableCounts[key] ?? { INSERT: 0, UPDATE: 0, DELETE: 0 };
    tableCounts[key][change.type] += 1;
  }

  let applied = 0;
  if (args.apply) {
    if (relevantDdl.length > 0 && !args.allowDdl) {
      throw new Error(
        `扫描区间内存在命中目标表的 DDL（${relevantDdl[0].message}），反向 SQL 可能与当前表结构不匹配；` +
        '请缩小到 DML 之后的时间/位点区间，或确认后追加 --allow-ddl'
      );
    }
    applied = await applyInTransaction(pool, recovery.statements.map((statement) => statement.sql));
  }

  if (args.json) {
    console.log(JSON.stringify({
      mode: args.apply ? 'apply' : 'dry-run',
      files: collected.files,
      scannedEvents: countByType(collected.changes),
      events: countByType(changes),
      tables: tableCounts,
      summary: recovery.summary,
      warnings: collected.warnings,
      statements: recovery.statements,
      applied,
    }, null, 2));
    return;
  }

  console.log(`扫描 binlog：${collected.files.join(', ')}`);
  console.log(`区间内行事件：${summarizeCounts(countByType(collected.changes))}；命中过滤条件：${summarizeCounts(countByType(changes))}`);
  for (const [table, counts] of Object.entries(tableCounts)) {
    console.log(`  - ${table}：INSERT ${counts.INSERT} / UPDATE ${counts.UPDATE} / DELETE ${counts.DELETE}`);
  }
  if (recovery.summary.skippedTables.length > 0) {
    console.log(`  跳过（查不到表结构）：${recovery.summary.skippedTables.join(', ')}`);
  }
  if (relevantDdl.length > 0) {
    console.log(`⚠ 区间内存在 DDL：${relevantDdl.map((item) => item.message).join(' | ')}`);
  }
  console.log(`生成反向 SQL ${recovery.statements.length} 条（${args.apply ? '执行模式' : '预览模式 dry-run'}）：`);
  recovery.statements.forEach((statement, index) => {
    console.log(`  ${index + 1}. [${statement.sourceType} ${statement.timestamp ?? ''} @${statement.position ?? '?'}] ${statement.sql}`);
  });
  if (args.apply) {
    console.log(`已在一个事务中执行 ${applied} 条反向 SQL，数据恢复到变更前状态。`);
  } else if (recovery.statements.length > 0) {
    console.log('以上为预览，确认无误后追加 --apply 真正执行。');
  }
}

function summarizeCounts(counts: Record<string, number>): string {
  return `INSERT ${counts.INSERT ?? 0} / UPDATE ${counts.UPDATE ?? 0} / DELETE ${counts.DELETE ?? 0}`;
}

main()
  .catch((error: unknown) => {
    console.error('恢复失败：', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => {
    void pool.end();
  });