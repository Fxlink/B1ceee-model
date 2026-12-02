// 执行版资金曲线 · 尾盘卖口径对照
// 同一笔交易（买入：D1 开盘价），只把卖出从「D2 开盘」换成「D1 收盘」
const fs = require('fs');
const path = require('path');
const S = require(path.join(__dirname, '..', 'data', 'kb-samples.json'));
const IN = JSON.parse(fs.readFileSync('D:/股神第一步/data-资产备份/data/dragon-backtest-input.json', 'utf8'));
const rows = S.rows || [];
const kl = IN.klines || {};
const COST = 0.15;

const day = {};
for (const r of rows) {
  const d = r.D;
  if (!day[d]) day[d] = { maxBoards: 0, dist: {}, rows: [] };
  day[d].maxBoards = Math.max(day[d].maxBoards, r.maxBoards || 0);
  if (r.lbcDist) for (const [k, v] of Object.entries(r.lbcDist)) day[d].dist[k] = Math.max(day[d].dist[k] || 0, v);
  day[d].rows.push(r);
}
const teamGaps = (d) => {
  const o = day[d];
  if (!o) return null;
  let g = 0;
  for (let b = 2; b <= o.maxBoards; b++) if (!o.dist[b]) g++;
  return g;
};

const barOf = (code, date) => {
  const arr = kl[code];
  if (!arr) return null;
  for (const b of arr) if (String(b[0]).replace(/-/g, '').slice(0, 8) === date) return b;
  return null;
};

const CAP0 = 100000, POS = 0.3;
const picked = [];
const dates = Object.keys(day).sort();
for (const D of dates) {
  const g = teamGaps(D);
  if (g === null || g >= 2) continue;
  const cands = day[D].rows.filter(r =>
    r.main && !r.st && r.buyable && r.lbc === 1 &&
    r.amountYi >= 5 && r.amountYi < 20 && r.turnover < 30 &&
    r.firstTime > 570 && r.gap >= 4 && r.gap < 6
  );
  if (!cands.length) continue;
  const pick = cands.slice().sort((a, b) => b.score - a.score)[0];
  // T+1：D1 开盘买入，最早 D2 才能卖。尾盘卖 = D2 收盘价。
  const arr = kl[pick.code];
  let retClose = null, retD1close = null, shrinkAccel = false;
  if (arr) {
    const i = arr.findIndex(b => String(b[0]).replace(/-/g, '').slice(0, 8) === pick.D1);
    if (i >= 0) {
      const o = arr[i][1];
      retD1close = +((arr[i][2] / o - 1) * 100 - COST).toFixed(3); // 违反 T+1，仅作对照
      if (arr[i + 1]) retClose = +((arr[i + 1][2] / o - 1) * 100 - COST).toFixed(3);
      if (i >= 1) shrinkAccel = pick.lbc >= 2 && arr[i][5] < arr[i - 1][5];
    }
  }
  const retCombo = shrinkAccel ? pick.ret : retClose;
  picked.push({ D: pick.D, D1: pick.D1, code: pick.code, name: pick.name, score: pick.score, gap: pick.gap, lbc: pick.lbc, shrinkAccel, retOpen: pick.ret, retClose, retD1close, retCombo });
}

const miss = picked.filter(t => t.retClose === null).length;

const runCurve = (key, label) => {
  let cap = CAP0, peak = CAP0, maxDD = 0, ddDate = '';
  const curve = [];
  for (const t of picked) {
    if (t[key] === null) continue;
    const pnl = cap * POS * (t[key] / 100);
    cap += pnl;
    peak = Math.max(peak, cap);
    const dd = (cap / peak - 1) * 100;
    if (dd < maxDD) { maxDD = dd; ddDate = t.D1; }
    curve.push({ date: t.D1, code: t.code, name: t.name, ret: t[key], pnl: +pnl.toFixed(2), capital: +cap.toFixed(2), ddPct: +dd.toFixed(2) });
  }
  const n = curve.length;
  const mean = n ? curve.reduce((a, b) => a + b.ret, 0) / n : 0;
  const win = n ? curve.filter(c => c.ret > 0).length / n * 100 : 0;
  const sd = n > 1 ? Math.sqrt(curve.reduce((a, b) => a + Math.pow(b.ret - mean, 2), 0) / (n - 1)) : 0;
  const tStat = sd ? mean / (sd / Math.sqrt(n)) : 0;
  return {
    label, n, meanRet: +mean.toFixed(3), win: +win.toFixed(1), tStat: +tStat.toFixed(2),
    finalCapital: +cap.toFixed(0), totalReturnPct: +((cap / CAP0 - 1) * 100).toFixed(1),
    maxDrawdownPct: +maxDD.toFixed(2), maxDrawdownDate: ddDate, curve
  };
};

const openRes = runCurve('retOpen', '次日(D2)开盘卖');
const closeRes = runCurve('retClose', '次日(D2)尾盘卖');
const illegalRes = runCurve('retD1close', 'D1收盘卖（违反T+1，仅对照）');
const comboRes = runCurve('retCombo', '缩量加速开盘卖/其余尾盘卖');

// 配对差
const diffs = picked.filter(t => t.retClose !== null).map(t => t.retClose - t.retOpen);
const m = diffs.reduce((a, b) => a + b, 0) / diffs.length;
const sd = Math.sqrt(diffs.reduce((a, b) => a + Math.pow(b - m, 2), 0) / (diffs.length - 1));
const tPair = m / (sd / Math.sqrt(diffs.length));

const cmp = {
  open: { ...openRes, curve: undefined },
  close: { ...closeRes, curve: undefined },
  illegalD1close: { ...illegalRes, curve: undefined },
  combo: { ...comboRes, curve: undefined },
  paired: { n: diffs.length, meanDiff: +m.toFixed(3), t: +tPair.toFixed(2), closeWins: diffs.filter(x => x > 0).length }
};

const csv = ['买入日,代码,名称,开盘卖收益%,尾盘卖收益%,差额,开盘卖资金,尾盘卖资金']
  .concat(picked.map(t => [t.D1, t.code, t.name, t.retOpen, t.retClose === null ? '' : t.retClose, t.retClose === null ? '' : +(t.retClose - t.retOpen).toFixed(3)].join(',')));
const csv2 = csv;
// 资金曲线长表：三条线并列
const longRows = [];
openRes.curve.forEach((c, i) => {
  const cc = closeRes.curve[i];
  const co = comboRes.curve[i];
  longRows.push([c.date, c.code, c.name, c.ret, c.capital, c.ddPct,
    cc ? cc.ret : '', cc ? cc.capital : '', cc ? cc.ddPct : '',
    co ? co.ret : '', co ? co.capital : '', co ? co.ddPct : ''].join(','));
});
const outCsv = path.join(__dirname, '..', '文档', '执行版资金曲线_尾盘卖对照.csv');
fs.writeFileSync(outCsv, '\ufeff' + ['买入日,代码,名称,开盘卖收益%,开盘卖资金,开盘卖回撤%,尾盘卖收益%,尾盘卖资金,尾盘卖回撤%,组合规则收益%,组合规则资金,组合规则回撤%'].concat(longRows).join('\n'), 'utf8');
fs.writeFileSync(path.join(__dirname, '..', 'data', 'kb-equity-close.json'), JSON.stringify({ picked, missingBars: miss, cmp }, null, 1));

console.log('missing bars:', miss, '/', picked.length);
console.log(JSON.stringify(cmp, null, 1));
console.log('written', outCsv);
