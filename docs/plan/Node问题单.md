# Node 侧问题单

> 记录纪律（R1）：Node/数据库域的问题不自行修改，统一登记本单交组员3 执行。
> 每条问题一个编号，状态只有三种：`待处理` / `已处理` / `已绕过`。处理完把状态改掉并填"执行人/执行时间/验证方式"。

---

## #1 [S3] `analytics:platform:query` 权限码未种子化，平台方 4 页对超管 403

| 项 | 内容 |
|---|---|
| 登记人 | 组员2（S3） |
| 日期 | 2026-11-26 |
| 执行人 | 组员3 |
| 状态 | **已处理** |
| 执行时间 | 2026-11-27 |
| 验证方式 | 已执行事务补种子并回读：`analytics:platform` 和 `analytics:platform:query` 均已绑定 role_id=3；本机实际 ID 分别为 506、507 |
| 优先级 | 高（阻塞 S3 的演示脚本第 1 条与出口判据「平台方 9 页真实数据」） |

### 现象（已实测复现）

超管 13800000001 登录 `http://localhost:5174` 后，平台方 9 页中 4 页报 403：

| 页面 | 地址 | 现象 |
|---|---|---|
| 平台总览 | `/platform/overview` | `总览加载失败 · 权限不足，禁止访问（HTTP 403 / code 20013）`，KPI 全 0 |
| 订单监督 | `/platform/orders` | `权限不足，禁止访问`，表格空 |
| 数据分析 | `/platform/analytics` | `分析数据加载失败 · 权限不足`，漏斗全 0 |
| 内容审核 | `/platform/audits` | `权限不足，禁止访问`，待审核列表空 |

其余 5 页（财务结算/旅行社管理/账号管理/AI 服务/系统参数）正常，有真实数据。
截图证据：`docs/plan/11.24 第12次课/体检截图/01~09-*.png`（01、02、04、07 为 403 现场）。

### 根因

`backend/src/api/platformRouter.ts` 四个接口共用同一个守卫：

| 行号 | 接口 | 守卫 |
|---|---|---|
| 52 | `GET /platform/overview` | `requireAction('analytics:platform', 'query')` |
| 187 | `GET /platform/audits` | 同上 |
| 317 | `GET /platform/orders` | 同上 |
| 502 | `GET /platform/analytics` | 同上 |

守卫把码拆成 `obj=analytics:platform, act=query` 去 Casbin 判定，而 Casbin 策略由
`sys_role_permission JOIN sys_permission` 生成（`backend/src/auth/casbin.ts:103`）。
**`sys_permission` 里不存在 `analytics:platform` / `analytics:platform:query` 两条记录**
（已全库检索 `database/` 下所有 SQL 均未种子化），策略无此行 → fail-closed → 超管也 403。

补充事实（写 SQL 时不要踩）：
- `sys_permission` 当前 `MAX(id) = 620`，共 102 条；**595/596 已被占用**
  （`chat:message:add`、`order:booking:add`），写死这两个 id 会报 `ERROR 1062 Duplicate entry`。
- 所以下面 SQL 用「当前最大 id + 1」自动取号，已用事务 + ROLLBACK 试跑验证（2026-11-26，跑出 621/622）。

### 修复 SQL（组员3 直接照抄执行）

```bash
cd backend
set -a && . ./.env && set +a
MYSQL_PWD="$DB_PASSWORD" mysql -uroot -h 127.0.0.1 --default-character-set=utf8mb4 travel_agent_db
```

进入 `mysql>` 后粘贴（**必须带 `--default-character-set=utf8mb4`**，中文会报 1366）：

```sql
-- 0. 先确认码确实不存在（期望 0 行；有行就跳过本单，说明已被处理）
SELECT id, code FROM sys_permission WHERE code LIKE 'analytics:platform%';

-- 1. 补两条权限（自动取号，不写死 id，避免 1062 撞号）
SET @pid := (SELECT COALESCE(MAX(id), 0) + 1 FROM sys_permission);
INSERT INTO sys_permission (id, parent_id, name, code, resource_type, path, icon, sort) VALUES
  (@pid,     NULL, '平台运营数据', 'analytics:platform',       'MENU',   '/platform/overview', 'chart', 12),
  (@pid + 1, @pid, '平台数据查询', 'analytics:platform:query', 'BUTTON', NULL, NULL, 1);

-- 2. 授给超级管理员（role_id=3）
INSERT IGNORE INTO sys_role_permission (role_id, permission_id)
SELECT 3, id FROM sys_permission WHERE code IN ('analytics:platform', 'analytics:platform:query');
```

### 执行后验证（两步，缺一不可）

1. **SQL 层**（期望 3 行全出现）：

   ```sql
   SELECT p.code FROM sys_permission p
   JOIN sys_role_permission rp ON rp.permission_id = p.id AND rp.role_id = 3
   WHERE p.code IN ('analytics:platform:query','system:permission:query','system:role:query');
   ```

2. **页面层**：执行人告知组员2 → 组员2 **退出重新登录**（`passport.ts:117` 把权限在登录时快照进
   `req.user.permissions`，不重登不生效；Casbin 另有进程内 30s 策略缓存，`casbin.ts:170`）
   → 访问 4 个页面，全部出真实数据 → 把 `docs/plan/11.24 第12次课/组员2-S3实施教程.md` 0-7 体检表补勾。

### 影响范围（给排期用）

- **只影响这 4 个页面"看数据"**，不阻塞 S3 的任何开发步骤：日志三页用 `system:permission:query`、
  角色页用 `system:role:*`，与本单无关。
- 不影响 e2e / npm test（这些用例不依赖该码）。
- 组员2 的兜底死线：**S3 第 3 步（RolesPage）结束时若本单仍是"待处理"，向组员3 确认排期；
  演示前一天仍未执行，经组员3 口头同意后由组员2 代为执行并回填本单状态。**

---

## #2 [S3] Java BFF 对 query 参数二次编码，时间范围筛选必报 10001

| 项 | 内容 |
|---|---|
| 登记人 | 组员2（S3） |
| 日期 | 2026-11-27 |
| 执行人 | 组员2 代改（**需组员1 复核**，`NodeApiClient` 是 S2 建的文件） |
| 状态 | **已处理**（单元测试 + 临时实例端到端验证通过；8080 需重启生效） |
| 优先级 | 中（阻塞日志三页的"时间过滤"验收项，不影响其他接口） |

### 现象

日志页不带日期查询正常；一旦选时间范围点「查询」，页面红条报
`参数为空、格式错误或超出允许范围`，`code: 10001`。

### 根因（Spring 6.1.15 实测确认）

1. 前端 `toISOString()` → `2026-11-25T16:00:00.000Z`
2. 前端 `qs()` 用 `URLSearchParams` → `%3A`
3. Tomcat 解码 → Java 拿到 `2026-11-25T16:00:00.000Z`
4. `PlatformController.query()` 的 `urlEncode()` 又编一次 → `%3A`
5. `NodeApiClient.execute()` 用 `client.method(method).uri(path)`，
   `RestClient` 默认 `EncodingMode=TEMPLATE_AND_VALUES`，把 `%3A` **再编成 `%253A`**
6. Node 收到字面量 `2026-11-25T16%3A00%3A00.000Z`，zod `datetime({offset:true})` 拒绝 → 10001

实测（`DefaultUriBuilderFactory`）：

```
uriString(path).build()              → from=2026-11-25T16%253A00%253A00.000Z   （坏）
UriComponentsBuilder...build(true)   → from=2026-11-25T16%3A00%3A00.000Z       （好）
```

**为什么其他接口没暴露**：`status=PAID`、`type=system` 这类纯字母数字参数，编一次和两次结果相同。

### 修法（已执行，2026-11-27 二次修正）

文件：`java-web/src/main/java/com/example/adminweb/api/NodeApiClient.java`

> ⚠️ **第一版修法是错的，已废弃**。`UriComponentsBuilder.fromUriString(path).build(true).toUri()`
> 只保证"不再编码"，产物是**相对 URI**（无 scheme）；`RestClient.uri(URI)` 不会套用 builder 上的
> `baseUrl`，直接抛 `IllegalArgumentException: URI with undefined scheme`。
> 后果：**所有经 NodeApiClient 的请求 500**，最直观的就是登录页图形验证码空白（`/api/auth/captcha` 500）。

最终写法：自己拼绝对地址，`URI.create` 只解析不编码。

```java
// 字段 + 构造器
private final String baseUrl;

public NodeApiClient(RestClient nodeRestClient, RequestSigner requestSigner, NodeProperties properties) {
    this.client = nodeRestClient;
    this.signer = requestSigner;
    String configured = properties.baseUrl() == null ? "" : properties.baseUrl();
    this.baseUrl = configured.endsWith("/") ? configured.substring(0, configured.length() - 1) : configured;
}

// execute() 内
URI target = URI.create(baseUrl + path);
RestClient.RequestBodySpec spec = client.method(method).uri(target).headers(h -> headers.forEach(h::set));
```

两个约束同时满足：`%XX` 不被二次编码（`URI.create` 不编码），且 URI 带 scheme（拼了 baseUrl）。

### 验证

1. 单元测试（新增回归用例）：`./mvnw -q test -Dskip.frontend=true -Dtest=NodeApiClientTest` → 5 个用例全绿。
   其中 `相对path能拼上baseUrl且已编码的百分号不被二次编码` 断言 `getRawQuery()` 为 `from=2026-11-25T16%3A00%3A00.000Z`（不是 `%253A`）。
2. 重启 Java（`./mvnw spring-boot:run -Dskip.frontend=true`），重新登录；
3. 登录页应能看到图形验证码（`/api/auth/captcha` 200，`data.captcha_image` 为 SVG 字符串）；
4. 日志页选一个时间范围 → 点查询 → 期望表格只剩范围内行，无红条；
5. 回归：随便点开财务结算、旅行社管理（带 keyword 的查询接口）确认未受影响。

实测记录（临时实例 8099，与 8080 同一套代码）：

```
GET  /api/auth/captcha                     → 200，data.captcha_image 以 <svg 开头
POST /api/auth/login (X-Captcha-Id+CSRF)   → 200，roles=["AGENCY_ADMIN","SUPER_ADMIN"]
GET  /api/platform/roles                   → 200，6 个角色
GET  /api/platform/roles/11/permissions     → [10,13,124]
PUT  ... {"permission_ids":["10","13"]}     → 200，回读 [10,13]（生效）
PUT  ... {"permissionIds":["10"]}           → 10001（旧前端写法，复现用户"点保存没反应"）
```

### 影响面

- 全局受益：所有 GET 的 query 参数不再被二次编码（中文 keyword、ISO 时间、含 `/` 的路径参数都正确）；
- 写请求签名不受影响：`RequestSigner` 用的仍是原始 `path` 字符串，与本次改动无关；
- 构造器签名变化：`NodeApiClientTest#client()` 已同步传 `NodeProperties`。

---

## #3 [S3] `AuthFlowTest` 4 个用例因 IM WebSocket 配置起不来上下文（既有失败，非本次改动）

| 项 | 内容 |
|---|---|
| 登记人 | 组员2（S3） |
| 日期 | 2026-11-27 |
| 执行人 | **组员4**（`ImWebSocketConfig` 属 IM 域） |
| 状态 | **已处理**（采用建议 3：`@MockBean` 顶掉 `webSocketContainer`） |
| 执行时间 | 2026-11-28 |
| 验证方式 | `./mvnw -Dskip.frontend=true test`：`AuthFlowTest` 4 例转绿，全量 11→18 例通过（另新增 `WsTicketServiceTest` 4 例、`InternalSignerTest` 3 例） |
| 优先级 | 低（不影响 S3 验收；影响的是 `mvn test` 整体绿灯） |

### 现象

`./mvnw -q test -Dskip.frontend=true` 结果 `Tests run: 11, Failures: 0, Errors: 4`，4 个 Error 全部来自 `AuthFlowTest`：

```
Caused by: BeanCreationException: Error creating bean with name 'webSocketContainer'
  defined in .../config/ImWebSocketConfig.class:
  Attribute 'jakarta.websocket.server.ServerContainer' not found in ServletContext
```

通过的是 `NodeApiClientTest`(5) + `RequestSignerTest`(2)。

### 根因

`AuthFlowTest` 用 `@SpringBootTest + @AutoConfigureMockMvc`（MockMvc 不启动真实 Tomcat，ServletContext 里没有
`jakarta.websocket.server.ServerContainer` 属性）；而 `ImWebSocketConfig` 里声明了 `webSocketContainer` /
`ServerEndpointExporter` 这类**只有真实容器才提供**的 bean，于是整块 ApplicationContext 刷新失败。
IM 代码来自提交 `78d45e5`，与 S3 的 `NodeApiClient` 改动无关。

### 建议修法（组员4 任选其一）

1. `ImWebSocketConfig` 的 bean 加条件：`@ConditionalOnWebApplication(type = SERVLET)` 不足以解决（MockMvc 也是 servlet），
   应在 bean 方法里判断 `servletContext.getAttribute(ServerContainer.class.getName()) == null` 时不注册；
2. 或把 `AuthFlowTest` 改为 `@SpringBootTest(webEnvironment = RANDOM_PORT)`（起真实容器，注释里已有"真实 Node 联调"的取向）；
3. 或在 `AuthFlowTest` 上加 `@MockBean` 顶掉 `webSocketContainer`。

### 影响

- S3 的验收证据不受影响：`NodeApiClientTest` 5/5 通过，登录/验证码/角色权限均已用真实实例端到端验证（见 #2 的实测记录）。

### 处理记录（组员4，2026-11-28）

采用建议 3，只动测试、不动生产配置：

```java
// AuthFlowTest
@MockBean
private ServletServerContainerFactoryBean webSocketContainer;
```

同时在该用例的 `@DynamicPropertySource` 里补两行，避免测试期间起 Quartz 空跑：
`app.internal.timers-enabled=false`、`app.internal.base-url` 指向同一个 Node 桩。

为什么没选建议 1：在 bean 方法里判断 `ServerContainer` 属性存在与否，取决于 Tomcat SCI
（`WsSci`）与 Spring 初始化的先后顺序，MockMvc 与真实容器表现不一致，属于"测试环境耦合"；
建议 2 会失去 `MockHttpSession`（`RANDOM_PORT` 下 `@AutoConfigureMockMvc` 不可用），
而这 4 个用例断言的正是"同一会话在登录后能继续访问受保护接口"。

---

## #4 [S4] 大屏预聚合需要一个只读内部接口，且快照缺 `pending_confirms`

| 项 | 内容 |
|---|---|
| 登记人 | 组员4（S4） |
| 日期 | 2026-11-28 |
| 执行人 | 组员4 代改（**需组员3 复核**，`backend/**` 属 Node 独占域） |
| 状态 | **待处理**（代码已就位，等组员3 确认后改状态） |
| 优先级 | 高（不补则 S4 出口判据「关掉预聚合任务后大屏数字停更」无法成立） |

### 现象与根因

S4 要求大屏只读预聚合（`GET /api/agency/dashboard-metrics` 的数据源为 Redis `dashboard:preagg`），
但 S1 交付的 `internalRouter.ts` 只有四个 `POST /internal/timers/*`：
**没有任何"读预聚合"的入口**，Java 侧无法在不碰 `backend/**` 的前提下读到快照，
只能继续调 `/v1/admin/dashboard` 现算 —— 那样停掉预聚合任务后数字照样跳动，判据失真。

另：`dashboard-preagg` 写入的快照只有 `today_orders / today_revenue / active_routes / active_users`，
缺 S3 已冻结的 `pending_confirms`（大屏 4 个数字之一）。

### 代改内容（两处，均为追加，未改既有行为）

1. `backend/src/api/internalRouter.ts` → 新增只读路由（复用同一套 `authenticateInternal`，
   公网来源仍为空 404）：

   ```ts
   internalRouter.get('/dashboard/preagg', run(async (_req, res) => {
     const redis = getRedis();
     if (!redis || !isRedisReady()) throw new ApiError(503, 50001, '预聚合结果暂不可用');
     const cached = await redis.get(redisKey('dashboard:preagg'));
     if (!cached) throw new ApiError(404, 20016, '预聚合结果尚未生成，等待 dashboard-preagg 任务');
     reply(res, JSON.parse(cached));
   }));
   ```

2. `dashboard-preagg` 的 SQL 增一列、快照增一个字段：

   ```sql
   (SELECT COUNT(*) FROM tour_order WHERE status IN ('PENDING','PAID')) AS pending_confirms
   ```

### 复核要点（组员3）

- `20016` 是否已被占用（本文沿用"待生成"语义，未新增错误码）；
- `GET` 无 body 时 `JSON.stringify(req.body ?? {})` 是否等于 `{}`（Java 侧按 `{}` 签名，`InternalSignerTest` 已钉住）；
- 快照多一个字段是否影响既有消费方（目前只有本仓库 Java 读它，无其他调用方）。

### Java 侧对应实现

`InternalApiClient#dashboardPreagg()` / `AgencyDashboardController#dashboardMetrics()`：
404/20016 → `source=preagg_pending`（页面提示"尚未生成"），其余 401/503 原样上抛（不假装 0）。

---

## #5 [S4] 全新库上 `seedGuidesTeams.ts` 因外键 `fk_member_order` 失败（seed 顺序依赖）

| 项 | 内容 |
|---|---|
| 登记人 | 组员4（S4） |
| 日期 | 2026-11-28 |
| 执行人 | 组员3（`backend/scripts` 属 Node 域） |
| 状态 | **待处理**（未改动，仅登记） |
| 优先级 | 低（不阻塞 S4 判据；影响"一键起环境"的完整性） |

### 现象（已实测复现）

在临时 MySQL 8.0 实例上按 `migrate.ts → seedDemo.ts → seedGuidesTeams.ts` 顺序执行：

```
[migrate] 完成：travel_agent_db 共 53 张表
[seed] 演示数据播种完成。账号：super / admin / staff02 / yun_admin，密码均为 Admin@2026
[seedGuidesTeams] 失败已回滚: Cannot add or update a child row: a foreign key constraint fails
(`travel_agent_db`.`tour_team_member`, CONSTRAINT `fk_member_order` FOREIGN KEY (`order_id`)
REFERENCES `tour_order` (`id`) ON DELETE SET NULL)
```

### 根因（推测，未经组员3 确认）

`seedGuidesTeams.ts` 给 `tour_team_member.order_id` 写的是硬编码订单号，而 `seedDemo.ts`
每次播种生成的订单 id 不固定（自增起点取决于库状态），于是外键指向了不存在的行。
`seedDemo.ts` 空密码时还会先被前置校验拦下（`缺少 DB_PASSWORD`），需先给 root 设密码。

### 建议

- 改法 A：`order_id` 改为从库里现查一个 `tour_order.id`（`SELECT id FROM tour_order LIMIT 1`），查不到就写 `NULL`；
- 改法 B：把 `seedGuidesTeams` 的依赖前置到 `seedDemo` 里同一事务，播种顺序由代码保证。

### 影响

- S4 的四条判据不依赖该脚本（我的验收用 `seedDemo` 的 4 条待确认订单即可跑通）；
- 但"新人照着 README 起环境"会在这一步吃到红字，建议合并前修掉。


---

## #6 [S6] `GET /v1/rec/home` 未实现，推荐链路断在接口层

| 项 | 内容 |
|---|---|
| 登记人 | 组员6（S6） |
| 日期 | 2026-11-29 |
| 执行人 | 组员6（越权代改，组长已授权；按 R1 应回溯给组员3） |
| 状态 | **已处理** |
| 执行时间 | 2026-11-29 |
| 验证方式 | `npx tsc --noEmit` 通过；`curl /v1/rec/home` 返回 200 + `data.items`；无画像返回 `source=hot` |
| 优先级 | 高（阻塞验收第 10 条「推荐链路通」） |

### 现象

《分工》S1 第 13 项要求 `/v1/rec/home` 由 S1 完整实现（读 `rec:profile:{userId}` topN、空回落热门≥10 条、字段固定）。
实际代码里 `backend/src/api/` 只有 `eventsRouter.ts`（往 Kafka 写 `rec.events`），**没有 recRouter，也没有 `app.use`**：
全仓库检索 `rec/home` 只有 0 处命中（仅 `mq/kafka.ts` 有 topic 常量）。

后果：Flink 写进 Redis 的画像没有任何读取方，端上「为你推荐」只能 404；验收第 10 条无法演示。

### 处理

新增 `backend/src/api/recRouter.ts`，并在 `backend/src/app.ts` 挂载 `app.use('/v1', recRouter)`（在 eventsRouter 之后）。

- 读 `rec:profile:{userId}` ZSET 倒序前 20，批量查 `travel_product` 且只保留 `ON_SALE`；
- 画像为空/全部下架 → 回落热门（`visitor_count DESC`，最多 10 条），`source=hot`；
- Redis 读失败降级热门，不 500；
- 限流 60/分钟/IP，独立桶；
- 响应 camelCase（`itemId/title/coverUrl/score/reason`），刻意绕过 `serialize()` 的下划线转换，与 J5 冻结契约一致（见 `docs/plan/推荐挂载点.md`）。

### 影响与提醒

- 这是 R1 的例外：S6 禁止区写明 `backend/**` 只读。为让验收能过，组长授权 S6 直接补；**组员3 需要复核这份实现**，若与 S1 原设计冲突以 S1 为准并同步 `docs/openapi-v1.yaml`。
- `docs/openapi-v1.yaml` 与 `docs/specs/API_V1.md` 已由 S6 一并补上 `/v1/rec/home`（T8/D10 要求"代码合并前文档先改"）；组员3 复核时以实现为准。

---

## #7 [S6] `order:seckill` 权限码在库中不存在，秒杀接口对所有账号 403

- 发现时间：2026-11-30（S6 本机跑 T10 压测时）
- 发现人：组员6

### 现象（已实测）

- 导入 `database/08_rbac_complete.sql` 后，`sys_permission` 共 92 条；`code LIKE 'order%'` 只有 7 条（`order`、`order:booking`、`order:manage`、`order:booking:query`、`order:manage:query/update/export`），**没有 `order:seckill`**。
- 三个账号分别登录后 `POST /v1/seckill/1`，均返回 403：
  - `13800000002`（xiaoyu / TOURIST）→ `{"code":20013,"message":"权限不足，禁止访问"}`
  - `13800000001`（admin / ADMIN）→ 同上
  - `13800000010`（super / ADMIN）→ 同上
- 结果：T10 压测 200 个请求全部无效（403×90、429×110），判据 5「秒杀语义未变」无法演示。

### 根因（推测，待组员3 确认）

- `backend/src/api/seckillRouter.ts:70` 用的是 `requirePermission('order:seckill')`。
- `database/08_rbac_complete.sql:12` 里有一行 `UNION ALL SELECT 'order:manage', '秒杀下单', 'order:seckill', 6`，看起来是想补这个子权限；但 `parent_id` 列是整型，这里给的是父权限的 code 字符串，`INSERT IGNORE` 会静默丢弃这条，导入后该 code 并不存在。

### 建议（二选一，属 S1 范围，S6 未改代码）

1. 改 `08_rbac_complete.sql`：用子查询取父权限 id 再插入，并把该权限授予 ADMIN / TOURIST；
   ```sql
   INSERT IGNORE INTO sys_permission (parent_id, name, code, resource_type, sort)
   SELECT id, '秒杀下单', 'order:seckill', 'BUTTON', 6 FROM sys_permission WHERE code = 'order:manage';
   ```
2. 或改 `seckillRouter.ts` 的权限码为已存在的 `order:booking`（语义偏，需要评审）。

### 影响

- T10 压测只能给出 403/429 分布，拿不到有效 RPS / p99。
- 判据 5 阻塞；判据 6 的链路本身已在 Kafka 层面独立验证通过（见 `docs/reports/验收自检.md` 第 6 节）。
---

## #7 修复记录（2026-11-30 · 组员6）

**结论：已修复并实测通过，判据 5 由「阻塞」转「实测通过」。**

实际是**两层**阻塞，问题单原判断只覆盖了第一层的一半：

| 层 | 现象 | 真实根因 | 修复 |
|---|---|---|---|
| ① 权限码 | `POST /v1/seckill/:routeId` → 403 `20013` | (a) `08_rbac_complete.sql` 在父菜单 `order:manage` 入库**之前**执行，JOIN 匹配 0 行 → `order:add/query/seckill` 全部缺失（不是 `INSERT IGNORE` 丢的）；(b) `chk_permission_button_code` 要求 BUTTON 必须三段码，两段的 `order:seckill` 不能建成 BUTTON | `database/09_fix_seckill_permission.sql`：以 **MENU 级**补 `order:seckill`（Casbin 按 code 折算 `obj=order:seckill, act=view`，与 `requirePermission` 对齐），并授予 TOURIST / SUPER_ADMIN / AGENCY_ADMIN |
| ② 缺列 | 403 修好后 → 500 `Unknown column 'seckill_enabled'` | `database/15_seckill_window.sql` 是**执行不了的迁移**：它要加的 `seckill_start_at/end_at` 早在 `06_route_stock.sql` 建过，整条 `ALTER` 因 1060 整体失败，`seckill_enabled` 永远没加上 | `database/16_fix_seckill_enabled.sql`：用 `information_schema` 判存 + 动态 SQL 只补缺列/索引，并回填有秒杀名额的场次 |

**实测（`node scripts/verify-seckill.mjs`，4/4 PASS）**

```
POST /v1/seckill/1 -> 202 {"status":"queued","req_id":"4eeb4d42…","remaining":0}
GET  /v1/seckill/result/{reqId} -> 200 {"status":"success","order_id":"21"}
同一 Idempotency-Key 重放 -> 同一 req_id（不重复扣库存）
```

**遗留建议（给该文件负责人）**

1. `15_seckill_window.sql` 应改为幂等（先判列是否存在），否则新环境执行必定整条失败。
2. `08_rbac_complete.sql` 需在 `05_rbac_schema.sql`/父菜单之后执行，且 `order:add/order:query` 要么改三段码、要么同样降为 MENU。
3. 顺带发现：`sys_login_log` / `sys_operation_log` 未建（`10_audit_log.sql`、`14_logs.sql` 未执行）→ 审计写入一直失败；已在本机补跑并验证写入脱敏记录（`138****0002`）。
