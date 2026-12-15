/**
 * test_lxs_pick.js —— 龙行刺主模块（js/lxs.js）pick 层回归
 * 重点：v2.3.45 新增的「教材建议位」——确认/加速期提示上核心龙头、高潮期提示只做首阴反包，
 *       但不改主轨（主轨仍只打昨日首板 1 进 2）。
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

t('主轨仍只打昨日首板 1 进 2（6 板龙头不进主轨）', () => {
  const r = LXS.pick(pool, { lxsCycle: { phase: 'confirm' } });
  assert(r.main, '应选出首板');
  assert.strictEqual(String(r.main.code), '600111');
});

t('确认期出「教材建议：上核心龙头」提示', () => {
  const r = LXS.pick(pool, { lxsCycle: { phase: 'confirm' } });
  assert(r.leaderHint, '缺 leaderHint');
  assert.strictEqual(String(r.leaderHint.code), '000721');
  assert.strictEqual(r.leaderHint.lbc, 6);
  assert(/核心龙头/.test(r.leaderHint.text), '文案应引教材原话');
});

t('加速期同样提示核心龙头', () => {
  const r = LXS.pick(pool, { lxsCycle: { phase: 'accelerate' } });
  assert(r.leaderHint && r.leaderHint.phase === 'accelerate');
});

t('高潮期提示改成「先清后排、只做首阴反包」', () => {
  const r = LXS.pick(pool, { lxsCycle: { phase: 'climax' } });
  assert(r.leaderHint, '缺 leaderHint');
  assert(/首阴反包/.test(r.leaderHint.text), '高潮期应讲首阴反包两个条件');
  assert(/清掉非龙头后排/.test(r.leaderHint.text));
});

t('混沌期/过渡期不出龙头建议（教材这两段不做核心龙头）', () => {
  ['chaos', 'transition', 'unknown', null].forEach(ph => {
    const r = LXS.pick(pool, ph ? { lxsCycle: { phase: ph } } : {});
    assert.strictEqual(r.leaderHint, null, ph + ' 不该出龙头建议');
  });
});

t('龙头一字买不到要标出来（教材：买不到才退到首板/二板）', () => {
  const yz = p({ code: '000721', name: '西安饮食', lbc: 6, gap: 10, amountYi: 12, floatMvYi: 60, buyable: false });
  const r = LXS.pick([yz, first], { lxsCycle: { phase: 'confirm' } });
  assert(r.leaderHint && r.leaderHint.buyable === false, '应标 buyable=false');
});

t('龙头底座卡住时给出卡了几条', () => {
  const bad = p({ code: '000721', name: '西安饮食', lbc: 6, gap: 2, amountYi: 3, floatMvYi: 20 });
  const r = LXS.pick([bad, first], { lxsCycle: { phase: 'confirm' } });
  assert(r.leaderHint && r.leaderHint.safe === false, '应判 safe=false');
  assert(r.leaderHint.veto.length >= 1, '应列出卡住的理由');
});

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);