@echo off
cd /d %~dp0
echo 正在启动锋芒Agent 后端（iPhone 请与电脑连同一 Wi-Fi）...
node server.js
pause
