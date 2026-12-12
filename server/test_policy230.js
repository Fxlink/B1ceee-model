/**
 * policy230.js 验证（v2.3.0 教材边界层）
 * 运行：node server/test_policy230.js
 *
 * 重点验证：
 *   ① 回封买点：首封不买，只有「封→开→再封」才成交（用户 2026-12-12 定的保守口径）
 *   ② 竞价换手三档、高开分档、弱转强三档（含低周期禁用）
 *   ③ 日历闸门（月末三天）、盛极点、补涨加速期、四份法
 *   ④ 缺数据不冒充 ok、不误杀
 */
const path = require('path');
const P = require(path.join(__dirname, '..', 'js', 'policy230.js'));

let pass = 0, fail = 0;
function ok(cond, msg, extra) {
  if (cond) { pass++; console.log('  ✓ ' + msg); }
  else { fail++; console.log('  ✗ ' + msg + (extra === undefined ? '' : '  → 实际 ' + JSON.stringify(extra))); }
}
function bar(t, o, h, l, c) { return { t: t, o: o, h: h, l: l, c: c, v: 1000 }; }

console.log('\n[1] 回封买点（龙行刺买三，保守口径）');
{
  const li = 11;   // 涨停价
  // 一路封死不开板 → 买不到
  const sealed = [bar('0930', 10.2, 10.5, 10.1, 10.5), bar('0935', 10.5, 11, 10.5, 11), bar('1000', 11, 11, 11, 11)];
  ok(P.refillHit(sealed, li, '1030') === null, '首封后一直封死 → 不回封，不给成交');

  // 封 → 开 → 再封
  const refill = [
    bar('0935', 10.5, 11, 10.5, 11),
    bar('0940', 11, 11, 10.7, 10.8),
    bar('0945', 10.8, 10.9, 10.6, 10.7),
    bar('0950', 10.7, 11, 10.7, 11)
  ];
  const hit = P.refillHit(refill, li, '1030');
  ok(!!hit, '封→开→再封 → 有成交');
  ok(hit && hit.px === 11, '成交价＝涨停价', hit);
  ok(hit && hit.t === '0950', '成交时刻＝回封那一分钟', hit);
  ok(hit && hit.firstSeal === '0935', '记录首封时刻，便于复盘', hit);

  // 开了但没再封 → 不给成交
  const noRefill = [bar('0935', 10.5, 11, 10.5, 11), bar('0940', 11, 11, 10.6, 10.7), bar('0945', 10.7, 10.9, 10.5, 10.6)];
  ok(P.refillHit(noRefill, li, '1030') === null, '开板后没回封 → 不给成交（不假装买到）');

  // 10:30 之后的回封不算（教材 10:30 后不开新仓）
  const late = [bar('0935', 10.5, 11, 10.5, 11), bar('1100', 11, 11, 10.6, 10.7), bar('1105', 10.7, 11, 10.7, 11)];
  ok(P.refillHit(late, li, '1030') === null, '10:30 后才回封 → 不算（时间闸门）');

  ok(P.refillHit([], li, '1030') === null, '没有分钟数据 → 不成交、不猜');
  ok(P.refillHit(refill, null, '1030') === null, '缺涨停价 → 不判');
}

console.log('\n[2] 竞价换手三档');
{
  ok(P.turnTier(0.5).key === 'low', '<1% → 参与不足');
  ok(P.turnTier(1.5).key === 'ok' && P.turnTier(1.5).ok === true, '1%~2% → 唯一合格区间');
  const t = P.turnTier(3.2);
  ok(t.key === 'trap' && t.hard === true, '>2% → 爆量陷阱，禁止竞价买');
  ok(P.turnTier(null).key === 'unknown', '缺数据 → unknown，不冒充通过');
  ok(P.turnTier(1.5, false).key === 'unknown', '非竞价时段快照 → 视为 unknown（不误杀）');
}

console.log('\n[3] 高开预期分档（按昨日首封时刻）');
{
  const a = P.gapExpect('09:35:00', 5, {});
  ok(a.verdict === 'meet', '10:00 前涨停，高开 5% → 符合（4%~6%）', a);
  ok(P.gapExpect('09:35:00', 7, {}).verdict === 'over', '10:00 前涨停，高开 7% → 超预期');
  ok(P.gapExpect('09:35:00', 3, {}).verdict === 'under', '10:00 前涨停，高开 3% → 不及预期');
  ok(P.gapExpect('13:30:00', 1, {}).verdict === 'meet', '13:00 后涨停，高开 1% 就算符合');
  ok(P.gapExpect('09:25:00', 9.9, { oneWord: true }).verdict === 'meet', '昨日一字，今日继续一字 → 符合');
  ok(P.gapExpect('09:25:00', 4, { oneWord: true }).verdict === 'under', '昨日一字今日开板 → 不及预期');
  ok(P.gapExpect(null, 4, {}).verdict === 'unknown', '缺首封时刻 → unknown');
}

console.log('\n[4] 弱转强三档 + 低周期禁用');
{
  const base = { ystatus: 'broken', gap: 4, lbc: 1 };
  ok(P.weakToStrong(base, { phase: 'confirm' }).allowed === true, '非低周期、高开 4% → 允许（形态）');
  const low = P.weakToStrong(base, { phase: 'retreat' });
  ok(low.allowed === false && low.tier === 'banned', '退潮期 → 专杀弱转强，禁用');
  ok(P.weakToStrong(base, { stage: 4 }).allowed === false, '高潮段(4) → 禁用弱转强');
  ok(P.weakToStrong({ ystatus: 'broken', gap: 1, lbc: 1 }, {}).allowed === false, '高开不足 3 点 → 不算弱转强');
  ok(P.weakToStrong({ ystatus: 'broken', gap: 5, lbc: 5 }, {}).allowed === false, '高位板高开加速 → 不算弱转强');
  ok(P.weakToStrong({ ystatus: 'limit_up', gap: 4, lbc: 1 }, {}).hit === false, '昨日不是炸板 → 不涉及弱转强');
}

console.log('\n[5] 日历闸门（月末三天停手）');
{
  // 2026-12-30 是周三，12 月最后 3 个工作日 = 29/30/31
  const g = P.calendarGate('20261230', {});
  ok(g.stop === true, '12-30 落在月末最后三个交易日 → 停手', g.tags);
  ok(P.calendarGate('20261215', {}).stop === false, '12-15 不是月末 → 不停手');
  ok(P.calendarGate('20261220', {}).posCut <= 0.5, '12 月下半月 → 仓位降档');
  ok(P.calendarGate('20261216', {}).posCut < 1, '12-16 起（第三周/下半月）→ 仓位降档');
  ok(P.calendarGate('20261204', {}).posCut === 1, '月初 → 不打折');
}

console.log('\n[6] 盛极点 / 补涨加速期 / 四份法');
{
  const peak = P.peakPoint({ limitUp: 60, multiBoards: 30, maxBoards: 5 });
  ok(peak.hit === true && peak.rate === 100, '连板/首板 100% → 盛极点预警', peak);
  ok(P.peakPoint({ limitUp: 80, multiBoards: 20, maxBoards: 4 }).hit === false, '晋级率 33% 且高度 4 → 未到盛极点');

  ok(P.supplyWave({ maxBoard: 7, prevMaxBoard: 9 }).active === true, '9 板总龙断到 7 板 → 补涨加速期开启');
  ok(P.supplyWave({ maxBoard: 9, prevMaxBoard: 9 }).active === false, '总龙没断 → 不开启');
  ok(P.supplyTarget(10, 1) === 8 && P.supplyTarget(10, 2) === 6, '目标位 0.8× / 0.6×');

  const s = P.sizing(100000, { maxOrders: 2 });
  ok(s.perPortionPct === 25 && s.maxOrders === 2, '四份法：单票 2.5 成，最多 2 只＝半仓');
}

console.log('\n[7] 单票总审计（否决 / 提示 / 缺数据）');
{
  const clean = P.audit({ code: '002017', gap: 4, lbc: 2, ystatus: 'limit_up', aucTurn: 1.5, firstTime: '09:40:00', limitUp: 11.11 }, {});
  ok(clean.block === false, '正常票 → 不否决', clean.vetoes);
  ok(clean.tags.length >= 1, '合格换手写进 tags');

  const trap = P.audit({ gap: 4, lbc: 2, ystatus: 'limit_up', aucTurn: 3.1 }, {});
  ok(trap.block === true, '竞价换手 3% → 硬否决');
  ok(trap.vetoes[0].code === 'turnTrap', '否决原因是换手陷阱');

  const oneWord = P.audit({ gap: 9.9, lbc: 2, ystatus: 'limit_up' }, {});
  ok(oneWord.block === true, '一字板 → 硬否决（买不到）');

  const ghost = P.audit({ gap: 4, lbc: 2, ystatus: 'limit_up', limitUp: 19.26 }, {});
  ok(ghost.block === false, '断魂码只提示、不否决', ghost.notes);

  const empty = P.audit({ gap: 4, lbc: 1, ystatus: 'limit_up' }, {});
  ok(empty.block === false, '缺竞价换手 → 不误杀');
  ok(empty.notes.some(n => n.indexOf('竞价换手') >= 0), '缺数据写清缺什么');
}

console.log('\n[8] 日级闸门');
{
  const d = P.dayGate({ date: '20261230', sentiment: { limitUp: 60, multiBoards: 12, maxBoards: 5 }, prevMaxBoard: 5 });
  ok(d.stop === true && d.maxPos === 0, '月末三天 → 日级停手、仓位 0');
  const d2 = P.dayGate({ date: '20261204', sentiment: { limitUp: 90, multiBoards: 20, maxBoards: 5 }, prevMaxBoard: 10 });
  ok(d2.stop === false && d2.supplyWave.active === true, '补涨加速期 → 日级提示开启');
  ok(d2.notes.some(n => n.indexOf('补涨加速期') >= 0), '日级备注里有补涨加速期说明');
}

console.log('\n[9] 断板换发候选池');
{
  const items = [{ code: 'A', lbc: 1 }, { code: 'B', lbc: 2 }, { code: 'C', lbc: 4 }];
  const b = P.breakSwitch(items, { prevMaxBoard: 6, maxBoard: 4 });
  ok(b.active === true && b.size === 2, '总龙断板 → 只留首板/二板');
  ok(P.breakSwitch(items, { prevMaxBoard: 4, maxBoard: 4 }).active === false, '总龙没断 → 不启用');
}

console.log('\n[10] 减仓话术');
{
  ok(P.reducePlan({}).tranches === 3, '常规：三笔减仓');
  ok(P.reducePlan({ lowPhase: true }).tranches === 2, '退潮/低周期：只分两笔');
}

console.log('\n===== ' + pass + ' 通过 / ' + fail + ' 失败 =====');
process.exitCode = fail ? 1 : 0;
