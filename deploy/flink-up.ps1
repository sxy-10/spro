# S5 · 一键起 Flink 并验证作业在跑
#
# 用法（在仓库根目录或任意目录）：
#   powershell -ExecutionPolicy Bypass -File deploy/flink-up.ps1
#   powershell -ExecutionPolicy Bypass -File deploy/flink-up.ps1 -WindowSeconds 60 -HotWindowSeconds 60
#
# 做的事（对应任务卡 S5-⑥ 运维命令卡）：
#   1. 检查 flink/target/rec-profile-job.jar 是否存在（没有就提示先跑 scripts/flink-build.ps1）
#   2. docker compose -f deploy/docker-compose.flink.yml up -d（JM + TM + 一次性提交容器）
#   3. 轮询 JobManager REST，直到看到状态为 RUNNING 的作业
#   4. 打印作业 ID + Web UI 地址 + 后续验证命令（心跳 / 热榜 / 画像）
#
# 为什么不用 `docker compose logs -f` 等"job submitted"：
#   提交成功 ≠ 作业 RUNNING（可能立刻因连不上 Kafka 失败）。必须查 /jobs 的 state。

param(
  [int]$WindowSeconds = 60,
  [int]$HotWindowSeconds = 60,
  [int]$HotTopN = 50,
  [int]$Parallelism = 1,
  [int]$TimeoutSeconds = 120,
  [switch]$SkipCompose,
  [string]$LocalClasspathFile,
  [string]$JavaPath = 'java',
  [string]$LocalKafkaBrokers = '127.0.0.1:9092',
  [string]$LocalRedisHost = '127.0.0.1',
  [int]$LocalRedisPort = 6379
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$jar = Join-Path $repoRoot 'flink\target\rec-profile-job.jar'
$composeFile = Join-Path $PSScriptRoot 'docker-compose.flink.yml'

if (-not (Test-Path $jar)) {
  Write-Host "[x] 缺少作业 jar：$jar" -ForegroundColor Red
  Write-Host "    先构建：powershell -ExecutionPolicy Bypass -File scripts/flink-build.ps1" -ForegroundColor Yellow
  exit 1
}

if ($LocalClasspathFile) {
  $classpathFile = (Resolve-Path -LiteralPath $LocalClasspathFile).Path
  $classpath = "$jar;" + (Get-Content -LiteralPath $classpathFile -Raw).Trim()
  $target = Split-Path -Parent $jar
  $pidFile = Join-Path $target 'rec-local.pid'
  if (Test-Path -LiteralPath $pidFile) {
    $previousId = [int](Get-Content -LiteralPath $pidFile -Raw)
    $previousJob = Get-CimInstance Win32_Process -Filter "ProcessId=$previousId" -ErrorAction SilentlyContinue
    if ($previousJob.CommandLine -like '*com.travel.rec.RecProfileJob*') {
      Write-Host "Flink 本地作业已在运行，PID $previousId"
      return
    }
  }

  $startArgs = @(
    '--add-opens=java.base/java.util=ALL-UNNAMED',
    '--add-opens=java.base/java.lang=ALL-UNNAMED',
    '--add-opens=java.base/java.io=ALL-UNNAMED',
    '--add-opens=java.base/java.net=ALL-UNNAMED',
    '--add-opens=java.base/java.nio=ALL-UNNAMED',
    '-cp', ('"' + $classpath + '"'), 'com.travel.rec.RecProfileJob',
    '--kafka.brokers', $LocalKafkaBrokers, '--kafka.group', 'flink-rec-profile-local',
    '--redis.host', $LocalRedisHost, '--redis.port', $LocalRedisPort,
    '--window.seconds', $WindowSeconds, '--hot.window.seconds', $HotWindowSeconds,
    '--hot.top.n', $HotTopN, '--parallelism', $Parallelism
  )
  $logFiles = @{
    RedirectStandardOutput = Join-Path $target 'rec-local.stdout.log'
    RedirectStandardError = Join-Path $target 'rec-local.stderr.log'
  }
  $job = Start-Process -FilePath $JavaPath -WindowStyle Hidden -PassThru -ArgumentList $startArgs @logFiles
  Start-Sleep -Seconds 3
  if ($job.HasExited) {
    throw "Flink 本地作业异常退出，见 $target\rec-local.stderr.log"
  }
  Set-Content -LiteralPath $pidFile -Value $job.Id
  Write-Host "Flink 本地进程已启动，PID $($job.Id)。日志：$target\rec-local.stdout.log"
  Write-Host '发送一条已登录游客的线路行为，等待窗口结束后检查 /v1/rec/health。'
  return
}

if (-not $SkipCompose) {
  Write-Host "[1/3] 启动 Flink 单节点（窗口 ${WindowSeconds}s，热榜 ${HotWindowSeconds}s）..." -ForegroundColor Cyan
  $env:FLINK_WINDOW_SECONDS = "$WindowSeconds"
  $env:FLINK_HOT_WINDOW_SECONDS = "$HotWindowSeconds"
  $env:FLINK_HOT_TOP_N = "$HotTopN"
  $env:FLINK_PARALLELISM = "$Parallelism"
  docker compose -f $composeFile up -d
  if ($LASTEXITCODE -ne 0) { Write-Host "[x] docker compose 启动失败" -ForegroundColor Red; exit 1 }
}

Write-Host "[2/3] 等待作业 RUNNING（最多 ${TimeoutSeconds}s）..." -ForegroundColor Cyan
$deadline = (Get-Date).AddSeconds($TimeoutSeconds)
$jobId = $null
while ((Get-Date) -lt $deadline) {
  try {
    $jobs = Invoke-RestMethod -Uri 'http://127.0.0.1:8081/jobs/overview' -TimeoutSec 5
    $running = $jobs.jobs | Where-Object { $_.state -eq 'RUNNING' } | Select-Object -First 1
    if ($running) { $jobId = $running.jid; break }
  } catch {
    # JobManager 还没起来，继续等
  }
  Start-Sleep -Seconds 3
}

if (-not $jobId) {
  Write-Host "[x] ${TimeoutSeconds}s 内没看到 RUNNING 作业，排查：" -ForegroundColor Red
  Write-Host "    docker compose -f deploy/docker-compose.flink.yml logs --tail 80 job-submit"
  Write-Host "    docker compose -f deploy/docker-compose.flink.yml logs --tail 80 taskmanager"
  exit 1
}

Write-Host "[3/3] 作业 RUNNING：$jobId" -ForegroundColor Green
Write-Host "    Web UI : http://127.0.0.1:8081/#/job/$jobId/overview"
Write-Host ""
Write-Host "下一步验证（心跳 / 热榜 / 画像）：" -ForegroundColor Cyan
Write-Host '  curl.exe http://127.0.0.1:3001/v1/rec/health'
Write-Host '  redis-cli ZREVRANGE rec:hot 0 9 WITHSCORES'
Write-Host '  node scripts/gen-events.ts --user=2 --count=200'
Write-Host ''
Write-Host '模拟 TaskManager 崩溃（验证自动恢复）：' -ForegroundColor Cyan
Write-Host '  docker compose -f deploy/docker-compose.flink.yml restart taskmanager'
