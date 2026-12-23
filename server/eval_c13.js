/* ============================================================================
 * C13 三坑 / 换手二板 / 情绪切割 风险标签回测（半可算项）
 * ----------------------------------------------------------------------------
 * 可算分量（日 K 池）：
 *   换手二板 vs 一字二板：D 日 lbc==2，一字＝全天贴涨停窄幅（band≤1.2% 且开在涨停）。
 *   高位缩量加速板：lbc≥4 且 D 量 < D-1 量（三坑①代理；②退潮期需 regime 标签，本次不切）。
 *   地天板：D 日 low≤昨收*0.97 且 close≥昨收*1.09（情绪切割的新标侧，日 K 可探测）。
 * 不可得：板块后排排位（sector 全空，三坑③）；老龙跌停↔新标题材配对（情绪切割完整定义）。
 * 队列：主板非 ST buyable；open=D2 开盘卖主口径，close=D2 收盘对照；成本 0.15%。
 * 门槛：两组 n≥100 且 |t|≥1.6 才 verified/refuted，其余 partial；缺字段留 null。
 * 用法：node server/eval_c13.js
 * 输出：data/kb-c13-validation.json
 * ========================================================================== */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const INPUT = path.join(ROOT, 'data', 'xiaobing-learning-input.json');
const OUT = path.join(ROOT, 'data', 'kb-c13-validation.json');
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

/* 情绪切割：逐日探测老龙跌停 + 地天板事件（题材配对 noData） */
const cutEvents = [];
for (const D of signalDates) {
  const D1 = nextDate[D]; if (!D1) continue;
  const poolD = raw.pools[D] || [], pool1 = raw.pools[D1] || [];
  if (!poolD.length) continue;
  const maxLbc = Math.max(...poolD.map(x => Number(x.lbc) || 0));
  const highs = poolD.filter(x => Number(x.lbc) === maxLbc);
  const set1 = new Set(pool1.map(x => String(x.code)));
  let oldDragonLimitDown = 0;
  highs.forEach(x => {
    const kd = KDATA[String(x.code)]; if (!kd) return;
    const i1 = kd.pos[D1]; if (i1 == null) return;
    const b = kd.bars[i1], pre = kd.bars[kd.pos[D]];
    if (pre && pre[2] > 0 && b[2] <= pre[2] * 0.91) oldDragonLimitDown++;
  });
  // D1 池内地天板
  let diitian = 0;
  pool1.forEach(x => {
    const kd = KDATA[String(x.code)]; if (!kd) return;
    const i1 = kd.pos[D1]; if (i1 == null) return;
    const b = kd.bars[i1], pre = kd.bars[kd.pos[D]];
    if (pre && pre[2] > 0 && b[4] <= pre[2] * 0.97 && b[2] >= pre[2] * 1.09) diitian++;
  });
  cutEvents.push({ D, D1, maxLbc, highN: highs.length, oldDragonLimitDown, diitian, nextPoolN: pool1.length });
}

/* 重建可买队列 */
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
    const preClose = s0[2]; // 与既有样本队列同口径：D 收盘作参照
    const prevClose = i0 > 0 ? kd.bars[i0 - 1][2] : s0[2];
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

    // D 日板型
    const dHigh = s0[3], dLow = s0[4], dClose = s0[2], dVol = s0[5];
    const band = prevClose > 0 ? (dHigh - dLow) / prevClose : null;
    const yizi = band != null && band <= 0.012 && dClose / prevClose >= 1.09;
    const prevVol = i0 > 0 ? kd.bars[i0 - 1][5] : null;
    const volRatio = prevVol > 0 ? dVol / prevVol : null;
    const diitian = prevClose > 0 && dLow <= prevClose * 0.97 && dClose >= prevClose * 1.09;

    const openRet = (d2[1] / open - 1) * 100 - COST * 100;
    const closeRet = d2[2] > 0 ? (d2[2] / open - 1) * 100 - COST * 100 : null;
    rows.push({
      D, D1, code, name: x.name, main: isMainBoard(code), st: isST(x.name),
      grade: sc.grade, lbc: num(x.lbc), yizi, band: +band.toFixed(3),
      turnover: num(x.turnover), volRatio: volRatio == null ? null : +volRatio.toFixed(2),
      diitian, breakCount: num(x.breakCount),
      openRet: +openRet.toFixed(3), closeRet: closeRet == null ? null : +closeRet.toFixed(3),
    });
  }
}
const mainAll = rows.filter(r => r.main && !r.st);

/* 1) 二板：换手 vs 一字 */
const twoBoard = mainAll.filter(r => r.lbc === 2);
const twoHuan = twoBoard.filter(r => !r.yizi);
const twoYizi = twoBoard.filter(r => r.yizi);
const rTwo = {
  eligible: twoBoard.length,
  huanShou: { open: stat(twoHuan, 'openRet'), close: stat(twoHuan, 'closeRet') },
  yiZi: { open: stat(twoYizi, 'openRet'), close: stat(twoYizi, 'closeRet') },
  openCompare: compare(twoHuan, twoYizi, 'openRet'),
  closeCompare: compare(twoHuan, twoYizi, 'closeRet'),
};
rTwo.verdict = verdict(rTwo.openCompare);

/* 2) 高位 ≥4：缩量 vs 放量 */
const high = mainAll.filter(r => r.lbc >= 4 && r.volRatio != null);
const highShrink = high.filter(r => r.volRatio < 1);
const highExpand = high.filter(r => r.volRatio >= 1);
const rHigh = {
  eligible: high.length,
  shrink: { open: stat(highShrink, 'openRet'), close: stat(highShrink, 'closeRet') },
  expand: { open: stat(highExpand, 'openRet'), close: stat(highExpand, 'closeRet') },
  openCompare: compare(highShrink, highExpand, 'openRet'),
  closeCompare: compare(highShrink, highExpand, 'closeRet'),
};
rHigh.verdict = verdict(rHigh.openCompare);

/* 3) 地天板样本 */
const dii = mainAll.filter(r => r.diitian);
const rDii = { eligible: mainAll.length, diitian: dii.length, open: stat(dii, 'openRet'), close: stat(dii, 'closeRet') };

/* 情绪切割事件统计 */
const cutSummary = {
  days: cutEvents.length,
  oldDragonLimitDownDays: cutEvents.filter(e => e.oldDragonLimitDown > 0).length,
  diitianDays: cutEvents.filter(e => e.diitian > 0).length,
  bothDays: cutEvents.filter(e => e.oldDragonLimitDown > 0 && e.diitian > 0).length,
  note: '老龙跌停↔新标题材配对需 sector 序列，当前池 sector 全空，配对 noData；仅统计事件频率。',
};

const out = {
  generatedAt: new Date().toISOString().slice(0, 19).replace('T', ' '),
  source: 'data/xiaobing-learning-input.json',
  window: { from: signalDates[0], to: signalDates[signalDates.length - 1], days: dayCount },
  cost: COST,
  universe: { executable: rows.length, mainNonST: mainAll.length, skip },
  rules: [
    { id: 'c13-huanshou-two-board', title: '换手二板成色优于一字二板', result: rTwo, note: '一字＝全天贴涨停窄幅 band≤1.2% 且收在涨停；其余记换手板。' },
    { id: 'c13-high-shrink-board', title: '高位缩量加速板是坑（三坑①代理）', result: rHigh, note: '高位＝lbc≥4；缩量＝D 量<D-1 量。三坑②退潮期需 regime 标签，本轮未切；三坑③板块后排排位缺 sector。' },
    { id: 'c13-ditian-board', title: '地天板样本表现（情绪切割新标侧）', result: rDii },
    { id: 'c13-sentiment-cut', title: '情绪切割：老龙跌停＋新标地天/秒板', result: cutSummary, verdict: 'noData' },
  ],
};
fs.writeFileSync(OUT, JSON.stringify(out, null, 1), 'utf8');

const p = g => `open n=${g.open.n} 均值${g.open.mean}% 胜率${g.open.winRate}% t=${g.open.t} | close n=${g.close.n} 均值${g.close.mean}%`;
console.log('=== 队列', mainAll.length, '笔 ===');
console.log('\n[二板] 可判', rTwo.eligible, '换手', p(rTwo.huanShou), '一字', p(rTwo.yiZi));
console.log('  对照', JSON.stringify(rTwo.openCompare), 'verdict', rTwo.verdict);
console.log('\n[高位≥4] 可判', rHigh.eligible, '缩量', p(rHigh.shrink), '放量', p(rHigh.expand));
console.log('  对照', JSON.stringify(rHigh.openCompare), 'verdict', rHigh.verdict);
console.log('\n[地天板] 样本', rDii.diitian, p(rDii));
console.log('\n[情绪切割]', JSON.stringify(cutSummary));
console.log('已写入', OUT);
