# flink/ —— 实时推荐作业（S6 · T5）

埋点进 Kafka 后，由这个作业算"用户喜欢什么"，结果写回 Redis，供 `GET /v1/rec/home` 读取。

```
POST /v1/events → Kafka(rec.events) → 本作业(窗口累计权重) → Redis ZSET rec:profile:{userId}
                                                              → GET /v1/rec/home → 端上「为你推荐」
```

## 1. 目录

| 文件 | 作用 |
|---|---|
| `pom.xml` | Flink 1.20 + kafka connector 3.3.0-1.20 + Jedis，shade 成单个 jar |
| `src/main/java/com/travel/rec/RecProfileJob.java` | 作业本体（Source → flatMap → 窗口 → Redis Sink） |
| `target/rec-profile-job.jar` | 构建产物，被 `deploy/docker-compose.flink.yml` 挂载 |

## 2. 构建

本机有 Maven：

```bash
mvn -f flink/pom.xml clean package
```

本机没 Maven（用 Maven 镜像构建，需要能拉镜像 + 下依赖）：

```bash
docker run --rm -v "%CD%/flink:/app" -w /app maven:3.9-eclipse-temurin-17 mvn -q clean package
```

产物固定是 `flink/target/rec-profile-job.jar`（pom 里 `<finalName>` 写死，改名会导致 compose 挂载不到）。

## 3. 启动

先起主栈（mysql/redis/kafka）：

```bash
cd deploy
docker compose up -d
docker compose ps        # 三个 healthy 再往下
```

再起 Flink（`docker-compose.flink.yml` 在 `deploy/` 下，复用主栈的 `deploy_default` 网络）：

```bash
cd deploy
docker compose -f docker-compose.flink.yml up -d
```

Web UI：<http://127.0.0.1:8081> —— Running Jobs 里应出现 `rec-profile-job`。

演示用 1 分钟窗口（默认 600 秒，现场等不到）：

```bash
FLINK_WINDOW_SECONDS=60 docker compose -f docker-compose.flink.yml up -d
```

> 改了窗口大小要重建 job-submit 容器：`docker compose -f docker-compose.flink.yml up -d --force-recreate job-submit`。

## 4. 参数

| 参数 | 默认 | 说明 |
|---|---|---|
| `--kafka.brokers` | `kafka:29092` | 容器内地址；本机直跑用 `127.0.0.1:9092` |
| `--kafka.topic` | `rec.events` | 与 `backend/src/mq/kafka.ts` 的 `RECOMMENDATION_EVENTS_TOPIC` 一致 |
| `--kafka.group` | `flink-rec-profile` | 独立消费组，别和 seckill-worker 混 |
| `--redis.host` / `--redis.port` | `redis` / `6379` | 容器内地址 |
| `--window.seconds` | `600` | 窗口长度；演示用 60 |
| `--parallelism` | `1` | 极限档单节点，别调大（TM 只有 2 slot） |

Redis 密码走环境变量 `REDIS_PASSWORD`（不写命令行，避免空值把下一个参数吞掉）。

## 5. 验证（三分钟）

```bash
# 1) 造 200 条行为（在仓库根目录；默认 user 7、route 1..6）
node scripts/gen-events.ts --count 200 --user 7

# 2) 等一个窗口（60 秒）后看 Redis 画像
docker exec -it deploy-redis-1 redis-cli ZREVRANGE rec:profile:7 0 -1 WITHSCORES

# 3) 取推荐
curl -s "http://127.0.0.1:3001/v1/rec/home" -H "Authorization: Bearer <你的 access token>"

# 4) 看作业日志（每条窗口输出一行 [rec] user=... items=...）
docker logs --tail 50 spro-flink-taskmanager
```

期望：`rec:profile:7` 是 ZSET，member 是 `travel_product.id`，score 是加权累计；`/v1/rec/home` 返回 `source=profile`。

## 6. 排查

| 现象 | 原因 | 处理 |
|---|---|---|
| `docker compose` 报 network `deploy_default` not found | 主栈没起或用了自定义项目名 | 先 `cd deploy && docker compose up -d`；或 `SPRO_NETWORK=<你的网络> docker compose -f ... up -d` |
| Web UI 有作业但 Redis 没 key | 窗口还没结束 / 事件没进 Kafka | 用 60 秒窗口；`docker exec -it deploy-kafka-1 /opt/kafka/bin/kafka-console-consumer.sh --bootstrap-server localhost:9092 --topic rec.events --from-beginning --max-messages 5` |
| `rec:profile` 有 key 但接口回落热门 | 画像里的 itemId 在 `travel_product` 里不存在或不在售 | 造数脚本默认用 1..6 号线路，先确认这些 id 是 `ON_SALE` |
| job-submit 容器启动即退出且日志 `No jar` | jar 没构建 | 先按第 2 节 `mvn package` |
| 作业反复重启 `JedisConnectionException` | redis 主机名/密码不对 | 检查 `--redis.host`；密码用 `FLINK_REDIS_PASSWORD` |

## 7. 已知取舍（答辩会被问）

- **处理时间窗口，不是事件时间**：为了"造完 200 条马上能看到画像"。事件时间要等 watermark 越过窗口末尾，现场演示不可控。埋点里的 `ts` 仍然落 Kafka，后续要改事件时间只需换 `TumblingEventTimeWindows` + 时间戳分配器。
- **不开 checkpoint**：单节点演示，挂了重跑；生产要开并换 `RedisSink` 为两阶段提交/幂等写。
- **ZADD 覆盖而非累加**：同一窗口重放结果一致（幂等）；跨窗口累加靠 Redis 已有分值。
