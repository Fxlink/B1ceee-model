# -*- coding: utf-8 -*-
"""11/30 集合竞价精确回补：TDX 历史逐笔中的 09:25 集合竞价成交。

关键：pytdx 的 get_history_transaction_data 按“从最新往前数”的 start 偏移取数；
先二分出全天逐笔总数 T，再取 start=T-300 的最早 300 笔，即可覆盖 09:15–09:31，
其中 time='09:25' 的一笔就是集合竞价成交（价、量单位手）。
"""
import json
import os
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime

from pytdx.hq import TdxHq_API

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEEK = os.path.join(ROOT, "data", "xiaobing-learning-input-week.json")
SNAP = os.path.join(ROOT, "data", "live", "auction-20261203.json")
OUT = os.path.join(ROOT, "data", "live", "auction-backfill-20261130.json")
CACHE_DIR = os.path.join(ROOT, "data", "auction-backfill-tdx", "20261130")
DATE = 20261130
DATE_STR = "2026-11-30"
HOSTS = [("180.153.18.170", 7709), ("202.108.253.139", 80), ("60.191.117.167", 7709)]

os.makedirs(CACHE_DIR, exist_ok=True)
TL = threading.local()
LOCK = threading.Lock()


def load(path):
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def market(code):
    return 1 if str(code).startswith("6") else 0


def api_get():
    api = getattr(TL, "api", None)
    if api is not None:
        return api
    last = None
    for h, p in HOSTS:
        try:
            a = TdxHq_API()
            if a.connect(h, p, time_out=8):
                TL.api = a
                return a
        except Exception as e:
            last = e
    raise RuntimeError("tdx connect failed: %s" % last)


def reset_api():
    try:
        if getattr(TL, "api", None):
            TL.api.disconnect()
    except Exception:
        pass
    TL.api = None


def get_block(code, start, count=300):
    for _ in range(3):
        try:
            return api_get().get_history_transaction_data(market(code), str(code).zfill(6), int(start), int(count), DATE)
        except Exception:
            reset_api()
    return None


def total_ticks(code):
    lo, hi = 0, 12000
    while lo < hi:
        mid = (lo + hi) // 2
        d = get_block(code, mid, 10)
        if d is None:
            raise RuntimeError("total ticks failed %s" % code)
        if d:
            lo = mid + 1
        else:
            hi = mid
    return lo


def fetch_auction(code):
    cache = os.path.join(CACHE_DIR, str(code).zfill(6) + ".json")
    if os.path.exists(cache):
        try:
            return load(cache)
        except Exception:
            pass
    t = total_ticks(code)
    blocks = []
    for start in [max(0, t - 300), max(0, t - 600)]:
        d = get_block(code, start, 300)
        if d:
            blocks.extend(d)
    # 去重，按时间稳定
    seen = set()
    uniq = []
    for x in blocks:
        k = (x.get("time"), x.get("price"), x.get("vol"), x.get("buyorsell"))
        if k not in seen:
            seen.add(k)
            uniq.append(x)
    auc = next((x for x in uniq if str(x.get("time")) == "09:25"), None)
    obj = {"code": str(code).zfill(6), "totalTicks": t, "auction": auc,
           "firstTicks": uniq[:5], "ok": bool(auc)}
    with open(cache, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False)
    return obj


def num(x):
    try:
        return float(x)
    except Exception:
        return None


def build_item(p, auc, sector_map):
    code = str(p.get("code")).zfill(6)
    pre = num(p.get("price"))
    float_mv = num(p.get("floatMv"))
    prev_amt = num(p.get("amount"))
    price = vol = None
    if auc:
        price = num(auc.get("price"))
        vol = num(auc.get("vol"))
    amt = (price * vol * 100) if price and vol else None
    float_shares = (float_mv / pre) if (pre and float_mv) else None
    sector = p.get("sector")
    sector_source = "pool"
    if not sector and sector_map.get(code):
        sector = sector_map.get(code)
        sector_source = "20261203_snapshot"
    return {
        "code": code, "name": p.get("name"), "preClose": pre,
        "aucPrice": price, "gap": ((price / pre - 1) * 100) if price and pre else None,
        "aucVol": vol, "aucAmt": amt,
        "amRatio": (amt / prev_amt * 100) if amt and prev_amt else None,
        "aucTurn": ((vol * 100 / float_shares) * 100) if vol and float_shares else None,
        "bid1Vol": None, "bid1VolNote": "notAvailable: 历史无9:25未匹配买量盘口",
        "sector": sector, "sectorSource": sector_source,
        "lbc": p.get("lbc"), "floatMv": float_mv, "amount": prev_amt,
        "source": "tdx_history_transaction_0925",
        "auctionExact": True,
        "tdxTotalTicks": None,
    }


def main():
    week = load(WEEK)
    pool = week["pools"]["20261127"]
    codes = [str(p.get("code")).zfill(6) for p in pool]
    sector_map = {}
    try:
        for it in load(SNAP).get("items", []):
            c = str(it.get("code", "")).zfill(6)
            if c and it.get("sector"):
                sector_map[c] = it.get("sector")
    except Exception:
        pass

    results = {}

    def work(p):
        code = str(p.get("code")).zfill(6)
        try:
            obj = fetch_auction(code)
        except Exception as e:
            obj = {"code": code, "ok": False, "error": "%s:%s" % (type(e).__name__, e)}
        with LOCK:
            results[code] = obj
            if len(results) % 20 == 0:
                print("progress %d/%d ok=%d" % (len(results), len(codes), sum(1 for x in results.values() if x.get("ok"))), flush=True)

    with ThreadPoolExecutor(max_workers=4) as ex:
        list(ex.map(work, pool))

    items = []
    missing = []
    for p in pool:
        code = str(p.get("code")).zfill(6)
        obj = results.get(code) or {}
        auc = obj.get("auction")
        if not auc:
            missing.append(code)
        item = build_item(p, auc, sector_map)
        item["tdxTotalTicks"] = obj.get("totalTicks")
        items.append(item)

    out = {
        "date": DATE_STR, "poolKey": "20261127", "count": len(items),
        "okCount": len(items) - len(missing), "missing": missing,
        "source": "pytdx_history_transaction",
        "method": "TDX历史逐笔09:25集合竞价成交；价、量(手)为原始逐笔，额=价*量*100",
        "auctionDataNote": "bid1Vol不可回补，已置null；sector优先池内，缺失用12/3快照映射",
        "items": items,
    }
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=2)
    print("WROTE %s ok=%d missing=%d" % (OUT, out["okCount"], len(missing)), flush=True)
    if missing:
        print("MISSING", missing[:80], flush=True)


if __name__ == "__main__":
    main()
