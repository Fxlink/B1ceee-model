/**
 * v2.3.29 用例：小冰同学＝集大成（四家教材买点并集）
 * 口径（用户 2026-12-14）：
 *   · 小冰同学可以结合所有教材 → 三家当天成立的买点并进小冰账户，同一只票只留一条；
 *   · 买价 / 止损 / 卖出理由一律沿用「给出这个买点的那家教材」，不自己拍数字；
 *   · 庄主 / 周期女王 / 龙行刺 各守本派，像本人操作实盘，不因为并集多出票；
 *   · 一字板仍然谁都不买。
 */
const assert = require('assert');
const { buildXiaobingUnion, planFor } = require('./auto_track_once.js');

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + ' — ' + e.message); }
}

// 三家候选（给什么就是什么，并集层只负责搬运，不重算教材判定）
const zz = {
  strategy: 'zhuangzhu', code: '600001', name: '庄主票', stop: null,
  planBuy: { from: 10.30, to: 10.62, basis: '9:30 开盘价起，最高不超过昨收 +5%' },
  pct: 30, basePct: 30, mode: 'range', planText: '收盘确认破买入日最低价 → 次日开盘走'
};
const lxs = {
  strategy: 'lxs', code: '600002', name: '龙行刺票', stopPct: 4,
  planBuy: { from: 8.10, to: 8.30 }, pct: 30, basePct: 30, mode: 'lxs',
  planText: '龙行刺三买点'
};
const zq = {
  strategy: 'zqnvwang', code: '600003', name: '女王票', stop: null,
  planBuy: { from: 20.10, to: 20.70 }, pct: 20, basePct: 20, mode: 'range',
  planText: '领涨确认后回踩买'
};
const xbSelf = {
  strategy: 'xiaobing', code: '600009', name: '小冰本源票', stop: 9.65,
  orderLow: 9.80, orderHigh: 9.95, aucPrice: 9.85, buyMid: 9.87,
  pct: 20, basePct: 20, mode: 'xb', planText: '9:30 后按小冰买点触发'
};

console.log('小冰同学并集  v2.3.29');
console.log('— 1. 三家各自成立的买点，并进小冰同学账户 —');
t('庄主/龙行刺/女王各一只 → 小冰同学新增 3 只', () => {
  const r = buildXiaobingUnion([zz, lxs, zq], { enable: true });
  assert.strictEqual(r.added, 3);
  const xb = r.cands.filter(c => c.strategy === 'xiaobing');
  assert.strictEqual(xb.length, 3);
  const codes = xb.map(c => c.code).sort();
  assert.deepStrictEqual(codes, ['600001', '600002', '600003']);
});

t('每只并集票都带 teach，说明买点来自哪家教材', () => {
  const r = buildXiaobingUnion([zz, lxs, zq], { enable: true });
  const m = {};
  r.cands.filter(c => c.strategy === 'xiaobing').forEach(c => { m[c.code] = c.teach; });
  assert.strictEqual(m['600001'], 'zhuangzhu');
  assert.strictEqual(m['600002'], 'lxs');
  assert.strictEqual(m['600003'], 'zqnvwang');
});

t('买点区间原样沿用来源教材，不重算', () => {
  const r = buildXiaobingUnion([zz], { enable: true });
  const c = r.cands.filter(x => x.strategy === 'xiaobing')[0];
  assert.deepStrictEqual(c.planBuy, zz.planBuy);
  assert.strictEqual(c.pct, 20);         // 小冰账户单票 20% 上限
  assert.ok(/沿用庄主口径/.test(c.planText));
});

console.log('— 2. 去重：同一只票多家选中只留一条 —');
t('庄主 + 龙行刺 同票 → 小冰只有一条，来源取优先级（龙行刺 > 庄主）', () => {
  const dup = Object.assign({}, zz, { code: '600002', name: '同一只' });
  const r = buildXiaobingUnion([dup, lxs], { enable: true });
  const xb = r.cands.filter(c => c.strategy === 'xiaobing');
  assert.strictEqual(xb.length, 1);
  assert.strictEqual(xb[0].teach, 'lxs');
  assert.deepStrictEqual(xb[0].alsoBy, ['zhuangzhu']);
});

t('小冰本源已选中 + 庄主也选中 → 不重复建单，只补 alsoBy', () => {
  const zzSame = Object.assign({}, zz, { code: '600009' });
  const r = buildXiaobingUnion([xbSelf, zzSame], { enable: true });
  const xb = r.cands.filter(c => c.strategy === 'xiaobing');
  assert.strictEqual(xb.length, 1);
  assert.strictEqual(xb[0].code, '600009');
  assert.deepStrictEqual(xb[0].alsoBy, ['zhuangzhu']);
  assert.strictEqual(xb[0].teach, undefined);   // 本源票没有 teach，仍走小冰自己的口径
});

console.log('— 3. 三家人不受影响 —');
t('并集不改变原本三家的候选数量与策略归属', () => {
  const before = [zz, lxs, zq];
  const r = buildXiaobingUnion(before, { enable: true });
  ['zhuangzhu', 'lxs', 'zqnvwang'].forEach(s => {
    assert.strictEqual(r.cands.filter(c => c.strategy === s).length, 1);
  });
  assert.strictEqual(before.length, 3);   // 入参数组不被改写
});

t('enable=false 时完全不动（回退单一口径）', () => {
  const r = buildXiaobingUnion([zz, lxs, zq], { enable: false });
  assert.strictEqual(r.added, 0);
  assert.strictEqual(r.cands.length, 3);
  assert.strictEqual(r.cands.filter(c => c.strategy === 'xiaobing').length, 0);
});

t('庄主备选（watchOnly）不参与并集，不会被当成买点', () => {
  const alt = Object.assign({}, zz, {
    code: '600005', name: '庄主备选票', watchOnly: true, pct: 0, basePct: 0,
    planText: '庄主备选（教材只给 1 只主买，备选只观察不下单）'
  });
  const r = buildXiaobingUnion([zz, alt], { enable: true });
  const xb = r.cands.filter(c => c.strategy === 'xiaobing');
  assert.strictEqual(xb.length, 1);
  assert.strictEqual(xb[0].code, '600001');   // 只搬主买，不搬备选
});

console.log('— 4. 一字板仍是谁都不买 —');
t('并集票的一字板：planFor 直接 skip，不生成买点', () => {
  const oneWord = {
    strategy: 'xiaobing', teach: 'zhuangzhu', code: '600004', name: '一字票',
    aucPrice: 11.00, limitUp: 11.00, pct: 20, basePct: 20
  };
  const q = { preClose: 10.0, price: 11.00 };
  const pool = [{ code: '600004', name: '一字票', preClose: 10.0, price: 11.00, limitUp: 11.00 }];
  const p = planFor(oneWord, q, pool, { mode: 'open' });
  assert.strictEqual(p.skip, true);
  assert.ok(/一字板|涨停/.test(p.skipReason));
});

t('并集票按来源教材给买点：庄主口径走 buyRange 区间，不被小冰开盘价覆盖', () => {
  const c = {
    strategy: 'xiaobing', teach: 'zhuangzhu', code: '600001', name: '庄主票',
    planBuy: { from: 10.30, to: 10.62 }, pct: 20, basePct: 20
  };
  const q = { preClose: 10.0, open: 10.30, price: 10.40 };
  const pool = [{ code: '600001', name: '庄主票', preClose: 10.0, open: 10.30, price: 10.40 }];
  const p = planFor(c, q, pool, { mode: 'open' });
  assert.strictEqual(p.skip, false);
  assert.strictEqual(p.planLow, 10.30);
  assert.ok(p.planHigh >= 10.30);
});

console.log('');
console.log(pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);