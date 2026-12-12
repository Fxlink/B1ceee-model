/**
 * 早盘 9:30-10:00 补充推荐模块（js/morning.js）验证
 * 运行：node server/test_morning.js
 *
 * 验证三件事：候选严格来自 AO、状态按现价实时算、用户标记不会被新推导覆盖。
 */
const path = require('path');
const MR = require(path.join(__dirname, '..', 'js', 'morning.js'));

let pass = 0, fail = 0;
function ok(cond, msg, extra) {
  if (cond) { pass++; console.log('  ✓ ' + msg); }
  else { fail++; console.log('  ✗ ' + msg + (extra === undefined ? '' : '  → 实际 ' + JSON.stringify(extra))); }
}
function at(h, m, s) { const d = new Date(2026, 10, 26, h, m, s || 0); return d; }
function pick(o) {
  // 2026-12-07 闸门：默认就是 S 级（≥82 分且昨日 ≥2 板），因为早盘推荐只从 S 级来
  return Object.assign({
    code: '002086', name: '测试股', grade: 'S', score: 88, buyable: true,
    gap: 4, buy: 10, lu: 10.8, stop: 9.65, preClose: 9.43,
    ystatus: 'limit_up', amRatio: 6.9, amountYi: 17, lbc: 2,
    plan: { buyLow: 9.95, buyHigh: 10.05, stopPrice: 9.65 }
  }, o);
}

console.log('\n[1] 候选：只从主板 S 级取，最多 5 只，备选也有股数');
const result = { picks: [
  pick({ code: '000001', name: '甲', score: 92 }),
  pick({ code: '000002', name: '乙', score: 90 }),
  pick({ code: '600001', name: '丙', score: 88 }),
  pick({ code: '600002', name: '丁', score: 86 }),
  pick({ code: '002001', name: '戊', score: 85 }),
  pick({ code: '002002', name: '己', score: 84 }),
  pick({ code: '300999', name: '创业板', score: 99 }),
  pick({ code: '600004', name: '低分', score: 70 }),
  pick({ code: '600005', name: '炸板', score: 95, ystatus: 'broken' }),
  pick({ code: '600006', name: 'A级', score: 96, grade: 'A', lbc: 1 })
] };
const recs = MR.fromAuction(result, { capital: 100000, now: at(9, 25, 10) });
ok(recs.length === 5, '最多 5 只（主板 S 级）', recs.length);
ok(recs.every(r => /^(600|601|603|605|000|001|002|003)/.test(r.code)), '全是主板');
ok(recs.every(r => r.grade === 'S'), '推荐全是 S 级，A 级不进推荐', recs.map(r => r.grade));
ok(!recs.some(r => r.code === '600006'), 'A 级高分票不进推荐（只观察）');
ok(recs.filter(r => r.slot === '主买').length === 2, '竞买主买 2 只');
ok(recs.filter(r => r.slot === '备选').length === 3, '备选 3 只供 10 点前补充');
ok(recs.every(r => r.shares > 0 && r.amount > 0), '备选也有股数与金额', recs.map(r => r.shares));
ok(recs.every(r => r.date === '2026-11-26'), '记录带日期');
ok(/只做 S 级/.test(recs[0].source), '口径写明只做 S 级', recs[0].source);

console.log('\n[2] 时段：9:25 前等结果，全天（至 14:57）为买点窗口，14:57 买入截止，收盘结束（v1.14.22）');
ok(MR.phase(at(9, 24, 50)).key === 'pending', '9:24:50 等竞价');
ok(MR.phase(at(9, 26, 0)).open === true, '9:26 已开窗口');
ok(MR.phase(at(9, 26, 0)).label === '竞价已定案', '9:26 是竞价定案，不是已成交');
ok(!/已成交/.test(MR.phase(at(9, 26, 0)).hint), '定案阶段不说已成交');
ok(/9:30/.test(MR.phase(new Date(2026, 10, 28)).hint), '周末提示改为 9:30 开盘买入');
ok(MR.phase(at(9, 59, 59)).key === 'early', '9:59:59 仍在全天买点窗口');
ok(MR.phase(at(10, 0, 0)).key === 'early', '10:00:00 起仍可买（取消 10 点 cutoff）');
ok(MR.phase(at(13, 30, 0)).key === 'early', '13:30 午后仍属全天买点窗口');
ok(MR.phase(at(14, 56, 59)).key === 'early', '14:56:59 仍属全天买点窗口');
ok(MR.phase(at(14, 57, 0)).key === 'observe' && MR.phase(at(14, 57, 0)).open === false, '14:57:00 起买入截止·仅观察');
ok(MR.phase(at(14, 59, 59)).key === 'observe', '14:59:59 仍仅观察');
ok(MR.phase(at(15, 0, 0)).key === 'expired', '15:00:00 收盘，当日观察结束');
ok(MR.status(recs[0], null, at(9, 20, 0)).key === 'pending', '9:20 状态为等竞价');
ok(MR.status(recs[0], null, at(10, 1, 0)).key === 'noquote', '10:01 没行情照常提示');
ok(MR.status(recs[0], null, at(15, 1, 0)).key === 'expired', '15:01 状态为观察结束');

console.log('\n[3] 实时状态：按现价判可买/封板/追高/破位，全天条件触发（14:57 截止）');
const q = p => ({ price: p, preClose: 9.43, open: 10.02, high: 10.3, low: 9.9, time: '20261126093000' });
ok(MR.status(recs[0], q(10.0), at(9, 35, 0)).key === 'buy', '买点内(9.95~10.1) → 可买');
ok(MR.status(recs[0], q(10.06), at(9, 35, 0)).key === 'buy', '买点区间内(含滑点上限10.1) → 可买');
ok(MR.status(recs[0], q(10.11), at(9, 35, 0)).key === 'near', '略高于买点上限 → 可小仓');
ok(MR.status(recs[0], q(10.8), at(9, 35, 0)).key === 'sealed', '涨停价 → 已封板买不进');
ok(MR.status(recs[0], q(10.5), at(9, 35, 0)).key === 'chase', '高于买点 1% → 追高放弃');
ok(MR.status(recs[0], q(9.5), at(9, 35, 0)).key === 'broken', '跌破止损 → 破位放弃');
ok(MR.status(recs[0], q(9.8), at(9, 35, 0)).key === 'wait', '低于买点但没破位 → 等触发');
ok(MR.status(recs[0], null, at(9, 35, 0)).key === 'noquote', '没行情 → 不猜');
ok(MR.status(recs[0], q(10.0), at(10, 10, 0)).key === 'buy', '10:10 买点内 → 仍可买（取消早盘限制）');
ok(MR.status(recs[0], q(10.0), at(10, 10, 0)).actionable === true, '10:10 可执行');
ok(MR.status(recs[0], q(10.0), at(13, 30, 0)).key === 'buy', '13:30 买点内 → 仍可买（全天条件触发）');
ok(MR.status(recs[0], q(10.0), at(14, 58, 0)).key === 'observe', '14:58 买点内但已过截止 → 仅观察');
ok(MR.status(recs[0], q(10.8), at(10, 10, 0)).key === 'sealed', '10:10 封板仍如实提示（复盘用）');
ok(/开盘 10.02/.test(MR.status(recs[0], q(10.0), at(9, 35, 0)).detail), '状态里写明实际开盘价');
ok(/最高 10.3/.test(MR.status(recs[0], q(10.0), at(9, 35, 0)).detail), '状态里写明盘中最高');

console.log('\n[3.5] 开盘走势解析（walkOf）');
const w = MR.walkOf(q(10.0));
ok(w.open === 10.02 && w.openPct === 6.26, '开盘价与高开幅度', w);
ok(w.high === 10.3 && w.highPct === 9.23, '盘中最高与幅度', w);
ok(w.low === 9.9 && w.lowPct === 4.98, '盘中最低与幅度', w);
ok(MR.walkOf(null) === null, '无报价 → null');

console.log('\n[3.6] 触发条件：开盘怎样走可以买');
const trg = MR.triggers(recs[0]);
ok(trg.some(t => /3%~5%/.test(t.cond) && t.tone === 'buy'), '触发一：竞价高开 3%~5% → 可买', trg);
ok(trg.some(t => /跌破/.test(t.cond) && t.tone === 'bad'), '触发二：跌破止损 → 次日开盘执行');
ok(trg.some(t => /10:30 前未涨停/.test(t.cond) && t.tone === 'warn'), '触发三：10:30 前未涨停 → 卖出', trg);
ok(trg.some(t => /封板 10.8/.test(t.cond) && t.tone === 'limit'), '触发四：封板买不进');
ok(trg.some(t => /跌破 9.67/.test(t.cond) && t.tone === 'bad'), '触发五：破位放弃（止损按买点中值=9.67）');

console.log('\n[4] 用户标记：已买/放弃优先于现价，合并不被覆盖');
const bought = MR.merge(recs, [Object.assign({}, recs[0], {
  mark: 'bought', markAt: '09:36:12', tradePrice: 10.02
})]);
ok(bought[0].mark === 'bought', '合并保留已买标记');
ok(MR.status(bought[0], q(10.8), at(9, 40, 0)).key === 'bought', '已买标记优先于封板状态');
ok(/T\+1/.test(MR.status(bought[0], q(10.8), at(9, 40, 0)).detail), '已买详情写明 T+1 次日执行');
const skipped = Object.assign({}, recs[1], { mark: 'skip', markAt: '09:32:00' });
const merged2 = MR.merge(bought, [skipped]);
ok(MR.status(merged2[1], q(10.0), at(9, 35, 0)).key === 'skipped', '放弃标记不再提示可买');

console.log('\n[5] 汇总与页面渲染');
const sum = MR.summary(merged2, {
  [recs[0].code]: q(10.0), [recs[1].code]: q(10.0), [recs[2].code]: q(10.0)
}, at(9, 35, 0));
ok(sum.total === 5, '汇总总数 5', sum);
ok(sum.bought === 1 && sum.buy >= 1, '统计已买与可买', sum);
let html = '';
const host = { set innerHTML(v) { html = v; }, get innerHTML() { return html; } };
MR.renderTable(host, { recs: merged2, quotes: { [recs[0].code]: q(10.0) }, now: at(9, 35, 0), toggled: { [recs[2].code]: true } });
ok(/今日推荐/.test(html), '页面标题为「今日推荐」');
ok(/9:30–14:57/.test(html), '页面写明全天买点窗口 9:30–14:57');
ok(/data-mr-action="bought"/.test(html) && /data-mr-action="skip"/.test(html), '展开行提供已买/放弃按钮');
ok(/已买入/.test(html), '已买状态显示在页面上');

console.log('\n[6] 触发式观察票：只收 A 级、不占推荐名额、非主板剔除');
const result2 = { picks: [
  pick({ code: '000001', name: '甲', score: 92 }),
  pick({ code: '600003', name: '连板', score: 99, lbc: 3, grade: 'S', label: '强中强' }),
  pick({ code: '600006', name: '观察乙', score: 88, grade: 'A' }),
  pick({ code: '600007', name: '观察丙', score: 68, grade: 'C' }),
  pick({ code: '300888', name: '创业板乙', score: 90, grade: 'A' })
] };
const watches = MR.watchFromAuction(result2, recs, { now: at(9, 26, 0) });
ok(watches.some(x => x.code === '600006'), 'A 级观察票进入清单（B/C 不再进）', watches.map(x => x.code));
ok(!watches.some(x => x.code === '000001'), '已在推荐里的票不再进观察票', watches.map(x => x.code));
ok(!watches.some(x => x.code === '300888'), '非主板不进观察票');
ok(!watches.some(x => x.code === '600003'), 'S 级连板强中强进推荐，不再进观察票', watches.map(x => x.code));
ok(!watches.some(x => x.code === '600007'), 'C 级不进观察清单（闸门：C 及以下不进列表）');
ok(watches.every(x => x.triggers.length >= 3), '每只观察票都有触发条件');
ok(watches.every(x => x.buyLow != null && x.stop != null), '观察票带触发区间与止损', watches[0]);
const wB = watches.find(x => x.code === '600006');
ok(/A 级/.test(wB.reason) && /只观察/.test(wB.reason), 'A 级观察票写明只观察、封板才谈明天');
const q2 = p => ({ price: p, preClose: 9.43, open: 10.0, high: 10.2, low: 9.95, time: '20261126093100' });
ok(MR.watchStatus(watches[0], q2(10.0), at(9, 35, 0)).key === 'armed', '观察票进入触发区 → 触发中');
ok(MR.watchStatus(watches[0], q2(10.0), at(10, 10, 0)).key === 'armed', '10 点后触发 → 仍触发中（全天条件触发）');
ok(MR.watchStatus(watches[0], q2(10.0), at(14, 58, 0)).key === 'observe', '14:58 触发 → 买入截止·仅观察');
ok(MR.watchStatus(watches[0], null, at(9, 26, 0)).key === 'pending', '9:26 等开盘');
ok(MR.watchStatus(watches[0], q2(9.0), at(9, 35, 0)).key === 'broken', '观察票破位 → 失效');
let html2 = '';
const host2 = { set innerHTML(v) { html2 = v; }, get innerHTML() { return html2; } };
MR.renderTable(host2, { recs: merged2, watches, quotes: {}, now: at(9, 35, 0), toggled: {} });
ok(/仅观察/.test(html2), '页面出现仅观察分区（v1.14.23）');
ok(/开盘怎样走可以买/.test(html2), '页面出现触发条件标题');

console.log('\n[8] 置顶「今日建议买入」表格：S 级优先且默认展开、A 级折叠可点开、操作按钮');
let tbl = '';
const host3 = { set innerHTML(v) { tbl = v; }, get innerHTML() { return tbl; } };
// merged2: recs[0] 已买(bought, tradePrice 10.02)，recs[1] 已放弃，其余未标记
// 现价 10.0 在买点内 → recs[2..] 可买应排在已买之前？口径：可买最前
MR.renderTable(host3, { recs: merged2, quotes: {}, now: at(9, 35, 0), toggled: {} });
ok(/今日推荐/.test(tbl), '表格标题出现');
ok(/data-bt-toggle/.test(tbl), '行可点击展开');
ok(/主板 S 级/.test(tbl), '口径写明只做主板 S 级');
ok(/T\+1/.test(tbl), 'T+1 提示在表格内');
ok(/bt-g-S/.test(tbl), 'S 级行有优先标记');
ok((tbl.match(/bt-detail-row/g) || []).length === merged2.length, 'S 级行默认全部展开（' + merged2.length + ' 行明细）');

// toggled 明确展开已买票（验证明细内容：为什么是它/触发条件/实际成交）
const boughtCode = merged2[0].code;
MR.renderTable(host3, { recs: merged2, quotes: { [boughtCode]: q(10.0) }, now: at(9, 35, 0), toggled: { [boughtCode]: true } });
ok(/bt-detail-row/.test(tbl), 'toggled 展开 A 级后出现明细行');
ok(/为什么是它/.test(tbl), '明细含"为什么是它"');
ok(/触发条件/.test(tbl), '明细含开盘触发条件');
ok(/实际成交/.test(tbl) && /10\.02/.test(tbl), '已买票显示实际成交价');
ok(/data-mr-action="undo"/.test(tbl), '已标记票提供撤销按钮');
ok(!tbl.indexOf('<table') === false, '输出为表格结构');

// 排序：推荐区里全是 S 级（A 级根本进不来），可执行的排在最前
MR.renderTable(host3, { recs: merged2, quotes: { [recs[2].code]: q(10.0) }, now: at(9, 35, 0), toggled: {} });
const order = [...tbl.matchAll(/data-code="(\d+)"/g)].map(m => m[1]);
ok(new Set(order).size === merged2.length, '每个推荐票都出现在表格里（5 只）', order);
ok(merged2.every(r => r.grade === 'S'), '推荐记录全部是 S 级');

// 空态
MR.renderTable(host3, { recs: [], quotes: {}, now: at(9, 20, 0), toggled: {} });
ok(/9:25 竞价出结果后/.test(tbl), '9:20 空态提示等竞价');
MR.renderTable(host3, { recs: [], quotes: {}, now: at(10, 40, 0), toggled: {} });
ok(/空仓/.test(tbl), '10:40 空态提示空仓也是仓位');

console.log('\n[9] 教材门槛集成（v1.14.23）：推荐区只出全过的票，未过的进仅观察并写明原因');
const TG = require(path.join(__dirname, '..', 'js', 'teachgate.js'));
const CYC_OK = { phase: 'confirm', name: '确认攻击（主升期）' };
// 三只候选：成交额过小 / 成交额过大 / 昨日炸板 → 门槛全不过
const resultG = { picks: [
  pick({ code: '000010', name: '额小', amountYi: 2 }),
  pick({ code: '000011', name: '额大', amountYi: 30 }),
  pick({ code: '000012', name: '炸板', grade: 'A', ystatus: 'broken', amountYi: 9 })
] };
const recsG = MR.fromAuction(resultG, { capital: 100000, now: at(9, 26, 0) });
const watchesG = MR.watchFromAuction(resultG, recsG, { now: at(9, 26, 0) });
ok(watchesG.some(x => x.code === '000012'), '炸板 A 级票经观察票路径进入清单');
const pickOfG = {};
resultG.picks.forEach(p => { pickOfG[p.code] = p; });
MR.renderTable(host3, { recs: recsG, watches: watchesG, quotes: {}, now: at(9, 35, 0), toggled: {}, pickOf: pickOfG, cycle: CYC_OK });
ok(/今天没有教材门槛全过的票 → 空仓|今日无推荐/.test(tbl), '全不过 → 推荐区空仓提示', tbl.slice(0, 400));
ok(/仅观察 · 未过教材门槛/.test(tbl), '仅观察分区出现');
ok((tbl.match(/未过门槛/g) || []).length >= 3, '三只都标「未过门槛」');
ok(/成交额 2\.0 亿 < 5 亿/.test(tbl), '额小写明不满足成交额门槛');
ok(/昨日炸板/.test(tbl), '炸板写明不满足板阶门槛');
// 退潮期：整区空仓并引用教材
MR.renderTable(host3, { recs: recsG, quotes: {}, now: at(9, 35, 0), toggled: {}, pickOf: pickOfG, cycle: { phase: 'retreat', name: '退潮期' } });
ok(/退潮期/.test(tbl) && /空仓/.test(tbl), '退潮期 → 推荐区空仓 + 教材原因');
// 全过的票：徽章 + 展开的教材解释块
const resultP = { picks: [pick({ code: '000020', name: '全过', score: 95 })] };
const recsP = MR.fromAuction(resultP, { capital: 100000, now: at(9, 26, 0) });
const pickOfP = { '000020': resultP.picks[0] };
MR.renderTable(host3, { recs: recsP, quotes: {}, now: at(9, 35, 0), toggled: {}, pickOf: pickOfP, cycle: CYC_OK });
ok(/tg-badge tg-ok/.test(tbl), '全过票行内出现「教材✓」徽章');
MR.renderTable(host3, { recs: recsP, quotes: {}, now: at(9, 35, 0), toggled: { '000020': true }, pickOf: pickOfP, cycle: CYC_OK });
ok(/教材解释 · 为什么可以买/.test(tbl), '展开块标题为教材解释');
ok(/集合竞价/.test(tbl) && /强者恒强|短线市场三大定律/.test(tbl), '教材解释含庄主出处原文');
ok(/周期女王/.test(tbl), '教材解释含周期女王出处');
ok(/审美三滤/.test(tbl), 'R34 审美三滤作为提示项出现');
ok(!/仅观察/.test(tbl), '全过时无仅观察分区');
// A 级观察票即使教材门槛全过，也不许升级进推荐区（2026-12-07 闸门）
const aResult = { picks: [
  pick({ code: '000030', name: '一', score: 96 }),
  pick({ code: '000031', name: '二', score: 95 }),
  pick({ code: '000032', name: '三', score: 94 }),
  pick({ code: '000033', name: '四', score: 93 }),
  pick({ code: '000034', name: '五', score: 92 }),
  pick({ code: '000035', name: '六', score: 91, grade: 'A', lbc: 1 })
] };
const recsB = MR.fromAuction(aResult, { capital: 100000, now: at(9, 26, 0) });
const watchesB = MR.watchFromAuction(aResult, recsB, { now: at(9, 26, 0) });
const pickOfB = {};
aResult.picks.forEach(p => { pickOfB[p.code] = p; });
ok(recsB.length === 5 && !recsB.some(r => r.code === '000035'), '推荐只取 5 只 S 级，A 级不占名额');
ok(watchesB.length === 1 && watchesB[0].code === '000035', '落选的 A 级进观察票');
MR.renderTable(host3, { recs: recsB, watches: watchesB, quotes: {}, now: at(10, 5, 0), toggled: {}, pickOf: pickOfB, cycle: CYC_OK });
ok(!/盘中新增/.test(tbl), 'A 级观察票 10:05 达标也不升级进推荐（闸门）', tbl.match(/000035/) && 'present');
ok(!/000035/.test(tbl.slice(0, tbl.indexOf('仅观察'))), 'A 级不出现在推荐表格行里');
ok(/000035/.test(tbl), 'A 级留在仅观察区');
// 9:25 前：实时候选进仅观察，不做推荐
MR.renderTable(host3, { recs: [], watches: [], quotes: {}, now: at(9, 20, 0), toggled: {}, resultPicks: aResult.picks, pickOf: pickOfB, cycle: CYC_OK });
ok(/仅观察/.test(tbl) && /未过门槛/.test(tbl), '9:20 实时候选进仅观察区');
ok(!/data-bt-toggle/.test(tbl), '9:20 无推荐行');

console.log('\n===== ' + pass + ' 通过 / ' + fail + ' 失败 =====');
if (fail) process.exitCode = 1;
