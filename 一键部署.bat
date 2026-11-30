@echo off
chcp 65001 >nul
title 小冰模型 · 一键部署
cd /d "%~dp0"

rem ============================================================
rem  运维人员只需要双击这个文件：
rem    1) deploy_in\ 里有安装包 → 直接一键部署
rem    2) 没有安装包 → 尝试从 GitHub 拉取最新版本并部署
rem  全程自动完成：解压 → 校验 → 备份 → 安装/更新 → 启动 → 健康检查，
rem  失败自动回滚到上一个版本。
rem ============================================================

set "PY="
for %%P in (
  "%ProgramFiles%\Python313\python.exe"
  "%ProgramFiles%\Python312\python.exe"
  "%ProgramFiles%\Python311\python.exe"
  "%ProgramFiles%\Python310\python.exe"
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
  echo ============================================
  echo   [!] 没找到 Python
  echo ============================================
  echo   小冰模型部署需要 Python 3.8 以上（只用标准库，无需安装任何包）。
  echo   下载：https://www.python.org/downloads/
  echo   安装时务必勾选 "Add python.exe to PATH"
  echo.
  pause
  exit /b 1
)

echo ============================================
echo   小冰模型 · 一键部署
echo ============================================
echo   Python : %PY%
echo.

rem 优先用 deploy_in 里的安装包；没有则从 GitHub 更新
if exist "deploy_in\*.zip" (
  echo   检测到本地安装包，开始部署…
  "%PY%" deploy.py deploy
) else (
  echo   未检测到本地安装包，尝试从 GitHub 拉取最新版本…
  "%PY%" deploy.py update
)

set "RC=%ERRORLEVEL%"
echo.
echo ============================================
if "%RC%"=="0" (
  echo   部署完成 ✓
) else (
  echo   部署失败或已回滚，请查看上方日志（错误码 %RC%）
)
echo   查看状态：python deploy.py status
echo   回滚：    python deploy.py rollback
echo ============================================
echo.
pause
exit /b %RC%
