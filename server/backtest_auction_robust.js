/* ============================================================================
 * 竞价战法 · 稳健性检验
 * ----------------------------------------------------------------------------
 * 核心组合（来自 backtest_auction_tune.js）：
 *   gap 4~7% + 昨日成交额≥5亿 + 昨日开板≥1次 + 买开盘价 + 止损 -3.5%
 *   卖出：触板未封卖一半，封住持到次日开盘
 *
 * 本脚本要回答四个问题：
 *   1) 这个组合是真的，还是某一段行情撞运气？→ 按季度分段
 *   2) 每个过滤条件各自贡献多少？→ 增量分解
 *   3) 阈值是不是挑出来的最优值？→ 阈值单调性扫描
 *   4) 换一种卖出/止损还成立吗？→ 敏感性
 * ========================================================================== */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const INPUT = path.join(ROOT, 'data', 'dragon-backtest-input.json');
const OUTP = path.join(ROOT, 'data', 'auction-robust-result.json');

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

/* ---------- 样本抽取 ---------- */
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
    const pre = kd.bars[i0][2], open = kd.bars[i1][1];
    if (!(pre > 0) || !(open > 0)) continue;
    const gap = (open / pre - 1) * 100;
    if (gap < 1 || gap > 8) continue;
    if (/ST/i.test(x.name || '')) continue;
    if (!/^(60|00)/.test(code)) continue;             // 只做主板（用户实际做的）
    const lp = limitPct(code, x.name);
    const lu = r2(pre * (1 + lp));
    if (open >= lu - 0.005) continue;

    const bars = [];
    for (let k = 0; k < 4; k++) if (kd.bars[i1 + k]) bars.push(kd.bars[i1 + k]);
    if (!bars.length) continue;

    SAMPLES.push({
      D, D1, code, name: x.name, pre, open, gap, lu, bars,
      lbc: num(x.lbc),
      breakCount: num(x.breakCount),
      turnover: num(x.turnover),
      floatMvYi: +(num(x.floatMv) / 1e8).toFixed(1),
      amountYi: +(num(x.amountEst) / 1e8).toFixed(2),
      limitUpCount: recs.length,
    });
  }
}

/* ---------- 执行 ---------- */
function tradeRet(s, opt) {
  opt = opt || {};
  const stop = r2(s.open * (opt.stopPct != null ? opt.stopPct : 0.965));
  if (stop >= s.open) return null;
  const buy = s.open;
  const b = s.bars[0];
  if (b[4] <= stop + 1e-9) return stop / buy - 1;
  const touch = b[3] >= s.lu - 1e-6;
  const seal = b[2] >= s.lu - 1e-6;
  if (opt.exit === 'close') return b[2] / buy - 1;
  if (seal) { const n = s.bars[1]; return (n ? n[1] : b[2]) / buy - 1; }
  if (touch) return 0.5 * (s.lu / buy - 1) + 0.5 * (b[2] / buy - 1);
  return b[2] / buy - 1;
}

function stat(rets) {
  const v = rets.filter(x => x != null && isFinite(x));
  if (!v.length) return { n: 0 };
  const a = v.slice().sort((x, y) => x - y);
  const q = p => a[Math.min(a.length - 1, Math.max(0, Math.floor((a.length - 1) * p)))];
  const mean = v.reduce((s, x) => s + x, 0) / v.length;
  const sd = Math.sqrt(v.reduce((s, x) => s + (x - mean) ** 2, 0) / v.length);
  const wins = v.filter(x => x > 0), loss = v.filter(x => x <= 0);
  const aw = wins.length ? wins.reduce((s, x) => s + x, 0) / wins.length : 0;
  const al = loss.length ? loss.reduce((s, x) => s + x, 0) / loss.length : 0;
  return {
    n: v.length, mean: +mean.toFixed(3), median: +q(0.5).toFixed(3),
    winRate: +(wins.length / v.length * 100).toFixed(1),
    plRatio: al !== 0 ? +Math.abs(aw / al).toFixed(2) : null,
    t: sd > 0 ? +(mean / (sd / Math.sqrt(v.length))).toFixed(2) : null,
    profitFactor: al !== 0 && loss.length
      ? +(wins.reduce((s, x) => s + x, 0) / Math.abs(loss.reduce((s, x) => s + x, 0))).toFixed(2) : null,
  };
}

function select(pred) {
  const out = [];
  for (const s of SAMPLES) if (pred(s)) {
    const r = tradeRet(s);
    if (r != null) out.push(r * 100 - COST * 100);
  }
  return out;
}

const result = { generatedAt: new Date().toISOString().slice(0, 19).replace('T', ' '), sections: {} };
const show = (tag, st) => {
  if (!st.n) { console.log(`${tag.padEnd(30)} 无样本`); return; }
  console.log(`${tag.padEnd(30)} n=${String(st.n).padStart(4)} 均值${String(st.mean).padStart(8)}% 中位${String(st.median).padStart(7)}% 胜率${String(st.winRate).padStart(5)}% 盈亏${String(st.plRatio).padStart(4)} PF=${String(st.profitFactor).padStart(5)} t=${String(st.t).padStart(6)}`);
};

const CORE = s => s.gap >= 4 && s.gap < 7 && s.amountYi >= 5 && s.breakCount >= 1;

console.log('样本（主板 gap1-8%）', SAMPLES.length);
console.log('\n=== 0. 核心组合基线 ===');
show('核心组合', stat(select(CORE)));

/* ===== 1. 季度分段 ===== */
console.log('\n=== 1. 按季度分段（检验是否某段行情特有）===');
const quarters = {};
for (const s of SAMPLES) {
  const y = s.D.slice(0, 4), m = +s.D.slice(4, 6);
  const qn = `${y}Q${Math.ceil(m / 3)}`;
  (quarters[qn] = quarters[qn] || []).push(s);
}
result.sections.byQuarter = {};
for (const qn of Object.keys(quarters).sort()) {
  const list = quarters[qn];
  const core = list.filter(CORE);
  const all = list;
  const st = stat(core.map(s => { const r = tradeRet(s); return r == null ? null : r * 100 - COST * 100; }));
  const stAll = stat(all.map(s => { const r = tradeRet(s); return r == null ? null : r * 100 - COST * 100; }));
  show(`${qn} 组合`, st);
  console.log(`${''.padEnd(30)}   ↑ 同期全池(无过滤) 胜率${stAll.winRate}% 均值${stAll.mean}%`);
  result.sections.byQuarter[qn] = { core: st, poolAll: stAll };
}

/* ===== 2. 增量分解 ===== */
console.log('\n=== 2. 增量分解：每加一个条件，期望/胜率怎么变 ===');
const STEPS = [
  ['① 全池 gap1-8%', s => true],
  ['② + gap4-7%', s => s.gap >= 4 && s.gap < 7],
  ['③ + 成交额≥5亿', s => s.gap >= 4 && s.gap < 7 && s.amountYi >= 5],
  ['④ + 开板≥1（核心）', CORE],
  ['⑤ + 市值≥30亿', s => CORE(s) && s.floatMvYi >= 30],
];
result.sections.ladder = {};
STEPS.forEach(([nm, fn]) => {
  const st = stat(select(fn));
  show(nm, st);
  result.sections.ladder[nm] = st;
});

/* ===== 3. 阈值单调性 ===== */
console.log('\n=== 3. 成交额阈值单调性（gap4-7% + 开板≥1）===');
result.sections.amountThreshold = {};
[0, 2, 3, 5, 8, 10, 15, 20].forEach(v => {
  const st = stat(select(s => s.gap >= 4 && s.gap < 7 && s.breakCount >= 1 && s.amountYi >= v));
  show(`成交额≥${v}亿`, st);
  result.sections.amountThreshold[v] = st;
});

console.log('\n=== 4. 开板次数单调性（gap4-7% + 成交额≥5亿）===');
result.sections.breakThreshold = {};
[0, 1, 2, 3, 4, 6].forEach(v => {
  const st = stat(select(s => s.gap >= 4 && s.gap < 7 && s.amountYi >= 5 && s.breakCount >= v));
  show(`开板≥${v}次`, st);
  result.sections.breakThreshold[v] = st;
});

console.log('\n=== 5. gap 上界单调性（成交额≥5亿 + 开板≥1）===');
result.sections.gapUpper = {};
[[3, 4], [3, 5], [3, 6], [3, 7], [3, 8], [4, 5], [4, 6], [4, 7], [4, 8], [5, 8]].forEach(([lo, hi]) => {
  const st = stat(select(s => s.gap >= lo && s.gap < hi && s.amountYi >= 5 && s.breakCount >= 1));
  show(`gap ${lo}-${hi}%`, st);
  result.sections.gapUpper[`${lo}_${hi}`] = st;
});

/* ===== 6. 敏感性：换止损 / 换卖出 ===== */
console.log('\n=== 6. 敏感性（核心组合）===');
result.sections.sensitivity = {};
[0.955, 0.96, 0.965, 0.97, 0.975].forEach(p => {
  const stopPct = p;
  const rets = [];
  for (const s of SAMPLES) {
    if (!CORE(s)) continue;
    const r = tradeRet(s, { stopPct });
    if (r != null) rets.push(r * 100 - COST * 100);
  }
  const st = stat(rets);
  show(`止损 -${((1 - p) * 100).toFixed(1)}%`, st);
  result.sections.sensitivity['stop' + p] = st;
});
['core', 'close'].forEach(ex => {
  const rets = [];
  for (const s of SAMPLES) {
    if (!CORE(s)) continue;
    const r = tradeRet(s, { exit: ex === 'close' ? 'close' : undefined });
    if (r != null) rets.push(r * 100 - COST * 100);
  }
  const st = stat(rets);
  show(ex === 'close' ? '卖出=当日收盘' : '卖出=触板半仓(主)', st);
  result.sections.sensitivity['exit_' + ex] = st;
});

/* ===== 7. 每日可买数量分布 ===== */
console.log('\n=== 7. 每天通过核心过滤的票数分布 ===');
const perDay = {};
for (const s of SAMPLES) if (CORE(s)) perDay[s.D] = (perDay[s.D] || 0) + 1;
const counts = Object.values(perDay);
const dist = {};
[0, 1, 2, 3, 4, 5, 6].forEach(k => { dist[k] = counts.filter(c => c === k).length; });
console.log('每天只数分布', dist, '| 有票天数', counts.length, '/', signalDates.length);
console.log('平均每天', (counts.reduce((s, c) => s + c, 0) / signalDates.length).toFixed(2), '只');
result.sections.perDay = { dist, daysWithPick: counts.length, totalDays: signalDates.length };

fs.writeFileSync(OUTP, JSON.stringify(result, null, 1), 'utf8');
console.log('\n结果写入', OUTP);
