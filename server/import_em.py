#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
小冰第一步 · 日线快速回补（东方财富行情接口 → PostgreSQL）
============================================================
BaoStock 每只票要 5–8 秒，全市场要十几小时；东财单只一次请求约 0.2–0.5 秒，
多线程 4–6 路，全市场 2023 至今大约 20–40 分钟。

特点：
  - 不复权（fqt=0），字段含 成交额/换手/涨跌幅，正好是打板与追龙要用的；
  - 写入 daily_bars，和 BaoStock 导入共用一张表，ON CONFLICT 去重；
  - 断点续跑：hist_import_log(kind='daily') 记录每只票已完成到哪天；
  - 失败自动重试 3 次，单只失败不拖垮整批。

用法：
  python server/import_em.py --start 2023-01-01 --workers 5
  python server/import_em.py --start 2023-01-01 --limit 50 --dry-run
  python server/import_em.py --start 2023-01-01 --board main,gem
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
LOCK = threading.Lock()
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


def secid(code):
    sym = code.split('.')[-1]
    return ('1.' if code.startswith('sh.') else '0.') + sym


def fetch(code, start, end):
    q = {
        'secid': secid(code),
        'fields1': 'f1,f2,f3,f4,f5,f6',
        'fields2': 'f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61',
        'klt': '101', 'fqt': '0',
        'beg': start.replace('-', ''), 'end': end.replace('-', ''),
    }
    url = 'https://push2his.eastmoney.com/api/qt/stock/kline/get?' + urllib.parse.urlencode(q)
    req = urllib.request.Request(url, headers={
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
        'Referer': 'https://quote.eastmoney.com/',
    })
    with urllib.request.urlopen(req, timeout=12) as r:
        obj = json.loads(r.read().decode('utf-8', 'ignore'))
    data = (obj or {}).get('data') or {}
    return data.get('klines') or []


def parse_rows(code, name, klines):
    out = []
    is_st = 'ST' in (name or '')
    for s in klines:
        p = s.split(',')
        if len(p) < 11:
            continue
        try:
            out.append((code, p[0],
                        float(p[1]), float(p[3]), float(p[4]), float(p[2]),
                        int(float(p[5])) if p[5] not in ('', '-') else None,
                        float(p[6]) if p[6] not in ('', '-') else None,
                        float(p[8]) if p[8] not in ('', '-') else None,
                        float(p[10]) if p[10] not in ('', '-') else None,
                        is_st, 1))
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
    s = start
    if ld:
        s = (dt.date.fromisoformat(str(ld)) + dt.timedelta(days=1)).isoformat()
    klines = []
    for attempt in range(3):
        try:
            klines = fetch(code, s, end)
            break
        except Exception as e:
            if attempt == 2:
                with LOCK:
                    STAT['err'] += 1
                log('[err] %s %s %s' % (code, name, e))
                return
            time.sleep(1.5 * (attempt + 1) + random.random())
    rows = parse_rows(code, name, klines)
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
    ap.add_argument('--workers', type=int, default=4)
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
    with open(os.path.join(LOG_DIR, 'em_daily_progress.json'), 'w', encoding='utf-8') as f:
        json.dump(dict(STAT, at=dt.datetime.now().strftime('%Y-%m-%d %H:%M:%S')), f, ensure_ascii=False, indent=2)


if __name__ == '__main__':
    main()
