// 筹码/换手验证：当日换手分档、异常放量倍数（D 日成交额 / 前5日均额）、一字票剔除后的换手二板
const fs = require('fs');
const path = require('path');
const S = require(path.join(__dirname, '..', 'data', 'kb-samples.json'));
const rows = Array.isArray(S) ? S : (S.samples || S.rows || []);
const BT = require(path.join(__dirname, '..', 'data', 'dragon-backtest-input.json'));
const base = rows.filter(r => r.main && !r.st && r.buyable);

const stat = (arr) => {
  const n = arr.length;
  if (!n) return { n: 0, mean: null, win: null, t: null };
  const rets = arr.map(r => r.ret);
  const mean = rets.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, n - 1));
  const win = arr.filter(r => r.ret > 0).length / n * 100;
  const t = n > 1 ? mean / (sd / Math.sqrt(n)) : null;
  return { n, mean: +mean.toFixed(3), win: +win.toFixed(1), t: t === null ? null : +t.toFixed(2) };
};

const out = { baseline: stat(base), turnover: {}, volRatio: {}, turnoverBoard2: {} };

// 1) 当日换手分档（教材：巨量换手非前排不接力）
out.turnover['<5%'] = stat(base.filter(r => r.turnover < 5));
out.turnover['5-10%'] = stat(base.filter(r => r.turnover >= 5 && r.turnover < 10));
out.turnover['10-20%'] = stat(base.filter(r => r.turnover >= 10 && r.turnover < 20));
out.turnover['20-30%'] = stat(base.filter(r => r.turnover >= 20 && r.turnover < 30));
out.turnover['>=30%'] = stat(base.filter(r => r.turnover >= 30));

// 2) 异常放量：D 日成交额 / 前 5 日均额
const klines = BT.klines || {};
const idxMap = {};
for (const [code, arr] of Object.entries(klines)) {
  const m = {};
  arr.forEach((bar, i) => { m[String(Array.isArray(bar) ? bar[0] : bar.d)] = i; });
  idxMap[code] = { arr, m };
}
const amt = (bar) => (Array.isArray(bar) ? bar[6] : bar.amount);
const volRatioOf = (r) => {
  const e = idxMap[r.code];
  if (!e) return null;
  const i = e.m[String(r.D)];
  if (i == null || i < 5) return null;
  const prev = [];
  for (let k = i - 5; k < i; k++) prev.push(amt(e.arr[k]));
  const avg = prev.reduce((a, b) => a + b, 0) / prev.length;
  if (!avg || !amt(e.arr[i])) return null;
  return amt(e.arr[i]) / avg;
};
const enriched = base.map(r => ({ ...r, vr: volRatioOf(r) })).filter(r => r.vr != null);
out.volRatioCoverage = { baseN: base.length, withVr: enriched.length };
out.volRatio['<2倍'] = stat(enriched.filter(r => r.vr < 2));
out.volRatio['2-4倍'] = stat(enriched.filter(r => r.vr >= 2 && r.vr < 4));
out.volRatio['4-7倍'] = stat(enriched.filter(r => r.vr >= 4 && r.vr < 7));
out.volRatio['>=7倍'] = stat(enriched.filter(r => r.vr >= 7));

// 3) 「换手二板」：lbc=2 且非一字（firstTime > 570 即 9:30 后封）
const b2 = base.filter(r => r.lbc === 2);
out.turnoverBoard2.all = stat(b2);
out.turnoverBoard2.huanShou = stat(b2.filter(r => r.firstTime > 570));
out.turnoverBoard2.yiZi = stat(b2.filter(r => r.firstTime <= 570));

const p = path.join(__dirname, '..', 'data', 'kb-turnover-validation.json');
fs.writeFileSync(p, JSON.stringify(out, null, 1));
console.log('written', p, JSON.stringify(out.volRatioCoverage));
for (const g of ['turnover', 'volRatio', 'turnoverBoard2']) {
  console.log('--' + g);
  for (const [k, v] of Object.entries(out[g])) console.log(' ', k, JSON.stringify(v));
}
