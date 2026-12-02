@echo off
setlocal
cd /d "%~dp0"
REM ============================================================
REM  XiaoBing one-step upgrade (v1.14.22)
REM  Upload the new package (xiaobing-vX.Y.Z.zip) to the server,
REM  then run this script. No uninstall needed - files are
REM  overwritten in place, data/ and server.conf are kept, and
REM  the service restarts automatically (auto-rollback on fail).
REM
REM  Usage:
REM    一键升级.bat                          -> newest zip in deploy_in\
REM    一键升级.bat x:\path\xiaobing-vX.zip  -> upgrade from given zip
REM    (no local zip)                        -> fall back to online update
REM ============================================================

set "PY="
where python >nul 2>nul && set "PY=python"
if not defined PY where py >nul 2>nul && set "PY=py"
if not defined PY (
  echo [x] Python not found. Install Python 3.9+ first.
  pause
  exit /b 1
)

set "PKG=%~1"
if not defined PKG (
  for /f "delims=" %%z in ('dir /b /o-n deploy_in\*.zip 2^>nul') do (
    set "PKG=deploy_in\%%z"
    goto :havepkg
  )
)
:havepkg
if defined PKG if exist "%PKG%" (
  echo [i] Upgrading in place from: %PKG%
  %PY% deploy.py update --from "%PKG%"
  goto :report
)

echo [i] No local zip found in deploy_in\, trying online update...
%PY% deploy.py update

:report
if errorlevel 1 ( echo [x] Update FAILED. Run: python deploy.py rollback ) else ( echo [ok] Update finished. )
pause
