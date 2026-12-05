@echo off
rem Dump database to <project>\backup\xiaobing_YYYYMMDD_HHMM.dump (pg_dump custom format).
setlocal enabledelayedexpansion
set "ROOT=%~dp0..\.."
for %%I in ("%ROOT%") do set "ROOT=%%~fI"

set "PGROOT=%WORKBENCH_PGROOT%"
if not defined PGROOT if exist "%ROOT%\pg\pgsql\bin\pg_dump.exe" set "PGROOT=%ROOT%\pg\pgsql"
if not defined PGROOT if exist "D:\B1ceee\pg\pgsql\bin\pg_dump.exe" set "PGROOT=D:\B1ceee\pg\pgsql"
if not defined PGROOT (
  echo [pg] pgsql folder not found
  exit /b 1
)
if not exist "%ROOT%\backup" mkdir "%ROOT%\backup"
for /f %%i in ('powershell -NoProfile -Command "Get-Date -Format yyyyMMdd_HHmm"') do set "TS=%%i"
set "OUT=%ROOT%\backup\xiaobing_%TS%.dump"
"%PGROOT%\bin\pg_dump.exe" -p 5433 -U postgres -h 127.0.0.1 -Fc -d xiaobing -f "%OUT%"
if errorlevel 1 (
  echo [pg] backup failed
  exit /b 1
)
for %%A in ("%OUT%") do echo [pg] backup -^> %%~nxA  (%%~zA bytes)
endlocal
