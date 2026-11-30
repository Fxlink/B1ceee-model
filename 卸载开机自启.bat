@echo off
chcp 936 >nul
title 小冰第一步 · 卸载服务自愈看门狗
cd /d "%~dp0"

echo 正在卸载服务看门狗计划任务…
schtasks /delete /tn "XiaobingWatchdog_Boot" /f 2>&1
schtasks /delete /tn "XiaobingWatchdog_5min" /f 2>&1
echo.
echo 已卸载。服务本身仍在运行，只是不再开机自启/定时自愈。
pause
