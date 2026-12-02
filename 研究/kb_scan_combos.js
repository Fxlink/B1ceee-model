// 组合扫描：在 1239 笔可买池上找「正期望且前后半段都成立」的条件组合
// 目的：给三套单战法定门槛，避免拍脑袋。只读数据。
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const rows = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'kb-samples.json'), 'utf8')).rows || [];
const base = rows.filter(r => r.main && !r.st && r.buyable);

const stat = (arr) => {
  const n = arr.length;
  if (!n) return { n: 0, mean: null, win: null, t: null };
  const m = arr.reduce((a, b) => a + b.ret, 0) / n;
  const sd = Math.sqrt(arr.reduce((a, b) => a + (b.ret - m) ** 2, 0) / Math.max(1, n - 1));
  return { n, mean: +m.toFixed(2), win: +(arr.filter(r => r.ret > 0).length / n * 100).toFixed(1), t: +((m / (sd / Math.sqrt(n))) || 0).toFixed(2) };
};

// 每日环境
const env = {};
for (const r of rows) {
  const e = env[r.D] || (env[r.D] = { limitUp: 0, maxBoards: 0, dist: {} });
  e.limitUp = Math.max(e.limitUp, r.limitUpCount || 0);
  e.maxBoards = Math.max(e.maxBoards, r.maxBoards || 0);
  if (r.lbcDist) for (const [k, v] of Object.entries(r.lbcDist)) e.dist[k] = Math.max(e.dist[k] || 0, v);
}
for (const d of Object.keys(env)) {
  const e = env[d];
  let gap = 0;
  for (let b = 2; b <= e.maxBoards; b++) if (!e.dist[b]) gap++;
  e.teamGap = gap;
}
const data = base.map(r => ({ ...r, e: env[r.D] || {} }));
const allD = [...new Set(data.map(r => r.D))].sort();
const mid = allD[Math.floor(allD.length / 2) - 1];

const F = [
  { k: 'gradeS/A', fn: r => r.grade === 'S' || r.grade === 'A' },
  { k: 'gradeS', fn: r => r.grade === 'S' },
  { k: 'lbc1', fn: r => r.lbc === 1 },
  { k: 'lbc>=2', fn: r => r.lbc >= 2 },
  { k: 'lbc>=4', fn: r => r.lbc >= 4 },
  { k: '额5-20', fn: r => r.amountYi >= 5 && r.amountYi <= 20 },
  { k: '额>=10', fn: r => r.amountYi >= 10 },
  { k: '市值>35', fn: r => r.floatMvYi > 35 },
  { k: '换手<30', fn: r => r.turnover < 30 },
  { k: '梯队空0', fn: r => r.e.teamGap === 0 },
  { k: '梯队空>=2', fn: r => r.e.teamGap >= 2 },
  { k: '家数>=70', fn: r => r.e.limitUp >= 70 },
  { k: '家数<70', fn: r => r.e.limitUp < 70 },
  { k: '开板>=2', fn: r => r.breakCount >= 2 },
  { k: '早封<=10:30', fn: r => r.firstTime <= 630 },
  { k: '封单比>=5%', fn: r => r.sealRatio >= 0.05 },
  { k: '振幅>=8', fn: r => r.ampPct >= 8 },
  { k: 'gap>=4', fn: r => r.gap >= 4 }
];

const out = [];
const combos = [];
for (let i = 0; i < F.length; i++) combos.push([F[i]]);
for (let i = 0; i < F.length; i++) for (let j = i + 1; j < F.length; j++) combos.push([F[i], F[j]]);
for (let i = 0; i < F.length; i++) for (let j = i + 1; j < F.length; j++) for (let k = j + 1; k < F.length; k++) combos.push([F[i], F[j], F[k]]);

for (const c of combos) {
  const arr = data.filter(r => c.every(f => f.fn(r)));
  if (arr.length < 60) continue;
  const s = stat(arr);
  if (s.mean <= 0) continue;
  const train = stat(arr.filter(r => r.D <= mid));
  const test = stat(arr.filter(r => r.D > mid));
  out.push({ cond: c.map(f => f.k).join(' + '), ...s, train: train.mean, test: test.mean });
}
out.sort((a, b) => b.mean - a.mean);
console.log('基线', JSON.stringify(stat(data)));
console.log('组合数(正期望且n>=60):', out.length);
console.log('--- 前 30 ---');
out.slice(0, 30).forEach(o => console.log(`${o.mean}%\t胜${o.win}%\tt=${o.t}\tn=${o.n}\t训练${o.train} 检验${o.test}\t${o.cond}`));
fs.writeFileSync(path.join(ROOT, 'data', 'kb-combo-scan.json'), JSON.stringify({ baseline: stat(data), mid, list: out.slice(0, 200) }, null, 1));
