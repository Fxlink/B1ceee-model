@echo off
chcp 65001 >nul
title 小冰第一步 启动器
cd /d "%~dp0.."

rem ============================================================
rem  自动探测 Python 和 Edge，避免换电脑后路径失效
rem ============================================================
set "PY="
where python >nul 2>nul && set "PY=python"
if not defined PY (
  for %%P in (
    "%LocalAppData%\Programs\Python\Python313\python.exe"
    "%LocalAppData%\Programs\Python\Python312\python.exe"
    "%LocalAppData%\Programs\Python\Python311\python.exe"
    "%LocalAppData%\Programs\Python\Python310\python.exe"
    "%LocalAppData%\Programs\Python\Python39\python.exe"
    "%ProgramFiles%\Python313\python.exe"
    "%ProgramFiles%\Python312\python.exe"
    "%ProgramFiles%\Python311\python.exe"
    "%ProgramFiles%\Python310\python.exe"
  ) do (
    if exist %%P set "PY=%%~P"
  )
)

set "EDGE="
for %%E in (
  "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
  "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
  "%LocalAppData%\Microsoft\Edge\Application\msedge.exe"
) do (
  if exist %%E set "EDGE=%%~E"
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
echo   小冰第一步
echo ============================================
echo.
echo  Python: %PY%
if defined EDGE (echo  Edge  : %EDGE%) else (echo  Edge  : 未找到，将用默认浏览器打开)
echo.
echo   1 = 独立窗口模式（完整功能，推荐日常使用）
echo   2 = 通达信联动模式（自动同步通达信自选股）
echo   3 = 悬浮窗模式（小窗口，可拖动置顶）
echo   4 = 仅启动数据服务
echo   0 = 退出
echo.
set /p choice=请输入选项 [1/2/3/4/0]:

if "%choice%"=="0" exit /b
if "%choice%"=="4" goto serveronly
if not "%choice%"=="2" if not "%choice%"=="3" set choice=1

:launch
echo.
echo [1/3] 关闭旧服务并启动数据服务（端口 8765）...
"%PY%" server\start_daemon.py --stop >nul 2>nul
netstat -ano | findstr ":8765" | findstr "LISTENING" >nul 2>nul
if not errorlevel 1 (
  echo       旧服务未完全退出，稍后重试关闭
  for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":8765" ^| findstr "LISTENING"') do taskkill /F /PID %%a >nul 2>nul
  timeout /t 1 >nul
)
start "小冰数据服务" /min "%PY%" server\tdx_bridge.py

echo [2/3] 等待服务就绪...
set /a _wait=0
:waitloop
timeout /t 1 >nul
netstat -ano | findstr ":8765" | findstr "LISTENING" >nul 2>nul
if not errorlevel 1 goto ready
set /a _wait+=1
if %_wait% lss 15 goto waitloop
echo       等待超时，服务可能启动失败。请手动运行： "%PY%" server\tdx_bridge.py
pause
exit /b 1

:ready
echo       服务已就绪：http://localhost:8765

if "%choice%"=="2" goto mode_tdx
if "%choice%"=="3" goto mode_float

echo [3/3] 打开独立窗口...
if defined EDGE (
  start "" "%EDGE%" --new-window --app="http://localhost:8765/index.html?mode=standalone" --window-size=1440,900
) else (
  start "" "http://localhost:8765/index.html"
)
goto done

:mode_tdx
echo [3/3] 打开通达信联动模式...
if defined EDGE (
  start "" "%EDGE%" --new-window --app="http://localhost:8765/index.html?mode=tdx" --window-size=1440,900
) else (
  start "" "http://localhost:8765/index.html"
)
goto done

:mode_float
echo [3/3] 打开悬浮窗模式...
if defined EDGE (
  start "" "%EDGE%" --app="http://localhost:8765/index.html?mode=float" --window-size=980,720 --window-position=120,120
) else (
  start "" "http://localhost:8765/index.html"
)
goto done

:serveronly
echo 关闭旧服务并启动数据服务（端口 8765）...
"%PY%" server\start_daemon.py --stop >nul 2>nul
netstat -ano | findstr ":8765" | findstr "LISTENING" >nul 2>nul
if not errorlevel 1 (
  for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":8765" ^| findstr "LISTENING"') do taskkill /F /PID %%a >nul 2>nul
  timeout /t 1 >nul
)
start "小冰数据服务" /min "%PY%" server\tdx_bridge.py
timeout /t 3 >nul
echo 数据服务已启动：http://localhost:8765
pause
exit /b

:done
echo.
echo 已启动。关闭「小冰数据服务」窗口即可停止后台服务。
timeout /t 3 >nul
exit /b
