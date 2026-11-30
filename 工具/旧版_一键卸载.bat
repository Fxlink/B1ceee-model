@echo off
chcp 936 >nul
title 小冰模型 · 一键卸载
cd /d "%~dp0"

rem ============================================================
rem  小冰模型 一键卸载：停止服务 → 删计划任务 → 删防火墙规则 → (可选)清数据
rem  与「一键部署.bat」对应，双击即可，无需逐项手动操作。
rem  注意：需要管理员权限才能删除计划任务和防火墙规则。
rem ============================================================

net session >nul 2>&1
if errorlevel 1 (
  echo.
  echo   [!] 请以管理员身份运行本脚本（右键 → 以管理员身份运行）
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
echo [1/4] 停止小冰服务与后台采集器…
if defined PY (
  "%PY%" server\start_daemon.py --stop >nul 2>&1
)
echo       完成

rem ---------- 2) 删除计划任务（开机自启 / 看门狗） ----------
echo [2/4] 删除开机自启与看门狗计划任务…
schtasks /delete /tn "XiaobingService_Boot" /f >nul 2>&1 && echo   [OK] XiaobingService_Boot
schtasks /delete /tn "XiaobingService_Watchdog" /f >nul 2>&1 && echo   [OK] XiaobingService_Watchdog
schtasks /delete /tn "XiaobingWatchdog_Boot" /f >nul 2>&1 && echo   [OK] XiaobingWatchdog_Boot
schtasks /delete /tn "XiaobingWatchdog_5min" /f >nul 2>&1 && echo   [OK] XiaobingWatchdog_5min
echo       完成

rem ---------- 3) 删除防火墙规则 ----------
echo [3/4] 删除防火墙放行规则…
netsh advfirewall firewall delete rule name="Xiaobing Workbench 8765" >nul 2>&1 && echo   [OK] 防火墙规则已删除
echo       完成

rem ---------- 4) 是否清空数据 ----------
echo.
echo [4/4] 是否一并删除运行数据（data 目录下的历史记录）？
echo       Y = 删除数据（彻底清空，不可恢复）
echo       N = 保留数据（默认，推荐；将来重装可继续用）
echo.
set /p "DELDATA=请输入 Y 或 N（默认 N）: "
if /i "%DELDATA%"=="Y" (
  echo   正在删除 data 目录…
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
echo     · 服务与采集器已停止
echo     · 计划任务与防火墙规则已清理
echo     · 代码目录本身未删除（如需彻底移除，手动删除整个文件夹）
echo ============================================
echo.
pause
exit /b 0
