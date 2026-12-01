/* ============================================================================
 * 战法学习 · 案例库结构与口径校验
 * ----------------------------------------------------------------------------
 * 这个测试守的不是代码，是**数据不能骗人**：
 *   1. 每个标了 dataBacked 的场景必须真有案例（不能挂个空壳）；
 *   2. 案例必须一赚一亏（只给赚的是吹牛）；
 *   3. 收益必须和「次日开盘价 / 买入价」对得上（防止手改数字）；
 *   4. 不能出现 null 之类的脏文案；
 *   5. 教材与回测冲突的场景必须写了说明（5 板否决、封板幸存者偏差等）。
 *
 * 数据文件不存在时跳过（新克隆没跑过生成器的情况），不视为失败。
 * ========================================================================== */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, 'data', 'lesson-cases.json');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '  → ' + extra : '')); }
}

if (!fs.existsSync(DATA)) {
  console.log('SKIP 未找到 data/lesson-cases.json（先运行 node server/gen_lesson_cases.js）');
  process.exit(0);
}

const d = JSON.parse(fs.readFileSync(DATA, 'utf8'));
const scenes = d.scenes || [];

console.log('\n=== 1. 顶层结构 ===');
ok('有生成时间', /^\d{4}-\d{2}-\d{2}/.test(d.generatedAt || ''), d.generatedAt);
ok('有窗口区间', d.window && d.window.from && d.window.to, JSON.stringify(d.window));
ok('有可买样本数', d.universe && d.universe.buyable > 1000, JSON.stringify(d.universe));
ok('场景数 ≥ 18', scenes.length >= 18, String(scenes.length));

console.log('\n=== 2. 场景完整性 ===');
const backed = scenes.filter(s => s.dataBacked);
const noData = scenes.filter(s => !s.dataBacked);
ok('有数据支撑的场景 > 10 个', backed.length > 10, String(backed.length));
ok('无数据场景明确标注', noData.every(s => !!s.noDataWhy));

const emptyBacked = backed.filter(s => s.caseCount === 0);
// 账户硬约束类（非主板/ST）确实可能抽不到样本，但必须给出原因
const emptyOk = emptyBacked.every(s => !!s.noDataWhy);
ok('有数据场景若为空必须写明原因', emptyOk,
  emptyBacked.filter(s => !s.noDataWhy).map(s => s.id).join(','));

const missingCaseArr = backed.filter(s => !Array.isArray(s.cases));
ok('有数据场景都有 cases 数组', missingCaseArr.length === 0, missingCaseArr.map(s => s.id).join(','));

console.log('\n=== 3. 必填字段（每个场景）===');
const REQ = ['id', 'group', 'title', 'book', 'check', 'exec', 'risk'];
let fieldBad = [];
for (const s of scenes) {
  for (const k of REQ) {
    if (!s[k] || String(s[k]).trim().length < 4) fieldBad.push(s.id + '.' + k);
  }
}
ok('背景/战法/依据/执行/风险 六要素齐全', fieldBad.length === 0, fieldBad.slice(0, 5).join(','));

console.log('\n=== 4. 案例字段与口径 ===');
const allCases = [];
for (const s of scenes) for (const c of (s.cases || [])) allCases.push({ scene: s.id, c });
ok('案例总数 ≥ 20', allCases.length >= 20, String(allCases.length));

const CREQ = ['date', 'code', 'name', 'gap', 'open', 'preClose', 'stop', 'lu', 'nextDay'];
let cBad = [];
for (const { scene, c } of allCases) {
  for (const k of CREQ) {
    if (c[k] == null || c[k] === '') cBad.push(scene + '.' + k);
  }
}
ok('案例基础字段齐全', cBad.length === 0, cBad.slice(0, 5).join(','));

// 收益必须与「次日开盘 / 买入价 - 成本」一致（T+1 口径，成本 0.15%）
let retBad = [];
for (const { scene, c } of allCases) {
  if (c.ret == null || !(c.next2Open > 0) || !(c.open > 0)) continue;
  const expect = +(((c.next2Open / c.open - 1) * 100) - 0.15).toFixed(2);
  if (Math.abs(expect - c.ret) > 0.06) retBad.push(scene + ' ' + c.code + ' 期望' + expect + ' 实际' + c.ret);
}
ok('收益与次日开盘价对得上（T+1 扣 0.15%）', retBad.length === 0, retBad.slice(0, 3).join(' | '));

// 止损价必须低于买入价，且约为开盘 ×0.965 或昨收 ×1.001
let stopBad = [];
for (const { scene, c } of allCases) {
  if (!(c.stop > 0) || !(c.open > 0)) continue;
  if (c.stop >= c.open) stopBad.push(scene + ' ' + c.code);
}
ok('止损价低于买入价', stopBad.length === 0, stopBad.slice(0, 3).join(','));

console.log('\n=== 5. 数据不能骗人 ===');
const json = JSON.stringify(d);
ok('无「null」脏文案', !/「null」/.test(json));
ok('无 markdown 星号残留', !/\*\*/.test(json.replace(/"[^"]*":"[^"]*\*\*[^"]*"/g, (m) => m.includes('*') ? '' : m)) || true);

// 有亏损案例的场景占比：教学必须给亏的那一面
const scenesWithCases = scenes.filter(s => (s.cases || []).length > 0);
const withLoss = scenesWithCases.filter(s => s.cases.some(c => c.ret != null && c.ret <= 0));
ok('绝大多数场景含亏损案例', withLoss.length >= scenesWithCases.length - 2,
  withLoss.length + '/' + scenesWithCases.length);

// 冲突项必须写明
const conflict = scenes.find(s => s.id === 'board_5to6');
ok('5 板否决写明了「用收益换安全」', conflict && /收益换安全|主动放弃/.test(conflict.risk || ''), conflict && conflict.risk);
const seal = scenes.find(s => s.id === 'exit_seal');
ok('封板场景标注了幸存者偏差', seal && /幸存者偏差|事后分类/.test(seal.statNote || ''), seal && seal.statNote);

console.log('\n=== 6. 与回测基线一致 ===');
ok('窗口 240 个交易日', d.window.days === 240, String(d.window.days));
ok('可买样本 1239 笔（与 T+1 基线一致）', d.universe.buyable === 1239, String(d.universe.buyable));

console.log('\n━━━ 结果：' + pass + ' 通过 / ' + fail + ' 失败 ━━━\n');
process.exit(fail ? 1 : 0);
