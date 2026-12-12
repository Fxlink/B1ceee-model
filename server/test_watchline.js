/**
 * 早盘观察盘模块（js/watchline.js）验证
 * 运行：node server/test_watchline.js
 *
 * 验证：9:15-9:25 时段机（9:25竞价选股、9:30开盘买入）、可买入票/观察票分类（口径与竞价挂单执行器完全一致）、
 *       实时竞价参考价覆盖、锁单快照、页面渲染。
 */
const path = require('path');
const WL = require(path.join(__dirname, '..', 'js', 'watchline.js'));

let pass = 0, fail = 0;
function ok(cond, msg, extra) {
  if (cond) { pass++; console.log('  ✓ ' + msg); }
  else { fail++; console.log('  ✗ ' + msg + (extra === undefined ? '' : '  → 实际 ' + JSON.stringify(extra))); }
}
function at(h, m, s) { const d = new Date(2026, 10, 26, h, m, s || 0); return d; }
function pick(o) {
  return Object.assign({
    code: '002086', name: '测试股', grade: 'A', score: 88, buyable: true,
    label: '首板', gap: 4, buy: 10, aucPrice: 10, lu: 10.8, stop: 9.65, preClose: 9.43,
    ystatus: 'limit_up', amRatio: 6.9, amountYi: 17, lbc: 1,
    plan: { buyLow: 9.95, buyHigh: 10.05, stopPrice: 9.65 }
  }, o);
}

console.log('\n[1] 时段机：9:15 起 live，9:20 前有假单警告，9:24:40 竞价定案（9:30 才成交）');
ok(WL.phase(at(9, 10, 0)).key === 'pre', '9:10 盘前');
ok(WL.phase(at(9, 10, 0)).live === false, '盘前不刷实时');
ok(WL.phase(at(9, 16, 0)).key === 'auction_open' && WL.phase(at(9, 16, 0)).live === true, '9:16 竞价可撤单阶段开始');
ok(/撤单|诱多诱空/.test(WL.phase(at(9, 16, 0)).warning), '9:15-9:20 有假单警告');
ok(/不可撤单|才真实/.test(WL.phase(at(9, 22, 0)).hint), '9:20 后提示量价真实');
ok(WL.phase(at(9, 24, 50)).key === 'order', '9:24:50 竞价定案');
ok(/9:30|开盘/.test(WL.phase(at(9, 24, 50)).warning), '竞价定案提示 9:30 开盘后执行');
ok(WL.phase(at(9, 26, 0)).key === 'post', '9:26 交给挂单卡与观察清单');
ok(WL.phase(new Date(2026, 10, 28)).key === 'holiday', '周末休市');

console.log('\n[2] 分类：可买入票 / 观察票 / 不看，口径与执行器一致');
const result = {
  picks: [
    pick({ code: '002086', name: '达标', score: 92 }),
    pick({ code: '600003', name: '连板', score: 99, lbc: 3, grade: 'S' }),
    pick({ code: '600006', name: 'B级', score: 78, grade: 'B' }),
    pick({ code: '300999', name: '创业板', score: 99 }),
    pick({ code: '600007', name: '回避', score: 55, grade: 'D' })
  ],
  watch: [pick({ code: '600008', name: 'C级', score: 68, grade: 'C' })],
  drops: []
};
const o = WL.observe(result, {}, { now: at(9, 22, 0) });
ok(o.orders.length === 1, '只有 S 级连板进「可买入票」（A 级不进）', o.orders.map(x => x.code));
ok(o.orders[0].code === '600003' && o.orders[0].grade === 'S', 'S 级连板强中强排第一（优先提醒）', o.orders.map(x => x.code + ':' + x.grade));
ok(!o.orders.some(x => x.code === '002086'), 'A 级首板不进可买入票（只观察）', o.orders.map(x => x.code + ':' + x.grade));
ok(!o.watch.some(x => x.code === '600003'), 'S 级连板不再进观察票');
ok(o.watch.some(x => x.code === '002086') && o.watch.find(x => x.code === '002086').grade === 'A', 'A 级首板进「观察票」（只观察）', o.watch.map(x => x.code));
ok(!o.watch.some(x => x.code === '600008'), 'C 级不进观察票（闸门：C 及以下不进列表）', o.watch.map(x => x.code));
ok(o.excluded.some(x => x.code === '600006') && o.excluded.some(x => x.code === '600008'), 'B/C 级直接进「不看」');
ok(/连板|强中强/.test(o.orders.find(x => x.code === '600003').reason), 'S 级可买入票写明连板强中强');
ok(o.excluded.some(x => x.code === '300999'), '非主板进「不看」');
ok(o.excluded.some(x => x.code === '600007'), 'D 级进「不看」');

console.log('\n[3] 实时覆盖：现价 / 实时高开幅度 / 挂单价');
const q = { '002086': { price: 10.15, time: '092216' }, '600006': { price: 0, time: null } };
const o2 = WL.observe(result, q, { now: at(9, 22, 16) });
const hit = o2.watch.find(x => x.code === '002086');
ok(hit && hit.price === 10.15, '有实时价用实时价', hit && hit.price);
ok(hit && hit.gapLive === 7.64, '实时高开幅度按昨收算', hit && hit.gapLive);
ok(hit && hit.quoteTime === '092216', '带报价时间戳');
ok(hit && hit.orderPrice == null, 'A 级观察票不给挂单价（闸门）', hit && hit.orderPrice);
ok(o2.orders.every(x => x.price == null || x.price > 0), '可买入票也带实时价');
const miss = o2.excluded.find(x => x.code === '600006');
ok(miss && miss.price === null && miss.gapLive === 6.04, '没实时价退回竞价参考价', miss && miss.gapLive);

console.log('\n[4] 锁单快照：字段可序列化、 chosen 保留执行要素');
const AO = require(path.join(__dirname, '..', 'js', 'auction_order.js'));
const plan = AO.build(result, { capital: 100000, maxOrders: 2 });
const lock = WL.lockSnapshot(plan, at(9, 24, 42));
ok(lock.lockedAt === '09:24:42', '锁定时间戳', lock.lockedAt);
ok(lock.date === '2026-11-26', '锁定日期');
ok(lock.canBuy === plan.canBuy, '锁定挂单数与方案一致');
ok(Array.isArray(lock.chosen) && lock.chosen.every(x => x.orderPrice && x.shares && x.stop), 'chosen 保留挂单价/股数/止损');
const round = JSON.parse(JSON.stringify(lock));
ok(round.chosen.length === lock.chosen.length, '快照可 JSON 序列化');
ok(WL.lockSnapshot(null, at(9, 24, 42)).orderWindow.includes('9:30'), '无方案时锁单窗口兜底为 9:30 开盘后');
ok(/9:30/.test(lock.orderWindow), '快照写明买入窗口=9:30 开盘后');

console.log('\n[5] 页面渲染：两栏分区 + 阶段提示 + 折叠不看');
let html = '';
const host = { set innerHTML(v) { html = v; }, get innerHTML() { return html; } };
WL.render(host, { result, quotes: q, now: at(9, 22, 0) });
ok(/可买入票/.test(html) && /观察票/.test(html), '两栏分区');
ok(/wl-row wl-order/.test(html) && /wl-row wl-watch/.test(html), '行样式区分可买与观察');
ok(/锁单中|才真实/.test(html), '阶段与警告写进页面');
ok(/wl-excluded/.test(html), '不看票折叠展示');
ok(/002086/.test(html) && /挂单/.test(html), '可买入票带挂单价');
let html2 = '';
const host2 = { set innerHTML(v) { html2 = v; }, get innerHTML() { return html2; } };
WL.render(host2, { result: null, quotes: {}, now: at(9, 10, 0) });
ok(/9:15/.test(html2) && /wl-idle/.test(html2), '9:15 前显示等待提示');
let html3 = '';
const host3 = { set innerHTML(v) { html3 = v; }, get innerHTML() { return html3; } };
WL.render(host3, { result: { picks: [], watch: [], drops: [] }, quotes: {}, now: at(9, 22, 0) });
ok(/没有就是没有|不降标准/.test(html3), '空池子明确写不降标准');

console.log('\n===== ' + pass + ' 通过 / ' + fail + ' 失败 =====');
if (fail) process.exitCode = 1;
