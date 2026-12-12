/**
 * 实盘跟踪页面 · 渲染验证
 * 用 DOM stub 跑一遍 LIVE.render，确认：
 *   · 采集器状态条 / 结论横幅 / 四个大数字 / 基准对照表 / 资金曲线 / 明细表 都出得来
 *   · 空日志时给的是"怎么开始"的说明，不是一片空白
 *   · 没有 undefined / NaN 漏到页面上
 *
 * 运行：node server/test_live_render.js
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
    appendChild() {}, remove() {},
  };
}
const getEl = id => (els[id] || (els[id] = mkEl(id)));

const sandbox = {
  console, Math, JSON, Number, String, Array, Object, Date,
  isNaN, isFinite, parseInt, parseFloat, setTimeout, clearTimeout,
};
sandbox.window = sandbox;
sandbox.document = {
  getElementById: getEl,
  querySelector: () => mkEl('q'),
  querySelectorAll: () => [],
  addEventListener() {},
};

vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', 'live.js'), 'utf8'), sandbox, { filename: 'live.js' });

const LIVE = sandbox.LIVE;
let pass = 0, fail = 0;
function ok(cond, msg, extra) {
  if (cond) { pass++; console.log('  ✓ ' + msg); }
  else { fail++; console.log('  ✗ ' + msg + (extra === undefined ? '' : '  → ' + String(extra).slice(0, 200))); }
}
function has(html, s) { return String(html).indexOf(s) >= 0; }

const BASE = {
  window: '2025-11-25 ~ 2026-11-20', days: 240,
  sLevel: { winRate: 50.0, trades: 64 }, aLevel: { winRate: 42.1, trades: 133 },
  topLevel: { winRate: 44.7 }, risk: { dailyOneTotalRet: 48.0, maxDrawdown: -6.2, rollingMin: 36.7 },
};

/* ---------- 1. 空日志 ---------- */
console.log('\n[1] 还没有任何样本');
let host = mkEl('liveBody');
LIVE.render(host, { status: null, signals: [], results: [], base: BASE });
let h = host.innerHTML;
ok(h.length > 200, '页面不是空白（' + h.length + ' 字符）');
ok(has(h, '后台采集未启动'), '明确告诉用户采集器没开');
ok(has(h, '安装后台采集.bat') || has(h, '启动实盘采集'), '给出怎么开起来的指引');
ok(has(h, '还没有样本'), '空样本有专门说明');
ok(has(h, '9:25') && has(h, '15:05'), '说明采集时点（9:25 记信号 / 收盘结算）');
ok(has(h, 'signals.jsonl') && has(h, '结果') || has(h, 'results.jsonl'), '说明数据存在哪，换电脑能拷走');
ok(!has(h, 'undefined') && !has(h, 'NaN'), '页面没有 undefined / NaN');

/* ---------- 2. 有样本 ---------- */
console.log('\n[2] 有一批样本（12 个交易日）');
const results = [];
const signals = [];
for (let i = 1; i <= 12; i++) {
  const d = '2026-11-' + String(i).padStart(2, '0');
  signals.push({
    date: d, at: d + ' 09:25:20', heat: 60, level: 'go', title: '可以出手',
    picks: [{ code: '60000' + i, grade: i % 3 === 0 ? 'S' : 'A', rank: 1 }],
  });
  results.push({
    date: d, code: '60000' + i, grade: i % 3 === 0 ? 'S' : 'A', rank: 1,
    buy: 10, open: 10.1, high: 10.9, low: 9.9, close: i % 2 ? 10.6 : 9.8,
    exitType: i % 2 ? 'touch→half' : 'stop',
    ret: i % 2 ? 5.85 : -3.65, retReal: i % 2 ? 5.35 : -4.13,
  });
}
host = mkEl('liveBody2');
const beat = new Date(Date.now() - 40000);
const beatStr = beat.getFullYear() + '-' + String(beat.getMonth() + 1).padStart(2, '0') + '-' +
  String(beat.getDate()).padStart(2, '0') + ' ' + String(beat.getHours()).padStart(2, '0') + ':' +
  String(beat.getMinutes()).padStart(2, '0') + ':' + String(beat.getSeconds()).padStart(2, '0');
LIVE.render(host, {
  status: { pid: 4321, lastHeartbeat: beatStr, lastTask: 'signal 2026-11-24', startedAt: '2026-11-20 08:00:00' },
  signals, results, base: BASE,
});
h = host.innerHTML;
ok(has(h, '后台采集中'), '状态条显示"后台采集中"');
ok(has(h, 'PID 4321'), '显示进程号');
ok(has(h, '累计 12 笔'), '样本笔数正确（12 笔）');
ok(has(h, 'S 级胜率'), '有 S 级胜率卡片');
ok(has(h, 'A 级胜率'), '有 A 级胜率卡片');
ok(has(h, 'S 级平均单笔'), '有扣滑点后的 S 级平均单笔');
ok(has(h, '和回测基准比'), '有基准对照表');
ok(has(h, 'S 级（强中强'), '对照表列出 S 级');
ok(has(h, 'lv-spark'), '画了资金曲线（SVG）');
ok(has(h, '最大回撤') && has(h, '最长连亏'), '资金曲线旁边有回撤/连亏');
ok(has(h, '逐笔明细'), '有逐笔明细表');
ok(has(h, '触板未封·半仓') && has(h, '止损'), '卖出方式翻成人话（止损/触板未封）');
ok(has(h, 'lv-g-S'), 'S 级徽章有独立样式');
ok(!has(h, 'undefined') && !has(h, 'NaN'), '页面没有 undefined / NaN');
ok(!has(h, 'null%'), '没有 null% 这种脏数据');
console.log('  明细行数：' + (h.match(/<tr>/g) || []).length + ' 行（含表头）');

/* ---------- 3. 不同结论颜色 ---------- */
console.log('\n[3] 结论横幅跟随状态变色');
function levelOf(withResults) {
  const hh = mkEl('tmp' + Math.random());
  LIVE.render(hh, { status: null, signals: [], results: withResults, base: BASE });
  const m = hh.innerHTML.match(/lv-verdict (lv-\w+)/);
  return m ? m[1] : null;
}
ok(levelOf([]) === 'lv-thin', '空样本 → 灰色（样本不足）');
// 12 笔全赢且都是 S 级 → 高于基准 → 蓝
const allWinS = results.map((r, i) => Object.assign({}, r, { grade: 'S', ret: 3, retReal: 2.5 }));
ok(levelOf(allWinS) === 'lv-ok', 'S 级全胜 → 蓝色（好于/符合基准）', levelOf(allWinS));
// 12 笔全输 S 级 → 红灯
const allLoseS = results.map((r, i) => Object.assign({}, r, { grade: 'S', ret: -3, retReal: -3.5 }));
ok(levelOf(allLoseS) === 'lv-bad', 'S 级全输 → 红色（警惕失效）', levelOf(allLoseS));

/* ---------- 4. 只有少量样本 ---------- */
console.log('\n[4] 样本太少时不装专家');
const few = results.slice(0, 3);
host = mkEl('liveBody3');
LIVE.render(host, { status: null, signals: [], results: few, base: BASE });
h = host.innerHTML;
ok(has(h, '样本太少') || has(h, '仅'), '3 笔时明确提示样本太少');
ok(!has(h, '战法在当前市场仍然有效'), '不会因为 3 笔就宣称战法有效');

/* ---------- 5. 采集器心跳过期 ---------- */
console.log('\n[5] 采集器停了要看得出来');
host = mkEl('liveBody4');
LIVE.render(host, {
  status: { pid: 999, lastHeartbeat: '2026-11-20 09:30:00' },   // 好几天前
  signals, results, base: BASE,
});
h = host.innerHTML;
ok(has(h, '采集器已停止'), '心跳过期显示"已停止"而不是"在跑"');
ok(has(h, 'lv-dot stale'), '圆点是黄色警示态');
ok(has(h, '最后心跳'), '给出了最后心跳时间，方便排查');

console.log('\n' + (fail ? '✗' : '✓') + ' 合计 ' + pass + ' 通过 / ' + fail + ' 失败\n');
process.exit(fail ? 1 : 0);
