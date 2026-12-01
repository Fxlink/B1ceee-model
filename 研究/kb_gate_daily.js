// 逐日「做/不做」信号表：把闸门落成 240 个交易日的执行清单
const fs = require('fs');
const path = require('path');
const S = require(path.join(__dirname, '..', 'data', 'kb-samples.json'));
const rows = S.rows || [];
const BT = require(path.join(__dirname, '..', 'data', 'dragon-backtest-input.json'));
const cal = BT.calendar || [];

// 每日市场结构（pools 口径）
const info = {};
for (const r of rows) {
  const d = r.D;
  if (!info[d]) info[d] = { nLimit: 0, maxBoards: 0, dist: {} };
  info[d].nLimit = Math.max(info[d].nLimit, r.limitUpCount || 0);
  info[d].maxBoards = Math.max(info[d].maxBoards, r.maxBoards || 0);
  if (r.lbcDist) for (const [k, v] of Object.entries(r.lbcDist)) info[d].dist[k] = Math.max(info[d].dist[k] || 0, v);
}

// K 线重建涨停集合（核按钮／反包）
const K = {}, luSet = {};
for (const [code, bars] of Object.entries(BT.klines)) {
  const p = code.slice(0, 2);
  const lp = (p === '30' || p === '68') ? 0.20 : 0.10;
  const m = {};
  bars.forEach((b, i) => {
    const prevC = i > 0 ? bars[i - 1][2] : null;
    m[b[0]] = { i, isLU: prevC ? (b[2] / prevC - 1) >= lp * 0.985 : false, open: b[1] };
  });
  K[code] = { bars, m };
}
for (const d of cal) {
  const s = new Set();
  for (const [code, k] of Object.entries(K)) if (k.m[d] && k.m[d].isLU) s.add(code);
  luSet[d] = s;
}

// 每个买入日的样本（可买池）
const byDay = {};
for (const r of rows) {
  if (!(r.main && !r.st && r.buyable)) continue;
  (byDay[r.D1] = byDay[r.D1] || []).push(r);
}

const gateOf = (d) => {
  const i = cal.indexOf(d);
  if (i < 1) return null;
  const cur = info[d], prev = info[cal[i - 1]];
  if (!cur || !prev) return null;
  const checks = {};
  const rise = cur.maxBoards > prev.maxBoards ? 1 : (cur.maxBoards === prev.maxBoards ? 0 : -1);
  checks.height = { pass: rise >= 0, detail: `最高板 ${prev.maxBoards}→${cur.maxBoards}` };
  let gaps = 0;
  const missing = [];
  for (let b = 2; b <= cur.maxBoards; b++) if (!cur.dist[b]) { gaps++; missing.push(b); }
  checks.gap = { pass: gaps !== 1, detail: gaps === 0 ? '无空档' : `空 ${gaps} 档(${missing.join('/')})` };
  const prevD = cal[i - 1];
  let nuke = 0;
  for (const code of luSet[prevD]) {
    const k = K[code], e = k.m[d];
    if (!e || e.isLU) continue;
    const pc = k.bars[e.i - 1][2];
    if ((e.open / pc - 1) * 100 <= -5) nuke++;
  }
  checks.nuke = { pass: nuke < 2, detail: `核按钮 ${nuke} 只` };
  let fanbao = 0;
  if (i >= 2) {
    const d2 = cal[i - 2], d1 = cal[i - 1];
    for (const code of luSet[d2]) {
      if (luSet[d1].has(code)) continue;
      if (luSet[d].has(code)) fanbao++;
    }
  }
  checks.fanbao = { pass: fanbao >= 1, detail: `反包 ${fanbao} 只` };
  checks.limit = { pass: cur.nLimit >= 100, detail: `涨停 ${cur.nLimit} 家` };
  const reds = Object.values(checks).filter(c => !c.pass).length;
  return { reds, checks, green: reds === 0 };
};

// 逐日清单（只列样本覆盖的日期）
const daily = [];
for (const d of Object.keys(byDay).sort()) {
  const g = gateOf(d);
  if (!g) continue;
  const list = byDay[d];
  const n1 = list.filter(r => r.lbc === 1).length;
  const n1b = list.filter(r => r.lbc === 1 && r.turnover < 30 && r.firstTime > 570).length;
  const rets = list.map(r => r.ret);
  const best1 = list.filter(r => r.lbc === 1).sort((a, b) => b.ret - a.ret)[0];
  daily.push({
    date: d,
    green: g.green ? '做' : '不做',
    reds: g.reds,
    fail: Object.entries(g.checks).filter(([, c]) => !c.pass).map(([k]) => k).join('+') || '—',
    limitUp: g.checks.limit.detail,
    maxBoard: g.checks.height.detail,
    gap: g.checks.gap.detail,
    nuke: g.checks.nuke.detail,
    fanbao: g.checks.fanbao.detail,
    nBuyable: list.length,
    n1to2: n1,
    n1to2Qualified: n1b,
    avgRet: +(rets.reduce((a, b) => a + b, 0) / rets.length).toFixed(3),
    best1to2Ret: best1 ? +best1.ret.toFixed(2) : null,
mapped: best1 ? best1.name : null
  });
}

const greenDays = daily.filter(d => d.green === '做');
const greenWithTrade = greenDays.filter(d => d.n1to2Qualified > 0);

// 最长连续「不做」
let cur = 0, maxStreak = 0, maxFrom = '', maxTo = '', start = '';
for (const d of daily) {
  if (d.green === '不做') {
    if (cur === 0) start = d.date;
    cur++;
    if (cur > maxStreak) { maxStreak = cur; maxFrom = start; maxTo = d.date; }
  } else cur = 0;
}

// 月度出手
const monthly = {};
for (const d of greenWithTrade) {
  const m = d.date.slice(0, 6);
  monthly[m] = (monthly[m] || 0) + 1;
}

const summary = {
  days: daily.length,
  greenDays: greenDays.length,
  greenRate: +(greenDays.length / daily.length * 100).toFixed(1),
  greenWithTrade: greenWithTrade.length,
  maxNoTradeStreak: maxStreak,
  maxNoTradeFrom: maxFrom,
  maxNoTradeTo: maxTo,
  tradesInGreenDays: greenWithTrade.reduce((a, b) => a + b.n1to2Qualified, 0),
  monthly: monthly
};

// 写 CSV + JSON
const head = ['日期', '闸门', '失败项', '红数', '涨停家数', '最高板', '梯队', '核按钮', '反包', '可买数', '1进2数', '1进2合格数', '当日均值%', '最佳1进2%', '名称'];
const csv = [head.join(',')].concat(daily.map(d => [d.date, d.green, d.fail, d.reds, d.limitUp, `${d.maxBoard}`, d.gap, d.nuke, d.fanbao, d.nBuyable, d.n1to2, d.n1to2Qualified, d.avgRet, d.best1to2Ret == null ? '' : d.best1to2Ret, d.mapped || ''].map(x => `"${String(x).replace(/"/g, '""')}"`).join(','))).join('\n');

const csvPath = path.join(__dirname, '..', '文档', '闸门逐日信号表.csv');
const jsonPath = path.join(__dirname, '..', 'data', 'kb-gate-daily.json');
fs.writeFileSync(csvPath, '\ufeff' + csv, 'utf8');
fs.writeFileSync(jsonPath, JSON.stringify({ summary, daily }, null, 1));
console.log('written', csvPath);
console.log(JSON.stringify(summary, null, 1));
console.log('green days sample:', greenWithTrade.slice(0, 5).map(d => d.date + '(' + d.n1to2Qualified + '笔/' + d.avgRet + '%)').join(' | '));
