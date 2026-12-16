# -*- coding: utf-8 -*-
"""report_coverage.py —— 情绪历史字段覆盖率报表（Markdown，直接贴进台账）

只看实际落盘的数据，不推断。用途：每次重建/回填后重跑一次，确认「教材要的字段
到底有没有、从哪天起有」，避免台账里的覆盖率变成手写的过期数字。

跑法：python server/report_coverage.py [--md 文档/_覆盖率.md] [--tail 10]
"""
import argparse
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import tdx_bridge as B  # noqa: E402

import json  # noqa: E402

FIELDS = [
    ('limitUp', '涨停家数'), ('broken', '炸板家数'), ('limitDown', '跌停家数'),
    ('brokenRate', '炸板率'), ('maxBoards', '最高板'), ('multiBoards', '连板家数'),
    ('oneWord', '一字板'), ('bigLoss', '大面'), ('skyGround', '天地板'), ('earthSky', '地天板'),
    ('boardDist', '涨停身位分布'), ('dtBoardDist', '跌停身位分布'), ('dtMaxBoard', '跌停最高身位'),
    ('leader', '领涨'), ('leaderAlive', '领涨存活'), ('leaderOverlap', '领涨重合'),
    ('nextPremium', '次日开盘溢价'), ('nextPromote', '晋级率'),
    ('tenDayTop10', '十日涨幅榜'), ('aKillStop', 'A杀止跌'), ('aKillPool', 'A杀在途'),
    ('marketVolume', '两市成交量'), ('marketAmount', '两市成交额（元）'),
    ('indexPct', '上证涨跌幅%'), ('advCount', '上涨家数'), ('decCount', '下跌家数'),
    ('flatCount', '平盘家数'), ('breadthTotal', '涨跌统计家数'),
    ('sectorZt', '涨停板块分布（行业二级）'), ('sectorDt', '跌停板块分布（行业二级）'),
    ('nextGapUpRate', '次日竞价高开占比%'), ('leaderNextGap', '领涨次日竞价高开%'),
    ('leaderPct', '领涨次日涨跌幅%'),
    ('ztCodes', '涨停名单'), ('dtCodes', '跌停名单'),
]


def has(v):
    return v is not None and v != [] and v != {}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--md', default='')
    ap.add_argument('--file', default='', help='直接指定情绪历史 json（默认用线上 data/sentiment-history.json）')
    ap.add_argument('--tail', type=int, default=10)
    args = ap.parse_args()

    path = args.file or B.SENTI_HIST
    data = json.load(open(path, encoding='utf-8')) or {}
    hist = sorted(data.get('history') or [], key=lambda x: x.get('date') or '')
    total = len(hist)
    lines = []
    lines.append('统计口径：`data/sentiment-history.json` 全部 %d 条记录（%s ~ %s），'
                 '「有值」＝非 null 且非空数组/对象。'
                 % (total, hist[0]['date'] if hist else '-', hist[-1]['date'] if hist else '-'))
    lines.append('')
    lines.append('| 字段 | 含义 | 有值 | 覆盖率 | 最早有值日 |')
    lines.append('| --- | --- | --- | --- | --- |')
    for k, name in FIELDS:
        got = [h for h in hist if has(h.get(k))]
        first = got[0]['date'] if got else '—'
        pct = ('%.0f%%' % (len(got) / total * 100)) if total else '—'
        lines.append('| `%s` | %s | %d/%d | %s | %s |' % (k, name, len(got), total, pct, first))

    tail = hist[-args.tail:]
    if tail:
        lines.append('')
        lines.append('最近 %d 个交易日实况：' % len(tail))
        lines.append('')
        lines.append('| 日期 | 涨停 | 炸板 | 炸板率 | 跌停 | 最高板 | 连板 | 一字 | 大面 | 天地 | 地天 | 溢价 | 晋级 | 量(亿股) | 成交额(亿) | 指数% | 涨/跌 | 竞价高开% | 板块Top1 | 来源 |')
        lines.append('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |')
        for h in tail:
            amt = h.get('marketAmount')
            amt = ('%.0f' % (amt / 1e8)) if isinstance(amt, (int, float)) else '—'
            ad = h.get('advCount'); dd = h.get('decCount')
            ad = ('%s/%s' % (ad, dd)) if ad is not None else '—'
            top1 = (h.get('sectorTop') or [[None, None]])[0]
            top1 = ('%s %s' % (top1[0], top1[1])) if top1 and top1[0] else '—'
            lines.append('| %s | %s | %s | %s | %s | %s | %s | %s | %s | %s | %s | %s | %s | %s | %s | %s | %s | %s | %s | %s |' % (
                h.get('date'), h.get('limitUp'), h.get('broken'), h.get('brokenRate'),
                h.get('limitDown'), h.get('maxBoards'), h.get('multiBoards'), h.get('oneWord'),
                h.get('bigLoss'), h.get('skyGround'), h.get('earthSky'), h.get('nextPremium'),
                h.get('nextPromote'), h.get('marketVolume'), amt,
                h.get('indexPct') if h.get('indexPct') is not None else '—', ad,
                h.get('nextGapUpRate') if h.get('nextGapUpRate') is not None else '—',
                top1, h.get('source') or '—'))

    md = '\n'.join(lines)
    print(md)
    if args.md:
        with open(args.md, 'w', encoding='utf-8') as f:
            f.write(md + '\n')
        print('\n已写 %s' % args.md)


if __name__ == '__main__':
    main()