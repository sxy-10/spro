# S6 验收截图索引（2026-12-05 晚）

采集方式：Playwright（本机 `ms-playwright/chromium-1243`）→ Vite `5174` → Java BFF `8080` → Node `3001` → Elasticsearch `8.9.2`。
登录走**真实图形验证码**（开发环境 `dev_code`）后复用 `storageState`；视口 1440×900，截首屏（非整页）。
机构端账号 `admin / Admin@2026`（AGENCY_ADMIN，agency_id=1），平台端 `super / Admin@2026`（SUPER_ADMIN）。

## 一、机构端 9 页

| 文件 | 页面 | 路由 | 首屏要点 |
|---|---|---|---|
| `01-agency-dashboard.png` | 工作台 | `/agency/dashboard` | 指标卡 + 趋势 |
| `02-agency-routes.png` | 线路管理 | `/agency/routes` | 列表 + 查询 |
| `03-agency-route-new.png` | 新建线路 | `/agency/routes/new` | 表单四要素 |
| `04-agency-orders.png` | 订单管理 | `/agency/orders` | 三列可排序 |
| `05-agency-stock.png` | 库存管理 | `/agency/stock` | 列表 + 三态 |
| `06-agency-customers.png` | 客户管理 | `/agency/customers` | 列表 + 查询 |
| `07-agency-livedesk.png` | 在线客服 | `/agency/livedesk` | 队列 + `WS 实时在线` |
| `08-agency-search.png` | 全文搜索 | `/agency/search` | 状态条 17 文档 / 0 待同步 / 0 死信 |
| `09-agency-search-analytics.png` | 搜索分析 | `/agency/search/analytics` | 聚合卡 + 图表 |

## 二、平台端 10 页

`10` 总览 / `11` 订单 / `12` 财务 / `13` 分析 / `14` 机构 / `15` 账号 / `16` 审核 / `17` AI 服务 / `18` 系统参数 / `19` 角色权限，路由均为 `/platform/*`。

> 平台页依赖 `analytics:platform:query` 等权限码；本机补种前 10/13/16 三页全 403（含 SUPER_ADMIN），补种后正常出数——仓库种子仍需 S1 补，详见 `S6-自查报告.md` 7.3。

## 三、场景与检索证据

| 文件 | 场景 | 结论 |
|---|---|---|
| `20-agency-orders-sort.png` | 点"金额"列表头 | 请求由 `sort=-created_at` 变 `sort=total_amount`，列头显示排序态 |
| `21-agency-livedesk-online.png` | 客服台正常态 | `● WS 实时在线` |
| `22-agency-livedesk-offline.png` | 客服台断网 | `● 退避重连中…`，队列区 `Failed to fetch` 不白屏 |
| `23-agency-search-result.png` | 搜"大理" | 2 条 / 23ms / 标题与简介高亮 |
| `24-agency-search-suggest.png` | 输入"大" | 9 项候选 + 键盘操作提示 |
| `25-agency-search-highlight.png` | 搜"古城" | 2 条 / 20ms / 命中词橙红高亮 |
| `26-agency-search-empty.png` | 搜"zzzz" | 空态引导（非空白） |
| `27-agency-search-error.png` | 拦截 `/query` 模拟后端不可用 | 错误态 + "重试"，恢复后重试命中 2 条 |

## 四、复现方式

1. ES：本机 zip 免安装 8.9.2 + IK（`127.0.0.1:9200`，`xpack.security=false`，堆 1g）。
2. 后端：`cd backend && ES_NODE=http://127.0.0.1:9200 npx tsx src/server.ts`（3001）。
3. BFF：`JAVA_HOME=<jbr-21> java -jar java-web/target/admin-web-0.1.0-SNAPSHOT.jar`（8080；JDK 25 起不来）。
4. 前端：`cd java-web/agency-web && npx vite --port 5174 --strictPort`。
5. 截图脚本：`C:\Users\asus\s6-shots\run.cjs`（19 页 + 2 场景）、`l3-tests.cjs`（L3 十项）、`reshoot-search.cjs`（搜索页补拍）。
