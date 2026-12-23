# -*- coding: utf-8 -*-
"""涨停池快照归档 · 单测（2026-12-18）

运行：python server\\test_pool_snapshot.py
"""
import json
import os
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import tdx_bridge as B  # noqa: E402
import backfill_pool_snapshot as BS  # noqa: E402

FAIL = []


def eq(name, got, want):
    ok = got == want
    print(('PASS' if ok else 'FAIL'), name.ljust(36), '' if ok else ('got=%r want=%r' % (got, want)))
    if not ok:
        FAIL.append(name)


# ① 行映射：EM 池字段 -> 快照 schema；派生字段留空由旧快照沿用
row = B.pool_snapshot_row({
    'code': '600376', 'name': '首开股份', 'price': 5.88, 'changePct': 10.09,
    'amount': 1119813248, 'floatMv': 11000000000, 'turnover': 4.21, 'lbc': 4,
    'firstTime': '09:25:01', 'lastTime': '15:00:00', 'sealFund': 115682597,
    'breakCount': 2, 'sector': '房地产开发',
})
eq('code', row['code'], '600376')
eq('sealFund', row['sealFund'], 115682597)
eq('breakCount', row['breakCount'], 2)
eq('firstTime', row['firstTime'], '09:25:01')
eq('lastTime', row['lastTime'], '15:00:00')
eq('lbc', row['lbc'], 4)
eq('reason 默认空', row['reason'], '')
eq('thsType 默认空', row['thsType'], '')
eq('amountEst 默认空', row['amountEst'], None)
eq('isNew 默认 0', row['isNew'], 0)

# ② 归档：旧快照派生标签按代码保留，不被空值覆盖
tmp = tempfile.mkdtemp()
old_dir = B.POOL_DIR
B.POOL_DIR = tmp
try:
    # 先写一份带 THS 派生字段的旧快照
    old = [{
        'code': '600376', 'name': '首开股份', 'price': 5.88, 'changePct': 10.09,
        'amount': None, 'amountEst': 1234567.0, 'floatMv': 1.1e10, 'turnover': 4.21,
        'lbc': 4, 'firstTime': '09:25:01', 'lastTime': '15:00:00',
        'sealFund': 115682597, 'breakCount': 2, 'sector': '房地产开发',
        'reason': '租售同权', 'thsType': '换手板', 'isNew': 1,
    }]
    with open(os.path.join(tmp, '20261217.json'), 'w', encoding='utf-8') as f:
        json.dump(old, f, ensure_ascii=False)

    B.fetch_zt_pool = lambda date: {'items': [{
        'code': '600376', 'name': '首开股份', 'price': 5.88, 'changePct': 10.09,
        'amount': 1119813248, 'floatMv': 1.1e10, 'turnover': 4.21, 'lbc': 4,
        'firstTime': '09:25:01', 'lastTime': '15:00:00', 'sealFund': 115682597,
        'breakCount': 2, 'sector': '房地产开发',
    }]}
    ok, msg = B.archive_pool_snapshot('20261217')
    eq('归档成功', ok, True)
    with open(os.path.join(tmp, '20261217.json'), encoding='utf-8') as f:
        arr = json.load(f)
    eq('归档行数', len(arr), 1)
    kept = arr[0]
    eq('保留 reason', kept['reason'], '租售同权')
    eq('保留 thsType', kept['thsType'], '换手板')
    eq('保留 amountEst', kept['amountEst'], 1234567.0)
    eq('保留 isNew', kept['isNew'], 1)

    # ③ 空池：返回失败、不写空文件
    B.fetch_zt_pool = lambda date: {'items': []}
    ok2, _ = B.archive_pool_snapshot('20261218')
    eq('空池返回失败', ok2, False)
    eq('空池不留文件', os.path.exists(os.path.join(tmp, '20261218.json')), False)
finally:
    B.POOL_DIR = old_dir

# ④ 领涨合并：同代码刷新 EM 封单/开板/首末封，异代码换新
stale_lead = {'code': '600376', 'name': '首开股份', 'lbc': 3,
              'firstTime': '09:25:01', 'lastTime': '15:00:00',
              'sector': '房地产开', 'sealFund': 11464650, 'amount': None,
              'breakCount': 0}
new_lead = {'code': '600376', 'name': '首开股份', 'lbc': 4,
            'firstTime': '09:25:01', 'lastTime': '10:26:04',
            'sector': '房地产开', 'sealFund': 115682597, 'amount': 1119813248,
            'breakCount': 2}
rec = {'date': '20261217', 'leader': stale_lead,
       'leaders': [dict(stale_lead, reason='旧标签')]}
fields = {'leader': new_lead, 'leaders': [new_lead]}
BS.merge_leaders(rec, fields)
eq('同代码保留代码', rec['leader']['code'], '600376')
eq('同代码刷新封单', rec['leader']['sealFund'], 115682597)
eq('同代码刷新开板', rec['leader']['breakCount'], 2)
eq('同代码刷新末封', rec['leader']['lastTime'], '10:26:04')
eq('同代码刷新成交额', rec['leader']['amount'], 1119813248)
eq('leaders 重建行数', len(rec['leaders']), 1)
eq('leaders 保留旧标签', rec['leaders'][0].get('reason'), '旧标签')

# 异代码：领涨整体换新
rec2 = {'leader': {'code': '000001', 'name': '旧龙头', 'sealFund': 1}}
BS.merge_leaders(rec2, fields)
eq('异代码换新', rec2['leader']['code'], '600376')
eq('异代码新封单', rec2['leader']['sealFund'], 115682597)

print('\nALL_POOL_SNAPSHOT_PASSED' if not FAIL else 'FAILED: %s' % FAIL)
sys.exit(1 if FAIL else 0)
