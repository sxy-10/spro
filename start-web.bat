@echo off
setlocal
title Travel Agent Launcher
cd /d %~dp0

REM ============================================================
REM  IMPORTANT: keep this file ASCII-only (English messages).
REM  A UTF-8 .bat with Chinese text gets mis-parsed by cmd (it seeks by
REM  byte offset and splits lines mid-character), which silently breaks
REM  lines like the JAR lookup below. Do NOT add chcp 65001 either.
REM ============================================================

REM Java BFF calls Node internal APIs (dashboard pre-agg / timers) with an
REM HMAC key. It MUST equal backend\.env INTERNAL_API_SECRET (>=32 chars).
REM The secret is NOT hardcoded here anymore (gitleaks: committed secret).
REM It is read from backend\.env at launch; the same value is inherited by the
REM Node and Java child processes below. When the file is missing the key stays
REM empty and the big screen reports "backend unavailable" (HTTP 503) - which
REM is the intended fail-closed behaviour, not a script bug.
set "INTERNAL_API_SECRET="
REM Use the relative path (repo path may contain non-ASCII chars; findstr
REM inside for /f breaks on %~dp0 with Chinese characters). We already cd'd here.
if exist "backend\.env" (
  for /f "usebackq tokens=1,* delims==" %%a in (`findstr /b /c:"INTERNAL_API_SECRET=" backend\.env`) do set "%%a=%%b"
  if not defined FIELD_ENCRYPTION_KEY for /f "usebackq tokens=1,* delims==" %%a in (`findstr /b /c:"FIELD_ENCRYPTION_KEY=" backend\.env`) do set "%%a=%%b"
)
if not defined INTERNAL_API_SECRET (
  echo [WARN] INTERNAL_API_SECRET not found in backend\.env.
  echo        Internal APIs ^(timers / dashboard pre-agg^) will return 503.
)

echo ============================================================
echo  Travel Agent - demo launcher
echo    Node API     : http://127.0.0.1:3001/v1
echo    Web (Vite)   : http://localhost:5174/login  (proxies /api to 8080)
echo    Java BFF     : http://127.0.0.1:8080        (Spring Boot)
echo ============================================================
echo.

echo [1/4] checking Node...
where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] node not found in PATH. Install Node.js first.
  pause
  exit /b 1
)
node -v
REM readiness probe needs curl (built into Win10 1803+). Without it we skip
REM probing and rely on the login page auto-retry as a fallback.
where curl >nul 2>nul
if errorlevel 1 (
  echo     [WARN] curl not found, skipping readiness probe.
  set "NO_PROBE=1"
)
echo.

echo [2/4] checking backend (3001)...
netstat -ano | findstr ":3001" | findstr "LISTENING" >nul
if errorlevel 1 (
  echo     not running, starting...
  start "backend :3001" cmd /k "cd /d %~dp0backend && npx tsx src/server.ts"
) else (
  echo     already running, skip.
)
REM Wait until it really answers. A fixed delay races: the page fires requests
REM before the server is up, Vite proxy gets ECONNREFUSED and returns HTTP 500.
call :wait_http http://127.0.0.1:3001/v1/health 60 "Node :3001"
echo.

echo [3/4] checking Java BFF (8080)...
REM cmd's "if exist" does NOT expand wildcards, so resolve the real jar name first.
REM CRITICAL: this must stay OUTSIDE any if(...) block. %VAR% is substituted when
REM the whole block is parsed, so a value set inside the same block reads as empty
REM (or the pre-block value). That bug silently produced "java -jar target\" and
REM the BFF never started.
set "JAR="
for %%f in ("java-web\target\admin-web-*.jar") do if exist "%%~ff" set "JAR=%%~nxf"
if not defined JAR (
  echo [ERROR] java-web\target\admin-web-*.jar not found.
  echo         Build it first: cd java-web ^&^& mvnw.cmd clean package
  pause
  exit /b 1
)
netstat -ano | findstr ":8080" | findstr "LISTENING" >nul
if not errorlevel 1 goto bff_already_running
echo     not running, starting target\%JAR% ...
start "java-bff :8080" cmd /k "cd /d %~dp0java-web && java -jar target\%JAR%"
goto bff_ready
:bff_already_running
echo     already running, skip.
REM A running BFF keeps serving the jar it was launched from. If Java sources or
REM the SPA bundle changed after that jar was built, new controllers are simply
REM absent and the browser gets 404 "interface or resource does not exist" on
REM pages whose BFF endpoint was added later. Warn instead of failing silently.
call :check_stale_jar
:bff_ready
REM Spring Boot cold start takes ~12s; the old fixed 8s wait always raced.
call :wait_http http://127.0.0.1:8080/ 90 "Java BFF :8080"
echo.

echo [4/4] checking Vite (5174)...
netstat -ano | findstr ":5174" | findstr "LISTENING" >nul
if errorlevel 1 (
  echo     not running, starting...
  start "agency-web :5174" cmd /k "cd /d %~dp0java-web\agency-web && npm run dev"
) else (
  echo     already running, skip.
)
call :wait_http http://localhost:5174/login 60 "Vite :5174"

start "" http://localhost:5174/login
echo.
echo Tip: B-side / platform source lives in java-web\agency-web (hot reload).
pause
exit /b 0

REM ============================================================
REM :wait_http <url> <timeoutSeconds> <label>
REM Polls until the target returns ANY HTTP response (401/500 count as ready:
REM the port is serving). curl exit code: 7 = cannot connect, 0 = got response.
REM Timeout only warns, never blocks, so a broken probe cannot hang the launcher.
REM ============================================================
:wait_http
if defined NO_PROBE exit /b 0
set /a _waited=0
:wait_http_loop
curl -s -o NUL --max-time 2 "%~1" >NUL 2>&1
if not errorlevel 1 goto wait_http_ok
set /a _waited+=1
if %_waited% GEQ %~2 goto wait_http_slow
REM Delay via ping, not timeout: if Git/MSYS timeout.exe is in PATH (GNU build,
REM no /t support) the loop spins forever. Absolute path avoids PATH entirely.
"%SystemRoot%\System32\ping.exe" -n 2 127.0.0.1 >NUL
goto wait_http_loop
:wait_http_ok
echo     %~3 ready (waited %_waited%s)
exit /b 0
:wait_http_slow
echo     [WARN] %~3 not responding within %~2s; the page will auto-retry.
exit /b 1

REM ============================================================
REM :check_stale_jar
REM Compares the newest java-web\src\**\*.java with the jar's timestamp.
REM Powershell is used instead of cmd's date parsing because the latter depends
REM on the machine locale (zh-CN renders dates that "if %A% GTR %B%" cannot compare).
REM ============================================================
:check_stale_jar
set "STALE="
for /f "usebackq delims=" %%f in (`powershell -NoProfile -Command "$j=(Get-ChildItem 'java-web\target\admin-web-*.jar' | Select-Object -First 1).LastWriteTime; $s=(Get-ChildItem 'java-web\src' -Recurse -Filter *.java | Sort-Object LastWriteTime -Descending | Select-Object -First 1).LastWriteTime; if ($s -gt $j) { 'stale' } else { 'fresh' }"`) do set "STALE=%%f"
if /i "%STALE%"=="stale" (
  echo     [WARN] Java sources are NEWER than target\%JAR%.
  echo            The running BFF was launched from that older jar: endpoints added
  echo            after the build are missing and return 404. Rebuild then restart:
  echo              stop the 8080 window, cd java-web, mvnw.cmd -o -DskipTests package
)
exit /b 0
