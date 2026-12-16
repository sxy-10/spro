[CmdletBinding()]
param(
  [string]$TargetUrl = 'http://127.0.0.1:8080/',
  [switch]$SkipMaven,
  [switch]$AllowMissing
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$ReportRoot = Join-Path $Root 'docs\reports\security'
$RunId = Get-Date -Format 'yyyyMMdd-HHmmss'
$OutDir = Join-Path $ReportRoot $RunId
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$script:Blocked = New-Object System.Collections.ArrayList

function Write-JsonFile([string]$Path, [object]$Value) {
  $Value | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $Path -Encoding UTF8
}

function Write-Blocked([string]$Name, [string]$File, [string]$Reason) {
  Write-Warning ("[$Name] BLOCKED: $Reason")
  [void]$script:Blocked.Add("$Name : $Reason")
  Write-JsonFile $File @{
    status = 'BLOCKED'
    category = $Name
    reason = $Reason
    generatedAt = (Get-Date).ToUniversalTime().ToString('o')
  }
}

function Test-DockerEngine {
  try {
    & docker version --format '{{.Server.Version}}' 2>$null | Out-Null
    return ($LASTEXITCODE -eq 0)
  } catch {
    return $false
  }
}

function Invoke-Capture([string]$Exe, [string[]]$Arguments, [string]$WorkDir, [string]$OutputFile) {
  Push-Location $WorkDir
  $previous = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    & $Exe @Arguments 2>&1 | Set-Content -LiteralPath $OutputFile -Encoding UTF8
    return $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $previous
    Pop-Location
  }
}

Write-Host "[0/4] Report dir: $OutDir"

# 1) Dependency vulnerabilities
$npmProjects = @('backend', 'frontend', 'java-web/agency-web')
foreach ($project in $npmProjects) {
  $name = $project.Replace('/', '-')
  $file = Join-Path $OutDir "deps-npm-$name.json"
  $projectDir = Join-Path $Root $project
  if (-not (Test-Path -LiteralPath (Join-Path $projectDir 'package-lock.json'))) {
    Write-Blocked "deps/$name" $file 'package-lock.json missing'
    continue
  }
  $code = Invoke-Capture 'npm.cmd' @('audit', '--omit=dev', '--json', '--registry=https://registry.npmjs.org') $projectDir $file
  Write-Host "[deps] npm audit $project exit=$code -> $file"
}

$depFile = Join-Path $OutDir 'deps-maven-java-web.txt'
if ($SkipMaven) {
  Write-Blocked 'deps/maven' $depFile 'Caller specified -SkipMaven; OWASP Dependency-Check was not run'
} else {
  $mvn = $null
  $wrapper = Join-Path $Root 'java-web\mvnw.cmd'
  if (Test-Path -LiteralPath $wrapper) { $mvn = $wrapper }
  elseif (Get-Command mvn.cmd -ErrorAction SilentlyContinue) { $mvn = 'mvn.cmd' }
  if (-not $mvn) {
    Write-Blocked 'deps/maven' $depFile 'No mvnw.cmd / mvn.cmd found'
  } else {
    $code = Invoke-Capture $mvn @('-q', 'org.owasp:dependency-check-maven:check', '-DskipTests') (Join-Path $Root 'java-web') $depFile
    Write-Host "[deps] maven dependency-check exit=$code -> $depFile"
  }
}

# 2) SAST
$sastFile = Join-Path $OutDir 'sast.json'
$semgrep = Get-Command semgrep -ErrorAction SilentlyContinue
if ($semgrep) {
  $code = Invoke-Capture $semgrep.Source @('scan', '--config=auto', '--json', '--output', $sastFile, '--exclude=node_modules', '--exclude=dist', 'backend', 'java-web') $Root $sastFile
  Write-Host "[sast] semgrep exit=$code -> $sastFile"
} elseif (Test-DockerEngine) {
  $mount = $OutDir.Replace('\', '/')
  $repoMount = $Root.Replace('\', '/')
  # Use Invoke-Capture so Docker's stderr (e.g. first-time image pull progress) does not
  # abort the whole script under $ErrorActionPreference='Stop'.
  $saArgs = @('run', '--rm', '-v', "${repoMount}:/repo", '-v', "${mount}:/out", 'semgrep/semgrep',
    'semgrep', 'scan', '--config=auto', '--json', '--output', '/out/sast.json',
    '--exclude=node_modules', '--exclude=dist', '/repo/backend', '/repo/java-web')
  $code = Invoke-Capture 'docker' $saArgs $Root $sastFile
  Write-Host "[sast] semgrep docker exit=$code -> $sastFile"
} else {
  Write-Blocked 'SAST' $sastFile 'semgrep is not installed and Docker engine is unavailable'
}

# 3) DAST
$dastFile = Join-Path $OutDir 'dast-baseline.html'
$dastLog = Join-Path $OutDir 'dast-baseline.log'
$zap = Get-Command zap.sh -ErrorAction SilentlyContinue
if ($zap) {
  $code = Invoke-Capture $zap.Source @('-t', $TargetUrl, '-r', $dastFile) $Root $dastLog
  Write-Host "[dast] zap baseline exit=$code -> $dastFile"
} elseif (Test-DockerEngine) {
  $mount = $OutDir.Replace('\', '/')
  $daArgs = @('run', '--rm', '-v', "${mount}:/zap/wrk/:rw", '-t', 'zaproxy/zap-stable',
    'zap-baseline.py', '-t', $TargetUrl, '-r', 'dast-baseline.html', '-J', 'dast-baseline.json')
  $code = Invoke-Capture 'docker' $daArgs $Root $dastLog
  Write-Host "[dast] zap docker exit=$code -> $dastFile"
} else {
  Write-Blocked 'DAST' $dastFile "zap.sh is not installed and Docker engine is unavailable; target=$TargetUrl (real scan also needs a login session)"
}

# 4) Secrets
$secretFile = Join-Path $OutDir 'secrets.json'
$secretLog = Join-Path $OutDir 'secrets.log'
$gitleaks = Get-Command gitleaks -ErrorAction SilentlyContinue
if ($gitleaks) {
  & $gitleaks.Source detect --source $Root --report-format json --report-path $secretFile 2>&1 | Set-Content -LiteralPath $secretLog -Encoding UTF8
  Write-Host "[secrets] gitleaks exit=$LASTEXITCODE -> $secretFile"
} elseif (Test-DockerEngine) {
  $repoMount = $Root.Replace('\', '/')
  $mount = $OutDir.Replace('\', '/')
  $secArgs = @('run', '--rm', '-v', "${repoMount}:/repo", '-v', "${mount}:/out", 'zricethezav/gitleaks:latest',
    'detect', '--source', '/repo', '--report-format', 'json', '--report-path', '/out/secrets.json')
  $code = Invoke-Capture 'docker' $secArgs $Root $secretLog
  Write-Host "[secrets] gitleaks docker exit=$code -> $secretFile"
} else {
  Write-Blocked 'SECRETS' $secretFile 'gitleaks is not installed and Docker engine is unavailable'
}

$summary = @(
  '# Security scan summary',
  '',
  "- Generated: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss zzz')",
  "- Target: $TargetUrl",
  "- Output: $OutDir",
  '',
  '## Status',
  ''
)
foreach ($item in $script:Blocked) { $summary += "- BLOCKED $item" }
if ($script:Blocked.Count -eq 0) { $summary += '- All four categories were executed. Review each raw report for high-risk findings.' }
$summary += ''
$summary += '> BLOCKED means a tool or runtime was missing. It does NOT mean "no vulnerability".'
$summaryFile = Join-Path $OutDir 'summary.md'
$summary | Set-Content -LiteralPath $summaryFile -Encoding UTF8
Write-Host "[done] Summary: $summaryFile"

if ($script:Blocked.Count -gt 0 -and -not $AllowMissing) {
  Write-Error "There are $($script:Blocked.Count) blocked scans. Fix the environment and rerun, or pass -AllowMissing to keep degraded reports."
  exit 2
}
