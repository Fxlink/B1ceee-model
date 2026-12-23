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


def t1_stats(per, zt, next_codes, d, nd_code):
    """T+1 承接纯计算：返回 (开盘均溢价%, 晋级率%)。

    per: code -> {date: (open, close)}；zt: 当日涨停代码；next_codes: 次日涨停代码；
    d: 当日日期；nd_code: 次日日期。缺次日行情的票不计溢价，但仍计晋级分母。
    """
    prem, promoted = [], 0
    for c in zt:
        cur = (per.get(c) or {}).get(d)
        nf = (per.get(c) or {}).get(nd_code) if nd_code else None
        if cur and nf and cur[1] and nf[0]:
            prem.append((nf[0] / cur[1] - 1) * 100)
        if c in next_codes:
            promoted += 1
    premium = round(sum(prem) / len(prem), 2) if prem else None
    promote = round(promoted / len(zt) * 100, 1) if zt else None
    return premium, promote


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()

    per, cal = load()
    idx = {d: i for i, d in enumerate(cal)}
    print('kline_raw 股票 %d 只；交易日 %d 个（%s ~ %s）' % (len(per), len(cal), cal[0], cal[-1]))

    data = json.load(open(B.SENTI_HIST, encoding='utf-8')) or {}
    hist = data.get('history') or []
    # 相邻情绪记录映射：晋级率按「次日记录的涨停名单」判，与线上 _backfill_premium 同口径
    next_by_date = {}
    for i in range(len(hist) - 1):
        next_by_date[hist[i].get('date')] = hist[i + 1]

    f_rate = f_lead = f_prem = f_prom = 0
    for h in hist:
        d = h.get('date')
        i = idx.get(d)
        # T+1 交易日：优先取下一条情绪记录的真实日期；缺失时退到日K日历下一日。
        nd_rec = next_by_date.get(d)
        nd_code = (nd_rec or {}).get('date')
        if not nd_code and i is not None and i + 1 < len(cal):
            nd_code = cal[i + 1]
        if not nd_code:
            continue
        nd = nd_code
        zt = [str(c) for c in (h.get('ztCodes') or [])]

        # 竞价高开家数占比（日级 breadth）
        gaps = []
        for c in zt:
            row = (per.get(c) or {}).get(nd)
            cur = (per.get(c) or {}).get(d)
            if row and cur and cur[1] and row[0]:
                gaps.append((row[0] / cur[1] - 1) * 100)
        if gaps and h.get('nextGapUpRate') is None:
            h['nextGapUpRate'] = round(len([g for g in gaps if g > 0]) / len(gaps) * 100, 1)
            f_rate += 1

        # T+1 承接：开盘均溢价（%）+ 晋级率（%），日K复算，缺次日行情不计溢价、仍计晋级分母
        next_codes = [str(x) for x in ((nd_rec or {}).get('ztCodes') or [])]
        premium, promote = t1_stats(per, zt, next_codes, d, nd_code)
        if h.get('nextPremium') is None and premium is not None:
            h['nextPremium'] = premium
            f_prem += 1
        if h.get('nextPromote') is None and promote is not None:
            h['nextPromote'] = promote
            f_prom += 1

        # 领涨次日高开（身位≥2）
        ld = h.get('leader')
        if ld and ld.get('code') and (ld.get('lbc') or 0) >= 2:
            row = (per.get(str(ld['code'])) or {}).get(nd)
            cur = (per.get(str(ld['code'])) or {}).get(d)
            if row and cur and cur[1] and row[0] and h.get('leaderNextGap') is None:
                h['leaderNextGap'] = round((row[0] / cur[1] - 1) * 100, 2)
                f_lead += 1
    print('nextGapUpRate 写入 %d 条；leaderNextGap 写入 %d 条；nextPremium 写入 %d 条；nextPromote 写入 %d 条'
          % (f_rate, f_lead, f_prem, f_prom))
    for h in hist[-4:]:
        print('  %s gapUpRate=%s leaderNextGap=%s nextPremium=%s nextPromote=%s'
              % (h.get('date'), h.get('nextGapUpRate'), h.get('leaderNextGap'),
                 h.get('nextPremium'), h.get('nextPromote')))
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