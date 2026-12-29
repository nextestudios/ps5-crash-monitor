@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
title PS5 Crash Monitor - Iniciar
where.exe node.exe >nul 2>&1
if errorlevel 1 goto install
if not exist "dist\server\index.js" goto install
if not exist "web\index.html" goto install
if not exist "node_modules\socket.io\package.json" goto install
goto launch
:install
call "%~dp0Instalar.bat" --silent
if errorlevel 1 goto fail
:launch
node.exe scripts\control.mjs start
if errorlevel 1 goto fail
if not "%PS5_MONITOR_NO_BROWSER%"=="1" start "" "http://localhost:3000"
exit /b 0
:fail
if not "%PS5_MONITOR_NO_BROWSER%"=="1" pause
exit /b 1
