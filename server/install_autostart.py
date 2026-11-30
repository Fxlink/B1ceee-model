# -*- coding: utf-8 -*-
"""
把数据服务 + 实盘采集器注册成 Windows 计划任务
==============================================
为什么不直接用 subprocess 启动：
  终端 / IDE 里启动的子进程挂在当前会话的 Job 对象下，命令一结束
  整个进程树被回收。BREAKAWAY_FROM_JOB 在受限环境会被拒绝并静默回退，
  表现就是「服务刚起就没了、采集器心跳停在几小时前」。

  计划任务的父进程是任务计划服务（svchost），与任何终端会话无关，
  既不占窗口，也不会被连带清理。

用法：
  python server/install_autostart.py            安装并立即启动
  python server/install_autostart.py --uninstall 移除
  python server/install_autostart.py --run      只启动（已安装过）
  python server/install_autostart.py --query    查看状态
"""

import os
import sys
import subprocess

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TASK_SERVICE = 'StockWorkbenchService'
TASK_COLLECTOR = 'StockWorkbenchCollector'

NODE_CANDIDATES = [
    r'D:\Tools\nodejs\node.exe',
    r'C:\Program Files\nodejs\node.exe',
    r'C:\Program Files (x86)\nodejs\node.exe',
]


def find_node():
    for p in NODE_CANDIDATES:
        if os.path.exists(p):
            return p
    import shutil
    for n in ('node', 'node.exe'):
        p = shutil.which(n)
        if p:
            return p
    return None


def find_pythonw():
    d = os.path.dirname(sys.executable)
    pw = os.path.join(d, 'pythonw.exe')
    return pw if os.path.exists(pw) else sys.executable


def find_wscript():
    """计划任务用 wscript.exe 跑 VBS：VBS 里再以隐藏窗口启动 node，不会有黑框。"""
    p = os.path.join(os.environ.get('WINDIR', r'C:\Windows'), 'System32', 'wscript.exe')
    return p if os.path.exists(p) else 'wscript.exe'


def schtasks(*args, check=False):
    cmd = ['schtasks'] + list(args)
    r = subprocess.run(cmd, capture_output=True, text=True, errors='ignore',
                       encoding='mbcs' if os.name == 'nt' else 'utf-8')
    if check and r.returncode != 0:
        print('  [!] schtasks 失败: %s' % (r.stderr or r.stdout).strip())
    return r


def install_one(name, exe, script):
    tr = '"%s" "%s"' % (exe, script)
    # /RL LIMITED：以普通权限运行，不弹 UAC
    # /SC ONLOGON：用户登录即启动；/F 覆盖旧的
    r = schtasks('/Create', '/TN', name, '/TR', tr,
                 '/SC', 'ONLOGON', '/RL', 'LIMITED', '/F')
    ok = r.returncode == 0
    print('  %s %s' % ('[ok]' if ok else '[!!]', name))
    if not ok:
        msg = (r.stderr or r.stdout or '').strip()
        print('       %s' % msg)
    return ok


def run_task(name):
    r = schtasks('/Run', '/TN', name)
    ok = r.returncode == 0
    print('  %s 启动 %s' % ('[ok]' if ok else '[!!]', name))
    return ok


def query():
    for name in (TASK_SERVICE, TASK_COLLECTOR):
        r = schtasks('/Query', '/TN', name, '/FO', 'LIST')
        print('--- %s ---' % name)
        if r.returncode != 0:
            print('  未安装')
            continue
        for line in (r.stdout or '').splitlines():
            line = line.strip()
            if any(k in line for k in ('状态', 'Status', '上次运行', 'Last Run',
                                       '上次结果', 'Last Result', '任务名', 'TaskName')):
                print('  ' + line)


def uninstall():
    for name in (TASK_SERVICE, TASK_COLLECTOR):
        schtasks('/End', '/TN', name)
        r = schtasks('/Delete', '/TN', name, '/F')
        print('  %s 删除 %s' % ('[ok]' if r.returncode == 0 else '[--]', name))


def main():
    argv = sys.argv[1:]
    if '--query' in argv:
        query()
        return
    if '--uninstall' in argv:
        uninstall()
        return
    if '--run' in argv:
        run_task(TASK_SERVICE)
        run_task(TASK_COLLECTOR)
        return

    pyw = find_pythonw()
    node = find_node()
    wscript = find_wscript()
    vbs = os.path.join(ROOT, 'server', '静默采集.vbs')
    print('Python : %s' % pyw)
    print('Node   : %s' % (node or '未找到'))
    print('静默壳  : %s' % (vbs if os.path.exists(vbs) else '缺失'))
    if not node:
        print('[!] 没找到 Node.js，采集器无法安装')
    print()
    print('注册计划任务（登录时自动启动，无需管理员权限，无黑窗口）：')
    ok1 = install_one(TASK_SERVICE, pyw, os.path.join(ROOT, 'server', 'tdx_bridge.py'))
    # 不能把 node.exe 直接写进计划任务：那样每次登录都会弹一个黑色控制台窗口。
    ok2 = install_one(TASK_COLLECTOR, wscript, vbs) if node and os.path.exists(vbs) else False
    print()
    print('立即启动：')
    if ok1:
        run_task(TASK_SERVICE)
    if ok2:
        run_task(TASK_COLLECTOR)

    print()
    import time
    time.sleep(3)
    query()
    sys.exit(0 if (ok1 and ok2) else 1)


if __name__ == '__main__':
    main()
