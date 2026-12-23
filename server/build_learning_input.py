# -*- coding: utf-8 -*-
"""
构建小冰学习层第一轮研究输入（主板非 ST、昨日涨停次日竞价骨架）。

数据来源：PostgreSQL daily_bars / stock_basic
输出：data/xiaobing-learning-input.json

说明：
- 历史公开日线只能还原「昨日涨停身份 + 次日开盘」，不能还原 9:25 竞价额、
  竞价换手、未匹配买量、板块梯队；这与现有 auction-backtest-t1 的口径一致。
- breakCount 用「当日最低价是否低于收盘涨停价」近似，日线无法还原真实开板次数。
- 该文件只用于研究层，不参与线上运行。
"""
import argparse
import json
import os
from collections import defaultdict
from datetime import date, timedelta

import psycopg

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "data", "xiaobing-learning-input.json")
INDEX_SRC = os.path.join(ROOT, "data", "dragon-backtest-input.json")

START = date(2025, 6, 1)
END = date(2026, 12, 4)
SIGNAL_START = date(2025, 11, 25)
SIGNAL_END = date(2026, 11, 20)
LIMIT_TOL = 9.5  # 主板 10% 涨停，留一点四舍五入余量


def parse_day(s):
    return date(int(s[:4]), int(s[5:7]), int(s[8:10]))


def d8(v):
    return v.strftime("%Y%m%d") if isinstance(v, date) else str(v)


def f(v):
    return float(v) if v is not None else None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--start', default='', help='K 线起点 YYYY-MM-DD')
    ap.add_argument('--end', default='', help='K 线终点 YYYY-MM-DD')
    ap.add_argument('--signal-start', default='', help='信号日起点 YYYY-MM-DD')
    ap.add_argument('--signal-end', default='', help='信号日终点 YYYY-MM-DD')
    ap.add_argument('--out', default='', help='输出 JSON 路径')
    ap.add_argument('--index', default='', help='指数 JSON 路径（数组 [date,o,c,h,l,vol,amt]）')
    ap.add_argument('--auction-dir', default='', help='竞价快照归档目录（data/live/auction-<date>.json）；留空则不挂竞价量')
    args = ap.parse_args()

    global START, END, SIGNAL_START, SIGNAL_END, OUT, INDEX_SRC
    auction_dir = args.auction_dir
    if args.start:
        START = parse_day(args.start)
    if args.end:
        END = parse_day(args.end)
    if args.signal_start:
        SIGNAL_START = parse_day(args.signal_start)
    if args.signal_end:
        SIGNAL_END = parse_day(args.signal_end)
    if args.out:
        OUT = args.out if os.path.isabs(args.out) else os.path.join(ROOT, args.out)
    if args.index:
        INDEX_SRC = args.index if os.path.isabs(args.index) else os.path.join(ROOT, args.index)

    conn = psycopg.connect(
        host="127.0.0.1", port=5433, dbname="xiaobing",
        user="postgres", password=""
    )
    cur = conn.cursor()

    # 主板非 ST 股票：统一成 6 位代码，和线上 auction.js 的 board 判定一致
    cur.execute("""
        select code, symbol, name
        from stock_basic
        where board = 'main' and coalesce(name, '') not like '%ST%'
    """)
    rows = cur.fetchall()
    sym_of = {r[0]: (r[1] or r[0].split('.')[-1]) for r in rows}
    names = {sym_of[r[0]]: r[2] for r in rows}
    orig_codes = sorted(sym_of)
    codes = sorted(set(sym_of.values()))

    # 所有交易日（用于 nextDate 和信号日）
    cur.execute("select distinct trade_date from daily_bars where trade_date between %s and %s order by 1",
                (START, END))
    all_dates = [r[0] for r in cur.fetchall()]
    next_date = {}
    for i, d in enumerate(all_dates[:-1]):
        next_date[d8(d)] = d8(all_dates[i + 1])

    signal_dates = [d8(d) for d in all_dates if SIGNAL_START <= d <= SIGNAL_END]

    # 取主板非 ST 的日线，范围覆盖信号日前约 6 个月，保证连板计数可用
    print("loading daily bars ...")
    cur.execute("""
        select code, trade_date, o, h, l, c, volume, amount, pct_chg, turn
        from daily_bars
        where code = any(%s) and trade_date between %s and %s
        order by code, trade_date
    """, (orig_codes, START, END))

    bars = defaultdict(list)
    for code, td, o, h, l, c, vol, amt, pct, turn in cur.fetchall():
        bars[sym_of[code]].append([
            d8(td), f(o), f(c), f(h), f(l), int(vol or 0), f(amt)
        ])

    # 每股连续涨停计数 + 当日涨停池
    pools = {d: [] for d in signal_dates}
    lbc_state = {}
    for sym in codes:
        arr = bars.get(sym) or []
        streak = 0
        prev_c = None
        for b in arr:
            td, o, c, h, l, vol, amt = b
            is_lu = False
            if prev_c and c and h and pct_ok(prev_c, c, h):
                is_lu = True
            if is_lu:
                streak += 1
            else:
                streak = 0
            # 只保留信号日当天的涨停记录
            if is_lu and td in pools:
                # 成交额（元）；换手率（%）；流通市值近似 = 成交额 / 换手率
                # 取该日原始行里的 amount / turn
                # 为避免重复扫描，这里从 arr 的附加字段取不到 turn/pct，
                # 用当日成交额和换手在下面单独查一次太慢；直接用 amount 和 0 占位，
                # 后续再补 turn/pct。
                pools[td].append({
                    "code": sym,
                    "name": names.get(sym, sym),
                    "price": c,
                    "changePct": None,  # 后续补
                    "amount": amt,
                    "amountEst": amt,
                    "floatMv": None,    # 后续补
                    "turnover": None,   # 后续补
                    "lbc": streak,
                    "firstTime": None,
                    "lastTime": None,
                    "sealFund": 0,
                    "breakCount": 1 if (l and c and l < c - 0.01) else 0,
                    "sector": None,
                    "reason": None,
                    "thsType": None,
                    "isNew": False,
                })
            prev_c = c

    # 补 changePct / turnover / floatMv：再查一遍信号日原始字段，按 code+date 索引
    print("loading signal-day fields ...")
    cur.execute("""
        select code, trade_date, pct_chg, turn, amount
        from daily_bars
        where code = any(%s) and trade_date between %s and %s
    """, (orig_codes, SIGNAL_START, SIGNAL_END))
    fields = {}
    for code, td, pct, turn, amt in cur.fetchall():
        fields[(sym_of[code], d8(td))] = (f(pct), f(turn), f(amt))

    for d, recs in pools.items():
        for r in recs:
            pct, turn, amt = fields.get((r["code"], d), (None, None, None))
            r["changePct"] = pct
            r["turnover"] = turn
            if amt and turn and turn > 0:
                r["floatMv"] = amt / (turn / 100.0)
            if amt:
                r["amount"] = amt
                r["amountEst"] = amt

    # 挂 9:25 竞价快照（归档目录存在才挂）：信号日 D 的票次日 D1 竞价买入，
    # 取 nextDate[D] 快照里的竞价量/额/换手/竞价额占比；缺快照留 null，不反推。
    auction_index = {}
    if auction_dir and os.path.isdir(auction_dir):
        import glob as _glob
        for f in _glob.glob(os.path.join(auction_dir, 'auction-*.json')):
            base = os.path.basename(f)
            if 'backfill' in base:
                continue
            d = base[len('auction-'):-len('.json')]
            try:
                doc = json.load(open(f, encoding='utf-8'))
                by_code = {str(it.get('code')): it for it in (doc.get('items') or [])}
                auction_index[d] = by_code
            except Exception as e:
                print('竞价快照读取失败', base, repr(e))

    if auction_index:
        attached = 0
        for d, recs in pools.items():
            snap = auction_index.get(next_date.get(d) or d) or auction_index.get(d) or {}
            for r in recs:
                it = snap.get(str(r['code']))
                if not it:
                    continue
                r['aucVol'] = it.get('aucVol')
                r['aucAmt'] = it.get('aucAmt')
                r['aucTurn'] = it.get('aucTurn')
                r['amRatio'] = it.get('amRatio')
                r['aucPrice'] = it.get('aucPrice')
                r['aucGap'] = it.get('gap')
                attached += 1
        print('竞价快照挂载', attached, '笔，归档日', len(auction_index))

    # 指数：优先用命令行指定的数组文件；旧格式自动取 index 字段
    with open(INDEX_SRC, "r", encoding="utf-8") as fh:
        old = json.load(fh)
    index = old if isinstance(old, list) else (old.get("index") or [])

    # 只保留真正出现在涨停池里的股票 K 线，避免 480 天输入膨胀到无法读取
    pool_codes = set()
    for recs in pools.values():
        for r in recs:
            pool_codes.add(r['code'])

    out = {
        "signalDates": signal_dates,
        "nextDate": next_date,
        "pools": pools,
        "klines": {c: bars[c] for c in pool_codes if bars.get(c)},
        "index": index,
        "meta": {
            "source": "PostgreSQL daily_bars",
            "universe": "main board non-ST",
            "start": d8(START),
            "end": d8(END),
            "signalStart": d8(SIGNAL_START),
            "signalEnd": d8(SIGNAL_END),
            "caveat": "日线骨架：仅能还原昨日涨停身份、连板、成交额、换手、市值、开板近似；"
                      "9:25 竞价量/额/换手仅在竞价快照归档覆盖的日期挂载（aucVol/aucAmt/aucTurn/amRatio），"
                      "缺归档留 null；未匹配买量/板块梯队不可还原。",
        },
    }

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    print("writing", OUT)
    with open(OUT, "w", encoding="utf-8") as fh:
        json.dump(out, fh, ensure_ascii=False, separators=(",", ":"))
    print("signalDates", len(signal_dates), "pools", sum(len(v) for v in pools.values()),
          "klines", len(out["klines"]), "index", len(index))
    print("size", os.path.getsize(OUT))


def pct_ok(prev_c, c, h):
    if not prev_c or not c or not h:
        return False
    return c >= h - 0.001 and (c / prev_c - 1) * 100 >= LIMIT_TOL


if __name__ == "__main__":
    main()
