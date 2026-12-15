#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""历史情绪记录回填：补 skyGround / earthSky / bigLoss / oneWord / ztCodes / dtCodes。

口径与 `tdx_bridge.fetch_sentiment` 一致：
  - 天地板（涨停→跌停）：炸板池当日最低价触跌停；取不到日K时退回收盘 ≤ −9.5% 代理（proxy）。
  - 地天板（跌停→涨停）：涨停池当日开盘/最低触跌停、收盘封涨停。
  - 日K用腾讯前复权 `fetch_kline`；limitUp/limitDown 由前收 ×(1±档位) 推算。

幂等：默认只补空字段，已有非空值不覆盖；`--force` 才按新口径重算覆盖。
用法：
  python server/backfill_sentiment.py            # 全量历史
  python server/backfill_sentiment.py 20261203  # 只补某一天
  python server/backfill_sentiment.py --force
"""
import os
import sys
import json
import argparse
from concurrent.futures import ThreadPoolExecutor

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import tdx_bridge as B  # noqa: E402


def kline_for(code, date, cache):
    if code in cache:
        return cache[code]
    row = None
    try:
        rows = B.fetch_kline(code, None, 40) or []
        prev = None
        for r in rows:
            if str(r.get('date', '')).replace('-', '') == str(date):
                row = r
                break
            prev = r
        if row:
            row = dict(row)
            row['prevClose'] = (prev or {}).get('close')
    except Exception:
        row = None
    cache[code] = row
    return row


def index_amount(date, cache=None):
    """两市成交额（元）：上证指数 000001 + 深证成指 399001 当日成交额合计。

    取指数日 K（腾讯前复权），日 K 保留历史，不依赖涨停/跌停池快照；
    取不到返回 None（不臆造 0）。注意：腾讯日 K 的成交额为量×收盘价估算值，
    与盘中快照口径可能略有出入；历史成交额的精确来源待后续接东财 push2his。
    """
    cache = cache or {}
    total = 0.0
    got = False
    for code, setcode in (('000001', '1'), ('399001', '0')):
        key = 'idx_' + code
        if key not in cache:
            try:
                cache[key] = B.fetch_kline(code, setcode, 40) or []
            except Exception:
                cache[key] = []
        amt = None
        for r in cache[key]:
            if str(r.get('date', '')).replace('-', '') == str(date):
                amt = r.get('amount')
                break
        if amt:
            total += float(amt)
            got = True
    return round(total, 2) if got and total > 0 else None


def _limit_prices(code, prev_close):
    pct = B._limit_pct_of(code)
    if not prev_close:
        return None, None
    lu = round(prev_close * (1 + pct / 100), 2)
    ld = round(prev_close * (1 - pct / 100), 2)
    return lu, ld


def counts_for(date, kcache):
    zt = B.fetch_zt_pool(date)
    zb = B.fetch_zb_pool(date)
    dt = B.fetch_dt_pool(date)
    zt_items = zt.get('items') or []
    zb_items = zb.get('items') or []
    dt_items = dt.get('items') or []
    # EM 历史池只保留近期快照；老日期三池全空时不臆造 0，原样留 null。
    pool_ok = bool(zt_items or zb_items or dt_items)

    codes = [x.get('code') for x in zt_items + zb_items if x.get('code')]
    with ThreadPoolExecutor(max_workers=8) as ex:
        list(ex.map(lambda c: kline_for(c, date, kcache), codes))

    one_word = [x for x in zt_items if str(x.get('firstTime') or '') == '09:25:00'
                and (x.get('breakCount') or 0) == 0] if zt_items else None
    big_loss = [x for x in zb_items if x.get('changePct') is not None and x['changePct'] <= -7] if zb_items else None

    sky_ground = []
    sky_unknown = False
    for x in zb_items:
        code = x.get('code')
        kr = kcache.get(code)
        ld = None
        if kr and kr.get('prevClose'):
            _, ld = _limit_prices(code, kr['prevClose'])
        if not ld or not kr.get('low'):
            sky_unknown = True
            continue
        if kr['low'] <= ld * 1.005:
            sky_ground.append(x)

    earth_sky = []
    earth_unknown = False
    for x in zt_items:
        code = x.get('code')
        kr = kcache.get(code)
        if not kr or not kr.get('prevClose'):
            earth_unknown = True
            continue
        lu, ld = _limit_prices(code, kr['prevClose'])
        if not lu or not ld:
            earth_unknown = True
            continue
        touched = (kr.get('low') and kr['low'] <= ld * 1.005) or (kr.get('open') and kr['open'] <= ld * 1.005)
        if touched and kr.get('close') and kr['close'] >= lu * 0.995:
            earth_sky.append(x)

    out = {'poolOk': pool_ok}
    out['marketAmount'] = index_amount(date)
    if zt_items:
        out['oneWord'] = len(one_word)
        out['earthSky'] = None if earth_unknown else len(earth_sky)
        out['ztCodes'] = [x.get('code') for x in zt_items if x.get('code')]
    if zb_items:
        out['bigLoss'] = len(big_loss)
        out['skyGround'] = None if sky_unknown else len(sky_ground)
    if dt_items:
        out['dtCodes'] = [x.get('code') for x in dt_items if x.get('code')]
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('date', nargs='?', help='只回填某一天（YYYYMMDD）')
    ap.add_argument('--force', action='store_true', help='覆盖已有非空字段')
    ap.add_argument('--leader-links', action='store_true',
                    help='仅按相邻记录推导并落盘领涨存活/重合，不跑日K回填')
    args = ap.parse_args()

    with open(B.SENTI_HIST, encoding='utf-8') as f:
        data = json.load(f) or {}
    hist = data.get('history') or []

    if args.leader_links:
        B._derive_leader_links(hist)
        data['history'] = hist
        tmp = B.SENTI_HIST + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(data, f, ensure_ascii=False, indent=1)
        os.replace(tmp, B.SENTI_HIST)
        filled = sum(1 for h in hist if h.get('leaderAlive') is not None)
        print('领涨存活/重合落盘完成：%d 条记录有存活判定' % filled)
        return

    kcache = {}
    patched = 0
    skipped = 0

    for h in hist:
        date = h.get('date')
        if not date:
            continue
        if args.date and str(date) != str(args.date):
            continue
        fields = counts_for(date, kcache)
        if not fields.pop('poolOk'):
            skipped += 1
            print('%s 历史池快照缺失，跳过（不臆造 0）' % date)
            continue
        upd = {}
        for k, v in fields.items():
            if v is None:
                continue
            if args.force or h.get(k) is None:
                upd[k] = v
        if upd:
            h.update(upd)
            patched += 1
            print('%s 回填 %s' % (date, ', '.join('%s=%s' % (k, v) for k, v in upd.items())))
        else:
            skipped += 1
            print('%s 已有数据，跳过' % date)

    data['history'] = hist
    tmp = B.SENTI_HIST + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    os.replace(tmp, B.SENTI_HIST)
    print('\n完成：回填 %d 天，跳过 %d 天' % (patched, skipped))


if __name__ == '__main__':
    main()
