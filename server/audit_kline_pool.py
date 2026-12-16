# -*- coding: utf-8 -*-
"""audit_kline_pool.py —— 日 K 判定 vs 实际池快照 的一致性校验（只读，不改数据）

用途：回答「用日 K 复算的涨停/一字/大面/天地板，和同花顺/东财实际池差多少」。
做法：对每个「有实际池快照（ztCodes 非空）」的交易日，用与 rebuild_history_pool
完全相同的 classify() 复算涨停集合，与实际池做召回/多算对照，并把没认出来的票
逐只列出「是没摸到涨停、还是摸到没封住」，便于判断是容差问题还是口径问题。

跑法（服务器侧）：python server/audit_kline_pool.py --json-out data/_audit.json
"""
import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import rebuild_history_pool as R  # noqa: E402


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--json-out', default='')
    ap.add_argument('--limit-dates', type=int, default=0)
    args = ap.parse_args()

    data = json.load(open(R.SENTI_HIST, encoding='utf-8')) or {}
    hist = data.get('history') or []
    pool_dates = [h['date'] for h in hist
                  if h.get('ztCodes') and h.get('source') in ('em', 'ths-gapfill')]
    pool_dates.sort(reverse=True)
    if args.limit_dates:
        pool_dates = pool_dates[:args.limit_dates]

    by_code = {}
    for d in pool_dates:
        rec = next(h for h in hist if h.get('date') == d)
        for code in (rec.get('ztCodes') or []):
            by_code.setdefault(code, set()).add(d)

    feats = {}
    for code in by_code:
        feats[code] = R.classify(code, R._cached_kline(code)) or {}

    rows = []
    for d in sorted(pool_dates):
        rec = next(h for h in hist if h.get('date') == d)
        real = set(rec.get('ztCodes') or [])
        k_zt, miss_detail = set(), []
        for code in sorted(real):
            f = feats.get(code)
            if not f or d not in f:
                miss_detail.append({'code': code, 'why': 'no-kline'})
                continue
            fd = f[d]
            if fd['isZT']:
                k_zt.add(code)
            else:
                miss_detail.append({'code': code, 'pct': fd['pct'],
                                    'touchedUp': bool(fd.get('broken')),
                                    'why': 'touched-not-sealed' if fd.get('broken') else 'never-touched'})
        got = len(k_zt & real)
        rows.append({'date': d, 'real': len(real), 'k': len(k_zt),
                     'recall': round(got / len(real) * 100, 1) if real else None,
                     'miss': len(real) - got, 'miss_detail': miss_detail[:20]})
        print('%s 实际 %d / K %d / 认出 %d（召回 %.1f%%）'
              % (d, len(real), len(k_zt), got, (got / len(real) * 100) if real else 0))
        for m in miss_detail[:6]:
            print('    漏 %s %s' % (m.get('code'), {k: v for k, v in m.items() if k != 'code'}))

    if args.json_out:
        with open(args.json_out, 'w', encoding='utf-8') as f:
            json.dump({'rows': rows}, f, ensure_ascii=False, indent=1)
        print('已写 %s' % args.json_out)


if __name__ == '__main__':
    main()