/* 小冰学习层 · 候选规则细节评估（研究脚本，不参与线上） */
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const rows = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'xiaobing-learning-t1-rows.json'), 'utf8'));

const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
const sd = a => { const m = mean(a); return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / a.length); };
const pct = v => +(v * 100).toFixed(1);

function stat(list, field = 'retPlan') {
  const vals = list.map(r => r[field]).filter(v => v != null && isFinite(v));
  if (!vals.length) return { n: 0 };
  const wins = vals.filter(v => v > 0).length;
  return {
    n: vals.length,
    winRate: pct(wins / vals.length),
    avg: +mean(vals).toFixed(2),
    t: vals.length > 1 ? +(mean(vals) / (sd(vals) / Math.sqrt(vals.length))).toFixed(2) : null,
    maxWin: +Math.max(...vals).toFixed(2),
    maxLoss: +Math.min(...vals).toFixed(2),
  };
}

const RULES = {
  base: r => true,
  s76l2: r => r.score >= 76 && r.lbc >= 2,
  s75l2: r => r.score >= 75 && r.lbc >= 2,
  s77l2: r => r.score >= 77 && r.lbc >= 2,
  s78l2: r => r.score >= 78 && r.lbc >= 2,
  s76l3: r => r.score >= 76 && r.lbc >= 3,
  s76l2_mv50: r => r.score >= 76 && r.lbc >= 2 && r.floatMvYi >= 50,
  s76l2_amt5_20: r => r.score >= 76 && r.lbc >= 2 && r.amountYi >= 5 && r.amountYi <= 20,
  s76l2_down: r => r.score >= 76 && r.lbc >= 2 && r.regime != null && r.regime <= 0,
  s80: r => r.score >= 80,
  l4: r => r.lbc >= 4,
};

const mid = rows[Math.floor(rows.length / 2)].D;
const inRows = rows.filter(r => r.D < mid);
const outRows = rows.filter(r => r.D >= mid);

console.log('mid', mid);
for (const [name, fn] of Object.entries(RULES)) {
  const all = rows.filter(fn), i = inRows.filter(fn), o = outRows.filter(fn);
  const a = stat(all), si = stat(i), so = stat(o);
  console.log(name, JSON.stringify({ all: a, in: si, out: so, close: stat(all, 'retClose'), d1: stat(all, 'retD1') }));
}

// s76l2 逐月与滚动 60 日
const cand = rows.filter(RULES.s76l2).sort((a, b) => a.D.localeCompare(b.D));
const byMonth = {};
for (const r of cand) {
  const k = r.D.slice(0, 6);
  (byMonth[k] || (byMonth[k] = [])).push(r.retPlan);
}
console.log('\nby month s76l2');
for (const k of Object.keys(byMonth)) console.log(k, JSON.stringify(stat(byMonth[k].map(v => ({ retPlan: v }))), null, 0));

// 逐日只做 1 只（候选内按 score 降序、再按 lbc 降序）
const byDay = {};
for (const r of cand) (byDay[r.D] || (byDay[r.D] = [])).push(r);
const daily = Object.keys(byDay).sort().map(d => {
  const arr = byDay[d].sort((a, b) => b.score - a.score || b.lbc - a.lbc || a.code.localeCompare(b.code));
  return arr[0];
});
console.log('\none per day', JSON.stringify(stat(daily)));

// 权益与回撤（逐日一笔，等权，收益按 retPlan% 复利）
let eq = 100, peak = 100, mdd = 0;
const curve = [];
for (const r of daily) {
  eq *= 1 + r.retPlan / 100;
  peak = Math.max(peak, eq);
  mdd = Math.min(mdd, (eq / peak - 1) * 100);
  curve.push({ D: r.D, eq: +eq.toFixed(2), ret: r.retPlan, code: r.code, name: r.name });
}
console.log('equity', JSON.stringify({ n: daily.length, end: +eq.toFixed(2), mdd: +mdd.toFixed(2) }));
console.log('last curve', JSON.stringify(curve.slice(-5)));

// 连亏
let streak = 0, maxStreak = 0;
for (const r of daily) { if (r.retPlan <= 0) { streak++; maxStreak = Math.max(maxStreak, streak); } else streak = 0; }
console.log('maxLoseStreak', maxStreak);
