#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
小冰第一步 · 历史行情导入（BaoStock → PostgreSQL）
====================================================
免费源、无需注册，适合一次性回补。支持断点续跑（按 code+kind 记录 done_to）。

用法：
  python server/import_baostock.py basic                         # 只刷新股票列表
  python server/import_baostock.py daily --start 2023-01-01      # 全市场日线
  python server/import_baostock.py daily --start 2023-01-01 --limit 50 --dry-run
  python server/import_baostock.py min5  --start 2023-01-01 --limit 300
  python server/import_baostock.py all   --start 2023-01-01 --min5-limit 300

说明：
  - daily_bars 存不复权价 + pctChg/turn/isST/tradestatus；复权因子后续单独补。
  - minute_bars_5m 的 hhmm 是 K 线结束时间（BaoStock 09:35 表示 09:30–09:35）。
  - 已经导过的区间不会重复拉；想重导就加 --force 或先删 hist_import_log 对应行。
"""
import argparse
import json
import os
import sys
import time
import datetime as dt

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'server'))

import pg_store  # noqa: E402  先导入以挂好 libpq.dll 路径
from pg_store import connect  # noqa: E402

try:
    import baostock as bs
except Exception as e:
    print('[hist] 需要先安装 baostock：pip install baostock（%s）' % e)
    sys.exit(1)

PROGRESS_DIR = os.path.join(ROOT, 'data', 'import')
PROGRESS_FILE = os.path.join(PROGRESS_DIR, 'baostock_progress.json')
os.makedirs(PROGRESS_DIR, exist_ok=True)

_5M_PART_CACHE = set()


def log(msg):
    print(msg, flush=True)


def board_of(code):
    sym = code.split('.')[-1]
    if code.startswith('sh.688') or code.startswith('sh.689'):
        return 'star'
    if sym.startswith('300') or sym.startswith('301'):
        return 'gem'
    if code.startswith('bj.'):
        return 'bj'
    return 'main'


def refresh_basic(conn):
    rs = bs.query_stock_basic()
    if rs.error_code != '0':
        raise RuntimeError('query_stock_basic 失败：%s %s' % (rs.error_code, rs.error_msg))
    rows = []
    while rs.next():
        rows.append(rs.get_row_data())
    keep = []
    for r in rows:
        code, name, ipo, out, typ, status = (r + [''] * 6)[:6]
        if typ != '1':
            continue
        if not (code.startswith('sh.') or code.startswith('sz.') or code.startswith('bj.')):
            continue
        keep.append((code, code.split('.')[-1], name, code[:2], board_of(code),
                     ipo or None, out or None, int(status or 1)))
    with conn.cursor() as cur:
        cur.executemany(
            'INSERT INTO stock_basic (code,symbol,name,market,board,ipo_date,out_date,status,updated_at) '
            'VALUES (%s,%s,%s,%s,%s,%s,%s,%s,now()) '
            'ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name, board=EXCLUDED.board, '
            'ipo_date=EXCLUDED.ipo_date, out_date=EXCLUDED.out_date, status=EXCLUDED.status, updated_at=now()',
            keep)
    conn.commit()
    log('[basic] 股票 %d 只（含退市）' % len(keep))
    return keep


def universe(conn, args):
    sql = "SELECT code, name, board FROM stock_basic WHERE market IN ('sh','sz','bj')"
    cond, params = [], []
    if args.board:
        cond.append('board = ANY(%s)')
        params.append(args.board.split(','))
    if args.codes:
        cond.append('code = ANY(%s)')
        params.append([c.strip() for c in args.codes.split(',') if c.strip()])
    if cond:
        sql += ' AND ' + ' AND '.join(cond)
    sql += ' ORDER BY code'
    with conn.cursor() as cur:
        cur.execute(sql, params)
        rows = cur.fetchall()
    if args.limit:
        rows = rows[:args.limit]
    return [(r['code'], r['name'], r['board']) for r in rows]


def last_done(conn, code, kind):
    with conn.cursor() as cur:
        cur.execute('SELECT done_to FROM hist_import_log WHERE code=%s AND kind=%s', (code, kind))
        r = cur.fetchone()
    return r['done_to'] if r and r['done_to'] else None


def mark_done(conn, code, kind, done_to, rows):
    with conn.cursor() as cur:
        cur.execute(
            'INSERT INTO hist_import_log (code,kind,done_to,rows,updated_at) VALUES (%s,%s,%s,%s,now()) '
            'ON CONFLICT (code,kind) DO UPDATE SET done_to=GREATEST(hist_import_log.done_to, EXCLUDED.done_to), '
            'rows=hist_import_log.rows + EXCLUDED.rows, updated_at=now()',
            (code, kind, done_to, rows))
    conn.commit()


def ensure_part_5m(conn, day):
    key = day[:7]
    if key in _5M_PART_CACHE:
        return
    y, m = int(key[:4]), int(key[5:7])
    nxt = (y + 1, 1) if m == 12 else (y, m + 1)
    name = 'minute_bars_5m_%04d%02d' % (y, m)
    with conn.cursor() as cur:
        cur.execute(
            "CREATE TABLE IF NOT EXISTS %s PARTITION OF minute_bars_5m "
            "FOR VALUES FROM ('%04d-%02d-01') TO ('%04d-%02d-01')" % (name, y, m, nxt[0], nxt[1]))
    conn.commit()
    _5M_PART_CACHE.add(key)


def _f(v):
    return float(v) if v not in (None, '', 'None') else None


def _i(v):
    if v in (None, '', 'None'):
        return None
    try:
        return int(float(v))
    except Exception:
        return None


def import_daily(conn, codes, start, end, args):
    fields = 'date,code,open,high,low,close,volume,amount,pctChg,turn,tradestatus,isST'
    total = 0
    done = 0
    for code, name, board in codes:
        if args.dry_run:
            log('[dry] daily %s %s' % (code, name))
            continue
        ld = None if args.force else last_done(conn, code, 'daily')
        if ld:
            ld_iso = ld.isoformat() if hasattr(ld, 'isoformat') else str(ld)
            if ld_iso >= end:
                done += 1
                continue
            s = (dt.date.fromisoformat(ld_iso) + dt.timedelta(days=1)).isoformat()
        else:
            s = start
        rs = bs.query_history_k_data_plus(code, fields, start_date=s, end_date=end,
                                          frequency='d', adjustflag='3')
        if rs.error_code != '0':
            log('[err] %s daily %s %s' % (code, rs.error_code, rs.error_msg))
            continue
        rows = []
        while rs.next():
            r = rs.get_row_data()
            if not r or r[0] in ('', None):
                continue
            rows.append((code, r[0], _f(r[2]), _f(r[3]), _f(r[4]), _f(r[5]),
                         _i(r[6]), _f(r[7]), _f(r[8]), _f(r[9]),
                         True if r[11] == '1' else False, _i(r[10])))
        if rows:
            with conn.cursor() as cur:
                cur.executemany(
                    'INSERT INTO daily_bars (code,trade_date,o,h,l,c,volume,amount,pct_chg,turn,is_st,trade_status) '
                    'VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) '
                    'ON CONFLICT (code,trade_date) DO NOTHING', rows)
            conn.commit()
            total += len(rows)
        last_day = rows[-1][1] if rows else end
        mark_done(conn, code, 'daily', last_day, len(rows))
        done += 1
        if done % args.every == 0:
            log('[daily] %d/%d  %s %s  本次累计 %d 行' % (done, len(codes), code, name, total))
            save_progress('daily', done, len(codes), total)
        if args.sleep:
            time.sleep(args.sleep)
    log('[daily] 完成：%d 只，写入 %d 行' % (done, total))
    save_progress('daily', done, len(codes), total)
    return total


def import_min5(conn, codes, start, end, args):
    # BaoStock 5 分钟最早 2019-01-02
    if start < '2019-01-02':
        start = '2019-01-02'
    fields = 'date,time,code,open,high,low,close,volume,amount'
    total = 0
    done = 0
    for code, name, board in codes:
        if args.dry_run:
            log('[dry] min5 %s %s' % (code, name))
            continue
        ld = None if args.force else last_done(conn, code, 'min5')
        if ld:
            ld_iso = ld.isoformat() if hasattr(ld, 'isoformat') else str(ld)
            if ld_iso >= end:
                done += 1
                continue
            s = (dt.date.fromisoformat(ld_iso) + dt.timedelta(days=1)).isoformat()
        else:
            s = start
        rs = bs.query_history_k_data_plus(code, fields, start_date=s, end_date=end,
                                          frequency='5', adjustflag='3')
        if rs.error_code != '0':
            log('[err] %s min5 %s %s' % (code, rs.error_code, rs.error_msg))
            continue
        rows = []
        months = set()
        while rs.next():
            r = rs.get_row_data()
            if not r or r[0] in ('', None) or len(r[1]) < 12:
                continue
            rows.append((code, r[0], int(r[1][8:12]), _f(r[3]), _f(r[4]), _f(r[5]), _f(r[6]),
                         _i(r[7]), _f(r[8])))
            months.add(r[0][:7])
        for mk in sorted(months):
            ensure_part_5m(conn, mk + '-01')
        if rows:
            with conn.cursor() as cur:
                cur.executemany(
                    'INSERT INTO minute_bars_5m (code,trade_date,hhmm,o,h,l,c,v,amount) '
                    'VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s) '
                    'ON CONFLICT (code,trade_date,hhmm) DO NOTHING', rows)
            conn.commit()
            total += len(rows)
        last_day = rows[-1][1] if rows else end
        mark_done(conn, code, 'min5', last_day, len(rows))
        done += 1
        if done % args.every == 0:
            log('[min5] %d/%d  %s %s  本次累计 %d 行' % (done, len(codes), code, name, total))
            save_progress('min5', done, len(codes), total)
        if args.sleep:
            time.sleep(args.sleep)
    log('[min5] 完成：%d 只，写入 %d 行' % (done, total))
    save_progress('min5', done, len(codes), total)
    return total


def save_progress(kind, done, allc, rows):
    try:
        data = {}
        if os.path.exists(PROGRESS_FILE):
            with open(PROGRESS_FILE, encoding='utf-8') as f:
                data = json.load(f)
        data[kind] = {'done': done, 'total': allc, 'rows': rows,
                      'at': dt.datetime.now().strftime('%Y-%m-%d %H:%M:%S')}
        with open(PROGRESS_FILE, 'w', encoding='utf-8') as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
    except Exception:
        pass


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('kind', choices=['basic', 'daily', 'min5', 'all'])
    ap.add_argument('--start', default='2023-01-01')
    ap.add_argument('--end', default=dt.date.today().isoformat())
    ap.add_argument('--limit', type=int, default=0)
    ap.add_argument('--min5-limit', type=int, default=300)
    ap.add_argument('--codes', default='')
    ap.add_argument('--board', default='', help='main,gem,star,bj 逗号分隔')
    ap.add_argument('--every', type=int, default=50)
    ap.add_argument('--sleep', type=float, default=0.0)
    ap.add_argument('--force', action='store_true')
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()

    conn = connect()
    with conn.cursor() as cur:
        cur.execute('SET synchronous_commit=off')
    conn.commit()

    lg = bs.login()
    if lg.error_code != '0':
        raise SystemExit('BaoStock 登录失败：%s %s' % (lg.error_code, lg.error_msg))
    try:
        has_rows = False
        with conn.cursor() as cur:
            cur.execute('SELECT count(*) AS n FROM stock_basic')
            has_rows = cur.fetchone()['n'] > 0
        if args.kind in ('basic', 'daily', 'min5', 'all') and (args.force or not has_rows):
            refresh_basic(conn)
        if args.kind == 'basic':
            return
        if args.kind in ('daily', 'all'):
            codes = universe(conn, args)
            log('[daily] 计划 %d 只 %s → %s' % (len(codes), args.start, args.end))
            import_daily(conn, codes, args.start, args.end, args)
        if args.kind in ('min5', 'all'):
            args.limit = args.min5_limit
            codes = universe(conn, args)
            log('[min5] 计划 %d 只 %s → %s' % (len(codes), args.start, args.end))
            import_min5(conn, codes, args.start, args.end, args)
    finally:
        bs.logout()
        try:
            with conn.cursor() as cur:
                cur.execute("SELECT kind, count(*) AS n, sum(rows) AS rows, max(done_to) AS done_to FROM hist_import_log GROUP BY kind")
                for r in cur.fetchall():
                    log('[log] %s: %s 只 / %s 行 / 最新 %s' % (r['kind'], r['n'], r['rows'], r['done_to']))
        except Exception:
            pass
        conn.close()


if __name__ == '__main__':
    main()
