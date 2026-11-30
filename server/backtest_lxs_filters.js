/* ============================================================================
 * 龙行刺教材量化漏斗 · 敏感度检验
 * ----------------------------------------------------------------------------
 * 目的：龙行刺《1期第5课》《1期第7课》给出一套可量化的选股硬筛：
 *        价格 ≤15 元 / 自由流通市值 ≤35 亿 / 昨日成交额 ≤3 亿 / 一进二=放量加速板
 *        前三板量能 <5 亿 / 只认换手板 / 5进6 是压制位。
 *   这些规则在【教材维度】是权威，但本项目的铁律是「教材定边界 + 回测定最优」，
 *   所以每一条硬筛都必须先在本机 T+1 回测口径下验证：
 *        - 若与回测同向 → 作为加分/提示，可执行；
 *        - 若与回测反向   → 只做「教材建议但本机数据不支持」的标签，不做一票否决。
 *
 * 与 backtest_auction_t1.js 的关系：
 *   本脚本是它的**派生**（同一份输入、同一套结算、同一个引擎调用），
 *   只为额外记录 price（买入前收盘价）并做分组敏感度，不改动权威基线结果文件。
 *
 * 用法：node server/backtest_lxs_filters.js
 * ========================================================================== */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const INPUT = path.join(ROOT, 'data', 'dragon-backtest-input.json');
const OUT = path.join(ROOT, 'data', 'auction-lxs-filter-result.json');
const COST = 0.0015;

/* ---------- 加载线上引擎（与基线脚本一致：textbook → board → auction） ---------- */
function loadEngines(files) {
  const sb = {
    console, Math, JSON, Number, String, Array, Object, Date, Boolean, RegExp,
    isFinite, isNaN, parseFloat, parseInt,
  };
  sb.window = sb; sb.self = sb;
  vm.createContext(sb);
  files.forEach(f => {
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', f), 'utf8'), sb, { filename: f });
  });
  return sb;
}
const SB = loadEngines(['textbook.js', 'textbook_lxs.js', 'board.js', 'auction.js', 'cycle.js']);
const AUCTION = SB.AUCTION;
const LIVE = require(path.join(ROOT, 'js', 'live.js'));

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

/* ---------- 交易模拟（与 backtest_auction_t1.js 完全一致的 T+1 结算） ---------- */
function simulateTrade(it, kd, i1, buy, stop, lu) {
  const d1 = kd.bars[i1];
  const open = d1[1], close = d1[2], high = d1[3], low = d1[4];
  const hitStop = low <= stop + 1e-9;
  const touchLu = high >= lu - 1e-6;
  const sealLu = close >= lu - 1e-6;

  let retPlan, exitType;
  if (hitStop) { retPlan = stop / buy - 1; exitType = 'stop'; }
  else if (sealLu) {
    const d2 = kd.bars[i1 + 1];
    if (d2) { retPlan = d2[1] / buy - 1; exitType = 'seal→nextOpen'; }
    else { retPlan = close / buy - 1; exitType = 'seal→close'; }
  } else if (touchLu) {
    retPlan = 0.5 * (lu / buy - 1) + 0.5 * (close / buy - 1);
    exitType = 'touch→half';
  } else { retPlan = close / buy - 1; exitType = 'close'; }

  const d2t1 = kd.bars[i1 + 1];
  const t1 = LIVE.settleTrade(
    { buy: buy, stop: stop, lu: lu },
    { open: open, high: high, low: low, close: close },
    d2t1 && d2t1[1] > 0 ? { open: d2t1[1], close: d2t1[2] } : null
  );
  if (t1.ret != null) { retPlan = t1.ret / 100 + LIVE.COST; exitType = t1.exitType; }
  else { exitType = 't1_noNextBar'; }

  const net = v => +(v * 100 - COST * 100).toFixed(3);
  return {
    retPlan: net(retPlan),
    exitType,
    hitStop, touchLu, sealLu,
  };
}

function stats(rows, field) {
  const vals = rows.map(r => r[field]).filter(v => v != null && isFinite(v));
  if (!vals.length) return { n: 0 };
  const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
  const wins = vals.filter(v => v > 0);
  const losses = vals.filter(v => v <= 0);
  const avgWin = wins.length ? wins.reduce((s, v) => s + v, 0) / wins.length : 0;
  const avgLoss = losses.length ? losses.reduce((s, v) => s + v, 0) / losses.length : 0;
  const sd = Math.sqrt(vals.reduce((s, v) => s + (v - mean) ** 2, 0) / vals.length);
  return {
    n: vals.length,
    mean: +mean.toFixed(3),
    winRate: +(wins.length / vals.length * 100).toFixed(1),
    avgWin: +avgWin.toFixed(2),
    avgLoss: +avgLoss.toFixed(2),
    t: sd > 0 ? +(mean / (sd / Math.sqrt(vals.length))).toFixed(2) : null,
    stopRate: +(rows.filter(r => r.hitStop).length / rows.length * 100).toFixed(1),
    sealLuRate: +(rows.filter(r => r.sealLu).length / rows.length * 100).toFixed(1),
  };
}

/* ---------- 主循环：与基线同样构造竞价快照 ---------- */
const ALL = [];
const skipCounter = {};

for (const D of signalDates) {
  const D1 = nextDate[D];
  if (!D1) continue;
  const recs = raw.pools[D] || [];
  if (!recs.length) continue;

  for (const x of recs) {
    const code = String(x.code);
    const kd = KDATA[code];
    if (!kd) { skipCounter.noKline = (skipCounter.noKline || 0) + 1; continue; }
    const i0 = kd.pos[D], i1 = kd.pos[D1];
    if (i0 == null || i1 == null) { skipCounter.noBar = (skipCounter.noBar || 0) + 1; continue; }

    const s0 = kd.bars[i0], n1 = kd.bars[i1];
    const preClose = s0[2];
    if (!(preClose > 0)) { skipCounter.badPrice = (skipCounter.badPrice || 0) + 1; continue; }

    const lp = limitPct(code, x.name);
    const lu = r2(preClose * (1 + lp));
    const open = n1[1];
    if (!(open > 0)) { skipCounter.badOpen = (skipCounter.badOpen || 0) + 1; continue; }
    const gap = (open / preClose - 1) * 100;

    const it = {
      code, name: x.name,
      aucPrice: open, preClose, gap,
      limitUp: lu,
      amRatio: null, aucTurn: null, bidRatio: null,
      floatMv: num(x.floatMv),
      ystatus: 'limit_up',
      lbc: num(x.lbc),
      sealFund: num(x.sealFund),
      amount: num(x.amountEst) || num(x.amount),
      breakCount: num(x.breakCount),
      firstTime: x.firstTime,
      sector: null, sectorCount: 0,
    };

    const sc = AUCTION.scoreItem(it, { mode: 'replay' });
    if (!sc.buyable) {
      const why = sc.gap >= 8 ? 'gapTooHigh' : (sc.gap < 1 ? 'gapTooLow' : 'unbuyable');
      skipCounter[why] = (skipCounter[why] || 0) + 1;
      continue;
    }

    const stop = (preClose * 1.001 < open * 0.995)
      ? Math.max(r2(preClose * 1.001), r2(open * 0.965))
      : r2(open * 0.965);
    if (stop >= open) { skipCounter.stopAboveBuy = (skipCounter.stopAboveBuy || 0) + 1; continue; }

    const sim = simulateTrade(it, kd, i1, open, stop, lu);

    ALL.push({
      D, D1, code, name: x.name,
      main: isMainBoard(code), st: isST(x.name),
      score: sc.score, grade: sc.grade,
      gap: +gap.toFixed(2),
      lbc: num(x.lbc),
      price: +preClose.toFixed(2),                 // ← 教材漏斗第 3 步要用
      floatMvYi: +(num(x.floatMv) / 1e8).toFixed(1),
      amountYi: +(it.amount / 1e8).toFixed(2),
      turnover: num(x.turnover),
      breakCount: num(x.breakCount),
      ...sim,
    });
  }
}

/* ---------- 分组敏感度 ---------- */
const base = ALL.filter(r => r.main && !r.st);
// 实盘只买 S 级（A 级次选）→ 决策相关分组在 S/A 宇宙内做
const top = base.filter(r => r.grade === 'S' || r.grade === 'A');
const S = base.filter(r => r.grade === 'S');
const MID = '20260528';   // 与权威基线一致的样本内外分界
const isOut = r => r.D >= MID;

const groups = {
  '基线·全部可买(主板非ST)': base,
  'S级全档': S,
  'S级+价格≤15': S.filter(r => r.price <= 15),
  'S级+价格≤20': S.filter(r => r.price <= 20),
  'S级+流通≤35亿': S.filter(r => r.floatMvYi <= 35),
  'S级+流通≤50亿': S.filter(r => r.floatMvYi <= 50),
  'S级+成交额≥5亿': S.filter(r => r.amountYi >= 5),
  'S级+成交额≥10亿': S.filter(r => r.amountYi >= 10),
  'S级+连板≥2': S.filter(r => r.lbc >= 2),
  'S级+连板≥3': S.filter(r => r.lbc >= 3),
  'S级+价格≤15+连板≥2': S.filter(r => r.price <= 15 && r.lbc >= 2),
  'S级+价格≤15+连板≥3': S.filter(r => r.price <= 15 && r.lbc >= 3),
  'S级+价格≤20+连板≥2': S.filter(r => r.price <= 20 && r.lbc >= 2),
  'A+S合计': top,
  'A+S+价格≤15': top.filter(r => r.price <= 15),
  'A+S+价格≤15+连板≥2': top.filter(r => r.price <= 15 && r.lbc >= 2),
  'A+S+成交额≥5亿': top.filter(r => r.amountYi >= 5),
  'A+S+流通≤50亿': top.filter(r => r.floatMvYi <= 50),
  'A+S+连板≥2': top.filter(r => r.lbc >= 2),
  '教材完整漏斗(价≤15 且 流通≤35 且 额≤3)': base.filter(r => r.price <= 15 && r.floatMvYi <= 35 && r.amountYi <= 3),
  '龙头优先·5板以上(全部可买)': base.filter(r => r.lbc >= 5),
};

const result = {
  generatedAt: new Date().toISOString().slice(0, 19).replace('T', ' '),
  window: { from: signalDates[0], to: signalDates[signalDates.length - 1], days: signalDates.length },
  universe: { allBuyable: ALL.length, mainNonST: base.length, skip: skipCounter },
  engineNote: '本脚本沙箱加载 textbook.js + board.js + auction.js（= 线上现行引擎，'
    + '可执行区间 gap 3%~5%、昨日成交额≥3亿）；与 data/auction-backtest-t1-result.json'
    + '（旧引擎 gap 1%~8% 口径）不可直接比较。',
  groups: {},
  split: { midDate: MID },
};

console.log('\n━━━ 龙行刺教材量化漏斗 · 本机 T+1 回测敏感度（现行引擎口径）━━━');
console.log('窗口 ' + result.window.from + ' ~ ' + result.window.to + '｜可买样本(主板非ST) ' + base.length + ' 笔\n');
console.log('组名'.padEnd(38) + 'n'.padStart(6) + '胜率%'.padStart(9) + '均值%'.padStart(10) + 't'.padStart(8) + '止损%'.padStart(8));
for (const [k, rows] of Object.entries(groups)) {
  const s = stats(rows, 'retPlan');
  result.groups[k] = s;
  console.log(k.padEnd(32) + String(s.n).padStart(8) + String(s.winRate).padStart(10)
    + String(s.mean).padStart(11) + String(s.t == null ? '-' : s.t).padStart(8)
    + String(s.stopRate == null ? '-' : s.stopRate).padStart(8));
}

/* ---------- 样本内外分段（只对关键组） ---------- */
const KEY = ['S级全档', 'S级+价格≤15', 'S级+连板≥2', 'S级+价格≤15+连板≥2',
  'S级+成交额≥5亿', 'A+S合计', 'A+S+价格≤15', 'A+S+连板≥2'];
console.log('\n━━━ 样本内外分段（分界 ' + MID + '）━━━');
console.log('组名'.padEnd(38) + '样本内n/胜率'.padStart(18) + '样本外n/胜率'.padStart(18));
for (const k of KEY) {
  const rows = groups[k];
  const inn = stats(rows.filter(r => !isOut(r)), 'retPlan');
  const out = stats(rows.filter(isOut), 'retPlan');
  result.split[k] = { inSample: inn, outSample: out };
  console.log(k.padEnd(32) + String(inn.n + '/' + inn.winRate).padStart(20)
    + String(out.n + '/' + out.winRate).padStart(20));
}

/* ---------- S/A 宇宙内的 gap 与连板分布 ---------- */
console.log('\n━━━ S+A 宇宙内 gap / 连板分布━━━');
const gapKeys = ['g3_4', 'g4_5', 'g5_6', 'g6_8'];
const gapOf = g => (g < 4 ? 'g3_4' : g < 5 ? 'g4_5' : g < 6 ? 'g5_6' : 'g6_8');
result.gapInTop = {};
for (const k of gapKeys) {
  const rows = top.filter(r => gapOf(r.gap) === k);
  const s = stats(rows, 'retPlan');
  result.gapInTop[k] = s;
  console.log('  gap ' + k.padEnd(6) + 'n=' + String(s.n).padStart(4)
    + ' 胜率=' + String(s.winRate).padStart(6) + '% 均值=' + String(s.mean).padStart(7) + '% t=' + s.t);
}
console.log('');
result.lbcInTop = {};
for (const lo of [0, 1, 2, 3, 4, 5]) {
  const rows = top.filter(r => r.lbc >= lo);
  const s = stats(rows, 'retPlan');
  result.lbcInTop['lbc>=' + lo] = s;
  console.log('  连板>=' + lo + '  n=' + String(s.n).padStart(4)
    + ' 胜率=' + String(s.winRate).padStart(6) + '% 均值=' + String(s.mean).padStart(7) + '% t=' + s.t);
}

fs.writeFileSync(OUT, JSON.stringify(result, null, 2), 'utf8');
console.log('\n结果已写入 ' + OUT);
