# -*- coding: utf-8 -*-
"""用腾讯历史/当日 1 分钟首根回补 12/2、12/4 集合竞价。

09:30 首根 = 集合竞价结果（已用 12/3 东财快照交叉验证）。
12/4 腾讯分钟接口仍是当日数据；12/2 用 mkline 800 根覆盖。
"""
import json
import os
import random
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEEK = os.path.join(ROOT, "data", "xiaobing-learning-input-week.json")
SNAP = os.path.join(ROOT, "data", "live", "auction-20261203.json")
OUT_DIR = os.path.join(ROOT, "data", "live")

JOBS = [
    ("2026-12-02", "20261201", "mkline"),
    ("2026-12-04", "20261203", "today"),
]


def load_json(p):
    with open(p, "r", encoding="utf-8") as f:
        return json.load(f)


def sec(code):
    code = str(code).zfill(6)
    return ("sh" if code.startswith("6") else "sz") + code


def num(x, default=None):
    try:
        return float(x)
    except Exception:
        return default


def fetch(url):
    req = urllib.request.Request(url, headers={
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                      "(KHTML, like Gecko) Chrome/120.0 Safari/537.36",
        "Referer": "https://gu.qq.com/",
    })
    return json.loads(urllib.request.urlopen(req, timeout=20).read().decode("utf-8", "ignore"))


def fetch_today(code):
    s = sec(code)
    d = fetch("https://ifzq.gtimg.cn/appstock/app/minute/query?code=" + s)
    node = d.get("data", {}).get(s, {})
    rows = node.get("data", {}).get("data") or []
    date = node.get("data", {}).get("date")
    for row in rows:
        parts = str(row).split()
        if len(parts) >= 4 and parts[0] == "0930":
            return {
                "date": date,
                "price": num(parts[1]),
                "vol": num(parts[2]),
                "amt": num(parts[3]),
            }
    return None


def fetch_mkline(code):
    s = sec(code)
    d = fetch("https://ifzq.gtimg.cn/appstock/app/kline/mkline?param=%s,m1,,800" % s)
    rows = d.get("data", {}).get(s, {}).get("m1") or []
    for row in rows:
        if len(row) >= 6 and str(row[0]).startswith("202612020930"):
            price = num(row[1])
            vol = num(row[5])
            amt = price * vol * 100 if price and vol else None
            return {"date": str(row[0])[:8], "price": price, "vol": vol, "amt": amt}
    return None


def build_item(p, got, sector_map):
    code = str(p.get("code")).zfill(6)
    pre = num(p.get("price"))
    float_mv = num(p.get("floatMv"))
    prev_amt = num(p.get("amount"))
    float_shares = (float_mv / pre) if (pre and float_mv) else None
    price = got.get("price") if got else None
    vol = got.get("vol") if got else None
    amt = got.get("amt") if got else None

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
        "source": "tencent_0930_first_bar",
        "auctionProxy": "09:30_first_minute_bar",
    }


def run():
    week = load_json(WEEK)
    snap = load_json(SNAP)
    sector_map = {str(it.get("code")).zfill(6): it.get("sector") for it in snap.get("items", []) if it.get("sector")}
    pools = week.get("pools", {})

    for date, pool_key, mode in JOBS:
        pool = pools.get(pool_key) or []
        codes = [str(p.get("code")).zfill(6) for p in pool]
        print("%s pool %s codes=%d mode=%s" % (date, pool_key, len(codes), mode), flush=True)
        fetch_one = fetch_today if mode == "today" else fetch_mkline
        results = {}

        def work(p):
            code = str(p.get("code")).zfill(6)
            try:
                got = fetch_one(code)
                if not got:
                    return code, None, "no_0930"
                return code, got, None
            except Exception as e:
                return code, None, "%s: %s" % (type(e).__name__, e)

        with ThreadPoolExecutor(max_workers=8) as ex:
            futures = [ex.submit(work, p) for p in pool]
            for fut in futures:
                code, got, err = fut.result()
                if err:
                    print("  FAIL %s %s" % (code, err), flush=True)
                else:
                    results[code] = got
                    print("  OK %s %s" % (code, got), flush=True)
                time.sleep(0.15 + random.uniform(0, 0.1))

        items = [build_item(p, results.get(str(p.get("code")).zfill(6)), sector_map) for p in pool]
        missing = [it["code"] for it in items if not it["aucPrice"]]
        out = {
            "date": date,
            "poolKey": pool_key,
            "count": len(items),
            "okCount": len(items) - len(missing),
            "missing": missing,
            "source": "tencent",
            "method": "09:30首根=集合竞价（历史重建，不是原始9:25盘口快照）",
            "auctionDataNote": "bid1Vol不可回补，已置null；sector缺失时留空",
            "items": items,
        }
        path = os.path.join(OUT_DIR, "auction-backfill-%s.json" % date.replace("-", ""))
        with open(path, "w", encoding="utf-8") as f:
            json.dump(out, f, ensure_ascii=False, indent=2)
        print("WROTE %s ok=%d missing=%d" % (path, out["okCount"], len(missing)), flush=True)


if __name__ == "__main__":
    run()
