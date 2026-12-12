"""
小冰第一步 · PostgreSQL 存取层
------------------------------------------------------------------
只依赖 psycopg 3（pip install "psycopg[binary]"），不要求 TimescaleDB。
连接参数优先取环境变量，其次取 server.conf 同名键：
    PG_HOST / PG_PORT / PG_DB / PG_USER / PG_PASSWORD
默认：127.0.0.1:5433 / xiaobing / postgres / 空密码（便携版 trust 认证）。

所有函数失败都抛异常，由调用方决定是否回退到 JSON 文件；
这样数据库挂了不会把页面拖死。
"""
import json
import os
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCHEMA_FILE = os.path.join(ROOT, 'sql', 'schema.sql')


def _prepare_libpq():
    """让纯 Python 版 psycopg 也能找到便携版 PostgreSQL 自带的 libpq.dll。"""
    if os.name != 'nt':
        return
    cands = []
    env_root = os.environ.get('WORKBENCH_PGROOT', '')
    if env_root:
        cands.append(os.path.join(env_root, 'bin'))
    cands += [os.path.join(ROOT, 'pg', 'pgsql', 'bin'),
              r'D:\B1ceee\pg\pgsql\bin']
    for d in cands:
        if not os.path.exists(os.path.join(d, 'libpq.dll')):
            continue
        try:
            os.add_dll_directory(d)
        except Exception:
            pass
        os.environ['PATH'] = d + os.pathsep + os.environ.get('PATH', '')


_prepare_libpq()

try:
    import psycopg
    from psycopg.rows import dict_row
except Exception:  # 没装驱动时，调用方应回退 JSON
    psycopg = None
    dict_row = None

_PART_CACHE = set()


def _conf(key, default=''):
    v = os.environ.get(key)
    if v:
        return v
    try:
        p = os.path.join(ROOT, 'server', 'server.conf')
        if os.path.exists(p):
            with open(p, 'r', encoding='utf-8', errors='ignore') as f:
                for line in f:
                    line = line.strip()
                    if not line or line.startswith('#') or '=' not in line:
                        continue
                    k, val = line.split('=', 1)
                    if k.strip() == key:
                        return val.strip()
    except Exception:
        pass
    return default


def available():
    """驱动在 + 库能连上，才算可用；连不上就让调用方安心回退 JSON。"""
    if psycopg is None:
        return False
    try:
        with connect() as conn:
            with conn.cursor() as cur:
                cur.execute('SELECT 1')
                cur.fetchone()
        return True
    except Exception as e:
        print('[pg] 数据库连接失败：%s' % e)
        return False


def dsn():
    host = _conf('PG_HOST', '127.0.0.1')
    port = _conf('PG_PORT', '5433')
    db = _conf('PG_DB', 'xiaobing')
    user = _conf('PG_USER', 'postgres')
    pwd = _conf('PG_PASSWORD', '')
    s = f"host={host} port={port} dbname={db} user={user} connect_timeout=5"
    if pwd:
        s += f" password={pwd}"
    return s


def connect():
    if psycopg is None:
        raise RuntimeError('psycopg 未安装：pip install "psycopg[binary]"')
    return psycopg.connect(dsn(), row_factory=dict_row)


def ensure_schema():
    with open(SCHEMA_FILE, 'r', encoding='utf-8') as f:
        sql = f.read()
    with connect() as conn:
        with conn.cursor() as cur:
            cur.execute(sql)
        conn.commit()
    return True


def _ensure_partition(conn, day):
    """按天所在的月份建分区；月内重复调用只查一次缓存。"""
    key = str(day)[:7]
    if key in _PART_CACHE:
        return
    y, m = int(key[:4]), int(key[5:7])
    name = f"minute_bars_{y}{m:02d}"
    nxt_y, nxt_m = (y + 1, 1) if m == 12 else (y, m + 1)
    start = f"{y}-{m:02d}-01"
    end = f"{nxt_y}-{nxt_m:02d}-01"
    with conn.cursor() as cur:
        cur.execute(
            f"CREATE TABLE IF NOT EXISTS {name} PARTITION OF minute_bars "
            f"FOR VALUES FROM ('{start}') TO ('{end}')"
        )
    _PART_CACHE.add(key)


# ---------------- 持仓 ----------------
_FIELD_MAP = {
    'code': 'code', 'name': 'name', 'quantity': 'quantity', 'cost': 'cost',
    'stop': 'stop', 'grade': 'grade', 'addedAt': 'added_at', 'note': 'note',
    'strategy': 'strategy', 'buyPrice': 'buy_price', 'buyAt': 'buy_at',
    'planStop': 'plan_stop', 'planSellDay': 'plan_sell_day',
    'planNote': 'plan_note', 'status': 'status', 'closePrice': 'close_price',
    'closeAt': 'close_at',
}
_BACK_MAP = {v: k for k, v in _FIELD_MAP.items()}


def holdings_get():
    """返回与 /api/holdings 相同的结构；表为空时返回 None（由调用方回退 JSON）。"""
    cols = ', '.join(_FIELD_MAP.values()) + ', extra, updated_at'
    with connect() as conn:
        with conn.cursor() as cur:
            cur.execute(f'SELECT {cols} FROM holdings ORDER BY added_at NULLS LAST, code')
            rows = cur.fetchall()
            cur.execute("SELECT v FROM app_meta WHERE k = 'holdings_updated_at'")
            meta = cur.fetchone()
            cur.execute('SELECT max(updated_at) AS u FROM holdings')
            u = cur.fetchone()
    if not rows:
        return None
    out = []
    for r in rows:
        item = {}
        for col, js in _BACK_MAP.items():
            v = r.get(col)
            if v is None:
                continue
            if col in ('added_at', 'buy_at') and hasattr(v, 'isoformat'):
                v = v.isoformat()
            if col in ('cost', 'stop', 'buy_price', 'plan_stop', 'close_price') and v is not None:
                v = float(v)
            if col == 'close_at' and hasattr(v, 'isoformat'):
                v = v.isoformat()
            item[js] = v
        extra = r.get('extra') or {}
        if isinstance(extra, str):
            try:
                extra = json.loads(extra)
            except Exception:
                extra = {}
        for k, v in (extra or {}).items():
            item.setdefault(k, v)
        out.append(item)
    ts = None
    if meta and meta.get('v'):
        try:
            ts = json.loads(meta['v'])
        except Exception:
            ts = meta['v']
    if not ts and u and u.get('u'):
        ts = u['u'].strftime('%Y-%m-%d %H:%M:%S')
    return {'v': 1, 'updatedAt': ts, 'holdings': out}


def holdings_set(doc):
    """整表覆盖：一个事务里清空再写，避免读到半截数据。"""
    rows = (doc or {}).get('holdings') or []
    updated = (doc or {}).get('updatedAt') or time.strftime('%Y-%m-%d %H:%M:%S')
    with connect() as conn:
        with conn.cursor() as cur:
            cur.execute('DELETE FROM holdings')
            for h in rows:
                code = str(h.get('code') or '').strip()
                if not code:
                    continue
                vals = {'code': code}
                extra = {}
                for js, col in _FIELD_MAP.items():
                    if js == 'code':
                        continue
                    if js in h:
                        v = h.get(js)
                        if col in ('quantity',):
                            v = int(v) if v not in (None, '') else None
                        elif col in ('cost', 'stop', 'buy_price', 'plan_stop', 'close_price'):
                            v = float(v) if v not in (None, '') else None
                        elif col in ('added_at', 'buy_at'):
                            v = str(v)[:10] if v else None
                        vals[col] = v
                    else:
                        extra[js] = h.get(js)
                vals['extra'] = json.dumps({k: v for k, v in extra.items() if v is not None}, ensure_ascii=False)
                cols = ', '.join(vals.keys())
                ph = ', '.join(['%s'] * len(vals))
                cur.execute(f'INSERT INTO holdings ({cols}) VALUES ({ph})', list(vals.values()))
            cur.execute(
                'INSERT INTO app_meta (k, v, updated_at) VALUES (%s, %s, now()) '
                'ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v, updated_at = now()',
                ('holdings_updated_at', json.dumps(updated)),
            )
        conn.commit()
    return True


# ---------------- 分时 ----------------
def minute_get(code, date):
    """date: YYYYMMDD。返回 {'code','date','bars'} 或 None。"""
    d = f"{date[:4]}-{date[4:6]}-{date[6:8]}"
    with connect() as conn:
        with conn.cursor() as cur:
            cur.execute(
                'SELECT hhmm, o, h, l, c, v FROM minute_bars '
                'WHERE code = %s AND trade_date = %s ORDER BY hhmm',
                (str(code), d),
            )
            rows = cur.fetchall()
    if not rows:
        return None
    bars = [{'t': f"{int(r['hhmm']) // 100:02d}{int(r['hhmm']) % 100:02d}",
             'o': float(r['o']), 'h': float(r['h']), 'l': float(r['l']),
             'c': float(r['c']), 'v': int(r['v'] or 0)} for r in rows]
    return {'code': str(code), 'date': date, 'bars': bars}


def minute_put(code, date, bars):
    if not bars:
        return 0
    d = f"{date[:4]}-{date[4:6]}-{date[6:8]}"
    rows = []
    for b in bars:
        t = str(b.get('t') or '')
        if len(t) < 4:
            continue
        rows.append((str(code), d, int(t[:2]) * 100 + int(t[2:4]),
                     b.get('o'), b.get('h'), b.get('l'), b.get('c'), int(b.get('v') or 0)))
    with connect() as conn:
        _ensure_partition(conn, d)
        with conn.cursor() as cur:
            cur.executemany(
                'INSERT INTO minute_bars (code, trade_date, hhmm, o, h, l, c, v) '
                'VALUES (%s, %s, %s, %s, %s, %s, %s, %s) '
                'ON CONFLICT (code, trade_date, hhmm) DO UPDATE SET '
                'o = EXCLUDED.o, h = EXCLUDED.h, l = EXCLUDED.l, c = EXCLUDED.c, v = EXCLUDED.v',
                rows,
            )
        conn.commit()
    return len(rows)


# ---------------- 四人账本 ----------------
def auto_track_get(date):
    d = f"{date[:4]}-{date[4:6]}-{date[6:8]}"
    with connect() as conn:
        with conn.cursor() as cur:
            cur.execute('SELECT doc, updated_at FROM auto_track WHERE trade_date = %s', (d,))
            r = cur.fetchone()
    if not r:
        return None
    doc = r['doc'] or {}
    if isinstance(doc, str):
        doc = json.loads(doc)
    return doc


def auto_track_set(date, doc):
    d = f"{date[:4]}-{date[4:6]}-{date[6:8]}"
    with connect() as conn:
        with conn.cursor() as cur:
            cur.execute(
                'INSERT INTO auto_track (trade_date, doc, updated_at) VALUES (%s, %s, now()) '
                'ON CONFLICT (trade_date) DO UPDATE SET doc = EXCLUDED.doc, updated_at = now()',
                (d, json.dumps(doc, ensure_ascii=False)),
            )
        conn.commit()
    return True


# ---------------- 分时分区保留策略 ----------------
def prune_minute_partitions(keep_months=24):
    """删除早于 keep_months 个月的 minute_bars 月分区，返回被删的分区名列表。

    只删整月分区（DROP TABLE 分区，秒级、不产生 dead tuple），不删行。
    默认留 24 个月：按每日候选池 60 只算，一年约 350 万行 / 300MB，两年仍在 1GB 内。
    """
    now = time.localtime()
    cutoff = (now.tm_year * 12 + (now.tm_mon - 1)) - int(keep_months) + 1
    dropped = []
    with connect() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT c.relname FROM pg_inherits i "
                "JOIN pg_class c ON c.oid = i.inhrelid "
                "JOIN pg_class p ON p.oid = i.inhparent "
                "WHERE p.relname = 'minute_bars'")
            names = [r['relname'] for r in cur.fetchall()]
            for n in names:
                suf = n.rsplit('_', 1)[-1]
                if len(suf) != 6 or not suf.isdigit():
                    continue
                ym = int(suf[:4]) * 12 + (int(suf[4:]) - 1)
                if ym < cutoff:
                    cur.execute('DROP TABLE IF EXISTS %s' % n)
                    dropped.append(n)
        conn.commit()
    return dropped


# ---------------- 汇总 ----------------
def stats():
    with connect() as conn:
        with conn.cursor() as cur:
            out = {}
            for t in ('holdings', 'minute_bars', 'auto_track', 'trades'):
                cur.execute(f'SELECT count(*) AS n FROM {t}')
                out[t] = cur.fetchone()['n']
            cur.execute("SELECT pg_size_pretty(pg_database_size(current_database())) AS size")
            out['db_size'] = cur.fetchone()['size']
    return out


if __name__ == '__main__':
    import sys
    ensure_schema()
    if '--prune' in sys.argv:
        i = sys.argv.index('--prune')
        keep = int(sys.argv[i + 1]) if len(sys.argv) > i + 1 else 24
        print(json.dumps({'dropped': prune_minute_partitions(keep)}, ensure_ascii=False))
    print(json.dumps(stats(), ensure_ascii=False))
