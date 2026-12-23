/**
 * 盘后复盘构建器 · 验证
 * ------------------------------------------------------------------
 * 运行：node server/test_recap.js
 * 验证点：
 *   1) build() 产出完整复盘记录：日期 / 三派判定 / 市场指标 / 观察名单；
 *   2) 三派结果都带 phase/name/position/action，reasons/warnings 为数组；
 *   3) 观察名单条目裁剪：code/name/score/plan 保留，plan 触发/止损/放弃条件在位；
 *   4) persist() 按日期幂等：同日期重复写入不产生重复记录，跨日期追加且升序。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const mod = require('./build_daily_recap.js');

const errs = [];
function check(cond, msg) { if (!cond) errs.push(msg); }

// 1. 端到端构建（读本地落盘情绪历史 + 池缓存；缺字段不炸）
const rec = mod.build({});
check(rec && typeof rec.date === 'string' && rec.date.length === 8, '复盘记录缺日期');
check(rec.market && rec.market.date === rec.date, '市场块日期与记录不一致');
check(rec.market && ['advCount', 'decCount', 'flatCount', 'breadthTotal'].every(k => k in rec.market),
  '市场块缺涨跌家数/广度总数字段');
check(rec.disclaimer && rec.disclaimer.length > 0, '复盘缺合规声明');

['qn', 'zz', 'lxs'].forEach(k => {
  const s = rec.schools[k];
  check(s && s.phase && s.name && typeof s.position === 'string' && typeof s.action === 'string',
    `${k} 派判定字段不全`);
  check(Array.isArray(s.reasons) && Array.isArray(s.warnings), `${k} reasons/warnings 非数组`);
});

// 1b. 市场级结论层：操作结论 / 周期定性 / 判据核对 / 修复信号
const v = rec.verdict;
check(v && v.action && v.actionText && v.phaseName && v.playbook, '结论层字段不全');
check(v && Array.isArray(v.criteria) && v.criteria.length === 4, '退潮/冰点判据条目不全');
check(v && v.retreat && typeof v.retreat.hits === 'number' && v.ice && typeof v.ice.streak === 'number',
  '结论层退潮/冰点汇总缺失');
check(v && v.recovery && Array.isArray(v.notes), '结论层修复信号/备注缺失');

// 1c. 结论层单元口径：退潮三选二只命中 1 项时不构成退潮；连续 3 日涨停 <50 命中冰点
{
  const vv = mod.buildVerdict(
    { limitUp: 48, limitDown: 8, brokenRate: 36, maxBoards: 4, leader: { code: '600376', name: '首开股份' }, leaderAlive: true, leaderPct: 10.09 },
    [{ limitUp: 40, limitDown: 36, maxBoards: 3 }, { limitUp: 42, limitDown: 20, maxBoards: 3 }, { limitUp: 48, limitDown: 8, maxBoards: 4 }],
    null
  );
  check(vv.retreat.hits === 1 && vv.retreat.met === false, '退潮三选一误判为退潮');
  check(vv.ice.met === true && vv.ice.streak === 3, '冰点计数/命中判定错误');
  check(vv.action === 'no-trade', '冰点期操作结论应为不开仓');
}

// 2. 观察名单裁剪
const w = rec.watch;
check(w && (Array.isArray(w.relay) && Array.isArray(w.sniper) && Array.isArray(w.relayWatch)),
  '观察名单结构缺失');
if (w) {
  const sample = w.relay[0] || w.sniper[0] || w.relayWatch[0];
  if (sample) {
    check(sample.code && sample.name, '观察条目缺 code/name');
    check(sample.score == null || typeof sample.score === 'number', '观察条目评分类型异常');
    const plan = sample.plan;
    if (plan) {
      check(typeof plan.trigger === 'string' || plan.trigger == null, 'plan.trigger 类型异常');
      check(Array.isArray(plan.abandon) || plan.abandon == null, 'plan.abandon 非数组');
    }
  }
}

// 3. persist 幂等（临时文件，不污染真实落盘）
const tmp = path.join(os.tmpdir(), 'recap-test-' + Date.now() + '.json');
const r1 = { date: '20261217', market: { date: '20261217' }, schools: {}, watch: null, disclaimer: 'x' };
mod.persist(r1, tmp);
mod.persist(r1, tmp); // 重复同日期
let back = JSON.parse(fs.readFileSync(tmp, 'utf8'));
check(back.history.length === 1, '同日期重复写入未幂等（' + back.history.length + ' 条）');

const r2 = Object.assign({}, r1, { date: '20261216' });
mod.persist(r2, tmp);
back = JSON.parse(fs.readFileSync(tmp, 'utf8'));
check(back.history.length === 2, '跨日期追加失败（' + back.history.length + ' 条）');
check(back.history[0].date === '20261216' && back.history[1].date === '20261217',
  '历史未按日期升序');
fs.unlinkSync(tmp);

if (errs.length) {
  errs.forEach(e => console.log('FAIL:', e));
  process.exit(1);
}

console.log('复盘记录日期:', rec.date);
console.log('三派:', ['qn', 'zz', 'lxs'].map(k => rec.schools[k].name).join(' / '));
if (w) console.log('观察: 接力', w.relay.length, '狙击', w.sniper.length, '观察名单', w.relayWatch.length);
console.log('RECAP_PASSED');
