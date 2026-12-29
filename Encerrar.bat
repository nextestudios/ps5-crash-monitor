@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
title PS5 Crash Monitor - Encerrar
node.exe scripts\control.mjs stop
if errorlevel 1 goto fail
exit /b 0
:fail
if not "%PS5_MONITOR_NO_BROWSER%"=="1" pause
exit /b 1
