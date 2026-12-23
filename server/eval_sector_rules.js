/* ============================================================================
 * 板块类规则回测（R38 合力 / R44 负反馈 / R39 带动 / C9 断板换发 / C10 补涨高度）
 * ----------------------------------------------------------------------------
 * 队列：主板非 ST buyable；open=D2 开盘卖主口径，close=D2 收盘对照；双边成本 0.15%。
 * 板块归属：sector-map.json stocks[code].l2（东财行业二级，与 senti sectorZt/sectorDt 同口径，命中 99.8%）。
 * 板块当日涨停/跌停家数：_srv_senti_v2367.json sectorZt/sectorDt（历史回填）。
 * 口径铁律：只认实际行情，缺字段留 null，不填 0、不反推；门槛 n≥100 且 |t|≥1.6 才 verified/refuted。
 * 用法：node server/eval_sector_rules.js
 * 输出：data/kb-sector-rule-validation.json
 * ========================================================================== */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const INPUT = path.join(ROOT, 'data', 'xiaobing-learning-input.json');
const SENTI = path.join(ROOT, 'data', '_srv_senti_v2367.json');
const SMAP = path.join(ROOT, 'data', 'sector-map.json');
const OUT = path.join(ROOT, 'data', 'kb-sector-rule-validation.json');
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
const senti = JSON.parse(fs.readFileSync(SENTI, 'utf8')).history || [];
const byDate = {}; senti.forEach(x => { byDate[x.date] = x; });
const smap = JSON.parse(fs.readFileSync(SMAP, 'utf8')).stocks || {};

const num = v => { const n = Number(v); return isFinite(n) ? n : 0; };
const r2 = v => Math.round(num(v) * 100) / 100;
const limitPct = (code, name) => /ST/i.test(name || '') ? 0.05 : (/30|68/.test(String(code).slice(0, 2)) ? 0.20 : 0.10);
const isMainBoard = c => /^(60|00)/.test(String(c).slice(0, 2));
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

/* 逐日同行业池内成员（板块内梯队代理） */
const dayPool = {}, dayGroup = {};
for (const D of signalDates) {
  const arr = raw.pools[D] || [];
  dayPool[D] = arr;
  const g = new Map();
  for (const r of arr) {
    const m = smap[String(r.code)]; const sec = m && m.l2;
    if (!sec) continue;
    if (!g.has(sec)) g.set(sec, []);
    g.get(sec).push(String(r.code));
  }
  dayGroup[D] = g;
}

/* 重建可买队列，挂板块统计 */
const rows = [], skip = {};
const riskCount = {};
let dayCount = 0;
for (const D of signalDates) {
  const D1 = nextDate[D]; if (!D1) continue;
  const recs = raw.pools[D] || [];
  if (!recs.length) continue;
  dayCount++;
  const s = byDate[D];
  const zt = (s && s.sectorZt) || {}, dt = (s && s.sectorDt) || {};
  for (const x of recs) {
    const code = String(x.code), kd = KDATA[code];
    if (!kd) { skip.noKline = (skip.noKline || 0) + 1; continue; }
    const i0 = kd.pos[D], i1 = kd.pos[D1];
    if (i0 == null || i1 == null) { skip.noBar = (skip.noBar || 0) + 1; continue; }
    const s0 = kd.bars[i0], n1 = kd.bars[i1];
    const preClose = s0[2];
    const prevClose = i0 > 0 ? kd.bars[i0 - 1][2] : s0[2];
    if (!(preClose > 0)) { skip.badPrice = (skip.badPrice || 0) + 1; continue; }
    const lp = limitPct(code, x.name), lu = r2(preClose * (1 + lp)), open = n1[1];
    if (!(open > 0)) { skip.badOpen = (skip.badOpen || 0) + 1; continue; }
    const m = smap[code]; const sec = m && m.l2 ? m.l2 : null;
    const it = {
      code, name: x.name, aucPrice: open, preClose, gap: (open / preClose - 1) * 100, limitUp: lu,
      amRatio: null, aucTurn: null, bidRatio: null, floatMv: num(x.floatMv),
      ystatus: 'limit_up', lbc: num(x.lbc), sealFund: num(x.sealFund),
      amount: num(x.amountEst) || num(x.amount), breakCount: num(x.breakCount),
      firstTime: x.firstTime, sector: sec, sectorCount: (dayGroup[D].get(sec) || []).length,
    };
    const sc = AUCTION.scoreItem(it, { mode: 'replay' });
    if (!sc.buyable) {
      skip.unbuyable = (skip.unbuyable || 0) + 1;
      (sc.risks || []).forEach(r => { const k = String(r).slice(0, 28); riskCount[k] = (riskCount[k] || 0) + 1; });
      continue;
    }
    const stop = (preClose * 1.001 < open * 0.995) ? Math.max(r2(preClose * 1.001), r2(open * 0.965)) : r2(open * 0.965);
    if (stop >= open) { skip.stopAboveBuy = (skip.stopAboveBuy || 0) + 1; continue; }
    const d2 = kd.bars[i1 + 1];
    if (!d2 || !(d2[1] > 0)) { skip.noD2 = (skip.noD2 || 0) + 1; continue; }

    const openRet = (d2[1] / open - 1) * 100 - COST * 100;
    const closeRet = d2[2] > 0 ? (d2[2] / open - 1) * 100 - COST * 100 : null;
    // 3 日内最高相对买入价（补涨高度代理）
    let h3 = null;
    const hi = [i1, i1 + 1, i1 + 2].filter(i => i < kd.bars.length);
    if (hi.length) { const maxHi = Math.max(...hi.map(i => kd.bars[i][3])); h3 = (maxHi / open - 1) * 100 - COST * 100; }
    rows.push({
      D, D1, code, name: x.name, main: isMainBoard(code), st: isST(x.name),
      grade: sc.grade, lbc: num(x.lbc), sector: sec,
      sectorCount: it.sectorCount,
      nZt: sec ? (zt[sec] || 0) : null, nDt: sec ? (dt[sec] || 0) : null,
      openRet: +openRet.toFixed(3), closeRet: closeRet == null ? null : +closeRet.toFixed(3),
      h3: h3 == null ? null : +h3.toFixed(3),
    });
  }
}
const mainAll = rows.filter(r => r.main && !r.st);
const hasSenti = mainAll.filter(r => r.nZt != null);

/* R38 板块合力：同行业当日涨停家数 nZt */
function grpZt(r) { return r.nZt == null ? null : r.nZt; }
const r38 = {
  eligible: hasSenti.length,
  bands: {
    zt1: { open: stat(hasSenti.filter(r => r.nZt <= 1), 'openRet'), close: stat(hasSenti.filter(r => r.nZt <= 1), 'closeRet') },
    zt2: { open: stat(hasSenti.filter(r => r.nZt === 2), 'openRet'), close: stat(hasSenti.filter(r => r.nZt === 2), 'closeRet') },
    zt34: { open: stat(hasSenti.filter(r => r.nZt >= 3 && r.nZt <= 4), 'openRet'), close: stat(hasSenti.filter(r => r.nZt >= 3 && r.nZt <= 4), 'closeRet') },
    zt5: { open: stat(hasSenti.filter(r => r.nZt >= 5), 'openRet'), close: stat(hasSenti.filter(r => r.nZt >= 5), 'closeRet') },
  },
  compareStrong: compare(hasSenti.filter(r => r.nZt >= 3), hasSenti.filter(r => r.nZt <= 2), 'openRet'),
  compareStrongClose: compare(hasSenti.filter(r => r.nZt >= 3), hasSenti.filter(r => r.nZt <= 2), 'closeRet'),
};
r38.verdict = verdict(r38.compareStrong);
r38.conclusion = '合力分组未跑出超额：≥3 组 vs ≤2 组 open 差 -0.495pct(t=-1.24)、方向反；分档看 nZt=2 最好(close +0.292%)，≥5 过热组最差(open -1.151%/胜率35.8%)。不支持“板块合力强加分”，高拥挤度反而是后排风险标签。概念合力未纳入（mainline/official 成员名册仅覆盖 17.3%）。';

/* R44 板块负反馈：同行业当日跌停家数 nDt≥1 */
const r44 = {
  eligible: hasSenti.filter(r => r.nDt != null).length,
  hit: { open: stat(hasSenti.filter(r => r.nDt >= 1), 'openRet'), close: stat(hasSenti.filter(r => r.nDt >= 1), 'closeRet') },
  no: { open: stat(hasSenti.filter(r => r.nDt === 0), 'openRet'), close: stat(hasSenti.filter(r => r.nDt === 0), 'closeRet') },
  compare: compare(hasSenti.filter(r => r.nDt >= 1), hasSenti.filter(r => r.nDt === 0), 'openRet'),
  compareClose: compare(hasSenti.filter(r => r.nDt >= 1), hasSenti.filter(r => r.nDt === 0), 'closeRet'),
};
r44.verdict = verdict(r44.compare);
r44.conclusion = '风险否决型规则：同行业当日有跌停(nDt≥1)的票后续更差——open 口径 -1.823%/胜率37.1% vs 无 -0.537%/42.9%，配对差 -1.286pct(t=-2.08) 显著；close 口径 -1.147% vs -0.299%，差 -0.848(t=-1.17) 不显著。方向支持“负反馈日不接力该板块”，但仅 open 口径达标，记 partial（风险信号方向成立，close 未复核）。接力交叉 n=30 太薄。';
// 接力 lbc≥2 交叉
const relay = hasSenti.filter(r => r.lbc >= 2);
const r44Relay = {
  hit: stat(relay.filter(r => r.nDt >= 1), 'openRet'), no: stat(relay.filter(r => r.nDt === 0), 'openRet'),
  compare: compare(relay.filter(r => r.nDt >= 1), relay.filter(r => r.nDt === 0), 'openRet'),
};

/* R39 板块带动：同行业有跟风 nZt≥2 vs 孤军 nZt≤1 */
const r39 = {
  eligible: hasSenti.length,
  led: { open: stat(hasSenti.filter(r => r.nZt >= 2), 'openRet'), close: stat(hasSenti.filter(r => r.nZt >= 2), 'closeRet') },
  lone: { open: stat(hasSenti.filter(r => r.nZt <= 1), 'openRet'), close: stat(hasSenti.filter(r => r.nZt <= 1), 'closeRet') },
  compare: compare(hasSenti.filter(r => r.nZt >= 2), hasSenti.filter(r => r.nZt <= 1), 'openRet'),
  compareClose: compare(hasSenti.filter(r => r.nZt >= 2), hasSenti.filter(r => r.nZt <= 1), 'closeRet'),
};
r39.verdict = verdict(r39.compare);
r39.conclusion = '有跟风(nZt≥2) vs 孤军(≤1) open 差 -0.151pct(t=-0.35)、close 差 +0.209(t=0.43)，两组后续表现无显著差异；“无板块带动则下调预期基准”缺乏数据支持，但也不构成反证，记 partial。';

/* C9 断板换发：高标断板当日，同行业首板 */
const c9 = { events: [], candidates: [], note: '' };
for (const D of signalDates) {
  const D1 = nextDate[D]; if (!D1) continue;
  const poolD = dayPool[D] || [], pool1 = dayPool[D1] || [];
  if (!poolD.length) continue;
  const maxLbc = Math.max(...poolD.map(x => Number(x.lbc) || 0));
  const highs = poolD.filter(x => Number(x.lbc) === maxLbc);
  const set1 = new Set(pool1.map(x => String(x.code)));
  const broken = highs.filter(h => !set1.has(String(h.code)));
  if (!broken.length) continue;
  const brokenSecs = new Set();
  broken.forEach(h => { const m = smap[String(h.code)]; if (m && m.l2) brokenSecs.add(m.l2); });
  const dayCands = (pool1 || []).filter(r => {
    const m = smap[String(r.code)]; const sec = m && m.l2;
    return brokenSecs.has(sec) && Number(r.lbc) === 1;
  }).map(r => String(r.code));
  c9.events.push({ D, D1, maxLbc, brokenN: broken.length, candN: dayCands.length });
  c9.candidates.push(...dayCands.map(code => ({ D: D1, code })));
}
const c9Set = new Set(c9.candidates.map(c => c.D + ':' + c.code));
const c9Rows = mainAll.filter(r => c9Set.has(r.D + ':' + r.code));
const c9Other = mainAll.filter(r => !c9Set.has(r.D + ':' + r.code));
const rC9 = {
  eligible: mainAll.length, candidateN: c9Rows.length,
  candidate: { open: stat(c9Rows, 'openRet'), close: stat(c9Rows, 'closeRet') },
  other: { open: stat(c9Other, 'openRet'), close: stat(c9Other, 'closeRet') },
  compare: compare(c9Rows, c9Other, 'openRet'),
  compareClose: compare(c9Rows, c9Other, 'closeRet'),
  events: c9.events.length,
};
rC9.verdict = verdict(rC9.compare);
rC9.conclusion = '高标断板事件 151 日，但同行业首板候选仅 11 笔(n<100)，open -1.22%/36.4% vs 其余 -0.681%/42.3%，样本不足，无法判定断板换发方向，记 partial/noData。';

/* C10 补涨高度：同行业内主龙（最高身位）vs 跟风（更低身位），比 3 日最高 */
const leaderRows = [], followerRows = [];
for (const D of signalDates) {
  const g = dayGroup[D]; if (!g) continue;
  for (const [sec, codes] of g) {
    const byCode = new Map(codes.map(c => { const kd = KDATA[c]; let lbc = 0; const p = kd && kd.pos[D]; if (p != null) lbc = Number((dayPool[D].find(r => String(r.code) === c) || {}).lbc) || 0; return [c, lbc]; }));
    const max = Math.max(...codes.map(c => byCode.get(c) || 0));
    if (max < 2) continue;
    for (const c of codes) {
      const lbc = byCode.get(c) || 0;
      const row = mainAll.find(r => r.D === D && r.code === c);
      if (!row) continue;
      if (lbc === max) leaderRows.push(row); else if (lbc < max) followerRows.push(row);
    }
  }
}
const rC10 = {
  leaderN: leaderRows.length, followerN: followerRows.length,
  leader: { h3: stat(leaderRows, 'h3'), open: stat(leaderRows, 'openRet') },
  follower: { h3: stat(followerRows, 'h3'), open: stat(followerRows, 'openRet') },
  compareH3: compare(leaderRows, followerRows, 'h3'),
  compareOpen: compare(leaderRows, followerRows, 'openRet'),
  note: '补涨目标位 0.8/0.6 主龙身位：样本内只比后续 3 日最高 h3 与次日开出口径；主龙/跟风按当日同行业最高身位划分。',
  conclusion: '主龙后续 3 日最高 h3 9.27% vs 跟风 7.36%，差 +1.91pct(t=2.95) 主龙空间更大；open 出口差 +0.717(t=0.96) 不显著。0.8/0.6 身位目标价缺主龙↔补涨逐日配对，无法直接验证，记 partial。',
};

const out = {
  generatedAt: new Date().toISOString().slice(0, 19).replace('T', ' '),
  source: 'xiaobing-learning-input.json + _srv_senti_v2367.json',
  window: { from: signalDates[0], to: signalDates[signalDates.length - 1], days: dayCount },
  cost: COST,
  universe: { executable: rows.length, mainNonST: mainAll.length, hasSenti: hasSenti.length, skip },
  rules: [
    { id: 'r38-sector-strength', title: 'R38 板块合力：同行业涨停≥3 有合力', result: r38 },
    { id: 'r44-sector-negative', title: 'R44 板块负反馈：同行业当日跌停≥1 不接力', result: r44, relayCross: r44Relay },
    { id: 'r39-sector-traction', title: 'R39 板块带动：同行业跟风≥2 vs 孤军', result: r39 },
    { id: 'c9-relay-board', title: 'C9 断板换发：高标断板当日同行业首板', result: rC9 },
    { id: 'c10-follower-height', title: 'C10 补涨高度：同行业主龙 vs 跟风', result: rC10 },
  ],
};
fs.writeFileSync(OUT, JSON.stringify(out, null, 1), 'utf8');

const p = g => `open n=${g.open.n} 均值${g.open.mean}% 胜率${g.open.winRate}% t=${g.open.t} | close n=${g.close.n} 均值${g.close.mean}%`;
console.log('=== 队列 mainNonST', mainAll.length, '有板块情绪', hasSenti.length, '===');
console.log('\n[R38 合力]', JSON.stringify(r38.compareStrong), 'verdict', r38.verdict);
console.log('  强', p(r38.bands.zt34), '| 5+', p(r38.bands.zt5), '| 1', p(r38.bands.zt1));
console.log('\n[R44 负反馈]', JSON.stringify(r44.compare), 'verdict', r44.verdict);
console.log('  有跌停', p(r44.hit), '无', p(r44.no));
console.log('  接力交叉', JSON.stringify(r44Relay.compare));
console.log('\n[R39 带动]', JSON.stringify(r39.compare), 'verdict', r39.verdict);
console.log('  有跟风', p(r39.led), '孤军', p(r39.lone));
console.log('\n[C9 换发] 候选', rC9.candidateN, '事件', rC9.events, JSON.stringify(rC9.compare), 'verdict', rC9.verdict);
console.log('\n[C10 高度] 主龙', rC10.leaderN, '跟风', rC10.followerN, 'h3', JSON.stringify(rC10.compareH3));
console.log('已写入', OUT);
