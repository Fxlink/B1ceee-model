@echo off
chcp 936 >nul
title 小冰第一步 - 回补 3 笔历史 T+0（按 T+1 口径重算）
cd /d "%~dp0.."

rem ============================================================
rem  用途：2026-12-08/09/10 龙行刺有 3 笔在买入当日就按 4% 止损卖掉，
rem        违反 A 股 T+1。本脚本按「次日」口径重算这 3 笔，改本地账本 + 镜像 PG。
rem
rem  口径（默认 open，与页面文案「次日开盘走」一致）：
rem        1 = 次日开盘价无条件走（推荐，三笔净 -3173.56）
rem        2 = 破止损按止损价（三笔净 -5026.16）
rem        3 = 只看预览，不写任何文件
rem
rem  安全：写回前自动整份备份到 data\live\auto-track\backup-before-t1-<时间戳>\
rem        脚本本身幂等：已按次日口径改过的记录不会重复改。
rem ============================================================

echo ============================================================
echo   回补历史 T+0 三笔（龙行刺 4% 止损当日误卖）
echo ============================================================
echo.
echo   1  次日开盘价无条件走   （推荐，与页面口径一致）
echo   2  破止损按止损价       （更保守）
echo   3  只看预览，不写文件
echo.
set "CHOICE="
set /p "CHOICE=请输入 1 / 2 / 3 后回车（默认 1）: "
if not defined CHOICE set "CHOICE=1"

set "PY="
for %%P in (
  "%LocalAppData%\Programs\Python\Python313\python.exe"
  "%LocalAppData%\Programs\Python\Python312\python.exe"
  "%LocalAppData%\Programs\Python\Python311\python.exe"
  "%LocalAppData%\Programs\Python\Python310\python.exe"
  "%ProgramFiles%\Python313\python.exe"
  "%ProgramFiles%\Python312\python.exe"
  "%ProgramFiles%\Python311\python.exe"
) do (
  if exist %%P if not defined PY set "PY=%%~P"
)
if not defined PY (
  where python >nul 2>nul && set "PY=python"
)
if not defined PY (
  echo [x] 没找到 Python，请先运行 工具\环境配置.bat
  pause
  exit /b 1
)

if "%CHOICE%"=="3" (
  "%PY%" server\backfill_t1.py
  echo.
  echo 以上为预览，未写任何文件。
  pause
  exit /b 0
)

if "%CHOICE%"=="2" (
  echo.
  echo [注意] 将按「破止损按止损价」口径写回，三笔合计多亏约 1196 元。
  "%PY%" server\backfill_t1.py --apply --mode stop
  echo.
  pause
  exit /b 0
)

echo.
echo [注意] 将按「次日开盘价」口径写回账本（先自动备份）。
"%PY%" server\backfill_t1.py --apply --mode open
echo.
echo 完成。回到界面刷新即可看到龙行刺账户与三条历史记录已按 T+1 修正。
pause
exit /b 0
