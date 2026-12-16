#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""路线 B：腾讯日 K 扫描，重建老日期的日线级历史池。

只采用日 K 实际 OHLC/前收，不做盘中推测：
  - 可严格重建：涨停/跌停代码与家数、连板链、最高板、首板/中位板、
    地天板（低/开实际触跌停后收涨停，K 可确证）、领涨/名单（按连板高者）。
  - 日 K 无法确证、保持 None（未知）：大面（炸板票收 ≤−7%，需是否触过板）、
    天地板（涨停→跌停，需先触涨停）、一字（盘中是否开过板）、封单资金、
    开板次数、首封时间。这些属盘中/池内事实，不反推、不套用。

口径与 `tdx_bridge.fetch_sentiment` 对齐；已有实际池快照的记录不覆盖。

用法：
  python server/rebuild_history_pool.py --dry-run --limit 200
  python server/rebuild_history_pool.py --date 20261110
  python server/rebuild_history_pool.py --workers 8
  python server/rebuild_history_pool.py --from-cache --end 20261215   # 离线宇宙（推荐）

护栏（v2.3.67）：新浪全 A 列表分页会被限流，2026-12-16 实测只拿到 957 只（缓存 5222 只）。
宇宙残缺时**直接中止、不写历史**；请用 --from-cache 取 data/_bt_cache/kline_raw 的缓存文件当宇宙。
"""
import argparse
import json
import os
import random
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'server'))
import tdx_bridge as B  # noqa: E402

KLINE_CACHE_DIR = os.path.join(ROOT, 'data', '_bt_cache', 'kline')
# 深度历史用「不复权」日 K 单独一份缓存：涨跌停价是按交易所「昨收×比例」算的，
# 不复权收盘才是那个基准价；前复权序列在分红除权点会整体平移，容易把涨停价算歪。
RAW_CACHE_DIR = os.path.join(ROOT, 'data', '_bt_cache', 'kline_raw')
SENTI_HIST = B.SENTI_HIST
# v2.3.68：原 20261127/20261130 两条隔离记录已放开，统一走日 K 判据重建；
# 日 K 无法证明的多出记录，由下游「不动」护栏保留原值，不强行覆盖。


def fetch_universe():
    """新浪 hs_a 全部分页拉全 A 列表（6/0/3 开头，剔除北交所 8/4）。"""
    out = {}
    page = 1
    while page <= 80:
        url = ('https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/'
               'Market_Center.getHQNodeData?page=%d&num=100&sort=changepercent&asc=0'
               '&node=hs_a&symbol=&_s_r_a=page' % page)
        req = urllib.request.Request(url, headers={
            'User-Agent': 'Mozilla/5.0', 'Referer': 'https://finance.sina.com.cn/'})
        try:
            arr = json.loads(urllib.request.urlopen(req, timeout=12).read().decode('utf-8', 'ignore'))
        except Exception:
            break
        if not arr:
            break
        for x in arr:
            code = str(x.get('code') or '').zfill(6)
            if not code or code[0] in ('8', '4'):
                continue
            out[code] = {'code': code, 'name': x.get('name') or ''}
        if len(arr) < 100:
            break
        page += 1
    return list(out.values())


def _sina_symbol(code):
    if code.startswith('6'):
        return 'sh' + code
    if code.startswith(('0', '2', '3')):
        return 'sz' + code
    return None


def fetch_sina_kline(code, n=260):
    """新浪「不复权」日 K（沪 sh / 深 sz，260 根≈一年）。

    为什么不用腾讯前复权：涨跌停价是交易所按「昨收 × 涨跌幅比例」定的，
    不复权收盘才等于那个昨收。前复权序列在分红除权点整体平移，会在除权前后
    把涨停价算歪；腾讯接口在批量抓取后还会整段限流（实测抓完 5000 只后全部返回空）。
    """
    sym = _sina_symbol(code)
    if not sym:
        return []
    url = ('http://money.finance.sina.com.cn/quotes_service/api/json_v2.php/'
           'CN_MarketData.getKLineData?symbol=%s&scale=240&ma=no&datalen=%d' % (sym, n))
    req = urllib.request.Request(url, headers={
        'User-Agent': 'Mozilla/5.0', 'Referer': 'https://finance.sina.com.cn/'})
    rows = json.loads(urllib.request.urlopen(req, timeout=15).read().decode('utf-8', 'ignore'))
    out = []
    for r in rows or []:
        try:
            d = str(r.get('day') or '').replace('-', '')
            if not d or len(d) != 8:
                continue
            out.append({'date': d, 'open': float(r['open']), 'close': float(r['close']),
                        'high': float(r['high']), 'low': float(r['low']),
                        'volume': float(r.get('volume') or 0)})
        except Exception:
            continue
    return out


def _cached_kline(code, want=260):
    """缓存优先（不复权），深度不够就补抓；新浪失败退回腾讯前复权。

    只在「拿到的序列更长」时回写缓存，避免一次限流把好缓存覆盖成 3 根。
    """
    os.makedirs(RAW_CACHE_DIR, exist_ok=True)
    cp = os.path.join(RAW_CACHE_DIR, code + '.json')
    rows = []
    if os.path.exists(cp):
        try:
            with open(cp, encoding='utf-8') as f:
                rows = json.load(f) or []
        except Exception:
            rows = []
    if len(rows) >= want - 5:
        return rows
    for attempt in range(3):
        try:
            got = fetch_sina_kline(code, want)
        except Exception:
            got = []
        if got:
            if len(got) >= len(rows):
                rows = got
                try:
                    with open(cp, 'w', encoding='utf-8') as f:
                        json.dump(rows, f, ensure_ascii=False)
                except Exception:
                    pass
            break
        time.sleep(1.0 * (attempt + 1))
    if not rows:
        # 兜底：腾讯前复权（同一只票内部自洽，只影响除权点附近的涨停价取整）
        for attempt in range(2):
            got = B.fetch_kline(code, None, want) or []
            if got:
                rows = got
                break
            time.sleep(1.0 * (attempt + 1))
    return rows


def classify(code, rows):
    """逐行判定涨跌停/天地地天/大面/连板链。返回 {date: feat}。"""
    feat = {}
    prev_close = None
    prev_lbc = 0
    pct_cap = B._limit_pct_of(code) / 100.0
    # A 杀老标追踪状态：高位（≥4 板）见顶 → 回撤触发 → 止跌出池
    hi_lbc = 0
    peak_close = 0.0
    in_akill = False
    # 创业板/科创板新股上市前 5 个交易日不设涨跌幅限制：这段不能按 20% 判涨停，
    # 否则会把「无限制的大涨」误记成涨停（臆造）。只在缓存序列是「上市以来的完整历史」
    # （未被 260 根截断）时才敢认「前 5 根＝上市前 5 日」；被截断的序列无法判断，
    # 不做处理（宁可少数新票误判，也不误删老票的真实涨停）。
    full_hist = len(rows) < 255
    no_limit_prefix = str(code).startswith(('300', '301', '688'))
    for idx, r in enumerate(rows):
        d = str(r.get('date', '')).replace('-', '')
        close = r.get('close'); low = r.get('low'); op = r.get('open')
        high = r.get('high')
        if not d or close is None or prev_close is None:
            prev_close = close
            continue
        if full_hist and no_limit_prefix and idx < 5:
            # 无涨跌幅限制窗口：不判涨停/跌停/炸板，但把当日涨幅留档（pct），
            # 供「池里混进非涨停票」的核对判据使用（v2.3.67）。
            feat[d] = {
                'isZT': False, 'isDT': False, 'earthSky': False, 'skyGround': False,
                'oneWord': False, 'broken': False, 'bigLoss': False, 'lbc': 0,
                'pct': round((close / prev_close - 1) * 100, 2),
                'close': close, 'open': op, 'lbcBefore': prev_lbc,
                'akStop': False, 'akPool': False, 'noLimitWindow': True,
            }
            prev_close = close
            prev_lbc = 0
            continue
        # 涨跌停价按交易所报价规则取整（分），再留 0.5 分容差，避免把 +9.5%~9.9% 的
        # 未封板票误算成涨停；也不按收盘跌幅反推。
        limit_up = round(prev_close * (1 + pct_cap), 2)
        limit_down = round(prev_close * (1 - pct_cap), 2)
        pct = close / prev_close - 1
        is_zt = close >= limit_up - 0.005
        is_dt = close <= limit_down + 0.005
        touched_down = (low is not None and low <= limit_down + 0.005) or \
                       (op is not None and op <= limit_down + 0.005)
        # 盘中是否摸过涨停（炸板判定的前提，日 K 的最高价直接给）
        touched_up = high is not None and high >= limit_up - 0.005
        earth = touched_down and close >= limit_up - 0.005          # 地天板：触跌停→收涨停
        sky = touched_up and is_dt                                   # 天地板：摸涨停→收跌停
        # 一字板：开=高=低=收=涨停价，全天没有离开过涨停价（K 线可确证的「封死一天」）
        one_word = bool(
            is_zt and op is not None and low is not None and high is not None
            and op >= limit_up - 0.005 and low >= limit_up - 0.005
            and high <= limit_up + 0.005)
        # 炸板：摸过涨停但收盘没封住
        broken = touched_up and not is_zt
        lbc = (prev_lbc + 1) if is_zt else 0

        # A 杀老标（龙行刺《2期第1课》修复信号②的原料，纯日 K 事实）：
        #   高位老标＝见到 ≥4 板；从该高点收盘回撤 ≥15% 进入 A 杀通道；
        #   通道内「当日收盘不低于前收」记一次止跌（修复），否则继续留在通道里下跌。
        if lbc >= 4:
            hi_lbc = lbc
            peak_close = close
            in_akill = False
        elif hi_lbc >= 4 and not in_akill and peak_close > 0 and close <= peak_close * 0.85:
            in_akill = True
        ak_stop = False
        ak_pool = False
        if in_akill:
            if close >= prev_close:
                ak_stop = True
                in_akill = False
                hi_lbc = 0
            else:
                ak_pool = True

        feat[d] = {
            'isZT': is_zt, 'isDT': is_dt, 'earthSky': earth, 'skyGround': sky,
            'oneWord': one_word, 'broken': broken,
            # 大面＝炸板票收盘跌幅 ≤−7%（教材口径：炸板 + 大阴），K 线可确证
            'bigLoss': broken and pct <= -0.07, 'lbc': lbc, 'pct': round(pct * 100, 2),
            'close': close, 'open': op,
            # 跌停身位＝跌停前一日的连板高度（与涨停的 lbc 同一口径，可做「同身位」比对）
            'lbcBefore': prev_lbc, 'akStop': ak_stop, 'akPool': ak_pool,
        }
        prev_close = close
        prev_lbc = lbc
    return feat


def aggregate(per_code, target_dates):
    """把逐票判定汇总成单日情绪记录字段。"""
    agg = {}
    for d in target_dates:
        agg[d] = {'ztCodes': [], 'dtCodes': [], 'bigLoss': 0, 'skyGround': 0,
                  'earthSky': 0, 'oneWord': 0, 'broken': 0, 'limitDown': 0,
                  '_lbc': [], 'leaders': {}, '_dtb': [],
                  '_lbcmap': {},
                  'aKillStop': 0, 'aKillPool': 0, 'aKillCodes': []}
    for code, feat in per_code.items():
        for d, f in feat.items():
            if d not in agg:
                continue
            a = agg[d]
            if f['isZT']:
                a['ztCodes'].append(code)
                a['_lbc'].append(f['lbc'])
                a['leaders'][code] = f['lbc']
                a['_lbcmap'][code] = f['lbc']
            if f['isDT']:
                a['dtCodes'].append(code)
                a['_dtb'].append(f.get('lbcBefore') or 0)
            if f.get('oneWord'):
                a['oneWord'] += 1
            if f.get('broken'):
                a['broken'] += 1
            if f['isDT']:
                a['limitDown'] += 1
            if f['bigLoss']:
                a['bigLoss'] += 1
            if f['skyGround']:
                a['skyGround'] += 1
            if f['earthSky']:
                a['earthSky'] += 1
            if f.get('akStop'):
                a['aKillStop'] += 1
            if f.get('akPool'):
                a['aKillPool'] += 1
                a['aKillCodes'].append(code)
    out = {}
    for d, a in agg.items():
        lbcs = a.pop('_lbc')
        dtbs = a.pop('_dtb')
        lbcm = a.pop('_lbcmap', {})
        order = sorted(lbcm.items(), key=lambda kv: (-kv[1], kv[0]))
        leaders = [{'code': c, 'lbc': l} for c, l in
                  sorted(a['leaders'].items(), key=lambda kv: (-kv[1], kv[0]))[:8]]
        a.pop('leaders')
        a['limitUp'] = len(a['ztCodes'])
        # 炸板率＝炸板家数 /（涨停+炸板），与现网 em 池同一算法
        a['brokenRate'] = (round(a['broken'] / (a['limitUp'] + a['broken']) * 100, 2)
                           if (a['limitUp'] + a['broken']) else None)
        a['multiBoards'] = len([x for x in lbcs if x >= 2])
        a['maxBoards'] = max(lbcs) if lbcs else 0
        a['highBoard'] = len([x for x in lbcs if x >= 3])
        a['firstBoard'] = len([x for x in lbcs if x == 1])
        a['leaders'] = leaders
        a['leader'] = leaders[0] if leaders else None
        a['_order'] = order
        # 涨停身位分布 / 跌停身位分布（庄主《超短择时》「同身位极端地板+极端涨停」原料）
        zt_dist = {}
        for x in lbcs:
            zt_dist[str(x)] = zt_dist.get(str(x), 0) + 1
        dt_dist = {}
        for x in dtbs:
            dt_dist[str(x)] = dt_dist.get(str(x), 0) + 1
        a['boardDist'] = zt_dist
        a['dtBoardDist'] = dt_dist
        a['dtMaxBoard'] = max([x for x in dtbs if x >= 2], default=0)
        out[d] = a
    return out


def ten_day_rank(per_code, cal, topn=10):
    """逐日「十日涨幅榜」前 N（收盘 / 10 个交易日前收盘 − 1，纯日 K 事实）。

    《周期女王》《庄主》都用「十日涨幅榜前 10」认定领涨，历史榜单已不可回溯，
    但用前复权日 K 可以直接复算出当日榜单，不依赖任何快照。
    """
    idx = {d: i for i, d in enumerate(cal)}
    bucket = {}
    for code, feat in per_code.items():
        for d, f in feat.items():
            i = idx.get(d)
            if i is None or i < 10:
                continue
            base = feat.get(cal[i - 10])
            if not base or not base.get('close'):
                continue
            bucket.setdefault(d, []).append((f['close'] / base['close'] - 1, code))
    out = {}
    for d, arr in bucket.items():
        arr.sort(key=lambda x: (-x[0], x[1]))
        out[d] = [{'code': c, 'gain': round(g * 100, 2)} for g, c in arr[:topn]]
    return out


def next_day_stats(per_code, cal, agg):
    """T+1 承接：昨日涨停票今日「开盘/昨收−1」均值（%）与晋级率（%）。

    与线上 `_backfill_premium()` 完全同口径（开盘均溢价 + 仍涨停占比），
    区别只是这里用日 K 复算，因此历史每一天都能补上，不再只有当天能回填。
    缺次日行情（停牌/最后一天）的票不计入溢价均值，但计入晋级率分母。
    """
    idx = {d: i for i, d in enumerate(cal)}
    out = {}
    for d, a in agg.items():
        i = idx.get(d)
        zt = a.get('ztCodes') or []
        if i is None or not zt or i + 1 >= len(cal):
            continue
        nd = cal[i + 1]
        prem, promoted = [], 0
        for code in zt:
            feat = per_code.get(code) or {}
            f, nf = feat.get(d), feat.get(nd)
            if not nf:
                continue
            if f and f.get('close') and nf.get('open'):
                prem.append((nf['open'] / f['close'] - 1) * 100)
            if nf.get('isZT'):
                promoted += 1
        if prem:
            out[d] = {'nextPremium': round(sum(prem) / len(prem), 2),
                      'nextPromote': round(promoted / len(zt) * 100, 1)}
    return out


_SECTOR_MAP = None


def _sector_of(code):
    """东财行业二级名（与涨停池 sector 同口径）；没有 data/sector-map.json 就返回 None，不臆造。"""
    global _SECTOR_MAP
    if _SECTOR_MAP is None:
        p = os.path.join(ROOT, 'data', 'sector-map.json')
        try:
            with open(p, encoding='utf-8') as f:
                _SECTOR_MAP = (json.load(f) or {}).get('stocks') or {}
        except Exception:
            _SECTOR_MAP = {}
    return (_SECTOR_MAP.get(str(code)) or {}).get('l2')


def _merge_one(new, old):
    """K 重建的领涨/名单条目覆盖同代码的旧条目：K 的 lbc/byTenDay 为准，
    旧条目里池内才有的字段（name/firstTime/sealFund/sector…）尽量保留，不凭空丢。"""
    if not isinstance(new, dict) or not new.get('code'):
        return new
    if isinstance(old, dict) and str(old.get('code')) == str(new.get('code')):
        m = dict(old)
        m.update(new)
        new = m
    if not new.get('sector'):
        s = _sector_of(new.get('code'))
        if s:
            new = dict(new)
            new['sector'] = s
    return new


def _merge_list(new_items, old_items):
    old_by = {str(x.get('code')): x for x in (old_items or [])
              if isinstance(x, dict) and x.get('code')}
    out = []
    for x in (new_items or []):
        if isinstance(x, dict) and x.get('code'):
            x = _merge_one(x, old_by.get(str(x.get('code'))))
        out.append(x)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--date', help='只重建某一天 YYYYMMDD')
    ap.add_argument('--start', help='目标日期起 YYYYMMDD')
    ap.add_argument('--end', help='目标日期止 YYYYMMDD')
    ap.add_argument('--limit', type=int, default=0, help='宇宙票数上限（干跑校验用）')
    ap.add_argument('--workers', type=int, default=8)
    ap.add_argument('--from-cache', action='store_true',
                    help='宇宙直接取 data/_bt_cache/kline_raw 的缓存文件（离线、确定性强）')
    ap.add_argument('--kline-days', type=int, default=260, help='每票取多少根日 K（决定能回溯多久）')
    ap.add_argument('--dry-run', action='store_true', help='只计算打印，不写历史文件')
    ap.add_argument('--json-out', help='把对照结果写为指定 JSON（供远程取回）')
    args = ap.parse_args()

    with open(SENTI_HIST, encoding='utf-8') as f:
        data = json.load(f) or {}
    hist = data.get('history') or []

    def want(d):
        if args.date and d != args.date:
            return False
        if args.start and d < args.start:
            return False
        if args.end and d > args.end:
            return False
        return True

    existing = {h['date'] for h in hist if h.get('date')}
    lo = min(existing) if existing else '20260101'
    hi = max(existing) if existing else '20991231'
    if args.start:
        lo = args.start
    if args.end:
        hi = args.end

    n_cache = 0
    if os.path.isdir(RAW_CACHE_DIR):
        n_cache = len([f for f in os.listdir(RAW_CACHE_DIR) if f.endswith('.json')])
    if args.from_cache:
        # 宇宙直接取本地日 K 缓存：离线、确定性强。2026-12-16 实测新浪分页被限流只拿到
        # 957 只（缓存 5222 只），拿残缺宇宙去「修复」会把全市场家数写坏，所以默认拒绝。
        universe = [{'code': f[:-5], 'name': ''}
                    for f in sorted(os.listdir(RAW_CACHE_DIR)) if f.endswith('.json')]
        print('宇宙（缓存目录）%d 只，线程 %d' % (len(universe), args.workers))
        if len(universe) < 3000:
            print('缓存只有 %d 只（<3000）→ 中止，不写历史（残缺宇宙会把家数写坏）' % len(universe))
            return
    else:
        universe = fetch_universe()
        print('宇宙 %d 只，线程 %d' % (len(universe), args.workers))
        if n_cache and len(universe) < 0.8 * n_cache:
            print('宇宙抓取不完整（%d 只 < 缓存 %d 只的 80%%）→ 中止，不写历史；'
                  '请改用 --from-cache' % (len(universe), n_cache))
            return
    if args.limit:
        universe = universe[:args.limit]
    per_code = {}
    t0 = time.time()
    done = 0
    with ThreadPoolExecutor(max_workers=args.workers) as ex:
        futs = {ex.submit(lambda c: (c, classify(c, _cached_kline(c, args.kline_days))), u['code']): u['code']
                for u in universe}
        for fu in as_completed(futs):
            code, feat = fu.result()
            if feat:
                per_code[code] = feat
            done += 1
            if done % 500 == 0:
                print('  已扫 %d/%d，用时 %.1f 分' % (done, len(universe), (time.time() - t0) / 60))

    # 交易日日历取全部个股日 K 出现过的日期并集（服务器侧指数日 K 不可达，不用指数）。
    # 仍是各票实际行情日，不臆造。
    cal = sorted({d for feat in per_code.values() for d in feat})
    targets = [d for d in cal if lo <= d <= hi and want(d)]
    for d in targets:
        if d not in existing:
            hist.append({'date': d})
    existing = {h['date'] for h in hist if h.get('date')}

    # 已有实际池快照的日期不重建（ztCodes 非空视为已有）；仅用于口径对照校验
    rebuild = [d for d in targets if not next((h for h in hist if h.get('date') == d), {}).get('ztCodes')]
    print('目标 %d 天，待重建（缺池）%d 天：%s' % (len(targets), len(rebuild), ', '.join(rebuild)))

    agg = aggregate(per_code, targets)
    ten = ten_day_rank(per_code, cal)
    nx = next_day_stats(per_code, cal, agg)
    # 领涨认定（与线上 build_cycle 同法，v2.3.58 修正）：
    #   领涨 = 当日涨停池里的「空间板」＝连板最高者；同高度优先在十日涨幅榜前 10 的、
    #   再按十日涨幅降序（线上用首封时间最早，历史不可回溯，用涨幅作代理并记 byTenDay）。
    #   ⚠️ 最高身位只有 1 板（全市场都是首板）时，当日「无领涨」= None：
    #      教材里的领涨是本轮涨得最多的那只龙头，首板不可能担这个角色；
    #      旧版强行从十日榜里挑一只首板当领涨，导致 77/241 天认错龙头、
    #      次日必然「领涨断板」，把女王误判进切割期。
    for d, a in agg.items():
        t = ten.get(d) or []
        a['tenDayTop10'] = t
        gain = {x['code']: x.get('gain') for x in t}
        order = a.pop('_order', [])
        a['_oneWordN'] = a.pop('_oneWord', 0)
        if not order:
            continue
        best = max(l for _, l in order)
        if best < 2:
            a['leader'] = None
            continue
        cands = [c for c, l in order if l == best]
        cands.sort(key=lambda c: (0 if c in gain else 1, -(gain.get(c) or 0), c))
        pick = cands[0]
        a['leader'] = {'code': pick, 'lbc': best, 'byTenDay': pick in gain}

    # 昨日领涨今日涨跌幅：教材「领涨直接 A 杀」的**直接证据**（不是代理）。
    # 断板但只跌 1% 叫分歧，断板杀到 −9% 才叫 A 杀；没有这个数就只能靠猜。
    for i in range(1, len(cal)):
        d0, d1 = cal[i - 1], cal[i]
        a1 = agg.get(d1)
        if not a1:
            continue
        pcode = ((agg.get(d0) or {}).get('leader') or {}).get('code')
        if not pcode:
            continue
        f = (per_code.get(pcode) or {}).get(d1)
        if f and f.get('pct') is not None:
            a1['leaderPct'] = round(f['pct'], 2)
            a1['leaderCodePrev'] = pcode

    # 对照：K 重建值 vs 现网已有实际池家数（校验涨跌停容差是否跑偏）
    by_date = {h['date']: h for h in hist}
    rows = []
    for d in targets:
        a = agg.get(d) or {}
        old = by_date.get(d) or {}
        tag = '缺池' if d in rebuild else '已有'
        print('[%s] %s K涨停=%s 连板=%s 最高=%s 一字=%s 大面=%s 天地=%s 地天=%s 领涨=%s | 现网涨停=%s 连板=%s'
              % (tag, d, a.get('limitUp'), a.get('multiBoards'), a.get('maxBoards'),
                 a.get('_oneWordN'), a.get('bigLoss'), a.get('skyGround'), a.get('earthSky'),
                 (a.get('leader') or {}).get('code'),
                 old.get('limitUp'), old.get('multiBoards')))
        rows.append({'date': d, 'tag': tag, 'k_zt': a.get('limitUp'),
                     'k_multi': a.get('multiBoards'), 'k_max': a.get('maxBoards'),
                     'k_one': a.get('_oneWordN'), 'k_big': a.get('bigLoss'),
                     'k_sky': a.get('skyGround'), 'k_earth': a.get('earthSky'),
                     'k_leader': (a.get('leader') or {}).get('code'),
                     'k_ten': [x['code'] for x in (a.get('tenDayTop10') or [])],
                     'old_zt': old.get('limitUp'),
                     'old_multi': old.get('multiBoards'),
                     'old_one': old.get('oneWord'), 'old_big': old.get('bigLoss'),
                     'old_sky': old.get('skyGround'),
                     'k_akstop': a.get('aKillStop'), 'k_akpool': a.get('aKillPool'),
                     'k_dtmax': a.get('dtMaxBoard'),
                     'zt_codes': a.get('ztCodes') if tag == '已有' else None})

    if args.json_out:
        with open(args.json_out, 'w', encoding='utf-8') as f:
            json.dump({'rows': rows}, f, ensure_ascii=False, indent=1)
        print('对照结果已写 %s' % args.json_out)

    # 预览：按修复判据会有哪些天被日 K 覆盖（dry-run 也打印，先看再写）
    preview = {}
    for h in hist:
        a = agg.get(h.get('date'))
        bd = (a or {}).get('boardDist') or {}
        if not bd:
            continue
        dmax = max((int(k) for k in bd), default=0)
        dsum = sum(int(v) for v in bd.values())
        why = ('boardMax' if dmax > (h.get('maxBoards') or 0)
               else ('limitUpCount' if dsum > (h.get('limitUp') or 0) else None))
        if not why:
            only_old = set(str(c) for c in (h.get('ztCodes') or [])) - \
                       set(str(c) for c in (a.get('ztCodes') or []))
            fake = 0
            for c in only_old:
                f = (per_code.get(c) or {}).get(h.get('date')) or {}
                if f.get('pct') is not None and f['pct'] > B._limit_pct_of(c) + 0.5:
                    fake += 1
            if only_old and fake == len(only_old):
                why = 'notLimitUp'
        if why:
            preview.setdefault(why, []).append(
                '%s(lu %s→%s,mb %s→%s)' % (h.get('date'), h.get('limitUp'), dsum,
                                            h.get('maxBoards'), dmax))
    for k, v in preview.items():
        print('预览修复 %s：%d 天 → %s' % (k, len(v), ', '.join(v[:15]) + (' …' if len(v) > 15 else '')))

    if args.dry_run:
        print('\n[dry-run] 未写入 %s' % SENTI_HIST)
        return

    # 回填：只补缺字段，不覆盖已有实际池；不可恢复字段保持 None
    fixed = {}
    for h in hist:
        d = h.get('date')
        if d not in agg:
            continue
        a = agg[d]
        # 以下四项是逐票日 K 直接算出的「当日事实」，与实际池快照互不冲突，全部写入：
        #   涨停/跌停身位分布（庄主「同身位」比对）、A 杀老标止跌/在途计数（龙行刺修复信号②）
        h['boardDist'] = a['boardDist']
        h['dtBoardDist'] = a['dtBoardDist']
        h['dtMaxBoard'] = a['dtMaxBoard']
        h['aKillStop'] = a['aKillStop']
        h['aKillPool'] = a['aKillPool']
        h['aKillCodes'] = a['aKillCodes']
        h['tenDayTop10'] = a.get('tenDayTop10') or []
        # 昨日领涨今日涨跌幅（A 杀的直接证据，日 K 可证）
        if a.get('leaderPct') is not None:
            h['leaderPct'] = a['leaderPct']
            h['leaderCodePrev'] = a.get('leaderCodePrev')
        # 一字/大面/天地板 也是日 K 可证的客观事实（一字＝开高低收全在涨停价，
        # 大面＝摸过涨停但收盘 ≤−7%，天地＝摸涨停收跌停）：已有实际池的日期保留池内口径，
        # 只补 None；缺池日期由下面的重建分支写入。
        for k, v in (('oneWord', a.get('_oneWordN')), ('bigLoss', a.get('bigLoss')),
                     ('skyGround', a.get('skyGround')), ('broken', a.get('broken')),
                     ('limitDown', a.get('limitDown')), ('brokenRate', a.get('brokenRate'))):
            if h.get(k) is None:
                h[k] = v
        # T+1 承接（庄主冰点/退潮要用）：开盘均溢价 + 晋级率，日 K 复算，历史可补
        _nx = nx.get(d) or {}
        if h.get('nextPremium') is None and _nx.get('nextPremium') is not None:
            h['nextPremium'] = _nx['nextPremium']
        if h.get('nextPromote') is None and _nx.get('nextPromote') is not None:
            h['nextPromote'] = _nx['nextPromote']
        # 残缺池修复（v2.3.66 / v2.3.67，2026-12-16）：东财涨停池快照会漏票——12-15 漏了 5 板华新精科
        # （603370，12-15 收 36.58 +10.02%，12-09~12-15 五连板），记录里 maxBoards 只到 3；
        # 12-11 漏了 5 板西安饮食（000721）；更早还有 74 天同样残缺（多数只抓到 1~2 只票）。
        # 判据（v2.3.67 扩）：① 日 K 身位分布最高板 > 记录 maxBoards（池里缺了更高身位）；
        #   ② 日 K 身位分布合计 > 记录 limitUp（池里缺了涨停票，典型是上次重建时日 K 没取全，
        #      留下 limitUp=1~3 而 boardDist 和 60~130 的坏记录）；
        #   ③ 记录里多出来的票，日 K 可证「当日涨幅超过涨跌停幅度」→ 一定不是涨停
        #      （创业板/科创板新股上市前 5 日不设涨跌幅限制，东财涨停池仍会收录），
        #      且多出来的票全部属于这一类时才动（只要有一只无法证明就不动）。
        #   反向（K 合计 < 记录 limitUp 且无法证明）不动：K 宇宙不含北交所，
        #   除权除息日的涨停价基准用不复权昨收算不出来，这两种情况池口径更准。
        # 命中时 家数/连板/最高板/名单 一律以日 K 重建为准（与 boardDist 自洽），其余字段不动。
        _bd = a.get('boardDist') or {}
        _dmax = max((int(k) for k in _bd), default=0)
        _dsum = sum(int(v) for v in _bd.values())
        _why = None
        if _bd and _dmax > (h.get('maxBoards') or 0):
            _why = 'boardMax'
        elif _bd and _dsum > (h.get('limitUp') or 0):
            _why = 'limitUpCount'
        else:
            _only_old = set(str(c) for c in (h.get('ztCodes') or [])) - \
                        set(str(c) for c in (a.get('ztCodes') or []))
            if _only_old:
                _fake = []
                for c in _only_old:
                    f = (per_code.get(c) or {}).get(d)
                    if f and f.get('pct') is not None and f['pct'] > B._limit_pct_of(c) + 0.5:
                        _fake.append(c)
                if len(_fake) == len(_only_old):
                    _why = 'notLimitUp'
        if _why:
            for k in ('ztCodes', 'limitUp', 'multiBoards', 'maxBoards', 'highBoard', 'firstBoard'):
                h[k] = a[k]
            h['leaders'] = _merge_list(a['leaders'], h.get('leaders'))
            h['leader'] = _merge_one(a['leader'], h.get('leader'))
            # 这些字段同样只由日 K 决定，旧值是「残缺池」算出来的，必须一起刷新，
            # 否则会出现「家数是新的、炸板/一字还是旧的」这种自相矛盾的记录。
            h['dtCodes'] = a['dtCodes']
            h['earthSky'] = a['earthSky']
            h['oneWord'] = a.get('_oneWordN')
            h['bigLoss'] = a['bigLoss']
            h['skyGround'] = a['skyGround']
            h['broken'] = a['broken']
            h['limitDown'] = a['limitDown']
            h['brokenRate'] = a['brokenRate']
            if _nx.get('nextPremium') is not None:
                h['nextPremium'] = _nx['nextPremium']
            if _nx.get('nextPromote') is not None:
                h['nextPromote'] = _nx['nextPromote']
            h['source'] = 'kline-rebuild'
            h['klineFix'] = _why
            fixed[_why] = fixed.get(_why, 0) + 1
            continue
        if h.get('ztCodes'):
            # 已有实际池：池代码/家数/连板不动；仅补缺失的领涨名单（供存活/重合推导）
            if not h.get('leaders'):
                h['leaders'] = _merge_list(a['leaders'], None)
            if not h.get('leader'):
                h['leader'] = _merge_one(a['leader'], None)
            # 但「日 K 重建」出来的记录，领涨本身就是日 K 推导的，口径改进必须跟着覆盖，
            # 否则旧口径认错的龙头会一直粘在历史里（v2.3.58 首跑就踩了这个坑：
            # 判定待重建 0 天 → 全部走这条分支 → 领涨一个都没改）。
            if h.get('source') == 'kline-rebuild' and a.get('leaders'):
                h['leaders'] = _merge_list(a['leaders'], h.get('leaders'))
                h['leader'] = _merge_one(a['leader'], h.get('leader'))
            continue
        h['ztCodes'] = a['ztCodes']
        h['dtCodes'] = a['dtCodes']
        h['earthSky'] = a['earthSky']
        h['oneWord'] = a.get('_oneWordN')
        h['bigLoss'] = a['bigLoss']
        h['skyGround'] = a['skyGround']
        h['broken'] = a['broken']
        h['limitDown'] = a['limitDown']
        h['brokenRate'] = a['brokenRate']
        h['leaders'] = _merge_list(a['leaders'], h.get('leaders'))
        h['leader'] = _merge_one(a['leader'], h.get('leader'))
        # 走到这里说明该日没有实际池快照，家数一律以日 K 复算为准（含修正上次
        # 「日 K 没取全导致家数写成 0」的坏记录，不要因为已有 0 就不覆盖）。
        for k in ('limitUp', 'multiBoards', 'maxBoards', 'highBoard', 'firstBoard'):
            h[k] = a[k]
        h['source'] = 'kline-rebuild'

    # 按日期排序后重算领涨存活/重合（相邻记录推导），缺池的留 null
    hist.sort(key=lambda x: x.get('date') or '')
    B._derive_leader_links(hist)

    data['history'] = hist
    tmp = SENTI_HIST + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    os.replace(tmp, SENTI_HIST)
    print('\n完成：重建 %d 天，写入 %s，用时 %.1f 分' % (len(rebuild), SENTI_HIST, (time.time() - t0) / 60))
    print('残缺池修复：%s（boardMax=缺更高身位；limitUpCount=缺涨停家数；'
          'notLimitUp=池里混进涨幅超幅度的非涨停票）'
          % ('无' if not fixed else '，'.join('%s %d 天' % (k, v) for k, v in fixed.items())))


if __name__ == '__main__':
    main()
