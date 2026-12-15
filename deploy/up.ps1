[CmdletBinding()]
param(
  [switch]$NoBuild,
  [switch]$NoInfra,
  [switch]$Once,
  [switch]$SkipSeed,
  [int]$HealthTimeoutSeconds = 120,
  [int]$RestartDelaySeconds = 5
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$Runtime = Join-Path $PSScriptRoot '.runtime'
$EnvFile = Join-Path $Root 'backend\.env'
$ComposeFile = Join-Path $PSScriptRoot 'docker-compose.yml'
$NodeHealth = 'http://127.0.0.1:3001/v1/health'
$JavaHealth = 'http://127.0.0.1:8080/'
$script:Started = New-Object System.Collections.ArrayList
$script:NodeProcess = $null
$script:JavaProcess = $null
$script:KeepStarted = $false

function Import-EnvFile([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) { throw "缺少环境文件：$Path" }
  foreach ($raw in Get-Content -LiteralPath $Path) {
    $line = $raw.Trim()
    if (-not $line -or $line.StartsWith('#')) { continue }
    $idx = $line.IndexOf('=')
    if ($idx -le 0) { continue }
    $key = $line.Substring(0, $idx).Trim()
    $value = $line.Substring($idx + 1).Trim()
    if (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'"))) {
      if ($value.Length -ge 2) { $value = $value.Substring(1, $value.Length - 2) }
    }
    Set-Item -Path "Env:$key" -Value $value
  }
}

function Invoke-Native([string]$Exe, [string[]]$Arguments, [string]$WorkDir) {
  Push-Location $WorkDir
  try {
    & $Exe @Arguments
    $code = $LASTEXITCODE
  } finally {
    Pop-Location
  }
  if ($code -ne 0) { throw "命令失败（exit $code）：$Exe $($Arguments -join ' ')" }
}

function Test-Url([string]$Url) {
  # 只要端口能连上并返回任意 HTTP 状态码就算就绪：Java BFF 根路径未登录会回 404，
  # 只认 200 会把 404 判失败导致永远「未就绪」。
  try {
    $response = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 2
    return ($null -ne $response -and $response.StatusCode -gt 0)
  } catch {
    # PowerShell 5.1 下 4xx/5xx 会抛 WebException，但 Response 是有的 → 说明服务已响应
    if ($_.Exception.Response) { return $true }
    return $false
  }
}

function Wait-Url([string]$Url, [string]$Label, [int]$TimeoutSeconds = $HealthTimeoutSeconds) {
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  while ((Get-Date) -lt $deadline) {
    if (Test-Url $Url) { Write-Host "[ready] $Label $Url"; return }
    Start-Sleep -Seconds 2
  }
  throw "$Label 在 ${TimeoutSeconds}s 内未就绪：$Url"
}

function Start-App([string]$Name, [string]$WorkDir, [string]$Exe, [string[]]$Arguments) {
  $out = Join-Path $Runtime "$Name.out.log"
  $err = Join-Path $Runtime "$Name.err.log"
  $process = Start-Process -FilePath $Exe -ArgumentList $Arguments -WorkingDirectory $WorkDir -WindowStyle Hidden -PassThru -RedirectStandardOutput $out -RedirectStandardError $err
  [void]$script:Started.Add($process)
  Write-Host "[start] $Name pid=$($process.Id) log=$out"
  return $process
}

function Stop-Started {
  # -Once 模式只启动一次：脚本退出时不能把刚启动的 Node/Java 一起停掉。
  if ($script:KeepStarted) { return }
  foreach ($process in $script:Started) {
    try {
      if ($process -and -not $process.HasExited) { Stop-Process -Id $process.Id -Force }
    } catch { }
  }
}

function Wait-ComposeHealth {
  $services = @('mysql', 'redis', 'kafka', 'elasticsearch')
  $deadline = (Get-Date).AddSeconds($HealthTimeoutSeconds)
  while ((Get-Date) -lt $deadline) {
    $allHealthy = $true
    foreach ($service in $services) {
      $id = (& docker compose --env-file $EnvFile -f $ComposeFile ps -q $service | Select-Object -First 1)
      if (-not $id) { $allHealthy = $false; break }
      $status = (& docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' $id).Trim()
      if ($status -ne 'healthy') { $allHealthy = $false; break }
    }
    if ($allHealthy) { Write-Host '[ready] mysql/redis/kafka/elasticsearch 全部 healthy'; return }
    Start-Sleep -Seconds 3
  }
  throw "中间件在 ${HealthTimeoutSeconds}s 内未全部 healthy；查看：docker compose --env-file backend/.env -f deploy/docker-compose.yml ps"
}

function Heal-Compose {
  foreach ($service in @('mysql', 'redis', 'kafka', 'elasticsearch')) {
    $id = (& docker compose --env-file $EnvFile -f $ComposeFile ps -q $service | Select-Object -First 1)
    if (-not $id) {
      Write-Host "[heal] $service 不存在，重新 up -d"
      & docker compose --env-file $EnvFile -f $ComposeFile up -d $service
      continue
    }
    $status = (& docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' $id).Trim()
    if ($status -ne 'healthy') {
      Write-Host "[heal] $service status=$status，执行 restart"
      & docker compose --env-file $EnvFile -f $ComposeFile restart $service
    }
  }
}

function Ensure-Node {
  if (Test-Url $NodeHealth) { Write-Host '[reuse] Node 已在运行'; return $null }
  $nodeExe = (Get-Command node.exe -ErrorAction Stop).Source
  $process = Start-App 'node' (Join-Path $Root 'backend') $nodeExe @('dist/server.js')
  Wait-Url $NodeHealth 'Node'
  return $process
}

function Ensure-Java([string]$Jar) {
  if (Test-Url $JavaHealth) { Write-Host '[reuse] Java 已在运行'; return $null }
  $javaExe = (Get-Command java.exe -ErrorAction Stop).Source
  # 环境变量 SERVER__PORT 会被 Spring Boot relaxed binding 当成 server.port（双下划线也是分隔符），
  # 某些宿主进程会注入它导致 Java 绑到随机端口而不是 application.yml 的 8080；显式清掉。
  if (Test-Path Env:SERVER__PORT) { Remove-Item Env:SERVER__PORT }
  $process = Start-App 'java' (Join-Path $Root 'java-web') $javaExe @("-jar `"$Jar`"")
  Wait-Url $JavaHealth 'Java BFF'
  return $process
}

New-Item -ItemType Directory -Force -Path $Runtime | Out-Null
Import-EnvFile $EnvFile
$env:NODE_BASE_URL = 'http://127.0.0.1:3001'

try {
  if (-not $NoInfra) {
    Write-Host '[1/7] 启动中间件'
    & docker version | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Docker 引擎不可用；修复 Docker 后重跑，或显式使用 -NoInfra 连接已有中间件' }
    & docker compose --env-file $EnvFile -f $ComposeFile up -d
    if ($LASTEXITCODE -ne 0) { throw 'docker compose up -d 失败' }
    Wait-ComposeHealth
  } else {
    Write-Host '[1/7] -NoInfra：跳过 Docker，使用现有 MySQL/Redis/Kafka/ES'
  }

  Write-Host '[2/7] 数据库迁移'
  Invoke-Native 'npx.cmd' @('tsx', 'scripts/migrate.ts') (Join-Path $Root 'backend')

  if (-not $SkipSeed) {
    Write-Host '[3/7] 演示种子（幂等）'
    Invoke-Native 'npx.cmd' @('tsx', 'scripts/seedDemo.ts') (Join-Path $Root 'backend')
  } else {
    Write-Host '[3/7] -SkipSeed：跳过演示种子'
  }

  if (-not $NoBuild) {
    Write-Host '[4/7] 构建后端与管理端前端'
    Invoke-Native 'npm.cmd' @('run', 'build') (Join-Path $Root 'backend')
    Invoke-Native 'npm.cmd' @('ci', '--no-audit', '--no-fund') (Join-Path $Root 'java-web\agency-web')
    Invoke-Native 'npm.cmd' @('run', 'build') (Join-Path $Root 'java-web\agency-web')
    Write-Host '[5/7] 打包 Java BFF（前端已单独构建）'
    Invoke-Native (Join-Path $Root 'java-web\mvnw.cmd') @('-q', 'package', '-DskipTests', '-Dskip.frontend=true') (Join-Path $Root 'java-web')
  } else {
    Write-Host '[4/7] -NoBuild：跳过构建'
    Write-Host '[5/7] -NoBuild：复用已有 jar'
  }

  $jar = Get-ChildItem (Join-Path $Root 'java-web\target\admin-web-*.jar') | Where-Object { $_.Name -notlike '*.original' } | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if (-not $jar) { throw '缺少 java-web/target/admin-web-*.jar；请先构建或去掉 -NoBuild' }

  Write-Host '[6/7] 启动 Node 与 Java'
  $script:NodeProcess = Ensure-Node
  $script:JavaProcess = Ensure-Java $jar.FullName
  Wait-Url $NodeHealth 'Node'
  Wait-Url $JavaHealth 'Java BFF'

  Write-Host '[7/7] 健康检查通过'
  Write-Host "Node: $NodeHealth"
  Write-Host "Java: $JavaHealth"
  if ($Once) {
    Write-Host '[once] 只启动一次并退出；进程继续运行，日志在 deploy/.runtime/'
    $script:KeepStarted = $true
    exit 0
  }

  Write-Host '[monitor] 每 5 秒检查；Node/Java 退出自动重启，Docker 服务 unhealthy 自动 restart。Ctrl+C 结束守护并停止本脚本启动的进程。'
  try {
    while ($true) {
      if ($null -eq $script:NodeProcess -or $script:NodeProcess.HasExited) {
        Write-Host '[heal] Node 已退出，重启'
        $script:NodeProcess = Ensure-Node
      }
      if ($null -eq $script:JavaProcess -or $script:JavaProcess.HasExited) {
        Write-Host '[heal] Java 已退出，重启'
        $script:JavaProcess = Ensure-Java $jar.FullName
      }
      if (-not $NoInfra) { Heal-Compose }
      Start-Sleep -Seconds $RestartDelaySeconds
    }
  } finally {
    Stop-Started
  }
} catch {
  Stop-Started
  throw
}
