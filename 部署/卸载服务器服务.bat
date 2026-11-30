@echo off
chcp 65001 >nul
title 小冰第一步 - 卸载服务器服务
cd /d "%~dp0.."

net session >nul 2>&1
if errorlevel 1 (
  echo [!] 请用管理员身份运行本脚本
  pause
  exit /b 1
)

set "PY="
for %%P in (
  "%ProgramFiles%\Python313\python.exe"
  "%ProgramFiles%\Python312\python.exe"
  "%ProgramFiles%\Python311\python.exe"
  "%ProgramFiles%\Python310\python.exe"
) do (
  if exist %%P if not defined PY set "PY=%%~P"
)
if not defined PY (
  where python >nul 2>nul && set "PY=python"
)

echo ============================================
echo   小冰第一步 · 卸载服务器服务
echo ============================================

if defined PY (
  echo 停止服务与采集器...
  "%PY%" server\start_daemon.py --stop
)

echo 删除计划任务...
schtasks /delete /tn "XiaobingService_Boot" /f >nul 2>&1 && echo   [OK] XiaobingService_Boot
schtasks /delete /tn "XiaobingService_Watchdog" /f >nul 2>&1 && echo   [OK] XiaobingService_Watchdog

echo.
echo 完成。data\live 下的历史记录不会删除。
pause
