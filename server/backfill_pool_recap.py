# -*- coding: utf-8 -*-
"""按日期重建「池归档 + 复盘」：把 EOD 归档的池补成复盘可消费的 pool_archive，
顺手用日K兜底字段、回填该日情绪记录的形态字段，再重建当日复盘。

用途：
  1) 历史某天复盘 watch 为空（pool_archive 缺失）时补数；
  2) EOD 归档当天抓取失真（整池 amount/firstTime 为空）时重建；
  3) 复盘口径调整后按天重算。

用法：
  python server/backfill_pool_recap.py --date 20261223
  python server/backfill_pool_recap.py --date 20261222 --no-recap   # 只补池不动复盘，也不重建复盘

约定：不动真实行情史，只补「池」与「形态摘要」这两类派生数据；已存在的形态字段不覆盖。
"""
import os
import sys
import json
import time
import shutil
import argparse
import subprocess

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'server'))
os.chdir(ROOT)

import tdx_bridge as tb  # noqa: E402

KLINE_DIR = os.path.join(ROOT, 'data', '_bt_cache', 'kline_raw')


def F(v):
    try:
        if v is None or v == '' or v == '-':
            return 0.0
        return float(v)
    except Exception:
        return 0.0


def kline_map(code):
    p = os.path.join(KLINE_DIR, code + '.json')
    if not os.path.exists(p):
        return None
    try:
        ks = json.load(open(p, encoding='utf-8'))
    except Exception:
        return None
    m = {}
    for k in ks if isinstance(ks, list) else []:
        d = str(k.get('date') or '')
        if d:
            m[d.replace('-', '')] = k
    return m


def limit_pct(code, name):
    if name and 'ST' in name.upper():
        return 5.0
    if code[:2] in ('30', '68'):
        return 20.0
    if code[:2] in ('43', '83', '87', '92', '88', '82'):
        return 30.0
    return 10.0


def enrich(row, date):
    """用日K补 amount/turnover/changePct。sealFund/firstTime 无历史源，缺失就留空。"""
    m = kline_map(row['code'])
    row['derived'] = []
    row['klineMiss'] = False
    if str(row.get('firstTime') or '') in ('', '00:00:00', 'None'):
        row['firstTime'] = ''
    if not m or date not in m:
        row['klineMiss'] = True
        if row['changePct'] <= -50 or abs(row['changePct']) < 0.01:
            row['changePct'] = limit_pct(row['code'], row['name'])
            row['derived'].append('changePct=涨停幅度估')
        return row
    days = sorted(m.keys())
    cur = m[date]
    prev = None
    for d in days:
        if d < date:
            prev = m[d]
    close = F(cur.get('close'))
    vol = F(cur.get('volume'))
    pclose = F(prev.get('close')) if prev else 0
    if row['changePct'] <= -50 or abs(row['changePct']) < 0.01:
        if pclose and close:
            row['changePct'] = round((close / pclose - 1) * 100, 2)
            row['derived'].append('changePct=日K')
        else:
            row['changePct'] = limit_pct(row['code'], row['name'])
            row['derived'].append('changePct=涨停幅度估')
    if not row['price'] and close:
        row['price'] = close
        row['derived'].append('price=日K')
    if not row['amount'] and vol and close:
        row['amount'] = round(vol * close, 2)
        row['derived'].append('amount=量×收 估算')
    if not row['turnover'] and vol and row['floatMv'] and close:
        shares = row['floatMv'] / close
        if shares > 0:
            row['turnover'] = round(vol / shares * 100, 2)
            row['derived'].append('turnover=量/流通股 估算')
    return row


def norm(x):
    return {
        'code': str(x.get('code') or '').zfill(6),
        'name': x.get('name') or '',
        'price': F(x.get('price')),
        'changePct': F(x.get('changePct')),
        'amount': F(x.get('amount')),
        'turnover': F(x.get('turnover')),
        'floatMv': F(x.get('floatMv')),
        'sealFund': F(x.get('sealFund')),
        'firstTime': x.get('firstTime') or '',
        'lastTime': x.get('lastTime') or '',
        'breakCount': int(F(x.get('breakCount'))),
        'lbc': int(F(x.get('lbc')) or 1),
        'sector': x.get('sector') or '',
        'concepts': x.get('concepts') or [],
    }


def items_of(res):
    if isinstance(res, list):
        return res
    if isinstance(res, dict):
        for k in ('items', 'data', 'list', 'rows'):
            if isinstance(res.get(k), list):
                return res[k]
    return []


def build(kind, fn, date):
    try:
        rows = [norm(x) for x in items_of(fn(date)) if (x.get('code') or '')]
        miss = 0
        for r in rows:
            enrich(r, date)
            if r.get('klineMiss'):
                miss += 1
        print('%s %d 只（日K缺 %d）' % (kind, len(rows), miss))
        return rows
    except Exception as e:
        print('%s 抓取失败：%r' % (kind, e))
        return []


def ratio(rows, key):
    if not rows:
        return 1.0
    return round(sum(1 for r in rows if not r.get(key)) * 1.0 / len(rows), 3)


def next_day(date):
    import datetime
    d = datetime.datetime.strptime(date, '%Y%m%d').date() + datetime.timedelta(days=1)
    while d.weekday() >= 5:
        d += datetime.timedelta(days=1)
    return d.strftime('%Y%m%d')


def load_senti():
    p = os.path.join(ROOT, 'data', 'sentiment-history.json')
    doc = json.load(open(p, encoding='utf-8'))
    hist = doc.get('history') if isinstance(doc, dict) else doc
    return p, doc, hist or []


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--date', required=True)
    ap.add_argument('--no-recap', action='store_true')
    args = ap.parse_args()
    date = args.date

    zt = build('zt', tb.fetch_zt_pool, date)
    zb = build('zb', tb.fetch_zb_pool, date)
    dt = build('dt', tb.fetch_dt_pool, date)
    if not zt:
        print('涨停池为空，放弃（不覆盖已有归档）')
        return 1

    # 该日情绪摘要（取历史文件，绝不用实时值）
    senti = {}
    hp, doc, hist = load_senti()
    rec = None
    for r in hist:
        if isinstance(r, dict) and str(r.get('date')) == date:
            rec = r
            break
    if rec:
        senti = {k: rec.get(k) for k in ('date', 'limitUp', 'broken', 'limitDown', 'brokenRate',
                                         'maxBoards', 'multiBoards', 'oneWord', 'marketAmount',
                                         'indexPct', 'advCount', 'decCount', 'flatCount') if rec.get(k) is not None}

    warn = []
    if ratio(zt, 'sealFund') >= 0.5:
        warn.append('封单额缺失 ≥50%%（历史涨停池不返回封单），封板强度未评估')
    if ratio(zt, 'firstTime') >= 0.5:
        warn.append('首封时间缺失 ≥50%%（历史涨停池不返回首封），封板节奏未评估')
    if ratio(zt, 'turnover') >= 0.5:
        warn.append('换手率缺失 ≥50%%，筹码交换程度未评估')
    warn.append('涨幅榜无历史接口，狙击池留空')

    arch = {
        'date': date, 'time': time.strftime('%Y-%m-%d %H:%M:%S'),
        'source': 'backfill', 'zt': zt, 'zb': zb, 'dt': dt,
        'gainers': [], 'gainersAvailable': False,
        'warnings': warn, 'stale': False, 'sentiment': senti,
    }
    adir = os.path.join(ROOT, 'data', 'live', 'pool_archive')
    os.makedirs(adir, exist_ok=True)
    fp = os.path.join(adir, date + '.json')
    if os.path.exists(fp):
        shutil.copyfile(fp, fp + '.bak')
    with open(fp + '.tmp', 'w', encoding='utf-8') as f:
        json.dump(arch, f, ensure_ascii=False)
    os.replace(fp + '.tmp', fp)
    print('pool_archive 写入 %s（%d 字节）' % (fp, os.path.getsize(fp)))

    pdir = os.path.join(ROOT, 'data', '_bt_cache', 'pools')
    pf = os.path.join(pdir, date + '.json')
    if os.path.isdir(pdir):
        if os.path.exists(pf):
            shutil.copyfile(pf, pf + '.bak')
        with open(pf, 'w', encoding='utf-8') as f:
            json.dump(zt, f, ensure_ascii=False)
        print('pools 同步 %s' % pf)

    # 形态字段回填（只补空，不覆盖已有）
    if rec is not None:
        lbcs = [int(F(r.get('lbc'))) for r in zt]
        high = max(lbcs) if lbcs else 0
        highs = sorted([r for r in zt if int(F(r.get('lbc'))) == high],
                       key=lambda r: -F(r.get('amount')))
        sum_seal = sum(F(r.get('sealFund')) for r in zt)
        sum_amt = sum(F(r.get('amount')) for r in zt)
        sec = {}
        for r in zt:
            s = (r.get('sector') or '').strip()
            if s:
                sec[s] = sec.get(s, 0) + 1
        fills = {
            'firstBoard': sum(1 for v in lbcs if v == 1),
            'highBoard': high,
            'sealRatio': round(sum_seal / sum_amt, 3) if sum_amt else None,
            'sectorTop': [{'name': k, 'count': v} for k, v in
                          sorted(sec.items(), key=lambda kv: -kv[1])[:5]],
        }
        if highs:
            h = highs[0]
            fills['leader'] = {'code': h['code'], 'name': h.get('name'), 'lbc': high,
                               'sector': h.get('sector'), 'changePct': h.get('changePct')}
        # 领涨存活：只有「次日已经是历史」时才判——对今天跑时，明日的涨停池接口
        # 会回落到当天数据，直接判会把今天自己的盘面当成次日，得到假阳性。
        try:
            nd = next_day(date)
            nz = items_of(tb.fetch_zt_pool(nd)) if nd <= time.strftime('%Y%m%d') else []
            if nz and fills.get('leader'):
                codes = {str(x.get('code')) for x in nz}
                fills['leaderAlive'] = fills['leader']['code'] in codes
                for x in nz:
                    if str(x.get('code')) == fills['leader']['code']:
                        fills['leaderPct'] = x.get('changePct')
        except Exception:
            pass
        changed = []
        for k, v in fills.items():
            if v is None:
                continue
            if rec.get(k) in (None, '', [], {}):
                rec[k] = v
                changed.append(k)
        if changed:
            shutil.copyfile(hp, hp + '.bak')
            with open(hp + '.tmp', 'w', encoding='utf-8') as f:
                json.dump(doc, f, ensure_ascii=False)
            os.replace(hp + '.tmp', hp)
            print('情绪记录补形态字段：%s' % ', '.join(changed))
        else:
            print('情绪记录形态字段已齐全，未改动')

    if args.no_recap:
        print('跳过复盘重建')
        return 0

    node = os.environ.get('WORKBENCH_NODE') or ''
    if not node or not os.path.exists(node):
        for cand in (r'C:\Program Files\nodejs\node.exe',
                     os.path.join(ROOT, 'node.exe'), 'node'):
            if cand == 'node' or os.path.exists(cand):
                node = cand
                break
    r = subprocess.run([node, os.path.join(ROOT, 'server', 'build_daily_recap.js'), '--date', date],
                       cwd=ROOT, capture_output=True, text=True,
                       encoding='utf-8', errors='replace', timeout=300)
    print('复盘 rc=%s %s' % (r.returncode, (r.stdout or '').strip()[-300:]))
    if r.returncode:
        print((r.stderr or '')[-600:])
    return 0


if __name__ == '__main__':
    sys.exit(main())
