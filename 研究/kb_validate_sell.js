// R35 卖点体系四条件本机验证（2026-12-01）
// 教材出处：龙行刺体系学习总纲 第六层「卖点」表
//   1. 缩量加速即卖（1205）   2. 补涨炸板即卖（0104）
//   3. 被卡位即离场（1214）   4. 破 5 日线清仓（1018/1026）
// 口径沿用 kb_validate_turnover_mid.js：base=可买主板非ST 1239 笔，ret=次日开盘卖（扣0.15%）
// 判定门槛：n>=100 且 |t|>=1.6 才许说有效/反向
const fs = require('fs');
const path = require('path');
const S = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'kb-samples.json'), 'utf8'));
const rows = S.rows || S;
const base = rows.filter(r => r.main && !r.st && r.buyable);

const BR = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'dragon-backtest-input.json'), 'utf8'));
const KL = BR.klines;
const idxCache = {};
const dmap = (code) => {
  if (idxCache[code]) return idxCache[code];
  const a = KL[code];
  if (!a) return (idxCache[code] = null);
  const m = new Map();
  for (let i = 0; i < a.length; i++) m.set(a[i][0], i);
  return (idxCache[code] = m);
};
// bar = [date, open, close, high, low, volume, amount]
const barOn = (code, date) => {
  const m = dmap(code);
  if (!m) return null;
  const i = m.get(date);
  return i === undefined ? null : { i, b: KL[code][i] };
};
const barAt = (code, i) => (KL[code] && KL[code][i]) ? KL[code][i] : null;

const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
const sd = a => {
  const m = mean(a);
  return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / Math.max(1, a.length - 1));
};
const stat = (arr, pick = r => r.ret) => {
  const n = arr.length;
  if (!n) return { n: 0, mean: null, win: null, t: null };
  const vals = arr.map(pick).filter(v => v !== null && v !== undefined && Number.isFinite(v));
  if (!vals.length) return { n: 0, mean: null, win: null, t: null };
  const m = mean(vals);
  const s = sd(vals);
  const t = s ? m / (s / Math.sqrt(vals.length)) : null;
  return {
    n: vals.length,
    mean: +m.toFixed(3),
    win: +(vals.filter(v => v > 0).length / vals.length * 100).toFixed(1),
    t: t === null ? null : +t.toFixed(2)
  };
};
// 两样本均值差检验（Welch）
const twoSample = (a, b, pick = r => r.ret) => {
  const A = a.map(pick).filter(Number.isFinite), B = b.map(pick).filter(Number.isFinite);
  if (A.length < 2 || B.length < 2) return { diff: null, t: null };
  const mA = mean(A), mB = mean(B), vA = sd(A) ** 2, vB = sd(B) ** 2;
  const se = Math.sqrt(vA / A.length + vB / B.length);
  return { diff: +(mA - mB).toFixed(3), t: se ? +((mA - mB) / se).toFixed(2) : null };
};
const verdict = (o, n, t) => (n >= 100 && Math.abs(t || 0) >= 1.6) ? '可判定' : '证据不足(n<100或|t|<1.6)';

const out = { generatedAt: new Date().toISOString().slice(0, 19).replace('T', ' '), baseline: stat(base) };

// ---------- 附加逐笔字段 ----------
let cover = 0;
for (const r of base) {
  const d = barOn(r.code, r.D);
  const d1 = barOn(r.code, r.D1);
  if (!d || !d1) continue;
  r._d = d; r._d1 = d1;
  r._prev = barAt(r.code, d.i - 1) || null;
  r._d2 = barAt(r.code, d1.i + 1) || null;
  // 5 日线（含 D1 收盘）
  const closes = [];
  for (let k = d1.i - 4; k <= d1.i; k++) { const b = barAt(r.code, k); if (b) closes.push(b[2]); }
  r._ma5 = closes.length === 5 ? mean(closes) : null;
  // 次日（卖出日）盘中收益，用于判断「开盘卖 vs 尾盘卖」
  r._d1oc = +( (d1.b[2] / d1.b[1] - 1) * 100 ).toFixed(3);
  // D1 -> D2 收盘延续
  r._d2ret = r._d2 ? +((r._d2[2] / d1.b[2] - 1) * 100).toFixed(3) : null;
  // D 日成交量相对前一日
  r._volShrink = r._prev ? +(d.b[5] / r._prev[5]).toFixed(3) : null;
  cover++;
}
out.coverage = { baseN: base.length, withBars: cover };

// ---------- ① 缩量加速即卖 ----------
// 教材：全程换手龙头出现缩量加速＝卖点 → 对 T+1 账户的可执行形态＝这类票次日「开盘就卖、不等尾盘」
const midBoard = base.filter(r => r._d1 && r.lbc >= 2);
const shrink = midBoard.filter(r => r._volShrink !== null && r._volShrink < 1);
const expand = midBoard.filter(r => r._volShrink !== null && r._volShrink >= 1);
out.r35_1_shrinkAccel = {
  rule: '连板中(lbc>=2)且当日成交量<前一日(缩量加速)',
  group: stat(shrink),
  expandGroup: stat(expand),
  openVsClose: { shrink_openSell: stat(shrink), shrink_closeSell: stat(shrink, r => (r._d1.b[2] / r._d1.b[1] - 1) * 100 - 0.15) },
  diffShrinkVsExpand: twoSample(shrink, expand),
  threshold: verdict(0, shrink.length, twoSample(shrink, expand).t),
  note: '若该组「开盘卖」明显优于「尾盘卖」，则缩量加速对 T+1 是提前兑现信号；反之则等待尾盘'
};

// ---------- ② 补涨炸板即卖 ----------
// 补涨＝当日非最高板（lbc < maxBoards）；炸板＝当日有开板（breakCount>=1）
const isBuZhang = r => r.lbc < r.maxBoards;
const isBreak = r => (r.breakCount || 0) >= 1;
const bzBreak = base.filter(r => r._d1 && isBuZhang(r) && isBreak(r));
const bzNoBreak = base.filter(r => r._d1 && isBuZhang(r) && !isBreak(r));
const leadBreak = base.filter(r => r._d1 && !isBuZhang(r) && isBreak(r));
const leadNoBreak = base.filter(r => r._d1 && !isBuZhang(r) && !isBreak(r));
out.r35_2_buZhangBreak = {
  rule: '补涨(lbc<当日最高板) 且 当日炸板(breakCount>=1)',
  group: stat(bzBreak),
  buZhangNoBreak: stat(bzNoBreak),
  leadBreak: stat(leadBreak),
  leadNoBreak: stat(leadNoBreak),
  diffVsAll: twoSample(bzBreak, base),
  threshold: verdict(0, bzBreak.length, twoSample(bzBreak, base).t),
  note: '补涨炸板组 D1 收益若显著为负，则「不格局、次日直接走」成立；若与全池无差异，则只是风险提示'
};

// ---------- ③ 被卡位即离场 ----------
out.r35_3_beikawei = {
  rule: '同题材内身位被别人卡掉（1214）',
  verdict: '无法验证',
  reason: '需要板块/题材归属字段：本机 pools 的 sector 全为 null，无法判定同题材内的身位竞争；不能用板阶或全市场排名替代（换了概念）',
  proxiesTried: '同板阶同日只数、是否当日最高板——均只反映板阶，不反映题材内卡位，故不出结论'
};

// ---------- ④ 破 5 日线清仓 ----------
const withMa = base.filter(r => r._d1 && r._ma5 !== null);
const broke = withMa.filter(r => r._d1.b[2] < r._ma5);
const held = withMa.filter(r => r._d1.b[2] >= r._ma5);
out.r35_4_ma5 = {
  rule: '持有日(D1)收盘跌破 5 日线 → 清仓（妖股不言顶，以 5 日线止盈）',
  broke: { ...stat(broke), continueToD2: stat(broke.filter(r => r._d2ret !== null), r => r._d2ret) },
  held: { ...stat(held), continueToD2: stat(held.filter(r => r._d2ret !== null), r => r._d2ret) },
  intradayIfBroke: {
    // 破线当天：开盘卖 vs 尾盘卖（T+1 账户只在这两者里选）
    openSell: stat(broke),
    closeSell: stat(broke, r => (r._d1.b[2] / r._d1.b[1] - 1) * 100 - 0.15)
  },
  diffBrokeVsHeldD2: twoSample(broke.filter(r => r._d2ret !== null), held.filter(r => r._d2ret !== null), r => r._d2ret),
  threshold: verdict(0, broke.length, twoSample(broke.filter(r => r._d2ret !== null), held.filter(r => r._d2ret !== null), r => r._d2ret).t),
  note: '核心问句：破线组继续拿到 D2 的延续收益是否为负；若为负且显著，则「破线即清」有效'
};

// ---------- ④b 可执行版：D1 开盘即跌破 5 日线 → 开盘直接卖 ----------
const openBelow = withMa.filter(r => r._d1.b[1] < r._ma5);
const openAbove = withMa.filter(r => r._d1.b[1] >= r._ma5);
out.r35_4b_ma5_atOpen = {
  rule: 'D1 开盘价 < 5 日线（开盘即知，T+1 可执行）→ 开盘直接卖',
  below: { ...stat(openBelow), closeVsOpen: stat(openBelow, r => r._d1oc), continueToD2: stat(openBelow.filter(r => r._d2ret !== null), r => r._d2ret) },
  above: { ...stat(openAbove), closeVsOpen: stat(openAbove, r => r._d1oc), continueToD2: stat(openAbove.filter(r => r._d2ret !== null), r => r._d2ret) },
  diffBelowVsAboveClose: twoSample(openBelow, openAbove, r => r._d1oc),
  threshold: verdict(0, openBelow.length, twoSample(openBelow, openAbove, r => r._d1oc).t)
};

// ---------- 分组稳定性 ----------
const byDate = arr => {
  const g = {};
  for (const r of arr) { g[r.D] = g[r.D] || []; g[r.D].push(r); }
  return Object.entries(g).map(([d, a]) => ({ D: d, n: a.length, mean: stat(a).mean })).sort((x, y) => x.D.localeCompare(y.D));
};
out.stability = {
  brokeByDate: byDate(broke).slice(0, 20),
  brokeDates: new Set(broke.map(r => r.D)).size,
  shrinkByGrade: { S: stat(shrink.filter(r => r.grade === 'S')), A: stat(shrink.filter(r => r.grade === 'A')), other: stat(shrink.filter(r => r.grade !== 'S' && r.grade !== 'A')) },
  bzBreakByGrade: { S: stat(bzBreak.filter(r => r.grade === 'S')), A: stat(bzBreak.filter(r => r.grade === 'A')), other: stat(bzBreak.filter(r => r.grade !== 'S' && r.grade !== 'A')) }
};

// ---------- ⑤ 附赠：开盘涨停后被砸开（今日已得结论的卖点含义） ----------
const openedLimit = base.filter(r => r._d1 && r._d && Math.abs(r._d.b[1] / (barAt(r.code, r._d.i - 1) ? barAt(r.code, r._d.i - 1)[2] : r._d.b[1]) - 1) * 100 > 9.5);
out.ph_r35_openLimit = stat(openedLimit);

// ---------- 落地建议 ----------
out.recommendation = {
  '可进引擎(执行)': [],
  '仅提示': [],
  '待补数据': ['被卡位(缺sector)']
};

const p = path.join(__dirname, '..', 'data', 'kb-sell-validation.json');
fs.writeFileSync(p, JSON.stringify(out, null, 1));
console.log('written', p);
console.log(JSON.stringify({
  baseline: out.baseline,
  coverage: out.coverage,
  shrink: out.r35_1_shrinkAccel,
  bzBreak: out.r35_2_buZhangBreak,
  ma5: out.r35_4_ma5
}, null, 1));
