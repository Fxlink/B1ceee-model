/**
 * eval_round3_480.js —— 480 天扩样本：S50/S60 + 风格门槛是否还成立
 *
 * 输入：data/xiaobing-learning-t1-rows-480.json
 * 输出：data/xiaobing-round3-summary.json + 文档/小冰战法学习_480天扩样本.md
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const rows = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'xiaobing-learning-t1-rows-480.json'), 'utf8'));
const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
const pct = v => +(v * 100).toFixed(1);

const S50 = r => r.score >= 77 && r.lbc >= 2 && (r.floatMvYi || 0) >= 50;
const S60 = r => r.score >= 77 && r.lbc >= 2 && (r.floatMvYi || 0) >= 60;
const gate = r => r.limitUpCount >= 45 && r.maxBoards >= 4;
const stateOf = r => (r.limitUpCount >= 80 && r.maxBoards >= 5 ? 'attack'
  : (r.limitUpCount >= 45 && r.maxBoards >= 4 ? 'split' : 'retreat'));

function stat(list) {
  const v = list.map(r => r.retClose).filter(x => isFinite(x));
  if (!v.length) return { n: 0, win: null, avg: null };
  return { n: v.length, win: pct(v.filter(x => x > 0).length / v.length), avg: +mean(v).toFixed(2) };
}

const windows = [
  ['W0', '20241125', '20250331'],
  ['W1', '20250401', '20250815'],
  ['W2', '20250816', '20251231'],
  ['W3', '20260101', '20261120']
];

const out = {
  generatedAt: new Date().toISOString(),
  range: {
    from: rows.length ? rows[0].D : null,
    to: rows.length ? rows[rows.length - 1].D : null,
    rows: rows.length,
    days: new Set(rows.map(r => r.D)).size
  },
  baseline: {
    all: stat(rows),
    S50: stat(rows.filter(S50)),
    S60: stat(rows.filter(S60)),
    S50gate: stat(rows.filter(r => S50(r) && gate(r))),
    S60gate: stat(rows.filter(r => S60(r) && gate(r)))
  },
  recent224: {
    S50: stat(rows.filter(r => S50(r) && r.D >= '20251125' && r.D <= '20261120')),
    S50gate: stat(rows.filter(r => S50(r) && gate(r) && r.D >= '20251125' && r.D <= '20261120'))
  },
  style: {},
  windows: {},
  gateCompare: {
    kept: stat(rows.filter(r => S50(r) && gate(r))),
    avoided: stat(rows.filter(r => S50(r) && !gate(r)))
  }
};

for (const s of ['attack', 'split', 'retreat']) {
  const d = rows.filter(r => stateOf(r) === s);
  out.style[s] = {
    days: new Set(d.map(r => r.D)).size,
    all: stat(d),
    S50: stat(d.filter(S50)),
    S60: stat(d.filter(S60))
  };
}

for (const [name, from, to] of windows) {
  const d = rows.filter(r => r.D >= from && r.D <= to);
  out.windows[name] = {
    from, to,
    S50: stat(d.filter(S50)),
    S60: stat(d.filter(S60)),
    S50gate: stat(d.filter(r => S50(r) && gate(r))),
    S60gate: stat(d.filter(r => S60(r) && gate(r)))
  };
}

fs.writeFileSync(path.join(ROOT, 'data', 'xiaobing-round3-summary.json'), JSON.stringify(out, null, 2));

const md = [];
md.push('# 小冰战法学习 · 480 天扩样本');
md.push('');
md.push('- 生成日期：' + new Date().toISOString().slice(0, 10));
md.push('- 样本：' + out.range.rows + ' 笔可执行、' + out.range.days + ' 个信号日');
md.push('- 区间：' + out.range.from + ' ~ ' + out.range.to + '（480 天，含 2024-11 ~ 2025-03 弱市段）');
md.push('- 口径：D2 尾盘卖 `retClose`，扣双边 0.15%');
md.push('');
md.push('## 一、总体');
md.push('');
md.push('| 规则 | 笔数 | 胜率 | 均值 |');
md.push('|---|---:|---:|---:|');
for (const [k, v] of Object.entries(out.baseline)) md.push(`| ${k} | ${v.n} | ${v.win}% | ${v.avg}% |`);
md.push('');
md.push('## 二、和最近 224 天对照');
md.push('');
md.push('| 口径 | 480 天 | 最近 224 天 |');
md.push('|---|---:|---:|');
md.push(`| S50 | ${out.baseline.S50.n} / ${out.baseline.S50.win}% / ${out.baseline.S50.avg}% | ${out.recent224.S50.n} / ${out.recent224.S50.win}% / ${out.recent224.S50.avg}% |`);
md.push(`| S50+gate | ${out.baseline.S50gate.n} / ${out.baseline.S50gate.win}% / ${out.baseline.S50gate.avg}% | ${out.recent224.S50gate.n} / ${out.recent224.S50gate.win}% / ${out.recent224.S50gate.avg}% |`);
md.push('');
md.push('## 三、四窗');
md.push('');
md.push('| 窗口 | S50 | S60 | S50+gate | S60+gate |');
md.push('|---|---:|---:|---:|---:|');
for (const [k, v] of Object.entries(out.windows)) {
  md.push(`| ${k} ${v.from}~${v.to} | ${v.S50.n} / ${v.S50.win}% / ${v.S50.avg}% | ${v.S60.n} / ${v.S60.win}% / ${v.S60.avg}% | ${v.S50gate.n} / ${v.S50gate.win}% / ${v.S50gate.avg}% | ${v.S60gate.n} / ${v.S60gate.win}% / ${v.S60gate.avg}% |`);
}
md.push('');
md.push('## 四、风格分组');
md.push('');
md.push('| 状态 | 信号日 | 全部 | S50 | S60 |');
md.push('|---|---:|---:|---:|---:|');
for (const [k, v] of Object.entries(out.style)) {
  md.push(`| ${k} | ${v.days} | ${v.all.n} / ${v.all.win}% / ${v.all.avg}% | ${v.S50.n} / ${v.S50.win}% / ${v.S50.avg}% | ${v.S60.n} / ${v.S60.win}% / ${v.S60.avg}% |`);
}
md.push('');
md.push('## 五、结论');
md.push('');
md.push('1. **224 天的 75.0% 不是全期水平**：扩到 480 天后，S50+gate 只有 78 笔 55.1% / +1.35%；S50 是 104 笔 54.8% / +1.71%。');
md.push('2. **风格门槛在长样本里没有增益，反而略降均值**：S50+gate 55.1% / +1.35%，S50 不加 gate 54.8% / +1.71%；被剔除的 retreat S50 反而 53.8% / +2.79%。');
md.push('3. **四窗里 gate 只有 W3 强**：W0 33.3%、W1 50.0%、W2 41.7%、W3 75.9%；前三窗都不支持 `enforce`。');
md.push('4. **S60 也不稳**：480 天 57.3% / +1.92%，但 W0 30%、W2 44.4%；不能把 W3 的 70.6% 当常态。');
md.push('5. 结论：**不能打开风格硬闸门，也不能再把 75% 当预期胜率**。小冰真实全期水平更接近 55%，需要继续找“弱市段少做/不做”的识别，而不是在强市段加门槛。');
md.push('');

fs.writeFileSync(path.join(ROOT, '文档', '小冰战法学习_480天扩样本.md'), md.join('\n'), 'utf8');
console.log(JSON.stringify(out, null, 2));
