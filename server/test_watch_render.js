/**
 * 自选股页 · 分组与诊断渲染验证
 * 运行：node server/test_watch_render.js
 */
const fs = require('fs'); const vm = require('vm'); const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const els = {};
const mkEl = id => ({ id, innerHTML: '', textContent: '', value: '', dataset: {}, style: {}, className: '',
  classList: { add(){}, remove(){}, toggle(){} }, addEventListener(){}, querySelectorAll(){return [];},
  querySelector(){return null;}, appendChild(){}, remove(){} });
const getEl = id => (els[id] || (els[id] = mkEl(id)));
const store = {};
const sandbox = { console, Math, JSON, Number, String, Array, Object, Date, isNaN, isFinite,
  parseInt, parseFloat, setTimeout, clearTimeout, setInterval, clearInterval, encodeURIComponent,
  localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k,v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } } };
sandbox.window = sandbox;
sandbox.document = { getElementById: getEl, querySelector: () => mkEl('q'), querySelectorAll: () => [],
  addEventListener(){}, body: mkEl('body'), createElement: () => mkEl('new') };
sandbox.location = { search: '', protocol: 'http:', host: 'localhost:8765' };
sandbox.fetch = () => Promise.resolve({ ok: false, json: () => Promise.resolve({}) });
sandbox.Chart = function(){ return { destroy(){}, update(){} }; };
vm.createContext(sandbox);
['js/indicators.js','js/engine.js','js/rules.js','js/tactics.js','js/portfolio.js','js/tob.js',
 'js/dragonxuan.js','js/auction.js','js/plain.js','js/wxtext.js','js/app.js']
  .forEach(f => vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), sandbox, { filename: f }));

const snap = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/market-snapshot.json'), 'utf8'));
sandbox.__snap = snap;
vm.runInContext(`
  state.snapshot = __snap;
  state.marketCtx = ENGINE.analyzeMarket(__snap);
  state.activeView = 'watchlist';
  state.watchlist = __snap.stocks.slice(0, 12).map(s => s.code);
  state.analyses = __snap.stocks.map(s => ENGINE.analyzeStock(s, state.marketCtx));
  renderWatchlist();
`, sandbox);

let fail = 0;
const check = (n, ok, extra) => { console.log((ok?'PASS':'FAIL'), n.padEnd(14), extra==null?'':extra); if(!ok) fail++; };
const guide = getEl('watchGuide').innerHTML;
const groups = getEl('watchGroups').innerHTML;
const basis = getEl('watchBasis').innerHTML;

check('阅读指南', guide.includes('这一页只回答一个问题') && guide.includes('评分标尺'), guide.includes('先看颜色')?'':'缺三步');
const gcnt = ['g-focus','g-mid','g-weak'].filter(k => groups.includes(k)).length;
check('分组渲染', gcnt >= 1 && /等待确认|别碰|教材参考/.test(groups), gcnt + ' 组 / ' + groups.length);
check('分组不再写明天可以低吸', !/明天可以低吸/.test(groups), '');
check('行内可展开教材原文', groups.includes('wl-src') && /庄主《龙头低吸战法》/.test(groups), '');
check('一句话诊断', (groups.match(/wl-diag/g) || []).length >= 5, (groups.match(/wl-diag/g)||[]).length + ' 条');
check('诊断无非法值', !/undefined|NaN|\[object/.test(groups));
check('诊断含指标值', /趋势线|MA20|均线|20 日线/.test(groups));
check('评分条', groups.includes('wl-bar') && groups.includes('b-'));
check('行内有能买/别买徽章', (groups.match(/wl-can/g) || []).length >= 5, (groups.match(/wl-can/g)||[]).length + ' 个');
check('顶部有大白话总结', getEl('watchPlain').innerHTML.includes('wp-bar') && /教材参考|别碰/.test(getEl('watchPlain').innerHTML));
check('顶部不再写能低吸', !/能低吸/.test(getEl('watchPlain').innerHTML), '');
check('顶部附教材原文说明', getEl('watchPlain').innerHTML.includes('wp-basis-note') && /庄主《龙头低吸战法》/.test(getEl('watchPlain').innerHTML), '');
check('指南不再写红=明天可以低吸', !/明天可以低吸/.test(guide), '');
check('指南要求核对教材原文', /教材原文依据/.test(guide), '');
check('教材依据表', basis.includes('指标速查表') && basis.includes('通达信指标知识整理') && basis.includes('MOS看盘系统'));
check('依据表含低吸判断依据', basis.includes('买入 / 低吸判断') && basis.includes('庄主《龙头低吸战法》'), '');

// 退潮期场景：四前提第①条不满足，任何票都不许进红色低吸组，徽章不许写教材参考
const retreat = vm.runInContext(`
  state.cycleResult = { phase:'retreat', name:'退潮期' };
  state.realtimeQuotes = {};
  renderWatchlist();
  state.watchlist.map(c => watchGroupOf(state.analyses.find(a => a.code === c)))
`, sandbox);
const retreatHtml = getEl('watchGroups').innerHTML;
const retreatTop = getEl('watchPlain').innerHTML;
const retreatFocusCount = retreatHtml.split('g-focus').length - 1;
check('退潮期无票进红色低吸组', retreat.every(g => g !== 'focus') && retreatFocusCount === 0, retreat.join(','));
check('退潮期徽章不写教材参考', !/教材参考/.test(retreatHtml), retreatHtml.slice(0, 80));
check('退潮期标前提不满足', /⛔ 前提不满足/.test(retreatHtml), '');
check('退潮期顶部无教材参考', !/教材参考 \d*[1-9]/.test(retreatTop), retreatTop.slice(0, 100));

// 确认攻击 + 四前提全过：才允许进低吸组，徽章写教材参考
const attack = vm.runInContext(`
  state.cycleResult = { phase:'confirm', name:'确认攻击（主升期）' };
  const a = state.analyses[0];
  const rk = { code:a.code, sector:a.sector||'测试', limitups:2, closes:[10,11,12.1,13.3] };
  state.tenDayRank = { top30:[rk] };
  const ma = a.indicators.summary.ma20 || a.price;
  state.realtimeQuotes = { [a.code]: { low:ma*0.995, price:ma*1.01 } };
  const pq = PLAIN.prereq(a, prereqCtx(a));
  ({ verdict:pq.verdict, group:watchGroupOf(a) })
`, sandbox);
check('四前提全过判 ok', attack.verdict === 'ok', attack.verdict);
check('失效场景', basis.includes('什么时候会失效') || basis.includes('bt-limit'), '');
check('依据无非法值', !/undefined|NaN/.test(basis));

// 一句话诊断函数的分支覆盖
const branches = vm.runInContext(`
  const mk = (o) => Object.assign({ code:'x', name:'T', price:10, changePct:1, score:60, riskLevel:1,
    riskLabel:'中低', signals:[], dimensions:{}, indicators:{ summary:{} } }, o);
  [
    watchOneLiner(mk({ indicators:{ summary:{ trendValue:8, trendChange:20, ma20:9.5, shortAboveLong:false } } })).text,
    watchOneLiner(mk({ indicators:{ summary:{ trendValue:95, trendChange:-2, ma20:9, shortAboveLong:true } } })).text,
    watchOneLiner(mk({ price:9, indicators:{ summary:{ trendValue:50, ma20:10, shortAboveLong:false } } })).text,
    watchOneLiner(mk({ signals:[{type:'buy'},{type:'buy'},{type:'buy'}], indicators:{ summary:{ trendValue:50, ma20:9, shortAboveLong:true } } })).text,
    watchOneLiner(mk({ signals:[{type:'sell'},{type:'sell'}], indicators:{ summary:{ trendValue:50, ma20:9, shortAboveLong:true } } })).text,
    watchOneLiner(mk({ indicators:null })).text
  ]
`, sandbox);
branches.forEach((t, i) => check('诊断分支' + (i+1), !!t && !/undefined|NaN/.test(t), t.slice(0, 30)));
check('分支互不重复', new Set(branches).size === branches.length, new Set(branches).size + '/' + branches.length);

console.log(fail ? 'FAILED ' + fail : 'ALL_WATCH_RENDER_PASSED');
process.exit(fail ? 1 : 0);
