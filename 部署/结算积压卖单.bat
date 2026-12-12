@echo off
setlocal
title XiaoBing - settle overdue positions
cd /d "%~dp0.."

set "V="
for /f "delims=" %%v in (VERSION) do set "V=%%v"

echo ============================================
echo   XiaoBing - settle overdue positions
echo   mode : sell-date CLOSE price
echo   ver  : %V%
echo ============================================
echo.

rem Ability check instead of version check: only builds whose settle code
rem understands sameDayOnly/closePrices settle at the sell-date close price.
findstr /C:"sameDayOnly" "server\auto_track_once.js" >nul 2>nul
if errorlevel 1 (
  echo   [!] This build ^(%V%^) still settles at TODAY price, not sell-date close.
  echo       Run the one-click update in the app root first, then re-run this file.
  echo.
  pause
  exit /b 1
)

node server\auto_track_once.js --settle-only
set RC=%ERRORLEVEL%
echo.
if not "%RC%"=="0" echo FAILED, exit code %RC%
if "%RC%"=="0" echo OK - each closed position is listed above
echo If you see pendingClose lines, the workbench service was unreachable;
echo start it and run this file again.
echo.
pause
exit /b %RC%
