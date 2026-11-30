# -*- coding: utf-8 -*-
"""
抓取龙轩龙战法回测所需的逐日历史数据。

数据源：
  - 个股涨停池：同花顺 data.10jqka.com.cn（支持按日期回溯近一年，字段与东财一致）
  - 日 K 线：东方财富 push2his（前复权，含成交额）
  - 交易日历：东财上证指数日 K

输出：data/dragon-backtest-input.json
    {
      "generatedAt": ..., "dates": [信号日...], "nextDate": {信号日: 次日},
      "pools": {日期: [涨停股记录...]}, "klines": {code: [[date,o,c,h,l,vol,amount],...]}
    }

用法：
    python server/fetch_dragon_history.py --days 120
    python server/fetch_dragon_history.py --days 120 --no-klines   # 只更新池子
"""
import os, sys, json, time, gzip, argparse
from urllib.request import Request, urlopen
from urllib.error import HTTPError, URLError

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE_DIR = os.path.join(ROOT, 'data', '_bt_cache')
POOL_DIR = os.path.join(CACHE_DIR, 'pools')
KLINE_DIR = os.path.join(CACHE_DIR, 'klines')
OUT_FILE = os.path.join(ROOT, 'data', 'dragon-backtest-input.json')

THS_FIELDS = ('199112,10,9001,330323,330324,330325,9002,330329,'
              '133971,133970,1968584,3475914,9003,9004')

UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'


def _get(url, referer, timeout=20, retry=3):
    last = None
    for i in range(retry):
        try:
            req = Request(url, headers={
                'User-Agent': UA,
                'Referer': referer,
                'Accept-Encoding': 'gzip',
                'Accept': '*/*',
            })
            r = urlopen(req, timeout=timeout)
            raw = r.read()
            if r.headers.get('Content-Encoding') == 'gzip':
                raw = gzip.decompress(raw)
            txt = raw.decode('utf-8', errors='ignore')
            if not txt.strip():
                raise ValueError('empty response')
            return txt
        except (HTTPError, URLError, ValueError, OSError) as e:
            last = e
            time.sleep(0.8 * (i + 1))
    raise last


# ---------------- 交易日历 ----------------

def sina_kline(symbol, datalen=260):
    """新浪日 K（前复权）：symbol 形如 sh600000 / sz000001 / sh000001。
    返回 [[YYYYMMDD, open, close, high, low, volume(股), amount(估算)], ...]
    新浪不返回成交额，用 均价×成交量 估算（对 601188 实测误差约 2%）。"""
    url = ('https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/'
           'CN_MarketData.getKLineData?symbol=%s&scale=240&ma=no&datalen=%d'
           % (symbol, datalen))
    txt = _get(url, 'https://finance.sina.com.cn/')
    arr = json.loads(txt) if txt.strip().startswith('[') else []
    out = []
    for x in arr:
        try:
            o = float(x['open']); c = float(x['close'])
            h = float(x['high']); l = float(x['low']); v = float(x['volume'])
        except (KeyError, TypeError, ValueError):
            continue
        amt = v * (h + l + c) / 3.0
        out.append([x['day'].replace('-', ''), o, c, h, l, v, amt])
    return out


def trading_calendar():
    """从上证指数日 K 取交易日序列。"""
    kl = sina_kline('sh000001', 260)
    return [r[0] for r in kl]


# ---------------- 同花顺涨停池 ----------------

def fetch_ths_pool(date):
    """取某日全部涨停股（分页，每页上限 200）。"""
    out, page, total = [], 1, None
    while True:
        url = ('https://data.10jqka.com.cn/dataapi/limit_up/limit_up_pool'
               '?page=%d&limit=200&field=%s&filter=HS,GEM2STAR'
               '&order_field=330324&order_type=0&date=%s' % (page, THS_FIELDS, date))
        txt = _get(url, 'https://data.10jqka.com.cn/')
        j = json.loads(txt)
        if j.get('status_code') != 0:
            raise ValueError('ths status %s %s' % (j.get('status_code'), j.get('status_msg')))
        d = j.get('data') or {}
        pg = d.get('page') or {}
        total = pg.get('total') or 0
        info = d.get('info') or []
        out.extend(info)
        if len(out) >= total or len(info) < 200 or page >= 5:
            break
        page += 1
        time.sleep(0.4)
    return total, out


def ts_hhmmss(ts):
    """首封/最后封板时间戳 -> 'HH:MM:SS'（东八区），与线上 _fmt_time 输出格式一致。"""
    if not ts:
        return None
    try:
        t = time.gmtime(int(ts) + 8 * 3600)
    except (TypeError, ValueError):
        return None
    return time.strftime('%H:%M:%S', t)


def parse_lbc(high_days):
    """'首板'->1, '2天2板'->2, '5天3板'->1（非连续，按首板计）"""
    s = str(high_days or '')
    if not s or s == '首板':
        return 1
    import re
    m = re.match(r'^(\d+)天(\d+)板$', s)
    if m:
        d, n = int(m.group(1)), int(m.group(2))
        return n if d == n else 1
    m = re.match(r'^(\d+)连板$', s)
    if m:
        return int(m.group(1))
    m = re.match(r'^(\d+)板$', s)
    if m:
        return int(m.group(1))
    return 1


def normalize(date, items):
    """同花顺记录 -> 龙轩引擎使用的字段。"""
    out = []
    for x in items:
        try:
            code = str(x.get('code') or '')
            if len(code) != 6:
                continue
            cv = float(x.get('currency_value') or 0)
            to = float(x.get('turnover_rate') or 0)
            out.append({
                'code': code,
                'name': x.get('name') or '',
                'price': float(x.get('latest') or 0),
                'changePct': float(x.get('change_rate') or 0),
                'amount': None,                      # 稍后用日 K 成交额回填
                'amountEst': cv * to / 100.0,        # 流通市值 × 换手 估算
                'floatMv': cv,
                'turnover': to,
                'lbc': parse_lbc(x.get('high_days')),
                'firstTime': ts_hhmmss(x.get('first_limit_up_time')),
                'lastTime': ts_hhmmss(x.get('last_limit_up_time')),
                'sealFund': float(x.get('order_amount') or 0),
                'breakCount': int(x.get('open_num') or 0),
                'sector': None,                      # 同花顺无行业字段，热量匹配本回测不启用
                'reason': x.get('reason_type') or '',
                'thsType': x.get('limit_up_type') or '',
                'isNew': int(x.get('is_new') or 0),
            })
        except (TypeError, ValueError, AttributeError):
            continue
    return out


# ---------------- 个股日 K ----------------

def secid(code):
    return ('1.' if code[0] in '69' else '0.') + code


def sina_symbol(code):
    return ('sh' if code[0] in '69' else 'sz') + code


def fetch_kline(code, lmt=260):
    """优先新浪；失败时退回东财日 K（含真实成交额）。"""
    try:
        kl = sina_kline(sina_symbol(code), lmt)
        if kl:
            return kl
    except Exception:
        pass
    url = ('https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=%s'
           '&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58'
           '&klt=101&fqt=1&end=20500101&lmt=%d' % (secid(code), lmt))
    j = json.loads(_get(url, 'https://quote.eastmoney.com/'))
    kl = (j.get('data') or {}).get('klines') or []
    out = []
    for row in kl:
        p = row.split(',')
        try:
            out.append([p[0].replace('-', ''), float(p[1]), float(p[2]),
                        float(p[3]), float(p[4]), float(p[5]), float(p[6])])
        except (IndexError, ValueError):
            continue
    return out


# ---------------- 主流程 ----------------

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--days', type=int, default=120, help='信号日数量（交易日）')
    ap.add_argument('--end', type=str, default='', help='信号日截止（YYYYMMDD，默认取日历倒数第二个交易日）')
    ap.add_argument('--no-klines', action='store_true')
    ap.add_argument('--max-stocks', type=int, default=0, help='调试用：限制抓取小冰数')
    args = ap.parse_args()

    for d in (CACHE_DIR, POOL_DIR, KLINE_DIR):
        os.makedirs(d, exist_ok=True)

    cal = trading_calendar()
    if not cal:
        sys.exit('交易日历获取失败')
    # 信号日需要 T+1，故丢掉最后一个交易日
    signal_all = cal[:-1]
    if args.end:
        signal_all = [d for d in signal_all if d <= args.end.replace('-', '')]
    signal_dates = signal_all[-args.days:]
    next_date = {}
    for d in signal_dates:
        i = cal.index(d)
        next_date[d] = cal[i + 1] if i + 1 < len(cal) else None

    print('信号日 %d 个：%s ~ %s' % (len(signal_dates), signal_dates[0], signal_dates[-1]))
    print('首日次日=%s  末日次日=%s' % (next_date[signal_dates[0]], next_date[signal_dates[-1]]))

    # 1) 抓池子
    pools = {}
    for i, d in enumerate(signal_dates, 1):
        fp = os.path.join(POOL_DIR, d + '.json')
        if os.path.exists(fp):
            with open(fp, encoding='utf-8') as f:
                pools[d] = json.load(f)
            continue
        try:
            total, items = fetch_ths_pool(d)
            rec = normalize(d, items)
            with open(fp, 'w', encoding='utf-8') as f:
                json.dump(rec, f, ensure_ascii=False)
            pools[d] = rec
            print('  [%d/%d] %s 涨停 %s 只，主板 %d 只' % (
                i, len(signal_dates), d, total,
                sum(1 for x in rec if x['code'][:2] in ('60', '00'))))
        except Exception as e:
            print('  [%d/%d] %s 抓取失败：%s' % (i, len(signal_dates), d, e))
            pools[d] = []
        time.sleep(0.5)

    # 2) 主板非 ST 候选（回测样本）
    codes = set()
    for rec in pools.values():
        for x in rec:
            c, n = x['code'], x['name']
            if 'ST' in n.upper() or '退' in n:
                continue
            if not (c.startswith(('600', '601', '603', '605', '000', '001', '002', '003'))):
                continue
            codes.add(c)
    codes = sorted(codes)
    print('主板非 ST 涨停股（去重）：%d 只' % len(codes))

    # 3) 抓日 K
    klines = {}
    if not args.no_klines:
        todo = [c for c in codes if not os.path.exists(os.path.join(KLINE_DIR, c + '.json'))]
        print('需抓 K 线 %d 只（已缓存 %d）' % (len(todo), len(codes) - len(todo)))
        if args.max_stocks:
            todo = todo[:args.max_stocks]
        t0 = time.time()
        for i, c in enumerate(todo, 1):
            try:
                kl = fetch_kline(c)
                with open(os.path.join(KLINE_DIR, c + '.json'), 'w', encoding='utf-8') as f:
                    json.dump(kl, f)
            except Exception as e:
                print('  K线失败 %s: %s' % (c, e))
            if i % 50 == 0:
                el = time.time() - t0
                print('  %d/%d  %.1fs (%.0f/h)' % (i, len(todo), el, i / max(el, .1) * 3600))
            time.sleep(0.06)

    for c in codes:
        fp = os.path.join(KLINE_DIR, c + '.json')
        if os.path.exists(fp):
            with open(fp, encoding='utf-8') as f:
                klines[c] = json.load(f)

    # 4) 用日 K 成交额回填 amount，并按 涨停价 校准
    filled = 0
    for d, rec in pools.items():
        for x in rec:
            kl = klines.get(x['code'])
            if kl:
                for bar in kl:
                    if bar[0] == d:
                        x['amount'] = bar[6]
                        break
            if not x.get('amount'):
                x['amount'] = x.get('amountEst')
            if x.get('amount'):
                filled += 1
    print('成交额回填完成 %d 条' % filled)

    out = {
        'generatedAt': time.strftime('%Y-%m-%d %H:%M:%S'),
        'source': 'ths:limit_up_pool + em:push2his kline(qfq)',
        'signalDates': signal_dates,
        'nextDate': next_date,
        'pools': pools,
        'klines': klines,
        'index': sina_kline('sh000001', 260),   # 用于牛熊分段
        'calendar': cal,
    }
    with open(OUT_FILE, 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, separators=(',', ':'))
    print('已写出 %s  (%.1f MB)' % (OUT_FILE, os.path.getsize(OUT_FILE) / 1e6))


if __name__ == '__main__':
    main()
