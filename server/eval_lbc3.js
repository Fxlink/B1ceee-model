/**
 * eval_lbc3.js —— 连板身位复核：2板 vs 3板+
 *
 * 背景：S50 代理要求 lbc>=2；4 年合并后，3板+ 的胜率/均值明显高于 2板，
 * 但 2024 单独为负。这里只做研究，不改线上选股。
 *
 * 输出：data/xiaobing-lbc3.json + 文档/小冰战法学习_连板身位复核.md
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const R = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'xiaobing-learning-t1-rows-480.json'), 'utf8'));
const O = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'xiaobing-learning-t1-rows-oos.json'), 'utf8'));

const S50 = x => x.score >= 77 && x.lbc >= 2 && (x.floatMvYi || 0) >= 50;
const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
function st(list) {
  const v = list.map(x => x.retClose).filter(x => isFinite(x));
  if (!v.length) return { n: 0, win: null, avg: null };
  return { n: v.length, win: +(v.filter(x => x > 0).length / v.length * 100).toFixed(1), avg: +mean(v).toFixed(2) };
}
const counts = (list) => ({ '2板': st(list.filter(x => x.lbc === 2)), '3板+': st(list.filter(x => x.lbc >= 3)), '4板+': st(list.filter(x => x.lbc >= 4)) });

const out = {
  generatedAt: new Date().toISOString(),
  rule: 'S50 = score>=77 & lbc>=2 & floatMv>=50（代理，不等于线上 S 级）',
  periods: {
    in480: counts(R.filter(S50)),
    oos: counts(O.filter(S50)),
    combined: counts([...R, ...O].filter(S50))
  },
  byYear: {},
  windows: {},
  concentration: {}
};

for (const y of ['2023', '2024', '2025', '2026']) {
  const list = [...R, ...O].filter(x => S50(x) && x.D.slice(0, 4) === y);
  out.byYear[y] = counts(list);
}
for (const [w, a, b] of [
  ['480-W0', '20241125', '20250228'], ['480-W1', '20250301', '20250630'],
  ['480-W2', '20250701', '20251031'], ['480-W3', '20251101', '20261118'],
  ['OOS-2023H1', '20230201', '20230630'], ['OOS-2023H2', '20230701', '20231231'],
  ['OOS-2024H1', '20240101', '20240630'], ['OOS-2024H2', '20240701', '20241122']
]) {
  out.windows[w] = counts([...R, ...O].filter(x => S50(x) && x.D >= a && x.D <= b));
}

const all3 = [...R, ...O].filter(x => S50(x) && x.lbc >= 3).map(x => x.retClose).filter(isFinite).sort((a, b) => b - a);
for (let k = 0; k <= 3; k++) {
  const v = all3.slice(k);
  out.concentration['dropTop' + k] = v.length ? { n: v.length, win: +(v.filter(x => x > 0).length / v.length * 100).toFixed(1), avg: +mean(v).toFixed(2) } : null;
}

fs.writeFileSync(path.join(ROOT, 'data', 'xiaobing-lbc3.json'), JSON.stringify(out, null, 2));

const md = [];
md.push('# 小冰战法学习 · 连板身位复核（2板 vs 3板+）');
md.push('');
md.push('> 口径：S50 代理 = `score>=77 & lbc>=2 & 流通市值>=50亿`，不是线上 S 级；线上 S 级还含竞价额、板块梯队等历史不可得字段。');
md.push('');
md.push('## 一、合并');
md.push('');
md.push('| 分档 | 笔数 | 胜率 | 均值 |');
md.push('|---|---:|---:|---:|');
for (const [k, v] of Object.entries(out.periods.combined)) md.push(`| ${k} | ${v.n} | ${v.win}% | ${v.avg}% |`);
md.push('');
md.push('## 二、480 天与样本外');
md.push('');
md.push('| 分档 | 480 笔/胜率/均值 | 样本外 笔/胜率/均值 |');
md.push('|---|---:|---:|');
for (const k of ['2板', '3板+', '4板+']) {
  const a = out.periods.in480[k], b = out.periods.oos[k];
  md.push(`| ${k} | ${a.n} / ${a.win}% / ${a.avg}% | ${b.n} / ${b.win}% / ${b.avg}% |`);
}
md.push('');
md.push('## 三、按年');
md.push('');
md.push('| 年 | 2板 | 3板+ |');
md.push('|---|---:|---:|');
for (const y of ['2023', '2024', '2025', '2026']) {
  const a = out.byYear[y]['2板'], b = out.byYear[y]['3板+'];
  md.push(`| ${y} | ${a.n} / ${a.win}% / ${a.avg}% | ${b.n} / ${b.win}% / ${b.avg}% |`);
}
md.push('');
md.push('## 四、结论');
md.push('');
md.push('1. 4 年合并：2板 135 笔 42.2% / +0.03%，3板+ 45 笔 62.2% / +2.73%；差约 20pp 胜率、2.7pp 均值。');
md.push('2. 但 2024 的 3板+ 16 笔 43.8% / -2.21%，是负期望；2023、2025、2026 才为正。');
md.push('3. 因此“只做 3板+”不能直接当硬规则；它更像阶段性的身位溢价，2024 不成立。');
md.push('4. 下一步只记录前向 `lbc3Pass`，不改变线上选股；若前向 20 笔仍能保持 3板+ 的优势，再评估是否升级。');
md.push('');
md.push('复现：`node server/eval_lbc3.js`；明细：`data/xiaobing-lbc3.json`。');
md.push('');
fs.writeFileSync(path.join(ROOT, '文档', '小冰战法学习_连板身位复核.md'), md.join('\n'), 'utf8');
console.log(JSON.stringify({ combined: out.periods.combined, byYear: out.byYear, concentration: out.concentration }, null, 2));
