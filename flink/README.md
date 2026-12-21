# flink/ —— 实时推荐作业（S5 · 实时推荐闭环）

埋点进 Kafka 后，由这个作业算"用户喜欢什么"和"全站最近在火什么"，结果写回 Redis：

```
POST /v1/events → Kafka(rec.events) ─┬─ keyBy(userId) 窗口累计权重 → ZSET rec:profile:v2:{userId}（TTL 7 天）
                                     │                              → GET /v1/rec/home → 端上「为你推荐」
                                     └─ windowAll(60s) Top50      → ZSET rec:hot（TTL 1 小时）
                                                                  → GET /v1/rec/home 热门兜底 + 排名徽标
                                     同一 sink 写心跳 rec:job:last_window / rec:job:events
                                                                  → GET /v1/rec/health（作业存活探测）
```

## 1. 目录

| 文件 | 作用 |
|---|---|
| `pom.xml` | Flink 1.20 + kafka connector 3.3.0-1.20 + Jedis；JUnit 5 只用于 `src/test` |
| `src/main/java/com/travel/rec/RecProfileJob.java` | 作业本体：画像分支 + 热门榜分支 + 心跳 + 纯函数（权重/累加/TopN） |
| `src/test/java/com/travel/rec/RecProfileJobTest.java` | 单测：权重表、dwell 上下限、窗口累加、TopN 截断、埋点解析 |
| `target/rec-profile-job.jar` | 构建产物，被 `deploy/docker-compose.flink.yml` 挂载 |

## 2. 构建与单测

一键（推荐，构建前先跑单测，红测不打包）：

```powershell
powershell -ExecutionPolicy Bypass -File scripts/flink-build.ps1
```

```bash
bash scripts/flink-build.sh
```

只跑单测（不需要 Flink 集群 / Kafka / Redis，CI 可跑）：

```powershell
mvn -B -f flink/pom.xml test
```

期望：`Tests run: 9, Failures: 0, Errors: 0, Skipped: 0`。

手工打包：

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
| `--window.seconds` | `600` | 画像窗口长度；演示用 60（任务卡 S5-① 要求可配） |
| `--hot.window.seconds` | `60` | 热门榜窗口，固定 1 分钟；与画像窗口解耦，画像 10 分钟时热榜仍每分钟刷新 |
| `--hot.top.n` | `50` | 热门榜取前 N 条写 `rec:hot` |
| `--parallelism` | `1` | 极限档单节点，别调大（TM 只有 2 slot） |

Redis 密码走 `FLINK_REDIS_PASSWORD`：compose 的 shell 只在非空时拼 `--redis.password`，
避免空值把下一个参数吞掉。

## 5. 验证（三分钟）

```bash
# 1) 造 200 条行为（在仓库根目录；默认 user 7、route 1..6）
node scripts/gen-events.ts --count 200 --user 7

# 2) 等一个窗口（60 秒）后看画像 + 热榜 + 心跳
docker exec -it deploy-redis-1 redis-cli ZREVRANGE rec:profile:v2:7 0 -1 WITHSCORES
docker exec -it deploy-redis-1 redis-cli ZREVRANGE rec:hot 0 9 WITHSCORES
docker exec -it deploy-redis-1 redis-cli MGET rec:job:last_window rec:job:events

# 3) 取推荐（source=profile，热门项带 rank）
curl -s "http://127.0.0.1:3001/v1/rec/home" -H "Authorization: Bearer <你的 access token>"

# 4) 作业心跳（ok=true / stale=false / last_window_at 距现在 < 2 个窗口）
curl -s "http://127.0.0.1:3001/v1/rec/health"

# 5) 看作业日志（每条窗口输出一行 [rec] user=... / [rec] hot items=...）
docker logs --tail 50 spro-flink-taskmanager
```

期望：`rec:profile:v2:7` 是 ZSET，member 是 `travel_product.id`，score 是加权累计；
`rec:hot` 有 1~50 个 member 且 `TTL` ≤ 3600；`/v1/rec/home` 返回 `source=profile`，热门项 `rank` 从 1 开始。

故障演练（任务卡 S5-⑥）：

```bash
docker compose -f deploy/docker-compose.flink.yml restart taskmanager
# 作业会从最近 checkpoint/消费位点自动重启（未开 checkpoint 时从 Kafka 位点续读），/v1/rec/health 在重启窗口内 stale=true
```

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
- **热门榜也是覆盖写**：`rec:hot` 每个 60 秒窗口用本窗口 Top50 覆盖，不用 ZINCRBY —— 否则重放会翻倍、热度只涨不落（1 小时 TTL 只兜住"整个 key 过期"，兜不住"某商品热度衰减"）。
- **Hot 与画像共用同一条事件流**：两次 flatMap 解析同一条 JSON（CPU 略高），换来画像窗口 10 分钟时热榜仍能每分钟更新；若要省 CPU 可以改成一次解析后侧输出（side output），代价是算子拓扑更复杂。

## 8. 没有 Docker / 没有 Flink 集群时怎么跑（2026-12-13 实测路径）

本机验证用的就是这条路，全程手工，不依赖 compose：

如果 Kafka 在 Docker 中、Node API 连接宿主机的 Redis，可以在宿主机启动 Flink 本地作业。先打包作业，并用 Maven 的 `dependency:build-classpath` 导出本机依赖路径文件，再从仓库根目录运行：

```powershell
.\deploy\flink-up.ps1 -LocalClasspathFile <依赖路径文件> -JavaPath <java.exe路径> -WindowSeconds 60
```

本地模式默认连接 `127.0.0.1:9092` 和 `127.0.0.1:6379`。需要时可用 `-LocalKafkaBrokers`、`-LocalRedisHost`、`-LocalRedisPort` 指定与 Node 相同的 Kafka 和 Redis。运行日志在 `flink/target/rec-local.stdout.log`。

```powershell
# 1) 依赖：OpenJDK 17 + Maven 3.9 + Kafka 3.7.2(KRaft) + Redis 5.0.14 + MySQL 8.0.28
#    本机放在 D:\s5-env\{jdk,maven,kafka,redis,mysql}

# 2) 打包（fat jar 已自动带 flink-connector-base）
mvn -B -s <settings.xml> -f flink/pom.xml package   # → target/rec-profile-job.jar (21MB)

# 3) 起 Kafka / Redis，建 topic
kafka-topics.bat --bootstrap-server 127.0.0.1:9092 --create --topic rec.events --partitions 1 --replication-factor 1

# 4) 直接跑作业（local mini cluster，无需 flink 发行版）
java --add-opens=java.base/java.util=ALL-UNNAMED ... `
     -cp "flink\target\rec-profile-job.jar;<mvn dependency:build-classpath 的输出>" `
     com.travel.rec.RecProfileJob `
     --kafka.brokers 127.0.0.1:9092 --redis.host 127.0.0.1 `
     --window.seconds 30 --hot.window.seconds 20

# 5) 一条命令验收（投埋点 + 断言 + 落证据）
cd backend
$env:RATE_LIMIT_DISABLED="1"; $env:DB_PORT="3307"
npx tsx --tsconfig tsconfig.scripts.json scripts/verify/rec-e2e.ts --events 200 --wait 240
```

两个必须知道的点：

1. **`flink-connector-base` 必须显式声明**。connector-kafka 把它的 scope 写成 provided，Maven 不传递，
   漏了就 `NoClassDefFoundError: ... RecordEmitter`；更坑的是 `slf4j` 无 binding 时异常不打印，
   看起来"作业起来了"其实进程已退出。跑的时候建议把 `slf4j-simple` 也加进 classpath。
2. **Java 17 要加 `--add-opens`**，否则 Flink 反射访问 `java.base` 内部类会抛
   `InaccessibleObjectException`。本机脚本 `D:\s5-env\run-job.bat` 里是一份可用清单。

## 9. 起真集群 + 开 checkpoint（2026-12-13 实测）

mini cluster 没有 UI、没有 checkpoint。要集群级证据（8081 UI、checkpoint 计数、崩溃恢复），
本机做法是把 Ubuntu 22.04 的 rootfs 导入 WSL（`wsl --import` 不需要管理员权限），
在 Linux 里跑 Flink 发行版；Windows 原生跑不了 TaskManager——working dir 名是
`tm_<host>:<port>-<rand>`，冒号在 NTFS 上非法，启动即 `Could not create the working directory`。

```bash
# 集群（Linux 里）
/opt/flink/bin/start-cluster.sh          # 或直接起 StandaloneSessionClusterEntrypoint + TaskManagerRunner
/opt/flink/bin/flink run -d -m 127.0.0.1:8081 -c com.travel.rec.RecProfileJob rec-profile-job.jar \
  --kafka.brokers <kafka-ip>:9092 --redis.host 127.0.0.1 \
  --window.seconds 30 --hot.window.seconds 20 \
  --checkpoint.dir file:///opt/data/flink-ckp --checkpoint.interval.ms 5000 --restart.attempts 3
```

三个参数不传 = 保持原行为（不开 checkpoint、不设重启策略），单测与 mini cluster 跑法不受影响。

- `--checkpoint.dir`：开启 checkpoint 并指定存储
- `--checkpoint.interval.ms`：触发间隔，默认 5000
- `--restart.attempts`：`fixedDelayRestart(n, 3s)`，默认 3

崩溃演练：`pkill -9 TaskManagerRunner` → 作业 `RESTARTING` → 拉起 TM → 从 checkpoint 恢复到 `RUNNING`。
2026-12-13 实测 12 秒恢复，checkpoint `Restored` 计数 +1。

**注意**：Redis sink 不是两阶段提交，恢复语义是 at-least-once；本作业用 `ZADD` 覆盖整窗结果，
同一窗口重放幂等，跨窗口重放会让分数偏高（1h TTL 兜底）。

