# -*- coding: utf-8 -*-
"""
抓取 kb-samples 覆盖的全部交易日的涨停池（同花顺），用于「板块主线」系统判读。

输出：data/_bt_cache/ths/<YYYYMMDD>.json
    [ {code,name,reason,lbc,firstTime,lastTime,amount,turnover,floatMv,breakCount,type}, ... ]

用法：
    python 研究/fetch_kb_pools.py            # 补齐缺失日期
    python 研究/fetch_kb_pools.py --days 60  # 只补最近 60 个交易日
"""
import os, sys, json, time, argparse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'server'))
OUT_DIR = os.path.join(ROOT, 'data', '_bt_cache', 'ths')


def load_dates():
    with open(os.path.join(ROOT, 'data', 'kb-samples.json'), encoding='utf-8') as f:
        rows = json.load(f)
    if isinstance(rows, dict):
        rows = rows.get('rows') or rows.get('samples') or []
    return sorted({r['D'] for r in rows})


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--days', type=int, default=0)
    args = ap.parse_args()
    os.makedirs(OUT_DIR, exist_ok=True)

    from fetch_dragon_history import fetch_ths_pool, ts_hhmmss, parse_lbc

    dates = load_dates()
    if args.days:
        dates = dates[-args.days:]
    todo = [d for d in dates if not os.path.exists(os.path.join(OUT_DIR, d + '.json'))]
    print('日期 %d 个，已缓存 %d，待抓 %d' % (len(dates), len(dates) - len(todo), len(todo)))
    ok = fail = 0
    for i, d in enumerate(todo, 1):
        try:
            total, items = fetch_ths_pool(d)
            rec = []
            for x in items:
                code = str(x.get('code') or '')
                if len(code) != 6:
                    continue
                rec.append({
                    'code': code,
                    'name': x.get('name') or '',
                    'reason': x.get('reason_type') or '',
                    'lbc': parse_lbc(x.get('high_days')),
                    'firstTime': ts_hhmmss(x.get('first_limit_up_time')) or '',
                    'lastTime': ts_hhmmss(x.get('last_limit_up_time')) or '',
                    'amount': None,
                    'turnover': float(x.get('turnover_rate') or 0),
                    'floatMv': float(x.get('currency_value') or 0),
                    'breakCount': int(x.get('open_num') or 0),
                    'type': x.get('limit_up_type') or '',
                })
            if not rec:
                raise ValueError('空池 total=%s' % total)
            with open(os.path.join(OUT_DIR, d + '.json'), 'w', encoding='utf-8') as f:
                json.dump(rec, f, ensure_ascii=False)
            ok += 1
            if i % 10 == 0:
                print('  %d/%d  %s  %d 只' % (i, len(todo), d, len(rec)))
        except Exception as e:
            fail += 1
            print('  %s 失败：%s' % (d, e))
        time.sleep(0.5)
    print('完成：成功 %d，失败 %d' % (ok, fail))


if __name__ == '__main__':
    main()
