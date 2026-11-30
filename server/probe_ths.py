# -*- coding: utf-8 -*-
"""探测同花顺涨停池回溯深度 + 炸板池/跌停池接口是否存在。"""
import json, time, gzip, io
from urllib.request import Request, urlopen

HDR = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
    'Referer': 'https://data.10jqka.com.cn/',
    'Accept-Encoding': 'gzip',
}


def get(url):
    req = Request(url, headers=HDR)
    r = urlopen(req, timeout=15)
    raw = r.read()
    if r.headers.get('Content-Encoding') == 'gzip':
        raw = gzip.decompress(raw)
    return raw.decode('utf-8', errors='ignore')


def zt(date, limit=2):
    url = ('https://data.10jqka.com.cn/dataapi/limit_up/limit_up_pool'
           '?page=1&limit=%d&field=199112,10,9001,330323,330324,330325,9002,330329,133971,133970,1968584,3475914,9003,9004'
           '&filter=HS,GEM2STAR&order_field=330324&order_type=0&date=%s' % (limit, date))
    j = json.loads(get(url))
    d = j.get('data') or {}
    return (d.get('page') or {}).get('total'), (d.get('info') or [])


print('=== 回溯探测 limit_up_pool ===')
for ds in ['20261121', '20261114', '20261031', '20261024', '20261010',
           '20260901', '20260803', '20260701', '20260601', '20260506',
           '20260401', '20260302', '20260202', '20260105', '20251201']:
    try:
        total, info = zt(ds)
        print(ds, 'total=', total, '| first=', (info[0]['name'], info[0]['high_days']) if info else None)
    except Exception as e:
        print(ds, 'ERR', type(e).__name__, str(e)[:80])
    time.sleep(0.5)

print()
print('=== 炸板/跌停池接口探测 ===')
cands = [
    ('broken_board_pool', 'https://data.10jqka.com.cn/dataapi/limit_up/broken_board_pool?page=1&limit=2&field=199112,10,9001,330323,330324,330325,9002,330329,133971,133970,1968584,3475914,9003,9004&filter=HS,GEM2STAR&order_field=330324&order_type=0&date=20261120'),
    ('lower_limit_pool', 'https://data.10jqka.com.cn/dataapi/limit_up/lower_limit_pool?page=1&limit=2&field=199112,10,9001,330323,330324,330325,9002,330329,133971,133970,1968584,3475914,9003,9004&filter=HS,GEM2STAR&order_field=330324&order_type=0&date=20261120'),
    ('limit_down_pool', 'https://data.10jqka.com.cn/dataapi/limit_up/limit_down_pool?page=1&limit=2&field=199112,10,9001,330323,330324,330325,9002,330329,133971,133970,1968584,3475914,9003,9004&filter=HS,GEM2STAR&order_field=330324&order_type=0&date=20261120'),
]
for nm, u in cands:
    try:
        t = get(u)
        print(nm, '=>', t[:220].replace('\n', ' '))
    except Exception as e:
        print(nm, 'ERR', type(e).__name__, str(e)[:60])
    time.sleep(0.5)
