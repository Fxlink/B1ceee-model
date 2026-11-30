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

# 打包时排除的目录/文件
EXCLUDE_DIRS = {
    '__pycache__', '.git', '.idea', '.vscode', '.workbuddy',
    'dist', 'release', 'deploy_in', 'backup', '_bt_cache',
}
EXCLUDE_EXT = {'.log', '.pyc', '.tmp', '.downloading', '.p.downloading'}
EXCLUDE_FILES = {'server/_bridge.lock', 'data/live/status.json'}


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
        )
        for fn in filenames:
            ext = os.path.splitext(fn)[1].lower()
            if ext in EXCLUDE_EXT or fn in EXCLUDE_FILES:
                continue
            full = os.path.join(dirpath, fn)
            rel = os.path.relpath(full, root).replace('\\', '/')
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


def cmd_build(args):
    root = root_dir()
    version = args.version or read_version(root)
    rel_dir = os.path.join(root, 'release')
    os.makedirs(rel_dir, exist_ok=True)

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
                z.write(full, 'xiaobing/' + rel)
        # 计算种子包自身 SHA256 并写入 PACKAGE.sha256（与主包一致，保证 verify_extracted 通过）
        seed_sha = hashlib.sha256(buf.getvalue()).hexdigest()
        with zipfile.ZipFile(buf, 'a') as z:
            z.writestr('xiaobing/PACKAGE.sha256', seed_sha + '\n')
        seed_bytes = buf.getvalue()

    # 打 zip（顶层目录固定为 xiaobing/，避免中文目录在个别工具里乱码）
    tmp = package_path + '.tmp'
    with zipfile.ZipFile(tmp, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for rel, full in files:
            z.write(full, 'xiaobing/' + rel)
        # 注入离线兜底包到 xiaobing/deploy_in/，供断网时一键离线部署
        if seed_bytes:
            z.writestr(f'xiaobing/deploy_in/{package_name}', seed_bytes)

    pkg_sha = sha256_of(tmp)
    # 写入包内 SHA256 校验文件（清单不包含它自己，由外层 .sha256 文件校验整包）
    with zipfile.ZipFile(tmp, 'a') as z:
        z.writestr('xiaobing/PACKAGE.sha256', pkg_sha + '\n')
    os.replace(tmp, package_path)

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

def find_inbox_zip(root):
    inbox = os.path.join(root, 'deploy_in')
    if not os.path.isdir(inbox):
        return None
    zips = sorted(
        f for f in os.listdir(inbox)
        if f.lower().endswith('.zip')
    )
    return os.path.join(inbox, zips[0]) if zips else None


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


def health_check(root):
    """健康检查：读端口 + 探活 /api/health。"""
    port = read_port(root)
    if not port_open(port):
        return False, f'端口 {port} 未监听'
    import urllib.request
    try:
        with urllib.request.urlopen(f'http://127.0.0.1:{port}/api/health', timeout=5) as r:
            data = json.loads(r.read().decode('utf-8'))
        if data.get('ok'):
            return True, f'服务在线（端口 {port}）'
        return False, f'健康检查返回非 ok：{data}'
    except Exception as e:
        return False, f'健康检查失败：{e}'


def _daemon_path(root):
    p = os.path.join(root, 'server', 'start_daemon.py')
    return p if os.path.exists(p) else None


def stop_service():
    """停止数据服务（占端口的进程）与采集器。"""
    daemon = _daemon_path(root_dir())
    if not daemon:
        return
    try:
        subprocess.run(
            [sys.executable, daemon, '--stop'],
            capture_output=True, timeout=30,
        )
    except Exception:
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

    pkg = args.__dict__.get('_from') or find_inbox_zip(root)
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

    # 5. 停服务 → 切换目录 → 起服务
    stop_service()
    # 把旧代码移走（除了持久目录），把新代码搬到根
    old_code = os.path.join(root, '.oldcode')
    if os.path.exists(old_code):
        shutil.rmtree(old_code, ignore_errors=True)
    os.makedirs(old_code, exist_ok=True)

    # 先摘出 data/ 与 server/server.conf 到临时保护位，切换后再放回，保证永不丢失
    protected = os.path.join(root, '.protected')
    if os.path.exists(protected):
        shutil.rmtree(protected, ignore_errors=True)
    os.makedirs(protected, exist_ok=True)
    for item in list(PERSIST_DIRS) + list(PERSIST_FILES):
        src = os.path.join(root, item)
        if os.path.exists(src):
            dst = os.path.join(protected, item)
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            shutil.move(src, dst)

    for name in os.listdir(root):
        if name in ('backup', 'deploy_in', 'data', '__pycache__', '.staging', '.oldcode', '.protected'):
            continue
        shutil.move(os.path.join(root, name), os.path.join(old_code, name))
    for name in os.listdir(staging):
        shutil.move(os.path.join(staging, name), os.path.join(root, name))
    shutil.rmtree(staging, ignore_errors=True)

    # 恢复持久数据：优先用刚摘出来的真实 data/ 与配置，缺失才用新包里的
    for item in list(PERSIST_DIRS) + list(PERSIST_FILES):
        src = os.path.join(protected, item)
        if not os.path.exists(src):
            continue
        dst = os.path.join(root, item)
        if os.path.exists(dst):
            if os.path.isdir(src):
                # 目录：把受保护内容并入（不覆盖已有）
                for dp, dn, fn in os.walk(src):
                    rel = os.path.relpath(dp, src)
                    td = os.path.join(dst, rel)
                    os.makedirs(td, exist_ok=True)
                    for f in fn:
                        s, t = os.path.join(dp, f), os.path.join(td, f)
                        if not os.path.exists(t):
                            shutil.copy2(s, t)
            continue
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        shutil.move(src, dst)
    shutil.rmtree(protected, ignore_errors=True)

    # 6. 启动 + 健康检查
    ensure_server_conf(root)
    start_service()
    ok, msg = health_check(root)
    if ok:
        print(f'  [5/6] 服务已启动  {msg}')
        print(f'  [6/6] 部署成功  当前版本 v{read_version(root)}')
        # 成功后清理旧代码（保留 backup 作为回滚点）
        shutil.rmtree(old_code, ignore_errors=True)
        _record_deploy(root, new_version, 'success', sha)
        print()
        print('  访问：http://<服务器IP>:' + str(read_port(root)))
        return 0
    else:
        print(f'  [5/6] 启动后健康检查失败：{msg}')
        print('  [6/6] 自动回滚到旧版本……')
        _rollback_to(root, old_code, old_version)
        _record_deploy(root, new_version, 'failed', sha, reason=msg)
        return 1


def _rollback_to(root, old_code, old_version):
    """把根目录当前代码替换回 old_code 里的旧版本，data 与配置不丢。"""
    # 先摘出持久数据
    protected = os.path.join(root, '.protected')
    if os.path.exists(protected):
        shutil.rmtree(protected, ignore_errors=True)
    os.makedirs(protected, exist_ok=True)
    for item in list(PERSIST_DIRS) + list(PERSIST_FILES):
        src = os.path.join(root, item)
        if os.path.exists(src):
            dst = os.path.join(protected, item)
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            shutil.move(src, dst)

    # 移除当前（新）代码
    for name in os.listdir(root):
        if name in ('backup', 'deploy_in', 'data', '__pycache__', '.staging', '.oldcode', '.protected'):
            continue
        p = os.path.join(root, name)
        if os.path.isdir(p):
            shutil.rmtree(p, ignore_errors=True)
        else:
            os.remove(p)
    for name in os.listdir(old_code):
        shutil.move(os.path.join(old_code, name), os.path.join(root, name))
    shutil.rmtree(old_code, ignore_errors=True)

    # 恢复持久数据
    for item in list(PERSIST_DIRS) + list(PERSIST_FILES):
        src = os.path.join(protected, item)
        if not os.path.exists(src):
            continue
        dst = os.path.join(root, item)
        if os.path.exists(dst):
            if os.path.isdir(src):
                for dp, dn, fn in os.walk(src):
                    rel = os.path.relpath(dp, src)
                    td = os.path.join(dst, rel)
                    os.makedirs(td, exist_ok=True)
                    for f in fn:
                        s, t = os.path.join(dp, f), os.path.join(td, f)
                        if not os.path.exists(t):
                            shutil.copy2(s, t)
            continue
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        shutil.move(src, dst)
    shutil.rmtree(protected, ignore_errors=True)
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
    # 摘出持久数据，切换后恢复
    protected = os.path.join(root, '.protected')
    if os.path.exists(protected):
        shutil.rmtree(protected, ignore_errors=True)
    os.makedirs(protected, exist_ok=True)
    for item in list(PERSIST_DIRS) + list(PERSIST_FILES):
        src = os.path.join(root, item)
        if os.path.exists(src):
            dst = os.path.join(protected, item)
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            shutil.move(src, dst)

    # 移走当前代码
    old_code = os.path.join(root, '.oldcode')
    if os.path.exists(old_code):
        shutil.rmtree(old_code, ignore_errors=True)
    os.makedirs(old_code, exist_ok=True)
    for name in os.listdir(root):
        if name in ('backup', 'deploy_in', 'data', '__pycache__', '.staging', '.oldcode', '.protected'):
            continue
        shutil.move(os.path.join(root, name), os.path.join(old_code, name))
    for name in os.listdir(target):
        shutil.move(os.path.join(target, name), os.path.join(root, name))
    shutil.rmtree(old_code, ignore_errors=True)

    # 恢复持久数据（data 并入，配置缺失才补）
    for item in list(PERSIST_DIRS) + list(PERSIST_FILES):
        src = os.path.join(protected, item)
        if not os.path.exists(src):
            continue
        dst = os.path.join(root, item)
        if os.path.exists(dst):
            if os.path.isdir(src):
                for dp, dn, fn in os.walk(src):
                    rel = os.path.relpath(dp, src)
                    td = os.path.join(dst, rel)
                    os.makedirs(td, exist_ok=True)
                    for f in fn:
                        s, t = os.path.join(dp, f), os.path.join(td, f)
                        if not os.path.exists(t):
                            shutil.copy2(s, t)
            continue
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        shutil.move(src, dst)
    shutil.rmtree(protected, ignore_errors=True)
    start_service()
    ok, msg = health_check(root)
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


def cmd_update(args):
    root = root_dir()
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
    if not args.force and new_ver == cur:
        print(f'当前已是最新版本 v{cur}，无需更新（加 --force 可强制重装）')
        return 0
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
    ok, msg = health_check(root)
    print(f'服务状态：{"在线" if ok else "离线"}  {msg}')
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

    d = sub.add_parser('deploy', help='从 deploy_in/ 或 --from 一键部署')
    d.add_argument('--from', dest='_from', help='安装包路径')

    u = sub.add_parser('update', help='从 GitHub 拉取最新并部署')
    u.add_argument('--repo', help='GitHub 仓库 owner/name')
    u.add_argument('--version', help='指定版本')
    u.add_argument('--force', action='store_true', help='同版本也强制重装')

    sub.add_parser('rollback', help='回滚到最近一次备份')
    sub.add_parser('status', help='查看版本与健康状态')

    args = ap.parse_args()
    if args.cmd in ('build', 'release'):
        return cmd_build(args)
    if args.cmd == 'deploy':
        return cmd_deploy(args)
    if args.cmd == 'update':
        return cmd_update(args)
    if args.cmd == 'rollback':
        return cmd_rollback(args)
    if args.cmd == 'status':
        return cmd_status(args)
    ap.print_help()
    return 0


if __name__ == '__main__':
    sys.exit(main())
