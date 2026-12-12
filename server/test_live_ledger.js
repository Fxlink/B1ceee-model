/**
 * test_live_ledger.js —— 四账户资金账本（手续费 / 分仓 / 跨日滚动）单测
 * 跑法：node server/test_live_ledger.js
 */
'use strict';
const path = require('path');
const L = require(path.join(__dirname, 'live_ledger.js'));

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; }
  else { fail++; console.log('  [x] ' + name + (extra ? '  → ' + JSON.stringify(extra) : '')); }
}
function near(a, b, tol) { return Math.abs(Number(a) - Number(b)) <= (tol == null ? 1e-6 : tol); }

// 1) 手续费：买入 6930 元 → 佣金 5（最低）+ 过户 0.07
let f = L.feeOf(6930, 'buy');
ok(near(f.commission, 5), '买入佣金按最低 5 元', f);
ok(near(f.transfer, 0.07), '买入过户费万 0.1', f);
ok(near(f.total, 5.07), '买入费用合计 5.07', f);

// 2) 卖出 6930 元 → 佣金 5 + 过户 0.07 + 印花税 3.47
f = L.feeOf(6930, 'sell');
ok(near(f.stamp, 3.47), '卖出印花税 0.05%', f);
ok(near(f.total, 8.53), '卖出费用合计 8.53（5 + 0.07 + 3.46）', f);

// 3) 大额：10 万成交额，佣金按万 2.5 = 25（高于最低 5）
f = L.feeOf(100000, 'buy');
ok(near(f.commission, 25), '大额佣金按万 2.5', f);

// 4) 预算 → 股数：1 万预算 / 6.93 元 → 1400 股（含费用不超预算）
ok(L.qtyForBudget(10000, 6.93) === 1400, '1 万预算买 6.93 元的票 = 14 手', L.qtyForBudget(10000, 6.93));

// 5) 现金不够 1 手 → 0
ok(L.qtyForBudget(600, 6.93) === 0, '600 元买不起 1 手 6.93 元', L.qtyForBudget(600, 6.93));

// 6) 开仓：现金扣成交额 + 费用
let led = L.freshLedger('20261203');
let r = L.openPosition(led, 'xiaobing', {
  id: 'x1', strategy: 'xiaobing', code: '000716', name: '黑芝麻',
  buyDate: '20261203', buyTs: '2026-12-03 09:30:07', buyPrice: 6.93, qty: 1400,
  sellDate: '20261204', sourceDate: '20261203'
});
ok(r.ok, '开仓成功', r);
ok(near(led.accounts.xiaobing.cash, 90292.90, 0.02), '现金 = 10 万 - 9702 - 5.10', led.accounts.xiaobing.cash);
ok(near(led.accounts.xiaobing.fees, 5.10, 0.02), '买入费用入账 5.10', led.accounts.xiaobing.fees);
ok(led.accounts.xiaobing.positions.length === 1, '持仓 1 条');

// 7) 权益 = 现金 + 持仓成本（无行情时）
let eq = L.equityOf(led.accounts.xiaobing, null);
ok(near(eq.equity, 99994.90, 0.02), '按成本估权益只少手续费', eq);

// 8) 卖出：回款扣费，realized 记净额
let c = L.closePosition(led, 'xiaobing', 'x1', 7.50, 'D2 收盘卖', { date: '20261204' });
ok(!!c, '平仓成功');
let expAmount = 1400 * 7.50;
let expSellFee = 10.36;   // 5 佣金 + 0.10 过户 + 5.25 印花税，四舍五入后 10.36
let expNet = 782.54;     // 798 毛利 - 5.10 买入费 - 10.36 卖出费
ok(near(c.netPnl, expNet, 0.02), '净盈亏 = 毛利 - 双边费用', { got: c.netPnl, want: expNet });
ok(near(led.accounts.xiaobing.cash, 100782.54, 0.02),
  '卖出后现金回笼', led.accounts.xiaobing.cash);
ok(near(led.accounts.xiaobing.realized, expNet, 0.02), '已实现记净额', led.accounts.xiaobing.realized);
ok(led.accounts.xiaobing.closed === 1, '结算笔数 +1');
ok(led.accounts.xiaobing.wins === (expNet > 0 ? 1 : 0), '盈利笔数按净额判');

// 9) 亏完一轮后本金变小：下一笔预算用当前权益，不是回满 10 万
let small = L.freshLedger('20261203');
small.accounts.zhuangzhu.cash = 40000;
small.accounts.zhuangzhu.realized = -60000;
let e2 = L.equityOf(small.accounts.zhuangzhu, null);
ok(near(e2.equity, 40000), '亏掉 6 万后权益只剩 4 万', e2);
ok(L.qtyForBudget(e2.equity * 0.3, 10) === 1100, '4 万 × 30% 买 10 元 = 11 手（12 手加手续费超预算）', L.qtyForBudget(e2.equity * 0.3, 10));

// 10) 现金约束：预算够但现金不够 → 按现金买
ok(L.affordableQty(5000, 6.93) === 700, '5000 元最多 7 手 6.93', L.affordableQty(5000, 6.93));

// 11) 买入超现金 → 拒单
let led2 = L.freshLedger('20261203');
led2.accounts.lxs.cash = 2000;
let bad = L.openPosition(led2, 'lxs', {
  id: 'y1', strategy: 'lxs', code: '000001', name: '平安银行',
  buyDate: '20261203', buyTs: '2026-12-03 09:31:12', buyPrice: 12, qty: 500, sellDate: '20261204'
});
ok(!bad.ok && bad.reason === 'cash', '现金不足时拒单，不出现负现金', bad);
ok(near(led2.accounts.lxs.cash, 2000), '拒单后现金不变', led2.accounts.lxs.cash);

// 12) 重复平仓 → 第二次返回 null（不会重复记盈亏）
ok(L.closePosition(led, 'xiaobing', 'x1', 7.5, 'again', { date: '20261204' }) === null, '同一持仓不会被卖两次');

// 13) T+1 硬门槛：今天买的今天卖不掉（不管哪套战法、不管止损）
let t1 = L.freshLedger('20261210');
L.openPosition(t1, 'lxs', {
  id: 't1a', strategy: 'lxs', code: '603929', name: '亚翔集成',
  buyDate: '20261210', buyTs: '2026-12-10 09:30:05', buyPrice: 25, qty: 500,
  planStop: 24, sellDate: '20261211'
});
const before = t1.accounts.lxs.cash;
const blk = L.closePosition(t1, 'lxs', 't1a', 23.8, '盘中触及 4% 止损', { date: '20261210' });
ok(!!blk && blk.blocked === 't1', '当日买入当日卖 → 被 T+1 拦住', blk);
ok(t1.accounts.lxs.positions.length === 1, '被拦住后持仓仍在');
ok(near(t1.accounts.lxs.cash, before), '被拦住后现金不变', t1.accounts.lxs.cash);
const nextDay = L.closePosition(t1, 'lxs', 't1a', 24, '次日开盘走', { date: '20261211' });
ok(!!nextDay && nextDay.closePrice === 24, '次一交易日可以正常卖出', nextDay);
ok(t1.accounts.lxs.positions.length === 0, '次日卖出后持仓清空');

console.log('\n账本单测：' + pass + ' 项通过' + (fail ? '，' + fail + ' 项失败' : '') );
process.exitCode = fail ? 1 : 0;
