# -*- coding: utf-8 -*-
"""清理 sentiment-history.json 里的周末/节假日「幻影记录」。

背景（2026-12-15）：
  采集器在周末/节假日仍能拿到上一交易日的涨停/跌停/炸板快照，但日期按当天本地
  日期落盘，写成了「周六/周日的情绪记录」，且与相邻周末日期两两重复
  （1205 周六、1206 周日同一条；1212 周六、1213 周日同一条）。这些记录不是真实
  交易日的情绪，会被周期判定当成「昨天」，造成家数/最高板/环比失真。

做法：
  1) 按日期解析星期，删除落在周六、周日的记录；
  2) 重新排序、重算冰点连续天数、保留最近 40 条；
  3) 写入前先备份 .bak-weekend。

注意：本脚本只清周末。法定节假日（工作日但休市）若也落了幻影记录，
需结合 is_trade_day() 的指数日K/快照时间戳另行核对，不在此脚本默认范围。

用法：
  python server/cleanup_weekend_records.py          # 干跑，只列会删哪些
  python server/cleanup_weekend_records.py --apply  # 真正写入
"""
import os, sys, json, shutil, time
from datetime import datetime

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'server'))
import tdx_bridge as B  # noqa: E402

OUT_FILE = B.SENTI_HIST
KEEP_DAYS = 40


def _is_weekend(date_str):
    try:
        dt = datetime.strptime(str(date_str), '%Y%m%d')
        return dt.weekday() >= 5
    except Exception:
        return False


def main():
    apply = '--apply' in sys.argv
    if not os.path.exists(OUT_FILE):
        print('历史文件不存在：%s' % OUT_FILE)
        return 1

    with open(OUT_FILE, encoding='utf-8') as f:
        data = json.load(f) or {}
    hist = data.get('history') or []

    dropped = []
    kept = []
    for h in hist:
        d = h.get('date')
        if _is_weekend(d):
            dropped.append((d, h.get('limitUp'), h.get('maxBoards'),
                            (h.get('leader') or {}).get('code')))
        else:
            kept.append(h)

    kept.sort(key=lambda x: x.get('date') or '')
    kept = kept[-KEEP_DAYS:]

    # 重算冰点连续天数（与 fill_senti_gap 同口径：涨停 <50 记冰点）
    ice = 0
    for h in kept:
        ice = ice + 1 if (h.get('limitUp') or 0) < 50 else 0
        h['iceStreak'] = ice

    print('共 %d 条，删除周末幻影 %d 条，保留 %d 条' % (len(hist), len(dropped), len(kept)))
    for d, zt, mx, leader in dropped:
        print('  删除 %s（涨停 %s 最高 %s 板 领涨 %s）' % (d, zt, mx, leader or '-'))

    if not apply:
        print('\n干跑模式，未写入。确认后加 --apply。')
        return 0

    if not dropped:
        print('没有需要删除的记录。')
        return 0

    shutil.copyfile(OUT_FILE, OUT_FILE + '.bak-weekend')
    data['history'] = kept
    data['iceStreak'] = ice
    data['generatedAt'] = time.strftime('%Y-%m-%d %H:%M:%S')
    tmp = OUT_FILE + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    os.replace(tmp, OUT_FILE)
    print('已写入 %s（备份 .bak-weekend），当前冰点连续 %d 日' % (OUT_FILE, ice))
    return 0


if __name__ == '__main__':
    sys.exit(main())
