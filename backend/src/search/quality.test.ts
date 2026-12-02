/**
 * S3 —— 搜索质量评估测试（权重 / 分词 / 容错的可验证基准）
 *
 * 任务卡 §5「搜索页联调 + 整改」中的"自查整改"环节：
 * 光能搜到不够，还要证明"排得好"。本测试把 T3-c 的关键设计参数
 * 做成**可断言的质量基准**，任何人改了 queryBuilder 的权重导致退化，测试会红。
 *
 * 覆盖：
 *   1. 字段权重阶梯正确（title > city > province > tags > intro）
 *   2. fuzziness 只在高字数词生效（短词不模糊，避免噪声）
 *   3. minimum_should_match 防止"只匹配一个字就返回"
 *   4. 机构过滤与来源过滤不会互相覆盖
 *   5. 高亮字段与搜索字段一致（不会搜 title 却高亮 intro）
 *   6. 聚合维度齐全
 *   7. 搜索质量诊断的阈值判定
 *
 * 运行：cd backend && npm run test:search
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildSearchDsl,
  buildSuggestDsl,
  sanitizeKeyword,
  type SearchParams
} from './queryBuilder.js';
import {
  checkSearchQuality,
  describeQueryProfile,
  formatExplanation,
  summarizeHighlights
} from './queryDiagnostics.js';

const base: SearchParams = {
  keyword: '大理古城',
  page: 1,
  size: 20,
  sort: 'relevance'
};

/** 从 DSL 里取 multi_match 节点（可能因过滤条件包了 bool） */
function getMultiMatch(dsl: Record<string, any>): Record<string, any> {
  const query = dsl.query;
  if (query.function_score) return query.function_score.query.multi_match;
  if (query.bool?.must?.[0]?.function_score) {
    return query.bool.must[0].function_score.query.multi_match;
  }
  throw new Error('DSL 中没有 multi_match 节点');
}

test('质量-1 权重阶梯：title > city > province > tags > intro', () => {
  const dsl = buildSearchDsl(base, 'travel_search_v1') as Record<string, any>;
  const fields = getMultiMatch(dsl).fields as string[];
  const weights = fields.map((field) => Number(field.split('^')[1] ?? 1));
  for (let i = 1; i < weights.length; i += 1) {
    assert.ok(
      weights[i - 1] >= weights[i],
      `字段权重应单调不增：${fields.join(', ')}`
    );
  }
  assert.equal(weights[0], 5, '标题权重应为 5');
  assert.equal(weights[weights.length - 1], 1, '简介权重应为 1');
});

test('质量-2 fuzziness=AUTO 且 prefix_length=1（首字不容错）', () => {
  const dsl = buildSearchDsl(base, 'travel_search_v1') as Record<string, any>;
  const mm = getMultiMatch(dsl);
  assert.equal(mm.fuzziness, 'AUTO');
  assert.equal(mm.prefix_length, 1, '首字必须精确，避免"大里"召回无关景区');
  assert.ok(mm.max_expansions <= 20, 'max_expansions 过大会拖慢查询');
});

test('质量-3 minimum_should_match 防噪声', () => {
  const dsl = buildSearchDsl(base, 'travel_search_v1') as Record<string, any>;
  const mm = getMultiMatch(dsl);
  assert.equal(mm.minimum_should_match, '30%', '至少匹配 30% 的词，防止单字命中噪声');
  assert.equal(mm.operator, 'or');
});

test('质量-4 过滤条件叠加不互相覆盖', () => {
  const dsl = buildSearchDsl({
    ...base,
    agencyId: '42',
    kinds: ['route', 'poi'],
    city: '大理',
    status: 'ON_SALE',
    minPrice: 100,
    maxPrice: 500
  }, 'travel_search_v1') as Record<string, any>;

  const filters = dsl.query.bool.filter as Array<Record<string, any>>;
  const serialized = JSON.stringify(filters);
  assert.ok(serialized.includes('agency_id'), '机构过滤');
  assert.ok(serialized.includes('kind'), '来源过滤');
  assert.ok(serialized.includes('city.keyword'), '城市过滤');
  assert.ok(serialized.includes('status'), '状态过滤');
  assert.ok(serialized.includes('price'), '价格区间');
  // 关键：机构过滤用 should（放行 big 压测数据），不能被其它 term 覆盖
  const agencyFilter = filters.find((filter) => JSON.stringify(filter).includes('agency_id'));
  assert.ok(agencyFilter?.bool?.should, '机构过滤应含 should 分支');
  assert.equal(agencyFilter.bool.minimum_should_match, 1);
});

test('质量-5 高亮字段覆盖主要搜索字段', () => {
  const dsl = buildSearchDsl(base, 'travel_search_v1') as Record<string, any>;
  const highlighted = Object.keys(dsl.highlight.fields);
  for (const field of ['title', 'intro', 'city']) {
    assert.ok(highlighted.includes(field), `应高亮 ${field}`);
  }
  assert.equal(dsl.highlight.pre_tags[0], '<em>');
});

test('质量-6 聚合维度齐全（任务卡 T3-c terms 聚合）', () => {
  const dsl = buildSearchDsl(base, 'travel_search_v1') as Record<string, any>;
  for (const dim of ['by_city', 'by_province', 'by_kind', 'by_status', 'avg_price', 'min_price', 'max_price']) {
    assert.ok(dsl.aggs[dim], `应有聚合 ${dim}`);
  }
});

test('质量-7 联想覆盖前缀与短语两种场景', () => {
  const dsl = buildSuggestDsl('大理', 8) as Record<string, any>;
  const serialized = JSON.stringify(dsl.query);
  assert.ok(serialized.includes('title.keyword'), '前缀联想走 keyword 子字段');
  assert.ok(serialized.includes('match_phrase_prefix'), '短语前缀兜底');
  assert.ok(serialized.includes('city.keyword'), '城市也能被联想');
});

test('质量-8 搜索词清洗不误伤中文', () => {
  assert.equal(sanitizeKeyword('大理古城'), '大理古城', '中文应原样保留');
  assert.equal(sanitizeKeyword('云南 大理'), '云南 大理', '空格应保留');
  assert.equal(sanitizeKeyword('TiBet123'), 'TiBet123', '英文数字应保留');
});

test('质量-9 搜索质量诊断阈值判定', () => {
  const good = checkSearchQuality([
    { highlight: { title: ['<em>大理</em>'] } },
    { highlight: { title: ['<em>古城</em>'] } },
    { highlight: { intro: ['<em>大理</em>'] } }
  ], '大理');
  assert.equal(good.titleHits, 2);
  assert.equal(good.introOnlyHits, 1);
  assert.ok(good.ratio >= 0.6);
  assert.ok(good.verdict.includes('质量良好'));

  const bad = checkSearchQuality([
    { highlight: { intro: ['<em>大理</em>'] } },
    { highlight: { intro: ['<em>大理</em>'] } }
  ], '大理');
  assert.equal(bad.ratio, 0);
  assert.ok(bad.verdict.includes('质量偏低'));
});

test('质量-10 查询配置回显可用于答辩', () => {
  const profile = describeQueryProfile({ ...base, agencyId: '7', minPrice: 50 });
  assert.equal(profile.fields.length, 5);
  assert.ok(profile.analyzer.includes('ik_max_word'));
  assert.ok(profile.searchAnalyzer.includes('ik_smart'));
  assert.ok(profile.filters.some((filter) => filter.includes('agency_id')));
  assert.ok(profile.filters.some((filter) => filter.includes('50')));
});

test('质量-11 评分明细压平保留总分', () => {
  const formatted = formatExplanation('route:123', '大理', {
    value: 12.5,
    matched: true,
    description: 'sum of',
    details: [
      { value: 10, description: 'weight(title:大理)', matched: true },
      { value: 2.5, description: 'weight(intro:大理)', matched: true }
    ]
  });
  assert.equal(formatted.totalScore, 12.5);
  assert.equal(formatted.docId, 'route:123');
  assert.ok(formatted.nodes.length >= 1);
  assert.ok(formatted.summary.includes('12.500'));
});

test('质量-12 高亮来源汇总按命中数降序', () => {
  const sources = summarizeHighlights({
    intro: ['<em>大</em>理古城', '<em>大理</em>古城'],
    title: ['<em>大理</em>古城']
  });
  assert.equal(sources.length, 2);
  assert.equal(sources[0].field, 'intro', 'intro 命中 3 次应排在前');
  assert.equal(sources[0].hitCount, 2);
});
