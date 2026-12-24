import json
a = json.load(open("data/_audit.json", encoding="utf-8"))
for r in a["rows"]:
    print("%s 实际 %2d / K %2d / 召回 %s%% 漏 %d" % (r["date"], r["real"], r["k"], r["recall"], r["miss"]))
    for m in r["miss_detail"][:8]:
        print("   ", m)
