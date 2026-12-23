/* ============================================================================
 * C 档可算项回测：C5 首次挑战年线（MA250）/ C3 开盘高标全跌停空仓
 * ----------------------------------------------------------------------------
 * 输入：data/xiaobing-learning-input.json（PG daily_bars，OHLC，3080 只）
 * 队列：主板 main && !st && AUCTION.scoreItem buyable，与 eval_sell_caliber 同口径
 * 出口：open = D2 开盘卖（主口径，与既有 18 条验证一致）；close = D2 收盘卖（对照）
 * 成本：双边 0.15%；门槛 n≥100 且 |t|≥1.6 才给 verified/refuted，其余 partial；无样本 noData。
 *
 * 用法：node server/eval_c_rules.js
 * 输出：data/kb-c-rule-validation.json
 * ========================================================================== */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const INPUT = path.join(ROOT, 'data', 'xiaobing-learning-input.json');
const OUT = path.join(ROOT, 'data', 'kb-c-rule-validation.json');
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
function limitPct(code, name) {
  if (/ST/i.test(name || '')) return 0.05;
  const p = String(code).slice(0, 2);
  if (p === '30' || p === '68') return 0.20;
  return 0.10;
}
const isMainBoard = code => { const p = String(code).slice(0, 2); return p === '60' || p === '00'; };
const isST = name => /ST/i.test(name || '');

/* ---------- 统计 ---------- */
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

/* ---------- 重建可买队列 ---------- */
const rows = [];
const skip = {};
let dayCount = 0;

for (const D of signalDates) {
  const D1 = nextDate[D];
  if (!D1) continue;
  const recs = raw.pools[D] || [];
  if (!recs.length) continue;
  dayCount++;
  const maxLbc = recs.reduce((m, x) => Math.max(m, num(x.lbc)), 0);

  for (const x of recs) {
    const code = String(x.code);
    const kd = KDATA[code];
    if (!kd) { skip.noKline = (skip.noKline || 0) + 1; continue; }
    const i0 = kd.pos[D], i1 = kd.pos[D1];
    if (i0 == null || i1 == null) { skip.noBar = (skip.noBar || 0) + 1; continue; }
    const s0 = kd.bars[i0], n1 = kd.bars[i1];
    const preClose = s0[2];
    if (!(preClose > 0)) { skip.badPrice = (skip.badPrice || 0) + 1; continue; }
    const lp = limitPct(code, x.name);
    const lu = r2(preClose * (1 + lp));
    const open = n1[1];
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
    const buy = open;
    const openRet = (d2[1] / buy - 1) * 100 - COST * 100;
    const closeRet = d2[2] > 0 ? (d2[2] / buy - 1) * 100 - COST * 100 : null;

    rows.push({
      D, D1, code, name: x.name, main: isMainBoard(code), st: isST(x.name),
      score: sc.score, grade: sc.grade, gap: +gap.toFixed(2), lbc: num(x.lbc),
      maxLbc, i1, bars: kd.bars,
      openRet: +openRet.toFixed(3), closeRet: closeRet == null ? null : +closeRet.toFixed(3),
    });
  }
}

const mainAll = rows.filter(r => r.main && !r.st);

/* ================= C5：首次挑战年线 MA250 ================= */
/* 只对 D1 之前 ≥250 根 K 线的样本算 MA250；不足留 null。
 *  bands[i1] = D1。MA250 = D1 之前 250 根收盘均值（不含 D1）。
 *  near250：D1 收盘落在 MA250 ±5% 内；firstCross：前 20 根收盘全在 MA250 下方、D1 收盘站上 MA250。 */
function ma250Feature(r) {
  const bars = r.bars, i1 = r.i1;
  if (i1 < 250) return { ma250: null, dist: null, near250: false, firstCross: false, hist: i1 };
  let sum = 0;
  for (let k = i1 - 250; k < i1; k++) sum += bars[k][2];
  const ma = sum / 250;
  const c1 = bars[i1][2];
  if (!(ma > 0) || !(c1 > 0)) return { ma250: null, dist: null, near250: false, firstCross: false, hist: i1 };
  const dist = c1 / ma - 1;
  const near250 = Math.abs(dist) <= 0.05;
  let below20 = true;
  for (let k = i1 - 20; k < i1; k++) { if (bars[k][2] >= ma) { below20 = false; break; } }
  const firstCross = below20 && c1 >= ma;
  return { ma250: +ma.toFixed(2), dist: +(dist * 100).toFixed(2), near250, firstCross, hist: i1 };
}

mainAll.forEach(r => { Object.assign(r, ma250Feature(r)); });
const c5 = mainAll.filter(r => r.ma250 != null);
const c5Near = c5.filter(r => r.near250);
const c5Cross = c5.filter(r => r.firstCross);
const c5Rest = c5.filter(r => !r.near250);

const c5Result = {
  eligible: { n: c5.length, missing: mainAll.length - c5.length },
  near250: { open: stat(c5Near, 'openRet'), close: stat(c5Near, 'closeRet') },
  firstCross: { open: stat(c5Cross, 'openRet'), close: stat(c5Cross, 'closeRet') },
  rest: { open: stat(c5Rest, 'openRet'), close: stat(c5Rest, 'closeRet') },
};
// 教材主张：首次挑战年线不追（near/cross 应更差）。以 near250 主判定。
const c5Verdict = judge(c5Result.near250.open);

/* ================= C3：开盘高标全跌停 → 当日空仓 ================= */
/* 信号日 D 的最高板票，看 D1 表现：收盘 ≤ 昨收*0.91 记崩盘。
 * 全部最高板票崩盘 → 该日为 highCrashDay。比较 BUY 在崩盘日 vs 正常日的收益。 */
const crashDay = {};
const dayHigh = {};
for (const D of signalDates) {
  const recs = raw.pools[D] || [];
  if (!recs.length) continue;
  const maxLbc = recs.reduce((m, x) => Math.max(m, num(x.lbc)), 0);
  const highs = recs.filter(x => num(x.lbc) === maxLbc);
  const D1 = nextDate[D];
  if (!D1) continue;
  let crashCount = 0, total = 0;
  highs.forEach(x => {
    const code = String(x.code); const kd = KDATA[code]; if (!kd) return;
    const i1 = kd.pos[D1]; if (i1 == null) return;
    const b = kd.bars[i1], pre = kd.bars[kd.pos[D]]; if (!pre) return;
    total++;
    const close = b[2], preClose = pre[2];
    if (preClose > 0 && close <= preClose * 0.91) crashCount++;
  });
  dayHigh[D] = { maxLbc, highN: highs.length, crashCount, total };
  if (total > 0 && crashCount === total) crashDay[D] = true;
}
const c3Crash = mainAll.filter(r => crashDay[r.D]);
const c3Normal = mainAll.filter(r => !crashDay[r.D]);
const c3Result = {
  crashDays: Object.keys(crashDay).length,
  totalDays: dayCount,
  crashDay: { open: stat(c3Crash, 'openRet'), close: stat(c3Crash, 'closeRet') },
  normalDay: { open: stat(c3Normal, 'openRet'), close: stat(c3Normal, 'closeRet') },
  dayHigh: Object.fromEntries(Object.entries(dayHigh).map(([d, v]) => [d, v])),
};
const c3Verdict = judge(c3Result.crashDay.open);

/* ================= 落盘 ================= */
const out = {
  generatedAt: new Date().toISOString().slice(0, 19).replace('T', ' '),
  source: 'data/xiaobing-learning-input.json（PG daily_bars 骨架）',
  window: { from: signalDates[0], to: signalDates[signalDates.length - 1], days: dayCount },
  cost: COST,
  universe: { executable: rows.length, mainNonST: mainAll.length, skip },
  rules: [
    {
      id: 'c5-ma250-first-challenge',
      title: '首次挑战年线（MA250）不追',
      claim: '股价首次贴近/站上 250 日均线（年线）时不追。',
      result: c5Result,
      verdict: c5Verdict,
      note: 'MA250 需 250 根前置 K 线；不足 250 根的样本留 null 不反推。near250 为 D1 收盘距 MA250 ±5%；firstCross 为前 20 根全在年线下方、D1 首次站上。',
    },
    {
      id: 'c3-high-board-crash-empty',
      title: '开盘高标全跌停 → 当日空仓',
      claim: '昨日最高板票今日全部跌停/大跌，说明高位接力断档，当日不开仓。',
      result: c3Result,
      verdict: c3Verdict,
      note: '崩盘口径：最高板票 D1 收盘 ≤ 昨收 ×0.91；全部最高板票崩盘记为 highCrashDay。缺 K 线的最高板不计入分母。',
    },
  ],
};
fs.writeFileSync(OUT, JSON.stringify(out, null, 1), 'utf8');

const p = s => (!s || !s.n) ? '无样本' : `n=${s.n} 均值${s.mean}% 胜率${s.winRate}% t=${s.t}`;
console.log('=== 队列', mainAll.length, '笔（主板非ST），', dayCount, '日 ===');
console.log('\n[C5] 年线可达样本', c5Result.eligible.n, '缺历史', c5Result.eligible.missing);
console.log('  near250  ', p(c5Result.near250.open), '| close', p(c5Result.near250.close));
console.log('  firstCross', p(c5Result.firstCross.open), '| close', p(c5Result.firstCross.close));
console.log('  rest     ', p(c5Result.rest.open), '| close', p(c5Result.rest.close));
console.log('  verdict', c5Verdict);
console.log('\n[C3] 高标崩盘日', c3Result.crashDays, '/', c3Result.totalDays, '日');
console.log('  crashDay ', p(c3Result.crashDay.open), '| close', p(c3Result.crashDay.close));
console.log('  normalDay', p(c3Result.normalDay.open), '| close', p(c3Result.normalDay.close));
console.log('  verdict', c3Verdict);
console.log('\n已写入', OUT);
