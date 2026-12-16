[CmdletBinding()]
param(
  [switch]$NoBuild,
  [string]$BaseUrl = 'http://127.0.0.1:5174',
  [ValidateSet('auto', 'mock')][string]$Mode = 'auto'
)

$ErrorActionPreference = 'Stop'
$env:E2E_MODE = $Mode
$env:VITE_AUTH_PERSIST = '1'
$env:REDIS_DISABLED = '0'
$env:REDIS_KEY_PREFIX = 'spro:e2e:' + [guid]::NewGuid().ToString('N') + ':'
$Root = Split-Path -Parent $PSScriptRoot
$Runtime = Join-Path $PSScriptRoot '.runtime'
New-Item -ItemType Directory -Force -Path $Runtime | Out-Null
$Processes = @()

function Start-App([string]$Name, [string]$WorkDir, [string]$Exe, [string]$Arguments) {
  $out = Join-Path $Runtime "$Name.out.log"
  $err = Join-Path $Runtime "$Name.err.log"
  # Start-Process 自带异步重定向，避开 Windows PowerShell 5.1 的 EnvironmentVariables null 坑。
  $p = Start-Process -FilePath $Exe -ArgumentList $Arguments -WorkingDirectory $WorkDir -WindowStyle Hidden -PassThru -RedirectStandardOutput $out -RedirectStandardError $err
  $script:Processes += $p
  return $p
}

function Wait-Url([string]$Url, [int]$Seconds = 90) {
  for ($i = 0; $i -lt $Seconds; $i++) {
    try {
      $r = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 2
      if ($r.StatusCode -lt 500) { Write-Host "[ready] $Url"; return }
    } catch { Start-Sleep -Seconds 1 }
  }
  throw "service not ready: $Url (see $Runtime)"
}

try {
  if (-not $NoBuild) {
    Write-Host '[1/6] build backend + java-web'
    Push-Location (Join-Path $Root 'backend'); npm run build; Pop-Location
    if ($LASTEXITCODE -ne 0) { throw 'backend build failed' }
    $jar = Get-ChildItem (Join-Path $Root 'java-web\target\*.jar') | Where-Object { $_.Name -notlike '*.original' } | Select-Object -First 1
    if (-not $jar) { throw 'java-web jar missing; run mvn package -Dskip.frontend=true first' }
  }

  if ($env:E2E_MODE -eq 'mock') {
    Write-Host '[2/6] mock mode: skip Node/Java'
  } else {
    Write-Host '[2/6] start Node :3001'
    Start-App 'node' (Join-Path $Root 'backend') 'node' 'dist/server.js' | Out-Null
    Write-Host '[3/6] start Java :8080'
    $jar = Get-ChildItem (Join-Path $Root 'java-web\target\*.jar') | Where-Object { $_.Name -notlike '*.original' } | Select-Object -First 1
    Start-App 'java' (Join-Path $Root 'java-web') 'java' ("-jar `"$($jar.FullName)`"") | Out-Null
  }
  Write-Host '[4/6] start Vite :5173 / :5174'
  $NodeExe = (Get-Command node).Source
  # 直接调用 Vite JS 入口，避免部分 node_modules/.bin/vite shim 缺失。
  Start-App 'frontend' (Join-Path $Root 'frontend') $NodeExe 'node_modules/vite/bin/vite.js --host 127.0.0.1' | Out-Null
  Start-App 'agency' (Join-Path $Root 'java-web\agency-web') $NodeExe 'node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5174' | Out-Null

  Write-Host '[5/6] wait health'
  if ($env:E2E_MODE -ne 'mock') {
    Wait-Url 'http://127.0.0.1:3001/v1/health'
    Wait-Url 'http://127.0.0.1:3001/v1/auth/captcha'
    Wait-Url 'http://127.0.0.1:8080/api/ping'
  }
  Wait-Url 'http://127.0.0.1:5173/'
  Wait-Url 'http://127.0.0.1:5174/login'

  Write-Host '[6/6] playwright'
  $env:E2E_WEB_BASE_URL = $BaseUrl
  & npx.cmd playwright test --config=e2e/playwright.config.ts
  if ($LASTEXITCODE -ne 0) { throw "playwright failed: $LASTEXITCODE" }
} finally {
  Write-Host '[cleanup] stop services'
  foreach ($p in $Processes) {
    try { if (-not $p.HasExited) { Stop-Process -Id $p.Id -Force } } catch { }
  }
}
