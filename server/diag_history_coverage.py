# -*- coding: utf-8 -*-
"""diag_history_coverage.py —— 诊断历史重建为什么有「零涨停日」

输出（写 data/_diag.json，可经 HTTP 取回）：
  · 缓存日 K 的根数分布（min/median/max）与各自覆盖的起止日期
  · 抽样日期：有多少只票「当天有 K」，其中判为涨停的有多少
  · 逐月「有 K 的票数」中位数，用来判断是哪些月份 K 覆盖断了
"""
import glob
import json
import os
import statistics
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import rebuild_history_pool as R  # noqa: E402

files = glob.glob(os.path.join(R.RAW_CACHE_DIR, '*.json'))
counts, firsts, lasts = [], [], []
per_date = {}
for fp in files:
    try:
        rows = json.load(open(fp, encoding='utf-8'))
    except Exception:
        continue
    if not rows:
        continue
    counts.append(len(rows))
    ds = [str(r.get('date')) for r in rows]
    firsts.append(min(ds))
    lasts.append(max(ds))
    for d in ds:
        per_date[d] = per_date.get(d, 0) + 1

months = {}
for d, n in per_date.items():
    key = d[:7] if '-' in d else d[:4] + '-' + d[4:6]
    months.setdefault(key, []).append(n)

out = {
    'codes': len(files),
    'rows_min': min(counts) if counts else 0,
    'rows_median': statistics.median(counts) if counts else 0,
    'rows_max': max(counts) if counts else 0,
    'first_min': min(firsts) if firsts else None,
    'first_median': statistics.median(firsts) if firsts else None,
    'last_max': max(lasts) if lasts else None,
    'dates': len(per_date),
    'month_code_median': {m: statistics.median(v) for m, v in sorted(months.items())},
}
print(json.dumps(out, ensure_ascii=False, indent=1))
with open(os.path.join(R.ROOT, 'data', '_diag.json'), 'w', encoding='utf-8') as f:
    json.dump(out, f, ensure_ascii=False, indent=1)