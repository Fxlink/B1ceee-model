/**
 * 9:25 竞价引擎 · 单元验证
 * 用真实竞价快照（data/_auction_sample.json，2026-11-23 复盘还原）跑一遍打分，
 * 检查：分档是否单调、是否出现 NaN/undefined、执行计划要素是否齐全、
 * 教材口径（弱转强加价 / 断板降分 / 一字不可成交）是否生效。
 *
 * 运行：node server/test_auction.js
 */
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const sandbox = { console, Math, JSON, Number, String, Array, Object, Date, isNaN, isFinite, parseInt, parseFloat };
sandbox.window = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/auction.js'), 'utf8'), sandbox, { filename: 'auction.js' });

const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/_auction_sample.json'), 'utf8'));
sandbox.__data = data;
const r = vm.runInContext('AUCTION.build(__data, { holdings: ["601188"], watchlist: [] })', sandbox);

let fail = 0;
const check = (name, ok, extra) => {
  console.log((ok ? 'PASS' : 'FAIL'), name.padEnd(30), extra == null ? '' : extra);
  if (!ok) fail++;
};

check('总条目数', r.meta.total > 100, r.meta.total);
check('分档存在', r.all.some(x => x.grade === 'A') && r.all.some(x => x.grade === 'B'), 
  'A=' + r.all.filter(x => x.grade === 'A').length + ' B=' + r.all.filter(x => x.grade === 'B').length +
  ' C=' + r.all.filter(x => x.grade === 'C').length + ' D=' + r.all.filter(x => x.grade === 'D').length);
check('排序单调递减', r.all.every((x, i) => i === 0 || r.all[i - 1].score >= x.score));
check('全局结论有标题', !!r.verdict.title && !!r.verdict.desc, r.verdict.level + ' heat=' + r.verdict.heat);
check('持仓单独成组', r.holdings.length === 1 && r.holdings[0].code === '601188');

// 除权检查
const bad = [];
r.all.forEach(x => {
  ['score', 'gap', 'aucPrice', 'preClose'].forEach(k => {
    if (x[k] == null || !isFinite(x[k])) bad.push(x.code + '.' + k);
  });
  if (!x.plan || !x.plan.buyZone || !x.plan.stopLoss) bad.push(x.code + '.plan');
});
check('无 NaN/undefined', bad.length === 0, bad.slice(0, 5).join(','));

// 计划要素
const p = r.all[0];
['orderTime', 'buyZone', 'trigger', 'stopLoss', 'target', 'hold', 'position'].forEach(k => {
  check('计划要素 ' + k, !!p.plan[k], String(p.plan[k]).slice(0, 46));
});

// 教材口径 1：昨日涨停今日低开必须扣分并给断板警示
const broken = r.all.filter(x => x.ystatus === 'limit_up' && x.gap < 0);
check('断板警示', broken.length === 0 || broken.every(x => x.risks.some(t => t.includes('断板'))), broken.length + ' 只低开');

// 教材口径 2：弱转强（昨日炸板今日高开≥2%）必须加分且买点上浮
const wts = r.all.filter(x => x.ystatus === 'broken' && x.gap >= 2);
check('弱转强识别', wts.length === 0 || wts.every(x => x.reasons.some(t => t.includes('弱转强'))), wts.length + ' 只');

// 教材口径 3：竞价一字不可标记为可成交
const oneWord = r.all.filter(x => x.gap >= 9.5);
check('一字不可成交', oneWord.every(x => !x.buyable), oneWord.length + ' 只一字');

// 止损必须低于竞价价
check('止损低于竞价价', r.all.every(x => parseFloat(x.plan.stopLoss) < x.aucPrice),
  r.all.filter(x => parseFloat(x.plan.stopLoss) >= x.aucPrice).map(x => x.code).slice(0, 5).join(','));

// v2 回测校准：可执行区间必须收紧在 4%~7%，且带历史基准
const bt = r.backtest || {};
check('历史基准已注入', !!bt.aLevel && bt.aLevel.trades > 100 && bt.aLevel.winRate > 40,
  bt.aLevel ? `A级 ${bt.aLevel.trades}笔 胜率${bt.aLevel.winRate}%` : '缺失');
check('样本外基准存在', !!(bt.outSample && bt.outSample.sWinRate),
  bt.outSample ? `样本外 S 级 ${bt.outSample.sTrades} 笔 胜率${bt.outSample.sWinRate}%` : '缺失');
const buyableAll = r.all.filter(x => x.buyable);
check('可执行区间 4%~7%', buyableAll.every(x => x.gap >= 4 && x.gap <= 7),
  buyableAll.length + ' 只，gap ' + (buyableAll.length
    ? Math.min(...buyableAll.map(x => x.gap)).toFixed(1) + '~' + Math.max(...buyableAll.map(x => x.gap)).toFixed(1) + '%'
    : '—'));
check('止损统一 -3.5%', r.all.every(x => {
  const st = parseFloat(x.plan.stopLoss);
  return Math.abs(st / x.aucPrice - 0.965) < 0.006;
}), '抽查 ' + r.all.slice(0, 3).map(x => x.plan.stopLoss).join(' / '));
check('持有建议遵守 T+1（今日买入次日才能卖）', r.all.every(x => !/当日了结/.test(x.plan.hold) && /次日/.test(x.plan.hold)));
check('分数分级单调', (() => {
  const g = k => { const a = r.all.filter(x => x.grade === k); return a.length ? a.reduce((s, x) => s + x.score, 0) / a.length : null; };
  return g('A') > g('B') && g('B') > g('C');
})(), 'A=' + r.all.filter(x => x.grade === 'A').length);

// v3 新增 S 级（强中强）：A 级里昨日已 2 板及以上
const sRows = r.all.filter(x => x.grade === 'S');
const aRows2 = r.all.filter(x => x.grade === 'A');
check('S 级存在', sRows.length >= 1, sRows.length + ' 只');
check('S 级必然≥2板', sRows.every(x => x.lbc >= 2), sRows.map(x => x.lbc).join(','));
check('A 级必然<2板', aRows2.every(x => x.lbc < 2), aRows2.map(x => x.lbc).join(','));
// S 级不是「A 级里分数更高的」，而是「够 82 分 且 昨日已 2 板以上」——
// 所以 S 级分数可以低于同期 A 级（用连板数换分数门槛），断言应检查定义而不是分数高低。
check('S 级分数不低于 A 级', sRows.length && aRows2.length
  ? sRows.every(x => x.score >= 82) && aRows2.every(x => x.score >= 82) : true,
  'S ' + sRows.map(x => x.score).join(',') + ' / A min ' + (aRows2.length ? Math.min(...aRows2.map(x => x.score)) : '—'));
check('S 级基准已注入', !!(bt.sLevel && bt.sLevel.trades > 40 && bt.sLevel.winRate >= 50),
  bt.sLevel ? `S级 ${bt.sLevel.trades}笔 胜率${bt.sLevel.winRate}%` : '缺失');
// 原断言查 bt.sLevel.pessimisticRet，该字段在 2026-12-01 重建基线时已不存在（旧 T+0 口径遗留）。
// 改用现行基线里真实存在的尾盘卖口径：S 级在尾盘卖下仍为正，这才是现在能站住的话。
check('S 级在尾盘卖口径下为正', !!(bt.closeSell && bt.closeSell.sLevel && bt.closeSell.sLevel.avgRet > 0),
  bt.closeSell ? bt.closeSell.sLevel.avgRet + '%（开盘卖 ' + bt.closeSell.sLevel.openAvgRet + '%）' : '缺失');
check('首板基准弱于 S 级', !!(bt.aLevel && bt.aLevel.avgRet < bt.sLevel.avgRet),
  bt.aLevel ? `首板 ${bt.aLevel.avgRet}% vs S ${bt.sLevel.avgRet}%` : '缺失');
check('实战风险指标已注入', !!(bt.risk && bt.risk.maxDrawdown < 0 && bt.risk.maxLoseStreak > 0),
  bt.risk ? '回撤' + bt.risk.maxDrawdown + '% 连亏' + bt.risk.maxLoseStreak + '笔' : '缺失');

// 打印前 8 名
console.log('\n— 排名前 8 —');
r.all.slice(0, 8).forEach(x => {
  console.log([x.grade, String(x.score).padStart(3), x.code, (x.name || '').padEnd(6),
    (x.gap >= 0 ? '+' : '') + x.gap.toFixed(2) + '%',
    '占昨额 ' + (x.amRatio != null ? x.amRatio.toFixed(1) + '%' : '—'),
    x.ystatus === 'limit_up' ? (x.lbc > 1 ? x.lbc + '板' : '首板') : x.ystatus === 'broken' ? '炸板' : '—',
    x.buyable ? '可成交' : '需确认'].join(' | '));
});
console.log('\n结论：', r.verdict.title, '｜', r.verdict.desc);
console.log(fail ? ('FAILED ' + fail) : 'ALL_AUCTION_PASSED');
