/* ============================================================================
 * 9:25 竞价战法 · 逐日历史回测
 * ----------------------------------------------------------------------------
 * 回测对象：工作台「战法辅助 → 9:25 竞价博弈」当前实装的打分与执行规则
 *           （js/auction.js 的 scoreItem / buildPlan，直接调用，不重写）
 *
 * 数据口径（重要，决定了这份回测能证明什么、不能证明什么）：
 *   能精确还原的 —— T+1 开盘价＝9:25 竞价撮合价（A 股开盘价就是集合竞价成交价），
 *                   所以「竞价价格 / 高开幅度 gap」是真实的，不是近似。
 *   能还原的     —— 昨日身份：连板数、封单额、开板次数、成交额、换手、流通市值。
 *   无法还原的   —— 竞价成交额（amRatio）、竞价换手、未匹配买量、板块涨停梯队。
 *                   历史公开源没有 9:25 的分钟快照，日 K 也无法反推。
 *                   → 回测时这些字段置 null，引擎按「数据缺失」分支扣固定分，
 *                     不影响排序（常数偏移），但意味着：**验证的是 gap + 昨日身份骨架**，
 *                     不是完整战法。这一点在报告里必须写明，不能当成全套战法的胜率。
 *
 * 交易规则（严格对应 buildPlan）：
 *   买入 = T+1 开盘价（9:24:40-9:24:55 挂 px*0.995~1.01，开盘即成交）
 *   止损 = 高开时 max(昨收*1.001, 开盘*0.965)，否则 开盘*0.965
 *   目标 = 涨停价；触板未封卖一半，封住持到次日开盘
 *   最长持有 3 个交易日
 *   成本 = 双边 0.15%（佣金+印花税+过户费，偏保守）
 *
 * 用法：
 *   node server/backtest_auction.js
 *   node server/backtest_auction.js --split      # 附带样本内外分段检验
 * ========================================================================== */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const ARGV = process.argv.slice(2);
const argOf = (name, def) => {
  const i = ARGV.indexOf(name);
  if (i < 0 || !ARGV[i + 1]) return def;
  const v = ARGV[i + 1];
  return path.isAbsolute(v) ? v : path.join(ROOT, v);
};
const INPUT = argOf('--input', path.join(ROOT, 'data', 'xiaobing-learning-input.json'));
const OUT = argOf('--summary-out', path.join(ROOT, 'data', 'xiaobing-learning-t1-summary.json'));
const ROWS_OUT = argOf('--rows-out', path.join(ROOT, 'data', 'xiaobing-learning-t1-rows.json'));
const COST = 0.0015;   // 双边成本 0.15%

/* ---------- 加载线上引擎 ---------- */
function loadAuction() {
  const sb = {
    console, Math, JSON, Number, String, Array, Object, Date,
    isFinite, isNaN, parseFloat, parseInt,
  };
  sb.window = sb; sb.self = sb;
  vm.createContext(sb);
  // 必须与线上页面同一套加载顺序：教材引擎 → 龙行刺引擎 → 板别 → 竞价引擎。
  // 之前这里只加载 auction.js，导致 window.TEXTBOOK / window.LXS 为 null，
  // 回测跑的不是线上那套打分口径，结论无法复现（2026-12-01 修正）。
  ['textbook.js', 'textbook_lxs.js', 'board.js', 'auction.js', 'cycle.js'].forEach(f => {
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', f), 'utf8'), sb, { filename: f });
  });
  return sb.AUCTION;
}
const AUCTION = loadAuction();
// T+1 口径必须和线上实盘统计完全一致：直接复用 js/live.js 的结算函数。
const LIVE = require(path.join(ROOT, 'js', 'live.js'));

const raw = JSON.parse(fs.readFileSync(INPUT, 'utf8'));
const signalDates = raw.signalDates;
const nextDate = raw.nextDate;
const klines = raw.klines;

/* ---------- K 线索引 ---------- */
const KDATA = Object.create(null);
for (const code of Object.keys(klines)) {
  const bars = klines[code];
  const pos = Object.create(null);
  for (let i = 0; i < bars.length; i++) pos[bars[i][0]] = i;
  KDATA[code] = { bars, pos };
}

const IDXBARS = raw.index || [];
const IDXPOS = Object.create(null);
IDXBARS.forEach((b, i) => { IDXPOS[b[0]] = i; });

const num = v => { const n = Number(v); return isFinite(n) ? n : 0; };
const r2 = v => Math.round(num(v) * 100) / 100;
const pct = v => +(num(v) * 100).toFixed(3);

/** 涨跌幅限制 */
function limitPct(code, name) {
  if (/ST/i.test(name || '')) return 0.05;
  const p = String(code).slice(0, 2);
  if (p === '30' || p === '68') return 0.20;
  return 0.10;
}
function isMainBoard(code) {
  const p = String(code).slice(0, 2);
  return p === '60' || p === '00';
}
function isST(name) { return /ST/i.test(name || ''); }

/** 信号日 D 的 20 日指数趋势（牛熊分段） */
function regimeOf(D) {
  const i = IDXPOS[D];
  if (i == null || i < 20) return null;
  return IDXBARS[i][2] / IDXBARS[i - 20][2] - 1;
}

/* ---------- 单笔模拟 ---------- */
/**
 * @param {object} it    构造好的竞价快照（已由 scoreItem 打分）
 * @param {object} kd    该股 K 线数据
 * @param {number} i1    T+1 在 bars 中的下标
 * @param {number} buy   买入价（= T+1 开盘价）
 * @param {number} stop  止损价
 * @param {number} lu    涨停价
 */
function simulateTrade(it, kd, i1, buy, stop, lu) {
  const d1 = kd.bars[i1];
  const open = d1[1], close = d1[2], high = d1[3], low = d1[4];

  const hitStop = low <= stop + 1e-9;
  const touchLu = high >= lu - 1e-6;
  const sealLu = close >= lu - 1e-6;

  // 口径一：Day1 收盘卖（止损优先，保守）
  const retD1 = hitStop ? (stop / buy - 1) : (close / buy - 1);

  // 口径二：按 buildPlan 执行（触板未封卖一半 / 封住持到次日开盘）
  let retPlan, exitType;
  if (hitStop) {
    retPlan = stop / buy - 1; exitType = 'stop';
  } else if (sealLu) {
    const d2 = kd.bars[i1 + 1];
    if (d2) { retPlan = d2[1] / buy - 1; exitType = 'seal→nextOpen'; }
    else { retPlan = close / buy - 1; exitType = 'seal→close'; }
  } else if (touchLu) {
    // 触板未封：一半在涨停价卖，一半收盘卖
    retPlan = 0.5 * (lu / buy - 1) + 0.5 * (close / buy - 1);
    exitType = 'touch→half';
  } else {
    retPlan = close / buy - 1; exitType = 'close';
  }

  /* ---- T+1 覆盖：账户买入当日不能卖，次日的卖出窗口 10:30–15:30 ----
   * 上面的 retD1 / retPlan / retH3 是 T+0 旧口径，仅作对照，不参与统计。
   * 这里用 LIVE.settleTrade 覆盖 retPlan，保证与线上实盘同一套结算。
   * settleTrade 返回的 ret 已扣 LIVE.COST(0.15%)，而下方 net() 还会再扣一次，
   * 故先加回 COST 还原毛收益，确保成本只扣一次。
   *
   * 2026-12-01 起同时算两个口径（同一次 settleTrade 调用，mode 不同）：
   *   retPlan  = t1_open  次日开盘卖（旧默认口径）
   *   retClose = t1_close 次日尾盘卖（10:30–15:30 卖出窗口，14:50 前后兑现）
   * 为什么要并列：240 日 1239 笔实测，次日开盘相对前日收盘平均低开 -0.226%，
   * 而卖出日盘中「收盘/开盘」平均 +0.369%，S/A/B/C/D 五档尾盘卖全部优于开盘卖。
   * 开盘卖 = 整个卖出日最差的价格，这不是策略差异，是微观结构差异。 */
  const d2t1 = kd.bars[i1 + 1];
  const bar1 = { open: open, high: high, low: low, close: close };
  const bar2 = d2t1 && d2t1[1] > 0 ? { open: d2t1[1], close: d2t1[2] } : null;
  const t1 = LIVE.settleTrade({ buy: buy, stop: stop, lu: lu }, bar1, bar2);
  const t1c = LIVE.settleTrade({ buy: buy, stop: stop, lu: lu }, bar1, bar2, { mode: 't1_close' });
  if (t1.ret != null) {
    retPlan = t1.ret / 100 + LIVE.COST;
    exitType = t1.exitType;
  } else {
    exitType = 't1_noNextBar';   // 窗口最后一日无次日K线，保留旧口径兜底
  }
  let retClose = null;
  if (t1c.ret != null) retClose = t1c.ret / 100 + LIVE.COST;

  // 口径三：最长持 3 日（期间触止损即走）
  let retH3 = null, exitH3 = null;
  for (let k = 0; k < 3; k++) {
    const b = kd.bars[i1 + k];
    if (!b) break;
    if (b[4] <= stop + 1e-9) { retH3 = stop / buy - 1; exitH3 = 'stopD' + (k + 1); break; }
    if (k === 2) { retH3 = b[2] / buy - 1; exitH3 = 'closeD3'; }
  }
  if (retH3 == null) { retH3 = retD1; exitH3 = 'noBar'; }

  const net = v => +(v * 100 - COST * 100).toFixed(3);

  return {
    retD1: net(retD1),
    retPlan: net(retPlan),
    retClose: retClose == null ? null : net(retClose),
    retH3: net(retH3),
    exitType, exitH3,
    hitStop, touchLu, sealLu,
    openGap: pct(open / it.preClose - 1),
    stopDist: +((stop / buy - 1) * 100).toFixed(2),
  };
}

/* ---------- 统计 ---------- */
function stats(rows, field) {
  const vals = rows.map(r => r[field]).filter(v => v != null && isFinite(v));
  if (!vals.length) return { n: 0 };
  const a = vals.slice().sort((x, y) => x - y);
  const q = p => a[Math.min(a.length - 1, Math.max(0, Math.floor((a.length - 1) * p)))];
  const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
  const wins = vals.filter(v => v > 0);
  const losses = vals.filter(v => v <= 0);
  const avgWin = wins.length ? wins.reduce((s, v) => s + v, 0) / wins.length : 0;
  const avgLoss = losses.length ? losses.reduce((s, v) => s + v, 0) / losses.length : 0;
  const sd = Math.sqrt(vals.reduce((s, v) => s + (v - mean) ** 2, 0) / vals.length);
  return {
    n: vals.length,
    mean: +mean.toFixed(3),
    median: +q(0.5).toFixed(3),
    p10: +q(0.1).toFixed(3), p90: +q(0.9).toFixed(3),
    winRate: +(wins.length / vals.length * 100).toFixed(1),
    avgWin: +avgWin.toFixed(2),
    avgLoss: +avgLoss.toFixed(2),
    plRatio: avgLoss !== 0 ? +(Math.abs(avgWin / avgLoss)).toFixed(2) : null,
    // t 值：均值是否显著不为 0
    t: sd > 0 ? +(mean / (sd / Math.sqrt(vals.length))).toFixed(2) : null,
    touchLuRate: +(rows.filter(r => r.touchLu).length / rows.length * 100).toFixed(1),
    sealLuRate: +(rows.filter(r => r.sealLu).length / rows.length * 100).toFixed(1),
    stopRate: +(rows.filter(r => r.hitStop).length / rows.length * 100).toFixed(1),
  };
}

function spearman(a, b) {
  const n = a.length;
  if (n < 5) return null;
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

/* ---------- 主循环 ---------- */
const ALL = [];              // 全部可执行样本
const byGrade = { S: [], A: [], B: [], C: [], D: [] };
const byGap = {};
const skipCounter = {};
const icDaily = {};
const FACTORS = ['score', 'lbc', 'sealRatio', 'breakCount', 'turnover', 'floatMvYi', 'amountYi', 'gap'];
FACTORS.forEach(f => { icDaily[f] = []; });

const GAP_KEYS = ['g1_2', 'g2_3', 'g3_4', 'g4_5', 'g5_6', 'g6_8'];
const gapOf = g => {
  if (g < 2) return 'g1_2';
  if (g < 3) return 'g2_3';
  if (g < 4) return 'g3_4';
  if (g < 5) return 'g4_5';
  if (g < 6) return 'g5_6';
  return 'g6_8';
};
GAP_KEYS.forEach(k => { byGap[k] = []; });

let dayCount = 0;
const dailyEquity = [];

for (const D of signalDates) {
  const D1 = nextDate[D];
  if (!D1) continue;
  const recs = raw.pools[D] || [];
  if (!recs.length) continue;
  dayCount++;

  const limitUpCount = recs.length;
  const maxBoards = recs.reduce((m, x) => Math.max(m, num(x.lbc)), 0);
  const regime = regimeOf(D);
  const rowsToday = [];

  for (const x of recs) {
    const code = String(x.code);
    const kd = KDATA[code];
    if (!kd) { skipCounter.noKline = (skipCounter.noKline || 0) + 1; continue; }
    const i0 = kd.pos[D], i1 = kd.pos[D1];
    if (i0 == null || i1 == null) { skipCounter.noBar = (skipCounter.noBar || 0) + 1; continue; }

    const s0 = kd.bars[i0], n1 = kd.bars[i1];
    const preClose = s0[2];                       // T 日收盘（= T 日涨停价）
    if (!(preClose > 0)) { skipCounter.badPrice = (skipCounter.badPrice || 0) + 1; continue; }

    const lp = limitPct(code, x.name);
    const lu = r2(preClose * (1 + lp));
    const open = n1[1];
    if (!(open > 0)) { skipCounter.badOpen = (skipCounter.badOpen || 0) + 1; continue; }
    const gap = (open / preClose - 1) * 100;

    // ---- 构造竞价快照：只用 T 日收盘可知信息 + T+1 开盘价 ----
    const it = {
      code, name: x.name,
      aucPrice: open, preClose, gap,
      limitUp: lu,
      amRatio: null, aucTurn: null, bidRatio: null,   // 历史不可得
      floatMv: num(x.floatMv),
      ystatus: 'limit_up',
      lbc: num(x.lbc),
      sealFund: num(x.sealFund),
      amount: num(x.amountEst) || num(x.amount),
      breakCount: num(x.breakCount),
      firstTime: x.firstTime,
      sector: null, sectorCount: 0,                   // 历史涨停池无行业字段
    };

    const sc = AUCTION.scoreItem(it, { mode: 'replay' });

    // 引擎判定「买不到 / 不该买」（一字板、gap 不在 1%~8%、竞价额门槛）
    if (!sc.buyable) {
      const why = sc.gap >= 8 ? 'gapTooHigh' : (sc.gap < 1 ? 'gapTooLow' : 'unbuyable');
      skipCounter[why] = (skipCounter[why] || 0) + 1;
      continue;
    }

    // 止损价：与 buildPlan 完全一致
    const stop = (preClose * 1.001 < open * 0.995)
      ? Math.max(r2(preClose * 1.001), r2(open * 0.965))
      : r2(open * 0.965);
    if (stop >= open) { skipCounter.stopAboveBuy = (skipCounter.stopAboveBuy || 0) + 1; continue; }

    const sim = simulateTrade(it, kd, i1, open, stop, lu);

    const row = {
      D, D1, code, name: x.name,
      main: isMainBoard(code), st: isST(x.name),
      score: sc.score, grade: sc.grade, label: sc.label,
      gap: +gap.toFixed(2),
      lbc: num(x.lbc),
      sealRatio: it.amount > 0 ? +(it.sealFund / it.amount).toFixed(4) : null,
      breakCount: num(x.breakCount),
      turnover: num(x.turnover),
      floatMvYi: +(num(x.floatMv) / 1e8).toFixed(1),
      amountYi: +(it.amount / 1e8).toFixed(2),
      limitUpCount, maxBoards,
      regime: regime == null ? null : +(regime * 100).toFixed(2),
      ...sim,
    };
    ALL.push(row);
    rowsToday.push(row);
    (byGrade[row.grade] || (byGrade.D)).push(row);
    byGap[gapOf(row.gap)].push(row);
  }

  // 逐日 IC（只用主板，控制板块差异）
  const mainRows = rowsToday.filter(r => r.main);
  if (mainRows.length >= 5) {
    FACTORS.forEach(f => {
      const pairs = mainRows.filter(r => r[f] != null && isFinite(r[f]));
      if (pairs.length >= 5) {
        const ic = spearman(pairs.map(r => r[f]), pairs.map(r => r.retPlan));
        if (ic != null) icDaily[f].push(ic);
      }
    });
  }
  // 每日等权（主板）
  const mm = mainRows.filter(r => r.main);
  if (mm.length) {
    dailyEquity.push({
      D,
      n: mm.length,
      avgRet: +(mm.reduce((s, r) => s + r.retPlan, 0) / mm.length).toFixed(3),
    });
  }
}

/* ---------- 汇总 ---------- */
const mainAll = ALL.filter(r => r.main && !r.st);
const summary = {
  generatedAt: new Date().toISOString().slice(0, 19).replace('T', ' '),
  window: { from: signalDates[0], to: signalDates[signalDates.length - 1], days: dayCount },
  cost: COST,
  caveat: 'T+1 口径：买入当日不卖，一律次日开盘卖（与账户限制一致）；对照版 auction-backtest-result.json 是 T+0 当日止损/收盘卖口径，两者不可直接比较。竞价额/竞价换手/未匹配买量/板块梯队历史不可得，验证的是 gap + 昨日身份骨架，非完整战法',
  universe: {
    executable: ALL.length,
    mainNonST: mainAll.length,
    skip: skipCounter,
  },
  overall: {
    all: stats(ALL, 'retPlan'),
    mainNonST: stats(mainAll, 'retPlan'),
    mainNonST_D1: stats(mainAll, 'retD1'),
    mainNonST_H3: stats(mainAll, 'retH3'),
  },
  byGrade: {},
  split: {},
  byScore: {},
  byGap: {},
  factorIC: {},
  byLbc: {},
  byMv: {},
  byAmount: {},
  bySentiment: {},
  byRegime: {},
  dailyEquity,
};

// 样本内 / 样本外（后 120 天完全没参与过阈值校准）
const MID = signalDates[Math.floor(signalDates.length / 2)];
const inRows = mainAll.filter(r => r.D < MID);
const outRows = mainAll.filter(r => r.D >= MID);
summary.split = {
  midDate: MID,
  inSample: {
    all: stats(inRows, 'retPlan'),
    S: stats(inRows.filter(r => r.grade === 'S'), 'retPlan'),
    A: stats(inRows.filter(r => r.grade === 'A'), 'retPlan'),
    top: stats(inRows.filter(r => r.grade === 'A' || r.grade === 'S'), 'retPlan'),
    AB: stats(inRows.filter(r => r.grade === 'A' || r.grade === 'S' || r.grade === 'B'), 'retPlan'),
  },
  outSample: {
    all: stats(outRows, 'retPlan'),
    S: stats(outRows.filter(r => r.grade === 'S'), 'retPlan'),
    A: stats(outRows.filter(r => r.grade === 'A'), 'retPlan'),
    top: stats(outRows.filter(r => r.grade === 'A' || r.grade === 'S'), 'retPlan'),
    AB: stats(outRows.filter(r => r.grade === 'A' || r.grade === 'S' || r.grade === 'B'), 'retPlan'),
  },
};

['S', 'A', 'B', 'C', 'D'].forEach(g => {
  const rows = byGrade[g].filter(r => r.main && !r.st);
  summary.byGrade[g] = { grade: g, ...stats(rows, 'retPlan'), retD1Mean: stats(rows, 'retD1').mean, retH3Mean: stats(rows, 'retH3').mean };
});

/* ---------- 尾盘卖口径（卖出窗口 10:30–15:30，按次日收盘价结算）----------
 * 与上面的 retPlan（t1_open 开盘卖）逐档对照。
 * 判定是否采纳看两点：①五个档位方向是否一致 ②样本内外是否同向。
 * 2026-12-01 结论：两条件都满足，故线上卖出窗口改为 10:30–15:30。 */
summary.closeSell = {
  note: 'T+1 尾盘卖口径：买入＝当日开盘价，卖出＝次日收盘价（对应卖出窗口 10:30–15:30，14:50 前后兑现）。与上面的开盘卖口径逐档对照。',
  all: stats(mainAll, 'retClose'),
  byGrade: {},
  split: {},
  edge: {},
};
['S', 'A', 'B', 'C', 'D'].forEach(g => {
  const rows = byGrade[g].filter(r => r.main && !r.st);
  const a = stats(rows, 'retPlan');
  const b = stats(rows, 'retClose');
  summary.closeSell.byGrade[g] = {
    ...b,
    openMean: a.mean, openWinRate: a.winRate,
    edgePct: (a.mean != null && b.mean != null) ? +(b.mean - a.mean).toFixed(3) : null,
  };
});
const midC = signalDates[Math.floor(signalDates.length / 2)];
[['inSample', r => r.D < midC], ['outSample', r => r.D >= midC]].forEach(([k, f]) => {
  const rows = mainAll.filter(f);
  summary.closeSell.split[k] = {
    all: stats(rows, 'retClose'),
    S: stats(rows.filter(r => r.grade === 'S'), 'retClose'),
    A: stats(rows.filter(r => r.grade === 'A'), 'retClose'),
    top: stats(rows.filter(r => r.grade === 'A' || r.grade === 'S'), 'retClose'),
  };
});
// 开盘卖 vs 尾盘卖：按市场高度（最高连板）分组，看边缘收益是否稳定
[[1, 3, 'max<=3'], [4, 4, 'max=4'], [5, 6, 'max5-6'], [7, 7, 'max=7'], [8, 99, 'max>=8']].forEach(([lo, hi, nm]) => {
  const rows = mainAll.filter(r => r.maxBoards >= lo && r.maxBoards <= hi);
  const a = stats(rows, 'retPlan'), b = stats(rows, 'retClose');
  summary.closeSell.edge[nm] = {
    n: a.n, openMean: a.mean, closeMean: b.mean,
    edgePct: (a.mean != null && b.mean != null) ? +(b.mean - a.mean).toFixed(3) : null,
  };
});
GAP_KEYS.forEach(k => {
  const rows = byGap[k].filter(r => r.main && !r.st);
  summary.byGap[k] = { ...stats(rows, 'retPlan') };
});
// 分数分层（每 5 分一档，用于校准 A/B/C 阈值）
const scoreBands = {};
for (let lo = 50; lo < 100; lo += 5) scoreBands[lo + '-' + (lo + 5)] = [];
ALL.filter(r => r.main && !r.st).forEach(r => {
  const lo = Math.floor(r.score / 5) * 5;
  const k = lo + '-' + (lo + 5);
  if (scoreBands[k]) scoreBands[k].push(r);
});
Object.keys(scoreBands).forEach(k => { summary.byScore[k] = stats(scoreBands[k], 'retPlan'); });
// 累积阈值：>=X 分的表现
const cum = {};
[60, 65, 70, 75, 78, 80, 82, 84, 86, 88, 90].forEach(th => {
  cum['>=' + th] = stats(ALL.filter(r => r.main && !r.st && r.score >= th), 'retPlan');
});
summary.byScoreCum = cum;
FACTORS.forEach(f => {
  const list = icDaily[f] || [];
  if (!list.length) { summary.factorIC[f] = null; return; }
  const mean = list.reduce((s, v) => s + v, 0) / list.length;
  summary.factorIC[f] = {
    ic: +mean.toFixed(4),
    posDays: list.filter(v => v > 0).length,
    days: list.length,
    posRate: +(list.filter(v => v > 0).length / list.length * 100).toFixed(1),
    // 稳定性：IC 的 t 值
    t: (() => {
      const sd = Math.sqrt(list.reduce((s, v) => s + (v - mean) ** 2, 0) / list.length);
      return sd > 0 ? +(mean / (sd / Math.sqrt(list.length))).toFixed(2) : null;
    })(),
  };
});

// 连板数分层
[[1, 1, '首板'], [2, 2, '2板'], [3, 3, '3板'], [4, 4, '4板'], [5, 99, '5板以上']].forEach(([lo, hi, nm]) => {
  const rows = mainAll.filter(r => r.lbc >= lo && r.lbc <= hi);
  summary.byLbc[nm] = stats(rows, 'retPlan');
});
// 流通市值分层
[[0, 20, '<20亿'], [20, 50, '20-50亿'], [50, 100, '50-100亿'], [100, 300, '100-300亿'], [300, 1e9, '>300亿']].forEach(([lo, hi, nm]) => {
  const rows = mainAll.filter(r => r.floatMvYi >= lo && r.floatMvYi < hi);
  summary.byMv[nm] = stats(rows, 'retPlan');
});
// 成交额分层
[[0, 5, '<5亿'], [5, 10, '5-10亿'], [10, 20, '10-20亿'], [20, 1e9, '>20亿']].forEach(([lo, hi, nm]) => {
  const rows = mainAll.filter(r => r.amountYi >= lo && r.amountYi < hi);
  summary.byAmount[nm] = stats(rows, 'retPlan');
});
// 情绪分层
[[0, 45, '弱(<45家)'], [45, 80, '中(45-79)'], [80, 999, '强(≥80家)']].forEach(([lo, hi, nm]) => {
  const rows = mainAll.filter(r => r.limitUpCount >= lo && r.limitUpCount < hi);
  summary.bySentiment[nm] = stats(rows, 'retPlan');
});
// 牛熊
['up', 'down'].forEach(k => {
  const rows = mainAll.filter(r => (r.regime == null ? 'unknown' : r.regime > 0 ? 'up' : 'down') === k);
  summary.byRegime[k] = stats(rows, 'retPlan');
});

fs.writeFileSync(ROWS_OUT, JSON.stringify(ALL), 'utf8');
fs.writeFileSync(OUT, JSON.stringify(summary, null, 1), 'utf8');

/* ---------- 控制台输出 ---------- */
const p = (label, s) => {
  if (!s || !s.n) { console.log(`${label.padEnd(16)} 无样本`); return; }
  console.log(
    `${label.padEnd(16)} n=${String(s.n).padStart(5)} 均值${String(s.mean).padStart(8)}%` +
    ` 胜率${String(s.winRate).padStart(6)}% 盈亏${String(s.plRatio).padStart(5)}` +
    ` t=${String(s.t).padStart(6)} 触板${String(s.touchLuRate).padStart(5)}% 止损${String(s.stopRate).padStart(5)}%`
  );
};

console.log('\n=== 窗口 ===', summary.window.from, '~', summary.window.to, dayCount, '日');
console.log('=== 样本 ===', JSON.stringify(summary.universe));
console.log('\n--- 总体（按 buildPlan 执行，扣 0.15% 成本）---');
p('全部可执行', summary.overall.all);
p('主板非ST', summary.overall.mainNonST);
p('主板·当日收盘卖', summary.overall.mainNonST_D1);
p('主板·持3日', summary.overall.mainNonST_H3);
p('主板·尾盘卖(T+2)', summary.closeSell.all);
console.log('\n--- 按评分分级（开盘卖）---');
['S', 'A', 'B', 'C', 'D'].forEach(g => p(g + ' 级', summary.byGrade[g]));
console.log('\n--- 按评分分级（尾盘卖 · 卖出窗口 10:30–15:30）---');
['S', 'A', 'B', 'C', 'D'].forEach(g => {
  const s = summary.closeSell.byGrade[g];
  p(g + ' 级', s);
  console.log(`${''.padEnd(16)} 开盘卖 ${String(s.openMean).padStart(8)}% → 尾盘卖 ${String(s.mean).padStart(8)}%` +
    `  差 ${String(s.edgePct).padStart(7)}pct`);
});
console.log('\n--- 按竞价高开幅度 ---');
GAP_KEYS.forEach(k => p(k, summary.byGap[k]));
console.log('\n--- 样本内 / 样本外 ---');
['inSample', 'outSample'].forEach(k => {
  const b = summary.split[k];
  console.log(`[${k === 'inSample' ? 'IN ' : 'OUT'}] 全部  `, JSON.stringify(b.all));
  console.log(`[${k === 'inSample' ? 'IN ' : 'OUT'}] S 级  `, JSON.stringify(b.S));
  console.log(`[${k === 'inSample' ? 'IN ' : 'OUT'}] A 级  `, JSON.stringify(b.A));
  console.log(`[${k === 'inSample' ? 'IN ' : 'OUT'}] S+A   `, JSON.stringify(b.top));
});
console.log('\n--- 样本内 / 样本外（尾盘卖口径，验证是否同向）---');
['inSample', 'outSample'].forEach(k => {
  const b = summary.closeSell.split[k];
  console.log(`[${k === 'inSample' ? 'IN ' : 'OUT'}] 全部  n=${b.all.n} 均值${b.all.mean}% 胜率${b.all.winRate}%`);
  console.log(`[${k === 'inSample' ? 'IN ' : 'OUT'}] S+A   n=${b.top.n} 均值${b.top.mean}% 胜率${b.top.winRate}%  t=${b.top.t}`);
});
console.log('\n--- 尾盘卖相对开盘卖的边际（按市场高度分组）---');
Object.keys(summary.closeSell.edge).forEach(k => {
  const e = summary.closeSell.edge[k];
  console.log(`${k.padEnd(10)} n=${String(e.n).padStart(4)} 开盘${String(e.openMean).padStart(8)}% → 尾盘${String(e.closeMean).padStart(8)}%  差 ${String(e.edgePct).padStart(7)}pct`);
});
console.log('\n--- 按分数档（校准阈值用）---');
Object.keys(summary.byScore).forEach(k => p(k, summary.byScore[k]));
console.log('\n--- 累积阈值(>=X 分) ---');
Object.keys(summary.byScoreCum).forEach(k => p(k, summary.byScoreCum[k]));
console.log('\n--- 按连板数 ---');
Object.keys(summary.byLbc).forEach(k => p(k, summary.byLbc[k]));
console.log('\n--- 按流通市值 ---');
Object.keys(summary.byMv).forEach(k => p(k, summary.byMv[k]));
console.log('\n--- 按昨日成交额 ---');
Object.keys(summary.byAmount).forEach(k => p(k, summary.byAmount[k]));
console.log('\n--- 按情绪(昨日涨停家数) ---');
Object.keys(summary.bySentiment).forEach(k => p(k, summary.bySentiment[k]));
console.log('\n--- 按指数环境 ---');
Object.keys(summary.byRegime).forEach(k => p(k, summary.byRegime[k]));
console.log('\n--- 单因子 IC（对 retPlan，逐日）---');
Object.keys(summary.factorIC).forEach(f => {
  const s = summary.factorIC[f];
  if (!s) return;
  console.log(`${f.padEnd(12)} IC=${String(s.ic).padStart(8)} 正相关${String(s.posRate).padStart(5)}% t=${String(s.t).padStart(6)}`);
});
console.log('\n结果已写入', OUT);
