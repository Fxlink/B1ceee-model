# -*- coding: utf-8 -*-
"""backfill_market_amount.py —— 历史「两市成交额」+「上证涨跌幅」回填（同花顺指数日K）

线上口径（server/tdx_bridge.py · fetch_sentiment）：
    marketAmount = 上证指数(000001)成交额 + 深证成指(399001)成交额   （单位：元，round 2）
历史一直缺（东财 push2his / 网易 chddata 在服务器 502，腾讯指数日K 无成交额，新浪只有量）。

数据源：同花顺指数日K
    http://d.10jqka.com.cn/v6/line/zs_1A0001/01/{year}.js   上证指数
    http://d.10jqka.com.cn/v6/line/zs_399001/01/{year}.js   深证成指
  每行：日期,开,高,低,收,成交量,成交额(元),...
  校验：2026-12-15 上证 649,506,500,000 + 深成指 702,039,320,000 = 1,351,545,820,000
        与线上实时快照 marketAmount=1351545820000.0 完全一致。
  indexPct = 上证指数涨跌幅%（用相邻两日收盘自算，round 2），与腾讯实时 changePct 一致。

用法：
  # 本机抓（能连同花顺）：生成 patch
  python server/backfill_market_amount.py --fetch --years 2025,2026 --out data/_amount_patch.json
  # 服务器上把 patch 打进 data/sentiment-history.json
  python server/backfill_market_amount.py --apply data/_amount_patch.json
"""
import argparse
import json
import os
import sys
import time
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import tdx_bridge as B  # noqa: E402

THS = 'http://d.10jqka.com.cn/v6/line/%s/01/%d.js'
SH_SYM, SZ_SYM = 'zs_1A0001', 'zs_399001'
UA = ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
      '(KHTML, like Gecko) Chrome/120.0 Safari/537.36')


def fetch_year(sym, year):
    """同花顺指数年度日K → {date: (close, amount元)}"""
    req = urllib.request.Request(THS % (sym, year), headers={
        'User-Agent': UA, 'Referer': 'http://stockpage.10jqka.com.cn/'})
    txt = urllib.request.urlopen(req, timeout=25).read().decode('utf-8', 'ignore')
    i, j = txt.find('('), txt.rfind(')')
    if i < 0 or j <= i:
        raise ValueError('bad js payload %s %s' % (sym, year))
    obj = json.loads(txt[i + 1:j])
    out = {}
    for line in (obj.get('data') or '').split(';'):
        p = line.split(',')
        if len(p) < 7:
            continue
        try:
            out[p[0]] = (float(p[4]), float(p[6]))
        except ValueError:
            continue
    return out


def build_patch(years):
    sh, sz = {}, {}
    for y in years:
        sh.update(fetch_year(SH_SYM, y))
        time.sleep(0.25)
        sz.update(fetch_year(SZ_SYM, y))
        time.sleep(0.25)
    dates = sorted(set(sh) & set(sz))
    if not dates:
        raise RuntimeError('同花顺未返回数据')
    amount = {}
    index_pct = {}
    for i, d in enumerate(dates):
        amount[d] = round(sh[d][1] + sz[d][1], 2)
        if i > 0:
            pc = sh[dates[i - 1]][0]
            if pc:
                index_pct[d] = round((sh[d][0] / pc - 1) * 100, 2)
    return {
        'source': 'ths:zs_1A0001+zs_399001 日K成交额',
        'generatedAt': time.strftime('%Y-%m-%d %H:%M:%S'),
        'years': list(years),
        'days': len(dates),
        'range': [dates[0], dates[-1]],
        'amount': amount,
        'indexPct': index_pct,
    }


def apply_patch(patch, dry_run=False):
    data = json.load(open(B.SENTI_HIST, encoding='utf-8')) or {}
    hist = data.get('history') or []
    amounts = patch.get('amount') or {}
    pcts = patch.get('indexPct') or {}
    fill_amt = 0
    have_amt = 0
    miss_amt = []
    fill_pct = 0
    for h in hist:
        d = h.get('date')
        a = amounts.get(d)
        if a:
            if h.get('marketAmount') is None:
                h['marketAmount'] = a
                fill_amt += 1
            else:
                have_amt += 1
        else:
            miss_amt.append(d)
        p = pcts.get(d)
        if p is not None:
            h['indexPct'] = p
            fill_pct += 1
    print('历史 %d 条：成交额 新填 %d / 已有 %d / 无源 %d；indexPct 写入 %d'
          % (len(hist), fill_amt, have_amt, len(miss_amt), fill_pct))
    if miss_amt:
        print('  无成交额源的日期：%s' % ','.join(miss_amt[:20]))
    if dry_run:
        print('[dry-run] 未写入')
        return
    if not os.path.exists(B.SENTI_HIST + '.bak-amt'):
        import shutil
        shutil.copyfile(B.SENTI_HIST, B.SENTI_HIST + '.bak-amt')
    data['history'] = hist
    tmp = B.SENTI_HIST + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    os.replace(tmp, B.SENTI_HIST)
    print('已写入 %s' % B.SENTI_HIST)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--fetch', action='store_true', help='从同花顺抓指数日K生成 patch')
    ap.add_argument('--years', default='', help='抓取年份，逗号分隔（默认由历史区间自动推）')
    ap.add_argument('--out', default='', help='patch 输出路径')
    ap.add_argument('--apply', default='', help='把 patch 写进 sentiment-history.json')
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()

    if args.fetch:
        if args.years:
            years = [int(x) for x in args.years.split(',') if x.strip()]
        else:
            years = [2025, 2026]
        patch = build_patch(years)
        print('同花顺指数日K：%s ~ %s 共 %d 天；样例 %s'
              % (patch['range'][0], patch['range'][1], patch['days'],
                 json.dumps({k: patch['amount'][k] for k in list(patch['amount'])[-2:]},
                            ensure_ascii=False)))
        if args.out:
            with open(args.out, 'w', encoding='utf-8') as f:
                json.dump(patch, f, ensure_ascii=False)
            print('patch → %s（%d 字节）' % (args.out, os.path.getsize(args.out)))
        if args.dry_run and not args.out:
            print('[dry-run] 未落盘')

    if args.apply:
        patch = json.load(open(args.apply, encoding='utf-8'))
        apply_patch(patch, dry_run=args.dry_run)


if __name__ == '__main__':
    main()