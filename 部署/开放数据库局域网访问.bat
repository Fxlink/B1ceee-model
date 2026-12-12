@echo off
setlocal
title XiaoBing - Open PostgreSQL to LAN
cd /d "%~dp0.."

net session >nul 2>&1
if errorlevel 1 (
  echo Requesting administrator rights...
  powershell -NoProfile -Command "try { Start-Process -Verb RunAs -FilePath '%~f0' } catch { exit 1 }"
  if errorlevel 1 (
    echo.
    echo Elevation failed. Right click this file and choose "Run as administrator".
    pause
  )
  exit /b
)

echo Running server\open_pg_lan.ps1 ...
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\server\open_pg_lan.ps1"
set RC=%ERRORLEVEL%
echo.
if not "%RC%"=="0" echo Script returned code %RC% - see messages above.
if "%RC%"=="0" echo All steps OK. You can close this window.
pause
