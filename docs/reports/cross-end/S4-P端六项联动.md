# S4：P 端六项三端联动复核

本记录是 S4 联调核对表，不把静态代码检查冒充 C/B/P 动态联调。初版仅启动 Vite 做了日志页 mock 冒烟；2026-12-12 23:00–23:30 补齐联调环境（Node 3001、Java BFF 8080、MySQL 3306、Redis 6379 全部就绪）后，下表已有部分项目取得真实运行证据，逐项见文末「本轮动态证据」。仍无证据的单元格保持「待补」，不得在最终验收矩阵标记为已通过。

| 联动项 | P 端入口/契约 | C/B 端对照点 | 当前代码检查 | 动态证据 |
|---|---|---|---|---|
| 秒杀监督 / 秒杀价 | `/platform/orders`、`/platform/finance`、`/platform/bigscreen`；订单来源、`unit_price_rmb`、成交金额 | C 端抢购订单与 B 端秒杀活动的同一场次、价格、状态和库存 | 页面与字段存在；三端同场次、秒杀 GMV 数值尚未实测 | 待补：三端截图、订单号、价格/金额/库存对照与并发压测结果 |
| AI 配置 / 审计 | `/platform/ai-service`；真实连接测试、配置保存、`sys_audit_log` | C `/ai/chat` 与 B `/agency/plans` 使用同一 provider 配置；检查生成 plan/session | P 端 GET/PUT/POST 路径存在；真实 key、配置变更生效和共同审计尚未实测 | 待补：变更前后 C/B 请求结果、平台审计行和 staff02 403 |
| 退款 / 结算 | `/platform/orders`、`/platform/finance`；平台结算确认与退款列表 | C 退款申请、B 退款审批、平台流水及订单最终状态 | 财务页面有结算确认和退款只读查询；平台退款审批入口是否满足联动需另核，不能由只读列表推断已通过 | 待补：同一订单 C/B/P 状态、退款金额、payment_record、名额回补 |
| 评价审核 | `/platform/audits` | C 端评价提交、B 端评分聚合 | 当前平台审核接口面向线路/特产；任务书中的评价审核域是否已落到 P 端需确认；不将线路审核等同评价审核 | 待补：review id、B 端评分聚合、P 端审核结果及权限拒绝 |
| 通知 / 审计 | `/platform/system-meta` 审计日志读取 | C 通知未读/已读，B 端订单/秒杀/客服触发 | 页面读取最近审计日志；通知发送记录是否写入审计需验证，当前没有以此推断通知联动完成 | 待补：三类通知记录、C 未读/已读和 P 审计查询截图 |
| 权限 / 菜单 / 漏斗 | `/platform/roles`、`/platform/analytics` | C/B 菜单、Node `requireAction`、同一套事件/漏斗口径 | 权限树保存与分析接口存在；跨端权限码和埋点数字尚未动态对照 | 待补：三端同码表、越权 403、分析漏斗与事件数据 |

## 本轮动态证据（2026-12-12 23:00–23:30）

| 联动项 | 已取得的证据 | 仍缺的环节 |
|---|---|---|
| 秒杀监督 / 秒杀价 | `route_stock` 中 route 1 / 2026-12-12 场次：`seckill_total_seats=20`、`seckill_sold_seats=5`、`seckill_price_rmb=199.00`；Redis `stock:1:2026-12-12=15` 恰为 20−5，缓存与 DB 剩余一致 | 无 C 端 `order_source=SECKILL` 样本订单（库内订单全为 NORMAL），无法做同场次金额与订单号对照；大屏秒杀 GMV 未核 |
| AI 配置 / 审计 | `/api/platform/ai-service` 200；`/api/platform/system-meta` 返回审计 3 条（含确认订单、编辑线路、下架产品各 1，操作人、对象号、`request_method+path` 齐全） | 真实 provider key 下的连通性 POST、配置保存后 C/B 请求是否同时生效 |
| 退款 / 结算 | `/api/platform/finance/summary`、`settlements`、`refunds` 均 200；P 端结算确认已实跑：`POST /settlements/2/confirm` → 200/`SETTLED`+`settled_at`，重复确认 → 409/20010；`payment_record` 含 `status=REFUNDED` 与 `refunded_at`/`refund_reason`，`tour_order` 有 REFUNDED 样本 `SO2026111110`；验收后已按备份回滚 | 同一订单 C 端申请 → B 端审批 → P 端流水三段串起来的状态与金额对照未做 |
| 评价审核 | `order_review` 表**没有审核状态列**（只有 `order_id`、`rating` 等），平台 `/api/platform/audits` 面向线路/特产，不覆盖评价 | 任务书「评价审核」在 P 端没有落点，属口径差异，需产品确认后另立需求，不能标通过 |
| 通知 / 审计 | 平台审计读取链路已通（见上行）；`sys_audit_log` 由 Node `auditRouter` 统一写入 | C 端通知未读/已读与 B 端订单/秒杀/客服三类通知是否写审计，未做 |
| 权限 / 菜单 / 漏斗 | staff02（AGENCY_STAFF）访问 `/api/platform/overview` 返回 403 / code=20013；`/api/platform/roles` 5 条、`/api/platform/permissions` 31 条、角色 5 权限幂等保存回读 17 条一致 | 三端同一权限码表逐条对照、分析漏斗与实际事件数据核对未做 |

## 已核对的 P 端边界

- 平台日志中心继续使用 `system:permission:query`，不改现有权限码。
- 平台角色页保存走 BFF `PUT /api/platform/roles/{id}/permissions`，请求体为 `permission_ids`；最终授权仍由 Node RBAC 裁决。
- 平台 AI 连通性按钮调用真实 `POST /api/platform/ai-service/test`，但需有可用服务端密钥才能完成运行验收。
- 大屏数字读取预聚合数据；停止/恢复 `dashboard-preagg` 的行为需要与定时任务动态验收一并记录。

## 结论

代码级入口和契约已列明；六项中「权限/菜单」与「通知/审计」的 P 端一侧、以及秒杀场次的库存一致性已取得真实运行证据（见上表），其余跨端对照、三端截图与金额/状态串联仍待补验。未取得证据的项不得在最终验收矩阵标记为“已通过”。
