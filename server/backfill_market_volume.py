# -*- coding: utf-8 -*-
"""backfill_market_volume.py —— 补「两市成交量」历史（真实成交量，不是估算成交额）

教材里的「量能」判断需要能比较「今天比昨天放量还是缩量」。两市**成交额**历史在各
免费源上都拿不到（东财 push2his / 网易 chddata 在本网络 502，腾讯指数日 K 501），
但**成交量**可以：新浪指数日 K 直接给每日成交量（股）。

口径：
  · 沪市用 上证指数 sh000001（全部沪市股票）
  · 深市用 深证综指 sz399106（全部深市股票；不用深证成指 399001，那只是 500 只成分股）
  · marketVolume = (沪 + 深) 成交量 / 1e8，单位「亿股」，四舍五入 2 位
  · 只写 marketVolume，不动 marketAmount（成交额仍只保留当日实时快照）

跑法：python server/backfill_market_volume.py [--days 250] [--dry-run]
"""
import argparse
import json
import os
import sys
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import tdx_bridge as B  # noqa: E402

SINA = ('http://money.finance.sina.com.cn/quotes_service/api/json_v2.php/'
        'CN_MarketData.getKLineData?symbol=%s&scale=240&ma=no&datalen=%d')
INDICES = (('sh000001', '沪'), ('sz399106', '深'))


def fetch_volume(symbol, days):
    req = urllib.request.Request(SINA % (symbol, days), headers={
        'User-Agent': 'Mozilla/5.0', 'Referer': 'https://finance.sina.com.cn/'})
    raw = urllib.request.urlopen(req, timeout=30).read().decode('utf-8', 'ignore')
    rows = json.loads(raw)
    out = {}
    for r in rows:
        d = str(r.get('day') or '').replace('-', '')
        v = r.get('volume')
        if d and v:
            out[d] = float(v)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--days', type=int, default=250)
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()

    vols = {}
    errs = []
    for sym, tag in INDICES:
        try:
            v = fetch_volume(sym, args.days)
            print('%s %s：%d 天（%s ~ %s）'
                  % (tag, sym, len(v), min(v) if v else '-', max(v) if v else '-'))
            for d, x in v.items():
                vols[d] = vols.get(d, 0.0) + x
        except Exception as e:
            errs.append('%s: %s' % (sym, e))
            print('取 %s 失败：%s' % (sym, e))

    data = json.load(open(B.SENTI_HIST, encoding='utf-8')) or {}
    hist = data.get('history') or []
    hit = 0
    for h in hist:
        mv = vols.get(h.get('date'))
        if mv:
            h['marketVolume'] = round(mv / 1e8, 2)
            hit += 1
    print('历史 %d 条，补到 %d 条两市成交量' % (len(hist), hit))
    if args.dry_run:
        print('[dry-run] 未写入')
        return
    data['history'] = hist
    tmp = B.SENTI_HIST + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    os.replace(tmp, B.SENTI_HIST)
    print('已写入 %s' % B.SENTI_HIST)
    rep = os.path.join(os.path.dirname(B.SENTI_HIST), '_vol.json')
    with open(rep, 'w', encoding='utf-8') as f:
        json.dump({'days': len(vols), 'errs': errs, 'hist': len(hist), 'filled': hit,
                   'sample': {h['date']: h.get('marketVolume') for h in hist[-5:]}},
                  f, ensure_ascii=False, indent=1)
    print('报表 %s' % rep)


if __name__ == '__main__':
    main()