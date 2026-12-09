# 阶段一（S1）· App 核心闭环（支付 / 订单 / 工具层 / 导出）交付说明

> 交付人：组员 1　｜　阶段：S1（全功能实现的第一个阶段）　｜　基线提交：`9daad27`
>
> 任务原文：「支付闭环：新增支付流水表，支付/退款接口幂等，前端三态；我的订单页；智能体工具层接真实 API（超时/重试/缓存/降级）；导出落库与下载。」

---

## 一、这次交付了什么

| 交付物 | 文件 | 说明 |
| --- | --- | --- |
| 支付流水表 | `database/19_payment.sql` | `payment_record`（order_id 唯一）+ 财务日结视图 `v_payment_daily` |
| 订单用户侧权限 | `database/20_order_user_permissions.sql` | 补 `order:add` / `order:query` 并授予 TOURIST（见第七节，不补则下单/查单全 403） |
| 迁移挂载 | `backend/scripts/migrate.ts` | `19_payment.sql` 进迁移链，一次建好 |
| 状态机 | `backend/src/api/orderState.ts` | 纯函数：`decidePay` / `decideRefund` / `normalizeAmount` |
| 支付 / 退款接口 | `backend/src/api/router.ts` | `POST /orders/:id/pay`、`POST /orders/:id/refund` |
| 退款库存回补 | `backend/src/api/stock.ts` | `restoreSoldSeats`：已售名额退回可售池 |
| 订单详情扩展 | `backend/src/api/router.ts` | `GET /orders/:id` 增加 `paid_at / cancelled_at / refunded_at / refund_reason` |
| 支付弹层 | `frontend/src/components/PaySheet.tsx` | 确认金额 → 支付中（含轮询）→ 成功 / 失败 |
| 我的订单页 | `frontend/src/components/OrdersScreen.tsx` | 分页 + 状态筛选 + 详情抽屉 + 取消/退款 |
| 下单即支付 | `frontend/src/components/BookingScreen.tsx` | 下单/秒杀成功后自动弹支付，不再只给一句提示 |
| 工具层拆分 | `backend/src/agent/tools/`（http / weather / attraction / transport / hotel / food） | 五类工具独立模块，`tools.ts` 变成兼容转发 |
| 工具降级标记 | `backend/src/agent/planner.ts`、`models/types.ts` | 任一工具降级 → 行程 `isEstimated=true` |
| 预算"约"标识 | `frontend/src/components/ItineraryScreen.tsx`、`App.tsx` | `isEstimated` 为真时预算显示「约 ¥xxx」 |
| 导出格式化 | `backend/src/archive_routes/exportFormatter.ts` | 微信长文 / 打印版，归档路由与正式接口共用 |
| 导出落库接口 | `backend/src/api/router.ts` | `POST /itineraries/:id/export`（写 `export_record`） |
| 导出三动作 | `frontend/src/components/ExportModal.tsx` | 复制长文 / 下载 .md / 打印版 |
| 单测 12 例 | `orderState.test.ts`、`orderPayment.test.ts`、`tools/tools.test.ts` | 支付幂等 / 退款状态机 / 工具超时降级 |
| B/P 端财务对账（补做） | `frontend/src/components/admin/FinanceSection.tsx` + `api.ts` + `AdminScreen.tsx` | 管理中台新增「财务与支付对账」：B 端看本社收款/退款，P 端看全平台日结与退款记录 |
| B 端流水补字段 | `backend/src/api/agencyExtRouter.ts` | `/admin/finance/flows` 联 `payment_record`，补 `trade_no`、`pay_channel`、`pay_status`、`refund_reason` |
| P 端日结接口 | `backend/src/api/platformRouter.ts` | 新增 `GET /platform/finance/daily`（读 `v_payment_daily`）；`/platform/refunds` 补 `trade_no`、`pay_channel` |

一句话结论：**从「下单」到「支付」「查单」「退款」「导出」是一条能跑通、能对账、能复现的闭环，不再是各页面半截功能。**

---

## 二、支付闭环（A1）

### 2.1 状态机

```
          pay（只允许一次）              approve（B 端商家 / P 端平台）
PENDING ───────────────▶ PAID ──apply──▶ REFUNDING ──────────────▶ REFUNDED
   │                      │                  │
   │ cancel               │ B 端确认          │ reject（回到申请前状态）
   ▼                      ▼                  ▼
CANCELLED            CONFIRMED ──▶ COMPLETED   PAID / CONFIRMED / COMPLETED
```

红线（`orderState.ts` 用单测锁死）：

1. `CANCELLED / REFUNDED` 不能再支付；`PENDING` 超过 15 分钟支付窗口也不能支付；
2. 已支付族状态（`PAID / CONFIRMED / COMPLETED`）再次点支付 → **重放**（返回既有流水，不写库）；
3. 只有付过款的订单能**申请**退款，申请只把订单挂到 `REFUNDING`（不动资金、不释放名额）；已申请的再点 → **重放**；
4. 只有 `REFUNDING` 能被审批：通过 → `REFUNDED`（回补名额 + 流水置退款），驳回 → 回到申请前状态；已退款的再点审批 → **重放**。

### 2.2 接口契约

`POST /orders/:id/pay`（需 `Idempotency-Key` 请求头，走统一 `write()`，同时要求登录态 HMAC 签名）

```json
// 请求
{ "channel": "WECHAT" }   // WECHAT | ALIPAY | BALANCE

// 响应（code=0）
{ "order_id": "1", "order_no": "ORD-PAY-1", "status": "PAID", "amount": "199.90",
  "channel": "WECHAT", "trade_no": "PAY-01J...", "paid_at": "2026-12-08T...",
  "payment_id": "1", "replayed": false }
```

`POST /orders/:id/refund`（C 端**申请**退款）

```json
{ "refund_reason": "行程有变，取消出行" }
// → { "order_id": "1", "order_no": "...", "status": "REFUNDING", "amount": "199.90",
//     "refund_reason": "...", "refund_requested_at": "...", "replayed": false }
```

审批（B 端商家 / P 端平台，二选一先到先得）：

```json
POST /admin/orders/:id/refund/approve   （order:manage:update）
POST /admin/orders/:id/refund/reject    { "remark": "名额已锁定，请改期" }

POST /platform/refunds/:id/approve      （finance:platform:settle）
POST /platform/refunds/:id/reject       { "remark": "..." }
// 通过 → { "status": "REFUNDED", "refunded_at": "...", "reviewer": "...", "replayed": false }
// 驳回 → { "status": "PAID", "reviewer": "...", "replayed": false }
```

待审批列表：`GET /admin/finance/refund-requests`（`finance:agency:query`，只本社）、`GET /platform/refunds/pending`（`finance:platform:query`，全平台）。

错误码：`404 / 20016` 订单不存在；`409 / 20011` 状态不允许；`400 / 10002` 参数非法。

### 2.3 幂等：四道保险

| 层 | 机制 | 位置 |
| --- | --- | --- |
| 1 | `Idempotency-Key` 整段响应重放（同 key 第二次不进入业务代码） | `core.write()` + `api_idempotency` |
| 2 | `SELECT ... FOR UPDATE` 锁订单行，并发点击被串行化 | `pay` 事务 |
| 3 | `payment_record.order_id` 唯一索引，DB 层拒绝第二条流水 | `19_payment.sql` |
| 4 | `decidePay` 纯函数状态机拒绝跳级 / 超时 | `orderState.ts` |

前端配合：`PaySheet` 打开时为这次支付生成一个 key，双击「确认支付」和失败重试都用同一个 key（`api.ts` 的 `payOrder(orderId, channel, idempotencyKey)` 显式传 key），因此**同一次支付流程无论点几次，payment_record 只有一行**。

### 2.4 表结构要点

- `order_id` 唯一：一单一流水；退款复用同一条记录改 `status=REFUNDED` + `refund_reason`；
- `idempotency_key` 唯一：幂等键不能被挪用到别的订单；
- `paid_at / refunded_at` 由 `UTC_TIMESTAMP()` 写入，订单表同步写，两边可对账；
- `v_payment_daily` 视图：按天按渠道统计「支付笔数 / 退款笔数 / 净额」，财务核对直接用。

---

## 三、我的订单（A2）

- 入口：`我的` 页新增「我的订单」卡片，登录后显示待支付笔数（`GET /orders?size=1&status=CREATED` 的 `total`）；
- 页面：列表分页（10 条/页，上一页/下一页 + 总数）、状态筛选（全部/待支付/已支付/已完成/已退款/已取消）；
- 详情抽屉：订单号、线路、出行日期、人数、脱敏手机号、金额、下单/支付/退款时间与退款原因；
- 动作：待支付 → 去支付（PaySheet）/ 取消（需二次确认）；已支付 → 申请退款（快捷原因 + 自由填写，必填）；
- 三态：加载中骨架、空态引导、失败重试；操作后自动刷新列表与详情。

复用既有 `GET /orders`、`GET /orders/:id`、`POST /orders/:id/cancel`，没有另起一套接口。

---

## 四、智能体真实工具层（A5）

### 4.1 结构

```
backend/src/agent/tools/
├── http.ts        超时 / 重试 / 缓存 / 错误码 / 调用日志
├── weather.ts     高德地理编码 → 高德天气预报
├── attraction.ts  高德地点搜索（types=110000）
├── transport.ts   两城坐标 → 球面距离 → 时长/票价模型
├── hotel.ts       高德地点搜索（types=100000）+ 档位估价
├── food.ts        高德地点搜索（types=050000）+ 人均估价
└── index.ts       AgentToolSet（方法签名与原 tools.ts 完全一致）
```

`backend/src/agent/tools.ts` 只剩一行 `export * from './tools/index.js'`，planner 与其它调用点的 import 不用改。

### 4.2 公共底座（`http.ts`）

| 能力 | 口径 | 环境变量 |
| --- | --- | --- |
| 超时 | 单次 10s（AbortController + Promise.race 双保险，底层 fetch 不响应 abort 也按时返回） | `TOOL_HTTP_TIMEOUT_MS` |
| 重试 | 3 次，指数退避 100/200/400ms；4xx（除 429）不重试 | `TOOL_MAX_RETRIES` |
| 缓存 | 5 分钟，L1 进程内 + L2 Redis；同 key 并发单飞（single-flight） | `TOOL_CACHE_TTL_SECONDS` |
| 总预算 | 单个工具 15s 内必须出结果，否则直接降级 | `TOOL_TOTAL_BUDGET_MS` |
| 错误码 | `TOOL_NO_KEY / TOOL_TIMEOUT / TOOL_UNAVAILABLE / TOOL_QUOTA_EXCEEDED / TOOL_BAD_RESPONSE` | — |
| 证据链 | 每次工具调用写 `tool_call_log`（provider、重试次数、is_mock、耗时、错误），写失败静默 | — |

### 4.3 真实度说明（重要，答辩别说过头）

| 数据 | 真实来源 | 估算部分 |
| --- | --- | --- |
| 天气 | 高德 `weatherInfo` 真实预报 | 穿衣建议按温度规则生成 |
| 景点 | 高德 POI 名称/地址 | 门票参考价、建议时长（`ticketPriceEstimated=true`） |
| 交通 | 高德地理编码的真实坐标 + 球面距离 | 时长/票价按 250km/h、0.45 元/km 推算，`isEstimated=true` |
| 酒店 | 高德 POI 名称/地址 | 房价按档位与预算上限估价，`isEstimated=true` |
| 美食 | 高德 POI 名称/地址 | 人均按品类估价 |

- **12306 没有对外开放查询接口**，所以交通比价走「真实坐标 + 里程模型」，不假装能查到具体车次；拿到正式票务 key 后只需替换 `fetchLiveTransport`，签名不变。
- 没有配置 `AMAP_API_KEY` 时，五个工具全部走模板兜底，`provider=mock`、`isEstimated=true`，不会把模板数据伪装成真实数据。

### 4.4 降级如何传导到 UI

`planner` 每单开始调用 `tools.beginRun()` 重置统计 → 任一工具降级就记进 `estimated` → 行程 `isEstimated=true`、`estimatedTools=[...]` → `POST /plans` 写 `itinerary.is_estimated=1/0` → 前端 `ItineraryScreen` 预算显示「约 ¥xxxxx」，副标题变为「总预算 (含估算)」，导出/顾问话术里的预算同样带「约」。

---

## 五、导出落库与下载（A6）

`POST /itineraries/:id/export`（需 `itinerary:plan:export`）

```json
{ "format": "WECHAT_LONG_TEXT" }   // 或 "PRINT"
// → { "export_record_id": "12", "plan_id": "01J...", "format": "WECHAT_LONG_TEXT",
//     "formatted_content": "# 🧳 【...】..." }
```

- 内容**从数据库里的最新方案快照生成**，不信任前端传来的字符串，避免"导出的和看到的不一致"；
- 同一份文本写 `export_record`（`user_id` 取当前登录人，不再用历史默认值 2），方案状态置 `EXPORTED`；
- 排版实现只有一份（`exportFormatter.ts`），归档路由 `POST /api/itinerary/export` 与正式接口共用。

前端 `ExportModal` 三个真实动作：

1. **复制长文**：`navigator.clipboard`，不可用时降级 `execCommand`；
2. **下载 .md**：Blob + ObjectURL，文件名取方案标题，自动清理临时 URL；
3. **打印版**：有 `planId` 先要 `PRINT` 版文本（与落库内容一致），再打开打印窗口 `window.print()`；无 `planId` 直接用本地文本；弹层顶部显示「已写入 export_record #12」或「尚未落库」。
- 未登录 / 方案还是模板本地 ID（`plan_xxx`）时，自动回退到本地排版，不阻塞用户。

---

## 六、验证记录

```bash
cd backend && npm test
# 第一组：11 tests / 11 pass（工具层 6 + 订单状态机 3 + 原有契约 2，无回归）
# 第二组：1 test / 1 pass（支付幂等 + 退款状态机 HTTP 链路，独立进程）
#  └─ 为什么拆两次：支付用例要整体替换 pool 的连接替身，和契约用例同进程会互相污染；
#     工具用例里带 Redis 缓存，已用独立命名空间 + 显式清 key 保证不串用例。

cd frontend && npm run build   # tsc + vite build 通过（PaySheet / OrdersScreen 独立 chunk）
```

数据库侧已在本机 MySQL 实际执行迁移并核对：

```
[migrate] 19_payment.sql ✔ 执行 2 条（APPLIED）                ← 建表 + 日结视图
[migrate] 20_order_user_permissions.sql ✔ 执行 3 条（APPLIED）  ← 补权限码 + 授权 TOURIST
payment_record: 1 | v_payment_daily: 1 | 唯一索引: 2           ← uk_payment_order / uk_payment_idem 均在线
order:add (MENU) <- TOURIST | order:query (MENU) <- TOURIST    ← 用户侧下单/查单已可授权
```

手工验收路径（需真实 MySQL + Redis）：

```bash
npm run db:check                      # 先体检
npx tsx scripts/migrate.ts            # 建 payment_record + v_payment_daily
npm run dev                           # 后端 ; cd frontend && npm run dev
# 1) 登录 → 我的 → 填线路/日期/人数 → 提交预订 → 自动弹支付 → 确认支付 → 显示成功与交易号
# 2) 我的 → 我的订单 → 待支付筛选 → 双击「去支付」→ 仍只有一条流水（可查 payment_record）
# 3) 已支付订单 → 申请退款（填原因）→ 状态变已退款，退款原因落库
# 4) 行程页 → 导出 → 复制/下载 .md/打印版，export_record 新增一行
```

---

## 七、顺带修掉的阻断项：order:add / order:query 权限码缺失

**不修的话，S1 的支付与订单页能渲染，但接口全是 403。**

实测（`matchPermission` 逐条验证 + 库内角色授权表）：

| 角色 | 订单相关权限 | `order:add` / `order:query` 是否命中 |
| --- | --- | --- |
| TOURIST | `order:booking:query`、`order:seckill` | ❌ |
| AGENCY_ADMIN | `order`（菜单级）、`order:manage:*` | ❌ |
| SUPER_ADMIN | `order`、`order:booking:*`、`order:manage:*` | ❌ |

根因：`08_rbac_complete.sql` 里确实写了 `order:add` / `order:query`，但本库 `sys_permission` 的 `chk_permission_button_code` 要求 BUTTON 必须是三段码，两段码会被 CHECK 约束拒绝；`INSERT IGNORE` 把「违反约束」降级成 warning，于是**看起来插了、实际没插**（`09_fix_seckill_permission.sql` 里已有同样结论）。

处理方式（与 09 的既有做法保持一致，不动别人的脚本）：

- 把 `order:add` / `order:query` 建成 **MENU 级**（两段码），Casbin 折算后正好是 `(order, add)` / `(order, query)`，与路由 `requirePermission('order:add'|'order:query')` 完全对齐；
- 只授予 **TOURIST**，后台看单仍走 `order:manage:query`，不会因为这个改动被放开；
- 脚本幂等（`NOT EXISTS`），Casbin 策略缓存 30s 后自动生效或重启后端。

---

## 八、边界与未做（提前交底）

1. **不接真实资金**：支付通道是本地模拟（`channel` 只做记录），状态机、幂等、流水全部真实执行；接微信/支付宝只需把 `pay` 里的流水写入替换为「预下单 + 回调校验」，`payment_record` 与状态机不用改。
2. **退款没有接渠道异步回调**：现在走"申请 → 人工审批"两段（`REFUNDING → REFUNDED`），审批通过即在事务内退款；真实接入支付平台后，`REFUNDED` 应由回调驱动（审批只做"同意发起退款"）。
3. **退款库存回补是"尽力而为"**：库存行缺失/已售数不足只告警不抛错（资金动作不能被库存不一致卡住），运营侧需关注 `stock.restore_skipped` 日志。
4. **交通不是实时班次**：见 4.3，12306 无公开接口。
5. 迁移脚本含 `CREATE OR REPLACE VIEW`，需要 MySQL 8.0.16+（本项目基线已是 8.x）。
6. **B/P 端已有退款写操作，但仅限审批**：商家可代客审批/驳回本社退款，平台可审批全平台退款（先到先得，后到者命中幂等重放）；仍不下单、不改价、不做结算打款。

---

## 九、B 端 / P 端财务对账（S1 补做）

C 端支付闭环做完后，商家和平台至少得能"看见"这笔钱。本次在**管理中台**（`AdminScreen`）新增一块「财务与支付对账」，并用同一块承载退款审批（写操作）。

### 9.1 接口

| 端 | 接口 | 权限码 | 说明 |
| --- | --- | --- | --- |
| B 端 | `GET /admin/finance/summary` | `finance:agency:query` | 原有接口，补回 `agency_id` / `agency_name`；平台账号调用时 `agency_id=null`，前端据此不渲染空表 |
| B 端 | `GET /admin/finance/flows` | `finance:agency:query` | `LEFT JOIN payment_record`，补 `trade_no` / `pay_channel` / `pay_status` / `refund_reason` |
| P 端 | `GET /platform/finance/daily`（新增） | `finance:platform:query` | 直接读 `v_payment_daily`，返回近 N 天日结 + 全量合计 |
| P 端 | `GET /platform/refunds` | `finance:platform:query` | 原有接口，补 `trade_no` / `pay_channel` |
| B 端 | `GET /admin/finance/refund-requests`（新增） | `finance:agency:query` | 本社 `REFUNDING` 订单，按申请时间正序 |
| P 端 | `GET /platform/refunds/pending`（新增） | `finance:platform:query` | 全平台 `REFUNDING` 订单 |
| B 端 | `POST /admin/orders/:id/refund/approve｜reject`（新增） | `order:manage:update` | 商家代客审批 |
| P 端 | `POST /platform/refunds/:id/approve｜reject`（新增） | `finance:platform:settle` | 平台审批 |

### 9.2 页面

管理台顺序：人设 → 线路库 → **财务与支付对账** → 角色权限。

- **商家视角（B 端，`finance:agency:query`）**：四张 KPI 卡（已收款待确认 / 已确认待结算 / 已进结算单 / 已退款）+ 最近 6 条流水表（订单号、线路与人数、金额、支付渠道与时间、交易号、退款原因、订单状态、结算状态）。
- **平台视角（P 端，`finance:platform:query`）**：累计实收/退款两张卡 + 按日汇总表（`v_payment_daily`）+ 最近退款记录（客户脱敏、商家、金额、原因、时间、交易号）。
- 平台超管未绑定商家时，B 端整块替换为提示"当前账号未绑定商家，B 端收款/退款视图不适用"，不再显示空表。

### 9.3 实测（真实库 + 真实点击）

```
B 端（AGENCY_ADMIN，13900001235，agency=1 四川山水行旅行社）
GET /admin/finance/summary → 200 待确认 ¥30956.00/5 单、待结算 ¥6960.00、已结算 ¥8040.00、已退款 ¥27796.00/4 单
GET /admin/finance/flows   → 200 total=11，首行 01M9ARMDYP… ¥5798.00 微信 PAY-01M9ARVYH7… 退：行程有变

P 端（SUPER_ADMIN，13900001236）
GET /platform/finance/daily → 200 累计实收 ¥22994.00/5 笔、累计退款 ¥14396.00/3 笔（2026-12-08）
GET /platform/refunds       → 200 4 条，含交易号与商家名，手机号脱敏 139****1234
```

页面截图（551×650 移动端宽度，表格横向可滚动）：

![商家视角](s1-evidence/06-finance-b-end.png)
![平台视角](s1-evidence/07-finance-p-end.png)

回归：`npm test` 11+1 全绿；`npm run build` 通过（`AdminScreen` chunk 18.97 kB，含本区块）。

---

## 十、退款审批制 + 管理中台入口收紧 + 全库改密（2026-12-08 晚补）

### 10.1 退款改成审批制（`REFUNDING` 中间态）

改造前的问题：C 端一点「申请退款」就直接 `REFUNDED`，商家和平台都没有驳回的余地，也没有"谁批的、什么时候批的"的审计。

| 文件 | 改动 |
| --- | --- |
| `database/21_refund_approval.sql`（新增） | `tour_order.status` 枚举加 `REFUNDING`；新增 `refund_requested_at` / `refund_prev_status` / `refund_reviewed_by` / `refund_reviewed_at` / `refund_review_remark`；建 `idx_order_refunding` |
| `backend/scripts/migrate.ts` | 迁移链挂上 21（`--force` 已在本机实跑） |
| `backend/src/api/orderState.ts` | 新增 `decideRefundRequest` / `decideRefundApprove` / `decideRefundReject` 与 `REFUNDING_STATUS`；保留旧 `decideRefund` 只做兼容 |
| `backend/src/api/router.ts` | `POST /orders/:id/refund` 改为**只申请**：置 `REFUNDING`、记 `refund_prev_status`、`refund_requested_at`、`refund_reason`，**不回补库存、不动流水**；订单详情补 5 个 refund 字段；列表状态枚举补 `REFUNDING` |
| `backend/src/api/refundReview.ts`（新增） | B/P 共用实现：`reviewRefund`（`FOR UPDATE` 锁单 → 校验归属 → 通过：回补名额 + `REFUNDED` + 流水置退款 + 审计；驳回：回退到 `refund_prev_status` + 清申请时间 + 记审批人/备注）与 `listRefundRequests` |
| `backend/src/api/agencyExtRouter.ts` | 新增 `GET /admin/finance/refund-requests`、`POST /admin/orders/:id/refund/approve｜reject`（`order:manage:update`）；订单字段补退款审批列 |
| `backend/src/api/platformRouter.ts` | 新增 `GET /platform/refunds/pending`、`POST /platform/refunds/:id/approve｜reject`（`finance:platform:settle`） |
| `frontend/src/components/OrdersScreen.tsx` | 新增「退款审核中」筛选 chip 与状态标签；`REFUNDING` 不再给「申请退款」按钮；详情展示退款申请时间/原因与审批备注 |
| `frontend/src/components/admin/FinanceSection.tsx` | 新增「待审批退款」表（订单/客户、线路、金额、申请原因、申请时间、通过/驳回）；无审批权时只读并提示所需权限码 |
| `frontend/src/api.ts` | 新增 `fetchPendingRefunds` / `reviewRefundOrder`；`refundOrder` 返回值改 `REFUNDING` 口径 |
| `frontend/src/styles.css` | `.order-status-badge.refunding`、`.finance-review-actions`、`.finance-reject-btn` |
| `backend/src/api/orderState.test.ts`、`orderPayment.test.ts` | 单测改成 request / approve / reject 三路，断言"申请不动钱不放名额""审批才回补""连点重放" |

为什么申请阶段不释放名额：名额一旦提前放开，审批期间位置可能被别人订走，通过后要么超卖要么退不掉。所以"钱和名额都在审批通过那一刻一起动"。

### 10.2 管理中台入口收紧

`frontend/src/lib/menuTabs.ts` 的 `CONSOLE_BUTTON_CODES` 里原来混进了 `itinerary:plan:query / update / delete / export`。这四条 `08` 脚本也授给了 TOURIST，结果游客拿着 `itinerary:plan:query` 就能看到「管理中台」入口，点进去是空壳后台。

改法：把这四条从管理码里摘掉（保留 `system:*`、`route:line:*`、`order:manage:*`）。实测游客态「我的」页不再出现管理中台按钮，商家/平台账号仍正常可见。

### 10.3 全库统一密码 `88888888`

`backend/scripts/reset-all-passwords.ts`（新增，一次性运维脚本）：按 `BCRYPT_SALT_ROUNDS`（10）生成密文，`UPDATE sys_user SET password_hash=?`，并对 3 个账号回读密文做 `bcrypt.compare` 自检。

```
{ "users": 13, "updated": 13, "rounds": 10,
  "verified": [ {"account":"13800000001","ok":true}, {"account":"13800000002","ok":true}, {"account":"19983207913","ok":true} ] }
```

之后用 `13900001234 / 88888888` 走 `POST /v1/auth/login` 实测返回 200（token 正常签发），三个测试账号（1234 游客 / 1235 商家 / 1236 平台）均可用新密码登录。

### 10.4 端到端复验（真库 + 真接口 + 真点击）

脚本 `backend/scripts/e2e-refund-approval.mjs` 串起完整链路，关键输出：

| 步骤 | 结果 |
| --- | --- |
| 三个账号用 `88888888` 登录 | 全部 `ok` |
| 下单 → 支付 | `201` / `status=PAID`，`trade_no=PAY-01M9AVS7A9WPNYN2CQV7J8DBBT` |
| C 端申请退款 | `200 status=REFUNDING`，DB `refund_prev_status=PAID`、`refund_requested_at` 已落，`payment_record` 仍 `PAID`，名额未动 |
| 连点第二次申请 | `replayed=true`，不产生第二条申请 |
| B 端待审批列表 | `total=1`，金额 `5798.00`、原因可见 |
| B 端审批通过 | `status=REFUNDED`，`reviewer=用户23`；DB 订单 `REFUNDED`、`refund_reviewed_by` 落库、流水置 `REFUNDED`、`sold_seats` 由 2 回补到 0 |
| P 端待审批列表 | 看到新单 `35` |
| P 端驳回 | 回到 `status=PAID`，`refund_prev_status/refund_requested_at` 清空，`refund_review_remark` 记原因，流水仍 `PAID` |
| 驳回后再申请 → P 端通过 | `status=REFUNDED`，`refund_reviewed_by=用户24` |
| 游客越权调两端审批接口 | 均 `403 / 20013` |

浏览器点击验证（截图见 `docs/reports/s1-evidence/`）：

- `08-refunding-orders.png`：C 端列表出现「退款审核中」chip 与该订单的橙色徽标，行内只剩「查看详情」（不再给「申请退款」）。
- `09-refunding-detail.png`：详情抽屉显示「退款申请 2026/12/8 21:00:27 · 行程有变，等待商家审批」与「退款审核中」说明。
- `10-refund-approve-b.png`：B 端「待审批退款 · 1 笔」表，含通过/驳回按钮。
- `11-refund-approved-b.png`：点「通过」后该表变「暂无待审批退款」，KPI 已退款变 `¥48089.00 / 8 单`，流水表该单变「已退款」。

### 10.5 回归

```
backend:  npx tsc --noEmit → 通过；npm test → 14 pass + 1 pass（两段）
frontend: npx tsc --noEmit → 通过；npm run build → 通过（2.38s）
```

---

## 附：2026-12-08 独立复验记录（第三方复跑，非交付人自述）

复验方式：起真实后端（PORT=3005，MySQL/Redis 在线，Kafka/ES 未启动），用真实接口跑完整闭环，不复用单测的 mock。

### A. 复验结果

| 检查项（任务卡"怎么查自己完成了"） | 结果 | 证据 |
|---|---|---|
| 1. 下单 → pay → 查单 PAID + paid_at | ✅ | `POST /v1/orders` → 201 `order_id=29`；`POST /v1/orders/29/pay` → 200 `status=PAID paid_at=2026-12-08T11:37:02Z`；`GET /v1/orders/29` → `PAID` |
| 2. 幂等：同 key 连点两次 → 流水只有 1 行 | ✅ | 同 key 第二次 200（外层 `api_idempotency` 重放首次响应）；换 key 再付 → 200 `replayed=true`（内层状态机重放）；`SELECT COUNT(*) FROM payment_record WHERE order_id=29` = **1** |
| 3. 退款 → REFUNDED + refund_reason | ✅ | `POST /v1/orders/28/refund` → 200 `status=REFUNDED reason="S1 闭环验证"` |
| 4. 工具层 key 缺失 → isEstimated=true | ✅ | 以空 `AMAP_API_KEY` 重启实例（PORT=3002）→ `POST /v1/plans` 201，行程 3 天 2 晚、`is_estimated=true`、`itinerary.is_estimated=1`（详见 C-1） |
| 5. 导出 → 下载 + export_record 新增 1 行 | ✅ | `POST /v1/itineraries/01M9ARH43Z…/export` 两种 format 均 200，`export_record` 新增 id 4（1115 字）/ id 5（1199 字）；前端"复制长文 / 下载 .md / 打印版"三个动作已实际点击（详见 C-3） |
| 6. `npm test` / `npm run test:auth` 全绿 | ✅ | `npm test`：12 例全过（api/internalRouter/orderState/tools + orderPayment）；`test:auth` 通过 |
| 我的订单页能列出订单 | ✅ | `GET /v1/orders` → 200 `total=19`，最新 `#29 PAID`；前端 `OrdersScreen` 由 `App.tsx:34` lazy 挂载、「我的」页 `profile-orders-entry-card` 进入 |

### B. 复验中发现并修复的阻断性缺陷（已修）

**现象**：修复前 `POST /v1/orders/:id/pay` **恒返回 409** `{"code":20011,"message":"订单已超过 15 分钟支付时限，请重新下单"}`，而库里订单是 `PENDING` 且 `expires_at` 还有 15 分钟 —— 即**新下的单永远付不了款**。

**根因**：`backend/src/db/connection.ts` 的连接池设置了 `supportBigNumbers: true` + `bigNumberStrings: true`，
因此 SQL 里的比较表达式 `expires_at<=UTC_TIMESTAMP() AS is_expired` 被 mysql2 以**字符串**返回（`"0"` / `"1"`）。
而代码写的是 `Boolean(order.is_expired)` —— `Boolean("0") === true`，于是"未过期"被当成"已过期"。

实测（同一连接参数）：

```
is_expired    = "0"   type: string
Boolean(v)    = true    ← 旧写法，恒真
Number(v)===1 = false   ← 正确写法
```

**修复**（两处同款）：

| 文件:行 | 修改 |
|---|---|
| `backend/src/api/router.ts:539` | `decidePay(order.status, Boolean(order.is_expired))` → `decidePay(order.status, Number(order.is_expired) === 1)` |
| `backend/src/api/stock.ts:62` | `... || order.is_expired` → `... || Number(order.is_expired) === 1` |

**为什么单测没抓到**：`orderPayment.test.ts` 里 mock 的 `is_expired` 是数字/布尔，绕过了 `bigNumberStrings` 这条真实链路。

### C. 2026-12-08 晚补验：原 C 的 1、2 两项已补齐

补验环境：本地后端另起实例（`PORT=3002`、`AMAP_API_KEY=` 空、MySQL/Redis 在线），前端用仓库自带的 `vite dev`（5173，代理到 3001），登录账号 `13900001234`（用户 22，短信登录在开发环境会直接回显验证码）。

#### C-1 空 key 降级（原表格第 4 条）

```
[启动] PORT=3002, AMAP_API_KEY=  (空), TOOL_MODE=mock
POST /v1/plans  {"destination":"昆明","start_date":"2026-12-20T00:00:00Z",
                 "end_date":"2026-12-22T00:00:00Z","budget":"1500-3000",
                 "tags":["休闲","美食"],"prompt":"带女朋友去昆明玩3天，预算3000以内"}
→ 201  plan_id=01M9ARH43ZGGSBPEQNNBDFHRG2  plan_title="成都出发 → 昆明 3天2晚休闲、美食之旅"
        days=3  is_estimated=true
DB  itinerary.is_estimated = 1   （实测 SELECT 结果）
```

结论：**没有 key 也能出完整方案，且 `is_estimated` 从工具层一路传到落库**，前端据此显示"约"。

#### C-2 前端 PaySheet 三态 + OrdersScreen（原表格第 2 条）

真机点击（浏览器，非单测）：

| 步骤 | 实测结果 |
| --- | --- |
| 我的 → 我的订单 | 列表 4 笔、6 个状态 tab、`共 4 笔订单 · 第 1/1 页`；每行「查看详情 / 取消订单 / 去支付」按状态变化 |
| 去支付 | `确认支付` 弹层：线路、日期、人数、应付 `¥5798.00`、微信/支付宝/余额三通道、`支付后名额立即锁定，15 分钟内未支付订单将自动释放` |
| 确认支付 | **成功态**：`支付成功 ¥5798.00`、订单号 33、交易号 `PAY-01M9AS26XQJYX3CE1JZ8SXKXXR`，列表该行立刻变「已支付 · 申请退款」 |
| 申请退款 | 详情抽屉内「行程有变 / 人数调整 / 重复下单 / 其他原因 + 原因输入框」→ 提交后订单变「已退款」，详情显示 `退款 2026/12/8 20:08:40 · 行程有变` |
| 失败态 | 先把订单 30 用接口取消，再在已打开的支付弹层点「确认支付」→ 弹层显示 `支付未完成 / 订单当前状态不允许支付 / 重新支付` |

说明：本地模拟通道是**即时返回**的，"支付中"这一帧持续时间太短，截图只能落在成功态；该分支代码在 `PaySheet`（`state='paying'` 时按钮 loading、禁止重复点击），失败态由后端 409 真实驱动。

截图：`docs/reports/s1-evidence/01-orders-list.png`、`02-pay-confirm.png`、`03-pay-success.png`、`05-pay-failure.png`

![订单列表](s1-evidence/01-orders-list.png)
![确认支付](s1-evidence/02-pay-confirm.png)
![支付成功](s1-evidence/03-pay-success.png)
![支付失败](s1-evidence/05-pay-failure.png)

#### C-3 ExportModal 三个真实动作（原表格第 2 条）

| 动作 | 实测结果 |
| --- | --- |
| 复制长文 | 点击后系统剪贴板拿到 **1531 字** Markdown（`Get-Clipboard` 核对，开头为 `# 🧳 【云南5天4晚方案】`） |
| 下载 .md | `C:\Users\asus\Downloads\云南5天4晚方案.md`，**3150 字节**，落盘时间 20:09:08 |
| 打印版 | 点击后弹出浏览器**打印预览**（原生打印对话框，观察接口因此超时后按 Esc 关闭）——说明 `window.print()` 真实触发 |
| 后端落库 | `POST /v1/itineraries/:id/export`：`WECHAT_LONG_TEXT` → `export_record_id=4`（1115 字）；`PRINT` → `id=5`（1199 字）；`export_record` 总数 5 |

截图：`docs/reports/s1-evidence/04-export-modal.png`

![导出弹层](s1-evidence/04-export-modal.png)

#### C-4 仍然只有"边界"，不再算未验证

1. **未接真实资金通道**：`channel` 只做记录，支付成功由本地状态机直接置 `PAID`；接微信/支付宝只需把流水写入换成「预下单 + 回调验签」，`payment_record` 与状态机不用改。
2. **退款是同步完成**：没有接渠道异步退款回调，真实接入应拆成 `REFUNDING → REFUNDED` 两段。

#### 补验留下的测试数据（可随时清理）

- 测试账号 `13900001234`（user_id=22，role TOURIST）；
- 订单 `30`（已取消）、`31`（退款，接口幂等验证用）、`32`（已支付）、`33`（已退款，UI 验证用）；
- `route_stock` 补了一行 `route_id=1 / 2026-12-28 / 40 位`（原库库存只建到 2026-11，未来日期无位可订）。
