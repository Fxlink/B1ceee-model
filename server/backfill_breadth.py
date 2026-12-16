# -*- coding: utf-8 -*-
"""backfill_breadth.py —— 全市场涨跌家数回填（日K逐日统计）

用途：龙行刺 R43「指强股弱背离」（指数上涨但下跌家数占多数 → 次日分歧预期）
  所需字段：indexPct（上证涨跌幅%，同花顺指数日K回填）+ advCount / decCount / flatCount。

数据源：data/_bt_cache/kline_raw/<code>.json（新浪不复权日K，约 5200 只 × 260 根，2025-11 ~ 2026-12）
口径：
  · 某日「涨」= 当日收盘 > 上一交易日收盘；「跌」= <；「平」= 相等
  · 只统计当天有 K 线且有前收盘的票（新股首日无前收跳过；停牌无行自然不计）
  · advCount + decCount + flatCount = breadthTotal（当日参与统计家数）
  · 写入 sentiment-history.json 对应日期记录（缺记录的日期不写）

用法：
  python server/backfill_breadth.py            # 统计 + 写入
  python server/backfill_breadth.py --dry-run
"""
import argparse
import glob
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import tdx_bridge as B  # noqa: E402

KLINE_RAW = os.path.join(B.ROOT, 'data', '_bt_cache', 'kline_raw')


def compute():
    adv, dec, flat = {}, {}, {}
    files = glob.glob(os.path.join(KLINE_RAW, '*.json'))
    for fn in files:
        try:
            rows = json.load(open(fn, encoding='utf-8'))
        except Exception:
            continue
        if not isinstance(rows, list):
            continue
        rows = [r for r in rows if isinstance(r, dict) and r.get('date')]
        rows.sort(key=lambda r: r['date'])
        prev = None
        for r in rows:
            c = r.get('close')
            if c is None:
                continue
            d = r['date']
            if prev is not None and prev > 0:
                if c > prev:
                    adv[d] = adv.get(d, 0) + 1
                elif c < prev:
                    dec[d] = dec.get(d, 0) + 1
                else:
                    flat[d] = flat.get(d, 0) + 1
            prev = c
    return adv, dec, flat, len(files)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()

    adv, dec, flat, nfiles = compute()
    dates = sorted(set(adv) | set(dec) | set(flat))
    print('kline_raw 文件 %d 个；统计到 %d 个交易日（%s ~ %s）'
          % (nfiles, len(dates), dates[0] if dates else '-', dates[-1] if dates else '-'))

    data = json.load(open(B.SENTI_HIST, encoding='utf-8')) or {}
    hist = data.get('history') or []
    filled = 0
    miss = []
    for h in hist:
        d = h.get('date')
        if d in adv or d in dec or d in flat:
            h['advCount'] = adv.get(d, 0)
            h['decCount'] = dec.get(d, 0)
            h['flatCount'] = flat.get(d, 0)
            h['breadthTotal'] = h['advCount'] + h['decCount'] + h['flatCount']
            filled += 1
        else:
            miss.append(d)
    print('历史 %d 条，回填涨跌家数 %d 条，缺 %d 条' % (len(hist), filled, len(miss)))
    if miss:
        print('  缺源日期：%s' % ','.join(miss[:20]))
    # 抽样打印末 3 条做人工核验
    for h in hist[-3:]:
        print('  %s 涨 %s / 跌 %s / 平 %s / 总 %s'
              % (h.get('date'), h.get('advCount'), h.get('decCount'),
                 h.get('flatCount'), h.get('breadthTotal')))
    if args.dry_run:
        print('[dry-run] 未写入')
        return
    data['history'] = hist
    tmp = B.SENTI_HIST + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    os.replace(tmp, B.SENTI_HIST)
    print('已写入 %s' % B.SENTI_HIST)
    rep = os.path.join(os.path.dirname(B.SENTI_HIST), '_breadth_report.json')
    json.dump({'klineFiles': nfiles, 'days': len(dates), 'filled': filled,
               'miss': miss[:50],
               'sample': {h['date']: [h.get('advCount'), h.get('decCount'), h.get('flatCount')]
                          for h in hist[-5:]}},
              open(rep, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    print('报表 %s' % rep)


if __name__ == '__main__':
    main()