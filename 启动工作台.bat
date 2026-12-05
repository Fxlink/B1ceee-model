@echo off
chcp 936 >nul
title 小冰第一步
cd /d "%~dp0"

rem 启用 PostgreSQL 时先拉起数据库（未安装则静默跳过，退回 JSON）
if exist "%~dp0工具\数据库\pg_start.bat" (
  call "%~dp0工具\数据库\pg_start.bat" >nul 2>&1
  if errorlevel 1 echo [warn] PostgreSQL not started, falling back to JSON storage if configured so.
  timeout /t 1 >nul
)

rem 端口与 server.conf 保持一致（本地默认 8765）
set "PORT=8765"
if exist "server\server.conf" (
  for /f "usebackq tokens=1,* delims==" %%A in (`findstr /b "WORKBENCH_PORT=" "server\server.conf"`) do set "PORT=%%B"
)

rem ============================================================
rem  双击这一个就够了：先关旧服务 → 起数据服务 → 起实盘采集器 → 打开界面
rem  每次双击都会先关掉旧进程再全新启动，避免旧代码/多实例冲突。
rem  通达信联动 / 悬浮窗模式 → 工具\启动工作台_高级.bat
rem ============================================================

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
  echo ============================================
  echo   没找到 Python
  echo ============================================
  echo.
  echo  小冰第一步需要 Python 3.8 以上（只用标准库）。
  echo  下载： https://www.python.org/downloads/
  echo  安装时务必勾选 "Add python.exe to PATH"
  echo.
  pause
  exit /b 1
)

echo ============================================
echo   小冰第一步 · 早盘竞价战法
echo ============================================
echo.
echo   Python : %PY%
echo   先关闭旧服务，再全新启动，大约 5 秒…
echo.

"%PY%" server\start_daemon.py --restart
if errorlevel 1 (
  echo.
  echo   [!] 启动失败，上面是报错信息。
  echo       日志： %~dp0server\_bridge.log
  echo.
  pause
  exit /b 1
)

set "EDGE="
for %%E in (
  "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
  "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
  "%LocalAppData%\Microsoft\Edge\Application\msedge.exe"
) do (
  if exist %%E if not defined EDGE set "EDGE=%%~E"
)

if defined EDGE (
  start "" "%EDGE%" --new-window --app="http://localhost:%PORT%/index.html?mode=standalone" --window-size=1440,900
) else (
  start "" "http://localhost:%PORT%/index.html"
)

echo 已启动，本窗口可以关掉。
ping -n 3 127.0.0.1 >nul
exit /b 0
