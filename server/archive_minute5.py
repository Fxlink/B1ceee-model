# -*- coding: utf-8 -*-
"""5 分钟 K 每日归档（2026-12-18）

背景：卖点规则（分时均价线/VWAP 乖离、三笔减仓波浪、5 分钟量能背离）需要分钟数据。
历史全量分钟 K 在免费公开源拿不到（东财重置、网易 DNS/502、通达信协议返回空、
腾讯仅当日），故采取与竞价量快照同一策略：**从当天起往前攒样本**，收盘后落盘。

归档范围（只覆盖系统已跟踪的票，不全市场落盘，避免体积膨胀）：
  1) 当日冻结竞价快照 `data/live/auction-<date>.json` 的推荐票；
  2) 自动跟踪账本 `data/live/auto-track/*.json`：当日记录 + 仍在持仓的携带仓；
  3) 实盘持仓 `data/live/holdings.json` 的 open 仓位。

落盘：`data/live/minute-5/<YYYYMMDD>.json`
  stocks[code] = { code, name, bars, vwap, close, biasClosePct, biasHighPct,
                   biasLowPct, volSecondRatio, barsCount, incomplete }
  - vwap          当日累计成交额 / 累计成交量（新浪分钟线自带 amount，可精确算，非估算）
  - biasClosePct  收盘相对 VWAP 乖离 %；biasHigh/LowPct 盘中最高/最低乖离 %
  - volSecondRatio 后半日均量 / 前半日均量（≤1 为缩量，背离参考，不作否决）
  - barsCount < 46 标 incomplete（盘中或数据残缺）

口径铁律：取不到就留 None，不填 0、不反推；分钟样本不足前，相关规则不进过滤器。

运行：
  python server/archive_minute5.py [--date 20261218] [--force]
"""
import argparse
import json
import os
import sys
import time
from datetime import datetime, timedelta
from urllib.request import Request, urlopen

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LIVE_DIR = os.path.join(ROOT, 'data', 'live')
MIN5_DIR = os.path.join(LIVE_DIR, 'minute-5')

# 5 分钟 K：全天 48 根（240 分钟 / 5），允许缺 2 根
MIN5_BARS_FULL = 46


def _load_json(path):
    try:
        with open(path, 'r', encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return None


def _valid_code(code):
    return isinstance(code, str) and len(code) == 6 and code.isdigit()


def sina_symbol(code):
    return ('sh' if code[0] == '6' else 'sz') + code


def fetch_sina_minute5(code, datalen=1000):
    """新浪 5 分钟 K。返回最近 datalen 根（约 20 个交易日），字段 OHLC+量+额。"""
    sym = sina_symbol(code)
    url = ('https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData'
           '?symbol=%s&scale=5&ma=no&datalen=%d' % (sym, datalen))
    req = Request(url, headers={'User-Agent': 'Mozilla/5.0',
                                'Referer': 'https://finance.sina.com.cn/'})
    rows = json.loads(urlopen(req, timeout=10).read().decode('utf-8')) or []
    out = []
    for r in rows:
        if not r.get('day'):
            continue
        try:
            out.append({
                'day': r['day'],
                'open': float(r['open']),
                'high': float(r['high']),
                'low': float(r['low']),
                'close': float(r['close']),
                'volume': float(r['volume']),
                'amount': float(r.get('amount') or 0) or None,
            })
        except (TypeError, ValueError):
            continue
    return out


def derive_metrics(bars):
    """纯函数：由 5 分钟 K 派生 VWAP 与乖离/量能指标。bars 已按时间升序。"""
    if not bars:
        return None
    vols = [b['volume'] for b in bars]
    amts = [b['amount'] for b in bars if b['amount'] is not None]
    total_vol = sum(vols)
    vwap = (sum(amts) / total_vol) if total_vol > 0 and amts else None

    close = bars[-1]['close']
    highs = [b['high'] for b in bars]
    lows = [b['low'] for b in bars]

    def _bias(price):
        if vwap is None or vwap <= 0:
            return None
        return round((price / vwap - 1) * 100, 3)

    half = len(bars) // 2
    first_avg = sum(vols[:half]) / half if half > 0 else None
    second_avg = sum(vols[half:]) / (len(bars) - half) if (len(bars) - half) > 0 else None
    vol_second_ratio = None
    if first_avg and first_avg > 0 and second_avg is not None:
        vol_second_ratio = round(second_avg / first_avg, 3)

    return {
        'vwap': round(vwap, 3) if vwap is not None else None,
        'close': close,
        'biasClosePct': _bias(close),
        'biasHighPct': _bias(max(highs)),
        'biasLowPct': _bias(min(lows)),
        'volSecondRatio': vol_second_ratio,
        'barsCount': len(bars),
        'incomplete': len(bars) < MIN5_BARS_FULL,
    }


def collect_codes(auction_date):
    """汇总归档票集合：code -> name。"""
    pool = {}

    # 1) 当日冻结竞价快照
    auc = _load_json(os.path.join(LIVE_DIR, 'auction-%s.json' % auction_date)) or {}
    for it in (auc.get('items') or []):
        c = it.get('code')
        if _valid_code(c):
            pool[c] = it.get('name') or pool.get(c)

    # 2) 自动跟踪账本：当日记录 + 仍持仓的携带仓
    at_dir = os.path.join(LIVE_DIR, 'auto-track')
    if os.path.isdir(at_dir):
        for fn in os.listdir(at_dir):
            if not fn.endswith('.json'):
                continue
            recs = _load_json(os.path.join(at_dir, fn)) or {}
            if isinstance(recs, dict):
                recs = recs.get('records') or []
            for r in recs:
                c = r.get('code')
                if not _valid_code(c):
                    continue
                if r.get('date') == auction_date or r.get('status') == 'holding':
                    pool[c] = r.get('name') or pool.get(c)

    # 3) 实盘持仓 open 仓位
    hold = _load_json(os.path.join(LIVE_DIR, 'holdings.json')) or {}
    for h in (hold.get('holdings') or []):
        c = h.get('code')
        if _valid_code(c) and h.get('status', 'open') == 'open':
            pool[c] = h.get('name') or pool.get(c)

    return pool


def _norm_date(s):
    """归一化为 YYYYMMDD；无法解析返回 None。"""
    if not s:
        return None
    s = str(s).replace('-', '').replace('/', '')[:8]
    return s if len(s) == 8 and s.isdigit() else None


def collect_backfill_targets(include_auction=False):
    """回填目标：账本买卖日 + 实盘持仓日（默认）；include_auction 时再并入竞价候选池。

    code -> {name, dates:set}。竞价快照无评级字段、含全市场扫描池，默认不拉以免限流。
    """
    pool = {}

    def add(code, name, d):
        if not _valid_code(code):
            return
        t = pool.setdefault(code, {'name': name, 'dates': set()})
        if name and not t['name']:
            t['name'] = name
        d = _norm_date(d)
        if d:
            t['dates'].add(d)

    # 1) 自动跟踪账本：买入日 / 卖出日 / 记录日
    at_dir = os.path.join(LIVE_DIR, 'auto-track')
    if os.path.isdir(at_dir):
        for fn in os.listdir(at_dir):
            if not fn.endswith('.json'):
                continue
            recs = _load_json(os.path.join(at_dir, fn)) or {}
            if isinstance(recs, dict):
                recs = recs.get('records') or []
            for r in recs:
                add(r.get('code'), r.get('name'), r.get('date'))
                add(r.get('code'), r.get('name'), r.get('buyDate'))
                add(r.get('code'), r.get('name'), r.get('sellDate'))

    # 2) 实盘持仓 open 仓位的买入日
    hold = _load_json(os.path.join(LIVE_DIR, 'holdings.json')) or {}
    for h in (hold.get('holdings') or []):
        add(h.get('code'), h.get('name'), h.get('buyAt') or h.get('addedAt'))

    # 3) 可选：历史/当日竞价候选池（含 auction-backfill-*.json）
    if include_auction and os.path.isdir(LIVE_DIR):
        for fn in os.listdir(LIVE_DIR):
            if not (fn.startswith('auction-') and fn.endswith('.json')):
                continue
            stem = fn[len('auction-'):-5]
            if stem.startswith('backfill-'):
                stem = stem[len('backfill-'):]
            d = _norm_date(stem)
            data = _load_json(os.path.join(LIVE_DIR, fn)) or {}
            items = data.get('items') or data.get('picks') or []
            for it in items:
                add(it.get('code'), it.get('name'), d)

    return pool


def _merge_stock(date, code, name, bars, metrics, force):
    """把一只票并入当日归档文件；已存在且非 force 则跳过。"""
    os.makedirs(MIN5_DIR, exist_ok=True)
    out_path = os.path.join(MIN5_DIR, '%s.json' % date)
    payload = _load_json(out_path) or {'date': date, 'stocks': {}, 'missing': []}
    stocks = payload.setdefault('stocks', {})
    if code in stocks and not force:
        return False
    stocks[code] = {'code': code, 'name': name, 'bars': bars, **metrics}
    payload.setdefault('source', '新浪5分钟K（OHLC+量+额）；VWAP=累计成交额/累计成交量')
    payload['frozenAt'] = time.strftime('%Y-%m-%d %H:%M:%S')
    with open(out_path, 'w', encoding='utf-8') as f:
        json.dump(payload, f, ensure_ascii=False)
    return True


def backfill(days=20, force=False, include_auction=False):
    """回填近 N 个自然日内账本/持仓票的 5 分钟样本。每票只拉一次、按日分组落盘。"""
    os.makedirs(MIN5_DIR, exist_ok=True)
    targets = collect_backfill_targets(include_auction=include_auction)
    cutoff = (datetime.now() - timedelta(days=max(days, 1))).strftime('%Y%m%d')
    written = {}
    skipped = []

    for code, t in targets.items():
        try:
            bars_all = fetch_sina_minute5(code)
        except Exception as e:
            skipped.append(code)
            print('[minute5] 回填 %s 取分钟K失败：%s' % (code, e))
            continue
        by_date = {}
        for b in bars_all:
            by_date.setdefault(b['day'][:10].replace('-', ''), []).append(b)

        for d in sorted(t['dates']):
            if d < cutoff:
                continue
            bars = by_date.get(d)
            if not bars:
                continue
            bars = sorted(bars, key=lambda x: x['day'])
            metrics = derive_metrics(bars)
            if _merge_stock(d, code, t['name'], bars, metrics, force):
                written.setdefault(d, []).append(code)

    return written, skipped


def archive_date(auction_date=None, force=False):
    """归档指定交易日；返回 (文件路径, 汇总 dict)。"""
    if auction_date is None:
        auction_date = time.strftime('%Y%m%d')
    date_iso = '%s-%s-%s' % (auction_date[:4], auction_date[4:6], auction_date[6:8])

    os.makedirs(MIN5_DIR, exist_ok=True)
    out_path = os.path.join(MIN5_DIR, '%s.json' % auction_date)
    if os.path.exists(out_path) and not force:
        with open(out_path, 'r', encoding='utf-8') as f:
            return out_path, json.load(f)

    pool = collect_codes(auction_date)
    stocks = {}
    missing = []
    for code, name in pool.items():
        try:
            bars_all = fetch_sina_minute5(code)
            bars = [b for b in bars_all if b['day'][:10] == date_iso]
            if not bars:
                missing.append(code)
                continue
            metrics = derive_metrics(bars)
            stocks[code] = {
                'code': code,
                'name': name,
                'bars': bars,
                **metrics,
            }
        except Exception as e:
            missing.append(code)
            print('[minute5] %s 取分钟K失败：%s' % (code, e))

    payload = {
        'date': auction_date,
        'frozenAt': time.strftime('%Y-%m-%d %H:%M:%S'),
        'source': '新浪5分钟K（OHLC+量+额）；VWAP=累计成交额/累计成交量',
        'scope': ['auction', 'holding', 'settled'],
        'stocks': stocks,
        'missing': missing,
    }
    with open(out_path, 'w', encoding='utf-8') as f:
        json.dump(payload, f, ensure_ascii=False)
    return out_path, payload


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--date', help='交易日 YYYYMMDD，默认今天')
    ap.add_argument('--backfill', type=int, default=0,
                    help='回填近 N 个自然日账本/持仓票的分钟样本')
    ap.add_argument('--include-auction', action='store_true',
                    help='回填时一并拉取竞价候选池（票量大，慎用）')
    ap.add_argument('--force', action='store_true', help='覆盖已有归档')
    args = ap.parse_args()

    if args.backfill > 0:
        written, skipped = backfill(days=args.backfill, force=args.force,
                                    include_auction=args.include_auction)
        total = sum(len(v) for v in written.values())
        print('[minute5] 回填完成：%d 票日，覆盖 %d 个交易日，失败 %d 只 -> %s'
              % (total, len(written), len(skipped), MIN5_DIR))
        for d in sorted(written):
            print('  %s: %d 只' % (d, len(written[d])))
    else:
        path, payload = archive_date(args.date, force=args.force)
        stocks = payload.get('stocks') or {}
        print('[minute5] 归档 %s：%d 只，缺 %d 只 -> %s'
              % (payload.get('date'), len(stocks), len(payload.get('missing') or []), path))


if __name__ == '__main__':
    main()
