#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
小冰模型 · 无窗口一键部署入口（可改名为 启动器.pyw 双击静默运行）
========================================================================
职责与 一键部署.bat 完全一致，但以无控制台窗口方式运行，适合做成
计划任务或开机自启。逻辑：
  1) 本地 deploy_in 目录有安装包 → deploy
  2) 否则 → 从 GitHub update
"""

import os
import sys
import subprocess

HERE = os.path.dirname(os.path.abspath(__file__))


def has_local_package():
    inbox = os.path.join(HERE, 'deploy_in')
    if not os.path.isdir(inbox):
        return False
    return any(f.lower().endswith('.zip') for f in os.listdir(inbox))


def main():
    cmd = 'deploy' if has_local_package() else 'update'
    try:
        r = subprocess.run(
            [sys.executable, os.path.join(HERE, 'deploy.py'), cmd],
            cwd=HERE,
        )
        return r.returncode
    except Exception:
        return 1


if __name__ == '__main__':
    sys.exit(main())
