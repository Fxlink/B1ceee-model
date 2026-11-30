@echo off
chcp 936 >nul
title 小冰模型 - 网上部署
cd /d "%~dp0"

rem ============================================================
rem  网上部署：从 GitHub 拉取最新版本并部署
rem  - 版本比较已修复：只有线上版本【确实更新】才升级
rem    （本地 v1.14.11 不会被线上 v1.14.10 反向覆盖）
rem  - GitHub 连不上时自动降级用 deploy_in\ 本地包
rem ============================================================
echo ============================================
echo   小冰模型 - 网上部署（GitHub）
echo ============================================
echo.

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
  echo   [!] 未检测到 Python，请先双击 工具\环境配置.bat 安装
  echo.
  pause
  exit /b 1
)


echo   Python : %PY%
echo.

echo   正在检查 GitHub 最新版本……
"%PY%" deploy.py update

set "RC=%ERRORLEVEL%"
echo.
echo ============================================
if "%RC%"=="0" (
  echo   网上部署流程结束 [OK]
) else (
  echo   部署失败或已回滚，错误码 %RC%，请查看上方日志
)
echo   查看状态：python deploy.py status
echo ============================================
echo.
pause
exit /b %RC%
