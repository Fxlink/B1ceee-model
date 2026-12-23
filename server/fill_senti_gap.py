# -*- coding: utf-8 -*-
"""补齐 data/sentiment-history.json 的交易日缺口。

为什么要这个脚本（2026-12-01）：
  情绪序列靠「页面开着 + 15:30 后有人请求 /api/cycle」才自动补录。
  机器几天没开，序列就会缺几天（这次缺 11-24~11-30）。
  9:25 判定用的「昨日家数 / 最高板 / 环比」全部来自这个文件，
  缺口会让判定拿一周前的市场当昨天 —— 数字错、方向也可能错。

做法：按交易日历找出「最后一条记录之后、今天之前」的缺口，逐日用同花顺涨停池
（fetch_dragon_history.fetch_ths_pool，支持按日期回溯）回补，只增不改。
当日不补（未收盘，写进去就是把半天数据固化），该由 tdx_bridge 15:30 自动补录。

用法：
  python server/fill_senti_gap.py            # 补缺口
  python server/fill_senti_gap.py --dry      # 只看会补哪几天
"""
import os, sys, json, shutil, time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'server'))

OUT_FILE = os.path.join(ROOT, 'data', 'sentiment-history.json')
# v2.3.88：原来写 40，回补一天会把一年历史裁到只剩 40 条（2026-12-22 实测踩过，
# 246 条被裁成 40 条，靠 .bak1222 才救回）。与 daily-recap 的 MAX_KEEP 对齐。
KEEP_DAYS = 250


def _load():
    if not os.path.exists(OUT_FILE):
        return {'history': []}
    try:
        return json.load(open(OUT_FILE, encoding='utf-8')) or {'history': []}
    except Exception:
        return {'history': []}


def _recount_ice(hist):
    ice = 0
    for h in hist:
        ice = ice + 1 if (h.get('limitUp') or 0) < 50 else 0
        h['iceStreak'] = ice
    return ice


def _trading_days(n=40):
    """交易日历：优先指数日K，取不到退化为工作日。"""
    try:
        import tdx_bridge as T
        ds = T._index_dates(n) or []
        if ds:
            return sorted(ds)
    except Exception:
        pass
    from datetime import date, timedelta
    out, d = [], date.today() - timedelta(days=int(n * 1.5))
    while d <= date.today():
        if d.weekday() < 5:
            out.append(d.strftime('%Y%m%d'))
        d += timedelta(days=1)
    return out


def main(dry=False):
    doc = _load()
    hist = doc.get('history') or []
    if not hist:
        print('情绪序列为空，请先跑 build_sentiment_history.py')
        return 1
    hist.sort(key=lambda x: x['date'])
    last = hist[-1]['date']
    today = time.strftime('%Y%m%d')
    days = _trading_days(40)
    missing = [d for d in days if last < d < today]
    print('最后一条 %s，今天 %s，待补 %s' % (last, today, missing or '无'))
    if dry or not missing:
        return 0

    import fetch_dragon_history as F
    from build_sentiment_history import _stat_from_pool

    added = []
    for d in missing:
        try:
            total, rows = F.fetch_ths_pool(d)
            norm = F.normalize(d, rows)
            if not norm:
                print('  %s 取不到涨停池，跳过' % d)
                continue
            row = {'date': d}
            row.update(_stat_from_pool(norm))
            row['source'] = 'ths-gapfill'
            hist = [h for h in hist if h['date'] != d] + [row]
            added.append((d, row['limitUp'], row['maxBoards'], row['multiBoards']))
            print('  %s 涨停 %d 最高 %d 板 连板 %d（api total %d）'
                  % (d, row['limitUp'], row['maxBoards'], row['multiBoards'], total))
            time.sleep(0.4)
        except Exception as e:
            print('  %s 失败：%s' % (d, e))

    if not added:
        print('没有补进任何一天')
        return 1

    hist.sort(key=lambda x: x['date'])
    # 上限保护：只有超出 KEEP_DAYS 才裁，避免「补一天、裁掉一年」
    if len(hist) > KEEP_DAYS:
        hist = hist[-KEEP_DAYS:]
    ice = _recount_ice(hist)
    shutil.copyfile(OUT_FILE, OUT_FILE + '.bak')
    doc['history'] = hist
    doc['iceStreak'] = ice
    doc['generatedAt'] = time.strftime('%Y-%m-%d %H:%M:%S')
    json.dump(doc, open(OUT_FILE, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    print('已补 %d 天，写入 %s（备份 .bak），当前冰点连续 %d 日' % (len(added), OUT_FILE, ice))
    return 0


if __name__ == '__main__':
    sys.exit(main('--dry' in sys.argv))
