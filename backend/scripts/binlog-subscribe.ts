/**
 * scripts/binlog-subscribe.ts —— 订阅 MySQL binlog 变更（Canal 订阅的轻量等价实现）
 *
 * 运行（在 backend/ 目录）：
 *   npx tsx scripts/binlog-subscribe.ts --once                    # 首次：只初始化位点
 *   npx tsx scripts/binlog-subscribe.ts --once --tables travel_agent_db.tour_order
 *   npx tsx scripts/binlog-subscribe.ts                           # 常驻，每 2s 拉一次
 *
 * 参数：
 *   --once            拉一次就退出（演示/脚本化用）
 *   --interval <ms>   轮询间隔，默认 2000
 *   --table a.t1,...  只订阅这些表（支持 db.*）
 *   --checkpoint <f>  位点文件，默认 logs/binlog-checkpoint.json
 *   --from-start      忽略已有位点，从现存最早 binlog 开头读
 */

import 'dotenv/config';
import path from 'node:path';
import { pool } from '../src/db/connection.js';
import { dbInfoFromEnv } from '../src/binlog/recovery.js';
import { BinlogSubscriber } from '../src/binlog/subscriber.js';

function argValue(argv: string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  if (index >= 0 && index + 1 < argv.length) return argv[index + 1];
  const prefixed = argv.find((item) => item.startsWith(`${name}=`));
  return prefixed ? prefixed.slice(name.length + 1) : undefined;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const once = argv.includes('--once');
  const fromStart = argv.includes('--from-start');
  const intervalMs = Number(argValue(argv, '--interval') ?? 2000);
  const checkpointFile = path.resolve(
    process.cwd(),
    argValue(argv, '--checkpoint') ?? process.env.BINLOG_CHECKPOINT_FILE ?? 'logs/binlog-checkpoint.json'
  );
  const tableArg = argValue(argv, '--tables');
  const tables = tableArg ? tableArg.split(',').map((item) => item.trim()).filter(Boolean) : undefined;

  const subscriber = new BinlogSubscriber({ info: dbInfoFromEnv(), checkpointFile, tables, fromStart });

  const runOnce = async (): Promise<void> => {
    const result = await subscriber.pollOnce(pool);
    if (!once) {
      console.log(JSON.stringify({
        event: 'binlog.poll',
        files: result.filesRead,
        changes: result.events.length,
        checkpoint: `${result.checkpoint.file}:${result.checkpoint.position}`,
      }));
    }
    // 事件已由 subscriber 内的 pino logger 打到 stdout + logs/node.log；
    // --once 时再补一行汇总，方便脚本化断言
    if (once) {
      console.log(JSON.stringify({
        event: 'binlog.poll',
        files: result.filesRead,
        changes: result.events.length,
        checkpoint: `${result.checkpoint.file}:${result.checkpoint.position}`,
      }));
    }
  };

  await runOnce();
  if (once) return;

  let stopping = false;
  const stop = (): void => { stopping = true; };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  while (!stopping) {
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
    if (stopping) break;
    try {
      await runOnce();
    } catch (error) {
      console.error('binlog 订阅轮询失败：', error instanceof Error ? error.message : error);
    }
  }
}

main()
  .catch((error: unknown) => {
    console.error('binlog 订阅失败：', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => {
    void pool.end();
  });