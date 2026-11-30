# -*- coding: utf-8 -*-
"""探测东财涨停池的历史回溯能力：给定日期区间，看哪些交易日能取到数据。"""
import sys, json, time, datetime
from urllib.request import Request, urlopen

UT = '7eea3edcaed734bea9cbfc24409ed989'


def fetch_zt(date):
    url = ('https://push2ex.eastmoney.com/getTopicZTPool?ut=%s&dpt=wz.ztzt'
           '&Pageindex=0&pagesize=1&sort=fbt%%3Aasc&date=%s' % (UT, date))
    req = Request(url, headers={
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
        'Referer': 'https://quote.eastmoney.com/',
    })
    raw = urlopen(req, timeout=12).read().decode('utf-8', errors='ignore')
    j = json.loads(raw)
    d = j.get('data') or {}
    return d.get('tc'), d.get('qdate')


def main():
    # 从今天往前推 90 个自然日，逐日探测（跳过周末）
    today = datetime.date(2026, 11, 23)
    rows = []
    for i in range(0, 95):
        day = today - datetime.timedelta(days=i)
        if day.weekday() >= 5:
            continue
        ds = day.strftime('%Y%m%d')
        try:
            tc, qdate = fetch_zt(ds)
        except Exception as e:
            rows.append((ds, 'ERR:' + type(e).__name__, None))
            time.sleep(0.5)
            continue
        rows.append((ds, tc, qdate))
        time.sleep(0.45)

    ok = [r for r in rows if isinstance(r[1], int) and r[1] > 0]
    print('探测日期数:', len(rows))
    print('有数据的交易日:', len(ok))
    if ok:
        print('最新有数据:', ok[0][0], 'tc=', ok[0][1])
        print('最早有数据:', ok[-1][0], 'tc=', ok[-1][1])
    print('--- 明细 ---')
    for ds, tc, qd in rows:
        print(ds, tc, qd)

    with open('data/_probe_history.json', 'w', encoding='utf-8') as f:
        json.dump([{'date': r[0], 'tc': r[1], 'qdate': r[2]} for r in rows],
                  f, ensure_ascii=False, indent=1)


if __name__ == '__main__':
    main()
