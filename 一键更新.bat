@echo off
chcp 936 >nul
title 小冰模型 · 一键更新
cd /d "%~dp0"

rem ============================================================
rem  小冰模型 一键更新：在线多源拉取最新版本并升级。
rem  在线源（jsDelivr CDN → GitHub raw）逐个尝试，全部失败时
rem  自动降级到 deploy_in\ 本地安装包离线升级，不会卡死。
rem  升级过程自动：校验 → 备份 → 切换 → 启动 → 健康检查，失败自动回滚。
rem ============================================================

echo ============================================
echo   小冰模型 · 一键更新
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

if not defined PY (
  echo.
  echo   [!] 未检测到 Python，请先运行「一键部署.bat」或「环境配置.bat」安装环境。
  echo.
  pause
  exit /b 1
)

echo   Python : %PY%
echo.

rem ---------- 执行更新（update 内部含多源拉取 + 离线降级） ----------
echo   正在检查并拉取最新版本…
echo.
"%PY%" deploy.py update

set "RC=%ERRORLEVEL%"
echo.
echo ============================================
if "%RC%"=="0" (
  echo   更新完成 [OK]
) else (
  echo   更新失败或已回滚，请查看上方日志（错误码 %RC%）
)
echo   查看状态：python deploy.py status
echo   回滚：    python deploy.py rollback
echo ============================================
echo.
pause
exit /b %RC%
