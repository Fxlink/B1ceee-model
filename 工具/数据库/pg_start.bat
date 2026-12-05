@echo off
rem Start portable PostgreSQL (port 5433) and make sure db/schema exist.
rem No admin required. Looks for pgsql in:
rem   <project>\pg\pgsql              (works on server and dev)
rem   D:\B1ceee\pg\pgsql              (current dev machine)
rem or set WORKBENCH_PGROOT to the pgsql folder.
setlocal enabledelayedexpansion

set "ROOT=%~dp0..\.."
for %%I in ("%ROOT%") do set "ROOT=%%~fI"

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
if errorlevel 1 (
  echo [pg] starting ...
  "%PGROOT%\bin\pg_ctl.exe" -D "%PGDATA%" -l "%PGDATA%\..\pg.log" -o "-p 5433" start
  timeout /t 5 >nul
) else (
  echo [pg] already running
)

"%PGROOT%\bin\psql.exe" -p 5433 -U postgres -h 127.0.0.1 -d xiaobing -c "select 1" >nul 2>&1
if errorlevel 1 (
  echo [pg] creating database xiaobing ...
  "%PGROOT%\bin\createdb.exe" -p 5433 -U postgres -h 127.0.0.1 xiaobing
  "%PGROOT%\bin\psql.exe" -p 5433 -U postgres -h 127.0.0.1 -d xiaobing -f "%ROOT%\sql\schema.sql"
)

"%PGROOT%\bin\psql.exe" -p 5433 -U postgres -h 127.0.0.1 -d xiaobing -tc "select count(*) from holdings" >nul 2>&1
if errorlevel 1 (
  echo [pg] schema missing, applying sql\schema.sql ...
  "%PGROOT%\bin\psql.exe" -p 5433 -U postgres -h 127.0.0.1 -d xiaobing -f "%ROOT%\sql\schema.sql"
)

echo [pg] ready: 127.0.0.1:5433 db=xiaobing
endlocal
