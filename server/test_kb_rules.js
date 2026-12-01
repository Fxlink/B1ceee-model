/* ============================================================================
 * 知识库规则验证 · 结构与口径校验
 * ----------------------------------------------------------------------------
 * 这个测试守的是「结论不能造假」，不是代码能不能跑：
 *   1. 每条规则的 verdict 必须符合写死的门槛（n≥100 且 |t|≥1.6 才许给有效/反向）；
 *   2. 页面展示的数字必须和回测结果文件对得上（防止两边各写一套）；
 *   3. 「无法验证」的条目必须写明缺什么字段，不许含糊；
 *   4. 渲染 smoke test：把 lesson.js 挂到假 DOM 上跑一遍，确认两个模式都能出内容。
 *
 * 运行：node server/test_kb_rules.js
 * ========================================================================== */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const RULE_FILE = path.join(ROOT, 'data', 'kb-rule-validation.json');
const BT_FILE = path.join(ROOT, 'data', 'auction-backtest-t1-result.json');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  → ' + extra : '')); }
}

if (!fs.existsSync(RULE_FILE)) {
  console.log('SKIP 未找到 data/kb-rule-validation.json（先运行 node server/kb_build_samples.js && node server/kb_validate_rules.js）');
  process.exit(0);
}

const d = JSON.parse(fs.readFileSync(RULE_FILE, 'utf8'));
const bt = JSON.parse(fs.readFileSync(BT_FILE, 'utf8'));
const rules = d.rules || [];
const byId = {};
rules.forEach(r => { byId[r.id] = r; });

console.log('\n=== 1. 顶层结构 ===');
ok('有生成时间', /^\d{4}-\d{2}-\d{2}/.test(d.generatedAt || ''), d.generatedAt);
ok('规则数 ≥ 15', rules.length >= 15, String(rules.length));
ok('计数与明细一致', d.counts.total === rules.length, d.counts.total + ' vs ' + rules.length);
const sumV = ['verified', 'refuted', 'partial', 'noData'].reduce((s, k) => s + d.counts[k], 0);
ok('四档计数之和 = 总数', sumV === d.counts.total, sumV + ' vs ' + d.counts.total);

console.log('\n=== 2. 判定门槛不能放水 ===');
const VALID = ['verified', 'refuted', 'partial', 'noData'];
ok('verdict 取值合法', rules.every(r => VALID.indexOf(r.verdict) >= 0),
  rules.filter(r => VALID.indexOf(r.verdict) < 0).map(r => r.id).join(','));

// 有效 / 反向：必须有一处「n≥100 且 |t|≥1.6」的证据，否则就是拿小样本吹牛。
// 证据可能藏在 result 顶层、result.paired（配对检验）、result.open/close，或 detail 某一档里。
const strong = rules.filter(r => r.verdict === 'verified' || r.verdict === 'refuted');
const weakStrong = strong.filter(r => {
  const res = r.result || {};
  const cand = [];
  if (res.n != null && res.t != null) cand.push(res);
  if (res.paired) cand.push(res.paired);
  if (res.open) cand.push(res.open);
  if (res.close) cand.push(res.close);
  (r.detail || []).forEach(x => { if (x.n != null && x.t != null) cand.push(x); });
  return !cand.some(x => x.n >= 100 && x.t != null && Math.abs(x.t) >= 1.6);
});
ok('「有效/反向」都满足 n≥100 且 |t|≥1.6', weakStrong.length === 0,
  weakStrong.map(r => r.id).join(','));

// 无法验证的必须说清楚缺什么
const noData = rules.filter(r => r.verdict === 'noData');
ok('「无法验证」都写明了缺什么', noData.every(r => /缺|没有|无法|需要|不可得|拿不到/.test(r.note || '')),
  noData.filter(r => !/缺|没有|无法|需要|不可得|拿不到/.test(r.note || '')).map(r => r.id).join(','));

// 每条都要有出处，不能是"我说的"
ok('每条都有教材出处', rules.every(r => !!(r.src && r.src.length > 3)),
  rules.filter(r => !r.src).map(r => r.id).join(','));
ok('每条都有判定说明', rules.every(r => !!(r.note && r.note.length > 20)),
  rules.filter(r => !r.note).map(r => r.id).join(','));

console.log('\n=== 3. 页面数字必须和回测对得上 ===');
const sw = byId['sell-window'];
ok('有卖出窗口这一条', !!sw, sw ? sw.verdict : '缺失');
if (sw) {
  const closeMean = sw.result && sw.result.close && sw.result.close.mean;
  const btMean = bt.closeSell && bt.closeSell.all && bt.closeSell.all.mean;
  ok('尾盘卖全池均值与回测一致', closeMean != null && btMean != null && Math.abs(closeMean - btMean) < 0.01,
    closeMean + ' vs ' + btMean);

  const openMean = sw.result && sw.result.open && sw.result.open.mean;
  const btOpen = bt.overall && bt.overall.mainNonST && bt.overall.mainNonST.mean;
  ok('开盘卖全池均值与回测一致', openMean != null && btOpen != null && Math.abs(openMean - btOpen) < 0.01,
    openMean + ' vs ' + btOpen);

  // 五档必须全部同向（这是采纳尾盘卖的核心依据，有一档反向就不能说"全部改善"）
  const bad = (sw.detail || []).filter(x => !(x.edge > 0));
  ok('S/A/B/C/D 五档尾盘卖全部优于开盘卖', sw.detail && sw.detail.length === 5 && bad.length === 0,
    bad.map(x => x.band + ' ' + x.edge).join(','));
}

console.log('\n=== 4. 数字与已知基线一致 ===');
const bc = byId['break-count'];
if (bc) {
  const zero = (bc.detail || []).find(x => /0次/.test(x.band));
  ok('开板 0 次最差（-1.24% / 38.9%）', zero && Math.abs(zero.mean + 1.237) < 0.01 && Math.abs(zero.winRate - 38.9) < 0.2,
    zero ? zero.mean + '% / ' + zero.winRate + '%' : '缺失');
}
const mh = byId['market-height'];
if (mh) {
  const hi = (mh.detail || []).find(x => /≥9/.test(x.band));
  ok('市场高度≥9 板最差（约 -1.8% / 32%）', hi && hi.mean < -1.5 && hi.winRate < 33,
    hi ? hi.mean + '% / ' + hi.winRate + '%' : '缺失');
}
const mv = byId['dragon-mv'];
if (mv) {
  const mid = (mv.detail || []).find(x => /20-50/.test(x.band));
  ok('流通市值 20-50 亿为负（-1.69% / 34.4%）',
    mid && Math.abs(mid.mean + 1.694) < 0.01 && Math.abs(mid.winRate - 34.4) < 0.2,
    mid ? mid.mean + '% / ' + mid.winRate + '%' : '缺失');
}

console.log('\n=== 5. 文案干净 ===');
const json = JSON.stringify(d);
ok('无「null」脏文案', !/「null」/.test(json));
ok('无 undefined', !/undefined/.test(json), (json.match(/undefined/g) || []).length + ' 处');
ok('无 markdown 星号残留', !/\*\*/.test(json));

console.log('\n=== 6. 渲染 smoke test ===');
(() => {
  // 假 DOM：getElementById 返回带 innerHTML 的对象就够 lesson.js 用了
  const els = {};
  const doc = {
    getElementById(id) {
      if (!els[id]) els[id] = { innerHTML: '', textContent: '', dataset: {}, addEventListener() {} };
      return els[id];
    },
  };
  const win = { document: doc, setTimeout, Promise, Date, Math, JSON, console };
  win.window = win;
  const ctx = vm.createContext(win);
  try {
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', 'lesson.js'), 'utf8'), ctx, { filename: 'lesson.js' });
  } catch (e) {
    ok('lesson.js 可加载', false, e.message);
    return;
  }
  const L = win.LESSON;
  ok('导出 window.LESSON', !!(L && L.render), L ? Object.keys(L).join(',') : '缺失');
  if (!L) return;

  // 直接注入数据，绕开 fetch
  L.state.data = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'lesson-cases.json'), 'utf8'));
  L.state.rules = d;

  L.state.mode = 'cases';
  L.render();
  const casesHtml = els['lessonBody'] ? els['lessonBody'].innerHTML : '';
  ok('案例模式渲染出内容', casesHtml.length > 5000, casesHtml.length + ' 字符');
  ok('案例模式有模式切换条', /data-lm="rules"/.test(casesHtml));

  L.state.mode = 'rules';
  L.render();
  const rulesHtml = els['lessonBody'] ? els['lessonBody'].innerHTML : '';
  ok('规则模式渲染出内容', rulesHtml.length > 3000, rulesHtml.length + ' 字符');
  ok('规则模式列出全部规则卡片', (rulesHtml.match(/class="ls-card ls-rule"/g) || []).length === rules.length,
    (rulesHtml.match(/class="ls-card ls-rule"/g) || []).length + ' vs ' + rules.length);
  ok('规则模式无 undefined', !/undefined/.test(rulesHtml));
  ok('规则模式含判定标签', /本机有效|本机反向|部分成立|无法验证/.test(rulesHtml));
  ok('规则模式含分档表格', /class="ls-tbl"/.test(rulesHtml));

  // 切走再切回，不能残留上一模式的内容
  L.state.mode = 'cases';
  L.render();
  ok('切回案例模式不残留规则卡片', !/ls-card ls-rule/.test(els['lessonBody'].innerHTML),
    '仍含规则卡片');
})();

console.log('\n━━━ 结果：' + pass + ' 通过 / ' + fail + ' 失败 ━━━\n');
process.exit(fail ? 1 : 0);
