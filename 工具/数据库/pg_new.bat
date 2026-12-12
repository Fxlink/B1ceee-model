@echo off
chcp 936 >nul
rem 一键新建 PostgreSQL 便携实例：解压 pg17.zip -> initdb -> 起库建库建表
rem 用法：
rem   pg_new.bat                     项目根按脚本位置推（工具\数据库\pg_new.bat）
rem   pg_new.bat /quiet              同上，不 pause
rem   pg_new.bat /quiet "D:\xxx"     指定项目根（给一键包调用）
rem 只在本目录建一套独立实例，不碰服务器上已有的数据库。
setlocal
set "SCRIPT_DIR=%~dp0"
set "QUIET=0"
set "ROOTARG="
:parse
if "%~1"=="" goto :parsed
if /i "%~1"=="/quiet" (set "QUIET=1") else (set "ROOTARG=%~1")
shift
goto :parse
:parsed

set "ROOT=%SCRIPT_DIR%..\.."
if defined ROOTARG set "ROOT=%ROOTARG%"
for %%I in ("%ROOT%") do set "ROOT=%%~fI"
cd /d "%ROOT%"

set "PGDIR=%ROOT%\pg"
set "PGROOT=%PGDIR%\pgsql"
set "ZIP=%PGDIR%\pg17.zip"
if not exist "%ZIP%" set "ZIP=%ROOT%\pg17.zip"

if exist "%PGROOT%\bin\pg_ctl.exe" goto :have_pg
if not exist "%ZIP%" (
  echo [pg] 找不到 pg17.zip，请放到 %PGDIR%\pg17.zip
  goto :fail
)
echo [pg] 解压数据库本体，约 1-2 分钟，请勿关闭窗口 ...
if not exist "%PGDIR%" mkdir "%PGDIR%"
rem 上次解压中断会留下半套文件，先清掉 pgsql 目录再解压（不动 pg17.zip）
if exist "%PGROOT%" rmdir /s /q "%PGROOT%"
powershell -NoProfile -ExecutionPolicy Bypass -Command "Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::ExtractToDirectory('%ZIP%','%PGDIR%')"
if errorlevel 1 (
  echo [pg] 解压失败：多半是上次解压中途关窗口，或有 postgres 进程占用 pg\pgsql
  echo       重启服务器后再运行一次即可
  goto :fail
)
if not exist "%PGROOT%\bin\pg_ctl.exe" (
  echo [pg] 解压完成但找不到 bin\pg_ctl.exe，压缩包结构可能不对
  goto :fail
)
:have_pg
echo [pg] 数据库程序就绪：%PGROOT%

if exist "%PGDIR%\data\PG_VERSION" goto :have_data
echo [pg] 初始化数据目录（只做一次，写在 %PGDIR%\data）
"%PGROOT%\bin\initdb.exe" -D "%PGDIR%\data" -U postgres -A trust -E UTF8 --locale=C
if errorlevel 1 goto :fail
goto :start_db
:have_data
echo [pg] 数据目录已存在，跳过 initdb

:start_db
call "%ROOT%\工具\数据库\pg_start.bat"
if errorlevel 1 goto :fail

echo.
echo [pg] 数据库已就绪：库 xiaobing / 用户 postgres / 端口见上一行
if "%QUIET%"=="0" pause
exit /b 0

:fail
echo [pg] 失败，请把上面的报错截图发回来
echo      若提示 pre-existing shared memory block is still in use：
echo      说明这个数据目录上次没关干净，重启服务器后再双击一次即可
if "%QUIET%"=="0" pause
exit /b 1
