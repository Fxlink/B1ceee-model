# -*- coding: utf-8 -*-
"""小冰模型 · 存储与数据链自检（v2.3.0）

给非技术同学看的：跑一下，只用看最后一行的「结论」。
用法（在工程根目录）：
    python server/selfcheck.py
"""
import json
import os
import socket
import sys
import time
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'server'))

MINUTE_DIR = os.path.join(ROOT, 'data', 'live', 'minute')


def _port_open(port, timeout=1.2):
    s = socket.socket()
    s.settimeout(timeout)
    try:
        s.connect(('127.0.0.1', port))
        return True
    except Exception:
        return False
    finally:
        s.close()


def main():
    print('=' * 56)
    print(' 小冰模型 · 存储与数据链自检')
    print('=' * 56)
    ok = True
    notes = []

    # 1) 数据库
    pg_on = False
    rows_total = 0
    db_size = '?'
    try:
        import pg_store as PG
        pg_on = PG.available()
    except Exception as e:
        print('数据库模块：不可用（%s）' % e)
        PG = None
    if pg_on and PG:
        try:
            st = PG.stats()
            rows_total = int(st.get('minute_bars') or 0)
            db_size = st.get('db_size') or '?'
            print('数据库：已连接，版本表 holdings=%s / trades=%s' % (st.get('holdings'), st.get('trades')))
            print('分时总行数：%s 行' % format(rows_total, ','))
            print('数据库体积：%s' % db_size)
            with PG.connect() as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        "SELECT c.relname FROM pg_inherits i "
                        "JOIN pg_class c ON c.oid = i.inhrelid "
                        "JOIN pg_class p ON p.oid = i.inhparent "
                        "WHERE p.relname = 'minute_bars' ORDER BY 1")
                    parts = [r['relname'] for r in cur.fetchall()]
                    print('月分区：%d 个（%s）' % (len(parts), ', '.join(p.rsplit('_', 1)[-1] for p in parts[-3:]) or '无'))
                    cur.execute(
                        'SELECT trade_date, count(*) AS n, count(DISTINCT code) AS c '
                        'FROM minute_bars WHERE trade_date >= current_date - 10 '
                        'GROUP BY trade_date ORDER BY trade_date DESC LIMIT 5')
                    recent = cur.fetchall()
            if recent:
                print('最近有数据的交易日：')
                for r in recent:
                    print('   %s  %s 只  %s 行' % (r['trade_date'], r['c'], format(int(r['n']), ',')))
            else:
                print('最近 10 天没有分时数据（休市或还没开始采集）')
                notes.append('库里还没有分钟数据')
        except Exception as e:
            ok = False
            print('数据库查询失败：%s' % e)
            notes.append('库查询报错')
    else:
        print('数据库：本机没有可用的库（开发机属正常；要在服务器上跑才看得到库）')
        notes.append('本机没连库')

    # 2) 兜底缓存
    days = []
    files = 0
    if os.path.isdir(MINUTE_DIR):
        for x in sorted(os.listdir(MINUTE_DIR)):
            p = os.path.join(MINUTE_DIR, x)
            if len(x) == 8 and x.isdigit() and os.path.isdir(p):
                days.append(x)
                files += len([f for f in os.listdir(p) if f.endswith('.json')])
    print('JSON 兜底缓存：%d 个日期目录 / %d 个文件（应 ≤30 天）' % (len(days), files))
    if len(days) == 0:
        notes.append('还没有缓存目录')
    elif len(days) > 30:
        ok = False
        notes.append('缓存超过 30 天，清理没生效')

    # 3) 服务 / 采集器 / 行情 / 账本（走 /api/health，只读快照）
    try:
        from config import conf_int
        port = conf_int('WORKBENCH_PORT', 8765)
    except Exception:
        port = 8765

    if not _port_open(port):
        print('数据服务：未运行（端口 %d 未监听）' % port)
        notes.append('数据服务未运行（本机未启动属正常；服务器上检查开机自启任务）')
    else:
        try:
            with urllib.request.urlopen(
                    'http://127.0.0.1:%d/api/health' % port, timeout=6) as r:
                data = json.loads(r.read().decode('utf-8'))
            dh = data.get('dataHealth') or {}
            col = dh.get('collector') or {}
            quote = dh.get('quote') or {}
            ledger = dh.get('ledger')

            print('数据服务：在线（端口 %d）' % port)
            print('数据库连接：%s' % ('已连接' if data.get('pg') else '未启用（JSON 兜底）'))

            cstatus = col.get('status') or 'unknown'
            hb = col.get('lastHeartbeat')
            age = col.get('ageSec')
            age_txt = ('%d 秒前' % age) if isinstance(age, (int, float)) else '—'
            print('采集器：%s（PID %s，心跳 %s，%s）' % (
                cstatus, col.get('pid') or '—', hb or '—', age_txt))
            if cstatus in ('dead', 'stale'):
                ok = False
                notes.append('采集器状态 %s（心跳过久或进程已退出）' % cstatus)

            qsrc = quote.get('source') or '—'
            qstatus = quote.get('status') or 'unknown'
            qgood = quote.get('lastSuccess') or '—'
            print('行情源：%s（状态 %s，最近成功 %s）' % (qsrc, qstatus, qgood))
            if qstatus not in ('ok', 'unknown'):
                notes.append('行情源状态 %s' % qstatus)

            if ledger:
                print('自动跟踪账本：%s（%s 条，更新于 %s）' % (
                    ledger.get('date'), ledger.get('records'), ledger.get('updatedAt') or '—'))
            else:
                print('自动跟踪账本：暂无记录（休市或尚未生成）')
        except Exception as e:
            ok = False
            print('读取 /api/health 失败：%s' % e)
            notes.append('健康快照读取报错')

    print('-' * 56)
    if ok and not notes:
        print('结论：正常。库、缓存、服务、采集器与行情都在按设计工作，不用管。')
    elif ok:
        print('结论：基本正常，' + '；'.join(notes) + '（不影响明天开盘）')
    else:
        print('结论：有问题 —— ' + '；'.join(notes) + '。请把上面几行发我。')
    print('=' * 56)
    return 0 if ok else 1


if __name__ == '__main__':
    sys.exit(main())
