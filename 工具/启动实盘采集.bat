@echo off
chcp 65001 >nul
title 实盘采集（这个窗口关掉就停止采集）
cd /d "%~dp0.."

rem ============================================================
rem  前台运行版：能看见它在干什么，适合第一次用、排查问题
rem  想静默常驻 → 用「启动实盘采集_静默.vbs」或「安装开机自启.bat」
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
  echo   没找到 Node.js
  echo ============================================
  echo.
  echo  后台采集需要 Node.js（只是用来跑采集脚本，装完就不用管）。
  echo  下载： https://nodejs.org/zh-cn   选 LTS 版本，一路下一步即可。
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
echo   每个交易日 9:25 记信号，15:02 结算；封住涨停的票次日 9:31 用开盘价补结算。
echo   窗口最小化就行，关掉窗口就停止。
echo ============================================
echo.

"%NODE%" server\live_record.js

echo.
echo 采集器已退出。
pause
