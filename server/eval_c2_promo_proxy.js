/* 对照：C2 二板晋级率 vs 宽口径（昨涨停全量）晋级率，哪个更适合做环境闸。
 * 队列：主板非 ST buyable，1211；open=D2 开盘卖主口径，close 对照；成本 0.15%。
 * 门槛：两组各 n≥100 且 |t|≥1.6 才 verified/refuted。 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.resolve(__dirname, '..');
const INPUT = path.join(ROOT, 'data', 'xiaobing-learning-input.json');
const OUT = path.join(ROOT, 'data', 'kb-c2-promo-proxy.json');
const COST = 0.0015;

function loadAuction() {
  const sb = { console, Math, JSON, Number, String, Array, Object, Date, isFinite, isNaN, parseFloat, parseInt };
  sb.window = sb; sb.self = sb; vm.createContext(sb);
  ['textbook.js', 'textbook_lxs.js', 'board.js', 'auction.js', 'cycle.js'].forEach(f =>
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', f), 'utf8'), sb, { filename: f }));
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
const limitPct = (code, name) => /ST/i.test(name || '') ? 0.05 : (/30|68/.test(String(code).slice(0, 2)) ? 0.20 : 0.10);
const mainBoard = c => /^(60|00)/.test(String(c).slice(0, 2));
const isST = n => /ST/i.test(n || '');

/* 逐日：宽口径晋级率（全池）+ 二板晋级率 */
const broadPromo = {}, twoPromo = {};
for (const D of signalDates) {
  const D1 = nextDate[D]; if (!D1) continue;
  const poolD = raw.pools[D] || [], pool1 = raw.pools[D1] || [];
  const set1 = new Set(pool1.map(x => String(x.code)));
  if (poolD.length) broadPromo[D] = poolD.filter(x => set1.has(String(x.code))).length / poolD.length;
  const two = poolD.filter(x => num(x.lbc) === 2);
  if (two.length) twoPromo[D] = two.filter(x => set1.has(String(x.code))).length / two.length;
}

function stat(rows, f) {
  const v = rows.map(r => r[f]).filter(x => x != null && isFinite(x));
  if (!v.length) return { n: 0, mean: null, winRate: null, t: null };
  const m = v.reduce((s, x) => s + x, 0) / v.length;
  const win = v.filter(x => x > 0).length / v.length * 100;
  const sd = Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / v.length);
  return { n: v.length, mean: +m.toFixed(3), winRate: +win.toFixed(1), t: sd > 0 ? +(m / (sd / Math.sqrt(v.length))).toFixed(2) : null };
}
function sdOf(v) { const m = v.reduce((s, x) => s + x, 0) / v.length; return Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / v.length); }
function compare(a, b, f) {
  const x = a.map(r => r[f]).filter(v => v != null && isFinite(v));
  const y = b.map(r => r[f]).filter(v => v != null && isFinite(v));
  if (!x.length || !y.length) return { n1: x.length, n2: y.length, meanDelta: null, t: null };
  const m1 = x.reduce((s, v) => s + v, 0) / x.length, m2 = y.reduce((s, v) => s + v, 0) / y.length;
  const t = (m1 - m2) / Math.sqrt(sdOf(x) ** 2 / x.length + sdOf(y) ** 2 / y.length);
  return { n1: x.length, n2: y.length, meanDelta: +(m1 - m2).toFixed(3), t: +t.toFixed(2) };
}

const rows = [], skip = {};
for (const D of signalDates) {
  const D1 = nextDate[D]; if (!D1) continue;
  for (const x of (raw.pools[D] || [])) {
    const code = String(x.code), kd = KDATA[code];
    if (!kd) { skip.noKline = (skip.noKline || 0) + 1; continue; }
    const i0 = kd.pos[D], i1 = kd.pos[D1];
    if (i0 == null || i1 == null) { skip.noBar = (skip.noBar || 0) + 1; continue; }
    const s0 = kd.bars[i0], n1 = kd.bars[i1], preClose = s0[2];
    if (!(preClose > 0)) { skip.badPrice = (skip.badPrice || 0) + 1; continue; }
    const lp = limitPct(code, x.name), lu = r2(preClose * (1 + lp)), open = n1[1];
    if (!(open > 0)) { skip.badOpen = (skip.badOpen || 0) + 1; continue; }
    const it = { code, name: x.name, aucPrice: open, preClose, gap: (open / preClose - 1) * 100, limitUp: lu,
      amRatio: null, aucTurn: null, bidRatio: null, floatMv: num(x.floatMv), ystatus: 'limit_up',
      lbc: num(x.lbc), sealFund: num(x.sealFund), amount: num(x.amountEst) || num(x.amount),
      breakCount: num(x.breakCount), firstTime: x.firstTime, sector: x.sector || null, sectorCount: 0 };
    const sc = AUCTION.scoreItem(it, { mode: 'replay' });
    if (!sc.buyable) { skip.unbuyable = (skip.unbuyable || 0) + 1; continue; }
    const stop = (preClose * 1.001 < open * 0.995) ? Math.max(r2(preClose * 1.001), r2(open * 0.965)) : r2(open * 0.965);
    if (stop >= open) { skip.stopAboveBuy = (skip.stopAboveBuy || 0) + 1; continue; }
    const d2 = kd.bars[i1 + 1];
    if (!d2 || !(d2[1] > 0)) { skip.noD2 = (skip.noD2 || 0) + 1; continue; }
    rows.push({
      D, code, name: x.name, main: mainBoard(code), st: isST(x.name), lbc: num(x.lbc),
      broadPromo: broadPromo[D] == null ? null : +(broadPromo[D] * 100).toFixed(1),
      twoPromo: twoPromo[D] == null ? null : +(twoPromo[D] * 100).toFixed(1),
      openRet: +((d2[1] / open - 1) * 100 - COST * 100).toFixed(3),
      closeRet: d2[2] > 0 ? +((d2[2] / open - 1) * 100 - COST * 100).toFixed(3) : null,
    });
  }
}
const main = rows.filter(r => r.main && !r.st);

function byFactor(factor, thr, label) {
  const elig = main.filter(r => r[factor] != null);
  const hi = elig.filter(r => r[factor] > thr), lo = elig.filter(r => r[factor] <= thr);
  return {
    label, factor, threshold: thr, eligible: elig.length,
    high: { open: stat(hi, 'openRet'), close: stat(hi, 'closeRet') },
    low: { open: stat(lo, 'openRet'), close: stat(lo, 'closeRet') },
    openCompare: compare(hi, lo, 'openRet'), closeCompare: compare(hi, lo, 'closeRet'),
  };
}
const out = {
  generatedAt: new Date().toISOString().slice(0, 19).replace('T', ' '),
  universe: { executable: rows.length, mainNonST: main.length, skip },
  results: [
    byFactor('twoPromo', 40, 'C2 二板晋级率 >40%（窄口径，已验）'),
    byFactor('broadPromo', 40, '宽口径晋级率 >40%（昨涨停全量，现有 nextPromote 同源）'),
    byFactor('broadPromo', 30, '宽口径晋级率 >30%（按均值 31.8% 切档）'),
  ],
};
fs.writeFileSync(OUT, JSON.stringify(out, null, 1), 'utf8');
const p = g => `open n=${g.open.n} 均值${g.open.mean}% 胜率${g.open.winRate}% t=${g.open.t}`;
for (const r of out.results) {
  console.log('\n[' + r.label + '] 可判', r.eligible);
  console.log('  高', p(r.high));
  console.log('  低', p(r.low));
  console.log('  对照', JSON.stringify(r.openCompare), '| close', JSON.stringify(r.closeCompare));
}
console.log('\n已写入', OUT);
