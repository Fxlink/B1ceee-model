/**
 * 量化选股历史回测验证
 * ------------------------------------------------------------------
 * 目的：用真实历史 K 线验证选股引擎是否"选得准"，而不只是"能跑通"。
 *
 * 无前视偏差原则（关键）：
 *   - 每个历史时点 t，只把 kline[0..t] 喂给指标引擎；
 *   - quote.price / changePct 来自 t 当日 K 线；
 *   - PE/PB/ROE/mainNet 等"当前快照"字段一律不注入历史时点，
 *     相关维度退化为中性分，避免用未来信息作弊；
 *   - marketCtx（市场风格/热点板块）由 t 当日的截面收益现算，
 *     不使用快照里"今天"的热点板块。
 *
 * 评估：
 *   1) 选中组 vs 全体基准的未来 5/10/20 日平均收益
 *   2) 选中组胜率（未来收益 > 0 的占比）
 *   3) 评分与未来收益的 Spearman 秩相关（IC）
 *   4) 按评分分 5 档的未来收益单调性检验
 *
 * 输出：data/backtest-result.json
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.dirname(__dirname);
const SNAP = path.join(ROOT, 'data', 'market-snapshot.json');
const OUT = path.join(ROOT, 'data', 'backtest-result.json');

// 让浏览器模块能在 Node 下加载
global.window = global;
function loadModule(rel) {
  const code = fs.readFileSync(path.join(ROOT, rel), 'utf-8');
  vm.runInThisContext(code, { filename: rel });
}
loadModule('js/indicators.js');
loadModule('js/engine.js');
loadModule('js/rules.js');

const { computeIndicators } = global.TDX;
const { analyzeStock } = global.ENGINE;
const { runScreening, DEFAULT_RULES } = global.RULES;

const snap = JSON.parse(fs.readFileSync(SNAP, 'utf-8'));
const stocks = snap.stocks;
const HOLD_DAYS = [5, 10, 20];
const START = 60; // 至少 60 根才够 ma60 / 趋势线 55

function mean(a) { return a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0; }
function pct(a, b) { return b ? ((a - b) / b) * 100 : 0; }

/** 用 t 日截面收益现算市场风格（无前视） */
function buildMarketCtx(t) {
  const changes = stocks.map(s => pct(s.kline[t].close, s.kline[t - 1].close));
  const avg = mean(changes);
  const up = changes.filter(x => x > 0).length;
  const sectorMap = {};
  stocks.forEach((s, i) => {
    (sectorMap[s.sector] = sectorMap[s.sector] || []).push(changes[i]);
  });
  const hotSectors = Object.keys(sectorMap)
    .map(name => ({ name, changePct: mean(sectorMap[name]) }))
    .sort((a, b) => b.changePct - a.changePct);
  const hotAvg = mean(hotSectors.slice(0, 5).map(x => x.changePct));
  let regime, regimeDesc;
  if (avg > 0.8 && hotAvg > 2) { regime = '强势普涨'; regimeDesc = '截面普涨、热点活跃'; }
  else if (avg > 0 && hotAvg > 1.5) { regime = '结构性行情'; regimeDesc = '指数温和向上、热点集中'; }
  else if (avg < -0.8) { regime = '弱势调整'; regimeDesc = '截面普跌'; }
  else { regime = '震荡整理'; regimeDesc = '方向不明'; }
  return {
    regime, regimeDesc,
    avgIndexChange: avg,
    indexStrength: up / changes.length,
    hotSectors,
    hotAvgChange: hotAvg,
    breadth: up / changes.length
  };
}

/** 构造 t 日的历史小冰（严格无前视） */
function stockAt(s, t) {
  const k = s.kline.slice(0, t + 1);
  const bar = k[t];
  return {
    code: s.code, name: s.name, sector: s.sector, setcode: s.setcode,
    quote: {
      price: bar.close,
      changePct: pct(bar.close, k[t - 1].close)
      // 故意不提供 pe/pb/roe/mv → 基本面维度中性
    },
    fundFlow: null,   // 故意不提供主力资金 → 资金维度中性
    kline: k
  };
}

/** Spearman 秩相关 */
function spearman(xs, ys) {
  const rank = arr => {
    const idx = arr.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
    const r = new Array(arr.length);
    idx.forEach((o, i) => { r[o.i] = i + 1; });
    return r;
  };
  const rx = rank(xs), ry = rank(ys);
  const mx = mean(rx), my = mean(ry);
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < rx.length; i++) {
    num += (rx[i] - mx) * (ry[i] - my);
    dx += (rx[i] - mx) ** 2;
    dy += (ry[i] - my) ** 2;
  }
  return (dx && dy) ? num / Math.sqrt(dx * dy) : 0;
}

// ---------------- 主回测 ----------------
const END = Math.min(START + 45, stocks[0].kline.length - 1 - Math.max(...HOLD_DAYS));
const rows = [];      // 每条：{date, code, score, passed, f5, f10, f20}
const byDate = [];

for (let t = START; t <= END; t++) {
  const ctx = buildMarketCtx(t);
  const histStocks = stocks.map(s => stockAt(s, t));
  const byId = {};
  histStocks.forEach(s => { byId[s.code] = s; });

  const analyses = histStocks.map(s => analyzeStock(s, ctx));
  const screened = runScreening(analyses, byId, ctx, DEFAULT_RULES, null);

  const dayRows = [];
  screened.forEach((r, i) => {
    const s = stocks[i];
    const row = {
      date: s.kline[t].date,
      code: s.code,
      name: s.name,
      sector: s.sector,
      score: r.score,
      passed: r.passed,
      trend: r.dimensions.trend.score,
      tech: r.dimensions.tech.score,
      risk: r.riskLevel,
      rejected: r.rejected
    };
    HOLD_DAYS.forEach(h => {
      row['f' + h] = (t + h < s.kline.length)
        ? pct(s.kline[t + h].close, s.kline[t].close)
        : null;
    });
    dayRows.push(row);
    rows.push(row);
  });
  byDate.push({ date: s => s, t, ctx: ctx.regime, rows: dayRows });
}
// 修正 byDate 日期字段
byDate.forEach(d => { d.date = d.rows[0] ? d.rows[0].date : ''; });

/** 汇总一组未来收益 */
function stats(list, key) {
  const v = list.map(r => r[key]).filter(x => x != null && isFinite(x));
  if (!v.length) return null;
  const wins = v.filter(x => x > 0).length;
  return {
    n: v.length,
    avg: +mean(v).toFixed(3),
    median: +v.slice().sort((a, b) => a - b)[Math.floor(v.length / 2)].toFixed(3),
    winRate: +(wins / v.length * 100).toFixed(1),
    max: +Math.max(...v).toFixed(2),
    min: +Math.min(...v).toFixed(2)
  };
}

const TOPN = 5;
const summary = {};
HOLD_DAYS.forEach(h => {
  const key = 'f' + h;

  // 全体基准
  const all = stats(rows, key);
  // 入选组（passed 且评分前 TOPN，逐日）
  const picked = [];
  byDate.forEach(d => {
    const c = d.rows.filter(r => r.passed).sort((a, b) => b.score - a.score).slice(0, TOPN);
    c.forEach(r => picked.push(r));
  });
  const sel = stats(picked, key);

  // IC：逐日算 score 与未来收益的秩相关，再取均值
  const ics = [];
  byDate.forEach(d => {
    const valid = d.rows.filter(r => r[key] != null);
    if (valid.length >= 5) ics.push(spearman(valid.map(r => r.score), valid.map(r => r[key])));
  });

  // 分层单调性：按当日评分分 5 档
  const quintiles = [[], [], [], [], []];
  byDate.forEach(d => {
    const valid = d.rows.filter(r => r[key] != null).sort((a, b) => a.score - b.score);
    valid.forEach((r, i) => {
      const q = Math.min(4, Math.floor(i / valid.length * 5));
      quintiles[q].push(r[key]);
    });
  });

  summary[key] = {
    baseline: all,
    selected: sel,
    excess: sel && all ? +(sel.avg - all.avg).toFixed(3) : null,
    icMean: +mean(ics).toFixed(4),
    icPositiveDays: ics.filter(x => x > 0).length,
    icTotalDays: ics.length,
    quintileAvg: quintiles.map(q => +mean(q).toFixed(3)),
    pickedCount: picked.length
  };
});

// 入选原因频次（验证信号是否可解释）
const reasonFreq = {};
rows.filter(r => r.passed).forEach(r => {
  // 统计通过筛选时的主要特征
  const tags = [];
  if (r.trend >= 60) tags.push('趋势分≥60');
  if (r.tech >= 60) tags.push('技术分≥60');
  if (r.score >= 60) tags.push('综合分≥60');
  tags.forEach(t => { reasonFreq[t] = (reasonFreq[t] || 0) + 1; });
});

// ---------------- 稳健性检验 ----------------
// 持有期重叠会放大表面显著性，故用"逐日随机选股"蒙特卡洛做对照，
// 检验选中组超额收益是否超出随机可解释范围。
function mulberry32(seed) {
  return function () {
    seed |= 0; seed = seed + 0x6D2B79F5 | 0;
    let x = Math.imul(seed ^ seed >>> 15, 1 | seed);
    x = x + Math.imul(x ^ x >>> 7, 61 | x) ^ x;
    return ((x ^ x >>> 14) >>> 0) / 4294967296;
  };
}
const rng = mulberry32(20261123);
function randomPickMean(key, n, trials) {
  const out = [];
  for (let k = 0; k < trials; k++) {
    const vals = [];
    byDate.forEach(d => {
      const pool = d.rows.filter(r => r[key] != null).slice();
      for (let i = 0; i < n && pool.length; i++) {
        const j = Math.floor(rng() * pool.length);
        vals.push(pool.splice(j, 1)[0][key]);
      }
    });
    out.push(mean(vals));
  }
  return out;
}

const robustness = {};
HOLD_DAYS.forEach(h => {
  const key = 'f' + h;
  const sel = summary[key].selected;

  // 蒙特卡洛随机对照（1000 次）
  const rnd = randomPickMean(key, TOPN, 1000);
  const rndSorted = rnd.slice().sort((a, b) => a - b);
  const pValue = rnd.filter(x => x >= sel.avg).length / rnd.length;

  // 不同持仓数
  const byTopN = {};
  [3, 5, 8, 10].forEach(n => {
    const picked = [];
    byDate.forEach(d => {
      d.rows.filter(r => r.passed).sort((a, b) => b.score - a.score).slice(0, n)
        .forEach(r => { if (r[key] != null) picked.push(r[key]); });
    });
    byTopN[n] = { avg: +mean(picked).toFixed(3), winRate: +(picked.filter(x => x > 0).length / picked.length * 100).toFixed(1), n: picked.length };
  });

  // 剔除收益最高/最低的各 1 只小冰后重算（检验是否被个别股主导）
  const perStock = {};
  stocks.forEach(s => {
    const v = rows.filter(r => r.code === s.code && r[key] != null).map(r => r[key]);
    perStock[s.code] = mean(v);
  });
  const sortedCodes = Object.keys(perStock).sort((a, b) => perStock[b] - perStock[a]);
  const trimmedCodes = sortedCodes.slice(1, -1);
  const trimmed = [];
  const trimmedBaseline = [];
  byDate.forEach(d => {
    d.rows.filter(r => r.passed && trimmedCodes.includes(r.code))
      .sort((a, b) => b.score - a.score).slice(0, TOPN)
      .forEach(r => { if (r[key] != null) trimmed.push(r[key]); });
    d.rows.filter(r => trimmedCodes.includes(r.code) && r[key] != null)
      .forEach(r => trimmedBaseline.push(r[key]));
  });

  // 逐日"选股能力"：选中组均值 - 当日全体均值（配对比较，消除市场涨跌与个股极值影响）
  const dailyExcess = [];
  let beatDays = 0;
  byDate.forEach(d => {
    const valid = d.rows.filter(r => r[key] != null);
    const picked = d.rows.filter(r => r.passed).sort((a, b) => b.score - a.score).slice(0, TOPN)
      .filter(r => r[key] != null);
    if (!picked.length || valid.length < 5) return;
    const ex = mean(picked.map(r => r[key])) - mean(valid.map(r => r[key]));
    dailyExcess.push(ex);
    if (ex > 0) beatDays++;
  });

  robustness[key] = {
    monteCarlo: {
      trials: rnd.length,
      randomMean: +mean(rnd).toFixed(3),
      randomP05: +rndSorted[Math.floor(rnd.length * 0.05)].toFixed(3),
      randomP95: +rndSorted[Math.floor(rnd.length * 0.95)].toFixed(3),
      selectedAvg: sel.avg,
      pValue: +pValue.toFixed(4),
      significant: pValue < 0.05
    },
    byTopN,
    trimmedAvg: +mean(trimmed).toFixed(3),
    trimmedBaselineAvg: +mean(trimmedBaseline).toFixed(3),
    trimmedExcess: +(mean(trimmed) - mean(trimmedBaseline)).toFixed(3),
    trimmedN: trimmed.length,
    // 逐日配对超额：最关键的稳健指标
    dailyExcessMean: +mean(dailyExcess).toFixed(3),
    beatDays,
    totalDays: dailyExcess.length,
    beatRate: +(beatDays / dailyExcess.length * 100).toFixed(1),
    bestStock: { code: sortedCodes[0], avg: +perStock[sortedCodes[0]].toFixed(2) },
    worstStock: { code: sortedCodes[sortedCodes.length - 1], avg: +perStock[sortedCodes[sortedCodes.length - 1]].toFixed(2) }
  };
});

const result = {
  meta: {
    generatedAt: new Date().toISOString(),
    dataTradeDate: snap.meta.tradeDate,
    stocks: stocks.length,
    klineBars: stocks[0].kline.length,
    backtestWindow: `${rows[0].date} ~ ${rows[rows.length - 1].date}`,
    decisionDays: byDate.length,
    startBar: START,
    endBar: END,
    topN: TOPN,
    noLookAhead: true,
    note: '历史时点仅使用当日及之前的K线；PE/PB/ROE/主力资金等快照字段未注入历史，资金与基本面维度退化为中性。市场风格由当日截面收益现算。'
  },
  summary,
  robustness,
  reasonFreq,
  // 保存每日入选明细供复核（截断以控制体积）
  sample: byDate.slice(0, 5).map(d => ({
    date: d.date, regime: d.ctx,
    picked: d.rows.filter(r => r.passed).sort((a, b) => b.score - a.score).slice(0, TOPN)
      .map(r => ({ code: r.code, name: r.name, score: r.score, f5: r.f5, f10: r.f10, f20: r.f20 }))
  }))
};

fs.writeFileSync(OUT, JSON.stringify(result, null, 2), 'utf-8');

// ---------- 控制台报告 ----------
console.log('=== 量化选股历史回测结果（无前视偏差）===');
console.log(`数据: ${result.meta.stocks} 只小冰 × ${result.meta.klineBars} 根日K`);
console.log(`窗口: ${result.meta.backtestWindow}，决策日 ${result.meta.decisionDays} 个`);
console.log(`规则: 每日选评分前 ${TOPN} 名（须通过筛选）\n`);
HOLD_DAYS.forEach(h => {
  const s = summary['f' + h];
  console.log(`--- 未来 ${h} 日 ---`);
  console.log(`  全体基准: 平均 ${s.baseline.avg}%  胜率 ${s.baseline.winRate}%  (n=${s.baseline.n})`);
  console.log(`  选中组  : 平均 ${s.selected.avg}%  胜率 ${s.selected.winRate}%  (n=${s.selected.n})`);
  console.log(`  超额收益: ${s.excess > 0 ? '+' : ''}${s.excess} 个百分点`);
  console.log(`  IC均值  : ${s.icMean}  (为正天数 ${s.icPositiveDays}/${s.icTotalDays})`);
  console.log(`  五档收益: ${s.quintileAvg.join(' / ')}%  ${s.quintileAvg[4] > s.quintileAvg[0] ? '✓单调向好' : '✗未单调'}`);
  const rb = robustness['f' + h];
  console.log(`  [稳健性] 随机选股均值 ${rb.monteCarlo.randomMean}% (95%区间 ${rb.monteCarlo.randomP05}~${rb.monteCarlo.randomP95}%)`);
  console.log(`           p=${rb.monteCarlo.pValue} ${rb.monteCarlo.significant ? '✓显著优于随机' : '✗未显著优于随机'}`);
  console.log(`           不同持仓数均值: ${Object.keys(rb.byTopN).map(n => `Top${n}=${rb.byTopN[n].avg}%`).join('  ')}`);
  console.log(`           剔除最好/最差个股后: 选中 ${rb.trimmedAvg}% vs 同池基准 ${rb.trimmedBaselineAvg}%（超额 ${rb.trimmedExcess > 0 ? '+' : ''}${rb.trimmedExcess}）`);
  console.log(`   [选股能力] 逐日配对超额均值 ${rb.dailyExcessMean}%，跑赢基准 ${rb.beatDays}/${rb.totalDays} 天 (${rb.beatRate}%)`);
});
console.log('\n结果已写入:', OUT);
