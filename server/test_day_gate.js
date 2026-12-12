/**
 * 休市日闸门 · 渲染验证（2026-12-12）
 *
 * 背景：12-12 是周六，服务器曾把 12-11 的竞价重放成「12-12 的竞价」，
 * 页面于是写着「今天出 1 只」给出庄主/龙行刺的票。修复后要求：
 *   ① 顶部出现「今天 HH-MM 周六 休市，不出新推荐」；
 *   ② 战法名单折叠进 details.strat-review，标题写「12-11 复盘」；
 *   ③ 页面里不再出现「今天出 1 只」「今天能挂单」；
 *   ④ 交易日（auctionDate=今天、tradeDay=true）仍然按原样直出，不折叠。
 *
 * 运行：node server/test_day_gate.js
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
    appendChild() {}, remove() {}, closest() { return null; }
  };
}
const getEl = id => (els[id] || (els[id] = mkEl(id)));

const store = {};
const sandbox = {
  console, Math, JSON, Number, String, Array, Object, Date,
  isNaN, isFinite, parseInt, parseFloat, setTimeout, clearTimeout, setInterval, clearInterval,
  encodeURIComponent,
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
['js/indicators.js', 'js/engine.js', 'js/rules.js', 'js/tactics.js', 'js/strategybase.js',
  'js/auction.js', 'js/zhuangzhu.js', 'js/zqnvwang.js', 'js/lxs.js', 'js/app.js']
  .forEach(f => vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), sandbox, { filename: f }));

const snap = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/market-snapshot.json'), 'utf8'));
const auc = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/_auction_sample.json'), 'utf8'));
sandbox.__snap = snap;
sandbox.__auc = auc;

let fail = 0;
const check = (name, ok, extra) => {
  console.log((ok ? 'PASS' : 'FAIL'), name.padEnd(22), extra == null ? '' : extra);
  if (!ok) fail++;
};

const p = n => (n < 10 ? '0' : '') + n;
const now = new Date();
const todayYmd = '' + now.getFullYear() + p(now.getMonth() + 1) + p(now.getDate());

/** 跑一次三套战法渲染，返回 { tabHtml, triageHtml } */
function renderCase(dateStr, tradeDay) {
  sandbox.__date = dateStr;
  sandbox.__trade = tradeDay;
  vm.runInContext(`
    state.snapshot = __snap;
    state.marketCtx = ENGINE.analyzeMarket(__snap);
    state.activeView = 'tactics';
    state.holdings = [];
    state.watchlist = [];
    state.todayTab = 'zhuangzhu';
    state.today = {
      data: { auctionDate: __date, tradeDay: __trade, phase: __trade ? 'closed' : 'holiday',
              frozen: !!__trade, frozenAt: __date.slice(0,4)+'-'+__date.slice(4,6)+'-'+__date.slice(6,8)+' 16:15:00' },
      result: null
    };
    state.today.result = AUCTION.build(__auc, { holdings: [], watchlist: [] });
    state.today.result.meta = Object.assign({}, state.today.result.meta || {},
      { auctionDate: __date, tradeDay: __trade });
    renderStrategyTabs();
    renderAuctionTriage(state.today.result);
  `, sandbox);
  return {
    tab: ['zhuangzhu', 'zqnvwang', 'lxs'].map(k => getEl('ttab-' + k).innerHTML).join('\n'),
    triage: getEl('auctionTriage').innerHTML
  };
}

// ① 休市日
let r = renderCase('20261211', false);
check('休市横幅', r.tab.includes('休市，不出新推荐'), r.tab.replace(/<[^>]+>/g, '').slice(0, 40));
check('复盘默认折叠', r.tab.includes('strat-review') && !r.tab.includes('<details class="strat-review" open'));
check('折叠标题带日期', r.tab.includes('12-11 复盘名单'));
check('不再写今天出票', !r.tab.includes('今天出 1 只') && !/庄主口径今天出/.test(r.tab));
check('结论条改口径', r.triage.includes('休市，不出推荐') && !r.triage.includes('今天能挂单'),
  r.triage.replace(/<[^>]+>/g, '').slice(0, 40));

// ② 交易日（今天）
r = renderCase(todayYmd, true);
check('交易日不折叠', !r.tab.includes('strat-review') && !r.tab.includes('不出新推荐'));
check('交易日保留原口径', r.tab.includes('今天出 1 只') || r.tab.includes('今天不买'));

console.log('');
if (fail) { console.log('FAILED ' + fail); process.exit(1); }
console.log('ALL_DAY_GATE_PASSED');
