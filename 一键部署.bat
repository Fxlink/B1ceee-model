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
  echo   将自动运行「环境配置.bat」来安装 Python + Node.js…
  echo.
  if exist "环境配置.bat" (
    call "环境配置.bat"
  ) else (
    echo   未找到「环境配置.bat」，请手动安装：
    echo   Python：https://www.python.org/downloads/  ^(勾选 Add to PATH^)
    echo   Node.js：https://nodejs.org/
    echo.
    pause
    exit /b 1
  )
  rem 环境配置完成后重新探测 Python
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
    echo.
    echo   [!] Python 仍未就绪，请关闭窗口重新打开后再试（让 PATH 生效）。
    echo.
    pause
    exit /b 1
  )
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
