/**
 * 复盘发布页 · 渲染验证
 * 运行：node server/test_publish_render.js
 */
const fs = require('fs'); const vm = require('vm'); const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const els = {};
const mkEl = id => ({
  id, innerHTML: '', textContent: '', value: '', placeholder: '', dataset: {}, style: {}, className: '',
  classList: { _s: new Set(), add(c){this._s.add(c);}, remove(c){this._s.delete(c);},
    toggle(c, on){ if (on === undefined) { this._s.has(c) ? this._s.delete(c) : this._s.add(c); } else if (on) this._s.add(c); else this._s.delete(c); },
    contains(c){ return this._s.has(c); } },
  addEventListener(){}, querySelectorAll(){ return []; }, querySelector(){ return null; },
  appendChild(){}, remove(){}
});
const getEl = id => (els[id] || (els[id] = mkEl(id)));
const store = {};
const sandbox = { console, Math, JSON, Number, String, Array, Object, Date, isNaN, isFinite,
  parseInt, parseFloat, setTimeout, clearTimeout, setInterval, clearInterval, encodeURIComponent, RegExp,
  localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } } };
sandbox.window = sandbox;
sandbox.document = { getElementById: getEl, querySelector: () => mkEl('q'), querySelectorAll: () => [],
  addEventListener(){}, body: mkEl('body'), createElement: () => mkEl('new') };
sandbox.location = { search: '', protocol: 'http:', host: 'localhost:8765' };
sandbox.fetch = () => Promise.resolve({ ok: false, json: () => Promise.resolve({}) });
sandbox.Chart = function(){ return { destroy(){}, update(){} }; };
vm.createContext(sandbox);
['js/indicators.js','js/engine.js','js/rules.js','js/tactics.js','js/portfolio.js','js/tob.js',
 'js/cycle.js','js/dragonxuan.js','js/auction.js','js/compliance.js','js/wxtext.js','js/app.js']
  .forEach(f => vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), sandbox, { filename: f }));

const auc = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/_auction_sample.json'), 'utf8'));
const cycRaw = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/_cycle_sample.json'), 'utf8'));
sandbox.__auc = auc; sandbox.__cyc = cycRaw;

vm.runInContext(`
  state.auctionResult = AUCTION.build(__auc, { holdings: [] });
  state.cycleResult = CYCLE.judgeCycle(__cyc.today, __cyc.history, {});
  state.activeView = 'publish';
  renderPublish();
`, sandbox);

let fail = 0;
const check = (n, ok, extra) => { console.log((ok ? 'PASS' : 'FAIL'), n.padEnd(16), extra == null ? '' : extra); if (!ok) fail++; };

const grp = getEl('pubGroupText').value;
const art = getEl('pubArticleText').value;
const gCheck = getEl('pubGroupCheck').innerHTML;
const aCheck = getEl('pubArticleCheck').innerHTML;
const rules = getEl('ptab-rules').innerHTML;

check('群消息已生成', grp.includes('龙轩龙战法') && grp.includes('不构成投资建议'), grp.length + ' 字');
check('文章已生成', art.includes('复盘') && art.includes('风险提示'), art.length + ' 字');
check('群消息合规条', gCheck.includes('pub-check') && gCheck.includes('ok'), gCheck.replace(/<[^>]+>/g,'').slice(0,40));
check('文章合规条', aCheck.includes('pub-check') && /ok|warn/.test(aCheck), '');
check('合规要点页', rules.includes('高风险词清单') && rules.includes('无资质荐股'), rules.length);
check('数据时间', getEl('pubTime').textContent.length > 2, getEl('pubTime').textContent);
check('无非法值', !/undefined|NaN|\[object/.test(grp + art + gCheck + aCheck + rules));

// 编辑后实时检测
vm.runInContext(`
  const ta = document.getElementById('pubGroupText');
  ta.value = '这只票必涨，稳赚不赔，跟着我满仓干';
  ta.__input && ta.__input();
  state.pubGroup = ta.value;
  renderPubCheck('group');
`, sandbox);
const edited = getEl('pubGroupCheck').innerHTML;
check('编辑后检出高危', edited.includes('bad') && edited.includes('必涨'), edited.replace(/<[^>]+>/g,' ').slice(0, 50));
const after = vm.runInContext(`
  document.getElementById('pubGroupText').value = COMPLIANCE.sanitize('这只票必涨，稳赚不赔');
  COMPLIANCE.check(document.getElementById('pubGroupText').value).total
`, sandbox);
check('净化后归零', after === 0, '剩余 ' + after);

// 无数据时不报错
vm.runInContext(`state.auctionResult = null; state.pubGroup = ''; state.pubArticle = ''; renderPublish();`, sandbox);
check('无数据有占位提示', getEl('pubGroupText').placeholder.includes('竞价数据') || getEl('pubGroupText').value.includes('还没'), getEl('pubGroupText').placeholder.slice(0, 30));

console.log(fail ? 'FAILED ' + fail : 'ALL_PUBLISH_RENDER_PASSED');
process.exit(fail ? 1 : 0);
