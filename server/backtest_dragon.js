/* ============================================================================
 * 龙轩龙战法 · 接力池逐日回测
 * ----------------------------------------------------------------------------
 * 目的：用逐日历史涨停池数据，检验「接力打板」这套规则的真实胜率与收益，
 *       并回答三个问题：
 *         1) 按评分选出的 Top5，次日按计划买入，胜率/收益是多少？
 *         2) 相比「当天所有主板涨停股无脑都买」，筛选是否真的有增量？
 *         3) 评分是否单调有效（分数越高，收益越好）？情绪弱的时候是否该空仓？
 *
 * 与线上一致性：
 *   - 评分直接调用 js/dragonxuan.js 的 scoreRelay / boardType，不重写逻辑
 *   - 选股直接用 buildDragonPool() 返回的 relay 列表（即界面展示的那 5 只）
 *
 * 交易规则（对应 龙轩龙战法.md §11.2）：
 *   信号日 T 收盘后选出标的 → T+1 竞价买入
 *     买入条件：T+1 开盘涨幅在 -2% ~ +7% 之间；若开在 +5%~+7%，等回落到 +5% 才买
 *     放弃条件：开盘涨停（买不到）/ 高开 > +7%（追高）/ 低开 < -2%（弱势）
 *   卖出：T+1 当日了结（教材「T+1 为主，次日冲高即卖」）
 *     止损 = 买入价 -4%；目标 = 买入价 +7%；两者都未触发则收盘卖
 *
 * 保守性处理：
 *   - 主口径「保守」假设当日先触止损再触目标（无法从日 K 判断先后，取不利顺序）
 *   - 同时输出「乐观」与「纯收盘卖」两种口径，给出收益区间而不是单一数字
 *
 * 用法：
 *   node server/backtest_dragon.js
 * ========================================================================== */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const INPUT = path.join(ROOT, 'data', 'dragon-backtest-input.json');
const OUT = path.join(ROOT, 'data', 'dragon-backtest-result.json');

/* ---------- 加载引擎（与线上同一份代码） ---------- */
function loadDragon() {
  const sb = {
    console, Math, JSON, Number, String, Array, Object, Date,
    isFinite, isNaN, parseFloat, parseInt,
  };
  sb.window = sb;
  vm.createContext(sb);
  vm.runInContext(
    fs.readFileSync(path.join(ROOT, 'js', 'dragonxuan.js'), 'utf8'),
    sb, { filename: 'dragonxuan.js' }
  );
  return sb.DRAGON;
}

const DRAGON = loadDragon();
const raw = JSON.parse(fs.readFileSync(INPUT, 'utf8'));
const klines = raw.klines;
const signalDates = raw.signalDates;
const nextDate = raw.nextDate;

/* ---------- K 线索引：code -> {bars, pos} ---------- */
const KDATA = {};
for (const code of Object.keys(klines)) {
  const bars = klines[code];
  const pos = Object.create(null);
  for (let i = 0; i < bars.length; i++) pos[bars[i][0]] = i;
  KDATA[code] = { bars, pos };
}

/* ---------- 指数（牛熊分段用） ---------- */
const IDXBARS = raw.index || [];
const IDXPOS = Object.create(null);
IDXBARS.forEach((b, i) => { IDXPOS[b[0]] = i; });
/** 信号日的 20 日指数趋势：>0 为上行环境 */
function regimeOf(D) {
  const i = IDXPOS[D];
  if (i == null || i < 20) return null;
  return IDXBARS[i][2] / IDXBARS[i - 20][2] - 1;
}
const REGIME_LABEL = v => (v == null ? 'unknown' : v > 0 ? 'up' : 'down');

const num = v => { const n = Number(v); return isFinite(n) ? n : 0; };
const r2 = v => Math.round(num(v) * 100) / 100;
/** 'HH:MM:SS' -> 当日分钟数 */
function tmin(t) {
  if (!t) return null;
  const p = String(t).split(':').map(Number);
  if (p.length < 2 || !isFinite(p[0])) return null;
  return p[0] * 60 + p[1];
}

/* ---------- 单笔交易模拟 ---------- */
/**
 * @param {string} code 小冰代码
 * @param {string} D    信号日（收盘选出）
 * @param {string} D1   交易日（T+1 买入并卖出）
 */
function simulate(code, D, D1) {
  const kd = KDATA[code];
  if (!kd) return { skip: 'noKline' };
  const i0 = kd.pos[D], i1 = kd.pos[D1];
  if (i0 == null || i1 == null) return { skip: 'noBar' };
  const s = kd.bars[i0], n = kd.bars[i1];

  const sigClose = s[2];
  if (!(sigClose > 0)) return { skip: 'badPrice' };
  const open = n[1], close = n[2], high = n[3], low = n[4];
  const limitUp = r2(sigClose * 1.1);
  const openPct = open / sigClose - 1;

  // 放弃：开盘即涨停（买不到）
  if (openPct >= 0.098) return { skip: 'openLimit' };
  // 放弃：高开过多（追高性价比差，教材「次日大概率高开」但过高不接）
  if (openPct > 0.07) return { skip: 'gapHigh' };
  // 放弃：低开走弱（教材《集合竞价》绿肥红瘦为空头）
  if (openPct < -0.02) return { skip: 'gapLow' };

  let buy = open;
  if (openPct > 0.05) {
    const zone = r2(sigClose * 1.05);
    if (low <= zone) buy = zone;            // 盘中回落进参与区才成交
    else return { skip: 'noFill' };
  }

  const stop = buy * 0.96;
  const target = buy * 1.07;
  const retClose = close / buy - 1;
  const hitStop = low <= stop + 1e-9;
  const hitTarget = high >= target - 1e-9;

  // 保守：先触止损；乐观：先触止盈
  const retCons = hitStop ? -0.04 : (hitTarget ? 0.07 : retClose);
  const retOpt = hitTarget ? 0.07 : (hitStop ? -0.04 : retClose);

  // 多持有期：从买入价持到 T+1+n-1 收盘
  const holdRet = {};
  [2, 3, 5, 10].forEach(k => {
    const b = kd.bars[i1 + k - 1];
    holdRet['retH' + k] = b ? +((b[2] / buy - 1) * 100).toFixed(3) : null;
  });

  return {
    code, D, D1,
    buy: r2(buy), sigClose: r2(sigClose), limitUp,
    openPct: +(openPct * 100).toFixed(2),
    retClose: +(retClose * 100).toFixed(3),
    retCons: +(retCons * 100).toFixed(3),
    retOpt: +(retOpt * 100).toFixed(3),
    ...holdRet,
    hitStop, hitTarget,
    touchLimit: high >= limitUp - 1e-6,          // 盘中触及涨停
    closeLimit: close >= limitUp - 1e-6,         // 收盘封住涨停
    nextOpenPct: +(openPct * 100).toFixed(2),
  };
}

/* ---------- 统计工具 ---------- */
function quantiles(arr) {
  const a = arr.slice().sort((x, y) => x - y);
  if (!a.length) return {};
  const q = p => a[Math.min(a.length - 1, Math.max(0, Math.floor((a.length - 1) * p)))];
  return {
    n: a.length, mean: +(a.reduce((s, v) => s + v, 0) / a.length).toFixed(3),
    median: +q(0.5).toFixed(3), p10: +q(0.1).toFixed(3), p90: +q(0.9).toFixed(3),
    min: +a[0].toFixed(3), max: +a[a.length - 1].toFixed(3),
  };
}

function stats(trades, field) {
  const rets = trades.map(t => t[field]);
  if (!rets.length) return { n: 0 };
  const q = quantiles(rets);
  const wins = rets.filter(v => v > 0), losses = rets.filter(v => v <= 0);
  const avgWin = wins.length ? wins.reduce((s, v) => s + v, 0) / wins.length : 0;
  const avgLoss = losses.length ? losses.reduce((s, v) => s + v, 0) / losses.length : 0;
  return Object.assign(q, {
    winRate: +(wins.length / rets.length * 100).toFixed(1),
    avgWin: +avgWin.toFixed(2),
    avgLoss: +avgLoss.toFixed(2),
    plRatio: avgLoss !== 0 ? +(Math.abs(avgWin / avgLoss)).toFixed(2) : null,
    touchLimitRate: +(trades.filter(t => t.touchLimit).length / trades.length * 100).toFixed(1),
    closeLimitRate: +(trades.filter(t => t.closeLimit).length / trades.length * 100).toFixed(1),
  });
}

function spearman(a, b) {
  const n = a.length;
  if (n < 3) return null;
  const rank = arr => {
    const idx = arr.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]);
    const r = new Array(n);
    let i = 0;
    while (i < n) {
      let j = i;
      while (j + 1 < n && idx[j + 1][0] === idx[i][0]) j++;
      const avg = (i + j) / 2 + 1;
      for (let k = i; k <= j; k++) r[idx[k][1]] = avg;
      i = j + 1;
    }
    return r;
  };
  const ra = rank(a), rb = rank(b);
  const ma = ra.reduce((s, v) => s + v, 0) / n, mb = rb.reduce((s, v) => s + v, 0) / n;
  let cov = 0, va = 0, vb = 0;
  for (let i = 0; i < n; i++) {
    cov += (ra[i] - ma) * (rb[i] - mb);
    va += (ra[i] - ma) ** 2; vb += (rb[i] - mb) ** 2;
  }
  return (va && vb) ? cov / Math.sqrt(va * vb) : null;
}

/* ---------- 逐日主循环 ---------- */
const dailyRows = [];
const stratTrades = [];
const benchTrades = [];
const bucketTrades = { A: [], B: [], C: [], D: [] };
const icList = [];
const skipCounter = {};
let universeScored = 0;
// 单因子 IC：检验哪个规则真正有效、哪个是反向的
const FACTORS = ['score', 'sealRatio', 'firstMin', 'breakCount', 'lbc', 'turnover', 'floatMv', 'amount'];
const factorIC = {};
FACTORS.forEach(f => { factorIC[f] = []; });
const gapBuckets = { 'lt-1': [], 'm1_0': [], 'p0_1': [], 'p1_2': [], 'p2_3': [], 'p3_5': [], 'p5_7': [] };

for (const D of signalDates) {
  const D1 = nextDate[D];
  if (!D1) continue;
  const recs = raw.pools[D] || [];
  if (!recs.length) continue;

  const zt = recs.map(x => ({
    code: x.code, name: x.name, price: x.price, changePct: x.changePct,
    amount: x.amount, floatMv: x.floatMv, turnover: x.turnover, lbc: x.lbc,
    firstTime: x.firstTime, lastTime: x.lastTime, sealFund: x.sealFund,
    breakCount: x.breakCount, sector: null, boards: null, days: null,
  }));

  const breadth = recs.length;                       // 涨停家数（情绪代理）
  const maxBoards = recs.reduce((m, x) => Math.max(m, num(x.lbc)), 0);
  const multiBoards = recs.filter(x => num(x.lbc) >= 2).length;

  const pool = {
    date: D,
    sentiment: {
      date: D, limitUp: breadth,
      broken: null, limitDown: null, brokenRate: null,   // 历史公开源无炸板/跌停池，置为缺失而非 0
      maxBoards, multiBoards, avgIndex: null,
    },
    zt, zb: [], dt: [], gainers: [], gainersAvailable: false,
    time: D,
  };

  const res = DRAGON.buildDragonPool(pool, null);
  const regimeTag = REGIME_LABEL(regimeOf(D));

  // ---- 候选全集（用于基准与分层）：主板、非 ST、非一字板 ----
  const universe = [];
  for (const x of recs) {
    if (DRAGON.isST(x.name)) continue;
    if (!DRAGON.isMainBoard(x.code)) continue;
    const sc = DRAGON.scoreRelay(x, []);
    if (sc.unbuyable) continue;                       // 一字板当日买不到
    const sim = simulate(x.code, D, D1);
    if (sim.skip) { skipCounter[sim.skip] = (skipCounter[sim.skip] || 0) + 1; continue; }
    const sealRatio = num(x.amount) > 0 ? num(x.sealFund) / num(x.amount) : 0;
    const u = Object.assign({
      code: x.code, name: x.name, score: sc.score, lbc: num(x.lbc),
      sealRatio, firstMin: tmin(x.firstTime), breakCount: num(x.breakCount),
      turnover: num(x.turnover), floatMv: num(x.floatMv) / 1e8, amount: num(x.amount) / 1e8,
      regime: regimeTag,
    }, sim);
    universe.push(u);
    universeScored++;
    const g = sc.score >= 80 ? 'A' : sc.score >= 68 ? 'B' : sc.score >= 56 ? 'C' : 'D';
    bucketTrades[g].push(Object.assign({ grade: g }, u));

    // 按次日开盘涨幅分组（检验"高开即接力"是否成立）
    const op = u.openPct;
    const gk = op < -1 ? 'lt-1' : op < 0 ? 'm1_0' : op < 1 ? 'p0_1'
      : op < 2 ? 'p1_2' : op < 3 ? 'p2_3' : op < 5 ? 'p3_5' : 'p5_7';
    gapBuckets[gk].push(u);
  }

  // ---- 策略：界面展示的那 5 只 ----
  const picked = [];
  for (const c of res.relay) {
    const sim = simulate(c.code, D, D1);
    if (sim.skip) { skipCounter['relay_' + sim.skip] = (skipCounter['relay_' + sim.skip] || 0) + 1; continue; }
    const t = Object.assign({
      name: c.name, score: c.score, grade: c.grade, boardType: c.boardType,
      regime: regimeTag,
    }, sim);
    picked.push(t);
    stratTrades.push(t);
  }
  benchTrades.push(...universe);

  // ---- 当日 IC：评分 vs 次日收盘卖收益 ----
  if (universe.length >= 5) {
    const ic = spearman(universe.map(u => u.score), universe.map(u => u.retClose));
    if (ic != null) icList.push(ic);

    // 单因子 IC（逐日算完再平均，与组合 IC 同口径）
    for (const f of FACTORS) {
      const pairs = universe.filter(u => u[f] != null && isFinite(u[f]));
      if (pairs.length < 5) continue;
      const v = spearman(pairs.map(u => u[f]), pairs.map(u => u.retClose));
      if (v != null) factorIC[f].push(v);
    }
  }

  const avg = arr => arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : null;
  dailyRows.push({
    date: D,
    breadth, maxBoards, multiBoards,
    state: res.state.code, stateName: res.state.name,
    qualified: universe.length,
    picked: picked.length,
    stratRetCons: picked.length ? +avg(picked.map(t => t.retCons)).toFixed(3) : null,
    stratRetClose: picked.length ? +avg(picked.map(t => t.retClose)).toFixed(3) : null,
    benchRetCons: universe.length ? +avg(universe.map(t => t.retCons)).toFixed(3) : null,
    benchRetClose: universe.length ? +avg(universe.map(t => t.retClose)).toFixed(3) : null,
    pickedNames: picked.map(t => `${t.name}(${t.code})${t.score}分`),
  });
}

/* ---------- 汇总 ---------- */
const daysWithPick = dailyRows.filter(d => d.picked > 0);

// 严格口径：只做卡片原文的「竞价参与区 +2%~+5%」，不含 0% 附近开盘
const strictStrat = stratTrades.filter(t => t.openPct >= 2 && t.openPct <= 5);
const strictBench = benchTrades.filter(t => t.openPct >= 2 && t.openPct <= 5);

const excessCons = daysWithPick
  .filter(d => d.benchRetCons != null)
  .map(d => d.stratRetCons - d.benchRetCons);
const excessClose = daysWithPick
  .filter(d => d.benchRetClose != null)
  .map(d => d.stratRetClose - d.benchRetClose);

// 分半年稳定性：前一半 vs 后一半（检验是否只靠某一段行情）
const mid = Math.floor(signalDates.length / 2);
const splitDate = signalDates[mid] || '';
const firstHalf = stratTrades.filter(t => t.D < splitDate);
const secondHalf = stratTrades.filter(t => t.D >= splitDate);

/* ---------- 组合净值曲线（每日等权买入当日候选，满仓滚动） ---------- */
function equityCurve(field) {
  let eq = 1, peak = 1, maxDD = 0;
  const curve = [];
  for (const d of daysWithPick) {
    const v = d[field];
    if (v == null) continue;
    eq *= (1 + v / 100);
    peak = Math.max(peak, eq);
    maxDD = Math.min(maxDD, eq / peak - 1);
    curve.push({ date: d.date, nav: +eq.toFixed(4) });
  }
  return {
    curve,
    totalReturn: +((eq - 1) * 100).toFixed(2),
    maxDrawdown: +(maxDD * 100).toFixed(2),
    days: curve.length,
  };
}
const eqStrat = equityCurve('stratRetCons');
const eqBench = equityCurve('benchRetCons');

/* ---------- 收益拆解：T收→T+1开（隔夜跳空） + T+1开→T+1收（日内） ---------- */
function decompose(trades) {
  if (!trades.length) return { n: 0 };
  const avg = k => trades.reduce((s, t) => s + t[k], 0) / trades.length;
  const gap = avg('openPct'), oc = avg('retClose');
  return {
    n: trades.length,
    openGap: +gap.toFixed(3),          // 隔夜跳空：买入前已经涨掉的部分
    openToClose: +oc.toFixed(3),       // 开盘买入后的日内收益（我们真正能赚的）
    closeToClose: +(gap + oc).toFixed(3), // 持有整段的收益
  };
}

function breadthBucket(n) {
  if (n < 45) return 'weak';      // 涨停 <45，对应防守档以下
  if (n < 80) return 'mid';
  return 'strong';
}
const byBreadth = { weak: [], mid: [], strong: [] };
for (const d of daysWithPick) byBreadth[breadthBucket(d.breadth)].push(d);

function summarizeDays(rows) {
  const s = rows.map(d => d.stratRetCons).filter(v => v != null);
  const b = rows.map(d => d.benchRetCons).filter(v => v != null);
  const c = rows.map(d => d.stratRetClose).filter(v => v != null);
  const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
  return {
    days: rows.length,
    trades: rows.reduce((s2, d) => s2 + d.picked, 0),
    stratAvgCons: avg(s) == null ? null : +avg(s).toFixed(3),
    stratAvgClose: avg(c) == null ? null : +avg(c).toFixed(3),
    benchAvgCons: avg(b) == null ? null : +avg(b).toFixed(3),
    excess: (avg(s) != null && avg(b) != null) ? +(avg(s) - avg(b)).toFixed(3) : null,
    winDays: s.filter(v => v > 0).length,
    lossDays: s.filter(v => v <= 0).length,
  };
}

const result = {
  generatedAt: new Date().toISOString().slice(0, 19).replace('T', ' '),
  window: {
    from: signalDates[0], to: signalDates[signalDates.length - 1],
    signalDays: signalDates.length,
    tradingDaysWithData: dailyRows.length,
  },
  rules: {
    entry: 'T+1 竞价买入；开盘涨幅 -2%~+7% 可参与，+5%~+7% 需回落至 +5% 成交',
    exit: 'T+1 当日了结；止损 -4%，目标 +7%，未触发则收盘卖',
    conservativeNote: '主口径假设当日先触止损（日 K 无法判断先后），另给乐观口径',
  },
  overall: {
    strat: {
      cons: stats(stratTrades, 'retCons'),
      opt: stats(stratTrades, 'retOpt'),
      closeOnly: stats(stratTrades, 'retClose'),
    },
    strict: {
      note: '仅统计开盘落在 +2%~+5% 竞价参与区的交易（卡片原文口径）',
      cons: stats(strictStrat, 'retCons'),
      closeOnly: stats(strictStrat, 'retClose'),
      benchCons: stats(strictBench, 'retCons'),
    },
    bench: {
      cons: stats(benchTrades, 'retCons'),
      closeOnly: stats(benchTrades, 'retClose'),
    },
    stability: {
      splitDate,
      firstHalf: stats(firstHalf, 'retCons'),
      secondHalf: stats(secondHalf, 'retCons'),
    },
    equity: {
      note: '每日等权买入当日候选、按满仓滚动，不计手续费与滑点；用于观察账户感受，非实际可交易净值',
      strat: { totalReturn: eqStrat.totalReturn, maxDrawdown: eqStrat.maxDrawdown, days: eqStrat.days },
      bench: { totalReturn: eqBench.totalReturn, maxDrawdown: eqBench.maxDrawdown, days: eqBench.days },
    },
    daily: {
      excessConsMean: excessCons.length ? +(excessCons.reduce((a, b) => a + b, 0) / excessCons.length).toFixed(3) : null,
      excessCloseMean: excessClose.length ? +(excessClose.reduce((a, b) => a + b, 0) / excessClose.length).toFixed(3) : null,
      excessWinRate: excessCons.length ? +(excessCons.filter(v => v > 0).length / excessCons.length * 100).toFixed(1) : null,
      days: excessCons.length,
    },
    ic: {
      mean: icList.length ? +(icList.reduce((a, b) => a + b, 0) / icList.length).toFixed(4) : null,
      positiveDays: icList.filter(v => v > 0).length,
      days: icList.length,
    },
  },
  byGrade: {
    A: stats(bucketTrades.A, 'retClose'),
    B: stats(bucketTrades.B, 'retClose'),
    C: stats(bucketTrades.C, 'retClose'),
    D: stats(bucketTrades.D, 'retClose'),
  },
  decompose: {
    note: 'openGap=隔夜跳空(事件前已涨掉)，openToClose=开盘买入后能拿到的，closeToClose=整段',
    strat: decompose(stratTrades),
    bench: decompose(benchTrades),
    byGrade: {
      A: decompose(bucketTrades.A), B: decompose(bucketTrades.B),
      C: decompose(bucketTrades.C), D: decompose(bucketTrades.D),
    },
  },
  factorIC: Object.keys(factorIC).reduce((o, f) => {
    const a = factorIC[f];
    o[f] = a.length ? {
      mean: +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(4),
      days: a.length,
      positiveDays: a.filter(v => v > 0).length,
    } : { mean: null, days: 0 };
    return o;
  }, {}),
  byOpenGap: Object.keys(gapBuckets).reduce((o, k) => {
    const t = gapBuckets[k];
    o[k] = t.length ? Object.assign(decompose(t), stats(t, 'retClose')) : { n: 0 };
    return o;
  }, {}),
  byRegime: {
    up: stats(stratTrades.filter(t => t.regime === 'up'), 'retCons'),
    down: stats(stratTrades.filter(t => t.regime === 'down'), 'retCons'),
    upBench: stats(benchTrades.filter(t => t.regime === 'up'), 'retCons'),
    downBench: stats(benchTrades.filter(t => t.regime === 'down'), 'retCons'),
  },
  horizons: {
    note: '从买入价持到第 N 日收盘（不复权日内择时），H1 即当日收盘卖',
    H1: stats(stratTrades, 'retClose'),
    H2: stats(stratTrades.filter(t => t.retH2 != null), 'retH2'),
    H3: stats(stratTrades.filter(t => t.retH3 != null), 'retH3'),
    H5: stats(stratTrades.filter(t => t.retH5 != null), 'retH5'),
    H10: stats(stratTrades.filter(t => t.retH10 != null), 'retH10'),
    benchH5: stats(benchTrades.filter(t => t.retH5 != null), 'retH5'),
  },
  byBreadth: {
    weak: summarizeDays(byBreadth.weak),
    mid: summarizeDays(byBreadth.mid),
    strong: summarizeDays(byBreadth.strong),
  },
  skip: skipCounter,
  universeScored,
  daily: dailyRows,
  equityCurve: eqStrat.curve,
  trades: stratTrades.slice().sort((a, b) => b.retCons - a.retCons),
};

fs.writeFileSync(OUT, JSON.stringify(result, null, 1), 'utf8');

/* ---------- 控制台摘要 ---------- */
const p = (s) => console.log(s);
p('='.repeat(78));
p(`龙轩龙战法 · 接力池逐日回测  ${result.window.from} ~ ${result.window.to}`);
p(`信号日 ${result.window.tradingDaysWithData} 个 | 候选全集 ${universeScored} 次 | 策略交易 ${stratTrades.length} 笔`);
p('='.repeat(78));

const sp = result.overall.strat, bp = result.overall.bench;
p('\n【策略 Top5】');
p(`  保守口径：均值 ${sp.cons.mean}%  中位 ${sp.cons.median}%  胜率 ${sp.cons.winRate}%  盈亏比 ${sp.cons.plRatio}`);
p(`  乐观口径：均值 ${sp.opt.mean}%  中位 ${sp.opt.median}%  胜率 ${sp.opt.winRate}%`);
p(`  纯收盘卖：均值 ${sp.closeOnly.mean}%  中位 ${sp.closeOnly.median}%  胜率 ${sp.closeOnly.winRate}%`);
p(`  盘中触板率 ${sp.cons.touchLimitRate}% | 收盘封板率 ${sp.cons.closeLimitRate}%`);
p('\n【基准：当日全部主板涨停股（可买入的）等权】');
p(`  保守口径：均值 ${bp.cons.mean}%  中位 ${bp.cons.median}%  胜率 ${bp.cons.winRate}%`);
p(`  盘中触板率 ${bp.cons.touchLimitRate}% | 收盘封板率 ${bp.cons.closeLimitRate}%`);
p(`\n  逐日配对超额（保守）：${result.overall.daily.excessConsMean} 个百分点，跑赢天数占比 ${result.overall.daily.excessWinRate}%`);
p(`  评分 IC（Spearman）：${result.overall.ic.mean}，正相关天数 ${result.overall.ic.positiveDays}/${result.overall.ic.days}`);

const st = result.overall.strict;
p('\n【严格口径：只做开盘落在 +2%~+5% 参与区的】');
p(`  策略：n=${st.cons.n || 0}  均值 ${st.cons.mean}%  中位 ${st.cons.median}%  胜率 ${st.cons.winRate}%  触板率 ${st.cons.touchLimitRate}%`);
p(`  同期基准同区间：n=${st.benchCons.n || 0}  均值 ${st.benchCons.mean}%  胜率 ${st.benchCons.winRate}%`);

const sb2 = result.overall.stability;
p(`\n【分段稳定性】以 ${sb2.splitDate} 为界`);
p(`  前半段：n=${sb2.firstHalf.n}  均值 ${sb2.firstHalf.mean}%  胜率 ${sb2.firstHalf.winRate}%`);
p(`  后半段：n=${sb2.secondHalf.n}  均值 ${sb2.secondHalf.mean}%  胜率 ${sb2.secondHalf.winRate}%`);

p('\n【组合净值（满仓滚动，不计费用）】');
p(`  策略：累计 ${result.overall.equity.strat.totalReturn}%  最大回撤 ${result.overall.equity.strat.maxDrawdown}%`);
p(`  基准：累计 ${result.overall.equity.bench.totalReturn}%  最大回撤 ${result.overall.equity.bench.maxDrawdown}%`);

p('\n【评分分档（全样本，纯收盘卖）】');
for (const g of ['A', 'B', 'C', 'D']) {
  const s = result.byGrade[g];
  const dcp = result.decompose.byGrade[g];
  const f = (v, u = '') => (v == null ? '-' : v + u);
  p(`  ${g} 级：n=${s.n || 0}  跳空 ${f(dcp.openGap, '%')}  开→收 ${f(dcp.openToClose, '%')}  收→收 ${f(dcp.closeToClose, '%')}  胜率 ${f(s.winRate, '%')}  触板率 ${f(s.touchLimitRate, '%')}`);
}

p('\n【收益拆解】');
const ds = result.decompose.strat, db = result.decompose.bench;
p(`  策略：隔夜跳空 ${ds.openGap}%  开盘买入后 ${ds.openToClose}%  整段 ${ds.closeToClose}%`);
p(`  基准：隔夜跳空 ${db.openGap}%  开盘买入后 ${db.openToClose}%  整段 ${db.closeToClose}%`);

p('\n【单因子 IC（对次日开盘买入后的日内收益）】');
const FNAME = {
  score: '综合评分', sealRatio: '封单/成交额', firstMin: '首封时间(越早越大)',
  breakCount: '开板次数', lbc: '连板数', turnover: '换手率', floatMv: '流通市值', amount: '成交额',
};
Object.keys(result.factorIC).sort((a, b) => (result.factorIC[b].mean || 0) - (result.factorIC[a].mean || 0))
  .forEach(f => {
    const x = result.factorIC[f];
    if (x.mean == null) return;
    p(`  ${(FNAME[f] || f).padEnd(14)} IC=${String(x.mean).padStart(8)}  正相关 ${x.positiveDays}/${x.days}`);
  });

p('\n【按次日开盘涨幅分组（开盘买入后日内收益）】');
const GN = {
  'lt-1': '低开 <-1%', 'm1_0': '-1%~0%', 'p0_1': '0~+1%', 'p1_2': '+1%~+2%',
  'p2_3': '+2%~+3%', 'p3_5': '+3%~+5%', 'p5_7': '+5%~+7%',
};
Object.keys(GN).forEach(k => {
  const s = result.byOpenGap[k];
  if (!s.n) return;
  p(`  ${GN[k].padEnd(10)} n=${String(s.n).padStart(5)}  开→收 ${String(s.openToClose).padStart(7)}%  胜率 ${String(s.winRate).padStart(5)}%  触板率 ${String(s.touchLimitRate).padStart(5)}%`);
});

p('\n【多持有期（从买入价持到第 N 日收盘）】');
const HR = result.horizons;
[['H1', 'T+1当日'], ['H2', '持2日'], ['H3', '持3日'], ['H5', '持5日'], ['H10', '持10日']]
  .forEach(([k, label]) => {
    const s = HR[k];
    if (!s.n) return;
    p(`  ${label.padEnd(8)} n=${String(s.n).padStart(4)}  均值 ${String(s.mean).padStart(7)}%  中位 ${String(s.median).padStart(7)}%  胜率 ${String(s.winRate).padStart(5)}%`);
  });
p(`  对照：基准持5日 均值 ${HR.benchH5.mean}%  胜率 ${HR.benchH5.winRate}%`);

p('\n【牛熊分段（信号日 20 日指数趋势）】');
const BR = result.byRegime;
[['up', '指数上行'], ['down', '指数下行']].forEach(([k, label]) => {
  const s = BR[k], b = BR[k + 'Bench'];
  if (!s.n) return;
  p(`  ${label}：n=${s.n}  策略均值 ${s.mean}%  胜率 ${s.winRate}%  |  基准 ${b.mean}%  超额 ${(s.mean - b.mean).toFixed(3)}`);
});

p('\n【情绪分层（按当日涨停家数）】');
for (const k of ['weak', 'mid', 'strong']) {
  const s = result.byBreadth[k];
  const label = { weak: '弱(<45家)', mid: '中(45-79家)', strong: '强(≥80家)' }[k];
  p(`  ${label}：${s.days} 天 / ${s.trades} 笔  策略均值 ${s.stratAvgCons}%  基准 ${s.benchAvgCons}%  超额 ${s.excess}  胜日 ${s.winDays}/${s.days}`);
}

p('\n【放弃原因统计】');
for (const k of Object.keys(skipCounter).sort((a, b) => skipCounter[b] - skipCounter[a])) {
  p(`  ${k}: ${skipCounter[k]}`);
}
p(`\n结果已写入 ${OUT}`);
