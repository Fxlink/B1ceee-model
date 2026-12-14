# -*- coding: utf-8 -*-
"""11/30 集合竞价回补：公共代理并行轮次版。

每轮把待补代码分给代理池，10 并发；失败的进入下一轮。
数据源：东财 trends2 5 日分时，09:30 首根 = 集合竞价。
"""
import json
import os
import random
import threading
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEEK = os.path.join(ROOT, "data", "xiaobing-learning-input-week.json")
SNAP = os.path.join(ROOT, "data", "live", "auction-20261203.json")
CACHE_DIR = os.path.join(ROOT, "data", "auction-backfill-cache")
PROGRESS = os.path.join(ROOT, "data", "auction-backfill-progress.json")
OUT = os.path.join(ROOT, "data", "live", "auction-backfill-20261130.json")
PROXIES_FILE = os.path.join(ROOT, "_all_working_proxies.txt")
DATE = "2026-11-30"

BASE = ("http://push2his.eastmoney.com/api/qt/stock/trends2/get?secid={secid}"
        "&fields1=f1,f2,f3,f4,f5,f6,f7,f8,f9,f10,f11,f12,f13"
        "&fields2=f51,f52,f53,f54,f55,f56,f57,f58&ndays=5&iscr=0")
LOCK = threading.Lock()


def load(path):
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def secid(code):
    code = str(code).zfill(6)
    return ("1." if code.startswith("6") else "0.") + code


def num(x, default=None):
    try:
        return float(x)
    except Exception:
        return default


def fetch_once(proxy, code):
    cache = os.path.join(CACHE_DIR, code + ".json")
    if os.path.exists(cache):
        try:
            obj = load(cache)
            if obj.get("rc") == 0 and obj.get("data"):
                return "cached"
        except Exception:
            pass
    target = BASE.format(secid=secid(code))
    op = urllib.request.build_opener(
        urllib.request.ProxyHandler({"http": "http://" + proxy, "https": "http://" + proxy})
    )
    try:
        raw = op.open(urllib.request.Request(target, headers={
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                          "(KHTML, like Gecko) Chrome/120.0 Safari/537.36",
            "Accept": "application/json,text/plain,*/*",
        }), timeout=7).read().decode("utf-8", "ignore")
        obj = json.loads(raw)
        if obj.get("rc") == 0 and obj.get("data") and obj.get("data", {}).get("trends"):
            with open(cache, "w", encoding="utf-8") as f:
                json.dump(obj, f, ensure_ascii=False)
            return "ok"
    except Exception as e:
        return "err:%s" % type(e).__name__
    return "empty"


def build_item(p, line, sector_map):
    code = str(p.get("code")).zfill(6)
    pre = num(p.get("price"))
    float_mv = num(p.get("floatMv"))
    prev_amt = num(p.get("amount"))
    float_shares = (float_mv / pre) if (pre and float_mv) else None
    price = vol = amt = None
    if line:
        parts = str(line).split(",")
        if len(parts) >= 7:
            price, vol, amt = num(parts[2]), num(parts[5]), num(parts[6])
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
        "bid1Vol": None, "sector": sector, "sectorSource": sector_source,
        "lbc": p.get("lbc"), "floatMv": float_mv, "amount": prev_amt,
        "source": "eastmoney_trends2_0930_first_bar",
        "auctionProxy": "09:30_first_minute_bar",
    }


def run():
    week = load(WEEK)
    pool = week["pools"]["20261127"]
    codes = [str(p.get("code")).zfill(6) for p in pool]
    proxies = [x.strip() for x in open(PROXIES_FILE, "r", encoding="utf-8").read().splitlines() if x.strip()]
    print("pool=%d proxies=%d" % (len(pool), len(proxies)), flush=True)

    sector_map = {}
    try:
        for it in load(SNAP).get("items", []):
            c = str(it.get("code", "")).zfill(6)
            if c and it.get("sector"):
                sector_map[c] = it.get("sector")
    except Exception:
        pass

    done = set()
    failed = []
    if os.path.exists(PROGRESS):
        try:
            prog = load(PROGRESS)
            done = set(prog.get("done", []))
            failed = list(prog.get("failed", []))
        except Exception:
            pass

    for round_no in range(1, 6):
        pending = []
        for c in codes:
            cache = os.path.join(CACHE_DIR, c + ".json")
            if os.path.exists(cache):
                done.add(c)
            else:
                pending.append(c)
        if not pending:
            break
        print("ROUND %d pending=%d" % (round_no, len(pending)), flush=True)

        def work(item):
            idx, code = item
            proxy = proxies[(idx + round_no * 7) % len(proxies)]
            status = fetch_once(proxy, code)
            if status == "ok":
                with LOCK:
                    done.add(code)
                    if code in failed:
                        failed.remove(code)
                return code, status
            return code, status

        with ThreadPoolExecutor(max_workers=10) as ex:
            for code, status in ex.map(work, list(enumerate(pending))):
                if status != "ok":
                    print("  FAIL %s %s" % (code, status), flush=True)
                if len(done) % 10 == 0:
                    with open(PROGRESS, "w", encoding="utf-8") as f:
                        json.dump({"done": sorted(done), "failed": failed}, f, ensure_ascii=False, indent=2)
        with open(PROGRESS, "w", encoding="utf-8") as f:
            json.dump({"done": sorted(done), "failed": failed}, f, ensure_ascii=False, indent=2)
        print("ROUND %d done=%d" % (round_no, len(done)), flush=True)

    items = []
    missing = []
    for p in pool:
        code = str(p.get("code")).zfill(6)
        cache = os.path.join(CACHE_DIR, code + ".json")
        line = None
        if os.path.exists(cache):
            try:
                obj = load(cache)
                for t in ((obj.get("data") or {}).get("trends") or []):
                    if t.startswith(DATE + " 09:30"):
                        line = t
                        break
            except Exception:
                pass
        if not line:
            missing.append(code)
        items.append(build_item(p, line, sector_map))

    out = {
        "date": DATE, "poolKey": "20261127", "count": len(items),
        "okCount": len(items) - len(missing), "missing": missing,
        "source": "eastmoney_trends2",
        "method": "09:30首根=集合竞价（历史重建，不是原始9:25盘口快照）",
        "auctionDataNote": "bid1Vol不可回补，已置null；sector缺失时留空",
        "items": items,
    }
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=2)
    print("WROTE %s ok=%d missing=%d" % (OUT, out["okCount"], len(missing)), flush=True)


if __name__ == "__main__":
    run()
