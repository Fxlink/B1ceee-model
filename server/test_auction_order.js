/**
 * 竞价挂单一笔执行器（js/auction_order.js）逻辑验证
 * 运行：node server/test_auction_order.js
 *
 * 口径（2026-12-07 用户口径，优先级最高）：
 *   只有 S 级可挂单 = 主板 + ≥82 分 + 昨日 ≥2 板（强中强）+ 今日竞价非一字 + 高开 3%~5%；
 *   A 级一律只观察、不挂单（现行 T+1 回测开盘卖 -0.20%，非正期望）；
 *   B/C/D 不进执行清单；一字/秒板、炸板、非涨停、非主板全部放弃；无符合票则提示空仓。
 * 只在 9:30 开盘后按开盘价买一笔。
 */
const path = require('path');
const AO = require(path.join(__dirname, '..', 'js', 'auction_order.js'));

let pass = 0, fail = 0;
function ok(cond, msg, extra) {
  if (cond) { pass++; console.log('  ✓ ' + msg); }
  else { fail++; console.log('  ✗ ' + msg + (extra === undefined ? '' : '  → 实际 ' + JSON.stringify(extra))); }
}

/** 默认是一只 A 级首板（用来验证它必须被闸门拦下） */
function pick(o) {
  return Object.assign({
    code: '002086', name: '测试股', grade: 'A', score: 88, buyable: true,
    label: '首板', gap: 4, buy: 4.41, lu: 4.54, stop: 4.26, preClose: 4.13,
    ystatus: 'limit_up', amRatio: 6.9, amountYi: 17, lbc: 1
  }, o);
}
/** S 级强中强（唯一可挂单档）：昨日 2 板 */
function sp(o) {
  return pick(Object.assign({ grade: 'S', label: '强中强', lbc: 2, score: 90 }, o));
}

console.log('\n[1] 主板过滤：账户只能买主板');
ok(AO.isMain('600000') && AO.isMain('000001') && AO.isMain('002242'), '沪市/深市主板通过');
ok(!AO.isMain('300001') && !AO.isMain('688001') && !AO.isMain('920001'), '创业板/科创板/北交所排除');
ok(AO.judge(pick({ code: '300123' }), {}).act === 'drop', '创业板候选被判放弃');

console.log('\n[2] S 级连板强中强（非一字）可买：唯一稳定正期望档位');
const sStrong = AO.judge(sp({ lbc: 2, score: 95, gap: 5 }), {});
ok(sStrong.act === 'order', 'S 级连板强中强（2 板、非一字）可挂单');
ok(sStrong.grade === 'S' && sStrong.positionPct === undefined, 'S 级标记保留');
ok(sStrong.reasons.some(r => /连板/.test(r) && /强中强/.test(r)), '理由写明连板强中强');
ok(sStrong.reasons.some(r => /正期望/.test(r)), '理由挂正期望依据（+0.68%/54.7%）');
ok(sStrong.why && /S 级连板强中强/.test(sStrong.why), '挂单说明标注 S 级连板强中强');

console.log('\n[3] S 级一字板 / 炸板 / 非涨停仍放弃');
ok(AO.judge(sp({ lbc: 3, score: 96, label: '一字板' }), {}).act === 'drop', 'S 级一字板买不进，放弃');
ok(AO.judge(sp({ lbc: 3, score: 96, gap: 9.8 }), {}).act === 'drop', 'S 级高开 9.8% 超过 5% 不接');
ok(AO.judge(sp({ ystatus: 'broken', gap: 3 }), {}).act === 'drop', 'S 级昨日炸板不做');
ok(AO.judge(sp({ ystatus: 'none', lbc: 0 }), {}).act === 'drop', 'S 级昨日非涨停不做');

console.log('\n[4] 评级闸门：A 只观察、B/C 不挂单；S 必须 ≥82 分且高开 3%~5%');
const aDrop = AO.judge(pick({ grade: 'A', score: 95, gap: 4 }), {});
ok(aDrop.act === 'drop' && /A 级只观察/.test(aDrop.why), 'A 级高分票也只观察，不挂单（' + (aDrop.reasons || [])[0] + '）', aDrop.why);
ok(AO.judge(pick({ grade: 'B', score: 79 }), {}).act === 'drop', 'B 级不挂单');
ok(AO.judge(pick({ grade: 'C', score: 70 }), {}).act === 'drop', 'C 级不挂单');
ok(AO.judge(sp({ score: 81 }), {}).act === 'drop', 'S 级 81 分不足 82，放弃');
ok(AO.judge(sp({ score: 82, gap: 3 }), {}).act === 'order', 'S 级 82 分 + 高开 3% 通过（含端点）');
ok(AO.judge(sp({ gap: 5 }), {}).act === 'order', 'S 级高开 5% 通过（含端点）');
ok(AO.judge(sp({ gap: 5.1 }), {}).act === 'drop', 'S 级高开 >5% 太高不接');
ok(AO.judge(sp({ gap: 2.9 }), {}).act === 'drop', 'S 级高开 <3% 没优势放弃');
ok(AO.judge(sp({ buyable: false }), {}).act === 'drop', 'S 级竞价量能不满足可成交条件放弃');

console.log('\n[5] 买点区间与理由：S 级 开盘价 -0.5%~+1%（容忍滑点）');
const normal = AO.judge(sp({ gap: 4, buy: 4.41 }), {});
ok(normal.act === 'order', 'S 级强中强可买入');
ok(normal.orderLow === 4.39 && normal.orderHigh === 4.45, '买点 4.39~4.45（-0.5%~+1%）', normal.orderPrice);
ok(normal.buyMid === 4.42, '预计买入中值 4.42（含滑点）', normal.buyMid);
ok(normal.stop === 4.27, '止损按买点中值 4.42×0.965=4.27（不低于信号 stop）', normal.stop);
ok(normal.reasons.some(r => /S 级连板/.test(r)), '理由写明 S 级连板');
ok(normal.reasons.some(r => /高分 90/.test(r)), '理由写明高分');
ok(normal.reasons.some(r => /3%~5%/.test(r)), '理由写明高开 3%~5% 区间');

console.log('\n[6] 一字板 / 秒板：买不到不排队');
ok(AO.judge(sp({ label: '一字板' }), {}).act === 'drop', '一字板放弃排单');
ok(/买不进/.test(AO.judge(sp({ label: '一字板' }), {}).why), '一字板理由写清买不进');
ok(AO.judge(sp({ gap: 9.6, buyable: false }), {}).act === 'drop', '秒板封死放弃');

console.log('\n[7] build：只出 S 级，A 级进放弃列表');
const result = {
  picks: [
    pick({ code: '002086', name: 'A股1', score: 88, gap: 4, buy: 4.41 }),
    pick({ code: '000001', name: 'A股2', score: 90, gap: 5, buy: 12 }),
    pick({ code: '600000', name: 'A股3', score: 85, gap: 4.5, buy: 8 }),
    sp({ code: '002164', name: '连板强中强', lbc: 3, score: 96, gap: 5, buy: 20 }),
    pick({ code: '300999', name: '创业板', score: 99 }),
    pick({ code: '002111', name: '一字板', label: '一字板', gap: 9.9, buy: 10 })
  ].filter(Boolean)
};
const plan = AO.build(result, { capital: 100000, maxOrders: 2 });
ok(plan.canBuy === 1, '只有 1 只 S 级进挂单（A 级不再出现）', plan.canBuy);
ok(plan.chosen[0].code === '002164' && plan.chosen[0].grade === 'S', 'S 级连板强中强排第一', plan.chosen.map(x => x.code + ':' + x.grade));
ok(plan.chosen.every(o => o.grade === 'S'), 'chosen 里没有 A 级', plan.chosen.map(x => x.grade));
ok(plan.chosen[0].positionPct === '20%', 'S 级 20% 仓位', plan.chosen[0].positionPct);
ok(plan.drops.some(d => d.code === '002086' && /A 级只观察/.test(d.why)), 'A 级进入放弃列表并写明只观察', plan.drops.map(d => d.code + ':' + d.act));
ok(plan.drops.length === 5, '3 只 A + 创业板 + 一字板进放弃列表', plan.drops.map(d => d.code));
ok(plan.chosen.every(o => o.shares % 100 === 0), '股数都是 100 整数倍');
ok(plan.strict === true && plan.criteria.minScore === 82, '方案标注严格口径');
ok(plan.criteria.grades.join('/') === 'S', '口径里写明只收 S 级', plan.criteria.grades);
ok(plan.orderWindow === '9:30 开盘瞬间', '买入窗口=9:30 开盘瞬间', plan.orderWindow);
ok(/开盘价/.test(plan.dealTime) && /限价单/.test(plan.dealTime), '成交=开盘价且写明限价单', plan.dealTime);

console.log('\n[8] T+1 边界与口径文案');
ok(plan.boundary.some(x => /T\+1/.test(x) && /次日/.test(x)), 'T+1 次日执行线写清');
ok(plan.boundary.some(x => /10:30/.test(x) && /涨停/.test(x)), '10:30 前不涨停=弱，次日窗口走');
ok(plan.boundary.some(x => /只做 S 级/.test(x)), '边界写明只做 S 级');
ok(plan.boundary.some(x => /A 级只观察/.test(x)), '边界写明 A 级只观察、不挂单');
ok(plan.boundary.some(x => /一字板/.test(x)), '明确一字板放弃');

console.log('\n[9] 无 S 级符合票 → 空仓（不降标准硬塞）');
const onlyLow = AO.build({ picks: [
  pick({ code: '600001', name: 'B股', grade: 'B', score: 78, gap: 5 }),
  pick({ code: '600002', name: 'C股', grade: 'C', score: 68, gap: 5 }),
  pick({ code: '600003', name: '炸板', ystatus: 'broken', gap: 3 }),
  pick({ code: '300004', name: '创业板', score: 99 })
] }, { capital: 100000 });
ok(onlyLow.canBuy === 0 && onlyLow.chosen.length === 0, 'B/C/炸板/创业板全放弃 → 空仓');
const onlyA = AO.build({ picks: [pick({ grade: 'A', score: 93, gap: 4, buy: 10, code: '600005' })] }, { capital: 100000 });
ok(onlyA.canBuy === 0 && onlyA.chosen.length === 0, '只有 A 级 → 0 只挂单（只观察）');
const empty = AO.build({ picks: [] }, { capital: 100000 });
ok(empty.canBuy === 0 && empty.chosen.length === 0, '无候选时 0 只（空仓也是仓位）');

console.log('\n===== ' + pass + ' 通过 / ' + fail + ' 失败 =====');
if (fail) process.exitCode = 1;
