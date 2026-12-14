/**
 * eval_style_gate.js —— 市场风格门槛对照
 * 输入：data/xiaobing-learning-t1-rows.json
 * 输出：data/xiaobing-style-gate-summary.json
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const rows = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'xiaobing-learning-t1-rows.json'), 'utf8'));

const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
const pct = v => +(v * 100).toFixed(1);

function stats(list) {
  const v = list.map(r => r.retPlan).filter(x => isFinite(x));
  if (!v.length) return { n: 0, win: null, avg: null };
  return { n: v.length, win: pct(v.filter(x => x > 0).length / v.length), avg: +mean(v).toFixed(2) };
}

const mid = rows[Math.floor(rows.length / 2)].D;
const base = r => r.score >= 77 && r.lbc >= 2 && r.floatMvYi >= 50;
const rules = [
  ['base', base],
  ['limitUp>=45', r => base(r) && r.limitUpCount >= 45],
  ['limitUp>=60', r => base(r) && r.limitUpCount >= 60],
  ['maxBoards>=4', r => base(r) && r.maxBoards >= 4],
  ['maxBoards>=5', r => base(r) && r.maxBoards >= 5],
  ['limitUp>=45 & maxBoards>=4', r => base(r) && r.limitUpCount >= 45 && r.maxBoards >= 4],
  ['limitUp>=60 & maxBoards>=4', r => base(r) && r.limitUpCount >= 60 && r.maxBoards >= 4]
];
const bins = [
  ['涨停<45', r => r.limitUpCount < 45],
  ['涨停45-79', r => r.limitUpCount >= 45 && r.limitUpCount < 80],
  ['涨停>=80', r => r.limitUpCount >= 80],
  ['最高板<=3', r => r.maxBoards <= 3],
  ['最高板=4', r => r.maxBoards === 4],
  ['最高板=5', r => r.maxBoards === 5],
  ['最高板>=6', r => r.maxBoards >= 6],
  ['指数上行', r => r.regime != null && r.regime > 0],
  ['指数下行', r => r.regime != null && r.regime <= 0]
];

const out = { generatedAt: new Date().toISOString(), midDate: mid, rules: {}, bins: {}, keptVsAvoided: {} };
console.log('规则\t全样本 n/胜率/均值\t样本内 n/胜率/均值\t样本外 n/胜率/均值');
for (const [name, fn] of rules) {
  const all = stats(rows.filter(fn));
  const inn = stats(rows.filter(r => r.D < mid && fn(r)));
  const outS = stats(rows.filter(r => r.D >= mid && fn(r)));
  out.rules[name] = { all, in: inn, out: outS };
  console.log(name + '\t' + [all.n, all.win, all.avg].join('/') + '\t' + [inn.n, inn.win, inn.avg].join('/') + '\t' + [outS.n, outS.win, outS.avg].join('/'));
}

console.log('\n风格门槛：保留 vs 剔除\t保留 n/胜率/均值\t剔除 n/胜率/均值');
const allow = r => r.limitUpCount >= 45 && r.maxBoards >= 4;
const keptCases = [
  ['全部可执行', () => true],
  ['S代理+市值50', r => r.score >= 77 && r.lbc >= 2 && r.floatMvYi >= 50],
  ['S代理+市值60', r => r.score >= 77 && r.lbc >= 2 && r.floatMvYi >= 60]
];
for (const [name, fn] of keptCases) {
  const kept = stats(rows.filter(r => fn(r) && allow(r)));
  const avoided = stats(rows.filter(r => fn(r) && !allow(r)));
  out.keptVsAvoided[name] = { kept, avoided };
  console.log(name + '\t' + [kept.n, kept.win, kept.avg].join('/') + '\t' + [avoided.n, avoided.win, avoided.avg].join('/'));
}

console.log('\n温度分档（S代理+市值≥50亿）\t n/胜率/均值');
for (const [name, fn] of bins) {
  const s = stats(rows.filter(r => base(r) && fn(r)));
  out.bins[name] = s;
  console.log(name + '\t' + [s.n, s.win, s.avg].join('/'));
}

fs.writeFileSync(path.join(ROOT, 'data', 'xiaobing-style-gate-summary.json'), JSON.stringify(out, null, 2));
console.log('\nwritten data/xiaobing-style-gate-summary.json');
