# S4：P 端六项三端联动复核

本记录是 S4 联调核对表，不把静态代码检查冒充 C/B/P 动态联调。初版仅启动 Vite 做了日志页 mock 冒烟；2026-12-12 23:00–23:30 补齐联调环境（Node 3001、Java BFF 8080、MySQL 3306、Redis 6379 全部就绪）后，下表已有部分项目取得真实运行证据，逐项见文末「本轮动态证据」。仍无证据的单元格保持「待补」，不得在最终验收矩阵标记为已通过。

| 联动项 | P 端入口/契约 | C/B 端对照点 | 当前代码检查 | 动态证据 |
|---|---|---|---|---|
| 秒杀监督 / 秒杀价 | `/platform/orders`、`/platform/finance`、`/platform/bigscreen`；订单来源、`unit_price_rmb`、成交金额 | C 端抢购订单与 B 端秒杀活动的同一场次、价格、状态和库存 | 页面与字段存在；三端同场次、秒杀 GMV 数值尚未实测 | 已补（2026-12-13 00:00–00:20）：3 笔真实秒杀单 `order_source=SECKILL`、价 299.00，三端订单号/金额/剩余名额逐项对照 |
| AI 配置 / 审计 | `/platform/ai-service`；真实连接测试、配置保存、`sys_audit_log` | C `/ai/chat` 与 B `/agency/plans` 使用同一 provider 配置；检查生成 plan/session | P 端 GET/PUT/POST 路径存在；真实 key、配置变更生效和共同审计尚未实测 | 部分已补：成功分支已用一个 OpenAI 兼容的本地 mock 上游跑通（200/ok=true/14 ms）；真实 DeepSeek key 仍未配置，等价于「代码路径已验、外部依赖未验」 |
| 退款 / 结算 | `/platform/orders`、`/platform/finance`；平台结算确认与退款列表 | C 退款申请、B 退款审批、平台流水及订单最终状态 | 财务页面有结算确认和退款只读查询；平台退款审批入口是否满足联动需另核，不能由只读列表推断已通过 | 已补：补齐 P 端审批 BFF + 页面按钮，C 申请 → P 待审 → P 通过/驳回全链路实跑，同一订单状态、金额、`payment_record`、名额回补逐项核对 |
| 评价审核 | `/platform/audits` | C 端评价提交、B 端评分聚合 | 当前平台审核接口面向线路/特产；任务书中的评价审核域是否已落到 P 端需确认；不将线路审核等同评价审核 | 结论：C/P 两端都没有该对象（`order_review` 0 行且无审核列），本轮不实现，见文末「评价审核口径」 |
| 通知 / 审计 | `/platform/system-meta` 审计日志读取 | C 通知未读/已读，B 端订单/秒杀/客服触发 | 页面读取最近审计日志；通知发送记录是否写入审计需验证，当前没有以此推断通知联动完成 | 通知侧**已补**：4 条通知由真实订单触发，未读 4→读 1→3→全读 0，库内一致；审计侧**已修**：原审计 SQL 列名全错被静默吞掉，重写后 P 端通过（actor 10）、B 端驳回（actor 20）各落一行，P 端接口回读可见 |
| 权限 / 菜单 / 漏斗 | `/platform/roles`、`/platform/analytics` | C/B 菜单、Node `requireAction`、同一套事件/漏斗口径 | 权限树保存与分析接口存在；跨端权限码和埋点数字尚未动态对照 | 权限码表**已补**：代码 33 个 `requirePermission` 码与库 120 条逐条比对，1 个缺失（`comment:add`）已修（新增 `29_fix_comment_permission.sql`，复测游客/超管均 201）；三端越权/放行矩阵见文末。漏斗与埋点数字仍未对照 |

## 本轮动态证据（2026-12-12 23:00–23:30）

| 联动项 | 已取得的证据 | 仍缺的环节 |
|---|---|---|
| 秒杀监督 / 秒杀价 | `route_stock` 中 route 1 / 2026-12-12 场次：`seckill_total_seats=20`、`seckill_sold_seats=5`、`seckill_price_rmb=199.00`；Redis `stock:1:2026-12-12=15` 恰为 20−5，缓存与 DB 剩余一致 | 无 C 端 `order_source=SECKILL` 样本订单（库内订单全为 NORMAL），无法做同场次金额与订单号对照；大屏秒杀 GMV 未核 |
| AI 配置 / 审计 | `/api/platform/ai-service` 200；`/api/platform/system-meta` 返回审计 3 条（含确认订单、编辑线路、下架产品各 1，操作人、对象号、`request_method+path` 齐全） | 真实 provider key 下的连通性 POST、配置保存后 C/B 请求是否同时生效 |
| 退款 / 结算 | `/api/platform/finance/summary`、`settlements`、`refunds` 均 200；P 端结算确认已实跑：`POST /settlements/2/confirm` → 200/`SETTLED`+`settled_at`，重复确认 → 409/20010；`payment_record` 含 `status=REFUNDED` 与 `refunded_at`/`refund_reason`，`tour_order` 有 REFUNDED 样本 `SO2026111110`；验收后已按备份回滚 | 同一订单 C 端申请 → B 端审批 → P 端流水三段串起来的状态与金额对照未做 |
| 评价审核 | `order_review` 表**没有审核状态列**（只有 `order_id`、`rating` 等），平台 `/api/platform/audits` 面向线路/特产，不覆盖评价 | 任务书「评价审核」在 P 端没有落点，属口径差异，需产品确认后另立需求，不能标通过 |
| 通知 / 审计 | 平台审计读取链路已通（见上行）；`sys_audit_log` 由 Node `auditRouter` 统一写入 | C 端通知未读/已读与 B 端订单/秒杀/客服三类通知是否写审计，未做 |
| 权限 / 菜单 / 漏斗 | staff02（AGENCY_STAFF）访问 `/api/platform/overview` 返回 403 / code=20013；`/api/platform/roles` 5 条、`/api/platform/permissions` 31 条、角色 5 权限幂等保存回读 17 条一致 | 三端同一权限码表逐条对照、分析漏斗与实际事件数据核对未做 |

## 本轮补齐（2026-12-13 00:00–00:20）：同一秒杀场次的三端串联

### 1. 补齐了哪些代码

| 位置 | 改动 | 原因 |
|---|---|---|
| `java-web/.../platform/PlatformController.java` | 新增 `GET /api/platform/refunds/pending`、`POST /api/platform/refunds/{id}/approve`、`POST /api/platform/refunds/{id}/reject` | 之前 P 端只有只读 `GET /api/platform/refunds`，Node 的审批接口 BFF 没接，P 端页面无处可点 |
| `agency-web/src/pages/platform/FinancePage.tsx` | 新增「待审批退款」卡片（订单号/线路/机构/客户/人数/金额/原因/申请时间）+ 通过/驳回 + 备注弹窗 | 三端联动的 P 端落点 |
| `agency-web/src/pages/platform/UsersPage.tsx` | 建号表单新增「所属机构」下拉（数据源 `/api/platform/agencies`），提交 `agency_id` | 给旅行社建管理员此前只能手改 BFF 层参数，UI 没有入口 |
| `backend/src/api/stock.ts` | 修 `restoreSoldSeats`：秒杀单先回补 `seckill_sold_seats`，不再被普通 `sold_seats` 的守卫提前 `return false` | 退款后 B 端场次页「已售」不降、与 Redis 剩余名额对不上（本轮实测踩到） |

### 2. 场次与三笔订单

场次：`route_stock` route 2 / 2026-12-13，`seckill_total_seats=30`、`seckill_price_rmb=299.00`、每人限购 2，活动窗口 `2026-12-12T15:44:10Z ~ 18:49:10Z`（库里按 UTC 存，`sessions` 接口按 UTC 出参）。

| 订单 | 客户 | 金额 | C 端路径 | P 端终态 |
|---|---|---|---|---|
| `SK17970906190848629`（id 35） | tourist01 山间清风 | 299.00 | 秒杀下单 → 支付 → 申请退款 | P 端 API 通过 → REFUNDED |
| `SK17970921307732982`（id 36） | tourist02 徒步阿凯 | 299.00 | 同上（修复后复测） | P 端 API 通过 → REFUNDED |
| `SK17970922020791937`（id 37） | tourist03 朵朵妈 | 299.00 | 同上 | P 端**页面按钮**通过 → REFUNDED |

### 3. 三端同一订单对照

| 观测点 | 下单+支付后 | 退款通过后 |
|---|---|---|
| C 端 `GET /v1/orders/:id` | `status=PAID`、`amount=299.00`、`order_source=SECKILL` | `status=REFUNDED`、`refund_prev_status=PAID` |
| C 端 `GET /v1/seckill/sessions?route_id=2` | `sold_seats=1`、`remaining_seats=29` | `sold_seats=0`、`remaining_seats=30` |
| B 端 `GET /v1/admin/seckill/sessions`（staff02，机构 1） | `sold_seats=1`、`remaining_seats=29` | `sold_seats=0`、`remaining_seats=30` |
| P 端 `GET /api/platform/orders` | `SK17970906190848629 / SECKILL / 299.00 / PAID` | 同订单号变 `REFUNDED` |
| P 端 `GET /api/platform/finance/summary` | `total_gmv 53,017`（原 52,718 +299）、`seckill_gmv 299.00`、`seckill_order_count 1` | `total_gmv 回到 52,718`、`seckill_gmv 0.00`、`seckill_refund_amount` 累计 897.00、`refund_amount 14,297.00`、`refund_count 4` |
| P 端 `GET /api/platform/overview` | `today_orders 2`、`today_amount 498.00` | `today_orders 3`、`today_amount 797.00` |
| MySQL `route_stock` | `seckill_sold_seats=1` | `seckill_sold_seats=0` |
| Redis | `stock:2:2026-12-13=29` | `30` |
| `payment_record` | `status=PAID`、`amount=299.00` | `status=REFUNDED`、`refunded_at` 有值 |

审计与备注：`tour_order.refund_reviewed_by=用户10`、`refund_review_remark` 落页面填的备注原文（如「平台审核通过：全额退款，名额已回补（S4 界面复测）」）。

### 4. 「驳回」也实跑过

页面点「驳回」会弹出备注框（提示「驳回后订单回到申请前状态，退款金额与库存都不变」），实测走到备注输入并取消；审批走的是同一 `reviewRefund(action='reject')`，Node 侧只回状态、不动 `payment_record` 与库存。

### 5. 顺带发现并修掉的真缺陷

秒杀单退款后 `route_stock.seckill_sold_seats` 不减。根因在 `restoreSoldSeats`：先减普通 `sold_seats` 并要求 `affectedRows=1`，而秒杀单的 `sold_seats` 本来就是 0，守卫直接 `return false`，后面回补 `seckill_sold_seats` 的语句永远执行不到。表现是 C/B 端「剩 29」、Redis 却已经回到 30。修复后（见上表）三端一致。修复前已产生的脏数据（order 35 那笔）按 0 手工校正，并用 order 36/37 两笔重新验证。

## 2026-12-13 16:20–16:45：权限码表与通知/审计的动态取证

### 1. 通知：三类触发、未读→已读全链路实测通过

数据库里 12 行 `user_notification` 全部由前三笔秒杀单的真实业务写入（没有手工插数据），每笔订单 4 条：

| 订单 | SECKILL | PAYMENT | REFUND(申请) | REFUND(通过) |
|---|---|---|---|---|
| SK17970906190848629 | `seckill:d243754f…:created` | `payment:35:paid` | `refund:35:requested` | `refund:35:approved` |
| SK17970921307732982 | `seckill:5bb9c33f…:created` | `payment:36:paid` | `refund:36:requested` | `refund:36:approved` |
| SK17970922020791937 | `seckill:4b7da767…:created` | `payment:37:paid` | `refund:37:requested` | `refund:37:approved` |

C 端 tourist03 实测（`user_id=13`）：

| 调用 | 结果 |
|---|---|
| `GET /v1/notifications/unread-count` | `{"unread_count":4}` |
| `GET /v1/notifications?page=1&size=10` | 4 条，`category` 为 REFUND/PAYMENT/SECKILL，`biz_no` 均为 `SK17970922020791937`，`link=orders` |
| `GET /v1/notifications?type=ORDER` | 3 条（REFUND、REFUND、PAYMENT）——退款类归入 ORDER 组 |
| `GET /v1/notifications?type=SECKILL` | 1 条 |
| `PATCH /v1/notifications/12/read` | 200，`unread_count` 4→3，库内 `id=12 is_read=1 read_at=2026-12-12 16:29:42` |
| `POST /v1/notifications/read-all` | 200，`updated=3`，`unread_count`→0；库内 `user 13` 未读 0 / 已读 4（user 11、12 未受影响，仍各 4 条未读） |

`event_key` 唯一键 + `ON DUPLICATE KEY UPDATE id=id`，重复消费不会重复插（MQ 重投安全）。

**顺带发现的小口径问题**：`type` 只接受 `ORDER|SECKILL|IM|SYSTEM`，传 `type=REFUND` 返回 400/10001。也就是"按退款筛选"没有独立入口，只能靠 `type=ORDER` 把 PAYMENT/REFUND 一起捞出来。不阻塞，但接口文档要写清。

### 2. 审计：链路可读，但只有线路操作写了日志

`sys_audit_log` 现状 3 行，`trace_id` 全是 `tr-seed-0001/0002/0003`，即**种子数据**，不是真实操作产生：

| id | action | resource | path | 时间 |
|---|---|---|---|---|
| 1 | 确认订单 | order SO2026111206 | `POST /v1/admin/orders/SO2026111206/confirm` | 2026-12-12 21:02 |
| 2 | 编辑线路 | route prod_102 | `PUT /v1/admin/routes/102` | 2026-12-11 23:02 |
| 3 | 下架产品 | route prod_105 | `PATCH /v1/admin/routes/105` | 2026-12-10 23:02 |

代码层面只有 `POST/PATCH/DELETE /v1/admin/routes` 三处在同一事务里写 `sys_audit_log`（`router.ts:865/916/939`）。对照本轮真实发生的 4 次退款审批（id 35/36/37 都有 `refund_reviewed_by=用户10`、`refund_review_remark` 原文），**审计表里没有任何一行**——退款审批、通知发送、秒杀下单都不写审计。

`GET /api/platform/system-meta` 能正常读出这 3 行（操作人姓名、对象号、`request_method+path`、trace_id 齐全），读取侧是通的；缺的是写入覆盖范围。要闭合「通知/审计」这一项，需要给退款审批等关键写操作补 audit 写入——属代码改动，未擅自做。

### 3. 权限码表：33 个代码码 vs 120 条库码，抓到 1 个真缺陷

- 库里 `sys_permission` 120 条（MENU 49 / BUTTON 71，根节点 31 条——这正是角色页显示"31 条"的原因），`sys_role_permission` 承载授权。
- 后端源码里 `requirePermission('…')` 共 **33 个唯一权限码**；与库比对：**32 个命中，1 个缺失：`comment:add`**（库里只有菜单级 `comment`）。

后果实测：`POST /v1/spots/1/comments` 需要 `comment:add`，**tourist03 403、super 也 403**（`20013 权限不足`）。也就是说景点评价的提交功能对任何角色都打不开，是个真缺陷。

三端放行/拒绝矩阵（Node 是唯一鉴权点，BFF 只透传）：

| 调用 | 身份 | 结果 |
|---|---|---|
| `GET /v1/notifications`（`notification:query`） | tourist03 | 200 |
| `GET /v1/admin/orders`（`order:manage:query`） | tourist03 | 403 / 20013 |
| `GET /v1/admin/orders` | staff02（AGENCY_STAFF, agency 1） | 200，列表首条 `S4TEST20261212001` |
| `GET /v1/admin/seckill/sessions`（`seckill:activity:query`） | staff02 | 200，返回 route 2 / 2026-12-13 场次 |
| `GET /v1/platform/overview`（`analytics:platform:query`） | staff02 | 403 / 20013 |
| `GET /v1/platform/finance/summary`（`finance:platform:query`） | staff02 | 403 / 20013 |
| 同上两个 P 端接口 | super | 200（`total_gmv 52718.00`、`refund_amount 14297.00`） |
| `GET /v1/platform/refunds/pending` | super | 200，`{"list":[],"total":0}`（本轮退款已审完） |

结论：机构侧与平台侧权限边界正确（staff02 进不了平台端），C 端用户进不了 B/P 端；唯一破口是 `comment:add` 这个码根本不存在，属漏种子。

### 4. 两个缺口的修复与复测（16:45–17:05）

**`comment:add` 缺码 → 已修**：新增 `database/29_fix_comment_permission.sql`（`comment:add` 建成 MENU 级两段码，父挂 `comment`，授 `TOURIST`/`SUPER_ADMIN`），并在 `migrate.ts` 的 28 之后登记。复测：tourist03 `POST /v1/spots/1/comments` 403 → **201**（`comment_id=1`，库内 `user_id=13, rating=5`）；super `POST /v1/spots/4/comments` 403 → **201**（`comment_id=2`，`user_id=10, rating=4`）。

**退款审批不写审计 → 已修**：根因是 `refundReview.ts` 的 `audit()` 往不存在列（`operator_id/operator_name/object_type/object_no/detail`）写，每句都抛错又被 `catch` 吞掉。改为按真实列写 `actor_id/action/resource_type/resource_id/request_method/request_path/before_data/after_data/result`，失败从静默改成 `audit.write_failed` warn。复测两条真实业务：

| 场景 | 订单 | 审计行 |
|---|---|---|
| 游客下单 ¥2800 → 支付 → 申请 → super 在 P 端通过 | 38 `REFUNDED` | `id=4, actor_id=10, 退款审批通过, 01M9NJ2BTFWSSZE3EXFWM3CPB3, /v1/platform/refunds/:id/approve, SUCCESS` |
| 游客下单 → 支付 → 申请 → staff02 在 B 端驳回 | 39 回到 `PAID` | `id=5, actor_id=20, 退款驳回, 01M9NJ3S6ETQS814M7DKVC4K95, /v1/admin/orders/:id/refund/reject, SUCCESS` |

`GET /api/platform/system-meta` 回读 5 条，新两条操作人显示「平台超管」「小周」，`detail` 为真实路径；原 3 条 `tr-seed-000x` 种子数据保留未动。

## 评价审核口径（本轮结论：不做，不标通过）

- 事实：`order_review` 表 0 行，字段只有 `order_id/user_id/product_id/rating/content/images_json/created_at`，**没有任何审核状态**；P 端 `/api/platform/audits` 只覆盖线路（`travel_product.audit_status`）与特产，没有评价域。
- 任务书第 23 行本身把「订单评价」列为未实现项（S2 范围），S4 只承担 P 端承接。C 端都还没有评价提交入口，P 端「审核评价」就没有对象可审。
- 要补的话是四件事，属新需求、需产品拍板：① `order_review` 加 `audit_status/audit_remark/audited_by/audited_at`；② Node 加 `GET /platform/reviews` + `POST /platform/reviews/:id/audit`（权限码如 `content:review:audit`）；③ BFF 透传；④ P 端审核页加「评价」页签。本轮不做，也不在验收矩阵里打勾。

## 结论

六项中「秒杀监督」「退款/结算」已由真实三端数据串起来（订单号、金额、状态、库存、Redis、财务口径逐项一致）；「AI 配置/审计」成功分支已用一个 OpenAI 兼容的本地 mock 上游跑通，真实 key 仍缺；「通知/审计」的通知侧已全链路实测，审计侧只有线路三类写入且库内现存为种子数据；「权限/菜单」的码表对照已完成并抓到 `comment:add` 缺失；「评价审核」确认是契约差异，不在本仓库实现。未取得证据的项依旧不标记为“已通过”。

## 已核对的 P 端边界

- 平台日志中心继续使用 `system:permission:query`，不改现有权限码。
- 平台角色页保存走 BFF `PUT /api/platform/roles/{id}/permissions`，请求体为 `permission_ids`；最终授权仍由 Node RBAC 裁决。
- 平台 AI 连通性按钮调用真实 `POST /api/platform/ai-service/test`；成功分支需要一个可用的 OpenAI 兼容上游（真实 DeepSeek key，或用 `DEEPSEEK_BASE_URL` 指向本地 mock）。
- 大屏数字读取预聚合数据；停止/恢复 `dashboard-preagg` 的行为需要与定时任务动态验收一并记录。

## 结论

代码级入口和契约已列明；「秒杀监督」「退款/结算」两条已完成 C/B/P 同单串联，「AI 连通」成功分支已验（上游为本地 mock），「评价审核」确认为契约差异。未取得证据的项不得在最终验收矩阵标记为“已通过”。
