@echo off
REM Server-side task XB_FeishuPremarket: daily 09:25 -> wait 25s until auction snapshot freezes (09:25:08)
ping -n 26 127.0.0.1 > nul
cd /d "D:\Program Files\B1Ceee\xiaobingmodel-v2.1.1"
set PYTHONIOENCODING=utf-8
"C:\Users\Administrator\AppData\Local\Programs\Python\Python312\python.exe" server\feishu_push.py --mode premarket >> "data\live\feishu-push.log" 2>&1
