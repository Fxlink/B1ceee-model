/* ============================================================================
 * C1 二放三缩 / C2 二板晋级率 回测
 * ----------------------------------------------------------------------------
 * C1 二放三缩：连板序列中 板2量>板1量 且 板3量<板2量（日 K 成交量代理）。
 * C2 二板晋级率：D 日 lbc==2 的票次日进入 D1 涨停池的比例；>40% 记盛极点。
 * 队列：主板非 ST 且 buyable，1211 笔；open=D2 开盘卖主口径，close=D2 收盘对照；成本 0.15%。
 * 门槛：两组各自 n≥100 且 |t|≥1.6 才 verified/refuted，其余 partial。
 * 用法：node server/eval_c1c2.js
 * 输出：data/kb-c1c2-validation.json
 * ========================================================================== */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const INPUT = path.join(ROOT, 'data', 'xiaobing-learning-input.json');
const OUT = path.join(ROOT, 'data', 'kb-c1c2-validation.json');
const COST = 0.0015;

function loadAuction() {
  const sb = { console, Math, JSON, Number, String, Array, Object, Date, isFinite, isNaN, parseFloat, parseInt };
  sb.window = sb; sb.self = sb; vm.createContext(sb);
  ['textbook.js', 'textbook_lxs.js', 'board.js', 'auction.js', 'cycle.js'].forEach(f => {
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', f), 'utf8'), sb, { filename: f });
  });
  return sb.AUCTION;
}
const AUCTION = loadAuction();

const raw = JSON.parse(fs.readFileSync(INPUT, 'utf8'));
const signalDates = raw.signalDates, nextDate = raw.nextDate, klines = raw.klines;
const KDATA = Object.create(null);
for (const code of Object.keys(klines)) {
  const bars = klines[code], pos = Object.create(null);
  for (let i = 0; i < bars.length; i++) pos[bars[i][0]] = i;
  KDATA[code] = { bars, pos };
}

const num = v => { const n = Number(v); return isFinite(n) ? n : 0; };
const r2 = v => Math.round(num(v) * 100) / 100;
function limitPct(code, name) {
  if (/ST/i.test(name || '')) return 0.05;
  const p = String(code).slice(0, 2);
  if (p === '30' || p === '68') return 0.20;
  return 0.10;
}
const isMainBoard = c => { const p = String(c).slice(0, 2); return p === '60' || p === '00'; };
const isST = n => /ST/i.test(n || '');

function stat(rows, field) {
  const vals = rows.map(r => r[field]).filter(v => v != null && isFinite(v));
  if (!vals.length) return { n: 0, mean: null, winRate: null, t: null };
  const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
  const win = vals.filter(v => v > 0).length / vals.length * 100;
  const sd = Math.sqrt(vals.reduce((s, v) => s + (v - mean) ** 2, 0) / vals.length);
  const t = sd > 0 ? mean / (sd / Math.sqrt(vals.length)) : null;
  return { n: vals.length, mean: +mean.toFixed(3), winRate: +win.toFixed(1), t: t == null ? null : +t.toFixed(2) };
}
function sdOf(vals) { const m = vals.reduce((s, v) => s + v, 0) / vals.length; return Math.sqrt(vals.reduce((s, v) => s + (v - m) ** 2, 0) / vals.length); }
function compare(rs1, rs2, field) {
  const a = rs1.map(r => r[field]).filter(v => v != null && isFinite(v));
  const b = rs2.map(r => r[field]).filter(v => v != null && isFinite(v));
  if (!a.length || !b.length) return { n1: a.length, n2: b.length, meanDelta: null, t: null };
  const m1 = a.reduce((s, v) => s + v, 0) / a.length, m2 = b.reduce((s, v) => s + v, 0) / b.length;
  const s1 = sdOf(a), s2 = sdOf(b);
  const t = (m1 - m2) / Math.sqrt(s1 * s1 / a.length + s2 * s2 / b.length);
  return { n1: a.length, n2: b.length, meanDelta: +(m1 - m2).toFixed(3), t: +t.toFixed(2) };
}
function verdict(c) {
  if (!c.n1 || !c.n2 || c.meanDelta == null) return 'noData';
  if (c.n1 >= 100 && c.n2 >= 100 && c.meanDelta > 0 && c.t >= 1.6) return 'verified';
  if (c.n1 >= 100 && c.n2 >= 100 && c.meanDelta < 0 && c.t <= -1.6) return 'refuted';
  return 'partial';
}

/* ---- C2：逐日二板晋级率 ---- */
const promoRatio = {};
for (const D of signalDates) {
  const D1 = nextDate[D]; if (!D1) continue;
  const poolD = raw.pools[D] || [], pool1 = raw.pools[D1] || [];
  const set1 = new Set(pool1.map(x => String(x.code)));
  const two = poolD.filter(x => num(x.lbc) === 2);
  if (!two.length) continue;
  const prom = two.filter(x => set1.has(String(x.code)));
  promoRatio[D] = prom.length / two.length;
}

/* ---- 重建可买队列 ---- */
const rows = [], skip = {};
let dayCount = 0;
for (const D of signalDates) {
  const D1 = nextDate[D]; if (!D1) continue;
  const recs = raw.pools[D] || [];
  if (!recs.length) continue;
  dayCount++;
  for (const x of recs) {
    const code = String(x.code), kd = KDATA[code];
    if (!kd) { skip.noKline = (skip.noKline || 0) + 1; continue; }
    const i0 = kd.pos[D], i1 = kd.pos[D1];
    if (i0 == null || i1 == null) { skip.noBar = (skip.noBar || 0) + 1; continue; }
    const s0 = kd.bars[i0], n1 = kd.bars[i1];
    const preClose = s0[2];
    if (!(preClose > 0)) { skip.badPrice = (skip.badPrice || 0) + 1; continue; }
    const lp = limitPct(code, x.name), lu = r2(preClose * (1 + lp)), open = n1[1];
    if (!(open > 0)) { skip.badOpen = (skip.badOpen || 0) + 1; continue; }
    const gap = (open / preClose - 1) * 100;
    const it = {
      code, name: x.name, aucPrice: open, preClose, gap, limitUp: lu,
      amRatio: null, aucTurn: null, bidRatio: null, floatMv: num(x.floatMv),
      ystatus: 'limit_up', lbc: num(x.lbc), sealFund: num(x.sealFund),
      amount: num(x.amountEst) || num(x.amount), breakCount: num(x.breakCount),
      firstTime: x.firstTime, sector: x.sector || null, sectorCount: 0,
    };
    const sc = AUCTION.scoreItem(it, { mode: 'replay' });
    if (!sc.buyable) { skip.unbuyable = (skip.unbuyable || 0) + 1; continue; }
    const stop = (preClose * 1.001 < open * 0.995) ? Math.max(r2(preClose * 1.001), r2(open * 0.965)) : r2(open * 0.965);
    if (stop >= open) { skip.stopAboveBuy = (skip.stopAboveBuy || 0) + 1; continue; }
    const d2 = kd.bars[i1 + 1];
    if (!d2 || !(d2[1] > 0)) { skip.noD2 = (skip.noD2 || 0) + 1; continue; }

    // C1：截至 D 收盘的连板量序（主板 10% 涨停阈值 0.095）
    const bars = kd.bars;
    const luBars = [];
    for (let i = i0; i >= 1; i--) {
      const pc = bars[i - 1][2], c = bars[i][2];
      if (!(pc > 0)) break;
      if (c / pc - 1 >= 0.095) luBars.unshift(bars[i]); else break;
    }
    let volPattern = null, volSeq = null;
    if (luBars.length >= 3) {
      const v = luBars.map(b => b[5]);
      volSeq = v.slice(-3);
      volPattern = v[v.length - 2] > v[v.length - 3] && v[v.length - 1] < v[v.length - 2];
    }

    const openRet = (d2[1] / open - 1) * 100 - COST * 100;
    const closeRet = d2[2] > 0 ? (d2[2] / open - 1) * 100 - COST * 100 : null;
    rows.push({
      D, D1, code, name: x.name, main: isMainBoard(code), st: isST(x.name),
      grade: sc.grade, lbc: num(x.lbc),
      promoRatio: promoRatio[D] == null ? null : +(promoRatio[D] * 100).toFixed(1),
      volPattern, volSeq, luCount: luBars.length,
      openRet: +openRet.toFixed(3), closeRet: closeRet == null ? null : +closeRet.toFixed(3),
    });
  }
}
const mainAll = rows.filter(r => r.main && !r.st);

/* ---- C1 分组 ---- */
const c1Elig = mainAll.filter(r => r.luCount >= 3);
const c1True = c1Elig.filter(r => r.volPattern === true);
const c1False = c1Elig.filter(r => r.volPattern === false);
const c1Result = {
  eligible: { n: c1Elig.length, insufficient: mainAll.length - c1Elig.length },
  patternTrue: { open: stat(c1True, 'openRet'), close: stat(c1True, 'closeRet') },
  patternFalse: { open: stat(c1False, 'openRet'), close: stat(c1False, 'closeRet') },
  openCompare: compare(c1True, c1False, 'openRet'),
  closeCompare: compare(c1True, c1False, 'closeRet'),
};
c1Result.verdict = verdict(c1Result.openCompare);

/* ---- C2 分组 ---- */
const c2Elig = mainAll.filter(r => r.promoRatio != null);
const c2High = c2Elig.filter(r => r.promoRatio > 40);
const c2Low = c2Elig.filter(r => r.promoRatio <= 40);
const c2Result = {
  eligible: { n: c2Elig.length, daysWithTwoBoard: Object.keys(promoRatio).length },
  highPromo: { open: stat(c2High, 'openRet'), close: stat(c2High, 'closeRet') },
  lowPromo: { open: stat(c2Low, 'openRet'), close: stat(c2Low, 'closeRet') },
  openCompare: compare(c2High, c2Low, 'openRet'),
  closeCompare: compare(c2High, c2Low, 'closeRet'),
  ratioDist: { min: Math.min(...Object.values(promoRatio)) * 100, max: Math.max(...Object.values(promoRatio)) * 100, avg: Object.values(promoRatio).reduce((s, v) => s + v, 0) / Object.keys(promoRatio).length * 100 },
};
c2Result.verdict = verdict(c2Result.openCompare);

const out = {
  generatedAt: new Date().toISOString().slice(0, 19).replace('T', ' '),
  source: 'data/xiaobing-learning-input.json',
  window: { from: signalDates[0], to: signalDates[signalDates.length - 1], days: dayCount },
  cost: COST,
  universe: { executable: rows.length, mainNonST: mainAll.length, skip },
  rules: [
    { id: 'c1-volume-release-contract', title: '二放三缩（二板放量、三板缩量）', result: c1Result, note: '日 K 全天成交量代理竞价量；连板序列以收盘涨幅≥9.5% 识别；仅 ≥3 连板样本可判。' },
    { id: 'c2-two-board-promotion-rate', title: '二板晋级率 >40% ＝盛极点', result: c2Result, note: '晋级＝D 日二板票次日进入 D1 涨停池；当日无二板则该日不纳入分母。' },
  ],
};
fs.writeFileSync(OUT, JSON.stringify(out, null, 1), 'utf8');

const p = g => `open n=${g.open.n} 均值${g.open.mean}% 胜率${g.open.winRate}% t=${g.open.t} | close n=${g.close.n} 均值${g.close.mean}%`;
console.log('=== 队列', mainAll.length, '笔 ===');
console.log('\n[C1] 可判(≥3板)', c1Result.eligible.n, '不足', c1Result.eligible.insufficient);
console.log('  二放三缩成立', p(c1Result.patternTrue));
console.log('  不成立      ', p(c1Result.patternFalse));
console.log('  对照', JSON.stringify(c1Result.openCompare), 'verdict', c1Result.verdict);
console.log('\n[C2] 可判日', c2Result.eligible.daysWithTwoBoard, '样本', c2Result.eligible.n, '晋级率区间', c2Result.ratioDist.min.toFixed(1), '~', c2Result.ratioDist.max.toFixed(1), '均值', c2Result.ratioDist.avg.toFixed(1));
console.log('  晋级>40%', p(c2Result.highPromo));
console.log('  晋级≤40%', p(c2Result.lowPromo));
console.log('  对照', JSON.stringify(c2Result.openCompare), 'verdict', c2Result.verdict);
console.log('\n已写入', OUT);
