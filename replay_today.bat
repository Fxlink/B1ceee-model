@echo off
cd /d "%~dp0"
echo ============================================
echo   B1ceee - replay today's four-account ledger
echo ============================================
echo.
where node >nul 2>nul
if errorlevel 1 (
  echo [FAIL] node not found. Install Node.js first.
  pause
  exit /b 1
)
echo Replaying minute data, please wait 10-30s ...
echo.
node server\auto_track_once.js
if errorlevel 1 (
  echo.
  echo [FAIL] replay script error. Send the log above to the assistant.
  pause
  exit /b 1
)
echo.
echo Done. Open "B1ceee - four accounts" in browser, press Ctrl+F5.
echo Expect: xiaobing 2 lots at 10 pct with recTime 09:30; zhuangzhu adds today's triggered names, 10 pct each.
echo.
pause
