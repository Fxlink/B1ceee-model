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
check('情绪指标含跌停与涨跌家数', verdictHtml.includes('跌停') && verdictHtml.includes('上涨/下跌'), verdictHtml.replace(/<[^>]+>/g, ' ').slice(0, 90));

vm.runInContext(`
state.auctionData.sentiment.advCount = null;
state.auctionData.sentiment.decCount = null;
renderAuction();
`, sandbox);
const nullHtml = getEl('auctionVerdict').innerHTML;
check('涨跌家数缺失标 — 不填 0', /上涨\/下跌<\/i><b>—/.test(nullHtml), nullHtml.replace(/<[^>]+>/g, ' ').slice(0, 80));
check('淘汰表', dropsHtml.includes('为什么不碰'), dropsHtml.length);
check('持仓处置', holdHtml.includes('龙江交通') && holdHtml.includes('竞价'), holdHtml.length);
check('三段式结论条', getEl('auctionTriage').innerHTML.includes('可挂单') &&
  getEl('auctionTriage').innerHTML.includes('只看不做'), getEl('auctionTriage').innerHTML.length);
// v2.3.21 口径：一字/封板票不再压级，可按真实评级进候选区；
// 但 buyable=false 的一字票必须挂「9:25 买不到」标签，实盘照拦。
const sCards = vm.runInContext(`(function(){
  return state.auctionResult.picks.filter(c => c.grade === 'S')
    .map(c => ({ name: c.name, buy: c.buyable, ow: c.oneWord }));
})()`, sandbox);
check('一字 S 级挂不可买标签 / 无 S 级时空仓',
  sCards.length === 0
    ? (picksHtml.includes('没有 S 级') || picksHtml.includes('空仓'))
    : sCards.every(c => c.buy || !c.ow || picksHtml.includes('9:25 买不到')),
  sCards.map(c => c.name + ':buy=' + c.buy + '/ow=' + c.ow).join(' | '));

// 用真实样本里的一只改代码成主板，验证「S 级卡 + A 级观察行」两段都真的渲染出来
vm.runInContext(`
  (function () {
    const s = state.auctionResult.all.find(x => x.grade === 'S');
    const a = state.auctionResult.all.find(x => x.grade === 'A');
    const mk = (src, code) => Object.assign({}, src, { code: code, buyable: true });
    if (s) state.auctionResult.picks = [mk(s, '600001')];
    if (a) state.auctionResult.watch = [mk(a, '600002')];
    state.auctionResult.blocked = state.auctionResult.all
      .filter(x => ['B', 'C', 'D'].indexOf(x.grade) >= 0).slice(0, 5);
    renderAuction();
  })();
`, sandbox);
const picksHtml2 = getEl('auctionPicks').innerHTML;
const watchHtml2 = getEl('auctionWatch').innerHTML;
const dropsHtml2 = getEl('auctionDrops').innerHTML;
const triageHtml2 = getEl('auctionTriage').innerHTML;

check('S 级卡渲染', picksHtml2.includes('挂单时间') && picksHtml2.includes('止损'), picksHtml2.length);
check('A 级观察行（无挂单价）', watchHtml2.includes('只看不做') && watchHtml2.includes('600002') &&
  !/挂单时间|买入区间/.test(watchHtml2), watchHtml2.replace(/<[^>]+>/g, ' ').slice(0, 80));
check('B/C/D 折叠计数', /B \/ C \/ D/.test(getEl('auctionBlockSummary').innerHTML) &&
  dropsHtml2.includes('为什么不碰'), getEl('auctionBlockSummary').innerHTML);
check('结论条：能挂单 1 只', triageHtml2.includes('可挂单') && triageHtml2.includes('>1<'), triageHtml2.replace(/<[^>]+>/g, ' ').slice(0, 60));

// 卡片要素：至少一张卡有完整执行计划
const planKeys = ['挂单时间', '买入区间', '开盘确认', '止损', '目标', '持有', '仓位'];
check('计划七要素', planKeys.every(k => picksHtml2.includes(k)), planKeys.filter(k => !picksHtml2.includes(k)).join(','));

// 微信群文案卡
const wxHtml = getEl('auctionWx').innerHTML;
check('文案卡渲染', wxHtml.includes('微信群文案') && wxHtml.includes('复制全文'), wxHtml.length);
check('文案正文', /9:25 竞价观察/.test(wxHtml) && wxHtml.includes('不构成投资建议'), '');
check('文案无非法值', !/undefined|NaN|\[object/.test(wxHtml), '');

// v2.3.23：一字/封板票独立展示位（买不到，盯开板），且不能同时在「淘汰表」里重复出现
vm.runInContext(`
  (function () {
    const base = state.auctionResult.all.find(x => x.grade === 'S') || state.auctionResult.all[0];
    const ow = Object.assign({}, base, {
      code: '600003', name: '一字测试股', oneWord: true, buyable: false,
      lbc: 4, sealFund: 3.2, breakCount: 1, sector: '测试板块', score: 72, grade: 'S'
    });
    state.auctionResult.all = state.auctionResult.all.concat([ow]);
    state.auctionResult.blocked = state.auctionResult.all
      .filter(x => ['B', 'C', 'D'].indexOf(x.grade) >= 0);
    renderAuction();
  })();
`, sandbox);
const owHtml = getEl('auctionOneWord').innerHTML;
const dropsHtml3 = getEl('auctionDrops').innerHTML;
check('一字独立展示位', owHtml.includes('一字测试股') && owHtml.includes('9:25 买不到'), owHtml.length);
check('一字不进淘汰表', !dropsHtml3.includes('一字测试股'), dropsHtml3.length);
check('结论条带一字符', /一字/.test(getEl('auctionTriage').innerHTML), '');
check('一字行有开板提示', /开板/.test(owHtml) && !/undefined|NaN/.test(owHtml), '');

console.log(fail ? ('FAILED ' + fail) : 'ALL_AUCTION_RENDER_PASSED');
