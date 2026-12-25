# -*- coding: utf-8 -*-
"""
通达信联动数据服务
==================
提供三类能力：
  1. 通达信自选股板块(zxg.blk)读取/写入 —— 与本地通达信软件双向联动
  2. 实时行情聚合 —— 腾讯行情接口，供前端定时自动刷新
  3. 日K线聚合 —— 腾讯K线接口

启动：python server/tdx_bridge.py
端口：8766（数据服务）；前端页面仍走 8765 或本服务静态托管
"""

import os, re, sys, json, time, struct, subprocess, threading, mimetypes, secrets
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer, SimpleHTTPRequestHandler
from urllib.request import Request, urlopen
from urllib.parse import urlparse, parse_qs, quote

from config import conf, conf_int
import breadth_source as BREADTH_SOURCE

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TDX_ZXG = conf('WORKBENCH_TDX_ZXG') or r'D:\tdx\T0002\blocknew\zxg.blk'
CACHE_FILE = os.path.join(ROOT, 'data', 'market-snapshot.json')

# ------------------------------------------------------------
# 存储开关：WORKBENCH_STORAGE=postgres 时走 PostgreSQL（psycopg 3）
# 默认 json，保证数据库没起来时旧行为完全不受影响；迁移验证通过后再切。
# ------------------------------------------------------------
STORAGE = (conf('WORKBENCH_STORAGE', 'json') or 'json').strip().lower()
PG_STORE = None
PG_ON = False
if STORAGE == 'postgres':
    try:
        import pg_store as PG_STORE  # noqa: E402
        PG_ON = PG_STORE.available()
        if PG_ON:
            PG_STORE.ensure_schema()
            # 启动时顺手做一次分区保留检查（24 个月）。平时是空操作，只有跨月后
            # 真的有超期分区才会 DROP，代价是毫秒级。
            try:
                _dropped = PG_STORE.prune_minute_partitions(24)
                if _dropped:
                    print('[pg] 启动清理过期分时分区：%s' % ','.join(_dropped))
            except Exception as _e:
                print('[pg] 启动分区检查失败（不影响服务）：%s' % _e)
        else:
            print('[pg] 数据库未就绪，本次退回 JSON 文件存储（起库后重启即可切回）')
    except Exception as e:
        PG_ON = False
        print('[pg] 载入 pg_store 失败，回退 JSON：%s' % e)
    if not PG_ON:
        STORAGE = 'json'


# 服务器部署参数：默认监听 0.0.0.0（供内网/VPN 访问）。
# 若只想本机独占访问，在 server/server.conf 里设 WORKBENCH_HOST=127.0.0.1 即可。
HOST = conf('WORKBENCH_HOST', '0.0.0.0') or '0.0.0.0'
ACCESS_TOKEN = conf('WORKBENCH_TOKEN', '').strip()
ALLOWED_ORIGINS = tuple(x.strip() for x in conf('WORKBENCH_ALLOWED_ORIGINS', '').split(',') if x.strip())

# 所有子进程都必须无窗口：以前 tasklist 用 shell=True，页面每 10 秒探活就闪一次黑窗口。
# 本地用 CREATE_NO_WINDOW；再叠加下级电脑验证过的 STARTUPINFO(SW_HIDE) 双保险，
# 并且不经过 cmd.exe。
NO_WINDOW = getattr(subprocess, 'CREATE_NO_WINDOW', 0) if os.name == 'nt' else 0


def no_window_kwargs():
    """给所有临时子进程统一加隐藏窗口参数，杜绝闪 cmd/conhost 黑窗。"""
    kw = {'text': True, 'errors': 'ignore'}
    if os.name == 'nt':
        si = subprocess.STARTUPINFO()
        si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
        si.wShowWindow = 0  # SW_HIDE
        kw.update(creationflags=NO_WINDOW, startupinfo=si,
                  stdin=subprocess.DEVNULL)
    return kw

# ---------- 实时行情（腾讯，GBK） ----------

def tencent_symbol(code, setcode=None):
    code = str(code).zfill(6)
    if setcode is not None:
        prefix = 'sh' if str(setcode) == '1' else 'sz'
    else:
        prefix = 'sh' if code.startswith(('6', '9')) else 'sz'
    return prefix + code


def fetch_quotes(codes):
    """codes: [(code, setcode)] -> dict code->quote"""
    syms = ','.join(tencent_symbol(c, s) for c, s in codes)
    url = 'http://qt.gtimg.cn/q=' + syms
    try:
        req = Request(url, headers={'User-Agent': 'Mozilla/5.0'})
        raw = urlopen(req, timeout=8).read().decode('gbk', errors='ignore')
    except Exception as e:
        return {'error': str(e)}

    out = {}
    for line in raw.split(';'):
        line = line.strip()
        if not line.startswith('v_'):
            continue
        m = re.match(r'v_(\w+)="(.*)"', line, re.S)
        if not m:
            continue
        sym, payload = m.group(1), m.group(2)
        f = payload.split('~')
        if len(f) < 45:
            continue
        try:
            code = f[2]
            def flt(i, d=0.0):
                try: return float(f[i])
                except Exception: return d
            out[code] = {
                'code': code,
                'name': f[1],
                'price': flt(3),
                'preClose': flt(4),
                'open': flt(5),
                'volume': flt(6),          # 手
                'change': flt(31),
                'changePct': flt(32),
                'high': flt(33),
                'low': flt(34),
                'amount': flt(37) * 10000,  # 万元 -> 元
                'turnoverRate': flt(38),
                'pe': flt(39),
                'amplitude': flt(43),
                'floatMv': flt(44) * 1e8,   # 亿 -> 元
                'totalMv': flt(45) * 1e8 if len(f) > 45 else None,
                'pb': flt(46) if len(f) > 46 else None,
                'limitUp': flt(47) if len(f) > 47 else None,
                'limitDown': flt(48) if len(f) > 48 else None,
                'volumeRatio': flt(49) if len(f) > 49 else None,
                # 竞价用：买一/卖一价量与挂单量。9:25 后买一量即"未匹配买量"（排队买不到的量），
                # 对应教材《集合竞价》"上方未匹配的买量"口径。
                'bid1': flt(9), 'bid1Vol': flt(10),
                'ask1': flt(19), 'ask1Vol': flt(20),
                'time': f[30],
            }
        except Exception:
            continue
    return out


# ---------- 实时行情双通道（Phase 2，2026-12-06） ----------
# 腾讯为主，东财为备用；不把「单源失败」直接变成整页空白。
# 健康状态由 /api/health 与 /api/quotes 暴露，前端只展示事实，不猜。
_QUOTE_HEALTH = {
    'source': 'unknown',
    'status': 'unknown',
    'lastSuccess': None,
    'lastAttempt': None,
    'lastError': None,
    'fallbackFrom': None,
    'latencyMs': None,
}
_QUOTE_LAST_GOOD = {'ts': None, 'quotes': {}}


def _quote_mark(source, status, started, error=None, fallback_from=None):
    _QUOTE_HEALTH.update({
        'source': source,
        'status': status,
        'lastAttempt': time.strftime('%Y-%m-%d %H:%M:%S'),
        'lastError': error,
        'fallbackFrom': fallback_from,
        'latencyMs': int((time.time() - started) * 1000),
    })
    if status in ('ok', 'fallback'):
        _QUOTE_HEALTH['lastSuccess'] = _QUOTE_HEALTH['lastAttempt']


def _em_secid(code, setcode=None):
    code = str(code).zfill(6)
    if setcode is not None:
        market = '1' if str(setcode) == '1' else '0'
    else:
        market = '1' if code.startswith(('6', '9')) else '0'
    return market + '.' + code


def fetch_quotes_em(codes):
    """东方财富批量报价（备用通道）。字段与腾讯行情对齐到前端现有口径。

    东财 ulist 没有五档买卖盘，竞价类接口仍只走腾讯；这里只服务 /api/quotes
    的常规盘中报价，避免把「缺买一/卖一」误当成真实五档。
    """
    secids = ','.join(_em_secid(c, s) for c, s in codes)
    fields = ('f2,f3,f4,f5,f6,f7,f8,f9,f10,f12,f13,f14,f15,f16,f17,f18,'
              'f20,f21,f23')
    url = ('https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&invt=2'
           '&fields=%s&secids=%s' % (fields, secids))
    try:
        req = Request(url, headers={
            'User-Agent': 'Mozilla/5.0',
            'Referer': 'https://quote.eastmoney.com/',
        })
        raw = urlopen(req, timeout=8).read().decode('utf-8', errors='ignore')
        payload = json.loads(raw)
    except Exception as e:
        return {'error': str(e)}

    diff = ((payload.get('data') or {}).get('diff') or [])
    if isinstance(diff, dict):
        diff = list(diff.values())
    out = {}
    now = time.strftime('%Y%m%d%H%M%S')

    def num(row, key, default=None):
        v = row.get(key)
        if v in (None, '', '-'):
            return default
        try:
            return float(v)
        except Exception:
            return default

    for row in diff:
        try:
            code = str(row.get('f12') or '').zfill(6)
            if not code:
                continue
            price = num(row, 'f2')
            if price is None:
                continue
            out[code] = {
                'code': code,
                'name': row.get('f14') or '',
                'price': price,
                'preClose': num(row, 'f18', 0.0),
                'open': num(row, 'f17', 0.0),
                'volume': num(row, 'f5', 0.0),          # 手
                'change': num(row, 'f4', 0.0),
                'changePct': num(row, 'f3', 0.0),
                'high': num(row, 'f15', 0.0),
                'low': num(row, 'f16', 0.0),
                'amount': num(row, 'f6', 0.0),          # 元
                'turnoverRate': num(row, 'f8', 0.0),
                'pe': num(row, 'f9'),
                'amplitude': num(row, 'f7'),
                'floatMv': num(row, 'f21'),
                'totalMv': num(row, 'f20'),
                'pb': num(row, 'f23'),
                'volumeRatio': num(row, 'f10'),
                'time': now,
                'source': 'eastmoney',
            }
        except Exception:
            continue
    return out


def fetch_quotes_resilient(codes):
    """腾讯主通道 + 东财备用通道。返回 (quotes, meta)。

    - 腾讯全成功：source=tencent。
    - 腾讯失败/部分缺失：用东财补齐，source=tencent+eastmoney。
    - 两源都失败：返回 error，但保留 last-good 状态供健康灯解释。
    """
    started = time.time()
    primary = fetch_quotes(codes)
    primary_err = primary.get('error') if isinstance(primary, dict) else None
    primary_ok = isinstance(primary, dict) and not primary_err

    need_em = not primary_ok or len(primary) < len(codes)
    if not need_em:
        _quote_mark('tencent', 'ok', started)
        _QUOTE_LAST_GOOD['ts'] = time.time()
        _QUOTE_LAST_GOOD['quotes'] = dict(primary)
        return primary, {'source': 'tencent', 'fallbackFrom': None,
                         'stale': False, 'latencyMs': _QUOTE_HEALTH['latencyMs']}

    backup = fetch_quotes_em(codes)
    backup_err = backup.get('error') if isinstance(backup, dict) else None
    merged = dict(primary) if primary_ok else {}
    if isinstance(backup, dict) and not backup_err:
        for code, q in backup.items():
            if code not in merged or not merged[code].get('price'):
                merged[code] = q
    if merged:
        fallback_from = 'tencent' if not primary_ok else None
        _quote_mark('tencent+eastmoney', 'fallback', started,
                    error=primary_err or None, fallback_from=fallback_from)
        _QUOTE_LAST_GOOD['ts'] = time.time()
        _QUOTE_LAST_GOOD['quotes'] = dict(merged)
        return merged, {'source': 'tencent+eastmoney',
                        'fallbackFrom': fallback_from,
                        'primaryError': primary_err,
                        'backupError': backup_err,
                        'stale': False,
                        'latencyMs': _QUOTE_HEALTH['latencyMs']}

    # 两源都失败：有 last-good 就返回缓存并明确标 stale，绝不把旧值伪装成实时。
    cache = _QUOTE_LAST_GOOD.get('quotes') or {}
    if cache:
        age = int(time.time() - (_QUOTE_LAST_GOOD.get('ts') or time.time()))
        _quote_mark('cache', 'stale', started, error=primary_err or backup_err,
                    fallback_from='tencent+eastmoney')
        return dict(cache), {'source': 'cache', 'fallbackFrom': 'tencent+eastmoney',
                             'stale': True, 'lastGoodAgeSec': age,
                             'primaryError': primary_err, 'backupError': backup_err,
                             'latencyMs': _QUOTE_HEALTH['latencyMs']}

    err = primary_err or backup_err or '行情源均不可用'
    _quote_mark('tencent+eastmoney', 'error', started, error=err)
    return {'error': err}, {'source': 'tencent+eastmoney', 'fallbackFrom': None,
                            'primaryError': primary_err, 'backupError': backup_err,
                            'stale': True, 'latencyMs': _QUOTE_HEALTH['latencyMs']}


def fetch_kline(code, setcode=None, n=120):
    """前复权日K。主域名 web.ifzq 在批量请求下会 501/断连，优先 ifzq.gtimg.cn
    （2026-12-01 实测：web.ifzq 全空，ifzq 正常 —— 快照日更因此一直没生效）。
    2026-12-16 实测：腾讯两路均 501、东财 push2his 断连，仅新浪日K可用；
    故新浪作为兜底源返回。新浪为不复权、无成交额字段，amount 一律留 None，不估算、不填 0。"""
    sym = tencent_symbol(code, setcode)
    for host in ('ifzq.gtimg.cn', 'web.ifzq.gtimg.cn'):
        url = f'https://{host}/appstock/app/fqkline/get?param={sym},day,,,{n},qfq'
        try:
            req = Request(url, headers={'User-Agent': 'Mozilla/5.0'})
            data = json.loads(urlopen(req, timeout=10).read().decode('utf-8'))
            node = (data.get('data') or {}).get(sym) or {}
            rows = node.get('qfqday') or node.get('day') or []
            if not rows:
                continue
            out = []
            for r in rows:
                if len(r) < 6: continue
                out.append({
                    'date': r[0], 'open': float(r[1]), 'close': float(r[2]),
                    'high': float(r[3]), 'low': float(r[4]), 'volume': float(r[5]),
                    'amount': float(r[5]) * float(r[2]) * 100  # 估算成交额
                })
            return out
        except Exception:
            continue
    # 兜底：新浪日K（不复权；无成交额，amount=None）
    try:
        sina_sym = ('sh' if sym.startswith('sh') else 'sz') + sym[2:]
        surl = ('https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData'
                '?symbol=%s&scale=240&ma=no&datalen=%d' % (sina_sym, n))
        req = Request(surl, headers={'User-Agent': 'Mozilla/5.0'})
        rows = json.loads(urlopen(req, timeout=10).read().decode('utf-8')) or []
        out = []
        for r in rows:
            if not r.get('day'): continue
            out.append({
                'date': r['day'], 'open': float(r['open']), 'close': float(r['close']),
                'high': float(r['high']), 'low': float(r['low']), 'volume': float(r['volume']),
                'amount': None
            })
        return out
    except Exception:
        return []


# ---------- 昨日成交额补齐（2026-12-03） ----------
# 背景：东财涨停池偶发缺 amount、同花顺涨停池 amount 本身为 null，
# 前端只能把这票判成「缺昨日成交额，硬门槛无法确认」。这里按代码回补日K成交额：
# 东财 push2his（精确，元）→ 腾讯日K估算（volume×close，标记 estimated）→ 落盘缓存。
AMOUNT_CACHE_DIR = os.path.join(ROOT, 'data', '_bt_cache', 'amount')
# 涨停/炸板池快照：封单额 / 开板次数 / 首封/末封时间 属盘中池内事实，日 K 无法反推；
# 每日收盘后把当日涨停池落盘归档，供复盘/回测读取（历史深窗口需回填流程补）。
POOL_DIR = os.path.join(ROOT, 'data', '_bt_cache', 'pools')
# 日K 刷新失败台账（refresh_kline_raw.py 写入）：供健康态展示本轮 ok/fresh/fail 计数。
KLINE_RAW_CACHE_DIR = os.path.join(ROOT, 'data', '_bt_cache', 'kline_raw')


def _amount_cache_path(date):
    return os.path.join(AMOUNT_CACHE_DIR, '%s.json' % date)


def _load_amount_cache(date):
    try:
        with open(_amount_cache_path(date), 'r', encoding='utf-8') as f:
            obj = json.load(f)
        return obj if isinstance(obj, dict) else {}
    except Exception:
        return {}


def _em_kline_amount(code, date):
    """东财日K：返回该交易日成交额（元）。klines 字段序：date,open,close,high,low,vol,amount,..."""
    secid = ('1.' if code.startswith('6') else '0.') + code
    url = ('https://push2his.eastmoney.com/api/qt/stock/kline/get?'
           'secid=%s&fields1=f1,f2,f3,f4,f5&fields2=f51,f52,f53,f54,f55,f56,f57,f58'
           '&klt=101&fqt=1&end=%s&lmt=6' % (secid, date))
    try:
        j = _em_fetch(url, tries=2)
        for row in reversed(((j.get('data') or {}).get('klines') or [])):
            p = str(row).split(',')
            if len(p) >= 7 and p[0].replace('-', '') == str(date):
                amt = float(p[6])
                if amt > 0:
                    return {'amount': amt, 'src': 'em'}
    except Exception:
        pass
    return None


def _tencent_kline_amount(code, date):
    try:
        rows = fetch_kline(code, None, 8) or []
        for r in reversed(rows):
            if str(r.get('date', '')).replace('-', '') == str(date):
                amt = float(r.get('amount') or 0)
                if amt > 0:
                    return {'amount': amt, 'src': 'tx_est'}
    except Exception:
        pass
    return None


def fill_yesterday_amounts(codes, date):
    """给缺失昨日成交额的代码补数（并行 + 当日缓存，只增不改）。"""
    codes = [c for c in dict.fromkeys(codes or []) if c]
    if not codes:
        return {}
    cache = _load_amount_cache(date)
    todo = [c for c in codes if not (cache.get(c) or {}).get('amount')]

    def one(c):
        got = _em_kline_amount(c, date) or _tencent_kline_amount(c, date)
        return c, got

    if todo:
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(max_workers=8) as ex:
            for c, got in ex.map(one, todo):
                if got:
                    cache[c] = got
        try:
            os.makedirs(AMOUNT_CACHE_DIR, exist_ok=True)
            with open(_amount_cache_path(date), 'w', encoding='utf-8') as f:
                json.dump(cache, f, ensure_ascii=False)
        except Exception:
            pass
    return {c: cache[c] for c in codes if (cache.get(c) or {}).get('amount')}


# ---------- 通达信自选股联动 ----------

_TDX_RUN_CACHE = {'time': 0.0, 'value': False}


def tdx_running():
    """检测通达信是否运行；缓存 5 秒，避免 health 轮询频繁起子进程。

    关键：tasklist 在本机/沙箱环境下可能挂起数秒甚至 indefinitely，
    而 /api/health 依赖本函数——一旦卡住，前端判定「服务离线」并回退到旧快照。
    因此这里必须设短超时，且失败时返回缓存值/False，绝不阻塞 health 接口。
    """
    now = time.time()
    if now - _TDX_RUN_CACHE['time'] < 5:
        return _TDX_RUN_CACHE['value']
    try:
        out = subprocess.check_output(['tasklist'], timeout=1.5, **no_window_kwargs())
        value = 'tdxw.exe' in out.lower()
    except Exception:
        # 超时/失败：沿用上一次缓存值，首次则 False，不阻塞
        value = _TDX_RUN_CACHE['value']
    _TDX_RUN_CACHE['time'] = now
    _TDX_RUN_CACHE['value'] = value
    return value


def _parse_blk(raw):
    items = []
    for token in re.split(r'[\r\n\s]+', raw.strip()):
        if not re.fullmatch(r'\d{7}', token):
            continue
        setcode = '1' if token[0] == '1' else '0'
        code = token[1:]
        items.append({'code': code, 'setcode': setcode, 'raw': token})
    return items


def _blk_sources():
    """通达信自选股的多个落盘位置，按"新鲜度"排序。
    通达信运行期间 blocknew/zxg.blk 不一定实时落盘（退出时才写），
    而 T0002/gs_bak/YYYYMMDD_ZXG.blk 是每次开盘/关闭生成的完整备份，
    两者内容可能不一致，因此统一读取后取并集，并回报每个来源的条数。
    """
    out = []
    if os.path.exists(TDX_ZXG):
        out.append(('blocknew/zxg.blk', TDX_ZXG, os.path.getmtime(TDX_ZXG)))
    bak_dir = os.path.join(os.path.dirname(os.path.dirname(TDX_ZXG)), 'gs_bak')
    if os.path.isdir(bak_dir):
        files = []
        for fn in os.listdir(bak_dir):
            if re.fullmatch(r'\d{8}_ZXG\.blk', fn, re.I):
                p = os.path.join(bak_dir, fn)
                files.append((fn, p, os.path.getmtime(p)))
        files.sort(key=lambda x: x[0], reverse=True)   # 文件名带日期，只取最新一份
        out.extend(files[:1])
    return out


def read_tdx_watchlist_ex():
    """返回 {'items': [...], 'sources': [{file,count,mtime}], 'error': None}"""
    sources = []
    merged, seen = [], set()
    err = None
    srcs = _blk_sources()
    if not srcs:
        return {'items': [], 'sources': [], 'error': '自选股文件不存在'}
    for name, path, mtime in srcs:
        try:
            raw = open(path, 'rb').read().decode('gbk', errors='ignore')
        except Exception as e:
            err = str(e)
            continue
        items = _parse_blk(raw)
        sources.append({'file': name, 'count': len(items),
                        'mtime': time.strftime('%Y-%m-%d %H:%M', time.localtime(mtime))})
        for x in items:
            if x['code'] in seen:
                continue
            seen.add(x['code'])
            merged.append(x)
    return {'items': merged, 'sources': sources, 'error': err}


def read_tdx_watchlist():
    r = read_tdx_watchlist_ex()
    return r['items'], r['error']


def write_tdx_watchlist(items):
    """items: [{code, setcode}] —— 全量覆盖 zxg.blk"""
    if tdx_running():
        return False, '通达信正在运行，请先退出通达信再写入自选股'
    if not os.path.exists(os.path.dirname(TDX_ZXG)):
        return False, '通达信目录不存在'
    lines = []
    for x in items:
        code = str(x['code']).zfill(6)
        setcode = str(x.get('setcode', '1' if code.startswith('6') else '0'))
        lines.append(('1' if setcode == '1' else '0') + code)
    try:
        with open(TDX_ZXG, 'wb') as f:
            f.write(('\r\n'.join(lines) + '\r\n').encode('gbk'))
        return True, f'已写入 {len(lines)} 只自选股到通达信'
    except Exception as e:
        return False, str(e)


# ---------- 缓存的快照（作为候选池基础） ----------

_snapshot_cache = None
_snapshot_mtime = 0

def get_snapshot():
    global _snapshot_cache, _snapshot_mtime
    if not os.path.exists(CACHE_FILE):
        return None
    mtime = os.path.getmtime(CACHE_FILE)
    if _snapshot_cache is None or mtime != _snapshot_mtime:
        _snapshot_cache = json.load(open(CACHE_FILE, encoding='utf-8'))
        _snapshot_mtime = mtime
    return _snapshot_cache


# ---------- 快照日更（2026-12-01：整个界面都要是当天数据） ----------
# 背景：data/market-snapshot.json 是静态文件，长期停在 11-23，
# 仪表盘/市场风格/选股评分全部建立在它上面 —— 9:15 打开看到的是六天前的行情。
_SNAP_LOCK = threading.Lock()
QUOTE_KEEP = ('price', 'preClose', 'open', 'high', 'low', 'volume', 'change', 'changePct',
              'amount', 'turnoverRate', 'floatMv', 'totalMv', 'amplitude', 'pe', 'volumeRatio',
              'limitUp', 'limitDown', 'time')


def build_snapshot(reason='manual'):
    """按现有股票清单重拉行情与日K，写回 market-snapshot.json。返回 (ok, 信息)。

    只更新行情与K线，不动 sector/fundFlow/pb/roe 这些人工维护字段；
    tradeDate 取所有K线里最新的那一根日期（盘前＝昨日收盘，盘后＝当日）。
    """
    global _snapshot_cache
    if not _SNAP_LOCK.acquire(blocking=False):
        return False, '正在刷新中'
    try:
        if not os.path.exists(CACHE_FILE):
            return False, '快照文件不存在'
        doc = json.load(open(CACHE_FILE, encoding='utf-8'))
        stocks = doc.get('stocks') or []
        if not stocks:
            return False, '快照里没有股票'
        pairs = [(s['code'], s.get('setcode') or ('1' if str(s['code'])[0] in '69' else '0'))
                 for s in stocks]
        q = fetch_quotes(pairs)
        if isinstance(q, dict) and q.get('error'):
            return False, '行情获取失败：%s' % q['error']

        from concurrent.futures import ThreadPoolExecutor
        def _kline(s):
            try:
                return s['code'], fetch_kline(s['code'], s.get('setcode'), 240)
            except Exception:
                return s['code'], []

        with ThreadPoolExecutor(max_workers=6) as ex:
            kls = dict(ex.map(_kline, stocks))

        updated = 0
        for s in stocks:
            qq = q.get(str(s['code']))
            if qq:
                s.setdefault('quote', {})
                for k in QUOTE_KEEP:
                    if k in qq:
                        s['quote'][k] = qq[k]
                updated += 1
            kk = kls.get(s['code']) or []
            if len(kk) >= 60:
                s['kline'] = kk[-240:]

        dates = [s['kline'][-1]['date'] for s in stocks if s.get('kline')]
        trade_date = max(dates) if dates else (doc.get('meta') or {}).get('tradeDate')
        doc.setdefault('meta', {})
        doc['meta']['generatedAt'] = time.strftime('%Y-%m-%dT%H:%M:%S+08:00')
        doc['meta']['tradeDate'] = trade_date
        doc['meta']['refreshReason'] = reason

        tmp = CACHE_FILE + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(doc, f, ensure_ascii=False)
        os.replace(tmp, CACHE_FILE)
        _snapshot_cache = None
        return True, '%s 更新 %d 只，tradeDate=%s' % (reason, updated, trade_date)
    except Exception as e:
        return False, '刷新失败：%s' % e
    finally:
        _SNAP_LOCK.release()


def _snapshot_daily_loop():
    """每天自动日更一次快照：盘前 9:10 检查（补上次没跑成的），收盘后 15:35 写当日。"""
    last_run = ''
    while True:
        try:
            now = time.localtime()
            hm = now.tm_hour * 100 + now.tm_min
            today = time.strftime('%Y%m%d', now)
            weekday = now.tm_wday < 5
            if weekday and (910 <= hm < 940 or 1532 <= hm < 1700):
                snap = get_snapshot() or {}
                td = ((snap.get('meta') or {}).get('tradeDate') or '').replace('-', '')
                if td < today and last_run != today:
                    ok, msg = build_snapshot('盘前自动' if hm < 1200 else '收盘后自动')
                    print('[快照日更] %s %s' % ('成功' if ok else '失败', msg))
                    if ok:
                        last_run = today
        except Exception as e:
            print('[快照日更] 异常：%s' % e)
        time.sleep(120)


def _recap_daily_loop():
    """收盘后基于当日已落盘的情绪/池快照生成盘后复盘（15:32 后窗口，每日一次幂等）。

    必须晚于快照日更：复盘读的是收盘后的完整情绪记录，不抢在采集之前跑。
    与快照循环解耦——快照失败不应阻断复盘生成；复盘也不反写行情。
    """
    last_run = ''
    while True:
        try:
            now = time.localtime()
            hm = now.tm_hour * 100 + now.tm_min
            today = time.strftime('%Y%m%d', now)
            weekday = now.tm_wday < 5
            if weekday and 1532 <= hm < 1700 and last_run != today:
                ok, msg = build_recap_now()
                print('[盘后复盘] %s %s' % ('成功' if ok else '失败', msg))
                if ok:
                    last_run = today
        except Exception as e:
            print('[盘后复盘] 异常：%s' % e)
        time.sleep(120)


# ---------- HTTP 服务 ----------

# ---------- 涨停/炸板/跌停池 + 涨幅榜（东方财富公开接口，供龙轩龙战法使用） ----------
# 短线打板必须看：涨停家数、炸板率、连板高度、封单强度、首封时间。
# 这些是"情绪周期"的直接代理指标，也是教材《能量传递》量化落地的口径。

EM_UT = '7eea3edcaed734bea9cbfc24409ed989'
_em_cache = {}
EM_TTL = 20  # 秒（盘中缓存越短越跟手；再短会把东财打爆）
POOL_CACHE_FILE = os.path.join(ROOT, 'data', 'pool-cache.json')
RECAP_FILE = os.path.join(ROOT, 'data', 'daily-recap.json')

_EM_HOSTS = {
    'push2ex.eastmoney.com': ['push2ex.eastmoney.com', '1.push2ex.eastmoney.com', '82.push2ex.eastmoney.com'],
    'push2.eastmoney.com': ['push2.eastmoney.com', '1.push2.eastmoney.com', '82.push2.eastmoney.com'],
}


def _em_fetch(url, tries=3):
    """东财接口在短时间内高频请求会直接断连，这里做多主机轮换 + 退避重试。"""
    m = re.match(r'^(https?://)([^/]+)(/.*)$', url)
    if not m:
        raise ValueError('bad url')
    scheme, host, rest = m.group(1), m.group(2), m.group(3)
    hosts = _EM_HOSTS.get(host, [host])
    last = None
    for attempt in range(tries):
        for h in hosts:
            try:
                req = Request(scheme + h + rest, headers={
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
                    'Referer': 'https://quote.eastmoney.com/',
                    'Accept': '*/*',
                })
                raw = urlopen(req, timeout=10).read().decode('utf-8', errors='ignore')
                if not raw.strip():
                    raise ValueError('empty response')
                return json.loads(raw)
            except Exception as e:
                last = e
        time.sleep(0.7 * (attempt + 1))
    raise last if last else RuntimeError('fetch failed')


def _load_pool_cache():
    try:
        if os.path.exists(POOL_CACHE_FILE):
            with open(POOL_CACHE_FILE, encoding='utf-8') as f:
                return json.load(f)
    except Exception:
        pass
    return None


def _save_pool_cache(data):
    try:
        with open(POOL_CACHE_FILE, 'w', encoding='utf-8') as f:
            json.dump(data, f, ensure_ascii=False)
    except Exception:
        pass


def _cached(key, ttl, fn):
    now = time.time()
    hit = _em_cache.get(key)
    if hit and now - hit[0] < ttl:
        return hit[1]
    val = fn()
    _em_cache[key] = (now, val)
    return val


def _fmt_time(v):
    """92500 -> 09:25:00 ; 145433 -> 14:54:33"""
    try:
        s = str(int(v)).zfill(6)
        return '%s:%s:%s' % (s[0:2], s[2:4], s[4:6])
    except Exception:
        return ''


def _pool_url(kind, date, pagesize):
    return ('https://push2ex.eastmoney.com/getTopic%sPool?ut=%s&dpt=wz.ztzt'
            '&Pageindex=0&pagesize=%d&sort=fbt%%3Aasc&date=%s' % (kind, EM_UT, pagesize, date))


def fetch_zt_pool(date=None, pagesize=300, ttl=None):
    date = date or time.strftime('%Y%m%d')

    def run():
        j = _em_fetch(_pool_url('ZT', date, pagesize))
        d = j.get('data') or {}
        pool = d.get('pool') or []
        out = []
        for x in pool:
            out.append({
                'code': x.get('c'), 'market': x.get('m'), 'name': x.get('n'),
                'price': (x.get('p') or 0) / 1000.0,
                'changePct': x.get('zdp'), 'amount': x.get('amount'),
                'floatMv': x.get('ltsz'), 'totalMv': x.get('tshare'),
                'turnover': x.get('hs'), 'lbc': x.get('lbc') or 0,
                'firstTime': _fmt_time(x.get('fbt')), 'lastTime': _fmt_time(x.get('lbt')),
                'sealFund': x.get('fund'), 'breakCount': x.get('zbc') or 0,
                'sector': x.get('hybk'),
                'days': (x.get('zttj') or {}).get('days'),
                'boards': (x.get('zttj') or {}).get('ct'),
            })
        return {'date': date, 'total': d.get('tc') if d.get('tc') is not None else len(out), 'items': out}
    try:
        got = _cached('zt' + date + str(pagesize), ttl or EM_TTL, run)
        got.setdefault('source', 'eastmoney')
        _mark_pool_source('ZT', date, got)
        return got
    except Exception as _e:
        return _fallback_pool('ZT', date, _e)


def fetch_zb_pool(date=None, pagesize=300, ttl=None):
    date = date or time.strftime('%Y%m%d')

    def run():
        j = _em_fetch(_pool_url('ZB', date, pagesize))
        d = j.get('data') or {}
        pool = d.get('pool') or []
        out = []
        for x in pool:
            out.append({
                'code': x.get('c'), 'market': x.get('m'), 'name': x.get('n'),
                'price': (x.get('p') or 0) / 1000.0,
                'limitPrice': (x.get('ztp') or 0) / 1000.0,
                'changePct': x.get('zdp'), 'amount': x.get('amount'),
                'floatMv': x.get('ltsz'), 'turnover': x.get('hs'),
                'firstTime': _fmt_time(x.get('fbt')), 'breakCount': x.get('zbc') or 0,
                'amplitude': x.get('zf'), 'sector': x.get('hybk'),
                'days': (x.get('zttj') or {}).get('days'),
                'boards': (x.get('zttj') or {}).get('ct'),
            })
        return {'date': date, 'total': d.get('tc') if d.get('tc') is not None else len(out), 'items': out}
    try:
        got = _cached('zb' + date + str(pagesize), ttl or EM_TTL, run)
        got.setdefault('source', 'eastmoney')
        _mark_pool_source('ZB', date, got)
        return got
    except Exception as _e:
        return _fallback_pool('ZB', date, _e)


def build_tailboard(date=None):
    """尾盘扫板数据源：只把涨停池、炸板池取回来，**不做任何判定、也不做统计**。

    这里刻意保持和 /api/pool 的 zt / zb 同形状，前端用同一个适配器（TB.fromPool）吃，
    这样两个接口可以互相顶替，绝不会出现两套口径。
    缓存压到 15 秒：尾盘要跟着封板动作走，比 /api/pool 的 40 秒更鲜。
    """
    date = date or time.strftime('%Y%m%d')
    zt = fetch_zt_pool(date, ttl=15)
    zb = fetch_zb_pool(date, ttl=15)
    return {
        'date': date,
        'zt': zt.get('items') or [],
        'zb': zb.get('items') or [],
        'ztTotal': zt.get('total') or len(zt.get('items') or []),
        'zbTotal': zb.get('total') or len(zb.get('items') or []),
        'time': time.strftime('%H:%M:%S'),
    }


def fetch_dt_pool(date=None, pagesize=200):
    date = date or time.strftime('%Y%m%d')

    def run():
        url = ('https://push2ex.eastmoney.com/getTopicDTPool?ut=%s&dpt=wz.ztzt'
               '&Pageindex=0&pagesize=%d&sort=fund%%3Aasc&date=%s' % (EM_UT, pagesize, date))
        j = _em_fetch(url)
        d = j.get('data') or {}
        pool = d.get('pool') or []
        out = []
        for x in pool:
            out.append({
                'code': x.get('c'), 'market': x.get('m'), 'name': x.get('n'),
                'price': (x.get('p') or 0) / 1000.0, 'changePct': x.get('zdp'),
                'turnover': x.get('hs'), 'floatMv': x.get('ltsz'),
                'sector': x.get('hybk'), 'lastTime': _fmt_time(x.get('lbt')),
                'days': x.get('days'), 'openCount': x.get('oc'),
            })
        return {'date': date, 'total': d.get('tc') if d.get('tc') is not None else len(out), 'items': out}
    try:
        got = _cached('dt' + date + str(pagesize), EM_TTL, run)
        got.setdefault('source', 'eastmoney')
        _mark_pool_source('DT', date, got)
        return got
    except Exception as _e:
        return _fallback_pool('DT', date, _e)


# ---------------- 池数据多源兜底（v2.3.96） ----------------
# 定位：东财 push2ex 仍是**主源**（现行口径基准）；同花顺官方 CLI 是第二顺位，
# 只在主源失败时接管，绝不改变正常日期的取数路径与口径。
# 2026-12-24 实测两源逐只比对：
#   炸板池 22 = 22（完全一致）；涨停 65 = 62 + 3 只 ST；跌停 30 = 14 + 16 只 ST。
# 即：两源唯一差异是「ST 是否计入」。所以同花顺接管时**必须剔 ST**，
# 否则跌停数会从 14 跳到 30，退潮阈值（跌停≥12）会天天触发、仓位建议全错。
THS_CLI_BIN = os.environ.get('THS_CLI_BIN') or r'D:\tools\nodejs\hithink-finance.cmd'
THS_CLI_TIMEOUT = 10
THS_CLI_COOLDOWN = 300
_ths_cli_state = {'consecutive_fail': 0, 'skip_until': 0.0}
_pool_source_state = {}
THS_POOL_CMD = {'ZT': 'limit-up-pool', 'ZB': 'limit-break-pool', 'DT': 'limit-down-pool'}


THS_NODE = os.path.join(os.path.dirname(THS_CLI_BIN), 'node.exe') if THS_CLI_BIN else ''
THS_MAIN = (os.path.join(os.path.dirname(THS_CLI_BIN), 'node_modules', '@hithink-tech',
                         'hithink-finance-cli', 'dist', 'cli', 'main.js') if THS_CLI_BIN else '')


def _ths_cli_base():
    """CLI 启动方式：优先 node + main.js（绕开 .cmd 在 subprocess 下不可执行的限制），
    其次退回 cmd /c 跑 .cmd。都不存在返回 None。"""
    if THS_NODE and THS_MAIN and os.path.exists(THS_NODE) and os.path.exists(THS_MAIN):
        return [THS_NODE, THS_MAIN]
    if THS_CLI_BIN and os.path.exists(THS_CLI_BIN):
        return ['cmd.exe', '/c', THS_CLI_BIN]
    return None


def _ths_cli_call(args):
    """调同花顺 CLI 取 data 段。连续 3 次失败后熔断 5 分钟，避免拖慢主链路。"""
    base = _ths_cli_base()
    if not base:
        raise RuntimeError('ths-cli missing: %s' % THS_CLI_BIN)
    if time.time() < _ths_cli_state['skip_until']:
        raise RuntimeError('ths-cli cooling down')
    try:
        p = subprocess.run(base + list(args) + ['--format', 'json'],
                           capture_output=True, text=True, timeout=THS_CLI_TIMEOUT,
                           encoding='utf-8', errors='ignore',
                           cwd=os.path.dirname(THS_CLI_BIN) or None)
        raw = (p.stdout or '').strip()
        if not raw:
            raise RuntimeError('ths-cli empty stdout (rc=%s)' % p.returncode)
        j = json.loads(raw)
        if not j.get('ok'):
            raise RuntimeError('ths-cli not ok: %s' % str(j.get('error') or '')[:120])
        _ths_cli_state['consecutive_fail'] = 0
        _ths_cli_state['skip_until'] = 0.0
        return j.get('data') or {}
    except Exception:
        _ths_cli_state['consecutive_fail'] += 1
        if _ths_cli_state['consecutive_fail'] >= 3:
            _ths_cli_state['skip_until'] = time.time() + THS_CLI_COOLDOWN
        raise


def _ths_date_ms(date):
    import datetime as _dt
    d = _dt.datetime.strptime(date, '%Y%m%d').replace(
        tzinfo=_dt.timezone(_dt.timedelta(hours=8)))
    return int(d.timestamp() * 1000)


def _em_market_of(thscode):
    return 1 if str(thscode or '').endswith('.SH') else 0      # 东财：0=深，1=沪


def _has_st(name):
    return 'ST' in str(name or '').upper()


def _hhmm(t):
    t = str(t or '').strip()
    return (t + ':00') if len(t) == 5 else t


def _ths_pool_as_em(kind, date):
    """同花顺池 → 东财形状（剔 ST 对齐口径），分页取到 total 为止。"""
    cmd = THS_POOL_CMD.get(kind)
    if not cmd:
        raise RuntimeError('unknown pool kind: %s' % kind)
    dms = _ths_date_ms(date)
    items = []
    total = 0
    for page in range(1, 6):
        d = _ths_cli_call(['special', cmd, '--date-ms', str(dms),
                           '--size', '200', '--page', str(page)])
        total = (d.get('pagination') or {}).get('total') or total
        batch = d.get('item') or []
        if not batch:
            break
        items.extend(batch)
        if total and len(items) >= total:
            break
    out = []
    st_dropped = 0
    for x in items:
        name = x.get('name')
        if _has_st(name):
            st_dropped += 1
            continue
        base = {
            'code': str(x.get('ticker') or ''),
            'market': _em_market_of(x.get('thscode')),
            'name': name,
            'price': x.get('last_price'),
            'changePct': x.get('price_change_ratio_pct'),
            'amount': x.get('turnover'),
            'turnover': x.get('turnover_ratio_pct'),
            'sector': None,
            'days': None,
        }
        if kind == 'ZT':
            base.update({
                'lbc': x.get('continue_day_cnt') or 0,
                'firstTime': _hhmm(x.get('limit_up_time')),
                'lastTime': None,
                'sealFund': x.get('seal_money'),
                'breakCount': x.get('open_times') or 0,
                'boards': x.get('continue_day_cnt'),
                'reason': x.get('limit_up_reason'),
            })
        elif kind == 'ZB':
            base.update({
                'limitPrice': None,
                'firstTime': _hhmm(x.get('first_seal_time')),
                'lastTime': _hhmm(x.get('last_seal_time')),
                'breakCount': x.get('open_times') or 0,
                'amplitude': None,
            })
        else:
            base.update({'lastTime': _hhmm(x.get('last_limit_time')), 'openCount': None})
        out.append(base)
    return {'date': date, 'total': len(out), 'items': out,
            'source': 'ths-cli', 'degraded': True,
            'note': '同花顺官方池兜底，已剔 ST %d 只以对齐东财口径' % st_dropped}


def _local_pool_archive(kind, date):
    """第三顺位：当天已归档的池快照（EOD 双写目录 / 回测缓存目录）。"""
    key = {'ZT': 'zt', 'ZB': 'zb', 'DT': 'dt'}[kind]
    for fp in (os.path.join(ROOT, 'data', 'live', 'pool_archive', date + '.json'),
               os.path.join(ROOT, 'data', '_bt_cache', 'pools', date + '.json')):
        try:
            if not os.path.exists(fp):
                continue
            with open(fp, encoding='utf-8') as f:
                rec = json.load(f)
            rows = rec.get(key) or []
            if rows:
                return {'date': date, 'total': len(rows), 'items': rows,
                        'source': 'local-archive', 'degraded': True,
                        'stale': True, 'note': '主备源均失败，回退当日归档快照'}
        except Exception:
            continue
    return None


def _mark_pool_source(kind, date, got):
    try:
        _pool_source_state['%s:%s' % (kind, date)] = {
            'source': got.get('source'), 'at': time.strftime('%H:%M:%S'),
            'degraded': bool(got.get('degraded')), 'note': got.get('note')}
        for k in list(_pool_source_state):
            if not k.endswith(':' + date):
                _pool_source_state.pop(k, None)
    except Exception:
        pass


def pool_source_report(date=None):
    """当日各池实际生效数据源（供 /api/health 与前端小字标注）。"""
    date = date or time.strftime('%Y%m%d')
    return {k.split(':')[0]: v for k, v in _pool_source_state.items()
            if k.endswith(':' + date)}


def _pool_from_rank(kind, date):
    """第四级（最后保险）：用涨幅榜反推涨停。仅 ZT 支持。

    注意这里走的是 push2.eastmoney.com / 新浪，跟池用的 push2ex 不是同一个域名，
    所以「push2ex 整体挂掉」这种最常见故障下它反而还活着。
    代价是只有代码/名称/涨幅/成交额，没有连板数、封单、首封时间——因此打 approx 标记，
    下游只用于情绪计数，不用于打板筛选。
    """
    if kind != 'ZT':
        return None
    try:
        g = fetch_gainers_with_fallback()
    except Exception:
        return None
    rows = []
    for x in (g.get('items') or []):
        code, chg = x.get('code'), x.get('changePct')
        if not code or chg is None:
            continue
        try:
            cap = _limit_pct_of(code)
        except Exception:
            continue
        if chg >= cap - 0.2:
            rows.append({
                'code': str(code),
                'market': 1 if str(code).startswith('6') else 0,
                'name': x.get('name'), 'price': x.get('price'), 'changePct': chg,
                'amount': x.get('amount'), 'turnover': x.get('turnover'),
                'floatMv': x.get('floatMv'), 'totalMv': x.get('totalMv'),
                'lbc': None, 'firstTime': '', 'lastTime': '', 'sealFund': None,
                'breakCount': None, 'sector': x.get('sector'), 'approx': True,
            })
    if not rows:
        return None
    return {'date': date, 'total': len(rows), 'items': rows,
            'source': 'rank-approx', 'degraded': True, 'approx': True,
            'note': '第四级兜底：涨幅榜反推涨停，缺连板/封单字段，仅供情绪计数'}


def _fallback_pool(kind, date, err):
    """主源失败后的两级兜底：同花顺 CLI → 本地归档；全挂则抛原异常（绝不静默返回空池）。"""
    notes = ['eastmoney: %s' % str(err)[:140]]
    try:
        got = _ths_pool_as_em(kind, date)
        if got.get('items'):
            got['note'] = ' | '.join(notes + [got.get('note') or ''])
            _mark_pool_source(kind, date, got)
            return got
        notes.append('ths-cli empty')
    except Exception as e2:
        notes.append('ths-cli: %s' % str(e2)[:120])
    got = _local_pool_archive(kind, date)
    if got:
        got['note'] = ' | '.join(notes + [got.get('note') or ''])
        _mark_pool_source(kind, date, got)
        return got
    got = _pool_from_rank(kind, date)
    if got:
        got['note'] = ' | '.join(notes + [got.get('note') or ''])
        _mark_pool_source(kind, date, got)
        return got
    raise RuntimeError(' | '.join(notes))


def _sina_rank(pages=8, floor=3.0):
    """新浪涨幅榜（东财 push2 被限流时的备用源）。字段无"量比"，后续用腾讯行情补齐。"""
    out = []
    for page in range(1, pages + 1):
        url = ('https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/'
               'Market_Center.getHQNodeData?page=%d&num=100&sort=changepercent&asc=0'
               '&node=hs_a&symbol=&_s_r_a=page' % page)
        req = Request(url, headers={
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
            'Referer': 'https://finance.sina.com.cn/',
        })
        raw = urlopen(req, timeout=12).read().decode('utf-8', errors='ignore').strip()
        if not raw or raw in ('null', '[]'):
            break
        arr = json.loads(raw)
        if not arr:
            break
        stop = False
        for x in arr:
            try:
                chg = float(x.get('changepercent') or 0)
            except Exception:
                chg = 0
            if chg < floor:
                stop = True
                break
            try:
                nmc = float(x.get('nmc') or 0) * 1e4      # 万元 -> 元
                mktcap = float(x.get('mktcap') or 0) * 1e4
            except Exception:
                nmc = mktcap = 0
            out.append({
                'code': x.get('code'), 'name': x.get('name'),
                'price': float(x.get('trade') or 0), 'changePct': chg,
                'open': float(x.get('open') or 0), 'high': float(x.get('high') or 0),
                'low': float(x.get('low') or 0), 'preClose': float(x.get('settlement') or 0),
                'volume': float(x.get('volume') or 0), 'amount': float(x.get('amount') or 0),
                'turnover': float(x.get('turnoverratio') or 0),
                'floatMv': nmc, 'totalMv': mktcap,
                'volumeRatio': None, 'speed': None, 'sector': None,
            })
        if stop or len(arr) < 100:
            break
    return out


def _enrich_volume_ratio(items):
    """用腾讯行情批量补 量比（指数 49）。每批 50 只。"""
    targets = [x for x in items if x.get('volumeRatio') is None and is_main_board_code(x.get('code'))]
    for i in range(0, len(targets), 50):
        chunk = targets[i:i + 50]
        pairs = []
        for x in chunk:
            c = str(x['code'])
            pairs.append((c, '1' if c.startswith('6') else '0'))
        q = fetch_quotes(pairs)
        if 'error' in q:
            break
        for x in chunk:
            hit = q.get(str(x['code']))
            if not hit:
                continue
            if x.get('volumeRatio') is None:
                x['volumeRatio'] = hit.get('volumeRatio')
            if not x.get('sector'):
                x['sector'] = None
            for k in ('turnover', 'floatMv', 'amount'):
                if not x.get(k) and hit.get(k):
                    x[k] = hit[k]
            if x.get('turnover') is None:
                x['turnover'] = hit.get('turnoverRate')
    return items


def is_main_board_code(code):
    c = str(code or '')
    if len(c) != 6 or not c.isdigit():
        return False
    return c.startswith(('600', '601', '603', '605', '000', '001', '002', '003'))


def fetch_gainers(pagesize=200):
    """涨幅榜（含量比、换手、涨速），用于筛选"今日未封板、明日有涨停潜力"的标的。
    东财单页上限 100 条，佛山首板的核心区间是"涨幅 5% 左右"，
    只取第一页会漏掉 4%~7% 这一段，因此按涨幅从高到低翻页，直到跌破 3%。
    """
    def run():
        out = []
        total = None
        seen = set()
        for pn in range(1, 7):  # 最多 6 页 ≈ 600 只，足够覆盖涨幅>3% 的标的
            url = ('https://push2.eastmoney.com/api/qt/clist/get?pn=%d&pz=100&po=1&np=1&fltt=2&invt=2'
                   '&fid=f3&fs=m:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23'
                   '&fields=f2,f3,f5,f6,f8,f10,f12,f14,f15,f16,f17,f18,f20,f21,f22,f100' % pn)
            j = _em_fetch(url)
            d = j.get('data') or {}
            if total is None:
                total = d.get('total')
            diff = d.get('diff') or []
            if not diff:
                break
            stop = False
            for x in diff:
                code = x.get('f12')
                if code in seen:
                    continue
                seen.add(code)
                chg = x.get('f3')
                if chg is not None and chg < 3:
                    stop = True
                    break
                out.append({
                    'code': code, 'name': x.get('f14'),
                    'price': x.get('f2'), 'changePct': chg,
                    'volume': x.get('f5'), 'amount': x.get('f6'),
                    'turnover': x.get('f8'), 'volumeRatio': x.get('f10'),
                    'high': x.get('f15'), 'low': x.get('f16'),
                    'open': x.get('f17'), 'preClose': x.get('f18'),
                    'totalMv': x.get('f20'), 'floatMv': x.get('f21'),
                    'speed': x.get('f22'), 'sector': x.get('f100'),
                })
            if stop or len(diff) < 100:
                break
        return {'total': total, 'items': out}
    return _cached('gainers', EM_TTL, run)


def fetch_gainers_with_fallback(pagesize=200):
    """东财优先；被限流时回退新浪涨幅榜 + 腾讯量比。"""
    try:
        g = fetch_gainers(pagesize)
        if g.get('items'):
            return g
    except Exception:
        pass
    def run():
        items = _enrich_volume_ratio(_sina_rank())
        return {'total': len(items), 'items': items, 'source': 'sina'}
    return _cached('gainers_sina', 90, run)


_PREV_LBC_CACHE = {}


def _prev_lbc(code, date):
    """跌停票的「身位」＝截至跌停前一日的连续涨停板数（纯日 K 事实）。

    庄主《超短择时》的「同身位极端地板 + 极端涨停」要拿跌停票的板数跟涨停票的
    板数比，涨停侧有池里的 lbc，跌停侧池子不给，只能从日 K 数连续涨停。
    取不到日 K 返回 None（未知），不返回 0 冒充「首板」。
    历史值不会变，进程内缓存，避免每轮情绪刷新都重拉日 K。
    """
    key = '%s|%s' % (code, date)
    if key in _PREV_LBC_CACHE:
        return _PREV_LBC_CACHE[key]
    rows = fetch_kline(code, None, 40) or []
    if not rows:
        return None
    cap = _limit_pct_of(code) / 100.0
    idx = None
    for i, r in enumerate(rows):
        if str(r.get('date', '')).replace('-', '') == str(date):
            idx = i
            break
    if idx is None or idx == 0:
        return None
    cnt = 0
    for i in range(idx - 1, 0, -1):
        close = rows[i].get('close')
        prev = rows[i - 1].get('close')
        if close is None or prev is None:
            break
        lu = round(prev * (1 + cap), 2)
        if close >= lu - 0.005:
            cnt += 1
        else:
            break
    if len(_PREV_LBC_CACHE) > 20000:
        _PREV_LBC_CACHE.clear()
    _PREV_LBC_CACHE[key] = cnt
    return cnt


_BREADTH_CACHE = {'date': None, 'data': None}


def get_breadth_today():
    """收盘后取全市场涨跌家数（多源兜底）；盘中未收盘返回 None，不固化半天数据。

    当日结果按日期缓存，避免每次刷新都跑全市场分页扫描。采集口径见 breadth_source。
    """
    now = time.localtime()
    hm = now.tm_hour * 100 + now.tm_min
    if hm < 1505:
        return None
    today = time.strftime('%Y%m%d')
    if _BREADTH_CACHE['date'] == today and _BREADTH_CACHE['data']:
        return _BREADTH_CACHE['data']
    res = BREADTH_SOURCE.collect_breadth()
    _BREADTH_CACHE['date'] = today
    _BREADTH_CACHE['data'] = res
    return res


def fetch_sentiment(date=None):
    """情绪周期三件套：涨停 / 炸板 / 跌停。炸板率是退潮最灵敏的先行指标。"""
    date = date or time.strftime('%Y%m%d')
    zt = fetch_zt_pool(date)
    zb = fetch_zb_pool(date)
    dt = fetch_dt_pool(date)
    zt_items = zt.get('items') or []
    zb_items = zb.get('items') or []
    dt_items = dt.get('items') or []
    zt_n = zt.get('total') or len(zt_items)
    zb_n = zb.get('total') or len(zb_items)
    dt_n = dt.get('total') or len(dt_items)
    lbcs = [x.get('lbc') or 0 for x in zt_items]
    # 两市成交额（龙行刺《1期03课》拐点信号：连板高度逐步抬升 + 两市成交额回到 1 万亿以上）
    market_amount = None
    index_pct = None
    try:
        _mq = fetch_quotes([('000001', '1'), ('399001', '0')])
        if isinstance(_mq, dict):
            _ma = 0.0
            for _ic in ('000001', '399001'):
                _q = _mq.get(_ic)
                if _q and _q.get('amount'):
                    _ma += float(_q['amount'])
                if _ic == '000001' and _q and _q.get('changePct') is not None:
                    index_pct = round(float(_q['changePct']), 2)
            market_amount = round(_ma, 2) if _ma > 0 else None
    except Exception:
        pass
    # 全市场涨跌家数（收盘后多源兜底采集；盘中为 None，不固化半天数据）
    breadth = get_breadth_today()
    # 形态/承接计数（日级汇总；缺行情时为 None，不默认 0）
    one_word = [x for x in zt_items if str(x.get('firstTime') or '') == '09:25:00'
                and (x.get('breakCount') or 0) == 0]
    # 池行补开/低/跌停价，供「天地板/地天板」按严格口径判定；取不到行情时退回跌幅代理
    _pairs = [(x.get('code'), x.get('market')) for x in zt_items + zb_items if x.get('code')]
    _qmap = {}
    for _i in range(0, len(_pairs), 60):
        try:
            _q, _ = fetch_quotes_resilient(_pairs[_i:_i + 60])
            if isinstance(_q, dict):
                _qmap.update({k: v for k, v in _q.items() if k and 'error' not in k})
        except Exception:
            continue
    for _x in zt_items + zb_items:
        _q = _qmap.get(str(_x.get('code')))
        if _q:
            _x.setdefault('open', _q.get('open'))
            _x.setdefault('low', _q.get('low'))
            _x.setdefault('preClose', _q.get('preClose'))
            _x.setdefault('limitDown', _q.get('limitDown'))
            _x.setdefault('limitUp', _q.get('limitUp'))
    # 大面：炸板池收盘较昨收 ≤ −7%
    big_loss = [x for x in zb_items if x.get('changePct') is not None and x['changePct'] <= -7]
    # 天地板（涨停→跌停）：严格口径＝盘中最低价实际触跌停；取不到跌停价/最低价
    # 视为该日形态未知（None），不用「收盘大跌」反推，避免臆想数据进入周期判定。
    def _sky_touch(row):
        ld, low = row.get('limitDown'), row.get('low')
        if not ld or low is None:
            return None
        return low <= ld * 1.005
    # 地天板（跌停→涨停）：严格口径＝开盘/最低实际触跌停后收在涨停价；缺跌停价未知
    def _earth_touch(row):
        ld, low, op, price, lu = (row.get('limitDown'), row.get('low'),
                                  row.get('open'), row.get('price'), row.get('limitUp'))
        if not ld:
            return None
        touched = (low is not None and low <= ld * 1.005) or (op is not None and op <= ld * 1.005)
        return bool(touched and price and lu and price >= lu * 0.995)
    sky_rows = [_sky_touch(x) for x in zb_items]
    earth_rows = [_earth_touch(x) for x in zt_items]
    sky_ground = [x for x, ok in zip(zb_items, sky_rows) if ok]
    earth_sky = [x for x, ok in zip(zt_items, earth_rows) if ok]
    # 任一标的触跌停行情缺失 → 该日形态记未知（None），不按 0 处理
    skyGround = len(sky_ground) if all(ok is not None for ok in sky_rows) else None
    earthSky = len(earth_sky) if all(ok is not None for ok in earth_rows) else None
    zt_codes = [x.get('code') for x in zt_items if x.get('code')]
    dt_codes = [x.get('code') for x in dt_items if x.get('code')]
    # 身位分布：涨停侧直接数池里的 lbc；跌停侧按日 K 数「跌停前连续几板」。
    # 跌停票有任一取不到身位时置 dtBoardComplete=False，庄主「同身位」信号不据此触发。
    board_dist = {}
    for b in lbcs:
        board_dist[str(b)] = board_dist.get(str(b), 0) + 1
    dt_board_dist = {}
    dt_board_complete = True
    for x in dt_items[:200]:
        c = x.get('code')
        b = _prev_lbc(c, date) if c else None
        if b is None:
            dt_board_complete = False
            continue
        dt_board_dist[str(b)] = dt_board_dist.get(str(b), 0) + 1
    dt_boards = [int(k) for k, v in dt_board_dist.items() for _ in range(v)]
    return {
        'date': date,
        'limitUp': zt_n,
        'broken': zb_n,
        'limitDown': dt_n,
        'brokenRate': round(zb_n / (zt_n + zb_n) * 100, 2) if (zt_n + zb_n) else None,
        'maxBoards': max(lbcs) if lbcs else 0,
        'multiBoards': len([x for x in lbcs if x >= 2]),
        'oneWord': len(one_word),
        'bigLoss': len(big_loss),
        'skyGround': skyGround,
        'earthSky': earthSky,
        'marketAmount': market_amount,
        'indexPct': index_pct,
        'advCount': (breadth or {}).get('adv'),
        'decCount': (breadth or {}).get('dec'),
        'flatCount': (breadth or {}).get('flat'),
        'breadthTotal': (breadth or {}).get('total'),
        'breadthSource': (breadth or {}).get('source'),
        'ztCodes': zt_codes,
        'dtCodes': dt_codes,
        'poolSource': pool_source_report(date),
        'boardDist': board_dist,
        'dtBoardDist': dt_board_dist,
        'dtBoardComplete': dt_board_complete,
        'dtMaxBoard': max([b for b in dt_boards if b >= 2], default=0),
        'zt': zt_items, 'zb': zb_items, 'dt': dt_items,
    }


# ---------------- 周期阶段机数据（周期女王体系） ----------------
# 教材《万法归一·余温与孕化》《仓随势动》：
#   阶段判断靠「环比」——涨停 146 家的第一天是「运化攻击」（3 成探路），
#   连续满足持续度/包容度/强硬度才算「确认攻击」（7 成）。
#   余温（领涨示弱未切割）与运化初期是短线最容易亏钱的两段。
SENTI_HIST = os.path.join(ROOT, 'data', 'sentiment-history.json')

# 情绪历史此前没有任何定时任务在写：脚本没人跑就缺一天，缺一天就会让
# judgeCycle 的「昨日环比」跨过缺口去比更早的日子（2026-12-01 实测：
# 缺 11-24~11-30，引擎拿 11-23 的 146 家当"昨"，得出涨停 -55%）。
# 这里在收盘后由接口侧做一次幂等补齐，既不依赖人记得跑脚本，也不改历史已有记录。
SENTI_FIELDS = ('date', 'limitUp', 'broken', 'limitDown', 'brokenRate',
                'maxBoards', 'multiBoards', 'highBoard', 'firstBoard',
                'leader', 'leaders', 'source',
                'oneWord', 'bigLoss', 'skyGround', 'earthSky', 'marketAmount',
                'marketVolume', 'ztCodes', 'dtCodes',
                'leaderAlive', 'prevLeaderAlive', 'leaderOverlap', 'nextPremium', 'nextPromote',
                'boardDist', 'dtBoardDist', 'dtMaxBoard', 'aKillStop', 'aKillPool', 'aKillCodes',
                'tenDayTop10', 'leaderPct', 'leaderCodePrev', 'indexPct',
                # v2.3.68：行业二级分布 / 概念标签 / 涨跌家数（每日采集直接落盘，不靠事后回填兜底）
                'sectorZt', 'sectorTop', 'sectorDt', 'dtSectorTop',
                'conceptZt', 'conceptDt', 'conceptTop',
                'advCount', 'decCount', 'flatCount', 'breadthTotal',
                'nextGapUpRate', 'leaderNextGap')

_SECTOR_MAP_CACHE = None


def _sector_map():
    """懒加载全 A 行业/概念映射（data/sector-map.json）；缺文件则空映射，不臆造标签。"""
    global _SECTOR_MAP_CACHE
    if _SECTOR_MAP_CACHE is not None:
        return _SECTOR_MAP_CACHE
    try:
        p = os.path.join(ROOT, 'data', 'sector-map.json')
        _SECTOR_MAP_CACHE = ((json.load(open(p, encoding='utf-8')) or {}).get('stocks') or {})
    except Exception:
        _SECTOR_MAP_CACHE = {}
    return _SECTOR_MAP_CACHE


def _boards_of(code):
    s = _sector_map().get(str(code)) or {}
    l2 = s.get('l2')
    concepts = [str(x).strip() for x in (s.get('c') or []) if str(x).strip()]
    return l2, concepts


def _hist_record(date):
    """按日期取落盘情绪记录（含涨跌家数）；缺文件/缺记录返回 None，不反推。"""
    if not date or not os.path.exists(SENTI_HIST):
        return None
    try:
        data = json.load(open(SENTI_HIST, encoding='utf-8')) or {}
        for h in (data.get('history') or []):
            if h.get('date') == date:
                return h
    except Exception:
        return None
    return None


def _latest_hist_field_before(date, field):
    """取 date 之前最近一条 field 非空的落盘情绪记录。
    晋级率/溢价是 T+1 回填：当日记录次日才回填，早盘最近一条往往还是 null；
    因此向前回溯到上一条真正有值的记录，缺记录/缺文件返回 None，不反推、不填 0。"""
    if not date or not os.path.exists(SENTI_HIST):
        return None
    try:
        data = json.load(open(SENTI_HIST, encoding='utf-8')) or {}
        hist = [h for h in (data.get('history') or [])
                if h.get('date') and h['date'] < date]
        hist.sort(key=lambda h: h['date'])
        for h in reversed(hist):
            if h.get(field) is not None:
                return h
        return None
    except Exception:
        return None


def _attach_sector_concept(rec):
    """把行业二级分布、概念标签挂到当日情绪记录。sector-map 缺失则不写（留空，不填 0/不反推）。"""
    if not rec or not _sector_map():
        return
    zt = [str(c) for c in (rec.get('ztCodes') or [])]
    dt = [str(c) for c in (rec.get('dtCodes') or [])]
    sz, sd, cz, cd = {}, {}, {}, {}
    for c in zt:
        l2, concepts = _boards_of(c)
        if l2:
            sz[l2] = sz.get(l2, 0) + 1
        for t in concepts:
            cz[t] = cz.get(t, 0) + 1
    for c in dt:
        l2, concepts = _boards_of(c)
        if l2:
            sd[l2] = sd.get(l2, 0) + 1
        for t in concepts:
            cd[t] = cd.get(t, 0) + 1
    if sz:
        rec['sectorZt'] = dict(sorted(sz.items(), key=lambda kv: -kv[1]))
        rec['sectorTop'] = [[k, v] for k, v in list(rec['sectorZt'].items())[:6]]
    if sd:
        rec['sectorDt'] = dict(sorted(sd.items(), key=lambda kv: -kv[1]))
        rec['dtSectorTop'] = [[k, v] for k, v in list(rec['sectorDt'].items())[:6]]
    if cz:
        rec['conceptZt'] = dict(sorted(cz.items(), key=lambda kv: -kv[1]))
        rec['conceptTop'] = [[k, v] for k, v in list(rec['conceptZt'].items())[:6]]
    if cd:
        rec['conceptDt'] = dict(sorted(cd.items(), key=lambda kv: -kv[1]))
    ld = rec.get('leader')
    if ld and ld.get('code'):
        l2, concepts = _boards_of(ld['code'])
        if l2:
            ld.setdefault('sector', l2)
        ld['concept'] = concepts
    for x in (rec.get('leaders') or []):
        it = x[0] if isinstance(x, list) else x
        if isinstance(it, dict) and it.get('code'):
            l2, concepts = _boards_of(it['code'])
            if l2:
                it.setdefault('sector', l2)
            it['concept'] = concepts


def _save_senti_history(history):
    """把当日记录幂等合并进 sentiment-history.json（只增不改，按日期排序）。"""
    try:
        data = {}
        if os.path.exists(SENTI_HIST):
            data = json.load(open(SENTI_HIST, encoding='utf-8')) or {}
        hist = data.get('history') or []
        have = set(h.get('date') for h in hist)
        added = 0
        for h in history or []:
            d = h.get('date')
            if not d or d in have:
                continue
            rec = {k: h.get(k) for k in SENTI_FIELDS if h.get(k) is not None}
            # 历史文件里 today 是接口现算的，补写时保留当日快照即可
            hist.append(rec)
            have.add(d)
            added += 1
        if not added:
            return 0
        hist.sort(key=lambda x: x.get('date') or '')
        data['history'] = hist
        data['generatedAt'] = time.strftime('%Y-%m-%d %H:%M:%S')
        tmp = SENTI_HIST + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(data, f, ensure_ascii=False, indent=1)
        os.replace(tmp, SENTI_HIST)
        return added
    except Exception:
        return 0



def _day_stat(rows, date, src='ths'):
    """涨停池列表 → 单日情绪指标。"""
    lbc = [(r.get('lbc') or 0) for r in rows]
    seal = [(r.get('sealFund') or 0) for r in rows]
    amt = [(r.get('amount') or 0) for r in rows]
    ratio = [s / a for s, a in zip(seal, amt) if a]
    return {
        'date': date,
        'limitUp': len(rows),
        'maxBoards': max(lbc) if lbc else 0,
        'multiBoards': len([x for x in lbc if x >= 2]),
        'firstBoard': len([x for x in lbc if x == 1]),
        'highBoard': len([x for x in lbc if x >= 3]),
        'avgSealYi': round(sum(seal) / len(seal) / 1e8, 2) if seal else 0,
        'sealRatio': round(sum(ratio) / len(ratio), 3) if ratio else 0,
        'source': src,
    }


def _patch_senti_record(date, fields):
    """幂等更新历史情绪记录的指定字段（次日溢价回填等），不改其他记录。"""
    try:
        data = {}
        if os.path.exists(SENTI_HIST):
            data = json.load(open(SENTI_HIST, encoding='utf-8')) or {}
        hist = data.get('history') or []
        for h in hist:
            if h.get('date') == date:
                h.update({k: v for k, v in fields.items() if v is not None})
                break
        else:
            return False
        data['history'] = hist
        tmp = SENTI_HIST + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(data, f, ensure_ascii=False, indent=1)
        os.replace(tmp, SENTI_HIST)
        return True
    except Exception:
        return False


def _backfill_premium(history, today_zt_codes):
    """T+1 回填：昨日涨停票今天的开盘均溢价（%）与晋级率（%）。
    缺行情/已回填则跳过，不臆造数字。"""
    if len(history) < 2:
        return
    prev = history[-2]
    codes = prev.get('ztCodes') or []
    if not codes or prev.get('nextPremium') is not None:
        return
    try:
        quotes = fetch_quotes_em([(c, None) for c in codes])
        if isinstance(quotes, dict) and quotes.get('error'):
            return
        prem, promoted, got = [], 0, 0
        for c in codes:
            q = quotes.get(c)
            if not q:
                continue
            pc, op = q.get('preClose') or 0, q.get('open') or 0
            if pc > 0 and op > 0:
                prem.append((op / pc - 1) * 100)
                got += 1
            if c in (today_zt_codes or []):
                promoted += 1
        if got:
            prev['nextPremium'] = round(sum(prem) / got, 2)
            prev['nextPromote'] = round(promoted / len(codes) * 100, 1)
            _patch_senti_record(prev['date'], {
                'nextPremium': prev['nextPremium'], 'nextPromote': prev['nextPromote']})
    except Exception:
        pass


def _derive_leader_links(history):
    """按相邻两条记录推导「领涨存活 / 领涨重合」，补齐历史记录上未落盘的字段。

    存活（leaderAlive）：上一条记录的领涨票，是否仍出现在本记录的涨停池里。
    重合（leaderOverlap）：上一条领涨名单与本记录领涨名单的交集个数。
    缺涨停池或领涨名单时留 null（未知），不臆造 false / 0。
    """
    for i, rec in enumerate(history):
        if i == 0:
            continue
        prev = history[i - 1]
        pl = (prev or {}).get('leader') or {}
        pcode = pl.get('code')
        zt = rec.get('ztCodes')
        # 领涨身位只有 1 板（或未知）时不构成「A 杀」判据：首板个股不是本轮龙头，
        # 它断板只说明轮动无高度，不是上一轮龙头死了。留 null（未知），不臆造 false。
        if pcode and isinstance(zt, list) and (pl.get('lbc') or 0) >= 2:
            alive = pcode in zt
            rec['leaderAlive'] = alive
            rec['prevLeaderAlive'] = alive
        p_codes = [x.get('code') for x in (prev or {}).get('leaders') or []]
        t_codes = [x.get('code') for x in rec.get('leaders') or []]
        if p_codes and t_codes:
            rec['leaderOverlap'] = len(set(p_codes) & set(t_codes))


def build_cycle():
    """返回周期阶段机所需的全部数据：今日、昨日、近 40 日序列、领涨候选。

    ⚠️ 2026-12-01 修正（闸门前视偏差的代码侧根因）：
    9:25 做决策时，当日涨停家数/最高板根本还没收出来（当日池几乎是空的），
    拿它判周期会永远判成冰点、永远不给仓位。所以：
      · today / live＝当日实时（9:15 起就有竞价与涨停池，未收盘时是残缺的），给界面展示；
      · base＝判定基准，取**最后一根完整交易日**（未收盘时＝昨日收盘，收盘后＝今日）；
        9:25 的仓位判定、周期阶段一律用 base，不用 today。
    判定依据的日期放在 asOf（=base.date）。
    """
    history = []
    if os.path.exists(SENTI_HIST):
        try:
            history = (json.load(open(SENTI_HIST, encoding='utf-8')) or {}).get('history') or []
        except Exception:
            history = []

    warnings = []
    s = None
    try:
        s = fetch_sentiment()
    except Exception as e:
        warnings.append('当日情绪获取失败：%s' % e)

    now = time.localtime()
    intraday = (now.tm_hour * 60 + now.tm_min) < (15 * 60 + 5)   # 未收盘：当日统计不完整

    today = None
    live = None
    base = None
    if s:
        zt = s.get('zt') or []
        live = _day_stat(zt, s['date'], 'em')
        live.update({'broken': s['broken'], 'limitDown': s['limitDown'],
                     'brokenRate': s['brokenRate']})
        # 领涨候选（教材抓手）：最高板里首封时间最早的那只
        if zt:
            top = max((x.get('lbc') or 0) for x in zt)
            cands = [x for x in zt if (x.get('lbc') or 0) == top]
            cands.sort(key=lambda x: str(x.get('firstTime') or '99:99:99'))
            c = cands[0]
            live['leader'] = {
                'code': c.get('code'), 'name': c.get('name'), 'lbc': top,
                'firstTime': c.get('firstTime'), 'sector': c.get('sector'),
                'sealFund': c.get('sealFund'), 'amount': c.get('amount'),
                'breakCount': c.get('breakCount') or 0,
            }
            live['leaders'] = [{'code': x.get('code'), 'name': x.get('name'),
                                'lbc': x.get('lbc'), 'firstTime': x.get('firstTime'),
                                'sector': x.get('sector')}
                               for x in sorted(zt, key=lambda x: -(x.get('lbc') or 0))[:8]]
        # 形态/承接计数 + 当日池代码（供领涨存活、次日溢价回填）
        live.update({'oneWord': s.get('oneWord'), 'bigLoss': s.get('bigLoss'),
                     'skyGround': s.get('skyGround'), 'earthSky': s.get('earthSky'),
                     'marketAmount': s.get('marketAmount'),
                     'indexPct': s.get('indexPct'),
                     'advCount': s.get('advCount'), 'decCount': s.get('decCount'),
                     'flatCount': s.get('flatCount'), 'breadthTotal': s.get('breadthTotal'),
                     'breadthSource': s.get('breadthSource'),
                     'ztCodes': s.get('ztCodes'), 'dtCodes': s.get('dtCodes')})
        _attach_sector_concept(live)

        # today = 当日实时（9:15 起就有竞价/涨停池，未收盘时是不完整的）
        today = live
        hist = [h for h in history if h['date'] != today['date']]
        if intraday:
            # 未收盘：当日数据给界面实时展示，判定基准取最后一根完整交易日
            base = hist[-1] if hist else None
            history = hist
        else:
            base = today
            history = hist + [today]

    history.sort(key=lambda x: x['date'])
    history = history[-40:]

    # 冰点计数：涨停 < 50 视为冰点日
    ice = 0
    for h in history:
        ice = ice + 1 if (h.get('limitUp') or 0) < 50 else 0
        h['iceStreak'] = ice

    prev = history[-2] if len(history) >= 2 else None

    # 历史记录补推领涨存活/重合（含作为基准日的最近一条完整交易日）
    _derive_leader_links(history)

    # 领涨存活/重合：prev 领涨今日是否还在涨停池；prev 领涨与今日领涨的重合度。
    if today:
        pl = (prev or {}).get('leader') if prev else None
        # 身位 ≥2 的领涨才算「上一轮龙头」；首板日留空，不判 A 杀（同 _derive_leader_links）
        if pl and pl.get('code') and (pl.get('lbc') or 0) >= 2:
            alive = pl['code'] in (today.get('ztCodes') or [])
            today['leaderAlive'] = alive
            today['prevLeaderAlive'] = alive
        # 昨日领涨今日涨跌幅（leaderPct，v2.3.62 补实时）：
        # 与 rebuild_history_pool 同口径——上一交易日领涨（身位≥2）今天的实际涨跌幅。
        # 盘中/盘后 9:15 起用基准日（base）的领涨做参照；收盘后 today 即基准，参照 history[-2]（=prev）。
        # 9:15 前集合竞价还没开始，行情接口返回的是昨日收盘涨跌幅，不能当成「今日」写（否则盘前显示假数）。
        try:
            if (not intraday) or (now.tm_hour * 60 + now.tm_min) >= 9 * 60 + 15:
                ref = base if intraday else prev
                rl = ((ref or {}).get('leader') or {})
                rcode = rl.get('code')
                if rcode and (rl.get('lbc') or 0) >= 2:
                    _q = fetch_quotes([(rcode, 1 if str(rcode).startswith(('6', '9')) else 0)])
                    _row = _q.get(str(rcode)) if isinstance(_q, dict) else None
                    if _row and _row.get('changePct') is not None:
                        today['leaderPct'] = round(float(_row['changePct']), 2)
                        today['leaderCodePrev'] = rcode
        except Exception:
            pass
        pCodes = [x.get('code') for x in (prev or {}).get('leaders') or []]
        tCodes = [x.get('code') for x in (today.get('leaders') or [])]
        today['leaderOverlap'] = len(set(pCodes) & set(tCodes))
        # A 杀老标当日止跌计数（龙行刺《2期第1课》修复信号②）：
        # 候选＝上一交易日仍在 A 杀通道里的票（rebuild 逐票日 K 落盘），
        # 今日用实际报价判「收盘/现价 ≥ 昨收」＝止跌，缺报价的票不计、并标记不完整。
        acodes = (prev or {}).get('aKillCodes') if prev else None
        if acodes:
            ok = True
            stop = 0
            still = 0
            try:
                pairs = [(c, None) for c in acodes[:200]]
                q, _ = fetch_quotes_resilient(pairs)
                for c in acodes[:200]:
                    row = (q or {}).get(str(c)) if isinstance(q, dict) else None
                    if not row or row.get('price') is None or row.get('preClose') in (None, 0):
                        ok = False
                        continue
                    if float(row['price']) >= float(row['preClose']):
                        stop += 1
                    else:
                        still += 1
            except Exception:
                ok = False
            if ok:
                today['aKillStop'] = stop
                today['aKillPool'] = still
                today['aKillCodes'] = acodes
    # 收盘后回填前一日 T+1 溢价/晋级率
    if not intraday:
        _backfill_premium(history, today.get('ztCodes') if today else [])

    # 情绪序列缺口检测：history 的「上一条」不一定是真正的上一个交易日。
    # 2026-12-01 踩过：11-24~11-30 五天没写进文件，judgeCycle 拿 11-23 的 146 家
    # 当"昨"，算出「涨停 -55%」，而真实上一天是完全不同的量级。
    # 这里只负责如实报告缺口，判定侧的降级由 js/cycle.js 处理。
    # 日历优先用指数日K，取不到就退化为「算工作日」——宁可粗一点，也不能假装没缺。
    history_gap = None
    bdate = (base or {}).get('date') or ''
    if bdate and len(history) >= 2:
        prev_d = history[-2].get('date') or ''
        inside = []
        try:
            ds = _index_dates(40) or []
            inside = sorted([d for d in ds if prev_d < d < bdate])
        except Exception:
            inside = []
        if not inside and prev_d and bdate:
            try:
                from datetime import datetime, timedelta
                da = datetime.strptime(prev_d, '%Y%m%d')
                db = datetime.strptime(bdate, '%Y%m%d')
                d = da
                while True:
                    d += timedelta(days=1)
                    if d >= db:
                        break
                    if d.weekday() < 5:
                        inside.append(d.strftime('%Y%m%d'))
            except Exception:
                inside = []
        if inside:
            history_gap = {
                'days': len(inside), 'from': inside[0], 'to': inside[-1],
                'prevDate': prev_d, 'prevLimitUp': history[-2].get('limitUp'),
                'approx': True,
            }

    # 基准落后检测：判定基准是 base（最后一根完整交易日），若当日已开盘而 base 还很旧，
    # 说明情绪序列没在收盘后写入 —— 判定用的是几天前的市场，必须显式告诉用户。
    stale_gap = None
    tdate = (today or {}).get('date') or ''
    if bdate and tdate and bdate < tdate:
        between = []
        try:
            ds = _index_dates(40) or []
            between = sorted([d for d in ds if bdate < d < tdate])
        except Exception:
            between = []
        if not between:
            try:
                from datetime import datetime, timedelta
                da = datetime.strptime(bdate, '%Y%m%d')
                db = datetime.strptime(tdate, '%Y%m%d')
                d = da
                while True:
                    d += timedelta(days=1)
                    if d >= db:
                        break
                    if d.weekday() < 5:
                        between.append(d.strftime('%Y%m%d'))
            except Exception:
                between = []
        if between:
            stale_gap = {'days': len(between), 'from': between[0], 'to': between[-1],
                         'baseDate': bdate}

    # 收盘后自动补一条当日记录（幂等，只增不改）。盘中不写，避免把半天数据固化。
    # 2026-12-15 修：周末/节假日行情快照仍是上一交易日，若按当天日期落盘会写成
    # 「周末幻影记录」（1205/1206、1212/1213 两两重复）。非交易日直接不落盘。
    if (today and is_trade_day() and time.strftime('%H%M') >= '1530'
            and today.get('date') == time.strftime('%Y%m%d')):
        n_added = _save_senti_history(history)
        if n_added and history_gap:
            warnings.append('今日情绪已自动补入历史文件（%d 条）' % n_added)

    return {
        'date': today['date'] if today else (prev['date'] if prev else ''),
        'asOf': (base or {}).get('date'),
        'intraday': intraday,
        'live': live,
        'today': today,
        'base': base,
        'prev': prev,
        'history': history,
        'historyGap': history_gap,
        'staleGap': stale_gap,
        'iceStreak': ice,
        'leaders': (today or {}).get('leaders') or [],
        'leader': (today or {}).get('leader'),
        'warnings': warnings,
        'source': '同花顺涨停池(历史) + 东财涨停/炸板/跌停池(当日)',
    }


# ---------------- 9:25 集合竞价（当日短线博弈） ----------------
# 依据教材《集合竞价》（庄主/快手庄庄）：
#   1) 9:15-9:20 可撤单，主力可诱多诱空；9:20-9:25 不可撤单，量价才是真实意图
#   2) 上方未匹配量看颜色（红肥绿瘦＝多头），下方匹配量看量价配合
#   3) 挂单时间 9:24:40-9:24:55；弱转强买单挂现价 +1%~+3%，
#      强转弱卖单挂现价 -5%~-10%（按开盘价成交）
# 可自动量化的部分：竞价高开幅度、竞价成交额/昨日成交额、竞价换手、
#   未匹配买量（买一量）、昨日身份（连板/炸板/封单）。逐秒红绿柱无公开接口，只能人工看盘。

def _index_dates(days=16):
    """上证指数日K日期序列（倒序），用于判定最近交易日。"""
    def run():
        return [r['date'].replace('-', '') for r in fetch_kline('000001', '1', days)]
    return _cached('idx_dates', 180, run)


def is_trade_day(now=None):
    """今天是不是交易日（2026-12-12 修：周末/节假日不再伪造「今日竞价」）。

    判定顺序：
      1) 周六日直接 False；
      2) 9:15 前不判（日K与快照都还是昨天，直接放行，由 market_phase 的「盘前」接管）；
      3) 指数日K已含今天（收盘后落地）→ True；
      4) 否则看上证指数实时快照的时间戳是不是今天：不是 → 今天没有行情，休市。
         这条同时覆盖法定节假日（工作日但整天没有新行情）。
    查询失败时按交易日放行，宁可显示旧数据也不误杀正常交易日。"""
    t = now or time.localtime()
    if t.tm_wday >= 5:
        return False
    hm = t.tm_hour * 100 + t.tm_min
    if hm < 915:
        return True
    today = time.strftime('%Y%m%d', t)
    ds = _index_dates() or []
    if today in ds:
        return True
    try:
        q = fetch_quotes([('000001', '1')]).get('000001') or {}
        qt = str(q.get('time') or '')[:8]
        if qt:
            return qt == today
    except Exception:
        pass
    return True


def _prev_weekday(ymd):
    """日期往前找最近的工作日（只跳周末）。指数日历拿不到时的兜底，
    避免「基准日 = 今天」把当日自己的涨停池当成昨日涨停池（2026-12-14 事故）。"""
    try:
        t = time.strptime(str(ymd), '%Y%m%d')
    except Exception:
        return None
    for _ in range(15):
        t = time.localtime(time.mktime(t) - 86400)
        if t.tm_wday < 5:
            return time.strftime('%Y%m%d', t)
    return None


def resolve_auction_dates(now=None):
    """(base_date, auction_date)
    base_date：'昨日身份'的基准日＝最近一个已收盘交易日；
    auction_date：竞价数据所属日。盘中/收盘后＝今天（用于复盘演练）。

    2026-12-03 修：原实现只要「今天已出现在指数日K里」就把 base 换成今天，
    但盘中今天的涨停池根本还没形成（东财返回空），于是 9:30 一过推荐名单整体消失
    ——用户看到的「9:25 有、现在没有」有一半是这个原因。盘中必须固定用昨日基准。

    2026-12-12 修：非交易日（周末/法定假日）绝不能把今天当竞价日。原来周末返回
    (20261211, 20261212)，replay 模式拿腾讯分时第一根「还原」竞价，而腾讯在休市日
    返回的是上一交易日的分时，于是 12-11 的竞价被当成 12-12 的竞价，庄主/龙行刺
    照常出票。现在休市日的竞价日固定取最近一个已收盘交易日，base 取它的前一日。"""
    t = now or time.localtime()
    today = time.strftime('%Y%m%d', t)
    ds = _index_dates() or []
    hm = t.tm_hour * 100 + t.tm_min
    trade_today = is_trade_day(t)
    # 2026-12-14 修：指数日K拿不到（弱网/重启后缓存空）时，原来会 return (today, today)，
    # 于是「昨日涨停池」变成今天自己的涨停池，候选全是一字板 → 当天 0 只可买。
    # 现在一律退回「最近工作日」，宁可基准日保守，也不拿自己的当日池冒充昨日池。
    def _prevset(excl_today=True):
        # 指数日K是倒序返回的，必须排一次序再取「最近」，否则拿到的可能是一周前的日期
        prev = sorted([d for d in ds if d < today])
        if not prev:
            fb = _prev_weekday(today)
            if fb:
                prev = [fb]
        return prev
    # 收盘（15:00）前：昨日身份只能是「今天以前」的最近交易日，绝不能取今天
    if trade_today and hm < 1500:
        prev = _prevset()
        base = prev[-1] if prev else today
        if base == today:
            fb = _prev_weekday(today)
            base = fb or today
        return base, today
    # 2026-12-14 修：交易日已收盘、但东财指数日K当天还没更新（常常拖到晚上）时，
    # 原来会退到「上一交易日」，于是收盘后整页变成昨天的复盘名单，用户看到的推荐全是旧的
    # （实测 12-14 17:30 整页还在显示 12-11 的名单）。交易日过了 15:00，竞价日就是今天，
    # 基准日取「今天之前」最近的交易日。
    if trade_today and hm >= 1500:
        prev = _prevset()
        base = prev[-1] if prev else (_prev_weekday(today) or today)
        return base, today
    if trade_today and today in ds:
        return today, today
    prev = _prevset()
    if not prev:
        return today, today
    auc = prev[-1]
    base = prev[-2] if len(prev) >= 2 else (ds[-1] if ds else (_prev_weekday(auc) or auc))
    return base, auc


def market_phase(now=None):
    t = now or time.localtime()
    if t.tm_wday >= 5:
        return 'holiday', '周末休市'
    hm = t.tm_hour * 100 + t.tm_min
    if hm < 915:
        return 'pre', '盘前·竞价未开始（9:15 才有数据）'
    if hm < 920:
        return 'auction_open', '竞价可撤单 9:15-9:20（参考性弱）'
    if hm < 925:
        return 'auction_locked', '竞价不可撤单 9:20-9:25（量价真实）'
    if hm < 930:
        return 'ready', '竞价已定 9:25-9:30（可挂单执行）'
    if hm < 1500:
        return 'open', '已开盘（竞价数据已定，转盘中确认）'
    return 'closed', '已收盘（当日复盘）'


def _limit_pct_of(code):
    c = str(code)
    if c.startswith(('300', '301', '688')):
        return 20.0
    if c.startswith(('8', '4')):
        return 30.0
    return 10.0


def _minute_first(code):
    """当日分时第一根（0930）：收盘后仍可还原 9:25 竞价成交价/量/额。
    腾讯分时接口累计值，09:30 这一根即为集合竞价撮合结果。
    主域名 web.ifzq 在批量请求下会返回 501，因此优先用 ifzq.gtimg.cn。"""
    sym = tencent_symbol(code)
    last = None
    for host in ('ifzq.gtimg.cn', 'web.ifzq.gtimg.cn'):
        url = 'https://%s/appstock/app/minute/query?code=%s' % (host, sym)
        try:
            req = Request(url, headers={'User-Agent': 'Mozilla/5.0'})
            j = json.loads(urlopen(req, timeout=8).read().decode('utf-8'))
        except Exception as e:
            last = e
            continue
        node = (j.get('data') or {}).get(sym) or {}
        rows = ((node.get('data') or {}).get('data') or [])
        if not rows:
            return None
        parts = str(rows[0]).split()
        if len(parts) < 4 or parts[0] != '0930':
            return None
        return {'price': float(parts[1]), 'volume': float(parts[2]), 'amount': float(parts[3])}
    raise last if last else RuntimeError('minute fetch failed')


# ---------------- 实盘日志（后台采集器写入，页面读取） ----------------
LIVE_DIR = os.path.join(ROOT, 'data', 'live')


def _jsonl_rows(path):
    rows = []
    if not os.path.exists(path):
        return rows
    try:
        with open(path, encoding='utf-8') as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    rows.append(json.loads(line))
                except Exception:
                    pass  # 单行坏了跳过，不让整份日志读不出来
    except Exception:
        pass
    return rows


# ---------------- 早盘 9:30-10:00 推荐记录 ----------------
# 推荐由 js/morning.js 从 9:25 竞价结果推导；这里只负责落盘与合并。
# 状态（可买/封板/破位/过期）每次按现价现算，不写死在文件里。
MORNING_DIR = os.path.join(LIVE_DIR, 'morning')
MORNING_LOG = os.path.join(LIVE_DIR, 'morning.jsonl')
_DATE_RE = re.compile(r'^\d{4}-\d{2}-\d{2}$')
_MORNING_FIELDS = ('name', 'grade', 'score', 'gap', 'aucPrice', 'buyLow', 'buyHigh',
                   'stop', 'shares', 'amount', 'lu', 'slot', 'rank', 'reason', 'reasons',
                   'source', 'createdAt', 'date')


def _morning_path(date):
    return os.path.join(MORNING_DIR, '%s.json' % date)


def _morning_state(date):
    if not _DATE_RE.match(str(date or '')):
        return {'date': date, 'recs': [], 'error': '日期格式应为 YYYY-MM-DD'}
    path = _morning_path(date)
    if not os.path.exists(path):
        return {'date': date, 'recs': [], 'lock': None, 'updatedAt': None}
    try:
        with open(path, encoding='utf-8') as f:
            data = json.load(f)
        return {'date': date, 'recs': data.get('recs') or [],
                'lock': data.get('lock') or None,
                'updatedAt': data.get('updatedAt')}
    except Exception as e:
        return {'date': date, 'recs': [], 'lock': None, 'error': '记录损坏：%s' % e}


def _morning_write(date, recs, lock=None):
    os.makedirs(MORNING_DIR, exist_ok=True)
    # 未显式传 lock 时保留已有锁单快照（写记录不能把 9:24 的锁冲掉）
    if lock is None:
        old = _morning_state(date)
        lock = old.get('lock')
    state = {'date': date, 'recs': recs, 'lock': lock,
             'updatedAt': time.strftime('%Y-%m-%d %H:%M:%S')}
    path = _morning_path(date)
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(state, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)          # 原子替换：写到一半断电也不会留下半份 JSON
    return state


def _morning_events(events):
    if not events:
        return
    try:
        os.makedirs(LIVE_DIR, exist_ok=True)
        with open(MORNING_LOG, 'a', encoding='utf-8') as f:
            for e in events:
                e = dict(e)
                e.setdefault('at', time.strftime('%Y-%m-%d %H:%M:%S'))
                f.write(json.dumps(e, ensure_ascii=False) + '\n')
    except Exception:
        pass                        # 事件日志写不进去不影响主记录


def morning_add(date, recs):
    """合并当天推荐。按代码去重；用户已标记的记录不被新推导覆盖。"""
    if not _DATE_RE.match(str(date or '')):
        return False, '日期格式应为 YYYY-MM-DD', None
    if not isinstance(recs, list):
        return False, 'recs 必须是数组', None
    state = _morning_state(date)
    if state.get('error'):
        return False, state['error'], None
    out = []
    by = {}
    for r in state['recs']:
        code = str(r.get('code', ''))
        if not code.isdigit():
            continue
        by[code] = len(out)
        out.append(dict(r, code=code))
    events = []
    for src in recs[:10]:
        if not isinstance(src, dict):
            continue
        code = str(src.get('code', ''))
        if not code.isdigit():
            continue
        clean = {k: src[k] for k in _MORNING_FIELDS if k in src}
        clean['code'] = code
        i = by.get(code)
        if i is None:
            by[code] = len(out)
            record = dict(clean, date=date, mark=None, markAt=None, tradePrice=None)
            out.append(record)
            events.append({'event': 'add', 'date': date, 'code': code,
                           'name': record.get('name'), 'score': record.get('score')})
        else:
            old = out[i]
            out[i] = dict(old, **clean)
    out.sort(key=lambda x: int(x.get('rank') or 99))
    saved = _morning_write(date, out)
    _morning_events(events)
    return True, '已记录 %d 只' % len(events), saved


def morning_lock(date, lock):
    """9:24 挂单窗口的锁单快照：把当日挂单清单定死，之后页面不再重算。"""
    if not _DATE_RE.match(str(date or '')):
        return False, '日期格式应为 YYYY-MM-DD', None
    if not isinstance(lock, dict) or not lock.get('lockedAt'):
        return False, '锁单快照缺少 lockedAt', None
    if not isinstance(lock.get('chosen') or [], list):
        return False, '锁单快照的 chosen 必须是数组', None
    # 只保留可序列化的执行字段，防止页面把整包行情塞进来
    keep = ('lockedAt', 'date', 'orderWindow', 'canBuy', 'criteria')
    clean = {k: lock[k] for k in keep if k in lock}
    chosen_fields = ('code', 'name', 'grade', 'score', 'gap', 'aucPrice',
                     'orderLow', 'orderHigh', 'orderPrice', 'stop',
                     'shares', 'amount', 'positionPct', 'why', 'reasons')
    clean['chosen'] = [{k: o[k] for k in chosen_fields if k in o}
                       for o in (lock.get('chosen') or [])[:6]]
    clean['standby'] = [{k: o[k] for k in chosen_fields if k in o}
                        for o in (lock.get('standby') or [])[:6]]
    state = _morning_state(date)
    if state.get('error'):
        return False, state['error'], None
    saved = _morning_write(date, state['recs'], lock=clean)
    _morning_events([{'event': 'lock', 'date': date,
                      'canBuy': clean.get('canBuy'),
                      'lockedAt': clean.get('lockedAt')}])
    return True, '已锁定今日挂单', saved


def morning_mark(date, code, action, price):
    """标记已买/放弃/撤销。只改标记字段，不改推荐原文。"""
    if not _DATE_RE.match(str(date or '')):
        return False, '日期格式应为 YYYY-MM-DD', None
    if not code or action not in ('bought', 'skip', 'undo'):
        return False, '参数不完整或动作不合法', None
    state = _morning_state(date)
    if state.get('error'):
        return False, state['error'], None
    recs = state['recs']
    hit = None
    for r in recs:
        if str(r.get('code')) == str(code):
            hit = r
            break
    if hit is None:
        return False, '当天推荐记录里没有这只票', None
    stamp = time.strftime('%H:%M:%S')
    if action == 'bought':
        hit['mark'] = 'bought'
        hit['markAt'] = stamp
        try:
            hit['tradePrice'] = float(price) if price not in (None, '') else None
        except (TypeError, ValueError):
            hit['tradePrice'] = None
    elif action == 'skip':
        hit['mark'] = 'skip'
        hit['markAt'] = stamp
        hit['tradePrice'] = None
    else:
        hit['mark'] = None
        hit['markAt'] = None
        hit['tradePrice'] = None
    saved = _morning_write(date, recs)
    _morning_events([{'event': action, 'date': date, 'code': str(code),
                      'price': hit.get('tradePrice')}])
    return True, '已更新', saved


# ---------------- 小冰实盘 · 模拟交易账本 ----------------
# 从 9:30 起用 10 万本金模拟交易，不接真实下单。选股复用 js/papersim.js（同一份引擎），
# 账本与真实实盘日志（results.jsonl）完全隔离。账本为「单一跨日持久账本」
# data/live/papersim/account.json，cash/positions/trades 跨日延续（有记忆）；
# 事件流水 append 到 data/live/papersim.jsonl。
PAPERSIM_DIR = os.path.join(LIVE_DIR, 'papersim')
PAPERSIM_ACCT = os.path.join(PAPERSIM_DIR, 'account.json')
PAPERSIM_LOG = os.path.join(LIVE_DIR, 'papersim.jsonl')
_PAPERSIM_FIELDS = ('code', 'name', 'grade', 'score', 'date', 'buyAt', 'buy', 'shares',
                    'amount', 'stop', 'lu', 'positionPct', 'why', 'reasons',
                    'sold', 'sellPrice', 'sellAt', 'sellDate', 'sellReason', 'pnl', 'pnlPct')


def _papersim_state(date=None):
    """四人账户页的汇总口径。

    2026-12-12 起：真账是 auto_track 的四本连续账本（每人 10 万、滚动复利、不自负盈亏重置）。
    旧的单本 account.json 每天会被 tick 重新造一份 10 万，页面就显示成「每天重置十万」。
    所以先读四人账本汇总；只有四人账本不存在时，才退回旧的单人账本。
    """
    try:
        acc = auto_track_accounts() or {}
        keys = [k for k in acc if isinstance(acc.get(k), dict) and acc[k].get('initial')]
        if keys:
            capital = sum(float(acc[k].get('initial') or 0) for k in keys)
            cash = sum(float(acc[k].get('cash') or 0) for k in keys)
            positions = []
            for k in keys:
                for p in (acc[k].get('positions') or []):
                    q = dict(p)
                    q['account'] = k
                    positions.append(q)
            led = _load_ledger() or {}
            return {'date': date or time.strftime('%Y-%m-%d'),
                    'capital': round(capital, 2), 'cash': round(cash, 2),
                    'positions': positions, 'trades': [],
                    'updatedAt': led.get('updatedAt'),
                    'source': 'four-accounts'}
    except Exception as e:
        print('[papersim] 汇总四人账本失败，退回单人账本：%s' % e)
    if not os.path.exists(PAPERSIM_ACCT):
        return {'date': date or time.strftime('%Y-%m-%d'), 'capital': 100000, 'cash': 100000,
                'positions': [], 'trades': [], 'updatedAt': None}
    try:
        with open(PAPERSIM_ACCT, encoding='utf-8') as f:
            data = json.load(f)
        return {'date': date or time.strftime('%Y-%m-%d'),
                'capital': data.get('capital', 100000),
                'cash': data.get('cash', 100000),
                'positions': data.get('positions') or [],
                'trades': data.get('trades') or [],
                'updatedAt': data.get('updatedAt')}
    except Exception as e:
        return {'date': date or time.strftime('%Y-%m-%d'), 'capital': 100000, 'cash': 100000,
                'positions': [], 'trades': [], 'error': '账本损坏：%s' % e}


def _papersim_write(payload):
    os.makedirs(PAPERSIM_DIR, exist_ok=True)
    state = {'capital': payload.get('capital', 100000),
             'cash': payload.get('cash'), 'positions': payload.get('positions') or [],
             'trades': payload.get('trades') or [],
             'updatedAt': time.strftime('%Y-%m-%d %H:%M:%S')}
    tmp = PAPERSIM_ACCT + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(state, f, ensure_ascii=False, indent=2)
    os.replace(tmp, PAPERSIM_ACCT)
    return state


def _papersim_events(events):
    if not events:
        return
    try:
        os.makedirs(LIVE_DIR, exist_ok=True)
        with open(PAPERSIM_LOG, 'a', encoding='utf-8') as f:
            for e in events:
                e = dict(e)
                e.setdefault('at', time.strftime('%Y-%m-%d %H:%M:%S'))
                f.write(json.dumps(e, ensure_ascii=False) + '\n')
    except Exception:
        pass


def papersim_save(date, payload):
    """落盘模拟账户（跨日持久）：只保留可序列化账本字段，防止整包行情塞进来。"""
    if not _DATE_RE.match(str(date or '')):
        return False, '日期格式应为 YYYY-MM-DD', None
    positions = payload.get('positions') or []
    trades = payload.get('trades') or []
    clean_pos = [{k: p.get(k) for k in _PAPERSIM_FIELDS if k in p}
                 for p in positions if isinstance(p, dict)]
    clean_tr = [{k: t.get(k) for k in ('type', 'date', 'at', 'code', 'name',
                                       'price', 'shares', 'amount', 'reason', 'cashAfter')
                 if k in t} for t in trades if isinstance(t, dict)]
    saved = _papersim_write({
        'capital': payload.get('capital', 100000),
        'cash': payload.get('cash'),
        'positions': clean_pos,
        'trades': clean_tr,
    })
    return True, '已保存', saved


# ---------- 真实持仓（服务端持久化：AI 可按天更新，不再只躺在浏览器 localStorage） ----------
HOLDINGS_FILE = os.path.join(LIVE_DIR, 'holdings.json')
# ---------- 自动跟踪账本（2026-12-03）：推荐即视为已买，四套分开记，固定 1 手 ----------
AUTO_TRACK_DIR = os.path.join(LIVE_DIR, 'auto-track')


MINUTE_DIR = os.path.join(ROOT, 'data', 'live', 'minute')
# JSON 只是兜底缓存（主存是 PG 的 minute_bars），保留最近 N 个交易日即可。
# 不设上限的话，全池落盘一年就是几十万个碎文件，NTFS 目录和杀软扫描都会拖慢。
MINUTE_CACHE_KEEP_DAYS = 30


def _prune_minute_cache(keep=MINUTE_CACHE_KEEP_DAYS):
    """只保留最近 keep 个日期目录，超期整目录删除。失败不影响主流程。"""
    try:
        import shutil
        days = sorted(x for x in os.listdir(MINUTE_DIR)
                      if len(x) == 8 and x.isdigit() and os.path.isdir(os.path.join(MINUTE_DIR, x)))
        for old in days[:-keep]:
            shutil.rmtree(os.path.join(MINUTE_DIR, old), ignore_errors=True)
        if len(days) > keep:
            print('[minute] 清理过期分时缓存 %d 天，保留最近 %d 天' % (len(days) - keep, keep))
    except Exception as e:
        print('[minute] 清理缓存失败：%s' % e)



def minute_bars(code, date=None):
    """当日/指定日 1 分钟 K（东财 klt=1）。交易时段内实时重取，收盘后走本地缓存。"""
    code = str(code or '').strip()
    date = (date or time.strftime('%Y%m%d')).replace('-', '')
    if len(code) != 6 or not code.isdigit():
        return {'code': code, 'date': date, 'bars': []}
    d = os.path.join(MINUTE_DIR, date)
    f = os.path.join(d, code + '.json')
    now = time.localtime()
    today = time.strftime('%Y%m%d')
    hm = now.tm_hour * 100 + now.tm_min
    live = (date == today and 915 <= hm < 1505 and now.tm_wday < 5)
    # 数据库优先，但盘中不能读库：库里是上一次落库的快照，盘中读库会把 09:31 的价
    # 冻结一整天，买点按快照价判断就失真。盘中最新的唯一可信来源是行情源本身。
    if PG_ON and not live:
        try:
            got = PG_STORE.minute_get(code, date)
            bars_g = (got or {}).get('bars') or []
            # 收盘后补全：库里可能是盘中写入的半日数据，不足 235 根就重取一次
            half_day = (date == today and 1505 <= hm <= 1900 and len(bars_g) < 235)
            if bars_g and not half_day:
                return got
        except Exception as e:
            print('[pg] 读分时失败，回退缓存：%s' % e)
    if not os.path.exists(d):
        # 每天首次落新目录时顺手做保留清理：JSON 只是兜底缓存，主存是库
        try:
            os.makedirs(d, exist_ok=True)
            _prune_minute_cache()
            if PG_ON:
                try:
                    dropped = PG_STORE.prune_minute_partitions(24)
                    if dropped:
                        print('[pg] 清理过期分时分区：%s' % ','.join(dropped))
                except Exception as e:
                    print('[pg] 分区清理失败（不影响取数）：%s' % e)
        except Exception:
            pass
    if not live and os.path.exists(f):
        try:
            with open(f, 'r', encoding='utf-8') as fh:
                cached = json.load(fh)
            # 收盘后缓存不完整（盘中只取到一半）则重取一次，保证回放/优化有全天分时
            bars_c = cached.get('bars') or []
            need_full = (date == today and 1505 <= hm <= 1900 and len(bars_c) < 235)
            if not need_full:
                return cached
        except Exception:
            pass
    secid = ('1.' if code.startswith('6') else '0.') + code
    url = ('https://push2his.eastmoney.com/api/qt/stock/kline/get?'
           'secid=%s&fields1=f1,f3&fields2=f51,f52,f53,f54,f55,f56'
           '&klt=1&fqt=1&lmt=300&end=%s' % (secid, date))
    bars = []
    try:
        req = Request(url, headers={'User-Agent': 'Mozilla/5.0'})
        j = json.loads(urlopen(req, timeout=10).read().decode('utf-8'))
        rows = ((j.get('data') or {}).get('klines') or [])
        for s in rows:
            a = str(s).split(',')
            if len(a) < 6:
                continue
            bars.append({
                't': a[0][11:13] + a[0][14:16],
                'o': float(a[1]), 'c': float(a[2]), 'h': float(a[3]),
                'l': float(a[4]), 'v': float(a[5]),
            })
    except Exception:
        bars = []
    if not bars:
        # 东财分时偶发断连：退回腾讯 1 分钟 K（近两个交易日）
        try:
            sym = tencent_symbol(code)
            u2 = 'https://ifzq.gtimg.cn/appstock/app/kline/mkline?param=%s,m1,,320' % sym
            req2 = Request(u2, headers={'User-Agent': 'Mozilla/5.0'})
            j2 = json.loads(urlopen(req2, timeout=10).read().decode('utf-8'))
            node = (j2.get('data') or {}).get(sym) or {}
            rows2 = node.get('m1') or []
            for r in rows2:
                if not isinstance(r, list) or len(r) < 6:
                    continue
                t = str(r[0])
                if not t.startswith(date):
                    continue
                bars.append({
                    't': t[8:10] + t[10:12],
                    'o': float(r[1]), 'c': float(r[2]), 'h': float(r[3]),
                    'l': float(r[4]), 'v': float(r[5]),
                })
        except Exception:
            bars = []
    try:
        os.makedirs(d, exist_ok=True)
        with open(f, 'w', encoding='utf-8') as fh:
            json.dump({'code': code, 'date': date, 'bars': bars}, fh, ensure_ascii=False)
    except Exception:
        pass
    if PG_ON and bars:
        try:
            PG_STORE.minute_put(code, date, bars)
        except Exception as e:
            print('[pg] 写分时失败（JSON 已写）：%s' % e)
    return {'code': code, 'date': date, 'bars': bars}


# ==================== 做T胜率统计（按历史分时回放） ====================
def _t_bars(code, day):
    if PG_ON:
        try:
            got = PG_STORE.minute_get(code, day)
            b = (got or {}).get('bars') or []
            if len(b) >= 100:
                return b
        except Exception:
            pass
    f = os.path.join(MINUTE_DIR, day, str(code) + '.json')
    try:
        with open(f, 'r', encoding='utf-8') as fh:
            j = json.load(fh)
        bars = j.get('bars') or []
        return bars if len(bars) >= 100 else []
    except Exception:
        return []


def t_minute_days(code):
    """这只票有完整分时的交易日列表（>=100 根）"""
    out = []
    try:
        for d in sorted(os.listdir(MINUTE_DIR)):
            if _t_bars(code, d):
                out.append(d)
    except Exception:
        pass
    return out


def t_simulate_day(bars):
    """在一日的分钟数据上回放三种做T口径，返回各自的当日收益（%）与是否做成"""
    res = []
    o = bars[0]['o']
    close = bars[-1]['c']
    pv = 0.0
    vsum = 0.0
    for b in bars:
        pv += b['c'] * (b['v'] or 0)
        vsum += (b['v'] or 0)
    vwap = pv / vsum if vsum else o

    # T1 高抛低吸（先卖后买）：开盘 +2% 先卖 1/3，回落 1.5% 接回
    sell = o * 1.02
    si = next((i for i, b in enumerate(bars) if b['h'] >= sell), -1)
    if si >= 0:
        bi = next((i for i in range(si + 1, len(bars)) if bars[i]['l'] <= sell * 0.985), -1)
        buy = sell * 0.985 if bi >= 0 else close
        res.append({'id': 'T1', 'name': '高抛低吸（先卖后买）', 'done': bi >= 0,
                    'pct': round((sell - buy) / sell * 100, 2)})

    # T2 低吸高抛（先买后卖）：开盘 -2% 先买 1/3，冲高 1.5% 卖出
    buy2 = o * 0.98
    bi2 = next((i for i, b in enumerate(bars) if b['l'] <= buy2), -1)
    if bi2 >= 0:
        si2 = next((i for i in range(bi2 + 1, len(bars)) if bars[i]['h'] >= buy2 * 1.015), -1)
        sell2 = buy2 * 1.015 if si2 >= 0 else close
        res.append({'id': 'T2', 'name': '低吸高抛（先买后卖）', 'done': si2 >= 0,
                    'pct': round((sell2 - buy2) / buy2 * 100, 2)})

    # T3 均价回归（先卖后买）：冲上均价 +2% 卖，回落到均价 -1% 接回
    hi3 = vwap * 1.02
    si3 = next((i for i, b in enumerate(bars) if b['h'] >= hi3), -1)
    if si3 >= 0:
        bi3 = next((i for i in range(si3 + 1, len(bars)) if bars[i]['l'] <= vwap * 0.99), -1)
        buy3 = vwap * 0.99 if bi3 >= 0 else close
        res.append({'id': 'T3', 'name': '均价回归（先卖后买）', 'done': bi3 >= 0,
                    'pct': round((hi3 - buy3) / hi3 * 100, 2)})
    return res


def t_tactics_stats(code):
    days = t_minute_days(code)
    agg = {}
    for d in days:
        for r in t_simulate_day(_t_bars(code, d)):
            a = agg.setdefault(r['id'], {'id': r['id'], 'name': r['name'], 'rounds': 0, 'wins': 0, 'sum': 0.0})
            a['rounds'] += 1
            a['wins'] += 1 if r['pct'] > 0 else 0
            a['sum'] += r['pct']
    tactics = []
    for a in agg.values():
        tactics.append({'id': a['id'], 'name': a['name'], 'rounds': a['rounds'], 'wins': a['wins'],
                        'winRate': round(a['wins'] / a['rounds'] * 100, 1) if a['rounds'] else 0,
                        'avgPct': round(a['sum'] / a['rounds'], 2) if a['rounds'] else 0})
    tactics.sort(key=lambda x: (-x['winRate'], -x['rounds']))
    sample_ok = len(days) >= 5
    best = tactics[0] if (tactics and sample_ok) else None

    # 今日实时：给出三档价位，按"胜率最高的口径"或默认 T1
    bars = minute_bars(code)
    b = bars.get('bars') or []
    today = {}
    if b:
        o = b[0]['o']
        pv = sum(x['c'] * (x['v'] or 0) for x in b)
        vs = sum((x['v'] or 0) for x in b) or 1
        vwap = pv / vs
        today = {'open': round(o, 2), 'vwap': round(vwap, 2),
                 'high': round(max(x['h'] for x in b), 2), 'low': round(min(x['l'] for x in b), 2),
                 'price': round(b[-1]['c'], 2)}
    use = (best or {}).get('id') or 'T1'
    if today:
        o, vw = today['open'], today['vwap']
        if use == 'T2':
            today['buyLevel'] = round(o * 0.98, 2)
            today['sellLevel'] = round(o * 0.98 * 1.015, 2)
            today['mode'] = '先买后卖'
        elif use == 'T3':
            today['sellLevel'] = round(vw * 1.02, 2)
            today['buyLevel'] = round(vw * 0.99, 2)
            today['mode'] = '先卖后买'
        else:
            today['sellLevel'] = round(o * 1.02, 2)
            today['buyLevel'] = round(o * 1.02 * 0.985, 2)
            today['mode'] = '先卖后买'
    return {'code': code, 'days': len(days), 'sampleOk': sample_ok, 'tactics': tactics,
            'bestId': use, 'best': best, 'today': today}


LEDGER_FILE = os.path.join(AUTO_TRACK_DIR, 'ledger.json')
LED_ACCOUNTS = ('xiaobing', 'zhuangzhu', 'zqnvwang', 'lxs')
LED_NAMES = {'xiaobing': '小冰', 'zhuangzhu': '庄主', 'zqnvwang': '周期女王', 'lxs': '龙行刺'}


def _load_ledger():
    """读跨日资金账本（server/live_ledger.js 写的那份）。坏了按全新 10 万起。"""
    try:
        with open(LEDGER_FILE, 'r', encoding='utf-8') as f:
            led = json.load(f)
        if isinstance(led, dict) and isinstance(led.get('accounts'), dict):
            return led
    except Exception:
        pass
    return None


def auto_track_accounts():
    """四个人的账户：跨日资金账本（现金 / 持仓 / 已实现净盈亏 / 手续费 / 胜率）。

    口径（2026-12-12 起）：
      - 每人起始 10 万，买卖滚动，不再每天回满；
      - realized 是扣完双边手续费后的净盈亏；
      - cash + costValue 是账面权益，前端会按最新价把 costValue 换成市值。
    """
    led = _load_ledger()
    out = {}
    for k in LED_ACCOUNTS:
        a = ((led or {}).get('accounts') or {}).get(k) or {}
        positions = []
        cash = a.get('cash')
        cost = 0.0
        for p in (a.get('positions') or []):
            try:
                qty = float(p.get('qty') or 0)
                px = float(p.get('buyPrice') or 0)
            except Exception:
                continue
            cost += qty * px
            positions.append({
                'id': p.get('id'), 'strategy': p.get('strategy') or k,
                'code': str(p.get('code') or ''), 'name': p.get('name') or '',
                'buyDate': p.get('buyDate'), 'buyTs': p.get('buyTs'),
                'buyPrice': round(px, 3), 'qty': int(qty),
                'planStop': p.get('planStop'), 'sellDate': p.get('sellDate'),
                'buyDayLow': p.get('buyDayLow'), 'weakDate': p.get('weakDate'),
                'planText': p.get('planText') or '',
            })
        initial = float(a.get('initial') or 100000)
        if cash is None:
            cash = initial - cost
        closed = int(a.get('closed') or 0)
        wins = int(a.get('wins') or 0)
        out[k] = {
            'initial': round(initial, 2),
            'cash': round(float(cash), 2),
            'costValue': round(cost, 2),
            'equity': round(float(cash) + cost, 2),
            'realized': round(float(a.get('realized') or 0), 2),
            'fees': round(float(a.get('fees') or 0), 2),
            'closed': closed,
            'wins': wins,
            'winRate': round(wins / closed * 100, 1) if closed else None,
            'open': len(positions),
            'positions': positions,
        }
    if not led:
        # 账本还没建（升级后第一次跑开盘前）：明确告诉页面，别拿空数当成绩
        for k in out:
            out[k]['ledgerMissing'] = True
    return out



def auto_track_mirror(date=None):
    """采集器（node）写的是 JSON，这里把当天文件镜像到 PG 留档；失败只打印，不影响页面。"""
    if not PG_ON:
        return
    d = str(date or time.strftime('%Y%m%d')).replace('-', '')
    p = os.path.join(AUTO_TRACK_DIR, d + '.json')
    try:
        with open(p, 'r', encoding='utf-8') as fh:
            obj = json.load(fh)
        PG_STORE.auto_track_set(d, obj)
    except Exception as e:
        print('[pg] 自动跟踪镜像失败：%s' % e)


def auto_track_load(date=None):
    d = str(date or time.strftime('%Y%m%d')).replace('-', '')
    path = os.path.join(AUTO_TRACK_DIR, d + '.json')
    base = {'date': d, 'records': [], 'updatedAt': None, 'history': [], 'alerts': []}
    try:
        with open(path, 'r', encoding='utf-8') as f:
            obj = json.load(f)
        if isinstance(obj, dict):
            base.update({k: obj.get(k) for k in ('date', 'records', 'updatedAt') if obj.get(k) is not None})
            # 一字/封板票的开板、回封提醒：原样透出，页面与手机端靠它推通知
            base['alerts'] = obj.get('alerts') or []
    except Exception:
        pass
    # 最近已结算记录（给页面「历史」一栏，最多 5 天）
    hist = []
    try:
        files = sorted([x for x in os.listdir(AUTO_TRACK_DIR) if x.endswith('.json')], reverse=True)
        for fn in files:
            if fn == d + '.json':
                continue
            try:
                with open(os.path.join(AUTO_TRACK_DIR, fn), 'r', encoding='utf-8') as f:
                    o = json.load(f)
                closed = [r for r in (o.get('records') or []) if r.get('status') == 'closed']
                if closed:
                    hist.append({'date': o.get('date'), 'records': closed})
            except Exception:
                continue
            if len(hist) >= 5:
                break
    except Exception:
        pass
    base['history'] = hist
    # 当前日期可能是周末/尚未出票：给前端一个「最近有票的账本」，
    # 避免伴随窗把空账本当成本日无票。
    try:
        files = sorted([x for x in os.listdir(AUTO_TRACK_DIR) if x.endswith('.json')],
                       reverse=True)
        for fn in files:
            if fn == d + '.json':
                continue
            try:
                with open(os.path.join(AUTO_TRACK_DIR, fn), encoding='utf-8') as f:
                    o = json.load(f)
                recs = o.get('records') or []
                if recs:
                    base['latest'] = {'date': o.get('date') or fn[:8],
                                      'records': recs,
                                      'updatedAt': o.get('updatedAt')}
                    break
            except Exception:
                continue
    except Exception:
        pass
    base['accounts'] = auto_track_accounts()
    # 小冰买点配置与已积累的分时样本天数
    try:
        entry = None
        f = os.path.join(ROOT, 'data', 'live', 'xiaobing-entry.json')
        if os.path.exists(f):
            with open(f, 'r', encoding='utf-8') as fh:
                entry = json.load(fh)
        mdir = os.path.join(ROOT, 'data', 'live', 'minute')
        days = len([x for x in os.listdir(mdir) if os.path.isdir(os.path.join(mdir, x))]) if os.path.isdir(mdir) else 0
        base['entry'] = {'config': entry or {'mode': 'open', 'note': '开盘价（基准）'}, 'sampleDays': days}
    except Exception:
        base['entry'] = {'config': {'mode': 'open'}, 'sampleDays': 0}
    return base
_HOLDING_FIELDS = ('code', 'name', 'quantity', 'cost', 'stop', 'grade', 'addedAt', 'note',
                   'strategy', 'buyPrice', 'buyAt', 'planStop', 'planSellDay', 'planNote',
                   'status', 'closePrice', 'closeAt')
_CODE_RE = re.compile(r'^\d{6}$')


def holdings_load():
    """读取真实持仓；数据库优先，失败回退文件，都没有就返回空表。"""
    empty = {'v': 1, 'updatedAt': None, 'holdings': []}
    if PG_ON:
        try:
            d = PG_STORE.holdings_get()
            if d is not None:
                return d
        except Exception as e:
            print('[pg] 读持仓失败，回退 JSON：%s' % e)
    if not os.path.exists(HOLDINGS_FILE):
        return empty
    try:
        with open(HOLDINGS_FILE, encoding='utf-8') as f:
            d = json.load(f)
        if not isinstance(d, dict) or not isinstance(d.get('holdings'), list):
            return empty
        d.setdefault('v', 1)
        d.setdefault('updatedAt', None)
        return d
    except Exception:
        return empty


def holdings_save(payload):
    """整表覆盖保存持仓。只保留白名单字段，避免把行情/临时态塞进账本。"""
    rows = payload.get('holdings')
    if not isinstance(rows, list):
        return False, 'holdings 必须是数组', None
    clean = []
    for h in rows:
        if not isinstance(h, dict):
            continue
        code = str(h.get('code') or '').strip()
        if not _CODE_RE.match(code):
            return False, '持仓代码必须是 6 位数字：%s' % code, None
        row = {k: h.get(k) for k in _HOLDING_FIELDS if k in h}
        row['code'] = code
        clean.append(row)
    d = {'v': 1, 'updatedAt': time.strftime('%Y-%m-%d %H:%M:%S'), 'holdings': clean}
    os.makedirs(LIVE_DIR, exist_ok=True)
    tmp = HOLDINGS_FILE + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(d, f, ensure_ascii=False, indent=2)
    os.replace(tmp, HOLDINGS_FILE)
    # 双写：JSON 保留一份，数据库挂了页面不至于空仓
    if PG_ON:
        try:
            PG_STORE.holdings_set(d)
        except Exception as e:
            print('[pg] 写持仓失败（JSON 已保存）：%s' % e)
    return True, '已保存 %d 只持仓' % len(clean), d


def _latest_auto_track():
    """最近一份有记录的自动跟踪账本（含日期与条数），供健康灯说明数据停在哪天。"""
    try:
        files = sorted([x for x in os.listdir(AUTO_TRACK_DIR) if x.endswith('.json')],
                       reverse=True)
    except Exception:
        return None
    for fn in files:
        try:
            with open(os.path.join(AUTO_TRACK_DIR, fn), encoding='utf-8') as f:
                o = json.load(f)
            recs = o.get('records') or []
            if recs:
                return {'date': str(o.get('date') or fn[:8]),
                        'records': len(recs),
                        'updatedAt': o.get('updatedAt')}
        except Exception:
            continue
    return None


def data_health_snapshot():
    """轻量数据健康快照：只读小文件，不做进程扫描，/api/health 可安全高频调用。"""
    st = {}
    try:
        sp = os.path.join(LIVE_DIR, 'status.json')
        if os.path.exists(sp):
            with open(sp, encoding='utf-8') as f:
                st = json.load(f) or {}
    except Exception:
        st = {}
    hb = st.get('lastHeartbeat')
    age = None
    if hb:
        try:
            age = int(time.time() - time.mktime(time.strptime(hb, '%Y-%m-%d %H:%M:%S')))
        except Exception:
            age = None
    collector_status = 'unknown'
    if st.get('pid'):
        if age is None:
            collector_status = 'unknown'
        elif age <= 180:
            collector_status = 'ok'
        elif age <= 900:
            collector_status = 'slow'
        else:
            collector_status = 'stale'
    running = False
    if st.get('pid'):
        try:
            o = subprocess.check_output(['tasklist', '/FI', 'PID eq %s' % st.get('pid')],
                                        **no_window_kwargs())
            running = str(st.get('pid')) in o and 'node' in o.lower()
        except Exception:
            running = False
    if st.get('pid') and not running:
        collector_status = 'dead'    # 心跳文件还在，但进程已经没了
    return {
        'collector': {
            'pid': st.get('pid'),
            'running': running,
            'lastHeartbeat': hb,
            'ageSec': age,
            'status': collector_status,
            'note': st.get('note'),
        },
        # 看门狗自己的心跳：lastCheck 停在很久以前，说明看门狗线程根本没跑起来（旧进程/线程挂了）
        'watchdog': dict(_WD),
        'eod': dict(_EOD),
        'ledger': _latest_auto_track(),
        'quote': dict(_QUOTE_HEALTH),
        'serverTime': time.strftime('%Y-%m-%d %H:%M:%S'),
    }


def _signal_meta(signals, today=None):
    """信号采集的健康度：最近一条、今天有没有、断档了多少个工作日。
    只做事实陈述，不猜「为什么漏」——漏的原因留给日志/采集器自己说。"""
    rows = [r for r in (signals or []) if r.get('date')]
    today = today or time.strftime('%Y%m%d')
    dates = sorted({str(r['date']).replace('-', '') for r in rows})
    last = rows[-1] if rows else None
    meta = {
        'count': len(rows),
        'dayCount': len(dates),
        'lastDate': dates[-1] if dates else None,
        'lastAt': (last or {}).get('at'),
        'lastPicks': len((last or {}).get('picks') or []),
        'hasToday': today in dates,
        'catchupToday': bool((last or {}).get('catchup')) if today in dates else False,
        'gapDays': 0,
        'gapNote': None,
    }
    if dates:
        # 断档 = 相邻两个信号日之间的工作日（周末不算；法定假日按工作日计，文案里说清楚「含假日」）
        # 以前只算「最近一条→今天」，12-03 到 12-11 中间那一段断档反而看不见。
        def _workdays_between(a, b):
            out = []
            t = time.strptime(a, '%Y%m%d')
            end = time.strptime(b, '%Y%m%d')
            while True:
                t = time.localtime(time.mktime(t) + 86400)
                if t[:3] >= end[:3]:
                    break
                if t.tm_wday < 5:
                    out.append(time.strftime('%Y%m%d', t))
            return out
        gaps = []
        for i in range(1, len(dates)):
            gaps.extend(_workdays_between(dates[i - 1], dates[i]))
        gaps.extend(_workdays_between(dates[-1], today))
        gaps = sorted(set(gaps))
        meta['gapDays'] = len(gaps)
        if gaps:
            meta['gapDates'] = gaps[-8:]
            meta['gapNote'] = '信号记录断档 %d 个工作日（最近：%s，含可能撞上的法定假日）；' \
                              '这段没有采集样本，胜率统计只算有记录的日子' % (
                len(gaps), '、'.join(g[-4:] for g in gaps[-4:]))
    return meta


def _live_payload():
    """实盘采集日志。只转发原始数据，统计由前端 js/live.js 算。"""
    out = {'status': None, 'signals': [], 'results': [], 'dir': LIVE_DIR,
           'collector': None}
    try:
        sp = os.path.join(LIVE_DIR, 'status.json')
        if os.path.exists(sp):
            with open(sp, encoding='utf-8') as f:
                out['status'] = json.load(f)
        out['signals'] = _jsonl_rows(os.path.join(LIVE_DIR, 'signals.jsonl'))
        out['results'] = _jsonl_rows(os.path.join(LIVE_DIR, 'results.jsonl'))
        out['signalMeta'] = _signal_meta(out['signals'])
        # 采集器进程是否真的在跑（status.json 只有心跳，进程可能已退出）
        st = out['status'] or {}
        pid = st.get('pid')
        running = False
        if pid:
            try:
                o = subprocess.check_output(['tasklist', '/FI', 'PID eq %s' % pid],
                                            **no_window_kwargs())
                running = str(pid) in o and 'node' in o.lower()
            except Exception:
                running = False
        out['collector'] = {'pid': pid, 'running': running}
        return {'ok': True, 'data': out, 'time': time.strftime('%H:%M:%S')}
    except Exception as e:
        return {'ok': False, 'error': str(e)}


def run_collector_now():
    """手动触发一轮采集（页面上的「立即采集一次」按钮用）。"""
    script = os.path.join(ROOT, 'server', 'live_record.js')
    if not os.path.exists(script):
        return False, '找不到 server/live_record.js'
    import shutil
    node = shutil.which('node') or shutil.which('node.exe')
    if not node:
        return False, '没找到 Node.js，无法运行采集器'
    try:
        kw = no_window_kwargs()
        kw.update(cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        subprocess.Popen([node, script, '--now'], **kw)
        return True, '已启动一轮采集（约 20 秒后刷新看结果）'
    except Exception as e:
        return False, str(e)


def run_backfill_now():
    """手动触发一轮历史午后样本归一化 + 次日胜率回填（非交易时段也可跑）。"""
    node = _node_bin()
    if not node:
        return False, '没找到 Node.js，无法运行回填'
    try:
        kw = no_window_kwargs()
        kw.update(cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        subprocess.run([node, os.path.join(ROOT, 'server', 'auto_track_once.js'), '--backfill-only'],
                       timeout=300, **kw)
        return True, '已跑一轮历史样本回填'
    except Exception as e:
        return False, str(e)


def _load_recap():
    """读取盘后复盘历史（按日期升序）。文件缺失/损坏时返回空列表，不阻断主链路。"""
    try:
        if os.path.exists(RECAP_FILE):
            with open(RECAP_FILE, encoding='utf-8') as f:
                db = json.load(f)
            return db.get('history') or []
    except Exception:
        pass
    return []


def run_save_sentiment_now():
    """收盘后主动把当日情绪写进历史文件（v2.3.88）。

    旧逻辑只有「15:30 后有人请求 /api/cycle/sentiment」才懒落盘，没人开页面就整天不写。
    2026-12-21 实测就是这么缺的：当日涨停 86 家、最高 4 板，文件里却停在 1218，
    次日 9:25 的「昨日基准」于是错一天，周期判成切割、复盘也生不出来。
    """
    try:
        date = time.strftime('%Y%m%d')
        if not is_trade_day():
            return False, '非交易日，不落盘'
        s = fetch_sentiment(date)
        # v2.3.90 修正：fetch_sentiment 返回的是扁平结构（'date'/'limitUp' 直接在顶层），
        # 没有 'today' 这一层。v2.3.88 按 s.get('today') 取永远是 None，
        # 于是 2026-12-22 的 EOD 一直报「当日情绪未就绪（date=None）」、整天没落盘。
        today = s if (s and s.get('date')) else None
        if not today or (today.get('date') != date):
            return False, '当日情绪未就绪（date=%s）' % ((today or {}).get('date'),)
        # 涨停家数为 0 视为数据未就绪，绝不把空快照固化成「冰点日」
        if not (today.get('limitUp') or 0):
            return False, '当日涨停家数为 0，疑似数据未就绪，暂不落盘'
        added = _save_senti_history([today])
        return True, '情绪落盘 %s：涨停 %s 家、最高 %s 板，新增 %s 条' % (
            date, today.get('limitUp'), today.get('maxBoards'), added)
    except Exception as e:
        return False, '情绪落盘异常：%s' % e


# 广度完整性门槛（v2.3.105）：全市场约 5200 只；日K只刷到一部分票时
# backfill_breadth 也会“成功”返回几百家，必须卡住门槛，否则情绪记录落残值。
BREADTH_MIN_TOTAL = 3000


def run_backfill_breadth_now():
    """用 kline_raw 全市场日K回填涨跌家数（含当日），v2.3.90。

    fetch_sentiment 只有池/成交额/指数，广度（涨/跌/平家数）属日K可证项，
    必须走 backfill_breadth.py 统计；不跑这一步，当日情绪记录里
    advCount/decCount/flatCount 就一直是空，复盘与教材「赚钱效应」判定缺料。
    """
    script = os.path.join(ROOT, 'server', 'backfill_breadth.py')
    if not os.path.exists(script):
        return False, '找不到 server/backfill_breadth.py'
    py = sys.executable or 'python'
    try:
        kw = no_window_kwargs()
        kw.update(cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        proc = subprocess.run([py, script], timeout=900, **kw)
        if proc.returncode != 0:
            return False, '涨跌家数回填退出码 %s' % proc.returncode
        today = time.strftime('%Y%m%d')
        got = None
        try:
            with open(SENTI_HIST, encoding='utf-8') as f:
                hist = (json.load(f) or {}).get('history') or []
            for h in reversed(hist):
                if h.get('date') == today:
                    got = h
                    break
        except Exception:
            got = None
        if got and got.get('breadthTotal'):
            try:
                total_i = int(float(got.get('breadthTotal')))
            except (TypeError, ValueError):
                total_i = 0
            # v2.3.105：全市场约 5200 只，日K没刷到当天时只能统计到几百家
            # （2026-12-25 15:06 回填出 207 家，写成「涨 23 / 跌 184」）。
            # 覆盖不全就不算完成，不落 flag，窗口内继续重试。
            if total_i < BREADTH_MIN_TOTAL:
                return False, ('涨跌家数只覆盖 %s 家（< %s，全市场日K还没齐），等下一轮重试'
                               % (total_i, BREADTH_MIN_TOTAL))
            return True, '涨跌家数：涨 %s / 跌 %s / 平 %s（共 %s）' % (
                got.get('advCount'), got.get('decCount'), got.get('flatCount'),
                got.get('breadthTotal'))
        return False, '当日涨跌家数未写入（日K可能还没到当天）'
    except Exception as e:
        return False, '涨跌家数回填异常：%s' % e


def build_recap_now():
    """收盘后跑一轮复盘构建：Node 构建器读落盘情绪/池快照，裁成复盘快照再落盘。"""
    node = _node_bin()
    if not node:
        return False, '没找到 Node.js，无法运行复盘构建'
    script = os.path.join(ROOT, 'server', 'build_daily_recap.js')
    if not os.path.exists(script):
        return False, '找不到 server/build_daily_recap.js'
    try:
        kw = no_window_kwargs()
        kw.update(cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        proc = subprocess.run([node, script], timeout=180, **kw)
        if proc.returncode != 0:
            return False, '复盘构建器退出码 %s' % proc.returncode
        if not os.path.exists(RECAP_FILE):
            return False, '复盘快照未落盘'
        # v2.3.94：复盘落盘后立刻回填「次日后验」（followThrough），
        # 保证刚生成的那条也带 pending 标记，次日出数据后自动翻成走强/转弱。
        ft = os.path.join(ROOT, 'server', 'backfill_followthrough.js')
        if os.path.exists(ft):
            try:
                subprocess.run([node, ft], timeout=120, **kw)
            except Exception:
                pass
        return True, '已生成当日盘后复盘'
    except Exception as e:
        return False, str(e)


def run_ten_day_rank_now():
    """刷新主板 10 日涨幅榜（fetch_ten_day_rank.py，新浪公开日 K 自算）。

    全市场约 3000+ 只主板票取日 K，耗时几分钟；收盘后调度与手动接口共用。
    失败只回传原因，不影响主链路行情/成交。
    """
    script = os.path.join(ROOT, 'server', 'fetch_ten_day_rank.py')
    if not os.path.exists(script):
        return False, '找不到 server/fetch_ten_day_rank.py'
    py = sys.executable or 'python'
    try:
        kw = no_window_kwargs()
        kw.update(cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        subprocess.run([py, script], timeout=600, **kw)
        return True, '已刷新一轮十日涨幅榜'
    except Exception as e:
        return False, str(e)


def run_archive_minute5_now():
    """归档当日 5 分钟 K（archive_minute5.py，新浪源，攒分钟样本）。

    历史全量分钟 K 免费源拿不到，从当天起每日收盘后落盘竞价票/持仓/结算票；
    失败只回传原因，不影响主链路行情/成交。已归档则幂等跳过。
    """
    script = os.path.join(ROOT, 'server', 'archive_minute5.py')
    if not os.path.exists(script):
        return False, '找不到 server/archive_minute5.py'
    py = sys.executable or 'python'
    try:
        kw = no_window_kwargs()
        kw.update(cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        # --force：当日文件是派生数据，收盘后用全量 48 根替换随包带入的盘中残缺样本；
        # 历史日期由回填流程幂等合并，不走这里。
        subprocess.run([py, script, '--force'], timeout=300, **kw)
        return True, '已归档当日 5 分钟 K'
    except Exception as e:
        return False, str(e)


def _kline_ledger_note(ledger):
    """从 _failures.json 台账拼一句紧凑健康说明；台账缺失/为空时返回空串。"""
    if not isinstance(ledger, dict):
        return ''
    parts = []
    for key in ('ok', 'fresh', 'fail'):
        val = ledger.get(key)
        if isinstance(val, int):
            parts.append('%s=%d' % (key, val))
    if not parts:
        return ''
    note = '日K ' + ' '.join(parts)
    fails = ledger.get('failures') or []
    if fails:
        head = ','.join(str(x) for x in fails[:5])
        note += '；未达最新 ' + head + ('…' if len(fails) > 5 else '')
    return note


def _kline_cache_last_day():
    """抽样看 kline_raw 缓存实际到哪天（多数票的最后日期）。

    2026-12-22 的坑：15:05 跑刷新时新浪当天这根日K还没生成，刷新脚本拿指数接口
    判「已最新」，5214 只全跳过；EOD 却记了 klineRaw=ok 并落 flag，当天日K永远
    没补进来，收盘后涨跌家数/广度当天就是空的。这里改成刷新后实测达成情况。
    """
    from collections import Counter
    codes = ['000001', '600000', '600519', '000002', '300750', '002594', '601318',
             '000651', '600036', '002415', '300059', '600887', '601166', '000858',
             '600276', '002304', '601888', '600030', '000333', '600900', '601012',
             '603288', '002714', '600585', '000725', '601899', '600031', '002230']
    cnt = Counter()
    for code in codes:
        p = os.path.join(KLINE_RAW_CACHE_DIR, code + '.json')
        try:
            with open(p, encoding='utf-8') as f:
                rows = json.load(f)
            if isinstance(rows, dict):
                for k in ('rows', 'kline', 'data', 'list', 'items'):
                    if isinstance(rows.get(k), list):
                        rows = rows[k]
                        break
            if isinstance(rows, list) and rows:
                cnt[str(rows[-1].get('date'))] += 1
        except Exception:
            continue
    return cnt.most_common(1)[0][0] if cnt else None


def run_refresh_kline_raw_now():
    """增量刷新日K缓存（refresh_kline_raw.py，新浪不复权日K）。

    kline_raw 是离线回填广度/竞价高开/T+1 溢价的宇宙；旧逻辑按根数判新鲜会冻结在
    某一天。这里在收盘后按日期合并补最新交易日，失败只回传原因，不影响主链路。
    刷新后实测缓存是否真的到当天：没到就返回失败，让 EOD 窗口内继续重试
    （数据源出当天K一般比 15:05 晚几分钟），绝不把「没补到」记成成功。
    """
    script = os.path.join(ROOT, 'server', 'refresh_kline_raw.py')
    if not os.path.exists(script):
        return False, '找不到 server/refresh_kline_raw.py'
    py = sys.executable or 'python'
    log_path = os.path.join(ROOT, 'server', '_kline_refresh.log')
    try:
        kw = no_window_kwargs()
        log = open(log_path, 'a', encoding='utf-8', errors='replace')
        log.write('\n===== %s 日K缓存刷新 =====\n' % time.strftime('%Y-%m-%d %H:%M:%S'))
        log.flush()
        kw.update(cwd=ROOT, stdout=log, stderr=subprocess.STDOUT)
        subprocess.run([py, script, '--workers', '6'], timeout=1200, **kw)
        log.close()
        # 读本轮台账，把 ok/fresh/fail 计数带进健康说明；读不到则退回通用文案。
        ledger = {}
        try:
            with open(os.path.join(KLINE_RAW_CACHE_DIR, '_failures.json'),
                      encoding='utf-8') as f:
                ledger = json.load(f)
        except Exception:
            ledger = {}
        note = _kline_ledger_note(ledger) or '已增量刷新日K缓存'
        got = _kline_cache_last_day()
        today = time.strftime('%Y%m%d')
        if got and got < today:
            return False, '%s；缓存最新仍为 %s（未达今日），数据源可能还没出当日K，稍后重试' % (note, got)
        if got:
            note = '%s；缓存已到 %s' % (note, got)
        return True, note
    except Exception as e:
        try:
            log.close()
        except Exception:
            pass
        return False, str(e)


def pool_snapshot_row(item):
    """涨停池行 -> 池快照 schema（与 fetch_dragon_history.normalize 同字段）。

    reason/thsType/amountEst/isNew 是同花顺派生字段，东财源没有，留空由归档时
    按代码沿用旧快照值，不被空值覆盖。
    """
    return {
        'code': item.get('code'),
        'name': item.get('name') or '',
        'price': item.get('price'),
        'changePct': item.get('changePct'),
        'amount': item.get('amount'),
        'amountEst': None,
        'floatMv': item.get('floatMv'),
        'turnover': item.get('turnover'),
        'lbc': item.get('lbc') or 0,
        'firstTime': item.get('firstTime'),
        'lastTime': item.get('lastTime'),
        'sealFund': item.get('sealFund'),
        'breakCount': item.get('breakCount') or 0,
        'sector': item.get('sector'),
        'reason': '',
        'thsType': '',
        'isNew': 0,
    }


def _pool_rows_defects(rows):
    """统计池内关键字段缺失程度（封单额/成交额/换手/首封），用于告警与归档标注。

    2026-12-22 实测：东财涨停池当日归档里 32 只全为 amount=0 / turnover=0 /
    firstTime=00:00:00 / sealFund=0，字段是真缺，不是真的「零封单」。这些值被
    当事件解释时会把整池票判成「一字板买不到」，接力池就空了。
    """
    bad = {'amount': 0, 'sealFund': 0, 'turnover': 0, 'firstTime': 0}
    n = len(rows) or 1
    for r in rows:
        if not (r.get('amount') or 0):
            bad['amount'] += 1
        if not (r.get('sealFund') or 0):
            bad['sealFund'] += 1
        if not (r.get('turnover') or 0):
            bad['turnover'] += 1
        if str(r.get('firstTime') or '') in ('', '00:00:00'):
            bad['firstTime'] += 1
    return {k: round(v * 1.0 / n, 3) for k, v in bad.items()}, n


def _write_pool_archive(date, zt_rows, zb_rows=None, dt_rows=None):
    """把归档池同步成复盘可直接消费的 pool_archive 结构（v2.3.90）。

    复盘构建器（build_daily_recap.js）只读 data/live/pool_archive/<date>.json，
    而 EOD 归档原来只写 data/_bt_cache/pools/<date>.json，两边目录不通 → 每日
    自动归档永远进不了复盘，watch（次日关注名单）天天是 null。这里做双写。
    """
    arch = {
        'date': date,
        'time': time.strftime('%Y-%m-%d %H:%M:%S'),
        'source': 'eod-archive',
        'zt': zt_rows,
        'zb': zb_rows or [],
        'dt': dt_rows or [],
        'gainers': [],          # 涨幅榜没有历史接口，历史复盘不喂狙击池
        'gainersAvailable': False,
        'warnings': ['涨幅榜无历史接口，狙击池留空'],
        'stale': False
    }
    try:
        senti = fetch_sentiment(date)
        if senti and senti.get('date'):
            arch['sentiment'] = {k: senti.get(k) for k in (
                'date', 'limitUp', 'broken', 'limitDown', 'brokenRate', 'maxBoards',
                'multiBoards', 'oneWord', 'marketAmount', 'indexPct') if senti.get(k) is not None}
    except Exception:
        pass
    adir = os.path.join(ROOT, 'data', 'live', 'pool_archive')
    os.makedirs(adir, exist_ok=True)
    fp = os.path.join(adir, date + '.json')
    tmp = fp + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(arch, f, ensure_ascii=False)
    os.replace(tmp, fp)
    return fp


def archive_pool_snapshot(date=None):
    """收盘后归档当日涨停池快照（封单额/开板次数/首封/末封时间/连板）。

    池内事实日 K 无法反推；东财历史池只保留近 1–2 周，更早深历史由回填流程补。
    已存在的快照里同花顺派生标签（reason/thsType/amountEst/isNew）按代码保留。
    返回 (ok, msg)，失败只回传原因，不影响主链路。
    """
    date = date or time.strftime('%Y%m%d')
    try:
        zt = fetch_zt_pool(date)
        items = zt.get('items') or []
        if not items:
            return False, '%s 涨停池为空' % date
        old_by_code = {}
        old_n = 0
        fp = os.path.join(POOL_DIR, date + '.json')
        if os.path.exists(fp):
            try:
                old = json.load(open(fp, encoding='utf-8')) or []
                old_n = len([x for x in old if isinstance(x, dict)])
                old_by_code = {str(x.get('code')): x for x in old
                               if isinstance(x, dict) and x.get('code')}
            except Exception:
                old_by_code = {}
        # 抓取失真守卫：东财分页偶尔只回一部分（2026-12-21 实测只回 37/86 只），
        # 若本次条数不到既有归档的一半，认定失真，拒绝覆盖旧归档。
        if old_n >= 20 and len(items) * 2 < old_n:
            return False, ('%s 涨停池抓取疑似失真（本次 %d 只 < 既有 %d 只一半），拒绝覆盖'
                           % (date, len(items), old_n))
        # 字段失真守卫：东财历史涨停池偶尔整池回 amount=0 / turnover=0 /
        # firstTime=00:00:00（2026-12-22 实测 32 只全空），而同一时刻的炸板池字段
        # 是完整的，说明是接口抖动而非真「零封单」。缓存里那份已经是坏的，必须绕
        # 缓存重抓一次；重抓仍坏就照原样归档，靠缺陷告警标出来，不再静默。
        try:
            probe = [pool_snapshot_row(x) for x in items]
            d0, _ = _pool_rows_defects(probe)
            if d0.get('amount', 0) >= 0.5 or d0.get('firstTime', 0) >= 0.5:
                _em_cache.pop('zt%s%d' % (date, 300), None)
                retry = fetch_zt_pool(date).get('items') or []
                if retry:
                    d1, _ = _pool_rows_defects([pool_snapshot_row(x) for x in retry])
                    gain = (d1.get('amount', 0) < d0.get('amount', 0)
                            or d1.get('firstTime', 0) < d0.get('firstTime', 0)
                            or len(retry) > len(items))
                    if gain:
                        print('涨停池字段失真，已重抓：%d->%d 只，amount 缺失 %s->%s'
                              % (len(items), len(retry), d0.get('amount'), d1.get('amount')))
                        items = retry
        except Exception as e:
            print('涨停池字段重抓失败（按原样归档）：%s' % e)
        rows = []
        for it in items:
            row = pool_snapshot_row(it)
            prev = old_by_code.get(str(row['code'])) or {}
            if prev:
                row['amountEst'] = prev.get('amountEst')
                row['reason'] = prev.get('reason') or ''
                row['thsType'] = prev.get('thsType') or ''
                row['isNew'] = prev.get('isNew') or 0
            rows.append(row)
        os.makedirs(POOL_DIR, exist_ok=True)
        tmp = fp + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(rows, f, ensure_ascii=False)
        os.replace(tmp, fp)
        # 双写复盘可读的归档池（zt/zb/dt），否则复盘读不到当日池、watch 恒为 null
        zb_rows, dt_rows = [], []
        try:
            zb_rows = (fetch_zb_pool(date).get('items') or [])
            zb_rows = [pool_snapshot_row(x) for x in zb_rows]
        except Exception:
            zb_rows = []
        try:
            dt_rows = (fetch_dt_pool(date).get('items') or [])
            dt_rows = [pool_snapshot_row(x) for x in dt_rows]
        except Exception:
            dt_rows = []
        # 复盘读的是 pool_archive，写不进去就等于「当日归档进不了复盘」。
        # 这里失败要报出来（EOD 会重试），不能只 print 完事——12-22 之前就是这么静默断的。
        try:
            apath = _write_pool_archive(date, rows, zb_rows, dt_rows)
        except Exception as e:
            return False, '复盘归档池写入失败（复盘 watch 会为空）：%s' % e
        if not (os.path.exists(apath) and os.path.getsize(apath) > 100):
            return False, '复盘归档池写入异常（%s 缺失或为空）' % os.path.basename(apath)
        # 字段缺失程度如实回传，健康芯片能看见「今天池不完整」，不再静默
        defects, n = _pool_rows_defects(rows)
        bad_keys = [k for k, v in defects.items() if v >= 0.5]
        msg = '已归档当日涨停池 %d 只' % len(rows)
        if bad_keys:
            msg += '；字段缺失告警：%s 有 ≥50%% 的票为空，当日接力评分只作观察' % '/'.join(bad_keys)
        return True, msg
    except Exception as e:
        return False, str(e)


def _collector_running():
    """判断采集器常驻进程是否真的在跑（读 status.json 的 pid 再 tasklist 探活）。"""
    sp = os.path.join(ROOT, 'data', 'live', 'status.json')
    if not os.path.exists(sp):
        return False
    try:
        with open(sp, encoding='utf-8') as f:
            st = json.load(f)
        pid = st.get('pid')
        if not pid or st.get('mode') != 'loop':
            return False
        o = subprocess.check_output(['tasklist', '/FI', 'PID eq %s' % pid],
                                    **no_window_kwargs())
        return str(pid) in o and 'node' in o.lower()
    except Exception:
        return False


def _ensure_collector_once():
    """拉起常驻采集器（走 start_daemon.py --collector，内部有 find_node 与去重）。"""
    daemon = os.path.join(ROOT, 'server', 'start_daemon.py')
    if not os.path.exists(daemon):
        _WD['spawnError'] = '找不到 server/start_daemon.py'
        return False
    if not _node_bin():
        # 最常见的失败原因：服务器没装 node 或没进 PATH。先记下来，别默默重试。
        _WD['spawnError'] = '找不到 node.exe（检查 WORKBENCH_NODE 或 PATH）'
        return False
    py = sys.executable or 'python'
    log_path = os.path.join(ROOT, 'server', '_collector_watchdog.log')
    try:
        kw = no_window_kwargs()
        kw.update(cwd=ROOT)
        with open(log_path, 'a', encoding='utf-8', errors='replace') as lf:
            lf.write('\n[%s] 看门狗拉起采集器\n' % time.strftime('%Y-%m-%d %H:%M:%S'))
            lf.flush()
            subprocess.Popen([py, daemon, '--collector'],
                             stdout=lf, stderr=subprocess.STDOUT, **kw)
        _WD['spawns'] = int(_WD.get('spawns') or 0) + 1
        _WD['lastSpawn'] = time.strftime('%Y-%m-%d %H:%M:%S')
        _WD['spawnError'] = None
        return True
    except Exception as e:
        _WD['spawnError'] = '%s' % e
        return False


# 看门狗自检状态：/api/health 里直接看得到，省得为一个「采集器没起」去翻服务器日志
_WD = {'lastCheck': None, 'lastSpawn': None, 'spawnError': None,
       'checks': 0, 'spawns': 0, 'startedAt': None}

# EOD 各步今日执行态：{step: {date, ok, msg, ts}}；静默失败在 health 里可见
_EOD = {}


def _record_eod(step, ok, msg=''):
    _EOD[step] = {'date': time.strftime('%Y%m%d'), 'ok': bool(ok),
                  'msg': msg or '', 'ts': time.strftime('%Y-%m-%d %H:%M:%S')}


def collector_watchdog():
    """数据服务内置的采集器看门狗线程：
    只要服务在跑，就周期性检查采集器是否存活，不活自动拉起常驻采集器。
    这样「服务在动，小冰实盘就自动跟着跑」，彻底摆脱对启动方式的依赖。"""
    _WD['startedAt'] = time.strftime('%Y-%m-%d %H:%M:%S')
    while True:
        try:
            alive = _collector_running()
            _WD['checks'] = int(_WD.get('checks') or 0) + 1
            _WD['lastCheck'] = time.strftime('%Y-%m-%d %H:%M:%S')
            if not alive:
                _ensure_collector_once()
        except Exception as e:
            _WD['spawnError'] = '看门狗异常：%s' % e
        time.sleep(60)


def _load_ten_day_top10():
    """读主板十日涨幅榜前 10（{code,name,ret10,price}）；文件缺失/损坏返回 []。"""
    p = os.path.join(ROOT, 'data', 'live', 'ten_day_rank.json')
    try:
        with open(p, 'r', encoding='utf-8') as f:
            d = json.load(f)
        top = (d.get('top30') or [])[:10]
        return [{'code': str(x.get('code')), 'name': x.get('name'),
                 'ret10': x.get('ret10'), 'price': x.get('price')} for x in top if x.get('code')]
    except Exception:
        return []


def _build_auction_raw(extra_codes=None):
    """聚合 9:25 竞价快照 + 昨日身份，供前端竞价引擎打分。

    池子来源：昨日涨停池（接力）、昨日炸板池（弱转强）、自选/持仓（人工关注）。
    不取今日涨幅榜——9:25 时今日榜单尚未形成，用昨日榜单才有意义。

    两种模式：
      live   —— 9:15~9:30 实时取快照（此时成交量/额就是竞价量/额）
      replay —— 开盘后/收盘后复盘，用当日分时 09:30 第一根还原竞价结果
    """
    from concurrent.futures import ThreadPoolExecutor

    phase, phase_desc = market_phase()
    trade_today = is_trade_day()
    base, auc_date = resolve_auction_dates()
    mode = 'live' if (trade_today and phase in ('pre', 'auction_open', 'auction_locked', 'ready')) else 'replay'
    warnings = []
    if not trade_today:
        warnings.append('%s，今天不生成竞价名单；以下是 %s 的复盘数据' % (phase_desc, auc_date))

    def safe(fn, label):
        try:
            return fn()
        except Exception as e:
            warnings.append('%s获取失败：%s' % (label, e))
            return {'items': [], 'total': 0}

    zt = safe(lambda: fetch_zt_pool(base), '昨日涨停池')
    zb = safe(lambda: fetch_zb_pool(base), '昨日炸板池')
    dt = safe(lambda: fetch_dt_pool(base), '昨日跌停池')

    zt_items = zt.get('items') or []
    zb_items = zb.get('items') or []
    dt_items = dt.get('items') or []

    universe = {}
    for x in zt_items:
        universe[str(x['code'])] = dict(x, ystatus='limit_up')
    for x in zb_items:
        c = str(x['code'])
        if c not in universe:
            universe[c] = dict(x, ystatus='broken')
    for c in (extra_codes or []):
        c = str(c).strip()
        if len(c) == 6 and c.isdigit() and c not in universe:
            universe[c] = {'code': c, 'name': None, 'ystatus': 'watch'}

    # 昨日板块效应：同行业涨停家数
    sector_count = {}
    for x in zt_items:
        s = (x.get('sector') or '').strip()
        if s:
            sector_count[s] = sector_count.get(s, 0) + 1
    # 昨日板块负反馈：同行业跌停家数（龙行刺 R44，v2.3.64）
    sector_dt = {}
    for x in dt_items:
        s = (x.get('sector') or '').strip()
        if s:
            sector_dt[s] = sector_dt.get(s, 0) + 1

    codes = list(universe.keys())
    # 昨日成交额补齐（2026-12-03）：涨停池缺 amount 时按代码回补，东财日K精确值优先
    _miss_amt = [c for c, x in universe.items() if not (x.get('amount') or 0)]
    if _miss_amt:
        _got = fill_yesterday_amounts(_miss_amt, base)
        for c, info in _got.items():
            if c in universe and not (universe[c].get('amount') or 0):
                universe[c]['amount'] = info['amount']
                universe[c]['amountSrc'] = info.get('src')
        _still = len([c for c in _miss_amt if not (universe[c].get('amount') or 0)])
        warnings.append('昨日成交额回补：%d 只缺，补到 %d 只%s' % (
            len(_miss_amt), len(_got), '，仍缺 %d 只' % _still if _still else ''))
    if not codes:
        warnings.append('池子为空，无法取价')

    quotes = {}
    for i in range(0, len(codes), 60):
        chunk = codes[i:i + 60]
        pairs = [(c, '1' if c.startswith('6') else '0') for c in chunk]
        try:
            q = fetch_quotes(pairs)
        except Exception as e:
            warnings.append('竞价快照失败：%s' % e)
            continue
        if 'error' in q:
            warnings.append('竞价快照失败：%s' % q['error'])
            continue
        quotes.update(q)

    # 复盘模式：用当日分时 09:30 第一根还原竞价结果（并行，避免逐只串行拖慢）
    minutes = {}
    if mode == 'replay':
        def load_min(c):
            try:
                return c, _minute_first(c)
            except Exception:
                return c, None
        with ThreadPoolExecutor(max_workers=8) as ex:
            for c, m in ex.map(load_min, list(universe.keys())):
                if m:
                    minutes[c] = m

    items = []
    # 竞价量价字段的有效性（2026-12-01 修复）：
    # auc_amt / auc_vol 取自「当前快照的累计成交额/量」，只有在 9:15~9:30 竞价时段
    # 它才等于竞价成交额。收盘后取到的是全天数据，于是 amRatio 恒为 100%、
    # aucTurn 高达几千%，被前端当成「竞价抢筹极强」给每只票加分 —— 全是假的。
    # 这里显式标记有效性，前端据此不计分、不给结论。
    _lt = time.localtime()
    auction_valid = 915 <= (_lt.tm_hour * 100 + _lt.tm_min) < 930

    for code, y in universe.items():
        q = quotes.get(code)
        if not q or (not q.get('price') and not q.get('open')):
            continue
        pre = q.get('preClose') or (y.get('price') or 0)
        if not pre:
            continue
        px = q.get('price') or q.get('open')
        auc_vol = q.get('volume') or 0            # 手（9:25 时＝竞价成交量）
        auc_amt = q.get('amount') or 0            # 元（9:25 时＝竞价成交额）
        if mode == 'replay':
            m = minutes.get(code)
            if m and m.get('price'):
                px, auc_vol, auc_amt = m['price'], m['volume'], m['amount']
            else:
                px = q.get('open') or px           # 开盘价＝9:25 撮合价
                auc_vol, auc_amt = None, None
        gap = (px / pre - 1) * 100
        y_amt = y.get('amount') or 0              # 元
        float_mv = q.get('floatMv') or y.get('floatMv') or 0

        y_shares = (y_amt / pre) if y_amt else None      # 昨日成交量（股，用成交额/收盘价近似）
        am_ratio = (auc_amt / y_amt * 100) if (y_amt and auc_amt) else None
        auc_turn = (auc_vol * 100 / (float_mv / pre) * 100) if (auc_vol and float_mv and pre) else None
        bid_ratio = (q.get('bid1Vol', 0) * 100 / y_shares * 100) if (y_shares and mode == 'live') else None

        limit_up = q.get('limitUp') or round(pre * (1 + _limit_pct_of(code) / 100), 2)
        limit_down = q.get('limitDown') or round(pre * (1 - _limit_pct_of(code) / 100), 2)
        # 今日竞价价是否已在涨停（原 sealedAuction 的真实语义，改名保留给展示用）
        auction_limit_up = bool(limit_up and px >= limit_up - 0.005)
        # 昨日一字封板（龙行刺《2期第1课》真正要的字段）：
        # 同花顺涨停池的 fbt＝首次封板时间、zbc＝开板次数；
        # 一字板＝集合竞价即封（fbt 09:25:00 一档）且全天一次没开板（zbc=0）。
        # 原来这里用「今日价≥今日涨停」冒充昨日一字，导致规则对真·昨日一字票不触发、
        # 反而把所有今日封板的票都拦掉（000158 这类 09:25 封板的才是教材说的那种）。
        y_time = str(y.get('firstTime') or '').strip()
        y_break = y.get('breakCount') or 0
        prev_one_word = bool(
            str(y.get('ystatus') or '') == 'limit_up'
            and y_break == 0
            and y_time != ''
            and y_time <= '09:25:59'
        )
        # 高度（连板数）：涨停池带 lbc；万一缺字段，昨日涨停至少是 1 板
        lbc_val = y.get('lbc')
        if lbc_val in (None, '') and str(y.get('ystatus') or '') == 'limit_up':
            lbc_val = 1

        # 概念标签（sector-map 映射；映射缺失则空数组，留空不臆造）
        _, concepts = _boards_of(code)

        qtime = str(q.get('time') or '')
        stale = bool(mode == 'live' and qtime and qtime[:8] and qtime[:8] != auc_date)

        # 竞价量能是否可信：
        #   ① live：必须落在 9:15~9:30 竞价窗口，否则拿到的是全天累计成交；
        #   ② replay：用的是当日 09:30 第一根分时，量额就是竞价撮合量，可信；
        #   ③ 快照时间戳必须是当天（stale=false），否则是昨日残留；
        #   ④ 物理上限：竞价额不可能超过昨日全天成交额（100%）。
        # 不可信时 amRatio/aucTurn 直接给 None（不再把 242% 这种脏值喂给前端打分），
        # 原始值留在 amRatioRaw 里方便排查。
        am_valid = bool(
            am_ratio is not None
            and 0 < am_ratio <= 100
            and not stale
            and (mode == 'replay' or auction_valid)
        )
        if not am_valid:
            auc_turn = None
        if not am_valid:
            bid_ratio = None

        items.append({
            'code': code, 'name': q.get('name') or y.get('name') or code,
            'market': 'sh' if code.startswith('6') else 'sz',
            'preClose': round(pre, 2),
            'aucPrice': round(px, 2),
            'gap': round(gap, 2),
            'aucVol': auc_vol,
            'aucAmt': round(auc_amt) if auc_amt else None,
            'amRatio': None if not am_valid else round(am_ratio, 2),
            'amRatioRaw': None if am_ratio is None else round(am_ratio, 2),
            'amValid': am_valid,
            'aucTurn': None if auc_turn is None else round(auc_turn, 2),
            'bid1': q.get('bid1'), 'bid1Vol': q.get('bid1Vol'),
            'ask1': q.get('ask1'), 'ask1Vol': q.get('ask1Vol'),
            'bidRatio': None if bid_ratio is None else round(bid_ratio, 1),
            'limitUp': round(limit_up, 2), 'limitDown': round(limit_down, 2),
            'sealedAuction': prev_one_word,        # 昨日一字封板（教材口径）
            'prevOneWord': prev_one_word,          # 同上，新字段名，便于阅读
            'prevSealTime': y_time or None,        # 昨日首次封板时间（证据）
            'prevBreakCount': y_break,             # 昨日开板次数（证据）
            'auctionLimitUp': auction_limit_up,    # 今日竞价价是否已在涨停（仅展示）
            'auctionLimit': auction_limit_up,      # 别名，前端沿用
            'floatMv': float_mv, 'turnover': y.get('turnover'),
            'ystatus': y.get('ystatus'),
            'lbc': lbc_val or 0,
            'sealFund': y.get('sealFund'), 'amount': y.get('amount'),
            'amountSrc': y.get('amountSrc'),
            'breakCount': y.get('breakCount') or 0,
            'firstTime': y.get('firstTime'),
            'sector': y.get('sector'),
            'sectorCount': sector_count.get((y.get('sector') or '').strip(), 0),
            'concept': concepts,
            'quoteTime': qtime, 'stale': stale,
            'auctionValid': bool(auction_valid),
        })

    gap_up = len([x for x in items if x['gap'] > 0])
    breadth = round(gap_up / len(items) * 100, 1) if items else None
    lbcs = [x.get('lbc') or 0 for x in zt_items]

    # 指数背景：龙行刺《1期第3课》「指数×题材四象限」要用上证指数涨跌。
    # 取不到就返回 None —— 前端会明说「数据不足，不替你假设」，不猜。
    index_state = None
    try:
        iq = fetch_quotes([('000001', '1')])   # setcode=1 → sh000001 上证指数
        q0 = iq.get('000001') if isinstance(iq, dict) else None
        if q0 and q0.get('changePct') is not None:
            index_state = {
                'code': '000001', 'name': '上证指数',
                'price': q0.get('price'),
                'changePct': round(float(q0.get('changePct')), 2),
            }
    except Exception as e:
        warnings.append('指数获取失败：%s' % e)

    # 涨跌家数只在落盘历史记录里（离线回填）；竞价槽位现算拿不到，缺则留 None，前端标「—」不填 0。
    _hist = _hist_record(base)
    _fprev = _latest_hist_field_before(base, 'nextPromote')
    return {
        'phase': phase, 'phaseDesc': phase_desc,
        'mode': mode,
        'tradeDay': bool(trade_today),
        'auctionDayType': ('trading' if trade_today else
                           ('weekend' if time.localtime().tm_wday >= 5 else 'holiday')),
        'baseDate': base, 'auctionDate': auc_date,
        'time': time.strftime('%Y-%m-%d %H:%M:%S'),
        'index': index_state,
        'sentiment': {
            'date': base,
            'limitUp': zt.get('total') or len(zt_items),
            'broken': zb.get('total') or len(zb_items),
            'limitDown': dt.get('total') or len(dt_items),
            'brokenRate': round((zb.get('total') or len(zb_items)) /
                                max(1, (zt.get('total') or len(zt_items)) + (zb.get('total') or len(zb_items))) * 100, 1),
            'maxBoards': max(lbcs) if lbcs else 0,
            'multiBoards': len([x for x in lbcs if x >= 2]),
            'advCount': (_hist.get('advCount') if _hist else None),
            'decCount': (_hist.get('decCount') if _hist else None),
            # 早盘最新可得晋级率/溢价：回溯到最近一条非空回填记录；缺则 None，不臆造。
            'nextPromote': (_fprev.get('nextPromote') if _fprev else None),
            'nextPremium': (_fprev.get('nextPremium') if _fprev else None),
        },
        'breadth': breadth,
        'sectorRank': sorted([{'name': k, 'count': v} for k, v in sector_count.items()],
                             key=lambda x: -x['count'])[:8],
        'sectorDt': sector_dt,
        'tenDayTop10': _load_ten_day_top10(),
        'items': items,
        'warnings': warnings,
        'stale': bool(items) and all(x['stale'] for x in items),
        'source': '腾讯行情竞价快照 + 东财涨停/炸板池（基准日 %s）' % base,
    }


# ---------- 9:25 竞价快照冻结（2026-12-03） ----------
# 问题：9:25 看到的名单与盘中/收盘后再看不同。
# 原因：9:25~9:30 走实时快照（量价=竞价量价）；9:30 之后转复盘模式，
# 用「09:30 第一根分钟K」还原，这一根已经含 9:30~9:31 连续竞价成交，
# 于是 gap/量能都变了，前端重算 picks 名单自然漂移；指数涨跌也在变。
# 办法：当天第一次在 9:25 之后算出的完整结果落盘 data/live/auction-<auctionDate>.json，
# 之后所有请求（含收盘后复盘、重启服务、换浏览器）一律读这份快照 —— 名单全天不变，
# 竞价值/竞价量能也保持 9:25 的真实值。现价另由 /api/quotes 提供，不在这里。
AUCTION_FREEZE_DIR = os.path.join(ROOT, 'data', 'live')


def _auction_freeze_path(date):
    return os.path.join(AUCTION_FREEZE_DIR, 'auction-%s.json' % date)


def _build_auction_frozen(extra_codes=None):
    phase, _desc = market_phase()
    base, auc_date = resolve_auction_dates()
    path = _auction_freeze_path(auc_date)
    frozen = None
    if os.path.exists(path):
        try:
            with open(path, 'r', encoding='utf-8') as f:
                frozen = json.load(f)
        except Exception:
            frozen = None
    if frozen and frozen.get('items'):
        # 2026-12-14 事故：基准日错记成今天时冻结下来的快照，里面的「昨日涨停池/连板数/情绪」
        # 全是拿今天的池子算的，名单本身就不可信。这种快照不能再当"当日固定版"沿用，
        # 直接把旧文件挪走，用正确基准重算一份（竞价价回落成 9:30 首根还原，会明确标注）。
        fb = str(frozen.get('baseDate') or '').replace('-', '')
        if fb and fb != str(base):
            try:
                bad_path = path + '.badbase-' + time.strftime('%H%M%S')
                os.replace(path, bad_path)
                print('[auction] 冻结快照基准日错误（%s ≠ %s），已挪到 %s，按正确基准重算'
                      % (fb, base, os.path.basename(bad_path)))
            except Exception as e:
                print('[auction] 旧快照挪走失败：%s' % e)
            frozen = None
    if frozen and frozen.get('items'):
        frozen['frozen'] = True
        frozen['frozenAt'] = frozen.get('frozenAt') or time.strftime('%Y-%m-%d %H:%M:%S')
        frozen['time'] = time.strftime('%Y-%m-%d %H:%M:%S')
        # 2026-12-12：休市日沿用的就是上一交易日快照，必须把日期与「今天不是交易日」
        # 明确告诉前端，否则页面会把 12-11 的名单当成今天的新推荐。
        frozen['auctionDate'] = auc_date
        frozen['baseDate'] = base
        frozen['tradeDay'] = bool(is_trade_day())
        frozen['auctionDayType'] = ('trading' if frozen['tradeDay'] else
                                    ('weekend' if time.localtime().tm_wday >= 5 else 'holiday'))
        # 旧冻结快照可能缺概念标签 / 涨跌家数：服务时按 sector-map 与基准日历史记录补齐，
        # 映射或记录缺失则留 None，前端标「—」，不填 0、不反推。
        for _it in frozen['items']:
            if 'concept' not in _it:
                _, _c = _boards_of(_it.get('code'))
                _it['concept'] = _c
        _fh = _hist_record(base)
        _fprev = _latest_hist_field_before(base, 'nextPromote')
        _fs = frozen.setdefault('sentiment', {})
        if _fh:
            _fs.setdefault('advCount', _fh.get('advCount'))
            _fs.setdefault('decCount', _fh.get('decCount'))
        if _fprev:
            _fs.setdefault('nextPromote', _fprev.get('nextPromote'))
            _fs.setdefault('nextPremium', _fprev.get('nextPremium'))
        ws = list(frozen.get('warnings') or [])
        msg = '名单已锁定：沿用 %s 的竞价快照（当日固定版），盘中不再重算；现价请看实时报价' % frozen['frozenAt']
        if msg not in ws:
            ws.append(msg)
        if not frozen['tradeDay']:
            note = '%s，今天没有竞价；以上是 %s 的复盘名单' % (_desc or '休市', auc_date)
            if note not in ws:
                ws.append(note)
        frozen['warnings'] = ws
        return frozen

    data = _build_auction_raw(extra_codes)
    hm = int(time.strftime('%H%M'))
    # 竞价量能只有在 9:25~9:30 抓才是真值；其余时段的量能来自全天/首根分钟，不能当竞价量用
    in_auction_window = (phase == 'ready') and (925 <= hm < 930)
    data['auctionValid'] = bool(in_auction_window)
    if not in_auction_window:
        ws = list(data.get('warnings') or [])
        ws.append('竞价量能未在 9:25~9:30 抓到：本次量能仅作参考，不参与加减分')
        data['warnings'] = ws

    weekday_ok = bool(data.get('tradeDay', time.localtime().tm_wday < 5))
    can_freeze = bool(data.get('items') and weekday_ok and hm >= 925 and
                      phase not in ('pre', 'auction_open', 'auction_locked', 'holiday'))
    if can_freeze:
        data['frozen'] = True
        data['frozenAt'] = time.strftime('%Y-%m-%d %H:%M:%S')
        try:
            os.makedirs(AUCTION_FREEZE_DIR, exist_ok=True)
            with open(path, 'w', encoding='utf-8') as f:
                json.dump(data, f, ensure_ascii=False)
        except Exception as e:
            data.setdefault('warnings', []).append('锁定快照落盘失败：%s' % e)
    else:
        data['frozen'] = False
    return data


_AUCTION_BUILD_LOCK = threading.Lock()


def build_auction(extra_codes=None):
    """并发闸：后台调度线程与前端请求同时到达时，只让一个真正去抓/冻结，避免重复写快照。"""
    with _AUCTION_BUILD_LOCK:
        return _build_auction_frozen(extra_codes)


# ---------- 自动跟踪调度（2026-12-03）----------
# 关键：不依赖浏览器。服务常驻线程在 9:24 后自己抓竞价快照，9:25 后第一份即冻结；
# 再调 Node 一次性脚本，按四套战法各自出主买、按开盘价入账、到期结算。
def _node_bin():
    for c in (conf('WORKBENCH_NODE'), r'D:\Tools\nodejs\node.exe', r'C:\Program Files\nodejs\node.exe'):
        try:
            if c and os.path.exists(c):
                return c
        except Exception:
            pass
    try:
        import shutil
        return shutil.which('node')
    except Exception:
        return None


def auto_track_loop():
    while True:
        try:
            t = time.localtime()
            hm = t.tm_hour * 100 + t.tm_min
            if t.tm_wday < 5 and 924 <= hm <= 1505:
                try:
                    build_auction()          # 9:25 后第一份自动冻结，浏览器开不开都一样
                except Exception as e:
                    print('自动抓竞价失败：%s' % e)
                node = _node_bin()
                if node:
                    try:
                        subprocess.run([node, os.path.join(ROOT, 'server', 'auto_track_once.js')],
                                       timeout=180, **no_window_kwargs())
                    except Exception as e:
                        print('自动跟踪脚本失败：%s' % e)
                    auto_track_mirror()
            # 收盘结算：15:00–15:20 跑一次「只结算」通道
            # 四套教材的 D2 收盘卖必须在这个窗口判，早盘那次（9:25）永远进不了 1500 分支；
            # 之前只靠盘中循环顺手结算，漏一次仓位就一直挂着、现金被吃干。
            if t.tm_wday < 5 and 1500 <= hm <= 1520:
                date = time.strftime('%Y%m%d')
                flag = os.path.join(ROOT, 'data', 'live', 'minute', date, '.settled')
                if not os.path.exists(flag):
                    node = _node_bin()
                    if node:
                        try:
                            subprocess.run([node, os.path.join(ROOT, 'server', 'auto_track_once.js'),
                                            '--settle-only'], timeout=180, **no_window_kwargs())
                            try:
                                os.makedirs(os.path.dirname(flag), exist_ok=True)
                                open(flag, 'w').close()
                            except Exception:
                                pass
                        except Exception as e:
                            print('收盘结算失败：%s' % e)
            # 收盘后一天跑一次小冰买点优化（样本按天累积，够 10 天才换点）
            if t.tm_wday < 5 and 1505 <= hm <= 1559:
                date = time.strftime('%Y%m%d')
                flag = os.path.join(ROOT, 'data', 'live', 'minute', date, '.optimized')
                if not os.path.exists(flag):
                    node = _node_bin()
                    if node:
                        try:
                            subprocess.run([node, os.path.join(ROOT, 'server', 'optimize_xiaobing_entry.js')],
                                           timeout=300, **no_window_kwargs())
                        except Exception as e:
                            print('小冰买点优化失败：%s' % e)
                        try:
                            os.makedirs(os.path.dirname(flag), exist_ok=True)
                            open(flag, 'w').close()
                        except Exception:
                            pass
            # 收盘后增量刷新日K缓存（供广度/竞价高开/T+1 溢价离线回填；按日期补最新交易日）
            # 窗口放到 16:29：数据源出当天日K有时比 15:05 晚几分钟，刷新没实测到当天
            # 就不落 flag，窗口内自然重试（已最新的票本地短路，重试成本很低）。
            if t.tm_wday < 5 and 1505 <= hm <= 1629:
                date = time.strftime('%Y%m%d')
                kline_flag = os.path.join(ROOT, 'data', 'live', 'minute', date, '.kline_raw')
                if not os.path.exists(kline_flag):
                    ok, msg = run_refresh_kline_raw_now()
                    _record_eod('klineRaw', ok, msg)
                    if not ok:
                        print('日K缓存刷新失败：%s' % msg)
                    else:
                        try:
                            os.makedirs(os.path.dirname(kline_flag), exist_ok=True)
                            open(kline_flag, 'w').close()
                        except Exception:
                            pass
            # 收盘后一天跑一次主板 10 日涨幅榜（新浪日 K 自算，供周期女王领涨交叉前 10）
            # 成功才落 flag；失败在 15:05–15:59 窗口内每分钟重试一次，成功后停止。
            if t.tm_wday < 5 and 1505 <= hm <= 1559:
                date = time.strftime('%Y%m%d')
                rank_flag = os.path.join(ROOT, 'data', 'live', 'minute', date, '.ten_day_rank')
                if not os.path.exists(rank_flag):
                    ok, msg = run_ten_day_rank_now()
                    _record_eod('tenDayRank', ok, msg)
                    if not ok:
                        print('十日榜刷新失败：%s' % msg)
                    else:
                        try:
                            os.makedirs(os.path.dirname(rank_flag), exist_ok=True)
                            open(rank_flag, 'w').close()
                        except Exception:
                            pass
            # 收盘后主动落盘当日情绪记录（v2.3.88）：先于复盘，复盘才有当日基准可读
            # 窗口同样放到 16:29：池数据/广度没就绪时继续重试，不再整天只试一次。
            if t.tm_wday < 5 and 1525 <= hm <= 1629:
                date = time.strftime('%Y%m%d')
                senti_flag = os.path.join(ROOT, 'data', 'live', 'minute', date, '.sentiment')
                if not os.path.exists(senti_flag):
                    ok, msg = run_save_sentiment_now()
                    _record_eod('sentiment', ok, msg)
                    if not ok:
                        print('情绪落盘失败：%s' % msg)
                    else:
                        print('情绪落盘成功：%s' % msg)
                        try:
                            os.makedirs(os.path.dirname(senti_flag), exist_ok=True)
                            open(senti_flag, 'w').close()
                        except Exception:
                            pass
            # 收盘后用 kline_raw 全市场日K回填当日涨跌家数（v2.3.90）：
            # fetch_sentiment 只有池/成交额/指数，广度必须靠日K统计，否则当日记录的
            # advCount/decCount/flatCount 永远是空（2026-12-22 就是这么空的）。
            if t.tm_wday < 5 and 1525 <= hm <= 1629:
                date = time.strftime('%Y%m%d')
                br_flag = os.path.join(ROOT, 'data', 'live', 'minute', date, '.breadth')
                kl_flag = os.path.join(ROOT, 'data', 'live', 'minute', date, '.kline_raw')
                # v2.3.105：广度靠全市场日K统计，日K没刷到当天就只能统计到一部分票
                # （2026-12-25 15:06 只到 207/5214 家，写成「涨 23 / 跌 184」，
                #  复盘据此判普跌失真）。必须等 klineRaw 成功落 flag 再回填。
                if not os.path.exists(br_flag) and os.path.exists(kl_flag):
                    ok, msg = run_backfill_breadth_now()
                    _record_eod('breadth', ok, msg)
                    if not ok:
                        print('涨跌家数回填未完成：%s' % msg)
                    else:
                        print('涨跌家数回填成功：%s' % msg)
                        try:
                            os.makedirs(os.path.dirname(br_flag), exist_ok=True)
                            open(br_flag, 'w').close()
                        except Exception:
                            pass
                        # 广度修正后立刻重建当日复盘：_recap_daily_loop 15:32 起就跑，
                        # 那轮很可能在广度补齐前抢跑落盘，这里覆盖掉错误那一版。
                        try:
                            ok2, msg2 = build_recap_now()
                            print('广度补齐后重建复盘：%s %s' % (ok2, msg2))
                        except Exception as e:
                            print('广度补齐后重建复盘失败：%s' % e)
            # 收盘后归档当日 5 分钟 K（新浪源，攒分钟样本；竞价票/持仓/结算票）
            if t.tm_wday < 5 and 1505 <= hm <= 1559:
                date = time.strftime('%Y%m%d')
                m5_flag = os.path.join(ROOT, 'data', 'live', 'minute', date, '.minute5')
                if not os.path.exists(m5_flag):
                    ok, msg = run_archive_minute5_now()
                    _record_eod('minute5', ok, msg)
                    if not ok:
                        print('5分钟K归档失败：%s' % msg)
                    else:
                        try:
                            os.makedirs(os.path.dirname(m5_flag), exist_ok=True)
                            open(m5_flag, 'w').close()
                        except Exception:
                            pass
            # 收盘后归档当日涨停池快照（封单额/开板次数/首封末封时间，日K无法反推）
            if t.tm_wday < 5 and 1505 <= hm <= 1559:
                date = time.strftime('%Y%m%d')
                pool_flag = os.path.join(ROOT, 'data', 'live', 'minute', date, '.pool_snapshot')
                if not os.path.exists(pool_flag):
                    ok, msg = archive_pool_snapshot(date)
                    _record_eod('poolSnapshot', ok, msg)
                    if not ok:
                        print('涨停池快照归档失败：%s' % msg)
                    else:
                        try:
                            os.makedirs(os.path.dirname(pool_flag), exist_ok=True)
                            open(pool_flag, 'w').close()
                        except Exception:
                            pass
        except Exception as e:
            print('自动跟踪调度异常：%s' % e)
        # 2026-12-14：盘中轮询从 3 分钟提到 1 分钟。
        # 小冰同学的盘中止损按「现价」判定（不拿当日最低价兜底），3 分钟一拍容易整段
        # 漏掉跌破后短暂回抽的区间；1 分钟能覆盖绝大多数真实跌破。午休照旧 3 分钟，
        # 收盘后回到 3 分钟，避免全天给行情接口加压。
        hm_now = int(time.strftime('%H%M'))
        if 924 <= hm_now < 935:
            time.sleep(20)
        elif (930 <= hm_now <= 1130) or (1300 <= hm_now <= 1505):
            time.sleep(60)
        else:
            time.sleep(180)


def fetch_watchdata(codes):
    """为自选股补齐行情与日K（快照池外的小冰也能分析）。
    并行拉取日K，限 8 线程，避免把接口打挂。"""
    from concurrent.futures import ThreadPoolExecutor

    codes = [str(c).strip() for c in (codes or []) if str(c).strip()]
    codes = [c for c in codes if len(c) == 6 and c.isdigit()]
    if not codes:
        return {'stocks': []}

    quotes = {}
    for i in range(0, len(codes), 60):
        chunk = codes[i:i + 60]
        pairs = [(c, '1' if c.startswith('6') else '0') for c in chunk]
        q = fetch_quotes(pairs)
        if 'error' not in q:
            quotes.update(q)

    def load_kline(c):
        setcode = '1' if c.startswith('6') else '0'
        return c, fetch_kline(c, setcode, 120)

    klines = {}
    with ThreadPoolExecutor(max_workers=8) as ex:
        for c, rows in ex.map(load_kline, codes):
            klines[c] = rows

    out = []
    for c in codes:
        q = quotes.get(c) or {}
        l2, concepts = _boards_of(c)
        out.append({
            'code': c,
            'name': q.get('name') or c,
            'setcode': '1' if c.startswith('6') else '0',
            'sector': l2 or '未分类',
            'concept': concepts,
            'quote': q,
            'kline': klines.get(c) or [],
        })
    return {'stocks': out}


# ---------------- 龙虎榜（东方财富） ----------------
# 教材《龙虎榜游资掘金》看榜五条：
#   1) 榜上全是机构 → 不看（机构看中长期，判不了短线）
#   2) 游资与机构同时看好 → 重点关注
#   3) 席位中有"毒瘤"（散户拉萨、一日游套利）→ 尽量回避
#   4) 规避一家独大（榜一买入 > 榜二至榜五之和）
#   5) 买卖力度是否均匀：净差不应超过 max(买入总计, 卖出总计) 的一半

LHB_BUY = 'RPT_BILLBOARD_DAILYDETAILSBUY'
LHB_SELL = 'RPT_BILLBOARD_DAILYDETAILSSELL'
LHB_MAIN = 'RPT_DAILYBILLBOARD_DETAILSNEW'

# 教材点名的量化/套利席位特征
QUANT_KEYWORDS = ['中国国际金融股份有限公司上海', '华泰证券股份有限公司总部',
                  '中国银河证券股份有限公司北京中关村', '华鑫证券有限责任公司成都交子大道']
INST_KEYWORDS = ['机构专用', '高盛', '摩根', '瑞银', '瑞信', '花旗', '巴克莱', '美林']
# 散户大本营（"家人们"）
RETAIL_KEYWORDS = ['拉萨', '山南香曲', '东方财富证券股份有限公司拉萨',
                   '东方财富证券股份有限公司山南']


def _seat_tag(name):
    """席位性质归类。"""
    n = str(name or '')
    if any(k in n for k in INST_KEYWORDS):
        return 'institution', '机构/外资'
    if any(k in n for k in QUANT_KEYWORDS):
        return 'quant', '量化席位（教材点名：次日易早盘出货）'
    if any(k in n for k in RETAIL_KEYWORDS):
        return 'retail', '散户大本营（家人们）'
    if '总部' in n:
        # 教材把"华泰总部"列为量化次席，同类的券商总部席位按高频通道标注，但不直接判为毒瘤
        return 'hq', '券商总部席位（教材将华泰总部列为量化次席）'
    if '分公司' in n:
        return 'hotmoney', '游资/机构通道'
    return 'hotmoney', '游资'


def _lhb_query(report, code, date=None):
    filt = "(SECURITY_CODE=\"%s\")" % code
    if date:
        filt += "(TRADE_DATE='%s')" % date
    url = ('https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=%s&columns=ALL'
           '&filter=%s&pageNumber=1&pageSize=60&source=WEB&client=WEB'
           % (report, quote(filt, safe='')))
    req = Request(url, headers={'User-Agent': 'Mozilla/5.0',
                                'Referer': 'https://data.eastmoney.com/'})
    raw = urlopen(req, timeout=15).read().decode('utf-8', errors='ignore')
    j = json.loads(raw)
    return (j.get('result') or {}).get('data') or []


def _dedupe_seats(rows):
    """同一营业部会因多个上榜原因（换手率、振幅等）重复出现，按营业部名称去重并取最大金额。"""
    best = {}
    for x in rows:
        name = x.get('OPERATEDEPT_NAME')
        if not name:
            continue
        b = x.get('BUY') or 0
        s = x.get('SELL') or 0
        if not (b or s):
            continue
        cur = best.get(name)
        if cur is None or (b + s) > (cur['buy'] + cur['sell']):
            best[name] = {'row': x, 'buy': b, 'sell': s}
    return list(best.values())


def fetch_lhb(code, date=None):
    """返回个股某日龙虎榜结构化数据 + 教材五条检查。"""
    date = date or time.strftime('%Y%m%d')
    d_fmt = '%s-%s-%s' % (date[:4], date[4:6], date[6:8])

    main = _lhb_query(LHB_MAIN, code, d_fmt)
    if not main:
        return {'listed': False, 'date': date, 'code': code,
                'message': '当日未上龙虎榜'}
    # 多条上榜原因取第一条的汇总字段即可
    m = main[0]

    def seats(report):
        rows = _dedupe_seats(_lhb_query(report, code, d_fmt))
        out = []
        for it in rows:
            x = it['row']
            amt = it['buy'] or it['sell']
            tag, tag_name = _seat_tag(x.get('OPERATEDEPT_NAME'))
            out.append({
                'name': x.get('OPERATEDEPT_NAME'),
                'tag': tag, 'tagName': tag_name,
                'buy': round(it['buy'] / 1e4, 1),      # 万元
                'sell': round(it['sell'] / 1e4, 1),
                'net': round((it['buy'] - it['sell']) / 1e4, 1),
                'reason': x.get('EXPLANATION'),
            })
        out.sort(key=lambda z: -(z['buy'] or z['sell']))
        return out[:5]

    buys, sells = seats(LHB_BUY), seats(LHB_SELL)
    buy_sum = round(sum(x['buy'] for x in buys), 1)
    sell_sum = round(sum(x['sell'] for x in sells), 1)
    net = round(buy_sum - sell_sum, 1)

    retail_buy = [x for x in buys if x['tag'] == 'retail']
    retail_sell = [x for x in sells if x['tag'] == 'retail']
    quant_any = [x for x in buys + sells if x['tag'] == 'quant']
    hq_buy = [x for x in buys if x['tag'] == 'hq']
    inst_buy = [x for x in buys if x['tag'] == 'institution']
    hot_buy = [x for x in buys if x['tag'] in ('hotmoney', 'hq')]

    all_inst = bool(buys) and all(x['tag'] == 'institution' for x in buys)
    top1 = buys[0]['buy'] if buys else 0
    rest = round(sum(x['buy'] for x in buys[1:]), 1)
    one_dominant = top1 > rest if rest > 0 else False
    max_side = max(buy_sum, sell_sum)
    lopsided = (abs(net) > max_side / 2) if max_side > 0 else False

    checks = [
        {'id': 1, 'name': '榜上全是机构？', 'pass': not all_inst,
         'detail': '买方无机构' if not buys else ('买方 5 席全为机构，短线不宜跟随' if all_inst
                                                  else '买方含非机构席位，可纳入短线观察')},
        {'id': 2, 'name': '游资与机构同时看好？', 'pass': bool(inst_buy and hot_buy),
         'detail': '机构 %d 席 / 游资 %d 席同时买入' % (len(inst_buy), len(hot_buy))},
        {'id': 3, 'name': '席位中有毒瘤？', 'pass': not (retail_buy or quant_any),
         'detail': ('买榜含散户 %d 席（%.0f 万）' % (len(retail_buy), sum(x['buy'] for x in retail_buy))
                    if retail_buy else '买榜无散户席位')
                   + ('；量化席位 %d 席' % len(quant_any) if quant_any else '')
                   + ('；买榜券商总部席位 %d 席（高频通道，留意次日早盘）' % len(hq_buy) if hq_buy else '')
                   + ('；卖榜散户 %d 席（%.0f 万，属离场一方）'
                      % (len(retail_sell), sum(x['sell'] for x in retail_sell)) if retail_sell else '')},
        {'id': 4, 'name': '是否一家独大？', 'pass': not one_dominant,
         'detail': '榜一 %.0f 万，榜二至榜五合计 %.0f 万' % (top1, rest)},
        {'id': 5, 'name': '买卖力度是否均匀？', 'pass': not lopsided,
         'detail': '净差 %.0f 万，阈值 %.0f 万（%s）'
                   % (net, max_side / 2, '悬殊' if lopsided else '健康')},
    ]
    passed = sum(1 for c in checks if c['pass'])

    if passed >= 5:
        verdict, tone = '五条全过：结构干净，可纳入短线观察', 'good'
    elif passed == 4:
        verdict, tone = '四过一失：结构基本健康，但要看清失在哪一条', 'ok'
    elif passed == 3:
        verdict, tone = '三过两失：结构一般，只能小仓位试错', 'warn'
    else:
        verdict, tone = '多条不过：按教材应回避', 'bad'

    return {
        'listed': True, 'date': date, 'code': code,
        'name': m.get('SECURITY_NAME_ABBR'),
        'close': m.get('CLOSE_PRICE'), 'changePct': m.get('CHANGE_RATE'),
        'turnover': m.get('TURNOVERRATE'),
        'reason': m.get('EXPLANATION'),
        'amount': round((m.get('ACCUM_AMOUNT') or 0) / 1e8, 2),      # 成交额 亿元
        'buySum': round(buy_sum / 1e4, 2),                            # 买入合计 亿元
        'sellSum': round(sell_sum / 1e4, 2),
        'net': round(net / 1e4, 2),
        'netRatio': round(net * 1e4 / (m.get('ACCUM_AMOUNT') or 1) * 100, 2),
        'buys': buys, 'sells': sells,
        'checks': checks, 'passed': passed,
        'verdict': verdict, 'tone': tone,
        'retailBuyAmt': round(sum(x['buy'] for x in retail_buy) / 1e4, 2),
        'retailSellAmt': round(sum(x['sell'] for x in retail_sell) / 1e4, 2),
        'quantCount': len(quant_any),
    }


# ---------------- 板块主线（同花顺官方概念板块口径） ----------------
# 口径与 研究/kb_sector_official.py 完全一致（回测 225 天验证过）：
#   前20 = 涨停池按「连板高者优先、同板数首封早者优先」取 20
#   主线确认 = 前20 内该板块 ≥5 只 且 全池成员 高(≥3板)/中(2板)/低(首板) 三层齐全
# 只做展示与人工复核，不当开仓硬闸（三档回测均无正期望）。

THS_POOL_DIR = os.path.join(ROOT, 'data', '_bt_cache', 'ths')
THS_BLOCK_DIR = os.path.join(ROOT, 'data', '_bt_cache', 'ths_blocks')


def _ths_block_fetch(date):
    """实时取同花顺涨停板块榜（当日涨停家数前 20 的概念板块）。"""
    import gzip
    url = ('https://data.10jqka.com.cn/dataapi/limit_up/block_top'
           '?page=1&limit=50&date=%s' % date)
    req = Request(url, headers={
        'User-Agent': ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
                       '(KHTML, like Gecko) Chrome/120.0 Safari/537.36'),
        'Referer': 'https://data.10jqka.com.cn/',
        'Accept-Encoding': 'gzip', 'Accept': '*/*'})
    r = urlopen(req, timeout=20)
    raw = r.read()
    if r.headers.get('Content-Encoding') == 'gzip':
        raw = gzip.decompress(raw)
    j = json.loads(raw.decode('utf-8', 'ignore'))
    if j.get('status_code') != 0:
        raise ValueError('block_top 返回 status=%s' % j.get('status_code'))
    out = []
    for b in j.get('data') or []:
        stocks = b.get('stock_list') or []
        out.append({
            'code': b.get('code'), 'name': b.get('name'), 'change': b.get('change'),
            'lu': b.get('limit_up_num') or 0, 'ccb': b.get('continuous_plate_num') or 0,
            'high': b.get('high') or '', 'days': b.get('days') or 0,
            'codes': [str(x.get('code')) for x in stocks],
            'lbcs': {str(x.get('code')): (x.get('continue_num') or 1) for x in stocks},
        })
    return out


def _ths_blocks(date):
    """先读缓存，没有就实时抓一份并落盘（同一交易日只抓一次）。"""
    path = os.path.join(THS_BLOCK_DIR, date + '.json')
    if os.path.exists(path):
        try:
            with open(path, encoding='utf-8') as f:
                rec = json.load(f)
            if rec:
                return rec
        except Exception:
            pass
    rec = _ths_block_fetch(date)
    try:
        os.makedirs(THS_BLOCK_DIR, exist_ok=True)
        with open(path, 'w', encoding='utf-8') as f:
            json.dump(rec, f, ensure_ascii=False)
    except Exception:
        pass
    return rec


def _ths_pool(date):
    """涨停池：优先用本地同花顺缓存，缺了才走东财接口。"""
    path = os.path.join(THS_POOL_DIR, date + '.json')
    if os.path.exists(path):
        try:
            with open(path, encoding='utf-8') as f:
                rec = json.load(f)
            if rec:
                return rec
        except Exception:
            pass
    return (fetch_zt_pool(date).get('items') or [])


def build_block_main(date=None, warnings=None):
    """判读当日板块主线，字段直接给前端四页签用。"""
    warn = warnings if warnings is not None else []
    date = date or resolve_auction_dates()[0]
    pool = _ths_pool(date)
    if not pool:
        return {'ok': False, 'date': date, 'error': '涨停池为空（%s）' % date}
    blocks = _ths_blocks(date)

    top = sorted(pool, key=lambda x: (-(x.get('lbc') or 1), x.get('firstTime') or '99:99:99'))[:20]
    top_codes = set(str(x['code']) for x in top)
    top_map = {str(x['code']): x for x in top}

    def ladder(lbcs):
        tiers = set()
        for n in lbcs:
            tiers.add('低' if n == 1 else ('中' if n == 2 else '高'))
        return {'max': max(lbcs) if lbcs else 0,
                'label': ''.join(x for x in ('高', '中', '低') if x in tiers),
                'full': {'低', '中', '高'} <= tiers}

    cands = []
    for b in blocks:
        codes = [str(c) for c in (b.get('codes') or []) if str(c) in top_codes]
        if len(codes) < 5:
            continue
        lad = ladder([(b.get('lbcs') or {}).get(c, 1) for c in (b.get('codes') or [])])
        cands.append({
            'name': b.get('name'), 'code': b.get('code'), 'lu': b.get('lu') or 0,
            'ccb': b.get('ccb') or 0, 'high': b.get('high') or '', 'change': b.get('change'),
            'topN': len(codes), 'ladder': lad['label'], 'full': lad['full'], 'maxBoard': lad['max'],
            'members': [{'code': c, 'name': (top_map[c] or {}).get('name'),
                         'lbc': (top_map[c] or {}).get('lbc') or 1} for c in codes],
        })
    cands.sort(key=lambda c: (-c['topN'], -c['lu'], -(c['change'] or 0)))
    main = next((c for c in cands if c['full']), None)
    status = 'mainline_ok' if main else ('mainline_weak' if cands else 'no_mainline')

    # 板块热度榜（按官方涨停家数，供页面“同花顺口径”一行展示）
    heat = [{'name': b.get('name'), 'lu': b.get('lu') or 0, 'ccb': b.get('ccb') or 0,
             'high': b.get('high') or ''} for b in blocks[:5]]
    return {
        'ok': True, 'date': date, 'source': 'ths:block_top(官方概念板块)',
        'zt': len(pool), 'status': status,
        'mainline': main, 'weak': (cands[0] if (cands and not main) else None),
        'cands': cands[:5], 'heat': heat,
        'warnings': warn,
    }


class SinglePortServer(ThreadingHTTPServer):
    """同一个端口只允许一个服务实例。

    ThreadingHTTPServer 继承自 HTTPServer，默认 allow_reuse_address = 1。
    Windows 下这会让多个进程同时 bind 成功，请求被随机分发到不同实例——
    表现出来就是「页面时开时不开」「改了代码却不生效」「服务总是离线」。
    这里关掉端口复用：第二个实例 bind 会直接失败并安静退出。
    """
    allow_reuse_address = False
    daemon_threads = True


def _token_ok(handler):
    """共享令牌校验：优先请求头，兼容 URL ?token=（仅用于故障排查）。"""
    if not ACCESS_TOKEN:
        return True
    supplied = handler.headers.get('X-Workbench-Token') or ''
    if not supplied:
        try:
            supplied = parse_qs(urlparse(handler.path).query).get('token', [''])[0]
        except Exception:
            supplied = ''
    return secrets.compare_digest(str(supplied), ACCESS_TOKEN)


def _static_allowed(rel):
    """静态文件白名单：只放行前端真正需要的目录/文件，不暴露 server/、文档/ 与实盘日志。"""
    if not rel or rel.startswith('.') or '\\' in rel or '..' in rel:
        return False
    if rel in ('index.html', 'VERSION', 'favicon.ico'):
        return True
    if rel.startswith(('css/', 'js/', 'vendor/')):
        return True
    if rel.startswith('data/'):
        parts = rel.split('/')
        # data 根目录下的 json（快照、回测结果、战法库）
        if len(parts) == 2 and parts[1].lower().endswith('.json'):
            return True
        # 前端唯一需要的 live 子目录文件
        if len(parts) == 3 and parts[1] == 'live' and parts[2] in ('ten_day_rank.json', 'mode-stats.json'):
            return True
    return False


LOGIN_HTML = """<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>小冰第一步 · 访问验证</title>
<style>
body{background:#12161c;color:#e8edf3;font-family:system-ui,"Microsoft YaHei",sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}
.box{width:360px;max-width:90vw;background:#1b212a;border:1px solid #2c3745;border-radius:12px;padding:28px}
h1{font-size:18px;margin:0 0 8px}p{font-size:13px;color:#9aa7b5;line-height:1.6}
input{width:100%;box-sizing:border-box;margin:12px 0;padding:10px;border-radius:6px;border:1px solid #354252;background:#0f141a;color:#e8edf3}
button{width:100%;padding:10px;border:0;border-radius:6px;background:#2d7ff9;color:#fff;font-size:14px;cursor:pointer}
.hint{font-size:12px;color:#7f8c9b;margin-top:14px}
</style></head><body>
<div class="box"><h1>小冰第一步 · 访问验证</h1>
<p>__REASON__请输入服务端配置的访问令牌。验证通过后令牌只保存在当前浏览器。</p>
<input id="tk" type="password" placeholder="访问令牌" autocomplete="current-password">
<button id="ok">进入工作台</button>
<div class="hint">令牌由服务端设置（server/server.conf 的 WORKBENCH_TOKEN）。</div></div>
<script>
(function () {
  var KEY = 'xiaobing_workbench_token';
  function enter() {
    var v = document.getElementById('tk').value.trim();
    if (!v) { alert('请输入访问令牌'); return; }
    try { localStorage.setItem(KEY, v); } catch (e) {}
    location.href = '/index.html';
  }
  document.getElementById('ok').addEventListener('click', enter);
  document.getElementById('tk').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') enter();
  });
})();
</script></body></html>"""


class Handler(BaseHTTPRequestHandler):

    def log_message(self, fmt, *args):
        pass  # 静默

    def _security_headers(self, ctype='application/json; charset=utf-8'):
        self.send_header('Content-Type', ctype)
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Referrer-Policy', 'no-referrer')
        origin = self.headers.get('Origin')
        if origin and origin in ALLOWED_ORIGINS:
            self.send_header('Access-Control-Allow-Origin', origin)
            self.send_header('Access-Control-Allow-Credentials', 'true')
            self.send_header('Vary', 'Origin')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type, X-Workbench-Token')

    def _send(self, obj, status=200):
        body = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self._security_headers()
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError):
            pass  # 客户端提前断开（轮询取消/页面关闭），无需报错

    def _send_login(self, reason=''):
        body = LOGIN_HTML.replace('__REASON__', reason).encode('utf-8')
        self.send_response(200)
        self._security_headers('text/html; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError):
            pass

    def do_OPTIONS(self):
        self._send({'ok': True})

    def do_GET(self):
        u = urlparse(self.path)
        q = parse_qs(u.query)
        path = u.path

        if path in ('/login.html', '/login'):
            self._send_login('')
            return
        if not _token_ok(self):
            if path.startswith('/api/'):
                self._send({'ok': False, 'error': 'unauthorized'}, 401)
            else:
                self._send_login('访问令牌缺失或不正确。<br>')
            return

        if path == '/api/health':
            # health 必须毫秒级返回：前端靠它判断在线，卡住会导致误判「服务离线」回退旧快照。
            # tdxRunning 只取最近一次缓存值（由后台/其它接口刷新），绝不在 health 内做同步子进程检测。
            self._send({'ok': True, 'time': time.strftime('%Y-%m-%d %H:%M:%S'),
                        'tdxRunning': _TDX_RUN_CACHE.get('value', False),
                        'storage': STORAGE, 'pg': PG_ON,
                        'dataHealth': data_health_snapshot()})

        elif path == '/api/db/status':
            if not PG_ON:
                self._send({'ok': False, 'storage': STORAGE, 'error': '当前未启用 PostgreSQL（WORKBENCH_STORAGE=postgres 才生效）'})
            else:
                try:
                    self._send({'ok': True, 'storage': STORAGE, 'dsn': PG_STORE.dsn().replace('password=', 'pwd='),
                                'stats': PG_STORE.stats(), 'time': time.strftime('%H:%M:%S')})
                except Exception as e:
                    self._send({'ok': False, 'storage': STORAGE, 'error': '数据库不可用：%s' % e})

        elif path == '/api/tdx/watchlist':
            r = read_tdx_watchlist_ex()
            self._send({'ok': r['error'] is None, 'items': r['items'],
                        'sources': r['sources'], 'error': r['error'],
                        'tdxRunning': tdx_running()})

        elif path == '/api/watchdata':
            # ?codes=601188,603528 —— 为快照池外的自选股补行情+日K
            codes = (q.get('codes', [''])[0] or '').split(',')
            try:
                self._send({'ok': True, 'data': fetch_watchdata(codes),
                            'time': time.strftime('%H:%M:%S')})
            except Exception as e:
                self._send({'ok': False, 'error': str(e)})

        elif path == '/api/auction':
            # 9:25 竞价快照：?codes=自选股（可选，逗号分隔）
            extra = (q.get('codes', [''])[0] or '').split(',')
            try:
                self._send({'ok': True, 'data': build_auction(extra)})
            except Exception as e:
                self._send({'ok': False, 'error': str(e)})

        elif path == '/api/blocks':
            # 板块主线判读（同花顺官方概念板块口径）：?date=YYYYMMDD 可指定，默认最近已收盘交易日
            d = (q.get('date', [''])[0] or '').strip()
            try:
                r = build_block_main(d or None)
                self._send(r)
            except Exception as e:
                self._send({'ok': False, 'error': '板块判读失败：%s' % e})

        elif path == '/api/auto-track':
            # 自动跟踪账本：默认今天，?date=YYYYMMDD 可查历史
            try:
                d = (q.get('date', [''])[0] or '').strip().replace('-', '')
                self._send({'ok': True, 'data': auto_track_load(d or None)})
            except Exception as e:
                self._send({'ok': False, 'error': '自动跟踪读取失败：%s' % e})

        elif path == '/api/minute':
            # ?code=000716&date=YYYYMMDD  当日/历史 1 分钟 K（带缓存）
            code = (q.get('code', [''])[0] or '').strip()
            d = (q.get('date', [''])[0] or '').strip().replace('-', '') or None
            try:
                data = minute_bars(code, d)
                self._send({'ok': len(data.get('bars') or []) > 0, 'data': data,
                            'time': time.strftime('%H:%M:%S')})
            except Exception as e:
                self._send({'ok': False, 'error': '分钟数据读取失败：%s' % e})

        elif path == '/api/tstats':
            # ?code=000716  做T胜率（按已积累的分时回放）+ 今日实时价位
            code = (q.get('code', [''])[0] or '').strip()
            try:
                self._send({'ok': True, 'data': t_tactics_stats(code)})
            except Exception as e:
                self._send({'ok': False, 'error': '做T统计失败：%s' % e})

        elif path == '/api/quotes':
            # ?codes=300308,300502  或  不传=快照全部
            snap = get_snapshot()
            if not snap:
                self._send({'ok': False, 'error': '快照不存在'}); return
            if 'codes' in q:
                codes = q['codes'][0].split(',')
                pairs = []
                for c in codes:
                    c = c.strip()
                    if not c: continue
                    s = next((x['setcode'] for x in snap['stocks'] if x['code'] == c), None)
                    pairs.append((c, s))
            else:
                pairs = [(x['code'], x.get('setcode')) for x in snap['stocks']]
            result, quote_meta = fetch_quotes_resilient(pairs)
            self._send({'ok': 'error' not in result, 'data': result,
                        'error': result.get('error'), 'time': time.strftime('%H:%M:%S'),
                        'quoteMeta': quote_meta})

        elif path == '/api/kline':
            code = q.get('code', [''])[0]
            setcode = q.get('setcode', [None])[0]
            n = int(q.get('n', ['120'])[0])
            rows = fetch_kline(code, setcode, n)
            self._send({'ok': bool(rows), 'data': rows, 'count': len(rows)})

        elif path == '/api/snapshot':
            snap = get_snapshot()
            self._send({'ok': snap is not None, 'data': snap})

        elif path == '/api/lhb':
            # 龙虎榜（东方财富）：?code=601188&date=20261123（date 省略取最新）
            code = (q.get('code', [''])[0] or '').strip()
            if not code or not code.isdigit():
                self._send({'ok': False, 'error': '缺少 code'})
                return
            date = (q.get('date', [''])[0] or '').strip()
            try:
                self._send({'ok': True, 'data': fetch_lhb(code, date)})
            except Exception as e:
                self._send({'ok': False, 'error': '龙虎榜获取失败: %s' % e})

        elif path == '/api/backtest':
            # 历史回测验证结果（由 server/backtest.js 生成）
            bp = os.path.join(ROOT, 'data', 'backtest-result.json')
            if os.path.exists(bp):
                try:
                    with open(bp, encoding='utf-8') as f:
                        data = json.load(f)
                    self._send({'ok': True, 'data': data})
                except Exception as e:
                    self._send({'ok': False, 'error': str(e)})
            else:
                self._send({'ok': False, 'error': '回测结果不存在，请先运行 node server/backtest.js'})

        elif path == '/api/pool':
            # 龙轩龙战法数据：涨停池 + 炸板池 + 跌停池 + 涨幅榜 + 情绪汇总
            # 各部分独立降级：涨停池挂了才整体回落缓存，涨幅榜挂了只标记不可用
            date = q.get('date', [None])[0]
            warnings = []
            senti = None
            try:
                senti = fetch_sentiment(date)
            except Exception as e:
                warnings.append('涨停池获取失败：%s' % e)

            gainers, gainers_ok = [], True
            try:
                gainers = fetch_gainers_with_fallback(200).get('items') or []
            except Exception as e:
                gainers_ok = False
                warnings.append('涨幅榜获取失败：%s' % e)

            if senti is None:
                cached = _load_pool_cache()
                if cached:
                    out = dict(cached)
                    out['stale'] = True
                    out['gainersAvailable'] = bool(out.get('gainers'))
                    out['warnings'] = warnings
                    self._send({'ok': True, 'data': out,
                                'warning': '实时接口不可用，已返回上次缓存（%s）' % '；'.join(warnings)})
                else:
                    self._send({'ok': False, 'error': '涨停池获取失败，且无本地缓存：%s' % '；'.join(warnings)})
                return

            payload = {
                'date': senti['date'],
                'sentiment': {k: v for k, v in senti.items() if k not in ('zt', 'zb', 'dt')},
                'zt': senti['zt'],
                'zb': senti['zb'],
                'dt': senti['dt'],
                'gainers': gainers,
                'gainersAvailable': gainers_ok,
                'warnings': warnings,
                'time': time.strftime('%Y-%m-%d %H:%M:%S'),
                'stale': False,
            }
            if gainers_ok:
                _save_pool_cache(payload)
            self._send({'ok': True, 'data': payload,
                        'warning': '；'.join(warnings) if warnings else None})

        elif path == '/api/ztpool':
            try:
                self._send({'ok': True, 'data': fetch_zt_pool(q.get('date', [None])[0])})
            except Exception as e:
                self._send({'ok': False, 'error': str(e)})

        elif path == '/api/tailboard':
            # 尾盘扫板：涨停池 + 炸板池。判定口径全在 js/tailboard.js，这里只转发数据
            try:
                self._send({'ok': True, 'data': build_tailboard(q.get('date', [None])[0])})
            except Exception as e:
                self._send({'ok': False, 'error': str(e)})

        elif path == '/api/sentiment':
            try:
                s = fetch_sentiment(q.get('date', [None])[0])
                self._send({'ok': True, 'data': {k: v for k, v in s.items()
                                                 if k not in ('zt', 'zb', 'dt')}})
            except Exception as e:
                self._send({'ok': False, 'error': str(e)})

        elif path == '/api/cycle':
            try:
                self._send({'ok': True, 'data': build_cycle()})
            except Exception as e:
                self._send({'ok': False, 'error': str(e)})

        elif path == '/api/recap':
            # 盘后复盘快照：?date=YYYYMMDD 查历史，默认最近一个交易日。只读落盘结果。
            try:
                d = (q.get('date', [''])[0] or '').strip().replace('-', '')
                history = _load_recap()
                if not history:
                    self._send({'ok': True, 'data': {'dates': [], 'current': None, 'recap': None}})
                else:
                    rec = next((x for x in history if x.get('date') == d), None) if d else history[-1]
                    self._send({'ok': True, 'data': {
                        'dates': [x.get('date') for x in history],
                        'current': rec.get('date') if rec else None,
                        'recap': rec
                    }})
            except Exception as e:
                self._send({'ok': False, 'error': str(e)})

        elif path == '/api/snapshot/refresh':
            # 手动/定时重拉快照行情与日K（前端日切时也会调一次）
            reason = q.get('reason', ['manual'])[0]
            snap = get_snapshot() or {}
            gen = (snap.get('meta') or {}).get('generatedAt') or ''
            if reason != 'force' and gen[:10] == time.strftime('%Y-%m-%d'):
                # 今天已经重拉过，别再重复打 20 只的行情+日K（盘前 tradeDate 本来就是昨日）
                self._send({'ok': True, 'msg': '今日已更新，跳过', 'meta': snap.get('meta') or {}})
            else:
                ok, msg = build_snapshot(reason)
                self._send({'ok': ok, 'msg': msg, 'meta': (get_snapshot() or {}).get('meta') or {}})

        elif path == '/api/live':
            # 实盘日志：后台采集器（server/live_record.js）写，这里只读
            # 只做转发，统计口径统一由 js/live.js 计算（页面与命令行同一份代码）
            self._send(_live_payload())

        elif path == '/api/holdings':
            # 真实持仓账本：「昨日买入·今日操作」页的数据源。
            # 放服务端而不是只放 localStorage，才能按天由助手更新后各端同步。
            self._send({'ok': True, 'data': holdings_load(),
                        'time': time.strftime('%H:%M:%S')})

        elif path == '/api/morning':
            # 早盘 9:30-10:00 推荐记录（状态按现价在前端实时算，这里只存事实）
            date = q.get('date', [None])[0] or time.strftime('%Y-%m-%d')
            self._send({'ok': True, 'data': _morning_state(date),
                        'time': time.strftime('%H:%M:%S')})

        elif path == '/api/papersim':
            # 小冰实盘：跨日持久账本（10 万本金、T+1、复用小冰第一步战法选股、有记忆）
            self._send({'ok': True, 'data': _papersim_state(),
                        'time': time.strftime('%H:%M:%S')})

        else:
            # 静态文件托管：只放行前端必需文件，server/、文档/、实盘日志一律不对外暴露
            rel = path.lstrip('/') or 'index.html'
            if not _static_allowed(rel):
                self._send({'ok': False, 'error': 'forbidden'}, 403); return
            full = os.path.join(ROOT, rel.replace('/', os.sep))
            if os.path.isfile(full):
                ctype = mimetypes.guess_type(full)[0] or 'application/octet-stream'
                if ctype.startswith('text/') or 'javascript' in ctype or 'json' in ctype:
                    ctype += '; charset=utf-8'
                body = open(full, 'rb').read()
                self.send_response(200)
                self._security_headers(ctype)
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            else:
                self._send({'ok': False, 'error': 'not found'}, 404)

    def do_POST(self):
        u = urlparse(self.path)
        if not _token_ok(self):
            self._send({'ok': False, 'error': 'unauthorized'}, 401)
            return
        if u.path in ('/api/morning', '/api/morning/mark', '/api/morning/lock'):
            try:
                length = int(self.headers.get('Content-Length', 0))
                payload = json.loads(self.rfile.read(length).decode('utf-8'))
            except Exception as e:
                self._send({'ok': False, 'error': '请求体不是合法 JSON：%s' % e})
                return
            date = payload.get('date') or time.strftime('%Y-%m-%d')
            if u.path == '/api/morning':
                ok, msg, data = morning_add(date, payload.get('recs') or [])
            elif u.path == '/api/morning/lock':
                ok, msg, data = morning_lock(date, payload.get('lock'))
            else:
                ok, msg, data = morning_mark(date, payload.get('code'),
                                             payload.get('action'),
                                             payload.get('price'))
            self._send({'ok': ok, 'message': msg, 'data': data})
        elif u.path == '/api/live/run':
            ok, msg = run_collector_now()
            self._send({'ok': ok, 'message': msg})
        elif u.path == '/api/backfill/now':
            ok, msg = run_backfill_now()
            self._send({'ok': ok, 'message': msg})
        elif u.path == '/api/recap/run':
            ok, msg = build_recap_now()
            self._send({'ok': ok, 'message': msg})
        elif u.path == '/api/ten-day/refresh':
            ok, msg = run_ten_day_rank_now()
            self._send({'ok': ok, 'message': msg})
        elif u.path == '/api/papersim':
            # 模拟交易账本落盘：前端/采集器算完 tick 后回传完整账户状态
            try:
                length = int(self.headers.get('Content-Length', 0))
                payload = json.loads(self.rfile.read(length).decode('utf-8'))
            except Exception as e:
                self._send({'ok': False, 'error': '请求体不是合法 JSON：%s' % e})
                return
            date = payload.get('date') or time.strftime('%Y-%m-%d')
            ok, msg, saved = papersim_save(date, payload)
            self._send({'ok': ok, 'message': msg, 'data': saved})
        elif u.path == '/api/holdings':
            try:
                length = int(self.headers.get('Content-Length', 0))
                payload = json.loads(self.rfile.read(length).decode('utf-8'))
            except Exception as e:
                self._send({'ok': False, 'error': '请求体不是合法 JSON：%s' % e})
                return
            ok, msg, saved = holdings_save(payload)
            self._send({'ok': ok, 'message': msg, 'data': saved})
        elif u.path == '/api/tdx/watchlist':
            length = int(self.headers.get('Content-Length', 0))
            try:
                payload = json.loads(self.rfile.read(length).decode('utf-8'))
                items = payload.get('items', [])
                ok, msg = write_tdx_watchlist(items)
                self._send({'ok': ok, 'message': msg})
            except Exception as e:
                self._send({'ok': False, 'error': str(e)})
        else:
            self._send({'ok': False, 'error': 'unknown path'}, 404)


if __name__ == '__main__':
    # 端口/监听地址可用 server.conf 或环境变量覆盖（环境变量优先）
    port = conf_int('WORKBENCH_PORT', 8765)
    print(f'小冰分析工作台服务启动: http://{HOST}:{port}')
    print(f'访问控制: {"已启用令牌" if ACCESS_TOKEN else "未启用令牌（请仅限可信网络）"}')
    print(f'通达信自选股文件: {TDX_ZXG}')
    items, err = read_tdx_watchlist()
    print(f'读取自选股: {len(items)} 只' + (f' ({err})' if err else ''))
    lock_file = os.path.join(ROOT, 'server', '_bridge.lock')
    try:
        # 关掉端口复用后，第二个实例在这里必然 bind 失败 —— 这是最硬的一道防呆
        srv = SinglePortServer((HOST, port), Handler)
    except OSError:
        # 开机自启 + 手动启动可能同时发生；端口已占用时安静退出，不报错弹窗
        print(f'端口 {port} 已被占用，服务已在运行，本次退出。')
        raise SystemExit(0)
    # 锁文件只用于观测：一目了然看到当前唯一实例的 PID
    try:
        with open(lock_file, 'w', encoding='utf-8') as f:
            json.dump({'pid': os.getpid(), 'port': port,
                       'startedAt': time.strftime('%Y-%m-%d %H:%M:%S')}, f)
    except OSError:
        pass
    # 内置采集器看门狗：服务在跑，就确保采集器常驻跟着跑（小冰实盘自动更新）
    if os.name == 'nt':
        try:
            t = threading.Thread(target=collector_watchdog, daemon=True)
            t.start()
            print('采集器看门狗已启动（每 60 秒检查一次，缺了自动拉起）')
        except Exception as e:
            print('采集器看门狗启动失败：%s' % e)
    # 快照日更：盘前 9:10 / 收盘后 15:35 各检查一次，保证页面看到的永远是最近交易日
    try:
        threading.Thread(target=_snapshot_daily_loop, daemon=True).start()
        print('快照日更已启动（盘前 9:10 / 收盘后 15:35 自动重拉行情与日K）')
    except Exception as e:
        print('快照日更启动失败：%s' % e)
    # 盘后复盘：收盘后 15:32 基于当日落盘情绪/池快照生成复盘并写入历史（可翻看往日）
    try:
        threading.Thread(target=_recap_daily_loop, daemon=True).start()
        print('盘后复盘日更已启动（收盘后自动生成当日复盘并落盘历史）')
    except Exception as e:
        print('盘后复盘日更启动失败：%s' % e)
    # 自动跟踪：9:24 起服务端自己抓竞价（不依赖浏览器），四套战法分开记账、到期结算
    try:
        threading.Thread(target=auto_track_loop, daemon=True).start()
        print('自动跟踪已启动（9:24~15:05 服务端自主抓取 + 四套战法自动记账）')
    except Exception as e:
        print('自动跟踪启动失败：%s' % e)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()
        try:
            if os.path.exists(lock_file):
                os.remove(lock_file)
        except OSError:
            pass
