# 0 停机索引迁移实测（2026-12-13T12:16:39.830Z）

- ES：s5-verify green（nodes=1）
- 索引 / 别名：travel_search_v1 → travel_search
- 迁移前文档数：200000
- 探针：真实 HTTP 打 GET /v1/search/query?keyword=古城&size=1，间隔 200ms

| # | 步骤 | 对象 | 耗时(ms) | 说明 |
|---:|---|---|---:|---|
| 1 | check | travel_search | 18 | 别名 travel_search 当前指向 travel_search_v1 |
| 2 | check | travel_search_v2 | 16 | travel_search_v2 不存在，可以安全创建 |
| 3 | create | travel_search_v2 | 639 | 已按最新 mapping 创建 travel_search_v2（未绑别名，线上仍读 travel_search_v1） |
| 4 | verify | travel_search_v1 | 10 | travel_search_v1 现有 200000 条 |
| 5 | reindex | travel_search_v1 → travel_search_v2 | 14215 | 搬运 200000 条，ES 耗时 14206ms |
| 6 | refresh | travel_search_v2 | 602 | 已强制 refresh，新索引可查 |
| 7 | verify | travel_search_v1 vs travel_search_v2 | 17 | 两边都是 200000 条，允许切别名 |
| 8 | alias | travel_search → travel_search_v2 | 253 | 别名原先指向 [travel_search_v1]，已切到 travel_search_v2 |
| 9 | smoke | travel_search | 33 | 经别名 travel_search 搜索命中 10000 条（2026-12-13T12:16:37.573Z） |

- 迁移总耗时：**15804 ms**（15.80s）
- travel_search_v1 → travel_search_v2，切别名后经别名命中：10000

| 探针指标 | 数值 |
|---|---:|
| 总请求数 | 81 |
| 非 200 响应 | 0 |
| 200 但命中 0 条 | 0 |
| P50 | 52 ms |
| P95 | 61 ms |
| 最大 | 70 ms |