# -*- coding: utf-8 -*-
# 修改 环境配置.bat 的下载逻辑：curl -> PowerShell（Server 2016 无 curl）
import pathlib

p = pathlib.Path('环境配置.bat')
t = p.read_bytes().decode('gbk')

S = chr(92)  # 反斜杠
CRLF = "\r\n"

# 找到 :do_download 起始，替换到文件结尾
idx = t.index(':do_download')
head = t[:idx]

new_tail = '''rem ============================================================
rem  子程序：下载文件（通用，带重试）
rem  优先用 PowerShell（Server 2016 必带），curl 作兜底
rem ============================================================
:do_download
set "DL_RETRY=0"
:dl_loop
set /a DL_RETRY+=1
echo        尝试下载（第 %DL_RETRY% 次，约 30MB，请稍候）…
set "DL_PS=1"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ProgressPreference='SilentlyContinue'; try { Invoke-WebRequest -Uri '%DL_URL%' -OutFile '%INSTALLER%' -UseBasicParsing -TimeoutSec 180 } catch { exit 1 }"
if errorlevel 1 set "DL_PS=0"
if "%DL_PS%"=="1" goto :dl_check
rem PowerShell 失败，尝试 curl 兜底
curl -L --connect-timeout 20 --max-time 300 -o "%INSTALLER%" "%DL_URL%" >nul 2>nul

:dl_check
if not exist "%INSTALLER%" goto :dl_retry
for %%S in ("%INSTALLER%") do if %%~zS LSS 1000000 goto :dl_retry
echo        下载完成
exit /b 0

:dl_retry
if %DL_RETRY% GEQ 3 goto :dl_fail
echo        下载失败，3 秒后重试…
ping -n 4 127.0.0.1 >nul
goto :dl_loop

:dl_fail
echo        [!!] 下载失败。请检查网络，或手动下载后双击安装：
echo             %DL_URL%
exit /b 1


rem ============================================================
rem  子程序：自动安装 Python（静默，加入 PATH）
rem ============================================================
:install_python
set "INSTALLER=%TEMP%''' + S + '''python-3.12.8-amd64.exe"
set "DL_URL=https://mirrors.huaweicloud.com/python/3.12.8/python-3.12.8-amd64.exe"
echo        从华为云镜像下载 Python 3.12.8…
call :do_download
if errorlevel 1 exit /b 1
echo        静默安装 Python（约 1-2 分钟，请稍候）…
"%INSTALLER%" /quiet InstallAllUsers=0 PrependPath=1 Include_test=0
set "RC=%ERRORLEVEL%"
del "%INSTALLER%" >nul 2>nul
exit /b %RC%


rem ============================================================
rem  子程序：自动安装 Node.js LTS（静默）
rem ============================================================
:install_node
set "INSTALLER=%TEMP%''' + S + '''node-v22.23.5-x64.msi"
set "DL_URL=https://mirrors.huaweicloud.com/nodejs/v22.23.5/node-v22.23.5-x64.msi"
echo        从华为云镜像下载 Node.js v22.23.5…
call :do_download
if errorlevel 1 exit /b 1
echo        静默安装 Node.js（约 1-2 分钟，请稍候）…
msiexec /i "%INSTALLER%" /qn /norestart
set "RC=%ERRORLEVEL%"
del "%INSTALLER%" >nul 2>nul
exit /b %RC%
'''

t = head + new_tail
t = t.replace('\r\n', '\n').replace('\n', CRLF)
p.write_bytes(t.encode('gbk'))

# 验证
back = p.read_bytes().decode('gbk')
print('修改完成，字节数', len(p.read_bytes()))
for l in back.splitlines():
    if 'INSTALLER=%TEMP%' in l:
        print('OK:', l)
print('含 powershell:', 'powershell' in back)
print('含 curl 兜底:', 'curl -L' in back)
print('双反斜杠残留:', back.count(chr(92)+chr(92)))
