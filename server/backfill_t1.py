# -*- coding: utf-8 -*-
"""
backfill_t1.py —— 回补修正 3 笔历史 T+0（龙行刺买入当日误触发止损卖出）

背景：
  2026-12-08/09/10 龙行刺有 3 笔在买入当日就按 4% 止损平掉，违反 A 股 T+1
  （当日买入次日才能卖）。T+1 硬门槛上线后，把这 3 笔按「次日」口径重算：
    - 当日不卖；次日按选定口径成交。
  口径：
    --mode open  次日开盘价无条件走（默认，与页面文案一致）
    --mode stop  开盘已破止损→开盘价；次日盘中破止损→止损价；否则开盘价

落点（在服务器程序目录运行，本地 JSON 与 PG 一起改）：
  1. data/live/auto-track/ledger.json：lxs 现金 / 已实现 / 手续费按差额重算
  2. data/live/auto-track/<买入日>.json：三条记录的卖出价 / 盈亏 / 原因 / 时间
  3. PG auto_track 表：按日镜像回写（与本地 JSON 保持一致）

安全：
  - 写回前自动备份 ledger 与涉及的日账本到 backup-before-t1-<时间戳>/
  - 默认 --dry 只打印对照，不写任何文件；确认后加 --apply 才落盘

用法：
  python server/backfill_t1.py --dry                 # 预览两种/当前口径对照
  python server/backfill_t1.py --apply --mode open   # 按次日开盘价回补
  python server/backfill_t1.py --apply --mode stop   # 按止损口径回补

说明：
  系统已有 `replay_ledger.py` 可按 T+1 口径全量重放四人账本（聚合与明细一起
  重算、口径自洽）。本脚本只对这 3 笔做单笔差额微调，保留其余账本不动，适用于
  “不想全量重放、仅修正这三笔”的场景；若全量重放更符合预期，优先跑 replay。
"""
import os
import sys
import json
import glob
import shutil
import argparse
import datetime

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TRACK_DIR = os.path.join(ROOT, 'data', 'live', 'auto-track')
LEDGER = os.path.join(TRACK_DIR, 'ledger.json')

FEE = {'commissionRate': 0.00025, 'commissionMin': 5.0,
       'stampRate': 0.0005, 'transferRate': 0.00001}

# 三笔目标：code / 名称 / 买入日 / 次日(sellDate) / 4% 止损线
TARGETS = [
    dict(code='600059', name='古越龙山', buyDate='20261208', sellDate='20261209', planStop=8.64),
    dict(code='000547', name='航天发展', buyDate='20261209', sellDate='20261210', planStop=11.37),
    dict(code='603929', name='亚翔集成', buyDate='20261210', sellDate='20261211', planStop=92.98),
]


def r2(x):
    return round(float(x) + 1e-9, 2)


def fee_of(amount, side):
    amt = abs(float(amount))
    comm = max(FEE['commissionMin'], amt * FEE['commissionRate'])
    trans = amt * FEE['transferRate']
    stamp = amt * FEE['stampRate'] if side == 'sell' else 0
    return r2(comm + trans + stamp)


# ---------------- 次日行情：优先 PG daily_bars，兜底本机 /api/kline ----------------

def load_bars_pg():
    bars = {}
    try:
        sys.path.insert(0, os.path.join(ROOT, 'server'))
        import pg_store
        if not pg_store.available():
            return bars
        conn = pg_store.connect()
        cur = conn.cursor()
        cur.execute("select code, trade_date, o, h, l, c from daily_bars "
                    "where trade_date >= '2026-12-01'")
        for code, td, o, h, l, c in cur.fetchall():
            key = (str(code).zfill(6), str(td)[:10])
            bars[key] = (float(o), float(h), float(l), float(c))
        conn.close()
    except Exception as e:
        print('[!] 读 PG daily_bars 失败：%s' % e)
    return bars


def bar_http(code, ymd):
    import urllib.request
    d = '%s-%s-%s' % (ymd[:4], ymd[4:6], ymd[6:8])
    try:
        with urllib.request.urlopen('http://127.0.0.1:8765/api/kline?code=%s&n=15' % code, timeout=10) as r:
            rows = json.loads(r.read().decode('utf-8')).get('data', [])
        for row in rows:
            if str(row.get('date', '')).replace('-', '') == ymd:
                return (float(row['open']), float(row['high']),
                        float(row['low']), float(row['close']))
    except Exception as e:
        print('[!] kline 取 %s %s 失败：%s' % (code, d, e))
    return None


def decide_price(bar, stop, mode):
    """返回 (成交价, 原因)。mode=open 一律开盘；mode=stop 按止损优先。"""
    o, h, l, c = bar
    if mode == 'stop':
        if o <= stop + 1e-6:
            return o, '开盘已破 4% 止损，开盘价走（T+1 次日执行）'
        if l <= stop + 1e-6:
            return stop, '次日盘中触及 4% 止损（T+1 次日执行）'
    return o, '次日开盘无条件走（T+1）'


def load_json(path, default):
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return default


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--apply', action='store_true', help='写回（默认 dry 只预览）')
    ap.add_argument('--mode', choices=('open', 'stop'), default='open',
                    help='次日成交价口径：open=开盘无条件走（默认）；stop=破止损按止损价')
    args = ap.parse_args()

    bars_pg = load_bars_pg()
    led = load_json(LEDGER, None)
    if not led or 'accounts' not in led:
        print('[!] 未找到跨日账本 %s，无法回补' % LEDGER)
        return 1

    # 读三天日账本，建 (code,buyDate) -> record 索引
    docs = {}
    for t in TARGETS:
        p = os.path.join(TRACK_DIR, t['buyDate'] + '.json')
        docs[t['buyDate']] = load_json(p, {'records': []})

    lxs = led['accounts'].get('lxs') or {}
    print('=' * 72)
    print('  龙行刺 T+1 回补预览  口径=%s  %s' % (args.mode, '写回' if args.apply else 'dry'))
    print('  回补前：现金 %.2f 已实现 %.2f 费用 %.2f 结算 %d 胜 %d' % (
        lxs.get('cash', 0), lxs.get('realized', 0), lxs.get('fees', 0),
        lxs.get('closed', 0), lxs.get('wins', 0)))
    print('=' * 72)

    deltas = {'cash': 0.0, 'realized': 0.0, 'fees': 0.0}
    plan = []  # 待写回明细
    for t in TARGETS:
        doc = docs[t['buyDate']]
        rec = next((r for r in doc.get('records', [])
                    if r.get('strategy') == 'lxs' and str(r.get('code')) == t['code']
                    and str(r.get('buyDate')) == t['buyDate']), None)
        if not rec:
            print('  [warn] 未找到 %s %s 的记录，跳过' % (t['code'], t['name']))
            continue
        buy_price = float(rec['buyPrice'])
        qty = int(rec['qty'])
        buy_fee = float(rec.get('buyFee') or 0)
        old_close = float(rec.get('closePrice') or 0)
        old_net = float(rec.get('pnlAmount') or 0)
        old_sell_fee = float(rec.get('sellFee') or 0)

        bar = bars_pg.get((t['code'], '%s-%s-%s' % (t['sellDate'][:4], t['sellDate'][4:6], t['sellDate'][6:8])))
        if bar is None:
            bar = bar_http(t['code'], t['sellDate'])
        if bar is None:
            print('  [warn] %s 次日 %s 无日线，跳过' % (t['name'], t['sellDate']))
            continue

        new_px, reason = decide_price(bar, t['planStop'], args.mode)
        new_amount = r2(qty * new_px)
        new_sell_fee = fee_of(new_amount, 'sell')
        gross = r2((new_px - buy_price) * qty)
        new_net = r2(gross - buy_fee - new_sell_fee)

        old_amount = r2(qty * old_close)
        d_cash = r2(new_amount - new_sell_fee) - r2(old_amount - old_sell_fee)
        d_real = r2(new_net - old_net)
        d_fee = r2(new_sell_fee - old_sell_fee)
        deltas['cash'] += d_cash
        deltas['realized'] += d_real
        deltas['fees'] += d_fee

        print('  %s %s 买 %.2f×%d' % (t['code'], t['name'], buy_price, qty))
        print('    旧：卖 %.2f 净 %+.2f  ｜ 新：次日 %s 开 %.2f 卖 %.2f 净 %+.2f' % (
            old_close, old_net, t['sellDate'], bar[0], new_px, new_net))
        print('    差额：现金 %+.2f 已实现 %+.2f 费用 %+.2f' % (d_cash, d_real, d_fee))

        plan.append(dict(rec=rec, new_px=new_px, new_amount=new_amount,
                         new_sell_fee=new_sell_fee, new_net=new_net, gross=gross,
                         reason=reason, sellDate=t['sellDate'], buy_fee=buy_fee))

    if not plan:
        print('[!] 没有可回补的记录')
        return 1

    new_cash = r2(lxs.get('cash', 0) + deltas['cash'])
    new_real = r2(lxs.get('realized', 0) + deltas['realized'])
    new_fees = r2(lxs.get('fees', 0) + deltas['fees'])
    print('-' * 72)
    print('  回补后：现金 %.2f 已实现 %.2f 费用 %.2f（结算/胜场不变）' % (new_cash, new_real, new_fees))

    if not args.apply:
        print('\n[dry] 未写任何文件。确认后加 --apply 落盘。')
        return 0

    # 备份
    stamp = datetime.datetime.now().strftime('%Y%m%d-%H%M%S')
    bdir = os.path.join(TRACK_DIR, 'backup-before-t1-' + stamp)
    os.makedirs(bdir, exist_ok=True)
    shutil.copy2(LEDGER, os.path.join(bdir, 'ledger.json'))
    for t in TARGETS:
        src = os.path.join(TRACK_DIR, t['buyDate'] + '.json')
        if os.path.exists(src):
            shutil.copy2(src, os.path.join(bdir, t['buyDate'] + '.json'))

    # 更新 ledger 聚合
    lxs['cash'] = new_cash
    lxs['realized'] = new_real
    lxs['fees'] = new_fees
    lxs['updatedAt'] = datetime.datetime.now().isoformat(timespec='seconds')

    # 更新日账本记录
    for p in plan:
        rec = p['rec']
        rec['closePrice'] = p['new_px']
        rec['closeReason'] = p['reason']
        rec['sellFee'] = p['new_sell_fee']
        rec['pnlAmount'] = p['new_net']
        rec['pnlGross'] = p['gross']
        rec['pnlPct'] = r2((p['new_px'] / float(rec['buyPrice']) - 1) * 100) if rec.get('buyPrice') else None
        rec['closeDate'] = p['sellDate']
        # 次日 09:30（UTC+8）成交时间
        rec['closedAt'] = datetime.datetime.strptime(
            p['sellDate'] + ' 09:30', '%Y%m%d %H:%M').isoformat() + '+08:00'

    # 写回本地 JSON
    with open(LEDGER, 'w', encoding='utf-8') as f:
        json.dump(led, f, ensure_ascii=False, indent=1)
    for t in TARGETS:
        doc = docs[t['buyDate']]
        with open(os.path.join(TRACK_DIR, t['buyDate'] + '.json'), 'w', encoding='utf-8') as f:
            json.dump(doc, f, ensure_ascii=False, indent=1)

    # 镜像回写 PG
    try:
        sys.path.insert(0, os.path.join(ROOT, 'server'))
        import pg_store
        if pg_store.available():
            for t in TARGETS:
                pg_store.auto_track_set(t['buyDate'], docs[t['buyDate']])
            print('[i] 已镜像回写 PG auto_track')
    except Exception as e:
        print('[warn] PG 镜像失败（本地 JSON 已更新）：%s' % e)

    print('[i] 回补完成，备份在 %s' % os.path.basename(bdir))
    return 0


if __name__ == '__main__':
    sys.exit(main())
