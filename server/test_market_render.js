/**
 * 市场风格页 · 渲染验证
 *
 * 守的是这次被指出的问题：市场风格页原来只给「强势普涨/弱势调整」四档，
 * 看不出处在周期哪一段，也没有「该给几成仓」。现在必须同时给出：
 *   ① 周期定位（周期女王六阶段）② 四档风格 ③ 情绪序列缺口提示（有缺口时）
 *
 * 运行：node server/test_market_render.js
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
['js/indicators.js', 'js/engine.js', 'js/cycle.js', 'js/app.js']
  .forEach(f => vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), sandbox, { filename: f }));

let fail = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL'), name, cond ? '' : (extra || ''));
  if (!cond) fail++;
}

/* ---------- 造一份市场风格上下文（字段照 engine.analyzeMarket 的真实输出） ---------- */
const marketCtx = {
  regime: '弱势调整',
  regimeDesc: '指数下行、亏钱效应显现，宜降低仓位与频率',
  avgIndexChange: -0.85,
  breadth: 0.32,
  hotAvgChange: -1.2,
  fundFlowTop3Yi: -12.5,
  hotSectors: [{ name: '计算机设备', changePct: 1.2, leader: '证通电子' }],
  fundFlowLeaders: [{ code: '002197', name: '证通电子', mainNet: 2.1e8, changePct: 10.01 }],
  scores: { momentum: 35, hot: 40, fund: 28, strength: 30 }
};

/* ---------- 造一份周期结果（结构照 CYCLE.judgeCycle 的 pack 输出） ---------- */
const today = { date: '20261201', limitUp: 63, maxBoards: 5, multiBoards: 20, firstBoard: 43, broken: 38, limitDown: 16, brokenRate: 37.62, iceStreak: 0 };
const history = [
  { date: '20261118', limitUp: 40, maxBoards: 4, multiBoards: 7, brokenRate: 30 },
  { date: '20261119', limitUp: 23, maxBoards: 3, multiBoards: 5, brokenRate: 25 },
  { date: '20261123', limitUp: 146, maxBoards: 5, multiBoards: 16, brokenRate: 14.12 },
  { date: '20261201', limitUp: 63, maxBoards: 5, multiBoards: 20, brokenRate: 37.62 }
];
const gap = { days: 5, from: '20261124', to: '20261130', prevDate: '20261123', prevLimitUp: 146, approx: true };

sandbox.__mctx = marketCtx;
sandbox.__today = today;
sandbox.__hist = history;
sandbox.__gap = gap;

vm.runInContext(`
  state.marketCtx = __mctx;
  state.cycleLoading = false;
  state.cycleError = null;
  state.cycleResult = CYCLE.judgeCycle(__today, __hist, { prevPhase: null, dataGap: __gap });
  state.activeView = 'market';
  renderMarket();
`, sandbox);

const html = getEl('marketDetail').innerHTML || '';
const cyc = JSON.parse(vm.runInContext('JSON.stringify(state.cycleResult)', sandbox));

/* ---------- 1. 两层含义都在，且有顺序说明 ---------- */
check('页面含「当前周期定位」区块', html.includes('当前周期定位'));
check('页面含「市场风格四档」区块', html.includes('市场风格四档'));
check('解释了二者分工（能不能出手 / 做哪种票）',
  html.includes('今天能不能出手') && html.includes('做哪种票'));
check('周期定位排在四档之前',
  html.indexOf('当前周期定位') < html.indexOf('市场风格四档'));

/* ---------- 2. 周期要素齐全 ---------- */
check('给出了阶段名（六阶段之一）', ['退潮期', '切割期', '余温期', '冰点期', '运化攻击（孕育期）', '确认攻击（主升期）'].some(n => html.includes(n)), cyc && cyc.name);
check('给出了该给的仓位百分比', /cyc-pos-num">\d+<small>%/.test(html));
check('给出了该周期怎么做（action）', !!cyc && html.includes(cyc.action.slice(0, 8)));
check('给出了为什么是这个阶段', html.includes('为什么是这个阶段'));
check('给出了三项核心指标', html.includes('持续度') && html.includes('包容度') && html.includes('强硬度'));
check('给出了升级/降档条件', html.includes('怎么升级 / 怎么降档'));
check('给了教材出处', html.includes('教材依据'));

/* ---------- 3. 缺口提示必须是显式的 ---------- */
check('缺口存在时给出提示', html.includes('情绪序列缺 5 个交易日'));
check('缺口提示说明了「昨日」其实是哪天', html.includes('20261123'));
check('缺口提示写明了补数方法', html.includes('build_sentiment_history.py'));
check('缺口提示进了 warnings 列表（不只在 HTML 里）',
  !!cyc && (cyc.warnings || []).some(w => w.indexOf('缺 5 个交易日') >= 0));

/* ---------- 4. 无缺口时不应出现缺口提示 ---------- */
sandbox.__today2 = Object.assign({}, today, { date: '20261202' });
sandbox.__hist2 = [
  { date: '20261130', limitUp: 150, maxBoards: 5, multiBoards: 25, brokenRate: 20 },
  { date: '20261201', limitUp: 63, maxBoards: 5, multiBoards: 20, brokenRate: 37.62 },
  { date: '20261202', limitUp: 70, maxBoards: 6, multiBoards: 24, brokenRate: 25 }
];
vm.runInContext(`
  state.cycleResult = CYCLE.judgeCycle(__today2, __hist2, { prevPhase: 'retreat', dataGap: null });
  renderMarket();
`, sandbox);
const html2 = getEl('marketDetail').innerHTML || '';
check('无缺口时不显示缺口提示', !html2.includes('情绪序列缺'));

/* ---------- 5. 脏值兜底 ---------- */
[html, html2].forEach((h, i) => {
  ['undefined', 'NaN', '[object Object]'].forEach(bad => {
    check('第' + (i + 1) + '次渲染无 ' + bad, !h.includes(bad));
  });
});

/* ---------- 6. 周期数据未就绪时不崩 ---------- */
vm.runInContext(`
  state.cycleResult = null;
  state.cycleLoading = true;
  renderMarket();
`, sandbox);
const html3 = getEl('marketDetail').innerHTML || '';
check('周期未就绪时仍渲染出四档', html3.includes('市场风格四档'));
check('周期未就绪时给出加载态', html3.includes('正在计算周期阶段'));

console.log(fail ? ('FAILED ' + fail) : 'ALL_MARKET_RENDER_PASSED');
process.exit(fail ? 1 : 0);
