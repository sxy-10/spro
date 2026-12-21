param(
  [ValidatePattern('^[a-z0-9][a-z0-9_-]*$')]
  [string]$Project = 'travel-defense',
  [ValidateRange(1024, 65535)]
  [int]$GatewayPort = 8080,
  [ValidateRange(1024, 65535)]
  [int]$AgencyPort = 8081
)

$ErrorActionPreference = 'Stop'
if ($GatewayPort -eq $AgencyPort) { throw 'Choose different ports for the tourist and agency pages.' }
& docker info --format '{{.ServerVersion}}'
if ($LASTEXITCODE -ne 0) { throw 'Open Docker Desktop and wait for the Linux engine to start.' }

function New-DemoSecret {
  $bytes = New-Object byte[] 32
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
  return [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
}

function Find-WorkspaceEnv([string]$RelativePath) {
  foreach ($relativeRoot in @('../..', '../../..')) {
    $root = Join-Path $PSScriptRoot $relativeRoot
    if ((Test-Path -LiteralPath (Join-Path $root 'frontend/package.json')) -and
        (Test-Path -LiteralPath (Join-Path $root 'backend/package.json'))) {
      $candidate = Join-Path $root $RelativePath
      if (Test-Path -LiteralPath $candidate -PathType Leaf) { return $candidate }
    }
  }
  return $null
}

$configDir = Join-Path $env:LOCALAPPDATA 'TravelDockerDemo'
$envFile = Join-Path $configDir "$Project.env"
$mapFile = Join-Path $configDir "$Project-map.json"
$modelFile = Join-Path $configDir 'model.env'
$archive = Join-Path $PSScriptRoot 'travel-images.tar'
New-Item -ItemType Directory -Path $configDir -Force | Out-Null
if (-not (Test-Path -LiteralPath $envFile)) {
  $settings = @('DB_PASSWORD', 'JWT_SECRET', 'FIELD_ENCRYPTION_KEY', 'INTERNAL_API_SECRET') |
    ForEach-Object { "$_=$(New-DemoSecret)" }
  [IO.File]::WriteAllLines($envFile, [string[]]$settings)
}

if (-not (Test-Path -LiteralPath $mapFile)) {
  $map = @{}
  $workspaceMapEnv = Find-WorkspaceEnv 'frontend/.env.local'
  if ($workspaceMapEnv) {
    foreach ($line in Get-Content -LiteralPath $workspaceMapEnv) {
      if ($line -match '^\s*VITE_AMAP_(KEY|SECURITY_CODE)\s*=\s*(.*)$') {
        $field = if ($Matches[1] -eq 'KEY') { 'key' } else { 'security' }
        $map[$field] = $Matches[2].Trim().Trim([char[]]@('"', "'"))
      }
    }
  }
  [IO.File]::WriteAllText($mapFile, ($map | ConvertTo-Json -Compress))
}

if (-not (Test-Path -LiteralPath $modelFile)) {
  $workspaceModelEnv = Find-WorkspaceEnv 'backend/.env'
  if ($workspaceModelEnv) {
    $modelSettings = @(Get-Content -LiteralPath $workspaceModelEnv | Where-Object {
      $_ -match '^\s*(DEEPSEEK_API_KEY|DEEPSEEK_BASE_URL|DEEPSEEK_MODEL|LLM_ALLOWED_HOSTS)\s*='
    })
    if ($modelSettings -match '^\s*DEEPSEEK_API_KEY\s*=\s*\S') {
      [IO.File]::WriteAllLines($modelFile, [string[]]$modelSettings)
    }
  }
}

$env:GATEWAY_PORT = [string]$GatewayPort
$env:AGENCY_WEB_PORT = [string]$AgencyPort
$env:GATEWAY_BIND_ADDRESS = '127.0.0.1'
$env:APP_NODE_ENV = 'development'
$env:DOCKER_ES_INDEX = 'travel_search_v1'
$env:DEMO_MAP_CONFIG_FILE = $mapFile
$composeArgs = @('-p', $Project, '--env-file', $envFile)
if (Test-Path -LiteralPath $modelFile -PathType Leaf) {
  $composeArgs += @('--env-file', $modelFile)
}
$composeArgs += @(
  '-f', (Join-Path $PSScriptRoot 'deploy/docker-compose.yml'),
  '-f', (Join-Path $PSScriptRoot 'deploy/docker-compose.apps.yml'),
  '-f', (Join-Path $PSScriptRoot 'deploy/docker-compose.bundle.yml'))

function Invoke-DemoCompose {
  & docker compose @composeArgs @args
  if ($LASTEXITCODE -ne 0) { throw "Docker Compose failed ($LASTEXITCODE): $($args -join ' ')" }
}

function Invoke-DemoSql([string]$Sql) {
  $Sql | & docker compose @composeArgs exec -T mysql sh -ec 'export MYSQL_PWD=$MYSQL_ROOT_PASSWORD; exec mysql -uroot --default-character-set=utf8mb4 --batch --skip-column-names travel_agent_db'
  if ($LASTEXITCODE -ne 0) { throw 'MySQL readiness or initialization check failed.' }
}

Write-Host '[1/4] Check and import local images'
$images = Invoke-DemoCompose config --images | Sort-Object -Unique

function Get-MissingDemoImages {
  $localImages = & docker image ls --format '{{.Repository}}:{{.Tag}}'
  if ($LASTEXITCODE -ne 0) { throw 'Could not list local Docker images.' }
  $images | Where-Object { $_ -notin $localImages }
}

if (@(Get-MissingDemoImages).Count -gt 0) {
  if (-not (Test-Path -LiteralPath $archive)) { throw "Image archive is missing: $archive" }
  if ((Get-Item -LiteralPath $archive).Length -lt 1024) {
    throw 'The image archive is incomplete. In the Git checkout, run git lfs pull --include="deploy/docker-demo/travel-images.tar".'
  }
  & docker load -i $archive
  if ($LASTEXITCODE -ne 0) { throw 'Could not import the image archive.' }
  $missingImages = @(Get-MissingDemoImages)
  if ($missingImages.Count -gt 0) {
    throw "The image archive does not match this demo package. Missing: $($missingImages -join ', ')"
  }
}

Write-Host '[2/4] Start MySQL, Redis, Kafka, Elasticsearch and initialize topics'
Invoke-DemoCompose up -d --no-build --pull never --wait --wait-timeout 210 mysql redis kafka kafka-2 kafka-3 elasticsearch
Invoke-DemoCompose up -d --no-build --pull never kafka-init
Invoke-DemoCompose wait kafka-init

Write-Host '[3/4] Apply schema and load demo accounts, routes and stock on first start'
Invoke-DemoSql 'CREATE TABLE IF NOT EXISTS demo_bootstrap_state (version_id INT PRIMARY KEY);'
$isReady = Invoke-DemoSql 'SELECT COUNT(*) FROM demo_bootstrap_state WHERE version_id=1;'
if ([int]$isReady -eq 0) {
  Invoke-DemoCompose run --rm -T --no-deps --pull never node-api sh -ec 'node_modules/.bin/tsx scripts/migrate.ts && node_modules/.bin/tsx scripts/seedDemo.ts && node_modules/.bin/tsx scripts/migrate.ts --encrypt-fields'
  Invoke-DemoSql 'INSERT INTO demo_bootstrap_state (version_id) VALUES (1);'
}

Write-Host '[4/4] Start two Node APIs, the agency server and Nginx'
Invoke-DemoCompose up -d --no-build --pull never --wait --wait-timeout 150 --scale node-api=2 node-api java-bff gateway
Invoke-DemoCompose exec -T --index 1 node-api node scripts/bootstrap-search.cjs
Invoke-DemoCompose ps -a

Write-Host "Tourist: http://127.0.0.1:$GatewayPort/"
Write-Host "Agency:  http://127.0.0.1:$AgencyPort/login"
Write-Host 'Demo users: tourist01 and admin. Password: Admin@2026'
