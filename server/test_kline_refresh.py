# -*- coding: utf-8 -*-
"""日K缓存刷新 + T+1 承接计算 · 单测（2026-12-18）

运行：python server\\test_kline_refresh.py
"""
import json
import os
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import refresh_kline_raw as RK  # noqa: E402
import backfill_gap_stats as GS  # noqa: E402

FAIL = []


def eq(name, got, want):
    ok = got == want
    print(('PASS' if ok else 'FAIL'), name.ljust(36),
          '' if ok else ('got=%r want=%r' % (got, want)))
    if not ok:
        FAIL.append(name)


# ① merge_rows：按日期去重、新值覆盖、升序、截断到 KEEP
old = [{'date': '20261215', 'close': 10.0}, {'date': '20261216', 'close': 11.0}]
new = [{'date': '20261216', 'close': 11.5}, {'date': '20261217', 'close': 12.0}]
m = RK.merge_rows(old, new)
eq('合并日期序列', [r['date'] for r in m], ['20261215', '20261216', '20261217'])
eq('新值覆盖旧值', m[1]['close'], 11.5)

# ② 截断：超出 KEEP 根只留最近
long_old = [{'date': '2026%02d%02d' % (1 + (d - 1) // 30, ((d - 1) % 30) + 1),
             'close': float(d)} for d in range(1, 270)]
m2 = RK.merge_rows(long_old, [])
eq('截断到 KEEP 根', len(m2), RK.KEEP)
eq('保留最近一根', m2[-1]['date'], long_old[-1]['date'])

# ③ refresh_one：注入可取数，追加最新一根并落盘；失败不覆盖好缓存
tmp = tempfile.mkdtemp()
RK.CACHE_DIR = tmp
code = '600376'
old_rows = [{'date': '20261216', 'open': 3.17, 'close': 3.17,
             'high': 3.2, 'low': 3.1, 'volume': 100}]
with open(os.path.join(tmp, code + '.json'), 'w', encoding='utf-8') as f:
    json.dump(old_rows, f)

def good_fetch(c):
    return [{'date': '20261216', 'open': 3.17, 'close': 3.17, 'high': 3.2, 'low': 3.1, 'volume': 100},
            {'date': '20261217', 'open': 3.49, 'close': 3.49, 'high': 3.5, 'low': 3.4, 'volume': 120}]

st, _, added, lo, ln = RK.refresh_one(code, fetch=good_fetch)
eq('刷新成功状态', st, 'ok')
eq('新增 1 根', added, 1)
eq('旧末日期', lo, '20261216')
eq('新末日期', ln, '20261217')
with open(os.path.join(tmp, code + '.json'), encoding='utf-8') as f:
    saved = json.load(f)
eq('落盘含次日行', [r['date'] for r in saved], ['20261216', '20261217'])

# 注入失败（空结果）：状态 fail，原缓存内容不动
def bad_fetch(c):
    return []

st2, _, _, _, _ = RK.refresh_one(code, fetch=bad_fetch)
eq('取数失败状态', st2, 'fail')
with open(os.path.join(tmp, code + '.json'), encoding='utf-8') as f:
    saved2 = json.load(f)
eq('失败不覆盖好缓存', [r['date'] for r in saved2], ['20261216', '20261217'])

# ③-b 新鲜短路：本地已是最近交易日，不发请求、状态 fresh、缓存不动
calls = []
def counting_fetch(c):
    calls.append(c)
    return good_fetch(c)

st3, _, added3, lo3, ln3 = RK.refresh_one(code, fetch=counting_fetch, fresh_day='20261217')
eq('已最新状态 fresh', st3, 'fresh')
eq('短路不发请求', calls, [])
eq('短路新增 0', added3, 0)
eq('短路末日期不变', ln3, '20261217')

# ③-c 缺 fresh_day（指数日历失败）时不短路，照常取数
st4, _, _, _, _ = RK.refresh_one(code, fetch=good_fetch, fresh_day=None)
eq('无日历不短路', st4, 'ok')

# ④ T+1 纯计算：开盘均溢价 + 晋级率
per = {
    'A': {'20261216': (3.00, 3.00), '20261217': (3.30, 3.30)},   # +10.0%
    'B': {'20261216': (10.0, 10.0), '20261217': (9.50, 9.50)},   # -5.0%
    'C': {'20261216': (5.00, 5.00)},                              # 缺次日
}
zt = ['A', 'B', 'C']
next_codes = ['A']
prem, prom = GS.t1_stats(per, zt, next_codes, '20261216', '20261217')
# 溢价均值 = (10.0 + -5.0)/2 = 2.5
eq('开盘均溢价', prem, 2.5)
# 晋级率 = 1/3 = 33.3
eq('晋级率', prom, 33.3)

# 缺次日行情：溢价 None，晋级率仍按分母算
prem2, prom2 = GS.t1_stats(per, ['C'], [], '20261216', '20261217')
eq('缺次日溢价为 None', prem2, None)
eq('晋级率分母仍为当日票', prom2, 0.0)

# 空票池：两个都 None
eq('空池溢价', GS.t1_stats(per, [], [], '20261216', '20261217')[0], None)
eq('空池晋级', GS.t1_stats(per, [], [], '20261216', '20261217')[1], None)

if FAIL:
    print('\n%d 条失败：%s' % (len(FAIL), FAIL))
    sys.exit(1)
print('\n全部通过 ✅')
