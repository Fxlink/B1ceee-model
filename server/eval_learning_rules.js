/* 小冰学习层 · 第一轮缩池/重排对照评估
 * 只读 data/xiaobing-learning-t1-rows.json，属于研究脚本，不参与线上。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const rows = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'xiaobing-learning-t1-rows.json'), 'utf8'));

const pct = v => +(v * 100).toFixed(1);
const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
const sd = a => {
  const m = mean(a);
  return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / a.length);
};

function stat(list, field = 'retPlan') {
  const vals = list.map(r => r[field]).filter(v => v != null && isFinite(v));
  if (!vals.length) return { n: 0, winRate: null, avg: null, t: null };
  const wins = vals.filter(v => v > 0).length;
  return {
    n: vals.length,
    winRate: pct(wins / vals.length),
    avg: +mean(vals).toFixed(2),
    t: vals.length > 1 ? +(mean(vals) / (sd(vals) / Math.sqrt(vals.length))).toFixed(2) : null,
  };
}

const mid = rows[Math.floor(rows.length / 2)].D;
const inRows = rows.filter(r => r.D < mid);
const outRows = rows.filter(r => r.D >= mid);

const rules = [
  ['基线：全部可执行', r => true],
  ['评分 >= 75', r => r.score >= 75],
  ['评分 >= 78', r => r.score >= 78],
  ['评分 >= 80', r => r.score >= 80],
  ['连板 >= 3', r => r.lbc >= 3],
  ['连板 >= 4', r => r.lbc >= 4],
  ['连板 >= 5', r => r.lbc >= 5],
  ['评分>=78 且 连板>=3', r => r.score >= 78 && r.lbc >= 3],
  ['评分>=78 且 连板>=4', r => r.score >= 78 && r.lbc >= 4],
  ['评分>=75 且 连板>=4', r => r.score >= 75 && r.lbc >= 4],
  ['评分>=80 且 连板>=3', r => r.score >= 80 && r.lbc >= 3],
  ['评分>=80 且 连板>=4', r => r.score >= 80 && r.lbc >= 4],
  ['评分>=78 且 开板>=1', r => r.score >= 78 && r.breakCount >= 1],
  ['评分>=78 且 开板>=1 且 连板>=3', r => r.score >= 78 && r.breakCount >= 1 && r.lbc >= 3],
  ['评分>=78 且 成交额 5-20亿', r => r.score >= 78 && r.amountYi >= 5 && r.amountYi <= 20],
  ['评分>=78 且 流通市值>=50亿', r => r.score >= 78 && r.floatMvYi >= 50],
  ['评分>=78 且 高开 3-5%', r => r.score >= 78 && r.gap >= 3 && r.gap <= 5],
  ['高开 5-6%', r => r.gap >= 5 && r.gap <= 6],
  ['高开 5-6% 且 连板>=3', r => r.gap >= 5 && r.gap <= 6 && r.lbc >= 3],
  ['指数环境向下 且 评分>=78', r => r.regime != null && r.regime <= 0 && r.score >= 78],
];

console.log('mid', mid, 'in', inRows.length, 'out', outRows.length);
console.log('\n规则\t全样本n\t胜率\t均值\tt\t样本内n\t样本内胜率\t样本外n\t样本外胜率');
for (const [name, fn] of rules) {
  const all = rows.filter(fn);
  const i = inRows.filter(fn);
  const o = outRows.filter(fn);
  const a = stat(all), si = stat(i), so = stat(o);
  console.log([name, a.n, a.winRate, a.avg, a.t, si.n, si.winRate, so.n, so.winRate].join('\t'));
}

// 按评分/连板组合，输出样本外胜率最高的前 20 组（n>=10）
const combos = [];
for (let sc = 70; sc <= 80; sc += 2) {
  for (let lb = 1; lb <= 5; lb++) {
    for (let bc = 0; bc <= 1; bc++) {
      const fn = r => r.score >= sc && r.lbc >= lb && r.breakCount >= bc;
      const o = outRows.filter(fn);
      if (o.length < 10) continue;
      const so = stat(o), sa = stat(rows.filter(fn));
      combos.push({ rule: `score>=${sc} & lbc>=${lb} & break>=${bc}`, out: so, all: sa });
    }
  }
}
combos.sort((a, b) => (b.out.winRate || 0) - (a.out.winRate || 0));
console.log('\n样本外胜率前 15（n>=10）：');
combos.slice(0, 15).forEach(x => console.log(
  `${x.rule}\t全n=${x.all.n} 全胜率=${x.all.winRate}% 全均值=${x.all.avg}%\tOUT n=${x.out.n} 胜率=${x.out.winRate}% 均值=${x.out.avg}%`
));
