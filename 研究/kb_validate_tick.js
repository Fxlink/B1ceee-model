// 盘口/承接验证：封板时间、炸板次数、封单比、前期累计涨幅 四组
// 只读 kb-samples.json + dragon-backtest-input.json，不改引擎、不进评分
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

const out = { baseline: stat(base), firstTime: {}, breakCount: {}, sealRatio: {}, priorGain: {} };

// 1) 首次封板时间（分钟数，565=9:25）
const ft = (r, a, b) => r.firstTime != null && r.firstTime >= a && r.firstTime < b;
out.firstTime['9:25竞价封'] = stat(base.filter(r => ft(r, 560, 566)));
out.firstTime['9:25-9:35'] = stat(base.filter(r => ft(r, 566, 576)));
out.firstTime['9:35-10:30'] = stat(base.filter(r => ft(r, 576, 630)));
out.firstTime['10:30-13:00'] = stat(base.filter(r => ft(r, 630, 780)));
out.firstTime['13:00-14:30'] = stat(base.filter(r => ft(r, 780, 870)));
out.firstTime['14:30后'] = stat(base.filter(r => ft(r, 870, 901)));

// 2) 炸板次数
out.breakCount['0次'] = stat(base.filter(r => r.breakCount === 0));
out.breakCount['1-2次'] = stat(base.filter(r => r.breakCount >= 1 && r.breakCount <= 2));
out.breakCount['3-5次'] = stat(base.filter(r => r.breakCount >= 3 && r.breakCount <= 5));
out.breakCount['6次以上'] = stat(base.filter(r => r.breakCount >= 6));

// 3) 封单比 sealRatio
out.sealRatio['<5%'] = stat(base.filter(r => r.sealRatio < 0.05));
out.sealRatio['5-15%'] = stat(base.filter(r => r.sealRatio >= 0.05 && r.sealRatio < 0.15));
out.sealRatio['15-40%'] = stat(base.filter(r => r.sealRatio >= 0.15 && r.sealRatio < 0.40));
out.sealRatio['>=40%'] = stat(base.filter(r => r.sealRatio >= 0.40 && r.sealRatio < 10));

// 4) 前期累计涨幅（D 前一日收盘 vs 60 日前收盘）
const klines = BT.klines || {};
const getArr = (code) => {
  const k = klines[code];
  if (!k) return null;
  if (Array.isArray(k)) return k;
  return k.rows || k.data || null;
};
const idxMap = {};
for (const [code, arr] of Object.entries(klines)) {
  const a = getArr(code);
  if (!a) continue;
  const m = {};
  a.forEach((bar, i) => {
    const d = Array.isArray(bar) ? bar[0] : (bar.d || bar.date || bar.D);
    m[String(d)] = i;
  });
  idxMap[code] = { arr: a, m };
}
const gainOf = (r, back) => {
  const e = idxMap[r.code];
  if (!e) return null;
  const i = e.m[String(r.D)];
  if (i == null || i < back) return null;
  const c = (bar) => (Array.isArray(bar) ? bar[2] : (bar.c || bar.close));
  const c0 = c(e.arr[i - back]), c1 = c(e.arr[i - 1]);
  if (!c0 || !c1) return null;
  return (c1 / c0 - 1) * 100;
};
const enriched = base.map(r => ({ ...r, g60: gainOf(r, 60) })).filter(r => r.g60 != null);
out.priorGainCoverage = { baseN: base.length, withG60: enriched.length };
out.priorGain['<30%'] = stat(enriched.filter(r => r.g60 < 30));
out.priorGain['30-60%'] = stat(enriched.filter(r => r.g60 >= 30 && r.g60 < 60));
out.priorGain['60-100%'] = stat(enriched.filter(r => r.g60 >= 60 && r.g60 < 100));
out.priorGain['>=100%'] = stat(enriched.filter(r => r.g60 >= 100));

const p = path.join(__dirname, '..', 'data', 'kb-tick-validation.json');
fs.writeFileSync(p, JSON.stringify(out, null, 1));
console.log('written', p, 'g60 coverage', JSON.stringify(out.priorGainCoverage));
console.log('baseline', JSON.stringify(out.baseline));
for (const g of ['firstTime', 'breakCount', 'sealRatio', 'priorGain']) {
  console.log('--' + g);
  for (const [k, v] of Object.entries(out[g])) console.log(' ', k, JSON.stringify(v));
}
