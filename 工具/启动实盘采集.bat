@echo off
chcp 936 >nul
title 实盘采集器（前台，关闭窗口即停止采集）
cd /d "%~dp0.."

rem ============================================================
rem  前台调试用：直接在窗口里跑采集器，便于看日志和排查。
rem  常驻/开机自启由「部署/安装服务器服务.bat」注册的计划任务负责，不用本脚本。
rem ============================================================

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
  echo ============================================
  echo   未找到 Node.js
  echo ============================================
  echo.
  echo  本地采集需要 Node.js；只看盘不跑采集脚本装不装无所谓。
  echo  下载：https://nodejs.org/zh-cn   选 LTS 版本，一路默认安装。
  echo.
  echo  装完再双击本文件。
  echo.
  pause
  exit /b 1
)

echo ============================================
echo   实盘采集器
echo ============================================
echo   Node  : %NODE%
echo   日志  : server\_live.log
echo   记录  : data\live\signals.jsonl / results.jsonl
echo.
echo   每个交易日 9:25 起信号，15:02 结束；注意停牌，股票约 9:31 起才刷新行情。
echo   关闭本窗口或按 Ctrl+C 即停止采集。
echo ============================================
echo.

"%NODE%" server\live_record.js

echo.
echo 采集器已退出。
pause
