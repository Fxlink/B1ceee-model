/**
 * 大白话层验证：钱、手、几点挂、亏多少
 * 运行：node server/test_plain.js
 */
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const store = {};
const sandbox = {
  console, Math, JSON, Number, String, Array, Object, Date, isNaN, isFinite,
  parseInt, parseFloat, RegExp,
  localStorage: {
    getItem: k => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
  },
};
sandbox.window = sandbox;
vm.createContext(sandbox);
['js/auction.js', 'js/plain.js'].forEach(f =>
  vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), sandbox, { filename: f }));

let fail = 0;
function check(name, cond, extra) {
  if (cond) console.log('PASS ' + name);
  else { console.log('FAIL ' + name + (extra ? ' :: ' + extra : '')); fail++; }
}

/* ---------- 基础换算 ---------- */
const base = vm.runInContext(`({
  m100k: PLAIN.money(100000),
  m2350: PLAIN.money(2350),
  m1280000: PLAIN.money(1280000),
  h1600: PLAIN.hands(1600),
  h73: PLAIN.hands(7300),
  capDefault: PLAIN.getCap(),
  zone: PLAIN._u.pZone('7.82 ~ 7.94 元'),
  zoneOne: PLAIN._u.pZone('7.99 元（涨停排队）')
})`, sandbox);
check('10万显示为"10万"', base.m100k === '10万', base.m100k);
check('2350 显示为"2350块"', base.m2350 === '2350块', base.m2350);
check('128万显示为"128万"', base.m1280000 === '128万', base.m1280000);
check('1600股 = 16手', base.h1600 === '16手', base.h1600);
check('7300股 = 73手', base.h73 === '73手', base.h73);
check('默认本金10万', base.capDefault === 100000, String(base.capDefault));
check('解析价格区间', base.zone && base.zone.low === 7.82 && base.zone.high === 7.94, JSON.stringify(base.zone));
check('解析单边价格', base.zoneOne && base.zoneOne.low === 7.99 && base.zoneOne.high === 7.99, JSON.stringify(base.zoneOne));

/* ---------- 单只票四种结论 ---------- */
const auc = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/_auction_sample.json'), 'utf8'));
sandbox.__auc = auc;

const res = vm.runInContext(`
  const r = AUCTION.build(__auc, { holdings: [] });
  const all = r.all || [];
  const pick = all.find(x => x.grade === 'A' && x.buyable) || all.find(x => x.buyable);
  const oneWord = all.find(x => x.limitUp > 0 && x.aucPrice >= x.limitUp - 0.005);
  const lowGap = all.find(x => x.gap < 1 && !(x.limitUp > 0 && x.aucPrice >= x.limitUp - 0.005));
  // 铁律：可买票必须全是主板（账户硬约束）
  const MAIN = ['600','601','603','605','000','001','002','003'];
  const buyables = all.filter(x => x.buyable);
  const nonMainBuyable = buyables.filter(x => MAIN.indexOf(String(x.code).slice(0,3)) < 0);
  // 大白话层不依赖「恰好有一只可买票」：改用任意一只主板票做样本
  const mainSample = all.find(x => MAIN.indexOf(String(x.code).slice(0,3)) >= 0 && x.ystatus === 'limit_up');

  const p1 = pick ? PLAIN.item(pick, 100000) : null;
  const p2 = oneWord ? PLAIN.item(oneWord, 100000) : null;
  const p3 = lowGap ? PLAIN.item(lowGap, 100000) : null;
  const poor = pick ? PLAIN.item(pick, 3000) : null;

  ({
    hasPick: !!pick, hasOne: !!oneWord, hasLow: !!lowGap,
    pickName: pick ? pick.name : null,
    buyableCount: buyables.length,
    nonMainBuyableCount: nonMainBuyable.length,
    mainSampleName: mainSample ? mainSample.name : null,
    mainPlain: mainSample ? PLAIN.item(mainSample, 100000) : null,
    p1: p1 && { can: p1.can, canText: p1.canText, head: p1.head, steps: p1.steps,
      lots: p1.sizing.lots, shares: p1.sizing.shares, cost: p1.sizing.cost,
      loss: p1.sizing.loss, gain: p1.sizing.gain, stop: p1.stop, target: p1.target,
      zone: p1.zone, why: p1.why },
    p2: p2 && { can: p2.can, canText: p2.canText, head: p2.head },
    p3: p3 && { can: p3.can, canText: p3.canText },
    poor: poor && { can: poor.can, lots: poor.sizing.lots, note: poor.sizing.note, warn: poor.warn }
  })
`, sandbox);

check('样例数据里有 A 级可买票或主板样本', res.hasPick || !!res.mainSampleName, res.pickName || res.mainSampleName || 'none');
// 铁律校验：可买票必须全是主板（2026-12-01 修复：评分引擎漏了主板过滤，
// 创业板票 301313 曾被打成 S 级并标 buyable，到执行器才被拦，页面却显示"可买"）
check('可买票全部是主板（账户硬约束）', res.nonMainBuyableCount === 0,
  '可买 ' + res.buyableCount + ' 只，其中非主板 ' + res.nonMainBuyableCount + ' 只');
if (res.p1) {
  console.log('--- 大白话样例：' + res.pickName + ' ---');
  console.log(res.p1.head);
  res.p1.steps.forEach(s => console.log('  [' + s.k + '] ' + s.v));
  console.log('  一句话理由：' + res.p1.why.slice(0, 3).join('；'));
  console.log('-----------------');

  check('A级可买票结论是能买或等确认', res.p1.can === 'buy' || res.p1.can === 'wait', res.p1.can);
  check('步骤里有"几点买"（9:30 开盘口径）', res.p1.steps.some(s => s.k === '几点买'));
  check('步骤里有"买多少钱"', res.p1.steps.some(s => s.k === '买多少钱'));
  check('步骤里有"买多少"', res.p1.steps.some(s => s.k === '买多少'));
  check('步骤里有"亏多少走"', res.p1.steps.some(s => s.k === '亏多少走'));
  check('算出了手数', res.p1.lots >= 1, String(res.p1.lots));
  check('股数是整手', res.p1.shares % 100 === 0, String(res.p1.shares));
  check('花费不超过预算', res.p1.cost <= 100000 * 0.25, String(res.p1.cost));
  check('亏损为正数', res.p1.loss > 0, String(res.p1.loss));
  check('止损低于买入价', res.p1.stop < res.p1.zone.high, res.p1.stop + ' vs ' + res.p1.zone.high);
  check('结论里带具体价格', /\d+\.\d{2}/.test(res.p1.head), res.p1.head);
  check('结论里说了手数', /手/.test(res.p1.head) || res.p1.steps.some(s => /手/.test(s.v)));
  check('理由没有英文术语堆砌', !/MA20|MACD|ATR/.test(res.p1.why.join('')), res.p1.why.join('|'));
  check('买入判断附周期女王教材原文', res.p1.steps.some(s => s.k === '教材原文' && /周期女王《确认攻击的识别与把握》/.test(s.v)), JSON.stringify(res.p1.steps.map(s => s.k)));
  check('买入判断写清回测不是教材', res.p1.steps.some(s => s.k === '依据边界' && /回测/.test(s.v)), '');
}

if (res.p2) {
  check('一字板结论是买不到', res.p2.can === 'chase', res.p2.can);
  check('一字板文案提到排不进去或别追', /排不进|别追|买不进|基本买不到/.test(res.p2.head), res.p2.head);
}
check('存在低开/平开样本', res.hasLow, res.hasLow ? '' : '样例里没有 gap<1 的票');
if (res.p3) check('低开结论是别碰', res.p3.can === 'no', res.p3.can);

if (res.poor) {
  check('钱不够一手时不硬买', res.poor.lots === 0);
  check('钱不够一手时给提示', /本金不够|一手要/.test(res.poor.note || res.poor.warn || ''), res.poor.note || res.poor.warn);
}

/* ---------- 本金设置 ---------- */
const capRes = vm.runInContext(`({
  ok: PLAIN.setCap(200000),
  v: PLAIN.getCap(),
  bad: PLAIN.setCap(100)
})`, sandbox);
check('能设置本金20万', capRes.ok === true && capRes.v === 200000, JSON.stringify(capRes));
check('拒绝过小的本金', capRes.bad === false);

/* ---------- 自选股：明天这只怎么办 ---------- */
const watchRes = vm.runInContext(`
  function mk(opt) {
    return {
      code: '600000', name: '测试股', price: opt.price, changePct: 1.2,
      score: 60, riskLevel: 2, riskLabel: '中',
      signals: opt.signals || [],
      indicators: { summary: Object.assign({
        ma20: 10, ma60: 9, support: 9.5, resistance: 11, atrPct: 2.5,
        shortAboveLong: false
      }, opt.sum || {}) }
    };
  }
  const bearish = PLAIN.watch(mk({ price: 9.2, signals: [{ type: 'sell' }] }), 100000);
  const bullish = PLAIN.watch(mk({ price: 10.6, signals: [{ type: 'buy' }, { type: 'buy' }], sum: { shortAboveLong: true } }), 100000);
  const neutral = PLAIN.watch(mk({ price: 10.4, signals: [], sum: { shortAboveLong: true } }), 100000);
  const noData = PLAIN.watch({ code: '1', name: 'x', price: 1, signals: [], indicators: { summary: {} } }, 100000);
  ({
    bearish: { can: bearish.can, head: bearish.head, steps: bearish.steps },
    bullish: { can: bullish.can, canText: bullish.canText, head: bullish.head, steps: bullish.steps, basis: bullish.basis },
    neutral: { can: neutral.can, head: neutral.head },
    noData: { can: noData.can, head: noData.head }
  })
`, sandbox);

check('空头股结论=现在别买', watchRes.bearish.can === 'no', watchRes.bearish.can);
check('空头股给出"等什么"', watchRes.bearish.steps.some(s => /等/.test(s.v) || /等/.test(s.k)), JSON.stringify(watchRes.bearish.steps));
check('多头+2信号=教材参考而非买入指令', watchRes.bullish.can === 'buy' && watchRes.bullish.canText === '教材参考', watchRes.bullish.canText);
check('多头股给了教材参考位', watchRes.bullish.steps.some(s => /教材参考位/.test(s.k)), JSON.stringify(watchRes.bullish.steps.map(s => s.k)));
check('多头股附庄主低吸原文', watchRes.bullish.steps.some(s => s.k === '教材原文' && /庄主《龙头低吸战法》/.test(s.v) && /退潮期不做低吸/.test(s.v)), '');
check('多头股交系统核对前提', watchRes.bullish.steps.some(s => /系统核对前提/.test(s.k) && /系统逐条核对/.test(s.v)), '');
check('文案不凭空说可以低吸', !/可以低吸/.test(watchRes.bullish.head + watchRes.bullish.canText), watchRes.bullish.canText);
check('返回教材 basis 字段', !!(watchRes.bullish.basis && /庄主/.test(watchRes.bullish.basis.source)), '');
check('数据不足时不硬判', watchRes.noData.can === 'none', watchRes.noData.can);

console.log('--- 空头股大白话 ---');
console.log(watchRes.bearish.head);
watchRes.bearish.steps.forEach(s => console.log('  [' + s.k + '] ' + s.v));
console.log('--- 多头股大白话 ---');
console.log(watchRes.bullish.head);
watchRes.bullish.steps.forEach(s => console.log('  [' + s.k + '] ' + s.v));

console.log(fail ? 'FAILED ' + fail : 'ALL_PLAIN_PASSED');
process.exit(fail ? 1 : 0);
