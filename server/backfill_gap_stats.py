# -*- coding: utf-8 -*-
"""backfill_gap_stats.py —— 竞价高开统计回填（日K开盘价精确计算）

背景：
  · 「竞价量」无法回溯（分时接口只给最近 5 日；通达信主机全扫无数据）→ 死路，见台账第七节
  · 「竞价高开幅度」不需要分时：gap = 次日开盘 / 当日收盘 − 1，日K 里有 open，可精确算
本脚本给每条历史记录补两个派生字段（不改已有字段）：
  nextGapUpRate —— 昨日涨停票「次日竞价高开（open > 昨收）」家数占比 %（竞价页 breadth 的日级版）
  leaderNextGap ——（当日领涨，身位≥2 时）次日竞价高开幅度 %
数据：data/_bt_cache/kline_raw/*.json（新浪不复权日K，含 open/close）

用法：python server/backfill_gap_stats.py [--dry-run]
"""
import argparse
import glob
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import tdx_bridge as B  # noqa: E402

KLINE_RAW = os.path.join(B.ROOT, 'data', '_bt_cache', 'kline_raw')


def load():
    per = {}
    dates = {}
    for fn in glob.glob(os.path.join(KLINE_RAW, '*.json')):
        code = os.path.basename(fn)[:-5]
        try:
            rows = json.load(open(fn, encoding='utf-8'))
        except Exception:
            continue
        if not isinstance(rows, list):
            continue
        m = {}
        for r in rows:
            if isinstance(r, dict) and r.get('date') and r.get('close'):
                m[r['date']] = (r.get('open'), r.get('close'))
                dates[r['date']] = dates.get(r['date'], 0) + 1
        per[code] = m
    cal = sorted([d for d, n in dates.items() if n >= 500])
    return per, cal


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()

    per, cal = load()
    idx = {d: i for i, d in enumerate(cal)}
    print('kline_raw 股票 %d 只；交易日 %d 个（%s ~ %s）' % (len(per), len(cal), cal[0], cal[-1]))

    data = json.load(open(B.SENTI_HIST, encoding='utf-8')) or {}
    hist = data.get('history') or []
    f_rate = f_lead = 0
    for h in hist:
        d = h.get('date')
        i = idx.get(d)
        if i is None or i + 1 >= len(cal):
            continue
        nd = cal[i + 1]
        zt = [str(c) for c in (h.get('ztCodes') or [])]
        gaps = []
        for c in zt:
            row = (per.get(c) or {}).get(nd)
            cur = (per.get(c) or {}).get(d)
            if row and cur and cur[1] and row[0]:
                gaps.append((row[0] / cur[1] - 1) * 100)
        if gaps:
            h['nextGapUpRate'] = round(len([g for g in gaps if g > 0]) / len(gaps) * 100, 1)
            f_rate += 1
        ld = h.get('leader')
        if ld and ld.get('code') and (ld.get('lbc') or 0) >= 2:
            row = (per.get(str(ld['code'])) or {}).get(nd)
            cur = (per.get(str(ld['code'])) or {}).get(d)
            if row and cur and cur[1] and row[0]:
                h['leaderNextGap'] = round((row[0] / cur[1] - 1) * 100, 2)
                f_lead += 1
    print('nextGapUpRate 写入 %d 条；leaderNextGap 写入 %d 条' % (f_rate, f_lead))
    for h in hist[-4:]:
        print('  %s gapUpRate=%s leaderNextGap=%s nextPremium=%s'
              % (h.get('date'), h.get('nextGapUpRate'), h.get('leaderNextGap'), h.get('nextPremium')))
    if args.dry_run:
        print('[dry-run] 未写入')
        return
    data['history'] = hist
    tmp = B.SENTI_HIST + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    os.replace(tmp, B.SENTI_HIST)
    print('已写入 %s' % B.SENTI_HIST)


if __name__ == '__main__':
    main()