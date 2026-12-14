# -*- coding: utf-8 -*-
"""
开机自启安装/卸载（唯一一套计划任务）
=====================================
自启模型（2026-12 收敛后，不再有 Startup VBS / 第二套任务）：

  XiaobingService_Boot      开机（SYSTEM）→ start_daemon.py --ensure
  XiaobingService_Watchdog  每 5 分钟（SYSTEM）→ start_daemon.py --ensure

`--ensure` 内部只补缺、不重启健康进程：起数据服务 + 常驻采集器，服务内置
线程负责盯采集器存活，外层 5 分钟任务补位拉起服务。不再注册独立看门狗进程。

为什么用计划任务而不是 Windows 服务：
  计划任务父进程是任务计划服务，与任何终端会话无关；出问题时
  `--stop` / 卸载脚本即可停掉，不会出现服务卡死、报错关不掉的情况。

用法：
  python server/install_autostart.py             安装（并立即拉起一次）
  python server/install_autostart.py --uninstall 卸载本服务任务 + 旧任务名 + Startup 项
  python server/install_autostart.py --uninstall --include-pg 连 PG 自启任务一并删
  python server/install_autostart.py --run        只触发一次已装任务
  python server/install_autostart.py --query      查看状态
"""

import os
import sys
import subprocess

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DAEMON = os.path.join(ROOT, 'server', 'start_daemon.py')

TASK_BOOT = 'XiaobingService_Boot'
TASK_WATCH = 'XiaobingService_Watchdog'

# 历史遗留任务名：卸载时一并清理，避免旧安装残留互相重复拉起
LEGACY_TASKS = (
    'XiaobingWatchdog_Boot', 'XiaobingWatchdog_5min',
    'StockWorkbenchService', 'StockWorkbenchCollector',
)
PG_TASK = 'XiaobingPG_Boot'

STARTUP_DIR = os.path.join(os.environ.get('APPDATA', ''),
                           'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup')
STARTUP_FILES = ('StockWorkbench-LiveCollector.vbs', 'workbench_path.txt')


def find_pythonw():
    d = os.path.dirname(sys.executable)
    pw = os.path.join(d, 'pythonw.exe')
    return pw if os.path.exists(pw) else sys.executable


def schtasks(*args, check=False):
    cmd = ['schtasks'] + list(args)
    r = subprocess.run(cmd, capture_output=True, text=True, errors='ignore',
                       encoding='mbcs' if os.name == 'nt' else 'utf-8')
    if check and r.returncode != 0:
        print('  [!] schtasks 失败: %s' % (r.stderr or r.stdout).strip())
    return r


def _tr(cmd):
    return '"%s" "%s"' % (cmd, DAEMON)


def install_one(name, cmd, schedule):
    """注册一个计划任务。schedule: ONSTART / MINUTE 5。

    2026-12-14 实测：SYSTEM 身份下 `import psycopg` 抛 ImportError（psycopg 装在
    python 安装目录的 site-packages，SYSTEM 的 Session 0 里加载 C 扩展失败），
    结果就是「计划任务装上了、服务照样起不来」。所以默认改成用当前登录的
    管理员账号跑（环境与服务手动启动时完全一致），账号密码从环境变量取：
      XIAOBING_TASK_USER / XIAOBING_TASK_PASS
    留空则退回 SYSTEM（老行为）。
    """
    user = os.environ.get('XIAOBING_TASK_USER', '').strip()
    pwd = os.environ.get('XIAOBING_TASK_PASS', '')
    if schedule == 'ONSTART':
        args = ['/Create', '/TN', name, '/TR', _tr(cmd), '/SC', 'ONSTART']
    else:
        args = ['/Create', '/TN', name, '/TR', _tr(cmd), '/SC', 'MINUTE', '/MO', '5']
    if user:
        args += ['/RU', user, '/RP', pwd]
    else:
        args += ['/RU', 'SYSTEM']
    args += ['/RL', 'HIGHEST', '/F']
    r = schtasks(*args)
    ok = r.returncode == 0
    print('  %s %s（身份：%s）' % ('[ok]' if ok else '[!!]', name, user or 'SYSTEM'))
    if not ok:
        print('       %s' % (r.stderr or r.stdout or '').strip())
    return ok


def run_task(name):
    r = schtasks('/Run', '/TN', name)
    ok = r.returncode == 0
    print('  %s 启动 %s' % ('[ok]' if ok else '[!!]', name))
    return ok


def query():
    for name in (TASK_BOOT, TASK_WATCH):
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


def _delete_task(name):
    schtasks('/End', '/TN', name)
    r = schtasks('/Delete', '/TN', name, '/F')
    print('  %s 删除 %s' % ('[ok]' if r.returncode == 0 else '[--]', name))


def uninstall(include_pg=False):
    for name in (TASK_BOOT, TASK_WATCH) + LEGACY_TASKS:
        _delete_task(name)
    if include_pg:
        _delete_task(PG_TASK)
    # Startup 文件夹里的旧 VBS / 路径标记
    if os.path.isdir(STARTUP_DIR):
        for fn in STARTUP_FILES:
            p = os.path.join(STARTUP_DIR, fn)
            if os.path.exists(p):
                try:
                    os.remove(p)
                    print('  [ok] 删除 Startup 项 %s' % fn)
                except OSError as e:
                    print('  [--] 删除 Startup 项 %s 失败: %s' % (fn, e))


def main():
    argv = sys.argv[1:]
    pyw = find_pythonw()

    if '--query' in argv:
        query()
        return
    if '--uninstall' in argv:
        uninstall(include_pg='--include-pg' in argv)
        return
    if '--run' in argv:
        run_task(TASK_BOOT)
        run_task(TASK_WATCH)
        return

    print('Python : %s' % pyw)
    print('守护脚本: %s' % DAEMON)
    print()
    print('注册计划任务（开机 + 每 5 分钟补位，SYSTEM 权限，无黑窗口）：')
    ok1 = install_one(TASK_BOOT, pyw, 'ONSTART')
    ok2 = install_one(TASK_WATCH, pyw, 'MINUTE')
    print()
    print('立即启动：')
    if ok1:
        run_task(TASK_BOOT)
    if ok2:
        run_task(TASK_WATCH)

    print()
    import time
    time.sleep(3)
    query()
    sys.exit(0 if (ok1 and ok2) else 1)


if __name__ == '__main__':
    main()
