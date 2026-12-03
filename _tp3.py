import urllib.request, gzip, json
UA='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36'
def get(u):
    req=urllib.request.Request(u,headers={'User-Agent':UA,'Referer':'https://data.10jqka.com.cn/'})
    r=urllib.request.urlopen(req,timeout=20); raw=r.read()
    if r.headers.get('Content-Encoding')=='gzip': raw=gzip.decompress(raw)
    return json.loads(raw.decode('utf-8','ignore'))
for pg in (1,2,3,4):
    j=get('https://data.10jqka.com.cn/dataapi/limit_up/block_top?page=%d&limit=50&date=20261202'%pg)
    arr=j.get('data') or []
    print('page',pg,'boards',len(arr),[ (b['name'],b['limit_up_num']) for b in arr[:6] ])
