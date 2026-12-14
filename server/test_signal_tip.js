/**
 * test_signal_tip.js —— 「今日复盘」采集健康度提示（v2.3.23）
 * 断档、盘中补采这两件事必须显式写在页面上，否则用户只会看到"今天没票"，
 * 分不清是没采到还是真没票（2026-12-14 的真实困惑）。
 */
const fs = require('fs');
const vm = require('vm');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');

const els = {};
function mkEl(id) {
  return {
    id, innerHTML: '', textContent: '', value: '', disabled: false,
    dataset: {}, style: {}, className: '', children: [],
    classList: { add() {}, remove() {}, toggle() {} },
    addEventListener() {}, querySelectorAll() { return []; }, querySelector() { return null; },
    appendChild(c) { this.children.push(c); this.innerHTML += c.innerHTML || ''; }, remove() {}
  };
}
const getEl = id => (els[id] || (els[id] = mkEl(id)));

const store = {};
const sandbox = {
  console, Math, JSON, Number, String, Array, Object, Date,
  isNaN, isFinite, parseInt, parseFloat, setTimeout, clearTimeout, setInterval, clearInterval, encodeURIComponent,
  localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } }
};
sandbox.window = sandbox;
sandbox.document = {
  getElementById: getEl,
  querySelector: () => mkEl('q'),
  querySelectorAll: () => [],
  createElement: () => mkEl('new'),
  addEventListener() {}, body: mkEl('body')
};
sandbox.location = { search: '', protocol: 'http:', host: 'localhost:8765' };
sandbox.fetch = () => Promise.resolve({ ok: false, json: () => Promise.resolve({}) });
sandbox.Chart = function () { return { destroy() {}, update() {} }; };

vm.createContext(sandbox);
['js/indicators.js', 'js/board.js', 'js/engine.js', 'js/rules.js', 'js/tactics.js', 'js/portfolio.js',
  'js/tob.js', 'js/dragonxuan.js', 'js/auction.js', 'js/wxtext.js', 'js/buypoint.js', 'js/review.js',
  'js/app.js'].forEach(f => vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), sandbox, { filename: f }));

let pass = 0, fail = 0;
const ok = (cond, msg, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + msg); }
  else { fail++; console.log('  ✗ ' + msg + (extra ? '  → ' + extra : '')); }
};

// 造一个「有断档 + 今天补采」的实盘数据
sandbox.__live = {
  status: { mode: 'loop', lastHeartbeat: '2026-12-14 13:40:00' },
  signals: [{ date: '2026-12-14', at: '2026-12-14 13:36:35', catchup: true, title: '今天没有可挂单的票', picks: [], total: 6 }],
  results: [],
  signalMeta: {
    count: 3, dayCount: 3, lastDate: '20261214', lastAt: '2026-12-14 13:36:35',
    lastPicks: 0, hasToday: true, catchupToday: true, gapDays: 5,
    gapNote: '信号记录断档 5 个工作日（最近：1207、1208、1209、1210，含可能撞上的法定假日）；这段没有采集样本，胜率统计只算有记录的日子'
  }
};

vm.runInContext(`
  state.live = __live;
  state.today.quotes = {};
  state.today.data = { auctionDate: '2026-12-14' };
  renderTodayReview();
`, sandbox);

const html = getEl('todayReview').innerHTML;
ok(html.includes('盘中补采'), '补采有标记', html.length);
ok(html.includes('9:25 冻结'), '说清洗沿用 9:25 冻结快照');
ok(html.includes('不能再挂单'), '说清买点已过');
ok(html.includes('记录断档') && html.includes('5 个工作日'), '断档有数字');
ok(html.includes('胜率统计只算有记录的日子'), '胜率口径说明');
ok(!/undefined|NaN/.test(html), '没有 undefined/NaN');

// 干净数据：不出现任何提示条
vm.runInContext(`
  state.live = { signals: [__live.signals[0]], results: [], signalMeta: { gapDays: 0, catchupToday: false, lastDate: '20261214' } };
  renderTodayReview();
`, sandbox);
const clean = getEl('todayReview').innerHTML;
ok(!clean.includes('记录断档') && !clean.includes('盘中补采'), '正常时不打扰', clean.length);

console.log('\n  采集提示 ' + pass + '/' + (pass + fail) + ' 通过');
if (fail) process.exitCode = 1;
