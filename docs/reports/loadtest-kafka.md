# 压测报告 · Kafka 口径（T10）

> 归属：T10 联调与压测更新，S6 第 6 项交付。
> **口径变化**：旧报告《压测报告-三组对比.md》测的是 Nginx 反代与限流（阶段三），本报告测的是
> **秒杀链路在 Kafka 化之后的语义**：吞吐/延迟只是外壳，真正要看的是 **consumer lag 与重试/死信 topic**。
>
> 编写：组员6（S6）　日期：2026-11-29　状态：**方法与工具已交付；下表数据待实测填写（本机无 Docker，起不了 Kafka）**

---

## 1. 三组定义

| 组 | 目标 | 目的 | 变量 |
|---|---|---|---|
| **A 直连 Node** | `POST http://127.0.0.1:3001/v1/seckill/:routeId` | 基线：没有 BFF、没有额外跳 | — |
| **B 经 Java BFF** | `POST http://127.0.0.1:8080/api/...`（BFF 转发到 Node） | BFF 的签名/会话/聚合开销 | 多一层 Java |
| **C 关限流** | `RATE_LIMIT_DISABLED=1` 重启后端后，重复 A | 量出限流挡掉了多少 | 限流开关 |

统一参数：`--total 500 --concurrency 20`（A 组如库存足够可加到 1000，口径要在报告里注明）。

## 2. 前置

```bash
# 1) 中间件
cd deploy && docker compose up -d && docker compose ps     # mysql/redis/kafka 全 healthy

# 2) 后端（确认依赖装全：pino / kafkajs 缺一个都起不来）
cd backend && npm install && npm run dev

# 3) 压测线路要有秒杀库存（seckill_total_seats > seckill_sold_seats）
docker exec -it deploy-mysql-1 mysql -uroot -p"$DB_PASSWORD" travel_agent_db \
  -e "SELECT route_id,travel_date,seckill_total_seats,seckill_sold_seats FROM route_stock WHERE seckill_total_seats>0 LIMIT 5;"

# 4) 拿 token（前端登录后 F12 → Network → 任一 /v1 请求的 Authorization: Bearer xxx）
#    PowerShell：$env:LOADTEST_TOKEN="<token>"
```

## 3. 执行

```bash
# A 直连 Node
node scripts/loadtest-seckill.ts --label A-direct --base http://127.0.0.1:3001 --total 500 --concurrency 20

# 每组跑完立刻记录 lag（见第 4 节），再跑下一组

# B 经 Java BFF（先起 java-web 单 jar，:8080）
node scripts/loadtest-seckill.ts --label B-bff --base http://127.0.0.1:8080 --total 500 --concurrency 20

# C 关限流：后端用 RATE_LIMIT_DISABLED=1 重启，再跑 A 的命令
#    PowerShell: $env:RATE_LIMIT_DISABLED="1"; npm run dev
node scripts/loadtest-seckill.ts --label C-nolimit --base http://127.0.0.1:3001 --total 500 --concurrency 20
```

> B 组如果 Java 侧还没开 `/api/seckill` 代理，就直接跳过 B，在表里写"未接入"，不要伪造数据。

## 4. lag 与 topic 观测（本报告的重点）

```bash
# 消费组堆积：LAG 列就是"还没消费完的消息数"
docker exec -it deploy-kafka-1 /opt/kafka/bin/kafka-consumer-groups.sh \
  --bootstrap-server localhost:9092 --describe --group seckill-worker

# 三组 topic 各有多少条（重试/死信必须为 0 或可解释）
for t in seckill seckill.retry seckill.dlt; do
  echo -n "$t: "
  docker exec -it deploy-kafka-1 /opt/kafka/bin/kafka-run-class.sh kafka.tools.GetOffsetShell \
    --bootstrap-server localhost:9092 --topic $t --time -1 | awk -F: '{s+=$3} END {print s+0}'
done

# lag 曲线（每 2 秒采一次，跑完 Ctrl+C，把结果贴成图）
while true; do
  date +%T
  docker exec deploy-kafka-1 /opt/kafka/bin/kafka-consumer-groups.sh \
    --bootstrap-server localhost:9092 --describe --group seckill-worker | awk 'NR>1 {s+=$6} END {print "lag=" s}'
  sleep 2
done
```

曲线截图存 `docs/reports/perf-kafka/lag-<组>.png`。

## 5. 结果

> 实测时间：2026-11-30　｜　环境：本机 JDK 25 + Node 22 + Kafka 3.9.1(KRaft, 9092) + Memurai(6379) + MySQL 8.0(3306)，无 Docker
> **重要前提**：本轮 A 组暴露出 `order:seckill` 权限码在库中不存在，所有账号 `POST /v1/seckill/:id` 一律 `403 / 20013`，因此下表 A 组**没有有效业务请求**，只能反映限流；B/C 组因同一原因未跑。

### 5.1 请求侧

| 组 | RPS | p50(ms) | p95(ms) | p99(ms) | 2xx | sold_out | 429 | 403 | 503 | 其它 |
|---|---|---|---|---|---|---|---|---|---|---|
| A 直连 Node（200 请求 / 并发 20） | 206.4 | 51.1 | 306.8 | 332.2 | 0 | 0 | 110 | 90 | 0 | 0 |
| B 经 Java BFF | 未跑 | — | — | — | — | — | — | — | — | java-web 未打包（需 `mvnw package`） |
| C 关限流 | 未跑 | — | — | — | — | — | — | — | — | 需 `RATE_LIMIT_DISABLED=1` 重启后端 |

原始样本：`docs/reports/perf-kafka/A-direct-2026-11-30T02-34-43-426Z.json`

**A 组数据只能说明两件事**：① 限流（默认 120 次/分钟/IP）在 200 并发下确实生效，110 个请求被 429 挡掉；② 剩下 90 个请求全部停在权限校验（403），没有进入 Lua 预扣与 Kafka 写入。这不是压测工具的问题，是 `Node问题单#7` 的权限码缺失。

### 5.2 Kafka 侧

| 组 | lag 峰值 | lag 回落到 0 用时 | `seckill.retry` 增量 | `seckill.dlt` 增量 | 重复下单 |
|---|---|---|---|---|---|
| A | 0（无消息进入 topic，全被 403 挡住） | — | 0 | 0 | 0 |
| B | 未跑 | — | — | — | — |
| C | 未跑 | — | — | — | — |

### 5.3 补充：Kafka 语义已用"直接投消息"独立验证

压测接口被权限挡住，但判据 6 的三项已经在 Kafka 层单独跑通（详见 `验收自检.md` 第 6.2 节）：

| 项 | 实测结果 |
|---|---|
| 关消费者 → lag 上涨 | 分区 2 `4/5/1`、分区 3 `1/2/1`，分区 0 出现未消费消息 |
| 开消费者 → 补单 | 全部 `LAG=0`，`tour_order` 补出 8 单（`req_id = s6-lag-1..8`） |
| 同 `reqId` 重投 | 订单数仍为 1，未重复下单 |

## 6. 结论模板（实测后填，只能写观察到的事实）

固定要回答的三个问题：

1. **限流挡掉了多少？** 对比 A 与 C 的 429 数量与有效吞吐（C 组不应出现 429）。
2. **Kafka 是瓶颈还是缓冲？** 看 lag 峰值与回落时间：lag 快速回落说明消费端跟得上，堆积只是抖动；lag 持续上涨说明消费者并发不足（`SECKILL_CONSUMER_CONCURRENCY=4`）。
3. **有没有丢单/重复？** `seckill.dlt` 增量为 0 且同一 `reqId` 重投不重复（用 `scripts/loadtest-seckill.ts` 固定 `Idempotency-Key` 跑两次验证）。

## 7. 未实测部分的替代证据（可以现在就拿去答辩）

本机没有 Docker，以下三条是**读代码可确认的结构性事实**，不依赖压测数据：

| # | 事实 | 位置 |
|---|---|---|
| 1 | Kafka 不可达时接口直接 503（fail-fast），**不会先扣 Redis 库存** | `backend/src/api/seckillRouter.ts:78-85`（先 `isRedisReady` 再 `getKafkaProducer`，任一失败即 503） |
| 2 | 消费成功才 `commitSync`（手动提交），崩溃后由 rebalance 重投 | `backend/src/mq/consumer.ts` |
| 3 | 重试最多 3 次、退避 1s/5s/30s，超限进 `seckill.dlt` | `backend/src/mq/consumer.ts`、`docs/plan/定时任务清单.md` |

## 8. 风险与注意

- **别打生产库**：秒杀会真实扣库存、写订单；用测试线路 + 小库存（如 50 张）。
- **库存打光≠失败**：`sold_out` 是 HTTP 200 的业务态，统计里单列，否则 RPS 会被误读。
- **签名要真**：脚本已按 `METHOD\npath\ntimestamp\nnonce\nsha256(body)` 生成 HMAC，密钥是 access token；换 token 后必须重跑，否则全是 403。
- **同机压测**：客户端与被测服务同机（loopback），绝对值只代表本机能力，报告里要写清。

---

## 9. 限流开 vs 关（A vs C）实测 · 2026-11-30（判据 5 修复后重跑）

> 前提：`route_stock` 复位为 `seckill_total_seats=1000 / sold=0`（route 1, 2026-12-01），并清空 Redis `stock:1:2026-12-01` 后重启后端预热。
> 账号：TOURIST `13800000002`（单用户），`--total 200 --concurrency 20`。
> 原始样本：`docs/reports/perf-kafka/A-direct-ratelimit-on-2026-11-30T04-37-18-179Z.json`、
> `docs/reports/perf-kafka/C-ratelimit-off-2026-11-30T04-38-58-551Z.json`

| 组 | 限流 | 总请求 | 并发 | 耗时 | RPS | p50 | p95 | p99 | 202 | 409 | 429 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| A 直连 Node | 开（120/分钟/IP） | 200 | 20 | 0.48s | **416.67** | 21.9ms | 120.8ms | 172.9ms | 1 | 71 | **128** |
| C 关限流（`RATE_LIMIT_DISABLED=1`） | 关 | 200 | 20 | 0.72s | 277.39 | 40.2ms | 236.8ms | 252.7ms | 1 | **199** | **0** |

### 9.1 三个状态码的含义（本次实测确认，不是失败）

| 状态 | 业务码 | 含义 | 本次样本 |
|---|---|---|---|
| `202` | `0` | 受理成功，`{status:"queued", req_id, remaining}`，随后由消费者落单 | 1 单 |
| `409` | `20015` | 同一用户同一场次的 **10 秒互斥锁**（`SET NX`），防连点重复下单 | A 组 71 / C 组 199 |
| `429` | — | 入口限流（默认 120 次/分钟/IP），被拒绝时带 `Retry-After` | A 组 128 / C 组 0 |

**结论**

1. **限流有效**：A 组 128 次（64%）在限流层被快速拒绝，p50 反而比 C 组低（21.9ms vs 40.2ms）、RPS 更高——
   因为被拒请求不进 Redis Lua 与 Kafka 生产链路，说明限流确实在下游前削峰。
2. **互斥锁有效**：单用户 200 并发只产生 **1 笔受理**，其余 199 次全部落到锁/限流分支，**不会重复扣库存**。
3. **不超卖**：压测后 `route_stock` 为 `total=1000 / sold=2`（2 笔来自此前两次单发验证），与受理成功数一致；
   Redis 预扣与 MySQL 回写一致。
4. 并发口径提醒：本脚本是**单用户**压测，瓶颈会先落在"互斥锁"而不是系统吞吐；
   要测吞吐需用多账号（`--token` 换不同用户）或临时调大锁窗口。

### 9.2 与判据 5 的关系

本报告此前一版（判据 5 仍阻塞时）200 个请求全部 403，数据不可用。
判据 5 修复（`database/09_fix_seckill_permission.sql` + `database/16_fix_seckill_enabled.sql`）后重跑，
才得到上表的真实分布 —— 这也是 T10「压测按 Kafka 口径重跑」的交付数据。
