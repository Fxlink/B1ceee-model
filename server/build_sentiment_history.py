# -*- coding: utf-8 -*-
"""
构建情绪周期历史序列，供前端周期阶段机（js/cycle.js）判断阶段。

依据教材《周期女王（完）》：
  - 万法归一 · 余温与孕化（运化）阶段的识别与应对
  - 周期自然之力 · 仓随势动

核心：阶段判断靠的是「环比变化」而不是绝对水平。
  涨停 146 家的第一天，不等于进攻期，而是「运化攻击第一天」（试错期，仓位 3 成）；
  要连续满足「持续度 + 包容度 + 强硬度」才升级为「确认攻击」（7 成）。

数据源：
  - 历史涨停池：data/dragon-backtest-input.json（同花顺，240 个交易日）
  - 当日情绪：东财涨停/炸板/跌停池（fetch_sentiment）

输出：data/sentiment-history.json
"""
import os, sys, json, time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'server'))

IN_FILE = os.path.join(ROOT, 'data', 'dragon-backtest-input.json')
OUT_FILE = os.path.join(ROOT, 'data', 'sentiment-history.json')
KEEP_DAYS = 40


def _stat_from_pool(rows):
    """同花顺涨停池 → 单日情绪指标。"""
    if not rows:
        return {'limitUp': 0, 'maxBoards': 0, 'multiBoards': 0, 'brokenInPool': 0,
                'avgSealYi': 0, 'sealRatio': 0, 'firstBoard': 0, 'highBoard': 0}
    lbc = [r.get('lbc') or 0 for r in rows]
    n = len(rows)
    brk = len([r for r in rows if (r.get('breakCount') or 0) > 0])
    seal = [(r.get('sealFund') or 0) for r in rows]
    amt = [(r.get('amount') or 0) for r in rows]
    ratio = [s / a for s, a in zip(seal, amt) if a]
    return {
        'limitUp': n,
        'maxBoards': max(lbc) if lbc else 0,
        'multiBoards': len([x for x in lbc if x >= 2]),
        'brokenInPool': brk,
        'avgSealYi': round(sum(seal) / len(seal) / 1e8, 2) if seal else 0,
        'sealRatio': round(sum(ratio) / len(ratio), 3) if ratio else 0,
        'firstBoard': len([x for x in lbc if x == 1]),
        'highBoard': len([x for x in lbc if x >= 3]),
    }


def build():
    hist = []
    if os.path.exists(IN_FILE):
        d = json.load(open(IN_FILE, encoding='utf-8'))
        pools = d.get('pools') or {}
        for date in sorted(pools.keys())[-KEEP_DAYS:]:
            row = {'date': date}
            row.update(_stat_from_pool(pools[date]))
            row['source'] = 'ths'
            hist.append(row)

    # 当日（东财）覆盖/追加
    # 2026-12-01 口径修正：未收盘（15:05 前）不写当日 —— 盘中跑一次会把半天数据固化，
    # 之后所有「昨日家数」都错。收盘后再跑，或用 tdx_bridge 的 15:30 自动补录。
    if time.strftime('%H%M') < '1505':
        print('未收盘（%s），本次只写历史池，不写入当日实时数据' % time.strftime('%H:%M'))
        s = None
    else:
        s = None
    try:
        if s is None and time.strftime('%H%M') >= '1505':
            import tdx_bridge as T
            s = T.fetch_sentiment()
        today = {
            'date': s['date'],
            'limitUp': s['limitUp'],
            'maxBoards': s['maxBoards'],
            'multiBoards': s['multiBoards'],
            'brokenInPool': 0,
            'avgSealYi': 0, 'sealRatio': 0,
            'firstBoard': len([x for x in (s.get('zt') or []) if (x.get('lbc') or 0) == 1]),
            'highBoard': len([x for x in (s.get('zt') or []) if (x.get('lbc') or 0) >= 3]),
            'broken': s['broken'],
            'limitDown': s['limitDown'],
            'brokenRate': s['brokenRate'],
            'source': 'em',
        }
        # 领涨候选：最高板里首封最早的那只（教材：10日涨幅榜前10中前交易日涨停时间最早的为领涨）
        zt = s.get('zt') or []
        if zt:
            top = max((x.get('lbc') or 0) for x in zt)
            cands = [x for x in zt if (x.get('lbc') or 0) == top]
            cands.sort(key=lambda x: str(x.get('firstTime') or '99:99:99'))
            c = cands[0]
            today['leader'] = {'code': c.get('code'), 'name': c.get('name'),
                               'lbc': top, 'firstTime': c.get('firstTime'),
                               'sector': c.get('sector'), 'sealFund': c.get('sealFund'),
                               'amount': c.get('amount'), 'breakCount': c.get('breakCount') or 0}
            today['leaders'] = [{'code': x.get('code'), 'name': x.get('name'),
                                 'lbc': x.get('lbc'), 'firstTime': x.get('firstTime')}
                                for x in sorted(zt, key=lambda x: -(x.get('lbc') or 0))[:6]]
        hist = [h for h in hist if h['date'] != today['date']] + [today]
    except Exception as e:
        print('当日情绪获取失败：', e)

    hist.sort(key=lambda x: x['date'])

    # 冰点计数：涨停家数 < 50 视为冰点日（教材：杀到绝望不敢动手）
    ice = 0
    for h in hist:
        ice = ice + 1 if (h.get('limitUp') or 0) < 50 else 0
        h['iceStreak'] = ice

    out = {
        'generatedAt': time.strftime('%Y-%m-%d %H:%M:%S'),
        'source': 'ths+em',
        'history': hist,
        'iceStreak': ice,
    }
    json.dump(out, open(OUT_FILE, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    print('已写入', OUT_FILE, '共', len(hist), '个交易日，当前冰点连续', ice, '日')
    for h in hist[-8:]:
        print(h['date'], '涨停', h.get('limitUp'), '最高', h.get('maxBoards'),
              '连板', h.get('multiBoards'), '冰点', h.get('iceStreak'))
    return out


if __name__ == '__main__':
    build()
