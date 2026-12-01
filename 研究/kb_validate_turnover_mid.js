// 复核「换手 20–30% 组胜率 48.6%」是否真信号：二项检验、按年切分、bootstrap、相邻带宽
const fs = require('fs');
const path = require('path');
const S = require(path.join(__dirname, '..', 'data', 'kb-samples.json'));
const rows = Array.isArray(S) ? S : (S.samples || S.rows || []);
const base = rows.filter(r => r.main && !r.st && r.buyable);

const stat = (arr) => {
  const n = arr.length;
  if (!n) return { n: 0, mean: null, win: null };
  const mean = arr.reduce((a, b) => a + b.ret, 0) / n;
  const win = arr.filter(r => r.ret > 0).length / n * 100;
  return { n, mean: +mean.toFixed(3), win: +win.toFixed(1) };
};

const pWin = base.filter(r => r.ret > 0).length / base.length; // 基线胜率

// 二项检验（正态近似）：胜率是否显著高于基线
const binom = (k, n, p0) => {
  const p = k / n;
  const se = Math.sqrt(p0 * (1 - p0) / n);
  const z = (p - p0) / se;
  return { p: +(p * 100).toFixed(1), z: +z.toFixed(2) };
};

const mid = base.filter(r => r.turnover >= 20 && r.turnover < 30);
const wide = base.filter(r => r.turnover >= 15 && r.turnover < 25);

// bootstrap 均值置信区间
const boot = (arr, iters = 2000) => {
  const n = arr.length;
  const means = [];
  for (let i = 0; i < iters; i++) {
    let s = 0;
    for (let j = 0; j < n; j++) s += arr[Math.floor(Math.random() * n)].ret;
    means.push(s / n);
  }
  means.sort((a, b) => a - b);
  return { lo: +means[Math.floor(iters * 0.025)].toFixed(3), hi: +means[Math.floor(iters * 0.975)].toFixed(3) };
};

// 按年切分（D 前四位）
const byYear = (arr) => {
  const g = {};
  for (const r of arr) {
    const y = String(r.D).slice(0, 4);
    g[y] = g[y] || [];
    g[y].push(r);
  }
  const o = {};
  for (const [y, a] of Object.entries(g)) o[y] = stat(a);
  return o;
};

const out = {
  baseline: { ...stat(base), pWin: +(pWin * 100).toFixed(1) },
  mid2030: { ...stat(mid), binomVsBase: binom(mid.filter(r => r.ret > 0).length, mid.length, pWin), bootMeanCI: boot(mid) },
  wide1525: { ...stat(wide), bootMeanCI: boot(wide) },
  midByYear: byYear(mid),
  midSampleList: mid.map(r => ({ D: r.D, code: r.code, name: r.name, turnover: r.turnover, lbc: r.lbc, gap: r.gap, mv: r.floatMvYi, amt: r.amountYi, ret: r.ret }))
};

const p = path.join(__dirname, '..', 'data', 'kb-turnover-mid-check.json');
fs.writeFileSync(p, JSON.stringify(out, null, 1));
console.log('written', p);
console.log('baseline', JSON.stringify(out.baseline));
console.log('mid 20-30', JSON.stringify(out.mid2030));
console.log('wide 15-25', JSON.stringify(out.wide1525));
console.log('midByYear', JSON.stringify(out.midByYear));
