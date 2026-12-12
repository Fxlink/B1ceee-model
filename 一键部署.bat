@echo off
chcp 936 >nul
title 小冰模型 一键部署
cd /d "%~dp0"

rem ============================================================
rem  管理员只需要双击一个文件就能全自动化：
rem    1) 检测/安装运行环境 Python + Node.js（缺什么自动装什么）
rem    2) 本地有安装包则覆盖升级，没有则用当前源码（失败自动回滚）
rem    3) 解压 -> 校验 -> 备份 -> 合并 data -> 覆盖安装 -> 启动 -> 健康检查
rem  装完以后浏览器默认打开工作台，直接访问 http://<本机IP>:8765
rem ============================================================

set "NEED_ENV=0"

rem ---------- 探测 Python ----------
set "PY="
call :detect_py
if not defined PY set "NEED_ENV=1"

rem ---------- 探测 Node ----------
set "NODE="
call :detect_node
if not defined NODE set "NEED_ENV=1"

rem ---------- 缺环境则自动安装 ----------
if "%NEED_ENV%"=="1" (
  echo.
  echo ============================================
  echo   检测到运行环境缺失，自动安装中
  echo ============================================
  echo.
  if exist "工具\环境配置.bat" (
    call "工具\环境配置.bat"
  ) else (
    echo   [!] 未找到 环境配置.bat，请手动安装 Python 与 Node.js：
    echo        Python: https://www.python.org/downloads/  ^(勾选 Add to PATH^)
    echo        Node.js: https://nodejs.org/
    echo.
    pause
    exit /b 1
  )
  rem  刷新环境变量（刚装完不重扫 PATH 找不到）
  set "PY="
  call :detect_py
  set "NODE="
  call :detect_node
)

if not defined PY (
  echo.
  echo   [!] Python 仍未检测到，请关闭本窗口重开，再点一次本文件。
  echo.
  pause
  exit /b 1
)

echo ============================================
echo   小冰模型 一键部署
echo ============================================
echo   Python : %PY%
if defined NODE ( echo   Node.js: %NODE% ) else ( echo   Node.js: [未检测到，采集功能可能不可用] )
echo.

rem ---------- 选安装包 ----------
rem  优先 deploy_in\*.zip，其次当前目录的 *.zip；没有包则走源码安装
rem  环境安装包用 deploy.py 按目录内 VERSION 取版本，避免版本对不上
set "HASPKG=0"
if exist "deploy_in\*.zip" set "HASPKG=1"
if exist "*.zip" set "HASPKG=1"

if "%HASPKG%"=="1" (
  echo   检测到增量安装包，开始部署...
  "%PY%" deploy.py deploy
) else (
  echo   未检测到增量安装包，使用当前源码部署。
  echo   ^(增量包平时自动部署更新；手动解压全量包后再用^)
  "%PY%" deploy.py update
)

set "RC=%ERRORLEVEL%"
echo.
echo ============================================
if "%RC%"=="0" (
  echo   部署完成 [OK]
  echo.
  echo   [i] 配置防火墙放行 8765 端口...
  powershell -ExecutionPolicy Bypass -File "部署\防火墙放行.ps1" -RemoteAddress 192.168.60.0/24,10.0.0.0/8,172.16.0.0/12 >nul 2>nul
  echo   [i] 注册开机自启计划任务（服务 + 5 分钟看门狗）...
  "%PY%" server\install_autostart.py
  echo.
  echo   工作台地址：http://^<本机IP^>:8765
) else (
  echo   部署失败 [已按版本自动回滚]，请查看日志，错误码 %RC%。
)
echo   查看状态：python deploy.py status
echo   手动回滚：python deploy.py rollback
echo ============================================
echo.
pause
exit /b %RC%


rem ============================================================
rem  探测 Python 可选路径 + where 兜底
rem ============================================================
:detect_py
for %%P in (
  "%ProgramFiles%\Python313\python.exe"
  "%ProgramFiles%\Python312\python.exe"
  "%ProgramFiles%\Python311\python.exe"
  "%ProgramFiles%\Python310\python.exe"
  "%LocalAppData%\Programs\Python\Python313\python.exe"
  "%LocalAppData%\Programs\Python\Python312\python.exe"
  "%LocalAppData%\Programs\Python\Python311\python.exe"
  "%LocalAppData%\Programs\Python\Python310\python.exe"
) do (
  if exist %%P if not defined PY set "PY=%%~P"
)
if not defined PY (
  where python >nul 2>nul && set "PY=python"
)
exit /b 0


rem ============================================================
rem  探测 Node.js 可选路径 + where 兜底
rem ============================================================
:detect_node
for %%N in (
  "%ProgramFiles%\nodejs\node.exe"
  "%ProgramFiles(x86)%\nodejs\node.exe"
) do (
  if exist %%N if not defined NODE set "NODE=%%~N"
)
if not defined NODE (
  where node >nul 2>nul && set "NODE=node"
)
exit /b 0
