/**
 * 持仓页「行情缺失 / 仓位口径 / 止损口径」回归测试
 * 用法：node server/test_holding_quote.js
 *
 * 覆盖 2026-11-26 修复的四个真实 bug：
 *   1) 没取到行情时，汇总显示 ¥0.00 / +0% —— 把「没数据」伪装成「没盈亏」
 *   2) 只有一只持仓就假定 100% 仓位 —— 触发假的「减仓」建议
 *   3) 止损按 -7% 判 —— 战法口径是买入价 ×0.965（-3.5%），等于把纪律放宽一倍
 *   4) T+1 当日买入却给「卖出」指令 —— 今天根本卖不出去
 */
const fs = require('fs');
const vm = require('vm');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');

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
for (const f of ['js/portfolio.js']) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), sandbox, { filename: f });
}
const P = sandbox.PORTFOLIO;

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? '  → 实际 ' + JSON.stringify(extra) : '')); }
}
function eq(a, b, name) { ok(a === b, name, a); }

const snapshot = { stocks: [], meta: { tradeDate: '2026-11-23' } };
const CAP = 100000;

function run(holdings, quotes) {
  return P.analyzePortfolio(holdings, snapshot, quotes, {}, [], { totalCapital: CAP });
}
function q600227(price, chg) {
  return { '600227': { code: '600227', name: '赤天化', price, preClose: 3.23, changePct: chg, open: 3.14, high: Math.max(price, 3.55), low: Math.min(price, 3.11), turnoverRate: 8, amplitude: 6, volumeRatio: 1.2 } };
}

console.log('\n[1] 没有行情：不许伪造 0 元盈亏、不许假满仓');
// T+1 判定用的是「真实当天」，所以这里的 addedAt 必须跟着当天走，
// 不能写死日期（写死后测试跨天就必然失败——2026-12-01 修掉了这个腐烂问题）。
const TODAY = (function () {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
})();
const YESTERDAY = (function () {
  const d = new Date(); d.setDate(d.getDate() - 1);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
})();
const h1 = [{ code: '600227', name: '赤天化', quantity: 500, cost: 3.41, stop: 3.296, grade: 'A', addedAt: TODAY }];
let r = run(h1, {});
let s = r.summary, row = r.rows[0];
eq(s.totalMarketValue, null, '持仓市值 = null（前端显示「待行情」）');
eq(s.totalProfit, null, '累计盈亏 = null（不是 ¥0.00）');
eq(s.totalProfitPct, null, '盈亏比例 = null（不是 +0%）');
eq(s.maxPositionPct, null, '最大持仓占比 = null（不是 100%）');
eq(row.positionPct, null, '单只无行情时仓位占比不假定 100%');
eq(row.recommendation.action, '继续持有', '无行情时不给「减仓」这种假信号');
eq(row.changePct, null, '涨跌幅 = null（不兜底成 0%）');
ok(row.todayReview.checks.some(c => /行情没取到|没取到/.test(c.text)), '复盘明确写出「行情没取到」');
ok(!row.todayReview.checks.some(c => /走势平淡/.test(c.text)), '不会把没数据说成「走势平淡」');
eq(r.meta.pricedCount, 0, '行情覆盖 0/1');
eq(s.totalCost, 1705, '持仓成本照常显示（这是录进去确定值）');

console.log('\n[2] 有行情：市值/盈亏算对，仓位按本金（不是 100%）');
r = run(h1, q600227(3.55, 9.91));
s = r.summary; row = r.rows[0];
eq(s.totalMarketValue, 1775, '市值 = 3.55 × 500 = 1775');
eq(s.totalProfit, 70, '盈亏 = 1775 - 1705 = 70');
eq(s.totalProfitPct, 4.11, '盈亏比例 = +4.11%');
eq(row.positionPct, 1.8, '仓位占比 = 1775 / 10万 ≈ 1.8%（旧版会算成 100%）');
eq(s.maxPositionPct, 1.8, '最大持仓占比不再是 100%');
ok(!/减仓/.test(row.recommendation.action), '1.8% 仓位不该被判成「过度集中」', row.recommendation.action);
eq(r.meta.pricedCount, 1, '行情覆盖 1/1');

console.log('\n[3] T+1：今天买的票，动作只能是「明日执行」');
eq(row.isTodayT1, true, 'addedAt = 今天 → T+1');
file_t1: {
  const acts = ['明日卖出', '明日止损', '明日止盈'];
  ok(acts.includes(row.recommendation.action) || row.recommendation.action === '继续持有',
    'T+1 当日不给「卖出」这种今天做不到的指令', row.recommendation.action);
}

console.log('\n[4] 止损口径：跌破 买入价×0.965（-3.5%）就提示，不是等到 -7%');
r = run(h1, q600227(3.20, -0.93));
row = r.rows[0];
ok(/止损/.test(row.recommendation.action), '3.20 已跌破止损线 3.296 → 触发止损', row.recommendation.action);
ok(/跌破止损线/.test(row.recommendation.reasons.join(' ')), '理由写清「跌破止损线 3.296」', row.recommendation.reasons);
ok(/T\+1/.test(row.recommendation.reasons[0]), 'T+1 时第一条理由说明今天不能卖', row.recommendation.reasons[0]);

// 非 T+1（昨天买的）→ 可以直接止损
const hOld = [Object.assign({}, h1[0], { addedAt: YESTERDAY })];
r = run(hOld, q600227(3.20, -0.93));
row = r.rows[0];
eq(row.recommendation.action, '止损', '非 T+1 时直接给「止损」');
eq(row.isTodayT1, false, 'addedAt 为昨天 → 不是 T+1');

console.log('\n[5] 未标注评级：不许出现「null 级 10% 上限」');
const hNoGrade = [Object.assign({}, h1[0], { grade: null, note: '' })];
r = run(hNoGrade, q600227(3.55, 9.91));
row = r.rows[0];
ok(!/null 级/.test(row.todayReview.checks.map(c => c.text).join(' ')), '不出现「null 级」字样');
ok(row.todayReview.checks.some(c => /未标注评级/.test(c.text)), '改成「未标注评级，不套用 S/A 上限」');

console.log('\n[6] 评级来自结构化字段，不依赖备注文本');
const hGrade = [{ code: '600227', name: '赤天化', quantity: 500, cost: 3.41, stop: 3.296, grade: 'S', note: '' }];
r = run(hGrade, q600227(3.55, 9.91));
row = r.rows[0];
ok(row.todayReview.checks.some(c => /评级 S 级/.test(c.text)), 'note 为空但 grade=S，仍能识别评级', row.todayReview.checks);

console.log('\n通过 ' + pass + ' 项，失败 ' + fail + ' 项');
if (fail) { console.log('持仓页回归未通过 ✗'); process.exit(1); }
console.log('持仓页回归全部通过 ✓');
