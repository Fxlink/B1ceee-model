@echo off
chcp 936 >nul
title 小冰模型 · 一键更新
cd /d "%~dp0"

rem ============================================================
rem  这里是入口，真正的活儿交给下面两个文件：
rem    一键更新-本地.bat   只用 deploy_in\ 里的包（推荐，内网可用，默认）
rem    一键更新-在线.bat   从 GitHub / CDN 拉最新包（要能上网）
rem  v2.3.18 起把「本地」设为默认并排在前面：服务器常处内网/弱网，
rem  在线拉 6MB 包经常超时（jsDelivr 的 read operation timed out）。
rem  只有 deploy_in 里没有包、或想要比本地包更新的版本时，才选在线。
rem ============================================================

echo ============================================
echo   小冰模型 · 一键更新
echo ============================================
echo.
echo   [1] 本地更新   只用 deploy_in\ 里的安装包（推荐、默认、不联网）
echo   [2] 在线更新   从 GitHub / CDN 下载最新包（需要能上外网）
echo.

choice /c 12 /n /t 20 /d 1 /m "  请选择（20 秒不选默认 1 本地更新）："
if errorlevel 2 (
  call "%~dp0一键更新-在线.bat"
) else (
  call "%~dp0一键更新-本地.bat"
)
exit /b %ERRORLEVEL%
