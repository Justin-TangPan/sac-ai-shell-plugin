@echo off
setlocal
set "SAC_ROOT=%~dp0"
set "SAC_STATE=%SAC_ROOT%.sac-web"

powershell.exe -NoProfile -ExecutionPolicy Bypass -Command ^
  "$l=Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue; if (($l.LocalPort -contains 5000) -and ($l.LocalPort -contains 6001)) { exit 0 }; exit 1"
if not errorlevel 1 exit /b 0

node "%~dp0dsh-plugin\prune-blank-sessions.mjs" --state-dir "%SAC_STATE%" >> "%SAC_STATE%\autostart.stdout.log" 2>> "%SAC_STATE%\autostart.stderr.log"
call "%SAC_STATE%\start-current-main.bat" >> "%SAC_STATE%\autostart.stdout.log" 2>> "%SAC_STATE%\autostart.stderr.log"
exit /b %errorlevel%
