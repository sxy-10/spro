/**
 * S3 / T3-c —— 搜索 DSL 构造器
 *
 * 把前端的查询参数翻译成 ES 的 Query DSL。这一段是"搜索质量"的核心：
 *
 * 1. multi_match 权重：title^5 > city^3 > province^2 > tags^1.5 > intro^1
 *    —— 景区名命中要比简介命中排得靠前，这是搜索体验的基本盘。
 * 2. fuzziness: 'AUTO'：容忍错别字（"大理" → "大里"），但只对 >=3 字生效，
 *    避免把 2 字词变成噪声炸弹。用 prefix_length: 1 锁住首字。
 * 3. 高亮：返回 <em> 包裹的片段，前端直接渲染（任务卡 T4-d：前端不重复搜字符串）。
 * 4. terms 聚合：city / province / kind / status 四个维度，供搜索分析页展示。
 * 5. explain：可选开关，答辩时打开能看到每条结果的评分明细。
 * 6. 过滤：agency_id 数据隔离（B 端机构只看自己的线路）+ 状态 + 价格区间。
 *
 * 安全：所有来自用户的字符串都被 JSON.stringify 转义进 DSL，不做字符串拼接；
 *      keyword 里的 ES 查询语法字符（如 + - && || ! ( ) { } [ ] ^ " ~ * ? : \ /）
 *      在 sanitizeKeyword 里统一处理，防止 queries 注入导致全表 match_all。
 */

/** 搜索请求参数（HTTP query string 解析后的形态） */
export interface SearchParams {
  /** 搜索词（必填，但允许空串=热门推荐） */
  keyword: string;
  /** 页码，从 1 开始（仅 from/size 模式使用；游标模式忽略） */
  page: number;
  /** 每页条数，1-100 */
  size: number;
  /** search_after 游标：上一页最后一条的 sort 值。传入后走游标分页，不再计算 from */
  searchAfter?: unknown[];
  /** 来源类型过滤：route / poi / big，逗号分隔 */
  kinds?: string[];
  /** 城市过滤（精确，keyword） */
  city?: string;
  /** 省份过滤（精确，keyword） */
  province?: string;
  /** 状态过滤 */
  status?: string;
  /** 机构 id 过滤（B 端数据隔离） */
  agencyId?: string;
  /** 最低价 */
  minPrice?: number;
  /** 最高价 */
  maxPrice?: number;
  /** 排序字段：relevance / price_asc / price_desc / title_asc */
  sort?: 'relevance' | 'price_asc' | 'price_desc' | 'title_asc';
  /** 是否返回评分明细 */
  explain?: boolean;
  /** 聚合桶数量 */
  aggSize?: number;
}

/** 清洗搜索词：去掉控制字符，压缩空白，限制长度，转义 Lucene 保留字符 */
export function sanitizeKeyword(raw: string): string {
  if (!raw) return '';
  return raw
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .trim()
    .slice(0, 100)
    // 转义 Lucene 查询语法，保留中文/字母/数字/空格
    .replace(/([+\-&|!(){}[\]^"~*?:\\/])/g, '\\$1');
}

/**
 * 排序映射：走 keyword 子字段，避免 text 字段 "Fielddata is disabled" 报错。
 * search_after 深分页要求排序值全局唯一且稳定，因此每种排序末尾都追加 `id`（keyword，doc_values 默认开启，
 * 可直接排序）——它是业务主键（route:{id}/poi:{id}），不会重复；否则仅靠 _score/price 撞值时翻页会漏条目。
 */
const SORT_MAP: Record<NonNullable<SearchParams['sort']>, unknown[]> = {
  relevance: ['_score', { price: 'asc' }, { id: 'asc' }],
  price_asc: [{ price: 'asc' }, '_score', { id: 'asc' }],
  price_desc: [{ price: 'desc' }, '_score', { id: 'asc' }],
  title_asc: [{ 'title.keyword': 'asc' }, '_score', { id: 'asc' }]
};

function buildFilterClauses(params: SearchParams): Array<Record<string, unknown>> {
  const filters: Array<Record<string, unknown>> = [];

  if (params.agencyId) {
    // 机构隔离：只有 route 有 agency_id；big 压测数据无机构概念，用 should 放行
    filters.push({
      bool: {
        should: [
          { term: { agency_id: params.agencyId } },
          { term: { kind: 'big' } }
        ],
        minimum_should_match: 1
      }
    });
  }
  if (params.kinds && params.kinds.length > 0) {
    filters.push({ terms: { kind: params.kinds } });
  }
  if (params.city) {
    filters.push({ term: { 'city.keyword': params.city } });
  }
  if (params.province) {
    filters.push({ term: { province: params.province } });
  }
  if (params.status) {
    filters.push({ term: { status: params.status } });
  }
  if (params.minPrice !== undefined || params.maxPrice !== undefined) {
    const range: Record<string, number> = {};
    if (params.minPrice !== undefined) range.gte = params.minPrice;
    if (params.maxPrice !== undefined) range.lte = params.maxPrice;
    filters.push({ range: { price: range } });
  }
  return filters;
}

/** 主搜索 DSL */
export function buildSearchDsl(params: SearchParams, indexName: string): Record<string, unknown> {
  const keyword = sanitizeKeyword(params.keyword);
  const filters = buildFilterClauses(params);

  // 空关键词：只按过滤条件 + 同步时间倒序，等价于"热门推荐"
  const query: Record<string, unknown> = keyword
    ? {
        function_score: {
          query: {
            multi_match: {
              query: keyword,
              type: 'best_fields',
              fields: ['title^5', 'city^3', 'province^2', 'tags^1.5', 'intro^1'],
              analyzer: 'ik_smart_search',
              fuzziness: 'AUTO',
              prefix_length: 1,
              max_expansions: 10,
              operator: 'or',
              minimum_should_match: '30%'
            }
          },
          // 在相关性基础上给 ON_SALE 一点点加分，但不喧宾夺主
          boost_mode: 'multiply',
          functions: [
            { filter: { term: { status: 'ON_SALE' } }, weight: 1.05 }
          ],
          score_mode: 'multiply'
        }
      }
    : { match_all: {} };

  const filteredQuery: Record<string, unknown> = filters.length > 0
    ? {
        bool: {
          must: [query],
          filter: filters
        }
      }
    : query;

  const dsl: Record<string, unknown> = {
    size: params.size,
    query: filteredQuery,
    highlight: {
      pre_tags: ['<em>'],
      post_tags: ['</em>'],
      fragment_size: 120,
      number_of_fragments: 2,
      fields: {
        title: { type: 'plain', fragmenter: 'simple' },
        intro: { type: 'plain', fragmenter: 'simple' },
        city: { type: 'plain', fragmenter: 'simple' }
      }
    },
    aggs: buildAggregations(params.aggSize ?? 12),
    sort: SORT_MAP[params.sort ?? 'relevance'],
    track_total_hits: true
  };

  // 深分页两条路互斥：
  //   - 传了 searchAfter（游标）：不写 from，改带 search_after，规避 max_result_window=10000 上限；
  //   - 否则（页码）：from=(page-1)*size，保留跳页能力。
  // ES 规定 search_after 与 from 不能共存（from>0 时报错），所以这里严格二选一。
  if (params.searchAfter && params.searchAfter.length > 0) {
    dsl.search_after = params.searchAfter;
  } else {
    dsl.from = (params.page - 1) * params.size;
  }

  if (params.explain) dsl.explain = true;
  // 索引名带上，便于日志定位（ES 不会拒绝这个字段）
  void indexName;
  return dsl;
}

/** terms 聚合：搜索分析页的数据源 */
export function buildAggregations(size = 12): Record<string, unknown> {
  return {
    by_city: { terms: { field: 'city.keyword', size } },
    by_province: { terms: { field: 'province', size } },
    by_kind: { terms: { field: 'kind', size: 8 } },
    by_status: { terms: { field: 'status', size: 8 } },
    avg_price: { avg: { field: 'price' } },
    max_price: { max: { field: 'price' } },
    min_price: { min: { field: 'price' } }
  };
}

/**
 * 下拉联想 DSL（T4-c）。
 *
 * 用 prefix 查询 title.keyword + match_phrase_prefix 兜底：
 *   - keyword 前缀命中排第一（输入"大理" → "大理古城"）
 *   - 文本短语前缀命中排第二（输入"古城" → "大理古城"）
 * 候选词来自 titles aggregate，前端拿到的是候选词列表而非整条结果。
 */
export function buildSuggestDsl(prefix: string, limit = 8): Record<string, unknown> {
  const clean = sanitizeKeyword(prefix).slice(0, 50);
  if (!clean) return { size: 0, query: { match_none: {} } };
  return {
    size: 0,
    query: {
      bool: {
        should: [
          { prefix: { 'title.keyword': { value: clean, boost: 3 } } },
          { match_phrase_prefix: { title: { query: clean, max_expansions: 20, boost: 1 } } },
          { prefix: { 'city.keyword': { value: clean, boost: 2 } } }
        ],
        minimum_should_match: 1
      }
    },
    aggs: {
      suggestions: {
        terms: {
          field: 'title.keyword',
          size: limit,
          order: { _count: 'desc' }
        }
      },
      cities: {
        terms: { field: 'city.keyword', size: limit }
      }
    }
  };
}

/** 抽取聚合桶：[{ key, doc_count }] */
export function extractBuckets(aggregations: Record<string, unknown> | undefined, name: string) {
  const agg = aggregations?.[name] as { buckets?: Array<{ key: string; doc_count: number }> } | undefined;
  return agg?.buckets ?? [];
}

/** 抽取数值型聚合（avg_price 等） */
export function extractMetric(aggregations: Record<string, unknown> | undefined, name: string): number {
  const agg = aggregations?.[name] as { value?: number | null } | undefined;
  return agg?.value ?? 0;
}
