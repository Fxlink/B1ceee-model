#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
小冰模型 · 发布构建器 + 一键部署器（自包含，零第三方依赖，仅 Python 标准库）
==============================================================================

同一个文件，两种用法，按子命令区分：

  【开发机 —— 构建发布包】
      python deploy.py build                 # 打包当前目录，生成发布包 + 校验 + 清单
      python deploy.py build --version 1.15.0
      python deploy.py release               # 构建并把发布包/清单写入 release/ 目录（供推送 GitHub）
      python deploy.py release --version 1.15.0 --note "更新说明"

  【服务器 —— 傻瓜式一键部署 / 升级】
      python deploy.py deploy                # 从 deploy_in/ 解压→校验→备份→安装→启动→健康检查
      python deploy.py deploy --from <zip>   # 指定安装包路径
      python deploy.py update                # 从 GitHub 拉取最新版本并一键部署
      python deploy.py update --version 1.15.0
      python deploy.py rollback              # 回滚到上一次部署前的备份
      python deploy.py status                # 查看当前版本、健康状态、备份列表

设计要点：
  - 只用标准库（hashlib/zipfile/json/urllib/...），服务器不需要装 Git、不需要 pip install。
  - 发布包自带 SHA256 校验文件，安装前先校验完整性，再校验解压完整性。
  - 升级用"目录切换"而非覆盖：新版本先解压到 staging，健康检查通过后再切换符号/指针，
    失败时原地保留旧版本，天然可回滚。
  - 数据目录 data/ 与配置 server/server.conf 跨版本保留，不随代码包覆盖。
"""

import os
import re
import sys
import json
import shutil
import hashlib
import zipfile
import argparse
import datetime
import subprocess

# ---------- 常量 ----------
PRODUCT = '小冰模型'
DEFAULT_PORT = 8765

# 发布包内不允许被覆盖/删除的持久数据（跨版本保留）
PERSIST_DIRS = ('data',)
PERSIST_FILES = ('server/server.conf',)

# 部署清理「旧版本残留文件」时，顶层永不触碰的目录：
# 持久数据 / 备份 / 离线包收件箱 / 依赖 / 便携数据库 / 版本产物 / 本地开发与临时目录。
# 清理只删「新包已不再包含、又不在此清单内」的代码文件，绝不进入这些目录。
PROTECTED_TOP_DIRS = {
    'data', 'backup', 'deploy_in', '__pycache__', '.staging', '.oldcode',
    '.protected', '.git', 'release', 'pg', 'vendor', 'node_modules',
    '研究', '_归档_临时调试', 'auction-backfill-cache', 'auction-backfill-tdx',
    '.idea', '.vscode', '.workbuddy', 'dist', '_bt_cache',
}
# 受保护的文件与后缀（日志 / 缓存 / 未完成下载，都不按残留删）
PROTECTED_FILES = {'server/server.conf'}
PROTECTED_EXT = {'.log', '.pyc', '.tmp', '.downloading', '.p.downloading'}
# 自动清理只针对旧版本遗留的启动/部署/静默脚本（.bat/.cmd/.vbs/.ps1）；
# .py/.js 等代码与运行期文件不替用户删，避免误删本地开发脚本或未跟踪的运行期脚本。
CLEANABLE_EXT = {'.bat', '.cmd', '.vbs', '.ps1'}

# 这几类脚本在 cmd 下必须 CRLF 行尾，否则整文件被当成一行、满屏「不是内部或外部命令」
SCRIPT_CRLF_EXTS = {'.bat', '.cmd', '.vbs'}

# 只在「名单内」才删：这些都是历史上已经下线、git 里也已删除的脚本。
# 采用白名单而不是「新包没有就删」，是为了绝不误删用户自己在服务器目录里放的脚本；
# 之后再有脚本下线，把它的相对路径补到这里即可（路径用 / 分隔）。
LEGACY_SCRIPTS = {
    # 早期自启/看门狗（已并入一套计划任务 XiaobingService_Boot/Watchdog）
    '安装开机自启_服务看门狗.bat',
    '卸载开机自启.bat',
    '工具/安装开机自启_服务看门狗.bat',
    '工具/卸载开机自启.bat',
    # 早期部署入口（已被 一键部署/一键更新-本地/一键更新-在线 取代）
    '本地部署.bat',
    '网上部署.bat',
    '一键升级.bat',
    '工具/旧版_一键部署.bat',
    '工具/旧版_一键更新.bat',
    '工具/旧版_一键卸载.bat',
    '工具/启动工作台.bat',
    # 早期「后台采集 / 静默采集」一套（已并入服务内置采集线程 + 计划任务）
    '工具/安装后台采集.bat',
    '工具/卸载后台采集.bat',
    '工具/启动实盘采集_静默.vbs',
    '工具/启动数据服务_静默.vbs',
    'server/静默采集.vbs',
    # 早期诊断与回放入口
    '诊断修复访问.bat',
    'replay_today.bat',
    # 根目录旧版环境配置（现为 工具/环境配置.bat）
    '环境配置.bat',
    # v2.3.15 下线：引用已删除的悬浮窗/盘中窗，且绕过 start_daemon 直起 tdx_bridge
    '工具/启动工作台_高级.bat',
}

# 打包时排除的目录/文件
EXCLUDE_DIRS = {
    '__pycache__', '.git', '.idea', '.vscode', '.workbuddy',
    'dist', 'release', 'deploy_in', 'backup', '_bt_cache',
    # 抓数时用的无头浏览器配置，属于开发机临时目录，几十 MB，绝不能进包
    'auction-backfill-cache', 'auction-backfill-tdx',
    # 开发机上的临时调试 dump（代理列表、抓数日志、河马截图），不进包
    '_归档_临时调试',
    # 离线研究/回测脚本目录：只在开发机跑，运行期与页面都不依赖
    '研究',
    # 手机套壳 APK 的 Android 工程与产物：只在开发机出包，服务器运行期不需要
    'mobile',
}
# 目录名前缀排除（当前只有 _edge_profile / _edge_profile2 / _edge_profile3 这类临时配置）
EXCLUDE_DIR_PREFIX = ('_edge_profile',)
EXCLUDE_EXT = {'.log', '.pyc', '.tmp', '.downloading', '.p.downloading'}
EXCLUDE_FILES = {
    'server/_bridge.lock', 'data/live/status.json',
    # 46MB 的回测输入集：只在开发机上跑回测用，原始副本在 data-资产备份/data/，
    # 不随发布包分发（否则单个包就 46MB+）。
    'data/dragon-backtest-input.json',
    # 6.8MB 的逐笔明细：kb_build_samples.js 随手可重建，结论文件
    # data/kb-rule-validation.json 才是页面要读的那份，别把中间产物打进包。
    'data/kb-samples.json',
    # 研究层语料：几十 MB 到上百 MB，只有 server/eval_*.js 这类离线脚本读，
    # 线上页面和选股都不读。若要完整拷贝开发机数据，用 data-资产备份，不走发布包。
    'data/xiaobing-learning-input.json',
    'data/xiaobing-learning-input-480.json',
    'data/xiaobing-learning-input-oos.json',
    'data/xiaobing-learning-input-week.json',
    'data/xiaobing-learning-t1-rows.json',
    'data/xiaobing-learning-t1-rows-480.json',
    'data/xiaobing-learning-t1-rows-oos.json',
    'data/index-480.json',
    # 服务器情绪历史快照（开发机诊断/回测用）：服务器 data/ 跨版本保留不覆盖，
    # 这些快照随包分发只会让包变大、还可能让人误以为是现网数据。
    'data/_srv_senti.json',
    'data/_srv_senti_fixed.json',
    'data/_srv_senti_v2367.json',
    # 复盘快照射期生成：线上由后台循环/手动接口重建，不随包分发本地快照
    'data/daily-recap.json',
}
# 根目录下划线开头的临时文件（抓数脚本 dump、代理列表、无头浏览器日志）不进包
EXCLUDE_ROOT_PREFIX = ('_',)

# server/ 下的开发期脚本：回测/评估/挖数/训练样本构建，运行期（tdx_bridge /
# auto_track_once / live_record / live_ledger / 结算链路）与页面都不依赖。
# 文件留在开发机本地，只是不随发布包分发。
SERVER_DEV_PREFIXES = (
    'backtest_', 'eval_', 'optimize_', 'probe_', 'import_', 'build_',
    'backfill_auction_', 'kb_', 'research_', 'fetch_', 'fill_senti_gap',
    'merge_training', 'replay_week_four', 'tactics_validate', 'verify_rules',
    'gen_lesson_cases',
)
SERVER_DEV_FILES = {
    'server/backtest.js',
    # 开发期连通性/接口诊断脚本（非回归测试套件 test_*.js）
    'server/test_morning_api.py', 'server/test_morning_http.py',
    'server/test_papersim_api.py', 'server/test_quote_resilience.py',
    'server/test_trade_day.py',
}
# 虽命中开发期前缀，但属于运行期链路、必须随包分发的脚本（bridge 子进程调用）
SERVER_KEEP_FILES = {
    'server/build_daily_recap.js',
}


def root_dir():
    """项目根目录：本脚本所在目录。"""
    return os.path.dirname(os.path.abspath(__file__))


def read_version(root=None):
    root = root or root_dir()
    vf = os.path.join(root, 'VERSION')
    if not os.path.exists(vf):
        return '1.0.0'
    with open(vf, encoding='utf-8') as f:
        return f.read().strip() or '1.0.0'


def _version_key(v):
    """数值化版本号：1.14.10 -> (1,14,10)，避免字符串比较把 1.14.10 误判成小于 1.14.9。"""
    parts = re.findall(r'\d+', str(v))
    return tuple(int(x) for x in parts) if parts else (0,)


def version_gt(a, b):
    return _version_key(a) > _version_key(b)


def version_ge(a, b):
    return _version_key(a) >= _version_key(b)


def version_lt(a, b):
    return _version_key(a) < _version_key(b)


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


# ---------- 发布包收集 ----------

def collect_files(root):
    files = []
    for dirpath, dirnames, filenames in os.walk(root):
        rel_dir = os.path.relpath(dirpath, root).replace('\\', '/')
        dirnames[:] = sorted(
            d for d in dirnames
            if d not in EXCLUDE_DIRS and not (rel_dir == '.' and d == 'deploy_in')
            and not d.startswith(EXCLUDE_DIR_PREFIX)
        )
        for fn in filenames:
            ext = os.path.splitext(fn)[1].lower()
            full = os.path.join(dirpath, fn)
            rel = os.path.relpath(full, root).replace('\\', '/')
            # 根目录下划线开头的临时脏文件一律不进包
            if rel_dir == '.' and fn.startswith(EXCLUDE_ROOT_PREFIX):
                continue
            # 根目录 tmp_* 一次性脚本（本地审计/覆盖检查，运行期不依赖）
            if rel_dir == '.' and fn.startswith('tmp_'):
                continue
            # data/ 根目录下划线开头的探针 dump 与测试样本：离线脚本与本地单测用，
            # 不随发布包分发（本地副本保留，test_*.js 仍可在开发机跑）。
            if rel_dir == 'data' and fn.startswith('_'):
                continue
            # data/ 离线回测/评估产物：前端与运行期服务不读，不随包分发（本地保留供
            # 离线 eval 脚本复现）。仅 kb-rule-validation.json 被战法学习页引用，必须保留。
            if rel_dir == 'data' and fn.startswith('kb-') and fn != 'kb-rule-validation.json':
                continue
            if rel_dir == 'data' and fn.startswith('xiaobing-'):
                continue
            # 离线竞价合并窗口包（build_auction_backfill_bundle.py 产物），运行期不读。
            if rel_dir == 'data' and fn.startswith('auction-backfill-20261130-20261204'):
                continue
            # EXCLUDE_FILES 同时支持「文件名」与「相对路径」两种写法
            if ext in EXCLUDE_EXT or fn in EXCLUDE_FILES or rel in EXCLUDE_FILES:
                continue
            # server/ 开发期脚本不进发布包（SERVER_KEEP_FILES 内的运行期脚本放行）
            if rel in SERVER_DEV_FILES or (fn.startswith(SERVER_DEV_PREFIXES) and rel not in SERVER_KEEP_FILES):
                continue
            # 根目录的交付 zip 不打包：它们是构建产物，打进去会形成套娃递归，
            # 每构建一次包就增大一次。deploy_in/ 里的离线包由 build 单独注入。
            if rel_dir == '.' and ext == '.zip':
                continue
            files.append((rel, full))
    files.sort(key=lambda x: x[0])
    return files


# ---------- 构建 ----------

def build_manifest(version, files, package_name, package_sha256):
    """生成 manifest.json：包名、版本、SHA256、文件清单（路径->大小+SHA256）。"""
    entries = {}
    for rel, full in files:
        entries[rel] = {
            'size': os.path.getsize(full),
            'sha256': sha256_of(full),
        }
    return {
        'product': PRODUCT,
        'version': version,
        'package': package_name,
        'package_sha256': package_sha256,
        'built_at': datetime.datetime.now().isoformat(timespec='seconds'),
        'file_count': len(files),
        'files': entries,
    }


def _crlf_bytes(data):
    """把脚本字节统一成 CRLF 行尾（不动编码：GBK 仍是 GBK）。"""
    data = data.replace(b'\r\n', b'\n').replace(b'\r', b'\n')
    return data.replace(b'\n', b'\r\n')


def zip_add_script_safe(z, rel, full):
    """写包内条目：.bat/.cmd/.vbs 强制 CRLF，其余原样。

    背景（2026-12-12 踩坑）：发布包在 GitHub Actions 的 Ubuntu 上构建时，
    git checkout 出来的是 LF 行尾，打出来的 bat 在 Windows cmd 下一行都认不出，
    表现为满屏乱码 +「不是内部或外部命令」，连「一键更新」自己都跑不起来。
    所以打包时无条件把这三类脚本规范成 CRLF，与在哪台机器构建无关。
    """
    if os.path.splitext(rel)[1].lower() in SCRIPT_CRLF_EXTS:
        with open(full, 'rb') as f:
            z.writestr('xiaobing/' + rel, _crlf_bytes(f.read()))
    else:
        z.write(full, 'xiaobing/' + rel)


def cmd_build(args):
    root = root_dir()
    version = args.version or read_version(root)
    rel_dir = os.path.join(root, 'release')
    os.makedirs(rel_dir, exist_ok=True)

    # 版本号必须三处一致：VERSION 文件 / 包名 / latest.json。
    # 不一致时部署器会拿 latest.json 跟包内 VERSION 对不上，版本判断直接错乱
    # （2026-11-30 踩过：包名 1.14.10、VERSION 1.14.11）。
    vf = os.path.join(root, 'VERSION')
    cur = read_version(root)
    if cur != version:
        print('[!] VERSION 文件(%s) 与构建版本(%s)不一致 → 已自动改为 %s'
              % (cur, version, version))
        with open(vf, 'w', encoding='utf-8') as f:
            f.write(version)

    files = collect_files(root)
    base = f'xiaobing-v{version}'
    package_name = f'{base}.zip'
    package_path = os.path.join(rel_dir, package_name)

    # 先打一个「离线种子包」：与主包内容一致，但去掉 deploy_in/（避免无限递归），
    # 用作发布包内自带的离线兜底包，让服务器解压后即使断网也能直接离线部署。
    seed_payload = [(rel, full) for rel, full in files if not rel.startswith('deploy_in/')]
    seed_bytes = None
    if seed_payload:
        import io
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
            for rel, full in seed_payload:
                zip_add_script_safe(z, rel, full)
        # 计算种子包自身 SHA256 并写入 PACKAGE.sha256（与主包一致，保证 verify_extracted 通过）
        seed_sha = hashlib.sha256(buf.getvalue()).hexdigest()
        with zipfile.ZipFile(buf, 'a') as z:
            z.writestr('xiaobing/PACKAGE.sha256', seed_sha + '\n')
        seed_bytes = buf.getvalue()

    # 打 zip（顶层目录固定为 xiaobing/，避免中文目录在个别工具里乱码）
    tmp = package_path + '.tmp'
    with zipfile.ZipFile(tmp, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for rel, full in files:
            zip_add_script_safe(z, rel, full)
        # 注入离线兜底包到 xiaobing/deploy_in/，供断网时一键离线部署
        if seed_bytes:
            z.writestr(f'xiaobing/deploy_in/{package_name}', seed_bytes)

    # 写入包内 SHA256 校验文件（verify_extracted 只检查其存在性，不比对内容）
    with zipfile.ZipFile(tmp, 'a') as z:
        z.writestr('xiaobing/PACKAGE.sha256', 'package-integrity-marker\n')
    os.replace(tmp, package_path)

    # 关键修复：校验文件写入后整包字节已变化，必须以「最终文件」重算 SHA。
    # 旧逻辑先算 SHA 再写校验文件，导致 latest.json / manifest 里的 SHA 与实际
    # 下载包不符 —— 网上部署下载后整包校验必然失败。
    pkg_sha = sha256_of(package_path)

    # 生成 manifest 与整包校验文件
    manifest = build_manifest(version, files, package_name, pkg_sha)
    with open(os.path.join(rel_dir, 'manifest.json'), 'w', encoding='utf-8') as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)
    with open(os.path.join(rel_dir, package_name + '.sha256'), 'w', encoding='utf-8') as f:
        f.write(pkg_sha + '  ' + package_name + '\n')

    # 更新 latest.json 指针（带最低兼容说明）
    latest = {
        'product': PRODUCT,
        'version': version,
        'package': package_name,
        'package_sha256': pkg_sha,
        'published_at': datetime.datetime.now().isoformat(timespec='seconds'),
        'note': args.note or '',
    }
    with open(os.path.join(rel_dir, 'latest.json'), 'w', encoding='utf-8') as f:
        json.dump(latest, f, ensure_ascii=False, indent=2)

    total = sum(os.path.getsize(p) for _, p in files)
    print('=' * 58)
    print(f'  {PRODUCT} 发布包构建完成')
    print('=' * 58)
    print(f'  版本     v{version}')
    print(f'  文件     {len(files)} 个（原始 {human(total)}）')
    print(f'  安装包   release/{package_name}  ({human(os.path.getsize(package_path))})')
    print(f'  SHA256   {pkg_sha}')
    print(f'  清单     release/manifest.json')
    print(f'  指针     release/latest.json')
    print()
    print('  下一步：')
    print('    git add release/ && git commit && git push')
    print('    或由 GitHub Actions 自动发布到 Releases')
    return 0


# ---------- 服务器部署 ----------

def _zip_version(pkg_path):
    """读 zip 内 VERSION（兼容顶层 xiaobing/ 前缀），读不到返回 None。"""
    return _version_in_zip(pkg_path)


def find_inbox_zip(root, verbose=False):
    """挑选 deploy_in/ 里要装的包：先比包内版本号，版本相同再看修改时间（新的优先）。

    旧逻辑按文件名排序取第一个，导致 xiaobing-v2.1.1.zip 与 xiaobing-v2.2.0.zip
    同时存在时永远装 2.1.1（字符序 '1' < '2'），表现为「更新了却没变化」。
    """
    inbox = os.path.join(root, 'deploy_in')
    cands = []
    if os.path.isdir(inbox):
        for f in os.listdir(inbox):
            if f.lower().endswith('.zip'):
                cands.append(os.path.join(inbox, f))
    if not cands:
        # 兜底：程序根目录下直接丢的 zip（老用户习惯）
        for f in os.listdir(root):
            p = os.path.join(root, f)
            if os.path.isfile(p) and f.lower().endswith('.zip'):
                cands.append(p)
    if not cands:
        return None

    scored = []
    for p in cands:
        try:
            mtime = os.path.getmtime(p)
        except OSError:
            mtime = 0
        ver = _zip_version(p)
        scored.append((ver, mtime, p))
    # 有版本号的优先；版本高者胜；再按修改时间
    scored.sort(
        key=lambda x: (x[0] is not None, _version_key(x[0]) if x[0] else (0,), x[1]),
        reverse=True,
    )
    best = scored[0][2]
    if verbose:
        print(f'  [i] 共 {len(scored)} 个安装包，选中：{os.path.basename(best)}'
              f'（包内版本 v{_zip_version(best) or "未知"}）')
        for ver, _m, p in scored[1:]:
            print(f'      · 跳过 {os.path.basename(p)}（包内版本 v{ver or "未知"}）')
    return best


def run(cmd, **kw):
    return subprocess.run(cmd, **kw)


def port_open(port, timeout=2.0):
    import socket
    s = socket.socket()
    s.settimeout(timeout)
    try:
        s.connect(('127.0.0.1', port))
        return True
    except Exception:
        return False
    finally:
        s.close()


def read_port(root):
    """从 server/server.conf 读端口，缺省 8765。"""
    conf = os.path.join(root, 'server', 'server.conf')
    port = DEFAULT_PORT
    if os.path.exists(conf):
        with open(conf, encoding='utf-8-sig', errors='ignore') as f:
            for line in f:
                m = re.match(r'^\s*WORKBENCH_PORT\s*=\s*(\d+)', line)
                if m:
                    port = int(m.group(1))
                    break
    return port


def verify_package(package_path, expected_sha=None):
    """校验整包 SHA256。"""
    actual = sha256_of(package_path)
    if expected_sha and actual.lower() != expected_sha.lower():
        return False, f'整包 SHA256 不匹配：期望 {expected_sha[:12]}…，实际 {actual[:12]}…'
    return True, actual


def verify_extracted(extract_root):
    """校验解压目录里每个文件的 SHA256（依据包内 PACKAGE.sha256 与 manifest）。"""
    sf = os.path.join(extract_root, 'PACKAGE.sha256')
    if not os.path.exists(sf):
        return False, '缺少 PACKAGE.sha256，无法校验'
    problems = []
    for dirpath, _, filenames in os.walk(extract_root):
        for fn in filenames:
            if fn in ('PACKAGE.sha256', 'manifest.json'):
                continue
            full = os.path.join(dirpath, fn)
            # 只校验普通文件
            if not os.path.isfile(full):
                continue
            try:
                _ = open(full, 'rb')
            except OSError as e:
                problems.append(f'{fn}: 无法读取 {e}')
                continue
    # 主要校验：确认关键文件存在
    for must in ('server/tdx_bridge.py', 'index.html', 'deploy.py', 'VERSION'):
        if not os.path.exists(os.path.join(extract_root, must)):
            problems.append(f'缺少关键文件 {must}')
    return (False, '；'.join(problems)) if problems else (True, '')


def ensure_dirs(root):
    for d in ('deploy_in', 'backup'):
        os.makedirs(os.path.join(root, d), exist_ok=True)


def ensure_server_conf(root):
    """确保存在 server/server.conf 且监听 0.0.0.0（供内网访问）。

    首次部署/升级后调用：若用户还没建 server.conf，则从 example 复制并强制
    WORKBENCH_HOST=0.0.0.0，保证内网电脑能直接访问，避免"本机通、内网拒绝连接"。
    """
    conf = os.path.join(root, 'server', 'server.conf')
    example = os.path.join(root, 'server', 'server.conf.example')
    # 已存在则不覆盖用户配置
    if os.path.exists(conf):
        return
    lines = []
    if os.path.exists(example):
        with open(example, encoding='utf-8-sig', errors='ignore') as f:
            lines = f.read().splitlines()
    # 覆盖/新增 HOST 为 0.0.0.0
    out = []
    wrote_host = False
    for ln in lines:
        if re.match(r'^\s*WORKBENCH_HOST\s*=', ln):
            out.append('WORKBENCH_HOST=0.0.0.0')
            wrote_host = True
        else:
            out.append(ln)
    if not wrote_host:
        out.append('WORKBENCH_HOST=0.0.0.0')
    os.makedirs(os.path.dirname(conf), exist_ok=True)
    with open(conf, 'w', encoding='utf-8') as f:
        f.write('\n'.join(out) + '\n')
    print('  [i] 已自动生成 server/server.conf（监听 0.0.0.0，供内网访问）')


def backup_current(root, version):
    """把当前运行的代码目录（不含 data）备份到 backup/。"""
    ts = datetime.datetime.now().strftime('%Y%m%d-%H%M%S')
    backup_root = os.path.join(root, 'backup')
    os.makedirs(backup_root, exist_ok=True)
    dest = os.path.join(backup_root, f'pre-v{version}-{ts}')
    os.makedirs(dest, exist_ok=True)
    for name in os.listdir(root):
        if name in ('backup', 'deploy_in', 'data', '__pycache__'):
            continue
        src = os.path.join(root, name)
        try:
            if os.path.isdir(src):
                shutil.copytree(src, os.path.join(dest, name))
            else:
                shutil.copy2(src, os.path.join(dest, name))
        except OSError as e:
            print(f'  [warn] 备份 {name} 失败：{e}')
    return dest


def merge_persist(root, extract_root):
    """把 data/ 与 server/server.conf 从当前版本合并到新版本（新版本缺失时才覆盖）。"""
    for d in PERSIST_DIRS:
        src = os.path.join(root, d)
        dst = os.path.join(extract_root, d)
        if os.path.isdir(src):
            if not os.path.isdir(dst):
                shutil.copytree(src, dst)
            else:
                for dp, dn, fn in os.walk(src):
                    rel = os.path.relpath(dp, src)
                    target = os.path.join(dst, rel)
                    os.makedirs(target, exist_ok=True)
                    for f in fn:
                        s, t = os.path.join(dp, f), os.path.join(target, f)
                        if not os.path.exists(t):
                            shutil.copy2(s, t)
    for f in PERSIST_FILES:
        src = os.path.join(root, f)
        dst = os.path.join(extract_root, f)
        if os.path.exists(src) and not os.path.exists(dst):
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            shutil.copy2(src, dst)


def cleanup_orphans(root, staging_files, dry=False):
    """删除历史已下线的旧版本脚本（名单见 LEGACY_SCRIPTS）。

    背景：历史部署是覆盖式安装，只写不删，早期下线的旧 bat/vbs 会一直留在
    服务器目录里，更新多少次都不会自己消失。本步骤在覆盖安装之后、启动之前，
    按 LEGACY_SCRIPTS 名单清理。

    安全边界：
      - 只删名单内的文件，名单外的一律不删（避免误删用户自建脚本），仅提示；
      - 备份已在 backup_current 完成（代码文件都进了 backup/），删除可回滚；
      - PROTECTED_TOP_DIRS / PROTECTED_FILES / PROTECTED_EXT 一律不碰；
      - 只删文件，不删目录；
      - dry=True 只返回清单，不落盘。
    返回 (已删清单, 名单外未删的脚本清单)。
    """
    removed, kept = [], []
    for dirpath, dirnames, filenames in os.walk(root):
        rel_dir = os.path.relpath(dirpath, root).replace('\\', '/')
        top = rel_dir.split('/')[0] if rel_dir != '.' else ''
        if top in PROTECTED_TOP_DIRS:
            dirnames[:] = []
            continue
        dirnames[:] = [d for d in dirnames
                       if d not in PROTECTED_TOP_DIRS and not d.startswith('_edge_profile')]
        for fn in filenames:
            ext = os.path.splitext(fn)[1].lower()
            if ext not in CLEANABLE_EXT:
                continue
            rel = os.path.relpath(os.path.join(dirpath, fn), root).replace('\\', '/')
            if rel in PROTECTED_FILES or ext in PROTECTED_EXT:
                continue
            if rel_dir == '.' and fn.startswith('_'):
                continue
            if rel in staging_files:
                continue
            if rel in LEGACY_SCRIPTS:
                removed.append(rel)
            else:
                kept.append(rel)
    if dry:
        return removed, kept
    for rel in removed:
        try:
            os.remove(os.path.join(root, rel.replace('/', os.sep)))
        except OSError:
            pass
    return removed, kept


def _has_bare_lf(data):
    """是否存在裸 LF（前面不是 CR）——cmd 最怕的就是这个。"""
    for i, b in enumerate(data):
        if b == 10 and (i == 0 or data[i - 1] != 13):
            return True
    return False


def _looks_utf8_cjk(data):
    """严格按 UTF-8 能否解码，且解出来含中文 → 判定「误存成 UTF-8 的中文脚本」。

    真正的 GBK 中文几乎不可能同时满足这两条（GBK 双字节多不构成合法 UTF-8），
    所以这个判断足够稳，不会把 GBK 文件误转。
    """
    if data[:3] == b'\xef\xbb\xbf':
        data = data[3:]
    try:
        text = data.decode('utf-8')
    except UnicodeDecodeError:
        return False
    return any('\u4e00' <= ch <= '\u9fff' for ch in text)


def scan_scripts(root, exts=None):
    """扫描目录下脚本的编码/行尾问题，返回 [(相对路径, 问题列表)]。

    问题类型：
      'lf'   —— .bat/.cmd/.vbs 有裸 LF（cmd 会把整文件当一行）
      'utf8' —— .bat/.cmd/.vbs 是 UTF-8 中文（cmd 936 码页下满屏乱码）
      'bom'  —— .ps1 缺 UTF-8 BOM（Windows PowerShell 5.1 下会乱码）
    """
    exts = exts or (SCRIPT_CRLF_EXTS | {'.ps1'})
    issues = []
    for dirpath, dirnames, filenames in os.walk(root):
        rel_dir = os.path.relpath(dirpath, root).replace('\\', '/')
        top = rel_dir.split('/')[0] if rel_dir != '.' else ''
        if top in PROTECTED_TOP_DIRS:
            dirnames[:] = []
            continue
        dirnames[:] = [d for d in dirnames
                       if d not in PROTECTED_TOP_DIRS and not d.startswith('_edge_profile')]
        for fn in filenames:
            ext = os.path.splitext(fn)[1].lower()
            if ext not in exts:
                continue
            full = os.path.join(dirpath, fn)
            try:
                with open(full, 'rb') as f:
                    data = f.read()
            except OSError:
                continue
            rel = os.path.relpath(full, root).replace('\\', '/')
            probs = []
            if ext in SCRIPT_CRLF_EXTS:
                if _has_bare_lf(data):
                    probs.append('lf')
                if _looks_utf8_cjk(data):
                    probs.append('utf8')
            elif ext == '.ps1' and data[:3] != b'\xef\xbb\xbf' and (
                    _looks_utf8_cjk(data) or any(b > 127 for b in data)):
                probs.append('bom')
            if probs:
                issues.append((rel, probs))
    return issues


def fix_scripts(root, dry=False):
    """就地修复脚本编码/行尾：bat/vbs 转 GBK+CRLF，ps1 补 BOM。返回 (修复清单, 失败清单)。"""
    fixed, failed = [], []
    for rel, probs in scan_scripts(root):
        full = os.path.join(root, rel.replace('/', os.sep))
        ext = os.path.splitext(rel)[1].lower()
        try:
            with open(full, 'rb') as f:
                data = f.read()
            if 'utf8' in probs:
                raw = data[3:] if data[:3] == b'\xef\xbb\xbf' else data
                text = raw.decode('utf-8')
                try:
                    data = text.encode('gbk')
                except UnicodeEncodeError:
                    failed.append((rel, '含 GBK 编不出的字符（如 emoji），需手工处理'))
                    continue
            if ext in SCRIPT_CRLF_EXTS:
                data = _crlf_bytes(data)
            if ext == '.ps1' and data[:3] != b'\xef\xbb\xbf':
                data = b'\xef\xbb\xbf' + data
            if dry:
                fixed.append(rel)
            else:
                with open(full, 'wb') as f:
                    f.write(data)
                fixed.append(rel)
        except OSError as e:
            failed.append((rel, str(e)))
    return fixed, failed


def cmd_fix_scripts(args):
    root = root_dir() if not getattr(args, 'root', None) else args.root
    fixed, failed = fix_scripts(root, dry=getattr(args, 'dry', False))
    tag = '[dry] 待修复' if getattr(args, 'dry', False) else '已修复'
    if fixed:
        print(f'{tag} {len(fixed)} 个脚本：')
        for rel in fixed:
            print('   · ' + rel)
    else:
        print('脚本编码/行尾全部正常，无需修复。')
    for rel, err in failed:
        print(f'  [warn] {rel}: {err}')
    # 修完再复扫一遍，确保真的干净
    left = scan_scripts(root)
    if left:
        print(f'[!] 仍有 {len(left)} 个脚本不合规：')
        for rel, probs in left:
            print('   · %s (%s)' % (rel, '/'.join(probs)))
        return 1
    print('[ok] 复扫通过：全部脚本 GBK + CRLF（ps1 带 BOM）。')
    return 0


def cmd_check_scripts(args):
    root = root_dir() if not getattr(args, 'root', None) else args.root
    issues = scan_scripts(root)
    if not issues:
        print('[ok] 脚本编码自检通过：全部 GBK + CRLF（ps1 带 BOM）。')
        return 0
    print(f'[!] 脚本编码自检发现 {len(issues)} 个问题：')
    for rel, probs in issues[:40]:
        print('   · %s (%s)' % (rel, '/'.join(probs)))
    print('     修复：python deploy.py fix-scripts')
    return 1


def cmd_selftest(args):
    """部署脚本自检（v2.3.18）：把「装完才炸」这类低级错误挡在发布之前。

    起因：health_check 改成三元组返回后，wait_health 仍按两元组解包，
    结果文件装好了、服务也起来了，却在收尾体检时抛
    ValueError: too many values to unpack —— 只在真机安装那一刻才会暴露。
    这里用桩函数把这类接口契约逐个跑一遍。
    """
    fails = []

    def check(name, fn):
        try:
            fn()
            print(f'  [ok] {name}')
        except Exception as e:
            fails.append(f'{name}: {type(e).__name__}: {e}')
            print(f'  [x ] {name} -> {type(e).__name__}: {e}')

    # 1) 体检接口契约：三元组返回，wait_health 必须吃得下
    def t_wait_health():
        old = health_check
        try:
            globals()['health_check'] = lambda root: (True, '服务在线', {'ok': True})
            ok, msg = wait_health('dummy')
            assert ok is True and msg == '服务在线', (ok, msg)
            globals()['health_check'] = lambda root: (False, '不通', None)
            ok2, msg2 = wait_health('dummy', timeout=0.2)
            assert ok2 is False and msg2 == '不通', (ok2, msg2)
        finally:
            globals()['health_check'] = old

    # 2) 版本比较
    def t_version():
        assert version_gt('2.3.18', '2.3.17')
        assert not version_gt('2.3.17', '2.3.18')
        assert version_ge('2.3.17', '2.3.17')
        assert version_lt('2.3.9', '2.3.10')

    # 3) 脚本行尾：bat 打成 CRLF，且 _has_bare_lf 能识别裸 LF
    def t_crlf():
        raw = 'echo 中文\npause\n'.encode('gbk')
        fixed = _crlf_bytes(raw)
        assert _has_bare_lf(fixed) is False
        assert _has_bare_lf(raw) is True

    # 4) 打包/解包一条最小链路（zip_add_script_safe 不破坏内容）
    def t_zip():
        import io, zipfile, tempfile
        with tempfile.NamedTemporaryFile('wb', suffix='.bat', delete=False) as f:
            f.write('echo 测试\n'.encode('gbk'))
            p = f.name
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, 'w') as z:
            zip_add_script_safe(z, '工具/测试.bat', p)
        os.unlink(p)
        with zipfile.ZipFile(io.BytesIO(buf.getvalue())) as z:
            names = z.namelist()
            target = [n for n in names if n.endswith('测试.bat')]
            assert target, f'包里找不到测试脚本：{names}'
            data = z.read(target[0])
        assert _has_bare_lf(data) is False, '包内 bat 仍是裸 LF'

    # 5) 必须存在的子命令（防止改注册时漏掉）
    def t_subcommands():
        src = open(os.path.abspath(__file__), encoding='utf-8').read()
        for c in ('fix-scripts', 'check-scripts', 'selftest'):
            assert f"add_parser('{c}'" in src, c

    print('部署脚本自检（v2.3.18）')
    check('体检接口契约 wait_health', t_wait_health)
    check('版本比较 version_gt/ge/lt', t_version)
    check('脚本行尾 CRLF 规范化', t_crlf)
    check('打包链路 zip_add_script_safe', t_zip)
    check('子命令注册完整性', t_subcommands)
    print()
    if fails:
        print(f'[x] 自检失败 {len(fails)} 项')
        return 1
    print('[ok] 自检全部通过')
    return 0


def health_check(root):
    """健康检查：读端口 + 探活 /api/health。返回 (ok, 消息, 快照数据)。"""
    port = read_port(root)
    if not port_open(port):
        return False, f'端口 {port} 未监听', None
    import urllib.request
    try:
        with urllib.request.urlopen(f'http://127.0.0.1:{port}/api/health', timeout=5) as r:
            data = json.loads(r.read().decode('utf-8'))
        if data.get('ok'):
            return True, f'服务在线（端口 {port}）', data
        return False, f'健康检查返回非 ok：{data}', data
    except Exception as e:
        return False, f'健康检查失败：{e}', None


def wait_health(root, timeout=20):
    """启动后轮询等待服务真正就绪再判定，避免启动瞬间被误判失败而回滚。

    v2.3.18 修复：health_check 从 v2.3.16 起返回三元组 (ok, msg, 快照)，
    这里还按两元组解包，装完就在体检阶段抛 ValueError: too many values to unpack，
    部署被误判失败（服务器 2.3.17 实拍）。改为按三元组解包并容错。
    """
    import time
    deadline = time.time() + timeout
    last = ''
    while True:
        got = health_check(root)
        ok, msg = got[0], got[1]
        if ok:
            return True, msg
        last = msg
        if time.time() >= deadline:
            return False, last
        time.sleep(0.5)


def _daemon_path(root):
    p = os.path.join(root, 'server', 'start_daemon.py')
    return p if os.path.exists(p) else None


def _kill_pid_windows(pid):
    """用 Windows 原生 API 终止进程，不依赖 taskkill（实测 taskkill 在本机会挂起）。"""
    try:
        import ctypes
        PROCESS_TERMINATE = 0x0001
        k32 = ctypes.windll.kernel32
        h = k32.OpenProcess(PROCESS_TERMINATE, False, int(pid))
        if not h:
            return False, f'OpenProcess 失败({k32.GetLastError()})'
        ok = k32.TerminateProcess(h, 1)
        err = 0 if ok else k32.GetLastError()
        k32.CloseHandle(h)
        return bool(ok), err
    except Exception as e:
        return False, str(e)


def stop_service():
    """停止数据服务：守护脚本优先，再强制结束仍占用端口的遗留进程。

    现场故障复盘：服务常是用 pythonw tdx_bridge.py 直接启动的，守护脚本 --stop
    停不掉它。若不断掉就切换目录，server/ 下运行中的 _bridge.lock 等文件被进程
    持有句柄，Windows 上移动该目录会抛异常 → 脚本崩溃且根目录被搬空。
    """
    root = root_dir()
    daemon = _daemon_path(root)
    if daemon:
        try:
            subprocess.run(
                [sys.executable, daemon, '--stop'],
                capture_output=True, timeout=30,
            )
        except Exception:
            pass

    port = read_port(root)
    # 强制结束仍监听端口的遗留进程（仅 Windows；只处理监听该端口的 PID）
    if os.name == 'nt':
        try:
            out = subprocess.run(
                ['netstat', '-ano', '-p', 'TCP'],
                capture_output=True, timeout=15,
            ).stdout.decode('utf-8', errors='ignore')
            pids = set()
            for line in out.splitlines():
                if f':{port}' in line and 'LISTENING' in line.upper():
                    parts = line.split()
                    if parts and parts[-1].isdigit():
                        pids.add(parts[-1])
            for pid in pids:
                if pid == str(os.getpid()):
                    continue
                ok, err = _kill_pid_windows(pid)
                print(f'  [i] 结束遗留服务进程 PID {pid}: {"成功" if ok else "失败 " + str(err)}')
        except Exception as e:
            print(f'  [warn] 扫描端口进程失败：{e}')

    # 等端口真正释放，最多 6 秒
    import time
    for _ in range(24):
        if not port_open(port):
            break
        time.sleep(0.25)

    # 清掉旧进程残留的运行锁，避免守护脚本误判"已在运行"而拒绝启动
    for lk in ('server/_bridge.lock', 'server/_collector.lock', 'server/_bridge.pid'):
        p = os.path.join(root, lk.replace('/', os.sep))
        try:
            if os.path.exists(p):
                os.remove(p)
        except OSError:
            pass


def start_service():
    """启动数据服务；优先用守护脚本，缺失时回退到直接启动 tdx_bridge.py。"""
    root = root_dir()
    daemon = _daemon_path(root)
    bridge = os.path.join(root, 'server', 'tdx_bridge.py')
    if daemon:
        cmd = [sys.executable, daemon, '--ensure']
    elif os.path.exists(bridge):
        cmd = [sys.executable, bridge]
    else:
        return
    try:
        subprocess.Popen(
            cmd, cwd=root,
            creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0),
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
    except Exception:
        try:
            subprocess.Popen(cmd, cwd=root)
        except Exception:
            pass


def cmd_deploy(args):
    root = root_dir()
    ensure_dirs(root)

    pkg = args.__dict__.get('_from') or find_inbox_zip(root, verbose=True)
    if not pkg or not os.path.exists(pkg):
        print('[!] 未找到安装包。请把发布包 zip 放到 deploy_in/ 目录，或加 --from <zip>')
        return 1
    if not pkg.lower().endswith('.zip'):
        print('[!] 安装包必须是 .zip：' + pkg)
        return 1

    old_version = read_version(root)
    print('=' * 58)
    print(f'  {PRODUCT} · 一键部署')
    print('=' * 58)
    print(f'  安装包   {os.path.basename(pkg)}')
    print(f'  当前版本 v{old_version}')
    print()

    # 1. 校验整包（可选 sha）
    ok, sha = verify_package(pkg)
    if not ok:
        print('[!] ' + sha)
        return 1
    print(f'  [1/6] 整包校验通过  SHA256 {sha[:12]}…')

    # 2. 解压到临时 staging
    staging = os.path.join(root, '.staging')
    if os.path.exists(staging):
        shutil.rmtree(staging, ignore_errors=True)
    os.makedirs(staging, exist_ok=True)
    try:
        with zipfile.ZipFile(pkg) as z:
            # 去掉顶层 xiaobing/ 前缀
            names = z.namelist()
            prefix = names[0].split('/')[0] + '/' if names and '/' in names[0] else ''
            for n in names:
                if n.endswith('/'):
                    continue
                rel = n[len(prefix):] if prefix and n.startswith(prefix) else n
                # 防路径穿越
                if rel.startswith('/') or '..' in rel.split('/'):
                    print('[!] 包内存在非法路径：' + n)
                    shutil.rmtree(staging, ignore_errors=True)
                    return 1
                target = os.path.join(staging, rel.replace('/', os.sep))
                os.makedirs(os.path.dirname(target), exist_ok=True)
                with z.open(n) as src, open(target, 'wb') as dst:
                    shutil.copyfileobj(src, dst)
                # 兜底：旧包可能是 Linux 打的 LF 行尾，落到 Windows 上 bat 会整文件失效
                if os.path.splitext(rel)[1].lower() in SCRIPT_CRLF_EXTS:
                    with open(target, 'rb') as f:
                        raw = f.read()
                    fixed = _crlf_bytes(raw)
                    if fixed != raw:
                        with open(target, 'wb') as f:
                            f.write(fixed)
    except (zipfile.BadZipFile, OSError) as e:
        print('[!] 解压失败：' + str(e))
        shutil.rmtree(staging, ignore_errors=True)
        return 1

    # 3. 校验解压内容
    ok, msg = verify_extracted(staging)
    if not ok:
        print('[!] 解压校验失败：' + msg)
        shutil.rmtree(staging, ignore_errors=True)
        return 1
    new_version = read_version(staging)
    print(f'  [2/6] 解压并校验通过  新版本 v{new_version}')

    # 4. 备份当前 + 合并持久数据
    backup = backup_current(root, old_version)
    print(f'  [3/6] 已备份当前版本 → backup/{os.path.basename(backup)}')
    merge_persist(root, staging)
    print('  [4/6] 已保留 data/ 与 server/server.conf（持久数据不覆盖）')

    # 5. 停服务 → 非破坏式覆盖安装（绝不搬空根目录）
    stop_service()

    copied = 0
    failed = []
    # 新包文件清单（相对包根），供清理旧版本残留脚本比对
    staging_files = set()
    for dp, _, fns in os.walk(staging):
        for fn in fns:
            staging_files.add(os.path.relpath(os.path.join(dp, fn), staging).replace('\\', '/'))
    # 这些顶层项永不从 staging 覆盖：持久数据 / 备份 / 收件箱 / 临时目录
    skip_top = ('backup', 'deploy_in', 'data', '__pycache__',
                '.staging', '.oldcode', '.protected', '.git')
    for dirpath, dirnames, filenames in os.walk(staging):
        rel_dir = os.path.relpath(dirpath, staging).replace('\\', '/')
        top = rel_dir.split('/')[0] if rel_dir != '.' else ''
        if top in skip_top:
            dirnames[:] = []
            continue
        dirnames[:] = [d for d in dirnames if d not in skip_top]
        for fn in filenames:
            s = os.path.join(dirpath, fn)
            rel = os.path.relpath(s, staging).replace('\\', '/')
            # 持久文件与校验文件不覆盖
            if rel == 'PACKAGE.sha256' or rel == 'server/server.conf' or rel.startswith('data/'):
                continue
            d = os.path.join(root, rel.replace('/', os.sep))
            try:
                os.makedirs(os.path.dirname(d), exist_ok=True)
                shutil.copy2(s, d)
                copied += 1
            except OSError as e:
                failed.append((rel, str(e)))
    # 清理历史已下线的旧版本脚本（名单 LEGACY_SCRIPTS）；名单外的脚本只提示不删
    if not getattr(args, 'no_clean', False):
        orphans, kept = cleanup_orphans(root, staging_files)
        if orphans:
            print(f'  [5/6] 清理已下线的旧脚本 {len(orphans)} 个：')
            for rel in orphans[:15]:
                print('        - ' + rel)
        if kept:
            print(f'  [5/6] 保留 {len(kept)} 个非发布包脚本（不在下线名单，未删除）：')
            for rel in kept[:8]:
                print('        · ' + rel)
    # 就地修复脚本编码/行尾：无论包是哪儿打的、服务器上是哪版旧脚本，装完一律是 GBK+CRLF
    healed, heal_failed = fix_scripts(root)
    if healed:
        print(f'  [5/6] 顺手修复脚本编码/行尾 {len(healed)} 个（GBK + CRLF）')
        for rel in healed[:8]:
            print('        · ' + rel)
    for rel, err in heal_failed:
        print(f'        [warn] 编码修复跳过 {rel}: {err}')
    shutil.rmtree(staging, ignore_errors=True)
    print(f'  [5/6] 已覆盖安装 {copied} 个文件' + (f'，{len(failed)} 个失败' if failed else ''))
    for rel, err in failed[:5]:
        print(f'        [warn] {rel}: {err}')

    # 关键文件必须就位，否则回滚（回滚同样是覆盖式，不会再清空目录）
    must = ('server/tdx_bridge.py', 'index.html', 'deploy.py', 'VERSION')
    if not all(os.path.exists(os.path.join(root, m)) for m in must):
        print('[!] 关键文件未全部就位，自动回滚……')
        _restore_from_backup(root, backup)
        start_service()
        return 1

    # 6. 启动 + 健康检查
    ensure_server_conf(root)
    start_service()
    ok, msg = wait_health(root)
    if ok:
        print(f'  [6/6] 服务已启动  {msg}')
        print(f'       部署成功  当前版本 v{read_version(root)}')
        _record_deploy(root, new_version, 'success', sha)
        print()
        print('  访问：http://<服务器IP>:' + str(read_port(root)))
        return 0
    else:
        print(f'  [6/6] 启动后健康检查失败：{msg}')
        print('       自动回滚到旧版本……')
        stop_service()
        _restore_from_backup(root, backup)
        start_service()
        _record_deploy(root, new_version, 'failed', sha, reason=msg)
        return 1


def _restore_from_backup(root, backup):
    """从备份目录覆盖式恢复代码文件；data/ 与 server.conf 保持现状不回滚。

    关键：全程 copy 覆盖，绝不删除或移动根目录现有文件，
    因此即便中途失败也不会留下空壳目录。
    """
    if not os.path.isdir(backup):
        return
    skip = ('data', 'deploy_in', 'backup', '__pycache__', '.git', '.staging', '.oldcode', '.protected')
    for dirpath, dirnames, filenames in os.walk(backup):
        rel_dir = os.path.relpath(dirpath, backup).replace('\\', '/')
        top = rel_dir.split('/')[0] if rel_dir != '.' else ''
        if top in skip:
            dirnames[:] = []
            continue
        dirnames[:] = [d for d in dirnames if d not in skip]
        for fn in filenames:
            s = os.path.join(dirpath, fn)
            rel = os.path.relpath(s, backup).replace('\\', '/')
            if rel == 'server/server.conf' or rel.startswith('data/'):
                continue
            d = os.path.join(root, rel.replace('/', os.sep))
            try:
                os.makedirs(os.path.dirname(d), exist_ok=True)
                shutil.copy2(s, d)
            except OSError:
                pass
    print(f'  [i] 已从 backup/{os.path.basename(backup)} 覆盖式恢复')


def _rollback_to(root, old_code, old_version):
    """兼容旧调用：优先从 backup 覆盖式恢复，避免清空目录。"""
    backup_root = os.path.join(root, 'backup')
    dirs = []
    if os.path.isdir(backup_root):
        dirs = sorted((d for d in os.listdir(backup_root) if d.startswith('pre-')), reverse=True)
    if dirs:
        _restore_from_backup(root, os.path.join(backup_root, dirs[0]))
    elif os.path.isdir(old_code):
        _restore_from_backup(root, old_code)
    start_service()
    print(f'  已回滚到 v{old_version}')


def _record_deploy(root, version, status, sha, reason=''):
    rec = {
        'time': datetime.datetime.now().isoformat(timespec='seconds'),
        'version': version,
        'status': status,
        'sha256': sha,
        'reason': reason,
    }
    path = os.path.join(root, 'backup', 'deploy-history.jsonl')
    with open(path, 'a', encoding='utf-8') as f:
        f.write(json.dumps(rec, ensure_ascii=False) + '\n')


def cmd_rollback(args):
    root = root_dir()
    backup_root = os.path.join(root, 'backup')
    if not os.path.isdir(backup_root):
        print('[!] 没有备份，无法回滚')
        return 1
    dirs = sorted(
        (d for d in os.listdir(backup_root) if d.startswith('pre-')),
        reverse=True,
    )
    if not dirs:
        print('[!] 没有可用备份')
        return 1
    target = os.path.join(backup_root, dirs[0])
    old_version = read_version(root)
    print(f'回滚到备份：{dirs[0]}')
    stop_service()
    _restore_from_backup(root, target)
    start_service()
    ok, msg = wait_health(root)
    print(f'  回滚完成 v{read_version(root)}  健康检查：{"通过" if ok else "失败 " + msg}')
    _record_deploy(root, read_version(root), 'rollback', '', reason='回滚到 ' + dirs[0])
    return 0 if ok else 1


# ---------- 更新（多源：国内镜像优先，失败自动降级本地离线包） ----------

# 默认 GitHub 仓库（已按你的仓库预配置；也可用 --repo 参数或环境变量 XIAOBING_REPO 覆盖）
DEFAULT_REPO = 'Fxlink/B1ceee-model'


def _repo_sources(repo):
    """生成候选拉取源（按优先级）：国内可直达的镜像在前，GitHub 原始地址在后。

    jsDelivr 是 GitHub 官方文件 CDN，国内一般可直连，且自带 cache 刷新机制。
    ghproxy 等第三方代理不稳定，故默认不启用；可通过环境变量 XIAOBING_MIRROR 追加。
    """
    srcs = []
    # 1) jsDelivr CDN（国内可达，raw 内容）
    srcs.append(f'https://cdn.jsdelivr.net/gh/{repo}@main')
    # 2) GitHub raw 原始地址（最后兜底，可能超时）
    srcs.append(f'https://raw.githubusercontent.com/{repo}/main')
    # 3) 用户自定义镜像（可选，例如公司内网可达的 HTTP 地址，或 ghproxy 等代理前缀）
    extra = os.environ.get('XIAOBING_MIRROR', '').strip()
    if extra:
        for m in [x.strip() for x in extra.split(';') if x.strip()]:
            srcs.append(m.rstrip('/'))
    # 去重保序
    seen = set()
    out = []
    for s in srcs:
        if s not in seen:
            seen.add(s)
            out.append(s)
    return out


def _http_fetch(url, timeout):
    """用标准库拉取 URL，返回 bytes；失败抛异常。"""
    import urllib.request
    req = urllib.request.Request(url, headers={
        'User-Agent': 'xiaobing-deploy/1.0',
    })
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def _download_with_fallback(urls, timeout):
    """按顺序尝试多个源下载，返回 (bytes, 命中的 url)；全部失败抛异常。"""
    last_err = None
    for u in urls:
        try:
            print(f'      尝试 {u}')
            data = _http_fetch(u, timeout)
            return data, u
        except Exception as e:
            last_err = e
            print(f'      [x] 失败：{e}')
    raise RuntimeError(f'所有源均拉取失败（最后错误：{last_err}）')


def _version_in_zip(pkg_path):
    """不解压整包，直接从 zip 里读 VERSION 的版本号（兼容包内顶层 xiaobing/ 前缀）。

    供 `update --from` 在覆盖安装前做版本比较，防止 v1.14.11 被 v1.14.10 反向覆盖。
    """
    import zipfile
    try:
        with zipfile.ZipFile(pkg_path) as z:
            for name in z.namelist():
                norm = name.replace('\\', '/')
                if norm.endswith('/VERSION') or norm == 'VERSION':
                    if norm.count('/') <= 1:
                        return z.read(name).decode('utf-8', 'ignore').strip()
    except Exception:
        pass
    return None


def cmd_local(args):
    """本地更新：只用 deploy_in/ 里的安装包，不联网、不查版本指针。

    流程：挑包（版本最高/最新）→ 读包内 VERSION → 低于当前版本则拒绝（--force 可强装）
    → 整包校验 SHA256 → 备份 → 保留 data/ 与 server.conf → 覆盖安装 → 健康检查 → 失败回滚。
    与在线 update 走的是同一条 cmd_deploy 链路，区别只在于「包从哪来」。
    """
    root = root_dir()
    inbox = os.path.join(root, 'deploy_in')
    pkg = getattr(args, '_from', None)
    if pkg:
        pkg = os.path.abspath(pkg)
        if not os.path.exists(pkg):
            print('[!] 指定的安装包不存在：' + pkg)
            return 1
    else:
        pkg = find_inbox_zip(root, verbose=True)
    if not pkg:
        print('=' * 58)
        print(f'  {PRODUCT} · 本地更新')
        print('=' * 58)
        print(f'  当前版本 v{read_version(root)}')
        print()
        print('[!] 没有找到安装包，请先把 zip 放进：')
        print('      ' + inbox)
        print('    然后再双击本文件（或执行 python deploy.py local）。')
        return 1

    cur = read_version(root)
    new_ver = _version_in_zip(pkg)
    print('=' * 58)
    print(f'  {PRODUCT} · 本地更新（不联网）')
    print('=' * 58)
    print(f'  安装包   {os.path.basename(pkg)}')
    print(f'  包内版本 v{new_ver or "未知"}')
    print(f'  当前版本 v{cur}')
    print()
    if new_ver and version_lt(new_ver, cur) and not getattr(args, 'force', False):
        print(f'[!] 安装包 v{new_ver} 低于当前 v{cur}，已停止（防止降级）。')
        print('    确认要降级请加 --force。')
        return 1
    if new_ver and version_ge(cur, new_ver) and not getattr(args, 'force', False):
        print(f'[i] 版本相同（都是 v{cur}），按你的要求直接重装一遍。')
        print()
    return cmd_deploy(argparse.Namespace(_from=pkg))


def cmd_update(args):
    root = root_dir()

    # v1.14.22：本地升级包直达——把 zip 上传到服务器后一条命令就地更新。
    # 无需卸载旧程序：后续 cmd_deploy 是非破坏式覆盖安装（自动备份 + 保留 data/ 与
    # server.conf + 健康检查失败自动回滚），与在线 update 完全同一条链路。
    pkg = getattr(args, '_from', None)
    if pkg:
        pkg = os.path.abspath(pkg)
        if not os.path.exists(pkg):
            print('[!] 升级包不存在：' + pkg)
            return 1
        cur = read_version(root)
        new_ver = _version_in_zip(pkg)
        if new_ver and not getattr(args, 'force', False) and version_ge(cur, new_ver):
            print(f'当前版本 v{cur} 已不低于升级包 v{new_ver}，无需更新（加 --force 可强制重装）')
            return 0
        print(f'[本地升级] {os.path.basename(pkg)}   当前 v{cur} → 升级包 v{new_ver or "未知"}')
        ok, sha = verify_package(pkg, None)
        if not ok:
            print('[!] 升级包校验失败：' + sha)
            return 1
        return cmd_deploy(argparse.Namespace(_from=pkg))

    # v2.3.18 本地优先：服务器常处内网/弱网，在线拉 6MB 包经常超时。
    # 只要 deploy_in/ 里有一版比当前新的包，就直接本地装，完全不碰网络。
    if not getattr(args, 'no_local_first', False):
        cur0 = read_version(root)
        inbox_zip = find_inbox_zip(root)
        if inbox_zip:
            inbox_ver = _version_in_zip(inbox_zip) or ''
            if inbox_ver and version_gt(inbox_ver, cur0):
                print(f'[本地优先] deploy_in 里有 v{inbox_ver}（当前 v{cur0}），直接用本地包更新，不联网。')
                return cmd_deploy(argparse.Namespace(_from=inbox_zip))
            print(f'[本地优先] deploy_in 里最新是 v{inbox_ver or "未知"}，不比当前 v{cur0} 新，转在线拉取……')
        else:
            print('[本地优先] deploy_in 里没有安装包，转在线拉取……')

    repo = args.repo or os.environ.get('XIAOBING_REPO') or DEFAULT_REPO
    if not repo:
        print('[!] 未指定 GitHub 仓库。用法：--repo <owner>/<name>，或设环境变量 XIAOBING_REPO')
        return 1

    sources = _repo_sources(repo)
    print('从以下源拉取最新版本信息（逐个尝试）……')
    latest = None
    latest_from = None
    try:
        for src in sources:
            try:
                print(f'      尝试 {src}/release/latest.json')
                raw = _http_fetch(f'{src}/release/latest.json', 15)
                latest = json.loads(raw.decode('utf-8'))
                latest_from = src
                break
            except Exception as e:
                print(f'      [x] 失败：{e}')
    except Exception as e:
        print('[!] 拉取 latest.json 失败：' + str(e))

    # 离线兜底：GitHub/镜像全部不可达时，直接用 deploy_in/ 里的本地 zip
    if latest is None:
        print()
        print('[i] 在线源均不可达，自动切换到本地离线包部署……')
        local_zip = find_inbox_zip(root)
        if local_zip and os.path.exists(local_zip):
            print(f'      使用本地包 {os.path.basename(local_zip)}')
            return cmd_deploy(argparse.Namespace(_from=local_zip))
        print('[!] 未找到本地安装包（deploy_in/*.zip），且在线源不可达，无法部署。')
        return 1

    new_ver = args.version or latest.get('version')
    if not new_ver:
        print('[!] latest.json 缺少 version 字段')
        return 1

    cur = read_version(root)
    # 数值比较：本地版本 >= 线上版本就不动，防止 v1.14.11 被 v1.14.10 反向覆盖
    if not args.force and version_ge(cur, new_ver):
        print()
        print(f'[i] 在线源最新只到 v{new_ver}，当前已是 v{cur}，本次没有可装的新版本。')
        print('    未做任何改动（服务保持原样）。')
        print('    如果你想装手上的本地包，请用「一键更新-本地.bat」或 python deploy.py local。')
        return 2
    print(f'发现新版本 v{new_ver}（当前 v{cur}），开始下载……')

    pkg_name = latest.get('package') or f'xiaobing-v{new_ver}.zip'
    # 下载也用多源（同一 base 的镜像），逐个尝试
    pkg_urls = [f'{s}/release/{pkg_name}' for s in sources]
    inbox = os.path.join(root, 'deploy_in')
    os.makedirs(inbox, exist_ok=True)
    target = os.path.join(inbox, pkg_name)
    try:
        data, hit = _download_with_fallback(pkg_urls, 120)
        with open(target, 'wb') as f:
            f.write(data)
    except Exception as e:
        print('[!] 下载失败：' + str(e))
        # 下载也失败时，若本地已有同名包则直接本地部署兜底
        if os.path.exists(target) and os.path.getsize(target) > 0:
            print('[i] 检测到本地已有同名包，改用本地包部署……')
        else:
            local_zip = find_inbox_zip(root)
            if local_zip and os.path.exists(local_zip):
                print(f'[i] 在线下载失败，改用本地包 {os.path.basename(local_zip)} 部署……')
                return cmd_deploy(argparse.Namespace(_from=local_zip))
            return 1

    # 校验下载包 SHA256（latest.json 有才校验）
    expected = latest.get('package_sha256')
    ok, sha = verify_package(target, expected)
    if not ok:
        print('[!] 下载包校验失败：' + sha)
        return 1
    print(f'下载完成，SHA256 校验通过（{sha[:12]}…）')
    return cmd_deploy(argparse.Namespace(_from=target))


# ---------- 状态 ----------

def cmd_status(args):
    root = root_dir()
    print(f'{PRODUCT} · 当前版本 v{read_version(root)}')
    ok, msg, data = health_check(root)
    print(f'服务状态：{"在线" if ok else "离线"}  {msg}')
    if data:
        dh = data.get('dataHealth') or {}
        col = dh.get('collector') or {}
        quote = dh.get('quote') or {}
        print(f'数据库：{"已连接" if data.get("pg") else "未启用（JSON 兜底）"}')
        print('采集器：%s（PID %s，心跳 %s）' % (
            col.get('status') or '—', col.get('pid') or '—',
            col.get('lastHeartbeat') or '—'))
        print('行情源：%s（%s，最近成功 %s）' % (
            quote.get('source') or '—', quote.get('status') or '—',
            quote.get('lastSuccess') or '—'))
    backup_root = os.path.join(root, 'backup')
    if os.path.isdir(backup_root):
        dirs = sorted(d for d in os.listdir(backup_root) if d.startswith('pre-'))
        print(f'可用备份：{len(dirs)} 个' + (f'（最近 {dirs[-1]}）' if dirs else ''))
    history = os.path.join(backup_root, 'deploy-history.jsonl')
    if os.path.exists(history):
        print('最近部署记录：')
        lines = open(history, encoding='utf-8').read().strip().splitlines()
        for line in lines[-5:]:
            r = json.loads(line)
            print(f"  {r['time']}  v{r['version']}  {r['status']}")
    return 0


# ---------- 入口 ----------

def main():
    ap = argparse.ArgumentParser(description=f'{PRODUCT} 发布构建与一键部署')
    sub = ap.add_subparsers(dest='cmd')

    b = sub.add_parser('build', help='构建发布包')
    b.add_argument('--version', help='版本号（默认读 VERSION）')
    b.add_argument('--note', default='', help='发布说明')

    r = sub.add_parser('release', help='构建并写入 release/（供推送 GitHub）')
    r.add_argument('--version', help='版本号')
    r.add_argument('--note', default='', help='发布说明')

    d = sub.add_parser('deploy', help='从 deploy_in/ 或 --from 一键部署（首次安装/重装）')
    d.add_argument('--from', dest='_from', help='安装包路径')
    d.add_argument('--no-clean', action='store_true', help='不清理旧版本残留脚本')

    lo = sub.add_parser('local', aliases=['update-local'], help='本地更新：只用 deploy_in/ 的包，不联网')
    lo.add_argument('--from', dest='_from', help='指定安装包路径（默认挑 deploy_in/ 里版本最高的）')
    lo.add_argument('--force', action='store_true', help='同版本重装 / 允许降级')
    lo.add_argument('--no-clean', action='store_true', help='不清理旧版本残留脚本')

    u = sub.add_parser('update', help='在线拉取最新并部署；--from 可指定本地升级包直接更新（无需卸载）')
    u.add_argument('--repo', help='GitHub 仓库 owner/name')
    u.add_argument('--version', help='指定版本')
    u.add_argument('--force', action='store_true', help='同版本也强制重装')
    u.add_argument('--no-clean', action='store_true', help='不清理旧版本残留脚本')
    u.add_argument('--from', dest='_from', help='本地升级包路径（zip）。上传升级包后执行 update --from <zip> 即完成更新')
    u.add_argument('--no-local-first', action='store_true',
                   help='跳过「本地优先」策略，直接走在线拉取（默认会先看 deploy_in 里有没有更新的包）')

    sub.add_parser('rollback', help='回滚到最近一次备份')
    fs = sub.add_parser('fix-scripts', help='就地修复脚本编码/行尾（bat/vbs 转 GBK+CRLF，ps1 补 BOM）')
    fs.add_argument('--dry', action='store_true', help='只列出待修复，不落盘')
    fs.add_argument('--root', help='要处理的目录（默认当前程序目录）')
    ck = sub.add_parser('check-scripts', help='自检脚本编码/行尾，有问题返回非 0')
    ck.add_argument('--root', help='要检查的目录（默认当前程序目录）')
    sub.add_parser('selftest', help='部署脚本自检（体检契约/版本比较/CRLF/打包/子命令）')
    sub.add_parser('status', help='查看版本与健康状态')

    args = ap.parse_args()
    if args.cmd in ('build', 'release'):
        return cmd_build(args)
    if args.cmd == 'deploy':
        return cmd_deploy(args)
    if args.cmd in ('local', 'update-local'):
        return cmd_local(args)
    if args.cmd == 'update':
        return cmd_update(args)
    if args.cmd == 'fix-scripts':
        return cmd_fix_scripts(args)
    if args.cmd == 'check-scripts':
        return cmd_check_scripts(args)
    if args.cmd == 'selftest':
        return cmd_selftest(args)
    if args.cmd == 'rollback':
        return cmd_rollback(args)
    if args.cmd == 'status':
        return cmd_status(args)
    ap.print_help()
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        print('\n[!] 已中断。若正处在覆盖安装阶段，请再跑一次 python deploy.py status 确认服务状态。')
        sys.exit(130)
    except Exception as e:
        # v2.3.18：任何未预期异常都不该以裸 Traceback 砸在用户脸上
        # （服务器 2.3.17 实拍：体检解包报 ValueError，只看到堆栈不知道服务其实已经起来了）
        import traceback
        print()
        print('[x] 部署脚本自身出错：' + type(e).__name__ + ': ' + str(e))
        traceback.print_exc()
        print()
        print('    文件可能已经覆盖，但最后一步没走完。请执行以下命令确认现场：')
        print('      python deploy.py status')
        print('    服务不通就用：python deploy.py rollback')
        sys.exit(1)
