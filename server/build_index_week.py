import json
import os
os.environ["PATH"] = r"D:\B1ceee\pg\pgsql\bin;" + os.environ.get("PATH", "")
import psycopg

conn = psycopg.connect(host="127.0.0.1", port=5433, dbname="xiaobing", user="postgres", password="")
with conn.cursor() as cur:
    cur.execute("""
        select trade_date, o, c, h, l, volume, amount
        from daily_bars
        where code = 'sz.000001'
          and trade_date between date '2026-05-01' and date '2026-12-04'
        order by trade_date
    """)
    rows = cur.fetchall()
conn.close()

out = []
for d, o, c, h, l, v, a in rows:
    out.append([str(d), float(o), float(c), float(h), float(l), int(float(v)), float(a)])

with open("data/index-week.json", "w", encoding="utf-8") as fh:
    json.dump(out, fh, ensure_ascii=False)
print("index rows", len(out), "first", out[0][0] if out else None, "last", out[-1][0] if out else None)
