# -*- coding: utf-8 -*-
"""
replay_ledger.py —— 把 12/03 以来「四个人的账」按新口径重算一遍

旧口径的问题：每条记录都按 initial=100000 算股数，等于每天给每个人回满 10 万；
同一天出几只票就各自按比例下单，没有现金池，总仓位能超过本金；跨日还没结算。

新口径（本次重算）：
  - 每人起始 10 万，现金跨日滚动，买卖都落账；
  - 买入：扣成交额 + 佣金万 2.5（最低 5 元）+ 过户费 0.001%；
  - 卖出：回款扣佣金 + 印花税 0.05% + 过户费；
  - 每日建仓预算 = 当前权益 × 战法仓位 ÷ 当天该战法计划只数，且不超过现金；
  - 卖点按各自教材：小冰 D2 收盘；庄主破买入日低点→次日开盘走，否则 D2 收盘；
    周期女王跌破买入日最低价即走，否则 D2 收盘；龙行刺 4% 止损，次日开盘无条件走。
  - 历史成交时间只有分钟（当时没记秒），保留原 recTime，另写 buyTs = 日期 + recTime + ':00'。

用法（在服务器程序目录下执行）：
    python server\\replay_ledger.py            # 重算并写回
    python server\\replay_ledger.py --dry       # 只打印，不写文件
"""
import os
import sys
import json
import glob
import argparse
from datetime import datetime, timedelta

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TRACK_DIR = os.path.join(ROOT, 'data', 'live', 'auto-track')
LEDGER = os.path.join(TRACK_DIR, 'ledger.json')

ACCOUNTS = ('xiaobing', 'zhuangzhu', 'zqnvwang', 'lxs')
BASE_PCT = {'xiaobing': 20, 'zhuangzhu': 30, 'zqnvwang': 30, 'lxs': 30}
INITIAL = 100000.0
FEE = {'commissionRate': 0.00025, 'commissionMin': 5.0,
       'stampRate': 0.0005, 'transferRate': 0.00001}


def r2(x):
    return round(float(x) + 1e-9, 2)


def fee_of(amount, side):
    amt = abs(float(amount))
    comm = max(FEE['commissionMin'], amt * FEE['commissionRate'])
    trans = amt * FEE['transferRate']
    stamp = amt * FEE['stampRate'] if side == 'sell' else 0.0
    return r2(comm + trans + stamp)


def rdate(d):
    return d[:4] + '-' + d[4:6] + '-' + d[6:8]


def load_bars():
    """从 PG 读 daily_bars，做成本地字典 {(code, 'YYYY-MM-DD'): (o,h,l,c)}；PG 不可用则空。"""
    bars = {}
    try:
        sys.path.insert(0, os.path.join(ROOT, 'server'))
        import pg_store
        if not pg_store.available():
            print('[!] PG 不可用，历史日线拿不到：跨日结算只能用账本里已有的成交价')
            return bars
        conn = pg_store.connect()
        cur = conn.cursor()
        cur.execute('select code, trade_date, o, h, l, c from daily_bars '
                    'where trade_date >= %s', (rdate('20261120'),))
        for code, td, o, h, l, c in cur.fetchall():
            key = (str(code).zfill(6), td.strftime('%Y-%m-%d'))
            bars[key] = (float(o), float(h), float(l), float(c))
        conn.close()
        print('[i] 日线 %d 条' % len(bars))
    except Exception as e:
        print('[!] 读 daily_bars 失败：%s' % e)
    return bars


def bar_of(bars, code, ymd):
    return bars.get((str(code).zfill(6), rdate(ymd)))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dry', action='store_true')
    ap.add_argument('--start', default=None, help='起始日 YYYYMMDD（默认最早账本）')
    args = ap.parse_args()

    files = sorted(glob.glob(os.path.join(TRACK_DIR, '2*.json')))
    if not files:
        print('[!] 没有 auto-track 日账本，无法重算')
        return 1
    days = [os.path.basename(f)[:8] for f in files]
    if args.start:
        days = [d for d in days if d >= args.start]
        files = [f for f in files if os.path.basename(f)[:8] in days]
    print('=' * 62)
    print('  四账户资金账本重算  %s → %s  （%d 个交易日）' % (days[0], days[-1], len(days)))
    print('=' * 62)

    bars = load_bars()
    docs = {}
    for f in files:
        d = os.path.basename(f)[:8]
        try:
            with open(f, encoding='utf-8') as fh:
                docs[d] = json.load(fh)
        except Exception as e:
            print('  [warn] %s 读不了：%s' % (d, e))

    led = {'version': 2, 'startDate': days[0], 'initial': INITIAL, 'feeModel': FEE,
           'accounts': {k: {'initial': INITIAL, 'cash': INITIAL, 'realized': 0.0, 'fees': 0.0,
                            'closed': 0, 'wins': 0, 'positions': [], 'updatedAt': None}
                        for k in ACCOUNTS},
           'updatedAt': None, 'replayedAt': datetime.now().isoformat(timespec='seconds')}
    log = []

    def settle(day, acc_key, p):
        """按本人教材判断这一天该不该卖；返回 (price, reason) 或 None"""
        a = led['accounts'][acc_key]
        b = bar_of(bars, p['code'], day)
        if not b:
            return None
        o, h, l, c = b
        later = day > p['buyDate']
        if day == p['buyDate']:
            if l < p.get('buyDayLow', p['buyPrice']):
                p['buyDayLow'] = l
        st = p['strategy']
        if st == 'lxs':
            stop = p.get('planStop')
            if stop:
                if o <= stop:
                    return (o, '开盘已破 4% 止损，开盘价走')
                if l <= stop:
                    return (stop, '盘中触及 4% 止损')
            if later:
                return (o, '次日开盘无条件走')
            return None
        if st == 'zqnvwang':
            if later and p.get('buyDayLow') and l < p['buyDayLow']:
                return (min(o, p['buyDayLow']), '跌破买入日最低价，示弱即走')
            if day >= p.get('sellDate', '99999999'):
                return (c, 'D2 收盘卖')
            return None
        if st == 'zhuangzhu':
            if p.get('weakDate'):
                if day > p['weakDate']:
                    return (o, '收盘确认破买入日最低价，次日开盘走')
                return None
            if later and day >= p.get('sellDate', '99999999'):
                if p.get('buyDayLow') and c < p['buyDayLow']:
                    p['weakDate'] = day
                    return None
                return (c, 'D2 收盘卖')
            return None
        if day >= p.get('sellDate', '99999999'):
            return (c, 'D2 收盘卖')
        return None

    for day in days:
        doc = docs.get(day)
        if not doc:
            continue
        recs = doc.get('records') or []
        # 1) 结算昨日及更早的持仓
        for k in ACCOUNTS:
            a = led['accounts'][k]
            for p in list(a['positions']):
                act = settle(day, k, p)
                if not act:
                    continue
                px, why = act
                amount = r2(p['qty'] * px)
                sfee = fee_of(amount, 'sell')
                gross = r2((px - p['buyPrice']) * p['qty'])
                net = r2(gross - p['buyFee'] - sfee)
                a['cash'] = r2(a['cash'] + amount - sfee)
                a['fees'] = r2(a['fees'] + sfee)
                a['realized'] = r2(a['realized'] + net)
                a['closed'] += 1
                if net > 0:
                    a['wins'] += 1
                a['positions'].remove(p)
                p.update({'closeDate': day, 'closePrice': r2(px), 'closeReason': why,
                          'sellFee': sfee, 'pnlAmount': net, 'pnlGross': gross,
                          'pnlPct': r2((px / p['buyPrice'] - 1) * 100) if p['buyPrice'] else None})
                # 把平仓结论写回「买入那天」的文件，历史页和账本才对得上
                src = docs.get(p.get('sourceDate'))
                if src:
                    for rr in (src.get('records') or []):
                        if rr.get('id') == p.get('id'):
                            rr['status'] = 'closed'
                            rr['closePrice'] = p['closePrice']
                            rr['closeReason'] = why
                            rr['closeDate'] = day
                            rr['pnlAmount'] = net
                            rr['pnlPct'] = p['pnlPct']
                            rr['sellFee'] = sfee
                            break
                log.append('%s 卖 %s %s @%.2f 净%+.0f（%s）' % (day, k, p['name'], px, net, why))

        # 2) 当天计划 → 建仓（按现金，按当天该战法只数分仓）
        for k in ACCOUNTS:
            a = led['accounts'][k]
            mine = [r for r in recs if r.get('strategy') == k
                    and r.get('status') in ('holding', 'closed') and r.get('buyPrice')]
            n = len(mine) or 1
            # 同一天同一策略在现金不够时要有个先来后到：按记录顺序
            for r in mine:
                px = float(r.get('buyPrice') or 0)
                if px <= 0:
                    continue
                eq = a['cash'] + sum(float(p['qty']) * float(p['buyPrice']) for p in a['positions'])
                budget = min(eq * BASE_PCT.get(k, 30) / 100.0 / n, a['cash'])
                qty = 0
                h = int(budget // (px * 100))
                while h >= 1:
                    q = h * 100
                    amt = q * px
                    if amt + fee_of(amt, 'buy') <= budget + 1e-6 and amt + fee_of(amt, 'buy') <= a['cash'] + 1e-6:
                        qty = q
                        break
                    h -= 1
                if qty < 100:
                    r['status'] = 'skipped'
                    r['skipReason'] = '资金不足，买不起 1 手'
                    r['planNote'] = '资金不足（现金 %.0f 元），当日不做' % a['cash']
                    r['qty'] = 0
                    r['pnlAmount'] = None
                    log.append('%s %s %s 资金不足跳过（现金%.0f）' % (day, k, r.get('name'), a['cash']))
                    continue
                amt = r2(qty * px)
                bfee = fee_of(amt, 'buy')
                a['cash'] = r2(a['cash'] - amt - bfee)
                a['fees'] = r2(a['fees'] + bfee)
                rec_time = str(r.get('recTime') or '09:30')
                if len(rec_time) == 4:
                    rec_time = rec_time[:2] + ':' + rec_time[2:]
                p = {
                    'id': r.get('id'), 'strategy': k, 'code': str(r.get('code')),
                    'name': r.get('name'), 'buyDate': day,
                    'buyTs': '%s-%s-%s %s:00' % (day[:4], day[4:6], day[6:8], rec_time),
                    'buyPrice': px, 'qty': qty, 'amount': amt, 'buyFee': bfee,
                    'planStop': r.get('planStop'), 'stopPct': r.get('stopPct'),
                    'sellDate': r.get('sellDate'), 'sourceDate': day,
                    'buyDayLow': r.get('buyDayLow') or px, 'weakDate': None,
                    'planText': r.get('planText') or '',
                }
                bb = bar_of(bars, r.get('code'), day)
                if bb:
                    p['buyDayLow'] = min(p['buyDayLow'], bb[2])
                a['positions'].append(p)
                r['qty'] = qty
                r['amount'] = amt
                r['buyFee'] = bfee
                r['buyTs'] = p['buyTs']
                r['priceSource'] = 'history'
                r['cashAfter'] = a['cash']
                log.append('%s 买 %s %s @%.2f ×%d 费用%.0f 余%.0f' % (day, k, p['name'], px, qty, bfee, a['cash']))

        # 3) 当天已平仓的记录：把新的净盈亏写回
        for r in recs:
            if r.get('status') != 'closed':
                continue
            # 当天开当天平的，用记录自己的 closePrice 重新算净额
            px = float(r.get('closePrice') or 0)
            if px <= 0 or not r.get('qty'):
                continue
            amt = r2(r['qty'] * px)
            sfee = fee_of(amt, 'sell')
            gross = r2((px - float(r['buyPrice'])) * r['qty'])
            net = r2(gross - float(r.get('buyFee') or 0) - sfee)
            r['sellFee'] = sfee
            r['pnlGross'] = gross
            r['pnlAmount'] = net
            r['pnlPct'] = r2(net / (float(r['buyPrice']) * r['qty']) * 100) if r['buyPrice'] else None
            a = led['accounts'][r['strategy']]
            # 当天买入的还挂在 positions 里，这里需要把它结算掉
            for p in list(a['positions']):
                if p['id'] == r.get('id'):
                    amount = r2(p['qty'] * px)
                    a['cash'] = r2(a['cash'] + amount - sfee)
                    a['fees'] = r2(a['fees'] + sfee)
                    a['realized'] = r2(a['realized'] + net)
                    a['closed'] += 1
                    if net > 0:
                        a['wins'] += 1
                    a['positions'].remove(p)

    # 4) 末尾仍持仓的记录：写回数量与成本，状态保持 holding
    for k in ACCOUNTS:
        for p in led['accounts'][k]['positions']:
            src = docs.get(p['sourceDate'])
            if not src:
                continue
            for r in (src.get('records') or []):
                if r.get('id') == p['id']:
                    r['qty'] = p['qty']
                    r['amount'] = p['amount']
                    r['buyFee'] = p['buyFee']
                    r['buyTs'] = p['buyTs']
                    r['priceSource'] = 'history'

    print()
    for k in ACCOUNTS:
        a = led['accounts'][k]
        mv = sum(float(p['qty']) * float(p['buyPrice']) for p in a['positions'])
        print('  %-10s 现金 %10.0f  持仓成本 %9.0f  账面 %10.0f  已实现净 %+9.0f  费用 %6.0f  结算 %d 笔 胜 %d'
              % (k, a['cash'], mv, a['cash'] + mv, a['realized'], a['fees'], a['closed'], a['wins']))
    print()
    print('  动作 %d 条，前 12 条：' % len(log))
    for line in log[:12]:
        print('    ' + line)

    if args.dry:
        print('\n[dry] 未写文件')
        return 0

    # 备份 + 写回
    stamp = datetime.now().strftime('%Y%m%d-%H%M%S')
    bdir = os.path.join(TRACK_DIR, 'backup-before-ledger-' + stamp)
    os.makedirs(bdir, exist_ok=True)
    for f in files:
        with open(f, encoding='utf-8') as fh:
            raw = fh.read()
        with open(os.path.join(bdir, os.path.basename(f)), 'w', encoding='utf-8') as fh:
            fh.write(raw)
    for d, doc in docs.items():
        doc['ledgerVersion'] = 2
        with open(os.path.join(TRACK_DIR, d + '.json'), 'w', encoding='utf-8') as fh:
            json.dump(doc, fh, ensure_ascii=False, indent=1)
    led['updatedAt'] = datetime.now().isoformat(timespec='seconds')
    with open(LEDGER, 'w', encoding='utf-8') as fh:
        json.dump(led, fh, ensure_ascii=False, indent=1)
    print('\n[i] 已写回 %d 个日账本 + ledger.json（原文件备份在 %s）'
          % (len(docs), os.path.basename(bdir)))
    return 0


if __name__ == '__main__':
    sys.exit(main())
