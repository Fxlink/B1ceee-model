@echo off
chcp 936 >nul
title Xiaobing - Access Diagnostic
cd /d "%~dp0"

echo ============================================
echo   Xiaobing - Access Diagnostic / Fix
echo ============================================
echo.

set "PY="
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
if not defined PY (
  echo   [!] Python not found.
  pause
  exit /b 1
)

"%PY%" check_access.py

echo.
pause
exit /b 0
