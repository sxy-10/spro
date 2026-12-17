/**
 * 一次性真机验证：search_after 游标深分页翻过 ES max_result_window=10000。
 * 用真实 buildSearchDsl 构造 DSL + 真实 EsClient 打真实 ES，不绕开任何代码路径。
 * 用法：cd backend && npx tsx scripts/verify-search-after.ts
 */
import { buildSearchDsl, type SearchParams } from '../src/search/queryBuilder.js';
import { createEsClientFromEnv } from '../src/search/esClient.js';
import { SEARCH_INDEX_ALIAS } from '../src/search/indexDefinition.js';

const es = createEsClientFromEnv();
const SIZE = 100;

function baseParams(overrides: Partial<SearchParams> = {}): SearchParams {
  return {
    keyword: '', // match_all：让 12000+ 条全部命中，纯测分页机制
    page: 1,
    size: SIZE,
    sort: 'title_asc', // title_asc 的 sort 末尾带 {id:'asc'} tiebreaker
    ...overrides
  };
}

function idsOf(hits: Array<{ sort?: unknown[]; _source?: Record<string, unknown> }>): string[] {
  return hits.map(h => String((h as any)._source?.id ?? (h as any).id ?? ''));
}

async function main(): Promise<void> {
  console.log(`[verify] ES=${process.env.ES_NODE ?? 'http://127.0.0.1:9200'} index=${SEARCH_INDEX_ALIAS}\n`);

  // ---- 对照：from 深翻到 10001，预期报 max_result_window ----
  const deepFrom = buildSearchDsl(baseParams({ page: 101 }), SEARCH_INDEX_ALIAS) as any;
  console.log(`[A] from 深翻 DSL: from=${deepFrom.from} size=${deepFrom.size}`);
  try {
    await es.search(SEARCH_INDEX_ALIAS, deepFrom);
    console.log('[A] 意外：from=10000 未报错（索引可能调大了 max_result_window）');
  } catch (error: any) {
    const msg = String(error?.message ?? error);
    console.log(`[A] 符合预期：from 深翻被拒 → ${msg.slice(0, 160)}`);
  }

  // ---- 游标：连续翻页越过 10000 条 ----
  const seen = new Set<string>();
  let cursor: unknown[] | undefined;
  let page = 0;
  let total: number | undefined;
  const started = Date.now();

  while (page < 130) {
    const params = cursor && cursor.length > 0
      ? baseParams({ page: 1, searchAfter: cursor })
      : baseParams({ page: 1 });
    const dsl = buildSearchDsl(params, SEARCH_INDEX_ALIAS) as any;

    // 断言：游标模式必须有 search_after、绝不能有 from
    if (cursor && cursor.length > 0) {
      if (!dsl.search_after) throw new Error(`第 ${page} 页缺少 search_after`);
      if ('from' in dsl) throw new Error(`第 ${page} 页游标模式却带了 from`);
    }

    const resp: any = await es.search(SEARCH_INDEX_ALIAS, dsl);
    total = typeof resp.hits.total === 'number' ? resp.hits.total : resp.hits.total?.value ?? 0;
    const hits = resp.hits.hits;
    if (hits.length === 0) break;

    for (const h of hits) {
      const id = String(h._source?.id ?? h._id);
      if (seen.has(id)) throw new Error(`第 ${page} 页发现重复 id=${id}（tiebreaker 失效？）`);
      seen.add(id);
    }

    cursor = hits[hits.length - 1].sort;
    page++;
    if (seen.size >= 10200) break; // 翻过 10000 边界即可，不必翻完
  }

  const elapsed = Date.now() - started;
  console.log(`\n[B] 游标翻页完成：翻了 ${page} 页，累计不重复 ${seen.size} 条，索引 total=${total}`);
  console.log(`[B] 耗时 ${elapsed}ms；最后一页游标=${JSON.stringify(cursor)}`);

  if (seen.size <= 10000) {
    throw new Error(`未翻过 10000 边界（仅 ${seen.size} 条），验证失败`);
  }
  console.log('\n[PASS] search_after 成功翻过 max_result_window=10000 且无重复，真机验证通过。');
}

main().catch(err => {
  console.error('[FAIL]', err);
  process.exitCode = 1;
});
