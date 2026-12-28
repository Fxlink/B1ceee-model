@echo off
cd /d "%~dp0.."
set PYTHONIOENCODING=utf-8
python server\feishu_push.py --mode recap >> "data\live\feishu-push.log" 2>&1
