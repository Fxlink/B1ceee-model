#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
打包发布脚本：把工作台打成一个可以直接拷到别的电脑上解压就用的 zip。

用法：
    python server/build_release.py                      # 用当前版本号打包
    python server/build_release.py --bump minor -m "新增复盘发布"   # 升次版本并打包
    python server/build_release.py --bump patch -m "修复xx"        # 升修订号
    python server/build_release.py --with-history        # 连 44M 历史数据一起打包
    python server/build_release.py --list                # 只看会打包哪些文件

    python server/build_release.py --name 股神第一步      # 自定义包名（默认就是它）
    python server/build_release.py --versioned           # 包名带上版本号，保留历史

产物：dist/股神第一步.zip
      （加 --versioned 则是 dist/股神第一步-v1.2.0.zip）
"""
import os
import re
import sys
import zipfile
import hashlib
import argparse
import datetime

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VERSION_FILE = os.path.join(ROOT, 'VERSION')
CHANGELOG_FILE = os.path.join(ROOT, '文档', 'CHANGELOG.md')
DIST_DIR = os.path.join(ROOT, 'dist')

# 不进包
EXCLUDE_DIRS = {'_bt_cache', 'backup', 'dist', 'release', '__pycache__', '.git', '.idea', '.vscode', '.workbuddy'}
# 无头浏览器临时配置目录（_edge_profile、_edge_profile2…），运行时自动生成，绝不能进包
EXCLUDE_DIR_PREFIX = ('_edge_profile',)
EXCLUDE_FILES = {'_p.json', '_cy.json', '_auc.json', '_wd.json', '_lc.json', '_lhb.json', '_s.json',
                 '_auc_probe.json', '_live_probe.json', '_k.json', '_a.json', '_chk.json'}
# 开发时截的图，不进包
EXCLUDE_PREFIX = ('_shot_',)
# 运行时产生的状态文件，不进包（否则新电脑一解开就显示"采集器在跑"，但那个 PID 是别人的）
EXCLUDE_REL = {'data/live/status.json', 'server/_live.log', 'server/_live.log.1'}
EXCLUDE_EXT = {'.log', '.pyc', '.tmp', '.downloading', '.p.downloading'}
# 体积大、可重新生成，默认不打包
OPTIONAL_HEAVY = {'dragon-backtest-input.json',
                  'xiaobing-learning-input.json',
                  'xiaobing-learning-input-480.json',
                  'xiaobing-learning-input-oos.json'}


def read_version():
    if not os.path.exists(VERSION_FILE):
        return '1.0.0'
    with open(VERSION_FILE, encoding='utf-8') as f:
        return f.read().strip() or '1.0.0'


def write_version(v):
    with open(VERSION_FILE, 'w', encoding='utf-8') as f:
        f.write(v)


def bump_version(ver, part):
    m = re.match(r'^(\d+)\.(\d+)\.(\d+)', ver)
    if not m:
        return '1.0.1'
    a, b, c = (int(x) for x in m.groups())
    if part == 'major':
        return f'{a + 1}.0.0'
    if part == 'minor':
        return f'{a}.{b + 1}.0'
    return f'{a}.{b}.{c + 1}'


def add_changelog(ver, message, date_str):
    """在「## v」条目之前插入新版本，保持最新在上的顺序"""
    head = f'## v{ver} · {date_str}\n\n'
    body = (message or '（未填写更新说明）').strip()
    entry = head + body + '\n\n'
    if not os.path.exists(CHANGELOG_FILE):
        with open(CHANGELOG_FILE, 'w', encoding='utf-8') as f:
            f.write('# 更新日志\n\n' + entry)
        return
    with open(CHANGELOG_FILE, encoding='utf-8') as f:
        text = f.read()
    idx = text.find('\n## v')
    if idx == -1:
        text = text.rstrip() + '\n\n' + entry
    else:
        text = text[:idx + 1] + entry + text[idx + 1:]
    with open(CHANGELOG_FILE, 'w', encoding='utf-8') as f:
        f.write(text)


def collect(with_history=False):
    """收集要打包的文件，返回 [(相对路径, 绝对路径)]"""
    files = []
    for dirpath, dirnames, filenames in os.walk(ROOT):
        dirnames[:] = sorted(d for d in dirnames
                             if d not in EXCLUDE_DIRS and not d.startswith(EXCLUDE_DIR_PREFIX))
        for fn in filenames:
            ext = os.path.splitext(fn)[1].lower()
            if ext in EXCLUDE_EXT:
                continue
            if fn in EXCLUDE_FILES:
                continue
            if fn.startswith(EXCLUDE_PREFIX):
                continue
            if fn in OPTIONAL_HEAVY and not with_history:
                continue
            full = os.path.join(dirpath, fn)
            rel = os.path.relpath(full, ROOT).replace('\\', '/')
            if rel in EXCLUDE_REL:
                continue
            files.append((rel, full))
    files.sort(key=lambda x: x[0])
    return files


def sha256_of(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b''):
            h.update(chunk)
    return h.hexdigest()


def human(n):
    for unit in ('B', 'KB', 'MB', 'GB'):
        if n < 1024 or unit == 'GB':
            return f'{n:.1f}{unit}' if unit != 'B' else f'{n}B'
        n /= 1024


def main():
    ap = argparse.ArgumentParser(description='打包工作台为可移植 zip')
    ap.add_argument('--bump', choices=['major', 'minor', 'patch'], help='先升版本号再打包')
    ap.add_argument('-m', '--message', default='', help='写进 CHANGELOG 的更新说明')
    ap.add_argument('--with-history', action='store_true', help='把 44M 逐日历史数据一起打包')
    ap.add_argument('--list', action='store_true', help='只列出将打包的文件')
    ap.add_argument('--name', default='股神第一步', help='压缩包与顶层目录名（默认：股神第一步）')
    ap.add_argument('--versioned', action='store_true', help='包名带上版本号，保留历史版本')
    ap.add_argument('--ascii', action='store_true', help='顶层目录用英文名（个别解压工具对中文目录乱码时用）')
    args = ap.parse_args()

    ver = read_version()

    if args.bump:
        new_ver = bump_version(ver, args.bump)
        write_version(new_ver)
        date_str = datetime.date.today().isoformat()
        add_changelog(new_ver, args.message, date_str)
        print(f'版本号：{ver} → {new_ver}')
        ver = new_ver
    elif args.message:
        print('提示：只写 -m 不会改版本号，加 --bump patch / minor 才会')

    files = collect(with_history=args.with_history)
    total = sum(os.path.getsize(p) for _, p in files)

    if args.list:
        print(f'版本 {ver} · {len(files)} 个文件 · {human(total)}')
        for rel, full in files:
            print(f'  {human(os.path.getsize(full)):>9}  {rel}')
        return 0

    os.makedirs(DIST_DIR, exist_ok=True)
    zip_name = f'{args.name}-v{ver}.zip' if args.versioned else f'{args.name}.zip'
    zip_path = os.path.join(DIST_DIR, zip_name)
    # 顶层目录跟随包名；中文目录在个别老解压工具里可能乱码，加 --ascii 换成英文
    top = ('stock-workbench' if args.ascii else args.name) + '/'

    with zipfile.ZipFile(zip_path, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for rel, full in files:
            z.write(full, top + rel)

    size = os.path.getsize(zip_path)
    digest = sha256_of(zip_path)

    print('=' * 56)
    print(f'  打包完成：{zip_name}')
    print('=' * 56)
    print(f'  版本号  v{ver}')
    print(f'  文件数  {len(files)} 个（原始 {human(total)}）')
    print(f'  压缩包  {human(size)}')
    print(f'  位置    {zip_path}')
    print(f'  SHA256  {digest}')
    if not args.with_history:
        print('  说明    未包含 44M 逐日历史数据；需要完整数据请加 --with-history')
    print()
    print('  换电脑使用：解压 → 双击「启动工作台.bat」→ 选 1')
    print('  前提：目标电脑装了 Python 3.8+（不需要装任何第三方库）')
    return 0


if __name__ == '__main__':
    sys.exit(main())
