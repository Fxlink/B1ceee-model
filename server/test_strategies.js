// 三套单战法模块单测：node server/test_strategies.js
const path = require('path');
const ROOT = path.join(__dirname, '..');
const SB = require(path.join(ROOT, 'js', 'strategybase.js'));
const ZZ = require(path.join(ROOT, 'js', 'zhuangzhu.js'));
const ZQ = require(path.join(ROOT, 'js', 'zqnvwang.js'));
const LX = require(path.join(ROOT, 'js', 'lxs.js'));

let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; } else { fail++; console.log('FAIL:', msg); } }

const mk = (o) => Object.assign({
  code: '600000', name: '测试票', gap: 4.0, lbc: 1, score: 30, grade: 'D',
  amountYi: 10, floatMvYi: 80, turnover: 8, breakCount: 2, buyable: true, label: '',
  preClose: 10, openPrice: 10.4
}, o || {});

const ctx = { cycle: { phase: 'confirm', name: '确认攻击' }, maxBoards: 5, teamGap: 0 };

// ---- 底座否决 ----
ok(SB.vetoes(mk({ code: '300001' }), ctx).some(v => v.id === 'board'), '创业板应被主板铁律拦下');
ok(SB.vetoes(mk({ amountYi: 3 }), ctx).some(v => v.id === 'amountLow'), '成交额 <5 亿应否决');
ok(SB.vetoes(mk({ amountYi: 25 }), ctx).some(v => v.id === 'amountHigh'), '成交额 >20 亿应否决');
ok(SB.vetoes(mk({ amountYi: null }), ctx).some(v => v.id === 'amountUnknown'), '缺成交额应判无法确认');
ok(SB.vetoes(mk(), { teamGap: 2 }).some(v => v.id === 'teamGap'), '梯队空 2 档应否决');
ok(SB.vetoes(mk({ turnover: 32 }), ctx).some(v => v.id === 'turnover'), '换手 30% 应否决');
ok(SB.vetoes(mk({ floatMvYi: 20 }), ctx).some(v => v.id === 'floatMv'), '市值 ≤50 亿应否决（20 亿）');
ok(SB.vetoes(mk({ floatMvYi: 45 }), ctx).some(v => v.id === 'floatMv'), '市值 ≤50 亿应否决（45 亿，原 35 亿线漏掉的档）');
ok(!SB.vetoes(mk({ floatMvYi: 60 }), ctx).some(v => v.id === 'floatMv'), '市值 60 亿不否决');
ok(SB.vetoes(mk({ label: '一字板', buyable: false }), ctx).some(v => v.id === 'unbuyable'), '一字板应判买不到');
ok(SB.vetoes(mk({ gap: 9.8, buyable: false }), ctx).some(v => v.id === 'unbuyable'), '秒板应判买不到');
ok(SB.vetoes(mk(), ctx).length === 0, '干净票应零否决');

// ---- 加分项 ----
const b = SB.bonus(mk({ grade: 'S', breakCount: 3, gap: 4.5 }), ctx);
ok(b.some(x => x.id === 'gradeS') && b.some(x => x.id === 'openCount'), 'S 级与开板应加分');
ok(SB.buyRange(mk()) && SB.buyRange(mk()).to > SB.buyRange(mk()).from, '买点区间应有上下沿');

// ---- 庄主 ----
ok(ZZ.evaluate(mk({ gap: 2.5 }), ctx).vetoes.some(v => v.id === 'gap'), '庄主：高开<3% 不接');
ok(ZZ.evaluate(mk({ gap: 6, lbc: 2 }), ctx).vetoes.some(v => v.id === 'gap'), '庄主：连板高开>5% 不接');
ok(ZZ.evaluate(mk({ gap: 7.5, lbc: 1 }), ctx).vetoes.some(v => v.id === 'gap'), '庄主：首板高开>7% 不接');
const zzFirst6 = ZZ.evaluate(mk({ gap: 6, lbc: 1 }), ctx);
ok(zzFirst6.pass === true, '庄主：首板 1进2 高开 6% 应通过（教材 3–7%）');
ok(zzFirst6.plan.buy && zzFirst6.plan.buy.to === 10.7, '庄主：首板买点上限放到昨收+7%（不被 5% 压住）');
ok(ZZ.evaluate(mk({ gap: 6, lbc: 1, buyable: false }), ctx).pass === true, '庄主：首板 6% 不被执行器 buyable=false 误判成买不到');
ok(ZZ.evaluate(mk({ lbc: 4 }), ctx).vetoes.some(v => v.id === 'lbc'), '庄主：4 板高位不接');
ok(ZZ.evaluate(mk({ lbc: 0 }), ctx).vetoes.some(v => v.id === 'lbc'), '庄主：昨日未涨停不接');
const zz = ZZ.evaluate(mk({ gap: 4 }), ctx);
ok(zz.pass === true, '庄主：3–5% + 首板应通过');
ok(zz.plan.positionPct === 30 && /收盘确认/.test(zz.plan.stop), '庄主：3 成仓 + 收盘确认止损');
ok(/D2/.test(zz.plan.sell), '庄主：T+1 次日收盘卖');
ok(zz.manual.some(m => m.id === 'sector'), '庄主：板块需人工确认应提示');

const zzPick = ZZ.pick([mk({ gap: 4, name: 'A' }), mk({ gap: 2, name: 'B' })], ctx);
ok(zzPick.passed === 1 && zzPick.main.name === 'A', '庄主：只出达标那只');
ok(ZZ.pick([mk({ gap: 2 })], ctx).empty === true, '庄主：全不达标应空仓');

// ---- 龙行刺：买一高开上限 7%（教材没写上界，按回测调）----
const lx6 = LX.evaluate(mk({ gap: 6, limitUp: 11, amountYi: 8, floatMvYi: 60 }), {});
ok(lx6.plan.buy && lx6.plan.buy.to === 10.7, '龙行刺：首板高开 6% 买点上限放到昨收+7%');
ok(!lx6.vetoes.some(v => v.id === 'unbuyable'), '龙行刺：首板 6% 不被误判买不到');
const lx75 = LX.evaluate(mk({ gap: 7.5, openPrice: 10.75, limitUp: 11, amountYi: 8, floatMvYi: 60 }), {});
ok(lx75.plan.buy && lx75.plan.buy.from === 11 && /回封/.test(lx75.plan.buy.basis), '龙行刺：高开 7.5% 改走回封（涨停价 11）');
ok(/买一不成立/.test(lx75.plan.note || ''), '龙行刺：高开 7.5% 写明买一不成立');

// ---- 周期女王 ----
ok(ZQ.evaluate(mk(), { cycle: { phase: 'retreat' }, maxBoards: 5, teamGap: 0 }).vetoes.some(v => v.id === 'phase'), '女王：退潮期应空仓');
ok(ZQ.evaluate(mk(), { cycle: { phase: 'yuwin' }, maxBoards: 5, teamGap: 0 }).vetoes.some(v => v.id === 'phase'), '女王：余温期应空仓');
ok(ZQ.evaluate(mk(), {}).vetoes.some(v => v.id === 'phase'), '女王：周期未加载应不推');
ok(ZQ.evaluate(mk({ lbc: 2 }), { cycle: { phase: 'confirm' }, maxBoards: 5 }).vetoes.some(v => v.id === 'leader'), '女王：非领涨不做');
const leadSelf = ZQ.evaluate(mk({ lbc: 2 }), { cycle: { phase: 'confirm' }, maxBoards: 5, leader: { ok: true, code: '600000' } });
ok(!leadSelf.vetoes.some(v => v.id === 'leader'), '女王：前交易日领涨本人延续即过领涨闸');
const zq = ZQ.evaluate(mk({ lbc: 5, gap: 4 }), ctx);
ok(zq.pass === true, '女王：确认攻击 + 最高板应通过');
ok(zq.plan.positionPct === 70, '女王：确认攻击 7 成');
ok(ZQ.evaluate(mk({ lbc: 5 }), { cycle: { phase: 'yunhua' }, maxBoards: 5 }).plan.positionPct === 30, '女王：运化 3 成');
const zqPick = ZQ.pick([mk({ code: '600001', name: '领涨', lbc: 5 })], ctx);
ok(zqPick.passed === 1 && /领涨/.test(zqPick.conclusion.text), '女王：结论应点出领涨');

// ---- 龙行刺 ----
const lx1 = LX.evaluate(mk({ lbc: 1 }), ctx);
ok(lx1.pass === true, '龙行刺：首板 + 成交额带 + 市值应通过');
ok(lx1.plan.positionPct === 30 && /4%/.test(lx1.plan.stop), '龙行刺：3 成 + 4% 止损');
ok(/D2/.test(lx1.plan.sell), '龙行刺：T+1 次日卖');
ok(LX.evaluate(mk({ lbc: 2 }), ctx).vetoes.some(v => v.id === 'ladder'), '龙行刺：2 板不做');
ok(LX.evaluate(mk({ lbc: 3 }), ctx).vetoes.some(v => v.id === 'ladder'), '龙行刺：3 板不做');
const lxPick = LX.pick([mk({ code: '600002', name: '首板票', lbc: 1 }), mk({ code: '600003', name: '高标', lbc: 5 })], ctx);
ok(lxPick.passed === 1 && lxPick.main.name === '首板票', '龙行刺：主轨只出首板');
ok(lxPick.strong.length === 1 && lxPick.strong[0].name === '高标', '龙行刺：≥4 板应进强中强支路');
ok(LX.pick([mk({ lbc: 2 })], ctx).empty === true, '龙行刺：2 板全池应空仓');

console.log(`通过 ${pass} / 失败 ${fail}`);
process.exit(fail ? 1 : 0);
