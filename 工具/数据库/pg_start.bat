@echo off
chcp 936 >nul
rem 启动便携版 PostgreSQL（默认端口 5433），并做归属校验/schema 兜底。
rem 只认本目录的 pg\pgsql + pg\data 这一套实例，绝不碰任何已有数据库：
rem   - 不注册 Windows 服务、不改注册表、不改系统 PATH
rem   - 端口 5433 已被别的实例占用，直接停下，绝不往别人库里写
rem   - 起库走计划任务（SYSTEM、无窗口、开机自启），关掉 cmd 窗口不影响数据库
setlocal enabledelayedexpansion

set "ROOT=%~dp0..\.."
for %%I in ("%ROOT%") do set "ROOT=%%~fI"

set "PGPORT=%WORKBENCH_PGPORT%"
if not defined PGPORT set "PGPORT=5433"
if exist "%ROOT%\server\server.conf" (
  for /f "usebackq tokens=1,* delims==" %%A in (`findstr /b "PG_PORT=" "%ROOT%\server\server.conf" 2^>nul`) do set "PGPORT=%%B"
)

set "PGROOT=%WORKBENCH_PGROOT%"
if not defined PGROOT if exist "%ROOT%\pg\pgsql\bin\pg_ctl.exe" set "PGROOT=%ROOT%\pg\pgsql"
if not defined PGROOT if exist "D:\B1ceee\pg\pgsql\bin\pg_ctl.exe" set "PGROOT=D:\B1ceee\pg\pgsql"
if not defined PGROOT (
  echo [pg] pgsql folder not found. Set WORKBENCH_PGROOT or put it at %ROOT%\pg\pgsql
  exit /b 1
)

set "PGDATA=%WORKBENCH_PGDATA%"
if not defined PGDATA if exist "%ROOT%\pg\data\PG_VERSION" set "PGDATA=%ROOT%\pg\data"
if not defined PGDATA if exist "D:\B1ceee\pg\data\PG_VERSION" set "PGDATA=D:\B1ceee\pg\data"
if not defined PGDATA (
  echo [pg] data folder not found. Run initdb first:
  echo      "%PGROOT%\bin\initdb.exe" -D "%ROOT%\pg\data" -U postgres -A trust -E UTF8 --locale=C
  exit /b 1
)

"%PGROOT%\bin\pg_ctl.exe" -D "%PGDATA%" status >nul 2>&1
if not errorlevel 1 goto :running

rem 端口被别人的实例占用就停下，绝不把库表写进别人的实例
netstat -ano | findstr /r /c:":%PGPORT%[^0-9]" >nul 2>&1
if not errorlevel 1 (
  echo [pg] 端口 %PGPORT% 已被别的实例占用。为不影响别人的数据库，本次不启动、也不建库。
  echo       想换端口：设环境变量 WORKBENCH_PGPORT=5499，并在 server\server.conf 里设 PG_PORT=5499
  endlocal & exit /b 1
)

echo [pg] starting in background ...
set "TASK=XiaobingPG_Boot"
schtasks /query /tn "%TASK%" >nul 2>&1
if errorlevel 1 (
  schtasks /create /tn "%TASK%" /tr "\"%ROOT%\工具\数据库\pg_boot.bat\"" /sc onstart /ru SYSTEM /rl highest /f >nul 2>&1
)
schtasks /run /tn "%TASK%" >nul 2>&1
if errorlevel 1 (
  echo       计划任务不可用（需要管理员），改用隐藏窗口启动...
  wscript //nologo "%ROOT%\工具\数据库\pg_hidden.vbs" "%PGROOT%\bin\pg_ctl.exe" "%PGDATA%" "%PGPORT%" "%ROOT%\pg\pg.log"
)

rem 等库真正可用（最多约 40 秒），不用固定 sleep
set /a _WAIT=0
:wait_loop
set /a _WAIT+=1
"%PGROOT%\bin\psql.exe" -h 127.0.0.1 -p %PGPORT% -U postgres -d postgres -tAc "select 1" >nul 2>&1 <nul
if not errorlevel 1 goto :started
if %_WAIT% GEQ 20 goto :start_fail
ping -n 3 127.0.0.1 >nul
goto :wait_loop

:start_fail
"%PGROOT%\bin\pg_ctl.exe" -D "%PGDATA%" status >nul 2>&1
if errorlevel 1 (
  echo [pg] 启动失败，日志：%ROOT%\pg\pg.log
  echo       为不影响别人写的库，本次不建库、不建表。
  endlocal & exit /b 1
)
goto :db_ready

:started
echo [pg] 已在后台启动（关掉这个窗口不会停库）

:running
if not defined _WAIT echo [pg] already running

:db_ready
rem 归属校验：端口上那个实例的 data_directory 必须就是本目录的 pg\data
rem 否则说明端口上是别人的库，绝不往下建库建表
set "TMPD=%TEMP%\xb_pgdir.txt"
"%PGROOT%\bin\psql.exe" -h 127.0.0.1 -p %PGPORT% -U postgres -d postgres -tAc "show data_directory" > "%TMPD%" 2>nul <nul
set "REMOTE_DATA="
if exist "%TMPD%" set /p REMOTE_DATA=<"%TMPD%"
if exist "%TMPD%" del "%TMPD%" >nul 2>&1
if not defined REMOTE_DATA goto :create_db
set "RD=!REMOTE_DATA:/=\!"
set "PD=!PGDATA:/=\!"
if /i "!RD!"=="!PD!" goto :create_db
echo [pg] 端口 %PGPORT% 上的数据库不是本目录实例（data_directory=!REMOTE_DATA!）。
echo       为不影响别人的数据库，本次不建库、也不建表。
echo       想换端口：设环境变量 WORKBENCH_PGPORT=5499，并在 server\server.conf 里设 PG_PORT=5499
endlocal & exit /b 1

:create_db
"%PGROOT%\bin\psql.exe" -h 127.0.0.1 -p %PGPORT% -U postgres -d xiaobing -c "select 1" >nul 2>&1 <nul
if errorlevel 1 (
  echo [pg] creating database xiaobing ...
  "%PGROOT%\bin\createdb.exe" -h 127.0.0.1 -p %PGPORT% -U postgres xiaobing <nul
  "%PGROOT%\bin\psql.exe" -h 127.0.0.1 -p %PGPORT% -U postgres -d xiaobing -f "%ROOT%\sql\schema.sql" <nul
)

"%PGROOT%\bin\psql.exe" -h 127.0.0.1 -p %PGPORT% -U postgres -d xiaobing -tc "select count(*) from holdings" >nul 2>&1 <nul
if errorlevel 1 (
  echo [pg] schema missing, applying sql\schema.sql ...
  "%PGROOT%\bin\psql.exe" -h 127.0.0.1 -p %PGPORT% -U postgres -d xiaobing -f "%ROOT%\sql\schema.sql" <nul
)

echo [pg] ready: 127.0.0.1:%PGPORT% db=xiaobing
endlocal
exit /b 0
