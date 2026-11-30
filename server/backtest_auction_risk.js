/* ============================================================================
 * 竞价战法 · 实战可行性回测（第四层验证）
 * ----------------------------------------------------------------------------
 * backtest_auction.js       回答「平均有没有正期望」
 * backtest_auction_tune.js  回答「参数怎么定」
 * backtest_auction_robust.js 回答「是不是某个区间撞运气」
 * 本脚本                    回答「这笔钱真的能赚到、能扛住吗」
 *
 * 五个实验：
 *   1. 成交假设压力测试  —— 触板卖一半真的能卖在涨停价吗？加滑点后还剩多少
 *   2. 单票资金曲线      —— 每天最多买 1 只 / 2 只，最大回撤、最长连亏
 *   3. 随机对照（bootstrap）—— 只看评分挑票，真的比随机抽同池强吗
 *   4. 滚动 60 日胜率    —— 战法什么时候失效，能不能看见
 *   5. A 级内再筛        —— 还有没有提升空间（严格分样本内外）
 *
 * 用法：node server/backtest_auction_risk.js
 * ========================================================================== */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const INPUT = path.join(ROOT, 'data', 'dragon-backtest-input.json');
const OUT = path.join(ROOT, 'data', 'auction-risk-result.json');
const COST = 0.0015;

/* ---------- 加载线上引擎 ---------- */
function loadAuction() {
  const sb = { console, Math, JSON, Number, String, Array, Object, Date, isFinite, isNaN, parseFloat, parseInt };
  sb.window = sb;
  vm.createContext(sb);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', 'auction.js'), 'utf8'), sb, { filename: 'auction.js' });
  return sb.AUCTION;
}
const AUCTION = loadAuction();

const raw = JSON.parse(fs.readFileSync(INPUT, 'utf8'));
const signalDates = raw.signalDates;
const nextDate = raw.nextDate;
const klines = raw.klines;

const KDATA = Object.create(null);
for (const code of Object.keys(klines)) {
  const bars = klines[code];
  const pos = Object.create(null);
  for (let i = 0; i < bars.length; i++) pos[bars[i][0]] = i;
  KDATA[code] = { bars, pos };
}

const num = v => { const n = Number(v); return isFinite(n) ? n : 0; };
const r2 = v => Math.round(num(v) * 100) / 100;
const isMainBoard = c => { const p = String(c).slice(0, 2); return p === '60' || p === '00'; };
const isST = n => /ST/i.test(n || '');
function limitPct(code, name) {
  if (/ST/i.test(name || '')) return 0.05;
  const p = String(code).slice(0, 2);
  if (p === '30' || p === '68') return 0.20;
  return 0.10;
}

/* ---------- 成交假设 ---------- */
const ASSUME = {
  'H1 理想(现口径)': {
    buy: o => o,
    stopFill: s => s,
    touchFill: lu => lu,
    sealExit: nx => nx,
    desc: '开盘价买入 / 止损价成交 / 触板卖在涨停价',
  },
  'H2 现实(+滑点)': {
    buy: o => r2(o * 1.003),
    stopFill: s => r2(s * 0.997),
    touchFill: lu => r2(lu * 0.995),
    sealExit: nx => r2(nx * 0.997),
    desc: '买入追 0.3% / 止损滑 0.3% / 触板少卖 0.5% / 次日低开 0.3%',
  },
  'H2b 现实(买入按竞价价)': {
    buy: o => o,
    stopFill: s => r2(s * 0.997),
    touchFill: lu => r2(lu * 0.995),
    sealExit: nx => r2(nx * 0.997),
    desc: '9:24 挂限价单＝开盘价成交（不加滑点）/ 止损滑 0.3% / 触板少卖 0.5% / 次日低开 0.3%',
  },
  'H3 悲观(排不上队)': {
    buy: o => r2(o * 1.008),
    stopFill: s => r2(s * 0.99),
    touchFill: lu => r2(lu * 0.985),
    sealExit: nx => r2(nx * 0.99),
    desc: '买入追 0.8% / 止损滑 1% / 触板少卖 1.5% / 次日低开 1%',
  },
};

/**
 * 按 buildPlan 的卖出规则模拟，成交价由假设决定
 * @returns {number} 扣成本后的单笔收益（%）
 */
function simTrade(kd, i1, lu, stop, A) {
  const d1 = kd.bars[i1];
  const open = d1[1], close = d1[2], high = d1[3], low = d1[4];
  const buy = A.buy(open);

  const hitStop = low <= stop + 1e-9;
  const touchLu = high >= lu - 1e-6;
  const sealLu = close >= lu - 1e-6;

  let exit, type;
  if (hitStop) {
    exit = A.stopFill(stop); type = 'stop';
  } else if (sealLu) {
    const d2 = kd.bars[i1 + 1];
    exit = d2 ? A.sealExit(d2[1]) : close;
    type = d2 ? 'seal→nextOpen' : 'seal→close';
  } else if (touchLu) {
    exit = 0.5 * A.touchFill(lu) + 0.5 * close;
    type = 'touch→half';
  } else {
    exit = close; type = 'close';
  }
  return {
    ret: +((exit / buy - 1) * 100 - COST * 100).toFixed(3),
    type, hitStop, touchLu, sealLu, buy,
  };
}

/* ---------- 统计工具 ---------- */
function stat(vals) {
  const a = vals.filter(v => v != null && isFinite(v));
  if (!a.length) return { n: 0 };
  const s = a.slice().sort((x, y) => x - y);
  const q = p => s[Math.min(s.length - 1, Math.max(0, Math.floor((s.length - 1) * p)))];
  const mean = a.reduce((x, v) => x + v, 0) / a.length;
  const wins = a.filter(v => v > 0), losses = a.filter(v => v <= 0);
  const avgWin = wins.length ? wins.reduce((x, v) => x + v, 0) / wins.length : 0;
  const avgLoss = losses.length ? losses.reduce((x, v) => x + v, 0) / losses.length : 0;
  const sd = Math.sqrt(a.reduce((x, v) => x + (v - mean) ** 2, 0) / a.length);
  return {
    n: a.length,
    mean: +mean.toFixed(3),
    median: +q(0.5).toFixed(3),
    p10: +q(0.1).toFixed(3), p90: +q(0.9).toFixed(3),
    winRate: +(wins.length / a.length * 100).toFixed(1),
    plRatio: avgLoss !== 0 ? +Math.abs(avgWin / avgLoss).toFixed(2) : null,
    t: sd > 0 ? +(mean / (sd / Math.sqrt(a.length))).toFixed(2) : null,
  };
}

const line = (label, s) => {
  if (!s || !s.n) { console.log(label.padEnd(26) + '无样本'); return; }
  console.log(
    label.padEnd(26) +
    ` n=${String(s.n).padStart(5)} 均值${String(s.mean).padStart(8)}%` +
    ` 胜率${String(s.winRate).padStart(6)}% 盈亏${String(s.plRatio).padStart(5)}` +
    ` t=${String(s.t).padStart(6)}`
  );
};

/* ==========================================================================
 * 第一遍扫描：构造全部 buyable 样本（含 A 级标记），三种假设各算一次
 * ======================================================================== */
const POOL = [];          // 全部可执行（buildPlan 口径）
const dayPool = {};       // D -> [rows]，供 bootstrap 用

for (const D of signalDates) {
  const D1 = nextDate[D];
  if (!D1) continue;
  const recs = raw.pools[D] || [];
  if (!recs.length) continue;
  const limitUpCount = recs.length;

  for (const x of recs) {
    const code = String(x.code);
    const kd = KDATA[code];
    if (!kd) continue;
    const i0 = kd.pos[D], i1 = kd.pos[D1];
    if (i0 == null || i1 == null) continue;

    const s0 = kd.bars[i0], n1 = kd.bars[i1];
    const preClose = s0[2];
    if (!(preClose > 0)) continue;
    const open = n1[1];
    if (!(open > 0)) continue;

    const lp = limitPct(code, x.name);
    const lu = r2(preClose * (1 + lp));
    const gap = (open / preClose - 1) * 100;

    const it = {
      code, name: x.name,
      aucPrice: open, preClose, gap, limitUp: lu,
      amRatio: null, aucTurn: null, bidRatio: null,
      floatMv: num(x.floatMv),
      ystatus: 'limit_up', lbc: num(x.lbc),
      sealFund: num(x.sealFund),
      amount: num(x.amountEst) || num(x.amount),
      breakCount: num(x.breakCount),
      firstTime: x.firstTime,
      sector: null, sectorCount: 0,
    };

    const sc = AUCTION.scoreItem(it, { mode: 'replay' });
    if (!sc.buyable) continue;

    const stop = r2(open * 0.965);
    if (stop >= open) continue;

    const row = {
      D, D1, code, name: x.name,
      main: isMainBoard(code), st: isST(x.name),
      score: sc.score, grade: sc.grade,
      gap: +gap.toFixed(2),
      lbc: num(x.lbc),
      amountYi: +(it.amount / 1e8).toFixed(2),
      floatMvYi: +(num(x.floatMv) / 1e8).toFixed(1),
      sealRatio: it.amount > 0 ? +(it.sealFund / it.amount).toFixed(4) : null,
      breakCount: num(x.breakCount),
      turnover: num(x.turnover),
      limitUpCount,
      sim: {},
    };
    for (const [k, A] of Object.entries(ASSUME)) {
      const s = simTrade(kd, i1, lu, stop, A);
      row.sim[k] = { ret: s.ret, type: s.type };
    }
    row.ret = row.sim['H1 理想(现口径)'].ret;
    POOL.push(row);
    if (row.main && !row.st) (dayPool[D] || (dayPool[D] = [])).push(row);
  }
}

const MAIN = POOL.filter(r => r.main && !r.st);
// S 级是 v1.4 新增的独立分级，这里「值得博弈」= S ∪ A
const AROWS = MAIN.filter(r => r.grade === 'A' || r.grade === 'S');
const SROWS = MAIN.filter(r => r.grade === 'S');
const MID = signalDates[Math.floor(signalDates.length / 2)];

console.log('\n############ 竞价战法 · 实战可行性回测 ############');
console.log(`窗口 ${signalDates[0]} ~ ${signalDates[signalDates.length - 1]}，可执行样本 ${MAIN.length} 笔，其中 S+A 级 ${AROWS.length} 笔（S 级 ${SROWS.length} 笔）`);
console.log(`样本内 <${MID} / 样本外 >=${MID}`);

/* ==========================================================================
 * 实验一：成交假设压力测试
 * ======================================================================== */
console.log('\n=== 实验一：成交假设压力测试（A 级）===');
console.log('假设'.padEnd(20) + ' 说明');
for (const [k, A] of Object.entries(ASSUME)) console.log('  ' + k.padEnd(20) + A.desc);
console.log('');
const exp1 = {};
for (const k of Object.keys(ASSUME)) {
  const s = stat(AROWS.map(r => r.sim[k].ret));
  exp1[k] = s;
  line(k, s);
}
// 三档假设之间的衰减
const h1 = exp1['H1 理想(现口径)'], h3 = exp1['H3 悲观(排不上队)'], h2b = exp1['H2b 现实(买入按竞价价)'];
console.log(`\n  从理想 → 悲观，单笔均值 ${h1.mean}% → ${h3.mean}%，衰减 ${(h1.mean - h3.mean).toFixed(2)} 个百分点`);
console.log(`  买入端若真按竞价价成交（9:24 挂限价单，现实可做到），单笔 ${h2b.mean}%，衰减只有 ${(h1.mean - h2b.mean).toFixed(2)} 个点`);
console.log(`  → 结论：利润主要被「卖出端」吃掉。买入不追高是底线，触板/次日的成交价要打折看。`);

/* ==========================================================================
 * 实验二：单票资金曲线（每天最多 1 只 / 2 只，单笔 20% 仓位，复利）
 * ======================================================================== */
console.log('\n=== 实验二：资金曲线（单笔 20% 仓位，按笔复利）===');

function equityCurve(rows, maxPerDay, assumption) {
  // 按买入日 D1 排序，每股每日最多 maxPerDay 笔（取评分最高的）
  const byDay = {};
  rows.forEach(r => {
    const k = r.D1;
    (byDay[k] || (byDay[k] = [])).push(r);
  });
  const days = Object.keys(byDay).sort();
  const trades = [];
  days.forEach(d => {
    const list = byDay[d].slice().sort((a, b) => b.score - a.score).slice(0, maxPerDay);
    list.forEach(r => trades.push(r));
  });

  let eq = 1;
  const curve = [{ d: trades[0] ? trades[0].D1 : '', eq: 1 }];
  let peak = 1, maxDD = 0, maxDDAt = '';
  let streak = 0, maxStreak = 0, curStreakWin = 0, maxStreakWin = 0;
  const streakDist = {};
  const rets = [];

  trades.forEach(r => {
    const ret = r.sim[assumption].ret;
    rets.push(ret);
    eq *= (1 + 0.2 * ret / 100);
    curve.push({ d: r.D1, eq: +eq.toFixed(4) });
    if (eq > peak) peak = eq;
    const dd = (eq / peak - 1) * 100;
    if (dd < maxDD) { maxDD = dd; maxDDAt = r.D1; }
    if (ret <= 0) {
      streak++; if (streak > maxStreak) maxStreak = streak;
      streakDist[streak] = (streakDist[streak] || 0) + 1;
      curStreakWin = 0;
    } else {
      curStreakWin++; if (curStreakWin > maxStreakWin) maxStreakWin = curStreakWin;
      streak = 0;
    }
  });

  const s = stat(rets);
  return {
    trades: trades.length,
    totalRet: +((eq - 1) * 100).toFixed(2),
    maxDD: +maxDD.toFixed(2),
    maxDDAt,
    maxLoseStreak: maxStreak,
    maxWinStreak: maxStreakWin,
    loseStreakDist: streakDist,
    avgRet: s.mean, winRate: s.winRate,
    curve,
  };
}

const exp2 = {};
for (const maxPerDay of [1, 2]) {
  for (const k of Object.keys(ASSUME)) {
    const e = equityCurve(AROWS, maxPerDay, k);
    const key = `每日≤${maxPerDay}只 · ${k}`;
    exp2[key] = { maxPerDay, assumption: k, ...e, curve: undefined };
    console.log(
      key.padEnd(30) +
      ` 笔数${String(e.trades).padStart(4)} 累计${String(e.totalRet).padStart(8)}%` +
      ` 最大回撤${String(e.maxDD).padStart(7)}% 最长连亏${String(e.maxLoseStreak).padStart(2)}笔` +
      ` 最长连赚${String(e.maxWinStreak).padStart(2)}笔`
    );
  }
}
// 只保留每日 1 只 + H2 的曲线给页面用
const curveForPage = equityCurve(AROWS, 1, 'H2 现实(+滑点)');

// 连续亏损的概率分布（用 H2）
const loseDist = curveForPage.loseStreakDist;
const totalLoseRun = Object.keys(loseDist).reduce((s, k) => s + loseDist[k], 0);
console.log('\n  连亏分布（H2 现实假设）：');
Object.keys(loseDist).sort((a, b) => a - b).forEach(k => {
  console.log(`    连亏 ${k} 笔后翻红：${String(loseDist[k]).padStart(3)} 次（${(loseDist[k] / totalLoseRun * 100).toFixed(0)}%）`);
});
const ge5 = Object.keys(loseDist).filter(k => +k >= 5).reduce((s, k) => s + loseDist[k], 0);
console.log(`    ≥5 连亏出现 ${ge5} 次，占 ${(ge5 / totalLoseRun * 100).toFixed(0)}%`);

/* ==========================================================================
 * 实验三：随机对照（bootstrap）
 * ======================================================================== */
console.log('\n=== 实验三：随机对照 —— 不评分、从同一批可买票里随机抽同样只数 ===');
const isTop = r => r.grade === 'A' || r.grade === 'S';
const daysWithA = Object.keys(dayPool).filter(d => dayPool[d].some(isTop)).sort();
const actualMeans = [];
const sampleCounts = daysWithA.map(d => {
  const n = dayPool[d].filter(isTop).length;
  const aRows = dayPool[d].filter(isTop);
  actualMeans.push(aRows.reduce((s, r) => s + r.ret, 0) / aRows.length);
  return { d, n };
});

let seed = 20261124;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };

const ITER = 2000;
const randMeans = [];
for (let it = 0; it < ITER; it++) {
  // 与 A 级同口径：先算每日均值，再对「有 A 级的那些天」取平均（不加权）
  const dayMeans = [];
  sampleCounts.forEach(({ d, n }) => {
    const pool = dayPool[d];
    const idx = new Set();
    while (idx.size < Math.min(n, pool.length)) idx.add(Math.floor(rnd() * pool.length));
    let sum = 0;
    idx.forEach(i => { sum += pool[i].ret; });
    dayMeans.push(sum / idx.size);
  });
  randMeans.push(dayMeans.reduce((s, v) => s + v, 0) / dayMeans.length);
}
randMeans.sort((a, b) => a - b);
const actualMean = actualMeans.reduce((s, v) => s + v, 0) / actualMeans.length;
const better = randMeans.filter(v => v >= actualMean).length;
const pctile = better / ITER * 100;

const exp3 = {
  days: daysWithA.length,
  iterations: ITER,
  actualMean: +actualMean.toFixed(3),
  random: stat(randMeans),
  randomP05: +randMeans[Math.floor(ITER * 0.05)].toFixed(3),
  randomP95: +randMeans[Math.floor(ITER * 0.95)].toFixed(3),
  percentileOfActual: +pctile.toFixed(1),
  // 随机基准「赢过 A 级」的概率就是 p 值
  pValue: +(better / ITER).toFixed(4),
};
console.log(`  A 级实际单笔均值        ${exp3.actualMean}%`);
console.log(`  随机抽同样只数的均值    ${exp3.random.mean}%（5% 分位 ${exp3.randomP05}% / 95% 分位 ${exp3.randomP95}%）`);
console.log(`  A 级处在随机分布的      ${exp3.percentileOfActual} 分位`);
console.log(`  随机基准能追平或超过 A 级的概率（p 值）  ${exp3.pValue}`);

/* ==========================================================================
 * 实验四：滚动 60 日胜率
 * ======================================================================== */
console.log('\n=== 实验四：滚动 60 日胜率（A 级，按买入日排序）===');
const aSorted = AROWS.slice().sort((a, b) => (a.D1 < b.D1 ? -1 : a.D1 > b.D1 ? 1 : 0));
const roll = [];
const W = 60;
for (let i = 0; i + W <= aSorted.length; i += 5) {
  const win = aSorted.slice(i, i + W);
  const s = stat(win.map(r => r.ret));
  roll.push({ from: win[0].D1, to: win[W - 1].D1, n: W, winRate: s.winRate, mean: s.mean });
}
const exp4 = {
  window: W,
  step: 5,
  series: roll,
  minWinRate: Math.min(...roll.map(r => r.winRate)),
  maxWinRate: Math.max(...roll.map(r => r.winRate)),
  medWinRate: +stat(roll.map(r => r.winRate)).median.toFixed(1),
  negWindows: roll.filter(r => r.mean <= 0).length,
  totalWindows: roll.length,
};
console.log(`  窗口数 ${roll.length}，胜率区间 ${exp4.minWinRate}% ~ ${exp4.maxWinRate}%，中位 ${exp4.medWinRate}%`);
console.log(`  单笔均值为负的窗口 ${exp4.negWindows} / ${roll.length} 个（${(exp4.negWindows / roll.length * 100).toFixed(0)}%）`);
// 打印成一条简版折线（看形状用）
const blocks = '▁▂▃▄▅▆▇█';
const wrMin = exp4.minWinRate, wrMax = exp4.maxWinRate;
console.log('  胜率走势：' + roll.map(r => blocks[Math.min(7, Math.max(0, Math.floor((r.winRate - wrMin) / (wrMax - wrMin + 1e-9) * 7)))]).join(''));
if (exp4.negWindows) {
  console.log('  负期望窗口：' + roll.filter(r => r.mean <= 0).map(r => `${r.from}~${r.to}(${r.mean}%)`).join('  '));
}

/* ==========================================================================
 * 实验五：A 级内再筛（必须看样本外）
 * ======================================================================== */
console.log('\n=== 实验五：A 级内再筛（样本内挑，样本外验证）===');
const FILTERS = {
  'gap 4-5.5': r => r.gap >= 4 && r.gap <= 5.5,
  'gap 5.5-7': r => r.gap > 5.5 && r.gap <= 7,
  '昨成交额 5-10亿': r => r.amountYi >= 5 && r.amountYi < 10,
  '昨成交额 10-20亿': r => r.amountYi >= 10 && r.amountYi < 20,
  '昨成交额 >20亿': r => r.amountYi >= 20,
  '流通市值 30-100亿': r => r.floatMvYi >= 30 && r.floatMvYi < 100,
  '流通市值 >100亿': r => r.floatMvYi >= 100,
  '首板': r => r.lbc === 1,
  '2板及以上': r => r.lbc >= 2,
  '封单/成交 <0.15': r => r.sealRatio != null && r.sealRatio < 0.15,
  '封单/成交 ≥0.15': r => r.sealRatio != null && r.sealRatio >= 0.15,
  '昨开板 ≥2次': r => r.breakCount >= 2,
  '情绪强(昨涨停≥80)': r => r.limitUpCount >= 80,
};
const exp5 = {};
const inA = AROWS.filter(r => r.D < MID);
const outA = AROWS.filter(r => r.D >= MID);
line('A 级 全部-样本内', stat(inA.map(r => r.ret)));
line('A 级 全部-样本外', stat(outA.map(r => r.ret)));
console.log('');
const rowsTmp = [];
for (const [name, f] of Object.entries(FILTERS)) {
  const si = stat(inA.filter(f).map(r => r.ret));
  const so = stat(outA.filter(f).map(r => r.ret));
  const ok = (si.n >= 25 && so.n >= 20 && si.mean > 0 && so.mean > 0 && so.mean >= inA.length ? true : false);
  exp5[name] = { in: si, out: so, consistent: si.mean > 0 && so.mean > 0 && si.n >= 25 && so.n >= 20 };
  rowsTmp.push({ name, si, so });
  console.log(
    `  ${name.padEnd(20)}` +
    ` 内 n=${String(si.n).padStart(3)} ${String(si.mean == null ? '-' : si.mean).padStart(7)}% 胜 ${String(si.winRate == null ? '-' : si.winRate).padStart(5)}%` +
    ` | 外 n=${String(so.n).padStart(3)} ${String(so.mean == null ? '-' : so.mean).padStart(7)}% 胜 ${String(so.winRate == null ? '-' : so.winRate).padStart(5)}%` +
    (si.mean > 0 && so.mean > 0 ? '  ✓' : '')
  );
}
// 双重筛选（内样本最好且外样本不掉的）
const best = Object.entries(exp5)
  .filter(([, v]) => v.consistent)
  .sort((a, b) => (b[1].out.mean - a[1].out.mean))
  .slice(0, 3);
console.log('\n  内外都为正、且样本量够的组合（按样本外排序）：');
best.forEach(([k, v]) => console.log(`    ${k}  内 ${v.in.mean}% / 外 ${v.out.mean}%`));


/* ==========================================================================
 * 实验六：候选组合 × 成交假设（把「再筛」变成可执行规则）
 * ======================================================================== */
console.log('\n=== 实验六：候选组合在三种成交假设下的表现 ===');
const COMBOS = {
  'S+A（全部值得博弈）': r => true,
  'S 级（≥2板）': r => r.lbc >= 2,
  'A 级首板（不含S）': r => r.lbc < 2,
  'A + 昨开板≥2': r => r.breakCount >= 2,
  'A + 2板 + 昨开板≥2': r => r.lbc >= 2 && r.breakCount >= 2,
  'A + gap4-5.5': r => r.gap <= 5.5,
};
const exp6 = {};
for (const [cname, cf] of Object.entries(COMBOS)) {
  const rows = AROWS.filter(cf);
  const si = rows.filter(r => r.D < MID);
  const so = rows.filter(r => r.D >= MID);
  const per = {};
  for (const h of Object.keys(ASSUME)) {
    per[h] = {
      all: stat(rows.map(r => r.sim[h].ret)),
      out: stat(so.map(r => r.sim[h].ret)),
    };
  }
  // 资金曲线（每日 ≤1 只，H2）
  const eq = equityCurve(rows, 1, 'H2 现实(+滑点)');
  exp6[cname] = { n: rows.length, nIn: si.length, nOut: so.length, per, equityH2: { totalRet: eq.totalRet, maxDD: eq.maxDD, maxLoseStreak: eq.maxLoseStreak, trades: eq.trades } };
  console.log(
    `\n  ${cname}（n=${rows.length}，内 ${si.length} / 外 ${so.length}）`
  );
  for (const h of Object.keys(ASSUME)) {
    const a = per[h].all, o = per[h].out;
    console.log(
      `    ${h.padEnd(20)} 全 ${String(a.mean).padStart(7)}% 胜 ${String(a.winRate).padStart(5)}% t=${String(a.t).padStart(6)}` +
      ` | 外 ${String(o.mean == null ? '-' : o.mean).padStart(7)}% 胜 ${String(o.winRate == null ? '-' : o.winRate).padStart(5)}%`
    );
  }
  console.log(
    `    资金曲线(H2,每日≤1只) 累计 ${eq.totalRet}% 最大回撤 ${eq.maxDD}% 最长连亏 ${eq.maxLoseStreak} 笔`
  );
}

/* ==========================================================================
 * 汇总输出
 * ======================================================================== */
const result = {
  generatedAt: new Date().toISOString().slice(0, 19).replace('T', ' '),
  window: { from: signalDates[0], to: signalDates[signalDates.length - 1] },
  midDate: MID,
  universe: { executable: MAIN.length, topLevel: AROWS.length, sLevel: SROWS.length },
  exp1_fillAssumption: exp1,
  exp2_equity: exp2,
  exp2_curveRealistic: {
    maxDD: curveForPage.maxDD, totalRet: curveForPage.totalRet,
    maxLoseStreak: curveForPage.maxLoseStreak, maxWinStreak: curveForPage.maxWinStreak,
    loseStreakDist: loseDist,
  },
  exp3_random: exp3,
  exp4_rolling: exp4,
  exp5_filters: exp5,
  exp6_combos: exp6,
  exp5_bestConsistent: best.map(([k, v]) => ({ name: k, inMean: v.in.mean, outMean: v.out.mean, inWin: v.in.winRate, outWin: v.out.winRate, inN: v.in.n, outN: v.out.n })),
};
fs.writeFileSync(OUT, JSON.stringify(result, null, 1), 'utf8');
console.log('\n结果已写入', OUT);
