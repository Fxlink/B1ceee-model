/**
 * 尾盘扫板（js/tailboard.js）· 逻辑验证
 * ------------------------------------------------------------------
 * 这个页面在 14:00 后直接决定「扫不扫」，判错一个状态就会让人买进不该买的板。
 * 重点验五件事：
 *   1) 时段：14:00 前不能给「可扫」，14:25-14:35 必须识别成两点半那波
 *   2) 开板 ≥2 次必须放弃 —— 原文「即便最终能封板」也要放弃，这条最容易写错
 *   3) 只有「首封 10 点前 + 14:00 后回封」才算可扫；尾盘新首板只能盯
 *   4) 炸板票不许出现「可扫」，只能是「盯回封」或「放弃」
 *   5) 板块家数=1（独苗）与封单薄要把 scan 降到 watch
 *
 * 运行：node server/test_tailboard.js
 */
const path = require('path');
const TB = require(path.join(__dirname, '..', 'js', 'tailboard.js'));

let pass = 0, fail = 0;
function ok(cond, msg, extra) {
  if (cond) { pass++; console.log('  ✓ ' + msg); }
  else { fail++; console.log('  ✗ ' + msg + (extra === undefined ? '' : '  → 实际 ' + JSON.stringify(extra))); }
}
function eq(a, b, msg) { ok(a === b, msg, a); }

/* ---------- 1. 时段机 ---------- */
console.log('\n[1] phase 时段');

const at = (s) => new Date('2026-11-24T' + s);       // 2026-11-24 是周二

eq(TB.phase(at('08:50:00')).key, 'off', '08:50 未开盘，不扫');
eq(TB.phase(at('10:30:00')).key, 'early', '10:30 早盘，只预览');
eq(TB.phase(at('12:00:00')).key, 'off', '12:00 午间休市');
eq(TB.phase(at('13:40:00')).key, 'early', '13:40 未到点，只预览');
eq(TB.phase(at('14:00:00')).key, 'scan', '14:00 准时开始扫');
eq(TB.phase(at('14:20:00')).key, 'scan', '14:20 仍在扫描');
eq(TB.phase(at('14:25:00')).key, 'half', '14:25 进入两点半这波');
eq(TB.phase(at('14:32:00')).key, 'half', '14:32 两点半窗口内');
eq(TB.phase(at('14:35:00')).key, 'late', '14:35 之后是尾段');
eq(TB.phase(at('14:57:00')).key, 'over', '14:57 截止');
ok(TB.phase(at('14:30:00')).star === true, '两点半窗口要打星（用户说的那一波）');
ok(TB.phase(at('14:10:00')).star === false, '扫描中不打星');
eq(TB.phase(new Date('2026-11-28T14:30:00')).key, 'off', '周六 14:30 休市');

/* ---------- 2. 涨停池：回封板 ---------- */
console.log('\n[2] 涨停池 —— 午后回封板（教材最认的一种）');

const ctx = { sectorCount: { 影视: 4, 机器人: 5, 独苗板块: 1 } };
const zt = (o) => Object.assign({
  pool: 'zt', code: '000001', name: '测试股', price: 10, changePct: 10,
  firstTime: '09:32:00', lastTime: '14:12:00',
  breakCount: 0, turnover: 12, sealFund: 8e7, sector: '影视', lbc: 1,
}, o || {});

// 2a 标准的午后回封：早盘封 → 开过板 → 14 点后重新封上
let r = TB.judge(zt({ breakCount: 1 }), ctx);
eq(r.key, 'scan', '首封 9:32、开板 1 次、14:12 回封 → 可扫');
ok(/错题集/.test(r.basis), '依据要引《错题集》13「下午再打回封板」', r.basis);
ok(r.flags.indexOf('独苗') < 0, '主线板块不该打独苗标');

// 2b 原文硬规则：开板 2 次以上，即便封住了也放弃
r = TB.judge(zt({ breakCount: 2, lastTime: '14:20:00' }), ctx);
eq(r.key, 'drop', '开板 2 次 → 放弃（哪怕现在封着）');
ok(/2 次以上/.test(r.basis), '要引原文「反复开板 2 次以上的，那就放弃」', r.basis);

r = TB.judge(zt({ breakCount: 7, lastTime: '14:50:00', sealFund: 9e8 }), ctx);
eq(r.key, 'drop', '开板 7 次、封单再厚也放弃');
ok(/即便最终能封板/.test(r.basis), '依据要带上「即便最终能封板」这半句', r.basis);

// 2c 换手太低：一字锁死，不是换手板
r = TB.judge(zt({ turnover: 1.8, breakCount: 0, firstTime: '09:25:00', lastTime: '14:10:00' }), ctx);
eq(r.key, 'drop', '换手 1.8% → 不是换手板，放弃');
ok(/换手板/.test(r.basis), '依据要解释「换手板」的定义', r.basis);

// 2d 早就封住、14:00 后没再开过 → 不是买点，是持股
r = TB.judge(zt({ lastTime: '09:44:00', breakCount: 1 }), ctx);
eq(r.key, 'hold', '最后封在 9:44 → 已封·无买点');
ok(/跟随/.test(r.basis), '依据要说清「看到资金的买入才跟随」，封板动作已过', r.basis);

// 2e 尾盘才第一次封（不是回封板）→ 只能盯，不能算可扫
r = TB.judge(zt({ firstTime: '14:31:00', lastTime: '14:31:00', turnover: 9 }), ctx);
eq(r.key, 'watch', '首封就在 14:31 → 尾盘新首板，只能盯');
ok(/10 点以前的板/.test(r.basis), '依据要引 6.2「10 点以后的快速板意义不太大」', r.basis);

/* ---------- 3. 降级：独苗与封单薄 ---------- */
console.log('\n[3] 降级标记');

r = TB.judge(zt({ sector: '独苗板块', breakCount: 1 }), ctx);
eq(r.key, 'watch', '板块只有 1 只 → 可扫降为盯');
ok(r.flags.indexOf('独苗') >= 0, '要打「独苗」标');
ok(r.secN === 1, '板块家数要带上');

r = TB.judge(zt({ breakCount: 1, sealFund: 1.2e7 }), ctx);
eq(r.key, 'watch', '封单 1200 万（<2000 万）→ 降为盯');
ok(r.flags.indexOf('封单薄*') >= 0, '封单薄要带 * （声明这是经验值不是教材）');

r = TB.judge(zt({ breakCount: 1, sealFund: 3e8, sector: '机器人' }), ctx);
eq(r.key, 'scan', '封单 3 亿 + 主线 → 可扫，不打折');

// 板块家数缺失时不能崩，也不能当成独苗
r = TB.judge(zt({ breakCount: 1, sector: '未统计板块' }), ctx);
eq(r.key, 'scan', '板块家数为 0（没统计到）不当作独苗');
eq(r.secN, 0, '没统计到就是 0');

/* ---------- 4. 炸板池：只许盯，不许可扫 ---------- */
console.log('\n[4] 炸板池');

const zb = (o) => {
  const x = Object.assign({
    pool: 'zb', code: '000002', name: '炸板股',
    limitPct: 10, limitPrice: 10, changePct: 8.5,
    firstTime: '09:40:00', breakCount: 1, turnover: 15, sector: '影视',
  }, o || {});
  // 用涨幅和涨停价反推现价，保证「距涨停」是真实算出来的，不是摆设
  x.price = x.limitPrice * (1 + x.changePct / 100) / (1 + x.limitPct / 100);
  return x;
};

r = TB.judge(zb(), ctx);
eq(r.key, 'watch', '炸板、涨 8.5%、开板 1 次 → 盯回封');
ok(r.toLimit > 1 && r.toLimit < 2, '距涨停约 1.4%（主板 10%）', r.toLimit);
ok(/跟随/.test(r.basis), '依据要引「看到资金的买入才跟随」', r.basis);

r = TB.judge(zb({ changePct: 9.9 }), ctx);
eq(r.key, 'watch', '涨 9.9% 快回封 → 仍然只是盯，不是可扫');

r = TB.judge(zb({ changePct: 3.0 }), ctx);
eq(r.key, 'drop', '炸板后只剩 3%（距涨停 6.8%）→ 放弃');
ok(r.toLimit > 6, '距涨停要真的算到 6.8% 左右', r.toLimit);

// 20cm 的票：不能用「涨幅」当门槛
// 创业板涨 9.4% 看起来很高，其实离 20% 涨停还有 9.7%，算不上快回封
r = TB.judge(zb({ limitPct: 20, limitPrice: 12, changePct: 9.4 }), ctx);
eq(r.key, 'drop', '创业板涨 9.4% 但距涨停 9.7% → 放弃（不算回封候选）');
ok(r.toLimit > 9, '20cm 的距涨停要按 20% 算', r.toLimit);

// 同样是 20cm，缩到 2% 以内才是真候选
r = TB.judge(zb({ limitPct: 20, limitPrice: 12, changePct: 17.6, turnover: 18 }), ctx);
eq(r.key, 'watch', '创业板涨 17.6%、距涨停 2% → 盯回封');
ok(r.toLimit <= 2.1, '20cm 距涨停应在 2% 附近', r.toLimit);

r = TB.judge(zb({ changePct: 9.0, turnover: 2.0 }), ctx);
eq(r.key, 'drop', '涨 9% 但换手 2% → 承接不足，放弃');

r = TB.judge(zb({ changePct: 9.5, breakCount: 4 }), ctx);
eq(r.key, 'drop', '开板 4 次的炸板票 → 放弃');

/* ---------- 5. 汇总与结论 ---------- */
console.log('\n[5] analyze / verdict');

const data = {
  time: '14:31:00',
  ztTotal: 3, zbTotal: 2,
  sectorCount: { 影视: 3, 机器人: 4 },
  items: [
    zt({ code: '600001', name: '可扫甲', breakCount: 1, lastTime: '14:10:00', sector: '机器人', sealFund: 5e8 }),
    zt({ code: '600002', name: '可扫乙', breakCount: 0, lastTime: '14:20:00', sector: '影视', sealFund: 3e8, turnover: 20 }),
    zt({ code: '600003', name: '乱板', breakCount: 5, lastTime: '14:25:00' }),
    zb({ code: '000004', name: '盯丙', changePct: 8.8 }),
    zb({ code: '000005', name: '废丁', changePct: 2.0 }),
  ],
};

const a = TB.analyze(data, at('14:31:00'));
eq(a.cnt.scan, 2, '两只可扫');
eq(a.cnt.drop, 2, '两只放弃（乱板 + 废丁）');
eq(a.cnt.watch, 1, '一只盯回封');
eq(a.rows[0].j.key, 'scan', '排序：可扫排最前');
eq(a.rows[a.rows.length - 1].j.key, 'drop', '排序：放弃排最后');
ok(a.v.tone === 'go', '有可扫时结论是红（go）', a.v.tone);
ok(/可扫 2 只/.test(a.v.title), '结论写清可扫几只', a.v.title);

// 没有可扫、只有盯
const onlyWatch = { items: [zb({})], sectorCount: { 影视: 3 } };
const b = TB.analyze(onlyWatch, at('14:31:00'));
eq(b.v.tone, 'wait', '只有盯的时候是琥珀（wait）');
ok(/先别买/.test(b.v.title), '只有盯的时候要说清先别买', b.v.title);

// 全都放弃
const allNo = { items: [zb({ changePct: 1 })], sectorCount: {} };
const c = TB.analyze(allNo, at('14:31:00'));
ok(c.v.tone === 'gray', '全放弃时结论是灰');
ok(/没有可扫/.test(c.v.title), '要明说这一波没有可扫的', c.v.title);

// 14:00 前：结论必须是「还没到 14:00」，不能出现可扫
const early = TB.analyze(data, at('13:40:00'));
ok(/还没到 14:00/.test(early.v.title), '13:40 结论是还没到点', early.v.title);
ok(early.v.tone === 'gray', '未到点用灰，不能用红色诱导下手');

// 空数据不能崩
const empty = TB.analyze({ items: [] }, at('14:31:00'));
ok(/没有数据/.test(empty.v.title), '空池给「没有数据」', empty.v.title);
const nul = TB.analyze(null, at('14:31:00'));
ok(nul && nul.rows && nul.rows.length === 0, 'data 为 null 也不能崩');

/* ---------- 6. 渲染 ---------- */
console.log('\n[6] render 输出');

const host = { innerHTML: '', querySelector: () => null };
TB.render(host, data, at('14:31:00'), {});
const html = host.innerHTML;
ok(html.length > 500, '渲染出了内容');
ok(/尾盘扫板/.test(html), '有标题');
ok(/可扫甲/.test(html), '可扫的票要出现在页面上');
ok(/两点半这波/.test(html), '14:31 要显示两点半这波');
ok(/题集/.test(html) || /回封板/.test(html), '卡片里要带教材依据');
ok(/判定只有 4 条/.test(html), '页脚要列判定依据');
ok(/封单薄\*|不是教材原文/.test(html), '页脚要声明经验值不算教材');
ok(/&lt;2%/.test(html), '页脚里的 < 要转义，不能裸写');

// XSS：小冰名里带尖括号不能原样输出
const xss = { items: [zt({ name: '<img src=x onerror=alert(1)>', breakCount: 1 })], sectorCount: { 影视: 3 } };
const host2 = { innerHTML: '', querySelector: () => null };
TB.render(host2, xss, at('14:31:00'), {});
ok(host2.innerHTML.indexOf('<img src=x') < 0, '小冰名里的 HTML 必须被转义');
ok(/&lt;img/.test(host2.innerHTML), '转义后要能正常显示');

/* ---------- 7. 数据适配（/api/pool 与 /api/tailboard 同形状） ---------- */
console.log('\n[7] fromPool 适配器');

const poolRaw = {
  date: '20261124', time: '14:31:00',
  zt: [
    zt({ code: '600011', name: '涨停甲', breakCount: 1, lastTime: '14:10:00', sector: '影视' }),
    zt({ code: '600012', name: '涨停乙', breakCount: 0, lastTime: '09:40:00', sector: '影视' }),
    zt({ code: '600013', name: '涨停丙', breakCount: 0, lastTime: '10:20:00', sector: '机器人' }),
  ],
  zb: [zb({ code: '000021', name: '炸板甲', sector: '影视' })],
};

const fp = TB.fromPool(poolRaw);
eq(fp.items.length, 4, '涨停 3 + 炸板 1 = 4 条');
eq(fp.items.filter(x => x.pool === 'zt').length, 3, '涨停池打上 zt 标');
eq(fp.items.filter(x => x.pool === 'zb').length, 1, '炸板池打上 zb 标');
eq(fp.sectorCount['影视'], 2, '板块家数只数涨停池：影视 2 只');
eq(fp.sectorCount['机器人'], 1, '机器人 1 只');
ok(!fp.sectorCount['未统计'], '没出现过的板块不瞎造');
eq(fp.ztTotal, 3, '涨停总数');
eq(fp.zbTotal, 1, '炸板总数');

// 炸板票的板块不能算进家数（否则炸了一堆会被当主线）
const onlyZb = { zt: [], zb: [zb({ sector: '炸板板块' }), zb({ sector: '炸板板块' })] };
const fp2 = TB.fromPool(onlyZb);
eq(fp2.items.length, 2, '只有炸板时也能适配');
eq(Object.keys(fp2.sectorCount).length, 0, '炸板的板块不计入家数');

// 直接喂原始池子给 analyze，不该报错，且结果与适配后一致
const a2 = TB.analyze(poolRaw, at('14:31:00'));
const a3 = TB.analyze(fp, at('14:31:00'));
eq(a2.cnt.scan, a3.cnt.scan, 'analyze 直接吃原始池子，可扫数一致');
eq(a2.cnt.hold, a3.cnt.hold, '已封数一致');
eq(a2.rows.length, 4, '4 条都进结果');

// 空池子
const fp3 = TB.fromPool({});
eq(fp3.items.length, 0, '空对象不崩');
eq(fp3.ztTotal, 0, '空对象总数 0');
const fp4 = TB.fromPool(null);
eq(fp4.items.length, 0, 'null 不崩');

/* ---------- 8. 只买主板 ---------- */
console.log('\n[8] 只买主板（账户限制）');

// 板别判定本身
const BOARD = require(path.join(__dirname, '..', 'js', 'board.js'));
eq(BOARD.boardOf('600001'), 'main', '600 沪市主板');
eq(BOARD.boardOf('601188'), 'main', '601 沪市主板（龙江交通）');
eq(BOARD.boardOf('603103'), 'main', '603 沪市主板（横店影视）');
eq(BOARD.boardOf('000026'), 'main', '000 深市主板（飞亚达）');
eq(BOARD.boardOf('002086'), 'main', '002 原中小板，已并入主板（东方海洋）');
eq(BOARD.boardOf('003021'), 'main', '003 深市主板（兆威机电）');
eq(BOARD.boardOf('300829'), 'gem', '300 创业板（金丹科技）');
eq(BOARD.boardOf('301176'), 'gem', '301 创业板（逸豪新材）');
eq(BOARD.boardOf('688585'), 'star', '688 科创板（上纬新材）');
eq(BOARD.boardOf('920001'), 'bj', '920 北交所');
ok(BOARD.isMain('601188') === true, 'isMain 对主板为真');
ok(BOARD.isMain('301176') === false, 'isMain 对创业板为假');

// 判定：非主板必须被划走，不能进任何统计桶
r = TB.judge(zt({ code: '301176', name: '逸豪新材', breakCount: 1 }), ctx);
eq(r.key, 'noboard', '创业板即便符合回封条件也判非主板');
ok(/创业板/.test(r.act), '动作里要说清是创业板', r.act);
ok(/只做主板/.test(r.act), '要说明账户限制', r.act);

r = TB.judge(zt({ code: '688585', name: '上纬新材' }), ctx);
eq(r.key, 'noboard', '科创板同样划走');

// analyze：skipped 单独放，四个桶不含它们
const mixData = {
  items: [
    zt({ code: '600001', name: '主板可扫', breakCount: 1, lastTime: '14:10:00', sector: '机器人', sealFund: 5e8 }),
    zt({ code: '301176', name: '创板甲', breakCount: 1, lastTime: '14:10:00', sector: '机器人' }),
    zt({ code: '688585', name: '科创乙', breakCount: 1, lastTime: '14:10:00', sector: '机器人' }),
    zb({ code: '300829', name: '创板丙', changePct: 9.9 }),
  ],
  sectorCount: { 机器人: 4 },
};
const am = TB.analyze(mixData, at('14:31:00'));
eq(am.skipped.length, 3, '3 只非主板被单独挑出');
eq(am.rows.length, 1, '只剩 1 只主板进判定');
eq(am.cnt.scan, 1, '主板那只是可扫');
eq(am.cnt.drop, 0, '非主板不能被算成「放弃」（会误导成"看过了不好"）');
eq(am.cnt.watch + am.cnt.hold, 0, '非主板不进盯/持有桶');

// 全是非主板时，结论不能说「没有可扫的」（那是误导），要说清是账户限制
const allGem = { items: [zb({ code: '300829', changePct: 9.9 }), zb({ code: '301265', changePct: 9.9 })], sectorCount: {} };
const ag = TB.analyze(allGem, at('14:31:00'));
eq(ag.rows.length, 0, '主板 0 只');
eq(ag.skipped.length, 2, '2 只被滤掉');
ok(/没有数据/.test(ag.v.title) || /没有可扫/.test(ag.v.title), '全滤掉时给中性结论，不能装作有票', ag.v.title);

// 渲染：要有过滤提示
const hostSkip = { innerHTML: '', querySelector: () => null };
TB.render(hostSkip, mixData, at('14:31:00'), {});
ok(/滤掉/.test(hostSkip.innerHTML), '页面要显示「已滤掉 N 只」');
ok(/只买主板/.test(hostSkip.innerHTML), '提示里要写明只买主板');
ok(hostSkip.innerHTML.indexOf('创板甲') < 0, '非主板的票不能出现在页面上');

/* ---------- 汇总 ---------- */
console.log('\n================');
console.log('通过 ' + pass + ' / 失败 ' + fail);
console.log('================');
process.exit(fail ? 1 : 0);
