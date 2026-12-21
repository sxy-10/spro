@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-demo.ps1"
set "demo_exit=%ERRORLEVEL%"
pause
exit /b %demo_exit%
