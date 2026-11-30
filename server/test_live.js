/**
 * 实盘日志（js/live.js）· 逻辑验证
 * ------------------------------------------------------------------
 * 重点验三件事，错一件整个胜率就是假的：
 *   1) 结算口径必须和 server/backtest_auction.js 完全一致（否则和回测比没意义）
 *   2) 封板票「次日补结算」的修正行要覆盖原行，不能算成两笔
 *   3) 每日 1 只 × 20% 仓的复利和回撤算法
 *
 * 运行：node server/test_live.js
 */
const path = require('path');
const LIVE = require(path.join(__dirname, '..', 'js', 'live.js'));

let pass = 0, fail = 0;
function ok(cond, msg, extra) {
  if (cond) { pass++; console.log('  ✓ ' + msg); }
  else { fail++; console.log('  ✗ ' + msg + (extra === undefined ? '' : '  → 实际 ' + JSON.stringify(extra))); }
}
function near(a, b, tol) { return a != null && Math.abs(a - b) <= (tol || 0.02); }

/* ---------- 1. 结算口径 ---------- */
console.log('\n[1] settleTrade —— A 股 T+1（买入当日不可卖）');

// 1a 当日破止损：T+1 下卖不出去，只能记账 + 等次日
let s = LIVE.settleTrade({ buy: 10, stop: 9.65, lu: 11 },
  { open: 10.2, high: 10.4, low: 9.6, close: 9.8 }, null);
ok(s.dayStop === true, '当日最低 9.6 破止损 9.65 → 记 dayStop（预警用）');
ok(s.exitType === 'wait_next' && s.ret === null, '但当日不能卖，这笔必须等次日');
ok(s.needNext === true, '标记 needNext，次日开盘补结算');

// 1b 同一笔，次日跳空低开到 9.4
s = LIVE.settleTrade({ buy: 10, stop: 9.65, lu: 11 },
  { open: 10.2, high: 10.4, low: 9.6, close: 9.8 }, { open: 9.4 });
ok(s.exitType === 't1_open', '按次日开盘价卖', s.exitType);
ok(near(s.ret, -6.15), '9.4/10 = -6% - 0.15% = -6.15%', s.ret);
ok(s.gapThrough === true, '开盘已低于止损 → 标记跳空穿过（挂在 9.65 等不到）');

// 1c 次日高开兑现
s = LIVE.settleTrade({ buy: 10, stop: 9.65, lu: 11 },
  { open: 10.2, high: 10.4, low: 10.0, close: 10.3 }, { open: 10.8 });
ok(near(s.ret, 7.85), '10.8/10 = +8% - 0.15% = +7.85%', s.ret);
ok(s.needNext === false && s.gapThrough === false, '有次日数据就不再等');

// 1d 一字板，次日继续高开
s = LIVE.settleTrade({ buy: 11, stop: 10.62, lu: 11 },
  { open: 11, high: 11, low: 11, close: 11 }, { open: 12.1 });
ok(s.sealLu && near(s.ret, 9.85), '一字板 → 次日 12.1 = +10% - 0.15% = +9.85%', s.ret);

// 1e 当日封住涨停但还没有次日数据 → 一律等次日，不再按当日收盘结算
s = LIVE.settleTrade({ buy: 10, stop: 9.65, lu: 11 },
  { open: 10.2, high: 11, low: 10.1, close: 11 }, null);
ok(s.sealLu && s.touchLu, '收在涨停价 → 判封板');
ok(s.exitType === 'wait_next' && s.needNext === true, '封板同样要等次日，当日不结算');

// 1f 旧 T+0 口径仍可调用：只用于和历史记录对账
s = LIVE.settleTrade({ buy: 10, stop: 9.65, lu: 11 },
  { open: 10.2, high: 10.4, low: 9.6, close: 9.8 }, null, { mode: 't0' });
ok(s.exitType === 'stop' && near(s.ret, -3.65), 't0 兼容口径：止损 -3.65%', s.ret);

// 1g 先砸后拉再封板：T+1 下没有「砸破就止损走人」这回事
s = LIVE.settleTrade({ buy: 4.12, stop: 3.98, lu: 4.13 },
  { open: 4.12, high: 4.13, low: 3.97, close: 4.13 }, { open: 4.2 });
ok(s.dayStop === true, '当日确实破过损（先砸）');
ok(s.exitType === 't1_open' && near(s.exitPx, 4.2), '但只能次日卖，按 4.2 成交', s.exitPx);

/* ---------- 2. 统计与去重 ---------- */
console.log('\n[2] 统计 + 修正行覆盖');

const results = [
  { date: '2026-11-24', code: '600001', grade: 'S', rank: 1, ret: 9.85, retReal: 9.35 },
  { date: '2026-11-24', code: '600002', grade: 'A', rank: 2, ret: -3.65, retReal: -4.13 },
  { date: '2026-11-25', code: '600003', grade: 'A', rank: 1, ret: 1.85, retReal: 1.35 },
];
let st = LIVE.stats([], results, null);
ok(st.trades === 3, '3 笔样本', st.trades);
ok(st.days === 2, '跨 2 个交易日', st.days);
ok(st.byGrade.S.n === 1 && st.byGrade.S.winRate === 100, 'S 级 1 笔全胜', st.byGrade.S);
ok(st.byGrade.A.n === 2 && st.byGrade.A.winRate === 50, 'A 级 2 笔 50%', st.byGrade.A);
ok(st.byGrade['*'].winRate === 66.7, '全样本胜率 2/3 = 66.7%', st.byGrade['*'].winRate);

// 修正行：同一天同一只票后来补了次日开盘
const withAmend = results.concat([
  { date: '2026-11-24', code: '600001', grade: 'S', rank: 1, ret: 14.85, retReal: 14.35, amend: true },
]);
st = LIVE.stats([], withAmend, null);
ok(st.trades === 3, '修正行不重复计一笔（仍是 3 笔）', st.trades);
ok(near(st.byGrade.S.avg, 14.85, 0.01), 'S 级用修正后的 +14.85%（不是 9.85%）', st.byGrade.S.avg);

/* ---------- 3. 资金曲线 ---------- */
console.log('\n[3] 资金曲线（每日 1 只 × 20% 仓 · 现实口径）');
const eqRes = [
  // 第1天两只，按 rank 只取 rank1
  { date: '2026-11-24', code: '1', grade: 'S', rank: 1, ret: 10, retReal: 10 },
  { date: '2026-11-24', code: '2', grade: 'S', rank: 2, ret: -10, retReal: -10 },
  { date: '2026-11-25', code: '3', grade: 'A', rank: 1, ret: -5, retReal: -5 },
];
const eq = LIVE.equityCurve(eqRes, { perDay: 1, posPct: 20, field: 'retReal' });
ok(eq.days === 2, '2 个交易日', eq.days);
ok(near(eq.curve[0].dayRet, 2.0), '第1天：+10% × 20% 仓 = +2%（第二只被 rank 剔除）', eq.curve[0].dayRet);
ok(near(eq.curve[1].eq, 100 * 1.02 * (1 - 0.01), 0.05), '第2天：-5% × 20% = -1% 复利后 100.98', eq.curve[1].eq);
ok(near(eq.totalRet, 0.98, 0.05), '累计 +0.98%', eq.totalRet);
ok(near(eq.maxDrawdown, -1.0, 0.05), '最大回撤 -1.0%', eq.maxDrawdown);

/* ---------- 4. 滚动胜率 ---------- */
console.log('\n[4] 滚动胜率');
const rollRes = [
  { date: '2026-11-01', code: 'a', grade: 'S', ret: 1 },
  { date: '2026-11-02', code: 'b', grade: 'S', ret: -1 },
  { date: '2026-11-03', code: 'c', grade: 'S', ret: 1 },
  { date: '2026-11-04', code: 'd', grade: 'S', ret: 1 },
];
const roll = LIVE.rollingWin(rollRes, 3);
ok(roll.length === 2, '4 笔滚动 3 窗口 → 2 个点', roll.length);
ok(roll[0].winRate === 66.7, '第1窗（1赢1输1赢）= 66.7%', roll[0].winRate);
ok(roll[1].winRate === 66.7, '第2窗（输赢赢）= 66.7%', roll[1].winRate);

/* ---------- 5. 与回测基准对照 ---------- */
console.log('\n[5] 偏离判定');
const base = {
  sLevel: { winRate: 50 }, aLevel: { winRate: 42.1 }, topLevel: { winRate: 44.7 },
};
// 样本不足
let fl = LIVE.stats([], results, base).flags;
ok(fl[0].flag === 'thin', 'S 级只有 1 笔 → 标 thin 不下结论', fl[0].flag);

// 构造 12 笔 S 级、8 胜 → 66.7%，高于基准 50 → green
const many = [];
for (let i = 0; i < 12; i++) {
  many.push({ date: '2026-11-' + String(i + 1).padStart(2, '0'), code: 'x' + i, grade: 'S', rank: 1, ret: i < 8 ? 3 : -2 });
}
fl = LIVE.stats([], many, base).flags;
ok(fl[0].flag === 'green' && fl[0].diff === 16.7, '12 笔 8 胜 66.7% vs 基准 50 → 高 16.7pp 绿灯', fl[0]);

// 8 胜改成 4 胜 → 33.3%，低于 50 达 16.7pp → yellow
const bad = many.map((r, i) => Object.assign({}, r, { ret: i < 4 ? 3 : -2 }));
fl = LIVE.stats([], bad, base).flags;
ok(fl[0].flag === 'yellow', '4/12 = 33.3% vs 50 → 低 16.7pp 黄灯', fl[0]);

// 2 胜 → 16.7%，低 33.3pp → red
const worse = many.map((r, i) => Object.assign({}, r, { ret: i < 2 ? 3 : -2 }));
fl = LIVE.stats([], worse, base).flags;
ok(fl[0].flag === 'red', '2/12 = 16.7% vs 50 → 低 33.3pp 红灯', fl[0]);

/* ---------- 6. 采集器状态 ---------- */
console.log('\n[6] 采集器状态解读');
let si = LIVE.statusInfo(null);
ok(!si.alive && si.dot === 'off', '没有 status.json → 未启动', si);
si = LIVE.statusInfo({ pid: 1234, lastHeartbeat: '2026-11-24 09:30:00' }, '2026-11-24T09:30:40');
ok(si.alive && si.dot === 'on', '40 秒前有心跳 → 在跑');
si = LIVE.statusInfo({ pid: 1234, lastHeartbeat: '2026-11-24 07:00:00' }, '2026-11-24T09:30:00');
ok(!si.alive && si.dot === 'stale', '2.5 小时前的心跳 → 已停止');

/* ---------- 7. 边界 ---------- */
console.log('\n[7] 边界情况');
st = LIVE.stats([], [], base);
ok(st.trades === 0 && st.level === 'idle', '空日志不崩，提示还没有样本', st.level);
ok(st.byGrade['*'].winRate === null, '空样本胜率是 null 不是 0 或 NaN', st.byGrade['*'].winRate);
ok(LIVE.settleTrade({ buy: 0, stop: 0, lu: 0 }, { open: 0, high: 0, low: 0, close: 0 }, null).ret === null,
  '买价为 0 时返回 null 而不是 Infinity');
ok(LIVE.dstr('20261124') === '2026-11-24' && LIVE.dstr('2026-11-24 09:25') === '2026-11-24',
  '日期格式化兼容 20261124 与 ISO 两种写法');

console.log('\n' + (fail ? '✗' : '✓') + ' 合计 ' + pass + ' 通过 / ' + fail + ' 失败\n');
process.exit(fail ? 1 : 0);
