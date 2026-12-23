#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""方案 B：近两周涨停/跌停/炸板池快照 + 封板字段 + 板块梯队回填。

背景：东财 `push2ex` 涨停/跌停/炸板池接口带 `date` 参数，传历史日期仍回吐
`封单额 sealFund / 开板次数 breakCount / 首封时间 firstTime / 末封时间 lastTime / 连板 lbc`，
实测只保留最近约 1–2 周；更早日期接口返回空（rc=0, pool=[]），不臆造、留空。

本脚本做三件事（口径对齐 `tdx_bridge.fetch_sentiment` 与 `_attach_sector_concept`）：
  1. 把当日涨停池快照落盘 `data/_bt_cache/pools/<YYYYMMDD>.json`（字段与既有 THS 快照同 schema），
     供复盘 / 回测读取封单、开板次数、首封时间；历史快照里同花顺派生的 reason/thsType/amountEst
     按代码保留，不被空值覆盖。
  2. 回填情绪历史记录：ztCodes/dtCodes、涨停/炸板/跌停家数、炸板率、身位分布、一字/大面，
     以及领涨（leader/leaders）——领涨条目带封单额、开板次数、首封/末封时间、行业。
  3. 复用 `_attach_sector_concept` 写行业二级梯队、概念标签梯队（sectorZt/sectorTop/sectorDt/
     conceptZt/conceptTop/conceptDt）。

不可恢复的字段保持 None（不填 0、不反推）：天地/地天板需日 K 最低/触跌停价、涨跌家数、
9:25 未匹配买一量、深历史封板字段。

幂等：默认只补空字段，已有非空值不覆盖；`--force` 才按新口径重算覆盖。

用法：
  python server/backfill_pool_snapshot.py                 # 近两周（今天往前 14 天）
  python server/backfill_pool_snapshot.py --date 20261217
  python server/backfill_pool_snapshot.py --start 20261201 --end 20261218
  python server/backfill_pool_snapshot.py --dry-run --force
"""
import argparse
import datetime as dt
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import tdx_bridge as B  # noqa: E402

POOL_DIR = os.path.join(B.ROOT, 'data', '_bt_cache', 'pools')
SENTI_HIST = B.SENTI_HIST


def index_amount(date, cache=None):
    """两市成交额（元）：上证 000001 + 深成指 399001 当日成交额；取不到返回 None，不臆造 0。"""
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


def _snapshot_row(item):
    """涨停池 EM 行 -> 快照 schema（映射复用 bridge.pool_snapshot_row）。"""
    return B.pool_snapshot_row(item)


def load_old_snapshot(date):
    fp = os.path.join(POOL_DIR, date + '.json')
    if not os.path.exists(fp):
        return {}
    try:
        arr = json.load(open(fp, encoding='utf-8')) or []
    except Exception:
        return {}
    return {str(x.get('code')): x for x in arr if isinstance(x, dict) and x.get('code')}


def write_snapshot(date, zt_items, force=False, dry_run=False):
    """落盘当日涨停池快照；保留旧快照里 THS 派生标签。返回写入/跳过状态。"""
    if not zt_items:
        return 'empty'
    old = load_old_snapshot(date)
    old_by_code = old
    rows = []
    for it in zt_items:
        row = _snapshot_row(it)
        prev = old_by_code.get(str(row['code'])) or {}
        # 旧快照派生字段不被空值覆盖：amountEst / reason / thsType / isNew
        if prev:
            row['amountEst'] = prev.get('amountEst')
            row['reason'] = prev.get('reason') or ''
            row['thsType'] = prev.get('thsType') or ''
            row['isNew'] = prev.get('isNew') or 0
        rows.append(row)
    fp = os.path.join(POOL_DIR, date + '.json')
    if not force and os.path.exists(fp):
        return 'cached'
    if dry_run:
        return 'written(dry)'
    os.makedirs(POOL_DIR, exist_ok=True)
    with open(fp, 'w', encoding='utf-8') as f:
        json.dump(rows, f, ensure_ascii=False)
    return 'written'


def _leader_of(item):
    return {
        'code': item.get('code'),
        'name': item.get('name') or '',
        'lbc': item.get('lbc') or 0,
        'firstTime': item.get('firstTime'),
        'lastTime': item.get('lastTime'),
        'sector': item.get('sector'),
        'sealFund': item.get('sealFund'),
        'amount': item.get('amount'),
        'breakCount': item.get('breakCount') or 0,
    }


def merge_leaders(rec, fields):
    """按代码对齐领涨：同代码刷新池内派生字段（封单/开板/首末封/成交额/行业/身位/名称），
    异代码换新；leaders 按 EM 排名重建，同代码保留既有标签。

    旧 THS 领涨的封单口径可能与 EM 不一致，封单/开板/首末封时间这类池内事实以 EM 为准。
    """
    new_lead = fields.get('leader')
    if new_lead:
        old_lead = rec.get('leader')
        if isinstance(old_lead, dict) and old_lead.get('code') == new_lead.get('code'):
            for k in ('name', 'lbc', 'firstTime', 'lastTime', 'sector',
                      'sealFund', 'amount', 'breakCount'):
                old_lead[k] = new_lead.get(k)
            rec['leader'] = old_lead
        else:
            rec['leader'] = dict(new_lead)
    new_leaders = fields.get('leaders')
    if new_leaders:
        old_by = {}
        for x in (rec.get('leaders') or []):
            if isinstance(x, dict) and x.get('code'):
                old_by[str(x['code'])] = x
        rebuilt = []
        for x in new_leaders:
            prev = old_by.get(str(x.get('code'))) or {}
            merged = dict(prev)          # 保留旧 THS 派生标签（reason/thsType 等）
            merged.update(x)             # 新池内事实覆盖
            rebuilt.append(merged)
        rec['leaders'] = rebuilt


def build_record(date, zt, zb, dt):
    """由三池行汇总成情绪记录字段（池内事实；缺行情的形态字段留 None）。"""
    zt_items = zt.get('items') or []
    zb_items = zb.get('items') or []
    dt_items = dt.get('items') or []
    zt_n = zt.get('total') or len(zt_items)
    zb_n = zb.get('total') or len(zb_items)
    dt_n = dt.get('total') or len(dt_items)
    lbcs = [x.get('lbc') or 0 for x in zt_items]
    one_word = [x for x in zt_items if str(x.get('firstTime') or '') == '09:25:00'
                and (x.get('breakCount') or 0) == 0]
    big_loss = [x for x in zb_items if x.get('changePct') is not None and x['changePct'] <= -7]
    board_dist = {}
    for b in lbcs:
        board_dist[str(b)] = board_dist.get(str(b), 0) + 1
    # 领涨：连板高者优先，同高度按首封时间最早；取前 8 入 leaders，首位为 leader
    order = sorted(zt_items, key=lambda x: (-(x.get('lbc') or 0),
                                           str(x.get('firstTime') or '')))
    leaders = [_leader_of(x) for x in order[:8]]
    return {
        'limitUp': zt_n,
        'broken': zb_n,
        'limitDown': dt_n,
        'brokenRate': round(zb_n / (zt_n + zb_n) * 100, 2) if (zt_n + zb_n) else None,
        'maxBoards': max(lbcs) if lbcs else 0,
        'multiBoards': len([x for x in lbcs if x >= 2]),
        'highBoard': len([x for x in lbcs if x >= 3]),
        'firstBoard': len([x for x in lbcs if x == 1]),
        'oneWord': len(one_word),
        'bigLoss': len(big_loss),
        'ztCodes': [x.get('code') for x in zt_items if x.get('code')],
        'dtCodes': [x.get('code') for x in dt_items if x.get('code')],
        'boardDist': board_dist,
        'leaders': leaders,
        'leader': leaders[0] if leaders else None,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--date', help='只回填某一天 YYYYMMDD')
    ap.add_argument('--start', help='起始日 YYYYMMDD（默认今天往前 14 天）')
    ap.add_argument('--end', help='截止日 YYYYMMDD（默认今天）')
    ap.add_argument('--force', action='store_true', help='覆盖已有非空字段')
    ap.add_argument('--dry-run', action='store_true', help='只计算打印，不写文件')
    args = ap.parse_args()

    today = dt.date.today()
    end = dt.datetime.strptime(args.end, '%Y%m%d').date() if args.end else today
    if args.date:
        start = end = dt.datetime.strptime(args.date, '%Y%m%d').date()
    else:
        start = dt.datetime.strptime(args.start, '%Y%m%d').date() if args.start else today - dt.timedelta(days=14)

    with open(SENTI_HIST, encoding='utf-8') as f:
        data = json.load(f) or {}
    hist = data.get('history') or []
    by_date = {h.get('date'): h for h in hist if h.get('date')}

    kcache = {}
    done, skipped, patched = 0, 0, 0
    d = start
    while d <= end:
        ds = d.strftime('%Y%m%d')
        d += dt.timedelta(days=1)
        zt = B.fetch_zt_pool(ds)
        zb = B.fetch_zb_pool(ds)
        dtp = B.fetch_dt_pool(ds)
        zt_n = zt.get('total') or len(zt.get('items') or [])
        zb_n = zb.get('total') or len(zb.get('items') or [])
        dt_n = dtp.get('total') or len(dtp.get('items') or [])
        if not (zt_n or zb_n or dt_n):
            skipped += 1
            print('%s 接口空（超出近两周保留窗口），跳过' % ds)
            continue

        snap = write_snapshot(ds, zt.get('items') or [], force=args.force, dry_run=args.dry_run)
        fields = build_record(ds, zt, zb, dtp)

        rec = by_date.get(ds)
        if rec is None:
            rec = {'date': ds}
            hist.append(rec)
            by_date[ds] = rec

        # 成交额：缺才补（指数日 K，历史可算）
        if rec.get('marketAmount') is None:
            fields['marketAmount'] = index_amount(ds, kcache)

        upd = {}
        for k, v in fields.items():
            if v is None:
                continue
            if k in ('leader', 'leaders'):
                continue  # 领涨单独处理，避免覆盖已有封板条目
            if args.force or rec.get(k) is None:
                upd[k] = v
        if upd:
            rec.update(upd)

        # 领涨：按代码对齐刷新池内字段，异代码换新，leaders 按 EM 排名重建
        if fields.get('leader') or fields.get('leaders'):
            merge_leaders(rec, fields)

        # 行业/概念梯队 + 领涨概念标签（sector-map 缺标签则不写，不臆造）
        B._attach_sector_concept(rec)

        patched += 1
        print('%s 回填 zt=%d zb=%d dt=%d 快照=%s 涨停=%d 跌停=%d 一字=%d 大面=%d'
              % (ds, zt_n, zb_n, dt_n, snap, fields['limitUp'], fields['limitDown'],
                 fields['oneWord'], fields['bigLoss']))
        done += 1

    hist.sort(key=lambda x: x.get('date') or '')
    data['history'] = hist

    if args.dry_run:
        print('\n[dry-run] 未写入 %s；本次回填 %d 天，跳过 %d 天' % (SENTI_HIST, done, skipped))
        return

    tmp = SENTI_HIST + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    os.replace(tmp, SENTI_HIST)
    print('\n完成：回填 %d 天，跳过 %d 天；写入 %s' % (patched, skipped, SENTI_HIST))


if __name__ == '__main__':
    main()
