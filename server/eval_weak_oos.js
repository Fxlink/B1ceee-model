/**
 * eval_weak_oos.js —— 2023-2024 样本外复核（中温中高）
 *
 * 输入：data/xiaobing-learning-t1-rows-oos.json
 * 输出：data/xiaobing-oos-summary.json + 文档/小冰战法学习_样本外2023-2024.md
 *
 * 只用 2023-02 ~ 2024-11 的样本，规则固定，不重新调参。
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const rows = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'xiaobing-learning-t1-rows-oos.json'), 'utf8'));
const mean = a => a.reduce((s, v) => s + v, 0) / a.length;

const S50 = x => x.score >= 77 && x.lbc >= 2 && (x.floatMvYi || 0) >= 50;
const S60 = x => x.score >= 77 && x.lbc >= 2 && (x.floatMvYi || 0) >= 60;
const mid5 = x => x.limitUpCount >= 45 && x.limitUpCount < 60 && x.maxBoards <= 5;
const mid6 = x => x.limitUpCount >= 45 && x.limitUpCount < 60 && x.maxBoards <= 6;

function stat(list, key) {
  const v = list.map(r => r[key]).filter(x => isFinite(x));
  if (!v.length) return { n: 0, win: null, avg: null };
  return { n: v.length, win: +(v.filter(x => x > 0).length / v.length * 100).toFixed(1), avg: +mean(v).toFixed(2) };
}
const metrics = { retClose: '尾盘卖', retPlan: '次日开盘卖' };

const rules = {
  all: r => true,
  S50: r => S50(r),
  S60: r => S60(r),
  S50_mb5: r => S50(r) && r.maxBoards <= 5,
  S50_lu45_60: r => S50(r) && r.limitUpCount >= 45 && r.limitUpCount < 60,
  mid5: r => S50(r) && mid5(r),
  mid6: r => S50(r) && mid6(r)
};
const windows = [
  ['2023H1', '20230201', '20230630'],
  ['2023H2', '20230701', '20231231'],
  ['2024H1', '20240101', '20240630'],
  ['2024H2', '20240701', '20241122']
];

const out = {
  generatedAt: new Date().toISOString(),
  metric: 'retClose',
  metricLabel: 'D2 尾盘卖（线上口径）',
  decision: { midTemp5: 'observe', enforced: false, reason: '2023-2024 sample outside: 3 trades 33.3% / -2.21%, not validated' },
  range: { from: rows[0].D, to: rows[rows.length - 1].D, rows: rows.length, days: new Set(rows.map(r => r.D)).size },
  rules: {},
  windows: {}
};
for (const [name, fn] of Object.entries(rules)) {
  const list = rows.filter(fn);
  out.rules[name] = { ...stat(list, 'retClose'), retPlan: stat(list, 'retPlan') };
  out.windows[name] = {};
  for (const [w, a, b] of windows) {
    const part = list.filter(r => r.D >= a && r.D <= b);
    out.windows[name][w] = { ...stat(part, 'retClose'), retPlan: stat(part, 'retPlan') };
  }
}

fs.writeFileSync(path.join(ROOT, 'data', 'xiaobing-oos-summary.json'), JSON.stringify(out, null, 2));

const md = [];
md.push('# 小冰战法学习 · 2023–2024 样本外复核');
md.push('');
md.push('- 范围：' + out.range.from + '~' + out.range.to + '，' + out.range.rows + ' 笔可执行、' + out.range.days + ' 个交易日');
md.push('- 规则固定：不在样本外重新调参');
md.push('- 卖出口径：D2 尾盘 `retClose`，扣双边 0.15%');
md.push('');
md.push('## 一、总体');
md.push('');
md.push('| 规则 | 笔数 | 胜率（尾盘） | 均值（尾盘） | 笔数 | 胜率（开盘） | 均值（开盘） |');
md.push('|---|---:|---:|---:|---:|---:|---:|');
for (const k of ['all', 'S50', 'S60', 'S50_mb5', 'S50_lu45_60', 'mid5', 'mid6']) {
  const v = out.rules[k];
  md.push(`| ${k} | ${v.n} | ${v.win}% | ${v.avg}% | ${v.retPlan.n} | ${v.retPlan.win}% | ${v.retPlan.avg}% |`);
}
md.push('');
md.push('> 口径校正：之前口头说的“全部 1029 笔 40.7% / -0.656%”是 `retPlan`（次日开盘卖）；线上实际 `retClose`（D2 尾盘卖）是 43.6% / -0.29%。两者不能混用。');
md.push('');
md.push('## 二、四窗');
md.push('');
md.push('| 规则 | 2023H1 | 2023H2 | 2024H1 | 2024H2 |');
md.push('|---|---:|---:|---:|---:|');
const cell = v => v.n ? `${v.n} / ${v.win}% / ${v.avg}%` : '0 笔';
for (const k of ['S50', 'mid5', 'mid6']) {
  md.push(`| ${k} | ${windows.map(([w]) => cell(out.windows[k][w])).join(' | ')} |`);
}
md.push('');
md.push('## 三、结论');
md.push('');
md.push('1. 2023–2024 的 S50 按线上尾盘只有 36.8% / -0.68%（按开盘卖是 48.7% / -0.13%）；不能用开盘数字美化。');
md.push('2. `mid5` 在样本外只触发 3 笔：33.3% / -2.21%（开盘卖 0% / -5.4%）；`mid6` 6 笔：33.3% / -0.3%。样本太少，且方向为负。');
md.push('3. 这说明 2024-11 之后的 80% 很可能是阶段性窗口产物，不能当成跨周期稳定胜率；中温带暂不升级。');
md.push('4. 中温带降为观察项：页面标注“样本外未验证”，只记录，不参与仓位；继续等 2026-12 之后的前向样本，而不是用 20 笔历史样本直接 enforce。');
md.push('');
fs.writeFileSync(path.join(ROOT, '文档', '小冰战法学习_样本外2023-2024.md'), md.join('\n'), 'utf8');
console.log(JSON.stringify(out, null, 2));
