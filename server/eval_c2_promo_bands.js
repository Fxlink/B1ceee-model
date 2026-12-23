/* 宽口径晋级率分档：看 open/close 收益随晋级率档位是否单调，定阈值。 */
const fs = require('fs'), path = require('path'), vm = require('vm');
const ROOT = path.resolve(__dirname, '..');
const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'xiaobing-learning-input.json'), 'utf8'));
const sb = { console, Math, JSON, Number, String, Array, Object, Date, isFinite, isNaN, parseFloat, parseInt };
sb.window = sb; sb.self = sb; vm.createContext(sb);
['textbook.js', 'textbook_lxs.js', 'board.js', 'auction.js', 'cycle.js'].forEach(f =>
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', f), 'utf8'), sb, { filename: f }));
const AUCTION = sb.AUCTION;
const nextDate = raw.nextDate, KDATA = Object.create(null);
for (const code of Object.keys(raw.klines)) {
  const bars = raw.klines[code], pos = Object.create(null);
  for (let i = 0; i < bars.length; i++) pos[bars[i][0]] = i;
  KDATA[code] = { bars, pos };
}
const num = v => { const n = Number(v); return isFinite(n) ? n : 0; };
const r2 = v => Math.round(num(v) * 100) / 100;
const lp = (c, n) => /ST/i.test(n || '') ? 0.05 : (/30|68/.test(String(c).slice(0, 2)) ? 0.20 : 0.10);
const main = c => /^(60|00)/.test(String(c).slice(0, 2));
const COST = 0.0015;
const bp = {};
for (const D of raw.signalDates) {
  const D1 = nextDate[D]; if (!D1) continue;
  const p = raw.pools[D] || [], s1 = new Set((raw.pools[D1] || []).map(x => String(x.code)));
  if (p.length) bp[D] = p.filter(x => s1.has(String(x.code))).length / p.length * 100;
}
const rows = [];
for (const D of raw.signalDates) {
  const D1 = nextDate[D]; if (!D1) continue;
  for (const x of (raw.pools[D] || [])) {
    const code = String(x.code), kd = KDATA[code];
    if (!kd) continue; const i0 = kd.pos[D], i1 = kd.pos[D1];
    if (i0 == null || i1 == null) continue;
    const s0 = kd.bars[i0], n1 = kd.bars[i1], pc = s0[2];
    if (!(pc > 0)) continue;
    const lu = r2(pc * (1 + lp(code, x.name))), open = n1[1];
    if (!(open > 0)) continue;
    const it = { code, name: x.name, aucPrice: open, preClose: pc, gap: (open / pc - 1) * 100, limitUp: lu,
      amRatio: null, aucTurn: null, bidRatio: null, floatMv: num(x.floatMv), ystatus: 'limit_up',
      lbc: num(x.lbc), sealFund: num(x.sealFund), amount: num(x.amountEst) || num(x.amount),
      breakCount: num(x.breakCount), firstTime: x.firstTime, sector: x.sector || null, sectorCount: 0 };
    const sc = AUCTION.scoreItem(it, { mode: 'replay' });
    if (!sc.buyable) continue;
    const stop = (pc * 1.001 < open * 0.995) ? Math.max(r2(pc * 1.001), r2(open * 0.965)) : r2(open * 0.965);
    if (stop >= open) continue;
    const d2 = kd.bars[i1 + 1];
    if (!d2 || !(d2[1] > 0)) continue;
    rows.push({ main: main(code), st: /ST/i.test(x.name || ''), bp: bp[D],
      openRet: (d2[1] / open - 1) * 100 - COST * 100, closeRet: d2[2] > 0 ? (d2[2] / open - 1) * 100 - COST * 100 : null });
  }
}
const elig = rows.filter(r => r.main && !r.st && r.bp != null);
const bands = [[-1, 10], [10, 20], [20, 30], [30, 100]];
for (const [lo, hi] of bands) {
  const g = elig.filter(r => r.bp >= lo && r.bp < hi);
  const o = g.map(r => r.openRet), c = g.map(r => r.closeRet).filter(v => v != null);
  const m = v => v.length ? v.reduce((s, x) => s + x, 0) / v.length : null;
  console.log(`晋级率 [${lo}%,${hi}%): n=${g.length} open=${m(o).toFixed(3)}% 胜率${(o.filter(x=>x>0).length/o.length*100).toFixed(1)}%  close=${m(c).toFixed(3)}% 胜率${(c.filter(x=>x>0).length/c.length*100).toFixed(1)}%`);
}
