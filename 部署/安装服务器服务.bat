@echo off
chcp 936 >nul
title 安装后台服务（开机自启 + 看门狗）
cd /d "%~dp0.."

echo ============================================
echo  注册小冰量化服务计划任务（开机启动 + 5 分钟看门狗）
echo ============================================
python server\install_autostart.py
if errorlevel 1 (
  echo.
  echo [失败] 计划任务注册未成功，请到任务计划程序查看。
  pause
  exit /b 1
)
echo.
echo [完成] 已注册：XiaobingService_Boot（开机）、XiaobingService_Watchdog（5 分钟补位）
pause
