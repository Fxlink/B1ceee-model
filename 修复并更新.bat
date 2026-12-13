@echo off
chcp 936 >nul
title 小冰第一步 - 一键修复编码并更新
cd /d "%~dp0"

rem ============================================================
rem  这一个就够：先就地治好所有脚本的编码/行尾，再更新到最新版。
rem
rem  能治的病：
rem    · bat/vbs 是 UTF-8 编码 -> 转 GBK（cmd 936 码页下才不乱码）
rem    · bat/vbs 是 LF 行尾   -> 转 CRLF（否则 cmd 把整文件当一行，
rem                              满屏「不是内部或外部命令」）
rem    · ps1 缺 UTF-8 BOM     -> 补 BOM（WinPS 5.1 才不乱码）
rem  治完自动复扫，确认全干净再往下更新。
rem
rem  v2.3.18 起更新顺序改为「本地包优先」：
rem    先看 deploy_in\ 里有没有比当前新的 zip，有就直接装（不联网）；
rem    没有或没装成功，才走在线下载（服务器常处内网/弱网，在线拉 6MB 包常超时）。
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

echo [2/3] 更新到最新版本（本地包优先）...
set "HASPKG="
for %%Z in ("deploy_in\*.zip") do set "HASPKG=1"
if defined HASPKG (
  echo     发现 deploy_in 里有安装包，先走本地更新（不联网）...
  "%PY%" deploy.py local
  if errorlevel 1 (
    echo.
    echo     本地更新没成功，转在线下载...
    "%PY%" deploy.py update
  )
) else (
  echo     deploy_in 里没有安装包，走在线下载...
  "%PY%" deploy.py update
)
if errorlevel 1 (
  echo.
  echo [x] 更新失败。
  echo     把新版 xiaobing-v*.zip 拷进本目录的 deploy_in\ 文件夹，再双击本文件重试。
  pause
  exit /b 1
)

echo [3/3] 复验脚本编码...
"%PY%" deploy.py check-scripts

echo.
echo ============================================================
echo   完成。版本信息：
"%PY%" deploy.py status
echo ============================================================
echo.
echo   下一步（只做一次）：双击 工具\回补T1交易.bat，直接回车，
echo   把 3 笔历史 T+0 按 T+1 次日口径修正。
echo.
pause
exit /b 0
