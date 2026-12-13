/**
 * S5 · ES 索引 0 停机重建（真正的执行版本，不是"计划"）
 *
 * 背景：S3 只提供了 `buildMigrationPlan()`（打印步骤）和 `switchAlias()`（切别名），
 * 但没有任何入口能把"建 v2 → reindex → 校验 → 切别名"整条链路跑完并留下记录。
 * 任务卡 S5-① 要求"执行一次 0 停机重建并记录：全程 /search 200 且命中数不降"，
 * 所以这里把步骤固化成代码，由 `POST /v1/search/admin/index/migrate` 触发。
 *
 * 0 停机的关键三点：
 *   1. 新索引 create 时**不绑别名**（alias 一直指向旧索引，搜索不受影响）；
 *   2. reindex 完成后先 `_count` 对齐，数量不一致就中止，绝不切别名；
 *   3. 切别名用 `_aliases` 的 remove+add 同一个请求，ES 保证原子生效。
 *
 * 失败处理：每一步都记进 steps，异常时抛 MigrationError 带上已完成步骤；
 * 已创建的新索引不自动删除（留给人看现场），回滚用 `POST /admin/index/rollback`。
 */

import { EsClient, EsClientError } from './esClient.js';
import {
  SEARCH_INDEX,
  SEARCH_INDEX_ALIAS,
  buildIndexDefinition,
  nextIndexName
} from './indexDefinition.js';

export type MigrationAction = 'check' | 'create' | 'reindex' | 'refresh' | 'verify' | 'alias' | 'smoke';

export interface MigrationStepResult {
  order: number;
  action: MigrationAction;
  target: string;
  ok: boolean;
  detail: string;
  tookMs: number;
}

export interface MigrationResult {
  ok: boolean;
  alias: string;
  from: string;
  to: string;
  docCountFrom: number;
  docCountTo: number;
  /** 切别名后经 alias 做一次 match_all 的命中数（>0 说明线上可搜） */
  aliasDocCount: number;
  steps: MigrationStepResult[];
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  /** 出问题时怎么回滚，直接抄给运维 */
  rollback: { method: 'POST'; path: string; body: Record<string, unknown> };
}

export interface MigrateOptions {
  /** 当前在服务的物理索引；不传则按别名实际指向推断 */
  current?: string;
  alias?: string;
  /** 目标索引名；不传则自动 +1 版本 */
  next?: string;
}

export class MigrationError extends Error {
  readonly steps: MigrationStepResult[];
  readonly httpStatus: number;

  constructor(message: string, steps: MigrationStepResult[], httpStatus = 500) {
    super(message);
    this.name = 'MigrationError';
    this.steps = steps;
    this.httpStatus = httpStatus;
  }
}

export class IndexMigration {
  constructor(
    private readonly es: EsClient,
    private readonly alias: string = SEARCH_INDEX_ALIAS,
    private readonly currentIndex: string = SEARCH_INDEX
  ) {}

  /** 当前别名实际指向（没有别名时回落到配置的 SEARCH_INDEX） */
  async resolveCurrent(): Promise<string> {
    const targets = await this.es.getAliasIndices(this.alias);
    if (targets.length > 0) return targets.sort()[targets.length - 1];
    return this.currentIndex;
  }

  async migrate(options: MigrateOptions = {}): Promise<MigrationResult> {
    const steps: MigrationStepResult[] = [];
    const startedAt = new Date();
    const startedMs = Date.now();
    const alias = options.alias ?? this.alias;

    const record = async <T>(
      action: MigrationAction,
      target: string,
      fn: () => Promise<{ detail: string; value: T }>
    ): Promise<T> => {
      const stepStart = Date.now();
      const { detail, value } = await fn();
      steps.push({
        order: steps.length + 1,
        action,
        target,
        ok: true,
        detail,
        tookMs: Date.now() - stepStart
      });
      return value;
    };

    let from = '';
    let to = '';
    let docCountFrom = 0;
    let docCountTo = 0;
    let aliasDocCount = 0;

    try {
      // 1. 解析当前索引（别名优先，避免迁移错对象）
      from = options.current ?? (await record('check', alias, async () => {
        const current = await this.resolveCurrent();
        return { detail: `别名 ${alias} 当前指向 ${current}`, value: current };
      }));
      to = options.next ?? nextIndexName(from);

      // 2. 新索引已存在 → 中止，避免 reindex 覆盖别人的现场
      await record('check', to, async () => {
        if (await this.es.indexExists(to)) {
          throw new MigrationError(
            `目标索引 ${to} 已存在，请先人工确认（重命名或先回滚）后再迁移`,
            steps,
            409
          );
        }
        return { detail: `${to} 不存在，可以安全创建`, value: null };
      });

      // 3. 建新索引：**不绑别名**
      await record('create', to, async () => {
        await this.es.createIndex(to, buildIndexDefinition(to, { includeAlias: false, alias }));
        return { detail: `已按最新 mapping 创建 ${to}（未绑别名，线上仍读 ${from}）`, value: null };
      });

      // 4. 旧索引条数（迁移前基线；旧索引不存在时记 0）
      docCountFrom = await record('verify', from, async () => {
        const exists = await this.es.indexExists(from);
        const count = exists ? await this.es.count(from) : 0;
        return { detail: exists ? `${from} 现有 ${count} 条` : `${from} 不存在，按全量重建处理`, value: count };
      });

      // 5. reindex
      const reindex = await record('reindex', `${from} → ${to}`, async () => {
        const result = await this.es.reindex(from, to, 2000);
        return { detail: `搬运 ${result.total} 条，ES 耗时 ${result.took}ms`, value: result };
      });

      // 6. refresh（不 refresh 的话下一步 _count 可能偏低，误判不一致）
      await record('refresh', to, async () => {
        await this.es.refresh(to);
        return { detail: '已强制 refresh，新索引可查', value: null };
      });

      // 7. 条数校验：不一致立即中止，别名不切
      docCountTo = await record('verify', `${from} vs ${to}`, async () => {
        const count = await this.es.count(to);
        if (count !== docCountFrom) {
          throw new MigrationError(
            `新索引 ${to} 条数 ${count} ≠ 旧索引 ${docCountFrom}，已中止，别名仍指向 ${from}`,
            steps,
            500
          );
        }
        return { detail: `两边都是 ${count} 条，允许切别名`, value: count };
      });
      if (reindex && reindex.total !== docCountTo && reindex.total > 0) {
        steps.push({
          order: steps.length + 1,
          action: 'verify',
          target: `${from} vs ${to}`,
          ok: true,
          detail: `reindex 报告 ${reindex.total} 条（含版本冲突跳过属正常），_count 以 ${docCountTo} 为准`,
          tookMs: 0
        });
      }

      // 8. 原子切别名
      await record('alias', `${alias} → ${to}`, async () => {
        const before = await this.es.getAliasIndices(alias);
        await this.es.switchAlias(alias, to);
        return { detail: `别名原先指向 [${before.join(', ') || '无'}]，已切到 ${to}`, value: null };
      });

      // 9. 校验别名 + 线上可搜
      aliasDocCount = await record('smoke', alias, async () => {
        const targets = await this.es.getAliasIndices(alias);
        if (!targets.includes(to)) {
          throw new MigrationError(`别名切换后指向 [${targets.join(', ')}]，不含 ${to}`, steps, 500);
        }
        const response = await this.es.search(alias, { size: 0, query: { match_all: {} } });
        const total = typeof response.hits.total === 'number'
          ? response.hits.total
          : response.hits.total.value;
        return { detail: `经别名 ${alias} 搜索命中 ${total} 条（${new Date().toISOString()}）`, value: total };
      });

      const finishedAt = new Date();
      return {
        ok: true,
        alias,
        from,
        to,
        docCountFrom,
        docCountTo,
        aliasDocCount,
        steps,
        startedAt: startedAt.toISOString(),
        finishedAt: finishedAt.toISOString(),
        durationMs: Date.now() - startedMs,
        rollback: {
          method: 'POST',
          path: '/v1/search/admin/index/rollback',
          body: { to: from }
        }
      };
    } catch (error) {
      if (error instanceof MigrationError) {
        for (const step of error.steps) {
          if (!steps.includes(step)) steps.push(step);
        }
        throw new MigrationError(error.message, steps, error.httpStatus);
      }
      const message = error instanceof EsClientError
        ? `ES 返回 ${error.status}：${error.message}`
        : (error as Error)?.message ?? String(error);
      throw new MigrationError(`迁移在步骤 ${steps.length + 1} 失败：${message}`, steps, 500);
    }
  }

  /** 回滚：把别名切回旧索引（旧索引默认保留，就是为了这一步） */
  async rollback(to?: string): Promise<{ ok: boolean; alias: string; from: string; to: string; detail: string }> {
    const alias = this.alias;
    const before = await this.es.getAliasIndices(alias);
    const from = before.sort()[before.length - 1] ?? '未知';
    const target = to ?? this.currentIndex;
    if (!(await this.es.indexExists(target))) {
      throw new MigrationError(`回滚目标 ${target} 不存在`, [], 404);
    }
    await this.es.switchAlias(alias, target);
    const after = await this.es.getAliasIndices(alias);
    const response = await this.es.search(alias, { size: 0, query: { match_all: {} } });
    const total = typeof response.hits.total === 'number' ? response.hits.total : response.hits.total.value;
    return {
      ok: after.includes(target),
      alias,
      from,
      to: target,
      detail: `别名 ${alias}：${from} → ${target}，当前命中 ${total} 条`
    };
  }
}
