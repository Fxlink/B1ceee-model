// 执行版年度资金曲线：滞后闸门（昨日收盘口径）+ 单票规则 + 3 成仓复利
const fs = require('fs');
const path = require('path');
const S = require(path.join(__dirname, '..', 'data', 'kb-samples.json'));
const rows = S.rows || [];
const ptr = (v) => v;

// 按日取市场结构（D 日收盘口径 = 买入日的「昨日」，无前视）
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

const CAP0 = 100000;
const POS = 0.3;

const trades = [];
const dates = Object.keys(day).sort();
for (const D of dates) {
  const g = teamGaps(D);
  if (g === null || g >= 2) continue; // 唯一硬红灯：梯队空 ≥2 档
  const cands = day[D].rows.filter(r =>
    r.main && !r.st && r.buyable &&
    r.lbc === 1 &&
    r.amountYi >= 5 && r.amountYi < 20 &&
    r.turnover < 30 &&
    r.firstTime > 570 &&
    r.gap >= 4 && r.gap < 6
  );
  if (!cands.length) continue;
  const pick = cands.slice().sort((a, b) => b.score - a.score)[0];
  trades.push({ D: pick.D, D1: pick.D1, code: pick.code, name: pick.name, gap: pick.gap, score: pick.score, amt: pick.amountYi, turn: pick.turnover, ret: pick.ret });
}

let cap = CAP0, peak = CAP0, maxDD = 0, ddDate = '';
const curve = [];
for (const t of trades) {
  const pnl = cap * POS * (t.ret / 100);
  cap += pnl;
  peak = Math.max(peak, cap);
  const dd = (cap / peak - 1) * 100;
  if (dd < maxDD) { maxDD = dd; ddDate = t.D1; }
  curve.push({ date: t.D1, code: t.code, name: t.name, ret: t.ret, pnl: +pnl.toFixed(2), capital: +cap.toFixed(2), ddPct: +dd.toFixed(2) });
}

const n = trades.length;
const meanRet = n ? trades.reduce((a, b) => a + b.ret, 0) / n : 0;
const win = n ? trades.filter(t => t.ret > 0).length / n * 100 : 0;
const byYear = {};
for (const t of trades) {
  const y = t.D1.slice(0, 4);
  byYear[y] = byYear[y] || { n: 0, sum: 0, win: 0, pnl: 0 };
  byYear[y].n++;
  byYear[y].sum += t.ret;
  if (t.ret > 0) byYear[y].win++;
}

const summary = {
  rules: '梯队空<2档 + 1进2 + 成交额5-20亿 + 换手<30% + 非一字 + 竞价4-6% + 每日1只 + 3成仓 + 次日开盘卖',
  days: dates.length,
  trades: n,
  meanRet: +meanRet.toFixed(3),
  win: +win.toFixed(1),
  finalCapital: +cap.toFixed(0),
  totalReturnPct: +((cap / CAP0 - 1) * 100).toFixed(1),
  maxDrawdownPct: +maxDD.toFixed(2),
  maxDrawdownDate: ddDate
};
for (const y of Object.keys(byYear)) {
  const o = byYear[y];
  summary['year' + y] = { trades: o.n, meanRet: +(o.sum / o.n).toFixed(3), win: +(o.win / o.n * 100).toFixed(1) };
}

const csvPath = path.join(__dirname, '..', '文档', '执行版资金曲线.csv');
const csv = ['买入日,代码,名称,收益%,盈亏元,资金,回撤%'].concat(curve.map(c => [c.date, c.code, c.name, c.ret, c.pnl, c.capital, c.ddPct].join(','))).join('\n');
fs.writeFileSync(csvPath, '\ufeff' + csv, 'utf8');
fs.writeFileSync(path.join(__dirname, '..', 'data', 'kb-equity-curve.json'), JSON.stringify({ summary, trades, curve }, null, 1));
console.log('written', csvPath);
console.log(JSON.stringify(summary, null, 1));
console.log('trades head:', trades.slice(0, 6).map(t => t.D1 + ' ' + t.name + ' ' + t.ret + '%').join(' | '));
