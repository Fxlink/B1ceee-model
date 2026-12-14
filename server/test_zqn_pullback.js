/**
 * v2.3.28 用例：周期女王「回踩低吸」教材口径
 * 教材（周期女王战法提炼汇总）：「跌的时候买；风雨杀下来、退潮的时候，核心龙头的风雨杀下来，
 * 谁能扛得住洗礼」→ 只做冲高回落之后的低吸，不追高、不接平开阴跌。
 */
const assert = require('assert');
const { pullbackOk } = require('./auto_track_once.js');

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + ' — ' + e.message); }
}

const PLAN = { planLow: 9.87, planHigh: 9.97 };

console.log('周期女王 回踩低吸  v2.3.28');

t('标准回踩：冲高到 10.30 → 回落到 9.90（区间内）→ 成立', () => {
  const r = pullbackOk(PLAN, 9.90, 10.30);
  assert.strictEqual(r.ok, true);
  assert.ok(/回踩成立/.test(r.why));
});
t('一路阴跌、从没冲高过 → 不成立（教材不接阴跌）', () => {
  const r = pullbackOk(PLAN, 9.90, 9.90);
  assert.strictEqual(r.ok, false);
  assert.ok(/还没冲高/.test(r.why));
});
t('现价就是当日最高（还在往上走）→ 不成立（不追高）', () => {
  const r = pullbackOk(PLAN, 10.10, 10.10);
  assert.strictEqual(r.ok, false);
  assert.ok(/还没开始回落/.test(r.why));
});
t('回落了但跌穿区间下沿 → 不成立（跌破买点＝走弱）', () => {
  const r = pullbackOk(PLAN, 9.50, 10.30);
  assert.strictEqual(r.ok, false);
  assert.ok(/还没进买点区间/.test(r.why));
});
t('回落但只到区间上沿之上 → 不成立（还没到价）', () => {
  const r = pullbackOk(PLAN, 10.05, 10.30);
  assert.strictEqual(r.ok, false);
  assert.ok(/还没进买点区间/.test(r.why));
});
t('刚好落在区间上沿 9.97 → 成立', () => {
  const r = pullbackOk(PLAN, 9.97, 10.30);
  assert.strictEqual(r.ok, true);
});
t('刚好落在区间下沿 9.87 → 成立', () => {
  const r = pullbackOk(PLAN, 9.87, 10.30);
  assert.strictEqual(r.ok, true);
});
t('缺当日最高价 → 保守不成立（不拿不到数据当理由乱买）', () => {
  const r = pullbackOk(PLAN, 9.90, null);
  assert.strictEqual(r.ok, false);
  assert.ok(/无法确认/.test(r.why));
});
t('缺现价 → 不成立', () => {
  assert.strictEqual(pullbackOk(PLAN, null, 10.30).ok, false);
});
t('缺区间上沿 → 不成立', () => {
  assert.strictEqual(pullbackOk({}, 9.90, 10.30).ok, false);
});

console.log('\n通过 ' + pass + ' / ' + (pass + fail));
process.exit(fail ? 1 : 0);