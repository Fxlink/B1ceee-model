/**
 * 今日买点（js/buypoint.js）· 逻辑验证
 * ------------------------------------------------------------------
 * 这个页面是交易时唯一要看的，判错一个状态就会让人买错或错过。
 * 重点验四件事：
 *   1) 时段判断（9:25 之前绝对不能拿旧数据当买点）
 *   2) 买点区间必须和 auction.js 的 buildPlan 完全一致（两套口径必然打架）
 *   3) 现价 → 动作的状态机每个分支都要有明确动作，不能有"看着办"
 *   4) 结论（买几只 / 空仓 / 买点已过）的判定顺序
 *
 * 运行：node server/test_buypoint.js
 */
const path = require('path');
const BP = require(path.join(__dirname, '..', 'js', 'buypoint.js'));

let pass = 0, fail = 0;
function ok(cond, msg, extra) {
  if (cond) { pass++; console.log('  ✓ ' + msg); }
  else { fail++; console.log('  ✗ ' + msg + (extra === undefined ? '' : '  → 实际 ' + JSON.stringify(extra))); }
}
function eq(a, b, msg) { ok(a === b, msg, a); }

/* ---------- 1. 时段 ---------- */
console.log('\n[1] phase 时段判断');

const at = (s) => new Date('2026-11-24T' + s);       // 2026-11-24 是周二
eq(BP.phase(at('08:50:00')).key, 'pre', '08:50 盘前');
eq(BP.phase(at('09:17:00')).key, 'auction_open', '09:17 竞价可撤单');
eq(BP.phase(at('09:22:00')).key, 'auction_locked', '09:22 竞价锁单中');
eq(BP.phase(at('09:24:45')).key, 'auction_locked', '09:24:45 竞价锁单中（只选股，不是成交窗口）');
eq(BP.phase(at('09:26:00')).key, 'auction_done', '09:26 竞价已定，等 9:30 开盘按开盘价买');
eq(BP.phase(at('09:40:00')).key, 'early', '09:40 开盘买入窗口（9:30-10:30）');
eq(BP.phase(at('10:30:00')).key, 'trade', '10:30 盘中（v1.14.22 起仍属全天条件买入窗口）');
eq(BP.phase(at('12:00:00')).key, 'noon', '12:00 午间休市');
eq(BP.phase(at('13:20:00')).key, 'afternoon', '13:20 午后（条件买入，不再“只卖不买”）');
eq(BP.phase(at('14:50:00')).key, 'afternoon', '14:50 仍属全天买点窗口（至 14:57）');
eq(BP.phase(at('14:58:00')).key, 'tail', '14:58 尾盘收尾（收盘集合竞价，停止开新仓）');
eq(BP.phase(at('15:10:00')).key, 'closed', '15:10 已收盘');
eq(BP.phase(new Date('2026-11-28T10:00:00')).key, 'holiday', '周六休市');

// 三个大阶段（v1.14.22 取消“仅早盘可下单”：买入阶段 9:15–14:57，尾盘收尾 14:57 起）
eq(BP.phase(at('09:22:00')).stage.key, 'buy', '09:22 属竞价选股（买入阶段）');
eq(BP.phase(at('10:00:00')).stage.key, 'buy', '10:00 仍属买入阶段');
eq(BP.phase(at('11:00:00')).stage.key, 'buy', '11:00 全天条件买入窗口内（v1.14.22 起不再进入卖出阶段）');
eq(BP.phase(at('14:50:00')).stage.key, 'buy', '14:50 仍属全天买点窗口');
eq(BP.phase(at('14:58:00')).stage.key, 'sell', '14:58 进入尾盘收尾（停止开新仓）');
eq(BP.phase(at('16:00:00')).stage.key, 'review', '16:00 属盘后复盘');
ok(BP.phase(at('10:30:00')).stage.key === 'buy', '10:30 之后仍可条件触发买入（取消早盘限制）');
ok(BP.phase(at('09:40:00')).stage.key === 'buy' && BP.phase(at('09:40:00')).decisive, '只有 buy 阶段且竞价已定才给买点');

ok(BP.phase(at('09:22:00')).decisive === false, '9:25 之前 decisive=false（不能当买点用）');
ok(BP.phase(at('09:26:00')).decisive === true, '9:25 之后 decisive=true');
ok(BP.phase(at('09:00:00')).live === false, '盘前 live=false（不用高频刷）');
ok(BP.phase(at('10:00:00')).live === true, '盘中 live=true（要高频刷）');
ok(BP.phase(at('12:00:00')).live === false, '午休 live=false');

/* ---------- 2. 买点区间与止损 ---------- */
console.log('\n[2] zone / stopOf 与 buildPlan 同口径');

// 普通情况：开盘价 × 0.995 ~ × 1.01（上限 +1% 容忍 9:30 下单滑点）
let p = { aucPrice: 10, gap: 5, ystatus: 'limit_up', plan: {} };
let z = BP.zone(p);
eq(z.low, 9.95, '普通票买点下限 = 10 × 0.995');
eq(z.high, 10.1, '普通票买点上限 = 10 × 1.01');

// 弱转强：昨日炸板 + 今日高开 ≥2% → 挂 +1%~+3%
p = { aucPrice: 10, gap: 3, ystatus: 'broken', plan: {} };
z = BP.zone(p);
eq(z.low, 10.1, '弱转强买点下限 = 10 × 1.01');
eq(z.high, 10.3, '弱转强买点上限 = 10 × 1.03');

// 优先用 plan 里已算好的数值
p = { aucPrice: 10, gap: 5, ystatus: 'limit_up', plan: { buyLow: 9.9, buyHigh: 10.1, stopPrice: 9.6 } };
z = BP.zone(p);
eq(z.low, 9.9, 'plan.buyLow 优先于重算');
eq(BP.stopOf(p), 9.6, 'plan.stopPrice 优先');

p = { aucPrice: 10, plan: {} };
eq(BP.stopOf(p), 9.65, '无 plan 时止损 = 竞价价 × 0.965');

/* ---------- 3. 状态机 ---------- */
console.log('\n[3] judge 现价 → 动作');

// 竞价已成交这个时点：价格已定，judge 的九状态才有意义。
// 用竞价已定、开盘后任意时点都可以判（v1.14.22 起全天 9:30–14:57 都可条件触发）
const TRADE = { decisive: true, live: true, key: 'auction_done' };
const base = {
  code: '002164', name: '宁波东力', grade: 'S', buyable: true,
  aucPrice: 10, preClose: 9.55, limitUp: 11, gap: 4.7, lbc: 3,
  ystatus: 'limit_up', risks: [], plan: { buyLow: 9.95, buyHigh: 10.1, stopPrice: 9.65, position: '≤20%' },
};
const j = (price, extra) => BP.judge(Object.assign({}, base, extra || {}), price ? { price } : null, TRADE);

let r = j(10.00);
eq(r.key, 'in', '现价 10.00 落在 9.95~10.10 → 就在买点');
eq(r.tone, 'buy', '就在买点 → tone=buy（能买）');
ok(/买/.test(r.action), '动作必须给出具体买法', r.action);

r = j(10.12);
eq(r.key, 'above', '现价 10.12 略高于上限 10.10 → 略高于买点');
eq(r.tone, 'ok', '略高仍可小仓');

r = j(10.30);
eq(r.key, 'chase', '现价 10.30 高出上限 1% 以上 → 已冲高');
eq(r.tone, 'warn', '冲高 → 别追');
ok(/放弃|接棒|最后一棒/.test(r.action), '冲高必须明确说放弃', r.action);

r = j(9.60);
eq(r.key, 'stop', '现价 9.60 低于止损 9.65 → 已破位');
eq(r.tone, 'bad', '破位 → 别买');

r = j(11.00);
eq(r.key, 'limit', '现价 = 涨停价 11 → 已封板');
eq(r.tone, 'limit', '封板 → 买不到');

r = j(9.75);
eq(r.key, 'weak', '现价 9.75 低于竞价价 2%（9.80）→ 走弱');
eq(r.tone, 'bad', '走弱 → 别接');

r = j(9.90);
eq(r.key, 'below', '现价 9.90 在买点下方但没破 2% → 等站回');
eq(r.tone, 'wait', '等站回 → 不是买');
ok(/站回/.test(r.action), '等待也要给明确条件', r.action);

// 竞价没定：不能给买点
r = BP.judge(base, { price: 10 }, { decisive: false, key: 'pre' });
eq(r.key, 'pending', '9:25 之前 → 等竞价，不给买点');

// 没行情
r = BP.judge(base, null, TRADE);
eq(r.key, 'noquote', '没有报价 → 明确说没行情，不能瞎猜');

// 边界：正好等于买点下限 / 上限
eq(j(9.95).key, 'in', '正好等于买点下限算在买点内');
eq(j(10.1).key, 'in', '正好等于买点上限算在买点内');
eq(j(9.65).key, 'stop', '正好等于止损价算破位（含等于）');

// v1.14.22：全天 9:30–14:57 条件触发，盘中/午后/午休不再 offwindow；14:57 收盘集合竞价起 offwindow
['trade', 'noon', 'afternoon'].forEach((k) => {
  const r2 = BP.judge(base, { price: 10.00 }, { decisive: true, live: true, key: k });
  eq(r2.key, 'in', k + ' 时段现价在买点内 → 就在买点（不再 offwindow）');
});
const tailJ = BP.judge(base, { price: 10.00 }, { decisive: true, live: true, key: 'tail' });
eq(tailJ.key, 'offwindow', 'tail（收盘集合竞价）→ 今日买入已截止');
ok(/14:57/.test(tailJ.action), 'offwindow 文案写明 14:57 截止', tailJ.action);

/* ---------- 4. 今日结论 ---------- */
console.log('\n[4] verdict 今日结论');

// 判定放在「竞价已定、开盘后」的时点，全天条件触发；只有 14:57 收盘集合竞价及盘后才 offwindow。
const NOW = at('09:26:00');
const TODAY = '2026-11-24';
const mkR = (picks, over) => Object.assign({
  meta: { auctionDate: TODAY },
  verdict: { heat: 72, title: '可以出手', desc: '情绪在', aCount: picks.filter(x => x.grade === 'S' || x.grade === 'A').length },
  picks: picks,
}, over || {});
const pick = (code, grade, extra) => Object.assign({}, base, { code, name: '票' + code, grade, buyable: true }, extra || {});

// 4a 没数据
eq(BP.verdict(null, {}, NOW).key, 'nodata', '没有竞价数据 → nodata');

// 4b 数据不是今天的（最容易出人命的一条）
let v = BP.verdict(mkR([pick('1', 'A')], { meta: { auctionDate: '2026-11-21' } }), {}, NOW);
eq(v.key, 'stale', '数据日期是 11-21，今天是 11-24 → stale，不能当买点');
ok(/11-21/.test(v.sub), '必须明确写出是哪天的数据', v.sub);

// 4b-2 后端给的是 8 位数字（20261124），必须归一化后比对，否则今天的数据会被判成旧的
eq(BP.normDate('20261124'), '2026-11-24', 'normDate 把 20261124 变成 2026-11-24');
eq(BP.normDate('2026-11-24'), '2026-11-24', '已是标准格式就原样返回');
v = BP.verdict(mkR([pick('1', 'A')], { meta: { auctionDate: '20261124' } }), { '1': { price: 10 } }, NOW);
ok(v.key !== 'stale', '8 位日期格式的当天数据不能被判成 stale', v.key);

// 4b-3 盘前：即使数据是昨天的，也只提示"等 9:25"，不吓人
v = BP.verdict(mkR([pick('1', 'A')], { meta: { auctionDate: '2026-11-21' } }), {}, at('09:05:00'));
eq(v.key, 'pending', '盘前优先给"等 9:25"，而不是 stale');
ok(/11-21/.test(v.sub), '但仍要说清现在看的是哪天的记录', v.sub);

// 4c 竞价还没定
v = BP.verdict(mkR([pick('1', 'A')]), {}, at('09:10:00'));
eq(v.key, 'pending', '盘前 → 等 9:25');

// 4d 没有 S 级
v = BP.verdict(mkR([pick('1', 'B'), pick('2', 'C')], { verdict: { heat: 38, title: '今天空仓', desc: '退潮', aCount: 0 } }), {}, NOW);
eq(v.key, 'empty', '全是 B/C 级 → 空仓');
ok(v.why.length >= 2, '空仓必须给至少两条理由', v.why);

// 4e 有两只 S 级且都在买点里
v = BP.verdict(mkR([pick('002164', 'S'), pick('603990', 'S')]),
  { '002164': { price: 10.00 }, '603990': { price: 10.00 } }, NOW);
eq(v.key, 'buy', '两只都在买点 → buy');
eq(v.count, 2, '能买 2 只');
ok(/2 只/.test(v.title), '标题要直接写买几只', v.title);

// 4f 有票但都冲高了
v = BP.verdict(mkR([pick('002164', 'S')]), { '002164': { price: 10.5 } }, NOW);
eq(v.key, 'over', '都冲过买点 → over（买点已过）');
ok(v.why.some(w => /冲过买点|最后一棒/.test(w)), '要说清是冲高不是别的', v.why);

// 4g 有票但都封板
v = BP.verdict(mkR([pick('002164', 'S')]), { '002164': { price: 11 } }, NOW);
eq(v.key, 'over', '都封板 → over');
ok(v.why.some(w => /封涨停|排队/.test(w)), '要说清是买不到', v.why);

// 4h 一只 S 在买点、一只 A 级（不进买点列） → 只算 1 只
v = BP.verdict(mkR([pick('002164', 'S'), pick('603990', 'A')]),
  { '002164': { price: 10.0 }, '603990': { price: 10.6 } }, NOW);
eq(v.count, 1, '一只在买点一只 A 级 → 只算 1 只');
eq(v.rows.length, 1, 'A 级不进买点明细（只观察，不给挂单价）');

// 4i buyable=false 的票不算买点
v = BP.verdict(mkR([pick('002164', 'S', { buyable: false })]), { '002164': { price: 10 } }, NOW);
eq(v.key, 'empty', '不可成交（一字板等）不算买点');

// 4j B 级不算"现在买"
v = BP.verdict(mkR([pick('002164', 'B')]), { '002164': { price: 10 } }, NOW);
eq(v.key, 'empty', 'B 级要开盘确认，不能进买点');

// 4k 全部取不到现价 → 是取数问题，不能说成"买点已过"（会让人以为真的错过了）
v = BP.verdict(mkR([pick('002164', 'S')]), {}, NOW);
eq(v.key, 'noquote', '一只报价都没有 → noquote，不是 over');
ok(!/错过/.test(v.title), '标题不能说"错过"', v.title);

// 4l 一只冲高、另一只 A 级不参与 → over，只统计 S 级
v = BP.verdict(mkR([pick('002164', 'S'), pick('603990', 'A')]),
  { '002164': { price: 10.6 } }, NOW);
eq(v.key, 'over', 'S 级冲高 → over（A 级不参与判定）');
ok(v.why.some(w => /冲过买点|最后一棒/.test(w)), '要说清是冲高不是别的', v.why);

// 4l2 两只 S：一只冲高、一只取不到价 → over，理由里点名取不到的
v = BP.verdict(mkR([pick('002164', 'S'), pick('603990', 'S')]),
  { '002164': { price: 10.6 } }, NOW);
eq(v.key, 'over', '一只冲高一只无报价 → over');
ok(v.why.some(w => /取不到现价/.test(w)), '理由要点明有票取不到价', v.why);

/* ---------- 5. 仓位换算 ---------- */
console.log('\n[5] sizing 买多少');

let s = BP.sizing(100000, 10, 20);
ok(s.ok && s.shares === 2000, '10 万本金 × 20% ÷ 10 元 = 2000 股', s);
eq(s.cost, 20000, '成本 2 万');

s = BP.sizing(100000, 33.3, 10);
ok(s.ok && s.shares % 100 === 0, '必须是整手（100 股整数倍）', s);
ok(s.cost <= 10000, '不能超过仓位预算', s.cost);

s = BP.sizing(5000, 80, 10);
ok(!s.ok, '本金不够一手 → 明确说不买', s);

eq(BP.pctOf('≤20%'), 20, '从 "≤20%" 取 20');
eq(BP.pctOf('≤10%（高位板轻仓）'), 10, '从带括号的文案里取 10');
eq(BP.pctOf(null, 15), 15, '取不到用默认值');

/* ---------- 6. 教材依据 ---------- */
console.log('\n[6] 依据 · 解析（每条理由都要挂上出处）');

// 6a 理由 → 教材映射
ok(/240 天回测/.test(BP.srcOf('高开 6.0%，正落在最优区间（回测胜率 43%）')), '高开区间标回测，不冒充教材原文（教材没给具体比例）');
ok(/IC \+0\.059/.test(BP.srcOf('昨日开板 5 次，筹码换手充分（回测最优区间）')), '开板次数挂回测 IC 数据');
ok(/庄主《集合竞价》/.test(BP.srcOf('竞价额占昨日成交 6.4%，有资金')) && /DYNAINFO\(15\)/.test(BP.srcOf('竞价额占昨日成交 6.4%，有资金')), '竞价额比例归因庄主《集合竞价》并保留公式分档，不再误标"教材未给"');
ok(/最强板块中的最强个股/.test(BP.srcOf('「汽车零部」昨日 12 只涨停，梯队完整')), '板块梯队引《三大定律》原文「最强板块中的最强个股」');
ok(/往上多挂 1%-3%/.test(BP.srcOf('昨日炸板今日高开 6.9%，弱转强')), '弱转强引教材原文「往上多挂 1%-3%」');
ok(/回测/.test(BP.srcOf('某个没见过的理由')), '映射不到就老实说回测，不编教材');

// 6b 单票解析内容
const BP_PICK = Object.assign({}, base, {
  reasons: ['高开 4.7%，正落在最优区间（回测胜率 43%）', '竞价额占昨日成交 6.4%，有资金'],
  risks: ['竞价换手仅 0.11%，参与度低'],
  plan: { buyLow: 9.95, buyHigh: 10.1, stopPrice: 9.65, position: '≤20%' },
});
let html = BP.basisHtml(BP_PICK, BP.judge(BP_PICK, { price: 10 }, TRADE), 100000);
ok(/为什么是这只票/.test(html), '第一块：为什么是这只票');
ok(/《集合竞价》/.test(html), '引到《集合竞价》原文');
ok(/9\.95~10\.10/.test(html), '买点区间用实际数字：9.95~10.10');
ok(/10\.00 × 0\.965 = 9\.65/.test(html), '止损算式用实际数字：10.00 × 0.965 = 9.65');
ok(/0\.995~1\.01/.test(html), '买点算式写清系数');
ok(/2000/.test(html) || /20 手/.test(html), '仓位换算出具体手数');
ok(/次日开盘/.test(html), '卖点规则写出来（T+1：次日开盘处理）');
ok(!/当日了结/.test(html), 'T+1 下绝对不能出现「当日了结」这种做不到的建议');
ok(/庄主|周期女王/.test(html), '给出对应课程索引（庄主/周期女王）');
ok(!/undefined|NaN/.test(html), '不能出现 undefined / NaN');

// 6c 弱转强的买点算式要换成 +1%~+3%
const WEAK = Object.assign({}, base, {
  ystatus: 'broken', gap: 3, reasons: ['昨日炸板今日高开 3.0%，弱转强'],
  plan: { buyLow: 10.1, buyHigh: 10.3, stopPrice: 9.65, position: '≤10%（试错仓）' },
});
html = BP.basisHtml(WEAK, BP.judge(WEAK, { price: 10.2 }, TRADE), 100000);
ok(/往上 1%-3%|× 1\.01~1\.03/.test(html), '弱转强要按 +1%~+3% 解释，不能套普通公式');
ok(/9 手/.test(html), '弱转强仓位 ≤10%：10 万 × 10% ÷ 10.2 ≈ 900 股（9 手）');

/* ---------- 6d 账户只买主板 ---------- */
console.log('\n[6d] 只买主板（账户约束，不随行情变）');

// 同样是完美买点，创业板/科创板/北交所一律不给买点，且优先级高于时段判断
['300829', '688111', '920001'].forEach((code) => {
  const p = Object.assign({}, base, { code, name: '非主板' + code });
  r = BP.judge(p, { price: 10.00 }, TRADE);
  eq(r.key, 'noboard', code + ' 在任何时段都判 noboard');
  eq(r.tone, 'gray', code + ' 不能出现 buy/ok 色调');
  ok(/只做主板|买不了/.test(r.action), code + ' 要说清是账户限制，不是行情不好', r.action);
});

// 执行清单直接滤掉，不能让"今天买几只"把不能买的算进去
const mixed = {
  meta: { auctionDate: '2026-11-24' },
  verdict: {},
  picks: [
    Object.assign({}, base, { code: '002164', name: '主板票' }),
    Object.assign({}, base, { code: '300829', name: '创板票' }),
    Object.assign({}, base, { code: '688111', name: '科创票' }),
  ],
};
const exec = BP.execPicks(mixed);
eq(exec.length, 1, '3 只候选里只有 1 只主板进执行清单');
eq(exec[0].code, '002164', '留下的必须是主板票');

// 总结论也不能把非主板算成"可买"
const rv = BP.verdict(mixed, { '002164': { price: 10.00 }, '300829': { price: 10.00 }, '688111': { price: 10.00 } }, at('09:26:10'));
eq(rv.rows.length, 1, '结论页只展示 1 只可操作的票');
ok(rv.rows[0].p.code === '002164', '结论页里不能混入非主板票');

/* ---------- 7. 盘后渲染：重复卡片改为一行名单 ---------- */
console.log('\n[7] 盘后不铺重复买点卡');
const host = { innerHTML: '' };
BP.render(host, {
  result: mkR([pick('002164', 'S'), pick('603990', 'A')]),
  quotes: { '002164': { price: 10.00 }, '603990': { price: 10.00 } },
  capital: 100000, now: at('15:10:00'),
});
ok(host.innerHTML.includes('bp-offlist'), '盘后渲染一行名单（bp-offlist）');
ok(!/class="bp-card /.test(host.innerHTML), '盘后不再铺重复个股卡');
ok(/票002164/.test(host.innerHTML) && /票603990/.test(host.innerHTML), '名单仍保留今日选出的票');

BP.render(host, {
  result: mkR([pick('002164', 'S')]),
  quotes: { '002164': { price: 10.00 } },
  capital: 100000, now: at('09:40:00'),
});
ok(/class="bp-card /.test(host.innerHTML), '盘中仍保留可操作的买点卡');
ok(!host.innerHTML.includes('bp-offlist'), '盘中不显示盘后名单');

/* ---------- 汇总 ---------- */
console.log('\n' + '='.repeat(52));
console.log('通过 ' + pass + ' 项，失败 ' + fail + ' 项');
if (fail) { console.log('!! 有失败项，先修完再继续'); process.exit(1); }
console.log('今日买点判定全部通过 ✓');
