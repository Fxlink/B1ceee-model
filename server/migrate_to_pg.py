"""
把现有 JSON 数据迁到 PostgreSQL（幂等，可重复跑）。
用法：python server/migrate_to_pg.py [--dry-run]

迁移内容：
  data/live/holdings.json                 -> holdings 表
  data/live/auto-track/<日期>.json        -> auto_track 表（整日 JSON 原样存）
  data/live/minute/<日期>/<代码>.json     -> minute_bars 表（跨月自动建分区）

迁移不改动原 JSON 文件，随时可以回退。
"""
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'server'))

import pg_store  # noqa: E402

LIVE = os.path.join(ROOT, 'data', 'live')


def load_json(path):
    with open(path, 'r', encoding='utf-8') as f:
        return json.load(f)


def migrate_holdings(dry=False):
    p = os.path.join(LIVE, 'holdings.json')
    if not os.path.exists(p):
        print('持仓：没有 holdings.json，跳过')
        return 0
    doc = load_json(p)
    rows = doc.get('holdings') or []
    print(f'持仓：读到 {len(rows)} 条')
    if not dry and rows:
        pg_store.holdings_set(doc)
        print(f'持仓：已写入 {len(rows)} 条')
    return len(rows)


def migrate_auto_track(dry=False):
    d = os.path.join(LIVE, 'auto-track')
    if not os.path.isdir(d):
        print('账本：没有 auto-track 目录，跳过')
        return 0
    n = 0
    for fn in sorted(os.listdir(d)):
        if not fn.endswith('.json'):
            continue
        p = os.path.join(d, fn)
        try:
            doc = load_json(p)
        except Exception as e:
            print(f'账本：{fn} 解析失败，跳过（{e}）')
            continue
        day = str(doc.get('date') or fn.split('.')[0]).replace('-', '')[:8]
        if len(day) != 8:
            continue
        if not dry:
            pg_store.auto_track_set(day, doc)
        n += 1
        print(f'账本：{day} {"预览" if dry else "已写入"}（{(doc.get("records") or []) and len(doc.get("records"))} 条）')
    return n


def migrate_minute(dry=False):
    base = os.path.join(LIVE, 'minute')
    if not os.path.isdir(base):
        print('分时：没有 minute 目录，跳过')
        return 0, 0
    files = 0
    bars = 0
    for day in sorted(os.listdir(base)):
        dd = os.path.join(base, day)
        if not os.path.isdir(dd) or len(day) != 8:
            continue
        for fn in sorted(os.listdir(dd)):
            if not fn.endswith('.json'):
                continue
            p = os.path.join(dd, fn)
            try:
                doc = load_json(p)
            except Exception as e:
                print(f'分时：{day}/{fn} 解析失败，跳过（{e}）')
                continue
            b = doc.get('bars') or []
            files += 1
            bars += len(b)
            if not dry and b:
                pg_store.minute_put(fn[:-5], day, b)
            print(f'分时：{day}/{fn} {len(b)} 根 {"预览" if dry else "已写入"}')
    return files, bars


def main():
    dry = '--dry-run' in sys.argv
    print('目标库：' + pg_store.dsn())
    print('模式：' + ('预览（不写库）' if dry else '写入'))
    if not dry:
        pg_store.ensure_schema()
        print('结构：schema.sql 已执行')
    h = migrate_holdings(dry)
    a = migrate_auto_track(dry)
    f, b = migrate_minute(dry)
    print('-' * 50)
    print(f'合计：持仓 {h} 条 / 账本 {a} 天 / 分时 {f} 个文件 {b} 根')
    if not dry:
        print('库内统计：' + json.dumps(pg_store.stats(), ensure_ascii=False))


if __name__ == '__main__':
    main()
