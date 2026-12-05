@echo off
chcp 936 >nul
title 小冰模型 · 一键部署
cd /d "%~dp0"

rem ============================================================
rem  运维人员只需要双击这一个文件，全程自动完成：
rem    1) 检测/安装运行环境（Python + Node.js，缺哪个自动装哪个）
rem    2) 有本地安装包 → 离线部署；没有 → 尝试在线更新（失败自动降级本地包）
rem    3) 解压 → 校验 → 备份 → 启动 → 健康检查，失败自动回滚
rem  完成后服务在后台静默运行，内网电脑直接访问 http://<服务器IP>:8765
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
  echo   检测到运行环境不完整，自动安装中…
  echo ============================================
  echo.
  if exist "工具\环境配置.bat" (
    call "工具\环境配置.bat"
  ) else (
    echo   [!] 未找到「环境配置.bat」，请手动安装 Python 和 Node.js：
    echo        Python：https://www.python.org/downloads/  ^(勾选 Add to PATH^)
    echo        Node.js：https://nodejs.org/
    echo.
    pause
    exit /b 1
  )
  rem 装完重新探测（用已知安装路径，不依赖 PATH 刷新）
  set "PY="
  call :detect_py
  set "NODE="
  call :detect_node
)

if not defined PY (
  echo.
  echo   [!] Python 仍未就绪。请关闭本窗口重新打开后再试（让 PATH 生效）。
  echo.
  pause
  exit /b 1
)

echo ============================================
echo   小冰模型 · 一键部署
echo ============================================
echo   Python : %PY%
if defined NODE ( echo   Node.js: %NODE% ) else ( echo   Node.js: [未检测到，采集器可能无法自动更新] )
echo.

rem ---------- 智能选择安装包 ----------
rem  优先 deploy_in\*.zip；其次当前目录下的 *.zip（用户手动放进来也能识别）
set "PKG="
if exist "deploy_in\*.zip" (
  for %%Z in (deploy_in\*.zip) do if not defined PKG set "PKG=%%Z"
)
if not defined PKG (
  for %%Z in (*.zip) do if not defined PKG set "PKG=%%Z"
)

if defined PKG (
  echo   检测到本地安装包：%PKG%
  echo   开始离线部署…
  "%PY%" deploy.py deploy --from "%PKG%"
) else (
  echo   未检测到本地安装包，尝试在线拉取最新版本…
  echo   ^(在线不可达时会自动改用本地包，不会卡死^)
  "%PY%" deploy.py update
)

set "RC=%ERRORLEVEL%"
echo.
echo ============================================
if "%RC%"=="0" (
  echo   部署完成 [OK]
  echo.
  echo   [i] 正在放行防火墙 8765 端口（供内网访问）…
  powershell -ExecutionPolicy Bypass -File "部署\防火墙放行.ps1" -RemoteAddress 192.168.60.0/24,10.0.0.0/8,172.16.0.0/12 >nul 2>nul
  echo   [i] 防火墙已处理（若被拦截请以管理员身份重跑本脚本）
  echo.
  echo   内网访问：http://^<服务器IP^>:8765
) else (
  echo   部署失败或已回滚，请查看上方日志（错误码 %RC%）
)
echo   查看状态：python deploy.py status
echo   回滚：    python deploy.py rollback
echo ============================================
echo.
pause
exit /b %RC%


rem ============================================================
rem  子程序：探测 Python（候选路径 + where 兜底）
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
rem  子程序：探测 Node.js（候选路径 + where 兜底）
rem ============================================================
:detect_node
for %%N in (
  "%ProgramFiles%
odejs
ode.exe"
  "%ProgramFiles(x86)%
odejs
ode.exe"
) do (
  if exist %%N if not defined NODE set "NODE=%%~N"
)
if not defined NODE (
  where node >nul 2>nul && set "NODE=node"
)
exit /b 0
