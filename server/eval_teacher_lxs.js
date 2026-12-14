/**
 * eval_teacher_lxs.js —— 龙行刺 792 笔样本校验
 *
 * 目的：先验证“三人战法是不是高胜率”，再决定能否做特征迁移。
 * 不把小冰分数和龙行刺分数混在一起：两套 score 口径不同。
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const d = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'dragon-backtest-result.json'), 'utf8'));
const trades = d.trades || [];
const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
const pct = v => +(v * 100).toFixed(1);

function stats(list, field) {
  const f = field || 'retCons';
  const v = list.map(r => r[f]).filter(x => isFinite(x));
  if (!v.length) return { n: 0, win: null, avg: null };
  return { n: v.length, win: pct(v.filter(x => x > 0).length / v.length), avg: +mean(v).toFixed(2) };
}

const out = {
  generatedAt: new Date().toISOString(),
  window: d.window,
  overall: {
    cons: stats(trades, 'retCons'),
    close: stats(trades, 'retClose'),
    opt: stats(trades, 'retOpt')
  },
  byGrade: {},
  byBoardType: {},
  byRegime: {},
  byOpenPct: {},
  byScore: {},
  avoidCandidates: []
};

function group(key, fn) {
  const obj = {};
  const keys = Array.from(new Set(trades.map(fn)));
  keys.forEach(k => { obj[k] = stats(trades.filter(t => fn(t) === k)); });
  return obj;
}

out.byGrade = group('grade', t => t.grade || '-');
out.byBoardType = group('boardType', t => t.boardType || '-');
out.byRegime = group('regime', t => t.regime || '-');

const openBins = [[-5, -2], [-2, 0], [0, 2], [2, 5], [5, 7], [7, 100]];
openBins.forEach(([lo, hi]) => {
  out.byOpenPct[lo + '~' + hi] = stats(trades.filter(t => t.openPct >= lo && t.openPct < hi));
});

const scoreBins = [[0, 70], [70, 80], [80, 85], [85, 90], [90, 100]];
scoreBins.forEach(([lo, hi]) => {
  out.byScore[lo + '~' + hi] = stats(trades.filter(t => t.score >= lo && t.score < hi));
});

// 低胜率/负期望的可避免条件，只作为“减法候选”，不直接加分
if (out.byBoardType['开盘板'] && out.byBoardType['开盘板'].win < 35) {
  out.avoidCandidates.push({ key: '龙行刺·开盘板', stats: out.byBoardType['开盘板'], note: '开盘板 376 笔，胜率 31.1%，均值 -1.11%' });
}
if (out.byScore['90~100'] && out.byScore['90~100'].win < 35) {
  out.avoidCandidates.push({ key: '龙行刺·score≥90', stats: out.byScore['90~100'], note: '最高分档反而最差，不能把“高分”当胜率' });
}
if (out.byBoardType['午后板'] && out.byBoardType['午后板'].win < 35) {
  out.avoidCandidates.push({ key: '龙行刺·午后板', stats: out.byBoardType['午后板'], note: '样本只有 8 笔，只能观察' });
}

fs.writeFileSync(path.join(ROOT, 'data', 'xiaobing-teacher-lxs-summary.json'), JSON.stringify(out, null, 2));

const md = [];
md.push('# 小冰战法学习 · 龙行刺 792 笔样本校验');
md.push('');
md.push('- 生成日期：' + new Date().toISOString().slice(0, 10));
md.push('- 样本：`data/dragon-backtest-result.json`，' + trades.length + ' 笔，240 个信号日');
md.push('- 口径：主口径 `retCons`（-4% 止损 / +7% 目标 / 未触发收盘卖），`retClose` 为买入日收盘对照');
md.push('- 目的：先验证“龙行刺是不是高胜率”，再决定能不能把它的特征迁移给小冰');
md.push('');
md.push('## 一、总体');
md.push('');
md.push('| 口径 | 笔数 | 胜率 | 单笔均值 |');
md.push('|---|---:|---:|---:|');
md.push(`| retCons（主） | ${out.overall.cons.n} | ${out.overall.cons.win}% | ${out.overall.cons.avg}% |`);
md.push(`| retClose | ${out.overall.close.n} | ${out.overall.close.win}% | ${out.overall.close.avg}% |`);
md.push(`| retOpt（乐观） | ${out.overall.opt.n} | ${out.overall.opt.win}% | ${out.overall.opt.avg}% |`);
md.push('');
md.push('**关键结论：龙行刺 792 笔是 35.9% / -0.64%，不是高胜率样本。** 所以不能默认“把三人的高胜率特征抄过来”就能提高小冰；必须先验证三人的样本本身。');
md.push('');
md.push('## 二、分档');
md.push('');
md.push('| 分组 | 笔数 | 胜率 | 均值 |');
md.push('|---|---:|---:|---:|');
for (const [k, v] of Object.entries(out.byGrade)) md.push(`| 等级 ${k} | ${v.n} | ${v.win}% | ${v.avg}% |`);
for (const [k, v] of Object.entries(out.byBoardType)) md.push(`| ${k} | ${v.n} | ${v.win}% | ${v.avg}% |`);
for (const [k, v] of Object.entries(out.byRegime)) md.push(`| 指数 ${k} | ${v.n} | ${v.win}% | ${v.avg}% |`);
for (const [k, v] of Object.entries(out.byOpenPct)) md.push(`| 开盘 ${k}% | ${v.n} | ${v.win}% | ${v.avg}% |`);
for (const [k, v] of Object.entries(out.byScore)) md.push(`| 分数 ${k} | ${v.n} | ${v.win}% | ${v.avg}% |`);
md.push('');
md.push('## 三、可做的“减法候选”');
md.push('');
for (const x of out.avoidCandidates) md.push(`- **${x.key}**：${x.stats.n} 笔，胜率 ${x.stats.win}%，均值 ${x.stats.avg}%。${x.note}`);
md.push('');
md.push('这些只能作为“小冰是否要避开某类票”的候选门槛，不能直接加进小冰总分。');
md.push('');
md.push('## 四、对小冰的启示');
md.push('');
md.push('1. 三人不是天然高胜率；先做“三人样本校验”，再谈特征迁移。');
md.push('2. 龙行刺的“高分档”反而最差，说明分数高低和胜率不是单调关系；不能把另一套 score 直接映射过来。');
md.push('3. 龙行刺“开盘板”明显弱于“早盘板”，这条可以作为小冰的避坑候选，但要在小冰样本上重新验证。');
md.push('4. 庄主、周期女王目前没有完整逐笔，必须先重放，不能拿 5 条实盘持仓倒推胜率。');
md.push('');

fs.writeFileSync(path.join(ROOT, '文档', '小冰战法学习_龙行刺样本校验.md'), md.join('\n'), 'utf8');
console.log(JSON.stringify(out, null, 2));
console.log('written data/xiaobing-teacher-lxs-summary.json + 文档/小冰战法学习_龙行刺样本校验.md');
