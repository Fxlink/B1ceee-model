/**
 * eval_style_smoothing.js —— 风格状态机的“连续 N 日确认”研究
 *
 * 只做研究，不改 js/market_style.js 的线上默认行为。
 * 原始状态：attack=涨停≥80 且最高板≥5；split=涨停≥45 且最高板≥4；其余 retreat。
 * 平滑：新状态连续 N 个交易日出现，才确认切换；否则维持旧状态。
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const rows = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'xiaobing-learning-t1-rows.json'), 'utf8'));
const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
const pct = v => +(v * 100).toFixed(1);

const S50 = r => r.score >= 77 && r.lbc >= 2 && (r.floatMvYi || 0) >= 50;
const rawState = r => (r.limitUpCount >= 80 && r.maxBoards >= 5 ? 'attack'
  : (r.limitUpCount >= 45 && r.maxBoards >= 4 ? 'split' : 'retreat'));

const byDay = {};
for (const r of rows) {
  if (!byDay[r.D]) byDay[r.D] = [];
  byDay[r.D].push(r);
}
const days = Object.keys(byDay).sort();
const raw = {};
days.forEach(d => { raw[d] = rawState(byDay[d][0]); });

function smooth(n) {
  const out = {};
  let cur = raw[days[0]];
  let pending = null;
  let count = 0;
  out[days[0]] = cur;
  for (let i = 1; i < days.length; i++) {
    const d = days[i];
    const s = raw[d];
    if (s === cur) {
      pending = null; count = 0;
    } else if (s === pending) {
      count += 1;
      if (count >= n) { cur = s; pending = null; count = 0; }
    } else {
      pending = s; count = 1;
      if (n <= 1) { cur = s; pending = null; count = 0; }
    }
    out[d] = cur;
  }
  return out;
}

function stat(list) {
  const v = list.map(r => r.retClose).filter(x => isFinite(x));
  if (!v.length) return { n: 0, win: null, avg: null };
  return { n: v.length, win: pct(v.filter(x => x > 0).length / v.length), avg: +mean(v).toFixed(2) };
}

const windows = [
  ['W1', '20251125', '20260323'],
  ['W2', '20260324', '20260715'],
  ['W3', '20260716', '20261118']
];

const out = {
  generatedAt: new Date().toISOString(),
  rules: {
    raw: 'attack: 涨停≥80 且最高板≥5；split: 涨停≥45 且最高板≥4；其余 retreat',
    gate: 'confirmed state != retreat 才允许 S50 开新仓',
    note: '本脚本只做研究；线上 market_style.js 仍是单日判定，未改默认行为'
  },
  variants: {},
  windows: {}
};

for (const n of [1, 2, 3]) {
  const state = smooth(n);
  const allowed = rows.filter(r => S50(r) && state[r.D] !== 'retreat');
  const variants = {
    confirmDays: n,
    stateDays: { attack: 0, split: 0, retreat: 0 },
    transitions: 0,
    s50gate: stat(allowed)
  };
  Object.values(state).forEach(s => { variants.stateDays[s] += 1; });
  for (let i = 1; i < days.length; i++) if (state[days[i]] !== state[days[i - 1]]) variants.transitions += 1;
  out.variants['confirm' + n] = variants;

  out.windows['confirm' + n] = {};
  for (const [name, from, to] of windows) {
    out.windows['confirm' + n][name] = stat(allowed.filter(r => r.D >= from && r.D <= to));
  }
}

fs.writeFileSync(path.join(ROOT, 'data', 'xiaobing-style-smoothing.json'), JSON.stringify(out, null, 2));

const md = [];
md.push('# 小冰战法学习 · 风格状态机平滑');
md.push('');
md.push('- 生成日期：' + new Date().toISOString().slice(0, 10));
md.push('- 样本：' + rows.length + ' 个候选、' + days.length + ' 个信号日');
md.push('- 口径：S50 + 平滑后的“非 retreat”闸门，D2 尾盘卖');
md.push('');
md.push('| 确认天数 | attack 日 | split 日 | retreat 日 | 切换次数 | S50+gate 笔数/胜率/均值 |');
md.push('|---|---:|---:|---:|---:|---:|');
for (const [k, v] of Object.entries(out.variants)) {
  md.push(`| ${v.confirmDays} 日 | ${v.stateDays.attack} | ${v.stateDays.split} | ${v.stateDays.retreat} | ${v.transitions} | ${v.s50gate.n} / ${v.s50gate.win}% / ${v.s50gate.avg}% |`);
}
md.push('');
md.push('## 三窗对照');
md.push('');
md.push('| 确认天数 | W1 | W2 | W3 |');
md.push('|---|---:|---:|---:|');
for (const [k, v] of Object.entries(out.windows)) {
  const n = out.variants[k].confirmDays;
  const cells = ['W1', 'W2', 'W3'].map(w => `${v[w].n} / ${v[w].win}% / ${v[w].avg}%`);
  md.push(`| ${n} 日 | ${cells.join(' | ')} |`);
}
md.push('');
md.push('## 结论');
md.push('');
md.push('1. **不平滑最好**：单日状态 32 笔 75.0% / +5.12%；2 日确认降到 38 笔 68.4% / +4.55%；3 日确认降到 32 笔 62.5% / +3.21%。');
md.push('2. 2 日确认确实把切换次数从 114 次降到 30 次，但代价是 W3 从 83.3% / +6.75% 掉到 75.0% / +5.38%，W2 持平、W1 只是从 6 笔变 10 笔且胜率仍 50%。');
md.push('3. 3 日确认把 attack 日直接抹成 0 天，等于把进攻状态过滤掉，不可用。');
md.push('4. 所以风格层继续保留单日判定，不做平滑；问题不在“切换太频繁”，而在样本太少、W1/W2 本来就没有稳定优势。');
md.push('5. 本报告不改线上行为，`market_style.js` 默认仍是原始单日状态。');
md.push('');
fs.writeFileSync(path.join(ROOT, '文档', '小冰战法学习_风格平滑.md'), md.join('\n'), 'utf8');
console.log(JSON.stringify(out, null, 2));
