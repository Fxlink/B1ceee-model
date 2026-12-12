@echo off
chcp 936 >nul
title 卸载后台服务（取消计划任务）
cd /d "%~dp0.."

echo ============================================
echo  停止并卸载小冰量化后台服务计划任务（含遗留旧任务）
echo ============================================
python server\install_autostart.py --uninstall
if errorlevel 1 (
  echo.
  echo [失败] 卸载未完成，请到任务计划程序手动删除残留任务。
  pause
  exit /b 1
)
echo.
echo [完成] 服务计划任务已卸载。数据库（PG）与数据文件保留。
pause
