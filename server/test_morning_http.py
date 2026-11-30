# -*- coding: utf-8 -*-
"""HTTP 路由端到端校验（临时端口，跑完即关，不影响正在跑的服务）。

运行：python server/test_morning_http.py
顺便验证：health 接口不再用 shell=True 起 cmd.exe（黑窗口根因）。
"""
import json
import os
import sys
import tempfile
import threading
import urllib.request
from urllib.error import HTTPError

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import tdx_bridge as B  # noqa: E402

# 存储指向临时目录，不污染真实记录
tmp = tempfile.mkdtemp(prefix='wb-morning-http-')
B.MORNING_DIR = os.path.join(tmp, 'morning')
B.MORNING_LOG = os.path.join(tmp, 'morning.jsonl')

# 记录子进程调用参数：任何 shell=True 都会在这里被抓住
calls = []
orig_check_output = B.subprocess.check_output


def spy_check_output(*a, **kw):
    calls.append((a, kw))
    return orig_check_output(*a, **kw)


B.subprocess.check_output = spy_check_output

srv = B.SinglePortServer(('127.0.0.1', 0), B.Handler)
port = srv.server_address[1]
thread = threading.Thread(target=srv.serve_forever, daemon=True)
thread.start()


def req(path, payload=None):
    url = 'http://127.0.0.1:%d%s' % (port, path)
    if payload is None:
        with urllib.request.urlopen(url, timeout=10) as r:
            return json.loads(r.read().decode('utf-8'))
    data = json.dumps(payload).encode('utf-8')
    r = urllib.request.Request(url, data=data, headers={'Content-Type': 'application/json'})
    with urllib.request.urlopen(r, timeout=10) as resp:
        return json.loads(resp.read().decode('utf-8'))


try:
    health = req('/api/health')
    assert health.get('ok') is True, health
    assert calls, 'health 应该调用一次 tasklist'
    for args, kw in calls:
        assert not kw.get('shell'), '仍有 shell=True（会闪黑窗口）：%s %s' % (args, kw)
        assert kw.get('creationflags') == B.NO_WINDOW, '缺少 CREATE_NO_WINDOW：%s' % (kw,)

    date = '2026-01-02'
    recs = [
        {'code': '000001', 'name': '甲', 'score': 90, 'buyLow': 9.95,
         'buyHigh': 10.05, 'stop': 9.65, 'shares': 1000, 'rank': 1},
        {'code': '600001', 'name': '乙', 'score': 88, 'buyLow': 5.95,
         'buyHigh': 6.05, 'stop': 5.80, 'shares': 1600, 'rank': 2},
    ]
    added = req('/api/morning', {'date': date, 'recs': recs})
    assert added.get('ok') and len(added['data']['recs']) == 2, added
    marked = req('/api/morning/mark', {
        'date': date, 'code': '000001', 'action': 'bought', 'price': 10.02})
    assert marked.get('ok'), marked
    got = req('/api/morning?date=%s' % date)
    hit = [r for r in got['data']['recs'] if r['code'] == '000001'][0]
    assert hit['mark'] == 'bought' and hit['tradePrice'] == 10.02, hit

    lock = {
        'lockedAt': '09:24:44', 'date': date, 'orderWindow': '9:24:40–9:24:55',
        'canBuy': 1, 'criteria': '主板首板高分票（≥82 分）+ 竞价高开 4%~7%',
        'chosen': [{'code': '000001', 'name': '甲', 'grade': 'A', 'score': 90,
                    'orderPrice': '9.95~10.05', 'orderLow': 9.95, 'orderHigh': 10.05,
                    'stop': 9.65, 'shares': 1000, 'amount': 10000,
                    'positionPct': '10%', 'why': '挂单', 'reasons': ['a']}],
        'standby': [],
    }
    locked = req('/api/morning/lock', {'date': date, 'lock': lock})
    assert locked.get('ok'), locked
    got2 = req('/api/morning?date=%s' % date)
    assert got2['data']['lock'] and got2['data']['lock']['lockedAt'] == '09:24:44', got2
    assert got2['data']['lock']['chosen'][0]['orderPrice'] == '9.95~10.05', got2
    print('HTTP 路由 + 记录 + 锁单 + 无窗口校验通过 ✓（临时端口 %d）' % port)
finally:
    B.subprocess.check_output = orig_check_output
    srv.shutdown()
    srv.server_close()
