# Security scan summary (2026-12-15 07:20 — 高危修复后复扫)

- Generated: 2026-12-15 07:20 +08:00
- Target: `http://127.0.0.1:8080/`（Java BFF 已用新 `INTERNAL_API_SECRET` 重启，07:17 启动）
- 目的：验证 2026-12-14 20:00 首扫发现的 **2 项高危**（`start-web.bat` 硬编码密钥、agency-web `react-router` high）修复后的状态
- 首扫报告：`docs/reports/security/20261214-200007/`

## 修复前后对比

| 项目 | 2026-12-14 20:00 首扫 | 2026-12-15 07:20 复扫 | 结论 |
|---|---|---|---|
| gitleaks 真实硬编码密钥 `start-web.bat:16` | **命中**（`INTERNAL_API_SECRET=285bdc01…` 明文，commit 2e0967a） | **不再命中**（该行已删除，改为运行时从 `backend/.env` 读取；密钥已轮换成新的随机 64 hex） | ✅ 已修 |
| gitleaks 误报 `frontend/src/lib/itineraries.ts:5` | 命中（`guestKey='travel_saved_guest_itineraries_v1'`） | 仍命中（复扫输出 + 手册引用它） | 误报，非密钥 |
| agency-web npm 依赖 | **1 high + 2 moderate**（`react-router` high，fix `react-router-dom@7.18.7`） | **0 vulnerabilities**（`npm audit --omit=dev` → `{}`） | ✅ 已修（升级到 `react-router-dom ^7.18.7`） |
| backend npm 依赖 | 5 moderate（本次未动） | 同前 | 未处理（dev 依赖） |
| Maven Dependency-Check | BLOCKED（`-SkipMaven`） | 未重跑（同前） | BLOCKED |
| SAST (semgrep) | 31 条（脚本/测试场景） | 本次未重跑（源码除 `start-web.bat`、`package.json` 外未改业务逻辑） | 沿用首扫 |
| DAST (ZAP) | BLOCKED（镜像拉取 EOF） | 本次未重跑（同前） | BLOCKED |

## 内部接口链路验证（密钥修复的直接证据）

修复前（`deploy/.runtime/java.out.log` 07:15:00 仍报）：
```
ERROR ... TimerJob : 定时任务 失败 task=dashboard-preagg 耗时=0ms 原因=内部接口密钥未配置（app.internal.secret / INTERNAL_API_SECRET，需 ≥32 字符）
```

修复后（Java PID 36180，07:17 启动，`deploy/.runtime/java.out.log` 07:20:00）：
```
INFO ... TimerJob : 定时任务 成功 task=expire-orders  耗时=51ms 结果={"task":"expire-orders","processed":0}
INFO ... TimerJob : 定时任务 成功 task=refresh-stock  耗时=49ms 结果={"task":"refresh-stock","checked":5,"warmed":0}
INFO ... TimerJob : 定时任务 成功 task=dashboard-preagg 耗时=59ms 结果={"task":"dashboard-preagg","today_orders":0,"pending_confirms":7,...}
```

手工按 `internalRouter.ts` 的签名格式（`HMAC-SHA256(secret, [METHOD, path, timestamp, nonce, sha256(JSON.stringify(body))].join('\n'))`）请求 `GET http://127.0.0.1:3001/internal/dashboard/preagg`：
```
HTTP 200  {"code":0,"message":"ok","data":{"today_orders":0,"pending_confirms":7,"today_revenue":"0.00","active_routes":7,"active_users":11,...,"history":[...]}}
```
（修复前同一请求：`404 {"code":20016,"message":"预聚合结果尚未生成…"}` 或 `401 20012 内部请求认证失败`）

## 说明

- **根因之一**：`deploy/up.sh` 用 `set -a; source backend/.env` 导出环境给子进程；`backend/.env` 之前没有 `INTERNAL_API_SECRET`，导致 Java 拿到的值为空。已在 `backend/.env` 追加 `INTERNAL_API_SECRET=<随机 32 字节 hex>` 与 `INTERNAL_ALLOWED_IPS=127.0.0.1,::1`（`.env` 在 `.gitignore` 内，不入库）。
- **旧的 up.sh 守护循环（昨晚 19:56 启动）一直用旧环境重启 Node/Java**，本轮先 kill 掉该守护进程（PID 28496 及其子进程），再用新 env 以后台任务重新起 `bash deploy/up.sh --no-infra --no-build --skip-seed`（新 Node pid 27152、新 Java pid 36180）。
- **gitleaks 复扫说明**：`gitleaks detect --no-git --config gitleaks-rescan.toml`，排除了 `node_modules/ dist/ target/ .artifacts/ .runtime/ test-results/ playwright-report/ .workbuddy/ docs/reports/security/ backend/.env`（这些是生成物/本机运行时/本地 secret 文件，不入库）。排除后剩 2 条均为 `guestKey` 误报。
- **遗留**：旧密钥仍在 git 历史 commit `2e0967a` 可见，但已因轮换失效；彻底清历史需 `git filter-repo` + force push（影响协作者，未做）。
- **react-router 升级验证**：`npx tsc --noEmit` 0 error；`npm audit --omit=dev` 0 vulns；`react-dom/server`+`MemoryRouter` 渲染冒烟通过。**12-15 08:09 用户终端补跑全绿**：`npm run build` → `✓ built in 5.56s`（3654 modules）；`npm run test` → 15 passed（3 files）；`E2E_MODE=mock E2E_WEB_BASE_URL=http://localhost:5174 npx playwright test` → 16 passed。**09:10 terser 压缩版复跑**：`npm run build` → `✓ built in 10.96s`，`index-ksvXAqpx.js` 2,033.76 kB（gzip 631.10 kB）、CSS 24.92 kB。
- **build 修复**：`vite.config.ts` 的 `build` 改 `target: 'esnext'` + `minify: 'terser'` —— 本机 esbuild.exe 在清理 >1MB chunk 的临时文件时报 `remove …esbuild-<hash>: Access is denied`，该组合使 `vite:esbuild-transpile` 直接跳过 esbuild；压缩改用纯 JS 的 terser（5.51.4），产物 2.0MB（gzip 631 kB），比未压缩版 4.6MB 降 56%。
- **E2E 坑**：本机 dev server 只监听 `[::1]:5174`，E2E 默认 `baseURL=http://127.0.0.1:5174` 连不上 → 需加 `E2E_WEB_BASE_URL=http://localhost:5174`。
