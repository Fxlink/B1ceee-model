@echo off
chcp 936 >nul
rem 真正起库的脚本：由计划任务 XiaobingPG_Boot 以 SYSTEM 身份静默执行，
rem 或由 pg_hidden.vbs 在隐藏窗口里调用。这里不做任何交互、不弹窗。
setlocal
set "ROOT=%~dp0..\.."
for %%I in ("%ROOT%") do set "ROOT=%%~fI"

set "PGPORT=5433"
if exist "%ROOT%\server\server.conf" (
  for /f "usebackq tokens=1,* delims==" %%A in (`findstr /b "PG_PORT=" "%ROOT%\server\server.conf" 2^>nul`) do set "PGPORT=%%B"
)
if defined WORKBENCH_PGPORT set "PGPORT=%WORKBENCH_PGPORT%"

set "PGROOT=%ROOT%\pg\pgsql"
if defined WORKBENCH_PGROOT set "PGROOT=%WORKBENCH_PGROOT%"
set "PGDATA=%ROOT%\pg\data"
if defined WORKBENCH_PGDATA set "PGDATA=%WORKBENCH_PGDATA%"

if not exist "%PGROOT%\bin\pg_ctl.exe" exit /b 1
if not exist "%PGDATA%\PG_VERSION" exit /b 1

if not exist "%ROOT%\pg" mkdir "%ROOT%\pg" >nul 2>&1
"%PGROOT%\bin\pg_ctl.exe" -D "%PGDATA%" -l "%ROOT%\pg\pg.log" -o "-p %PGPORT%" -w -t 60 start >nul 2>&1
endlocal
exit /b 0
