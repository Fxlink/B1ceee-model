# -*- coding: utf-8 -*-
"""并行补齐个股日 K 缓存（供 fetch_dragon_history.py 组装使用）。
只抓 data/_bt_cache/klines 下尚不存在的小冰，不覆盖已有文件。
"""
import os, sys, json, glob, time
from concurrent.futures import ThreadPoolExecutor, as_completed
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from fetch_dragon_history import (CACHE_DIR, POOL_DIR, KLINE_DIR,
                                  fetch_kline, sina_symbol)

WORKERS = int(os.environ.get('BT_WORKERS', '5'))


def candidates():
    codes = set()
    for f in glob.glob(os.path.join(POOL_DIR, '*.json')):
        try:
            with open(f, encoding='utf-8') as fh:
                recs = json.load(fh)
        except (OSError, ValueError):
            continue
        for x in recs:
            c, n = x.get('code', ''), x.get('name', '')
            if 'ST' in n.upper() or '退' in n:
                continue
            if not c.startswith(('600', '601', '603', '605', '000', '001', '002', '003')):
                continue
            codes.add(c)
    return sorted(codes)


def main():
    os.makedirs(KLINE_DIR, exist_ok=True)
    codes = candidates()
    todo = [c for c in codes if not os.path.exists(os.path.join(KLINE_DIR, c + '.json'))]
    print('候选 %d 只，待抓 %d 只，并发 %d' % (len(codes), len(todo), WORKERS), flush=True)
    if not todo:
        return
    t0 = time.time()
    ok = fail = 0
    with ThreadPoolExecutor(max_workers=WORKERS) as ex:
        futs = {ex.submit(fetch_kline, c): c for c in todo}
        for i, fu in enumerate(as_completed(futs), 1):
            c = futs[fu]
            try:
                kl = fu.result()
                if kl:
                    with open(os.path.join(KLINE_DIR, c + '.json'), 'w', encoding='utf-8') as f:
                        json.dump(kl, f)
                    ok += 1
                else:
                    fail += 1
            except Exception as e:
                fail += 1
                if fail <= 5:
                    print('  失败 %s: %s' % (c, type(e).__name__), flush=True)
            if i % 100 == 0:
                el = time.time() - t0
                print('  %d/%d  成功 %d  失败 %d  %.0fs (%.0f/s)' % (
                    i, len(todo), ok, fail, el, i / max(el, .1)), flush=True)
    print('完成：成功 %d，失败 %d，用时 %.0fs' % (ok, fail, time.time() - t0), flush=True)


if __name__ == '__main__':
    main()
