@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
title PS5 Crash Monitor - Instalar
echo PS5 Crash Monitor - Instalacao local
where.exe node.exe >nul 2>&1
if errorlevel 1 goto missing
where.exe npm.cmd >nul 2>&1
if errorlevel 1 goto missing
node.exe scripts\control.mjs check
if errorlevel 1 goto fail
echo Instalando dependencias do projeto...
call npm.cmd ci --include=dev --no-audit --no-fund
if errorlevel 1 goto fail
echo Preparando servidor e painel...
call npm.cmd run build
if errorlevel 1 goto fail
node.exe scripts\control.mjs prepare
if errorlevel 1 goto fail
echo Instalacao concluida. Use Iniciar.bat para abrir o painel.
if /i not "%~1"=="--silent" pause
exit /b 0
:missing
echo Instale o Node.js 24.11 ou superior com npm em https://nodejs.org/
:fail
echo Nao foi possivel concluir a instalacao.
if /i not "%~1"=="--silent" pause
exit /b 1
