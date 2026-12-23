# -*- coding: utf-8 -*-
"""日K 台账健康说明 · 单测（2026-12-18）

运行：python server/test_kline_ledger_note.py
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import tdx_bridge as B  # noqa: E402

FAIL = []


def eq(name, got, want):
    ok = got == want
    print(('PASS' if ok else 'FAIL'), name.ljust(34),
          '' if ok else ('got=%r want=%r' % (got, want)))
    if not ok:
        FAIL.append(name)


# ① 全量计数
note = B._kline_ledger_note({'ok': 5149, 'fresh': 73, 'fail': 0, 'failures': []})
eq('全量计数文案', note, '日K ok=5149 fresh=73 fail=0')

# ② 少量未达最新：列出代码，不加省略号
note2 = B._kline_ledger_note({'ok': 100, 'fresh': 5, 'fail': 2,
                              'failures': ['600180', '603213']})
eq('两项失败列代码', note2, '日K ok=100 fresh=5 fail=2；未达最新 600180,603213')

# ③ 超过 5 只：截断并加省略号
many = ['301611', '600180', '603213', '603359', '688311', '000001', '000002']
note3 = B._kline_ledger_note({'ok': 9, 'fresh': 0, 'fail': 7, 'failures': many})
eq('失败超 5 只截断', note3,
   '日K ok=9 fresh=0 fail=7；未达最新 301611,600180,603213,603359,688311…')

# ④ 空台账 / None → 空串，调用方退回通用文案
eq('空台账空串', B._kline_ledger_note({}), '')
eq('None 空串', B._kline_ledger_note(None), '')

# ⑤ 缺 failures 字段不加后缀
eq('无 failures 不加后缀', B._kline_ledger_note({'ok': 3, 'fresh': 1, 'fail': 0}),
   '日K ok=3 fresh=1 fail=0')

# ⑥ 非整数计数忽略，不崩
eq('非整数忽略', B._kline_ledger_note({'ok': '5', 'fresh': None, 'fail': 0}),
   '日K fail=0')

if FAIL:
    print('\n%d 条失败：%s' % (len(FAIL), FAIL))
    sys.exit(1)
print('\n全部通过 [OK]')
