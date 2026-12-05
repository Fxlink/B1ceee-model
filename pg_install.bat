@echo off
rem Install psycopg offline from .\vendor (no internet needed on the server).
cd /d "%~dp0"
echo [pg] installing psycopg from vendor ...
python -m pip install --no-index --find-links "%~dp0vendor" "psycopg==3.3.9"
if errorlevel 1 (
  echo [pg] offline install failed, trying online ...
  python -m pip install "psycopg>=3.1,<3.4"
  if errorlevel 1 (
    echo [pg] psycopg install failed. Check python and pip.
    pause
    exit /b 1
  )
)
python -c "import psycopg; print('[pg] psycopg', psycopg.__version__)"
pause
