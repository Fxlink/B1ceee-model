/* 小冰学习层 · 候选规则网格与回撤（研究脚本） */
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
  return { n: vals.length, winRate: pct(vals.filter(v => v > 0).length / vals.length), avg: +mean(vals).toFixed(2) };
}
function risk(list) {
  const byDay = {};
  for (const r of list) (byDay[r.D] || (byDay[r.D] = [])).push(r);
  const daily = Object.keys(byDay).sort().map(d => byDay[d].sort((a, b) => b.score - a.score || b.lbc - a.lbc || a.code.localeCompare(b.code))[0]);
  let eq = 100, peak = 100, mdd = 0, streak = 0, maxStreak = 0;
  for (const r of daily) {
    eq *= 1 + r.retPlan / 100;
    peak = Math.max(peak, eq);
    mdd = Math.min(mdd, (eq / peak - 1) * 100);
    if (r.retPlan <= 0) { streak++; maxStreak = Math.max(maxStreak, streak); } else streak = 0;
  }
  return { n: daily.length, end: +eq.toFixed(1), mdd: +mdd.toFixed(1), maxLoseStreak: maxStreak };
}

const mid = rows[Math.floor(rows.length / 2)].D;
const inRows = rows.filter(r => r.D < mid), outRows = rows.filter(r => r.D >= mid);

const variants = [];
for (const sc of [75, 76, 77, 78]) {
  for (const lb of [2, 3]) {
    for (const mv of [0, 30, 50, 80, 100]) {
      const rule = r => r.score >= sc && r.lbc >= lb && r.floatMvYi >= mv;
      const all = rows.filter(rule), i = inRows.filter(rule), o = outRows.filter(rule);
      const a = stat(all), si = stat(i), so = stat(o);
      if (!a.n) continue;
      variants.push({ name: `s>=${sc} lb>=${lb} mv>=${mv}`, all: a, in: si, out: so, close: stat(all, 'retClose'), risk: risk(all) });
    }
  }
}
// 按样本外胜率排序，样本外 n>=10
variants.filter(v => v.out.n >= 10).sort((a, b) => b.out.winRate - a.out.winRate).slice(0, 20)
  .forEach(v => console.log(v.name, JSON.stringify(v)));

console.log('\n-- s76 lb2 mv50 --');
const best = rows.filter(r => r.score >= 76 && r.lbc >= 2 && r.floatMvYi >= 50);
console.log('all', JSON.stringify(stat(best)), 'close', JSON.stringify(stat(best, 'retClose')), 'd1', JSON.stringify(stat(best, 'retD1')));
console.log('risk', JSON.stringify(risk(best)));
const byMonth = {};
for (const r of best) (byMonth[r.D.slice(0, 6)] || (byMonth[r.D.slice(0, 6)] = [])).push(r);
for (const k of Object.keys(byMonth).sort()) console.log(k, JSON.stringify(stat(byMonth[k])));
