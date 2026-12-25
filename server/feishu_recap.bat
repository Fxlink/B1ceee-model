@echo off
REM Server-side task XB_FeishuRecap: daily 15:45 push today's recap
REM Recap is built by tdx_bridge _recap_daily_loop only after 15:32, so this must run later.
REM Non-trading day or build failure -> script waits up to --wait-min then prints [skip], no push.
cd /d "D:\Program Files\B1Ceee\xiaobingmodel-v2.1.1"
set PYTHONIOENCODING=utf-8
"C:\Users\Administrator\AppData\Local\Programs\Python\Python312\python.exe" server\feishu_push.py --mode recap >> "data\live\feishu-push.log" 2>&1
