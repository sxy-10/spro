# S4：P 端六项三端联动复核

本记录是 S4 联调核对表，不把静态代码检查冒充 C/B/P 动态联调。本次仅启动 Vite 做了日志页 mock 冒烟；本机 MySQL 3306 可连接，但 Node 3001、Java BFF 8080 未启动，Redis 6379 未监听，且 backend `.env` 未配置 `INTERNAL_API_SECRET` / `INTERNAL_ALLOWED_IPS`。因此下表的真实接口、数据一致性、Quartz 和三端截图证据仍须在完整联调环境补齐。

| 联动项 | P 端入口/契约 | C/B 端对照点 | 当前代码检查 | 动态证据 |
|---|---|---|---|---|
| 秒杀监督 / 秒杀价 | `/platform/orders`、`/platform/finance`、`/platform/bigscreen`；订单来源、`unit_price_rmb`、成交金额 | C 端抢购订单与 B 端秒杀活动的同一场次、价格、状态和库存 | 页面与字段存在；三端同场次、秒杀 GMV 数值尚未实测 | 待补：三端截图、订单号、价格/金额/库存对照与并发压测结果 |
| AI 配置 / 审计 | `/platform/ai-service`；真实连接测试、配置保存、`sys_audit_log` | C `/ai/chat` 与 B `/agency/plans` 使用同一 provider 配置；检查生成 plan/session | P 端 GET/PUT/POST 路径存在；真实 key、配置变更生效和共同审计尚未实测 | 待补：变更前后 C/B 请求结果、平台审计行和 staff02 403 |
| 退款 / 结算 | `/platform/orders`、`/platform/finance`；平台结算确认与退款列表 | C 退款申请、B 退款审批、平台流水及订单最终状态 | 财务页面有结算确认和退款只读查询；平台退款审批入口是否满足联动需另核，不能由只读列表推断已通过 | 待补：同一订单 C/B/P 状态、退款金额、payment_record、名额回补 |
| 评价审核 | `/platform/audits` | C 端评价提交、B 端评分聚合 | 当前平台审核接口面向线路/特产；任务书中的评价审核域是否已落到 P 端需确认；不将线路审核等同评价审核 | 待补：review id、B 端评分聚合、P 端审核结果及权限拒绝 |
| 通知 / 审计 | `/platform/system-meta` 审计日志读取 | C 通知未读/已读，B 端订单/秒杀/客服触发 | 页面读取最近审计日志；通知发送记录是否写入审计需验证，当前没有以此推断通知联动完成 | 待补：三类通知记录、C 未读/已读和 P 审计查询截图 |
| 权限 / 菜单 / 漏斗 | `/platform/roles`、`/platform/analytics` | C/B 菜单、Node `requireAction`、同一套事件/漏斗口径 | 权限树保存与分析接口存在；跨端权限码和埋点数字尚未动态对照 | 待补：三端同码表、越权 403、分析漏斗与事件数据 |

## 已核对的 P 端边界

- 平台日志中心继续使用 `system:permission:query`，不改现有权限码。
- 平台角色页保存走 BFF `PUT /api/platform/roles/{id}/permissions`，请求体为 `permission_ids`；最终授权仍由 Node RBAC 裁决。
- 平台 AI 连通性按钮调用真实 `POST /api/platform/ai-service/test`，但需有可用服务端密钥才能完成运行验收。
- 大屏数字读取预聚合数据；停止/恢复 `dashboard-preagg` 的行为需要与定时任务动态验收一并记录。

## 结论

代码级入口和契约已列明；六项跨端动态联调、三端截图及终端结果均待有服务的环境补验。以上未完成项不得在最终验收矩阵标记为“已通过”。
