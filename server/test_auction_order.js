/**
 * 竞价挂单一笔执行器（js/auction_order.js）逻辑验证
 * 运行：node server/test_auction_order.js
 *
 * 核心口径（用户 2026-11-30 收敛，只做昨日有板+今日竞价非一字+高开 3%~5%+9:30 开盘买，博 10:30 前涨停）：
 *   主板 + 高开 3%~5%；
 *   优先 S 级连板强中强（≥2 板、非一字开盘能买进，教材「连板定龙头」唯一稳定正期望档位）；
 *   其次 A 级首板高分票（≥82 分）；
 *   一字/秒板、昨日炸板、非涨停、B/C/D、非主板全部放弃；无符合票则提示空仓。
 * 只在 9:24:40-9:24:55 竞价挂单一笔，9:30 前买定离手。
 */
const path = require('path');
const AO = require(path.join(__dirname, '..', 'js', 'auction_order.js'));

let pass = 0, fail = 0;
function ok(cond, msg, extra) {
  if (cond) { pass++; console.log('  ✓ ' + msg); }
  else { fail++; console.log('  ✗ ' + msg + (extra === undefined ? '' : '  → 实际 ' + JSON.stringify(extra))); }
}

function pick(o) {
  return Object.assign({
    code: '002086', name: '测试股', grade: 'A', score: 88, buyable: true,
    label: '首板', gap: 4, buy: 4.41, lu: 4.54, stop: 4.26, preClose: 4.13,
    ystatus: 'limit_up', amRatio: 6.9, amountYi: 17, lbc: 1
  }, o);
}

console.log('\n[1] 主板过滤：账户只能买主板');
ok(AO.isMain('600000') && AO.isMain('000001') && AO.isMain('002242'), '沪市/深市主板通过');
ok(!AO.isMain('300001') && !AO.isMain('688001') && !AO.isMain('920001'), '创业板/科创板/北交所排除');
ok(AO.judge(pick({ code: '300123' }), {}).act === 'drop', '创业板候选被判放弃');

console.log('\n[2] S 级连板强中强（非一字）可买：教材「连板定龙头」唯一稳定正期望档位');
const sStrong = AO.judge(pick({ lbc: 2, grade: 'S', score: 95, label: '强中强', gap: 5 }), {});
ok(sStrong.act === 'order', 'S 级连板强中强（2 板、非一字）可挂单');
ok(sStrong.grade === 'S' && sStrong.positionPct === undefined, 'S 级标记保留');
ok(sStrong.reasons.some(r => /连板/.test(r) && /强中强/.test(r)), '理由写明连板强中强');
ok(sStrong.reasons.some(r => /连板定龙头/.test(r) || /正期望/.test(r)), '理由挂教材「连板定龙头」与正期望依据');
ok(sStrong.why && /S 级连板强中强/.test(sStrong.why), '挂单说明标注 S 级连板强中强');

console.log('\n[3] S 级一字板 / 炸板 / 非涨停仍放弃');
ok(AO.judge(pick({ lbc: 3, grade: 'S', score: 96, label: '一字板' }), {}).act === 'drop', 'S 级一字板买不进，放弃');
ok(AO.judge(pick({ lbc: 3, grade: 'S', score: 96, gap: 9.8 }), {}).act === 'drop', 'S 级高开 9.8% 超过 5% 不接');
ok(AO.judge(pick({ ystatus: 'broken', gap: 3 }), {}).act === 'drop', '昨日炸板弱转强不做');
ok(AO.judge(pick({ ystatus: 'none', lbc: 0 }), {}).act === 'drop', '非涨停股不做');

console.log('\n[4] 高分票与高开 4%~7%');
ok(AO.judge(pick({ score: 81 }), {}).act === 'drop', '81 分不足 82，放弃');
ok(AO.judge(pick({ grade: 'B', score: 78 }), {}).act === 'drop', 'B 级放弃');
ok(AO.judge(pick({ score: 82, gap: 3 }), {}).act === 'order', '82 分 + 高开 3% 通过（含端点）');
ok(AO.judge(pick({ gap: 5 }), {}).act === 'order', '高开 5% 通过（含端点）');
ok(AO.judge(pick({ gap: 5.1 }), {}).act === 'drop', '高开 >5% 太高不接');
ok(AO.judge(pick({ gap: 2.9 }), {}).act === 'drop', '高开 <3% 没优势放弃');
ok(AO.judge(pick({ buyable: false }), {}).act === 'drop', '竞价量能不满足可成交条件放弃');

console.log('\n[5] 买点区间与理由：A 级首板高分票 开盘价 -0.5%~+1%（容忍滑点）');
const normal = AO.judge(pick({ gap: 4, buy: 4.41 }), {});
ok(normal.act === 'order', '主板首板高分票可买入');
ok(normal.orderLow === 4.39 && normal.orderHigh === 4.45, '买点 4.39~4.45（-0.5%~+1%）', normal.orderPrice);
ok(normal.buyMid === 4.42, '预计买入中值 4.42（含滑点）', normal.buyMid);
ok(normal.stop === 4.27, '止损按买点中值 4.42×0.965=4.27（不低于信号 stop）', normal.stop);
ok(normal.reasons.some(r => /主板首板/.test(r)), '理由写明主板首板');
ok(normal.reasons.some(r => /高分 88/.test(r)), '理由写明高分');
ok(normal.reasons.some(r => /3%~5%/.test(r)), '理由写明高开 3%~5% 区间');

console.log('\n[6] 一字板 / 秒板：买不到不排队');
ok(AO.judge(pick({ label: '一字板' }), {}).act === 'drop', '一字板放弃排单');
ok(/买不进/.test(AO.judge(pick({ label: '一字板' }), {}).why), '一字板理由写清买不进');
ok(AO.judge(pick({ gap: 9.6, buyable: false }), {}).act === 'drop', '秒板封死放弃');

console.log('\n[7] build：S 级连板优先于 A 级首板');
const result = {
  picks: [
    pick({ code: '002086', name: 'A股1', score: 88, gap: 4, buy: 4.41 }),
    pick({ code: '000001', name: 'A股2', score: 90, gap: 5, buy: 12 }),
    pick({ code: '600000', name: 'A股3', score: 85, gap: 4.5, buy: 8 }),
    pick({ code: '002164', name: '连板强中强', lbc: 3, grade: 'S', score: 96, label: '强中强', gap: 5, buy: 20 }),
    pick({ code: '300999', name: '创业板', score: 99 }),
    pick({ code: '002111', name: '一字板', label: '一字板', gap: 9.9, buy: 10 })
  ].filter(Boolean)
};
const plan = AO.build(result, { capital: 100000, maxOrders: 2 });
ok(plan.canBuy === 2, '最多挂 2 只', plan.canBuy);
ok(plan.chosen[0].code === '002164' && plan.chosen[0].grade === 'S', 'S 级连板强中强排第一（优先提醒）', plan.chosen.map(x => x.code + ':' + x.grade));
ok(plan.chosen[1].grade === 'A', '第二只是 A 级首板', plan.chosen.map(x => x.grade));
ok(plan.chosen[0].positionPct === '20%', 'S 级 20% 仓位', plan.chosen[0].positionPct);
ok(plan.chosen[1].positionPct === '10%', 'A 级 10% 仓位', plan.chosen[1].positionPct);
ok(plan.drops.length === 2, '创业板/一字板进放弃列表', plan.drops.map(d => d.code));
ok(plan.chosen.every(o => o.shares % 100 === 0), '股数都是 100 整数倍');
ok(plan.strict === true && plan.criteria.minScore === 82, '方案标注严格口径');
ok(plan.orderWindow === '9:30 开盘瞬间', '买入窗口=9:30 开盘瞬间', plan.orderWindow);
ok(/开盘价/.test(plan.dealTime) && /限价单/.test(plan.dealTime), '成交=开盘价且写明限价单', plan.dealTime);

console.log('\n[8] T+1 边界与口径文案');
ok(plan.boundary.some(x => /T\+1/.test(x) && /次日开盘/.test(x)), 'T+1 次日执行线写清');
ok(plan.boundary.some(x => /10:30/.test(x) && /涨停/.test(x)), '10:30 前不涨停=弱，次日开盘走');
ok(plan.boundary.some(x => /S 级连板/.test(x) && /优先/.test(x)), 'S 级连板优先写进边界');
ok(plan.boundary.some(x => /一字板/.test(x)), '明确一字板放弃');

console.log('\n[9] 无 S/A 级符合票 → 空仓（不降标准硬塞）');
const onlyLow = AO.build({ picks: [
  pick({ code: '600001', name: 'B股', grade: 'B', score: 78, gap: 5 }),
  pick({ code: '600002', name: 'C股', grade: 'C', score: 68, gap: 5 }),
  pick({ code: '600003', name: '炸板', ystatus: 'broken', gap: 3 }),
  pick({ code: '600004', name: '创业板', code2: '300004', code: '300004', score: 99 })
] }, { capital: 100000 });
ok(onlyLow.canBuy === 0 && onlyLow.chosen.length === 0, 'B/C/炸板/创业板全放弃 → 空仓');
const empty = AO.build({ picks: [] }, { capital: 100000 });
ok(empty.canBuy === 0 && empty.chosen.length === 0, '无候选时 0 只（空仓也是仓位）');

console.log('\n===== ' + pass + ' 通过 / ' + fail + ' 失败 =====');
if (fail) process.exitCode = 1;
