import urllib.request, gzip, json
UA='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36'
def get(u,ref='https://data.10jqka.com.cn/'):
    req=urllib.request.Request(u,headers={'User-Agent':UA,'Referer':ref})
    r=urllib.request.urlopen(req,timeout=15); raw=r.read()
    if r.headers.get('Content-Encoding')=='gzip': raw=gzip.decompress(raw)
    return raw.decode('utf-8','ignore')
urls=[
 'https://data.10jqka.com.cn/dataapi/limit_up/block_top?page=1&limit=50&date=20261202',
 'https://data.10jqka.com.cn/dataapi/limit_up/block_top?page=1&limit=50&filter=HS,GEM2STAR&date=20261202',
 'https://data.10jqka.com.cn/dataapi/limit_up/continuous_limit_up?page=1&limit=50&date=20261202',
 'https://data.10jqka.com.cn/dataapi/limit_up/limit_up_reason?date=20261202',
]
for u in urls:
    try:
        t=get(u); print('OK',len(t),u); print(t[:400].replace('\n',' ')); print('---')
    except Exception as e:
        print('FAIL',e,u)
