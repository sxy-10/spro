@echo off
setlocal EnableExtensions
title Travel Agent Launcher
cd /d "%~dp0"

REM ============================================================
REM IMPORTANT: keep this file ASCII-only (English messages).
REM A UTF-8 .bat with Chinese text gets mis-parsed by cmd.
REM Do NOT add chcp 65001 either.
REM ============================================================

set "ENV_FILE=%~dp0backend\.env"
set "COMPOSE_FILE=%~dp0deploy\docker-compose.yml"
set "NODE_URL=http://127.0.0.1:3001"
set "JAVA_URL=http://127.0.0.1:8080"
set "VITE_PORT="
set "VITE_URL="
set "NO_PROBE="

if not exist "%ENV_FILE%" (
  echo [ERROR] Missing backend\.env.
  pause
  exit /b 1
)

REM Java internal APIs use HMAC. Inherit these values from backend\.env
REM instead of hardcoding secrets in this script.
set "INTERNAL_API_SECRET="
set "FIELD_ENCRYPTION_KEY="
for /f "usebackq tokens=1,* delims==" %%a in (`findstr /b /c:"INTERNAL_API_SECRET=" "%ENV_FILE%"`) do set "%%a=%%b"
for /f "usebackq tokens=1,* delims==" %%a in (`findstr /b /c:"FIELD_ENCRYPTION_KEY=" "%ENV_FILE%"`) do set "%%a=%%b"
if not defined INTERNAL_API_SECRET echo [WARN] INTERNAL_API_SECRET is missing; internal APIs will fail closed.

echo ============================================================
echo  Travel Agent - full stack launcher
echo    Infrastructure : MySQL 3306 + Redis 6379
echo    Node API       : %NODE_URL%
echo    Java BFF       : %JAVA_URL%
echo    Web            : Vite, port selected automatically
echo ============================================================
echo.

echo [0/5] checking tools...
where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] node not found in PATH. Install Node.js first.
  pause
  exit /b 1
)
where curl >nul 2>nul
if errorlevel 1 (
  echo [WARN] curl not found; live readiness checks will be skipped.
  set "NO_PROBE=1"
)
where docker >nul 2>nul
if errorlevel 1 (
  echo [ERROR] docker not found in PATH. Start Docker Desktop first.
  pause
  exit /b 1
)
node -v
echo.

echo [1/5] starting MySQL and Redis...
docker compose --env-file "%ENV_FILE%" -f "%COMPOSE_FILE%" up -d mysql redis
if errorlevel 1 (
  echo [ERROR] Failed to start MySQL/Redis.
  echo         Check Docker Desktop and backend\.env, then retry.
  pause
  exit /b 1
)
call :wait_container_healthy mysql 180
if errorlevel 1 goto infra_failed
call :wait_container_healthy redis 120
if errorlevel 1 goto infra_failed
echo     MySQL and Redis are healthy.
echo.

echo [2/5] checking Node API (3001)...
call :port_in_use 3001
if errorlevel 1 (
  echo     not running, starting...
  start "backend :3001" cmd /k "cd /d "%~dp0backend" && npx tsx src/server.ts"
) else (
  echo     already running, skip.
)
call :wait_http "%NODE_URL%/v1/health" 60 "Node API :3001"
if errorlevel 1 goto app_failed
echo.

echo [3/5] checking Java BFF (8080)...
set "JAR="
for %%f in ("java-web\target\admin-web-*.jar") do if exist "%%~ff" set "JAR=%%~nxf"
if not defined JAR (
  echo [ERROR] java-web\target\admin-web-*.jar not found.
  echo         Build it first: cd java-web ^&^& mvnw.cmd clean package
  pause
  exit /b 1
)
call :port_in_use 8080
if errorlevel 1 (
  echo     not running, starting target\%JAR% ...
  start "java-bff :8080" cmd /k "cd /d "%~dp0java-web" && java -jar target\%JAR%"
) else (
  echo     already running, skip.
  call :check_stale_jar
)
call :wait_http "%JAVA_URL%/" 90 "Java BFF :8080"
if errorlevel 1 goto app_failed
echo.

echo [4/5] checking Vite and selecting a free port...
call :choose_vite_port
if errorlevel 1 (
  echo [ERROR] No free Vite port found between 5174 and 6184.
  pause
  exit /b 1
)
call :port_in_use %VITE_PORT%
if errorlevel 1 (
  echo     port %VITE_PORT% is free, starting Vite...
  start "agency-web :%VITE_PORT%" cmd /k "cd /d "%~dp0java-web\agency-web" && npm run dev -- --port %VITE_PORT%"
) else (
  echo     port %VITE_PORT% is already serving, skip.
)
call :wait_http "%VITE_URL%/login" 60 "Vite :%VITE_PORT%"
if errorlevel 1 goto app_failed
echo.

echo [5/5] verifying the real login dependency chain...
if defined NO_PROBE (
  echo [WARN] curl unavailable; skipped live captcha verification.
) else (
  call :wait_http "%NODE_URL%/v1/auth/captcha" 20 "Node captcha"
  if errorlevel 1 goto app_failed
  call :wait_http "%VITE_URL%/api/auth/captcha" 20 "Vite -> Java -> Node captcha"
  if errorlevel 1 goto app_failed
  echo     Login captcha chain is healthy.
)
echo.
start "" "%VITE_URL%/login"
echo     Web opened at %VITE_URL%/login
echo     Tip: B-side / platform source lives in java-web\agency-web (hot reload).
pause
exit /b 0

:infra_failed
echo [ERROR] MySQL/Redis did not become healthy in time.
echo         Inspect: docker compose --env-file "%ENV_FILE%" -f "%COMPOSE_FILE%" ps mysql redis
pause
exit /b 1

:app_failed
echo [ERROR] Application readiness check failed.
echo         Node log : deploy\.runtime\node.err.log or the backend window
echo         Java log : deploy\.runtime\java-bff.err.log or the BFF window
echo         MySQL/Redis must be healthy before Node captcha can succeed.
pause
exit /b 1

REM ============================================================
REM :port_in_use <port>
REM Returns 0 when the port has a LISTENING socket.
REM ============================================================
:port_in_use
netstat -ano | findstr ":%1 " | findstr "LISTENING" >nul
exit /b %errorlevel%

REM ============================================================
REM :choose_vite_port
REM Prefers 5174, then 6174..6184. Sets VITE_PORT and VITE_URL.
REM ============================================================
:choose_vite_port
set "VITE_PORT=5174"
set "VITE_URL=http://localhost:%VITE_PORT%"
call :port_in_use %VITE_PORT%
if not errorlevel 1 exit /b 0
for %%p in (6174 6175 6176 6177 6178 6179 6180 6181 6182 6183 6184) do (
  call :port_in_use %%p
  if errorlevel 1 (
    set "VITE_PORT=%%p"
    set "VITE_URL=http://localhost:%%p"
    exit /b 0
  )
)
exit /b 1

REM ============================================================
REM :wait_container_healthy <service> <timeoutSeconds>
REM ============================================================
:wait_container_healthy
set "_service=%~1"
set "_limit=%~2"
set /a "_elapsed=0"
:wait_container_loop
set "_cid="
set "_status="
for /f "usebackq delims=" %%i in (`docker compose --env-file "%ENV_FILE%" -f "%COMPOSE_FILE%" ps -q %_service% 2^>nul`) do set "_cid=%%i"
if defined _cid (
  for /f "usebackq delims=" %%s in (`docker inspect --format "{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}" %_cid% 2^>nul`) do set "_status=%%s"
  if /i "%_status%"=="healthy" (
    echo     %_service% healthy.
    exit /b 0
  )
)
if %_elapsed% GEQ %_limit% (
  echo     [WARN] %_service% did not become healthy within %_limit%s.
  exit /b 1
)
set /a "_elapsed+=3"
"%SystemRoot%\System32\ping.exe" -n 4 127.0.0.1 >nul
goto wait_container_loop

REM ============================================================
REM :wait_http <url> <timeoutSeconds> <label>
REM Requires HTTP 200. Any 500/502 is treated as NOT ready.
REM ============================================================
:wait_http
if defined NO_PROBE exit /b 0
set "_url=%~1"
set "_limit=%~2"
set "_label=%~3"
set /a "_elapsed=0"
:wait_http_loop
set "_code="
for /f "usebackq delims=" %%c in (`curl -s -o NUL -w "%%{http_code}" --max-time 3 "%_url%" 2^>nul`) do set "_code=%%c"
if "%_code%"=="200" (
  echo     %_label% ready ^(waited %_elapsed%s^)
  exit /b 0
)
if %_elapsed% GEQ %_limit% (
  echo     [WARN] %_label% did not return HTTP 200 within %_limit%s ^(last=%_code%^).
  exit /b 1
)
set /a "_elapsed+=2"
"%SystemRoot%\System32\ping.exe" -n 3 127.0.0.1 >nul
goto wait_http_loop

REM ============================================================
REM :check_stale_jar
REM ============================================================
:check_stale_jar
set "STALE="
for /f "usebackq delims=" %%f in (`powershell -NoProfile -Command "$j=(Get-ChildItem 'java-web\target\admin-web-*.jar' | Select-Object -First 1).LastWriteTime; $s=(Get-ChildItem 'java-web\src' -Recurse -Filter *.java | Sort-Object LastWriteTime -Descending | Select-Object -First 1).LastWriteTime; if ($s -gt $j) { 'stale' } else { 'fresh' }"`) do set "STALE=%%f"
if /i "%STALE%"=="stale" (
  echo     [WARN] Java sources are NEWER than target\%JAR%.
  echo            The running BFF may be missing recently added endpoints.
  echo            Rebuild and restart the BFF window if pages return 404.
)
exit /b 0
