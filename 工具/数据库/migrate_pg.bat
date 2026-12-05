@echo off
rem Migrate existing JSON data into PostgreSQL (idempotent, safe to re-run).
set "ROOT=%~dp0..\.."
for %%I in ("%ROOT%") do set "ROOT=%%~fI"
cd /d "%ROOT%"
call "%~dp0pg_start.bat"
if errorlevel 1 goto :fail
echo.
python "%ROOT%\server\migrate_to_pg.py" %*
if errorlevel 1 goto :fail
echo.
echo [pg] done.
pause
exit /b 0

:fail
echo [pg] failed. Check pg.log and server\server.conf.
pause
exit /b 1
