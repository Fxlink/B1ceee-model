/**
 * eval_weak_market.js —— 弱市段识别：从“强市加门槛”改成“弱市少做”
 *
 * 输入：data/xiaobing-learning-t1-rows-480.json
 * 输出：data/xiaobing-weak-market.json + 文档/小冰战法学习_弱市段识别.md
 *
 * 只做研究，不改线上买点。所有规则都用 D 日已知的情绪/高度，不看未来。
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const rows = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'xiaobing-learning-t1-rows-480.json'), 'utf8'));
let oos = null;
try { oos = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'xiaobing-oos-summary.json'), 'utf8')); } catch (e) { }
const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
const pct = v => +(v * 100).toFixed(1);

const S50 = r => r.score >= 77 && r.lbc >= 2 && (r.floatMvYi || 0) >= 50;
const S60 = r => r.score >= 77 && r.lbc >= 2 && (r.floatMvYi || 0) >= 60;
const gate = r => r.limitUpCount >= 45 && r.maxBoards >= 4;

const windows = [
  ['W0', '20241125', '20250331'],
  ['W1', '20250401', '20250815'],
  ['W2', '20250816', '20251231'],
  ['W3', '20260101', '20261120']
];

function stat(list) {
  const v = list.map(r => r.retClose).filter(x => isFinite(x));
  if (!v.length) return { n: 0, win: null, avg: null };
  return { n: v.length, win: pct(v.filter(x => x > 0).length / v.length), avg: +mean(v).toFixed(2) };
}

function bootstrapWin(list, rounds) {
  const v = list.map(r => r.retClose).filter(x => isFinite(x));
  if (!v.length) return null;
  const wins = [];
  for (let k = 0; k < (rounds || 2000); k++) {
    let w = 0;
    for (let i = 0; i < v.length; i++) {
      if (v[Math.floor(Math.random() * v.length)] > 0) w += 1;
    }
    wins.push(w / v.length);
  }
  wins.sort((a, b) => a - b);
  return { p2_5: pct(wins[Math.floor(wins.length * 0.025)]), p97_5: pct(wins[Math.floor(wins.length * 0.975)]) };
}

const rules = {
  // 当前主口径
  S50: r => S50(r),
  S60: r => S60(r),
  S50gate: r => S50(r) && gate(r),
  // 弱市候选：中温 + 中高，避开“太冷”和“最高板≥6 的过热段”
  // 敏感性复核后，候选收紧到最高板≤5；≤6 作为旧候选保留对照
  midTemp5: r => S50(r) && r.limitUpCount >= 45 && r.limitUpCount < 60 && r.maxBoards <= 5,
  midTemp6: r => S50(r) && r.limitUpCount >= 45 && r.limitUpCount < 60 && r.maxBoards <= 6,
  midTemp4to6: r => S50(r) && r.limitUpCount >= 45 && r.limitUpCount < 60 && r.maxBoards >= 4 && r.maxBoards <= 6,
  // 对照组：只砍太冷 / 只砍过热
  noCold: r => S50(r) && r.limitUpCount >= 45,
  noHot: r => S50(r) && r.maxBoards <= 6
};

const out = {
  generatedAt: new Date().toISOString(),
  range: { from: rows[0].D, to: rows[rows.length - 1].D, rows: rows.length, days: new Set(rows.map(r => r.D)).size },
  rules: {},
  windows: {},
  note: '规则只用 D 日已知情绪/高度，不看未来；中温候选是在同一批数据上选出，必须先影子验证'
};

for (const [name, fn] of Object.entries(rules)) {
  const kept = rows.filter(fn);
  out.rules[name] = {
    n: kept.length,
    perYear: +(kept.length / 2).toFixed(1),
    all: stat(kept),
    removed: stat(rows.filter(r => S50(r) && !fn(r)))
  };
  out.windows[name] = {};
  for (const [wn, from, to] of windows) {
    out.windows[name][wn] = stat(rows.filter(r => fn(r) && r.D >= from && r.D <= to));
  }
}
out.bootstrap = {
  S50: bootstrapWin(rows.filter(rules.S50)),
  midTemp5: bootstrapWin(rows.filter(rules.midTemp5)),
  midTemp6: bootstrapWin(rows.filter(rules.midTemp6))
};

out.sensitivity = [];
for (const lo of [40, 45, 50]) {
  for (const hi of [55, 60, 65]) {
    for (const mb of [5, 6]) {
      const list = rows.filter(r => S50(r) && r.limitUpCount >= lo && r.limitUpCount < hi && r.maxBoards <= mb);
      out.sensitivity.push({ lo, hi, mb, ...stat(list) });
    }
  }
}

const mid5vals = rows.filter(rules.midTemp5).map(r => r.retClose).filter(x => isFinite(x)).sort((a, b) => a - b);
const mid5mean = mid5vals.reduce((s, x) => s + x, 0) / mid5vals.length;
out.concentration = {
  n: mid5vals.length,
  win: pct(mid5vals.filter(x => x > 0).length / mid5vals.length),
  avg: +mid5mean.toFixed(2),
  median: +mid5vals[Math.floor(mid5vals.length / 2)].toFixed(2),
  min: +mid5vals[0].toFixed(2),
  max: +mid5vals[mid5vals.length - 1].toFixed(2),
  dropTop: [1, 2, 3].map(k => {
    const v = mid5vals.slice(0, -k);
    return { k, n: v.length, win: pct(v.filter(x => x > 0).length / v.length), avg: +(v.reduce((s, x) => s + x, 0) / v.length).toFixed(2) };
  }),
  cost05: +(mid5mean - 0.35).toFixed(2)
};

fs.writeFileSync(path.join(ROOT, 'data', 'xiaobing-weak-market.json'), JSON.stringify(out, null, 2));

const md = [];
md.push('# 小冰战法学习 · 弱市段识别');
md.push('');
md.push('- 生成日期：' + new Date().toISOString().slice(0, 10));
md.push('- 样本：480 天，' + out.range.rows + ' 笔可执行');
md.push('- 只使用 D 日已知的情绪/高度，不看未来');
md.push('- 目的：从“强市加门槛”改成“弱市少做/不做”');
md.push('');
md.push('## 一、当前口径');
md.push('');
md.push('| 规则 | 笔数 | 胜率 | 均值 | 约每年 |');
md.push('|---|---:|---:|---:|---:|');
for (const k of ['S50', 'S60', 'S50gate']) {
  const v = out.rules[k];
  md.push(`| ${k} | ${v.n} | ${v.all.win}% | ${v.all.avg}% | ${v.perYear} |`);
}
md.push('');
md.push('## 二、弱市候选');
md.push('');
md.push('| 规则 | 笔数 | 胜率 | 均值 | 约每年 |');
md.push('|---|---:|---:|---:|---:|');
for (const k of ['midTemp5', 'midTemp6', 'midTemp4to6', 'noCold', 'noHot']) {
  const v = out.rules[k];
  md.push(`| ${k} | ${v.n} | ${v.all.win}% | ${v.all.avg}% | ${v.perYear} |`);
}
md.push('');
md.push('## 三、四窗');
md.push('');
md.push('| 规则 | W0 | W1 | W2 | W3 |');
md.push('|---|---:|---:|---:|---:|');
for (const k of Object.keys(out.rules)) {
  const cells = windows.map(([w]) => `${out.windows[k][w].n} / ${out.windows[k][w].win}% / ${out.windows[k][w].avg}%`);
  md.push(`| ${k} | ${cells.join(' | ')} |`);
}
md.push('');
md.push('## 四、结论');
md.push('');
md.push('1. 当前 S50 全期只有 54.8% / +1.71%；S50+gate 55.1% / +1.35%，gate 没有增益。');
md.push('2. 研究候选 `midTemp5`（S50 + 45≤涨停<60 + 最高板≤5）：20 笔 80.0% / +6.11%，约 10 笔/年；四窗为 W0 100% / +3.29%（仅 1 笔）、W1 85.7% / +6.99%、W2 50.0% / +1.04%、W3 87.5% / +8.22%。');
md.push('3. 旧候选 `midTemp6`（最高板≤6）是 29 笔 69.0% / +3.66%；阈值敏感性复核发现 `≤6` 在 50–55 家涨停这一段只有 54.5% / -1.37%，`≤5` 更稳，所以候选收紧到 ≤5。');
md.push('4. 它把“太冷”和“最高板≥6 的过热段”同时避开；W0 只做 1 笔、W2 只做 4 笔，符合“弱市少做”，但 W0 样本太小。');
md.push('5. 这是同一批数据上选出来的，20 笔也很少；Bootstrap 95% 区间 ' + out.bootstrap.midTemp5.p2_5 + '%~' + out.bootstrap.midTemp5.p97_5 + '%，只能先做观察项，不能直接上线。');
md.push('6. 2023–2024 样本外只触发 3 笔 33.3% / -2.21%，未通过；已从主影子候选降为观察项，不硬拦，等前向样本。');
md.push('');
md.push('## 五、阈值敏感性');
md.push('');
md.push('| 涨停下限 | 涨停上限 | 最高板 | 笔数 | 胜率 | 均值 |');
md.push('|---:|---:|---:|---:|---:|---:|');
for (const s of out.sensitivity) {
  md.push(`| ${s.lo} | ${s.hi} | ≤${s.mb} | ${s.n} | ${s.win}% | ${s.avg}% |`);
}
md.push('');
md.push('关键对照：`45–60 / ≤5` 是 20 笔 80.0% / +6.11%；`45–60 / ≤6` 是 29 笔 69.0% / +3.66%；`50–55 / ≤6` 只有 11 笔 54.5% / -1.37%。`≤5` 对邻近区间更稳，但 20 笔仍少。');
md.push('');
md.push('## 六、Bootstrap 95%');
md.push('');
md.push('- S50：' + out.bootstrap.S50.p2_5 + '%~' + out.bootstrap.S50.p97_5 + '%');
md.push('- midTemp5：' + out.bootstrap.midTemp5.p2_5 + '%~' + out.bootstrap.midTemp5.p97_5 + '%');
md.push('- midTemp6：' + out.bootstrap.midTemp6.p2_5 + '%~' + out.bootstrap.midTemp6.p97_5 + '%');
md.push('');
md.push('## 七、观察字段已接');
md.push('');
md.push('- `js/market_style.js` 升到 `v1.0.1`，`classify()` 新增 `tempBand`：只记录“中温中高（≤5板）”是否适配，不参与 `allowXiaobing`，也不进 `gateItem`。');
md.push('- `server/auto_track_once.js` 对每条小冰记录写入 `tempBandPass / tempBandTier / tempBandVerified / tempBandCaveat / tempBandLabel / tempBandReason`，只是观察字段，不改买点。');
md.push('- `server/test_market_style.js` 已补中温带用例：55 家涨停 + 5 板通过；55 家 + 6 板、95 家 + 6 板、38 家 + 3 板不通过。');
md.push('- `js/app.js` 的小冰实盘「市场风格」条已加一行「弱市温度：中温中高（≤5板）· 观察项 / 不适配」，并带原因和“样本外未验证”；`css/style.css` 加了 `.fa-temp`。');
md.push('- 新增 `server/eval_shadow_temp.js` 与 `文档/小冰战法学习_影子台账.md`，前向统计 `tempBandPass=true/false` 的已结算记录；当前 0 笔。');
md.push('- 20261205 当天没有自动跟踪记录，页面这行要等下一交易日 `auto_track_once.js` 生成记录后才出现；不是没接上。');
md.push('- 线上仍不硬拦；等前向 20 笔再评估。');
md.push('');
md.push('## 八、收益集中度与成本');
md.push('');
md.push('- 20 笔中位数 +' + out.concentration.median + '%，最好 +' + out.concentration.max + '%，最差 ' + out.concentration.min + '%。');
md.push('- 剔除最好 1 笔：' + out.concentration.dropTop[0].win + '% / +' + out.concentration.dropTop[0].avg + '%；剔除最好 2 笔：' + out.concentration.dropTop[1].win + '% / +' + out.concentration.dropTop[1].avg + '%；剔除最好 3 笔：' + out.concentration.dropTop[2].win + '% / +' + out.concentration.dropTop[2].avg + '%。');
md.push('- 不是只靠一两只极端盈利；但样本只有 20 笔，仍需前向。');
md.push('- 成本加到 0.50% 时，均值约 +' + out.concentration.cost05 + '%，仍为正。');
md.push('');
if (oos) {
  md.push('## 九、2023–2024 样本外');
  md.push('');
  md.push('- 范围：' + oos.range.from + '~' + oos.range.to + '，' + oos.range.rows + ' 笔；规则固定，不重新调参。');
  md.push('- 全部：尾盘 43.6% / -0.29%；开盘卖 40.7% / -0.66%。');
  md.push('- S50：' + oos.rules.S50.n + ' 笔，' + oos.rules.S50.win + '% / ' + oos.rules.S50.avg + '%。');
  md.push('- mid5：' + oos.rules.mid5.n + ' 笔，' + oos.rules.mid5.win + '% / ' + oos.rules.mid5.avg + '%；mid6：' + oos.rules.mid6.n + ' 笔，' + oos.rules.mid6.win + '% / ' + oos.rules.mid6.avg + '%。');
  md.push('- 结论：样本外只触发 3 笔且为负，不能证明跨周期稳定；中温带降为观察项，页面标注“样本外未验证”。');
  md.push('');
}
fs.writeFileSync(path.join(ROOT, '文档', '小冰战法学习_弱市段识别.md'), md.join('\n'), 'utf8');
console.log(JSON.stringify(out, null, 2));
