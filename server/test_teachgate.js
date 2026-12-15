/**
 * 教材门槛（js/teachgate.js）验证
 * 运行：node server/test_teachgate.js
 *
 * 验证：三系硬门槛逐条判定、unknown 不冒充 ok、教材解释与出处完整性。
 */
const path = require('path');
const TG = require(path.join(__dirname, '..', 'js', 'teachgate.js'));

let pass = 0, fail = 0;
function ok(cond, msg, extra) {
  if (cond) { pass++; console.log('  ✓ ' + msg); }
  else { fail++; console.log('  ✗ ' + msg + (extra === undefined ? '' : '  → 实际 ' + JSON.stringify(extra))); }
}

function pick(o) {
  return Object.assign({
    code: '002086', name: '测试股', grade: 'A', score: 88, buyable: true,
    gap: 4, aucPrice: 10, ystatus: 'limit_up', amountYi: 17, lbc: 1
  }, o);
}
const CYC_OK = { phase: 'confirm', name: '确认攻击（主升期）', position: '5-7 成' };
const CYC_YUN = { phase: 'yunhua', name: '运化攻击（孕育期）' };

console.log('\n[1] 周期门槛（周期女王）');
ok(!TG.evaluate(pick(), { cycle: { phase: 'retreat' } }).pass, '退潮期 → 不过');
ok(!TG.evaluate(pick(), { cycle: { phase: 'yuwin' } }).pass, '余温期 → 不过');
ok(!TG.evaluate(pick(), { cycle: { phase: 'cut' } }).pass, '切割期 → 不过');
ok(!TG.evaluate(pick(), { cycle: { phase: 'ice' } }).pass, '冰点期 → 不过');
ok(TG.evaluate(pick(), { cycle: CYC_OK }).pass, '确认攻击 → 过');
ok(TG.evaluate(pick(), { cycle: CYC_YUN }).pass, '运化攻击 → 过');
const noCyc = TG.evaluate(pick(), { cycle: null });
ok(!noCyc.pass && /周期数据未加载/.test(noCyc.failed[0]), '周期缺失 → 从严不过并写明原因', noCyc.failed);
const retreatWhy = TG.evaluate(pick(), { cycle: { phase: 'retreat' } }).failed[0];
ok(/空仓/.test(retreatWhy), '退潮不过原因引用教材原文', retreatWhy);

console.log('\n[2] 竞价量价门槛（庄主）');
ok(!TG.evaluate(pick({ gap: 6, lbc: 2 }), { cycle: CYC_OK }).pass, '连板高开 6% 超 5% → 不过');
ok(TG.evaluate(pick({ gap: 6, lbc: 1 }), { cycle: CYC_OK }).pass, '首板高开 6% 在 1进2 的 3–7% 内 → 过');
ok(!TG.evaluate(pick({ gap: 7.5, lbc: 1 }), { cycle: CYC_OK }).pass, '首板高开 7.5% 超 7% → 不过');
ok(!TG.evaluate(pick({ gap: 2.5 }), { cycle: CYC_OK }).pass, '高开 2.5% 不足 3% → 不过');
ok(!TG.evaluate(pick({ gap: null }), { cycle: CYC_OK }).pass, '缺高开数据 → 不过');
ok(!TG.evaluate(pick({ label: '一字板' }), { cycle: CYC_OK }).pass, '一字板 → 不过（买不到）');
ok(!TG.evaluate(pick({ score: 70 }), { cycle: CYC_OK }).pass, '评分 70 不足 82 → 不过');
ok(!TG.evaluate(pick({ grade: 'B' }), { cycle: CYC_OK }).pass, 'B 级 → 不过');
ok(TG.evaluate(pick({ gap: 3 }), { cycle: CYC_OK }).pass, '高开 3% 边界（含）→ 过');
ok(TG.evaluate(pick({ gap: 5 }), { cycle: CYC_OK }).pass, '高开 5% 边界（含）→ 过');

console.log('\n[3] 板阶门槛（龙行刺 R18 + 强者恒强）');
ok(TG.evaluate(pick({ lbc: 1, ystatus: 'limit_up' }), { cycle: CYC_OK }).pass, '首板涨停 → 过');
ok(TG.evaluate(pick({ lbc: 3, grade: 'S', ystatus: 'limit_up' }), { cycle: CYC_OK }).pass, 'S 级 3 连板 → 过（强中强）');
ok(!TG.evaluate(pick({ ystatus: 'broken' }), { cycle: CYC_OK }).pass, '昨日炸板 → 不过');
ok(!TG.evaluate(pick({ lbc: 1, ystatus: 'flat' }), { cycle: CYC_OK }).pass, '非涨停 → 不过');
ok(!TG.evaluate(pick({ lbc: null, ystatus: null }), { cycle: CYC_OK }).pass, '板阶数据缺失 → 不过（从严）');

console.log('\n[4] 成交额门槛（R37，v1.14.17 回测确认）');
ok(!TG.evaluate(pick({ amountYi: 3 }), { cycle: CYC_OK }).pass, '3 亿 < 5 亿 → 不过');
ok(!TG.evaluate(pick({ amountYi: 25 }), { cycle: CYC_OK }).pass, '25 亿 > 20 亿 → 不过');
ok(!TG.evaluate(pick({ amountYi: null }), { cycle: CYC_OK }).pass, '缺成交额 → 不过（unknown 不冒充 ok）');
ok(TG.evaluate(pick({ amountYi: 5 }), { cycle: CYC_OK }).pass, '5 亿边界 → 过');
ok(TG.evaluate(pick({ amountYi: 20 }), { cycle: CYC_OK }).pass, '20 亿边界 → 过');

console.log('\n[5] 教材解释：每条通过的门槛都有「为什么可以买」+ 出处');
const g = TG.evaluate(pick({ lbc: 3, grade: 'S' }), { cycle: CYC_OK });
ok(g.pass, '全门槛过 → pass');
ok(g.explain.length === 4, '4 条通过门槛逐条给出解释', g.explain.length);
ok(g.explain.every(x => x.text && x.text.length > 8), '每条解释有具体内容');
ok(g.quotes.length >= 3, '附教材出处（≥3 条）', g.quotes);
ok(g.soft.length === 1 && /审美三滤/.test(g.soft[0].name), 'R34 审美三滤为提示项，不卡门槛');
ok(g.quotes.every(q => TG.QUOTES[q] && TG.QUOTES[q].quote && TG.QUOTES[q].source && TG.QUOTES[q].file), '每个出处都带原文+来源+文件');
ok(TG.badge(g).cls === 'tg-ok', '全过 → 徽章 tg-ok');
ok(TG.badge(TG.evaluate(pick({ gap: 7.5, lbc: 1 }), { cycle: CYC_OK })).cls === 'tg-no', '有不过 → 徽章 tg-no');

console.log('\n[6] 全部不过时 failed 汇总可读');
const bad = TG.evaluate(pick({ gap: 7, amountYi: 2, ystatus: 'broken', score: 60 }), { cycle: { phase: 'retreat' } });
ok(bad.failed.length === 4, '4 条门槛全部给出不过原因', bad.failed.length);
ok(bad.explain.length === 0 && !bad.pass, '无通过项 → 无解释、pass=false');

console.log('\n===== ' + pass + ' 通过 / ' + fail + ' 失败 =====');
if (fail) process.exitCode = 1;
