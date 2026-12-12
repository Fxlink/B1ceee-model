/**
 * topstrategy.js · 阶段页顶部「当前主战法」验证
 * 口径：近一个月表现为主，全窗口胜率为辅，结合当前行情。
 * 运行：node server/test_topstrategy.js
 */
const path = require('path');
const TOP = require(path.join(__dirname, '..', 'js', 'topstrategy.js'));
const lib = require(path.join(__dirname, '..', 'data', 'tactics-library.json'));
const bt = require(path.join(__dirname, '..', 'data', 'auction-backtest-result.json'));

global.window = global;
require(path.join(__dirname, '..', 'js', 'auction.js'));
const base = global.AUCTION.BACKTEST_BASE;

let pass = 0, fail = 0;
function ok(cond, msg, extra) {
  if (cond) { pass++; console.log('  ✓ ' + msg); }
  else { fail++; console.log('  ✗ ' + msg + (extra === undefined ? '' : '  → 实际 ' + JSON.stringify(extra))); }
}

const ctx = {
  tacticsLib: lib,
  backtest: base,
  btDaily: bt.dailyEquity,
  backtestSentiment: bt.bySentiment,
  market: { limitUp: 84, heat: 84, regime: 'up' }
};

console.log('\n[1] pick —— 近一个月优先，不再一口咬死全窗口最高');
ok(TOP.pick({}) === null, '没有任何来源时返回 null');
const top = TOP.pick(ctx);
ok(top && top.id === 'auction-s', '有近 30 日数据时选竞价 S 级为主战法', top && top.id);
ok(top && top.recent && top.recent.kind === '按日' && top.recent.n === 30, '近月口径是 30 个交易日按日胜率', top && top.recent);
ok(top && top.recent.winRate === 40, '近 30 日按日胜率 40%（12/30）', top && top.recent && top.recent.winRate);
ok(top && top.backups && top.backups.some(x => x.id === 'chip-breakout'), '全窗口 57.5% 的筹码突破降为辅助', top && top.backups);
ok(top && top.backups.find(x => x.id === 'chip-breakout').rateKind === '全窗口', '辅助战法明确标注非近月', top && top.backups);

console.log('\n[2] 结合当前市场行情');
ok(top.market.band === '强(≥80家)', '涨停 84 家判为强档', top.market.band);
ok(top.market.sameBandWinRate === 42.6, '强档历史胜率取回测 42.6%', top.market.sameBandWinRate);
const weak = TOP.pick(Object.assign({}, ctx, { market: { limitUp: 30, heat: 30 } }));
ok(weak && weak.market.band === '弱(<45家)' && weak.market.sameBandWinRate === 37.1, '弱档取 37.1%，行情差时不套强档胜率', weak && weak.market);

console.log('\n[3] 近 30 日实盘逐笔最优先');
const today = new Date();
function dstr(offset) {
  const d = new Date(today.getTime());
  d.setDate(d.getDate() - offset);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
const liveResults = [];
for (let i = 0; i < 12; i++) liveResults.push({ date: dstr(i), grade: 'S', ret: i < 8 ? 3 : -2 });
liveResults.push({ date: dstr(90), grade: 'S', ret: 9 });
const t2 = TOP.pick(Object.assign({}, ctx, { live: { results: liveResults } }));
ok(t2 && t2.id === 'live-S', '近月实盘 S 级 8/12=66.7% 成为主战法', t2 && t2.id);
ok(t2 && t2.recent.winRate === 66.7 && t2.recent.kind === '逐笔', '实盘胜率按逐笔算并标明', t2 && t2.recent);
const thinLive = [];
for (let i = 0; i < 5; i++) thinLive.push({ date: dstr(i), grade: 'S', ret: 3 });
const t3 = TOP.pick(Object.assign({}, ctx, { live: { results: thinLive } }));
ok(t3 && t3.id === 'auction-s', '实盘不足 10 笔不参与，避免几天数据当结论', t3 && t3.id);

console.log('\n[4] 买点必须写清楚，且不编造教材');
const sPlan = TOP.PLANS['auction-s'];
ok(/9:30/.test(sPlan.when), '主战法买点写清 9:30 开盘买入时间');
ok(/高开 4%–7%/.test(sPlan.price), '主战法写清买入价区间');
ok(/买入价 -3\.5%/.test(sPlan.stop) && /T\+1/.test(sPlan.stop), '主战法止损与 T+1 口径完整');
ok(/竞价分时/.test(sPlan.manual), '主战法明确逐秒红柱要自己在通达信看');
const plan = TOP.PLANS['chip-breakout'];
ok(/密集/.test(plan.steps[0]), '辅助战法第一步是先看密集峰');
ok(/获利比例/.test(plan.steps.join('')) && /ASR/.test(plan.steps.join('')), '辅助战法买点写清获利比例与 ASR');
ok(/不提前埋伏/.test(plan.focus), '辅助战法明确不提前埋伏');
ok(/跌回密集区/.test(plan.stop), '辅助战法止损写清跌回密集区');
ok(/通达信人工/.test(plan.manual), '辅助战法明确真实筹码需人工确认');

console.log('\n[5] 渲染：早盘 / 尾盘同一张卡，阶段提示不同');
const host = { innerHTML: '' };
TOP.render(host, ctx, 'am');
ok(/40%/.test(host.innerHTML) && /近30日按日胜率/.test(host.innerHTML), '页面显示近 30 日为主指标');
ok(/全窗口 57\.5%/.test(host.innerHTML), '辅助战法仍写出全窗口胜率');
ok(/强\(≥80家\)/.test(host.innerHTML) && /42\.6%/.test(host.innerHTML), '页面写出当前行情与同档胜率');
ok(/买点（照着做）/.test(host.innerHTML), '页面有买点步骤区');
ok(/早盘按这套条件找票/.test(host.innerHTML), '早盘阶段提示');
ok(!/尾盘只做/.test(host.innerHTML), '早盘页不出现尾盘提示');
TOP.render(host, ctx, 'pm');
ok(/尾盘只做/.test(host.innerHTML) && /尾盘扫板是独立小仓/.test(host.innerHTML), '尾盘页明确扫板不是本战法买点');

console.log('\n[6] 今日自动候选只做补充计数');
const c = TOP.autoCount({ result: { picks: [
  { grade: 'S', buyable: true }, { grade: 'A', buyable: true },
  { grade: 'A', buyable: false }, { grade: 'B', buyable: true }
], watch: [{ grade: 'A', buyable: true }] } });
ok(c.s === 1 && c.a === 2 && c.total === 1, 'total 只算可成交的 S；A 级单独计数不进 total', c);

console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
