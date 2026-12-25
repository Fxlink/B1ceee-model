@echo off
REM Server-side task XB_FeishuRecap: daily 15:10 push today's recap
cd /d "D:\Program Files\B1Ceee\xiaobingmodel-v2.1.1"
set PYTHONIOENCODING=utf-8
"C:\Users\Administrator\AppData\Local\Programs\Python\Python312\python.exe" server\feishu_push.py --mode recap >> "data\live\feishu-push.log" 2>&1
