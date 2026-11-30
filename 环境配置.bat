@echo off
chcp 936 >nul
title 小冰模型 · 环境配置
cd /d "%~dp0"

rem ============================================================
rem  环境配置：自动检测并安装 Python + Node.js
rem    - 已安装：显示版本，跳过
rem    - 未安装：自动从官方源下载并静默安装
rem  需要联网。安装 Python 时自动勾选「加入 PATH」。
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
    echo   [!!] Python 安装失败，请手动安装：https://www.python.org/downloads/
    echo        安装时务必勾选 "Add python.exe to PATH"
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
    echo   [!!] Node.js 安装失败，请手动安装：https://nodejs.org/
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
rem  子程序：自动安装 Python（静默，加入 PATH）
rem ============================================================
:install_python
set "INSTALLER=%TEMP%\python-3.12.8-amd64.exe"
echo        下载 Python 3.12.8 安装器…
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ProgressPreference='SilentlyContinue'; try { Invoke-WebRequest -Uri 'https://www.python.org/ftp/python/3.12.8/python-3.12.8-amd64.exe' -OutFile '%INSTALLER%' -UseBasicParsing } catch { exit 1 }"
if errorlevel 1 exit /b 1
echo        静默安装 Python（约 1-2 分钟，请稍候）…
"%INSTALLER%" /quiet InstallAllUsers=0 PrependPath=1 Include_test=0
del "%INSTALLER%" >nul 2>nul
exit /b 0


rem ============================================================
rem  子程序：自动安装 Node.js LTS（静默）
rem ============================================================
:install_node
set "INSTALLER=%TEMP%\node-lts-x64.msi"
echo        下载 Node.js LTS 安装器…
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ProgressPreference='SilentlyContinue'; try { Invoke-WebRequest -Uri 'https://nodejs.org/dist/latest-v22.x/node-v22.23.5-x64.msi' -OutFile '%INSTALLER%' -UseBasicParsing } catch { exit 1 }"
if errorlevel 1 exit /b 1
echo        静默安装 Node.js（约 1-2 分钟，请稍候）…
msiexec /i "%INSTALLER%" /qn /norestart
del "%INSTALLER%" >nul 2>nul
exit /b 0
