# 搜索 API 契约（S3 / rlzn）

> 全部接口经 Java BFF `/api/search/**` 暴露，转发到 Node `/v1/search/**`。
> 认证：浏览器 Session Cookie + XSRF；BFF 透传 Bearer token 给 Node。
> 统一响应包络：`{ code: 0, message: "ok", data: {...}, trace_id }`；失败 `code != 0`。

---

## 0. 通用错误码

| code | HTTP | 含义 | 前端处理 |
|---:|---:|---|---|
| 10001 | 400 | 参数错误（keyword 过长 / size 越界 / 非法 sort） | 表单校验提示，不发请求 |
| 20012 | 401 | 未登录或会话失效 | 跳登录页 |
| 20013 | 403 | 权限不足（缺 route:line:query） | 提示"无权限"，不重试 |
| 20014 | 429 | 限流（BFF 120 次/分 + Node 120 次/分） | 退避后重试，按钮禁用 |
| 40400 | 404 | 接口不存在 | 检查路径 |
| 50000 | 500 | 服务内部错误 | 显示"服务暂不可用 + 重试" |
| 50300 | 503 | ES / Node 不可达 | 显示"服务暂不可用 + 重试" |

---

## 1. GET /api/search/query —— 主搜索

### 请求参数

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|:---:|---|---|
| keyword | string | 否 | `''` | 搜索词，最长 100 字符；空串=热门推荐（match_all） |
| page | int | 否 | 1 | 页码 1-10000 |
| size | int | 否 | 20 | 每页 1-100 |
| kind | string | 否 | — | 来源过滤：route / poi / big，逗号分隔 |
| city | string | 否 | — | 城市精确过滤（keyword） |
| province | string | 否 | — | 省份精确过滤 |
| status | string | 否 | — | 状态：ON_SALE / OFF_SALE / ACTIVE |
| min_price | number | 否 | — | 最低价 |
| max_price | number | 否 | — | 最高价 |
| sort | enum | 否 | relevance | relevance / price_asc / price_desc / title_asc |
| explain | bool | 否 | false | 是否返回评分明细（诊断面板用） |
| agg_size | int | 否 | 12 | 聚合桶数量 1-50 |

### 响应 data

```jsonc
{
  "keyword": "古城",
  "total": 1234,
  "page": 1,
  "size": 20,
  "took_ms": 23,
  "hits": [
    {
      "id": "route:123",
      "score": 8.42,
      "source": {
        "kind": "route", "title": "大理古城三日游", "city": "大理",
        "province": "", "intro": "…", "price": 899.00,
        "tags": ["文化游"], "status": "ON_SALE",
        "agency_id": "5", "ref_id": "prod_001", "synced_at": "2026-12-02T…"
      },
      "highlight": { "title": ["大理<em>古城</em>三日游"] },
      "explanation": null,
      "highlightSources": [{ "field": "title", "fragments": ["…"], "hitCount": 1 }],
      "explanationFormatted": null
    }
  ],
  "diagnostics": {
    "quality": {
      "totalHits": 20, "titleHits": 16, "introOnlyHits": 4,
      "ratio": 0.8, "verdict": "质量良好：80% 命中来自标题"
    },
    "profile": {
      "fields": [{ "field": "title", "weight": 5 }, …],
      "fuzziness": "AUTO", "operator": "or（minimum_should_match 30%）",
      "analyzer": "ik_max_word（建索引）", "searchAnalyzer": "ik_smart（查询）",
      "highlightFields": ["title", "intro", "city"],
      "aggregationDimensions": ["city", "province", "kind", "status", "price(min/avg/max)"],
      "sort": "relevance", "filters": []
    }
  },
  "aggs": {
    "city": [{ "key": "大理", "doc_count": 120 }],
    "province": [], "kind": [], "status": [],
    "avg_price": 688.5, "min_price": 99, "max_price": 3999
  }
}
```

### 关键不变量

1. 机构账号（非 SUPER_ADMIN）**强制**带 agency_id 过滤，前端传的 agency_id 被忽略（Node 从会话取）；
2. keyword 经 `sanitizeKeyword` 转义 Lucene 保留字符，防查询注入；
3. 高亮片段由 ES 生成，前端只渲染 `<em>`，不二次搜字符串；
4. `total` 受 ES `track_total_hits: true` 保护，最多 10000  displayed by 分页。

---

## 2. GET /api/search/suggest —— 下拉联想

### 请求参数

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|:---:|---|---|
| prefix | string | 是 | — | 前缀词，1-50 字符 |
| limit | int | 否 | 8 | 候选数 1-20 |

### 响应 data

```jsonc
{
  "prefix": "大理",
  "suggestions": [
    { "text": "大理古城", "count": 42 },
    { "text": "大理市", "count": 18 }
  ],
  "took_ms": 4
}
```

**实现**：title.keyword prefix（boost 3）+ match_phrase_prefix（boost 1）+ city.keyword prefix（boost 2），
terms 聚合取候选词。前端融合本地历史与热词后展示。

---

## 3. GET /api/search/analytics —— 聚合分析

### 请求参数

| 参数 | 类型 | 必填 | 默认 |
|---|---|:---:|---|
| keyword | string | 否 | `''` |
| kind | string | 否 | — |
| city | string | 否 | — |
| agg_size | int | 否 | 20 |

### 响应 data

```jsonc
{
  "keyword": "",
  "by_city": [{ "key": "大理", "doc_count": 120 }],
  "by_province": [{ "key": "云南", "doc_count": 300 }],
  "by_kind": [{ "key": "route", "doc_count": 900 }],
  "by_status": [{ "key": "ON_SALE", "doc_count": 700 }],
  "avg_price": 688.5, "min_price": 99, "max_price": 3999
}
```

**注意**：本接口 `size=0`，只返回聚合不返回文档，百万数据也能毫秒级完成。

---

## 4. GET /api/search/status —— 状态与自检

### 响应 data

```jsonc
{
  "es": { "cluster_name": "docker-cluster", "status": "yellow", "number_of_nodes": 1 },
  "sync": {
    "running": true, "lastPollAt": "2026-12-02T…", "lastOutboxId": 1234,
    "pending": 0, "dead": 0, "lagSeconds": 0, "lastError": null,
    "docCount": 1000123, "consistent": true,
    "index": "travel_search_v1", "alias": "travel_search"
  },
  "index": "travel_search_v1",
  "alias": "travel_search",
  "indexCompliance": [
    { "item": "分词器：建索引 ik_max_word", "value": "analyzer = ik_max", "pass": true },
    …
  ],
  "fieldMappings": [
    { "esField": "title", "esType": "text(ik_max)", "source": "travel_product.title", "note": "权重 5" },
    …
  ],
  "queryProfile": { … }
}
```

用途：搜索页顶部状态条 + 答辩时逐条展示索引达标项。

---

## 5. GET /api/search/hot-words / history

### hot-words 响应

```jsonc
{ "hot_words": [{ "keyword": "古城", "count": 128, "avg_took_ms": 21 }] }
```

来源：`search_query_log` 近 7 天按 keyword 分组，count 降序 Top20。

### history 响应

```jsonc
{ "history": [{ "keyword": "大理", "result_count": 42, "created_at": "2026-12-02T…" }] }
```

来源：当前用户近 20 条搜索记录；前端另有 localStorage 兜底（见 useSearchHistory）。

---

## 6. 管理接口（需 route:line:update）

| 接口 | 方法 | body | 说明 |
|---|---|---|---|
| `/api/search/admin/rebuild` | POST | — | 全量重建索引 + refresh + count 校验 |
| `/api/search/admin/replay` | POST | `{limit?, entity_type?, since?, include_failed?}` | 有边界地重放死信 |
| `/api/search/admin/sync/prune` | POST | `{days?}` | 清理 N 天前的 DONE outbox（1-90，默认 7） |
| `/api/search/bigdata/query` | GET | `?keyword=&size=` | T6 百万数据压测查询入口 |

Node 侧另有（仅供内部/压测，BFF 未暴露）：
- `GET /v1/search/admin/sync/verify`：一致性校验报告
- `GET /v1/search/admin/sync/audit-gap`：审计日志 vs outbox 双写遗漏检测
- `GET /v1/search/admin/index/migrate-preview`：索引迁移 6 步计划预览
- `POST /v1/search/admin/sync/canal`：Canal/binlog 消息接入

---

## 7. 调用示例（前端）

```ts
import { search, suggest, analytics } from './lib/searchApi'

// 主搜索（防抖后调用）
const result = await search({
  keyword: '大理古城', page: 1, size: 20, sort: 'relevance'
})

// 联想（300ms 防抖后调用）
const suggestions = await suggest('大理', 8)

// 聚合分析
const agg = await analytics('', undefined, '大理')
```

---

## 8. 契约测试

`backend/src/search/integration.test.ts` 的 8 项契约测试断言：
前端参数名 ↔ BFF @RequestParam、BFF 路径 ↔ Node 路由、响应字段 ↔ TS 类型、
高亮结构、同步状态字段、三件套接线、权限码一致性、冻结区不被引用。

运行：`cd backend && npm run test:search`（42 项全绿）。
