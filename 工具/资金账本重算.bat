@echo off
setlocal EnableDelayedExpansion
chcp 936 >nul
title 小冰模型 · 四账户资金账本重算
cd /d "%~dp0.."

rem ============================================================
rem  把 12/03 以来的「四个人的账」按新口径重算：
rem    每人 10 万滚动、买卖扣手续费、跨日结算、现金不够就少买。
rem  会先备份原账本到 data\live\auto-track\backup-before-ledger-*，
rem  再改写各日账本 + 生成 ledger.json。
rem  请务必在收盘后（15:05 之后）运行，盘中跑会和自动记账抢文件。
rem ============================================================

echo ============================================
echo   四账户资金账本重算
echo ============================================
echo.
echo   会重写 data\live\auto-track\ 下的日账本，
echo   并生成 ledger.json 作为四人资金账本的唯一真源。
echo   原文件会自动备份，可随时还原。
echo.
set /p OK=  确认开始？(Y/N):
if /i not "!OK!"=="Y" (
  echo   已取消。
  pause
  exit /b 0
)
echo.

set "PY="
for %%P in (
  "%ProgramFiles%\Python313\python.exe"
  "%ProgramFiles%\Python312\python.exe"
  "%ProgramFiles%\Python311\python.exe"
  "%LocalAppData%\Programs\Python\Python313\python.exe"
  "%LocalAppData%\Programs\Python\Python312\python.exe"
  "%LocalAppData%\Programs\Python\Python311\python.exe"
) do (
  if exist %%P if not defined PY set "PY=%%~P"
)
if not defined PY (
  where python >nul 2>nul && set "PY=python"
)
if not defined PY (
  echo   [!] 未检测到 Python，请先运行「一键部署.bat」。
  pause
  exit /b 1
)

"%PY%" server\replay_ledger.py
set "RC=!ERRORLEVEL!"
echo.
if "!RC!"=="0" (
  echo   重算完成。刷新工作台「小冰实盘」页即可看到新数字。
) else (
  echo   重算失败（错误码 !RC!），原账本未改动或已备份。
)
echo.
pause
exit /b !RC!