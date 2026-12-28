#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""小冰 · 飞书群机器人推送

两种模式：
  --mode premarket   9:25 竞价后：昨日复盘 + 三派阶段 + 今日竞价 S/A 级 + 昨日四人选票
  --mode recap       收盘后：当日复盘（周期/情绪/三派/四人选票与盈亏）

设计要点：
  1) 只用标准库（urllib），服务器不需要装 requests。
  2) 数据一律走本机 127.0.0.1:8765 的既有接口，不复制任何判定逻辑——
     盘后复盘改口径时，这里自动跟着变，不会出现两套算法打架。
  3) webhook 从 data/live/feishu-webhook.txt 读，不写死在代码里。
  4) --dry 只打印不发送，便于先看文案。

用法：
  python feishu_push.py --mode premarket --dry
  python feishu_push.py --mode premarket
"""
import argparse
import json
import os
import re
import sys
import time
import urllib.request
import urllib.error

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
API = os.environ.get('XB_API', 'http://127.0.0.1:8765')
WEBHOOK_FILE = os.path.join(ROOT, 'data', 'live', 'feishu-webhook.txt')

WEEK_CN = ('一', '二', '三', '四', '五', '六', '日')


def _get(path, timeout=30):
    url = API + path
    req = urllib.request.Request(url, headers={'User-Agent': 'xiaobing-feishu/1.0'})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode('utf-8'))


def _num(v, dash='—'):
    if v is None:
        return dash
    try:
        f = float(v)
    except (TypeError, ValueError):
        return str(v)
    return ('%d' % f) if abs(f - int(f)) < 1e-9 else ('%.1f' % f)


def _pct(v, dash='—'):
    if v is None:
        return dash
    try:
        return '%+.2f%%' % float(v)
    except (TypeError, ValueError):
        return str(v)


def _amt(v, dash='—'):
    """成交额按元给，格式化成万亿/亿，别甩一长串数字给群里看。"""
    if v is None:
        return dash
    try:
        f = float(v)
    except (TypeError, ValueError):
        return str(v)
    if f >= 1e12:
        return '%.2f 万亿' % (f / 1e12)
    if f >= 1e8:
        return '%.0f 亿' % (f / 1e8)
    if f >= 1e4:
        return '%.0f 万' % (f / 1e4)
    return '%.0f' % f


def _px(v, dash='—'):
    """股价要精确到分：11.03、12.66、2.4；整数值的显示整数。"""
    if v is None:
        return dash
    try:
        f = float(v)
    except (TypeError, ValueError):
        return str(v)
    if abs(f - round(f)) < 1e-9:
        return '%d' % round(f)
    s = '%.2f' % f
    return s[:-1] if s.endswith('0') else s


def _yuan(v, dash='—'):
    """盈亏金额：万以上折成「万」，保留两位；负数带减号，正数不带加号。"""
    if v is None:
        return dash
    try:
        f = float(v)
    except (TypeError, ValueError):
        return str(v)
    sign = '-' if f < 0 else ''
    a = abs(f)
    if a >= 1e4:
        return '%s%.2f万' % (sign, a / 1e4)
    if a >= 100:
        return '%s%.0f' % (sign, a)
    return '%s%.1f' % (sign, a)


def _date_cn(d):
    d = str(d or '').replace('-', '')
    if len(d) != 8:
        return d or '—'
    try:
        t = time.strptime(d, '%Y%m%d')
        return '%d-%02d-%02d 周%s' % (t.tm_year, t.tm_mon, t.tm_mday, WEEK_CN[t.tm_wday])
    except Exception:
        return d


# ---------------- 数据取用 ----------------

def load_context(today=None, for_recap=False):
    """返回 (today, prev, recap, morning, autotrack) —— 拿不到的字段为 None，不臆造。

    for_recap=True 时 recap/autotrack 取「当日」而非「昨日」（收盘复盘用）。
    """
    ctx = {'today': today, 'prev': None, 'recap': None, 'morning': None, 'autotrack': None}
    try:
        au = _get('/api/auction').get('data') or {}
        ctx['prev'] = au.get('baseDate') or None
        if not today:
            ctx['today'] = au.get('auctionDate') or time.strftime('%Y%m%d')
        ctx['auction'] = au
    except Exception as e:
        print('[warn] /api/auction 取数失败：%s' % e, file=sys.stderr)
    today = ctx['today'] or time.strftime('%Y%m%d')
    ctx['today'] = today

    # v2.3.100：显式指定历史日期（补推/测试）时，实时 /api/auction 的 baseDate 是「今天的前一交易日」，
    # 不能当作该历史日期的「昨日」。改为从复盘 dates 序列里取该日期之前最近的一天。
    if not for_recap and today and ctx.get('prev') and str(ctx['prev']) >= str(today):
        try:
            wrap = _get('/api/recap?date=%s' % today).get('data') or {}
            ds = [str(d) for d in (wrap.get('dates') or []) if str(d) < str(today)]
            ctx['prev'] = ds[-1] if ds else None
        except Exception as e:
            print('[warn] 历史日期 prev 回退失败：%s' % e, file=sys.stderr)
            ctx['prev'] = None

    target = today if for_recap else ctx['prev']
    if target:
        ctx['recapDate'] = target
        try:
            wrap = _get('/api/recap?date=%s' % target).get('data') or {}
            rec = wrap.get('recap') or None
            # v2.3.103：服务端若回了别的日期（回退/串日），宁可不显示，也不张冠李戴
            if rec:
                rd = str(rec.get('date') or (rec.get('market') or {}).get('date') or '').replace('-', '')
                if rd and rd != str(target):
                    print('[warn] recap 日期不符（要 %s，回 %s），已丢弃' % (target, rd), file=sys.stderr)
                    rec = None
            ctx['recap'] = rec
        except Exception as e:
            print('[warn] /api/recap 取数失败：%s' % e, file=sys.stderr)
        try:
            at = (_get('/api/auto-track?date=%s' % target).get('data') or None)
            if at:
                ad_ = str(at.get('date') or '')
                if ad_ and ad_ != str(target):
                    print('[warn] auto-track 日期不符（要 %s，回 %s），已丢弃' % (target, ad_), file=sys.stderr)
                    at = None
            ctx['autotrack'] = at
        except Exception as e:
            print('[warn] /api/auto-track 取数失败：%s' % e, file=sys.stderr)

    try:
        dcn = '%s-%s-%s' % (today[:4], today[4:6], today[6:8])
        ctx['morning'] = (_get('/api/morning?date=%s' % dcn).get('data') or None)
    except Exception as e:
        print('[warn] /api/morning 取数失败：%s' % e, file=sys.stderr)
    return ctx


ST_CN = {'planned': '计划', 'holding': '持仓', 'closed': '已了结', 'skipped': '未触发'}
ACCOUNTS = [('zqnvwang', '周期女王'), ('zhuangzhu', '庄主'),
            ('lxs', '龙行刺'), ('xiaobing', '小冰同学')]
# 真正买入过的状态（v2.3.106）：卡片只列这几类，planned/skipped 一律不进。
BOUGHT_STATUS = ('holding', 'open', 'closed')

# 广度完整性门槛（v2.3.105）：全市场约 5200 只，日K没齐时情绪记录只统计到几百家。
# 低于此数说明当日涨跌家数不可信，复盘判「普跌/普涨」会失真，宁可不推。
BREADTH_MIN = 3000


def _by_strategy(autotrack):
    by = {}
    for r in ((autotrack or {}).get('records') or []):
        by.setdefault(r.get('strategy'), []).append(r)
    return by


def _plan_price(r):
    v = r.get('planPrice')
    if v is None:
        v = r.get('planLow')
    return v


def _pct_signed(v):
    if v is None:
        return ''
    try:
        return ' %+.2f%%' % float(v)
    except (TypeError, ValueError):
        return ''


def _one_pick(r):
    """一只票一行：带买卖价、结果与净盈亏（盘前/复盘共用同一口径）。"""
    head = '%s %s' % (r.get('code'), r.get('name') or '')
    st = r.get('status')
    if st == 'closed':
        bp, cp = r.get('buyPrice'), r.get('closePrice')
        seg = (' %s→%s' % (_px(bp), _px(cp, '?'))) if bp is not None else ''
        amt = r.get('pnlAmount')
        if amt is not None:
            return '%s%s %s元%s' % (head, seg, _yuan(amt), _pct_signed(r.get('pnlPct')))
        return '%s%s 已了结' % (head, seg)
    if st in ('holding', 'open'):
        seg = '持仓@%s' % _px(r.get('buyPrice'), '—')
        pos = r.get('positionPct')
        if pos is not None:
            seg += ' · %s%%' % _num(pos)
        return '%s %s%s' % (head, seg, _pct_signed(r.get('pnlPct')))
    if st == 'planned':
        return '%s 计划@%s' % (head, _px(_plan_price(r), '—'))
    v = _plan_price(r)
    return ('%s 未触发@%s' % (head, _px(v, ''))) if v is not None else ('%s 未触发' % head)


def four_lines(autotrack):
    """四人分别列票：谁买了什么、结果如何、盈亏多少。

    v2.3.106：只列「真买了的票」（持仓/已了结）。计划的、没触发的都不进卡——
    2026-12-25 那张卡四门全是「未触发@xx」，读了等于没读。
    """
    by = _by_strategy(autotrack)
    out = []
    for key, label in ACCOUNTS:
        rows = [r for r in (by.get(key) or []) if r.get('status') in BOUGHT_STATUS]
        if not rows:
            out.append('**%s**：未开仓' % label)
            continue
        parts = [_one_pick(r) for r in rows[:6]]
        more = '' if len(rows) <= 6 else ' 等%d只' % len(rows)
        out.append('**%s**：%s%s' % (label, '、'.join(parts), more))
    return out


def four_picks_lines(autotrack):
    """盘前口径（与复盘同函数，避免两套说法打架）。"""
    return four_lines(autotrack)


def _tomorrow_actions(autotrack, morning=None):
    """明日动作：把「今晚复盘」直接翻译成「明早怎么下手」。

    只列真正持仓的票（未触发的候选不列，用户口径 2026-12-28）。
    卖出时点按三派教材：龙行刺次日开盘无条件走；庄主/小冰 D2 收盘卖，
    庄主若今日收盘破买入日低点则改次日开盘走（教材卖点优先）。
    """
    at = autotrack or {}
    recs = at.get('records') or []
    label = {'lxs': '龙行刺', 'zhuangzhu': '庄主', 'xiaobing': '小冰同学', 'zqnvwang': '周期女王'}
    out = []
    for r in recs:
        if str(r.get('status') or '') != 'holding':
            continue
        k = str(r.get('account') or r.get('strategy') or '')
        head = '%s %s %s @%s' % (label.get(k, k), r.get('code') or '',
                                 r.get('name') or '', _px(r.get('buyPrice')))
        if r.get('qty'):
            head += ' ×%s' % _num(r.get('qty'))
        if r.get('positionPct') is not None:
            head += '（%s%%）' % _num(r.get('positionPct'))
        if k == 'lxs':
            act = '明早 9:30 开盘无条件卖出'
        elif k == 'zhuangzhu':
            act = '明日收盘前卖（D2）；今日收盘破买入日低点则改明早开盘走'
        elif k == 'xiaobing':
            act = '明日收盘前卖出（D2 收盘卖）'
        else:
            act = '按教材卖点执行'
        out.append('%s → %s' % (head, act))
    if out:
        return out
    lk = (morning or {}).get('lock') or {}
    n = len(lk.get('standby') or [])
    return ['空仓 → 明早 9:25 竞价重新判定' + ('（今日观察 %d 只）' % n if n else '')]


def four_pnl_lines(autotrack):
    """复盘口径。"""
    return four_lines(autotrack)


# ---------------- 盘中成交即时推送（v2.3.106）----------------

def _filled_flag(d):
    return os.path.join(os.path.dirname(WEBHOOK_FILE), 'feishu-filled-%s.txt' % d)


def _already_pushed(d, strategy, code, side='buy'):
    """v2.3.107：去重键带上方向，否则同一天同一票「先买后卖」时卖出会被买入标记挡掉。"""
    key_new = '%s|%s|%s' % (side, strategy or '', code)
    key_old = '%s|%s' % (strategy or '', code)   # v2.3.106 早期只有买入、键不带方向
    try:
        with open(_filled_flag(d), encoding='utf-8') as f:
            keys = [x.strip() for x in f if x.strip()]
        if key_new in keys:
            return True
        return side == 'buy' and key_old in keys
    except Exception:
        return False


def _mark_pushed(d, strategy, code, side='buy'):
    try:
        with open(_filled_flag(d), 'a', encoding='utf-8') as f:
            f.write('%s|%s|%s\n' % (side, strategy or '', code))
    except Exception:
        pass


def build_fill(ctx, code, strategy):
    """盘中成交一条：谁买的、什么票、成交价、股数、仓位、止损位。

    用户口径（2026-12-25）：买入那一刻就推一条，不要等到收盘复盘。
    v2.3.107：只认「还持着」的状态——已了结的票再走买入方向属于误调，不能发。
    """
    at = ctx.get('autotrack') or {}
    recs = at.get('records') or []
    hit = None
    for r in recs:
        if str(r.get('code')) != str(code):
            continue
        if strategy and r.get('strategy') != strategy:
            continue
        if r.get('status') not in ('holding', 'open'):
            continue
        hit = r
        break
    if not hit:
        return None
    label = dict(ACCOUNTS).get(hit.get('strategy'), hit.get('strategy') or '')
    seg = ['**%s** 买入 %s %s' % (label, hit.get('code'), hit.get('name') or '')]
    if hit.get('buyPrice') is not None:
        seg.append('@%s' % _px(hit.get('buyPrice')))
    if hit.get('qty'):
        seg.append('×%s 股' % _num(hit.get('qty')))
    if hit.get('positionPct') is not None:
        seg.append('仓位 %s%%' % _num(hit.get('positionPct')))
    lines = [' '.join(seg)]
    stop = hit.get('planStop')
    if stop is not None:
        s = '止损 **%s**' % _px(stop)
        if hit.get('stopPct') is not None:
            s += '（-%s%%）' % _num(hit.get('stopPct'))
        if hit.get('cashAfter') is not None:
            s += '　余现金 **%s**' % _yuan(hit.get('cashAfter'))
        lines.append(s)
    title = '小冰 · 盘中成交 %s %s' % (_date_cn(ctx.get('today')), time.strftime('%H:%M'))
    return title, lines


def build_exit(ctx, code, strategy):
    """盘中卖出一条：卖了什么、卖在多少、赚亏多少、为什么卖（v2.3.107）。

    买入要秒知道，卖出更要——止损/止盈发生在盘中，等到 15:45 复盘才看见就晚了。
    注意取数口径：平仓是「改买入日那条记录」（closeRecordInFile 写 pos.sourceDate 的文件），
    所以调用方传的 --date 是**买入日**，标题上的日期用真实今天（卖出当天）。
    """
    at = ctx.get('autotrack') or {}
    hit = None
    for r in (at.get('records') or []):
        if str(r.get('code')) != str(code):
            continue
        if strategy and r.get('strategy') != strategy:
            continue
        if r.get('status') != 'closed' or r.get('closePrice') is None:
            continue
        hit = r
        break
    if not hit:
        return None
    label = dict(ACCOUNTS).get(hit.get('strategy'), hit.get('strategy') or '')
    seg = ['**%s** 卖出 %s %s' % (label, hit.get('code'), hit.get('name') or ''),
           '@%s' % _px(hit.get('closePrice'))]
    if hit.get('qty'):
        seg.append('×%s 股' % _num(hit.get('qty')))
    lines = [' '.join(seg)]
    bp = hit.get('buyPrice')
    if bp is not None:
        s = '买 %s' % _px(bp)
        if hit.get('qty'):
            s += ' ×%s 股' % _num(hit.get('qty'))
        s += ' → 净 '
        amt = hit.get('pnlAmount')
        if amt is not None:
            s += '**%s元%s**' % (_yuan(amt), _pct_signed(hit.get('pnlPct')))
        else:
            s += '—'
        lines.append(s)
    if hit.get('closeReason'):
        lines.append('原因：%s' % hit.get('closeReason'))
    # 卖出后真实现金在记录里没有独立字段（cashAfter 是买入那一刻的），
    # 这里按「卖价 × 股数」给个回款口径，别把买入时的现金冒充成卖出后的余额
    try:
        if hit.get('closePrice') is not None and hit.get('qty'):
            gross = float(hit['closePrice']) * float(hit['qty'])
            lines.append('回款约 **%s元**' % _yuan(gross))
    except (TypeError, ValueError):
        pass
    title = '小冰 · 盘中卖出 %s %s' % (_date_cn(time.strftime('%Y%m%d')), time.strftime('%H:%M'))
    return title, lines


# ---------------- 文案组装 ----------------

def _board_line(m, sep=' ｜ '):
    """最高板/连板/首板/一字/天地板/地天板：只拼有值的项，避免一排「—」。"""
    parts = []
    if m.get('maxBoards') is not None:
        parts.append('最高 **%s** 板' % _num(m.get('maxBoards')))
    for k, lbl in (('multiBoards', '连板'), ('firstBoard', '首板'), ('oneWord', '一字'),
                   ('skyGround', '天地板'), ('earthSky', '地天板')):
        if m.get(k) is not None:
            parts.append('%s %s' % (lbl, _num(m.get(k))))
    return sep.join(parts)


def _breadth_line(m):
    """涨跌家数 + 成交额（v2.3.105）。

    只看涨停 24 / 跌停 64 读不出「普跌」，广度（4449 只下跌）才是最直接的证据；
    2026-12-25 就出现过情绪落盘时广度只统计到 207 家而卡里完全看不到的情况。
    """
    parts = []
    if m.get('advCount') is not None and m.get('decCount') is not None:
        s = '涨 **%s** / 跌 **%s**' % (_num(m.get('advCount')), _num(m.get('decCount')))
        if m.get('flatCount') is not None:
            s += ' / 平 %s' % _num(m.get('flatCount'))
        parts.append(s)
    amt = m.get('marketAmount')
    if amt:
        try:
            parts.append('成交 %s 亿' % _num(round(float(amt) / 100000000.0)))
        except (TypeError, ValueError):
            pass
    return '　'.join(parts)


def build_premarket(ctx):
    prev = ctx.get('prev') or ''
    today = ctx.get('today') or ''
    lines = []

    rec = ctx.get('recap') or {}
    m = (rec.get('market') or {})
    v = (rec.get('verdict') or {})
    sh = (rec.get('schools') or {})

    if m:
        lines.append('**■ 昨日复盘 · %s**' % _date_cn(m.get('date') or prev))
        phase = v.get('phaseName') or '—'
        pct = v.get('actionPct')
        lines.append('周期：**%s**%s' % (phase, (' · 仓位建议 %s%%' % _num(pct)) if pct is not None else ''))
        lines.append('涨停 **%s** ｜ 炸板 **%s** ｜ 跌停 **%s** ｜ 炸板率 %s' % (
            _num(m.get('limitUp')), _num(m.get('broken')), _num(m.get('limitDown')),
            (_num(m.get('brokenRate')) + '%') if m.get('brokenRate') is not None else '—'))
        bl = _board_line(m)
        amt = _amt(m.get('marketAmount'))
        lines.append((bl + ' ｜ 成交额 %s' % amt) if bl else ('成交额 %s' % amt))
        if v.get('actionText'):
            lines.append('结论：**%s**' % v.get('actionText'))

    ph = []
    for key, label in (('qn', '周期女王'), ('zz', '庄主'), ('lxs', '龙行刺')):
        s = sh.get(key) or {}
        if s.get('name'):
            ph.append('%s %s' % (label, s.get('name')))
    if ph:
        lines.append('')
        lines.append('**■ 三派阶段**：' + ' ｜ '.join(ph))

    # 今日竞价
    mg = ctx.get('morning') or {}
    lock = mg.get('lock') or {}
    chosen = lock.get('chosen') or []
    standby = lock.get('standby') or []
    lines.append('')
    lines.append('**■ 今日竞价 · %s**' % _date_cn(today))
    if chosen:
        for c in chosen[:5]:
            lines.append('%s级 **%s %s** %s分 高开%s　买 **%s**　止损 %s　仓位 %s' % (
                c.get('grade') or '', c.get('code'), c.get('name') or '',
                _num(c.get('score')), _pct(c.get('gap')),
                c.get('orderPrice') or '—', _px(c.get('stop')), _num(c.get('positionPct'), '—')))
    elif lock:
        lines.append('**S 级：无**（今日不挂单）')
    else:
        lines.append('竞价评级尚未生成（9:25 后自动出）')
    if standby:
        nm = '、'.join('%s %s(%s)' % (x.get('code'), x.get('name') or '', x.get('grade') or '') for x in standby[:5])
        lines.append('观察（不下单）：' + nm)

    # 昨日四人选票
    picks = four_picks_lines(ctx.get('autotrack'))
    lines.append('')
    lines.append('**■ 昨日四人选票**')
    lines.extend(picks)

    lines.append('')
    lines.append('数据：东财/同花顺多源兜底 · 规则化计算，不构成投资建议')
    return lines


def _intraday_events(today):
    """当天盘中提醒记录：data/live/intraday-<YYYYMMDD>.txt

    行格式 HH:MM|code|event[|price]；旧格式 code|event 也兼容。
    返回 [(时间, 代码, 事件, 触发价或''), ...]，事件为 hit/break/back。
    """
    p = os.path.join(ROOT, 'data', 'live', 'intraday-%s.txt' % str(today).replace('-', ''))
    out = []
    try:
        with open(p, encoding='utf-8') as f:
            for ln in f:
                ln = ln.strip()
                if not ln:
                    continue
                ps = [x.strip() for x in ln.split('|')]
                if len(ps) >= 3:
                    if re.match(r'^\d{1,2}:\d{2}$', ps[0]):   # HH:MM|code|event[|price]
                        t_, code, ev = ps[0], ps[1], ps[2]
                        px0 = ps[3] if len(ps) >= 4 else ''
                    else:                                     # code|event|price（手工补录，无时间）
                        t_, code, ev = '', ps[0], ps[1]
                        px0 = ps[2]
                elif len(ps) == 2:
                    t_, code, ev, px0 = '', ps[0], ps[1], ''
                else:
                    continue
                if code:
                    out.append((t_, code, ev, px0))
    except Exception:
        return []
    # 按时间排；无时间的补录行排最前（它们本来就发生在当天最早）
    out.sort(key=lambda r: (r[0] != '', r[0]))
    return out


def build_close(ctx):
    """收盘速览（15:05）：比 15:45 的完整复盘早 40 分钟，只讲「今天打成了什么 + 明早怎么下手」。

    数据全部来自 auto-track 账本，不等复盘落盘。ctx 里的 autotrack 在非复盘模式下可能是空的，
    所以这里自己按当日日期再取一次。
    """
    today = str(ctx.get('today') or time.strftime('%Y%m%d')).replace('-', '')
    at = {}
    try:
        q = _get('/api/auto-track?date=' + today) or {}
        at = q.get('data') or {}
    except Exception:
        at = ctx.get('autotrack') or {}
    recs = at.get('records') or []
    accts = at.get('accounts') or {}
    label = {'lxs': '龙行刺', 'zhuangzhu': '庄主', 'xiaobing': '小冰同学', 'zqnvwang': '周期女王'}
    lines = []
    lines.append('**■ 今日成交**')
    trades = []
    for r in recs:
        d = str(r.get('date') or r.get('buyDate') or '').replace('-', '')
        if str(r.get('status') or '') == 'holding' and d == today:
            trades.append(r)
    if trades:
        for r in trades:
            k = str(r.get('account') or r.get('strategy') or '')
            seg = '%s %s %s 买 @%s ×%s' % (label.get(k, k), r.get('code') or '',
                                           r.get('name') or '', _px(r.get('buyPrice')),
                                           _num(r.get('qty')))
            if r.get('positionPct') is not None:
                seg += '（%s%%）' % _num(r.get('positionPct'))
            if r.get('planStop'):
                seg += ' 止损 %s' % _px(r.get('planStop'))
            lines.append(seg)
    else:
        lines.append('无成交')
    lines.append('')
    bits = []
    for k in ('xiaobing', 'zhuangzhu', 'lxs', 'zqnvwang'):
        a = accts.get(k)
        if not a:
            continue
        eq = a.get('equity')
        ini = a.get('initial') or 100000
        try:
            pct = (float(eq) - float(ini)) / float(ini) * 100.0
        except (TypeError, ValueError, ZeroDivisionError):
            pct = None
        try:
            eqs = '{:,.0f}'.format(float(eq))
        except (TypeError, ValueError):
            eqs = '—'
        bits.append('%s %s（%s）' % (label.get(k, k), eqs, _pct(pct)))
    if bits:
        lines.append('**■ 四户权益**')
        lines.append('　'.join(bits))
        lines.append('')
    ta = _tomorrow_actions(at, ctx.get('morning'))
    if ta:
        lines.append('**■ 明日动作**')
        lines.extend(ta)
    lines.append('')
    lines.append('数据：东财/同花顺多源兜底 · 规则化计算，不构成投资建议')
    return lines


def build_recap(ctx, date=None):
    today = date or ctx.get('today') or time.strftime('%Y%m%d')
    rec = ctx.get('recap') or {}
    m = (rec.get('market') or {})
    v = (rec.get('verdict') or {})
    sh = (rec.get('schools') or {})
    lines = []
    lines.append('**■ 市场**')
    lines.append('周期：**%s**　涨停 **%s** / 炸板 **%s** / 跌停 **%s**　炸板率 %s' % (
        v.get('phaseName') or '—', _num(m.get('limitUp')), _num(m.get('broken')),
        _num(m.get('limitDown')),
        (_num(m.get('brokenRate')) + '%') if m.get('brokenRate') is not None else '—'))
    bl = _board_line(m, '　')
    if bl:
        lines.append(bl)
    bd = _breadth_line(m)
    if bd:
        lines.append(bd)
    if v.get('actionText'):
        lines.append('结论：**%s**%s' % (v.get('actionText'),
                                        (' · %s%%' % _num(v.get('actionPct'))) if v.get('actionPct') is not None else ''))
    ph = []
    for key, label in (('qn', '周期女王'), ('zz', '庄主'), ('lxs', '龙行刺')):
        s = sh.get(key) or {}
        if s.get('name'):
            ph.append('%s %s' % (label, s.get('name')))
    if ph:
        lines.append('三派：' + ' ｜ '.join(ph))
    lines.append('')
    lines.append('**■ 四人选票与结果**')
    lines.extend(four_pnl_lines(ctx.get('autotrack')))
    lines.append('')
    if str(today).replace('-', '') == time.strftime('%Y%m%d'):
        ta = _tomorrow_actions(ctx.get('autotrack'), ctx.get('morning'))
        if ta:
            lines.append('**■ 明日动作**')
            lines.extend(ta)
            lines.append('')
    evs = _intraday_events(today)
    if evs:
        mg = ctx.get('morning') or {}
        lk = mg.get('lock') or {}
        names = {}
        for o in (lk.get('chosen') or []) + (lk.get('standby') or []):
            if o.get('code'):
                names[str(o['code'])] = o.get('name')
        qs = {}
        is_today = str(today).replace('-', '') == time.strftime('%Y%m%d')
        if is_today:
            try:
                codes = sorted(set(e[1] for e in evs))
                q = _get('/api/quotes?codes=' + ','.join(codes)) or {}
                qs = q.get('data') or {}
            except Exception:
                qs = {}
        label = {'hit': '进买区', 'break': '破止损', 'back': '回落出区', 'miss': '已拉过买区'}
        lines.append('**■ 今日盘中提醒**')
        if len(evs) >= 2:
            cnt = {}
            for e in evs:
                cnt[e[2]] = cnt.get(e[2], 0) + 1
            bits = []
            for k, lb in (('hit', '到位'), ('break', '破位'), ('back', '回落'), ('miss', '拉过')):
                if cnt.get(k):
                    bits.append('%s %d' % (lb, cnt[k]))
            lines.append('共 %d 条：%s' % (len(evs), ' / '.join(bits)))
        for t_, code, ev, px0 in evs:
            qq = qs.get(code) or {}
            seg = '%s %s %s　%s' % (t_ or '早盘', code, names.get(code) or '', label.get(ev, ev))
            if px0:
                seg += ' @' + str(px0)
            if qq.get('price') is not None and ev != 'miss':
                # v2.3.116：here 的百分比必须是「相对触发价」的涨跌，不是个股当日涨跌幅。
                # 否则 002439 从 18.15 跌到 17.26（实际 -4.9%）会被写成 -0.86%（当日跌幅），
                # 严重低估破位幅度、误导「只跌一点点」。
                cur = qq.get('price')
                rel = None
                if px0:
                    try:
                        rel = (float(cur) - float(px0)) / float(px0) * 100.0
                    except (TypeError, ValueError, ZeroDivisionError):
                        rel = None
                seg += '　→ 现 %s（%s）' % (
                    _px(cur),
                    _pct(rel if rel is not None else qq.get('changePct')),
                )
            lines.append(seg)
        lines.append('')
    lines.append('数据：东财/同花顺多源兜底 · 规则化计算，不构成投资建议')
    return lines


def _recap_ready(ctx):
    """复盘数据是否已就绪：必须是「当日」且市场段已生成。

    v2.3.102：不再用 limitUp>0 判就绪——极少数零涨停日会被误判成未就绪而整天不推。
    日期一致 + market 非空，即说明 build_daily_recap 已经把这一天构建落盘了。
    """
    rec = ctx.get('recap') or {}
    m = rec.get('market') or {}
    want = str(ctx.get('recapDate') or ctx.get('today') or '').replace('-', '')
    got = str(rec.get('date') or m.get('date') or '').replace('-', '')
    if not want or not got or want != got:
        return False
    if not m:
        return False
    # v2.3.105：广度覆盖不足 = 情绪落盘时全市场日K还没齐（2026-12-25 只统计到 207/5214 家，
    # 卡里会写「涨 23 / 跌 184」这种明显失真的数字）。判未就绪，等 EOD 补齐广度后重试。
    bt = m.get('breadthTotal')
    if bt is not None:
        try:
            if int(float(bt)) < BREADTH_MIN:
                return False
        except (TypeError, ValueError):
            pass
    return True


def _is_weekend(t):
    try:
        return time.strptime(str(t), '%Y%m%d').tm_wday >= 5
    except Exception:
        return False


def to_card(title, lines, template='blue'):
    body = '\n'.join([x for x in lines if x is not None])
    return {
        'msg_type': 'interactive',
        'card': {
            'config': {'wide_screen_mode': True},
            'header': {'title': {'tag': 'plain_text', 'content': title}, 'template': template},
            'elements': [{'tag': 'div', 'text': {'tag': 'lark_md', 'content': body}}],
        },
    }


def load_webhook():
    try:
        with open(WEBHOOK_FILE, 'r', encoding='utf-8') as f:
            u = f.read().strip()
        return u or None
    except Exception:
        return None


def send(payload, webhook=None):
    url = webhook or load_webhook()
    if not url:
        print('[skip] 没有 webhook，先写到 data/live/feishu-webhook.txt', file=sys.stderr)
        return False
    data = json.dumps(payload, ensure_ascii=False).encode('utf-8')
    req = urllib.request.Request(url, data=data,
                                 headers={'Content-Type': 'application/json; charset=utf-8'})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            body = r.read().decode('utf-8')
        print('[ok] %s' % body[:300])
        try:
            j = json.loads(body)
            return j.get('code') == 0 or j.get('StatusCode') == 0
        except ValueError:
            return True
    except urllib.error.HTTPError as e:
        print('[fail] HTTP %s %s' % (e.code, e.read()[:300]), file=sys.stderr)
    except Exception as e:
        print('[fail] %s' % e, file=sys.stderr)
    return False


def _is_trading_day(ctx):
    """判断 ctx['today'] 是否 A 股交易日。

    周末直接排除；其余用系统自身信号——交易日 9:25 后必有当日竞价快照
    （/api/auction 的 auctionDate == 今天），法定节假日休市一定没有。
    这样不必维护一份会过期的节假日表，也不会因调休上班的周末误判。
    返回 (是否交易日, 原因)。
    """
    t = str(ctx.get('today') or '')
    if not t:
        return True, '无日期信息，默认放行'
    try:
        if time.strptime(t, '%Y%m%d').tm_wday >= 5:
            return False, '周末'
    except Exception:
        pass
    au = ctx.get('auction') or {}
    ad = str(au.get('auctionDate') or '')
    if ad == t:
        return True, '当日竞价快照已生成'
    if ad and ad < t:
        return False, '无当日竞价快照（最新 %s，疑为节假日休市）' % ad
    return True, '竞价快照日期异常（%s），放行' % (ad or '空')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--mode', choices=['premarket', 'recap', 'fill', 'close'], default='premarket')
    ap.add_argument('--date', default=None, help='复盘模式指定日期 YYYYMMDD，默认今天')
    ap.add_argument('--code', default=None, help='fill 模式：成交的股票代码')
    ap.add_argument('--strategy', default=None, help='fill 模式：哪一门（zqnvwang/zhuangzhu/lxs/xiaobing）')
    ap.add_argument('--side', default='buy', choices=['buy', 'sell'],
                    help='fill 模式方向：buy 买入即时推（默认）/ sell 卖出即时推')
    ap.add_argument('--dry', action='store_true', help='只打印不发送')
    ap.add_argument('--webhook', default=None)
    ap.add_argument('--wait-min', type=int, default=30,
                    help='复盘模式等待「当日复盘已生成」的最长分钟数（默认30；超时则不推，只留日志）')
    ap.add_argument('--tag', default=None,
                    help='标题后缀（如 修正版），补推/纠错时用来和已发那条区分开')
    args = ap.parse_args()
    # scheduled=True 才是定时任务场景；显式 --date（补推/测试）不做交易日判断、也不等待
    scheduled = not args.date

    # v2.3.106：fill 也要取「当日」auto-track（买入记录落在今天），与复盘的取数口径一致
    ctx = load_context(today=args.date, for_recap=(args.mode in ('recap', 'fill')))

    if args.mode == 'premarket':
        # v2.3.101：非交易日静默跳过（周末 + 无当日竞价快照的节假日）
        if scheduled:
            okday, why = _is_trading_day(ctx)
            tries = 0
            # 盘前 9:25 触发、竞价快照 9:25:08 才冻结，怕刚好差几秒；周末不必干等
            while (not okday) and (not args.dry) and tries < 3 \
                    and not _is_weekend(ctx.get('today')):
                time.sleep(45)
                tries += 1
                ctx = load_context(today=None, for_recap=False)
                okday, why = _is_trading_day(ctx)
            if not okday:
                print('[skip] %s 非交易日（%s），本次不推送' % (ctx.get('today'), why))
                return 0
        title = '小冰 · 盘前决策简报 %s' % _date_cn(ctx.get('today'))
        lines = build_premarket(ctx)
        template = 'blue'
    elif args.mode == 'fill':
        # v2.3.106：盘中买入瞬间推一条（由 auto_track_once.js 成交后拉起来）。
        # 不等到收盘复盘，也不做交易日判断——成交本身就是证据。
        if not args.code:
            print('[skip] fill 模式需要 --code', file=sys.stderr)
            return 2
        side = args.side or 'buy'
        cn = '卖出' if side == 'sell' else '买入'
        got = (build_exit(ctx, args.code, args.strategy) if side == 'sell'
               else build_fill(ctx, args.code, args.strategy))
        if not got:
            print('[skip] 记录里没有 %s 的%s（尚未成交，或状态不符）' % (args.code, cn),
                  file=sys.stderr)
            return 0
        title, lines = got
        d = ctx.get('today') or time.strftime('%Y%m%d')
        if _already_pushed(d, args.strategy, args.code, side):
            print('[skip] %s %s 已推过%s提醒' % (args.strategy or '', args.code, cn))
            return 0
        payload = to_card(title, lines, 'green' if side == 'sell' else 'orange')
        if args.dry:
            print('=== %s ===' % title)
            print('\n'.join(lines))
            return 0
        ok = send(payload, args.webhook)
        if ok:
            _mark_pushed(d, args.strategy, args.code, side)
        return 0 if ok else 1
    elif args.mode == 'close':
        # v2.3.121：15:05 收盘速览。只依赖账本，不等复盘落盘。
        if scheduled:
            okday, why = _is_trading_day(ctx)
            if not okday:
                print('[skip] %s 非交易日（%s），本次不推送' % (ctx.get('today'), why))
                return 0
        title = '小冰 · 收盘速览 %s' % _date_cn(ctx.get('today'))
        lines = build_close(ctx)
        template = 'turquoise'
        # 同一天只推一条：手动验收跑过一次，15:05 的定时就不再重复
        d8 = str(ctx.get('today') or time.strftime('%Y%m%d')).replace('-', '')
        flagf = os.path.join(os.path.dirname(WEBHOOK_FILE), 'feishu-close-%s.txt' % d8)
        if (not args.dry) and os.path.exists(flagf):
            print('[skip] %s 收盘速览已推过' % d8)
            return 0
    else:
        # v2.3.102：当日复盘由服务端 15:32 后才构建（_recap_daily_loop），
        # 定时推送必须等它真正落盘再发，否则发出去是一张全是「—」的空卡。
        # 等到超时仍没有（非交易日休市 / 构建失败）就不推，只留日志。
        if scheduled and not args.dry:
            if _is_weekend(ctx.get('today')):
                print('[skip] %s 周末，本次不推送' % ctx.get('today'))
                return 0
            deadline = time.time() + max(1, args.wait_min) * 60
            while (not _recap_ready(ctx)) and time.time() < deadline:
                time.sleep(60)
                ctx = load_context(today=None, for_recap=True)
            if not _recap_ready(ctx):
                print('[skip] %s 当日复盘 %d 分钟内未生成（非交易日或构建失败），本次不推送'
                      % (ctx.get('today'), args.wait_min))
                return 0
        if args.dry and not _recap_ready(ctx):
            print('[warn] 当日复盘尚未生成，正式推送会等待最长 %d 分钟；此为未就绪预览' % args.wait_min,
                  file=sys.stderr)
        title = '小冰 · 当日复盘 %s' % _date_cn(ctx.get('recapDate') or ctx.get('today'))
        lines = build_recap(ctx, args.date)
        template = 'green'

    if args.tag:
        title = '%s（%s）' % (title, args.tag)
    if args.mode == 'close':
        try:
            with open(flagf, 'w', encoding='utf-8') as f:
                f.write(title + '\n')
        except Exception:
            pass
    payload = to_card(title, lines, template)
    if args.dry:
        print('=== %s ===' % title)
        print('\n'.join(lines))
        print('--- payload bytes: %d ---' % len(json.dumps(payload, ensure_ascii=False)))
        return 0
    ok = send(payload, args.webhook)
    return 0 if ok else 1


if __name__ == '__main__':
    sys.exit(main())
