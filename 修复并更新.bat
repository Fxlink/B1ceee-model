@echo off
chcp 936 >nul
title 小冰第一步 - 一键修复编码并更新
cd /d "%~dp0"
setlocal

rem ============================================================
rem  这一个就够：先就地治好所有脚本的编码/行尾，再更新到最新版。
rem
rem  能治的病：
rem    · bat/vbs 是 UTF-8 编码 -> 转 GBK（cmd 936 码页下才不乱码）
rem    · bat/vbs 是 LF 行尾   -> 转 CRLF（否则 cmd 把整文件当一行，
rem                              满屏「不是内部或外部命令」）
rem    · ps1 缺 UTF-8 BOM     -> 补 BOM（WinPS 5.1 才不乱码）
rem
rem  v2.3.18 起三条硬规矩：
rem    1) 本地包优先：deploy_in\ 里有比当前新的 zip 就直接装，不联网；
rem       没有才走在线下载（服务器内网/弱网，在线拉 6.6MB 包实测超时）。
rem    2) 失败自动再试一次：旧版(<=2.3.17) 的 deploy.py 在体检阶段有个解包
rem       bug，文件其实已经装好却报错退出。重跑一次就走新代码，能干净通过，
rem       所以第一次报红不必慌，以最后打印的版本号为准。
rem    3) 结尾一定打印 deploy.py status。
rem ============================================================

echo ============================================================
echo   小冰第一步 · 修复脚本编码 + 更新
echo ============================================================
echo.

rem ---------- 探测 Python ----------
set "PY="
for %%P in (
  "%LocalAppData%\Programs\Python\Python313\python.exe"
  "%LocalAppData%\Programs\Python\Python312\python.exe"
  "%LocalAppData%\Programs\Python\Python311\python.exe"
  "%LocalAppData%\Programs\Python\Python310\python.exe"
  "%ProgramFiles%\Python313\python.exe"
  "%ProgramFiles%\Python312\python.exe"
  "%ProgramFiles%\Python311\python.exe"
  "%ProgramFiles%\Python310\python.exe"
) do (
  if exist %%P if not defined PY set "PY=%%~P"
)
if not defined PY (
  where python >nul 2>nul && set "PY=python"
)
if not defined PY (
  echo [x] 没找到 Python。
  echo     先运行 工具\环境配置.bat 装好 Python，再回来点这个。
  pause
  exit /b 1
)
echo   Python : %PY%
echo.

echo [1/3] 修复本目录所有脚本的编码与行尾...
"%PY%" deploy.py fix-scripts
if errorlevel 1 (
  echo.
  echo [!] 有脚本没能自动修好（上面已列出）。可以先继续更新，更新会覆盖成正确版本。
  echo.
)

echo [2/3] 更新到最新版本（本地包优先，失败自动重试一次）...
call :DO_UPDATE
if errorlevel 1 (
  echo.
  echo [!] 第一次没走干净——多半是旧版 deploy.py 的体检解包 bug：
  echo     文件其实已经覆盖好了，只是收尾时抛异常退出。
  echo     现在磁盘上已是新版代码，自动再跑一次……
  echo.
  call :DO_UPDATE
)
if errorlevel 1 (
  echo.
  echo [x] 两次都没成功。
  echo     把新版 xiaobing-v*.zip 拷进本目录的 deploy_in\ 文件夹，再双击本文件重试。
  echo     仍不行请看 server\logs 下的日志，或执行 python deploy.py status。
  pause
  exit /b 1
)

echo [3/3] 复验脚本编码...
"%PY%" deploy.py check-scripts

echo.
echo ============================================================
echo   完成。版本信息（版本号对了就算成功）：
"%PY%" deploy.py status
echo ============================================================
echo.
echo   下一步（只做一次）：双击 工具\回补T1交易.bat，直接回车，
echo   把 3 笔历史 T+0 按 T+1 次日口径修正。
echo.
pause
exit /b 0

rem ---------------- 子过程：一次更新尝试 ----------------
:DO_UPDATE
set "HASPKG="
for %%Z in ("deploy_in\*.zip") do set "HASPKG=1"
if not defined HASPKG goto :DO_UPDATE_ONLINE
echo     发现 deploy_in 里有安装包，走本地更新（不联网）...
"%PY%" deploy.py local
exit /b %ERRORLEVEL%
:DO_UPDATE_ONLINE
echo     deploy_in 里没有安装包，走在线下载...
"%PY%" deploy.py update
exit /b %ERRORLEVEL%
