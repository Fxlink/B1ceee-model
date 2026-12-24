import json, collections
d = json.load(open("data/_live_senti.json", encoding="utf-8"))
h = d.get("history") or []
print("记录数", len(h), "日期范围", h[0].get("date"), "→", h[-1].get("date"))
keys = ["limitUp","broken","limitDown","brokenRate","maxBoards","multiBoards","oneWord","bigLoss","skyGround","earthSky",
        "marketAmount","leader","leaderAlive","leaderOverlap","nextPremium","nextPromote","boardDist","dtBoardDist",
        "dtMaxBoard","aKillStop","aKillPool","aKillCodes","tenDayTop10","ztCodes","dtCodes"]
print("\n字段 有值/总  (null或缺失)")
for k in keys:
    got = sum(1 for x in h if x.get(k) is not None and x.get(k) != [] and x.get(k) != {})
    print("%-14s %3d/%3d" % (k, got, len(h)))
print("\nsource 分布", collections.Counter(x.get("source") or "(空)" for x in h))
print("\n最后8天概览:")
for x in h[-8:]:
    print(x.get("date"), "涨停", x.get("limitUp"), "炸", x.get("broken"), "跌停", x.get("limitDown"),
          "最高", x.get("maxBoards"), "连板", x.get("multiBoards"), "一字", x.get("oneWord"),
          "大面", x.get("bigLoss"), "天地", x.get("skyGround"), "地天", x.get("earthSky"),
          "领涨", (x.get("leader") or {}).get("code"), "十日榜", len(x.get("tenDayTop10") or []),
          "A杀", x.get("aKillStop"), "/", x.get("aKillPool"), x.get("source"))
