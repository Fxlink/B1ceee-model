// R35 卖点接入结算端（T+1 口径）：D1 收盘已知的信息，决定 D2「开盘卖」还是「持有到尾盘」
const fs = require('fs');
const path = require('path');
const S = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'kb-samples.json'), 'utf8'));
const IN = JSON.parse(fs.readFileSync('D:/股神第一步/data-资产备份/data/dragon-backtest-input.json', 'utf8'));
const kl = IN.klines || {};
const COST = 0.15;

function stats(arr) {
  const n = arr.length;
  if (!n) return { n: 0 };
  const m = arr.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(arr.reduce((a, b) => a + (b - m) * (b - m), 0) / (n - 1));
  const win = arr.filter(x => x > 0).length / n * 100;
  return { n, mean: +m.toFixed(3), win: +win.toFixed(1), t: sd ? +(m / (sd / Math.sqrt(n))).toFixed(2) : 0 };
}

const base = S.rows.filter(r => r.main && !r.st && r.buyable);

const recs = [];
for (const r of base) {
  const a = kl[r.code];
  if (!a) continue;
  const i = a.findIndex(b => String(b[0]) === r.D1);
  if (i < 0 || !a[i + 1] || i < 5) continue;
  const o = a[i][1];
  const d1close = a[i][2];
  const d1vol = a[i][5];
  const dvol = a[i - 1][5];
  const ma5 = (a[i][2] + a[i - 1][2] + a[i - 2][2] + a[i - 3][2] + a[i - 4][2]) / 5;
  const ma5y = (a[i - 1][2] + a[i - 2][2] + a[i - 3][2] + a[i - 4][2] + a[i - 5][2]) / 5;
  const retOpen = +((a[i + 1][1] / o - 1) * 100 - COST).toFixed(3);
  const retClose = +((a[i + 1][2] / o - 1) * 100 - COST).toFixed(3);
  const d2open = a[i + 1][1];
  recs.push({
    D: r.D, D1: r.D1, code: r.code, name: r.name, grade: r.grade, lbc: r.lbc,
    maxBoards: r.maxBoards, breakCount: r.breakCount, score: r.score,
    belowMa5AtD1Close: d1close < ma5,
    shrinkAccel: (r.lbc >= 2) && (d1vol < dvol),
    buZhangBreak: (r.lbc < r.maxBoards) && (r.breakCount >= 1),
    d2openBelowMa5: d2open < ma5,
    ma5, ma5y, d1close,
    retOpen, retClose,
    gap: r.gap, amountYi: r.amountYi, turnover: r.turnover
  });
}

const out = { base: stats(recs.map(r => r.retOpen)), baseClose: stats(recs.map(r => r.retClose)), n: recs.length };

const grp = (f, label) => {
  const g = recs.filter(f);
  const o = stats(g.map(r => r.retOpen));
  const c = stats(g.map(r => r.retClose));
  const d = stats(g.map(r => r.retClose - r.retOpen));
  return { label, n: g.length, open: o, close: c, diffCloseMinusOpen: d };
};

out.r35_1_shrinkAccel = grp(r => r.shrinkAccel, '缩量加速(lbc>=2且D1缩量)');
out.r35_1_expand = grp(r => r.lbc >= 2 && !r.shrinkAccel, '连板放量');
out.r35_2_buZhangBreak = grp(r => r.buZhangBreak, '补涨且D1炸板');
out.r35_2_buZhangNoBreak = grp(r => r.lbc < r.maxBoards && r.breakCount === 0, '补涨未炸板');
out.r35_4_belowMa5 = grp(r => r.belowMa5AtD1Close, 'D1收盘破5日线');
out.r35_4_aboveMa5 = grp(r => !r.belowMa5AtD1Close, 'D1收盘站5日线');
out.r35_4b_openBelowMa5 = grp(r => r.d2openBelowMa5, 'D2开盘即低于5日线');

// 组合规则：D1 收盘破 5 日线 → D2 开盘卖；否则持有到 D2 收盘
const comboRet = recs.map(r => r.belowMa5AtD1Close ? r.retOpen : r.retClose);
out.combo_ma5Gate = {
  label: '破5日线开盘卖/其余尾盘卖',
  ...stats(comboRet),
  vsPureClose: stats(comboRet.map((x, i) => x - recs[i].retClose))
};

// 在「执行版 93 笔」子集上套同一规则
const b = (r) => r.amountYi >= 5 && r.amountYi < 20 && r.turnover < 30 && r.lbc === 1 && r.gap >= 4 && r.gap < 6;
const sub = recs.filter(b);
out.subset93 = {
  n: sub.length,
  openSell: stats(sub.map(r => r.retOpen)),
  closeSell: stats(sub.map(r => r.retClose)),
  combo: stats(sub.map(r => r.belowMa5AtD1Close ? r.retOpen : r.retClose))
};

fs.writeFileSync(path.join(__dirname, '..', 'data', 'kb-sell-t1.json'), JSON.stringify({ out, recs }, null, 1));
console.log(JSON.stringify(out, null, 1));
