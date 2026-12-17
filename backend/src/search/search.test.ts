/**
 * S3 / T3+T4 —— 搜索模块单元测试（不依赖 ES/MySQL 运行）
 *
 * 覆盖：
 *   1. sanitizeKeyword 对 Lucene 注入字符的转义
 *   2. buildSearchDsl 的 multi_match 权重 / fuzziness / 高亮 / 聚合 / 排序
 *   3. buildSuggestDsl 的联想结构
 *   4. buildBulkLines 的 NDJSON 格式（T6 基础）
 *   5. indexDefinition 的 IK 分词 / keyword 子字段 / 副本 0（任务卡硬指标）
 *
 * 运行：cd backend && npx tsx --test src/search/search.test.ts
 * 说明：纯函数测试，不需要 docker / ES，适合提交前快速自检。
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  sanitizeKeyword,
  buildSearchDsl,
  buildSuggestDsl,
  extractBuckets,
  extractMetric,
  type SearchParams
} from './queryBuilder.js';
// 直接引 bulk.ts 纯函数，避免加载 esClient → pino（离线环境依赖可能不全）
import { buildBulkLines, buildBulkDeleteLines } from './bulk.js';
import {
  buildIndexDefinition,
  buildBigdataIndexDefinition,
  describeIndexCompliance
} from './indexDefinition.js';

const baseParams: SearchParams = {
  keyword: '大理古城',
  page: 1,
  size: 20,
  sort: 'relevance',
  aggSize: 12
};

test('T3-c: sanitizeKeyword 转义 Lucene 保留字符，防止查询注入', () => {
  assert.equal(sanitizeKeyword('a+b'), 'a\\+b');
  assert.equal(sanitizeKeyword('a&&b'), 'a\\&\\&b');
  assert.equal(sanitizeKeyword('  hello  '), 'hello');
  assert.equal(sanitizeKeyword('x'.repeat(200)).length, 100, '关键词长度应截断到 100');
  assert.equal(sanitizeKeyword(''), '');
});

test('T3-c: buildSearchDsl 的 multi_match 权重与 fuzziness', () => {
  const dsl = buildSearchDsl(baseParams, 'travel_search_v1') as Record<string, any>;
  // 无过滤条件时 query 直接是 function_score（不包 bool）
  const multiMatch = dsl.query.function_score.query.multi_match;
  assert.deepEqual(multiMatch.fields, [
    'title^5', 'city^3', 'province^2', 'tags^1.5', 'intro^1'
  ]);
  assert.equal(multiMatch.fuzziness, 'AUTO');
  assert.equal(multiMatch.prefix_length, 1);
  assert.equal(multiMatch.analyzer, 'ik_smart_search');
});

test('T3-c: 高亮 + 聚合 + 分页 + 排序', () => {
  const dsl = buildSearchDsl({ ...baseParams, page: 3, size: 15 }, 'travel_search_v1') as Record<string, any>;
  assert.deepEqual(dsl.highlight.pre_tags, ['<em>']);
  assert.deepEqual(dsl.highlight.post_tags, ['</em>']);
  assert.equal(dsl.from, 30);
  assert.equal(dsl.size, 15);
  assert.ok(dsl.aggs.by_city, '应有城市聚合');
  assert.ok(dsl.aggs.by_province, '应有省份聚合');
  assert.ok(dsl.aggs.avg_price, '应有均价聚合');
  assert.deepEqual(dsl.sort[0], '_score');
});

test('板块8(2): search_after 游标分页——无 from、带 cursor、tiebreaker 唯一', () => {
  const after = [0.82, 188, 'route:123'];
  const dsl = buildSearchDsl(
    { ...baseParams, page: 500, searchAfter: after },
    'travel_search_v1'
  ) as Record<string, any>;
  // 游标模式：不写 from（即便 page 很大），杜绝 max_result_window=10000 报错
  assert.equal('from' in dsl, false, '游标模式不得出现 from');
  assert.deepEqual(dsl.search_after, after, '应原样透传游标');
  // 每种排序末尾都要有 id 作唯一 tiebreaker，否则同分/同价翻页会漏条目
  assert.deepEqual(dsl.sort[dsl.sort.length - 1], { id: 'asc' }, 'sort 末尾必须是 id 唯一键');
  // 四种排序都要带 tiebreaker
  for (const sort of ['relevance', 'price_asc', 'price_desc', 'title_asc'] as const) {
    const one = buildSearchDsl({ ...baseParams, sort, searchAfter: after }, 'travel_search_v1') as Record<string, any>;
    assert.deepEqual(one.sort[one.sort.length - 1], { id: 'asc' }, `${sort} 排序缺 id tiebreaker`);
    assert.equal('from' in one, false, `${sort} 游标模式不应有 from`);
  }
});

test('板块8(2): 无游标时回落 from/size 传统分页', () => {
  const dsl = buildSearchDsl({ ...baseParams, page: 3, size: 15 }, 'travel_search_v1') as Record<string, any>;
  assert.equal(dsl.from, 30, '无游标应保持 from=(page-1)*size');
  assert.equal('search_after' in dsl, false, '无游标不应出现 search_after');
});

test('T3-c: 空关键词回落 match_all（热门推荐）', () => {
  const dsl = buildSearchDsl({ ...baseParams, keyword: '' }, 'travel_search_v1') as Record<string, any>;
  assert.deepEqual(dsl.query, { match_all: {} });
});

test('T3-c: 机构数据隔离过滤进入 filter', () => {
  const dsl = buildSearchDsl({ ...baseParams, agencyId: '42' }, 'travel_search_v1') as Record<string, any>;
  const filters = dsl.query.bool.filter;
  assert.ok(filters.some((f: any) => JSON.stringify(f).includes('agency_id')));
});

test('T4-c: buildSuggestDsl 生成前缀 + 短语前缀联想', () => {
  const dsl = buildSuggestDsl('大理', 8) as Record<string, any>;
  assert.equal(dsl.size, 0, '联想只取聚合不取文档');
  const should = dsl.query.bool.should;
  assert.ok(should.some((clause: any) => clause.prefix?.['title.keyword']));
  assert.ok(should.some((clause: any) => clause.match_phrase_prefix?.title));
  assert.equal(dsl.aggs.suggestions.terms.size, 8);
});

test('T3-c: 聚合桶与指标抽取', () => {
  const aggs = {
    by_city: { buckets: [{ key: '大理', doc_count: 12 }] },
    avg_price: { value: 188.5 }
  };
  assert.deepEqual(extractBuckets(aggs, 'by_city'), [{ key: '大理', doc_count: 12 }]);
  assert.equal(extractMetric(aggs, 'avg_price'), 188.5);
  assert.equal(extractMetric(aggs, 'missing'), 0);
  assert.deepEqual(extractBuckets(undefined, 'by_city'), []);
});

test('T3-a: 索引 mapping 满足任务卡硬指标', () => {
  const def = buildIndexDefinition('travel_search_v1') as Record<string, any>;
  const settings = def.settings;
  const props = def.mappings.properties;
  assert.equal(settings.number_of_replicas, 0, '副本数必须为 0');
  assert.equal(settings.analysis.analyzer.ik_max.tokenizer, 'ik_max_word', '建索引用 ik_max_word');
  assert.equal(settings.analysis.analyzer.ik_smart_search.tokenizer, 'ik_smart', '查询用 ik_smart');
  assert.equal(props.title.analyzer, 'ik_max');
  assert.equal(props.title.search_analyzer, 'ik_smart_search');
  assert.equal(props.title.fields.keyword.type, 'keyword', '排序字段需 keyword 子字段');
  assert.equal(def.mappings.dynamic, 'strict');
  assert.ok(def.aliases.travel_search, '应有读别名支持 0 停机重建');

  const compliance = describeIndexCompliance('travel_search_v1');
  assert.ok(compliance.every((item) => item.pass), '索引自检项应全部达标');
});

test('T6: bulk NDJSON 格式正确（action 行 + source 行成对）', () => {
  const ndjson = buildBulkLines('scenic_bigdata_v1', [
    { id: '1', source: { title: '古城', kind: 'big' } },
    { id: '2', source: { title: '冰川', kind: 'big' } }
  ]);
  const lines = ndjson.trim().split('\n');
  assert.equal(lines.length, 4);
  assert.deepEqual(JSON.parse(lines[0]), { index: { _index: 'scenic_bigdata_v1', _id: '1' } });
  assert.deepEqual(JSON.parse(lines[1]), { title: '古城', kind: 'big' });
  assert.ok(ndjson.endsWith('\n'), 'bulk 末尾必须有换行');

  const deletes = buildBulkDeleteLines('travel_search_v1', ['route:1', 'poi:2']);
  assert.equal(deletes.trim().split('\n').length, 2);
  assert.deepEqual(JSON.parse(deletes.split('\n')[0]), { delete: { _index: 'travel_search_v1', _id: 'route:1' } });
});

test('T6: 压测索引 mapping 使用 IK 且副本 0', () => {
  const def = buildBigdataIndexDefinition() as Record<string, any>;
  assert.equal(def.settings.number_of_replicas, 0);
  assert.equal(def.mappings.properties.title.analyzer, 'ik_max');
  assert.equal(def.mappings.properties.title.search_analyzer, 'ik_smart_search');
});
