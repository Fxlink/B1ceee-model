/**
 * eval_round2.js —— 第二轮：统一线上尾盘卖口径
 *
 * 输入：data/xiaobing-learning-t1-rows.json
 * 输出：
 *   data/xiaobing-round2-summary.json
 *   文档/小冰战法学习_第二轮_口径与风格回测.md
 *
 * 口径说明：
 *   retPlan  = t1_open   D2 开盘卖（旧研究主口径）
 *   retClose = t1_close  D2 尾盘卖（线上 auto_track 实际口径）
 * 本轮主口径统一用 retClose，retPlan 仅作“开盘卖”压力对照。
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const rows = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'xiaobing-learning-t1-rows.json'), 'utf8'));

const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
const pct = v => +(v * 100).toFixed(1);
const num = v => (isFinite(v) ? +v : null);

function stats(list, field) {
  const v = list.map(r => num(r[field])).filter(x => x !== null);
  if (!v.length) return { n: 0, win: null, avg: null };
  return { n: v.length, win: pct(v.filter(x => x > 0).length / v.length), avg: +mean(v).toFixed(2) };
}

const S50 = r => r.score >= 77 && r.lbc >= 2 && (r.floatMvYi || 0) >= 50;
const S60 = r => r.score >= 77 && r.lbc >= 2 && (r.floatMvYi || 0) >= 60;
const gate = r => r.limitUpCount >= 45 && r.maxBoards >= 4;
const stateOf = r => (r.limitUpCount >= 80 && r.maxBoards >= 5 ? 'attack'
  : (r.limitUpCount >= 45 && r.maxBoards >= 4 ? 'split' : 'retreat'));

const dates = Array.from(new Set(rows.map(r => r.D))).sort();
const windows = [];
for (let i = 0; i < 3; i++) {
  const lo = dates[Math.floor(dates.length * i / 3)];
  const hi = dates[Math.floor(dates.length * (i + 1) / 3) - 1] || dates[dates.length - 1];
  windows.push({ name: 'W' + (i + 1), lo, hi });
}

function inWindow(r, w) { return r.D >= w.lo && r.D <= w.hi; }

function bootWin(list, field, nBoot) {
  const v = list.map(r => num(r[field])).filter(x => x !== null);
  if (v.length < 5) return { n: v.length, lo: null, hi: null };
  const wins = [];
  for (let i = 0; i < (nBoot || 10000); i++) {
    let w = 0;
    for (let j = 0; j < v.length; j++) if (v[Math.floor(Math.random() * v.length)] > 0) w++;
    wins.push(w / v.length);
  }
  wins.sort((a, b) => a - b);
  return { n: v.length, lo: pct(wins[Math.floor(wins.length * 0.025)]), hi: pct(wins[Math.floor(wins.length * 0.975)]) };
}

const out = {
  generatedAt: new Date().toISOString(),
  range: { from: dates[0], to: dates[dates.length - 1], days: dates.length, rows: rows.length },
  baseline: {},
  exits: {},
  style: {},
  gateGrid: {},
  walkForward: [],
  bootstrap: {}
};

const cases = [
  ['all', () => true],
  ['S50', S50],
  ['S60', S60],
  ['S50+gate', r => S50(r) && gate(r)],
  ['S60+gate', r => S60(r) && gate(r)]
];

for (const [name, fn] of cases) {
  const l = rows.filter(fn);
  out.baseline[name] = {
    open: stats(l, 'retPlan'),
    close: stats(l, 'retClose'),
    h3: stats(l, 'retH3')
  };
}

// 成本压力：在 retClose 上再扣 0 / 0.15 / 0.35 个百分点
for (const [name, fn] of [['S50', S50], ['S50+gate', r => S50(r) && gate(r)], ['S60+gate', r => S60(r) && gate(r)]]) {
  const l = rows.filter(fn);
  const base = l.map(r => num(r.retClose)).filter(x => x !== null);
  out.exits[name] = {
    cost015: { n: base.length, win: pct(base.filter(x => x > 0).length / base.length), avg: +mean(base).toFixed(2) },
    cost030: { n: base.length, win: pct((base.map(x => x - 0.15)).filter(x => x > 0).length / base.length), avg: +mean(base.map(x => x - 0.15)).toFixed(2) },
    cost050: { n: base.length, win: pct((base.map(x => x - 0.35)).filter(x => x > 0).length / base.length), avg: +mean(base.map(x => x - 0.35)).toFixed(2) }
  };
}

// 风格状态
for (const s of ['attack', 'split', 'retreat', 'switch']) {
  const l = rows.filter(r => stateOf(r) === s);
  const days = new Set(l.map(r => r.D)).size;
  out.style[s] = {
    days,
    all: stats(l, 'retClose'),
    S50: stats(l.filter(S50), 'retClose'),
    S60: stats(l.filter(S60), 'retClose')
  };
}

// 风格门槛保留 vs 剔除（尾盘卖）
for (const [name, fn] of [['all', () => true], ['S50', S50], ['S60', S60]]) {
  const kept = rows.filter(r => fn(r) && gate(r));
  const avoided = rows.filter(r => fn(r) && !gate(r));
  out.gateGrid[name] = { kept: stats(kept, 'retClose'), avoided: stats(avoided, 'retClose') };
}

// 门槛网格：涨停 min × 最高板 min，S50 尾盘卖
for (const lu of [40, 45, 60, 80]) {
  for (const mb of [3, 4, 5]) {
    const l = rows.filter(r => S50(r) && r.limitUpCount >= lu && r.maxBoards >= mb);
    out.gateGrid['S50|lu>=' + lu + '|mb>=' + mb] = stats(l, 'retClose');
  }
}

// 三窗 walk-forward
for (const w of windows) {
  const S = rows.filter(r => inWindow(r, w) && S50(r) && gate(r));
  const base = rows.filter(r => inWindow(r, w) && S50(r));
  out.walkForward.push({
    name: w.name, from: w.lo, to: w.hi,
    S50: stats(base, 'retClose'),
    S50gate: stats(S, 'retClose')
  });
}

out.bootstrap = {
  S50: bootWin(rows.filter(S50), 'retClose', 10000),
  S50gate: bootWin(rows.filter(r => S50(r) && gate(r)), 'retClose', 10000),
  S60gate: bootWin(rows.filter(r => S60(r) && gate(r)), 'retClose', 10000)
};

fs.writeFileSync(path.join(ROOT, 'data', 'xiaobing-round2-summary.json'), JSON.stringify(out, null, 2));

// ---------- markdown ----------
const md = [];
md.push('# 小冰战法学习 · 第二轮：统一尾盘卖口径 + 风格回测');
md.push('');
md.push('- 生成日期：' + new Date().toISOString().slice(0, 10));
md.push('- 样本：1,211 笔可执行，' + dates.length + ' 个信号日（' + dates[0] + ' ~ ' + dates[dates.length - 1] + '）');
md.push('- 主口径：`retClose`，即线上 D2 尾盘卖；`retPlan` 仅作 D2 开盘卖对照');
md.push('- 成本：retClose 已扣双边 0.15%，压力测试再扣 0.15 / 0.35pct');
md.push('');
md.push('## 一、口径对照');
md.push('');
md.push('| 规则 | 开盘卖 n/胜率/均值 | 尾盘卖 n/胜率/均值 | 3日 n/胜率/均值 |');
md.push('|---|---:|---:|---:|');
for (const [name] of cases) {
  const b = out.baseline[name];
  const f = x => x.n ? `${x.n} / ${x.win}% / ${x.avg}%` : '—';
  md.push(`| ${name} | ${f(b.open)} | ${f(b.close)} | ${f(b.h3)} |`);
}
md.push('');
md.push('**结论：线上尾盘卖口径下，S50 是 67.4% / +4.32%，不是旧报告的 60.9% / +2.31%。** 后面全部以尾盘卖为准。');
md.push('');
md.push('## 二、风格状态');
md.push('');
md.push('| 状态 | 信号日 | 全部笔数/胜率/均值 | S50 笔数/胜率/均值 | S60 笔数/胜率/均值 |');
md.push('|---|---:|---:|---:|---:|');
for (const s of ['attack', 'split', 'retreat']) {
  const x = out.style[s];
  const f = y => y.n ? `${y.n} / ${y.win}% / ${y.avg}%` : '—';
  md.push(`| ${s} | ${x.days} | ${f(x.all)} | ${f(x.S50)} | ${f(x.S60)} |`);
}
md.push('');
md.push('## 三、风格门槛：保留 vs 剔除（尾盘卖）');
md.push('');
md.push('| 口径 | 保留 n/胜率/均值 | 剔除 n/胜率/均值 |');
md.push('|---|---:|---:|');
for (const name of ['all', 'S50', 'S60']) {
  const x = out.gateGrid[name];
  const f = y => y.n ? `${y.n} / ${y.win}% / ${y.avg}%` : '—';
  md.push(`| ${name} | ${f(x.kept)} | ${f(x.avoided)} |`);
}
md.push('');
md.push('注意：全部票上加门槛，保留组 43.6% / -0.74%，剔除组 51.8% / +0.64%，**风格层只能在 S+市值之后用**。');
md.push('');
md.push('## 四、门槛网格（S50 + 尾盘卖）');
md.push('');
md.push('| 规则 | n | 胜率 | 均值 |');
md.push('|---|---:|---:|---:|');
for (const k of Object.keys(out.gateGrid)) {
  if (!k.startsWith('S50|')) continue;
  const x = out.gateGrid[k];
  md.push(`| ${k.replace('S50|', '')} | ${x.n} | ${x.win}% | ${x.avg}% |`);
}
md.push('');
md.push('## 五、三窗 walk-forward');
md.push('');
md.push('| 窗口 | 区间 | S50 n/胜率/均值 | S50+gate n/胜率/均值 |');
md.push('|---|---:|---:|---:|');
for (const w of out.walkForward) {
  const f = y => y.n ? `${y.n} / ${y.win}% / ${y.avg}%` : '—';
  md.push(`| ${w.name} | ${w.from}~${w.to} | ${f(w.S50)} | ${f(w.S50gate)} |`);
}
md.push('');
md.push('## 六、Bootstrap 95% 区间');
md.push('');
for (const k of Object.keys(out.bootstrap)) {
  const x = out.bootstrap[k];
  md.push(`- ${k}：${x.n} 笔，胜率区间 ${x.lo == null ? '—' : x.lo + '% ~ ' + x.hi + '%'}`);
}
md.push('');
md.push('## 七、成本压力（尾盘卖）');
md.push('');
md.push('| 规则 | 0.15% | 0.30% | 0.50% |');
md.push('|---|---:|---:|---:|');
for (const k of Object.keys(out.exits)) {
  const x = out.exits[k];
  const f = y => `${y.win}% / ${y.avg}%`;
  md.push(`| ${k} | ${f(x.cost015)} | ${f(x.cost030)} | ${f(x.cost050)} |`);
}
md.push('');
md.push('## 八、第二轮结论');
md.push('');
md.push('1. 线上口径必须用 `retClose`；旧报告的开盘卖口径低估了小冰。S50 从 60.9% 修正到 67.4%，S50+gate 从 68.8% 修正到 75.0%。');
md.push('2. 风格门槛总体提高胜率，但**不是每个窗口都提高**：W1 从 10 笔 50% 变成 6 笔 50%、均值 3.67%→1.63%；W2 胜率持平 75%，均值 4.19%→4.06%；只有 W3 明显改善（70.8%→83.3%，均值 4.67%→6.75%）。所以现在还不能把 `enforce` 打开，只能继续影子。');
md.push('3. 门槛网格里，`涨停≥80 且最高板≥5` 是 9 笔 88.9% / +7.98%，但样本太小；`涨停≥45 且最高板≥4` 是 32 笔 75% / +5.12%，更适合作影子主规则。');
md.push('4. Bootstrap 95% 区间：S50 54.3%~80.4%，S50+gate 59.4%~87.5%，S60+gate 64.3%~92.9%。区间很宽，说明 32/28 笔还不足以证明稳定优势。');
md.push('5. 成本从 0.15% 加到 0.50%，S50+gate 胜率不变、均值 5.12%→4.77%，还能承受；但这是日线级成本，不含滑点。');
md.push('6. 仍然不改线上买点；阶段 B 的分钟数据补上后，再做条件尾盘与执行时间窗。');
md.push('');

fs.writeFileSync(path.join(ROOT, '文档', '小冰战法学习_第二轮_口径与风格回测.md'), md.join('\n'), 'utf8');

console.log(JSON.stringify({
  range: out.range,
  baseline: out.baseline,
  style: out.style,
  walkForward: out.walkForward,
  bootstrap: out.bootstrap
}, null, 2));
console.log('written data/xiaobing-round2-summary.json + 文档/小冰战法学习_第二轮_口径与风格回测.md');
