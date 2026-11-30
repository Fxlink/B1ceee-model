@echo off
chcp 936 >nul
title 小冰第一步 · 安装服务自愈看门狗
cd /d "%~dp0"

echo ============================================
echo   小冰第一步 - 服务看门狗（开机自启）
echo --------------------------------------------
echo   装好后：
echo    - 电脑开机自动启动数据服务+采集器
echo    - 每 5 分钟自动检查，服务/采集器掉了就补起来
echo    - 只补缺，不重启健康进程，不会打断你看盘
echo ============================================
echo.

net session >nul 2>&1
if errorlevel 1 (
  echo [!] 需要管理员权限注册计划任务。
  echo     请右键本文件 - 以管理员身份运行。
  echo.
  pause
  exit /b 1
)

set "PY="
for %%P in (
  "%LocalAppData%\Programs\Python\Python313\python.exe"
  "%LocalAppData%\Programs\Python\Python312\python.exe"
  "%LocalAppData%\Programs\Python\Python311\python.exe"
  "%ProgramFiles%\Python313\python.exe"
  "%ProgramFiles%\Python312\python.exe"
) do (
  if exist %%P if not defined PY set "PY=%%~P"
)
if not defined PY (
  where python >nul 2>nul && set "PY=python"
)
if not defined PY (
  echo [!] 没找到 Python，请先装 Python 3.8+
  pause
  exit /b 1
)

set "TASKNAME=XiaobingWatchdog_Boot"
set "TASKNAME2=XiaobingWatchdog_5min"
set "SCRIPT=%cd%\server\start_daemon.py"

echo 找到 Python : %PY%
echo 守护脚本   : %SCRIPT%
echo.
echo 正在注册计划任务（开机自启 + 每 5 分钟自愈）…

schtasks /delete /tn "%TASKNAME%" /f >nul 2>&1
schtasks /delete /tn "%TASKNAME2%" /f >nul 2>&1

schtasks /create /tn "%TASKNAME%" /sc ONSTART /ru "%USERNAME%" /rl HIGHEST /f /tr "\"%PY%\" \"%SCRIPT%\" --ensure" >nul 2>&1
if errorlevel 1 (
  echo [!] 开机自启任务注册失败，尝试退化为当前用户任务…
  schtasks /create /tn "%TASKNAME%" /sc ONSTART /f /tr "\"%PY%\" \"%SCRIPT%\" --ensure"
) else (
  echo   [OK] 开机自启已注册
)

schtasks /create /tn "%TASKNAME2%" /sc MINUTE /mo 5 /f /tr "\"%PY%\" \"%SCRIPT%\" --ensure" >nul 2>&1
if errorlevel 1 (
  echo   [!] 5 分钟自愈任务注册失败
) else (
  echo   [OK] 每 5 分钟自愈已注册
)

echo.
echo 立即执行一次自愈检查…
"%PY%" "%SCRIPT%" --ensure

echo.
echo ============================================
echo   完成！现在：
echo    - 开机自动起服务
echo    - 每 5 分钟自动补缺，服务掉了会自己回来
echo    - 想卸载：以管理员运行 卸载开机自启.bat
echo ============================================
echo.
pause
