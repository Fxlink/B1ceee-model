/* zz_cycle.js 庄主五阶段分类器回归测试：五阶段 + unknown 兜底 + 缺数据从严不硬判 */
'use strict';
const path = require('path');
const ZZ = require(path.join(__dirname, '..', 'js', 'zz_cycle.js'));

let pass = 0, fail = 0;
function ok(cond, label, extra) {
  if (cond) { pass++; console.log('PASS ' + label + (extra != null ? '  [' + extra + ']' : '')); }
  else { fail++; console.log('FAIL ' + label + (extra != null ? '  [' + extra + ']' : '')); }
}

function day(o) {
  return Object.assign({
    date: '20261214', limitUp: 60, broken: 25, limitDown: 5,
    brokenRate: 29.4, maxBoards: 4, multiBoards: 10,
    nextPremium: 2.0, nextPromote: 35,
    skyGround: 0, bigLoss: 1, oneWord: 2,
    leader: null, leaders: []
  }, o || {});
}

function run(T, hist) {
  return ZZ.judgeZZCycle(T, hist || [T], {});
}

/* 1) 冰点期：高度压制 + 好板无溢价 */
{
  const T = day({ maxBoards: 3, nextPremium: -2.1, nextPromote: 12, multiBoards: 6 });
  const r = run(T, [day(), T]);
  ok(r.phase === 'ice', '高度≤3 + 无溢价 → 冰点期', r.phase);
  ok(r.positionPct <= 5, '冰点仓位 0–1 成', r.positionPct);
  ok(r.school === 'zhuangzhu', '体系标记为 zhuangzhu', r.school);
}

/* 2) 退潮期：大面/亏钱效应扩散 */
{
  const T = day({ bigLoss: 4, limitDown: 13, brokenRate: 38, nextPremium: -4.2, nextPromote: 10 });
  const r = run(T, [day(), T]);
  ok(r.phase === 'retreat', '大面+跌停+炸板高 → 退潮期', r.phase);
  ok(r.positionPct === 0, '退潮 0 成', r.positionPct);
}

/* 3) 高潮期：连板铺开 + 龙头筑顶 + 补涨龙 */
{
  const leaders = [
    { code: 'A', name: '龙头', lbc: 6 },
    { code: 'B', name: '补涨1', lbc: 3 },
    { code: 'C', name: '补涨2', lbc: 2 }
  ];
  const T = day({ multiBoards: 16, leaders,
    leader: { code: 'A', name: '龙头', breakCount: 4, sealFund: 1.2e8 } });
  const P = day({ multiBoards: 14, leader: { code: 'A', sealFund: 4.5e8 } });
  const r = run(T, [P, T]);
  ok(r.phase === 'climax', '连板15+筑顶补涨 → 高潮期', r.phase);
  ok(r.positionPct === 40, '高潮 4 成（风险出现不加仓）', r.positionPct);
}

/* 4) 发酵期：空间龙头晋级 + 阵型增多 + 无天地板大面 */
{
  const T = day({ maxBoards: 4, multiBoards: 11, skyGround: 0, bigLoss: 0 });
  const P = day({ maxBoards: 3, multiBoards: 9 });
  const r = run(T, [P, T]);
  ok(r.phase === 'ferment', '高度晋级+阵型扩散+干净 → 发酵期', r.phase);
  ok(r.positionPct === 70, '发酵 7 成', r.positionPct);
}

/* 5) 启动期：高度压 4 板内、未晋级，试盘先锋 */
{
  const T = day({ maxBoards: 3, multiBoards: 7, skyGround: 0, bigLoss: 0 });
  const P = day({ maxBoards: 4, multiBoards: 9 });
  const r = run(T, [P, T]);
  ok(r.phase === 'start', '高度压4板内未晋级 → 启动期', r.phase);
  ok(r.positionPct === 30, '启动 3 成', r.positionPct);
}

/* 6) 缺次日溢价且信号混杂 → unknown，不硬判阶段，0 成防守 */
{
  const T = day({ nextPremium: null, nextPromote: null, maxBoards: 5, multiBoards: 12, bigLoss: 2 });
  const r = run(T, [day(), T]);
  ok(r.phase === 'unknown', '溢价缺失+信号混杂 → 阶段不明', r.phase);
  ok(r.positionPct === 0, 'unknown 0 成防守', r.positionPct);
  ok(/未回填|未明确命中/.test(r.reasons.join(' ')), 'unknown 理由说明数据/信号不足');
}

/* 7) 女王/庄主标签互不冒充：unknown 不映射成余温/退潮 */
{
  const T = day({ nextPremium: null, nextPromote: null, maxBoards: 5 });
  const r = run(T, [day(), T]);
  ok(!['yuwin', 'retreat', 'cut', 'yunhua', 'confirm'].includes(r.phase),
    '庄主分类器不输出女王阶段名', r.phase);
}

/* 8) 仓位闸门：退潮/冰点/阶段不明 → 0 成本人不出手；启动/发酵/高潮各有上限 */
{
  ok(ZZ.positionCap('retreat') === 0 && !ZZ.allowNew('retreat'), '退潮 → 0 成不出手', ZZ.positionCap('retreat'));
  ok(ZZ.positionCap('ice') === 0 && !ZZ.allowNew('ice'), '冰点 → 0 成不出手', ZZ.positionCap('ice'));
  ok(ZZ.positionCap('unknown') === 0 && !ZZ.allowNew('unknown'), '阶段不明 → 0 成不出手', ZZ.positionCap('unknown'));
  ok(ZZ.positionCap('start') === 30 && ZZ.allowNew('start'), '启动 → 3 成', ZZ.positionCap('start'));
  ok(ZZ.positionCap('ferment') === 70 && ZZ.allowNew('ferment'), '发酵 → 7 成', ZZ.positionCap('ferment'));
  ok(ZZ.positionCap('climax') === 40 && ZZ.allowNew('climax'), '高潮 → 4 成（不加仓）', ZZ.positionCap('climax'));
  ok(ZZ.positionCap(null) === 0, '相位为空按 0 成从严', ZZ.positionCap(null));
}

/* 9) 《超短择时》情绪背离：同身位（≥3 板）极端地板 + 极端涨停同时出现 → 空仓（阶段照给） */
{
  const P = day({ maxBoards: 3, multiBoards: 8, nextPremium: 1.0 });
  const T = day({
    maxBoards: 4, multiBoards: 11, nextPremium: 1.2, bigLoss: 0, limitDown: 6,
    boardDist: { '1': 30, '2': 8, '3': 3, '4': 1 },
    dtBoardDist: { '0': 3, '3': 1 }, dtBoardComplete: true
  });
  const r = run(T, [P, T]);
  ok(r.gated === true, '同身位 3 板同时有涨停与跌停 → 触发情绪背离', r.gated);
  ok(r.positionPct === 0, '情绪背离 → 当日 0 成', r.positionPct);
  ok(r.phase !== 'unknown' || r.reasons.join(' ').includes('情绪背离'), '阶段标签仍按五阶段照给，不换成别派叫法', r.phase);
  ok(r.gates.some(g => g.key === 'emotionDiverge' && g.hit), '输出里带 emotionDiverge 命中明细');
}

/* 10) 身位不重合（跌停只有首板）→ 不算背离，不空仓 */
{
  const P = day({ maxBoards: 3, multiBoards: 8, nextPremium: 1.0 });
  const T = day({
    maxBoards: 4, multiBoards: 11, nextPremium: 1.2, bigLoss: 0, limitDown: 6,
    boardDist: { '1': 30, '2': 8, '3': 3, '4': 1 },
    dtBoardDist: { '0': 5, '1': 1 }, dtBoardComplete: true
  });
  const r = run(T, [P, T]);
  ok(r.gated !== true, '跌停只有 0/1 板 → 不同身位，不触发背离', r.gated);
  ok(r.positionPct > 0, '不空仓，仓位按阶段给', r.positionPct);
}

/* 11) 跌停身位取不全（日K缺）→ 不判定，不臆断成立 */
{
  const P = day({ maxBoards: 3, multiBoards: 8, nextPremium: 1.0 });
  const T = day({
    maxBoards: 4, multiBoards: 11, nextPremium: 1.2, bigLoss: 0, limitDown: 6,
    boardDist: { '1': 30, '3': 3, '4': 1 }, dtBoardDist: {}, dtBoardComplete: false
  });
  const r = run(T, [P, T]);
  const g = r.gates.find(x => x.key === 'emotionDiverge');
  ok(g && g.known === false && g.hit === false, '身位数据不全 → 只报未知，不判背离');
}

/* 12) 龙头断板当天被动空间板 → 风向标不操作，0 成 */
{
  const P = day({ maxBoards: 6, multiBoards: 12, nextPremium: 1.5, leader: { code: '000001', lbc: 6 } });
  const T = day({ maxBoards: 4, multiBoards: 9, nextPremium: 0.8, leaderAlive: false, bigLoss: 0 });
  const r = run(T, [P, T]);
  const g = r.gates.find(x => x.key === 'passiveSpace');
  ok(g && g.hit === true, '昨领涨断板且高度没打出来 → 被动空间板成立');
  ok(r.positionPct === 0, '被动空间板 → 当日 0 成（不是操作标的）', r.positionPct);
}

/* 13) 龙头断板但高度打出来了 → 不算被动空间板 */
{
  const P = day({ maxBoards: 4, multiBoards: 10, nextPremium: 1.2, leader: { code: '000002', lbc: 4 } });
  const T = day({ maxBoards: 6, multiBoards: 13, nextPremium: 2.0, leaderAlive: false, bigLoss: 0 });
  const r = run(T, [P, T]);
  const g = r.gates.find(x => x.key === 'passiveSpace');
  ok(g && g.hit === false, '老龙头死但新高已打出 → 新龙头接管，不算被动空间板');
}

console.log(fail === 0 ? 'ALL_ZZ_CYCLE_PASSED' : ('ZZ_CYCLE_FAILED=' + fail));
process.exit(fail === 0 ? 0 : 1);
