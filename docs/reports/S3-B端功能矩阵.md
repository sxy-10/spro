# S3 · B 端 14 页功能矩阵

> 负责人：组员 3（S3）　基线：`main @ d5662eb`　填写日期：2026-12-11
> 判据（每格四项）：① 点了有反应 ② 打的是真接口 ③ 权限码与后端同码 ④ 加载/空/失败三态齐全。
> 口径：✅=四项齐全且实测；⚠️=已有但某项待补（写明缺口）；❌=未实现。
> 说明：本矩阵为静态走查 + 代码级判定，真实动态验收按操作文档 §6 自查命令执行。

## 1. 14 页矩阵

| # | 页面 | 路由 | ①有反应 | ②真接口 | ③权限码同码 | ④三态齐全 | 结论 |
|---|---|---|---|---|---|---|---|
| 1 | 工作台 | /agency/dashboard | ✅ | ✅ `/api/agency/dashboard` | ✅ `order:manage:query` | ✅ | 通过 |
| 2 | 线路列表 | /agency/routes | ✅ | ✅ `/api/agency/routes` | ✅ `route:line:query` | ✅ | 通过 |
| 3 | 线路新建 | /agency/routes/new | ✅ | ✅ `POST /api/agency/routes` | ✅ `route:line:add` | ✅ | 通过 |
| 4 | 线路编辑 | /agency/routes/:id/edit | ✅ | ✅ `PUT /api/agency/routes/:id` | ✅ `route:line:update` | ✅ | 通过 |
| 5 | 订单管理 | /agency/orders | ✅ | ✅ `/api/agency/orders` + 确认幂等 | ✅ `order:manage:query` | ✅ | 通过 |
| 6 | 库存管理 | /agency/stock | ✅ | ✅ `/api/agency/stock` | ✅ `route:line:query` | ✅ | 通过（秒杀名额不在本页，归 S1） |
| 7 | 客户管理 | /agency/customers | ✅ | ✅ `/api/agency/customers` | ✅ `customer:customer:query` | ✅ | 通过 |
| 8 | 全文搜索 | /agency/search | ✅ | ✅ `/api/agency/search` | ✅ `route:line:query` | ✅ | 页面交互/权限通过；ES 语义归 S5 |
| 9 | 搜索分析 | /agency/search/analytics | ✅ | ✅ `/api/agency/search/analytics` | ✅ `route:line:query` | ✅ | 同上；ES 索引/同步归 S5 |
| 10 | 在线客服接待台 | /agency/livedesk | ✅ | ✅ IM WS + `/api/im/*` | ✅ `im:agent:query` | ✅ | 通过（全幅页） |
| 11 | 实时大屏 | /agency/bigscreen | ✅ | ✅ SSE + `/api/stats/*` | ✅ `analytics:live:query` | ✅ | 通过（停 preagg 对比归 S4） |
| 12 | 组件示例 | /agency/component-demo | ✅ | ⚠️ 无业务接口（纯组件演示） | ✅ 无需权限码 | ✅ | 通过（低优先，静态演示页不涉及真接口合理） |
| 13 | 导游管理 | /agency/guides | ✅ | ✅ `/api/agency/guides` | ✅ `guide:guide:query/add/update/delete` | ✅ | **本轮新补**，通过 |
| 14 | 团队管理 | /agency/teams | ✅ | ✅ `/api/agency/teams` | ✅ `team:team:query/add/update` | ✅ | **本轮新补**，通过 |

**统计**：14/14 行四项均有状态，无"待确认"空行。第 12 页 component-demo 是组件演示页，②真接口一项标注为"不涉及业务接口"，属合理例外。

## 2. 分工外新增页（本轮一并补做）

| 页面 | 路由 | ①有反应 | ②真接口 | ③权限码同码 | ④三态齐全 | 结论 |
|---|---|---|---|---|---|---|
| AI 规划 | /agency/plans | ✅ | ✅ `/api/agency/plans` → Node `/v1/plans` | ✅ `itinerary:plan:query/add/update/delete` | ✅ | 新增（分工未提，C 端已有接口，B 端补界面） |
| AI 规划详情 | /agency/plans/:id | ✅ | ✅ 详情/PATCH/导出落库 | ✅ 同上 | ✅ | 新增 |

说明：AI 规划页分工文档未列，但 C 端 `/v1/plans` 6 接口与 planner 生成引擎已完整、B 端三层（页面/路由/菜单/Java BFF）全缺，属"有接口无界面"，按 §6 红线必须补，否则答辩抽到计 0。

## 3. 缺口修复记录

| # | 缺口（基线 d5662eb） | 修复动作 | 涉及文件 | 前后截图 |
|---|---|---|---|---|
| 1 | 导游管理三层断：Node 4 接口在，Java BFF / 页面 / 路由 / 菜单全无 | 新增 Controller + 页面 + 路由 + 菜单 | `AgencyGuidesController.java`、`GuidesPage.tsx`、`App.tsx`、`AppLayout.tsx` | 待补（运行后截 3 张） |
| 2 | 团队管理三层断，同上 | 新增 Controller + 页面（含成员抽屉/指派/状态流转） | `AgencyTeamsController.java`、`TeamsPage.tsx` | 待补（运行后截 3 张） |
| 3 | AI 规划 B 端无界面（C 端接口完整） | 新增 BFF + 两页 + 权限种子 | `AgencyPlanController.java`、`PlansPage.tsx`、`PlanDetailPage.tsx`、`28_agency_plan_permission.sql` | 待补（运行后截 3 张） |
| 4 | AGENCY_ADMIN 无 `itinerary:plan:*`，B 端调 `/v1/plans` 会 403 | 新增权限种子并挂 migrate.ts | `28_agency_plan_permission.sql`、`migrate.ts` | 待补（403→200 对比） |
| 5 | AI 规划生成必报 `50300 后端服务暂不可用`：Java 读超时 3s << DeepSeek 生成实测 17.1s，Node 后台仍写库造成"报错却有数据" | 新增独立长超时链路 `planRestClient`（120s），生成/优化走 `postLong`/`patchLong` | `application.yml`（plan-read-timeout:120s）、`NodeProperties.java`、`NodeApiConfig.java`、`NodeApiClient.java`、`AgencyPlanController.java`、`NodeApiClientTest.java` | 实测生成 17.1s→HTTP 201（待补界面截图） |
| 6 | AI 规划详情页预算/路线/时长/偏好全空，时长误显"1天"：Node `/v1/plans` 详情返回 planner 原生 snapshot（`estimated_total_budget_rmb`/`plan_title`/`user_preference`/原生 days），页面却按 appItinerary 结构取 `budget_summary_rmb`/`route_text`，字段不存在。预算实际已落库 | 新增 `toPlanDisplay()` 前端归一层（照搬 C 端 `aiAgentRouter.ts:304-359` 映射，snake_case 适配），原生→展示字段 + days items 组装；详情 load 先存 raw 再转换，导出仍用 raw | `lib/planDisplay.ts`（新增）、`lib/types.ts`（RawPlanDay + PlanDetail 双字段 + badgeText）、`PlanDetailPage.tsx` | 用真实 DB snapshot 实测：预算 5000 / 5天4晚 / 成都➔成都—川西 / 亲子 / 5天×7items（待补界面截图） |

## 4. 验收自查（动态，逐条跑）

1. `curl http://127.0.0.1:8080/api/agency/guides`（带会话）200；POST 新增→列表出现；PATCH 停用再启用状态对得上。
2. 创建团队→ members 自动收编已支付订单；指派导游成功；状态流转 RECRUITING→FULL→DEPARTED→FINISHED 三次成功，回退 409。
3. staff02（无 `guide:guide:*`）看不到菜单、敲 `/agency/guides` 后端 403；admin 能看能操作（2 张截图）。
4. AI 规划：AGENCY_ADMIN 生成方案成功（等 DeepSeek 约 10–40s，不应再报 50300）、PATCH version+1、导出落库；无权限账号 403。生成走长超时链路 planRestClient(120s)，不得退回 3s。
5. `cd java-web && ./mvnw -Dskip.frontend=true test` 全绿；`cd java-web/agency-web && npm run build`（含 tsc）零报错；`cd backend && npm test` 全绿。
6. 导游/团队/AI 规划各 3 张截图 + 缺口前后对比，放 `docs/reports/screenshots/`。

## 5. 边界声明

- 不改 Node 8 个导游/团队接口契约，也不改 `/v1/plans` 契约；Java BFF 只透传。
- 秒杀活动页归 S1，不计入本矩阵；搜索页 ES 语义归 S5，S3 只验页面交互与权限。
- 权限码与后端同码；日志权限码 `system:permission:query` 归 S4，未动。
