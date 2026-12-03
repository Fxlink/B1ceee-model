# -*- coding: utf-8 -*-
"""
板块主线系统判读（同花顺官方概念板块口径）。

数据：
  data/_bt_cache/ths/<YYYYMMDD>.json          涨停池（全市场，含连板/首封时间）
  data/_bt_cache/ths_blocks/<YYYYMMDD>.json   当日涨停板块榜（官方概念板块，含涨停股名单与连板数）

判读：
  前20 = 当日涨停池按「连板高者优先，同板数首封早者优先」取前 20（涨停强度榜）
  板块 = 同花顺官方概念板块（当日涨停家数前 20 的板块榜）
  主线确认 = 前20 内该板块 ≥5 只  且  该板块全池成员里 高(≥3板)/中(2板)/低(首板) 三层齐全
  梯队不全 = 前20 内够 5 只但梯队断档；无主线 = 没有板块在前20 占到 5 只

输出：data/kb-sector-official.json
     文档/板块主线_官方板块_核对表.md
用法：python 研究/kb_sector_official.py
"""
import os, sys, json, time, argparse
from collections import Counter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
POOL_DIR = os.path.join(ROOT, 'data', '_bt_cache', 'ths')
BLK_DIR = os.path.join(ROOT, 'data', '_bt_cache', 'ths_blocks')
OUT_JSON = os.path.join(ROOT, 'data', 'kb-sector-official.json')
OUT_MD = os.path.join(ROOT, '文档', '板块主线_官方板块_核对表.md')


def load(path):
    with open(path, encoding='utf-8') as f:
        return json.load(f)


def ladder(lbcs):
    tiers = set()
    for n in lbcs:
        tiers.add('低' if n == 1 else ('中' if n == 2 else '高'))
    return {'max': max(lbcs) if lbcs else 0,
            'tiers': sorted(tiers),
            'label': ''.join(x for x in ('高', '中', '低') if x in tiers),
            'full': {'低', '中', '高'} <= tiers}


def analyze(date):
    pool = load(os.path.join(POOL_DIR, date + '.json'))
    blocks = load(os.path.join(BLK_DIR, date + '.json'))

    # 前20：涨停强度榜
    top20 = sorted(pool, key=lambda x: (-(x.get('lbc') or 1), x.get('firstTime') or '99:99:99'))[:20]
    top_codes = [x['code'] for x in top20]
    top_map = {x['code']: x for x in top20}
    name_map = {x['code']: x.get('name') for x in pool}

    cands = []
    for b in blocks:
        codes = [c for c in b['codes'] if c in top_map]
        if len(codes) < 5:
            continue
        lad = ladder([b['lbcs'].get(c, 1) for c in b['codes']])
        cands.append({
            'name': b['name'], 'code': b['code'], 'boardLu': b['lu'],
            'boardChg': b['change'], 'boardCcb': b['ccb'], 'boardHigh': b['high'],
            'topN': len(codes),
            'ladder': lad, 'maxBoard': lad['max'],
            'members': [{'code': c, 'name': top_map[c].get('name'), 'lbc': top_map[c].get('lbc') or 1,
                         'firstTime': top_map[c].get('firstTime')} for c in codes],
        })

    cands.sort(key=lambda c: (-c['topN'], -c['boardLu'], -(c['boardChg'] or 0)))
    main = next((c for c in cands if c['ladder']['full']), None)
    return {
        'D': date, 'zt': len(pool), 'top20': top_codes, 'cands': cands[:8],
        'mainline': main['name'] if main else None,
        'mainline_detail': main,
        'weak': cands[0] if (cands and not main) else None,
        'status': 'mainline_ok' if main else ('mainline_weak' if cands else 'no_mainline'),
    }


def _acc(v, s):
    v['n'] += 1; v['sum'] += s['ret']; v['sq'] += s['ret'] ** 2
    v['win'] += 1 if s['ret'] > 0 else 0
    return v


def _fmt(v):
    n = v['n']; avg = v['sum'] / n
    sd = max(v['sq'] / n - avg * avg, 0) ** 0.5
    return {'n': n, 'avg': round(avg, 3), 'win': round(100.0 * v['win'] / n, 1),
            't': round(avg / (sd / n ** 0.5), 2) if sd else 0}


def stats(by_date, samples):
    covered = [s for s in samples if s['D'] in by_date and s.get('ret') is not None]
    out = {'covered': len(covered), 'dates': len(by_date)}
    groups = {k: {'n': 0, 'sum': 0.0, 'sq': 0.0, 'win': 0} for k in ('ok', 'weak', 'no')}
    for s in covered:
        if not s.get('buyable'):
            continue
        st = by_date[s['D']]['status']
        _acc(groups['ok' if st == 'mainline_ok' else ('weak' if st == 'mainline_weak' else 'no')], s)
    for k, v in groups.items():
        if v['n']:
            out['buyable_' + k] = _fmt(v)
    return out


def write_md(by_date, dates, st):
    ok_days = [d for d in dates if by_date[d]['status'] == 'mainline_ok']
    L = ['# 板块主线 · 同花顺官方概念板块判读核对表', '',
         '生成：%s' % time.strftime('%Y-%m-%d %H:%M'), '',
         '数据：同花顺涨停板块榜（官方概念板块，当日涨停家数前 20）+ 涨停池。',
         '判读：前20 = 涨停强度榜（连板优先、首封早者优先）；'
         '主线确认 = 前20 内该板块 ≥5 只 且 全池成员 高/中/低 三层齐全。',
         '时点：D 日收盘后判读，D1 开盘买，不含未来函数。', '']
    L += ['## 一、可买池结果', '']
    for k, label in (('buyable_ok', '主线确认日'), ('buyable_weak', '梯队不全日'), ('buyable_no', '无主线日')):
        v = st.get(k)
        if v:
            L.append('- %s：n=%d，均值 %+.2f%%，胜率 %.1f%%，t=%+.2f' % (label, v['n'], v['avg'], v['win'], v['t']))
    L += ['', '## 二、最近 15 个交易日', '']
    for d in dates[-15:]:
        info = by_date[d]
        tag = {'mainline_ok': '✅ 主线确认', 'mainline_weak': '⚠️ 梯队不全', 'no_mainline': '— 无主线'}[info['status']]
        L.append('### %s　涨停 %d 只　%s' % (d, info['zt'], tag))
        for c in info['cands'][:3]:
            mem = '、'.join('%s(%d板)' % (m['name'], m['lbc']) for m in c['members'])
            L.append('- **%s**：前20 占 %d 只，板块涨停 %d 只，板块涨幅 %+.2f%%，最高 %s，梯队 %s' % (
                c['name'], c['topN'], c['boardLu'], c['boardChg'] or 0, c['boardHigh'], c['ladder']['label']))
            L.append('  - 前20成员：%s' % mem)
        if not info['cands']:
            L.append('- 无板块在前20 中占到 5 只')
        L.append('')
    L += ['## 三、全期主线确认日（%d / %d 天）' % (len(ok_days), len(dates)), '',
          '| 日期 | 主线板块 | 前20占比 | 板块涨停 | 板块涨幅 | 最高板 |', '|---|---|---|---|---|---|']
    for d in ok_days:
        m = by_date[d]['mainline_detail']
        L.append('| %s | %s | %d | %d | %+.2f%% | %s |' % (
            d, m['name'], m['topN'], m['boardLu'], m['boardChg'] or 0, m['boardHigh']))
    L.append('')
    with open(OUT_MD, 'w', encoding='utf-8') as f:
        f.write('\n'.join(L))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--no-md', action='store_true')
    args = ap.parse_args()
    dates = sorted(f[:-5] for f in os.listdir(POOL_DIR) if f.endswith('.json'))
    dates = [d for d in dates if os.path.exists(os.path.join(BLK_DIR, d + '.json'))]
    by_date = {d: analyze(d) for d in dates}
    samples = load(os.path.join(ROOT, 'data', 'kb-samples.json'))
    if isinstance(samples, dict):
        samples = samples.get('rows') or []
    st = stats(by_date, samples)
    with open(OUT_JSON, 'w', encoding='utf-8') as f:
        json.dump({'generatedAt': time.strftime('%Y-%m-%d %H:%M:%S'),
                   'source': 'ths:block_top(官方概念板块) + ths:limit_up_pool',
                   'rule': {'top': 20, 'minInTop': 5, 'ladder': '高≥3板/中2板/低首板'},
                   'dates': by_date, 'stats': st}, f, ensure_ascii=False)
    c = Counter(v['status'] for v in by_date.values())
    print('日期 %d 个：%s' % (len(by_date), dict(c)))
    for k, v in st.items():
        if isinstance(v, dict):
            print('%s: n=%d 均值 %+.2f%% 胜率 %.1f%% t=%+.2f' % (k, v['n'], v['avg'], v['win'], v['t']))
        else:
            print(k, v)
    for d in dates[-8:]:
        i = by_date[d]
        print('  %s 涨停%3d %-14s 主线=%s' % (d, i['zt'], i['status'], i['mainline'] or '-'))
    if not args.no_md:
        write_md(by_date, dates, st)
        print('已写 %s' % OUT_MD)


if __name__ == '__main__':
    main()
