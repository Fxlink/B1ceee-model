@echo off
ping -n 26 127.0.0.1 > nul
cd /d "%~dp0.."
set PYTHONIOENCODING=utf-8
node server\push_lock_once.js >> "data\live\feishu-push.log" 2>&1
python server\feishu_push.py --mode premarket >> "data\live\feishu-push.log" 2>&1
