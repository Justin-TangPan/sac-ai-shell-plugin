@echo off
cd /d C:\Users\Administrator\Desktop\Project\sac-ai-shell\dsh-plugin

:restart
node start-web.js
echo.
echo AI Shell 工作台已退出，3 秒后自动重启用户端和运营端...
timeout /t 3 /nobreak >nul
goto restart
