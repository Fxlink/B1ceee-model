"""休市日闸门 · 服务端单测（2026-12-12）

为什么要有这个测试：
  12-12（周六）工作台仍在「今天出 1 只」。原因是 resolve_auction_dates() 从不判断
  「今天是不是交易日」，周末把 auction_date 设成今天，replay 模式再用腾讯分时第一根
  「还原」竞价——而休市日腾讯返回的是上一交易日的分时，于是 12-11 的竞价被当成
  12-12 的竞价，庄主/龙行刺照常出票。这里把日期判定钉死。

运行：python server\\test_trade_day.py
"""
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import tdx_bridge as T  # noqa: E402

FAIL = []


def eq(name, got, want):
    ok = got == want
    print(('PASS' if ok else 'FAIL'), name.ljust(34), '' if ok else ('got=%r want=%r' % (got, want)))
    if not ok:
        FAIL.append(name)


DS = ['20261209', '20261210', '20261211']
T._index_dates = lambda days=16: DS
T.fetch_quotes = lambda codes: {'000001': {'time': '20261211150000'}}


def at(s):
    return time.strptime(s, '%Y-%m-%d %H:%M')


# ① 周末：直接判非交易日
eq('周六 10:00 非交易日', T.is_trade_day(at('2026-12-12 10:00')), False)
eq('周日 10:00 非交易日', T.is_trade_day(at('2026-12-13 10:00')), False)

# ② 工作日、但快照停在上一交易日（法定节假日）→ 非交易日
eq('假日(工作日)无今日行情', T.is_trade_day(at('2026-10-01 10:00')), False)

# ③ 工作日、快照时间戳就是今天 → 交易日
T.fetch_quotes = lambda codes: {'000001': {'time': '20261211100000'}}
eq('工作日盘中判定交易日', T.is_trade_day(at('2026-12-11 10:00')), True)

# ④ 收盘后：指数日K已含今天 → 交易日（不必看快照）
T.fetch_quotes = lambda codes: {}
DS.append('20261211')
eq('收盘后按日K判定交易日', T.is_trade_day(at('2026-12-11 16:00')), True)

# ⑤ 9:15 前不判，放行（盘前由 market_phase 接管）
eq('9:00 盘前放行', T.is_trade_day(at('2026-12-11 09:00')), True)

# ⑥ 竞价日：休市日必须回到最近交易日，不能是今天
DS[:] = ['20261209', '20261210', '20261211']
T.fetch_quotes = lambda codes: {'000001': {'time': '20261211150000'}}
eq('周六竞价日=12-11', T.resolve_auction_dates(at('2026-12-12 10:00')), ('20261210', '20261211'))

# ⑦ 交易日盘中：竞价日=今天，base=昨日
eq('周五盘中竞价日=当天', T.resolve_auction_dates(at('2026-12-11 10:00')), ('20261210', '20261211'))

# ⑧ 交易日收盘后：auction=今天；base 取「今天之前」最近交易日（12-14 修复：
# 当日指数日K常未更新，base 若取今天会拿当日池冒充昨日池，候选全是一字板）。
eq('周五收盘后 base=昨收 auction=当天', T.resolve_auction_dates(at('2026-12-11 16:00')), ('20261210', '20261211'))

print('')
if FAIL:
    print('FAILED %d: %s' % (len(FAIL), ', '.join(FAIL)))
    sys.exit(1)
print('ALL_TRADE_DAY_PASSED')
