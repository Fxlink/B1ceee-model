/* ============================================================================
 * C12 趋势三要素（均线多头 / 站上均线 / 20 日趋势方向）回测
 * ----------------------------------------------------------------------------
 * 复刻 engine.js scoreTrend 的分量，在同一批 1211 笔可买样本上分组对照：
 *   多头排列 shortAboveLong（短期 EMA 阶梯 > 长期 EMA 阶梯）
 *   价格站上 MA20 / MA60
 *   ret20（20 日涨幅）>10% 强势 / <-10% 走弱；ret60>20% 中期强势
 * 出口：open=D2 开盘卖（主口径），close=D2 收盘卖（对照）；成本 0.15%。
 * 门槛：n≥100 且 |t|≥1.6 才 verified/refuted，其余 partial；历史不足留 null。
 * 用法：node server/eval_c12.js
 * 输出：data/kb-c12-trend-validation.json
 * ========================================================================== */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const INPUT = path.join(ROOT, 'data', 'xiaobing-learning-input.json');
const OUT = path.join(ROOT, 'data', 'kb-c12-trend-validation.json');
const COST = 0.0015;

function loadAuction() {
  const sb = { console, Math, JSON, Number, String, Array, Object, Date, isFinite, isNaN, parseFloat, parseInt };
  sb.window = sb; sb.self = sb;
  vm.createContext(sb);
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

/* ---- 均线 / EMA 阶梯（复刻 indicators.js） ---- */
function MA(arr, n) { return arr.slice(-n).reduce((s, v) => s + v, 0) / Math.min(n, arr.length); }
function EMA(arr, n) {
  const a = 2 / (n + 1); const out = [];
  let prev = arr[0];
  for (let i = 0; i < arr.length; i++) { prev = i === 0 ? arr[0] : a * arr[i] + (1 - a) * prev; out.push(prev); }
  return out;
}
function emaLadder(close, base) {
  let lv = EMA(close, base);
  for (let k = 1; k <= 4; k++) lv = EMA(lv, 3);
  return lv;
}

function stat(rows, field) {
  const vals = rows.map(r => r[field]).filter(v => v != null && isFinite(v));
  if (!vals.length) return { n: 0, mean: null, winRate: null, t: null };
  const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
  const win = vals.filter(v => v > 0).length / vals.length * 100;
  const sd = Math.sqrt(vals.reduce((s, v) => s + (v - mean) ** 2, 0) / vals.length);
  const t = sd > 0 ? mean / (sd / Math.sqrt(vals.length)) : null;
  return { n: vals.length, mean: +mean.toFixed(3), winRate: +win.toFixed(1), t: t == null ? null : +t.toFixed(2) };
}
function judge(s) {
  if (!s.n || s.mean == null) return 'noData';
  if (s.n >= 100 && s.mean > 0 && s.t >= 1.6) return 'verified';
  if (s.n >= 100 && s.mean < 0 && s.t <= -1.6) return 'refuted';
  return 'partial';
}
/** 两组对照判定：g1 优于 g2，需两边 n≥100、delta>0 且 t≥1.6；反之为 refuted；其余 partial */
function compareVerdict(c) {
  if (!c.n1 || !c.n2 || c.meanDelta == null) return 'noData';
  if (c.n1 >= 100 && c.n2 >= 100 && c.meanDelta > 0 && c.t >= 1.6) return 'verified';
  if (c.n1 >= 100 && c.n2 >= 100 && c.meanDelta < 0 && c.t <= -1.6) return 'refuted';
  return 'partial';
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

    // 截至 D1 收盘的收盘序列
    const close = kd.bars.slice(0, i1 + 1).map(b => b[2]);
    const c1 = close[close.length - 1];
    const ma20 = close.length >= 20 ? MA(close, 20) : null;
    const ma60 = close.length >= 60 ? MA(close, 60) : null;
    const ma5 = close.length >= 5 ? MA(close, 5) : null;
    const ma10 = close.length >= 10 ? MA(close, 10) : null;
    const ret20 = close.length >= 21 ? c1 / close[close.length - 21] - 1 : null;
    const ret60 = close.length >= 61 ? c1 / close[close.length - 61] - 1 : null;
    const shortG = emaLadder(close, 10), longG = emaLadder(close, 45);
    const shortAboveLong = shortG[shortG.length - 1] > longG[longG.length - 1];

    // 复刻 scoreTrend
    let score = 50;
    score += shortAboveLong ? 14 : -12;
    if (ma20 && c1 > ma20) score += 8; else score -= 6;
    if (ma60 && c1 > ma60) score += 6;
    if (ret20 != null) { if (ret20 > 0.10) score += 10; else if (ret20 < -0.10) score -= 10; }
    if (ret60 != null && ret60 > 0.20) score += 6;
    score = Math.max(0, Math.min(100, score));

    const openRet = (d2[1] / open - 1) * 100 - COST * 100;
    const closeRet = d2[2] > 0 ? (d2[2] / open - 1) * 100 - COST * 100 : null;

    rows.push({
      D, D1, code, name: x.name, main: isMainBoard(code), st: isST(x.name),
      grade: sc.grade, gap: +gap.toFixed(2), lbc: num(x.lbc),
      trendScore: score, shortAboveLong, aboveMa20: !!(ma20 && c1 > ma20),
      aboveMa60: !!(ma60 && c1 > ma60),
      fullAlign: !!(ma5 && ma10 && ma20 && ma60 && ma5 > ma10 && ma10 > ma20 && ma20 > ma60),
      ret20: ret20 == null ? null : +(ret20 * 100).toFixed(2),
      ret60: ret60 == null ? null : +(ret60 * 100).toFixed(2),
      openRet: +openRet.toFixed(3), closeRet: closeRet == null ? null : +closeRet.toFixed(3),
    });
  }
}

const mainAll = rows.filter(r => r.main && !r.st);
const eligible = mainAll.filter(r => r.ret20 != null); // ≥20 根历史
const bull = eligible.filter(r => r.trendScore >= 65);
const bear = eligible.filter(r => r.trendScore <= 35);
const mid = eligible.filter(r => r.trendScore > 35 && r.trendScore < 65);

function grp(rs) { return { open: stat(rs, 'openRet'), close: stat(rs, 'closeRet') }; }

const out = {
  generatedAt: new Date().toISOString().slice(0, 19).replace('T', ' '),
  source: 'data/xiaobing-learning-input.json（PG daily_bars 骨架）',
  window: { from: signalDates[0], to: signalDates[signalDates.length - 1], days: dayCount },
  cost: COST,
  universe: { executable: rows.length, mainNonST: mainAll.length, eligibleRet20: eligible.length, skip },
  groups: {
    bullishScore65: grp(bull),
    midScore35_65: grp(mid),
    bearishScore35: grp(bear),
  },
  components: {
    fullAlign: grp(eligible.filter(r => r.fullAlign)),
    aboveMa20: grp(eligible.filter(r => r.aboveMa20)),
    aboveMa60: grp(eligible.filter(r => r.aboveMa60)),
    ret20Strong: grp(eligible.filter(r => r.ret20 > 10)),
    ret20Weak: grp(eligible.filter(r => r.ret20 < -10)),
    shortAboveLong: grp(eligible.filter(r => r.shortAboveLong)),
  },
  verdicts: {
    bullishVsRest: {
      bullish: grp(bull), rest: grp(eligible.filter(r => r.trendScore < 65)),
      open: compare(bull, eligible.filter(r => r.trendScore < 65), 'openRet'),
      close: compare(bull, eligible.filter(r => r.trendScore < 65), 'closeRet'),
      verdict: compareVerdict(compare(bull, eligible.filter(r => r.trendScore < 65), 'openRet')),
    },
    ret20StrongVsRest: {
      strong: grp(eligible.filter(r => r.ret20 > 10)), rest: grp(eligible.filter(r => r.ret20 <= 10)),
      open: compare(eligible.filter(r => r.ret20 > 10), eligible.filter(r => r.ret20 <= 10), 'openRet'),
      close: compare(eligible.filter(r => r.ret20 > 10), eligible.filter(r => r.ret20 <= 10), 'closeRet'),
      verdict: compareVerdict(compare(eligible.filter(r => r.ret20 > 10), eligible.filter(r => r.ret20 <= 10), 'openRet')),
    },
  },
  note: 'trendScore 复刻 engine.js scoreTrend（0-100）；bullish≥65、bearish≤35。ma60/ret60 需 60 根历史，不足记 null。',
};

fs.writeFileSync(OUT, JSON.stringify(out, null, 1), 'utf8');

const p = g => `open n=${g.open.n} 均值${g.open.mean}% 胜率${g.open.winRate}% t=${g.open.t} | close n=${g.close.n} 均值${g.close.mean}%`;
console.log('=== 队列', mainAll.length, '笔，ret20 可达', eligible.length, '笔 ===');
console.log('多头≥65  ', p(out.groups.bullishScore65));
console.log('中性35-65', p(out.groups.midScore35_65));
console.log('空头≤35  ', p(out.groups.bearishScore35));
console.log('\n分量对照：');
for (const k of Object.keys(out.components)) console.log('  ' + k.padEnd(15), p(out.components[k]));
console.log('\n多头≥65 vs 其余：open', JSON.stringify(out.verdicts.bullishVsRest.open), 'verdict', out.verdicts.bullishVsRest.verdict);
console.log('20日强势 vs 其余：open', JSON.stringify(out.verdicts.ret20StrongVsRest.open), 'verdict', out.verdicts.ret20StrongVsRest.verdict);
console.log('已写入', OUT);
