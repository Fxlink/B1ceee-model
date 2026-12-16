# -*- coding: utf-8 -*-
"""backfill_sector_map.py —— 板块归属：东财行业一/二/三级 + 概念板块（抓取 + 历史回填）

背景：
  历史情绪记录里的「板块」几乎全缺（重建只用日K，没有池的 sector 字段）。
  东财 push2 clist 的 f100 行业字段在本网络被限流（连接被断开），但东财 F10 接口
  emweb.securities.eastmoney.com 可用：
      /PC_HSF10/CoreConception/PageAjax?code=SH600719
      → ssbk: [{BOARD_CODE, BOARD_NAME, BOARD_RANK, IS_PRECISE}, ...]
        BOARD_RANK 1/2/3 = 东财行业 一/二/三级（600719：公用事业 / 电力 / 热力服务）
  口径校验：东财涨停池的 sector 字段（hybk）＝ 这里的二级行业名
      （20261215 领涨 600719 大连热电 涨停池 sector=电力；本文二级=电力 ✓）

用法：
  # 本机（能连 emweb）：抓全市场 → data/sector-map.json
  python server/backfill_sector_map.py --fetch --codes data/_all_codes.json --out data/sector-map.json
  # 服务器：把 sector-map 写进 data/sentiment-history.json
  python server/backfill_sector_map.py --apply data/sector-map.json
"""
import argparse
import json
import os
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

URL = 'https://emweb.securities.eastmoney.com/PC_HSF10/CoreConception/PageAjax?code=%s'
UA = ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
      '(KHTML, like Gecko) Chrome/120.0 Safari/537.36')
HEAD = {'User-Agent': UA, 'Referer': 'https://emweb.securities.eastmoney.com/'}


def _pref(code):
    code = str(code).zfill(6)
    if code.startswith(('4', '8', '92')):
        return 'BJ' + code
    if code.startswith(('6', '9')):
        return 'SH' + code
    return 'SZ' + code


def fetch_one(code):
    u = URL % _pref(code)
    last = None
    for i in range(3):
        try:
            req = urllib.request.Request(u, headers=HEAD)
            raw = urllib.request.urlopen(req, timeout=20).read()
            if raw[:2] == b'\x1f\x8b':
                import gzip
                raw = gzip.decompress(raw)
            d = json.loads(raw.decode('utf-8', 'ignore'))
            ssbk = d.get('ssbk') or []
            lv = {1: None, 2: None, 3: None}
            boards = []
            for b in ssbk:
                r = b.get('BOARD_RANK')
                nm = b.get('BOARD_NAME')
                if r in (1, 2, 3) and lv[r] is None:
                    lv[r] = nm
                else:
                    boards.append(nm)
            return code, {'l1': lv[1], 'l2': lv[2], 'l3': lv[3], 'c': boards}
        except Exception as e:
            last = e
            time.sleep(0.8 * (i + 1))
    return code, {'error': str(last)}


def do_fetch(codes, out_path, workers=16):
    t0 = time.time()
    res, errs = {}, 0
    with ThreadPoolExecutor(max_workers=workers) as ex:
        for i, (code, v) in enumerate(ex.map(fetch_one, codes), 1):
            if 'error' in v:
                errs += 1
            else:
                res[code] = v
            if i % 500 == 0:
                print('  %d/%d  完成 %d  失败 %d  %.0fs'
                      % (i, len(codes), len(res), errs, time.time() - t0), flush=True)
    # 失败的再重试一遍（单线程）
    retry = [c for c in codes if c not in res]
    for c in retry[:400]:
        code, v = fetch_one(c)
        if 'error' not in v:
            res[code] = v
            errs -= 1
    out = {
        'generatedAt': time.strftime('%Y-%m-%d %H:%M:%S'),
        'source': 'eastmoney F10 CoreConception.ssbk (BOARD_RANK 1/2/3=行业一/二/三级)',
        'count': len(res),
        'stocks': res,
    }
    with open(out_path, 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False)
    print('抓到 %d / %d，失败 %d，%.0fs → %s (%d 字节)'
          % (len(res), len(codes), errs, time.time() - t0, out_path, os.path.getsize(out_path)))
    miss = [c for c in codes if c not in res]
    print('缺:', ','.join(miss[:20]))


def _boards(code, stocks):
    s = stocks.get(str(code)) or {}
    return s.get('l2'), [str(x).strip() for x in (s.get('c') or []) if str(x).strip()]


def do_apply(path, dry_run=False):
    import tdx_bridge as B
    sm = json.load(open(path, encoding='utf-8'))
    stocks = sm.get('stocks') or {}
    data = json.load(open(B.SENTI_HIST, encoding='utf-8')) or {}
    hist = data.get('history') or []

    filled = 0
    miss_codes = set()
    for h in hist:
        zt = [str(c) for c in (h.get('ztCodes') or [])]
        dt = [str(c) for c in (h.get('dtCodes') or [])]
        sz, sd = {}, {}
        cz, cd = {}, {}
        for c in zt:
            k, concepts = _boards(c, stocks)
            if k is None:
                miss_codes.add(c)
            else:
                sz[k] = sz.get(k, 0) + 1
            for tag in concepts:
                cz[tag] = cz.get(tag, 0) + 1
        for c in dt:
            k, concepts = _boards(c, stocks)
            if k is None:
                miss_codes.add(c)
            else:
                sd[k] = sd.get(k, 0) + 1
            for tag in concepts:
                cd[tag] = cd.get(tag, 0) + 1
        if sz:
            h['sectorZt'] = dict(sorted(sz.items(), key=lambda kv: -kv[1]))
            h['sectorTop'] = [[k, v] for k, v in list(h['sectorZt'].items())[:6]]
        if sd:
            h['sectorDt'] = dict(sorted(sd.items(), key=lambda kv: -kv[1]))
            h['dtSectorTop'] = [[k, v] for k, v in list(h['sectorDt'].items())[:6]]
        if cz:
            h['conceptZt'] = dict(sorted(cz.items(), key=lambda kv: -kv[1]))
            h['conceptTop'] = [[k, v] for k, v in list(h['conceptZt'].items())[:6]]
        if cd:
            h['conceptDt'] = dict(sorted(cd.items(), key=lambda kv: -kv[1]))
        ld = h.get('leader')
        if ld and ld.get('code'):
            s, concepts = _boards(ld['code'], stocks)
            if s:
                ld['sector'] = s
                ld['sectorZt'] = sz.get(s, 0)
                ld['sectorDt'] = sd.get(s, 0)
                ld['concept'] = concepts
                filled += 1
        for x in (h.get('leaders') or []):
            it = x[0] if isinstance(x, list) else x
            if isinstance(it, dict) and it.get('code'):
                s, concepts = _boards(it['code'], stocks)
                if s:
                    it['sector'] = s
                    it['concept'] = concepts
    print('历史 %d 条；leader 补 sector %d 条；未映射到的代码 %d 个'
          % (len(hist), filled, len(miss_codes)))
    if miss_codes:
        print('  例：', ','.join(sorted(miss_codes)[:20]))
    if dry_run:
        print('[dry-run] 未写入')
        return
    data['history'] = hist
    tmp = B.SENTI_HIST + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    os.replace(tmp, B.SENTI_HIST)
    print('已写入 %s' % B.SENTI_HIST)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--fetch', action='store_true')
    ap.add_argument('--codes', default='')
    ap.add_argument('--out', default='')
    ap.add_argument('--apply', default='')
    ap.add_argument('--workers', type=int, default=16)
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()
    if args.fetch:
        codes = json.load(open(args.codes, encoding='utf-8'))
        codes = [str(c) for c in codes]
        do_fetch(codes, args.out, args.workers)
    if args.apply:
        do_apply(args.apply, args.dry_run)


if __name__ == '__main__':
    main()