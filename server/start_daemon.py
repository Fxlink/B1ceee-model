# -*- coding: utf-8 -*-
"""
后台守护启动器
==============
把「数据服务」和「实盘采集器」以脱离当前会话的方式拉起来。

为什么要单独写这个：
  WorkBuddy / 终端里直接启动的子进程挂在当前会话的 Job 对象下，
  会话一结束整个进程树就被回收 —— 表现就是「用着用着页面突然打不开，
  采集器心跳停在几小时前」。这里用 DETACHED_PROCESS + BREAKAWAY_FROM_JOB
  让子进程逃出 Job，父进程退出后由系统接管，不会再被连带清理。

  Job 不允许 breakaway 时自动回退到普通 DETACHED，不会因此起不来。

用法：
  python server/start_daemon.py            起服务（若未运行）+ 采集器
  python server/start_daemon.py --service  只起数据服务
  python server/start_daemon.py --collector 只起采集器
  python server/start_daemon.py --status   只看状态，不启动
"""

import os
import sys
import time
import socket
import shutil
import subprocess

from config import conf, conf_int

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LOG_DIR = os.path.join(ROOT, 'server')

DETACHED_PROCESS = 0x00000008
CREATE_NEW_PROCESS_GROUP = 0x00000200
CREATE_BREAKAWAY_FROM_JOB = 0x01000000
# 关键：node.exe 是控制台程序，即使 DETACHED 也可能在系统里闪一个黑窗口。
# 统一加 CREATE_NO_WINDOW，保证后台服务/采集器完全静默。
CREATE_NO_WINDOW = 0x08000000


def no_window_startupinfo():
    """下级电脑验证过的双保险：SW_HIDE + CREATE_NO_WINDOW，连一闪都不出现。"""
    if os.name != 'nt':
        return None
    si = subprocess.STARTUPINFO()
    si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    si.wShowWindow = 0  # SW_HIDE
    return si

# Node 路径：优先读配置，再找常见安装位置（服务器建议装到 Program Files）
NODE_CANDIDATES = [
    p for p in (
        conf('WORKBENCH_NODE'),
        r'D:\Tools\nodejs\node.exe',
        r'C:\Program Files\nodejs\node.exe',
        r'C:\Program Files (x86)\nodejs\node.exe',
    ) if p
]


def port_open(port, timeout=1.2):
    s = socket.socket()
    s.settimeout(timeout)
    try:
        s.connect(('127.0.0.1', port))
        return True
    except Exception:
        return False
    finally:
        s.close()


def get_port():
    return conf_int('WORKBENCH_PORT', 8765)


def find_node():
    for p in NODE_CANDIDATES:
        if os.path.exists(p):
            return p
    for name in ('node', 'node.exe'):
        p = shutil.which(name)
        if p:
            return p
    return None


def find_pythonw():
    """优先用 pythonw.exe：无控制台窗口，静默运行。"""
    d = os.path.dirname(sys.executable)
    pw = os.path.join(d, 'pythonw.exe')
    if os.path.exists(pw):
        return pw
    for name in ('pythonw', 'pythonw.exe'):
        p = shutil.which(name)
        if p:
            return p
    return sys.executable


def launch(cmd, log_path):
    """脱离当前会话启动，stdout/stderr 追加到 log_path。"""
    log = open(log_path, 'a', encoding='utf-8', errors='replace')
    log.write('\n===== %s 启动 =====\n' % time.strftime('%Y-%m-%d %H:%M:%S'))
    log.write('cmd: %s\n' % ' '.join(cmd))
    log.flush()
    base = DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW
    env = os.environ.copy()
    # 父进程可能被 bat 设成 GBK 输出；子进程的 stdout 是 UTF-8 日志文件，
    # 必须显式改成 utf-8，否则日志里写进去的是 GBK 字节，页面看是乱码。
    env['PYTHONIOENCODING'] = 'utf-8'
    kw = dict(cwd=ROOT, stdin=subprocess.DEVNULL, stdout=log,
              stderr=subprocess.STDOUT, close_fds=True, env=env,
              startupinfo=no_window_startupinfo())
    try:
        p = subprocess.Popen(cmd, creationflags=base | CREATE_BREAKAWAY_FROM_JOB, **kw)
    except OSError:
        # Job 不允许 breakaway（部分受限环境），退回普通 DETACHED
        p = subprocess.Popen(cmd, creationflags=base, **kw)
    return p.pid


def port_owners(port):
    """列出正在监听该端口的所有 PID（多个实例时请求会被随机分发）。"""
    import re
    try:
        r = subprocess.run(['netstat', '-ano', '-p', 'TCP'], capture_output=True,
                           text=True, timeout=8, errors='ignore',
                           creationflags=CREATE_NO_WINDOW,
                           startupinfo=no_window_startupinfo())
        out = r.stdout or ''
    except Exception:
        return []
    pat = re.compile(r':%d\b' % port)
    pids = set()
    for line in out.splitlines():
        if 'LISTENING' not in line.upper() or not pat.search(line):
            continue
        f = line.strip().split()
        if f and f[-1].isdigit() and int(f[-1]) > 4:
            pids.add(int(f[-1]))
    return sorted(pids)


def kill_pids(pids):
    killed = []
    for pid in pids:
        try:
            r = subprocess.run(['taskkill', '/PID', str(pid), '/F'],
                               capture_output=True, timeout=8,
                               creationflags=CREATE_NO_WINDOW,
                               startupinfo=no_window_startupinfo())
            if r.returncode == 0:
                killed.append(pid)
        except Exception:
            pass
    return killed


def _read_collector_pid():
    """读采集器落盘的状态文件，拿到 PID（用于关旧采集器）。"""
    st_path = os.path.join(ROOT, 'data', 'live', 'status.json')
    try:
        if not os.path.exists(st_path):
            return None
        import json
        d = json.load(open(st_path, encoding='utf-8'))
        pid = d.get('pid')
        return int(pid) if pid else None
    except Exception:
        return None


def _read_watchdog_pid():
    p = os.path.join(ROOT, 'server', '_watchdog.pid')
    try:
        if not os.path.exists(p):
            return None
        v = open(p, encoding='utf-8').read().strip()
        return int(v) if v else None
    except Exception:
        return None


def _pid_alive(pid):
    if not pid:
        return False
    try:
        out = subprocess.check_output(
            ['tasklist', '/FI', 'PID eq %s' % pid],
            creationflags=CREATE_NO_WINDOW,
            startupinfo=no_window_startupinfo())
        return str(pid) in out.decode('mbcs', errors='ignore')
    except Exception:
        return False


def stop_all():
    """先关掉旧的数据服务（占 8765 端口的进程）+ 旧采集器，再返回，供重启用。"""
    port = get_port()
    # 1) 关旧数据服务：凡是监听 8765 的进程全关（多实例也一并清掉）
    owners = port_owners(port)
    if owners:
        killed = kill_pids(owners)
        print('已关闭旧数据服务（端口 %d）：%s' % (port, killed or '无'))
        time.sleep(1)
    # 2) 关旧采集器：按 status.json 里的 PID 关（再兜底扫 node/live_record）
    cpid = _read_collector_pid()
    if cpid:
        killed = kill_pids([cpid])
        if killed:
            print('已关闭旧采集器（PID %s）' % cpid)
            time.sleep(1)
    # 3) 兜底：扫残留的 node.exe（本项目专用，避免误杀其它 node）
    _kill_stale_collector()
    # 4) 关旧看门狗（它只补缺，但重启时先清掉，避免旧逻辑继续触发）
    wpid = _read_watchdog_pid()
    if wpid and _pid_alive(wpid):
        killed = kill_pids([wpid])
        if killed:
            print('已关闭旧看门狗（PID %s）' % wpid)
    wp = os.path.join(ROOT, 'server', '_watchdog.pid')
    try:
        if os.path.exists(wp):
            os.remove(wp)
    except Exception:
        pass
    # 清掉采集器状态文件，避免下次误判
    st_path = os.path.join(ROOT, 'data', 'live', 'status.json')
    try:
        if os.path.exists(st_path):
            os.remove(st_path)
    except Exception:
        pass
    return True


def _kill_stale_collector():
    """兜底：按命令行扫描残留的 live_record.js 进程并关闭（不误伤其它 node）。"""
    import re
    try:
        r = subprocess.run(
            ['wmic', 'process', 'where', "name='node.exe'", 'get', 'ProcessId,CommandLine',
             '/format:list'],
            capture_output=True, text=True, timeout=15, errors='ignore',
            creationflags=CREATE_NO_WINDOW, startupinfo=no_window_startupinfo())
        out = r.stdout or ''
    except Exception:
        return
    pids = []
    cur = None
    for line in out.splitlines():
        line = line.strip()
        if not line:
            continue
        m = re.match(r'CommandLine=(.*)', line)
        if m:
            if 'live_record.js' in m.group(1):
                cur = True
            else:
                cur = False
        m2 = re.match(r'ProcessId=(\d+)', line)
        if m2 and cur:
            pids.append(int(m2.group(1)))
            cur = False
    if pids:
        killed = kill_pids(pids)
        if killed:
            print('兜底关闭残留采集器：%s' % killed)


def start_service(wait=25):
    port = get_port()
    owners = port_owners(port)
    if len(owners) > 1:
        print('检测到 %d 个服务抢端口 %d，先清理：%s' % (len(owners), port, owners))
        killed = kill_pids(owners)
        print('已结束 %d 个，剩余：%s' % (len(killed), port_owners(port)))
        time.sleep(1)
        owners = port_owners(port)
    if owners:
        # 有人占端口就只验健康，绝不因为一次超时再起一个
        if port_open(port):
            print('数据服务已在运行（端口 %d，PID %s）' % (port, owners))
            return True
        print('[!] 端口有服务但连不上，本次不重复启动')
        return False
    pyw = find_pythonw()
    script = os.path.join(ROOT, 'server', 'tdx_bridge.py')
    pid = launch([pyw, script], os.path.join(LOG_DIR, '_bridge.log'))
    print('数据服务启动中 PID %d（%s）' % (pid, pyw))
    deadline = time.time() + wait
    while time.time() < deadline:
        if port_open(port):
            print('数据服务已就绪：http://localhost:%d' % port)
            return True
        time.sleep(1)
    print('[!] 等 %d 秒仍未监听 %d，请看 server\\_bridge.log' % (wait, port))
    return False


def collector_running():
    """常驻采集器是否活着（读 status.json 的 pid + mode=loop，并探活该 PID）。

    为什么要有这一层：`--ensure` 是给计划任务/看门狗反复调用的，如果每次都无脑
    spawn 一个 node，多个看门狗实例叠加就会同时拉起一堆采集器（2026-12-14 服务器上
    看门狗一秒内触发两次、_collector.log 被刷到 7.9MB 就是这个叠加效应）。
    """
    pid = _read_collector_pid()
    if not pid or not _pid_alive(pid):
        return None
    try:
        import json
        d = json.load(open(os.path.join(ROOT, 'data', 'live', 'status.json'), encoding='utf-8'))
        if (d.get('mode') or 'loop') != 'loop':
            return None      # 命令行一次性任务的残留状态，不算常驻
    except Exception:
        pass
    return pid


def start_collector(force=False):
    node = find_node()
    if not node:
        print('[!] 没找到 Node.js，装好再试')
        return False
    if not force:
        pid = collector_running()
        if pid:
            print('实盘采集器已在运行（PID %s），不重复拉起' % pid)
            return True
    script = os.path.join(ROOT, 'server', 'live_record.js')
    pid = launch([node, script], os.path.join(LOG_DIR, '_collector.log'))
    print('实盘采集器已启动 PID %d（%s）' % (pid, node))
    return True


def status():
    port = get_port()
    up = port_open(port)
    print('数据服务 %d : %s' % (port, '运行中' if up else '未运行'))
    node = find_node()
    print('Node.js      : %s' % (node or '未找到'))
    if up:
        try:
            from urllib.request import urlopen
            import json
            j = json.loads(urlopen('http://127.0.0.1:%d/api/live' % port, timeout=6).read().decode('utf-8'))
            st = (j.get('data') or {}).get('status') or {}
            print('采集器 PID   : %s' % st.get('pid'))
            print('最后心跳     : %s' % st.get('lastHeartbeat'))
            print('最后任务     : %s' % (st.get('lastTask') or '无'))
        except Exception as e:
            print('读取 /api/live 失败：%s' % e)
    return up


def main():
    argv = sys.argv[1:]
    if '--status' in argv:
        status()
        return
    if '--stop' in argv:
        stop_all()
        print()
        status()
        return
    if '--service' in argv:
        start_service()
        return
    if '--collector' in argv:
        start_collector()
        return
    if '--ensure' in argv:
        # 开机自启/外层补位任务用：只补缺，不重启健康进程。
        # start_service 内部会验证端口健康——已在线就直接返回，不会重复起。
        # 采集器自带 runningPid 去重，重复调用也安全。全程静默，适合计划任务定时调用。
        # 采集器存活由服务内置线程盯；本脚本不再拉起独立看门狗进程。
        start_service()
        start_collector()
        return
    # --restart 或默认：先关旧服务再开新的（双击 bat 走这里，保证每次都是新进程）
    stop_all()
    print()
    ok = start_service()
    start_collector()
    print()
    status()
    sys.exit(0 if ok else 1)


if __name__ == '__main__':
    main()
