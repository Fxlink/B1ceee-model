@echo off
chcp 65001 >nul
title 安装后台采集（开机自动运行）
cd /d "%~dp0.."

rem ============================================================
rem  把采集器放进「启动」文件夹，以后每次开机自动在后台记账。
rem  不需要管理员权限，不写注册表，只往启动文件夹放两个文件：
rem      StockWorkbench-LiveCollector.vbs   （启动器）
rem      workbench_path.txt                 （告诉它工作台在哪）
rem  想取消：双击「卸载后台采集.bat」
rem ============================================================

echo ============================================
echo   后台采集 · 开机自启安装
echo ============================================
echo.

set "STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
set "VBS=%~dp0启动实盘采集_静默.vbs"

if not exist "%VBS%" (
  echo   [!] 找不到「启动实盘采集_静默.vbs」，安装包可能不完整。
  echo.
  pause
  exit /b 1
)

rem ---- 1. 检查 Node.js ----
set "NODE="
where node >nul 2>nul && set "NODE=node"
if not defined NODE (
  for %%P in (
    "D:\Tools\nodejs\node.exe"
    "%ProgramFiles%\nodejs\node.exe"
    "%ProgramFiles(x86)%\nodejs\node.exe"
    "%LocalAppData%\Programs\nodejs\node.exe"
    "%AppData%\nvm\current\node.exe"
  ) do (
    if exist %%P set "NODE=%%~P"
  )
)
if not defined NODE (
  echo   [!] 没找到 Node.js，装好再回来。
  echo       下载 https://nodejs.org/zh-cn   选 LTS，一路下一步。
  echo.
  pause
  exit /b 1
)
echo   [1/3] Node.js  : %NODE%

rem ---- 2. 现在先启动一次 ----
echo   [2/3] 正在启动采集器…
wscript.exe "%VBS%"
timeout /t 4 >nul
if exist "data\live\status.json" (
  echo         已启动，记录文件已生成
) else (
  echo         [!] 没看到记录文件，请改用「启动实盘采集.bat」看报错信息
)

rem ---- 3. 放进启动文件夹 ----
echo   [3/3] 注册开机自启…
if not exist "%STARTUP%" mkdir "%STARTUP%" >nul 2>nul
copy /y "%VBS%" "%STARTUP%\StockWorkbench-LiveCollector.vbs" >nul
if errorlevel 1 (
  echo         [!] 复制失败，可手动把「启动实盘采集_静默.vbs」拖进
  echo             开始菜单 → 运行 → 输入 shell:startup 打开的文件夹
) else (
  rem 告诉启动文件夹里那份 vbs：真正的工作台目录在哪。
  rem 注意：必须切回系统默认代码页(936)再写，否则中文路径会被写成 UTF-8，
  rem       而 VBS 是按系统 ANSI 读的，读出来就是乱码。
  chcp 936 >nul
  > "%STARTUP%\workbench_path.txt" echo %CD%\
  chcp 65001 >nul
  echo         已放入启动文件夹：%STARTUP%
)

echo.
echo ============================================
echo   装好了。
echo   以后每次开机，采集器会在后台自动运行：
echo     · 每个交易日 09:25 记录当天可买的票
echo     · 15:02 收盘后自动结算
echo     · 次日 09:31 补结算封板票
echo   打开工作台 → 左侧「实盘跟踪」看累计胜率。
echo.
echo   电脑关机 / 睡眠时段不会采集，醒来后会自动补当天的。
echo   取消：双击「卸载后台采集.bat」
echo ============================================
echo.
pause
