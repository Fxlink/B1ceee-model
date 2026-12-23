/* ============================================================================
 * 卖点两层口径对照回测
 * ----------------------------------------------------------------------------
 * 背景：账本层（auto_track_once.js settleLedger）按各派纪律止损退出；
 *       评分/回测层（live.js settleTrade）统一到固定出口（次日开盘 / 次日收盘）。
 *       同一只票两套成绩单长期对不上，需要在同一批样本上量化两套口径的差异。
 *
 * 样本口径（与 research_learning_rows.js 完全一致，保证可复算）：
 *   主板 main && !st && AUCTION.scoreItem 判定 buyable；T+1；双边成本 0.15%。
 *   买入价 = D1 开盘价；K 线来自 data/xiaobing-learning-input.json（PG daily_bars 骨架）。
 *
 * 模拟的卖出口径（日 K 近似，限制见报告 caveat）：
 *   open       评分层现行：D2 开盘卖
 *   close      评分层尾盘：D2 收盘卖
 *   lxs        龙行刺：固定 4% 止损（buy*0.96），D2 触损按止损价，否则 D2 开盘走
 *   queen      周期女王：破 D1 最低价示弱即走（按 D1 低点价），兜底 -5%；否则 D2 收盘卖
 *   zhuangzhu  庄主：兜底 -8%；D2 收盘破 D1 低点记弱，D3 开盘走；否则 D2 收盘卖
 *   xiaobing   小冰同学：按引擎 planStop（≈买价*0.965）触损即走；否则 D2 收盘卖
 *
 * 用法：node server/eval_sell_caliber.js
 * 输出：data/kb-sell-caliber-comparison.json
 * ========================================================================== */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const INPUT = path.join(ROOT, 'data', 'xiaobing-learning-input.json');
const OUT = path.join(ROOT, 'data', 'kb-sell-caliber-comparison.json');
const COST = 0.0015;

function loadAuction() {
  const sb = {
    console, Math, JSON, Number, String, Array, Object, Date,
    isFinite, isNaN, parseFloat, parseInt,
  };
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
function isMainBoard(code) { const p = String(code).slice(0, 2); return p === '60' || p === '00'; }
const isST = name => /ST/i.test(name || '');

/** 单笔模拟：返回各口径毛收益（小数，未扣成本）与触发标记 */
function simulate(kd, i1, buy, stop, lu) {
  const d1 = kd.bars[i1];
  const d2 = kd.bars[i1 + 1];
  const d3 = kd.bars[i1 + 2];
  const o1 = d1[1], c1 = d1[2], h1 = d1[3], l1 = d1[4];
  const res = { hitStop: false, breakLow: false, weakNextOpen: false, exitPx: null };
  if (!d2) return res;

  // 评分层两个固定出口（毛收益）
  res.open = d2[1] / buy - 1;
  res.close = d2[2] / buy - 1;

  // 龙行刺 4% 固定止损
  const stopLxs = r2(buy * 0.96);
  res.lxs = d2[4] <= stopLxs + 1e-9 ? stopLxs / buy - 1 : d2[1] / buy - 1;
  res.lxsTrigger = d2[4] <= stopLxs + 1e-9;

  // 周期女王：破 D1 低点示弱即走；兜底 -5%（无低点参考时）
  const guardQ = r2(buy * 0.95);
  if (l1 > 0) {
    res.queen = d2[4] < l1 ? l1 / buy - 1 : d2[2] / buy - 1;
    res.queenTrigger = d2[4] < l1;
  } else {
    res.queen = d2[4] <= guardQ + 1e-9 ? guardQ / buy - 1 : d2[2] / buy - 1;
    res.queenTrigger = d2[4] <= guardQ + 1e-9;
  }

  // 庄主：兜底 -8%；收盘破 D1 低点 → D3 开盘走；否则 D2 收盘卖
  const guardZ = r2(buy * 0.92);
  let zPx;
  if (d2[4] <= guardZ + 1e-9) zPx = guardZ;
  else if (l1 > 0 && d2[2] < l1) { res.weakNextOpen = true; zPx = d3 && d3[1] > 0 ? d3[1] : d2[2]; }
  else zPx = d2[2];
  res.zhuangzhu = zPx / buy - 1;
  res.zhuangzhuTrigger = d2[4] <= guardZ + 1e-9 || (l1 > 0 && d2[2] < l1);

  // 小冰同学：引擎 planStop 触损即走；否则 D2 收盘卖
  res.xiaobing = d2[4] <= stop + 1e-9 ? stop / buy - 1 : d2[2] / buy - 1;
  res.xiaobingTrigger = d2[4] <= stop + 1e-9;

  res.hitStop = l1 <= stop + 1e-9;
  res.touchLu = h1 >= lu - 1e-6;
  res.sealLu = c1 >= lu - 1e-6;
  return res;
}

/* ---------- 统计工具 ---------- */
function mean(v) { return v.reduce((s, x) => s + x, 0) / v.length; }
function stats(vals) {
  if (!vals.length) return { n: 0 };
  const a = vals.slice().sort((x, y) => x - y);
  const meanV = mean(a);
  const wins = a.filter(v => v > 0);
  const sd = Math.sqrt(a.reduce((s, v) => s + (v - meanV) ** 2, 0) / a.length);
  return {
    n: a.length,
    mean: +(meanV * 100).toFixed(3),
    median: +(a[Math.floor((a.length - 1) / 2)] * 100).toFixed(3),
    winRate: +(wins.length / a.length * 100).toFixed(1),
    t: sd > 0 ? +(meanV / (sd / Math.sqrt(a.length))).toFixed(2) : null,
  };
}
/** 配对差：scenario - baseline，同一样本上比较 */
function paired(scen, base) {
  const d = [];
  for (let i = 0; i < scen.length; i++) {
    if (scen[i] == null || base[i] == null || !isFinite(scen[i]) || !isFinite(base[i])) continue;
    d.push(scen[i] - base[i]);
  }
  if (!d.length) return { n: 0 };
  const meanD = mean(d);
  const sd = Math.sqrt(d.reduce((s, v) => s + (v - meanD) ** 2, 0) / d.length);
  const better = d.filter(x => x > 0).length;
  return {
    n: d.length,
    meanDelta: +(meanD * 100).toFixed(3),
    medianDelta: +(d.slice().sort((x, y) => x - y)[Math.floor((d.length - 1) / 2)] * 100).toFixed(3),
    scenarioBetterPct: +(better / d.length * 100).toFixed(1),
    pairedT: sd > 0 ? +(meanD / (sd / Math.sqrt(d.length))).toFixed(2) : null,
  };
}

const SCEN = ['open', 'close', 'lxs', 'queen', 'zhuangzhu', 'xiaobing'];
const rows = [];
const skip = {};
let dayCount = 0;

for (const D of signalDates) {
  const D1 = nextDate[D];
  if (!D1) continue;
  const recs = raw.pools[D] || [];
  if (!recs.length) continue;
  dayCount++;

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
      amRatio: null, aucTurn: null, bidRatio: null,
      floatMv: num(x.floatMv), ystatus: 'limit_up', lbc: num(x.lbc),
      sealFund: num(x.sealFund), amount: num(x.amountEst) || num(x.amount),
      breakCount: num(x.breakCount), firstTime: x.firstTime, sector: null, sectorCount: 0,
    };
    const sc = AUCTION.scoreItem(it, { mode: 'replay' });
    if (!sc.buyable) { skip.unbuyable = (skip.unbuyable || 0) + 1; continue; }

    const stop = (preClose * 1.001 < open * 0.995)
      ? Math.max(r2(preClose * 1.001), r2(open * 0.965))
      : r2(open * 0.965);
    if (stop >= open) { skip.stopAboveBuy = (skip.stopAboveBuy || 0) + 1; continue; }

    const sim = simulate(kd, i1, open, stop, lu);
    rows.push({
      D, D1, code, name: x.name,
      main: isMainBoard(code), st: isST(x.name),
      score: sc.score, grade: sc.grade, gap: +gap.toFixed(2), lbc: num(x.lbc),
      ...sim,
    });
  }
}

function cohort(rs) { return rs.filter(r => r.main && !r.st); }
const mainAll = cohort(rows);

function scenarioSeries(rs, key) {
  return rs.map(r => (r[key] == null || !isFinite(r[key])) ? null : r[key] - COST);
}

const summary = {
  generatedAt: new Date().toISOString().slice(0, 19).replace('T', ' '),
  window: { from: signalDates[0], to: signalDates[signalDates.length - 1], days: dayCount },
  cost: COST,
  caveat: [
    '日 K 骨架只能还原 open/close/high/low，无法看到盘中分时顺序；止损单按止损价成交，未计跳空滑点。',
    '各派别规则在同一批可买样本上分别模拟，不等于实盘按账户归属成交；实盘账本的分账户样本量另计。',
    '女王/庄主「破买入日低点」用 D1 最低价作参考，与实盘逐笔现价判定存在近似；缺 D2/D3 K 线的样本该口径记 null。',
  ],
  universe: { executable: rows.length, mainNonST: mainAll.length, skip },
  overall: {},
  byGrade: {},
  triggerBreakdown: {},
};

// 总体：各口径 + 对 close / open 的配对差
for (const rsName of ['executable', 'mainNonST']) {
  const rs = rsName === 'executable' ? rows : mainAll;
  const block = { scenarios: {}, pairedVs: {} };
  for (const key of SCEN) {
    block.scenarios[key] = stats(scenarioSeries(rs, key));
  }
  const closeS = scenarioSeries(rs, 'close');
  const openS = scenarioSeries(rs, 'open');
  for (const key of SCEN) {
    const s = scenarioSeries(rs, key);
    block.pairedVs[key + '_vs_close'] = paired(s, closeS);
    block.pairedVs[key + '_vs_open'] = paired(s, openS);
  }
  summary.overall[rsName] = block;
}

// 分档（主板非ST）
for (const g of ['S', 'A', 'B', 'C', 'D']) {
  const rs = mainAll.filter(r => r.grade === g);
  if (!rs.length) continue;
  const block = { scenarios: {}, pairedVs: {} };
  for (const key of SCEN) block.scenarios[key] = stats(scenarioSeries(rs, key));
  const closeS = scenarioSeries(rs, 'close');
  for (const key of SCEN) block.pairedVs[key + '_vs_close'] = paired(scenarioSeries(rs, key), closeS);
  summary.byGrade[g] = block;
}

// 触发拆解：止损触发子集上，止损口径 vs 持有到收盘，谁更好（counterfactual）
for (const key of ['lxs', 'queen', 'zhuangzhu', 'xiaobing']) {
  const trig = mainAll.filter(r => r[key + 'Trigger']);
  const non = mainAll.filter(r => !r[key + 'Trigger']);
  const pick = rs => scenarioSeries(rs, key);
  const closeOf = rs => scenarioSeries(rs, 'close');
  summary.triggerBreakdown[key] = {
    triggerN: trig.length,
    triggerPct: +(trig.length / mainAll.length * 100).toFixed(1),
    triggerStop: stats(pick(trig)),
    triggerCounterfactualClose: stats(closeOf(trig)),
    nonTrigger: stats(pick(non)),
    nonTriggerClose: stats(closeOf(non)),
  };
}

fs.writeFileSync(OUT, JSON.stringify(summary, null, 1), 'utf8');

/* ---------- 控制台 ---------- */
const fmt = s => (!s || !s.n) ? '无样本'
  : `n=${s.n} 均值${String(s.mean).padStart(8)}% 胜率${String(s.winRate).padStart(6)}% t=${s.t}`;

console.log('=== 窗口', summary.window.from, '~', summary.window.to, dayCount, '日 ===');
console.log('样本', JSON.stringify(summary.universe));
console.log('\n--- 总体（主板非ST，扣 0.15%）---');
const ov = summary.overall.mainNonST;
for (const key of SCEN) console.log(key.padEnd(10), fmt(ov.scenarios[key]));
console.log('\n--- 各口径 vs 收盘卖（配对差 pct，正=止损口径更优）---');
for (const key of SCEN) {
  const p = ov.pairedVs[key + '_vs_close'];
  console.log(key.padEnd(10), `n=${p.n} 差${String(p.meanDelta).padStart(8)} 优于占比${p.scenarioBetterPct}% t=${p.pairedT}`);
}
console.log('\n--- 触发拆解（触发子集：止损口径 vs 持有收盘）---');
for (const key of ['lxs', 'queen', 'zhuangzhu', 'xiaobing']) {
  const t = summary.triggerBreakdown[key];
  console.log(`${key.padEnd(10)} 触发${t.triggerN}笔(${t.triggerPct}%) 止损均${t.triggerStop.mean}% 反事实收盘均${t.triggerCounterfactualClose.mean}% 未触发均${t.nonTrigger.mean}%`);
}
console.log('\n结果已写入', OUT);
