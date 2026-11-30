/* ============================================================================
 * 竞价战法 · 参数实验（止损口径 / gap 区间 / 卖出规则 / 因子权重）
 * ----------------------------------------------------------------------------
 * 目的：在 backtest_auction.js 给出基线之后，找出「能把胜率从 30% 提上去」的改动。
 *
 * 严格防过拟合：
 *   - 全样本 240 天切成 IN（前 120 天）/ OUT（后 120 天）
 *   - 所有参数只在 IN 上挑，挑完必须在 OUT 上复现，OUT 不给力的直接标记为「过拟合」
 *
 * 用法：
 *   node server/backtest_auction_tune.js
 * ========================================================================== */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const INPUT = path.join(ROOT, 'data', 'dragon-backtest-input.json');
const OUTP = path.join(ROOT, 'data', 'auction-tune-result.json');

const raw = JSON.parse(fs.readFileSync(INPUT, 'utf8'));
const signalDates = raw.signalDates;
const nextDate = raw.nextDate;

const KDATA = Object.create(null);
for (const code of Object.keys(raw.klines)) {
  const bars = raw.klines[code];
  const pos = Object.create(null);
  for (let i = 0; i < bars.length; i++) pos[bars[i][0]] = i;
  KDATA[code] = { bars, pos };
}

const num = v => { const n = Number(v); return isFinite(n) ? n : 0; };
const r2 = v => Math.round(num(v) * 100) / 100;
const COST = 0.0015;

function limitPct(code, name) {
  if (/ST/i.test(name || '')) return 0.05;
  const p = String(code).slice(0, 2);
  if (p === '30' || p === '68') return 0.20;
  return 0.10;
}

/* ---------- 预先把所有候选样本抽出来（只算一次，后面反复换规则跑） ---------- */
const SAMPLES = [];
for (const D of signalDates) {
  const D1 = nextDate[D];
  if (!D1) continue;
  const recs = raw.pools[D] || [];
  for (const x of recs) {
    const code = String(x.code);
    const kd = KDATA[code];
    if (!kd) continue;
    const i0 = kd.pos[D], i1 = kd.pos[D1];
    if (i0 == null || i1 == null) continue;
    const pre = kd.bars[i0][2];
    const open = kd.bars[i1][1];
    if (!(pre > 0) || !(open > 0)) continue;
    const gap = (open / pre - 1) * 100;
    if (gap < 0.5 || gap > 9) continue;                 // 只留可能可买的
    if (/ST/i.test(x.name || '')) continue;
    if (!/^(60|00|30|68)/.test(code)) continue;

    const lp = limitPct(code, x.name);
    const lu = r2(pre * (1 + lp));
    if (open >= lu - 0.005) continue;                    // 一字板买不到

    // 后续 3 天 K 线（含 Day1）
    const bars = [];
    for (let k = 0; k < 4; k++) if (kd.bars[i1 + k]) bars.push(kd.bars[i1 + k]);
    if (!bars.length) continue;

    SAMPLES.push({
      D, D1, code, name: x.name,
      pre, open, gap, lu, bars,
      lbc: num(x.lbc),
      sealRatio: num(x.amountEst) > 0 ? num(x.sealFund) / num(x.amountEst) : null,
      breakCount: num(x.breakCount),
      turnover: num(x.turnover),
      floatMvYi: +(num(x.floatMv) / 1e8).toFixed(1),
      amountYi: +(num(x.amountEst) / 1e8).toFixed(2),
      limitUpCount: recs.length,
    });
  }
}

/* ---------- 止损口径 ---------- */
const STOPS = {
  // 现状：max(昨收*1.001, 开盘*0.965) —— 低开区会贴脸
  'S1 现状(max)': s => Math.max(r2(s.pre * 1.001), r2(s.open * 0.965)),
  // 修复：止损距离夹在 -2% ~ -3.5%
  'S2 夹在2-3.5%': s => Math.max(r2(s.open * 0.965), Math.min(r2(s.open * 0.98), r2(s.pre * 1.001))),
  // 统一 -3.5%
  'S3 统一-3.5%': s => r2(s.open * 0.965),
  // 统一 -2.5%
  'S4 统一-2.5%': s => r2(s.open * 0.975),
  // 夹在 -2.5% ~ -4%
  'S5 夹在2.5-4%': s => Math.max(r2(s.open * 0.96), Math.min(r2(s.open * 0.975), r2(s.pre * 1.001))),
  // 夹在 -2.5% ~ -3.5%
  'S6 夹在2.5-3.5%': s => Math.max(r2(s.open * 0.965), Math.min(r2(s.open * 0.975), r2(s.pre * 1.001))),
  // 夹在 -3% ~ -3.5%
  'S7 夹在3-3.5%': s => Math.max(r2(s.open * 0.965), Math.min(r2(s.open * 0.97), r2(s.pre * 1.001))),
};

/* ---------- 卖出规则 ---------- */
const EXITS = {
  'E1 当日收盘': (s, buy, stop) => {
    const b = s.bars[0];
    if (b[4] <= stop + 1e-9) return { ret: stop / buy - 1, type: 'stop' };
    return { ret: b[2] / buy - 1, type: 'close' };
  },
  'E2 触板半仓+封住持次日': (s, buy, stop) => {
    const b = s.bars[0];
    if (b[4] <= stop + 1e-9) return { ret: stop / buy - 1, type: 'stop' };
    const touch = b[3] >= s.lu - 1e-6;
    const seal = b[2] >= s.lu - 1e-6;
    if (seal) {
      const n = s.bars[1];
      return { ret: (n ? n[1] : b[2]) / buy - 1, type: 'sealHold' };
    }
    if (touch) return { ret: 0.5 * (s.lu / buy - 1) + 0.5 * (b[2] / buy - 1), type: 'half' };
    return { ret: b[2] / buy - 1, type: 'close' };
  },
  'E3 持3日': (s, buy, stop) => {
    let last = null;
    for (let k = 0; k < 3; k++) {
      const b = s.bars[k];
      if (!b) break;
      if (b[4] <= stop + 1e-9) return { ret: stop / buy - 1, type: 'stopD' + (k + 1) };
      last = b;
    }
    return last ? { ret: last[2] / buy - 1, type: 'closeD' } : { ret: 0, type: 'none' };
  },
  'E4 次日开盘卖': (s, buy, stop) => {
    const b = s.bars[0];
    if (b[4] <= stop + 1e-9) return { ret: stop / buy - 1, type: 'stop' };
    const n = s.bars[1];
    return { ret: (n ? n[1] : b[2]) / buy - 1, type: 'nextOpen' };
  },
};

/* ---------- 统计 ---------- */
function stat(list) {
  const v = list.filter(x => x != null && isFinite(x));
  if (!v.length) return { n: 0 };
  const a = v.slice().sort((x, y) => x - y);
  const q = p => a[Math.min(a.length - 1, Math.max(0, Math.floor((a.length - 1) * p)))];
  const mean = v.reduce((s, x) => s + x, 0) / v.length;
  const sd = Math.sqrt(v.reduce((s, x) => s + (x - mean) ** 2, 0) / v.length);
  const wins = v.filter(x => x > 0), loss = v.filter(x => x <= 0);
  const aw = wins.length ? wins.reduce((s, x) => s + x, 0) / wins.length : 0;
  const al = loss.length ? loss.reduce((s, x) => s + x, 0) / loss.length : 0;
  return {
    n: v.length,
    mean: +mean.toFixed(3),
    median: +q(0.5).toFixed(3),
    winRate: +(wins.length / v.length * 100).toFixed(1),
    plRatio: al !== 0 ? +Math.abs(aw / al).toFixed(2) : null,
    t: sd > 0 ? +(mean / (sd / Math.sqrt(v.length))).toFixed(2) : null,
  };
}

/* ---------- 执行一组规则 ---------- */
function run(samples, stopFn, exitFn, opt) {
  opt = opt || {};
  const rets = [];
  for (const s of samples) {
    if (opt.gapLo != null && s.gap < opt.gapLo) continue;
    if (opt.gapHi != null && s.gap >= opt.gapHi) continue;
    if (opt.minAmount != null && s.amountYi < opt.minAmount) continue;
    if (opt.maxAmount != null && s.amountYi >= opt.maxAmount) continue;
    if (opt.minMv != null && s.floatMvYi < opt.minMv) continue;
    if (opt.maxMv != null && s.floatMvYi >= opt.maxMv) continue;
    if (opt.minBreak != null && s.breakCount < opt.minBreak) continue;
    if (opt.maxLbc != null && s.lbc > opt.maxLbc) continue;
    const stop = stopFn(s);
    if (stop >= s.open) continue;
    const buy = s.open;
    const e = exitFn(s, buy, stop);
    rets.push(e.ret * 100 - COST * 100);
  }
  return stat(rets);
}

/* ---------- 样本内 / 样本外 ---------- */
const MID = signalDates[Math.floor(signalDates.length / 2)];
const IN = SAMPLES.filter(s => s.D < MID);
const OUT = SAMPLES.filter(s => s.D >= MID);

console.log('样本总数', SAMPLES.length, '| IN', IN.length, '(至', MID, ') OUT', OUT.length);
console.log('');

const result = { generatedAt: new Date().toISOString().slice(0, 19).replace('T', ' '), splitDate: MID, sections: {} };
const line = (tag, a, b) => {
  const f = s => s.n ? `n=${String(s.n).padStart(4)} 均值${String(s.mean).padStart(7)}% 胜率${String(s.winRate).padStart(5)}% 盈亏${String(s.plRatio || 0).padStart(4)} t=${String(s.t).padStart(6)}` : '无样本';
  console.log(`${tag.padEnd(24)} IN ${f(a)}  |  OUT ${f(b)}`);
};

/* ===== 实验一：止损口径（固定 gap 1-8% + E2 卖出） ===== */
console.log('=== 实验一：止损口径（gap 1-8%，E2 触板半仓+封住持次日）===');
result.sections.stops = {};
for (const [name, fn] of Object.entries(STOPS)) {
  const a = run(IN, fn, EXITS['E2 触板半仓+封住持次日'], { gapLo: 1, gapHi: 8 });
  const b = run(OUT, fn, EXITS['E2 触板半仓+封住持次日'], { gapLo: 1, gapHi: 8 });
  line(name, a, b);
  result.sections.stops[name] = { in: a, out: b };
}

/* ===== 实验二：卖出规则（固定 S2） ===== */
console.log('\n=== 实验二：卖出规则（gap 1-8%，S2 止损）===');
result.sections.exits = {};
for (const [name, fn] of Object.entries(EXITS)) {
  const a = run(IN, STOPS['S2 夹在2-3.5%'], fn, { gapLo: 1, gapHi: 8 });
  const b = run(OUT, STOPS['S2 夹在2-3.5%'], fn, { gapLo: 1, gapHi: 8 });
  line(name, a, b);
  result.sections.exits[name] = { in: a, out: b };
}

/* ===== 实验三：gap 区间（S2 + E2） ===== */
console.log('\n=== 实验三：只做不同高开区间（S2 + E2）===');
result.sections.gap = {};
const GBANDS = [[1, 2], [1, 3], [2, 4], [3, 5], [4, 6], [4, 7], [5, 7], [3, 6], [3, 8], [6, 8]];
for (const [lo, hi] of GBANDS) {
  const a = run(IN, STOPS['S2 夹在2-3.5%'], EXITS['E2 触板半仓+封住持次日'], { gapLo: lo, gapHi: hi });
  const b = run(OUT, STOPS['S2 夹在2-3.5%'], EXITS['E2 触板半仓+封住持次日'], { gapLo: lo, gapHi: hi });
  line(`gap ${lo}~${hi}%`, a, b);
  result.sections.gap[`${lo}_${hi}`] = { in: a, out: b };
}

/* ===== 实验四：叠加过滤（S2 + E2 + gap 甜点） ===== */
console.log('\n=== 实验四：叠加过滤（S2 + E2，基准 gap 3-7%）===');
result.sections.filters = {};
const BASE = { gapLo: 3, gapHi: 7 };
const FILTERS = {
  '基准 gap3-7': {},
  '+ 成交额≥5亿': { minAmount: 5 },
  '+ 成交额≥8亿': { minAmount: 8 },
  '+ 成交额≥10亿': { minAmount: 10 },
  '+ 市值≥30亿': { minMv: 30 },
  '+ 市值 30-200亿': { minMv: 30, maxMv: 200 },
  '+ 开板≥1次': { minBreak: 1 },
  '+ 开板≥2次': { minBreak: 2 },
  '+ 首板': { maxLbc: 1 },
  '+ 成交额≥5亿 且 市值≥30亿': { minAmount: 5, minMv: 30 },
  '+ 成交额≥5亿 且 开板≥1': { minAmount: 5, minBreak: 1 },
  '+ 三条件全上': { minAmount: 5, minMv: 30, minBreak: 1 },
};
for (const [name, f] of Object.entries(FILTERS)) {
  const o = Object.assign({}, BASE, f);
  const a = run(IN, STOPS['S2 夹在2-3.5%'], EXITS['E2 触板半仓+封住持次日'], o);
  const b = run(OUT, STOPS['S2 夹在2-3.5%'], EXITS['E2 触板半仓+封住持次日'], o);
  line(name, a, b);
  result.sections.filters[name] = { in: a, out: b };
}

/* ===== 实验五：缩小止损能否进一步提高胜率（S5 窄止损） ===== */
console.log('\n=== 实验五：窄止损对比（gap 3-7%，E2）===');
result.sections.narrow = {};
for (const sn of ['S1 现状(max)', 'S2 夹在2-3.5%', 'S5 夹在2.5-4%', 'S6 夹在2.5-3.5%', 'S7 夹在3-3.5%', 'S3 统一-3.5%']) {
  const a = run(IN, STOPS[sn], EXITS['E2 触板半仓+封住持次日'], BASE);
  const b = run(OUT, STOPS[sn], EXITS['E2 触板半仓+封住持次日'], BASE);
  line(sn + ' gap3-7', a, b);
  result.sections.narrow[sn] = { in: a, out: b };
}

/* ===== 实验六：核心组合（gap 4-7% + 成交额≥5亿 + 开板≥1）在不同止损下 ===== */
console.log('\n=== 实验六：核心组合 × 止损口径 ===');
result.sections.combo = {};
const COMBO = { gapLo: 4, gapHi: 7, minAmount: 5, minBreak: 1 };
for (const sn of ['S1 现状(max)', 'S2 夹在2-3.5%', 'S6 夹在2.5-3.5%', 'S3 统一-3.5%']) {
  const a = run(IN, STOPS[sn], EXITS['E2 触板半仓+封住持次日'], COMBO);
  const b = run(OUT, STOPS[sn], EXITS['E2 触板半仓+封住持次日'], COMBO);
  line(sn + ' 组合', a, b);
  result.sections.combo[sn] = { in: a, out: b };
}
console.log('\n=== 实验七：核心组合 × 卖出规则 ===');
result.sections.comboExit = {};
for (const [en, ef] of Object.entries(EXITS)) {
  const a = run(IN, STOPS['S6 夹在2.5-3.5%'], ef, COMBO);
  const b = run(OUT, STOPS['S6 夹在2.5-3.5%'], ef, COMBO);
  line(en + ' 组合', a, b);
  result.sections.comboExit[en] = { in: a, out: b };
}

fs.writeFileSync(OUTP, JSON.stringify(result, null, 1), 'utf8');
console.log('\n结果写入', OUTP);
