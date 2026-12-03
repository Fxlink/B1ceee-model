import urllib.request, gzip, json
UA='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36'
def get(u):
    req=urllib.request.Request(u,headers={'User-Agent':UA,'Referer':'https://data.10jqka.com.cn/'})
    r=urllib.request.urlopen(req,timeout=20); raw=r.read()
    if r.headers.get('Content-Encoding')=='gzip': raw=gzip.decompress(raw)
    return json.loads(raw.decode('utf-8','ignore'))
for d in ['20251201','20260601','20261201']:
    try:
        j=get('https://data.10jqka.com.cn/dataapi/limit_up/block_top?page=1&limit=50&date=%s'%d)
        arr=j.get('data') or []
        print(d,'status',j.get('status_code'),'boards',len(arr))
        if arr:
            b=arr[0]
            print('  keys',sorted(b.keys()))
            print('  ',b.get('code'),b.get('name'),'涨停',b.get('limit_up_num'),'连板',b.get('continuous_plate_num'),'high',b.get('high'),'days',b.get('days'),'stocks',len(b.get('stock_list') or []))
            print('  stock keys',sorted((b.get('stock_list') or [{}])[0].keys()))
    except Exception as e:
        print(d,'FAIL',e)
