@echo off
chcp 65001 >nul
title 小冰第一步 - 安装服务器服务
cd /d "%~dp0.."

net session >nul 2>&1
if errorlevel 1 (
  echo [!] 请用管理员身份运行本脚本
  pause
  exit /b 1
)

set "PYW="
for %%P in (
  "%ProgramFiles%\Python313\pythonw.exe"
  "%ProgramFiles%\Python312\pythonw.exe"
  "%ProgramFiles%\Python311\pythonw.exe"
  "%ProgramFiles%\Python310\pythonw.exe"
) do (
  if exist %%P if not defined PYW set "PYW=%%~P"
)
if not defined PYW (
  where pythonw >nul 2>nul && set "PYW=pythonw"
)
if not defined PYW (
  echo [!] 没找到 pythonw.exe。服务器建议把 Python 装到 C:\Program Files\Python3xx
  pause
  exit /b 1
)

set "DAEMON=%cd%\server\start_daemon.py"
set "TASK_BOOT=XiaobingService_Boot"
set "TASK_WATCH=XiaobingService_Watchdog"

echo ============================================
echo   小冰第一步 · 服务器服务安装
echo ============================================
echo   Python : %PYW%
echo   守护脚本: %DAEMON%
echo.

echo 清理旧任务...
schtasks /delete /tn "%TASK_BOOT%" /f >nul 2>&1
schtasks /delete /tn "%TASK_WATCH%" /f >nul 2>&1

echo 注册开机自启任务（SYSTEM 权限，无需登录）...
schtasks /create /tn "%TASK_BOOT%" /tr "\"%PYW%\" \"%DAEMON%\" --ensure" /sc onstart /ru SYSTEM /rl highest /f
if errorlevel 1 (
  echo [!] 开机任务注册失败
) else (
  echo   [OK] %TASK_BOOT%
)

echo 注册每 5 分钟补缺看门狗...
schtasks /create /tn "%TASK_WATCH%" /tr "\"%PYW%\" \"%DAEMON%\" --ensure" /sc minute /mo 5 /ru SYSTEM /rl highest /f
if errorlevel 1 (
  echo [!] 看门狗任务注册失败
) else (
  echo   [OK] %TASK_WATCH%
)

echo.
echo 立即拉起一次服务...
"%PYW%" "%DAEMON%" --ensure

echo.
echo 当前任务状态：
schtasks /query /tn "%TASK_BOOT%" /fo list | findstr /i "TaskName Status 状态"
schtasks /query /tn "%TASK_WATCH%" /fo list | findstr /i "TaskName Status 状态"

echo.
echo 完成。日志文件在 server\_bridge.log 与 server\_collector.log
pause
