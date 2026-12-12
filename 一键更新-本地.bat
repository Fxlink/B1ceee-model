@echo off
setlocal EnableDelayedExpansion
chcp 936 >nul
title 小冰模型 · 本地更新（用 deploy_in 里的安装包）
cd /d "%~dp0"

rem ============================================================
rem  本地更新：全程不联网，不查 GitHub、不查 CDN。
rem    1) 只认 deploy_in\ 里的安装包（多个包时 deploy.py 按包内 VERSION 挑最高）
rem    2) 校验整包 SHA256
rem    3) 备份当前代码 → 保留 data\ 与 server\server.conf 不动
rem    4) 停服务 → 覆盖安装 → 启动 → 健康检查，失败自动回滚
rem
rem  兼容说明：如果服务器上的 deploy.py 还是旧版（不认识 local 命令），
rem  本脚本会自动改用旧版支持的 update --from 把这一次升级做完。
rem  装完之后 deploy.py 就升级了，之后每次都走 local 这条干净路径。
rem ============================================================

echo ============================================
echo   小冰模型 · 本地更新（不联网）
echo ============================================
echo.

set "PY="
call :detect_py
if not defined PY (
  echo.
  echo   [!] 未检测到 Python。请先运行「一键部署.bat」安装环境。
  echo.
  pause
  exit /b 1
)
echo   Python : %PY%
echo.

if not exist "deploy_in\*.zip" if not exist "*.zip" (
  echo   [!] 没有找到安装包。
  echo.
  echo       请把升级包（例如 xiaobing-v2.2.0.zip）复制到：
  echo       %~dp0deploy_in\
  echo.
  echo       然后再双击本文件。
  echo.
  pause
  exit /b 1
)

"%PY%" deploy.py local
set "RC=!ERRORLEVEL!"

rem  RC=2 说明 deploy.py 不认识 local（旧版 argparse 报错），走兼容路径
if !RC! GEQ 2 (
  echo.
  echo   [i] 当前 deploy.py 还是旧版本，不认识 local 命令。
  echo       改用旧版支持的 update --from 把这一次升级做完…
  set "PKG="
  for %%Z in (deploy_in\*.zip) do set "PKG=%%Z"
  if not defined PKG for %%Z in (*.zip) do set "PKG=%%Z"
  if defined PKG (
    echo       使用安装包：!PKG!
    echo.
    "%PY%" deploy.py update --from "!PKG!"
    set "RC=!ERRORLEVEL!"
  ) else (
    echo   [!] 仍未找到可用的安装包。
  )
)

echo.
echo ============================================
if "!RC!"=="0" (
  echo   本地更新完成 [OK]
  echo.
  "%PY%" deploy.py status
) else (
  echo   本地更新失败或已回滚（错误码 !RC!），请看上方日志。
  echo   回滚：python deploy.py rollback
)
echo ============================================
echo.
pause
exit /b !RC!
rem ---------- 探测 Python ----------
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
