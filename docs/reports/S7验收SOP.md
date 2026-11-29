# S7 验收 SOP（组长用 · 现场 20 分钟）

> 依据：《分工》第 8 节 12 条判据 + 建议验收顺序（20 分钟）。
> 目标：**不看代码，全部当场演示**。每条都有"期望结果"和"没过时怎么解释"，避免现场卡住。
> 前提：S1–S6 全部交接完毕；本文所有命令都在 `C:\Users\asus\Desktop\spro` 下执行。

---

## 0. 验收前 30 分钟：把环境点着（漏一步就白搭）

| 步骤 | 命令 | 通过标志 |
|---|---|---|
| ① 拉最新代码 | `git fetch --all; git status -sb` | `## main...origin/main`，无 ahead/behind |
| ② 装全后端依赖 | `cd backend; npm install` | 不再报 `Cannot find module 'pino'/'kafkajs'` |
| ③ 补内部接口配置（**新发现，必做**） | `Add-Content .env "INTERNAL_API_SECRET=<32位随机串>"; Add-Content .env "INTERNAL_ALLOWED_IPS=127.0.0.1"` | `/internal/timers/*` 不再 503「内部接口尚未配置」 |
| ④ 起中间件 | `cd ..\deploy; docker compose up -d; docker compose ps` | mysql/redis/kafka 三个 healthy |
| ⑤ 起后端 | `cd ..\backend; npm run dev` | 3001 起来，日志无 KAFKA/Redis 报错 |
| ⑥ 打单 jar | `cd ..\java-web; .\mvnw.cmd -q -DskipTests package; java -jar target\*.jar` | 8080 打开是登录页（不是 404/白屏） |
| ⑦ 前端（如需热更演示） | `cd ..\frontend; npm run dev` | 5173 可开 |
| ⑧ 推荐链路（判据 10 用） | 见 `flink/README.md` 第 3、5 节 | `http://127.0.0.1:8081` 有 Running Job |

**账号**：`super` / `admin` / `staff02` / `yun_admin`，密码 `Admin@2026`（seed 输出，若改过以实际为准）。
**端口**：Java 单 jar `:8080`（同源托管 SPA，无 Nginx、无 CORS）；Node `:3001`；Flink UI `:8081`。

## 1. 20 分钟演示顺序

### ① 单 jar + 登录（判据 1、2）— 3 分钟

```powershell
# 先删掉打包产物里的 static，证明是 mvn 现场构建出来的
Remove-Item -Recurse -Force java-web\src\main\resources\static -ErrorAction SilentlyContinue
cd java-web; .\mvnw.cmd -q -DskipTests package; java -jar target\*.jar
```

- 浏览器开 `http://127.0.0.1:8080` → 出登录页 → 用 `super` 登录。
- F12 → Application → Cookies：**只有 `JSESSIONID`（HttpOnly）与 `XSRF-TOKEN`**。
- F12 → Network → 任一 `/api/*` 请求头：**没有 `Authorization`，没有 `X-Signature`**。

> 话术：「浏览器只拿两个 Cookie，token 和 HMAC 密钥停在 Java 服务端，前端产物里搜不到。」

### ② 权限区分（判据 4）— 3 分钟

- `staff02` 登录 → 侧边栏只有 B 端菜单；`yun_admin` 登录 → 只有平台方菜单；`super` → 全量。
- 用 `staff02` 手改地址栏进 `/platform/roles` → **403 页面**（不是白屏、不是 JSON）。

### ③ 大屏真在动（判据 11）— 2 分钟

- 打开 B 端大屏，四个数字有值。
- 按 `docs/reports/大屏演示SOP.md` 关掉 `dashboard-preagg` 预聚合任务（停对应 Quartz 任务 / 或停 Java 的定时触发）。
- 观察 30 秒：**数字停更**；恢复任务 → 继续跳。

### ④ 秒杀 + Kafka lag（判据 5、6）— 4 分钟

```powershell
# 5：语义没变
curl -s -X POST http://127.0.0.1:3001/v1/seckill/1 -H "Authorization: Bearer <token>" -H "Content-Type: application/json" -H "X-Timestamp: <ms>" -H "X-Nonce: <16+位>" -H "X-Signature: <hex>" -H "Idempotency-Key: <uuid>" -d '{"date":"2026-12-02","people":1}'
# 6：关消费者 → lag 涨；开 → 补单；同 reqId 重投不重复
docker exec -it deploy-kafka-1 /opt/kafka/bin/kafka-consumer-groups.sh --bootstrap-server localhost:9092 --describe --group seckill-worker
```

- 关掉 `seckill-worker`（停 consumer 进程）→ LAG 持续上涨 → 重启 → LAG 回落到 0，订单补上。
- 用同一个 `Idempotency-Key` 重发 → 第二次返回同一个 `req_id`，订单不重复。

> 隐性加分：停掉 Kafka 再打秒杀 → 直接 **503**，且 Redis 库存未减（fail-fast）。

### ⑤ 日志三页（判据 9）— 2 分钟

- 做三个动作：登录一次、点赞一条线路、平台方改一次角色权限。
- 平台方「系统日志 / 操作日志 / 登录日志」三页各出 1 行；手机号显示 `138****0001`。
- 用级别筛选（INFO/WARN/ERROR）→ 结果变化。

### ⑥ 内部接口不可达（判据 8）— 2 分钟

```powershell
# 公网/非白名单地址访问
curl -i -X POST http://<公网IP>:3001/internal/timers/expire-orders     # 期望 404 且无 body
# 内网白名单 + 正确签名 → 200（证明路由存在，不是"没这个功能"）
```

> 话术：「外层不配 location，Node 侧只认私网+白名单，公网看到的是 404，连'接口存在'都不暴露。」

### ⑦ 推荐链路（判据 10）— 3 分钟

```powershell
cd C:\Users\asus\Desktop\spro
node scripts/gen-events.ts --count 200 --user 7 --prefer 3,4
docker exec -it deploy-redis-1 redis-cli ZREVRANGE rec:profile:7 0 -1 WITHSCORES
curl -s http://127.0.0.1:3001/v1/rec/home -H "Authorization: Bearer <token>"
```

- Redis 有 `rec:profile:7`，3/4 号线路分数最高。
- `/v1/rec/home` 返回 `source=profile`，前两条就是 3/4 号线路。
- 前端探索页底部抽屉出现「为你推荐」，点击 → 跳到智能体并带上线路名。

> 兜底：Flink 没起来时，手动 `redis-cli ZADD rec:profile:7 12 3 10 4`，接口与端上照样能演示，但**要说明是手动注入画像**，不算链路通。

### ⑧ 文档一致（判据 12）— 1 分钟

随机抽 3 个接口（建议 `/v1/rec/home`、`/v1/events`、`/v1/im/ws-ticket`），拿实际响应字段对 `docs/specs/API_V1.md`。
`/v1/rec/home` 已由 S6 补进 `API_V1.md` 与 `openapi-v1.yaml`；其余接口若被抽到对不上，如实说"文档待同步"。

## 2. 现场记录表（打印/复制到手机备忘录）

| # | 判据 | 结果 | 证据（截图名/命令输出） |
|---|---|---|---|
| 1 | 单 jar 可交付 | ☐过 ☐不过 | |
| 2 | 浏览器无令牌 | ☐过 ☐不过 | |
| 3 | CSRF 生效 | ☐过 ☐不过 | |
| 4 | 权限可区分 | ☐过 ☐不过 | |
| 5 | 秒杀语义未变 | ☐过 ☐不过 | |
| 6 | Kafka 语义正确 | ☐过 ☐不过 | |
| 7 | 定时器是框架 | ☐过 ☐不过 | |
| 8 | 内部接口不可达 | ☐过 ☐不过 | |
| 9 | 日志三类齐全 | ☐过 ☐不过 | |
| 10 | 推荐链路通 | ☐过 ☐不过 | |
| 11 | 大屏真在动 | ☐过 ☐不过 | |
| 12 | 文档一致 | ☐过 ☐不过 | |

## 3. 最容易翻车的五个点

1. **`INTERNAL_API_SECRET` 没配** → 判据 7、8 一起挂（7 是 503，8 的"内网 200"对照也做不出来）。
2. **`backend/node_modules` 缺包** → 后端起不来，所有判据连带失败（先 `npm install`）。
3. **前端改了没重新构建** → 演示 APK/静态页还是旧的，推荐区块看不到（`npm run build` + `cap sync`）。
4. **秒杀日期写死在文档里**（`2026-12-02`）→ 过期后 `route_stock` 没场次，返回 404「该日期没有秒杀场次」，现场先查一条有效日期。
5. **判据 1 的"清空 static"**：删的是 `java-web/src/main/resources/static`，别删 `target` 以外的源码目录。

## 4. 答辩口径（三句话）

- **架构**：「一个 Node 服务两个面：C 端业务对公网，管理面只对 Java BFF 内网出口开放；管理面浏览器只有 Session Cookie，token 和签名留在服务端。」
- **中间件**：「秒杀和埋点走 Kafka，因为要削峰、要接 Flink、要持久重放；IM 离线通知留在 Redis Stream，因为它强依赖 Redis 在线状态，迁过去只是多一跳。」
- **推荐**：「埋点到 Kafka，Flink 按 10 分钟窗口算兴趣权重写 Redis 画像，接口读画像、无画像回落热门，端上只是画一个区块——冷启动不会开天窗。」
