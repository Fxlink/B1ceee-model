/**
 * v2.3.24 用例：开板可买（回封买点）+ 「可买」参考推送
 * 口径（用户 2026-12-14 拍板）：
 *  - 9:25 竞价封死＝买不到，四本账都不买
 *  - 盘中开板后重新封回（涨停价）＝教材买点，龙行刺买三·回封 / 庄主弱转强照买、计入胜率、推通知
 *  - 小冰（9:30 开盘价口径）、周期女王（要回踩）开板不追
 *  - 买点成立但没成交（挂不进/资金不足/账本拒单）也要推一条「可买」参考，同人同票一天一条
 */
const assert = require('assert');
const { planFor, pushBuyable } = require('./auto_track_once.js');

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + ' — ' + e.message); }
}

function mkOneWord(strategy, extra) {
  return Object.assign({
    strategy, code: '000721', name: '西安饮食',
    aucPrice: 10.05, limitUp: 10.05, lbc: 6, score: 62, grade: 'A'
  }, extra || {});
}
const QUOTE = { preClose: 9.14, price: 10.05 };   // 10.05 = 涨停价
const POOL = [{ code: '000721', name: '西安饮食', price: 10.05, preClose: 9.14, limitUp: 10.05 }];
const ENTRY = { mode: 'open' };

console.log('开板可买 / 可买参考  v2.3.24');
console.log('— 1. 竞价封死、没开板：四人都不买 —');
t('未标 openBreak 的龙行刺：直接跳过，不给回封计划', () => {
  const p = planFor(mkOneWord('lxs'), QUOTE, POOL, ENTRY);
  assert.strictEqual(p.skip, true);
  assert.ok(/涨停/.test(p.skipReason));
  assert.strictEqual(p.planLow, null);
});

console.log('— 2. 已开板：龙行刺 / 庄主 走回封买点 —');
t('龙行刺 openBreak：涨停价成交 + 买三·回封 + 4% 止损口径', () => {
  const p = planFor(mkOneWord('lxs', { openBreak: true }), QUOTE, POOL, ENTRY);
  assert.strictEqual(p.skip, false);
  assert.strictEqual(p.planPrice, 10.05);
  assert.strictEqual(p.allowAtLimit, true);
  assert.strictEqual(p.lxsMode, 'refill');
  assert.strictEqual(p.openBreakMode, 'reseal');
  assert.ok(/回封/.test(p.planNote));
});
t('庄主 openBreak：涨停价成交 + 弱转强·回封', () => {
  const p = planFor(mkOneWord('zhuangzhu', { openBreak: true }), QUOTE, POOL, ENTRY);
  assert.strictEqual(p.skip, false);
  assert.strictEqual(p.planPrice, 10.05);
  assert.strictEqual(p.allowAtLimit, true);
  assert.strictEqual(p.openBreakMode, 'reseal');
  assert.ok(/弱转强/.test(p.planNote));
});

console.log('— 3. 已开板：小冰 / 女王 不追 —');
t('小冰 openBreak：跳过，理由是开盘价口径不追', () => {
  const p = planFor(mkOneWord('xiaobing', { openBreak: true }), QUOTE, POOL, ENTRY);
  assert.strictEqual(p.skip, true);
  assert.ok(/开盘价/.test(p.skipReason));
});
t('周期女王 openBreak：跳过，理由是等回踩', () => {
  const p = planFor(mkOneWord('zqnvwang', { openBreak: true }), QUOTE, POOL, ENTRY);
  assert.strictEqual(p.skip, true);
  assert.ok(/回踩/.test(p.skipReason));
});

console.log('— 4. 「可买」参考推送 —');
t('买点成立但挂不进：写一条 buyable，字段齐全', () => {
  const store = {};
  const r = { date: '20261214', strategy: 'lxs', code: '000721', name: '西安饮食', planNote: '买三·回封' };
  const n = pushBuyable(store, r, { at: '09:41:12', price: 10.05, limitUp: 10.05, qty: 0, reason: '触发价即涨停，挂不进' });
  assert.strictEqual(n, 1);
  const a = store.alerts[0];
  assert.strictEqual(a.type, 'buyable');
  assert.strictEqual(a.strategy, 'lxs');
  assert.strictEqual(a.code, '000721');
  assert.strictEqual(a.price, 10.05);
  assert.strictEqual(a.limitUp, 10.05);
  assert.strictEqual(a.ts, '20261214 09:41:12');
  assert.strictEqual(a.id, '20261214|buyable|lxs|000721');
});
t('同人同票同一天只记一条（不刷屏）', () => {
  const store = {};
  const r = { date: '20261214', strategy: 'zhuangzhu', code: '600126', name: '杭钢股份' };
  pushBuyable(store, r, { at: '09:35:00', price: 5.1, reason: '资金不足' });
  const n2 = pushBuyable(store, r, { at: '09:50:00', price: 5.2, reason: '资金不足' });
  assert.strictEqual(n2, 0);
  assert.strictEqual(store.alerts.length, 1);
  assert.strictEqual(store.alerts[0].at, '09:35:00');
});
t('不同人同票各自一条（四本账互不共用）', () => {
  const store = {};
  pushBuyable(store, { date: '20261214', strategy: 'lxs', code: '000721' }, { at: '09:31:00', price: 10.05 });
  pushBuyable(store, { date: '20261214', strategy: 'zhuangzhu', code: '000721' }, { at: '09:31:00', price: 10.05 });
  assert.strictEqual(store.alerts.length, 2);
  assert.notStrictEqual(store.alerts[0].id, store.alerts[1].id);
});
t('缺 store / 缺 code 时安全返回，不抛错', () => {
  assert.strictEqual(pushBuyable(null, { date: '20261214', code: '1' }, {}), 0);
  assert.strictEqual(pushBuyable({}, { date: '20261214' }, {}), 0);
});

console.log('— 5. 单点计划必须带容忍带（v2.3.26 实测修复）—');
t('庄主单点买点 9.87 → 区间 9.82~9.97，不再只有一分钱', () => {
  const c = {
    strategy: 'zhuangzhu', code: '002045', name: '国光电器', aucPrice: 9.87,
    planBuy: { from: 9.87, to: 9.87, basis: '9:30 开盘价买入' }
  };
  const q = { preClose: 9.55, price: 9.87, open: 9.87 };
  const pool = [{ code: '002045', name: '国光电器', price: 9.87, preClose: 9.55 }];
  const p = planFor(c, q, pool, ENTRY);
  assert.strictEqual(p.skip, false);
  assert.strictEqual(p.planLow, 9.82);   // 9.87 × 0.995
  assert.strictEqual(p.planHigh, 9.97);  // 9.87 × 1.01
  assert.ok(/容忍带/.test(p.planNote));
});
t('回封买点不套容忍带：仍然只能是涨停价', () => {
  const p = planFor(mkOneWord('lxs', { openBreak: true }), QUOTE, POOL, ENTRY);
  assert.strictEqual(p.planLow, 10.05);
  assert.strictEqual(p.planHigh, 10.05);
  assert.ok(!/容忍带/.test(p.planNote));
});

console.log('\n通过 ' + pass + ' / ' + (pass + fail));
process.exit(fail ? 1 : 0);
