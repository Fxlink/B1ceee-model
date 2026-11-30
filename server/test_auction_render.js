/**
 * 9:25 竞价面板 · 渲染验证
 * 用 DOM stub 跑一遍 renderAuction，确认各区块有内容、无 undefined/NaN、
 * 并用真实样本（data/_auction_sample.json）验证断板/一字/持仓处置都能正确出现。
 *
 * 运行：node server/test_auction_render.js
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
['js/indicators.js', 'js/engine.js', 'js/rules.js', 'js/tactics.js', 'js/portfolio.js',
  'js/tob.js', 'js/dragonxuan.js', 'js/auction.js', 'js/wxtext.js', 'js/app.js']
  .forEach(f => vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), sandbox, { filename: f }));

const snap = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/market-snapshot.json'), 'utf8'));
const auc = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/_auction_sample.json'), 'utf8'));
sandbox.__snap = snap;
sandbox.__auc = auc;

vm.runInContext(`
  state.snapshot = __snap;
  state.marketCtx = ENGINE.analyzeMarket(__snap);
  state.activeView = 'tactics';
  state.holdings = [{ code: '601188', name: '龙江交通', cost: 4.36, quantity: 1000 }];
  state.watchlist = ['601188', '002242'];
  state.auctionData = __auc;
  state.auctionResult = AUCTION.build(__auc, { holdings: ['601188'], watchlist: state.watchlist });
  renderAuction();
`, sandbox);

let fail = 0;
const check = (name, ok, extra) => {
  console.log((ok ? 'PASS' : 'FAIL'), name.padEnd(16), extra == null ? '' : extra);
  if (!ok) fail++;
};

const alertHtml = getEl('auctionAlert').innerHTML;
const verdictHtml = getEl('auctionVerdict').innerHTML;
const picksHtml = getEl('auctionPicks').innerHTML;
const dropsHtml = getEl('auctionDrops').innerHTML;
const holdHtml = getEl('auctionHoldings').innerHTML;

check('阶段条', alertHtml.length > 40 && /竞价|收盘|复盘/.test(alertHtml), alertHtml.replace(/<[^>]+>/g, '').slice(0, 40));
check('总判断', verdictHtml.includes('情绪分') && verdictHtml.includes('炸板率'), verdictHtml.length);
check('候选卡', picksHtml.includes('挂单时间') && picksHtml.includes('止损'), picksHtml.length);
check('淘汰表', dropsHtml.includes('为什么不碰'), dropsHtml.length);
check('持仓处置', holdHtml.includes('龙江交通') && holdHtml.includes('竞价'), holdHtml.length);

[['auctionAlert', alertHtml], ['auctionVerdict', verdictHtml], ['auctionPicks', picksHtml],
 ['auctionDrops', dropsHtml], ['auctionHoldings', holdHtml]].forEach(([id, h]) => {
  ['undefined', 'NaN', '[object'].forEach(bad => {
    if (h.includes(bad)) { console.log('FAIL', id, '含非法值', bad); fail++; }
  });
});

// 用户真实场景断言：601188 昨日涨停、今日竞价 -2.39%（低开）→ 必须提示竞价减
check('601188 断板提示', holdHtml.includes('溢价消失') || holdHtml.includes('竞价减'),
  holdHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 90));

// 卡片要素：至少一张卡有完整执行计划
const planKeys = ['挂单时间', '买入区间', '开盘确认', '止损', '目标', '持有', '仓位'];
check('计划七要素', planKeys.every(k => picksHtml.includes(k)), planKeys.filter(k => !picksHtml.includes(k)).join(','));

// 微信群文案卡
const wxHtml = getEl('auctionWx').innerHTML;
check('文案卡渲染', wxHtml.includes('微信群文案') && wxHtml.includes('复制全文'), wxHtml.length);
check('文案正文', wxHtml.includes('龙轩龙战法') && wxHtml.includes('不构成投资建议'), '');
check('文案无非法值', !/undefined|NaN|\[object/.test(wxHtml), '');

console.log(fail ? ('FAILED ' + fail) : 'ALL_AUCTION_RENDER_PASSED');
