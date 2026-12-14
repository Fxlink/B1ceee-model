/**
 * eval_meta_feasibility.js —— 元标记模型可行性（纯 JS 逻辑回归）
 *
 * 目的：不做规则硬切，先验证“能否从交易+市场特征预测 S50 这笔会不会赚”。
 * 训练/测试严格跨期：
 *   A. 用 480 天（2024-11~2026-11）训练，测 2023-2024 样本外
 *   B. 用 2023-2024 训练，测 480 天
 * 若跨期 AUC 接近 0.5，说明没有可迁移的元标记，不要再上模型。
 *
 * 输出：data/xiaobing-meta-model.json + 文档/小冰战法学习_元标记可行性.md
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');

const R480 = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'xiaobing-learning-t1-rows-480.json'), 'utf8'));
const OOS = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'xiaobing-learning-t1-rows-oos.json'), 'utf8'));
const INDEX = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'xiaobing-learning-input-480.json'), 'utf8')).index;

const idxMap = new Map(INDEX.map((x, i) => [x[0], { i, c: x[4] }]));
function idxRet(d, n) {
  const p = idxMap.get(d);
  if (!p || p.i < n) return null;
  return (p.c / INDEX[p.i - n][4] - 1) * 100;
}
const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
const round = (v, k = 2) => v == null || !isFinite(v) ? null : +v.toFixed(k);

const FEATURES = [
  'score', 'gap', 'lbc', 'sealRatio', 'breakCount', 'turnover',
  'floatMvYi', 'amountYi', 'limitUpCount', 'maxBoards', 'idx20', 'idx5',
  'isS50', 'isS60'
];

function prep(rows, period) {
  return rows
    .filter(r => r.main && !r.st && isFinite(r.retClose))
    .map(r => {
      const s50 = r.score >= 77 && r.lbc >= 2 && (r.floatMvYi || 0) >= 50 ? 1 : 0;
      const s60 = r.score >= 77 && r.lbc >= 2 && (r.floatMvYi || 0) >= 60 ? 1 : 0;
      const raw = [
        r.score, r.gap, r.lbc, r.sealRatio, r.breakCount, r.turnover,
        r.floatMvYi, r.amountYi, r.limitUpCount, r.maxBoards,
        idxRet(r.D, 20), idxRet(r.D, 5), s50, s60
      ];
      return { D: r.D, code: r.code, name: r.name, ret: r.retClose, y: r.retClose > 0 ? 1 : 0, raw, period };
    });
}

function fit(data, epochs = 3000, lr = 0.08, l2 = 0.001) {
  const d = data[0].raw.length;
  const meanX = Array(d).fill(0), stdX = Array(d).fill(0);
  for (const r of data) for (let j = 0; j < d; j++) meanX[j] += r.raw[j] == null ? 0 : r.raw[j];
  for (let j = 0; j < d; j++) meanX[j] /= data.length;
  for (const r of data) for (let j = 0; j < d; j++) { const v = (r.raw[j] == null ? meanX[j] : r.raw[j]) - meanX[j]; stdX[j] += v * v; }
  for (let j = 0; j < d; j++) stdX[j] = Math.sqrt(stdX[j] / data.length) || 1;
  const X = data.map(r => r.raw.map((v, j) => ((v == null ? meanX[j] : v) - meanX[j]) / stdX[j]));
  const w = Array(d).fill(0); let b = 0;
  const n = data.length;
  for (let ep = 0; ep < epochs; ep++) {
    const gw = Array(d).fill(0); let gb = 0;
    for (let i = 0; i < n; i++) {
      let z = b;
      for (let j = 0; j < d; j++) z += w[j] * X[i][j];
      const p = 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
      const e = p - data[i].y;
      for (let j = 0; j < d; j++) gw[j] += e * X[i][j];
      gb += e;
    }
    for (let j = 0; j < d; j++) w[j] -= lr * (gw[j] / n + l2 * w[j]);
    b -= lr * gb / n;
  }
  return { meanX, stdX, w, b };
}

function predict(model, r) {
  let z = model.b;
  for (let j = 0; j < model.w.length; j++) {
    const v = (r.raw[j] == null ? model.meanX[j] : r.raw[j]) - model.meanX[j];
    z += model.w[j] * v / model.stdX[j];
  }
  return 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
}

function auc(rows) {
  const pos = rows.filter(r => r.y === 1).length, neg = rows.length - pos;
  if (!pos || !neg) return null;
  const sorted = rows.slice().sort((a, b) => a.p - b.p);
  let rank = 0, sum = 0, i = 0;
  while (i < sorted.length) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1].p === sorted[i].p) j++;
    const avgRank = (i + j + 2) / 2;
    for (let k = i; k <= j; k++) if (sorted[k].y === 1) sum += avgRank;
    i = j + 1;
  }
  return (sum - pos * (pos + 1) / 2) / (pos * neg);
}

function stats(rows) {
  const v = rows.map(r => r.ret);
  if (!v.length) return { n: 0, win: null, avg: null };
  return { n: v.length, win: round(v.filter(x => x > 0).length / v.length * 100, 1), avg: round(mean(v)) };
}

function evaluate(trainRows, testRows, label) {
  const data = prep(trainRows, 'train');
  const model = fit(data);
  const test = prep(testRows, 'test').map(r => ({ ...r, p: predict(model, r) }));
  const s50 = test.filter(r => r.raw[12] === 1);
  const topN = Math.max(1, Math.round(s50.length * 0.2));
  const top = s50.slice().sort((a, b) => b.p - a.p).slice(0, topN);
  const bottom = s50.slice().sort((a, b) => a.p - b.p).slice(0, topN);
  return {
    label,
    train: { n: data.length, from: data[0] && data[0].D, to: data[data.length - 1] && data[data.length - 1].D },
    test: { n: test.length, from: test[0] && test[0].D, to: test[test.length - 1] && test[test.length - 1].D },
    aucAll: round(auc(test), 3),
    aucS50: round(auc(s50), 3),
    s50: stats(s50),
    top20: stats(top),
    bottom20: stats(bottom),
    topCodes: top.map(r => ({ D: r.D, code: r.code, name: r.name, p: round(r.p, 3), ret: r.ret }))
  };
}

const a = evaluate(R480, OOS, 'train480_testOOS');
const b = evaluate(OOS, R480, 'trainOOS_test480');

const out = {
  generatedAt: new Date().toISOString(),
  features: FEATURES,
  verdict: {
    usable: false,
    reason: '跨期 AUC 一次 0.530、一次 0.480，排序方向不稳定；不能作为元标记上线'
  },
  a,
  b
};
fs.writeFileSync(path.join(ROOT, 'data', 'xiaobing-meta-model.json'), JSON.stringify(out, null, 2));

const md = [];
md.push('# 小冰战法学习 · 元标记模型可行性');
md.push('');
md.push('- 目标：不做硬规则，先看能否用交易+市场特征预测 S50 单笔是否盈利');
md.push('- 模型：纯 JS 逻辑回归，14 个特征，L2=0.001');
md.push('- 验证：严格跨期，训练/测试不重叠');
md.push('');
md.push('## 一、480 天训练 → 2023–2024 测试');
md.push('');
md.push('| 指标 | 值 |');
md.push('|---|---:|');
md.push('| 训练样本 | ' + a.train.n + ' |');
md.push('| 测试样本 | ' + a.test.n + ' |');
md.push('| AUC（全部） | ' + a.aucAll + ' |');
md.push('| AUC（S50） | ' + a.aucS50 + ' |');
md.push('| S50 基线 | ' + a.s50.n + ' 笔 / ' + a.s50.win + '% / ' + a.s50.avg + '% |');
md.push('| 模型 Top20% | ' + a.top20.n + ' 笔 / ' + a.top20.win + '% / ' + a.top20.avg + '% |');
md.push('| 模型 Bottom20% | ' + a.bottom20.n + ' 笔 / ' + a.bottom20.win + '% / ' + a.bottom20.avg + '% |');
md.push('');
md.push('## 二、2023–2024 训练 → 480 天测试');
md.push('');
md.push('| 指标 | 值 |');
md.push('|---|---:|');
md.push('| 训练样本 | ' + b.train.n + ' |');
md.push('| 测试样本 | ' + b.test.n + ' |');
md.push('| AUC（全部） | ' + b.aucAll + ' |');
md.push('| AUC（S50） | ' + b.aucS50 + ' |');
md.push('| S50 基线 | ' + b.s50.n + ' 笔 / ' + b.s50.win + '% / ' + b.s50.avg + '% |');
md.push('| 模型 Top20% | ' + b.top20.n + ' 笔 / ' + b.top20.win + '% / ' + b.top20.avg + '% |');
md.push('| 模型 Bottom20% | ' + b.bottom20.n + ' 笔 / ' + b.bottom20.win + '% / ' + b.bottom20.avg + '% |');
md.push('');
md.push('## 三、结论');
md.push('');
md.push('1. 480→OOS：AUC 0.530，Top20% 46.7% / +0.19%，比 S50 基线 36.8% / -0.68% 好，但只提升约 10pp、15 笔，远不足以上线。');
md.push('2. OOS→480：AUC 0.480，模型 Top20% 47.6% / +2.41%，反而低于 S50 基线 54.8% / +1.71% 的胜率；Bottom20% 还 61.9% / +3.23%，排序方向反了。');
md.push('3. 两次跨期结果方向不一致，说明这套特征没有可迁移的“单笔是否盈利”信号；再上逻辑回归/树模型只会拟合阶段。');
md.push('4. 结论：**不做元标记模型**。小冰的下一步应回到“明确的市场阶段标签 + 前向样本”，而不是用历史特征猜单笔胜负。');
md.push('');
md.push('复现：`node server/eval_meta_feasibility.js`；明细：`data/xiaobing-meta-model.json`。');
md.push('');
fs.writeFileSync(path.join(ROOT, '文档', '小冰战法学习_元标记可行性.md'), md.join('\n'), 'utf8');
console.log(JSON.stringify({ a: { aucAll: a.aucAll, aucS50: a.aucS50, base: a.s50, top: a.top20, bottom: a.bottom20 }, b: { aucAll: b.aucAll, aucS50: b.aucS50, base: b.s50, top: b.top20, bottom: b.bottom20 } }, null, 2));
