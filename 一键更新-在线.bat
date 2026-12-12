@echo off
chcp 936 >nul
title 小冰模型 · 在线更新（GitHub / CDN）
cd /d "%~dp0"

rem ============================================================
rem  在线更新：从 jsDelivr CDN / GitHub raw 拉 release\latest.json，
rem  有更新才下载新包安装；线上版本不高于本地时【什么都不做】。
rem  服务器在内网、连不上外网时请改用「一键更新-本地.bat」。
rem ============================================================

echo ============================================
echo   小冰模型 · 在线更新
echo ============================================
echo.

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

"%PY%" deploy.py update
set "RC=%ERRORLEVEL%"
echo.
echo ============================================
if "%RC%"=="0" (
  echo   在线更新完成 [OK]
  echo.
  "%PY%" deploy.py status
) else if "%RC%"=="2" (
  echo   在线源没有更新的版本，本次未做任何改动。
  echo   要装手上的本地包，请双击「一键更新-本地.bat」。
) else (
  echo   在线更新失败或已回滚（错误码 %RC%）。
  echo   若服务器无法访问外网，请改用「一键更新-本地.bat」。
  echo   回滚：python deploy.py rollback
)
echo ============================================
echo.
pause
exit /b %RC%
rem ---------- 探测 Python ----------
set "PY="
call :detect_py
if not defined PY (
  echo.
  echo   [!] 未检测到 Python。请先运行「一键部署.bat」或「环境配置.bat」安装环境。
  echo.
  pause
  exit /b 1
)
exit /b 0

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
