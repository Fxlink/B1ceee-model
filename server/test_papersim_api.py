# -*- coding: utf-8 -*-
"""小冰实盘账本 API 的存储逻辑验证（不启动服务，不碰真实数据目录）。

验证跨日持久账本 account.json：cash/positions/trades 跨日延续（有记忆）。

运行：python server/test_papersim_api.py
"""
import os
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import tdx_bridge as B  # noqa: E402

tmp = tempfile.mkdtemp(prefix='wb-papersim-test-')
B.PAPERSIM_DIR = os.path.join(tmp, 'papersim')
B.PAPERSIM_ACCT = os.path.join(B.PAPERSIM_DIR, 'account.json')
B.PAPERSIM_LOG = os.path.join(tmp, 'papersim.jsonl')
# 隔离四人账本汇总：_papersim_state 优先读 auto_track_accounts（每人默认 10 万），
# 测试只验证单人 account.json 回退分支，桩成空避免读到真实四本账。
B.auto_track_accounts = lambda: {}

DATE = '2026-11-26'

# 1) 初始为空账本（跨日账本 account.json 不存在时）
st = B._papersim_state()
assert st['capital'] == 100000 and st['cash'] == 100000, st
assert st['positions'] == [] and st['trades'] == [], st
assert 'error' not in st, st

# 2) 落盘一轮：买入一笔（跨日账本 account.json）
positions = [{
    'code': '600467', 'name': '好当家', 'grade': 'A', 'score': 100,
    'date': DATE, 'buyAt': '09:35:00', 'buy': 3.78, 'shares': 1300,
    'amount': 4914, 'stop': 3.65, 'lu': 3.96, 'positionPct': 0.10,
    'why': '主板首板高分票', 'reasons': ['主板首板'],
    'sold': False, 'sellPrice': None, 'sellAt': None, 'sellDate': None,
    'sellReason': None, 'pnl': None, 'pnlPct': None,
}]
trades = [{
    'type': 'buy', 'date': DATE, 'at': '09:35:00', 'code': '600467', 'name': '好当家',
    'price': 3.78, 'shares': 1300, 'amount': 4914, 'reason': '主板首板高分票',
    'cashAfter': 45086,
}]
ok, msg, saved = B.papersim_save(DATE, {'capital': 50000, 'cash': 45086,
                                         'positions': positions, 'trades': trades})
assert ok and saved, (ok, msg)
assert saved['cash'] == 45086, saved
assert len(saved['positions']) == 1 and len(saved['trades']) == 1, saved
# 关键：跨日账本落在 account.json，不再是按日文件
assert os.path.exists(B.PAPERSIM_ACCT), '跨日账本 account.json 未落盘'

# 3) 读回一致（不传日期也能读到跨日账本）
st2 = B._papersim_state()
assert st2['cash'] == 45086, st2
assert len(st2['positions']) == 1, st2
assert st2['positions'][0]['code'] == '600467', st2

# 4) 字段清洗：塞入无关大字段应被丢弃
ok, msg, saved2 = B.papersim_save(DATE, {
    'capital': 50000, 'cash': 45086,
    'positions': [dict(positions[0], junk_field={'big': 'data' * 100})],
    'trades': trades,
})
assert ok, (ok, msg)
assert 'junk_field' not in saved2['positions'][0], '无关字段未被清洗'

# 5) 非法日期拒绝
ok, msg, _ = B.papersim_save('bad-date', {'capital': 50000, 'cash': 50000,
                                          'positions': [], 'trades': []})
assert not ok, '非法日期应被拒绝'

# 6) 跨日记忆：模拟次日卖出后写回，验证持仓/现金延续
positions2 = [dict(positions[0], sold=True, sellPrice=3.40, sellDate='2026-11-27',
                   sellReason='跌破止损', pnl=-494, pnlPct=-10.05)]
ok, msg, saved3 = B.papersim_save('2026-11-27', {'capital': 50000, 'cash': 49506,
                                                   'positions': positions2, 'trades': trades})
assert ok, (ok, msg)
st4 = B._papersim_state()
assert st4['cash'] == 49506, st4
assert st4['positions'][0]['sold'] is True, '卖出状态未延续'
assert st4['positions'][0]['sellPrice'] == 3.40, st4

print('PAPERSIM_API_PASSED：跨日账本读写、字段清洗、日期校验、T+1卖出记忆全部通过')
