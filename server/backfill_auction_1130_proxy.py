# -*- coding: utf-8 -*-
"""11/30 集合竞价回补：公共 HTTP 代理轮换版。

只补 2026-11-30 信号池（20261127，333 只）。
数据源：东财 trends2 5 日分时，09:30 首根 = 集合竞价。
量单位为手，额单位为元；bid1Vol 无历史盘口，置 null。
"""
import json
import os
import random
import time
import urllib.parse
import urllib.request
from datetime import datetime

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEEK = os.path.join(ROOT, "data", "xiaobing-learning-input-week.json")
SNAP = os.path.join(ROOT, "data", "live", "auction-20261203.json")
CACHE_DIR = os.path.join(ROOT, "data", "auction-backfill-cache")
PROGRESS = os.path.join(ROOT, "data", "auction-backfill-progress.json")
OUT = os.path.join(ROOT, "data", "live", "auction-backfill-20261130.json")
PROXIES_FILE = os.path.join(ROOT, "_working_proxies.txt")
DATE = "2026-11-30"

BASE = ("http://push2his.eastmoney.com/api/qt/stock/trends2/get?secid={secid}"
        "&fields1=f1,f2,f3,f4,f5,f6,f7,f8,f9,f10,f11,f12,f13"
        "&fields2=f51,f52,f53,f54,f55,f56,f57,f58&ndays=5&iscr=0")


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


def fetch_with_proxy(proxy, target):
    op = urllib.request.build_opener(
        urllib.request.ProxyHandler({"http": "http://" + proxy, "https": "http://" + proxy})
    )
    raw = op.open(urllib.request.Request(target, headers={
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                      "(KHTML, like Gecko) Chrome/120.0 Safari/537.36",
        "Accept": "application/json,text/plain,*/*",
    }), timeout=9).read().decode("utf-8", "ignore")
    obj = json.loads(raw)
    if obj.get("rc") == 0 and obj.get("data") and obj.get("data", {}).get("trends"):
        return obj
    return None


def fetch_trends(code, proxies, cache):
    if os.path.exists(cache):
        try:
            obj = load(cache)
            if obj.get("rc") == 0 and obj.get("data"):
                return obj
        except Exception:
            pass

    target = BASE.format(secid=secid(code))
    order = proxies[:]
    random.shuffle(order)
    last_err = "no_proxy"
    for i, proxy in enumerate(order[:10]):
        try:
            obj = fetch_with_proxy(proxy, target)
            if obj:
                with open(cache, "w", encoding="utf-8") as f:
                    json.dump(obj, f, ensure_ascii=False)
                return obj
            last_err = "empty_rc"
        except Exception as e:
            last_err = "%s: %s" % (type(e).__name__, e)
        time.sleep(0.3 + random.uniform(0, 0.4))
    print("  FAIL %s %s" % (code, last_err), flush=True)
    return None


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
            price = num(parts[2])
            vol = num(parts[5])
            amt = num(parts[6])

    sector = p.get("sector")
    sector_source = "pool"
    if not sector and sector_map.get(code):
        sector = sector_map.get(code)
        sector_source = "20261203_snapshot"

    return {
        "code": code,
        "name": p.get("name"),
        "preClose": pre,
        "aucPrice": price,
        "gap": ((price / pre - 1) * 100) if price and pre else None,
        "aucVol": vol,
        "aucAmt": amt,
        "amRatio": (amt / prev_amt * 100) if amt and prev_amt else None,
        "aucTurn": ((vol * 100 / float_shares) * 100) if vol and float_shares else None,
        "bid1Vol": None,
        "sector": sector,
        "sectorSource": sector_source,
        "lbc": p.get("lbc"),
        "floatMv": float_mv,
        "amount": prev_amt,
        "source": "eastmoney_trends2_0930_first_bar",
        "auctionProxy": "09:30_first_minute_bar",
    }


def run():
    week = load(WEEK)
    pool = week["pools"]["20261127"]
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

    codes = [str(p.get("code")).zfill(6) for p in pool]
    results = {}
    for i, code in enumerate(codes, 1):
        cache = os.path.join(CACHE_DIR, code + ".json")
        if code in done and os.path.exists(cache):
            results[code] = load(cache)
            continue
        print("[%d/%d] %s" % (i, len(codes), code), flush=True)
        obj = fetch_trends(code, proxies, cache)
        if obj:
            done.add(code)
            if code in failed:
                failed.remove(code)
            results[code] = obj
        else:
            if code not in failed:
                failed.append(code)
        with open(PROGRESS, "w", encoding="utf-8") as f:
            json.dump({"done": sorted(done), "failed": failed}, f, ensure_ascii=False, indent=2)
        time.sleep(1.0 + random.uniform(0, 0.4))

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
        "date": DATE,
        "poolKey": "20261127",
        "count": len(items),
        "okCount": len(items) - len(missing),
        "missing": missing,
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
