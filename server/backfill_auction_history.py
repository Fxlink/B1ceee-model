# -*- coding: utf-8 -*-
"""
历史 9:25 集合竞价回补（慢速版）
数据源：东方财富 trends2 5 日分时，每日 09:30 第一根。
口径：09:30 首根 = 集合竞价成交结果；成交量单位为手，成交额单位为元。
只补：价格/gap/量/额/换手/额比。
不补：9:25 未匹配买量（无历史盘口，标 None）。
板块：优先用当日快照 sector 映射；否则沿用池内 sector，缺失标 None。
"""
import json
import os
import random
import re
import sys
import time
import urllib.parse
import urllib.request
from datetime import datetime

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
INPUT = os.path.join(ROOT, "data", "xiaobing-learning-input-week.json")
OUT_DIR = os.path.join(ROOT, "data", "live")
CACHE_DIR = os.path.join(ROOT, "data", "auction-backfill-cache")
PROGRESS = os.path.join(ROOT, "data", "auction-backfill-progress.json")
os.makedirs(CACHE_DIR, exist_ok=True)

# 竞价日 -> 信号日（前一交易日收盘池）
TARGETS = [
    ("2026-11-30", "20261127"),
    ("2026-12-02", "20261201"),
    ("2026-12-04", "20261203"),
]

BASE = ("http://push2his.eastmoney.com/api/qt/stock/trends2/get?secid={secid}"
        "&fields1=f1,f2,f3,f4,f5,f6,f7,f8,f9,f10,f11,f12,f13"
        "&fields2=f51,f52,f53,f54,f55,f56,f57,f58&ndays=5&iscr=0")

PROXIES = [
    lambda t: "https://api.allorigins.win/raw?url=" + urllib.parse.quote(t, safe=""),
]


def secid(code):
    code = str(code).zfill(6)
    return ("1." if code.startswith("6") else "0.") + code


def fetch_trends(code):
    code = str(code).zfill(6)
    cache = os.path.join(CACHE_DIR, code + ".json")
    if os.path.exists(cache):
        try:
            with open(cache, "r", encoding="utf-8") as f:
                obj = json.load(f)
            if obj.get("rc") == 0 and obj.get("data"):
                return obj
        except Exception:
            pass

    target = BASE.format(secid=secid(code))
    last_err = None
    for attempt in range(4):
        proxy = PROXIES[attempt % len(PROXIES)]
        url = proxy(target)
        try:
            req = urllib.request.Request(url, headers={
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                              "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
                "Accept": "application/json,text/plain,*/*",
            })
            raw = urllib.request.urlopen(req, timeout=20).read().decode("utf-8", "ignore")
            obj = json.loads(raw)
            if obj.get("rc") == 0 and obj.get("data"):
                with open(cache, "w", encoding="utf-8") as f:
                    json.dump(obj, f, ensure_ascii=False)
                return obj
            last_err = "rc=%s data=%s" % (obj.get("rc"), bool(obj.get("data")))
        except Exception as e:
            last_err = "%s: %s" % (type(e).__name__, e)
        time.sleep(min(30, 6 + attempt * 6) + random.uniform(0, 2))
    print("  FAIL %s %s" % (code, last_err), flush=True)
    return None


def float_num(x, default=None):
    try:
        return float(x)
    except Exception:
        return default


def build_item(p, auc_price, vol_lots, amt, sector_map):
    code = str(p.get("code")).zfill(6)
    pre = float_num(p.get("price"))
    float_mv = float_num(p.get("floatMv"))
    prev_amt = float_num(p.get("amount"))
    float_shares = (float_mv / pre) if (pre and float_mv) else None

    gap = (auc_price / pre - 1) * 100 if (auc_price and pre) else None
    auc_vol_shares = vol_lots * 100 if vol_lots is not None else None
    auc_turn = (auc_vol_shares / float_shares * 100) if (auc_vol_shares and float_shares) else None
    am_ratio = (amt / prev_amt * 100) if (amt and prev_amt) else None

    sector = p.get("sector")
    sector_source = "pool"
    if not sector and sector_map.get(code):
        sector = sector_map.get(code)
        sector_source = "20261203_snapshot"

    return {
        "code": code,
        "name": p.get("name"),
        "preClose": pre,
        "aucPrice": round(auc_price, 3) if auc_price is not None else None,
        "gap": round(gap, 3) if gap is not None else None,
        "aucVol": vol_lots,                 # 手
        "aucAmt": amt,                      # 元
        "amRatio": round(am_ratio, 3) if am_ratio is not None else None,
        "aucTurn": round(auc_turn, 4) if auc_turn is not None else None,
        "bid1Vol": None,
        "bid1VolNote": "not_available: 无历史9:25未匹配买量",
        "floatMv": float_mv,
        "amount": prev_amt,
        "lbc": p.get("lbc"),
        "sector": sector,
        "sectorSource": sector_source if sector else "missing",
        "source": "eastmoney_trends2_0930",
    }


def main():
    with open(INPUT, "r", encoding="utf-8") as f:
        inp = json.load(f)
    pools = inp.get("pools", {})

    # 12/3 快照的 sector 映射，只用于 12/4（信号日 12/3）
    sector_map = {}
    au_path = os.path.join(OUT_DIR, "auction-20261203.json")
    if os.path.exists(au_path):
        try:
            with open(au_path, "r", encoding="utf-8") as f:
                au = json.load(f)
            for it in au.get("items", []):
                c = str(it.get("code", "")).zfill(6)
                if c and it.get("sector"):
                    sector_map[c] = it.get("sector")
        except Exception:
            pass

    only = os.environ.get("BACKFILL_ONLY", "").strip()
    targets = [t for t in TARGETS if not only or t[0] == only]

    # 去重代码；只取出现在目标信号池里的
    codes = []
    for _, signal in targets:
        for p in pools.get(signal, []):
            c = str(p.get("code", "")).zfill(6)
            if c and c not in codes:
                codes.append(c)

    limit = int(os.environ.get("BACKFILL_LIMIT", "0") or "0")
    if limit > 0:
        codes = codes[:limit]

    done = set()
    failed = []
    if os.path.exists(PROGRESS):
        try:
            with open(PROGRESS, "r", encoding="utf-8") as f:
                prog = json.load(f)
            done = set(prog.get("done", []))
            failed = list(prog.get("failed", []))
        except Exception:
            pass

    print("unique codes=%d done=%d failed=%d" % (len(codes), len(done), len(failed)), flush=True)

    for i, code in enumerate(codes, 1):
        if code in done:
            continue
        print("[%d/%d] fetch %s" % (i, len(codes), code), flush=True)
        obj = fetch_trends(code)
        if obj:
            done.add(code)
            if code in failed:
                failed.remove(code)
        else:
            if code not in failed:
                failed.append(code)
        with open(PROGRESS, "w", encoding="utf-8") as f:
            json.dump({"done": sorted(done), "failed": failed}, f, ensure_ascii=False, indent=2)
        time.sleep(2 + random.uniform(0, 1))

    # 汇总
    out = {
        "meta": {
            "generatedAt": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
            "source": "东方财富 trends2 ndays=5 每日 09:30 首根",
            "mode": "backfill",
            "note": "09:30 首根为集合竞价成交结果；量为手，额为元；非9:25原始盘口快照，用于复盘方向校验。",
            "unmatchedBid": "not_available",
            "sector": "优先池内 sector；缺失不硬造",
            "targets": [{"auctionDate": a, "signalDate": s} for a, s in targets],
        },
        "dates": {},
    }

    for auction_date, signal in targets:
        pool = {str(p.get("code")).zfill(6): p for p in pools.get(signal, [])}
        items = []
        missing = []
        for code, p in pool.items():
            cache = os.path.join(CACHE_DIR, code + ".json")
            if not os.path.exists(cache):
                missing.append(code)
                continue
            try:
                with open(cache, "r", encoding="utf-8") as f:
                    obj = json.load(f)
                trends = ((obj.get("data") or {}).get("trends") or [])
            except Exception:
                missing.append(code)
                continue

            line = None
            for t in trends:
                if t.startswith(auction_date + " 09:30"):
                    line = t
                    break
            if not line:
                missing.append(code)
                continue
            parts = line.split(",")
            if len(parts) < 7:
                missing.append(code)
                continue
            auc_price = float_num(parts[2])
            vol_lots = float_num(parts[5])
            amt = float_num(parts[6])
            if auc_price is None or vol_lots is None or amt is None or auc_price <= 0:
                missing.append(code)
                continue
            items.append(build_item(p, auc_price, vol_lots, amt, sector_map if auction_date == "2026-12-04" else {}))

        # 板块梯队：仅统计有 sector 的
        ladder = {}
        for it in items:
            s = it.get("sector")
            if s:
                ladder[s] = ladder.get(s, 0) + 1
        ladder_sorted = sorted(ladder.items(), key=lambda kv: (-kv[1], kv[0]))[:15]

        out["dates"][auction_date] = {
            "auctionDate": auction_date,
            "signalDate": signal,
            "poolCount": len(pool),
            "itemCount": len(items),
            "missingCount": len(missing),
            "missingCodes": missing[:50],
            "sectorLadder": [{"sector": k, "count": v} for k, v in ladder_sorted],
            "items": items,
        }
        path = os.path.join(OUT_DIR, "auction-backfill-%s.json" % auction_date.replace("-", ""))
        with open(path, "w", encoding="utf-8") as f:
            json.dump(out["dates"][auction_date], f, ensure_ascii=False, indent=2)
        print("write %s items=%d missing=%d" % (path, len(items), len(missing)), flush=True)

    combined = os.path.join(ROOT, "data", "auction-backfill-20261130-20261204.json")
    out["meta"]["doneCodes"] = len(done)
    out["meta"]["failedCodes"] = failed
    with open(combined, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=2)
    print("write %s" % combined, flush=True)
    print("DONE done=%d failed=%d" % (len(done), len(failed)), flush=True)


if __name__ == "__main__":
    main()
