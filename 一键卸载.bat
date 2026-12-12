@echo off
chcp 936 >nul
title 小冰模型 · 一键卸载
cd /d "%~dp0"

rem ============================================================
rem  一键卸载：停止服务 -> 删除全部计划任务（含旧任务名/PG 自启）->
rem  删除 Startup 项 -> 删除防火墙规则 -> 可选删除 data 历史数据。
rem  与 部署\卸载服务器服务.bat 走同一收口：server\install_autostart.py --uninstall
rem  注意：需要管理员权限才能删除计划任务和防火墙规则。
rem ============================================================

net session >nul 2>&1
if errorlevel 1 (
  echo.
  echo   [!] 请右键「以管理员身份运行」本脚本，否则计划任务和防火墙规则删不干净。
  echo.
  pause
  exit /b 1
)

echo ============================================
echo   小冰模型 · 一键卸载
echo ============================================
echo.

rem ---------- 探测 Python ----------
set "PY="
for %%P in (
  "%ProgramFiles%\Python313\python.exe"
  "%ProgramFiles%\Python312\python.exe"
  "%ProgramFiles%\Python311\python.exe"
  "%ProgramFiles%\Python310\python.exe"
  "%LocalAppData%\Programs\Python\Python313\python.exe"
  "%LocalAppData%\Programs\Python\Python312\python.exe"
  "%LocalAppData%\Programs\Python\Python311\python.exe"
  "%LocalAppData%\Programs\Python\Python310\python.exe"
) do (
  if exist %%P if not defined PY set "PY=%%~P"
)
if not defined PY (
  where python >nul 2>nul && set "PY=python"
)

rem ---------- 1) 停止服务与采集器 ----------
echo [1/4] 停止服务与采集器...
if defined PY (
  "%PY%" server\start_daemon.py --stop >nul 2>&1
)
echo       完成

rem ---------- 2) 删计划任务 / 旧任务名 / Startup 项 / PG 自启 ----------
echo [2/4] 清理计划任务、旧任务名、Startup 项、PG 自启任务...
if defined PY (
  "%PY%" server\install_autostart.py --uninstall --include-pg
)
echo       完成

rem ---------- 3) 删防火墙规则 ----------
echo [3/4] 删除防火墙规则...
netsh advfirewall firewall delete rule name="Xiaobing Workbench 8765" >nul 2>&1 && echo   [OK] 防火墙规则已删除
echo       完成

rem ---------- 4) 可选删除历史数据 ----------
echo.
echo [4/4] 是否一并删除历史数据（data 目录下的历史记录）？
echo       Y = 删除数据；N = 保留数据（默认，可重新安装覆盖使用）
echo.
set /p "DELDATA=请输入 Y 或 N（默认 N）: "
if /i "%DELDATA%"=="Y" (
  echo   正在删除 data 目录...
  if exist "data" rmdir /s /q "data"
  echo   [OK] 数据已删除
) else (
  echo   已保留 data 目录
)

echo.
echo ============================================
echo   卸载完成
echo ============================================
echo   提示：
echo     - 服务与采集器已停止
echo     - 计划任务、防火墙规则、Startup 项已清理
echo     - data 目录历史记录按上面选择保留或删除
echo ============================================
echo.
pause
exit /b 0
