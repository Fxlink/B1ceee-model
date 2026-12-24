import sys, io
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
from pytdx.hq import TdxHq_API
from pytdx.config.hosts import hq_hosts

print('hosts total', len(hq_hosts))
print(hq_hosts[:5])
ok_hosts = []
for name, ip, port in hq_hosts[:60]:
    api = TdxHq_API(heartbeat=False)
    try:
        if not api.connect(ip, int(port), time_out=3):
            continue
        q = api.get_security_quotes([(1, '600000')])
        if q:
            m = api.get_security_bars(8, 1, '600000', 0, 3)
            d = api.get_security_bars(9, 1, '600000', 0, 2)
            print('OK', name, ip, port, 'quotes', len(q), 'min', len(m) if m else 0,
                  (m[0]['datetime'] if m else ''), 'day', len(d) if d else 0)
            ok_hosts.append((ip, int(port)))
        api.disconnect()
    except Exception:
        pass
print('ok_hosts', ok_hosts[:5])