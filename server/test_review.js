/**
 * 复盘（js/review.js）· 逻辑验证
 * ------------------------------------------------------------------
 * 复盘最容易犯的错是"事后诸葛亮"和"归因错"。这里重点验：
 *   1) 时态判断：盘中不能当收盘结论，没结算不能说赚亏
 *   2) 每种结局都要挂上真实教材原文或回测数字（不能空着，也不能编）
 *   3) 归因方向要对：高开高但竞价额不足 → 诱多；买点正确却亏 → 不改参数
 *
 * 运行：node server/test_review.js
 */
const path = require('path');
const REVIEW = require(path.join(__dirname, '..', 'js', 'review.js'));

let pass = 0, fail = 0;
function ok(cond, msg, extra) {
  if (cond) { pass++; console.log('  ✓ ' + msg); }
  else { fail++; console.log('  ✗ ' + msg + (extra === undefined ? '' : '  → 实际 ' + JSON.stringify(extra))); }
}
function eq(a, b, msg) { ok(a === b, msg, a); }

const P = (o) => Object.assign({
  code: '002164', name: '宁波东力', grade: 'S', score: 92,
  buy: 10, stop: 9.65, lu: 11, gap: 4.7, amRatio: 6.4, lbc: 2,
}, o || {});

/* ---------- 1. 时态 ---------- */
console.log('\n[1] statusOf 时态');

let st = REVIEW.statusOf(P({ buy: null }), null, null);
eq(st.key, 'pending', '没有买点也没有报价 → pending（9:25 还没到）');

st = REVIEW.statusOf(P(), null, null);
eq(st.key, 'noquote', '有买点但没报价 → noquote（是取数失败，不是没买点）');

st = REVIEW.statusOf(P(), null, { price: 10.2, high: 10.5, low: 9.9 });
eq(st.key, 'open', '盘中在区间内 → open');
ok(Math.abs(st.ret - 2.0) < 0.01, '浮盈按买入价算：10.2/10-1 = +2%', st.ret);

st = REVIEW.statusOf(P(), null, { price: 11, high: 11, low: 10.1 });
eq(st.key, 'open_limit', '现价=涨停价 → open_limit');

st = REVIEW.statusOf(P(), null, { price: 10.4, high: 11, low: 10.1 });
eq(st.key, 'open_touch', '最高摸到涨停 → open_touch');

st = REVIEW.statusOf(P(), null, { price: 9.8, high: 10.1, low: 9.6 });
eq(st.key, 'open_broke', '最低跌破止损 9.65 → open_broke');

// 已结算优先于实时报价（收盘后拿结算口径，不拿盘中价）
st = REVIEW.statusOf(P(), { ret: -3.55, exitType: 'stop', hitStop: true, high: 10.2, low: 9.6, close: 9.7 }, { price: 12 });
eq(st.key, 'settled_stop', '有结算结果时以结算为准，不被实时价覆盖');
eq(st.ret, -3.55, '收益取结算值');

st = REVIEW.statusOf(P(), { ret: 9.8, sealLu: true, exitType: 'seal→nextOpen', close: 11, high: 11, low: 10.2 });
eq(st.key, 'settled_seal', '封住涨停 → settled_seal');

st = REVIEW.statusOf(P(), { ret: 3.2, touchLu: true, sealLu: false, exitType: 'touch', close: 10.5, high: 11, low: 10 });
eq(st.key, 'settled_touch', '触板未封 → settled_touch');

st = REVIEW.statusOf(P(), { ret: 0.5, hitStop: false, touchLu: false, sealLu: false, exitType: 'close', close: 10.05, high: 10.3, low: 9.9 });
eq(st.key, 'settled_close', '没触板没止损 → settled_close');

/* ---------- 2. 教材依据必须齐全 ---------- */
console.log('\n[2] 每种结局都有教材依据');

// noquote 是技术故障不是策略结论，不要求引教材，单独验
const KEYS = ['settled_seal', 'settled_touch', 'settled_stop', 'settled_close',
  'open_limit', 'open_touch', 'open_broke', 'open', 'pending'];
ok(/买入价\/止损价不受影响/.test(REVIEW.LESSON.noquote.s), 'noquote 要说清"价格已定死，不受影响"');
KEYS.forEach(k => {
  const L = REVIEW.LESSON[k];
  ok(L && L.t && L.d && L.s, '结局 ' + k + ' 有标题/解释/出处');
  ok(/《|回测/.test(L.s), '结局 ' + k + ' 的出处必须引教材或回测', L.s);
});

ok(/《集合竞价》/.test(REVIEW.LESSON.settled_touch.s), '触板未封引到《集合竞价》原文');
ok(/T\+1 回测/.test(REVIEW.LESSON.settled_close.s) && /不适用于本账户/.test(REVIEW.LESSON.settled_close.s), '复盘改用 T+1 口径，明示旧 T+0 的 +0.49% 不适用');
ok(/-2\.5%~-4\.5%/.test(REVIEW.LESSON.settled_stop.s), '止损引回测区间');

/* ---------- 3. 亏损归因 ---------- */
console.log('\n[3] blameOf 亏在哪');

let b = REVIEW.blameOf(P({ gap: 7.5, amRatio: 1.2 }), { key: 'settled_stop', ret: -3.6 });
ok(b && /诱多/.test(b.t), '高开 7.5% 但竞价额只 1.2% → 判为诱多', b && b.t);
ok(/≥4%/.test(b.s), '诱多归因要引教材 4% 门槛');

b = REVIEW.blameOf(P({ gap: 4.7, amRatio: 8 }), { key: 'settled_stop', ret: -3.6 });
ok(b && /买点没错/.test(b.t), '高开 4.7% 在最优区间却亏 → 判为承接不足，不改参数', b && b.t);

b = REVIEW.blameOf(P({ gap: 4.7 }), { key: 'settled_stop', ret: 5 });
eq(b, null, '赚钱不归因');

b = REVIEW.blameOf(P({ gap: 2 }), { key: 'open', ret: -1 });
eq(b, null, '盘中未结算不归因');

/* ---------- 4. 一天的复盘 ---------- */
console.log('\n[4] buildDay 汇总');

const SIG = {
  date: '2026-11-24', at: '2026-11-24 09:25:12', late: false, heat: 84, level: 'go',
  title: '可以出手', desc: '情绪在',
  picks: [
    P({ code: 'A1', name: '甲', grade: 'S', buy: 10, stop: 9.65, lu: 11 }),
    P({ code: 'A2', name: '乙', grade: 'A', buy: 20, stop: 19.3, lu: 22 }),
    P({ code: 'A3', name: '丙', grade: 'A', buy: 30, stop: 28.95, lu: 33 }),
  ],
};
const RES = [
  { date: '2026-11-24', code: 'A1', ret: 9.8, sealLu: true, exitType: 'seal→nextOpen', close: 11, high: 11, low: 10.2 },
  { date: '2026-11-24', code: 'A2', ret: -3.65, hitStop: true, exitType: 'stop', close: 19.2, high: 20.5, low: 19.1 },
  { date: '2026-11-24', code: 'A3', ret: 2.1, exitType: 'close', close: 30.6, high: 31, low: 29.9 },
];

let day = REVIEW.buildDay(SIG, RES, {}, new Date('2026-11-24T15:10:00'));
eq(day.stats.n, 3, '选出 3 只');
eq(day.stats.settled, 3, '3 只都已结算');
eq(day.stats.win, 2, '2 只赚钱');
eq(day.stats.lose, 1, '1 只亏钱');
eq(day.stats.winRate, 66.7, '胜率 66.7%');
ok(day.stats.avg > 2.7 && day.stats.avg < 2.8, '平均 (9.8-3.65+2.1)/3 = 2.75%', day.stats.avg);
ok(day.done, '全部结算 → done=true');

// 盘中：只有实时价，不能算胜率
day = REVIEW.buildDay(SIG, [], { A1: { price: 10.5, high: 10.8, low: 10 }, A2: { price: 20.2, high: 20.5, low: 20 } }, new Date('2026-11-24T10:30:00'));
eq(day.stats.settled, 0, '盘中 0 只已结算');
eq(day.stats.winRate, null, '盘中不给胜率（样本不足）');
ok(!day.done, '盘中 done=false');

// 样本不足时要说"不下结论"
ok(day.notes.some(n => /样本不足/.test(n.t)), '盘中/样本少时明确写"不下结论"', day.notes.map(n => n.t));

// 多笔亏损 + 高情绪分 → 要指出情绪分的滞后性
const SIG2 = Object.assign({}, SIG, { picks: SIG.picks });
const RES2 = [
  { date: '2026-11-24', code: 'A1', ret: -3.65, hitStop: true, exitType: 'stop', close: 9.6, high: 10.1, low: 9.5 },
  { date: '2026-11-24', code: 'A2', ret: -3.65, hitStop: true, exitType: 'stop', close: 19, high: 20, low: 19 },
  { date: '2026-11-24', code: 'A3', ret: 1.2, exitType: 'close', close: 30.6, high: 31, low: 29.9 },
];
const day2 = REVIEW.buildDay(SIG2, RES2, {}, new Date('2026-11-24T15:10:00'));
ok(day2.notes.some(n => /情绪分/.test(n.t)), '高情绪分但结果负 → 提示情绪分有滞后性', day2.notes.map(n => n.t));
ok(day2.notes.some(n => /破位比例/.test(n.t)), '大面积破位 → 提示先看指数', day2.notes.map(n => n.t));

// 没有当天记录
eq(REVIEW.buildDay(null, [], {}), null, '没有当天信号 → null（页面显示空态）');

/* ---------- 5. 渲染 ---------- */
console.log('\n[5] render 输出');

const host = { innerHTML: '' };
REVIEW.render(host, { signal: SIG, results: RES, quotes: {} });
let html = host.innerHTML;
ok(/今日复盘/.test(html), '有标题');
ok(/66\.7%/.test(html), '显示胜率 66.7%');
ok(/封住涨停/.test(html), '封板的票有对应教材解释');
ok(/触发止损/.test(html), '止损的票有对应教材解释');
ok(!/undefined|NaN|\[object/.test(html), '不能出现 undefined / NaN / [object]');
ok((html.match(/class="rv-row /g) || []).length === 3, '3 只票各一行');

host.innerHTML = '';
REVIEW.render(host, { signal: null, results: [], quotes: {} });
ok(/还没有记录/.test(host.innerHTML), '无记录时给空态提示，不报错');

/* ---------- 汇总 ---------- */
console.log('\n' + '='.repeat(52));
console.log('通过 ' + pass + ' 项，失败 ' + fail + ' 项');
if (fail) { console.log('!! 有失败项，先修完再继续'); process.exit(1); }
console.log('复盘判定全部通过 ✓');
