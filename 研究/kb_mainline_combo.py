# -*- coding: utf-8 -*-
"""
板块主线与其他门槛的组合检验（只读 data/kb-samples.json + data/kb-sector-mainline.json）。

用法：python 研究/kb_mainline_combo.py
"""
import os, json
from collections import defaultdict

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def load(path):
    with open(os.path.join(ROOT, 'data', path), encoding='utf-8') as f:
        return json.load(f)


def team_gap0(s):
    """梯队空档 = 0：lbc 1..max 每一档都有人（用 lbcDist 判断）。"""
    dist = s.get('lbcDist') or {}
    mb = s.get('maxBoards') or 0
    for i in range(1, mb + 1):
        if int(dist.get(str(i)) or dist.get(i) or 0) == 0:
            return False
    return mb > 0


def bucket(rows):
    n = len(rows)
    if n < 5:
        return 'n=%d 样本太少' % n
    avg = sum(r['ret'] for r in rows) / n
    sq = sum(r['ret'] ** 2 for r in rows) / n
    sd = max(sq - avg * avg, 0) ** 0.5
    t = avg / (sd / (n ** 0.5)) if sd else 0
    win = 100.0 * sum(1 for r in rows if r['ret'] > 0) / n
    return 'n=%4d  均值%+7.3f%%  胜率%5.1f%%  t=%+5.2f' % (n, avg, win, t)


def main():
    rows = load('kb-samples.json')
    if isinstance(rows, dict):
        rows = rows.get('rows') or []
    ml = load('kb-sector-mainline.json')['dates']

    buy = [r for r in rows if r.get('buyable') and r.get('ret') is not None]
    in_ml_day = lambda r: ml.get(r['D'], {}).get('status') == 'mainline_ok'
    in_ml_stock = lambda r: (ml.get(r['D']) or {}).get('mainline') and \
        (ml[r['D']]['mainline'] in set([m['theme'] for m in []]) or True)  # 占位，下面重算

    # 票属主线：用 JSON 里 members 的 code 集合判断，避免重复读涨停池
    member_sets = {}
    for d, info in ml.items():
        if info.get('status') == 'mainline_ok' and info.get('mainline_detail'):
            member_sets[d] = {m['code'] for m in info['mainline_detail']['members']}

    def stock_in(r):
        return r['code'] in member_sets.get(r['D'], ())

    amt_band = lambda r: 5 <= (r.get('amountYi') or 0) <= 20
    brk2 = lambda r: (r.get('breakCount') or 0) >= 2

    sets = [
        ('A 基线（可买池）', buy),
        ('B +主线确认日', [r for r in buy if in_ml_day(r)]),
        ('C +主线确认日+票属主线', [r for r in buy if in_ml_day(r) and stock_in(r)]),
        ('D 成交额5-20+梯队空0+开板≥2', [r for r in buy if amt_band(r) and team_gap0(r) and brk2(r)]),
        ('E D+主线确认日', [r for r in buy if amt_band(r) and team_gap0(r) and brk2(r) and in_ml_day(r)]),
        ('F D+主线日+票属主线', [r for r in buy if amt_band(r) and team_gap0(r) and brk2(r) and in_ml_day(r) and stock_in(r)]),
    ]
    print('样本 %d（可买 %d），主线确认日 %d 个' % (len(rows), len(buy),
                                       sum(1 for v in ml.values() if v['status'] == 'mainline_ok')))
    for name, rs in sets:
        print('%-28s %s' % (name, bucket(rs)))

    # 主线状态三档 & 口径变体
    print('\n按当日的板块状态（可买池）：')
    for st in ('mainline_ok', 'mainline_weak', 'no_mainline'):
        print('  %-14s %s' % (st, bucket([r for r in buy if ml.get(r['D'], {}).get('status') == st])))

    def has_cand(r, min_top, full=False, min_top2=0):
        info = ml.get(r['D']) or {}
        for c in info.get('cands') or []:
            if c['topN'] < min_top:
                continue
            if full and not c['ladder']['full']:
                continue
            if min_top2 and c['topN'] < min_top2:
                continue
            return True
        return False

    print('\n口径变体（可买池）：')
    print('  %-26s %s' % ('前20≥5（不看梯队）', bucket([r for r in buy if has_cand(r, 5)])))
    print('  %-26s %s' % ('前20≥5 + 全池三层', bucket([r for r in buy if has_cand(r, 5, True)])))
    print('  %-26s %s' % ('前20≥7 + 全池三层', bucket([r for r in buy if has_cand(r, 7, True)])))
    print('  %-26s %s' % ('早封20≥5（口径对照）', bucket([r for r in buy if any(
        (c.get('topNEarly') or 0) >= 5 for c in (ml.get(r['D']) or {}).get('cands') or [])])))

    # 前后半段一致性
    ds = sorted({r['D'] for r in rows})
    mid = ds[len(ds) // 2]
    print('\n前后半段（分界 %s）：' % mid)
    for name, rs in sets[4:]:
        for half, sel in (('前半', lambda r: r['D'] < mid), ('后半', lambda r: r['D'] >= mid)):
            print('  %-24s %-4s %s' % (name, half, bucket([r for r in rs if sel(r)])))


if __name__ == '__main__':
    main()
