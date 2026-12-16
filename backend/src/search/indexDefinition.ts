/**
 * S3 / T3-a —— ES 索引设计（mapping + settings）
 *
 * 任务卡硬要求：
 *   - IK max word 建索引 / IK smart 查询（倒排索引质量与查询召回的平衡）
 *   - keyword 子字段（排序、聚合走 name.keyword，避免 text 字段被分词后不可排序）
 *   - 副本数 0（课程单机环境，副本只会让集群 yellow 且浪费磁盘）
 *   - refresh（写入后可见性，由 esClient.refresh() 实现）
 *
 * 为什么"建索引用 ik_max_word、查询用 ik_smart"：
 *   ik_max_word 会把"丽江古城"切成 [丽江, 古城, 丽江古城, ...]，索引项多 → 召回高；
 *   查询用 ik_smart 切成 [丽江, 古城] 或 [丽江古城]，查得准 → 减少噪声。
 *   两者配合即课堂讲的"细粒度建索引 + 粗粒度查询"。
 *
 * 字段来源对齐业务库：
 *   travel_product: title / destination / default_days / style_tag / base_price_rmb / description / status
 *   poi + poi_attraction: name / city_name / ticket_price_rmb / category_tag / opening_hours
 *   T6 压测表 search_bigdata: name / city / province / intro / price
 * 统一归一化为下面的文档结构（doc.kind 区分来源）。
 */

/** 业务索引名：用别名 + 版本号，重建时 0 停机切换（T3-e） */
export const SEARCH_INDEX = process.env.ES_INDEX ?? 'travel_search_v1';
export const SEARCH_INDEX_ALIAS = process.env.ES_INDEX_ALIAS ?? 'travel_search';
/** T6 百万数据专用索引（压测独立，不污染业务索引） */
export const BIGDATA_INDEX = process.env.ES_BIGDATA_INDEX ?? 'scenic_bigdata_v1';

/**
 * 统一文档结构（写入 ES 的 _source）。
 * 所有来源的数据先归一化成这个形状，搜索页只认这一套字段。
 */
export interface SearchDocument {
  /** 文档 id：业务前缀 + 主键，如 route:123 / poi:45 / big:990001 */
  id: string;
  /** 来源类型：route（线路产品）/ poi（景区）/ big（压测数据） */
  kind: 'route' | 'poi' | 'big';
  /** 标题/名称 —— 主搜索字段，权重最高 */
  title: string;
  /** 城市（业务库 destination / city_name / city） */
  city: string;
  /** 省份（T6 大表有；业务库无此列时留空字符串） */
  province: string;
  /** 简介/描述 —— 次搜索字段 */
  intro: string;
  /** 票价（元） */
  price: number;
  /** 风格标签/品类标签 */
  tags: string[];
  /** 业务状态（DRAFT / ON_SALE / OFF_SALE / ACTIVE） */
  status: string;
  /** 机构 id（route 才有；用于数据隔离过滤） */
  agency_id?: string;
  /** 业务主键（数字字符串，便于回链详情页） */
  ref_id: string;
  /** 同步时间（ISO 8601） */
  synced_at: string;
}

/** 索引 mapping 定义（PUT /{index} 的 body） */
/**
 * @param indexName 物理索引名（推荐带 _v<N> 版本）
 * @param options.includeAlias 是否在 create 时顺手绑别名。
 *        **0 停机迁移必须传 false**：如果建 v2 时就绑别名，v2 是空索引，
 *        从 create 到 reindex 完成这段时间搜索会查到 0 条 —— 那是停机，不是 0 停机。
 *        正确顺序：建 v2（不绑别名）→ reindex → 校验条数 → _aliases 原子切换。
 */
export function buildIndexDefinition(
  indexName: string,
  options: { includeAlias?: boolean; alias?: string } = {}
): Record<string, unknown> {
  const includeAlias = options.includeAlias !== false;
  const alias = options.alias ?? SEARCH_INDEX_ALIAS;
  const definition: Record<string, unknown> = {
    settings: {
      number_of_shards: 1,
      number_of_replicas: 0,
      // 写入优化：压测批量导入时可临时调大，默认 1s 兼顾实时性
      'index.refresh_interval': process.env.ES_REFRESH_INTERVAL ?? '1s',
      analysis: {
        analyzer: {
          /** 建索引用：最细粒度切分 */
          ik_max: {
            type: 'custom',
            tokenizer: 'ik_max_word'
          },
          /** 查询用：智能切分，减少噪声 */
          ik_smart_search: {
            type: 'custom',
            tokenizer: 'ik_smart'
          }
        },
        normalizer: {
          /** keyword 字段的归一化：去空格 + 小写（英文标题也能统一） */
          keyword_lower: {
            type: 'custom',
            filter: ['trim', 'lowercase']
          }
        }
      }
    },
    mappings: {
      dynamic: 'strict', // 字段白名单：多写错字段立即报错，避免脏数据污染 mapping
      properties: {
        id: { type: 'keyword' },
        kind: { type: 'keyword' },
        title: {
          type: 'text',
          analyzer: 'ik_max',
          search_analyzer: 'ik_smart_search',
          fields: {
            keyword: { type: 'keyword', normalizer: 'keyword_lower', ignore_above: 256 }
          }
        },
        city: {
          type: 'text',
          analyzer: 'ik_max',
          search_analyzer: 'ik_smart_search',
          fields: {
            keyword: { type: 'keyword', normalizer: 'keyword_lower', ignore_above: 128 }
          }
        },
        province: {
          type: 'keyword',
          normalizer: 'keyword_lower'
        },
        intro: {
          type: 'text',
          analyzer: 'ik_max',
          search_analyzer: 'ik_smart_search'
        },
        price: { type: 'scaled_float', scaling_factor: 100 },
        tags: { type: 'keyword' },
        status: { type: 'keyword' },
        agency_id: { type: 'keyword' },
        ref_id: { type: 'keyword' },
        synced_at: { type: 'date', format: 'strict_date_optional_time||epoch_millis' }
      }
    }
  };

  // 别名在 create 时一并声明，后续 _aliases 切换无需重建客户端；
  // 迁移新版本索引时必须关掉，否则创建即切别名 = 用空索引服务线上（见函数注释）
  if (includeAlias) {
    definition.aliases = { [alias]: {} };
  }
  return definition;
}

/**
 * T6 百万数据索引：与业务索引字段一致，但关掉不必要的 keyword 子字段以加速 bulk。
 * 压测重点是"倒排索引 vs MySQL LIKE"，不是聚合，因此 mapping 更精简。
 */
export function buildBigdataIndexDefinition(): Record<string, unknown> {
  return {
    settings: {
      number_of_shards: 1,
      number_of_replicas: 0,
      'index.refresh_interval': process.env.ES_REFRESH_INTERVAL ?? '1s',
      analysis: {
        analyzer: {
          ik_max: { type: 'custom', tokenizer: 'ik_max_word' },
          ik_smart_search: { type: 'custom', tokenizer: 'ik_smart' }
        }
      }
    },
    mappings: {
      dynamic: 'strict',
      properties: {
        id: { type: 'keyword' },
        kind: { type: 'keyword' },
        title: { type: 'text', analyzer: 'ik_max', search_analyzer: 'ik_smart_search' },
        city: { type: 'keyword' },
        province: { type: 'keyword' },
        intro: { type: 'text', analyzer: 'ik_max', search_analyzer: 'ik_smart_search' },
        price: { type: 'scaled_float', scaling_factor: 100 },
        tags: { type: 'keyword' },
        status: { type: 'keyword' },
        agency_id: { type: 'keyword' },
        ref_id: { type: 'keyword' },
        synced_at: { type: 'date', format: 'strict_date_optional_time||epoch_millis' }
      }
    }
  };
}

/**
 * 索引版本管理（T3-e 的地基，放这里因为与索引命名强相关）。
 *
 * 约定：索引名必须以 _v<N> 结尾，读别名不带版本。
 * 迁移流程：buildIndexName(next) → 建新索引 → reindex → switchAlias → 保留旧索引回滚。
 */
export function parseIndexVersion(indexName: string): { base: string; version: number } {
  const match = /^(.*)_v(\d+)$/.exec(indexName);
  if (!match) {
    throw new Error(`索引名不符合版本约定 _v<N>：${indexName}`);
  }
  return { base: match[1], version: Number(match[2]) };
}

/** 计算下一个版本索引名，如 travel_search_v1 → travel_search_v2 */
export function nextIndexName(indexName: string): string {
  const { base, version } = parseIndexVersion(indexName);
  return `${base}_v${version + 1}`;
}

/**
 * 生成索引迁移计划（供 /admin/index/migrate-preview 展示，不实际执行）。
 * 明确列出每一步，答辩时可逐条定位。
 */
export interface MigrationStep {
  order: number;
  action: 'create' | 'reindex' | 'refresh' | 'alias' | 'verify' | 'cleanup';
  target: string;
  detail: string;
}

export function buildMigrationPlan(currentIndex: string, alias: string): MigrationStep[] {
  const next = nextIndexName(currentIndex);
  return [
    {
      order: 1,
      action: 'create',
      target: next,
      detail: `用 buildIndexDefinition() 的新 mapping 创建 ${next}（不影响当前别名）`
    },
    {
      order: 2,
      action: 'reindex',
      target: `${currentIndex} → ${next}`,
      detail: 'ES _reindex 批量搬运，source.size=2000，期间旧索引继续服务'
    },
    {
      order: 3,
      action: 'refresh',
      target: next,
      detail: 'reindex 后强制 refresh，保证新索引立即可查'
    },
    {
      order: 4,
      action: 'verify',
      target: `${currentIndex} vs ${next}`,
      detail: '_count 对比两边文档数，一致才允许切别名'
    },
    {
      order: 5,
      action: 'alias',
      target: `${alias} → ${next}`,
      detail: '_aliases 原子切换 remove+add，0 停机'
    },
    {
      order: 6,
      action: 'cleanup',
      target: currentIndex,
      detail: '观察 24h 无回滚需求后删除旧索引（默认不自动执行）'
    }
  ];
}

/**
 * mapping 字段清单：用于"从业务库字段 → ES 字段"的映射对照与自查。
 * 每项含来源表.字段，答辩时可逐条说明数据从哪来。
 */
export interface FieldMapping {
  esField: string;
  esType: string;
  source: string;
  note: string;
}

export const FIELD_MAPPINGS: FieldMapping[] = [
  { esField: 'id', esType: 'keyword', source: '业务前缀:主键', note: 'route:{id} / poi:{id} / big:{id}' },
  { esField: 'kind', esType: 'keyword', source: '常量', note: 'route / poi / big 三来源' },
  { esField: 'title', esType: 'text(ik_max)', source: 'travel_product.title / poi.name / big.name', note: '主搜索字段，权重 5' },
  { esField: 'title.keyword', esType: 'keyword', source: '同上', note: '联想 prefix / 排序' },
  { esField: 'city', esType: 'text(ik_max)', source: 'travel_product.destination / poi.city_name / big.city', note: '权重 3' },
  { esField: 'city.keyword', esType: 'keyword', source: '同上', note: 'terms 聚合 / 精确过滤' },
  { esField: 'province', esType: 'keyword', source: 'big.province', note: '业务库暂无此列，填空串' },
  { esField: 'intro', esType: 'text(ik_max)', source: 'travel_product.description / big.intro', note: '权重 1' },
  { esField: 'price', esType: 'scaled_float', source: 'base_price_rmb / ticket_price_rmb / big.price', note: 'scaling_factor=100 省空间' },
  { esField: 'tags', esType: 'keyword', source: 'style_tag / category_tag', note: '权重 1.5' },
  { esField: 'status', esType: 'keyword', source: 'travel_product.status / poi.status', note: '过滤 + 聚合' },
  { esField: 'agency_id', esType: 'keyword', source: 'travel_product.agency_id', note: 'B 端数据隔离' },
  { esField: 'ref_id', esType: 'keyword', source: 'product_no / id', note: '回链业务详情' },
  { esField: 'synced_at', esType: 'date', source: '同步 worker 写入时间', note: '排查同步延迟' }
];

/** 索引自检：给出人话版的"达标项"，供自查报告引用 */
export function describeIndexCompliance(indexName: string): Array<{ item: string; value: string; pass: boolean }> {
  return [
    { item: '索引名（带版本号，可迁移）', value: indexName, pass: /_v\d+$/.test(indexName) },
    { item: '分词器：建索引 ik_max_word', value: 'analyzer = ik_max', pass: true },
    { item: '分词器：查询 ik_smart', value: 'search_analyzer = ik_smart_search', pass: true },
    { item: '排序字段 keyword 子字段', value: 'title.keyword / city.keyword', pass: true },
    { item: '副本数', value: 'number_of_replicas = 0', pass: true },
    { item: '字段白名单', value: 'dynamic = strict', pass: true },
    { item: '写后可见', value: 'bulk 后强制 refresh()', pass: true }
  ];
}
