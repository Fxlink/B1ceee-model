/**
 * 数据健康芯片 · 渲染验证
 * 从 app.js 抽取 EOD_STEP_LABELS + renderHealthChip，在 DOM stub 下跑：
 *   · 无 dataHealth → 隐藏
 *   · 采集正常 / EOD 全过 / EOD 有失败 / 采集器异常 四种状态的文案与点色
 *   · 悬停明细 title 列出每步 ✓/✕
 *
 * 运行：node server/test_health_chip.js
 */
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const src = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');

const start = src.indexOf('const EOD_STEP_LABELS');
const end = src.indexOf('function saveWatchlist()');
if (start < 0 || end < 0 || end <= start) throw new Error('锚点未找到，app.js 结构已变');
const block = src.slice(start, end);

const els = {};
function mkEl(id) {
  return { id, style: {}, className: '', textContent: '', title: '' };
}
function getEl(id) { return els[id] || (els[id] = mkEl(id)); }

const REALTIME = { status: { dataHealth: null } };

const sandbox = {
  console, Math, JSON, Number, String, Array, Object, Date,
};
sandbox.document = { getElementById: getEl };
sandbox.REALTIME = REALTIME;
vm.createContext(sandbox);
vm.runInContext(block, sandbox, { filename: 'app.health.js' });

const renderHealthChip = sandbox.renderHealthChip;
let pass = 0, fail = 0;
function ok(cond, msg, extra) {
  if (cond) { pass++; console.log('  ✓ ' + msg); }
  else { fail++; console.log('  ✗ ' + msg + (extra === undefined ? '' : '  → ' + String(extra).slice(0, 200))); }
}

function setHealth(dh) { REALTIME.status.dataHealth = dh; renderHealthChip(); }

/* 1. 无健康数据 → 隐藏 */
console.log('\n[1] 无 dataHealth');
setHealth(null);
ok(getEl('healthChip').style.display === 'none', '芯片隐藏');

/* 2. 采集正常，EOD 今日未跑 */
console.log('\n[2] 采集正常 · EOD 未运行');
setHealth({ collector: { pid: 1069760, running: true, status: 'ok', lastHeartbeat: '2026-12-18 18:30:00' }, eod: {}, watchdog: { checks: 17, spawns: 0 } });
ok(getEl('hcText').textContent === '采集正常', '文案=采集正常', getEl('hcText').textContent);
ok(getEl('hcDot').className === 'hc-dot ok', '点色=绿');
ok(getEl('healthChip').title.indexOf('今日批量任务尚未运行') >= 0, 'title 提示 EOD 未跑');
ok(getEl('healthChip').title.indexOf('1069760') >= 0, 'title 带 PID');

/* 3. EOD 四步全过 */
console.log('\n[3] EOD 四步全过');
setHealth({
  collector: { pid: 1069760, running: true, status: 'ok' },
  eod: {
    klineRaw: { date: '20261218', ok: true, msg: '5149 成功' },
    tenDayRank: { date: '20261218', ok: true, msg: '' },
    minute5: { date: '20261218', ok: true, msg: '' },
    poolSnapshot: { date: '20261218', ok: true, msg: '' },
  },
});
ok(getEl('hcText').textContent === '数据正常', '文案=数据正常', getEl('hcText').textContent);
const t3 = getEl('healthChip').title;
['日K', '十日榜', '5分钟K', '池快照'].forEach(l => ok(t3.indexOf(l) >= 0, 'title 列出 ' + l));
ok(t3.indexOf('✓') >= 0, 'title 有 ✓ 标记');

/* 4. EOD 有一步失败 */
console.log('\n[4] EOD 一步失败');
setHealth({
  collector: { pid: 1069760, running: true, status: 'ok' },
  eod: {
    klineRaw: { date: '20261218', ok: false, msg: '超时' },
    tenDayRank: { date: '20261218', ok: true, msg: '' },
  },
});
ok(getEl('hcText').textContent === 'EOD 异常', '文案=EOD 异常', getEl('hcText').textContent);
ok(getEl('hcDot').className === 'hc-dot bad', '点色=红');
ok(getEl('healthChip').title.indexOf('✕') >= 0 && getEl('healthChip').title.indexOf('超时') >= 0, 'title 标失败原因');

/* 5. 采集器离线 */
console.log('\n[5] 采集器异常');
setHealth({ collector: { pid: 999, running: false, status: 'dead' }, eod: {} });
ok(getEl('hcText').textContent === '采集器异常', '文案=采集器异常', getEl('hcText').textContent);
ok(getEl('hcDot').className === 'hc-dot bad', '点色=红');

/* 6. 采集器对象缺失 → 不崩，判异常 */
console.log('\n[6] 采集器字段缺失');
setHealth({});
ok(getEl('hcText').textContent === '采集器异常', '缺 collector 也判异常', getEl('hcText').textContent);

console.log('\n' + (fail ? '✗' : '✓') + ' 合计 ' + pass + ' 通过 / ' + fail + ' 失败\n');
process.exit(fail ? 1 : 0);
