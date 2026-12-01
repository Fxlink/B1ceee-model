/**
 * 「开盘即涨停 → 盘中炸板」实时指令守门测试
 * 用法：node server/test_holding_break.js
 *
 * 这条规则来自 server/kb_validate_rules.js 第 18 条 open-limit-break：
 *   开盘顶一字但收盘没封住 469 笔 → 拿到次日开盘 −3.11% / 胜率 17.1% / t=−17.61
 *   同样顶一字但收盘封住 1628 笔 → +4.78% / 胜率 75.2% / t=35.62
 * 落到 js/portfolio.js buildRealtimeAction 里，优先级高于「封板持有」。
 *
 * 守的是两件事：
 *   ① 该触发时必须触发（且说清依据、等级 danger、T+1 要区分）
 *   ② 不该触发时绝不能触发（封住的不许劝卖、普通高开的不许误判成炸板）
 */
const fs = require('fs');
const vm = require('vm');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');

const store = {};
const sandbox = {
  console, Date, Math, JSON, Number, String, Array, Object,
  isNaN, isFinite, parseInt, parseFloat, setTimeout, clearTimeout, encodeURIComponent,
  localStorage: {
    getItem: k => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: k => { delete store[k]; }
  }
};
sandbox.window = sandbox;
vm.createContext(sandbox);
for (const f of ['js/indicators.js', 'js/engine.js', 'js/rules.js', 'js/tactics.js', 'js/portfolio.js']) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), sandbox, { filename: f });
}
const P = sandbox.PORTFOLIO;

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (extra ? ' → ' + extra : '')); }
}

// 2026-12-01 是周二（交易日），10:00 属「开盘半小时」阶段
const AT = hhmm => new Date('2026-12-01T' + hhmm + ':00');
const H = { cost: 10, stop: 9.65 };
const run = (q, opts) => P.buildRealtimeAction(H, Object.assign({ quote: q, now: AT('10:00') }, opts || {}));

/* ---------- ① 开盘一字 + 炸板（非 T+1）：必须劝当天了结 ---------- */
const broke = run({ preClose: 10, open: 11, price: 10.5, changePct: 5.0 });
ok(/炸板了结/.test(broke.action), '开盘一字砸开 → 动作是「炸板了结」', broke.action);
ok(broke.level === 'danger', '开盘一字砸开 → 等级 danger', broke.level);
ok(/不留隔夜/.test(broke.action), '动作里写明「不留隔夜」', broke.action);
const brokeText = (broke.lines || []).join(' ');
ok(/−3\.11%|-3\.11%/.test(brokeText), '写出了本机炸板均值 −3.11%', brokeText.slice(0, 80));
ok(/17\.1%/.test(brokeText), '写出了炸板后仅 17.1% 高开');
ok(/469/.test(brokeText), '写出了样本量 469 笔');
ok(/14:50/.test(brokeText), '明确否掉 14:50 尾盘窗口（那条只给没顶一字的票）');
ok(/强转弱/.test(brokeText), '把它定性为「强转弱」');

/* ---------- ② 开盘一字 + 炸板 + 今日买入（T+1）：不能教你今天卖 ---------- */
const brokeT1 = run({ preClose: 10, open: 11, price: 10.5, changePct: 5.0 }, { isTodayT1: true });
ok(/今日不可卖/.test(brokeT1.action), 'T+1 情形动作里标注「今日不可卖」', brokeT1.action);
ok(brokeT1.level === 'danger', 'T+1 炸板仍是 danger', brokeT1.level);
ok(!/现价直接了结/.test((brokeT1.lines || []).join(' ')), 'T+1 情形不催你当场卖（当日根本卖不了）');
ok(/明日/.test((brokeT1.lines || []).join(' ')), 'T+1 情形给出明日处理方向');

/* ---------- ③ 开盘一字 + 仍然封住：绝不能劝卖 ---------- */
const sealed = run({ preClose: 10, open: 11, price: 11, changePct: 10 });
ok(/封板持有/.test(sealed.action), '开盘一字且封住 → 仍是「封板持有」', sealed.action);
ok(!/炸板/.test(sealed.action), '封住时不许出现「炸板」字样', sealed.action);
ok(sealed.level === 'good', '封住时等级 good', sealed.level);

/* ---------- ④ 普通高开（非一字）+ 冲高未封：不许误判成炸板 ---------- */
const normal = run({ preClose: 10, open: 10.3, price: 10.5, changePct: 5.0 });
ok(!/炸板/.test(normal.action), '高开 3% 的票不许被判成炸板', normal.action);
ok(/冲高未封板|减仓/.test(normal.action), '普通高开仍按原「冲高未封板」处理', normal.action);

/* ---------- ⑤ 开盘一字 + 已跌破止损：方向一致，仍要报危险 ---------- */
const both = run({ preClose: 10, open: 11, price: 9.5, changePct: -5 });
ok(both.level === 'danger', '炸板且跌破止损 → danger', both.level);
ok(/炸板/.test(both.action), '炸板优先级高于止损（先说是炸板）', both.action);

/* ---------- ⑥ 缺开盘价（老行情接口没给 open）：不许崩、不许误判 ---------- */
const noOpen = run({ preClose: 10, price: 10.5, changePct: 5.0 });
ok(noOpen && typeof noOpen.action === 'string', '缺 open 字段时仍返回动作，不抛错', noOpen && noOpen.action);
ok(!/炸板/.test(noOpen.action), '缺 open 时不许猜测成炸板', noOpen.action);

/* ---------- ⑦ 无行情：原逻辑不受影响 ---------- */
const noQuote = run({});
ok(noQuote.action === '行情未取到', '没有现价时仍提示「行情未取到」', noQuote.action);

console.log('\n' + (fail === 0 ? 'ALL_HOLDING_BREAK_PASSED' : 'FAILED ' + fail + ' / ' + (pass + fail)));
process.exit(fail === 0 ? 0 : 1);
