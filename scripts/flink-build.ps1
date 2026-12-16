# S5 · 构建 Flink 作业 jar（含单测）
#
# 用法（在任意目录）：
#   powershell -ExecutionPolicy Bypass -File scripts/flink-build.ps1
#   powershell -ExecutionPolicy Bypass -File scripts/flink-build.ps1 -SkipTests
#   powershell -ExecutionPolicy Bypass -File scripts/flink-build.ps1 -MvnPath "C:\tools\apache-maven-3.9.9\bin\mvn.cmd"
#
# 为什么单独一个脚本：
#   flink/pom.xml 的依赖是 provided（Flink 集群自带），`mvn package` 不会打胖包，
#   产物固定是 flink/target/rec-profile-job.jar —— deploy/docker-compose.flink.yml 挂载的就是这个路径。
#   手工敲错 -f 参数会构建到别的目录，compose 挂载不到，作业起不来但报错很不直观。
#
# Windows 上 mvn 是 mvn.cmd：直接用 `mvn` 在部分 PowerShell 策略下会被拒绝执行，
# 所以这里显式解析 .cmd 并用 & 调用。

param(
  [string]$MvnPath = '',
  [switch]$SkipTests
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$pom = Join-Path $repoRoot 'flink\pom.xml'
$jar = Join-Path $repoRoot 'flink\target\rec-profile-job.jar'

if (-not (Test-Path $pom)) {
  Write-Host "[x] 找不到 $pom，请在仓库内的 scripts/ 下运行本脚本" -ForegroundColor Red
  exit 1
}

function Resolve-Maven {
  param([string]$Explicit)
  if ($Explicit) {
    if (Test-Path $Explicit) { return $Explicit }
    throw "指定的 Maven 不存在：$Explicit"
  }
  $candidates = @()
  if ($env:MAVEN_HOME) { $candidates += (Join-Path $env:MAVEN_HOME 'bin\mvn.cmd') }
  if ($env:M2_HOME) { $candidates += (Join-Path $env:M2_HOME 'bin\mvn.cmd') }
  $cmd = Get-Command mvn.cmd -ErrorAction SilentlyContinue
  if ($cmd) { $candidates += $cmd.Source }
  $cmd = Get-Command mvn -ErrorAction SilentlyContinue
  if ($cmd) { $candidates += $cmd.Source }
  foreach ($path in $candidates) {
    if ($path -and (Test-Path $path)) { return $path }
  }
  return $null
}

$mvn = Resolve-Maven -Explicit $MvnPath
if (-not $mvn) {
  Write-Host '[x] 没找到 Maven。三种解法：' -ForegroundColor Red
  Write-Host '    1) 安装 Maven 后重试，或用 -MvnPath 指定 mvn.cmd'
  Write-Host '    2) 用容器构建（本机无需 Maven）：'
  Write-Host '       docker run --rm -v "${PWD}\flink:/app" -w /app maven:3.9-eclipse-temurin-17 mvn -q clean package'
  Write-Host '    3) 用 IDE 打开 flink/pom.xml 执行 package'
  exit 1
}

Write-Host "使用 Maven：$mvn" -ForegroundColor Cyan
Write-Host "仓库根目录：$repoRoot" -ForegroundColor Cyan

# -B 批处理模式：不输出进度条乱码，CI 日志可读
if (-not $SkipTests) {
  Write-Host '[1/2] 跑单测（权重表 / 窗口累加 / TopN / 埋点解析）...' -ForegroundColor Cyan
  & $mvn -B -f $pom test
  if ($LASTEXITCODE -ne 0) {
    Write-Host '[x] 单测失败，已停止打包（不要带着红测的 jar 去部署）' -ForegroundColor Red
    exit $LASTEXITCODE
  }
} else {
  Write-Host '[1/2] 跳过单测（-SkipTests）' -ForegroundColor Yellow
}

Write-Host '[2/2] 打包...' -ForegroundColor Cyan
& $mvn -B -f $pom -DskipTests package
if ($LASTEXITCODE -ne 0) {
  Write-Host '[x] 打包失败' -ForegroundColor Red
  exit $LASTEXITCODE
}

if (-not (Test-Path $jar)) {
  Write-Host "[x] 打包成功但找不到产物：$jar（检查 pom 的 finalName）" -ForegroundColor Red
  exit 1
}

$size = [math]::Round((Get-Item $jar).Length / 1MB, 2)
Write-Host ''
Write-Host "[OK] 产物：$jar（${size} MB）" -ForegroundColor Green
Write-Host '     下一步：powershell -ExecutionPolicy Bypass -File deploy/flink-up.ps1 -WindowSeconds 60'
