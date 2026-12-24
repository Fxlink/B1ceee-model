import json, urllib.request, io, sys
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0'
codes = []
for page in range(1, 70):
    u = ('http://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeData'
         '?page=%d&num=100&sort=symbol&asc=1&node=hs_a&symbol=&_s_r_a=page' % page)
    req = urllib.request.Request(u, headers={'User-Agent': UA, 'Referer': 'https://finance.sina.com.cn/'})
    arr = json.loads(urllib.request.urlopen(req, timeout=25).read().decode('utf-8', 'ignore'))
    if not arr:
        break
    for x in arr:
        c = str(x.get('code'))
        if c not in codes:
            codes.append(c)
    print('page', page, len(arr), 'total', len(codes))
    if len(arr) < 100:
        break
print('done', len(codes), codes[:3], codes[-3:])
json.dump(codes, open(r'D:\B1ceee\B1ceee-model\data\_all_codes.json', 'w'))
