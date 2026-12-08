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

一句话结论：**从「下单」到「支付」「查单」「退款」「导出」是一条能跑通、能对账、能复现的闭环，不再是各页面半截功能。**

---

## 二、支付闭环（A1）

### 2.1 状态机

```
          pay（只允许一次）
PENDING ───────────────▶ PAID ──refund──▶ REFUNDED
   │                      │
   │ cancel               │ B 端流转（S1 只读）
   ▼                      ▼
CANCELLED            CONFIRMED ──▶ COMPLETED
```

红线（`orderState.ts` 用单测锁死）：

1. `CANCELLED / REFUNDED` 不能再支付；`PENDING` 超过 15 分钟支付窗口也不能支付；
2. 已支付族状态（`PAID / CONFIRMED / COMPLETED`）再次点支付 → **重放**（返回既有流水，不写库）；
3. 只有付过款的订单能退款；已退款再点退款 → **重放**。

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

`POST /orders/:id/refund`

```json
{ "refund_reason": "行程有变，取消出行" }
// → { "order_id": "1", "status": "REFUNDED", "amount": "199.90",
//     "refund_reason": "...", "refunded_at": "...", "replayed": false }
```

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
2. **退款即时完成**：没有接支付平台的异步退款回调，退款在事务内直接置 `REFUNDED`；真实接入后应改为 `REFUNDING → REFUNDED` 两段。
3. **退款库存回补是"尽力而为"**：库存行缺失/已售数不足只告警不抛错（资金动作不能被库存不一致卡住），运营侧需关注 `stock.restore_skipped` 日志。
4. **交通不是实时班次**：见 4.3，12306 无公开接口。
5. 迁移脚本含 `CREATE OR REPLACE VIEW`，需要 MySQL 8.0.16+（本项目基线已是 8.x）。

---

## 附：2026-12-08 独立复验记录（第三方复跑，非交付人自述）

复验方式：起真实后端（PORT=3005，MySQL/Redis 在线，Kafka/ES 未启动），用真实接口跑完整闭环，不复用单测的 mock。

### A. 复验结果

| 检查项（任务卡"怎么查自己完成了"） | 结果 | 证据 |
|---|---|---|
| 1. 下单 → pay → 查单 PAID + paid_at | ✅ | `POST /v1/orders` → 201 `order_id=29`；`POST /v1/orders/29/pay` → 200 `status=PAID paid_at=2026-12-08T11:37:02Z`；`GET /v1/orders/29` → `PAID` |
| 2. 幂等：同 key 连点两次 → 流水只有 1 行 | ✅ | 同 key 第二次 200（外层 `api_idempotency` 重放首次响应）；换 key 再付 → 200 `replayed=true`（内层状态机重放）；`SELECT COUNT(*) FROM payment_record WHERE order_id=29` = **1** |
| 3. 退款 → REFUNDED + refund_reason | ✅ | `POST /v1/orders/28/refund` → 200 `status=REFUNDED reason="S1 闭环验证"` |
| 4. 工具层 key 缺失 → isEstimated=true | ⏳ 未实测 | 需以空 `AMAP_API_KEY/WEATHER_API_KEY` 起服务后调 `/plans`；代码层面降级分支与 `isEstimated` 落库已存在（`planner.ts` / `itinerary.is_estimated`） |
| 5. 导出 → 下载 + export_record 新增 1 行 | ✅（接口侧） | `POST /v1/itineraries/01JB8Z3K7Q2M5X9V4T6R8Y0P1C/export` → 200 `export_record_id=3`；`export_record` 已从 0 行增至 3 行。前端"下载 .md"需浏览器点击 |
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

### C. 仍未验证（交给有环境的人）

1. 工具层降级（上表第 4 条）需空 key 起服务实测；
2. 前端 PaySheet / OrdersScreen / ExportModal 的**视觉与交互**（三态、下载 .md、打印）需浏览器或 APK 点击；
3. 支付通知、退款回调等与真实渠道的对接（当前为本地状态机）。
