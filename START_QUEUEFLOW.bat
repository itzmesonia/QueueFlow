@echo off
cd /d "%~dp0"
echo Starting QueueFlow at http://localhost:3000 ...
echo Keep this window open while using the app. Press Ctrl+C to stop.
start "" cmd /c "timeout /t 2 /nobreak >nul && start http://localhost:3000"
node src/server.js
pause
