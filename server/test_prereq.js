/**
 * 教材四前提 · 系统自动核对验证
 * 运行：node server/test_prereq.js
 * 铁律：数据不够就 unknown，绝不把 unknown 当 ok；有一条 no 就是 no。
 */
const fs = require('fs'); const vm = require('vm'); const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const store = {};
const sandbox = {
  console, Math, JSON, Number, String, Array, Object, Date, isNaN, isFinite, RegExp,
  parseInt, parseFloat,
  localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } },
};
sandbox.window = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/plain.js'), 'utf8'), sandbox, { filename: 'js/plain.js' });

let fail = 0;
const check = (name, cond, extra) => {
  if (cond) console.log('PASS ' + name);
  else { console.log('FAIL ' + name + (extra ? ' :: ' + extra : '')); fail++; }
};

const mkStock = () => ({
  code: '002771', name: '真视通', price: 19.6,
  indicators: { summary: { ma20: 18.5, ma60: 15, support: 18.2, resistance: 20.6, shortAboveLong: true } },
  signals: [{ type: 'buy' }, { type: 'buy' }],
});

const R = vm.runInContext(`
  const a = ${JSON.stringify(mkStock())};
  const all = [
    {code:'002771', sector:'IT服务', limitups:5, closes:[10,11,12.1,13.3]},
    {code:'603324', sector:'专用设备', limitups:2, closes:[20,22,24.2]},
    {code:'000001', sector:'银行', limitups:0, closes:[10,10.1,10.2]}
  ];
  const qOk = { '002771': { low:18.4, price:19.0 } };
  const qBreak = { '002771': { low:18.4, price:18.0 } };
  const cycleBad = { phase:'retreat', name:'退潮期' };
  const cycleGood = { phase:'confirm', name:'确认攻击（主升期）' };
  function run(cyc, quotes, rankRow, zone) {
    return PLAIN.prereq(a, { cycle:cyc, rankAll:all, rankRow:rankRow, quotes:quotes, zone:zone || {low:18.3,high:18.8} });
  }
  ({
    allBad: run(cycleBad, qBreak, all[0]),
    cycleOnly: run(null, qOk, all[0]),
    noLimit: run(cycleGood, qOk, all[2]),
    noQuote: run(cycleGood, {}, all[0]),
    ok: run(cycleGood, qOk, all[0]),
    rank11: run(cycleGood, qOk, {code:'999999', sector:'未知板块', limitups:1, closes:[10,11]}, null),
  })
`, sandbox);

const byKey = (r, k) => r.items.find(x => x.key === k);
check('退潮期第①条=不满足', byKey(R.allBad, 'cycle').state === 'no', JSON.stringify(byKey(R.allBad, 'cycle')));
check('跌破支撑第④条=不满足', byKey(R.allBad, 'support').state === 'no', JSON.stringify(byKey(R.allBad, 'support')));
check('有no时总判定=不买', R.allBad.verdict === 'no' && /不买/.test(R.allBad.verdictText), R.allBad.verdict);
check('无周期数据=待确认不是满足', byKey(R.cycleOnly, 'cycle').state === 'unknown' && R.cycleOnly.verdict === 'wait', R.cycleOnly.verdict);
check('近10日无涨停=不满足', byKey(R.noLimit, 'limitup').state === 'no', JSON.stringify(byKey(R.noLimit, 'limitup')));
check('无盘中行情第④条=待确认', byKey(R.noQuote, 'support').state === 'unknown', JSON.stringify(byKey(R.noQuote, 'support')));
check('unknown不冒充满足', R.noQuote.verdict === 'wait' && /不替你假设/.test(R.noQuote.verdictText), R.noQuote.verdictText);
check('四条齐全=全部满足', R.ok.verdict === 'ok' && R.ok.items.every(x => x.state === 'ok'), R.ok.verdict);
check('回踩拉起有原文证据', /拉回/.test(byKey(R.ok, 'support').detail), byKey(R.ok, 'support').detail);
check('板块非前10=待确认', byKey(R.rank11, 'leader').state === 'unknown', JSON.stringify(byKey(R.rank11, 'leader')));
check('附教材原文与出处', !!R.ok.basis && /庄主《龙头低吸战法》/.test(R.ok.basis.source) && /退潮期不做低吸/.test(R.ok.basis.quote));
check('标注非分钟逐笔', /不是分钟级逐笔/.test(R.ok.note), R.ok.note);

console.log(fail ? 'FAILED ' + fail : 'ALL_PREREQ_PASSED');
process.exit(fail ? 1 : 0);
