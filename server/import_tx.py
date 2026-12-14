#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
小冰第一步 · 日线快速回补（腾讯行情接口 → PostgreSQL）

东财 push2his 在本机被连接重置，BaoStock 单只 5–8 秒太慢；
腾讯 newfqkline 单只 0.1–0.3 秒，且返回成交额（万元）与换手率（%），
正好覆盖打板/追龙筛选要用的字段。

接口：https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get
参数：param=<sh600004>,day,<start>,<end>,1000,
返回 day 数组字段：
  0 date, 1 open, 2 close, 3 high, 4 low,
  5 volume(手), 7 turnover(%), 8 amount(万元)
注意：接口按“最近 1000 根”返回，日期区间只用于筛选，不保证从 start 开始。

用法：
  python server/import_tx.py --start 2023-01-01 --workers 6
  python server/import_tx.py --start 2023-01-01 --limit 50 --dry-run
"""
import argparse
import datetime as dt
import json
import os
import random
import sys
import threading
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'server'))
import pg_store  # noqa: E402
from pg_store import connect  # noqa: E402

LOG_DIR = os.path.join(ROOT, 'data', 'import')
os.makedirs(LOG_DIR, exist_ok=True)
LOCK = threading.RLock()
STAT = {'ok': 0, 'skip': 0, 'err': 0, 'rows': 0}
_tls = threading.local()


def log(msg):
    with LOCK:
        print(msg, flush=True)


def conn():
    c = getattr(_tls, 'conn', None)
    if c is None:
        c = connect()
        with c.cursor() as cur:
            cur.execute('SET synchronous_commit=off')
        c.commit()
        _tls.conn = c
    return c


def tx_code(code):
    return code.replace('.', '')


def fetch(code, start, end):
    c = tx_code(code)
    q = '%s,day,%s,%s,1000,' % (c, start, end)
    url = ('https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get?'
           + urllib.parse.urlencode({'param': q}))
    req = urllib.request.Request(url, headers={
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
        'Referer': 'https://gu.qq.com/',
    })
    with urllib.request.urlopen(req, timeout=10) as r:
        obj = json.loads(r.read().decode('utf-8', 'ignore'))
    data = (obj or {}).get('data') or {}
    item = data.get(c) or {}
    return item.get('day') or []


def parse_rows(code, name, day, start):
    out = []
    is_st = 'ST' in (name or '')
    prev = None
    for p in day:
        if not isinstance(p, (list, tuple)) or len(p) < 9:
            continue
        if p[0] < start:
            continue
        try:
            o, c, h, l = float(p[1]), float(p[2]), float(p[3]), float(p[4])
            vol = float(p[5]) * 100 if p[5] not in ('', '-') else None
            turn = float(p[7]) if p[7] not in ('', '-') else None
            amt = float(p[8]) * 10000 if p[8] not in ('', '-') else None
            pct = round((c / prev - 1) * 100, 3) if prev else None
            out.append((code, p[0], o, h, l, c, vol, amt, pct, turn, is_st, 1))
            prev = c
        except Exception:
            continue
    return out


def last_done(code):
    with conn().cursor() as cur:
        cur.execute("SELECT done_to FROM hist_import_log WHERE code=%s AND kind='daily'", (code,))
        r = cur.fetchone()
    return r['done_to'] if r and r['done_to'] else None


def save(code, rows, done_to):
    if not rows:
        return
    with conn().cursor() as cur:
        cur.executemany(
            'INSERT INTO daily_bars (code,trade_date,o,h,l,c,volume,amount,pct_chg,turn,is_st,trade_status) '
            'VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) ON CONFLICT (code,trade_date) DO NOTHING', rows)
        cur.execute(
            "INSERT INTO hist_import_log (code,kind,done_to,rows,updated_at) VALUES (%s,'daily',%s,%s,now()) "
            'ON CONFLICT (code,kind) DO UPDATE SET done_to=GREATEST(hist_import_log.done_to, EXCLUDED.done_to), '
            'rows=hist_import_log.rows + EXCLUDED.rows, updated_at=now()',
            (code, done_to, len(rows)))
    conn().commit()


def work(item, start, end, force):
    code, name, board = item
    ld = None if force else last_done(code)
    if ld and str(ld) >= end:
        with LOCK:
            STAT['skip'] += 1
        return
    day = []
    for attempt in range(3):
        try:
            day = fetch(code, start, end)
            break
        except Exception as e:
            if attempt == 2:
                with LOCK:
                    STAT['err'] += 1
                log('[err] %s %s %s' % (code, name, e))
                return
            time.sleep(0.8 * (attempt + 1) + random.random())
    rows = parse_rows(code, name, day, start)
    save(code, rows, end)
    with LOCK:
        STAT['ok'] += 1
        STAT['rows'] += len(rows)
        n = STAT['ok'] + STAT['skip'] + STAT['err']
        if n % 200 == 0:
            log('[daily] %d  %s %s  累计 %d 行  失败 %d' % (n, code, name, STAT['rows'], STAT['err']))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--start', default='2023-01-01')
    ap.add_argument('--end', default=dt.date.today().isoformat())
    ap.add_argument('--limit', type=int, default=0)
    ap.add_argument('--board', default='')
    ap.add_argument('--workers', type=int, default=6)
    ap.add_argument('--force', action='store_true')
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()

    c = connect()
    sql = "SELECT code,name,board FROM stock_basic WHERE market IN ('sh','sz','bj')"
    params = []
    if args.board:
        sql += ' AND board = ANY(%s)'
        params.append(args.board.split(','))
    sql += ' ORDER BY code'
    with c.cursor() as cur:
        cur.execute(sql, params)
        items = [(r['code'], r['name'], r['board']) for r in cur.fetchall()]
    if args.limit:
        items = items[:args.limit]
    log('[daily] 计划 %d 只 %s → %s，线程 %d' % (len(items), args.start, args.end, args.workers))
    if args.dry_run:
        log('[dry] 前 10：%s' % items[:10])
        return

    t0 = time.time()
    with ThreadPoolExecutor(max_workers=args.workers) as ex:
        futs = [ex.submit(work, it, args.start, args.end, args.force) for it in items]
        for f in as_completed(futs):
            f.result()
    log('[daily] 完成：成功 %d / 跳过 %d / 失败 %d，写入 %d 行，用时 %.1f 分钟'
        % (STAT['ok'], STAT['skip'], STAT['err'], STAT['rows'], (time.time() - t0) / 60))
    with open(os.path.join(LOG_DIR, 'tx_daily_progress.json'), 'w', encoding='utf-8') as f:
        json.dump(dict(STAT, at=dt.datetime.now().strftime('%Y-%m-%d %H:%M:%S')), f, ensure_ascii=False, indent=2)


if __name__ == '__main__':
    main()
