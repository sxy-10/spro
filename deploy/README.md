# 一键部署与自愈（S6 任务 3）

## 1. 拓扑与端口

```text
浏览器 / 移动端
   │
   ▼
Java BFF（Backend For Frontend，面向前端的后端层） :8080
   │  NODE_BASE_URL=http://127.0.0.1:3001
   ▼
Node API :3001 ── MySQL :3306
             ├─ Redis :6379
             ├─ Kafka :9092
             └─ Elasticsearch :9200
```

前端开发服务不归本脚本管理：

- 游客端 Vite：5173
- 管理端 Vite：5174

## 2. 一键命令

先在仓库根目录确认 `backend/.env` 存在（该文件含真实密码，禁止入库）。

### Windows PowerShell

```powershell
Set-ExecutionPolicy -Scope Process Bypass -Force
.\deploy\up.ps1
```

常用参数：

| 参数 | 含义 |
|---|---|
| `-NoInfra` | 跳过 Docker Compose，连接已有 MySQL/Redis/Kafka/ES |
| `-NoBuild` | 跳过 npm build 与 Maven package，复用已有 `dist/` 和 jar |
| `-Once` | 只启动一次后退出，进程继续运行，日志留在 `deploy/.runtime/` |
| `-SkipSeed` | 跳过 `seedDemo.ts` |
| `-HealthTimeoutSeconds 120` | 健康等待上限 |
| `-RestartDelaySeconds 5` | 守护循环检查间隔 |

本机验证命令：

```powershell
.\deploy\up.ps1 -NoInfra -NoBuild -Once -SkipSeed
```

### Git Bash / Linux

```bash
bash deploy/up.sh
bash deploy/up.sh --no-infra --no-build --once --skip-seed
```

Git Bash 下 Java 需要 Windows 风格 jar 路径；脚本已用 `cygpath -w` 转换，不要删除该逻辑。

## 3. 脚本实际执行顺序

1. 读取 `backend/.env` 到进程环境变量。
2. 默认执行 `docker compose --env-file backend/.env -f deploy/docker-compose.yml up -d`，并等待 mysql/redis/kafka/elasticsearch 全部 `healthy`。
3. 执行数据库迁移：`cd backend && npx tsx scripts/migrate.ts`。
4. 默认执行演示种子：`cd backend && npx tsx scripts/seedDemo.ts`。
5. 默认构建 backend、agency-web，并用 Maven 打 jar（带 `-Dskip.frontend=true`，避免重复 npm install + vite build）。
6. 启动 Node `dist/server.js` 与 Java `admin-web-0.1.0-SNAPSHOT.jar`。
7. 健康检查：Node `/v1/health`、Java `/`。
8. 默认进入守护循环：Node/Java 退出自动重启；Docker 服务 unhealthy 自动 restart。

迁移和种子必须用 `npx tsx scripts/*.ts`，不是 `dist/scripts/*.js`。

## 4. 健康检查

```bash
curl -i http://127.0.0.1:3001/v1/health
curl -i http://127.0.0.1:8080/
docker compose --env-file backend/.env -f deploy/docker-compose.yml ps
```

成功标准：前两条均返回 `200 OK`；`ps` 中四个中间件均为 `healthy`。

> 注意：`/actuator/health` 被鉴权保护，不能用它做匿名健康检查。

## 5. 日志与运行时文件

- `deploy/.runtime/node.out.log` / `node.err.log`
- `deploy/.runtime/java.out.log` / `java.err.log`
- `deploy/.runtime/` 已加入 `.gitignore`，不会入库。

## 6. 自愈验证步骤

1. 正常启动后记录 Node PID（脚本启动时会打印）。
2. 杀掉 Node：
   ```bash
   kill <node-pid>
   curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3001/v1/health
   ```
3. 观察守护循环打印 `[heal] Node 已退出，重启`，再次 curl 应回到 200。
4. 停止 ES：
   ```bash
   docker compose --env-file backend/.env -f deploy/docker-compose.yml stop elasticsearch
   ```
5. 搜索接口应降级，其余业务仍可用；守护循环应对 unhealthy 服务执行 restart。

## 7. 回滚

```bash
docker compose --env-file backend/.env -f deploy/docker-compose.yml down -v
rm -rf java-web/target
```

这会删除中间件数据卷，仅用于本地重建，生产环境必须先备份。

## 8. 本机实测状态（2026-12-14）

| 项目 | 结果 |
|---|---|
| 数据库迁移 | 通过，`travel_agent_db` 共 68 张表，账本 SKIPPED=2 / APPLIED=24，重复执行全部跳过 |
| Node 启动与健康 | 通过，`http://127.0.0.1:3001/v1/health` 返回 200 |
| Java 启动与健康 | 未通过：`http://127.0.0.1:8080/` 120 秒内未就绪；启动日志读取受本机安全策略拦截，因此不把该项报成通过 |
| Docker Compose | 阻塞：本机 Docker 引擎不可用（`npipe:////./pipe/dockerDesktopLinuxEngine` 不存在），未验证四个中间件全 healthy |
| 守护自愈 | 未实测：只有在 Node/Java 均健康且 Docker 可用后才能做 kill/restart 验证 |

本文件只记录已发生的事实；未执行项不得写成“已通过”。


## Docker 彩排入口

Windows 上从仓库根目录运行两份 Compose 文件。默认 C 端是 `http://127.0.0.1:8080/`，B 端是 `http://127.0.0.1:8081/login`。首次使用空 MySQL 数据卷时，初始化脚本会为首页三条带封面的线路准备演示库存。MySQL 和 Redis 的宿主端口可分别用 `MYSQL_HOST_PORT` 和 `REDIS_HOST_PORT` 覆盖。

如果演示需要高德地图，把 Web 地图配置放在本机 `frontend/.env.local`，并用下面的命令构建网关。配置文件通过 BuildKit 挂载，地图 SDK 所需的 `VITE_` 值会随浏览器脚本交付。

```powershell
docker build --no-cache --secret id=frontend-vite-env,src=frontend/.env.local --build-arg VITE_ADMIN_WEB_URL=http://127.0.0.1:8081 -f deploy/nginx/Dockerfile -t spro-gateway:latest .
```

地图版网关构建完成后，用 `docker compose ... up --no-build` 复用该镜像。首次启动前先构建 Node 和 Java 镜像。
