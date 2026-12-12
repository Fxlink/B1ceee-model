@echo off
rem Install psycopg offline from <project>\vendor (no internet needed on the server).
rem vendor 里已经带齐 psycopg 3.3.9 + typing_extensions + tzdata 三个轮子，离线可解依赖。
set "ROOT=%~dp0..\.."
for %%I in ("%ROOT%") do set "ROOT=%%~fI"
cd /d "%ROOT%"
echo [pg] installing psycopg from vendor ...
python -m pip install --no-index --find-links "%ROOT%\vendor" "psycopg==3.3.9"
if errorlevel 1 (
  echo [pg] offline install failed, trying online ...
  python -m pip install "psycopg>=3.1,<3.4"
  if errorlevel 1 (
    echo [pg] psycopg install failed. Check python and pip.
    pause
    exit /b 1
  )
)
rem 校验必须走 pg_store：它先把便携版 pgsql\bin 注入 DLL 搜索路径，再 import psycopg。
rem 裸 import psycopg 在没把 pgsql\bin 加进 PATH 的机器上一定报 "libpq library not found"，
rem 那是假报错（2026-12-06 在服务器上踩过），不代表驱动没装好。
python -c "import sys; sys.path.insert(0, r'%ROOT%\server'); import pg_store; ok = pg_store.psycopg is not None; print('[pg] psycopg', pg_store.psycopg.__version__ if ok else 'MISSING'); sys.exit(0 if ok else 1)"
if errorlevel 1 echo [pg] driver check failed - check pg\pgsql\bin\libpq.dll or set WORKBENCH_PGROOT
pause
