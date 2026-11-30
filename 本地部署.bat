@echo off
chcp 936 >nul
title 小冰模型 - 本地部署
cd /d "%~dp0"

rem ============================================================
rem  本地部署：用当前文件夹里的最新版本包部署
rem  - 自动挑选 deploy_in\ 或根目录里最新的 zip
rem  - 部署前自动关闭旧服务（含 8765 端口多实例），不会重复运行
rem  - 校验 -> 备份 -> 安装 -> 启动 -> 健康检查，失败自动回滚
rem ============================================================
echo ============================================
echo   小冰模型 - 本地部署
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

echo   正在查找本地最新版本安装包……

echo.

echo   开始部署（会先关闭旧服务，避免重复运行）……
"%PY%" deploy.py deploy

set "RC=%ERRORLEVEL%"
echo.
echo ============================================
if "%RC%"=="0" (
  echo   本地部署完成 [OK]
  echo   访问地址：http://^<服务器IP^>:8765
) else (
  echo   部署失败或已回滚，错误码 %RC%，请查看上方日志
)
echo   查看状态：python deploy.py status
echo ============================================
echo.
if not "%RC%"=="0" (
  echo   [i] 部署没成功，尝试恢复服务，避免一直离线……
  if exist "server\start_daemon.py" (
    "%PY%" server\start_daemon.py --stop >nul 2>&1
    "%PY%" server\start_daemon.py >nul 2>&1
    "%PY%" server\start_daemon.py --status
  )
  echo.
)
pause
exit /b %RC%
