# -*- coding: utf-8 -*-
"""5 分钟 K 归档 · 派生指标单测（2026-12-18）

运行：python server\\test_minute5.py
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import archive_minute5 as M  # noqa: E402

FAIL = []


def eq(name, got, want):
    ok = got == want
    print(('PASS' if ok else 'FAIL'), name.ljust(36), '' if ok else ('got=%r want=%r' % (got, want)))
    if not ok:
        FAIL.append(name)


def bar(close, vol, amount, high=None, low=None, open_=None):
    return {
        'day': '2026-12-18 09:35',
        'open': open_ or close, 'high': high or close, 'low': low or close,
        'close': close, 'volume': vol, 'amount': amount,
    }


# ① 正常全天样本：VWAP=Σ额/Σ量，乖离与缩量比可算
# 前 5 根 vol=1000 amount=10000（均价10）；后 5 根 vol=500 amount=5500（均价11）
bars = [bar(10.0, 1000, 10000) for _ in range(5)] + \
       [bar(11.0, 500, 5500) for _ in range(5)]
raw_vwap = (5*10000 + 5*5500) / (5*1000 + 5*500)
m = M.derive_metrics(bars)
eq('VWAP 加权均价', m['vwap'], round(raw_vwap, 3))
eq('收盘乖离%', m['biasClosePct'], round((11.0 / raw_vwap - 1) * 100, 3))
eq('后半日缩量比=0.5', m['volSecondRatio'], 0.5)
eq('barsCount=10', m['barsCount'], 10)
eq('不足46根标 incomplete', m['incomplete'], True)

# ② 空 bars → None
eq('空 bars 返回 None', M.derive_metrics([]), None)

# ③ amount 全缺 → vwap/乖离留 None，不填 0
no_amt = [bar(10.0, 1000, None), bar(10.5, 1200, None)]
m2 = M.derive_metrics(no_amt)
eq('缺额 VWAP=None', m2['vwap'], None)
eq('缺额 收盘乖离=None', m2['biasClosePct'], None)
eq('缺额 最高乖离=None', m2['biasHighPct'], None)
eq('量比只看成交量=1.2', m2['volSecondRatio'], 1.2)

# ④ 满 46 根 → incomplete=False
full = [bar(10.0, 1000, 10000) for _ in range(46)]
eq('46 根不算残缺', M.derive_metrics(full)['incomplete'], False)

# ⑤ 代码校验
eq('合法 6 位代码', M._valid_code('000716'), True)
eq('非 6 位代码', M._valid_code('716'), False)
eq('非数字代码', M._valid_code('abcdef'), False)

# ⑥ 新浪市场前缀
eq('沪市前缀 sh', M.sina_symbol('600000'), 'sh600000')
eq('深市前缀 sz', M.sina_symbol('000716'), 'sz000716')

# ⑦ 日期归一化
eq('ISO 日期归一', M._norm_date('2026-12-03'), '20261203')
eq('紧凑日期归一', M._norm_date('20261204'), '20261204')
eq('空日期 None', M._norm_date(''), None)
eq('非法日期 None', M._norm_date('abc'), None)

# ⑧ 回填目标：默认只取账本/持仓，不含竞价池；开关并入竞价
import json as _json
import tempfile as _tempfile
_tmp = _tempfile.mkdtemp()
M.LIVE_DIR = _tmp
M.MIN5_DIR = os.path.join(_tmp, 'minute-5')
os.makedirs(os.path.join(_tmp, 'auto-track'), exist_ok=True)

with open(os.path.join(_tmp, 'holdings.json'), 'w', encoding='utf-8') as f:
    _json.dump({'holdings': [{'code': '000530', 'name': '冰山冷热',
                             'buyAt': '2026-12-03', 'status': 'open'}]}, f)
with open(os.path.join(_tmp, 'auto-track', '20261203.json'), 'w', encoding='utf-8') as f:
    _json.dump({'records': [{'code': '000716', 'name': '黑芝麻',
                              'buyDate': '20261203', 'sellDate': '20261204',
                              'status': 'holding'}]}, f)
with open(os.path.join(_tmp, 'auction-20261217.json'), 'w', encoding='utf-8') as f:
    _json.dump({'items': [{'code': '600376', 'name': '首开股份'}]}, f)

t_default = M.collect_backfill_targets()
eq('默认含持仓票', '000530' in t_default, True)
eq('默认含账本票', '000716' in t_default, True)
eq('默认不含竞价票', '600376' in t_default, False)
eq('账本票日期含买入/卖出', t_default['000716']['dates'], {'20261203', '20261204'})

t_auc = M.collect_backfill_targets(include_auction=True)
eq('开关并入竞价票', '600376' in t_auc, True)

# ⑨ 归档合并：首次写入 True，重复非 force 跳过
bar_sample = {'day': '2026-12-03 09:35', 'open': 10.0, 'high': 10.0, 'low': 10.0,
              'close': 10.0, 'volume': 1000, 'amount': 10000}
_met = M.derive_metrics([bar_sample])
eq('首次合并写入', M._merge_stock('20261203', '000530', '冰山冷热', [bar_sample], _met, False), True)
eq('重复合并跳过', M._merge_stock('20261203', '000530', '冰山冷热', [bar_sample], _met, False), False)
_loaded = M._load_json(os.path.join(M.MIN5_DIR, '20261203.json'))
eq('合并后保留持仓票', '000530' in _loaded['stocks'], True)

print('')
if FAIL:
    print('FAILED %d: %s' % (len(FAIL), ', '.join(FAIL)))
    sys.exit(1)
print('ALL_MINUTE5_PASSED')
