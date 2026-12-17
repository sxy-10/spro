# 压测脚本用法

统一在 `backend/` 目录下执行。前置：后端 3001 在跑；若要测 C 组，nginx 8088 也要在跑。

> 脚本是纯 `.mjs`，由 Node 直接执行，零第三方依赖，绕开本机 esbuild 被拦的坑。
> 本机 Node 路径：`C:/Users/win11/.workbuddy/binaries/node/versions/22.22.2-2/node.exe`（或用终端里能用的 `node`）。

## 一键跑全套（A 基线 / B 业务 / C 限流）

```bash
node scripts/perf/bench.mjs --all --conn 50 --dur 15
```

## 单跑一组

```bash
node scripts/perf/bench.mjs --url http://127.0.0.1:3001/v1/health --conn 100 --dur 20 --label A-health
```

## 换目标 / 换并发 / 换时长

```bash
# Git Bash
export PERF_HEALTH_URL=http://127.0.0.1:3001/v1/health
export PERF_CONN=50
export PERF_DUR=15

# Windows CMD
set PERF_CONN=50
```

## 产物

`docs/reports/perf/RESULT-<时间戳>.json` 和同名 `.md`。
每组先探活，连不上的组会自动跳过并标注原因，不会中断整场压测。
