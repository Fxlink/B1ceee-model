/**
 * test_papersim.js —— 小冰实盘模拟交易引擎单测
 * 跑法：node server/test_papersim.js
 */
'use strict';
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const PS = require(path.join(ROOT, 'js', 'papersim.js'));

let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name); }
}
function eq(a, b, name) { ok(a === b, name + '（' + a + ' === ' + b + '）'); }

function makeSignal(picks) {
  return { date: '2026-11-26', picks: picks || [] };
}
function pick(o) {
  // 2026-12-07 闸门：只有 S 级会建仓，默认就给 S（≥82 分且昨日 ≥2 板）
  return Object.assign({
    code: '600467', name: '好当家', grade: 'S', score: 100, gap: 5,
    buy: 3.78, stop: 3.65, lu: 3.96, preClose: 3.6, lbc: 2, ystatus: 'limit_up'
  }, o || {});
}
function q(price, open, preClose) {
  return { price: price, open: open || price, high: price, low: price, preClose: preClose || price, changePct: 0 };
}
function tradingTime(h, m, s) {
  const d = new Date(2026, 10, 26, h, m, s || 0);   // 2026-11-26 是周四
  return d;
}

console.log('\n=== 小冰实盘引擎单测 ===\n');

// 1) 本金默认 10 万
{
  const e = PS.equity({ cash: 100000, positions: [] }, {});
  eq(e.capital, 100000, '本金默认 10 万');
  eq(e.total, 100000, '空仓总市值=本金');
  eq(e.pnl, 0, '空仓盈亏=0');
}

// 2) 非主板票不买（创业板/科创板/北交所）
{
  const r = PS.tick({ cash: 50000, positions: [], trades: [] },
    makeSignal([pick({ code: '300561', name: '汇金科技', grade: 'A' })]),
    { '300561': q(17.61) }, { now: tradingTime(9, 35), date: '2026-11-26' });
  eq(r.positions.length, 0, '创业板票不买入');
  eq(r.cash, 50000, '创业板票买入被拒，现金不变');
}

// 3) 9:30 前不交易
{
  const r = PS.tick({ cash: 50000, positions: [], trades: [] },
    makeSignal([pick()]), { '600467': q(3.78) }, { now: tradingTime(9, 20), date: '2026-11-26' });
  eq(r.phase.key, 'pre', '9:30 前阶段=pre');
  eq(r.actions.length, 0, '9:30 前不产生交易');
}

// 4) 周末不交易
{
  const sat = new Date(2026, 10, 21, 10, 0, 0);   // 2026-11-21 周六
  const r = PS.tick({ cash: 50000, positions: [], trades: [] },
    makeSignal([pick()]), { '600467': q(3.78) }, { now: sat, date: '2026-11-21' });
  eq(r.phase.key, 'holiday', '周末阶段=holiday');
  eq(r.actions.length, 0, '周末不交易');
}

// 5) 正常买入：主板 A 级首板高分，高开 4~7%，买入成功
{
  const r = PS.tick({ cash: 50000, positions: [], trades: [] },
    makeSignal([pick()]), { '600467': q(3.78) }, { now: tradingTime(9, 35), date: '2026-11-26' });
  eq(r.actions.length, 1, '买入 1 笔');
  eq(r.actions[0].type, 'buy', '动作类型=buy');
  eq(r.positions.length, 1, '持仓 1 只');
  ok(r.positions[0].shares >= 100, '买入股数>=100');
  ok(r.cash < 50000, '买入后现金减少');
  ok(r.cash > 0, '现金仍为正');
  eq(r.positions[0].date, '2026-11-26', '记录买入日期');
}

// 6) 去重：同一 code 当天不重复买入
{
  const after = PS.tick({ cash: 50000, positions: [], trades: [] },
    makeSignal([pick()]), { '600467': q(3.78) }, { now: tradingTime(9, 35), date: '2026-11-26' });
  const r2 = PS.tick({ cash: after.cash, positions: after.positions, trades: after.trades },
    makeSignal([pick()]), { '600467': q(3.80) }, { now: tradingTime(9, 40), date: '2026-11-26' });
  eq(r2.positions.length, 1, '重复信号不重复买入，持仓仍 1 只');
  eq(r2.actions.filter(a => a.type === 'buy').length, 0, '第二轮无新增买入');
}

// 7) T+1：当日买入当日不能卖
{
  const after = PS.tick({ cash: 50000, positions: [], trades: [] },
    makeSignal([pick()]), { '600467': q(3.78) }, { now: tradingTime(9, 35), date: '2026-11-26' });
  // 当日跌破止损，也不能卖
  const r2 = PS.tick({ cash: after.cash, positions: after.positions, trades: after.trades },
    makeSignal([pick()]), { '600467': q(3.40) }, { now: tradingTime(14, 0), date: '2026-11-26' });
  eq(r2.positions.length, 1, 'T+1：当日跌破止损仍持仓');
  eq(r2.positions[0].sold, false, 'T+1：当日未卖出');
  eq(r2.actions.filter(a => a.type === 'sell').length, 0, 'T+1：无卖出动作');
}

// 8) 次日可卖：跌破止损卖出（次日无新信号，只卖不买）
{
  const after = PS.tick({ cash: 50000, positions: [], trades: [] },
    makeSignal([pick()]), { '600467': q(3.78) }, { now: tradingTime(9, 35), date: '2026-11-26' });
  // 次日（11-27 周五）跌破止损，且无新信号 → 只卖
  const d2 = new Date(2026, 10, 27, 9, 35, 0);
  const r2 = PS.tick({ cash: after.cash, positions: after.positions, trades: after.trades },
    makeSignal([]), { '600467': q(3.40) }, { now: d2, date: '2026-11-27' });
  eq(r2.positions.length, 1, '次日持仓记录仍在');
  eq(r2.positions[0].sold, true, '次日跌破止损→卖出');
  ok(r2.positions[0].sellPrice > 0, '有卖出价');
  ok(r2.positions[0].pnl < 0, '跌破止损卖出→亏损');
  eq(r2.actions.filter(a => a.type === 'sell').length, 1, '产生 1 笔卖出动作');
  ok(r2.cash > after.cash, '卖出后现金回流');
}

// 9) 封板不卖：次日涨停持有
{
  const after = PS.tick({ cash: 50000, positions: [], trades: [] },
    makeSignal([pick()]), { '600467': q(3.78) }, { now: tradingTime(9, 35), date: '2026-11-26' });
  const d2 = new Date(2026, 10, 27, 9, 35, 0);
  const r2 = PS.tick({ cash: after.cash, positions: after.positions, trades: after.trades },
    makeSignal([pick()]), { '600467': q(3.96) }, { now: d2, date: '2026-11-27' });  // 涨停 3.96
  eq(r2.positions[0].sold, false, '封板持有不卖');
  eq(r2.actions.filter(a => a.type === 'sell').length, 0, '封板无卖出');
}

// 10) 无标的 → 空仓
{
  const r = PS.tick({ cash: 50000, positions: [], trades: [] },
    makeSignal([]), {}, { now: tradingTime(9, 35), date: '2026-11-26' });
  eq(r.positions.length, 0, '无标的保持空仓');
  eq(r.actions.length, 0, '无标的无操作');
}

// 11) 无报价不猜：不生成不存在的数据
{
  const r = PS.tick({ cash: 50000, positions: [], trades: [] },
    makeSignal([pick()]), {}, { now: tradingTime(9, 35), date: '2026-11-26' });
  // 买入不依赖报价（用竞价价），但卖出需要报价；这里买入仍成立
  eq(r.positions.length, 1, '有信号即可买入（买入用竞价价）');
}

// 12) S 级连板优先于 A 级
{
  const r = PS.tick({ cash: 50000, positions: [], trades: [] },
    makeSignal([
      pick({ code: '600111', name: 'A首板', grade: 'A', score: 95, lbc: 1 }),
      pick({ code: '600222', name: 'S连板', grade: 'S', score: 88, lbc: 2 })
    ]),
    { '600111': q(3.78), '600222': q(3.78) }, { now: tradingTime(9, 35), date: '2026-11-26' });
  ok(r.positions.length >= 1, '有买入');
  const first = r.positions[0];
  eq(first.grade, 'S', 'S 级连板排最前优先买');
}

// 13) 买入窗口约束：14:57（收盘集合竞价）后不开新仓；盘中/午后全天可条件触发（v1.14.22）
{
  const r = PS.tick({ cash: 50000, positions: [], trades: [] },
    makeSignal([pick()]), { '600467': q(3.78) }, { now: tradingTime(14, 58), date: '2026-11-26' });
  eq(r.phase.key, 'trading', '14:58 阶段=trading（收盘集合竞价，停止开新仓）');
  eq(r.actions.filter(a => a.type === 'buy').length, 0, '14:57 后不买入');
  eq(r.positions.length, 0, '14:57 后保持空仓');
}

// 13b) 全天条件触发：10:30 后、午后仍然可以买（取消早盘限制，v1.14.22）
{
  const late = PS.tick({ cash: 50000, positions: [], trades: [] },
    makeSignal([pick()]), { '600467': q(3.78) }, { now: tradingTime(10, 35), date: '2026-11-26' });
  eq(late.phase.key, 'buywin', '10:35 阶段=buywin（全天条件买入窗口）');
  eq(late.actions.filter(a => a.type === 'buy').length, 1, '10:35 可买入（不再限早盘）');
  const noon = PS.tick({ cash: 50000, positions: [], trades: [] },
    makeSignal([pick()]), { '600467': q(3.78) }, { now: tradingTime(13, 50), date: '2026-11-26' });
  eq(noon.actions.filter(a => a.type === 'buy').length, 1, '13:50 午后可买入（全天条件触发）');
}

// 14) 买入窗口：9:30–14:57 内可买
{
  const r = PS.tick({ cash: 50000, positions: [], trades: [] },
    makeSignal([pick()]), { '600467': q(3.78) }, { now: tradingTime(10, 15), date: '2026-11-26' });
  eq(r.phase.key, 'buywin', '10:15 阶段=buywin（条件买入窗口）');
  eq(r.actions.filter(a => a.type === 'buy').length, 1, '10:15 仍在窗口内可买');
}

// 15) 一字板/封死涨停买不进：现价≈涨停价，跳过买入
{
  const r = PS.tick({ cash: 50000, positions: [], trades: [] },
    makeSignal([pick()]), { '600467': { price: 3.96, open: 3.96, high: 3.96, low: 3.96, preClose: 3.6, changePct: 10, limitUp: 3.96, limitDown: 3.24 } },
    { now: tradingTime(9, 35), date: '2026-11-26' });
  eq(r.actions.filter(a => a.type === 'buy').length, 0, '封死涨停不买入');
  eq(r.actions.filter(a => a.type === 'skip').length, 1, '产生 1 笔 skip（买不进）');
  eq(r.positions.length, 0, '封死涨停保持空仓');
}

// 16) 未封板（现价 < 涨停价）正常买
{
  const r = PS.tick({ cash: 50000, positions: [], trades: [] },
    makeSignal([pick()]), { '600467': { price: 3.78, open: 3.78, high: 3.85, low: 3.70, preClose: 3.6, changePct: 5, limitUp: 3.96, limitDown: 3.24 } },
    { now: tradingTime(9, 35), date: '2026-11-26' });
  eq(r.actions.filter(a => a.type === 'buy').length, 1, '未封板正常买入');
}

// 17) 单日回撤停手：当日浮亏达 -5%，停止开新仓（只做持仓管理）
{
  // 构造一笔「今日已买入」的持仓（T+1 当日不卖），现价较开盘 -5.5%，回撤持续存在
  const acct = {
    capital: 100000, cash: 1000,
    positions: [{ code: '600227', name: '赤天化', grade: 'A', date: '2026-11-26',
      buy: 3.416, shares: 30000, amount: 102480, stop: 3.296, lu: 3.55, sold: false }],
    trades: []
  };
  // 开盘 3.416，现价 3.228（较开盘 -5.5%），触发回撤停手
  const quotes = { '600227': { price: 3.228, open: 3.416, high: 3.45, low: 3.20, preClose: 3.42, changePct: -5.5 } };
  const r = PS.tick(acct, makeSignal([pick()]), Object.assign(quotes, { '600467': q(3.78) }),
    { now: tradingTime(9, 40), date: '2026-11-26', capital: 100000 });
  eq(r.actions.filter(a => a.type === 'buy').length, 0, '回撤达 -5% 不买入');
  eq(r.actions.some(a => a.type === 'skip' && /回撤/.test(a.reason)), true, '产生回撤停手 skip 说明');
}

// 18) 单日回撤未达 -5%，仍可正常开新仓
{
  const dd = PS.dailyDrawdown({ cash: 100000, positions: [] }, {});
  eq(dd, 0, '空仓单日回撤=0');
  // 持仓小幅下跌（-1%），dailyDrawdown 应落在 (-0.05, 0) 区间，不触发停手
  const acct2 = { capital: 100000, cash: 0, positions: [{ code: '600227', date: '2026-11-25', buy: 3.416, shares: 10000, amount: 34160, stop: 3.296, sold: false }] };
  const dd2 = PS.dailyDrawdown(acct2, { '600227': { price: 3.38, open: 3.416, preClose: 3.42 } });
  eq(dd2 <= -0.05, false, '小幅下跌不触发停手（回撤 > -5%）');
}

// 19) review：复盘归类（纪律本质）——止损单归 stop_loss
{
  const acct = { capital: 100000, cash: 0, positions: [
    { code: '601086', name: '国芳', grade: 'A', date: '2026-11-25', buy: 11.2, shares: 1000, amount: 11200, stop: 10.81, sold: true, sellPrice: 10.8, sellDate: '2026-11-26', sellReason: '跌破止损 10.81，次日开盘执行线离场', pnl: -400, pnlPct: -3.57 }
  ] };
  const rv = PS.review(acct);
  eq(rv.summary.settled, 1, '结算 1 笔');
  eq(rv.summary.loss, 1, '亏损 1 笔');
  eq(rv.summary.winRate, 0, '胜率 0%');
  eq(!!rv.lessons.stop_loss, true, '止损单归类到 stop_loss');
  eq(rv.lessons.stop_loss.length, 1, 'stop_loss 有 1 条');
}

// 20) review：高开追高（gap>7%）归 chase_high；盈利单不记错题
{
  const acct = { capital: 100000, cash: 0, positions: [
    { code: '600001', name: '追高票', grade: 'A', gap: 8.5, date: '2026-11-25', buy: 5, shares: 1000, amount: 5000, stop: 4.83, sold: true, sellPrice: 4.5, sellDate: '2026-11-26', sellReason: '冲高回落', pnl: -500, pnlPct: -10 },
    { code: '600002', name: '盈利票', grade: 'S', gap: 5, date: '2026-11-25', buy: 3, shares: 1000, amount: 3000, stop: 2.9, sold: true, sellPrice: 3.5, sellDate: '2026-11-26', sellReason: '封板持有后次日冲高卖出', pnl: 500, pnlPct: 16.67 }
  ] };
  const rv = PS.review(acct);
  eq(rv.summary.settled, 2, '结算 2 笔');
  eq(rv.summary.win, 1, '盈利 1 笔');
  eq(rv.summary.loss, 1, '亏损 1 笔');
  eq(rv.summary.winRate, 50, '胜率 50%');
  eq(!!rv.lessons.chase_high, true, '追高票归类 chase_high');
  eq(!!rv.lessons.stop_loss, false, '盈利票不记入错题本（无 stop_loss）');
  eq(rv.summary.maxLoss, -500, '最大单笔亏损 -500');
  eq(rv.summary.maxWin, 500, '最大单笔盈利 500');
}

console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
