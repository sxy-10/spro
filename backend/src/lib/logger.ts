import { resolve } from 'node:path';
import pino from 'pino';

/**
 * 棒3 · Node 侧结构化日志（与 java-web logback-spring.xml 对齐同一套 ELK 字段）：
 *   - 一行一条 JSON（pino 默认），logs/node.log 由 deploy/elk/logstash.conf 采集；
 *   - base 固定带 service=node-api，与 Java 侧的 service=java-bff 区分索引；
 *   - 时间字段 time 为 ISO8601，Logstash date 过滤器直接解析为 @timestamp；
 *   - level 为 pino 数值（30=info/40=warn/50=error），Logstash translate 映射成 level_name。
 */
export const nodeLogPath = resolve(process.cwd(), process.env.NODE_LOG_FILE ?? 'logs/node.log');
const fileDestination = pino.destination({ dest: nodeLogPath, mkdir: true, sync: true });

export const logger = pino({
  level: process.env.LOG_LEVEL ?? 'info',
  base: { service: 'node-api' },
  timestamp: pino.stdTimeFunctions.isoTime
}, pino.multistream([
  { stream: process.stdout },
  { stream: fileDestination }
]));