@echo off
chcp 65001 >nul
title 卸载后台采集
cd /d "%~dp0.."

echo ============================================
echo   后台采集 · 卸载
echo ============================================
echo.

set "STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"

echo   [1/2] 移除开机自启…
if exist "%STARTUP%\StockWorkbench-LiveCollector.vbs" (
  del /f /q "%STARTUP%\StockWorkbench-LiveCollector.vbs" >nul 2>nul
  echo         已删除启动文件夹里的启动器
) else (
  echo         启动文件夹里没有找到（可能本来就没装）
)
if exist "%STARTUP%\workbench_path.txt" del /f /q "%STARTUP%\workbench_path.txt" >nul 2>nul

echo   [2/2] 停止正在运行的采集器…
rem 从心跳文件里取 pid，再按 pid 结束。取不到就当没在跑。
set "PID="
if exist "data\live\status.json" (
  for /f "tokens=2 delims=:, " %%a in ('findstr "pid" "data\live\status.json"') do (
    if not defined PID set "PID=%%a"
  )
)
if defined PID (
  taskkill /PID %PID% /F >nul 2>nul
  if errorlevel 1 (
    echo         进程 %PID% 已经不在运行了
  ) else (
    echo         已停止采集进程 PID %PID%
  )
) else (
  echo         没有找到心跳文件，采集器可能没在运行
)

echo.
echo ============================================
echo   已卸载。历史记录不会被删除：
echo     data\live\signals.jsonl
echo     data\live\results.jsonl
echo   想重新开启，双击「安装后台采集.bat」即可，历史会接着累积。
echo ============================================
echo.
pause
