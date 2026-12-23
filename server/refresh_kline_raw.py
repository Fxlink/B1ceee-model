# -*- coding: utf-8 -*-
"""refresh_kline_raw.py —— 日K缓存增量刷新（日期感知）

背景：
  data/_bt_cache/kline_raw 是离线回填（市场广度 / 竞价高开 / T+1 溢价）的日K宇宙。
  旧逻辑只按「根数够不够」判新鲜，已存 ~260 根的缓存不会补最新交易日，结果缓存
  停在若干天前、T+1 字段离线算不出（2026-12-18 排查：1216/1217 溢价/晋级率为空）。

本脚本按「最后日期」判断：
  · 逐票取新浪不复权日K（260 根），按日期合并（新值覆盖旧值），保留最近 260 根；
  · 取数失败 / 空结果时不覆盖已有好缓存；
  · 幂等，可在 EOD 收盘后重复跑。

用法：
  python server/refresh_kline_raw.py [--dry-run] [--workers 4]
"""
import argparse
import glob
import json
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE_DIR = os.path.join(ROOT, 'data', '_bt_cache', 'kline_raw')
KEEP = 260


def _sina_symbol(code):
    if code.startswith('6'):
        return 'sh' + code
    if code.startswith(('0', '2', '3')):
        return 'sz' + code
    return None


def fetch_sina(code, n=KEEP):
    """新浪不复权日K（open/close/high/low/volume）；取不到抛异常由上层兜底。"""
    import urllib.request
    sym = _sina_symbol(code)
    if not sym:
        return []
    url = ('http://money.finance.sina.com.cn/quotes_service/api/json_v2.php/'
           'CN_MarketData.getKLineData?symbol=%s&scale=240&ma=no&datalen=%d' % (sym, n))
    req = urllib.request.Request(url, headers={
        'User-Agent': 'Mozilla/5.0', 'Referer': 'https://finance.sina.com.cn/'})
    rows = json.loads(urllib.request.urlopen(req, timeout=15).read().decode('utf-8', 'ignore'))
    out = []
    for r in rows or []:
        try:
            d = str(r.get('day') or '').replace('-', '')
            if not d or len(d) != 8:
                continue
            out.append({'date': d, 'open': float(r['open']), 'close': float(r['close']),
                        'high': float(r['high']), 'low': float(r['low']),
                        'volume': float(r.get('volume') or 0)})
        except Exception:
            continue
    return out


def fetch_index_last_day():
    """上证指数最近交易日（YYYYMMDD）；失败返回 None（不做短路，全量刷新兜底）。"""
    import urllib.request
    try:
        url = ('http://money.finance.sina.com.cn/quotes_service/api/json_v2.php/'
               'CN_MarketData.getKLineData?symbol=sh000001&scale=240&ma=no&datalen=6')
        req = urllib.request.Request(url, headers={
            'User-Agent': 'Mozilla/5.0', 'Referer': 'https://finance.sina.com.cn/'})
        rows = json.loads(urllib.request.urlopen(req, timeout=10).read().decode('utf-8', 'ignore'))
        for r in reversed(rows or []):
            d = str(r.get('day') or '').replace('-', '')
            if len(d) == 8:
                return d
    except Exception:
        return None
    return None


def expected_last_day():
    """本地推算「业务上应当已完整收盘」的最新交易日（YYYYMMDD）。

    不依赖外部接口时序：2026-12-22 实测 EOD 15:05 跑刷新时，新浪指数日K里当天
    这根还没生成，fetch_index_last_day() 返回 12-21，于是 5214 只票全被判定
    「已最新」跳过，当天日K一根都没进缓存，当日涨跌家数/广度回填直接为空。
    规则：15:05 前算上一交易日，之后算今天；周末回退到周五。
    无节假日日历，休市日只会多跑一轮网络（取回的最新日期仍是上个交易日，合并后不变）。
    """
    import datetime
    now = time.localtime()
    d = datetime.date(now.tm_year, now.tm_mon, now.tm_mday)
    if (now.tm_hour * 100 + now.tm_min) < 1505:
        d -= datetime.timedelta(days=1)
    while d.weekday() >= 5:
        d -= datetime.timedelta(days=1)
    return d.strftime('%Y%m%d')


def merge_rows(old, new):
    """按日期合并：新值覆盖旧值，升序，保留最近 KEEP 根。"""
    by = {}
    for r in old or []:
        if isinstance(r, dict) and r.get('date'):
            by[r['date']] = r
    for r in new or []:
        if isinstance(r, dict) and r.get('date'):
            by[r['date']] = r
    rows = sorted(by.values(), key=lambda r: r['date'])
    return rows[-KEEP:]


def refresh_one(code, fetch=fetch_sina, dry=False, fresh_day=None):
    """刷新单票缓存。返回 (status, code, added, last_old, last_new)。

    status: ok / fresh（本地已是最近交易日，跳过网络）/ fail。
    fresh_day 同时充当「允许写入的最新完整交易日」上限：盘中跑刷新时新浪日K会
    带一根未收盘的当日K，必须挡掉，否则脏数据会污染广度与回测。
    """
    cp = os.path.join(CACHE_DIR, code + '.json')
    old = []
    if os.path.exists(cp):
        try:
            raw = json.load(open(cp, encoding='utf-8'))
        except Exception:
            raw = None
        # 容错：缓存偶尔被写成 dict（{"rows":[...]} / {"data":[...]}），
        # 直接当 list 用会 KeyError(-1) 让该票永远停在旧日期（2026-12-22 实测踩中）
        if isinstance(raw, dict):
            for k in ('rows', 'kline', 'data', 'list', 'items'):
                if isinstance(raw.get(k), list):
                    raw = raw[k]
                    break
            else:
                raw = [r for r in raw.values() if isinstance(r, dict)]
        old = [r for r in raw if isinstance(r, dict)] if isinstance(raw, list) else []
    last_old = old[-1]['date'] if old else ''

    # 新鲜短路：本地最后日期已是最近交易日，不再发请求（停牌老票仍会进入下面的取数）
    if fresh_day and last_old and last_old >= fresh_day:
        return ('fresh', code, 0, last_old, last_old)

    new = []
    for _ in range(2):
        try:
            new = fetch(code)
            if new:
                break
        except Exception:
            new = []
    if fresh_day:
        new = [r for r in new if r.get('date') and r['date'] <= fresh_day]
    if not new:
        return ('fail', code, 0, last_old, last_old)

    merged = merge_rows(old, new)
    last_new = merged[-1]['date'] if merged else ''
    added = sum(1 for r in merged if r['date'] > last_old)
    if not dry:
        tmp = cp + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(merged, f)
        os.replace(tmp, cp)
    return ('ok', code, added, last_old, last_new)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dry-run', action='store_true', help='只统计不写盘')
    ap.add_argument('--workers', type=int, default=4, help='并发数（默认 4）')
    ap.add_argument('--codes', default='', help='逗号分隔，只刷新指定代码（定向补数；缺文件自动跳过）')
    args = ap.parse_args()

    os.makedirs(CACHE_DIR, exist_ok=True)
    if args.codes.strip():
        codes = sorted(c.strip() for c in args.codes.split(',') if c.strip())
    else:
        codes = sorted(os.path.basename(f)[:-5]
                       for f in glob.glob(os.path.join(CACHE_DIR, '*.json')))
    sina_day = fetch_index_last_day()
    expect_day = expected_last_day()
    # v2.3.90：以本地推算为准。指数接口当天这根可能还没出，拿它判「已最新」
    # 会把全市场整批跳过（2026-12-22 就是这么丢掉当天日K的）。
    fresh_day = expect_day or sina_day
    print('kline_raw 宇宙 %d 只；并发 %d；应刷新到 %s（指数接口 %s / 本地推算 %s）；%s' % (
        len(codes), args.workers, fresh_day or '未知', sina_day or '-', expect_day or '-',
        'dry-run' if args.dry_run else '写回'))

    ok = fail = fresh = added_total = 0
    lag = []
    failures = []
    with ThreadPoolExecutor(max_workers=args.workers) as ex:
        futs = {ex.submit(refresh_one, c, dry=args.dry_run, fresh_day=fresh_day): c for c in codes}
        for fu in as_completed(futs):
            st, code, added, lo, ln = fu.result()
            if st == 'ok':
                ok += 1
                added_total += added
                if ln != lo:
                    lag.append((code, lo, ln))
            elif st == 'fresh':
                fresh += 1
            else:
                fail += 1
                failures.append(code)

    print('成功 %d 跳过(已最新) %d 失败 %d；新增行 %d；刷新日期 %d 只' % (
        ok, fresh, fail, added_total, len(lag)))
    for code, lo, ln in lag[:10]:
        print('  %s %s -> %s' % (code, lo, ln))
    if not lag and not failures:
        print('  缓存已是最新，无需刷新')

    # 失败清单留痕：下一轮可据此优先补；dry-run 不写
    if not args.dry_run:
        ledger = {'ts': time.strftime('%Y-%m-%d %H:%M:%S'), 'freshDay': fresh_day,
                  'ok': ok, 'fresh': fresh, 'fail': fail, 'failures': sorted(failures)}
        with open(os.path.join(CACHE_DIR, '_failures.json'), 'w', encoding='utf-8') as f:
            json.dump(ledger, f, ensure_ascii=False, indent=1)


if __name__ == '__main__':
    main()
