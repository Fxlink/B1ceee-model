#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""诊断并修复"本机能访问、VPN/局域网访问不上"的问题。

根因通常是 server/server.conf 里 WORKBENCH_HOST=127.0.0.1，
服务只监听本机回环地址，外部自然连不上。改成 0.0.0.0 并重启即可。
"""
import os
import re
import socket
import subprocess
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
CONF = os.path.join(ROOT, 'server', 'server.conf')
PORT = 8765


def line(title):
    print('-' * 52)
    print('  ' + title)
    print('-' * 52)


def show_ip():
    line('[1] 本机 IPv4 地址')
    try:
        hostname = socket.gethostname()
        infos = socket.getaddrinfo(hostname, None, socket.AF_INET)
        ips = sorted({i[4][0] for i in infos if not i[4][0].startswith('127.')})
        for ip in ips:
            print('   ' + ip)
        if not ips:
            print('   (未解析到非回环 IPv4)')
    except Exception as e:
        print('   获取失败: ' + str(e))


def show_listen():
    line('[2] 端口 %d 监听状态' % PORT)
    try:
        out = subprocess.run(
            ['netstat', '-ano', '-p', 'TCP'],
            capture_output=True, timeout=15,
        ).stdout.decode('utf-8', errors='ignore')
        hits = [l.strip() for l in out.splitlines()
                if ':%d' % PORT in l and 'LISTENING' in l.upper()]
        if hits:
            for h in hits:
                print('   ' + h)
        else:
            print('   (端口未监听，服务可能没启动)')
    except Exception as e:
        print('   获取失败: ' + str(e))


def read_host():
    if not os.path.exists(CONF):
        return None
    with open(CONF, encoding='utf-8-sig', errors='ignore') as f:
        for ln in f:
            m = re.match(r'^\s*WORKBENCH_HOST\s*=\s*(\S+)', ln)
            if m:
                return m.group(1)
    return None


def show_conf():
    line('[3] 当前 WORKBENCH_HOST 配置')
    host = read_host()
    if host is None:
        print('   (server.conf 不存在或未配置，代码默认 0.0.0.0)')
    else:
        print('   WORKBENCH_HOST=' + host)
        if host in ('127.0.0.1', 'localhost'):
            print('   >>> 问题就在这里：服务只监听本机，VPN/局域网访问不了 <<<')
        elif host == '0.0.0.0':
            print('   >>> 配置正确（监听所有网卡）<<<')
    return host


def fix_host():
    lines = []
    if os.path.exists(CONF):
        with open(CONF, encoding='utf-8-sig', errors='ignore') as f:
            lines = f.read().splitlines()
    out, hit = [], False
    for ln in lines:
        if re.match(r'^\s*WORKBENCH_HOST\s*=', ln):
            out.append('WORKBENCH_HOST=0.0.0.0')
            hit = True
        else:
            out.append(ln)
    if not hit:
        out.append('WORKBENCH_HOST=0.0.0.0')
    with open(CONF, 'w', encoding='utf-8') as f:
        f.write('\n'.join(out) + '\n')
    print('   已把 server/server.conf 改为 WORKBENCH_HOST=0.0.0.0')


def main():
    print('=' * 52)
    print('  小冰模型 · 访问诊断')
    print('=' * 52)
    print()
    show_ip()
    print()
    show_listen()
    print()
    host = show_conf()
    print()
    print('=' * 52)
    if host in ('127.0.0.1', 'localhost'):
        print('  检测到 HOST=127.0.0.1，需要修复。')
        ans = input('  输入 Y 自动改成 0.0.0.0 并重新部署: ').strip()
        if ans.lower() == 'y':
            fix_host()
            print()
            print('  正在重新部署（停旧服务 → 覆盖 → 起新服务）……')
            rc = subprocess.run([sys.executable, os.path.join(ROOT, 'deploy.py'), 'deploy'],
                                cwd=ROOT).returncode
            print()
            show_listen()
            print()
            print('  完成，返回码=%d。用本机浏览器访问 http://<服务器IP>:%d' % (rc, PORT))
            return 0
    else:
        print('  若仍访问不上，请检查：')
        print('   1) 服务器防火墙是否放行 TCP %d' % PORT)
        print('   2) VPN 是否把 192.168.60.0/24 网段分流到本地')
        print('   3) 浏览器是否走了系统代理，导致内网地址被代理拦截')
    return 0


if __name__ == '__main__':
    sys.exit(main())
