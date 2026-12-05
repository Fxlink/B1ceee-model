@echo off
rem Migrate existing JSON data into PostgreSQL (idempotent, safe to re-run).
cd /d "%~dp0"
call "%~dp0pg_start.bat"
if errorlevel 1 goto :fail
echo.
python server\migrate_to_pg.py %*
if errorlevel 1 goto :fail
echo.
echo [pg] done.
pause
exit /b 0

:fail
echo [pg] failed. Check pg.log and server\server.conf.
pause
exit /b 1
