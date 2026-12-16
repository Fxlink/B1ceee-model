/**
 * test_lxs_pick.js —— 龙行刺主模块（js/lxs.js）pick 层回归
 * 重点：v2.3.72 按教材 option① 龙头优先——确认/加速期核心龙头底座合格且买得到，
 *       即作为主买；1 进 2 小弟降为备选（龙头一字买不到时才退它们）。
 *       高潮期维持「首阴反包」只提示，不新开龙头仓。
 */
'use strict';
const assert = require('assert');
const path = require('path');
const LXS = require(path.join(__dirname, '..', 'js', 'lxs.js'));

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); console.log('  ok  ' + name); pass++; }
  catch (e) { console.log('  FAIL ' + name + ' → ' + e.message); fail++; }
}

function p(o) {
  return Object.assign({
    code: '600111', name: '首板甲', lbc: 1, gap: 4, limitUp: 11, buyable: true,
    amountYi: 8, floatMvYi: 50, score: 80
  }, o || {});
}
const leader = p({ code: '000721', name: '西安饮食', lbc: 6, gap: 2, amountYi: 12, floatMvYi: 60 });
const first = p({});
const pool = [leader, first];

t('确认期核心龙头合格 → 龙头作主买（leaderMain）', () => {
  const r = LXS.pick(pool, { lxsCycle: { phase: 'confirm' } });
  assert(r.main, '应选出主买');
  assert.strictEqual(String(r.main.code), '000721');
  assert.strictEqual(r.main.leaderMain, true);
  assert(r.conclusion.text.includes('核心龙头'), '结论应表述龙头主买');
});

t('加速期同样龙头优先作主买', () => {
  const r = LXS.pick(pool, { lxsCycle: { phase: 'accelerate' } });
  assert.strictEqual(String(r.main.code), '000721');
  assert.strictEqual(r.main.leaderMain, true);
  assert(r.leaderHint && r.leaderHint.phase === 'accelerate');
});

t('龙头一字买不到 → 回退主轨 1 进 2，龙头标 buyable=false', () => {
  const yz = p({ code: '000721', name: '西安饮食', lbc: 6, gap: 10, amountYi: 12, floatMvYi: 60, buyable: false });
  const r = LXS.pick([yz, first], { lxsCycle: { phase: 'confirm' } });
  assert(r.leaderHint && r.leaderHint.buyable === false, '应标 buyable=false');
  assert.strictEqual(String(r.main.code), '600111', '龙头买不到应回退首板');
  assert(!r.main.leaderMain, '回退主轨不该标龙头主买');
});

t('龙头底座卡住 → 回退 1 进 2，提示卡给出卡点', () => {
  const bad = p({ code: '000721', name: '西安饮食', lbc: 6, gap: 2, amountYi: 3, floatMvYi: 20 });
  const r = LXS.pick([bad, first], { lxsCycle: { phase: 'confirm' } });
  assert(r.leaderHint && r.leaderHint.safe === false, '应判 safe=false');
  assert(r.leaderHint.veto.length >= 1, '应列出卡住的理由');
  assert.strictEqual(String(r.main.code), '600111', '底座卡住应回退首板');
});

t('高潮期龙头只做首阴反包提示，不进主买', () => {
  const r = LXS.pick(pool, { lxsCycle: { phase: 'climax' } });
  assert(r.leaderHint, '缺 leaderHint');
  assert(/首阴反包/.test(r.leaderHint.text), '高潮期应讲首阴反包两个条件');
  assert(/清掉非龙头后排/.test(r.leaderHint.text));
  assert(!(r.main && r.main.leaderMain), '高潮期龙头不该作主买');
});

t('混沌期/过渡期/阶段不明不出龙头建议', () => {
  ['chaos', 'transition', 'unknown', null].forEach(ph => {
    const r = LXS.pick(pool, ph ? { lxsCycle: { phase: ph } } : {});
    assert.strictEqual(r.leaderHint, null, ph + ' 不该出龙头建议');
  });
});

t('龙头定位优先采用周期判定的领涨代码', () => {
  const other = p({ code: '600999', name: '高标乙', lbc: 7, gap: 3, amountYi: 12, floatMvYi: 60 });
  const ref = { code: '000721', name: '西安饮食', lbc: 6 };
  const r = LXS.pick([other, leader, first], { lxsCycle: { phase: 'confirm' }, leader: ref });
  assert.strictEqual(String(r.main.code), '000721', '应选周期领涨而非池内最高板');
});

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
