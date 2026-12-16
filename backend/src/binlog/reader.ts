/**
 * 棒3 · mysqlbinlog 调用封装
 *
 * 通过 `mysqlbinlog --read-from-remote-server` 以「从库拉 binlog」的方式读取服务端日志，
 * 不需要登录数据库宿主机找 datadir 文件，容器/本机通用。
 * 二进制路径解析顺序：环境变量 MYSQLBINLOG_PATH → PATH → 与 mysql 客户端同目录。
 */

import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';

export interface MysqlbinlogOptions {
  host: string;
  port: number;
  user: string;
  password: string;
  /** 要读取的 binlog 文件列表（按时间顺序） */
  files: string[];
  startDatetime?: string;
  stopDatetime?: string;
  startPosition?: number;
  stopPosition?: number;
  timeoutMs?: number;
}

export function resolveMysqlbinlogPath(): string {
  const fromEnv = process.env.MYSQLBINLOG_PATH;
  if (fromEnv && fromEnv.trim()) return fromEnv.trim();

  const probe = (command: string, args: string[]): boolean => {
    try {
      return spawnSync(command, args, { stdio: 'ignore' }).status === 0;
    } catch {
      return false;
    }
  };

  if (probe('mysqlbinlog', ['--version'])) return 'mysqlbinlog';

  if (process.platform === 'win32') {
    const where = spawnSync('where.exe', ['mysql'], { encoding: 'utf8' });
    const mysqlPath = (where.stdout ?? '').split(/\r?\n/).map((line) => line.trim()).find(Boolean);
    if (mysqlPath) {
      const candidate = path.join(path.dirname(mysqlPath), 'mysqlbinlog.exe');
      if (probe(candidate, ['--version'])) return candidate;
    }
  }
  throw new Error(
    '找不到 mysqlbinlog：请把 MySQL 的 bin 目录加入 PATH，或设置环境变量 MYSQLBINLOG_PATH 指向可执行文件'
  );
}

/** 运行 mysqlbinlog 并返回解码后的文本输出（失败时带上 stderr 前 500 字） */
export function runMysqlbinlog(options: MysqlbinlogOptions): Promise<string> {
  const binary = resolveMysqlbinlogPath();
  const args = [
    '--read-from-remote-server',
    `--host=${options.host}`,
    `--port=${options.port}`,
    `--user=${options.user}`,
    `--password=${options.password}`,
    '--base64-output=DECODE-ROWS',
    '-v',
    '--skip-gtids',
  ];
  if (options.startDatetime) args.push(`--start-datetime=${options.startDatetime}`);
  if (options.stopDatetime) args.push(`--stop-datetime=${options.stopDatetime}`);
  if (options.startPosition !== undefined) args.push(`--start-position=${options.startPosition}`);
  if (options.stopPosition !== undefined) args.push(`--stop-position=${options.stopPosition}`);
  args.push(...options.files);

  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { windowsHide: true });
    const chunks: Buffer[] = [];
    const errors: Buffer[] = [];
    const timeout = options.timeoutMs ?? 120_000;
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`mysqlbinlog 执行超时（${timeout}ms）`));
    }, timeout);

    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => errors.push(chunk));
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        const stderr = Buffer.concat(errors).toString('utf8').trim().slice(0, 500);
        reject(new Error(`mysqlbinlog 退出码 ${code}：${stderr || '(无 stderr)'}`));
        return;
      }
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
  });
}