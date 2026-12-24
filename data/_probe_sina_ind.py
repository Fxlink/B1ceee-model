# -*- coding: utf-8 -*-
"""抓新浪行业分类 → data/_sina_industry.json
接口：
  http://vip.stock.finance.sina.com.cn/q/view/newSinaHy.php           行业列表(GBK)
  http://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeData?...

输出：{"generatedAt":..., "source":"sina newSinaHy", "industries": {node: name},
       "map": {code: name}, "miss": [...]}
"""
import json, time, urllib.request, urllib.parse

UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36'
REF = 'https://finance.sina.com.cn/'


def get(url, gbk=False):
    req = urllib.request.Request(url, headers={'User-Agent': UA, 'Referer': REF})
    raw = urllib.request.urlopen(req, timeout=25).read()
    return raw.decode('gbk' if gbk else 'utf-8', 'ignore')


def main():
    raw = get('http://vip.stock.finance.sina.com.cn/q/view/newSinaHy.php', gbk=True)
    i, j = raw.find('{'), raw.rfind('}')
    obj = json.loads(raw[i:j + 1])
    industries = {}
    for node, val in obj.items():
        p = val.split(',')
        industries[node] = {'name': p[1], 'count': int(p[2]) if p[2].isdigit() else None}
    print('industries', len(industries), 'sum count', sum(v['count'] or 0 for v in industries.values()))

    mp = {}
    for node, info in industries.items():
        page = 1
        while True:
            u = ('http://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/'
                 'Market_Center.getHQNodeData?page=%d&num=1000&sort=symbol&asc=1&node=%s&symbol=&_s_r_a=page'
                 % (page, node))
            try:
                arr = json.loads(get(u))
            except Exception as e:
                print('fail', node, page, e)
                break
            if not arr:
                break
            for x in arr:
                mp[str(x.get('code'))] = info['name']
            if len(arr) < 1000:
                break
            page += 1
            time.sleep(0.2)
        print(' ', node, info['name'], 'got', sum(1 for v in mp.values() if v == info['name']))
        time.sleep(0.2)

    out = {'generatedAt': time.strftime('%Y-%m-%d %H:%M:%S'), 'source': 'sina newSinaHy',
           'industries': {k: v['name'] for k, v in industries.items()}, 'map': mp}
    json.dump(out, open(r'D:\B1ceee\B1ceee-model\data\_sina_industry.json', 'w', encoding='utf-8'),
              ensure_ascii=False)
    print('total mapped', len(mp))
    for pref in ('688', '300', '301', '605', '920'):
        print(pref, sum(1 for c in mp if c.startswith(pref)))


if __name__ == '__main__':
    main()