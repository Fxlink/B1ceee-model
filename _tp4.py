import json
b=json.load(open("data/_bt_cache/ths_blocks/20261202.json",encoding="utf-8"))
print(len(b),"boards")
for x in b[:8]:
    print("%-16s 涨停%3d 连板%3d high=%s stocks=%d 涨幅%.2f"%(x["name"],x["lu"],x["ccb"],x["high"],len(x["codes"]),x["change"] or 0))
