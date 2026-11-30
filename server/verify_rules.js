/**
 * 教材规则 · 实盘验证（可重复运行）
 * ------------------------------------------------------------------
 * 把「教材规则 / 回测结论」和「已结算的实盘日志」放在同一张表上对照，
 * 每次多一天数据重跑一次即可，不写死任何一天的结果。
 *
 * 输入：
 *   data/live/signals.jsonl              9:25 信号（含 picks / blocked）
 *   data/live/results.jsonl              结果（amend 行覆盖原行）
 *   data/auction-backtest-t1-result.json T+1 口径回测基准（账户一致）
 *
 * 输出：
 *   控制台分档表 + data/live/validation-summary.json
 *
 * 重要：单日样本只作「初步检验」，不改评分参数；只有连续多日同向才升级结论。
 *
 * 运行：node server/verify_rules.js
 */
const fs = require('fs');
const path = require('path');
const LIVE = require(path.join(__dirname, '..', 'js', 'live.js'));

const ROOT = path.join(__dirname, '..');
const F_SIG = path.join(ROOT, 'data', 'live', 'signals.jsonl');
const F_RES = path.join(ROOT, 'data', 'live', 'results.jsonl');
const F_BT = path.join(ROOT, 'data', 'auction-backtest-t1-result.json');
const F_OUT = path.join(ROOT, 'data', 'live', 'validation-summary.json');

function readJsonl(p) {
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, 'utf8').split(/\r?\n/).filter(Boolean).map(l => { try { return JSON.parse(l); } catch (e) { return null; } }).filter(Boolean);
}
const avg = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
const win = a => a.filter(x => x.ret > 0).length;
const pct = x => x == null ? '--' : (x >= 0 ? '+' : '') + x.toFixed(2) + '%';
const isMain = c => /^(60|00)/.test(String(c));

/** 结算后的有效结果：同 (date,code) 后写覆盖先写，且必须有 ret */
function settledResults() {
  const u = {};
  readJsonl(F_RES).forEach(r => { if (r && r.code) u[r.date + '|' + r.code] = r; });
  return Object.keys(u).map(k => u[k]).filter(r => typeof r.ret === 'number' && isFinite(r.ret));
}
function stat(arr) {
  const n = arr.length, w = win(arr), wr = n ? w / n * 100 : null, m = avg(arr.map(x => x.ret));
  return { n, win: w, winRate: wr == null ? null : +wr.toFixed(1), avg: m == null ? null : +m.toFixed(2) };
}
function show(label, s) {
  console.log('  ' + label.padEnd(22) + ' n=' + String(s.n).padStart(3) +
    ' 胜' + String(s.win).padStart(3) + '/' + String(s.n).padStart(3) +
    ' 胜率' + String(s.winRate == null ? '--' : s.winRate.toFixed(1) + '%').padStart(7) +
    ' 均值' + pct(s.avg).padStart(9));
}
function baseOf(bt, key) {
  const b = bt && bt.byGrade && bt.byGrade[key];
  return b && b.n ? { n: b.n, winRate: b.winRate, avg: b.mean } : null;
}

function main() {
  const sigs = readJsonl(F_SIG);
  const res = settledResults();
  const bt = fs.existsSync(F_BT) ? JSON.parse(fs.readFileSync(F_BT, 'utf8')) : null;
  const sig = sigs[sigs.length - 1] || null;
  // 结果行没存高开幅度，从同日信号补回，供高开分档检验
  if (sig && sig.picks) {
    const meta = {};
    sig.picks.forEach(p => { meta[sig.date + '|' + p.code] = p; });
    res.forEach(r => {
      const m = meta[r.date + '|' + r.code];
      if (m && r.gap == null) r.gap = m.gap;
    });
  }

  console.log('=== 实盘样本 ===');
  console.log('  信号日 ' + (sig ? sig.date : '无') + '，已结算 ' + res.length + ' 笔，日期 ' +
    [...new Set(res.map(r => r.date))].join('/'));

  const groups = {};
  groups.all = stat(res);
  groups.main = stat(res.filter(r => isMain(r.code)));
  groups.nonMain = stat(res.filter(r => !isMain(r.code)));
  ['S', 'A', 'B'].forEach(g => { groups[g] = stat(res.filter(r => r.grade === g)); });
  groups.mainS = stat(res.filter(r => isMain(r.code) && r.grade === 'S'));
  groups.mainA = stat(res.filter(r => isMain(r.code) && r.grade === 'A'));
  groups.mainB = stat(res.filter(r => isMain(r.code) && r.grade === 'B'));
  groups.gap46 = stat(res.filter(r => r.gap >= 6));   // 信号里的高开幅度若存在
  console.log('\n=== 实盘分档（T+1 次日开盘卖）===');
  Object.keys(groups).forEach(k => show(k, groups[k]));

  console.log('\n=== 与 T+1 回测基准对照 ===');
  const cmp = {};
  [['S', 'S 级'], ['A', 'A 级'], ['B', 'B 级']].forEach(([k, label]) => {
    const b = baseOf(bt, k), a = groups[k];
    if (!b) { console.log('  ' + label + '：无 T+1 基准'); return; }
    const dwr = a.winRate == null ? null : +(a.winRate - b.winRate).toFixed(1);
    const davg = a.avg == null ? null : +(a.avg - b.avg).toFixed(2);
    const tag = a.n < 10 ? '样本<10，只作观察' : (dwr < -15 ? '胜率明显低于基准' : (davg < -1.5 ? '收益明显低于基准' : '暂在波动范围'));
    cmp[k] = { actual: a, baseline: b, diffWinRate: dwr, diffAvg: davg, verdict: tag };
    console.log('  ' + label + ' 实盘 ' + pct(a.winRate) + '/' + pct(a.avg) +
      '  基准 ' + pct(b.winRate) + '/' + pct(b.avg) +
      '  差 ' + (dwr == null ? '--' : dwr + 'pct') + ' / ' + pct(davg) + ' → ' + tag);
  });

  // 排除组：只有信号里有 blocked 且带 K 线缓存时才统计（不强行造数）
  const klPath = path.join(ROOT, 'data', '_validate_kline.json');
  let excluded = null;
  if (sig && sig.blocked && fs.existsSync(klPath)) {
    const kl = JSON.parse(fs.readFileSync(klPath, 'utf8'));
    const rows = [];
    for (const p of sig.blocked) {
      const bars = (kl[p.code] || {}).rows || [];
      const b = bars.find(x => x.date === sig.date);
      const b2 = bars[bars.indexOf(b) + 1];
      if (!b || !b2 || !(b.open > 0) || !(b2.open > 0)) continue;
      rows.push({ code: p.code, reason: p.reason, ret: (b2.open / b.open - 1) * 100 - 0.15 });
    }
    excluded = stat(rows);
    const byReason = {};
    rows.forEach(r => { const k = r.reason.split('，')[0].split('（')[0]; (byReason[k] = byReason[k] || []).push(r); });
    console.log('\n=== 被排除标的（假设当日开盘买入，次日开盘卖）===');
    show('全部排除', excluded);
    Object.keys(byReason).forEach(k => show(k, stat(byReason[k])));
  }

  const out = {
    generatedAt: new Date().toISOString(),
    sample: { signalDate: sig && sig.date, settled: res.length, dates: [...new Set(res.map(r => r.date))] },
    groups, compare: cmp, excluded,
    note: '单日或少量样本只作初步检验，不足以修改评分阈值；口径=T+1次日开盘卖，与账户一致。',
  };
  fs.writeFileSync(F_OUT, JSON.stringify(out, null, 1), 'utf8');
  console.log('\n已写入 ' + F_OUT);
}
Promise.resolve().then(main).catch(e => { console.error(e); process.exitCode = 1; });
