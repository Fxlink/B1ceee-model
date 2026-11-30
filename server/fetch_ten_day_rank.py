#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""十日追龙：用新浪公开日 K 计算 A 股主板 10 交易日涨幅榜。

口径（用户 2026-11-26 定）：
- 只做主板 10cm：600/601/603/605/000/001/002/003；剔除创业板/科创板/北交所/ST。
- 10 日涨幅 = 今日收盘 / 10 个交易日前的收盘 - 1（前复权口径由数据源提供）。
- 只在真实日 K 齐备（>=11 根、最后一根为最新交易日）时计入排名。
产物：data/live/ten_day_rank.json（含榜单与每只票的量价特征，供页面与报告共用）。
"""
import json
import os
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'data', 'live', 'ten_day_rank.json')
HEADERS = {'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
           'Referer': 'https://finance.sina.com.cn/'}
MAIN = ('600', '601', '603', '605', '000', '001', '002', '003')


def get_json(url, retries=3, timeout=12):
    last = None
    for i in range(retries):
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            raw = urllib.request.urlopen(req, timeout=timeout).read().decode('utf-8', errors='ignore')
            if not raw.strip():
                raise ValueError('empty response')
            return json.loads(raw)
        except Exception as e:
            last = e
            time.sleep(0.25 * (i + 1))
    raise last


def fetch_all_stocks():
    out = []
    for page in range(1, 80):
        url = ('https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/'
               'Market_Center.getHQNodeData?page=%d&num=100&sort=symbol&asc=1&node=hs_a' % page)
        rows = get_json(url)
        if not rows:
            break
        out.extend(rows)
        if len(rows) < 100:
            break
    return out


def kline(symbol):
    url = ('https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/'
           'CN_MarketData.getKLineData?symbol=%s&scale=240&ma=no&datalen=11' % symbol)
    return get_json(url)


def analyze(row):
    code, name, symbol = row['code'], row['name'], row['symbol']
    ks = kline(symbol)
    if not isinstance(ks, list) or len(ks) < 11:
        return None
    try:
        closes = [float(x['close']) for x in ks]
        vols = [float(x['volume']) for x in ks]
        dates = [x['day'] for x in ks]
        last = dates[-1]
        ret10 = (closes[-1] / closes[0] - 1) * 100
        hi = max(closes)
        lo = min(closes)
        daily = [(closes[i] / closes[i - 1] - 1) * 100 for i in range(1, len(closes))]
        limitups = sum(1 for x in daily if x >= 9.8)
        vol3 = sum(vols[-3:]) / 3
        vol8 = sum(vols[:-3]) / (len(vols) - 3) if len(vols) > 3 else vol3
        return {
            'code': code, 'name': name, 'symbol': symbol, 'date': last,
            'price': closes[-1], 'ret10': round(ret10, 2),
            'high10': hi, 'low10': lo,
            'fromHigh': round((closes[-1] / hi - 1) * 100, 2),
            'limitups': limitups,
            'maxDay': round(max(daily), 2), 'minDay': round(min(daily), 2),
            'upDays': sum(1 for x in daily if x > 0),
            'volRatio3to8': round(vol3 / vol8, 2) if vol8 else None,
            'turnover': row.get('turnoverratio'),
            'amountWan': row.get('amount'),
            'mktcapWan': row.get('mktcap'),
            'changePct': row.get('changepercent'),
            'closes': [round(x, 2) for x in closes],
            'dates': dates,
        }
    except Exception:
        return None


def main():
    stocks = fetch_all_stocks()
    pool = [s for s in stocks
            if s.get('code', '').startswith(MAIN)
            and 'ST' not in s.get('name', '').upper()
            and s.get('trade') not in (None, '0.000')]
    print('主板候选 %d 只（全市场 %d 只）' % (len(pool), len(stocks)))
    results = []
    with ThreadPoolExecutor(max_workers=16) as ex:
        futs = {ex.submit(analyze, s): s for s in pool}
        done = 0
        for fut in as_completed(futs):
            done += 1
            if done % 500 == 0:
                print('已取 %d/%d' % (done, len(pool)))
            try:
                r = fut.result()
                if r:
                    results.append(r)
            except Exception:
                pass
    # 只保留最新交易日数据（避免停牌票拿旧 K 冒充）
    latest = max(r['date'] for r in results)
    results = [r for r in results if r['date'] == latest]
    results.sort(key=lambda x: x['ret10'], reverse=True)
    out = {
        'name': '十日追龙',
        'source': '新浪公开日K（CN_MarketData.getKLineData, scale=240, datalen=11）',
        'rule': 'A股主板10cm（600/601/603/605/000/001/002/003），剔除创业板/科创板/北交所/ST；10交易日涨幅=今收/10个交易日前收盘-1',
        'tradeDate': latest,
        'generatedAt': time.strftime('%Y-%m-%d %H:%M:%S'),
        'universe': len(pool),
        'ranked': len(results),
        'top30': results[:30],
    }
    with open(OUT, 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, indent=2)
    print('交易日 %s，有效样本 %d，榜单已写入 %s' % (latest, len(results), OUT))
    for i, r in enumerate(out['top30'][:10], 1):
        print('%2d %s %s +%.2f%% 涨停%d次 量比%.2f' %
              (i, r['code'], r['name'], r['ret10'], r['limitups'], r['volRatio3to8'] or 0))


if __name__ == '__main__':
    main()
