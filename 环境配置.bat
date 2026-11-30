@echo off
chcp 936 >nul
title 小冰模型 · 环境配置
cd /d "%~dp0"

rem ============================================================
rem  环境配置：自动检测并安装 Python + Node.js
rem    - 已安装：显示版本，跳过
rem    - 未安装：自动从国内镜像下载并静默安装
rem  下载源：华为云镜像（国内快，避免官网超时）
rem ============================================================

set "NEED_RESTART="

echo.
echo ============================================
echo   小冰模型 · 环境配置
echo ============================================
echo.

rem ---------- 检测 Python ----------
call :find_py
if defined PY (
  echo   [OK] Python 已安装：%PY%
  for /f "tokens=2" %%V in ('"%PY%" --version 2^>^&1') do echo        版本：Python %%V
) else (
  echo   [..] 未检测到 Python，准备安装 Python 3.12…
  call :install_python
  if errorlevel 1 (
    echo   [!!] Python 安装失败。请手动下载安装（勾选 Add to PATH）：
    echo        https://mirrors.huaweicloud.com/python/3.12.8/python-3.12.8-amd64.exe
  ) else (
    echo   [OK] Python 安装完成
    set "NEED_RESTART=1"
  )
)
echo.

rem ---------- 检测 Node.js ----------
call :find_node
if defined NODE (
  echo   [OK] Node.js 已安装：%NODE%
  for /f "delims=" %%V in ('"%NODE%" --version 2^>^&1') do echo        版本：%%V
) else (
  echo   [..] 未检测到 Node.js，准备安装 Node.js LTS…
  call :install_node
  if errorlevel 1 (
    echo   [!!] Node.js 安装失败。请手动下载安装：
    echo        https://mirrors.huaweicloud.com/nodejs/v22.23.5/node-v22.23.5-x64.msi
  ) else (
    echo   [OK] Node.js 安装完成
    set "NEED_RESTART=1"
  )
)
echo.

rem ---------- 复检 ----------
call :find_py
call :find_node
echo ============================================
if defined PY ( echo   Python : [OK] ) else ( echo   Python : [缺失] )
if defined NODE ( echo   Node.js: [OK] ) else ( echo   Node.js: [缺失] )
echo ============================================
echo.

if defined PY if defined NODE (
  echo   环境就绪 [OK]  下一步：双击「一键部署.bat」开始部署
  echo.
  if defined NEED_RESTART (
    echo   提示：本次刚安装完，若后续命令找不到 python/node，
    echo   请关闭本窗口后重新打开一个新的命令窗口再继续。
  )
) else (
  echo   [!] 仍有组件缺失，请根据上面提示手动安装后重试。
)
echo.
pause
exit /b 0


rem ============================================================
rem  子程序：查找 Python
rem ============================================================
:find_py
set "PY="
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
rem  子程序：查找 Node.js
rem ============================================================
:find_node
set "NODE="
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


rem ============================================================
rem  子程序：下载文件（通用，带重试）
rem ============================================================
rem ============================================================
rem  子程序：下载文件（通用，带重试）
rem  优先用 PowerShell（Server 2016 必带），curl 作兜底
rem ============================================================
:do_download
set "DL_RETRY=0"
:dl_loop
set /a DL_RETRY+=1
echo        尝试下载（第 %DL_RETRY% 次，约 30MB，请稍候）…
set "DL_PS=1"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ProgressPreference='SilentlyContinue'; try { Invoke-WebRequest -Uri '%DL_URL%' -OutFile '%INSTALLER%' -UseBasicParsing -TimeoutSec 180 } catch { exit 1 }"
if errorlevel 1 set "DL_PS=0"
if "%DL_PS%"=="1" goto :dl_check
rem PowerShell 失败，尝试 curl 兜底
curl -L --connect-timeout 20 --max-time 300 -o "%INSTALLER%" "%DL_URL%" >nul 2>nul

:dl_check
if not exist "%INSTALLER%" goto :dl_retry
for %%S in ("%INSTALLER%") do if %%~zS LSS 1000000 goto :dl_retry
echo        下载完成
exit /b 0

:dl_retry
if %DL_RETRY% GEQ 3 goto :dl_fail
echo        下载失败，3 秒后重试…
ping -n 4 127.0.0.1 >nul
goto :dl_loop

:dl_fail
echo        [!!] 下载失败。请检查网络，或手动下载后双击安装：
echo             %DL_URL%
exit /b 1


rem ============================================================
rem  子程序：自动安装 Python（静默，加入 PATH）
rem ============================================================
:install_python
set "INSTALLER=%TEMP%\python-3.12.8-amd64.exe"
set "DL_URL=https://mirrors.huaweicloud.com/python/3.12.8/python-3.12.8-amd64.exe"
echo        从华为云镜像下载 Python 3.12.8…
call :do_download
if errorlevel 1 exit /b 1
echo        静默安装 Python（约 1-2 分钟，请稍候）…
"%INSTALLER%" /quiet InstallAllUsers=0 PrependPath=1 Include_test=0
set "RC=%ERRORLEVEL%"
del "%INSTALLER%" >nul 2>nul
exit /b %RC%


rem ============================================================
rem  子程序：自动安装 Node.js LTS（静默）
rem ============================================================
:install_node
set "INSTALLER=%TEMP%\node-v22.23.5-x64.msi"
set "DL_URL=https://mirrors.huaweicloud.com/nodejs/v22.23.5/node-v22.23.5-x64.msi"
echo        从华为云镜像下载 Node.js v22.23.5…
call :do_download
if errorlevel 1 exit /b 1
echo        静默安装 Node.js（约 1-2 分钟，请稍候）…
msiexec /i "%INSTALLER%" /qn /norestart
set "RC=%ERRORLEVEL%"
del "%INSTALLER%" >nul 2>nul
exit /b %RC%
