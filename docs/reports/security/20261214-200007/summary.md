# Security scan summary (2026-12-14 20:00 run, 补跑后)

- Generated: 2026-12-14 20:10 +08:00
- Target: http://127.0.0.1:8080/
- Output: docs/reports/security/20261214-200007

## 各类型状态

| 类别 | 状态 | 结果 |
|---|---|---|
| npm 依赖扫描 | 已执行 | backend 5 moderate；frontend 0；agency-web 1 high + 2 moderate（同前次） |
| Maven 依赖扫描 | BLOCKED | 调用方指定 `-SkipMaven`，OWASP Dependency-Check 未跑 |
| SAST (semgrep) | 已执行 | 31 条（ERROR 18 / WARNING 13），0 errors；详见 `sast.json` |
| DAST (ZAP) | BLOCKED | `zaproxy/zap-stable` 拉取 3 次均失败（镜像站拉 625MB 层 EOF / short read），本机无 zap 镜像、无 zap.sh；真实扫描还需登录态 |
| 密钥扫描 (gitleaks) | 已执行 | **2 条命中**：1 条误报 + 1 条真实硬编码密钥 |

## gitleaks 命中（真实风险）

1. ~~`start-web.bat:16` — `set "INTERNAL_API_SECRET=<REDACTED-OLD-SECRET>"`~~ **【2026-12-15 已修复】**：该行已从 `start-web.bat` 删除，改为运行时从 `backend/.env` 读取 `INTERNAL_API_SECRET`（该文件在 .gitignore 内，不入库）；密钥已轮换为新随机 64 位 hex（写在 `backend/.env`，明文见 20261215 复扫记录）。旧值在 git 历史 commit 2e0967a 里仍可见但已作废。详见 `docs/reports/security/20261215-072000/summary.md`。
2. `frontend/src/lib/itineraries.ts:5` — `guestKey = 'travel_saved_guest_itineraries_v1'`：localStorage 键名，**误报**。

## SAST 主要命中（均为脚本/测试场景，需人工复核）

- `react-insecure-request` 8 条：scripts 里对本地 http 的请求（开发/压测脚本）
- `node-mysql-sqli` 7 条：scripts/migrations 里拼接 SQL（运维脚本，非用户输入）
- `detect-insecure-websocket` 7 条：本地 ws:// 调试/压测脚本
- `hardcoded-jwt-secret` 3 条 / `hardcoded-hmac-key` 1 条：全部在 *.test.ts 测试常量
- `detected-bcrypt-hash` 2 条：`security.ts:32` 的 `DUMMY_FALLBACK_HASH` 是故意假哈希（防用户名枚举耗时均衡）；另一条在压测脚本
- `spawn-shell-true` / `unknown-value-with-script-tag` / `detect-non-literal-regexp` 各 1 条

> BLOCKED 表示工具/运行时缺失，不代表"无漏洞"。
