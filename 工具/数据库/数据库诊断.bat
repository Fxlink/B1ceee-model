@echo off
chcp 936 >nul
title 小冰 · 数据库诊断
cd /d "%~dp0..\.."
set "OUT=%CD%\数据库诊断结果.txt"
echo 小冰数据库诊断 %DATE% %TIME% > "%OUT%"
echo. >> "%OUT%"

echo [1] server\server.conf 关键行 >> "%OUT%"
findstr /b /i "WORKBENCH_PORT WORKBENCH_STORAGE PG_" "server\server.conf" >> "%OUT%" 2>&1
echo. >> "%OUT%"

echo [2] 5432/5433 端口监听 >> "%OUT%"
netstat -ano | findstr ":5432" >> "%OUT%" 2>&1
netstat -ano | findstr ":5433" >> "%OUT%" 2>&1
echo. >> "%OUT%"

echo [3] pg_ctl status >> "%OUT%"
"pg\pgsql\bin\pg_ctl.exe" -D "pg\data" status >> "%OUT%" 2>&1
echo. >> "%OUT%"

echo [4] psql 直连 127.0.0.1:5433 >> "%OUT%"
"pg\pgsql\bin\psql.exe" -h 127.0.0.1 -p 5433 -U postgres -d xiaobing -tAc "select current_database(), version()" >> "%OUT%" 2>&1
echo. >> "%OUT%"

echo [5] pg.log 最后 30 行 >> "%OUT%"
powershell -NoProfile -Command "if (Test-Path 'pg\pg.log') { Get-Content 'pg\pg.log' -Tail 30 } else { 'no pg.log' }" >> "%OUT%" 2>&1
echo. >> "%OUT%"

echo [6] 工作台接口 >> "%OUT%"
powershell -NoProfile -Command "try { (Invoke-WebRequest -Uri 'http://127.0.0.1:8765/api/db/status' -TimeoutSec 10 -UseBasicParsing).Content } catch { 'dbstatus ERR ' + $_.Exception.Message }" >> "%OUT%" 2>&1
echo. >> "%OUT%"

echo [7] 相关环境变量 >> "%OUT%"
set WORKBENCH >> "%OUT%" 2>&1
set PG >> "%OUT%" 2>&1

echo 诊断完成，结果在：%OUT%
start "" "%OUT%"
