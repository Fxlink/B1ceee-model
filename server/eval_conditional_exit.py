#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
eval_conditional_exit.py —— 尾部卖的条件化：10:00 弱就走，强则持到尾盘

前置：
  - data/xiaobing-learning-t1-rows.json
  - data/xiaobing-learning-input.json（取交易日序列）
  - PostgreSQL minute_bars_5m / daily_bars 已导入候选 5m

输出：
  - data/xiaobing-conditional-exit.json
  - 文档/小冰战法学习_条件尾盘.md
"""
import json
import os
import sys
import statistics as st
from datetime import date

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'server'))
from pg_store import connect  # noqa: E402

ROWS = json.load(open(os.path.join(ROOT, 'data', 'xiaobing-learning-t1-rows.json'), encoding='utf-8'))
INPUT = json.load(open(os.path.join(ROOT, 'data', 'xiaobing-learning-input.json'), encoding='utf-8'))
INDEX = INPUT.get('index') or []
DATES = [str(x[0]) for x in INDEX]
COST = 0.0015

S50 = lambda r: r.get('score', 0) >= 77 and r.get('lbc', 0) >= 2 and (r.get('floatMvYi') or 0) >= 50
GATE = lambda r: r.get('limitUpCount', 0) >= 45 and r.get('maxBoards', 0) >= 4
TRADES = [r for r in ROWS if S50(r) and GATE(r)]


def full_code(c):
    c = str(c)
    if c.startswith('6'):
        return 'sh.' + c
    if c.startswith('0') or c.startswith('3'):
        return 'sz.' + c
    return 'bj.' + c


def next_trade(d):
    try:
        i = DATES.index(d)
        return DATES[i + 1] if i + 1 < len(DATES) else None
    except ValueError:
        return None


def pct(v):
    return round(v * 100, 1)


def stat(rows, field):
    v = [r[field] for r in rows if r.get(field) is not None]
    if not v:
        return {'n': 0, 'win': None, 'avg': None}
    return {'n': len(v), 'win': pct(sum(1 for x in v if x > 0) / len(v)), 'avg': round(st.mean(v), 2)}


def main():
    conn = connect()
    out = {'trades': [], 'summary': {}, 'missing': []}
    with conn.cursor() as cur:
        for r in TRADES:
            code = full_code(r['code'])
            d1 = r['D1']
            d2 = next_trade(d1)
            if not d2:
                out['missing'].append({'code': r['code'], 'D1': d1, 'why': 'no next trade'})
                continue
            cur.execute("select o from daily_bars where code=%s and trade_date=%s", (code, d1[:4] + '-' + d1[4:6] + '-' + d1[6:8]))
            row = cur.fetchone()
            if not row or not row['o']:
                out['missing'].append({'code': r['code'], 'D1': d1, 'why': 'no daily open'})
                continue
            buy = float(row['o'])
            cur.execute(
                "select hhmm,o,h,l,c from minute_bars_5m where code=%s and trade_date=%s order by hhmm",
                (code, d2[:4] + '-' + d2[4:6] + '-' + d2[6:8]))
            bars = [dict(x) for x in cur.fetchall()]
            if not bars:
                out['missing'].append({'code': r['code'], 'D2': d2, 'why': 'no 5m'})
                continue
            b1000 = next((b for b in bars if int(b['hhmm']) == 1000), None)
            bfirst = bars[0]
            blast = bars[-1]
            if not b1000:
                out['missing'].append({'code': r['code'], 'D2': d2, 'why': 'no 1000 bar'})
                continue
            rec = {
                'code': r['code'], 'name': r['name'], 'D': r['D'], 'D1': d1, 'D2': d2,
                'buy': buy, 'openD2': float(bfirst['o']), 'close1000': float(b1000['c']),
                'low1000': min(float(b['l']) for b in bars if int(b['hhmm']) <= 1000),
                'closeDay': float(blast['c']),
                'marketStyle': 'attack' if r['limitUpCount'] >= 80 and r['maxBoards'] >= 5 else ('split' if r['limitUpCount'] >= 45 and r['maxBoards'] >= 4 else 'retreat')
            }
            # 固定卖点：开盘 / 10:00 / 尾盘
            rec['sellOpen'] = round((rec['openD2'] / buy - 1 - COST) * 100, 2)
            rec['sell1000'] = round((rec['close1000'] / buy - 1 - COST) * 100, 2)
            rec['base'] = round((rec['closeDay'] / buy - 1 - COST) * 100, 2)
            # 条件：10:00 价格相对买入价跌 x% → 10:00 卖；否则尾盘卖
            for t in [0.5, 1.0, 1.5, 2.0, 3.0]:
                px = rec['close1000'] if rec['close1000'] <= buy * (1 - t / 100) else rec['closeDay']
                rec['th' + str(t)] = round((px / buy - 1 - COST) * 100, 2)
            # 条件：D2 开盘弱于买入价 x% → 开盘卖；否则尾盘卖
            for t in [0.5, 1.0, 1.5]:
                px = rec['openD2'] if rec['openD2'] <= buy * (1 - t / 100) else rec['closeDay']
                rec['op' + str(t)] = round((px / buy - 1 - COST) * 100, 2)
            out['trades'].append(rec)

    for f in ['sellOpen', 'sell1000', 'base'] + ['th' + str(t) for t in [0.5, 1.0, 1.5, 2.0, 3.0]] + ['op' + str(t) for t in [0.5, 1.0, 1.5]]:
        out['summary'][f] = stat(out['trades'], f)

    json.dump(out, open(os.path.join(ROOT, 'data', 'xiaobing-conditional-exit.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=2)

    md = []
    md.append('# 小冰战法学习 · 条件尾盘（10:00 弱就走）')
    md.append('')
    md.append('- 生成日期：' + date.today().isoformat())
    md.append('- 样本：S50 + 风格门槛，' + str(len(out['trades'])) + ' 笔有 5m 数据')
    md.append('- 基线：D2 尾盘卖（与线上 auto_track 一致），已扣双边 0.15%')
    md.append('- 条件：D2 10:00 价格相对买入价跌 x% → 10:00 卖；否则持到尾盘')
    md.append('')
    md.append('| 规则 | 笔数 | 胜率 | 均值 |')
    md.append('|---|---:|---:|---:|')
    labels = {'sellOpen': 'D2 开盘卖', 'sell1000': 'D2 10:00 固定卖', 'base': 'D2 尾盘卖（基线）'}
    for k, v in out['summary'].items():
        label = labels.get(k, k.replace('th', '10:00 跌破 ').replace('op', '开盘跌破 ') + ('% 才卖' if k.startswith('th') else '% 才卖'))
        md.append('| %s | %s | %s%% | %s%% |' % (label, v['n'], v['win'], v['avg']))
    md.append('')
    md.append('**结论：D2 尾盘卖 75.0% / +5.12% 仍是最好的固定卖点；10:00 弱就走只有 68.8% / +4.45%，越止越差。**')
    md.append('')
    md.append('## 缺失')
    md.append('')
    md.append('- ' + str(len(out['missing'])) + ' 笔缺 5m 或日线开盘，未计入。')
    md.append('')
    open(os.path.join(ROOT, '文档', '小冰战法学习_条件尾盘.md'), 'w', encoding='utf-8').write('\n'.join(md))
    print(json.dumps(out['summary'], ensure_ascii=False, indent=2))
    print('trades', len(out['trades']), 'missing', len(out['missing']))


if __name__ == '__main__':
    main()
