/**
 * mode_select.js 用例：小冰取长补短——模式×周期 胜率/期望择优
 * 口径（2026-12-18 用户定稿）：
 *  - 综合胜率 + 平均溢价，贝叶斯收缩到全局基准；
 *  - 三家各自阶段分别统计；每格 ≥10 笔才覆盖教材默认排序；
 *  - 最优模式排前、仓位倾斜，其余保留观察，不直接踢出。
 */
const assert = require('assert');
const MS = require('../js/mode_select.js');

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + ' — ' + e.message); }
}

console.log('模式择优层  mode_select');

console.log('— 1. 模式归一化 —');
t('庄主：非回封=竞价弱转强，回封=回封弱转强', () => {
  assert.strictEqual(MS.classifyMode({ strategy: 'zhuangzhu', openBreak: false }), 'zz_auction');
  assert.strictEqual(MS.classifyMode({ strategy: 'zhuangzhu', openBreak: true }), 'zz_refill');
});
t('女王=领涨回踩低吸；龙行刺买一/买三按回封区分', () => {
  assert.strictEqual(MS.classifyMode({ strategy: 'zqnvwang' }), 'zq_pullback');
  assert.strictEqual(MS.classifyMode({ strategy: 'lxs', openBreak: false }), 'lxs_buy1');
  assert.strictEqual(MS.classifyMode({ strategy: 'lxs', openBreak: true }), 'lxs_refill');
  assert.strictEqual(MS.classifyMode({ strategy: 'lxs', lxsMode: 'refill' }), 'lxs_refill');
});
t('小冰本源=开盘一笔；并集票沿用来源教材模式', () => {
  assert.strictEqual(MS.classifyMode({ strategy: 'xiaobing' }), 'xb_open');
  assert.strictEqual(MS.classifyMode({ strategy: 'xiaobing', teach: 'lxs' }), 'lxs_buy1');
  assert.strictEqual(MS.classifyMode({ strategy: 'xiaobing', teach: 'zhuangzhu', openBreak: true }), 'zz_refill');
});

console.log('— 2. 统计聚合 —');
function rec(strategy, mode, phase, pnl) {
  return { status: 'closed', strategy, teach: null, mode, pnlPct: pnl,
    phaseAtBuy: { zhuangzhu: null, zqnvwang: null, lxs: null }, ...{ phase } };
}
// 注：phaseAtBuy 由账本写入；这里直接在记录上放 teacher 阶段供聚合读取
function makeRec(teacher, phase, mode, pnl) {
  const r = { status: 'closed', strategy: teacher, teach: null, mode, pnlPct: pnl,
    phaseAtBuy: {} };
  r.phaseAtBuy[teacher] = phase;
  return r;
}

t('按(策略,阶段,模式)聚合笔数/胜率/均盈', () => {
  const records = [
    makeRec('zhuangzhu', 'ferment', 'zz_auction', 3),
    makeRec('zhuangzhu', 'ferment', 'zz_auction', -1),
    makeRec('zhuangzhu', 'ferment', 'zz_auction', 5),
    makeRec('zhuangzhu', 'ferment', 'zz_refill', -4),
    makeRec('zqnvwang', 'confirm', 'zq_pullback', 2)
  ];
  const stats = MS.buildStats(records);
  const a = stats.cells['zhuangzhu:ferment:zz_auction'];
  assert.strictEqual(a.n, 3);
  assert.strictEqual(a.wins, 2);
  assert.strictEqual(+(a.winRate * 100).toFixed(1), 66.7);
  assert.strictEqual(a.meanPnl, 7 / 3);
  assert.strictEqual(stats.baseline.n, 5);
});

t('未结算记录不进统计；缺 pnl 不计入', () => {
  const records = [
    makeRec('lxs', 'chaos', 'lxs_buy1', 4),
    { status: 'holding', strategy: 'lxs', pnlPct: null },
    makeRec('lxs', 'chaos', 'lxs_buy1', null)
  ];
  const stats = MS.buildStats(records);
  assert.strictEqual(stats.baseline.n, 1);
});

console.log('— 3. 择优排序 —');
t('样本不足门槛：不抬高任何一只，保持原顺序', () => {
  const records = [makeRec('lxs', 'chaos', 'lxs_buy1', 3)];
  const stats = MS.buildStats(records);
  const cands = [
    { strategy: 'lxs', code: '1', mode: 'lxs_buy1', phaseAtBuy: { lxs: 'chaos' } },
    { strategy: 'lxs', code: '2', mode: 'lxs_refill', phaseAtBuy: { lxs: 'chaos' } }
  ];
  const ranked = MS.rank(cands, stats);
  assert.ok(ranked.every(r => !r.enough && !r.favored));
  assert.strictEqual(ranked[0].code, '1');
});

t('样本够：历史更优的模式被标优选并排前面', () => {
  const records = [];
  // lxs_buy1 10 笔全胜 +5；lxs_refill 10 笔全负 -3
  for (let i = 0; i < 10; i++) {
    records.push(makeRec('lxs', 'chaos', 'lxs_buy1', 5));
    records.push(makeRec('lxs', 'chaos', 'lxs_refill', -3));
  }
  const stats = MS.buildStats(records);
  const cands = [
    { strategy: 'lxs', code: 'bad', mode: 'lxs_refill', phaseAtBuy: { lxs: 'chaos' } },
    { strategy: 'lxs', code: 'good', mode: 'lxs_buy1', phaseAtBuy: { lxs: 'chaos' } }
  ];
  const ranked = MS.rank(cands, stats);
  assert.strictEqual(ranked[0].code, 'good');
  assert.strictEqual(ranked[0].favored, true);
  assert.strictEqual(ranked[1].favored, false);
  assert.ok(ranked[0].enough);
});

t('阶段隔离：发酵期的优选不被退潮期样本拉走', () => {
  const records = [];
  for (let i = 0; i < 10; i++) {
    records.push(makeRec('zhuangzhu', 'ferment', 'zz_auction', 4));   // 发酵期优
    records.push(makeRec('zhuangzhu', 'retreat', 'zz_refill', -2)); // 退潮期差
  }
  const stats = MS.buildStats(records);
  const cands = [
    { strategy: 'zhuangzhu', code: 'a', mode: 'zz_auction', phaseAtBuy: { zhuangzhu: 'ferment' } },
    { strategy: 'zhuangzhu', code: 'b', mode: 'zz_refill', phaseAtBuy: { zhuangzhu: 'retreat' } }
  ];
  const ranked = MS.rank(cands, stats);
  const good = ranked.find(r => r.code === 'a');
  const bad = ranked.find(r => r.code === 'b');
  assert.ok(good.enough && good.favored);
  // 退潮期 refill 虽为该阶段唯一样本，但期望为负，不抬高为优选
  assert.strictEqual(bad.favored, false);
});

console.log('');
console.log(pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);
