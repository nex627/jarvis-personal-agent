@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Jarvis :8904
if not exist "data" mkdir "data"

echo [jarvis] 启动中... 平台=%PLATFORM_BASE%
echo [jarvis] 本机地址 http://localhost:8904/
echo.

"C:\Program Files\nodejs\node.exe" server.mjs

echo.
echo [jarvis] 服务已退出，code=%errorlevel%
echo [jarvis] 按任意键关闭窗口
pause >nul
