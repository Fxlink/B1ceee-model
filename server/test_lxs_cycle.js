/**
 * test_lxs_cycle.js —— 龙行刺「龙头五阶段」分类器 + 仓位闸门单测
 * 教材原话：过渡窗口不开新仓 / 混沌期中位补涨最高 5 成、低位试错 ≤1 成分 2~3 只 /
 *           确认期优先直接上核心龙头 / 加速期可逐步推高 / 高潮当天清掉非核心后排。
 */
'use strict';

const assert = require('assert');
const path = require('path');
const LXS = require(path.join(__dirname, '..', 'js', 'lxs_cycle.js'));

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); console.log('  ok  ' + name); pass++; }
  catch (e) { console.log('  FAIL ' + name + ' → ' + e.message); fail++; }
}

/* ---------- 构造器 ---------- */
function day(o) {
  return Object.assign({
    date: '20261214', limitUp: 50, multiBoards: 15, maxBoards: 6,
    brokenRate: 20, limitDown: 5, skyGround: 0, bigLoss: 0,
    leader: { code: '000721', name: '西安饮食', lbc: 6, breakCount: 1, sealAmount: 3.7e8 },
    leaderAlive: true
  }, o || {});
}

/* ---------- 1. 五阶段元数据只属于龙行刺 ---------- */
t('五阶段齐全且不含女王/庄主阶段名', () => {
  const keys = Object.keys(LXS.PHASES);
  ['transition', 'chaos', 'confirm', 'accelerate', 'climax', 'unknown'].forEach(k => {
    assert(keys.indexOf(k) >= 0, '缺阶段 ' + k);
  });
  const names = keys.map(k => LXS.PHASES[k].name).join(',');
  ['退潮', '余温', '切割', '冰点', '运化', '启动', '发酵'].forEach(bad => {
    assert(names.indexOf(bad) < 0, '混入了别派阶段名：' + bad);
  });
});

/* ---------- 2. 轮动过渡期 ---------- */
t('上一龙头断板且高度没打出来 → 过渡期 0 成', () => {
  const prev = day({ date: '20261213', maxBoards: 5, multiBoards: 8, leaderAlive: true });
  const today = day({ date: '20261214', leaderAlive: false, maxBoards: 4, multiBoards: 6 });
  const r = LXS.judgeLXSCycle(today, [prev, today]);
  assert.strictEqual(r.phase, 'transition');
  assert.strictEqual(r.positionPct, 0);
  assert.strictEqual(LXS.allowNew('transition'), false);
});

t('老龙头死但新高打出来 → 不算过渡（新核心接管）', () => {
  const prev = day({ date: '20261213', maxBoards: 5, multiBoards: 12 });
  const today = day({ date: '20261214', leaderAlive: false, maxBoards: 6, multiBoards: 15, brokenRate: 20 });
  const r = LXS.judgeLXSCycle(today, [prev, today]);
  assert.notStrictEqual(r.phase, 'transition', '新高打出还进过渡窗口是错的');
});

t('批量天地板 → 过渡期（教材：批量天地板停手）', () => {
  const prev = day({ date: '20261213' });
  const today = day({ date: '20261214', skyGround: 4, leaderAlive: true });
  const r = LXS.judgeLXSCycle(today, [prev, today]);
  assert.strictEqual(r.phase, 'transition');
  assert.strictEqual(r.positionPct, 0);
});

/* ---------- 3. 主线高潮期 ---------- */
t('连板≥15 + 总龙头筑顶 + 补涨龙成群 → 高潮期 3 成', () => {
  const leaders = [];
  for (let i = 0; i < 6; i++) leaders.push({ code: '00' + (3001 + i), lbc: 2 });
  leaders.push({ code: '000721', lbc: 6 });
  const prev = day({ date: '20261213', multiBoards: 12, leader: { code: '000721', lbc: 5, sealFund: 3.7e8 } });
  const today = day({
    date: '20261214', multiBoards: 16, brokenRate: 18, leaders: leaders,
    leader: { code: '000721', lbc: 6, breakCount: 4, sealFund: 5e7 }
  });
  const r = LXS.judgeLXSCycle(today, [prev, today]);
  assert.strictEqual(r.phase, 'climax');
  assert.strictEqual(r.positionPct, 30);
});

/* ---------- 4. 主线确认期 ---------- */
t('核心龙头晋级 + 阵型扩散 + 炸板率低 → 确认期 7 成', () => {
  const prev = day({ date: '20261213', maxBoards: 5, multiBoards: 12, limitUp: 45, brokenRate: 22,
                     leader: { code: '000721', lbc: 5, sealFund: 3.2e8 } });
  const today = day({
    date: '20261214', maxBoards: 6, multiBoards: 15, brokenRate: 20,
    leader: { code: '000721', name: '西安饮食', lbc: 6, breakCount: 1, sealFund: 3.7e8 }
  });
  const r = LXS.judgeLXSCycle(today, [prev, today]);
  assert.strictEqual(r.phase, 'confirm');
  assert.strictEqual(r.positionPct, 70);
});

/* ---------- 5. 轮动混沌期 ---------- */
t('高度压 4 板 → 混沌期低位试错只给 1 成', () => {
  const prev = day({ date: '20261213', maxBoards: 3, multiBoards: 5, limitUp: 28 });
  const today = day({ date: '20261214', maxBoards: 3, multiBoards: 5, brokenRate: 40, limitUp: 30 });
  const r = LXS.judgeLXSCycle(today, [prev, today]);
  assert.strictEqual(r.phase, 'chaos');
  assert.strictEqual(r.positionPct, 10);
  assert(r.position.indexOf('低位试错') >= 0, '文案要写清低位试错');
});

t('领涨还在、高度卡在 5 板 → 混沌期中位补涨，单票 3 成', () => {
  const prev = day({ date: '20261213', maxBoards: 5, multiBoards: 11, brokenRate: 30, leader: { code: '600719', lbc: 5 } });
  const today = day({ date: '20261214', maxBoards: 5, multiBoards: 9, brokenRate: 32, leaderAlive: true,
                      leader: { code: '600719', lbc: 5 } });
  const r = LXS.judgeLXSCycle(today, [prev, today]);
  assert.strictEqual(r.phase, 'chaos');
  assert.strictEqual(r.positionPct, 30);
});

t('领涨换人但高度也没抬（5→5）→ 过渡窗口，不开新仓', () => {
  const prev = day({ date: '20261213', maxBoards: 5, multiBoards: 11, brokenRate: 30, leader: { code: '600719', lbc: 5 } });
  const today = day({ date: '20261214', maxBoards: 5, multiBoards: 9, brokenRate: 32, leaderAlive: false,
                      leader: { code: '000158', lbc: 5 } });
  const r = LXS.judgeLXSCycle(today, [prev, today]);
  assert.strictEqual(r.phase, 'transition');
  assert.strictEqual(r.positionPct, 0);
});

/* ---------- 5.5 修复双信号（《2期第01课》§八） ---------- */
t('3 进 4 晋级 + A 杀老标集体止跌 → 修复成立，混沌档给到半仓', () => {
  const prev = day({ date: '20261213', maxBoards: 3, multiBoards: 9, brokenRate: 30,
                     leader: { code: '600719', lbc: 3 }, aKillStop: 0, aKillPool: 4 });
  const today = day({ date: '20261214', maxBoards: 4, multiBoards: 10, brokenRate: 28,
                      leader: { code: '600719', lbc: 4 }, leaderAlive: true,
                      aKillStop: 3, aKillPool: 1 });
  const r = LXS.judgeLXSCycle(today, [prev, today]);
  assert.strictEqual(r.repair.ok, true, '两个信号都命中才算修复成立');
  assert.strictEqual(r.repair.promote34, true);
  assert.strictEqual(r.repair.aKillStopped, true);
  assert.strictEqual(r.positionPct, 50, '教材：右侧确认修复可到半仓');
  assert(r.position.indexOf('修复') >= 0, '文案要写清是修复档');
});

t('只有 3 进 4 晋级、A 杀老标还在跌 → 修复不成立，不给半仓', () => {
  const prev = day({ date: '20261213', maxBoards: 3, multiBoards: 9, brokenRate: 30,
                     leader: { code: '600719', lbc: 3 } });
  const today = day({ date: '20261214', maxBoards: 4, multiBoards: 10, brokenRate: 28,
                      leader: { code: '600719', lbc: 4 }, leaderAlive: true,
                      aKillStop: 0, aKillPool: 5 });
  const r = LXS.judgeLXSCycle(today, [prev, today]);
  assert.strictEqual(r.repair.ok, false);
  assert.strictEqual(r.repair.promote34, true);
  assert.strictEqual(r.repair.aKillStopped, false);
  assert(r.positionPct !== 50, '两个信号不同时成立，不给修复档');
});

t('A 杀止跌数据未取到 → 修复记「待定」，不冒充成立', () => {
  const prev = day({ date: '20261213', maxBoards: 3, multiBoards: 9, brokenRate: 30,
                     leader: { code: '600719', lbc: 3 } });
  const today = day({ date: '20261214', maxBoards: 4, multiBoards: 10, brokenRate: 28,
                      leader: { code: '600719', lbc: 4 }, leaderAlive: true,
                      aKillStop: null, aKillPool: null });
  const r = LXS.judgeLXSCycle(today, [prev, today]);
  assert.strictEqual(r.repair.ok, false);
  assert.strictEqual(r.repair.aKillKnown, false);
  assert(r.repair.text.indexOf('未取到') >= 0, '文案要说明数据缺失');
});

/* ---------- 6. 兜底 ---------- */
t('字段全缺 → unknown 0 成，不乱判', () => {
  const r = LXS.judgeLXSCycle({ date: '20261214' }, []);
  assert.strictEqual(r.phase, 'unknown');
  assert.strictEqual(r.positionPct, 0);
  assert.strictEqual(LXS.allowNew('unknown'), false);
});

/* ---------- 7. 闸门表 ---------- */
t('仓位表：过渡/不明 0，混沌 30，确认 70，加速 80，高潮 30', () => {
  assert.strictEqual(LXS.positionCap('transition'), 0);
  assert.strictEqual(LXS.positionCap('unknown'), 0);
  assert.strictEqual(LXS.positionCap('chaos'), 30);
  assert.strictEqual(LXS.positionCap('confirm'), 70);
  assert.strictEqual(LXS.positionCap('accelerate'), 80);
  assert.strictEqual(LXS.positionCap('climax'), 30);
  assert.strictEqual(LXS.positionCap('nonsense'), 0);
});

/* ---------- 8. 数据脏值不参与环比 ---------- */
t('昨日 gapfill 脏值（涨停 413）→ 环比不参与，只按绝对水平判', () => {
  const prev = day({ date: '20261127', limitUp: 413, multiBoards: 24, maxBoards: 6, brokenRate: 20 });
  const today = day({ date: '20261214', maxBoards: 6, multiBoards: 15, brokenRate: 20, limitUp: 50 });
  const r = LXS.judgeLXSCycle(today, [prev, today]);
  assert(['confirm', 'accelerate', 'climax'].indexOf(r.phase) >= 0, '脏值不该让判定崩成 chaos/unknown，实得 ' + r.phase);
});

/* ---------- 9. 批量地天板＝由坏转好（修复信号，不落确认/加速） ---------- */
t('批量地天板 ≥3 → 混沌修复档，不给确认/加速仓位', () => {
  const prev = day({ date: '20261213', maxBoards: 3, multiBoards: 6, limitUp: 30, brokenRate: 40 });
  const today = day({ date: '20261214', maxBoards: 3, multiBoards: 8, limitUp: 37, brokenRate: 35,
                      earthSky: 4, skyGround: 0, leaderAlive: false });
  const r = LXS.judgeLXSCycle(today, [prev, today]);
  assert.strictEqual(r.phase, 'chaos');
  assert.strictEqual(r.positionPct, 10, '高度 ≤4 板只给低位试错 1 成');
  assert(/地天板/.test(r.reasons.join('')));
});

t('批量天地板 ≥3 → 过渡停手（优先级高于地天板修复）', () => {
  const prev = day({ date: '20261213', maxBoards: 5 });
  const today = day({ date: '20261214', maxBoards: 3, earthSky: 2, skyGround: 4, bigLoss: 6 });
  const r = LXS.judgeLXSCycle(today, [prev, today]);
  assert.strictEqual(r.phase, 'transition');
  assert.strictEqual(r.positionPct, 0);
});

t('地天板不足 3 只不触发修复信号', () => {
  const prev = day({ date: '20261213', maxBoards: 4, multiBoards: 8 });
  const today = day({ date: '20261214', maxBoards: 4, multiBoards: 7, brokenRate: 32, earthSky: 2 });
  const r = LXS.judgeLXSCycle(today, [prev, today]);
  assert(!/地天板/.test(r.reasons.join('')), '少于 3 只不应出修复理由');
});

/* ---------- 10. v2.3.62 新补数据接入：R43 指强股弱 + 量能拐点 checklist ---------- */
t('R43 指强股弱背离：指数涨但下跌家数占多数 → 出 warning', () => {
  const prev = day({ date: '20261213', maxBoards: 3, multiBoards: 5, limitUp: 28 });
  const today = day({ date: '20261214', maxBoards: 3, multiBoards: 5, brokenRate: 40, limitUp: 30,
                      indexPct: 0.6, advCount: 1200, decCount: 3300 });
  const r = LXS.judgeLXSCycle(today, [prev, today]);
  assert(r.warnings.some(x => x.indexOf('指强股弱') >= 0), '应给出指强股弱背离 warning');
});
t('涨跌家数字段缺 → 不判 R43，不臆断', () => {
  const prev = day({ date: '20261213', maxBoards: 3, multiBoards: 5, limitUp: 28 });
  const today = day({ date: '20261214', maxBoards: 3, multiBoards: 5, brokenRate: 40, limitUp: 30 });
  const r = LXS.judgeLXSCycle(today, [prev, today]);
  assert(!r.warnings.some(x => x.indexOf('指强股弱') >= 0));
});
t('量能拐点 checklist：成交额 ≥1 万亿 + 最高板 5→6 → ok；不到 1 万亿 → 不 ok', () => {
  const prev = day({ date: '20261213', maxBoards: 5, multiBoards: 12, limitUp: 45, brokenRate: 22,
                     leader: { code: '000721', lbc: 5, sealFund: 3.2e8 } });
  const today = day({ date: '20261214', maxBoards: 6, multiBoards: 15, brokenRate: 20,
                      marketAmount: 1.35e12,
                      leader: { code: '000721', name: '西安饮食', lbc: 6, breakCount: 1, sealFund: 3.7e8 } });
  let r = LXS.judgeLXSCycle(today, [prev, today]);
  let item = r.checklist.find(x => x.text.indexOf('量能拐点') >= 0);
  assert(item && item.ok === true, '量能拐点应 ok');
  today.marketAmount = 9.0e11;
  r = LXS.judgeLXSCycle(today, [prev, today]);
  item = r.checklist.find(x => x.text.indexOf('量能拐点') >= 0);
  assert(item && item.ok === false, '成交额不到 1 万亿不应 ok');
});

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);