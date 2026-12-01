/**
 * 持仓分析端到端验证脚本（Node 模拟浏览器环境）
 * 用法：node server/test_portfolio.js
 */
const fs = require('fs');
const vm = require('vm');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');

// ---- 模拟浏览器全局 ----
const store = {};
const localStorage = {
  getItem: k => (k in store ? store[k] : null),
  setItem: (k, v) => { store[k] = String(v); },
  removeItem: k => { delete store[k]; }
};
const sandbox = {
  console, localStorage, Date, Math, JSON, Number, String, Array, Object,
  isNaN, isFinite, parseInt, parseFloat, setTimeout, clearTimeout, encodeURIComponent
};
sandbox.window = sandbox;
vm.createContext(sandbox);

// ---- 依次加载模块（顺序：指标 -> 引擎 -> 规则 -> 战法 -> 持仓）----
const files = ['js/indicators.js', 'js/engine.js', 'js/rules.js', 'js/tactics.js', 'js/portfolio.js'];
for (const f of files) {
  const code = fs.readFileSync(path.join(ROOT, f), 'utf8');
  vm.runInContext(code, sandbox, { filename: f });
}

// ---- 加载真实数据 ----
const snapshot = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/market-snapshot.json'), 'utf8'));
const tacticsLib = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/tactics-library.json'), 'utf8'));

console.log('=== 数据检查 ===');
const lj = snapshot.stocks.find(s => s.code === '601188');
console.log('龙江交通 kline 根数:', lj && lj.kline ? lj.kline.length : '缺失');
console.log('快照交易日期:', (snapshot.meta || {}).tradeDate);
console.log('快照小冰数:', snapshot.stocks.length);

// ---- 复现 app.js rebuild() 核心链路 ----
const marketCtx = sandbox.ENGINE.analyzeMarket(snapshot);
const analyses = snapshot.stocks
  .filter(s => s.kline && s.kline.length >= 30)
  .map(s => sandbox.ENGINE.analyzeStock(s, marketCtx));

const a601188 = analyses.find(a => a.code === '601188');
console.log('\n=== 龙江交通六维分析（K线合并后）===');
if (a601188) {
  console.log('综合评分:', a601188.score, '| 风险等级:', a601188.riskLevel);
  console.log('维度:', JSON.stringify(a601188.dimensions));
  console.log('信号:', JSON.stringify((a601188.signals || []).map(x => x.text || x.label || x)));
} else {
  console.log('!! 龙江交通未参与分析（kline<30 或异常）');
}

// ---- 战法评估 ----
console.log('\n=== 龙江交通战法评估 ===');
let tacticsEval = null;
if (lj && sandbox.TACTICS) {
  tacticsEval = sandbox.TACTICS.evaluateStock(lj, {
    regime: marketCtx.regime || '震荡整理',
    hotSectors: (snapshot.market || {}).hotSectors || [],
    avgRet20: null
  }, snapshot.meta || {}, tacticsLib);
  console.log('命中:', JSON.stringify((tacticsEval.hits || []).map(x => ({ id: x.id, name: x.name, hit: x.hit, isRisk: x.isRisk }))));
  console.log('正向战法数:', tacticsEval.hitCount, '| 主战法:', tacticsEval.primary ? tacticsEval.primary.name : '(无)');
  console.log('失效战法:', JSON.stringify((tacticsEval.ineffectiveHits || []).map(x => x.name)));
  console.log('交易计划:', tacticsEval.plan ? tacticsEval.plan.action : '(无)');
}

// ---- 持仓分析（模拟用户已录入真实股数 19500）----
store['stock_workbench_holdings_v1'] = JSON.stringify([
  { code: '601188', name: '龙江交通', quantity: 19500, cost: 4.615, note: '全仓持有', addedAt: '2026-11-23' }
]);
const holdings = sandbox.PORTFOLIO.loadHoldings();
console.log('\n=== 持仓（真实股数）===');
console.log(JSON.stringify(holdings));

const result = sandbox.PORTFOLIO.analyzePortfolio(holdings, snapshot, {}, tacticsLib, analyses);
console.log('\n=== 持仓分析结果 ===');
console.log('meta:', JSON.stringify(result.meta));
console.log('summary:', JSON.stringify(result.summary));
result.rows.forEach(r => {
  console.log('\n---', r.name, '(' + r.code + ') ---');
  console.log('成本', r.cost, '现价', r.price, '涨跌', r.changePct + '%', '盈亏比', r.profitPct + '%');
  console.log('数量', r.quantity, '市值', r.marketValue, '盈亏', r.profit);
  console.log('评分', r.score, '风险', r.riskLevel, '有效战法', JSON.stringify(r.validTactics));
  console.log('建议【' + r.recommendation.action + '】依据:');
  r.recommendation.reasons.forEach(x => console.log('  -', x));
  console.log('风险提示:');
  r.recommendation.riskNotes.forEach(x => console.log('  -', x));
  console.log('更新时间:', r.recommendation.updatedAt);

  const ep = r.executionPlan;
  console.log('\n=== 次日(T+1)执行单 ===');
  if (!ep) { console.log('!! 执行单未生成'); return; }
  console.log('基准:', ep.meta.basedOn, '| 涨停', ep.meta.limitUp, '| 跌停', ep.meta.limitDown);
  console.log('关键价位:');
  ep.prices.forEach(p => console.log('  ·', p.label, p.value, '—', p.note));
  console.log('分时时间轴:');
  ep.timeline.forEach(t => console.log('  [' + t.time + ']', t.phase, '=>', t.action));
  console.log('情景分支:');
  ep.branches.forEach(b => console.log('  ·', b.scenario, '|', b.condition, '=>', b.action));
  console.log('条件单:');
  ep.orders.forEach(x => console.log('  ' + x.id, '|', x.trigger, '|', x.price, '|', x.shares));
  console.log('复核清单:');
  ep.checklist.forEach(x => console.log('  -', x));
});
// ---- 渲染层验证：载入 app.js，用 DOM stub 调用 renderExecutionPlan ----
console.log('\n=== 执行单渲染验证 ===');
const stubEl = () => ({
  innerHTML: '', textContent: '', value: '', disabled: false, title: '', className: '',
  style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {} },
  addEventListener() {}, querySelectorAll() { return []; }, querySelector() { return null; },
  appendChild() {}, remove() {}
});
sandbox.document = {
  getElementById: () => stubEl(), querySelector: () => stubEl(), querySelectorAll: () => [],
  addEventListener() {}, body: stubEl(), createElement: () => stubEl()
};
sandbox.location = { search: '', protocol: 'http:', host: 'localhost:8765' };
sandbox.URLSearchParams = URLSearchParams;
sandbox.fetch = () => Promise.resolve({ ok: false });
sandbox.Chart = function () { return { destroy() {}, update() {} }; };
try {
  const appCode = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
  vm.runInContext(appCode, sandbox, { filename: 'js/app.js' });
  const html = sandbox.renderExecutionPlan(result.rows[0].executionPlan, '601188');
  // 涨停价不要写死数字：它随快照的 preClose 变化（曾写死 5.07，快照一刷新就假崩）。
  // 改成从执行单自己的「涨停价」卡里取期望值，只校验渲染有没有把它印出来。
  const luCard = (result.rows[0].executionPlan.prices || []).find(p => /涨停/.test(p.label));
  const luVal = luCard ? String(luCard.value).replace(/\s*元\s*$/, '').trim() : '';
  const checks = [
    ['标题', html.includes('次日(T+1)操作执行单')],
    ['成本3位', html.includes('4.615')],
    ['涨停价', luVal !== '' && html.includes(luVal)],
    ['10:30硬阈值', html.includes('10:30')],
    ['具体股数', html.includes('19,500')],
    ['时间轴条目', (html.match(/ep-tl level-/g) || []).length === 8],
    ['价位卡', (html.match(/ep-price tone-/g) || []).length === 9],
    ['情景分支', (html.match(/ep-branch level-/g) || []).length >= 3],
    ['条件单', (html.match(/<tr><td>[A-E]<\/td>/g) || []).length === 5],
    ['div平衡', (html.match(/<div/g) || []).length === (html.match(/<\/div>/g) || []).length]
  ];
  checks.forEach(([n, ok]) => console.log(' ', ok ? 'OK ' : 'FAIL', n));
  console.log('  HTML 长度', html.length);
  if (checks.some(c => !c[1])) process.exitCode = 1;
} catch (e) {
  console.log('  FAIL 渲染异常:', e.message);
  process.exitCode = 1;
}

console.log('\nDONE');
