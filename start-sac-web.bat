@echo off
cd /d "%~dp0dsh-plugin"
:restart
node start-web.js
timeout /t 3 /nobreak >nul
goto restart
