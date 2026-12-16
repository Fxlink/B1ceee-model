/**
 * test_lxs.js —— 龙行刺《龙头猎手交易体系》细则引擎 回归测试
 * 校验目标：
 *   1) 每条细则的判定口径与教材原文一致；
 *   2) 与本机 T+1 回测同向的（连板高度、量能≥5亿）才给加权；
 *   3) 被回测证伪的（流通市值≤35亿、剔除成交额>3亿、价格≤15）只做提示，不否决；
 *   4) 一票否决类（昨日一字、6板以上）确实拦得住。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const sb = { console, Math, JSON, Number, String, Array, Object, Date, Boolean, RegExp,
  isFinite, isNaN, parseFloat, parseInt };
sb.window = sb; sb.self = sb;
vm.createContext(sb);
['textbook.js', 'textbook_lxs.js', 'board.js', 'auction.js', 'cycle.js'].forEach(f => {
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', f), 'utf8'), sb, { filename: f });
});
const LXS = sb.LXS;
const AUCTION = sb.AUCTION;

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name + (extra ? '  → ' + extra : '')); }
  else { fail++; console.log('  ❌ ' + name + (extra ? '  → ' + extra : '')); }
}
function section(t) { console.log('\n━━━ ' + t + ' ━━━'); }

section('1. 连板高度加权（龙行刺《2期第1课》· 回测同向）');
{
  ok('4 板权重最高(+12)', LXS.heightWeight({ lbc: 4 }).weight === 12);
  ok('3 板 +8', LXS.heightWeight({ lbc: 3 }).weight === 8);
  ok('2 板 +5', LXS.heightWeight({ lbc: 2 }).weight === 5);
  ok('首板 +2', LXS.heightWeight({ lbc: 1 }).weight === 2);
  ok('无板 0 分', LXS.heightWeight({ lbc: 0 }).weight === 0);
  ok('≥4 板文案带回测依据', /t=4\.04/.test(LXS.heightWeight({ lbc: 4 }).text));
}

section('2. 量能加权（教材方向与本机相反 → 按本机执行）');
{
  ok('5~10 亿给 +6', LXS.amountWeight({ amount: 5.5e8 }).weight === 6);
  ok('5 亿整也给 +6', LXS.amountWeight({ amount: 5e8 }).weight === 6);
  ok('2 亿不给分', LXS.amountWeight({ amount: 2e8 }).weight === 0);
  ok('20 亿不给分（≥10亿反而回落）', LXS.amountWeight({ amount: 20e8 }).weight === 0);
  ok('文案标注与教材方向相反', /教材方向与本机数据相反/.test(LXS.amountWeight({ amount: 5e8 }).backtest));
}

section('3. 选股漏斗体检（被证伪 → 只提示不否决）');
{
  const big = LXS.funnel({ aucPrice: 28, floatMv: 120e8, amount: 12e8, sealedAuction: false });
  ok('高价/大市值/大成交额 → 命中 3 项', big.hit.length === 3, big.hit.join('、'));
  ok('漏斗不产生否决结论', /只做提示|不作为否决|不影响是否可买/.test(big.text), big.text);
  const okRow = LXS.funnel({ aucPrice: 9, floatMv: 20e8, amount: 2e8, sealedAuction: false });
  ok('全过的票提示「漏斗全过」', /七项全过/.test(okRow.text), okRow.text);
  ok('「剔除成交额>3亿」标注为本机证伪',
    okRow.steps.find(s => s.key === 'amount').note.includes('方向相反'));
}

section('4. 高度警戒（庄主一票否决 + 龙行刺压制位提示）');
{
  ok('6 板一票否决', LXS.heightGuard({ lbc: 6 }).blocked === true);
  ok('5 板只提示不否决', LXS.heightGuard({ lbc: 5 }).blocked === false
    && /5 进 6/.test(LXS.heightGuard({ lbc: 5 }).text));
  ok('3 板无限制', LXS.heightGuard({ lbc: 3 }).text === '');
}

section('5. 分歧节点 → 预期高度');
{
  ok('首板分歧 → 5~7 板', LXS.heightExpect(1, 1).lo === 5 && LXS.heightExpect(1, 1).hi === 7);
  ok('三板分歧 → 6~8 板', LXS.heightExpect(3, 3).lo === 6 && LXS.heightExpect(3, 3).hi === 8);
  ok('四五板分歧 → 7 板以上', LXS.heightExpect(4, 4).lo === 7);
}

section('6. 指数×题材四象限');
{
  ok('指数涨×题材共振', LXS.quadrant(true, true).key === 'up_resonance');
  ok('指数涨×题材萎靡', LXS.quadrant(true, false).key === 'up_slack');
  ok('指数跌×题材发酵', LXS.quadrant(false, true).key === 'down_ferment');
  const d = LXS.quadrant(false, false);
  ok('指数跌×题材萎靡 = 空仓最优', d.key === 'down_slack' && d.empty === true, d.act);
  ok('数据不足时不替你假设', LXS.quadrant(null, true).ok === false);
}

section('7. 龙头五阶段仓位');
{
  ok('确认期 7 成', LXS.dragonPhase('confirm').pct === 70);
  ok('混沌期 3 成', LXS.dragonPhase('chaos').pct === 30);
  ok('高潮期 3 成（清后排）', LXS.dragonPhase('climax').pct === 30);
  ok('阶段不明按最保守', LXS.dragonPhase(null).pct === 10);
}

section('8. 情绪转折信号（天地板/地天板）');
{
  const t = LXS.turnSignal({ limitDown: 12, maxBoards: 3, limitUp: 60 }, { limitDown: 4 });
  ok('跌停翻倍 → 识别天地板', t.hits.some(h => h.key === 'tiandiban'), t.text.slice(0, 60));
  const w = LXS.turnSignal({ limitDown: 2, maxBoards: 5, limitUp: 70, broken: 8 }, { limitDown: 2 });
  ok('高位+低炸板 → 识别回暖', w.hits.some(h => h.key === 'warm'));
}

section('9. 竞价三步验证（龙行刺《1期第10课》）');
{
  const items = [
    { code: '1', name: '甲', ystatus: 'limit_up', lbc: 5, gap: 10 },
    { code: '2', name: '乙', ystatus: 'limit_up', lbc: 4, gap: 9.9 },
    { code: '3', name: '丙', ystatus: 'broken', lbc: 2, gap: 0 },
  ];
  const v = LXS.auctionVerify(items);
  ok('最高板+次高板一字、断板股平开 → 情绪强势', v.strong === true, v.text.slice(0, 70));
  ok('识别最高板与次高板', v.top.name === '甲' && v.second.name === '乙');
  const bad = LXS.auctionVerify([
    { code: '1', name: '甲', ystatus: 'limit_up', lbc: 5, gap: 3 },
    { code: '2', name: '乙', ystatus: 'broken', lbc: 2, gap: -7 },
    { code: '3', name: '丙', ystatus: 'broken', lbc: 1, gap: -6 },
  ]);
  ok('最高板非一字 + 核按钮 → 情绪偏差', bad.weak === true, bad.text.slice(0, 70));
  ok('统计核按钮数量', bad.kernelCount === 2);
}

section('10. 昨日一字 → 今日竞价否决');
{
  ok('昨日一字被拦', LXS.oneWordRule({ sealedAuction: true }).blocked === true);
  ok('昨日换手板不拦', LXS.oneWordRule({ sealedAuction: false }).blocked === false);
}

section('11. 引擎层：昨日一字的票 buyable=false');
{
  const base = {
    code: '600519', name: '测试', aucPrice: 10.5, preClose: 10, gap: 5, limitUp: 11,
    amRatio: 10, ystatus: 'limit_up', lbc: 2, amount: 3e8, floatMv: 30e8, sealedAuction: false,
  };
  const normal = AUCTION.scoreItem(base, { mode: 'replay' });
  const oneWord = AUCTION.scoreItem(Object.assign({}, base, { sealedAuction: true }), { mode: 'replay' });
  ok('正常票可买', normal.buyable === true, 'score ' + normal.score + ' ' + normal.grade);
  ok('昨日一字的票不可买', oneWord.buyable === false);
  ok('并在风险里说明原因', /一字/.test((oneWord.risks || []).join(' ')));
  ok('连板高度写入 lxs 字段', !!oneWord.lxs && !!oneWord.lxs.height);
  ok('漏斗体检写入 lxs 字段', !!oneWord.lxs && !!oneWord.lxs.funnel);
}

section('12. 引擎层：漏斗证伪项不改变可买性');
{
  const it = {
    code: '600001', name: '大市值高价', aucPrice: 30, preClose: 28.5, gap: 5, limitUp: 31.4,
    amRatio: 10, ystatus: 'limit_up', lbc: 2, amount: 15e8, floatMv: 200e8, sealedAuction: false,
  };
  const sc = AUCTION.scoreItem(it, { mode: 'replay' });
  ok('流通200亿/价30元/成交15亿 → 仍然可买（只提示不否决）', sc.buyable === true,
    'score ' + sc.score + ' ' + sc.grade);
  ok('风险/理由里给出教材漏斗提示', /漏斗/.test((sc.reasons || []).join(' ') + (sc.risks || []).join(' ')));
}

console.log('\n12b. 量能/昨日一字字段的数据有效性（v2.3.41）');
{
  const base = {
    code: '600519', name: '测试', aucPrice: 10.5, preClose: 10, gap: 4, limitUp: 11,
    amRatio: 6, ystatus: 'limit_up', lbc: 1, amount: 3e8, floatMv: 30e8,
  };
  // 竞价额占比 242% 是收盘后取到全天成交的脏值：必须判无效、不计分
  const dirty = AUCTION.scoreItem(Object.assign({}, base, { amRatio: 242, aucTurn: 300 }), { mode: 'live' });
  ok('amRatio 242% 判脏数据', /无效|全天/.test((dirty.risks || []).join(' ')), (dirty.risks || []).join('|').slice(0, 80));
  ok('脏数据不打抢筹加分', !(dirty.reasons || []).some(r => /抢筹/.test(r)));
  // 服务端已置 amValid=false 并给 null：前端不显示、但不当成「没人抢」扣分
  const nulled = AUCTION.scoreItem(Object.assign({}, base, { amRatio: null, amValid: false, auctionValid: false }), { mode: 'live' });
  ok('amValid=false 时提示不计分', /无效|全天/.test((nulled.risks || []).join(' ')));
  ok('amValid=false 不误判没人抢', !(nulled.risks || []).some(r => /没人抢/.test(r)));
  // 真竞价时段（9:15~9:30）数据可信：正常给抢筹分
  const valid = AUCTION.scoreItem(Object.assign({}, base, { amRatio: 6, amValid: true, auctionValid: true }), { mode: 'live' });
  ok('竞价时段 6% → 有资金加分', (valid.reasons || []).some(r => /有资金/.test(r)), (valid.reasons || []).join('|').slice(0, 60));
  // 昨日一字：新字段 prevOneWord 与旧字段 sealedAuction 等价
  ok('prevOneWord 别名生效', LXS.oneWordRule({ prevOneWord: true }).blocked === true);
  ok('昨日一字写明封板时间证据', /09:25/.test(LXS.oneWordRule({ prevOneWord: true, prevSealTime: '09:25:00' }).text));
}

console.log('\n12c. 板块类规则 R38 / R44（v2.3.64，只提示不改可否买）');
{
  const it2 = { sector: '电力', sectorCount: 5, lbc: 2 };
  const r38ok = LXS.sectorRules(it2, {});
  ok('板块合力：同板块涨停 5 家 → hit', r38ok.r38 && r38ok.r38.hit === true);
  ok('板块合力文案', r38ok.texts.some(t => /板块合力 R38/.test(t.text)));
  const r38bad = LXS.sectorRules({ sector: '电力', sectorCount: 1, lbc: 2 }, {});
  ok('接力票+同板块仅 1 家 → 缺合力提示', r38bad.texts.some(t => /缺板块合力/.test(t.text) && t.level === 'risk'));
  const r44 = LXS.sectorRules({ sector: '电力', sectorCount: 2, lbc: 1 }, { '电力': 3 });
  ok('板块负反馈：同板块 3 家跌停 → hit', r44.r44 && r44.r44.hit === true);
  ok('R44 文案', r44.texts.some(t => /板块负反馈 R44/.test(t.text) && t.level === 'risk'));
  const noData = LXS.sectorRules({ sector: '电力', sectorCount: 2, lbc: 1 }, null);
  ok('缺 sectorDt → 不判 R44', noData.r44 === null);
  const noSec = LXS.sectorRules({ sector: null, sectorCount: 0 }, { '电力': 1 });
  ok('缺板块归属 → 不判', noSec.r38 === null && noSec.r44 === null && noSec.texts.length === 0);
  // 端到端：scoreItem 收到 ctx.sectorDt，提示进 risks，但 buyable 不变
  const base = {
    code: '600519', name: '测试', aucPrice: 10.5, preClose: 10, gap: 4, limitUp: 11,
    amRatio: 10, ystatus: 'limit_up', lbc: 2, amount: 6e8, floatMv: 30e8, sealedAuction: false,
    sector: '电力', sectorCount: 4,
  };
  const a = AUCTION.scoreItem(base, { mode: 'replay', sectorDt: {} });
  const b = AUCTION.scoreItem(base, { mode: 'replay', sectorDt: { '电力': 2 } });
  ok('R44 进风险列表', (b.risks || []).some(x => /R44/.test(x)));
  ok('R44 不改变分数与可否买', a.score === b.score && a.buyable === b.buyable);
}

console.log('\n12d. 预期基准 R39 无板块带动 → 平开/低开（v2.3.65，只提示不改分）');
{
  const hi = LXS.sectorRules({ sector: '电力', sectorCount: 1, lbc: 2, gap: 5 }, {});
  ok('R39 无板块带动 + 高开 5% → 不按超预期算',
    hi.r39 && hi.r39.mode === 'not_over' && hi.texts.some(t => /不按超预期算/.test(t.text) && t.level === 'risk'));
  const norm = LXS.sectorRules({ sector: '电力', sectorCount: 1, lbc: 2, gap: -1 }, {});
  ok('R39 无板块带动 + 小幅低开 1% → 属正常预期',
    norm.r39 && norm.r39.mode === 'normal' && norm.texts.some(t => /属正常预期/.test(t.text)));
  const low = LXS.sectorRules({ sector: '电力', sectorCount: 2, lbc: 3, gap: -4 }, {});
  ok('R39 无板块带动 + 深低开 4% → 低于正常预期', low.r39 && low.r39.mode === 'below');
  const none = LXS.sectorRules({ sector: '电力', sectorCount: 3, lbc: 2, gap: 5 }, {});
  ok('R39 有板块合力（≥3 家）→ 不触发', none.r39 === null);
  const fb = LXS.sectorRules({ sector: '电力', sectorCount: 1, lbc: 1, gap: 5 }, {});
  ok('R39 首板（lbc=1）→ 不触发', fb.r39 === null);
  const miss = LXS.sectorRules({ sector: '电力', lbc: 2, gap: 5 }, {});
  ok('R39 缺 sectorCount → 不判', miss.r39 === null && !miss.texts.some(t => /R39/.test(t.text)));
  const base = {
    code: '600519', name: '测试', aucPrice: 10.5, preClose: 10, gap: 4, limitUp: 11,
    amRatio: 10, ystatus: 'limit_up', lbc: 2, amount: 6e8, floatMv: 30e8, sealedAuction: false,
    sector: '电力', sectorCount: 1,
  };
  const a = AUCTION.scoreItem(base, { mode: 'replay', sectorDt: {} });
  ok('R39 提示进 risks（端到端）', (a.risks || []).some(x => /R39/.test(x)));
  ok('R39 只提示：lxs.sector.r39 落盘', !!(a.lxs && a.lxs.sector && a.lxs.sector.r39));
}

console.log('\n13. 买一高开上限 7%（教材没写上界，按回测调）—— 见 test_strategies.js');

console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
console.log(' 通过 ' + pass + ' 项，失败 ' + fail + ' 项');
console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
process.exit(fail ? 1 : 0);
