/**
 * S3 / T3-b —— 同步告警器（重试/告警）
 *
 * 任务卡 T3-b 明确要求"重试/告警"。worker 的失败分三级，对应三种处置：
 *   INFO  单条失败、退避重试中      → 只记日志，不打扰
 *   WARN  连续失败 / 延迟超阈值     → 打 WARN 日志 + 写入 search_sync_state.last_error
 *   ERROR 进入死信 / 索引不可用     → 打 ERROR + 可选 webhook 推送（企业微信/钉钉机器人）
 *
 * 告警抑制：同类告警 5 分钟内只发一次，避免 worker 每 2 秒轮询把人淹没（告警风暴）。
 * webhook 地址从环境变量读，未配置时只打日志——课程环境无需外部服务也能跑。
 */

import { logger } from '../lib/logger.js';
import { configuredHosts, externalHttpsUrl } from '../lib/outboundUrl.js';

export type AlertLevel = 'INFO' | 'WARN' | 'ERROR';

export interface SyncAlert {
  level: AlertLevel;
  event: string;
  message: string;
  detail?: Record<string, unknown>;
  at: string;
}

/** 告警抑制窗口（毫秒） */
const SUPPRESS_WINDOW_MS = 5 * 60 * 1000;

export class SyncAlerter {
  private readonly suppressUntil = new Map<string, number>();
  private readonly webhookUrl: string | null;

  constructor(webhookUrl?: string) {
    this.webhookUrl = webhookUrl?.trim() ? webhookUrl.trim() : null;
  }

  /** 发一条告警；被抑制时返回 false */
  alert(alert: Omit<SyncAlert, 'at'>): boolean {
    const key = `${alert.level}:${alert.event}`;
    const now = Date.now();
    const until = this.suppressUntil.get(key) ?? 0;
    if (now < until && alert.level !== 'ERROR') {
      // ERROR 不抑制：死信和数据不一致必须每次都可见
      return false;
    }
    this.suppressUntil.set(key, now + SUPPRESS_WINDOW_MS);

    const full: SyncAlert = { ...alert, at: new Date().toISOString() };
    const logFn = full.level === 'ERROR' ? logger.error : full.level === 'WARN' ? logger.warn : logger.info;
    logFn({ event: `search.alert.${alert.event}`, level: alert.level, ...alert.detail }, full.message);

    if (this.webhookUrl && full.level !== 'INFO') {
      void this.pushWebhook(full).catch((error) => {
        logger.warn({ event: 'search.alert.webhook_failed', message: String(error) }, '告警推送失败');
      });
    }
    return true;
  }

  /** 连续失败告警：失败次数达到阈值才发 */
  consecutiveFailures(task: string, failures: number, threshold = 3): void {
    if (failures >= threshold) {
      this.alert({
        level: failures >= 10 ? 'ERROR' : 'WARN',
        event: 'consecutive_failures',
        message: `同步任务 ${task} 连续失败 ${failures} 次`,
        detail: { task, failures, threshold }
      });
    }
  }

  /** 同步延迟告警：pending 积压超过阈值 */
  lag(pending: number, lagSeconds: number, thresholdSeconds = 60): void {
    if (lagSeconds > thresholdSeconds) {
      this.alert({
        level: 'WARN',
        event: 'sync_lag',
        message: `同步积压 ${pending} 条，延迟 ${lagSeconds}s（阈值 ${thresholdSeconds}s）`,
        detail: { pending, lagSeconds, thresholdSeconds }
      });
    }
  }

  /** 死信告警：必须每次可见 */
  deadLetter(outboxId: number, entity: string, error: string): void {
    this.alert({
      level: 'ERROR',
      event: 'dead_letter',
      message: `outbox#${outboxId}（${entity}）重试耗尽进入死信：${error}`,
      detail: { outboxId, entity, error }
    });
  }

  /** 一致性校验失败告警 */
  inconsistency(mysqlCount: number, esCount: number): void {
    this.alert({
      level: 'ERROR',
      event: 'inconsistency',
      message: `MySQL ${mysqlCount} 条 vs ES ${esCount} 条，数据不一致，建议重建索引`,
      detail: { mysqlCount, esCount, diff: mysqlCount - esCount }
    });
  }

  /** 推送到企业微信/钉钉机器人（markdown 格式，两者兼容） */
  private async pushWebhook(alert: SyncAlert): Promise<void> {
    if (!this.webhookUrl) return;
    const body = {
      msgtype: 'markdown',
      markdown: {
        content: [
          `### 搜索同步告警 [${alert.level}]`,
          `**事件**：${alert.event}`,
          `**消息**：${alert.message}`,
          `**时间**：${alert.at}`,
          alert.detail ? `**明细**：\`${JSON.stringify(alert.detail)}\`` : ''
        ].filter(Boolean).join('\n')
      }
    };
    const endpoint = externalHttpsUrl(this.webhookUrl, [
      'qyapi.weixin.qq.com', 'oapi.dingtalk.com', ...configuredHosts(process.env.SEARCH_WEBHOOK_ALLOWED_HOSTS)
    ]);
    const response = await fetch(endpoint.toString(), {
      redirect: 'error',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) throw new Error(`webhook HTTP ${response.status}`);
  }
}

/** 从环境变量创建告警器 */
export function createAlerterFromEnv(): SyncAlerter {
  return new SyncAlerter(process.env.SEARCH_ALERT_WEBHOOK);
}
