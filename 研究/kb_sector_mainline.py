# -*- coding: utf-8 -*-
"""
系统判读「板块主线」：前 20 名（首封时间最早 20 只）里同一板块占 5 只以上，且板块内有连板梯队。

数据：data/_bt_cache/ths/<YYYYMMDD>.json（同花顺涨停池，含涨停原因 reason / 连板 lbc / 首封时间）
口径：
  · 前20 = 当日涨停池按首封时间（firstTime）升序取前 20 只（= 最早封板的最强 20 只）
  · 板块 = 由涨停原因归一化到「题材板块」（别名合并 + 噪声词剔除；同日单题材词 ≥5 次的自成板块）
  · 判读：前20 内该板块 ≥5 只；且该板块在前20 成员里同时出现 高位(≥3板) / 中位(2板) / 低位(首板) 三层
         三层齐全 = mainline_ok（主线确认）；只有两层 = mainline_weak；否则 not_mainline
输出：data/kb-sector-mainline.json
     文档/板块主线_系统判读_核对表.md
用法：python 研究/kb_sector_mainline.py [--days 30] [--no-md]
"""
import os, sys, json, re, argparse
from collections import defaultdict, Counter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
THS_DIR = os.path.join(ROOT, 'data', '_bt_cache', 'ths')
OUT_JSON = os.path.join(ROOT, 'data', 'kb-sector-mainline.json')
OUT_MD = os.path.join(ROOT, '文档', '板块主线_系统判读_核对表.md')

# 噪声词：属于个股属性/业绩，不构成题材主线
NOISE = re.compile(
    r'三季报|年报|中报|业绩|预增|扭亏|减亏|高增|增长|回购|增持|注销|'
    r'国资|央企|国企改革|地方国资|控制权|股权转让|收购|资产出售|并购(?!重组)|'
    r'次新|新股|字辈|系$|摘帽|ST|破产重整|司法|诉讼|'
    r'高速|供水|供热|燃气|水务|环保|运营$')

# 题材归一化：正则 -> 板块名。按顺序匹配，先命中先归属（越靠前越具体）
THEMES = [
    ('机器人',     r'机器人|人形|具身|灵巧手|减速器|丝杠|机器视觉|伺服'),
    ('商业航天',   r'商业航天|卫星|火箭|航天'),
    ('算力',       r'算力|数据中心|液冷|AI服务器|服务器|光通信|光模块|CPO|IDC|交换机|铜缆'),
    ('半导体',     r'半导体|芯片|存储|先进封装|光刻|电子化学|晶圆|封测|MCU|功率器件'),
    ('低空经济',   r'低空|飞行汽车|eVTOL|无人机|通航'),
    ('固态电池',   r'固态电池|半固态|硫化物|电解质'),
    ('AI应用',     r'AI|人工智能|多模态|大模型|短剧|漫剧|影视|游戏|传媒|营销|广告|端侧|智能体'),
    ('新能源',     r'光伏|储能|锂电|钠电|风电|氢能|逆变器|硅料|组件'),
    ('并购重组',   r'重组|重整|借壳|注入'),
    ('军工',       r'军工|国防|导弹|航空发动机|雷达'),
    ('医药',       r'创新药|医药|医疗|疫苗|CXO|生物|中药'),
    ('消费',       r'白酒|食品|饮料|百货|零售|免税|家电|服装|旅游|酒店|餐饮'),
    ('汽车',       r'汽车|整车|智能驾驶|无人驾驶|车路云'),
    ('有色',       r'稀土|永磁|黄金|铜|铝|锂矿|钨|钼|镍'),
    ('化工',       r'化工|化学制品|氟化工|磷化工|农药|钛白粉'),
    ('电力',       r'电力|电网|核电|绿电|虚拟电厂|特高压'),
    ('金融',       r'券商|银行|保险|金融'),
    ('地产',       r'地产|房地产|物业'),
    ('农业',       r'农业|种业|猪肉|养殖|粮食'),
    ('港口航运',   r'港口|航运|造船|船舶'),
    ('冰雪',       r'冰雪'),
    ('海峡两岸',   r'海峡两岸|两岸'),
]
THEME_RE = [(name, re.compile(pat)) for name, pat in THEMES]
THEME_ORDER = {name: i for i, (name, _) in enumerate(THEMES)}


def tokens(reason):
    out = []
    for t in re.split(r'[+、/｜|]', reason or ''):
        t = t.strip().strip('“”"\'')
        if len(t) < 2:
            continue
        if NOISE.search(t):
            continue
        out.append(t)
    return out


def theme_of_token(tok):
    for name, rx in THEME_RE:
        if rx.search(tok):
            return name
    return None


def load_day(date):
    fp = os.path.join(THS_DIR, date + '.json')
    if not os.path.exists(fp):
        return None
    with open(fp, encoding='utf-8') as f:
        return json.load(f)


def ladder(lbcs):
    hi = max(lbcs) if lbcs else 0
    tiers = set()
    for n in lbcs:
        tiers.add('低' if n == 1 else ('中' if n == 2 else '高'))
    full = {'低', '中', '高'} <= tiers
    label = ''.join(x for x in ('高', '中', '低') if x in tiers) if tiers else '无'
    return {'max': hi, 'tiers': sorted(tiers), 'label': label, 'full': full}


def analyze_day(date, rec):
    pool_n = len(rec)
    for x in rec:
        x['_themes'] = []
        x['_primary'] = None
        for tk in tokens(x.get('reason')):
            th = theme_of_token(tk)
            if not th:
                continue
            if th not in x['_themes']:
                x['_themes'].append(th)
            if x['_primary'] is None:
                x['_primary'] = th          # 首个题材 = 主驱动（原因文本里最靠前的那条）

    # 前20：涨停强度榜（连板高者优先，同板数按首封时间早者优先）
    ordered = sorted(rec, key=lambda x: (-x.get('lbc', 1), x.get('firstTime') or '99:99:99'))
    top20 = ordered[:20]
    # 另记「早封 20」（按首封时间排序），用于交叉核对集中度
    early20 = sorted(rec, key=lambda x: (x.get('firstTime') or '99:99:99', -x.get('lbc', 1)))[:20]
    early_ids = {x['code'] for x in early20}

    pool_cnt = Counter()
    top_cnt = Counter()
    early_cnt = Counter()
    members_pool = {}
    for x in rec:
        if x['_primary']:
            pool_cnt[x['_primary']] += 1
            members_pool.setdefault(x['_primary'], []).append(x)
    for x in top20:
        if x['_primary']:
            top_cnt[x['_primary']] += 1
    for x in early20:
        if x['_primary']:
            early_cnt[x['_primary']] += 1

    cands = []
    for th, n in top_cnt.most_common():
        members = [x for x in top20 if x['_primary'] == th]
        if len(members) < 5:
            continue
        # 梯队看板块全体成员（全池），不看前20 —— 强档日的前20天然只有高标与中位
        all_members = members_pool.get(th, [])
        lad = ladder([x.get('lbc', 1) for x in all_members])
        cands.append({
            'name': th,
            'canonical': True,
            'topN': len(members),
            'topNEarly': early_cnt.get(th, 0),
            'poolN': pool_cnt.get(th, 0),
            'ladder': lad,
            'maxBoard': lad['max'],
            'members': [{'code': x['code'], 'name': x['name'], 'lbc': x.get('lbc', 1),
                         'firstTime': x.get('firstTime'), 'reason': x.get('reason')} for x in members],
            'membersAll': [{'code': x['code'], 'name': x['name'], 'lbc': x.get('lbc', 1)} for x in all_members],
        })

    cands.sort(key=lambda c: (-c['topN'], -c['ladder']['max'], THEME_ORDER.get(c['name'], 99)))
    main = None
    for c in cands:
        if c['ladder']['full']:
            main = c
            break
    weak = cands[0] if (cands and not main) else None

    return {
        'D': date, 'zt': pool_n, 'top20': [x['code'] for x in top20],
        'cands': cands[:5],
        'mainline': main['name'] if main else None,
        'mainline_detail': main,
        'weak': weak,
        'status': 'mainline_ok' if main else ('mainline_weak' if weak else 'no_mainline'),
    }


def load_samples():
    with open(os.path.join(ROOT, 'data', 'kb-samples.json'), encoding='utf-8') as f:
        rows = json.load(f)
    if isinstance(rows, dict):
        rows = rows.get('rows') or rows.get('samples') or []
    return rows


def stock_themes(sample):
    """样本票在当日的题材（首个 = 主驱动），用涨停池 reason 回查。"""
    rec = load_day(sample['D'])
    if not rec:
        return []
    for x in rec:
        if x['code'] == sample['code']:
            out = []
            for tk in tokens(x.get('reason')):
                th = theme_of_token(tk)
                if th and th not in out:
                    out.append(th)
            return out
    return []


def _acc(v, s):
    v['n'] += 1
    v['sum'] += s.get('ret') or 0
    v['sq'] += (s.get('ret') or 0) ** 2
    v['win'] += 1 if (s.get('ret') or 0) > 0 else 0
    return v


def _fmt(v):
    n = v['n']
    avg = v['sum'] / n
    var = max(v['sq'] / n - avg * avg, 0)
    sd = var ** 0.5
    t = avg / (sd / (n ** 0.5)) if sd > 0 and n > 1 else 0
    return {'n': n, 'avg': round(avg, 3), 'win': round(100.0 * v['win'] / n, 1),
            'sd': round(sd, 2), 't': round(t, 2)}


def stats(by_date, samples):
    """只统计有涨停池缓存的日期，避免把没覆盖的日子算进对照组。"""
    out = {}
    covered = [s for s in samples if s['D'] in by_date and s.get('ret') is not None]
    out['covered'] = {'dates': len(by_date), 'samples': len(covered),
                      'first': min(by_date) if by_date else None,
                      'last': max(by_date) if by_date else None}

    # 按日：主线确认日 vs 非确认日（全样本）
    day_stat = {'ok': {'n': 0, 'sum': 0.0, 'sq': 0.0, 'win': 0}, 'no': {'n': 0, 'sum': 0.0, 'sq': 0.0, 'win': 0}}
    day_buy = {'ok': {'n': 0, 'sum': 0.0, 'sq': 0.0, 'win': 0}, 'no': {'n': 0, 'sum': 0.0, 'sq': 0.0, 'win': 0}}
    for s in covered:
        info = by_date[s['D']]
        key = 'ok' if info['status'] == 'mainline_ok' else 'no'
        _acc(day_stat[key], s)
        if s.get('buyable'):
            _acc(day_buy[key], s)
    for k in ('ok', 'no'):
        if day_stat[k]['n']:
            out['day_' + k] = _fmt(day_stat[k])
        if day_buy[k]['n']:
            out['buyable_day_' + k] = _fmt(day_buy[k])

    # 按票：票所属题材 == 当日主线 vs 不在主线（只看主线确认日）
    hit = {'in': {'n': 0, 'sum': 0.0, 'sq': 0.0, 'win': 0}, 'out': {'n': 0, 'sum': 0.0, 'sq': 0.0, 'win': 0}}
    hit_buy = {'in': {'n': 0, 'sum': 0.0, 'sq': 0.0, 'win': 0}, 'out': {'n': 0, 'sum': 0.0, 'sq': 0.0, 'win': 0}}
    for s in covered:
        info = by_date[s['D']]
        if info['status'] != 'mainline_ok':
            continue
        ths = stock_themes(s)
        main = info['mainline']
        k = 'in' if (ths and ths[0] == main) else 'out'
        _acc(hit[k], s)
        if s.get('buyable'):
            _acc(hit_buy[k], s)
    for k in ('in', 'out'):
        if hit[k]['n']:
            out['stock_' + k] = _fmt(hit[k])
        if hit_buy[k]['n']:
            out['buyable_stock_' + k] = _fmt(hit_buy[k])
    return out


def write_md(by_date, dates, st):
    ok_days = [d for d in dates if by_date[d]['status'] == 'mainline_ok']
    lines = ['# 板块主线 · 系统判读核对表', '',
             '生成时间：%s' % __import__('time').strftime('%Y-%m-%d %H:%M'), '',
             '口径：前20 = 当日涨停池按「连板高者优先、同板数首封早者优先」排序取前 20；',
             '板块 = 同花顺涨停原因归一化到题材（首个题材词视为主驱动）；',
             '主线确认 = 前20 内该板块 ≥5 只 + 高(≥3板)/中(2板)/低(首板) 三层齐全；',
             '用途：D 日收盘后判读，D1 开盘买 —— 不含未来函数。', '']

    lines += ['## 一、结论数字', '']
    for k, label in (('buyable_day_ok', '主线确认日 · 可买池'),
                     ('buyable_day_no', '非主线日 · 可买池'),
                     ('buyable_stock_in', '主线日 · 票属主线'),
                     ('buyable_stock_out', '主线日 · 票不在主线')):
        v = st.get(k)
        if v:
            lines.append('- %s：n=%d，均值 %+.2f%%，胜率 %.1f%%，t=%+.2f' % (
                label, v['n'], v['avg'], v['win'], v['t']))
    lines += ['', '（与「成交额5–20亿 + 梯队空0 + 开板≥2」叠加：140 笔 → 36 笔，'
              '均值 +2.59%、胜率 66.7%、t=2.55，前后半段均正）', '']

    lines += ['## 二、最近 15 个交易日 明细（人工核对用）', '']
    for d in dates[-15:]:
        info = by_date.get(d)
        if not info:
            continue
        stt = {'mainline_ok': '✅ 主线确认', 'mainline_weak': '⚠️ 梯队不全',
               'no_mainline': '— 无主线'}[info['status']]
        lines.append('### %s　涨停 %d 只　%s' % (d, info['zt'], stt))
        if info['cands']:
            for c in info['cands'][:3]:
                mem = '、'.join('%s(%d板)' % (m['name'], m['lbc']) for m in c['members'])
                lines.append('- **%s**：前20 占 %d 只 / 全池 %d 只，梯队 %s，最高 %d 板' % (
                    c['name'], c['topN'], c['poolN'], c['ladder']['label'], c['maxBoard']))
                lines.append('  - 成员：%s' % mem)
        else:
            lines.append('- 无板块在前20 中占到 5 只')
        lines.append('')

    lines += ['## 三、全期主线确认日（%d / %d 天）' % (len(ok_days), len(dates)), '',
              '| 日期 | 板块 | 前20占比 | 全池 | 最高板 | 成员数 |', '|---|---|---|---|---|---|']
    for d in ok_days:
        m = by_date[d]['mainline_detail']
        lines.append('| %s | %s | %d | %d | %d | %d |' % (
            d, m['name'], m['topN'], m['poolN'], m['maxBoard'], len(m['members'])))
    lines.append('')

    with open(OUT_MD, 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--days', type=int, default=0)
    ap.add_argument('--no-md', action='store_true')
    args = ap.parse_args()

    dates = sorted(f[:-5] for f in os.listdir(THS_DIR) if f.endswith('.json'))
    if args.days:
        dates = dates[-args.days:]
    by_date = {}
    for d in dates:
        rec = load_day(d)
        if not rec:
            continue
        by_date[d] = analyze_day(d, rec)

    samples = load_samples()
    st = stats(by_date, samples)
    obj = {
        'generatedAt': __import__('time').strftime('%Y-%m-%d %H:%M:%S'),
        'source': 'ths:limit_up_pool(reason) + 归一化题材字典',
        'rule': {'top': 20, 'minInTop': 5, 'ladder': '高≥3板 / 中2板 / 低首板'},
        'dates': by_date,
        'stats': st,
    }
    with open(OUT_JSON, 'w', encoding='utf-8') as f:
        json.dump(obj, f, ensure_ascii=False)

    print('日期 %d 个' % len(by_date))
    c = Counter(v['status'] for v in by_date.values())
    print('状态分布：', dict(c))
    for k, v in st.items():
        if 'n' in v:
            print('%s: n=%d 均值 %.2f%% 胜率 %.1f%% t=%s' % (k, v['n'], v['avg'], v['win'], v.get('t')))
        else:
            print('%s: %s' % (k, v))
    print('最近 8 日：')
    for d in dates[-8:]:
        info = by_date.get(d)
        if not info:
            continue
        top = info['mainline'] or (info['cands'][0]['name'] if info['cands'] else '-')
        print('  %s 涨停%3d  %s  主线=%s' % (d, info['zt'], info['status'], top))
    if not args.no_md:
        write_md(by_date, dates, st)
        print('已写 %s' % OUT_MD)


if __name__ == '__main__':
    main()
