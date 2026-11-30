#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
合并「下级训练结果」里其他电脑的训练数据到本机工作台。

用法：
    python server/merge_training.py                # 合并 + 出报告
    python server/merge_training.py --dry-run      # 只看会合并什么，不写文件
    python server/merge_training.py --package      # 合并后重新打包 dist/股神第一步.zip

放置方式（dist/下级训练结果/ 下，任意一种）：
    1. 直接放对方导出的 zip（推荐），例如 股神第一步.zip
    2. 解压后的目录，里面有 data/live/signals.jsonl、results.jsonl

合并规则（很重要，错了胜率就是假的）：
  - 只抽 data/live/ 的训练日志，不拿对方代码，也不拿 status.json（那是别人的 PID）
  - signals 按 date 去重；results 按 date+code 去重；**本机数据优先**，下级只补本机没有的
  - 旧 T+0 当日结算行（settledAt 与 date 同一天且 ret 非 null）隔离到
    data/live/legacy_results.jsonl，只作追溯，绝不计入当前 T+1 胜率
  - 新口径行（ret 为 null 或次日补结算）正常并入
  - 报告写到 dist/训练数据合并报告.md
"""
import os
import re
import sys
import json
import glob
import zipfile
import datetime
import subprocess

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIST = os.path.join(ROOT, 'dist')
INCOMING = os.path.join(DIST, '下级训练结果')
LIVE = os.path.join(ROOT, 'data', 'live')
F_SIG = os.path.join(LIVE, 'signals.jsonl')
F_RES = os.path.join(LIVE, 'results.jsonl')
F_LEG = os.path.join(LIVE, 'legacy_results.jsonl')
F_REPORT = os.path.join(DIST, '训练数据合并报告.md')


def norm_date(v):
    s = str(v or '')[:10].replace('-', '').replace('/', '')
    m = re.match(r'^(\d{8})', s)
    return m.group(1) if m else ''


def read_lines(path):
    if not os.path.exists(path):
        return [], 0
    out, bad = [], 0
    with open(path, encoding='utf-8') as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
                if isinstance(obj, dict):
                    out.append(obj)
                else:
                    bad += 1
            except Exception:
                bad += 1
    return out, bad


def read_zip_jsonl(zf, name):
    suffix = '/data/live/' + name
    hits = [n for n in zf.namelist() if n.replace('\\', '/').endswith(suffix)]
    if not hits:
        return []
    rows, _bad = [], 0
    for n in hits[:1]:
        try:
            text = zf.read(n).decode('utf-8', 'replace')
        except Exception:
            return []
        for line in text.splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
                if isinstance(obj, dict):
                    rows.append(obj)
            except Exception:
                bad += 1
    return rows


def zip_version(zf):
    for n in zf.namelist():
        if n.replace('\\', '/').endswith('/VERSION'):
            try:
                return zf.read(n).decode('utf-8', 'replace').strip()
            except Exception:
                return '?'
    return '未知'


def local_version():
    p = os.path.join(ROOT, 'VERSION')
    if not os.path.exists(p):
        return '未知'
    try:
        with open(p, encoding='utf-8') as f:
            return f.read().strip() or '未知'
    except Exception:
        return '未知'


def version_tuple(v):
    m = re.match(r'^(\d+)\.(\d+)\.(\d+)', str(v or ''))
    return tuple(int(x) for x in m.groups()) if m else (0, 0, 0)


def pending_count(rows):
    """下级旧版本产生的「等次日开盘补结算」笔数，合并后仍要留给补结算脚本。"""
    n = 0
    for r in rows or []:
        if r.get('ret') is None and (r.get('pendingNext') or r.get('exitType') == 'wait_next'):
            n += 1
    return n


def discover():
    """返回 [(来源名, signals, results)]"""
    sources = []
    if not os.path.isdir(INCOMING):
        return sources
    for zp in sorted(glob.glob(os.path.join(INCOMING, '*.zip'))):
        try:
            with zipfile.ZipFile(zp) as zf:
                sources.append((
                    os.path.basename(zp) + '（v' + zip_version(zf) + '）',
                    read_zip_jsonl(zf, 'signals.jsonl'),
                    read_zip_jsonl(zf, 'results.jsonl')
                ))
        except Exception as e:
            print('  ! 无法读取压缩包 %s：%s' % (os.path.basename(zp), e))
    for d in sorted(glob.glob(os.path.join(INCOMING, '*'))):
        if not os.path.isdir(d):
            continue
        live_dir = os.path.join(d, 'data', 'live')
        if not os.path.isdir(live_dir):
            live_dir = d  # 直接把 data/live 的三个文件放在目录根也认
        sig, _ = read_lines(os.path.join(live_dir, 'signals.jsonl'))
        res, _ = read_lines(os.path.join(live_dir, 'results.jsonl'))
        if sig or res:
            sources.append((os.path.basename(d) + '（目录）', sig, res))
    return sources


def is_legacy(r):
    """旧 T+0：当天结算且已有收益；新 T+1 的收益只能出现在次日补结算行。"""
    if r.get('legacyT0'):
        return True
    if r.get('ret') is None:
        return False
    d = norm_date(r.get('date'))
    s = norm_date(r.get('settledAt'))
    return bool(d and s and d == s)


def sig_key(r):
    return norm_date(r.get('date'))


def res_key(r):
    return (norm_date(r.get('date')), str(r.get('code') or ''))


def write_lines(path, rows):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w', encoding='utf-8', newline='\n') as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False, separators=(',', ':')) + '\n')


def current_stats():
    try:
        node = os.environ.get('NODE_BIN', 'node')
        code = (
            "const L=require('./js/live.js'),fs=require('fs');"
            "global.window=global;require('./js/auction.js');"
            "const b=global.AUCTION.BACKTEST_BASE;"
            "const rd=p=>fs.readFileSync(p,'utf8').split(/\\r?\\n/).filter(Boolean).map(JSON.parse);"
            "const s=L.stats(rd('data/live/signals.jsonl'),rd('data/live/results.jsonl'),b);"
            "console.log(JSON.stringify({trades:s.trades,days:s.days,verdict:s.verdict,byGrade:s.byGrade}));"
        )
        out = subprocess.run([node, '-e', code], cwd=ROOT, capture_output=True,
                             text=True, encoding='utf-8', timeout=30)
        if out.returncode != 0:
            return None
        return json.loads(out.stdout.strip().splitlines()[-1])
    except Exception:
        return None


def main():
    dry = '--dry-run' in sys.argv
    do_package = '--package' in sys.argv

    sources = discover()
    local_ver = local_version()
    print('本机版本：v%s（代码以本机为准，不覆盖）' % local_ver)
    print('下级训练结果来源：%d 个' % len(sources))
    for name, sig, res in sources:
        m = re.search(r'v(\d+\.\d+\.\d+)', name)
        src_ver = m.group(1) if m else '未知'
        older = version_tuple(src_ver) < version_tuple(local_ver)
        print('  - %s：信号 %d 条，结果 %d 条，待次日结算 %d 条%s' % (
            name, len(sig), len(res), pending_count(res),
            '（版本低于本机，仅取数据）' if older else ''))

    local_sig, bad_sig = read_lines(F_SIG)
    local_res, bad_res = read_lines(F_RES)
    legacy, bad_leg = read_lines(F_LEG)
    if bad_sig or bad_res or bad_leg:
        print('注意：本机日志有 %d/%d/%d 行无法解析（已跳过）' % (bad_sig, bad_res, bad_leg))

    sig_rows = list(local_sig)
    sig_keys = set(sig_key(r) for r in sig_rows if sig_key(r))
    res_rows = list(local_res)
    res_keys = set(res_key(r) for r in res_rows if res_key(r)[0])
    leg_rows = list(legacy)
    leg_keys = set(res_key(r) for r in leg_rows if res_key(r)[0])

    add_sig = dup_sig = add_res = dup_res = add_leg = dup_leg = 0
    for name, sig, res in sources:
        for r in sig:
            k = sig_key(r)
            if not k or k in sig_keys:
                dup_sig += 1
                continue
            sig_rows.append(r)
            sig_keys.add(k)
            add_sig += 1
        for r in res:
            k = res_key(r)
            if not k[0]:
                dup_res += 1
                continue
            if is_legacy(r):
                if k in leg_keys:
                    dup_leg += 1
                    continue
                r = dict(r)
                r['legacyT0'] = True
                r['fromSource'] = name
                leg_rows.append(r)
                leg_keys.add(k)
                add_leg += 1
                continue
            if k in res_keys:
                dup_res += 1
                continue
            r = dict(r)
            r['fromSource'] = name
            res_rows.append(r)
            res_keys.add(k)
            add_res += 1

    print('\n合并结果：')
    print('  信号：新增 %d，重复跳过 %d' % (add_sig, dup_sig))
    print('  结果：新增 %d，重复跳过 %d' % (add_res, dup_res))
    print('  旧 T+0 隔离：新增 %d，重复跳过 %d（不计入胜率）' % (add_leg, dup_leg))

    if not dry:
        write_lines(F_SIG, sig_rows)
        write_lines(F_RES, res_rows)
        if add_leg or leg_rows:
            write_lines(F_LEG, leg_rows)
        print('  已写入 data/live/')

    st = current_stats()
    if st:
        print('  当前 T+1 统计：%d 笔 / %d 天，%s' % (
            st.get('trades', 0), st.get('days', 0), st.get('verdict', '')))
    lines = [
        '# 训练数据合并报告',
        '',
        '- 生成时间：' + datetime.datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
        '- 运行方式：' + ('试运行（未写文件）' if dry else '实际合并'),
        '- 本机版本：v%s（代码与页面以本机为主，下级包只取训练日志）' % local_ver,
        '- 来源数：%d' % len(sources),
        '',
        '## 来源',
        ''
    ]
    if sources:
        for name, sig, res in sources:
            m = re.search(r'v(\d+\.\d+\.\d+)', name)
            src_ver = m.group(1) if m else '未知'
            older = version_tuple(src_ver) < version_tuple(local_ver)
            lines.append('- %s：信号 %d 条，结果 %d 条，待次日结算 %d 条%s' % (
                name, len(sig), len(res), pending_count(res),
                '（版本低于本机，代码不覆盖）' if older else ''))
    else:
        lines.append('- 暂无。把其他电脑导出的 zip 放进 `dist/下级训练结果/` 后再运行。')
    lines += [
        '',
        '## 合并明细',
        '',
        '| 项目 | 新增 | 重复跳过 |',
        '|---|---:|---:|',
        '| 9:25 信号（signals） | %d | %d |' % (add_sig, dup_sig),
        '| 结算结果（results，T+1 口径） | %d | %d |' % (add_res, dup_res),
        '| 旧 T+0 结果（隔离，不计胜率） | %d | %d |' % (add_leg, dup_leg),
        '',
        '- 待次日结算（ret 为空，等补结算）：当前 %d 笔。这些不计入胜率，等有次日开盘价后由补结算脚本追加修正行。' % pending_count(res_rows),
        '',
        '## 当前统计（T+1 口径）',
        ''
    ]
    if st:
        lines.append('- 已结算：%d 笔 / %d 个交易日' % (st.get('trades', 0), st.get('days', 0)))
        lines.append('- 结论：%s' % st.get('verdict', ''))
        lines.append('')
        lines.append('| 分档 | 笔数 | 胜率 | 均值 |')
        lines.append('|---|---:|---:|---:|')
        for g in ('S', 'A', 'B', '*'):
            x = (st.get('byGrade') or {}).get(g) or {}
            if not x.get('n'):
                continue
            lines.append('| %s | %d | %s%% | %s%% |' % (
                '全部' if g == '*' else g + ' 级', x.get('n', 0),
                x.get('winRate', '—'), x.get('avg', '—')))
    else:
        lines.append('- 统计读取失败，请检查 Node 环境。')
    lines += [
        '',
        '## 为什么旧数据要隔离',
        '',
        '旧版本（v1.5.0 及以前）是 T+0 口径：当日触损当日卖、封板按当日收盘计价。',
        '账户实际 T+1，今天买入最早明天才能卖，这类「当日结算」的收益根本执行不了，',
        '混进来会让胜率虚高。它们保存在 `data/live/legacy_results.jsonl`，只作追溯，',
        '页面和统计脚本都不会读取。等下级电脑升级到 v1.6.1+ 产生次日补结算数据后，',
        '再放进来就能正常合并。',
        ''
    ]
    if not dry:
        os.makedirs(DIST, exist_ok=True)
        with open(F_REPORT, 'w', encoding='utf-8', newline='\n') as f:
            f.write('\n'.join(lines))
        print('  报告：' + F_REPORT)

    if do_package and not dry:
        print('\n重新打包 dist 工作台…')
        rc = subprocess.run([sys.executable, os.path.join(ROOT, 'server', 'build_release.py')],
                            cwd=ROOT).returncode
        if rc != 0:
            print('  ! 打包失败')
            return rc
    return 0


if __name__ == '__main__':
    sys.exit(main())
