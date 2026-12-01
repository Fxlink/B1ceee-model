// P0 剩余回测（第31节）：①R34 审美三滤 ②R42 加速再加速
// 口径与 kb_validate_finalnet.js 完全一致：main && !st && buyable，D 涨停日 → D1 开盘价买 → D2 开盘卖，扣 0.15%
// 只读样本与回测输入，不改引擎、不进评分
const fs = require('fs');
const path = require('path');
const S = require(path.join(__dirname, '..', 'data', 'kb-samples.json'));
const rows = S.rows || [];
const BT = require(path.join(__dirname, '..', 'data', 'dragon-backtest-input.json'));
const base = rows.filter(r => r.main && !r.st && r.buyable);

const stat = (arr) => {
  const n = arr.length;
  if (!n) return { n: 0, mean: null, win: null, t: null };
  const m = arr.reduce((a, b) => a + b.ret, 0) / n;
  const sd = Math.sqrt(arr.reduce((a, b) => a + (b.ret - m) ** 2, 0) / Math.max(1, n - 1));
  const win = arr.filter(r => r.ret > 0).length / n * 100;
  return { n, mean: +m.toFixed(3), win: +win.toFixed(1), t: sd > 0 ? +((m / (sd / Math.sqrt(n)))).toFixed(2) : null };
};
const boot = (arr, iters = 3000) => {
  if (arr.length < 2) return null;
  const means = [];
  for (let i = 0; i < iters; i++) {
    let s = 0;
    for (let j = 0; j < arr.length; j++) s += arr[Math.floor(Math.random() * arr.length)].ret;
    means.push(s / arr.length);
  }
  means.sort((a, b) => a - b);
  return { lo: +means[Math.floor(iters * 0.025)].toFixed(3), hi: +means[Math.floor(iters * 0.975)].toFixed(3) };
};

// ---- 每日市场结构（pools 口径）＋ K 线核按钮/反包 ----
const info = {};
for (const r of rows) {
  const d = r.D;
  if (!info[d]) info[d] = { nLimit: 0, maxBoards: 0, dist: {} };
  info[d].nLimit = Math.max(info[d].nLimit, r.limitUpCount || 0);
  info[d].maxBoards = Math.max(info[d].maxBoards, r.maxBoards || 0);
  if (r.lbcDist) for (const [k, v] of Object.entries(r.lbcDist)) info[d].dist[k] = Math.max(info[d].dist[k] || 0, v);
}
const cal = BT.calendar || [];
const K = {}, luSet = {};
for (const [code, bars] of Object.entries(BT.klines)) {
  const p = code.slice(0, 2);
  const lp = (p === '30' || p === '68') ? 0.20 : 0.10;
  const m = {};
  bars.forEach((b, i) => {
    const prevC = i > 0 ? bars[i - 1][2] : null;
    m[b[0]] = { i, isLU: prevC ? (b[2] / prevC - 1) >= lp * 0.985 : false, open: b[1] };
  });
  K[code] = { bars, m };
}
for (const d of cal) {
  const s = new Set();
  for (const [code, k] of Object.entries(K)) if (k.m[d] && k.m[d].isLU) s.add(code);
  luSet[d] = s;
}

const gate = (d, minLimit) => {
  const i = cal.indexOf(d);
  if (i < 1) return null;
  const cur = info[d], prev = info[cal[i - 1]];
  if (!cur || !prev) return null;
  let red = 0;
  const rise = cur.maxBoards > prev.maxBoards ? 1 : (cur.maxBoards === prev.maxBoards ? 0 : -1);
  if (rise < 0) red++;
  let gaps = 0;
  for (let b = 2; b <= cur.maxBoards; b++) if (!cur.dist[b]) gaps++;
  if (gaps === 1) red++;
  const prevD = cal[i - 1];
  let nuke = 0;
  for (const code of luSet[prevD]) {
    const k = K[code], e = k.m[d];
    if (!e || e.isLU) continue;
    const pc = k.bars[e.i - 1][2];
    if ((e.open / pc - 1) * 100 <= -5) nuke++;
  }
  if (nuke >= 2) red++;
  let fanbao = 0;
  if (i >= 2) {
    const d2 = cal[i - 2], d1 = cal[i - 1];
    for (const code of luSet[d2]) {
      if (luSet[d1].has(code)) continue;
      if (luSet[d].has(code)) fanbao++;
    }
  }
  if (fanbao === 0) red++;
  if (!(cur.nLimit >= minLimit)) red++;
  return { red, rise, gaps, nuke, fanbao, nLimit: cur.nLimit };
};
const cache = {};
const gOf = (d, minLimit) => {
  const key = minLimit + '|' + d;
  return cache[key] !== undefined ? cache[key] : (cache[key] = gate(d, minLimit));
};

const out = { baseline: stat(base), note: 'D 涨停日、D1 开盘价买、D2 开盘卖、扣 0.15%；口径同 kb_validate_finalnet.js' };

// ================= R34-a 审美三滤之一：分歧点成交额 =================
out.R34a_amount = {
  claim: '教材：分歧点成交额 ≤10 亿才是审美合格，>10 亿不做',
  bucket: {},
  excludeOver10: { kept: stat(base.filter(r => r.amountYi <= 10)), dropped: stat(base.filter(r => r.amountYi > 10)) },
  band5to20: { kept: stat(base.filter(r => r.amountYi >= 5 && r.amountYi <= 20)), dropped: stat(base.filter(r => r.amountYi < 5 || r.amountYi > 20)) },
  thinUnder5: { kept: stat(base.filter(r => r.amountYi >= 5)), dropped: stat(base.filter(r => r.amountYi < 5)) }
};
for (const [lo, hi] of [[0, 5], [5, 10], [10, 20], [20, 40], [40, 9999]]) {
  out.R34a_amount.bucket[lo + '~' + hi + '亿'] = stat(base.filter(r => r.amountYi >= lo && r.amountYi < hi));
}

// ================= R34-b 审美三滤之二：3 板即 18 亿市值不做 =================
const lbc3 = base.filter(r => r.lbc >= 3);
out.R34b_board3mv = {
  claim: '教材：3 板时流通市值只有 18 亿左右的不做',
  n3boardAll: lbc3.length,
  nHit: lbc3.filter(r => r.floatMvYi <= 18).length,
  hit: stat(lbc3.filter(r => r.floatMvYi <= 18)),
  rest: stat(lbc3.filter(r => r.floatMvYi > 18)),
  verdict: lbc3.filter(r => r.floatMvYi <= 18).length < 30 ? '样本不足（<30 笔），无法验证，不做硬排除' : '可判定'
};
out.R34c_floatMv = {};
for (const [lo, hi] of [[0, 20], [20, 50], [50, 100], [100, 200], [200, 9999]]) {
  out.R34c_floatMv[lo + '~' + hi + '亿'] = stat(base.filter(r => r.floatMvYi >= lo && r.floatMvYi < hi));
}

// ================= R42 加速再加速＝无埋点 =================
// firstTime 为分钟数（570=9:30）；「连板 + 9:40 前封死」= 第二个板是加速/一字
out.R42_accel = {
  claim: '教材：连续两板且第二个是加速/一字 → 没有超预期，不给买点',
  hit: stat(base.filter(r => r.lbc >= 2 && r.firstTime <= 580)),
  rest: stat(base.filter(r => r.lbc >= 2 && r.firstTime > 580)),
  lbc1Early: stat(base.filter(r => r.lbc === 1 && r.firstTime <= 580)),
  sealTimeBucket: {}
};
for (const [lo, hi, label] of [[0, 570, '≤9:30'], [570, 580, '9:30–9:40'], [580, 600, '9:40–10:00'], [600, 660, '10:00–11:00'], [660, 900, '11:00–15:00']]) {
  out.R42_accel.sealTimeBucket[label] = stat(base.filter(r => r.firstTime >= lo && r.firstTime < hi));
}

// ================= 放进闸门里复核（严格版 ≥100 / 执行版 ≥80） =================
const withGate = (minLimit) => base.map(r => ({ ...r, g: gOf(r.D1, minLimit) })).filter(r => r.g);
const B = {};
for (const minLimit of [100, 80]) {
  const G = withGate(minLimit).filter(r => r.g.red === 0);
  const days = [...new Set(G.map(r => r.D1))];
  B['≥' + minLimit] = {
    n: G.length, days: days.length,
    base: { ...stat(G), bootCI: boot(G) },
    only1to2: stat(G.filter(r => r.lbc === 1)),
    amount5to20: stat(G.filter(r => r.amountYi >= 5 && r.amountYi <= 20)),
    dropAmountOver20: stat(G.filter(r => r.amountYi <= 20)),
    dropAccel: stat(G.filter(r => !(r.lbc >= 2 && r.firstTime <= 580))),
    only1to2_5to20: stat(G.filter(r => r.lbc === 1 && r.amountYi >= 5 && r.amountYi <= 20))
  };
}
out.gateLayers = B;

// 闸门天数与最长空仓（全历法日，不只是有样本的日子）
const streak = (minLimit) => {
  const greens = cal.filter(d => { const g = gOf(d, minLimit); return g && g.red === 0; }).map(d => d);
  let cur = 0, max = 0, from = '', to = '', start = '';
  for (const d of cal) {
    const g = gOf(d, minLimit);
    if (!g) continue;
    if (g.red !== 0) { if (cur === 0) start = d; cur++; if (cur > max) { max = cur; from = start; to = d; } } else cur = 0;
  }
  return { greenDays: greens.length, calendarDays: cal.length, maxNoTradeStreak: max, from, to };
};
out.gateDays = { '≥100': streak(100), '≥80': streak(80) };

// 阈值重算表：统一口径（其余 4 项全过 + 家数 ≥ 阈值），把第 30.2 节的三档重新算一遍
out.thresholdTable = {};
for (const th of [50, 60, 70, 80, 90, 100]) {
  const G = withGate(th).filter(r => r.g.red === 0);
  out.thresholdTable['≥' + th] = { ...stat(G), days: [...new Set(G.map(r => r.D1))].length, ...streak(th) };
}

// 稳健性：成交额 5–20 亿这条在别的闸门档、在时间对半切里还成立吗
const G70 = withGate(70).filter(r => r.g.red === 0);
const dates = [...new Set(withGate(70).map(r => r.D1))].sort();
const mid = dates[Math.floor(dates.length / 2)];
out.robust = {
  gate70: { base: stat(G70), band5to20: stat(G70.filter(r => r.amountYi >= 5 && r.amountYi <= 20)), outOfBand: stat(G70.filter(r => r.amountYi < 5 || r.amountYi > 20)) },
  bandSplitHalf: {
    midDate: mid,
    first: { inBand: stat(base.filter(r => (r.amountYi >= 5 && r.amountYi <= 20) && r.D1 < mid)), outBand: stat(base.filter(r => !(r.amountYi >= 5 && r.amountYi <= 20) && r.D1 < mid)) },
    second: { inBand: stat(base.filter(r => (r.amountYi >= 5 && r.amountYi <= 20) && r.D1 >= mid)), outBand: stat(base.filter(r => !(r.amountYi >= 5 && r.amountYi <= 20) && r.D1 >= mid)) }
  },
  accelInGate70: { hit: stat(G70.filter(r => r.lbc >= 2 && r.firstTime <= 580)), rest: stat(G70.filter(r => !(r.lbc >= 2 && r.firstTime <= 580))) }
};

const p = path.join(__dirname, '..', 'data', 'kb-aesthetic-validation.json');
fs.writeFileSync(p, JSON.stringify(out, null, 1));
console.log('written', p);
console.log('baseline', JSON.stringify(out.baseline));
console.log('R34a bucket', JSON.stringify(out.R34a_amount.bucket));
console.log('R34a over10', JSON.stringify(out.R34a_amount.excludeOver10));
console.log('R34a band5-20', JSON.stringify(out.R34a_amount.band5to20));
console.log('R34b', JSON.stringify(out.R34b_board3mv));
console.log('R34c', JSON.stringify(out.R34c_floatMv));
console.log('R42', JSON.stringify(out.R42_accel));
console.log('gate ≥100', JSON.stringify(B['≥100']));
console.log('gate ≥80', JSON.stringify(B['≥80']));
console.log('gateDays', JSON.stringify(out.gateDays));
