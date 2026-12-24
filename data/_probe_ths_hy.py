import sys, io, re, urllib.request, http.cookiejar
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')

cj = http.cookiejar.CookieJar()
op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))
UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'
r0 = urllib.request.Request('http://q.10jqka.com.cn/thshy/', headers={'User-Agent': UA})
t = op.open(r0, timeout=20).read()
print('list', len(t), [c.name for c in cj])
u = 'http://q.10jqka.com.cn/thshy/detail/field/199112/order/desc/page/2/ajax/1/code/881121'
req = urllib.request.Request(u, headers={'User-Agent': UA, 'Referer': 'http://q.10jqka.com.cn/thshy/detail/code/881121/'})
try:
    raw = op.open(req, timeout=20).read().decode('gbk', 'ignore')
    print('p2 ok', len(raw), re.findall(r'stockpage\.10jqka\.com\.cn/(\d{6})/', raw)[:5])
except Exception as e:
    print('p2 fail', e)