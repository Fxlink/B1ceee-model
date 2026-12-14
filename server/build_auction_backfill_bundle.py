# -*- coding: utf-8 -*-
"""把 11/30、12/2、12/3、12/4 的竞价数据合并成一份窗口包 + CSV。"""
import csv
import json
import os
from datetime import datetime

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LIVE = os.path.join(ROOT, "data", "live")
OUT_JSON = os.path.join(ROOT, "data", "auction-backfill-20261130-20261204.json")
OUT_CSV = os.path.join(ROOT, "data", "auction-backfill-20261130-20261204.csv")
THS = os.path.join(ROOT, "data", "_bt_cache", "ths", "20261130.json")


def load(p):
    with open(p, "r", encoding="utf-8") as f:
        return json.load(f)


def main():
    ths = {}
    if os.path.exists(THS):
        try:
            for x in load(THS):
                code = str(x.get("code", "")).zfill(6)
                ths[code] = {
                    "thsReason": x.get("reason"),
                    "thsType": x.get("type"),
                    "firstTime": x.get("firstTime"),
                    "lastTime": x.get("lastTime"),
                    "breakCount": x.get("breakCount"),
                }
        except Exception:
            pass

    d1130 = load(os.path.join(LIVE, "auction-backfill-20261130.json"))
    for x in d1130["items"]:
        x.update(ths.get(x["code"], {}))
        x["auctionExact"] = True
        x["auctionProxy"] = None
    with open(os.path.join(LIVE, "auction-backfill-20261130.json"), "w", encoding="utf-8") as f:
        json.dump(d1130, f, ensure_ascii=False, indent=2)

    d1202 = load(os.path.join(LIVE, "auction-backfill-20261202.json"))
    d1204 = load(os.path.join(LIVE, "auction-backfill-20261204.json"))
    d1203 = load(os.path.join(LIVE, "auction-20261203.json"))
    s1203 = {
        "date": "2026-12-03", "count": len(d1203.get("items", [])),
        "okCount": len(d1203.get("items", [])), "source": "live_snapshot_20261203",
        "method": "原始竞价快照（9:25盘口，含bid1Vol）",
        "items": d1203.get("items", []),
    }

    days = []
    for d in [d1130, d1202, s1203, d1204]:
        day = {
            "date": d["date"], "count": d.get("count"), "okCount": d.get("okCount"),
            "source": d.get("source"), "method": d.get("method"),
            "items": d.get("items", []),
        }
        days.append(day)

    bundle = {
        "window": {"start": "2026-11-30", "end": "2026-12-04"},
        "generatedAt": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "days": days,
        "fieldNote": {
            "aucPrice": "竞价成交价；11/30为TDX 09:25逐笔原始价",
            "aucVol": "竞价量，单位手",
            "aucAmt": "竞价额，元；11/30用价*量*100还原",
            "aucTurn": "竞价换手%，aucVol*100/流通股*100",
            "amRatio": "竞价额/前一日全天成交额*100",
            "gap": "竞价价/前收-1*100",
            "bid1Vol": "9:25未匹配买量；仅12/3原始快照有，其余null",
            "sector": "行业/板块标签；缺失留空，不硬造",
        },
    }
    with open(OUT_JSON, "w", encoding="utf-8") as f:
        json.dump(bundle, f, ensure_ascii=False, indent=2)

    cols = ["date", "code", "name", "preClose", "aucPrice", "gap", "aucVol", "aucAmt",
            "aucTurn", "amRatio", "bid1Vol", "sector", "sectorSource", "lbc",
            "thsReason", "thsType", "source", "auctionExact"]
    with open(OUT_CSV, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=cols, extrasaction="ignore")
        w.writeheader()
        for day in days:
            for x in day["items"]:
                row = {k: x.get(k) for k in cols}
                row["date"] = day["date"]
                w.writerow(row)

    total = sum(len(d["items"]) for d in days)
    print("JSON", OUT_JSON, "days", len(days), "rows", total)
    print("CSV", OUT_CSV, "rows", total)
    for d in days:
        print(d["date"], d["count"], d["okCount"], d["source"])


if __name__ == "__main__":
    main()
