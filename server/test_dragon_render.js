/**
 * 龙轩龙战法 · 渲染验证
 * 用 DOM stub 跑一遍 renderRecommend，检查各区块是否都产出内容、有无 undefined/NaN。
 *
 * 运行：node server/test_dragon_render.js
 */
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const els = {};
function mkEl(id) {
  return {
    id, innerHTML: '', textContent: '', value: '', disabled: false,
    dataset: {}, style: {}, className: '',
    classList: { add() {}, remove() {}, toggle() {} },
    addEventListener() {}, querySelectorAll() { return []; }, querySelector() { return null; },
    appendChild() {}, remove() {}
  };
}
function getEl(id) {
  if (!els[id]) els[id] = mkEl(id);
  return els[id];
}

const store = {};
const sandbox = {
  console, Math, JSON, Number, String, Array, Object, Date,
  isNaN, isFinite, parseInt, parseFloat, setTimeout, clearTimeout,
  localStorage: {
    getItem: k => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: k => { delete store[k]; }
  }
};
sandbox.window = sandbox;
sandbox.document = {
  getElementById: getEl,
  querySelector: () => mkEl('q'),
  querySelectorAll: () => [],
  addEventListener() {},
  body: mkEl('body'),
  createElement: () => mkEl('new')
};
sandbox.location = { search: '', protocol: 'http:', host: 'localhost:8765' };
sandbox.fetch = () => Promise.resolve({ ok: false, json: () => Promise.resolve({}) });
sandbox.Chart = function () { return { destroy() {}, update() {} }; };

vm.createContext(sandbox);
['js/indicators.js', 'js/engine.js', 'js/rules.js', 'js/tactics.js', 'js/portfolio.js', 'js/dragonxuan.js', 'js/app.js']
  .forEach(f => vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), sandbox, { filename: f }));

const snap = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/market-snapshot.json'), 'utf8'));
const pool = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/_pool_today.json'), 'utf8')).data;
sandbox.__snap = snap;
sandbox.__pool = pool;

vm.runInContext(`
  state.snapshot = __snap;
  state.marketCtx = ENGINE.analyzeMarket(__snap);
  state.activeView = 'recommend';
  state.dragonResult = DRAGON.buildDragonPool(__pool, state.marketCtx);
  renderRecommend();
`, sandbox);

const checks = [
  ['档位卡', 'dragonState', '进攻档|精选档|防守档|空仓档'],
  ['情绪指标', 'dragonSentiment', '涨停家数'],
  ['接力池', 'dragonRelay', '接力池'],
  ['狙击池', 'dragonSniper', '狙击池'],
  ['页脚', 'dragonFoot', '剔除统计']
];

let fail = 0;
checks.forEach(([name, id, keyword]) => {
  const html = getEl(id).innerHTML || '';
  const re = new RegExp(keyword);
  const ok = html.length > 50 && re.test(html);
  console.log((ok ? 'PASS' : 'FAIL'), name.padEnd(6), 'len=' + html.length, ok ? '' : '缺少 "' + keyword + '"');
  if (!ok) fail++;
});

['dragonState', 'dragonSentiment', 'dragonRelay', 'dragonSniper', 'dragonFoot'].forEach(id => {
  const h = getEl(id).innerHTML;
  ['undefined', 'NaN', 'null'].forEach(bad => {
    if (h.includes(bad)) { console.log('FAIL', id, '含非法值', bad); fail++; }
  });
});

// 结构断言：接力卡必须含执行计划要素
const relayHtml = getEl('dragonRelay').innerHTML;
['竞价参与区', '涨停目标', '止损', '放弃条件', '教材依据'].forEach(k => {
  const ok = relayHtml.includes(k);
  console.log((ok ? 'PASS' : 'FAIL'), '接力卡要素', k);
  if (!ok) fail++;
});
const sniperHtml = getEl('dragonSniper').innerHTML;
['扫货买入区', '触发条件', '放弃条件', '教材依据'].forEach(k => {
  const ok = sniperHtml.includes(k);
  console.log((ok ? 'PASS' : 'FAIL'), '狙击卡要素', k);
  if (!ok) fail++;
});

console.log(fail ? ('FAILED ' + fail) : 'ALL_RENDER_PASSED');
