/**
 * test_textbook.js —— 教材细则引擎 + 竞价引擎 v3.2 回归测试
 * 用真实样本 data/_auction_sample.json 跑，验证：
 *   1) textbook.js 各细则函数输出符合教材口径
 *   2) auction.js 的 buyable 区间统一到 3%~5%（原来 4%~7%，与执行器自相矛盾）
 *   3) 5 板以上被教材硬否决
 *   4) 领涨、进攻方向、空仓红线都能算出
 *   5) papersim 按周期阶段限仓（退潮 0 成直接不买）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

function loadEngines(files) {
  // 沙箱里不能有 `module`（UMD 会走 module.exports 分支，全局对象上就没有 TEXTBOOK）
  const sb = {
    console, Math, JSON, Number, String, Array, Object, Date, Boolean, RegExp,
    isFinite, isNaN, parseFloat, parseInt, require,
  };
  sb.window = sb; sb.self = sb;
  vm.createContext(sb);
  files.forEach((f) => {
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', f), 'utf8'), sb, { filename: f });
  });
  return sb;
}

// 同沙箱加载：textbook → auction（auction 依赖 window.TEXTBOOK）
const SB = loadEngines(['textbook.js', 'textbook_lxs.js', 'board.js', 'policy230.js', 'auction.js', 'cycle.js']);
const TB = SB.TEXTBOOK;
const AUCTION = SB.AUCTION;
const CYCLE = SB.CYCLE;
const PS = require(path.join(ROOT, 'js', 'papersim.js'));

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name + (extra ? '  → ' + extra : '')); }
  else { fail++; console.log('  ❌ ' + name + (extra ? '  → ' + extra : '')); }
}
function section(t) { console.log('\n━━━ ' + t + ' ━━━'); }

/* ============ 1. 教材细则函数 ============ */
section('1. 庄主《短线预期与超预期》超预期判定');
{
  ok('昨日涨停今日高开4% = 超预期',
    TB.expectation({ ystatus: 'limit_up', gap: 4 }).key === 'over');
  ok('昨日涨停今日低开 = 严重不及预期',
    TB.expectation({ ystatus: 'limit_up', gap: -2 }).key === 'bad');
  ok('昨日炸板今日高开4% = 弱转强超预期',
    TB.expectation({ ystatus: 'broken', gap: 4 }).key === 'over');
  ok('昨日炸板今日低开 = 不及预期',
    TB.expectation({ ystatus: 'broken', gap: -1 }).key === 'under');
  ok('昨日非涨停今日高开4% = 超预期',
    TB.expectation({ ystatus: 'watch', gap: 4 }).key === 'over');
}

section('2. 庄主《第四讲》竞价三要素共振');
{
  const strong = TB.resonance({ gap: 4, amRatio: 8, aucTurn: 2.5 });
  ok('三要素齐强 = 承接变强', strong.state === 'strong' && strong.score > 0, strong.text);
  const weak = TB.resonance({ gap: -1, amRatio: 0.5, aucTurn: 0.1 });
  ok('三要素齐弱 = 承接变差', weak.state === 'bad' && weak.score < 0, weak.text);
  const mid = TB.resonance({ gap: 1.5, amRatio: 3, aucTurn: 0.8 });
  ok('不共振 = 不给分', mid.score === 0, mid.text);
}

section('3. 周期女王《确认攻击》前交易日领涨认定');
{
  const items = [
    { code: '000001', name: '甲', ystatus: 'limit_up', firstTime: '09:35:00', lbc: 2 },
    { code: '000002', name: '乙', ystatus: 'limit_up', firstTime: '10:12:00', lbc: 3 },
    { code: '000003', name: '丙', ystatus: 'limit_up', firstTime: '13:03:00', lbc: 1 },
    { code: '000004', name: '丁', ystatus: 'broken', firstTime: '09:31:00', lbc: 0 },
  ];
  const lead = TB.findLeader(items);
  ok('领涨 = 昨日涨停时间最早的那只', lead.code === '000001', lead.text);
  ok('炸板不算领涨（只看昨日涨停池）', lead.code !== '000004');
  ok('9:35前封板标记为最早表态', lead.earliest === true);
  const none = TB.findLeader([{ code: 'x', ystatus: 'watch' }]);
  ok('无涨停时间数据时不给假结论', none.ok === false, none.text);
}

section('3b. 领涨认定交叉十日榜前10（教材口径）');
{
  const items = [
    { code: '000001', name: '甲', ystatus: 'limit_up', firstTime: '09:35:00', lbc: 2 },
    { code: '000002', name: '乙', ystatus: 'limit_up', firstTime: '10:12:00', lbc: 3 },
    { code: '000003', name: '丙', ystatus: 'limit_up', firstTime: '13:03:00', lbc: 1 },
  ];
  // 榜单前10只含乙、丙；甲封板更早但不在榜，不参与领涨认定
  const lead = TB.findLeader(items, [{ code: '000002' }, { code: '000003' }]);
  ok('只在榜单前10内认定领涨：乙在榜、甲不在榜', lead.code === '000002', lead.text);
  ok('标记为榜单内命中', lead.inRank === true);
  const empty = TB.findLeader(items, [{ code: '999999' }]);
  ok('榜单前10内无昨日涨停 → 不认定、不拿最高板冒充', empty.ok === false && empty.inRank === true, empty.text);
  const approx = TB.findLeader(items);
  ok('榜单缺失时按昨日涨停池近似并明确标注', approx.inRank === false, approx.text);
}

section('4. 周期女王《翻倍个股》一升 / 鱼身鱼尾');
{
  ok('10日涨102% = 一升', TB.yisheng({ code: 'a', ret10: 102.2 }).doubled === true);
  ok('10日涨45% = 鱼身（可介入）',
    TB.yisheng({ code: 'a', ret10: 45 }).zone === 'body' && TB.yisheng({ code: 'a', ret10: 45 }).zoneOk === true);
  ok('10日涨85% = 鱼尾（规避）',
    TB.yisheng({ code: 'a', ret10: 85 }).zone === 'tail' && TB.yisheng({ code: 'a', ret10: 85 }).zoneOk === false);
  ok('10日涨10% = 鱼头（刺多）', TB.yisheng({ code: 'a', ret10: 10 }).zone === 'head');
}

section('5. 庄主《超短择时》空仓红线');
{
  const whistle = TB.emptySignals({ maxBoards: 6, limitDown: 15, limitUp: 50 });
  ok('连板吹哨被识别', whistle.some(x => x.key === 'whistle'), whistle.map(x => x.name).join(','));
  // 2026-12-22 复核：背离要求「地板真的极端」——跌停≥25 家，或跌停/涨停≥30%（涨停≥60 为前提）。
  const diverge = TB.emptySignals({ maxBoards: 3, limitDown: 28, limitUp: 90 });
  ok('情绪背离被识别（跌停 28 / 涨停 90）', diverge.some(x => x.key === 'diverge'), diverge.map(x => x.name).join(','));
  const diverge2 = TB.emptySignals({ maxBoards: 3, limitDown: 45, limitUp: 100 });
  ok('情绪背离被识别（比例 45%）', diverge2.some(x => x.key === 'diverge'));
  // 回归：12-21 真实盘面（涨停 86 / 跌停 10 / 涨跌家数 4387:746）属强势扩散，不能再被判背离
  const noDiverge = TB.emptySignals({ maxBoards: 4, limitDown: 10, limitUp: 86 });
  ok('涨停 86 + 跌停 10 不判背离（旧阈值 8 家误杀）', !noDiverge.some(x => x.key === 'diverge'),
    noDiverge.map(x => x.name).join(','));
  const noDiverge2 = TB.emptySignals({ maxBoards: 4, limitDown: 20, limitUp: 140 });
  ok('涨停 140 + 跌停 20 不判背离（比例 14%）', !noDiverge2.some(x => x.key === 'diverge'));
  const space = TB.emptySignals({ maxBoards: 3, limitDown: 2, limitUp: 50 },
    { prevLeader: { code: 'x', name: '旧龙', lbc: 5 }, prevLeaderAlive: false });
  ok('被动空间板被识别', space.some(x => x.key === 'spaceboard'));
  const phase = TB.emptySignals({ maxBoards: 4, limitDown: 2, limitUp: 60 }, { phase: 'retreat' });
  ok('退潮期直接禁手', phase.some(x => x.key === 'phase'));
  const calm = TB.emptySignals({ maxBoards: 4, limitDown: 1, limitUp: 70, brokenRate: 15 });
  ok('情绪正常时无红线', calm.length === 0, '命中 ' + calm.length + ' 条');
}

section('6. 周期女王《仓随势动》仓位上限');
{
  ok('确认攻击 = 7成', TB.positionLimit('confirm').pct === 70);
  ok('运化 = 3成', TB.positionLimit('yunhua').pct === 30);
  ok('退潮 = 0成', TB.positionLimit('retreat').pct === 0);
  ok('余温 = 0成', TB.positionLimit('yuwin').pct === 0);
  ok('切割 = 0成', TB.positionLimit('cut').pct === 0);
  ok('冰点 = 5%', TB.positionLimit('ice').pct === 5);
  ok('阶段不明按最保守', TB.positionLimit(null).pct === 10);
}

section('7. 庄主《龙首阴战法》高度硬上限');
{
  ok('6连板 = 一票否决', TB.heightLimit({ lbc: 6 }).blocked === true);
  ok('5连板 = 不否决但提示', TB.heightLimit({ lbc: 5 }).blocked === false && !!TB.heightLimit({ lbc: 5 }).text);
  ok('3连板 = 无限制', TB.heightLimit({ lbc: 3 }).blocked === false && !TB.heightLimit({ lbc: 3 }).text);
}

section('8. 庄主《如何推演预判》一字板定进攻方向');
{
  const items = [
    { code: '1', name: '甲', sector: 'A', gap: 9.9, aucPrice: 11, limitUp: 11 },
    { code: '2', name: '乙', sector: 'A', gap: 7.5, aucPrice: 10.75, limitUp: 11 },
    { code: '3', name: '丙', sector: 'B', gap: 1.0, aucPrice: 10.1, limitUp: 11 },
  ];
  const d = TB.attackDirection(items);
  ok('进攻方向 = 一字/高开最集中的板块', d.sector === 'A' && d.count === 2, d.text);
  const none = TB.attackDirection([{ code: '3', name: '丙', sector: 'B', gap: 1.0, aucPrice: 10.1, limitUp: 11 }]);
  ok('无高开个股 = 无进攻方向', none.ok === false);
}

/* ============ 2. 竞价引擎真实数据回归 ============ */
section('9. 竞价引擎 v3.2 · 真实样本回归');
const samplePath = path.join(ROOT, 'data', '_auction_sample.json');
if (!fs.existsSync(samplePath)) {
  console.log('  ⚠ 样本不存在，跳过真实数据回归');
} else {
  const raw = JSON.parse(fs.readFileSync(samplePath, 'utf8'));
  const data = raw.data || raw;

  // 构造周期结果（模拟 confirm 阶段）
  const cyc = CYCLE.judgeCycle(
    { date: '2026-11-30', limitUp: 100, broken: 15, limitDown: 3, brokenRate: 13, maxBoards: 6, multiBoards: 12, sealRatio: 90, iceStreak: 0 },
    [
      { date: '2026-11-27', limitUp: 95, broken: 18, limitDown: 4, brokenRate: 16, maxBoards: 6, multiBoards: 11, sealRatio: 90, iceStreak: 0 },
      { date: '2026-11-30', limitUp: 100, broken: 15, limitDown: 3, brokenRate: 13, maxBoards: 6, multiBoards: 12, sealRatio: 90, iceStreak: 0 },
    ], { prevPhase: 'confirm' }
  );

  const built = AUCTION.build(data, { holdings: [], watchlist: [] }, cyc);
  const all = built.all;

  ok('样本全部参与打分', all.length > 100, all.length + ' 只');
  ok('返回教材上下文：领涨', !!built.meta.leader && built.meta.leader.ok, built.meta.leader && built.meta.leader.text);
  ok('返回教材上下文：进攻方向', !!built.meta.direction);
  ok('返回教材上下文：空仓红线数组', Array.isArray(built.verdict.emptyHits));
  ok('返回仓位上限口径', !!built.verdict.posText, built.verdict.posText);

  // buyable 区间统一性：所有 buyable 的 gap 必须在 3~5
  const buyables = all.filter(x => x.buyable);
  const badGap = buyables.filter(x => x.gap < 3 || x.gap > 5);
  ok('buyable 的高开全部落在 3%~5%（与执行器口径统一）',
    badGap.length === 0, buyables.length + ' 只可买，越界 ' + badGap.length + ' 只');

  // 5板以上不得可买
  const tall = all.filter(x => x.lbc >= 6);
  ok('6板以上全部不可买（庄主《龙首阴战法》）',
    tall.length === 0 || tall.every(x => !x.buyable), tall.length + ' 只 ≥6板');

  // 预期差字段落到每只票
  ok('每只票都带超预期判定',
    all.every(x => x.expectation && x.expectation.text), '');
  ok('每只票都带三要素共振',
    all.every(x => x.resonance && x.resonance.text), '');

  // 超预期的票应该排在前面
  const over = all.filter(x => x.expectation && x.expectation.key === 'over');
  ok('存在超预期标的', over.length > 0, over.length + ' 只');

  // 与执行器口径一致性：buyable 的票过一遍 AO.judge 应为 order
  const AO = require(path.join(ROOT, 'js', 'auction_order.js'));
  const execOk = buyables.filter(x => AO.judge({
    code: x.code, name: x.name, grade: x.grade, score: x.score, buyable: x.buyable,
    label: x.label, gap: x.gap, buy: x.buy, stop: x.stop, lu: x.lu, preClose: x.preClose,
    ystatus: x.ystatus, lbc: x.lbc, amRatio: x.amRatio,
  }, {}).act === 'order');
  ok('所有可买票经执行器判定仍是「可下单」',
    execOk.length === buyables.length, execOk.length + '/' + buyables.length);
}

/* ============ 3. 小冰实盘周期控仓 ============ */
section('10. 小冰实盘 · 周期阶段控仓');
{
  const mkSignal = () => ({
    picks: [{
      code: '600001', name: '测试股', grade: 'S', score: 90, label: '强中强',
      gap: 4, buy: 10, stop: 9.65, lu: 11, preClose: 9.62,
      lbc: 2, ystatus: 'limit_up', amRatio: 8, amountYi: 10,
      buyable: true,
    }]
  });
  const quotes = { '600001': { price: 10, open: 10, limitUp: 11, preClose: 9.62 } };
  const when = new Date('2026-12-01T09:35:00');

  function runBuy(phase) {
    const acct = { capital: 100000, cash: 100000, positions: [], trades: [] };
    return PS.tick(acct, mkSignal(), quotes, { now: when, date: '2026-12-01', capital: 100000, phase: phase });
  }

  const confirmBuy = runBuy('confirm');
  const bought = confirmBuy.actions.filter(a => a.type === 'buy');
  ok('确认攻击期可以买入', bought.length === 1, bought.length + ' 笔');
  ok('买入记录带周期依据', !!bought[0] && !!bought[0].cycle, bought[0] && bought[0].cycle);
  ok('买入记录带教材依据快照', !!bought[0] && !!bought[0].basis);

  const retreatBuy = runBuy('retreat');
  ok('退潮期不买入（教材：退潮空仓）',
    retreatBuy.actions.filter(a => a.type === 'buy').length === 0,
    retreatBuy.actions.map(a => a.reason || '').join(' | ').slice(0, 80));
  ok('退潮期给出跳过原因',
    retreatBuy.actions.some(a => a.type === 'skip' && /空仓|不开新仓/.test(a.reason || '')));

  const yunhuaBuy = runBuy('yunhua');
  const yb = yunhuaBuy.actions.filter(a => a.type === 'buy');
  ok('运化期可以买入但仓位受限', yb.length === 1,
    yb.length ? '金额 ' + yb[0].amount + '（总仓上限 30%）' : '未买');

  const iceBuy = runBuy('ice');
  ok('冰点期几乎不加仓',
    iceBuy.actions.filter(a => a.type === 'buy').length === 0
    || iceBuy.actions.filter(a => a.type === 'buy')[0].amount <= 100000 * 0.05 + 1,
    '冰点上限 5%');

  // 无阶段传入 → 按最保守处理，不能满仓
  const noPhase = runBuy(null);
  const np = noPhase.actions.filter(a => a.type === 'buy');
  ok('未接入阶段时按最保守（≤1成）',
    np.length === 0 || np[0].amount <= 100000 * 0.10 + 1,
    np.length ? '金额 ' + np[0].amount : '未买');

  // 单票上限：S级 20% 但确认攻击单票上限 40% → 实际取 20%
  ok('单票仓位不超过阶段上限',
    yb.length === 0 || yb[0].amount <= 100000 * 0.30 + 1, '');
}

/* ============ 汇总 ============ */
console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
console.log(' 通过 ' + pass + ' 项，失败 ' + fail + ' 项');
console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
process.exit(fail ? 1 : 0);
