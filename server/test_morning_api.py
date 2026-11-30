# -*- coding: utf-8 -*-
"""早盘推荐记录 API 的存储逻辑验证（不启动服务，不碰真实数据目录）。

运行：python server/test_morning_api.py
"""
import os
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import tdx_bridge as B  # noqa: E402

tmp = tempfile.mkdtemp(prefix='wb-morning-test-')
B.MORNING_DIR = os.path.join(tmp, 'morning')
B.MORNING_LOG = os.path.join(tmp, 'morning.jsonl')

DATE = '2026-11-26'
recs = [
    {'code': '000001', 'name': '甲', 'score': 90, 'buyLow': 9.95, 'buyHigh': 10.05,
     'stop': 9.65, 'shares': 1000, 'rank': 1},
    {'code': '600001', 'name': '乙', 'score': 88, 'buyLow': 5.95, 'buyHigh': 6.05,
     'stop': 5.80, 'shares': 1600, 'rank': 2},
]

ok, msg, data = B.morning_add(DATE, recs)
assert ok and len(data['recs']) == 2, (ok, msg, data)
assert os.path.exists(os.path.join(B.MORNING_DIR, DATE + '.json')), '状态文件未落盘'
assert B._jsonl_rows(B.MORNING_LOG), '事件日志未写入'

# 重复导入同一批：不增殖，且已有标记不被覆盖
ok, msg, data = B.morning_add(DATE, [dict(recs[0], score=99)])
assert ok and len(data['recs']) == 2, data
assert data['recs'][0]['score'] == 99, '新推导覆盖旧字段'

ok, msg, data = B.morning_mark(DATE, '000001', 'bought', 10.02)
assert ok and data['recs'][0]['mark'] == 'bought', data
assert data['recs'][0]['tradePrice'] == 10.02, data

# 再次导入不能把「已买」冲掉
ok, msg, data = B.morning_add(DATE, recs)
assert data['recs'][0]['mark'] == 'bought', data

ok, msg, data = B.morning_mark(DATE, '600001', 'skip', None)
assert ok and data['recs'][1]['mark'] == 'skip', data

ok, msg, data = B.morning_mark(DATE, '000001', 'undo', None)
assert ok and data['recs'][0]['mark'] is None, data

ok, msg, data = B.morning_add('bad-date', recs)
assert not ok, '非法日期应被拒绝'

# 重启服务后还能读回（同一份文件）
state = B._morning_state(DATE)
assert len(state['recs']) == 2 and state['recs'][1]['mark'] == 'skip', state

# ── 9:24 锁单快照 ──
lock = {
    'lockedAt': '09:24:42', 'date': DATE, 'orderWindow': '9:24:40–9:24:55',
    'canBuy': 1, 'criteria': '主板首板高分票（≥82 分）+ 竞价高开 4%~7%',
    'chosen': [{'code': '000001', 'name': '甲', 'grade': 'A', 'score': 99,
                'orderPrice': '9.95~10.05', 'orderLow': 9.95, 'orderHigh': 10.05,
                'stop': 9.65, 'shares': 1000, 'amount': 10000,
                'positionPct': '10%', 'why': '挂单', 'reasons': ['a', 'b'],
                'junk': {'raw': '页面整包行情不该被存进来'}}],
    'standby': [],
}
ok, msg, data = B.morning_lock(DATE, lock)
assert ok, (ok, msg)
state = B._morning_state(DATE)
assert state['lock'] and state['lock']['lockedAt'] == '09:24:42', state
chosen = state['lock']['chosen'][0]
assert chosen['orderPrice'] == '9.95~10.05' and chosen['shares'] == 1000, chosen
assert 'junk' not in chosen, '锁单快照只保留执行字段: %s' % chosen

# 写记录不能把锁冲掉
ok, msg, data = B.morning_add(DATE, recs)
state = B._morning_state(DATE)
assert state['lock'] and state['lock']['lockedAt'] == '09:24:42', '写推荐不能覆盖锁单: %s' % state

# 非法锁单
ok, msg, data = B.morning_lock(DATE, {'chosen': []})
assert not ok, '缺 lockedAt 应被拒绝'
ok, msg, data = B.morning_lock('bad-date', lock)
assert not ok, '非法日期应被拒绝'

# 无锁单日期 state.lock 为 None
st2 = B._morning_state('2026-01-02')
assert st2['lock'] is None, st2
print('早盘记录 API 校验通过 ✓（含 9:24 锁单）')
