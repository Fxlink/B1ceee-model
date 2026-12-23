/**
 * 竞价增强功能测试：周期六阶段 + 主线判断 + 超预期
 * 运行：node server/test_auction_enhanced.js
 */
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const sandbox = { console, Math, JSON, Number, String, Array, Object, Date, isNaN, isFinite, parseInt, parseFloat, Set };
sandbox.window = sandbox;
vm.createContext(sandbox);
// 同沙箱加载：textbook/board 必须在 auction 之前，
// 且沙箱里不能有 `module`（UMD 会走 module.exports 分支，全局对象上就没有 TEXTBOOK）
['textbook.js', 'board.js', 'auction.js'].forEach((f) => {
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', f), 'utf8'), sandbox, { filename: f });
});

let pass = 0, fail = 0;
function ok(cond, msg, extra) {
  if (cond) { pass++; console.log('  ✓ ' + msg); }
  else { fail++; console.log('  ✗ ' + msg + (extra === undefined ? '' : '  → 实际 ' + JSON.stringify(extra))); }
}

function pick(o) {
  return Object.assign({
    code: '002086', name: '测试股', grade: 'A', score: 88, buyable: true,
    label: '首板', gap: 4, buy: 10, aucPrice: 10, lu: 10.8, stop: 9.65, preClose: 9.43,
    ystatus: 'limit_up', amRatio: 6.9, amountYi: 17, lbc: 1,
    plan: { buyLow: 9.95, buyHigh: 10.05, stopPrice: 9.65 }
  }, o);
}

console.log('\n[1] judgeDay 六阶段判定（传入 cycleResult）');
const scored = [pick({ grade: 'S', score: 93 }), pick({ grade: 'A', score: 88 })];

const confirmCycle = { phase: 'confirm', reasons: ['持续度 ok', '包容度 ok', '强硬度 ok'] };
const vConfirm = sandbox.AUCTION.judgeDay({ sentiment: {} }, scored, confirmCycle);
ok(vConfirm.level === 'go' && vConfirm.phase === 'confirm', '确认攻击期 → level=go', vConfirm);
ok(vConfirm.maxPos === 70, '确认攻击期仓位上限 70%', vConfirm.maxPos);
ok(/确认攻击/.test(vConfirm.title), '标题含确认攻击', vConfirm.title);

const yunhuaCycle = { phase: 'yunhua', reasons: ['涨停修复', '新标杆'] };
const vYunhua = sandbox.AUCTION.judgeDay({ sentiment: {} }, scored, yunhuaCycle);
ok(vYunhua.level === 'selective' && vYunhua.maxPos === 30, '运化期 → 只试3成', vYunhua);
ok(/运化/.test(vYunhua.title), '标题含运化攻击', vYunhua.title);

const retreatCycle = { phase: 'retreat', reasons: ['跌停扩散'] };
const vRetreat = sandbox.AUCTION.judgeDay({ sentiment: {} }, scored, retreatCycle);
ok(vRetreat.level === 'empty' && vRetreat.maxPos === 0, '退潮期 → 空仓', vRetreat);

const yuwinCycle = { phase: 'yuwin', reasons: ['领涨示弱'] };
const vYuwin = sandbox.AUCTION.judgeDay({ sentiment: {} }, scored, yuwinCycle);
ok(vYuwin.level === 'empty' && vYuwin.maxPos === 0, '余温期 → 空仓', vYuwin);

const iceCycle = { phase: 'ice', reasons: ['连续冰点'] };
const vIce = sandbox.AUCTION.judgeDay({ sentiment: {} }, scored, iceCycle);
ok(vIce.level === 'empty' && vIce.maxPos === 0, '冰点期 → 空仓', vIce);

console.log('\n[2] judgeDay 无 cycleResult 时用旧 heat 模型兜底');
const vHeat = sandbox.AUCTION.judgeDay({ sentiment: { limitUp: 100, brokenRate: 15, maxBoards: 6 }, breadth: 70 }, scored);
ok(vHeat.level === 'go' && vHeat.heat != null, '无 cycleResult 时 heat 模型仍工作', vHeat);

console.log('\n[3] buildAuction 接收 cycleResult');
const data = { items: [pick({ code: '000001', score: 90 }), pick({ code: '300999', score: 99 })], sectorRank: [{ sector: 'IT服务', count: 6 }] };
const built = sandbox.AUCTION.build(data, {}, confirmCycle);
ok(built.verdict && built.verdict.phase === 'confirm', 'buildAuction 传入 cycleResult 后 verdict.phase=confirm', built.verdict);

console.log('\n[4] 主线板块判断（庄主三板斧）');
const mainItem = pick({ code: '000001', sector: 'IT服务', sectorCount: 6 });
const mainScored = sandbox.AUCTION.build({ items: [mainItem], sectorRank: [{ sector: 'IT服务', count: 6 }] }, {}).all[0];
ok(mainScored.reasons.some(r => /主线板块/.test(r)), 'sectorCount>=5 且 sectorRank 前3 → 主线加分', mainScored.reasons);

const weakItem = pick({ code: '000002', sector: '杂毛板块', sectorCount: 1 });
const weakScored = sandbox.AUCTION.build({ items: [weakItem], sectorRank: [] }, {}).all[0];
ok(weakScored.risks.some(r => /跟风/.test(r)), 'sectorCount<=1 → 杂毛风险提示', weakScored.risks);

const conceptItem = pick({ code: '000003', concept: ['机器人', '减速器', '人工智能'] });
const conceptScored = sandbox.AUCTION.build({ items: [conceptItem] }, {}).all[0];
ok(JSON.stringify(conceptScored.concept) === JSON.stringify(['机器人', '减速器', '人工智能']), '概念标签透传到打分结果', conceptScored.concept);
const noiseItem = pick({ code: '000005', concept: ['融资融券', '机器人概念', '北京板块', '昨日连板_含一字'] });
const noiseScored = sandbox.AUCTION.build({ items: [noiseItem] }, {}).all[0];
ok(JSON.stringify(noiseScored.concept) === JSON.stringify(['机器人概念']), '资金/地域/行情噪声标签被剔除，只留题材概念', noiseScored.concept);
const noConceptItem = pick({ code: '000004' });
const noConceptScored = sandbox.AUCTION.build({ items: [noConceptItem] }, {}).all[0];
ok(noConceptScored.concept === null, '无概念标签时留 null，不臆造空数组', noConceptScored.concept);

console.log('\n[5] 超预期判断（庄主预期差）');
// 昨日炸板今日高开 = 超预期
const weakStrong = pick({ ystatus: 'broken', gap: 4, lbc: 1 });
const wsScored = sandbox.AUCTION.build({ items: [weakStrong] }, {}).all[0];
// 2026-12-01：超预期判定改为输出结构化 expectation 字段，
// 文案里用「弱转强」（庄主原文）而不是笼统的「超预期」，断言按新口径校验。
ok(wsScored.expectation && wsScored.expectation.key === 'over', '昨日炸板今日高开4% → 判定为超预期', wsScored.expectation);

// 昨日涨停今日低开 = 不及预期
const strongWeak = pick({ ystatus: 'limit_up', gap: -1, lbc: 2 });
const swScored = sandbox.AUCTION.build({ items: [strongWeak] }, {}).all[0];
ok(swScored.risks.some(r => /溢价消失/.test(r)), '昨日涨停今日低开 → 不及预期扣分', swScored.risks);

// 昨日涨停今日高开3-5% = 符合预期
const normal = pick({ ystatus: 'limit_up', gap: 4, lbc: 2 });
const nScored = sandbox.AUCTION.build({ items: [normal] }, {}).all[0];
ok(nScored.reasons.some(r => /符合预期/.test(r)), '昨日涨停今日高开4% → 符合预期', nScored.reasons);

console.log('\n[6] 晋级率环境闸（C2 宽口径）');
const baseSent = { limitUp: 100, brokenRate: 15, maxBoards: 6 };
const hotV = sandbox.AUCTION.judgeDay({ sentiment: Object.assign({}, baseSent, { nextPromote: 35 }), breadth: 70 }, scored);
const neuV = sandbox.AUCTION.judgeDay({ sentiment: Object.assign({}, baseSent, { nextPromote: 20 }), breadth: 70 }, scored);
const frzV = sandbox.AUCTION.judgeDay({ sentiment: Object.assign({}, baseSent, { nextPromote: 5 }), breadth: 70 }, scored);
const unkV = sandbox.AUCTION.judgeDay({ sentiment: Object.assign({}, baseSent, { nextPromote: null }), breadth: 70 }, scored);
ok(hotV.promo.key === 'hot', '晋级率 35% → 强势接力 hot', hotV.promo);
ok(neuV.promo.key === 'neutral', '晋级率 20% → 中性接力 neutral', neuV.promo);
ok(frzV.promo.key === 'freeze', '晋级率 5% → 冰点接力 freeze', frzV.promo);
ok(unkV.promo.key === 'unknown', '晋级率缺失 → unknown 不臆造', unkV.promo);
ok(hotV.heat > frzV.heat, '强势接力热度高于冰点接力（heat 闸向）', { hot: hotV.heat, freeze: frzV.heat });
ok(hotV.heat >= neuV.heat && neuV.heat >= frzV.heat, '热度按 hot≥neutral≥freeze 排序', { hot: hotV.heat, neu: neuV.heat, frz: frzV.heat });
ok(hotV.notes.some(r => /晋级率环境/.test(r)), 'hot 推送晋级率环境备注', hotV.notes);
// 主路径（周期机）同样带出 promo 标签，不改阶段闸门
const vPromoCycle = sandbox.AUCTION.judgeDay({ sentiment: Object.assign({}, baseSent, { nextPromote: 35 }) }, scored, confirmCycle);
ok(vPromoCycle.promo.key === 'hot' && vPromoCycle.phase === 'confirm', '主路径带 promo 标签且阶段不变', vPromoCycle);

console.log('\n===== ' + pass + ' 通过 / ' + fail + ' 失败 =====');
if (fail) process.exitCode = 1;
