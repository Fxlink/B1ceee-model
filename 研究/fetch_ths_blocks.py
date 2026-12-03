# -*- coding: utf-8 -*-
"""
抓取同花顺「涨停板块榜」（官方概念板块口径），供板块主线系统判读使用。

接口：https://data.10jqka.com.cn/dataapi/limit_up/block_top?page=1&date=YYYYMMDD
  返回当日涨停家数最多的 20 个概念板块（不支持翻页），每板块带涨停股名单、最高板、连板数。
输出：data/_bt_cache/ths_blocks/<YYYYMMDD>.json
   [{code,name,change,lu,ccb,high,days,codes:[...],lbcs:{code:continue_num}}]

用法：python 研究/fetch_ths_blocks.py [--days N]
"""
import os, sys, json, time, gzip, argparse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
THS_DIR = os.path.join(ROOT, 'data', '_bt_cache', 'ths')
OUT_DIR = os.path.join(ROOT, 'data', '_bt_cache', 'ths_blocks')
UA = ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
      '(KHTML, like Gecko) Chrome/120.0 Safari/537.36')


def fetch(date):
    url = ('https://data.10jqka.com.cn/dataapi/limit_up/block_top'
           '?page=1&limit=50&date=%s' % date)
    req = urllib.request.Request(url, headers={
        'User-Agent': UA, 'Referer': 'https://data.10jqka.com.cn/',
        'Accept-Encoding': 'gzip', 'Accept': '*/*'})
    r = urllib.request.urlopen(req, timeout=25)
    raw = r.read()
    if r.headers.get('Content-Encoding') == 'gzip':
        raw = gzip.decompress(raw)
    j = json.loads(raw.decode('utf-8', 'ignore'))
    if j.get('status_code') != 0:
        raise ValueError('status %s' % j.get('status_code'))
    out = []
    for b in j.get('data') or []:
        stocks = b.get('stock_list') or []
        out.append({
            'code': b.get('code'), 'name': b.get('name'),
            'change': b.get('change'), 'lu': b.get('limit_up_num') or 0,
            'ccb': b.get('continuous_plate_num') or 0,
            'high': b.get('high') or '', 'days': b.get('days') or 0,
            'codes': [str(x.get('code')) for x in stocks],
            'lbcs': {str(x.get('code')): (x.get('continue_num') or 1) for x in stocks},
        })
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--days', type=int, default=0)
    args = ap.parse_args()
    os.makedirs(OUT_DIR, exist_ok=True)

    dates = sorted(f[:-5] for f in os.listdir(THS_DIR) if f.endswith('.json'))
    if args.days:
        dates = dates[-args.days:]
    todo = [d for d in dates if not os.path.exists(os.path.join(OUT_DIR, d + '.json'))]
    print('日期 %d 个，待抓 %d' % (len(dates), len(todo)))
    ok = fail = 0
    for i, d in enumerate(todo, 1):
        try:
            rec = fetch(d)
            if not rec:
                raise ValueError('空数据')
            with open(os.path.join(OUT_DIR, d + '.json'), 'w', encoding='utf-8') as f:
                json.dump(rec, f, ensure_ascii=False)
            ok += 1
            if i % 20 == 0:
                print('  %d/%d  %s  板块 %d 个，首位=%s(%d)' % (
                    i, len(todo), d, len(rec), rec[0]['name'], rec[0]['lu']))
        except Exception as e:
            fail += 1
            print('  %s 失败：%s' % (d, e))
        time.sleep(0.45)
    print('完成：成功 %d，失败 %d' % (ok, fail))


if __name__ == '__main__':
    main()
