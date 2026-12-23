# -*- coding: utf-8 -*-
"""breadth_source.py —— 全市场涨跌家数（广度）多源采集，带兜底。

背景：
  情绪记录里的 advCount/decCount/flatCount 此前只有离线回填（backfill_breadth.py，
  按 kline_raw 日K逐日统计）。盘中/收盘后的实时链路（tdx_bridge）并不计算广度，
  当日落盘记录这三个字段一直是 null。本模块在收盘后的实时链路上直接采集广度，
  多源顺序兜底，单源不通不影响出数。

口径（与 1216 已落盘记录对齐）：
  · 沪深 A 股，剔除北交所（8/4/920 开头）；样本总数约 5200。
  · 涨＝当日收盘(现价) > 昨收；跌＝<；平＝相等。
  · 只统计拿到涨跌幅的票；停牌/无行情不计入。

数据源（按顺序兜底）：
  1. 新浪行情列表（Market_Center.getHQNodeData，node=hs_a，分页全量扫描，changepercent）。
  2. 腾讯批量报价（qt.gtimg.cn，按本地宇宙代码逐批取 changePct）。
  东财 push2/push2ex 的 clist/ulist 广度接口实测两端均不通（push2 断连、push2ex 404），
  故不纳入。任一源拿到的样本总数低于 3000 视为残缺，继续下一个源。

返回值统一为：
  {'adv': 涨, 'dec': 跌, 'flat': 平, 'total': 样本数, 'source': 源标识,
   'fetched': 实际拿到行情的票, 'errors': [失败原因]}
"""
import glob
import json
import os
import re
import sys
import time
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
KLINE_RAW = os.path.join(ROOT, 'data', '_bt_cache', 'kline_raw')

UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'
MIN_SAMPLE = 3000          # 样本低于此数视为残缺，换下一个源
SINA_PAGES = 60
SINA_PAGE_SIZE = 100
TENCENT_BATCH = 50

# 沪深 A 股代码前缀；北交所 8/4/920 剔除
_A_SHARE_PREFIXES = ('600', '601', '603', '605', '000', '001', '002',
                     '003', '300', '301', '688')


def is_a_share(code):
    code = str(code or '').zfill(6)
    if code[0] in ('8', '4') or code.startswith('920'):
        return False
    return code.startswith(_A_SHARE_PREFIXES)


def _http_get(url, timeout=12, tries=2):
    last = None
    for attempt in range(tries):
        try:
            req = urllib.request.Request(url, headers={
                'User-Agent': UA,
                'Referer': 'https://finance.sina.com.cn/'})
            return urllib.request.urlopen(req, timeout=timeout).read().decode(
                'utf-8', 'ignore')
        except Exception as e:
            last = e
            time.sleep(0.6 * (attempt + 1))
    raise last


def load_kline_universe():
    """本地日K缓存宇宙（kline_raw 文件名即代码），作为腾讯兜底的票池。"""
    out = []
    for fn in glob.glob(os.path.join(KLINE_RAW, '*.json')):
        c = os.path.splitext(os.path.basename(fn))[0]
        if is_a_share(c):
            out.append(c)
    return sorted(set(out))


def _count(pcts):
    adv = dec = flat = 0
    for p in pcts:
        if p is None:
            continue
        if p > 0:
            adv += 1
        elif p < 0:
            dec += 1
        else:
            flat += 1
    return adv, dec, flat


# ---------- 源 1：新浪行情列表分页扫描 ----------

def fetch_sina_breadth():
    errors = []
    pct_by_code = {}
    empty_pages = 0
    for pg in range(1, SINA_PAGES + 1):
        url = ('https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/'
               'Market_Center.getHQNodeData?page=%d&num=%d&sort=changepercent&asc=0'
               '&node=hs_a&symbol=&_s_r_a=page' % (pg, SINA_PAGE_SIZE))
        try:
            arr = json.loads(_http_get(url) or '[]')
        except Exception as e:
            errors.append('sina p%d: %s' % (pg, type(e).__name__))
            break
        if not arr:
            empty_pages += 1
            if empty_pages >= 2:
                break
            continue
        for x in arr:
            code = str(x.get('code') or '').zfill(6)
            if not is_a_share(code):
                continue
            try:
                p = float(x.get('changepercent'))
            except (TypeError, ValueError):
                continue
            pct_by_code[code] = p
    pcts = list(pct_by_code.values())
    adv, dec, flat = _count(pcts)
    total = adv + dec + flat
    if total < MIN_SAMPLE:
        raise ValueError('sina 样本残缺：%d < %d' % (total, MIN_SAMPLE))
    return {'adv': adv, 'dec': dec, 'flat': flat, 'total': total,
            'source': 'sina', 'fetched': total, 'errors': errors}


# ---------- 源 2：腾讯批量报价 ----------

def _tencent_symbol(code):
    code = str(code).zfill(6)
    return ('sh' if code.startswith(('6', '9')) else 'sz') + code


def fetch_tencent_breadth(codes=None):
    errors = []
    codes = codes or load_kline_universe()
    pcts = []
    for i in range(0, len(codes), TENCENT_BATCH):
        batch = codes[i:i + TENCENT_BATCH]
        syms = ','.join(_tencent_symbol(c) for c in batch)
        url = 'http://qt.gtimg.cn/q=' + syms
        try:
            raw = urllib.request.urlopen(urllib.request.Request(
                url, headers={'User-Agent': UA}), timeout=10).read().decode(
                'gbk', errors='ignore')
        except Exception as e:
            errors.append('tx batch %d: %s' % (i, type(e).__name__))
            continue
        for line in raw.split(';'):
            line = line.strip()
            if not line.startswith('v_'):
                continue
            m = re.match(r'v_\w+="(.*)"', line, re.S)
            if not m:
                continue
            f = m.group(1).split('~')
            if len(f) < 33:
                continue
            try:
                pcts.append(float(f[32]))
            except (TypeError, ValueError):
                continue
    adv, dec, flat = _count(pcts)
    total = adv + dec + flat
    if total < MIN_SAMPLE:
        raise ValueError('tencent 样本残缺：%d < %d' % (total, MIN_SAMPLE))
    return {'adv': adv, 'dec': dec, 'flat': flat, 'total': total,
            'source': 'tencent', 'fetched': total, 'errors': errors}


# ---------- 多源兜底入口 ----------

def collect_breadth(codes=None):
    """顺序尝试各源，返回第一个样本达标的广度结果；全部失败返回 None。"""
    attempts = [
        ('sina', fetch_sina_breadth, {}),
        ('tencent', fetch_tencent_breadth, {'codes': codes}),
    ]
    last_err = None
    for name, fn, kw in attempts:
        try:
            res = fn(**kw)
            res.setdefault('errors', [])
            return res
        except Exception as e:
            last_err = '%s: %s' % (name, type(e).__name__ + ': ' + str(e)[:120])
            continue
    return {'adv': None, 'dec': None, 'flat': None, 'total': None,
            'source': None, 'fetched': 0, 'errors': [last_err]}


if __name__ == '__main__':
    r = collect_breadth()
    print(json.dumps(r, ensure_ascii=False, indent=1))
