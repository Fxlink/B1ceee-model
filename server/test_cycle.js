/**
 * 周期阶段机 · 判定 + 渲染验证
 * 依据《周期女王（完）》万法归一/仓随势动
 *
 * 验证点：
 *   1) 六个阶段都能被对应数据触发（冰点/退潮/切割/余温/运化/确认）
 *   2) 今日真实数据（7 连冰后涨停 28→146）必须判为「运化攻击」而不是「确认攻击」
 *   3) 仪表盘结论条与阶段卡渲染无 undefined / NaN
 *
 * 运行：node server/test_cycle.js
 */
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const els = {};
function mkEl(id) {
  return {
    id, innerHTML: '', textContent: '', value: '', disabled: false,
    dataset: {}, style: {}, className: '',
    classList: { add() {}, remove() {}, toggle() {} },
    addEventListener() {}, querySelectorAll() { return []; }, querySelector() { return null; },
    appendChild() {}, remove() {}
  };
}
const getEl = id => (els[id] || (els[id] = mkEl(id)));
const store = {};
const sandbox = {
  console, Math, JSON, Number, String, Array, Object, Date,
  isNaN, isFinite, parseInt, parseFloat, setTimeout, clearTimeout, setInterval, clearInterval,
  encodeURIComponent,
  localStorage: {
    getItem: k => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: k => { delete store[k]; }
  }
};
sandbox.window = sandbox;
sandbox.document = {
  getElementById: getEl, querySelector: () => mkEl('q'), querySelectorAll: () => [],
  addEventListener() {}, body: mkEl('body'), createElement: () => mkEl('new')
};
sandbox.location = { search: '', protocol: 'http:', host: 'localhost:8765' };
sandbox.fetch = () => Promise.resolve({ ok: false, json: () => Promise.resolve({}) });
sandbox.Chart = function () { return { destroy() {}, update() {} }; };

vm.createContext(sandbox);
['js/indicators.js', 'js/engine.js', 'js/rules.js', 'js/tactics.js', 'js/portfolio.js',
  'js/tob.js', 'js/cycle.js', 'js/dragonxuan.js', 'js/auction.js', 'js/app.js']
  .forEach(f => vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), sandbox, { filename: f }));

let fail = 0;
const check = (name, ok, detail) => {
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  [' + detail + ']' : ''));
  if (!ok) fail++;
};

const CYCLE = sandbox.CYCLE;

/* ---------- 构造序列的工具 ---------- */
function day(o) {
  return Object.assign({
    date: '20260101', limitUp: 50, broken: 10, limitDown: 5,
    maxBoards: 3, multiBoards: 5, firstBoard: 30, highBoard: 2, iceStreak: 0
  }, o);
}
// 用一串"前史"让 prev 落在预期位置
function withPrev(prev, today) {
  const hist = [day({ date: '20260101', limitUp: 60 }), prev, today];
  return CYCLE.judgeCycle(today, hist, {});
}

/* ---------- 1a. 竞价场景：history 不含今日（v2.3.88 修） ---------- */
console.log('=== 1a. 「昨日基准」日期对齐 ===');
{
  // 复现 2026-12-21 真实事故：历史停在 1218，前一条是 1217
  //   1217：涨停 48、最高 4 板      1218：涨停 50、最高 3 板（领涨断板）
  // 12-21 竞价时 T=当日残缺（涨停 5、最高 3 板），旧代码把 1217 当「昨」→ 4→3 掉档 → 误判切割
  const histNoToday = [
    day({ date: '20261217', limitUp: 48, maxBoards: 4, multiBoards: 8, brokenRate: 36.0, limitDown: 8 }),
    day({ date: '20261218', limitUp: 50, maxBoards: 3, multiBoards: 10, brokenRate: 25.4, limitDown: 12, leaderAlive: false })
  ];
  const Tbid = day({ date: '20261221', limitUp: 5, maxBoards: 3, multiBoards: 2, brokenRate: null, limitDown: 0 });
  let rb = CYCLE.judgeCycle(Tbid, histNoToday, {});
  check('竞价(history 不含今日)：昨日取 1218，不得出现「4 → 3」把 1217 当昨日',
    !rb.reasons.join(' ').includes('4 → 3'), rb.phase + ' | ' + rb.reasons.join(' ').slice(0, 120));

  // 反向：T 就是 1218 且 history 末条也是 1218（收盘后复盘）→ P 必须回到 1217，高度 4→3 才是真掉档
  const Trecap = day({ date: '20261218', limitUp: 50, maxBoards: 3, multiBoards: 10, brokenRate: 25.4, limitDown: 12, leaderAlive: false });
  const rr = CYCLE.judgeCycle(Trecap, histNoToday, {});
  check('复盘(history 含今日)：P 取 1217，4→3 掉档 + 领涨断板判切割',
    rr.phase === 'cut' && rr.reasons.join(' ').includes('高度掉档'), rr.phase + ' | ' + rr.reasons.join(' ').slice(0, 120));

  // 冰点后第一根放量长阳：涨停 50→86、高度 3→4、领涨 4 板存活 → 必须给运化 3 成，不能判切割
  const hist1221 = histNoToday.concat([day({ date: '20261221', limitUp: 86, broken: 31, limitDown: 10, brokenRate: 26.5, maxBoards: 4, multiBoards: 9, leaderAlive: true })]);
  const rv = CYCLE.judgeCycle(day({ date: '20261221', limitUp: 86, broken: 31, limitDown: 10, brokenRate: 26.5, maxBoards: 4, multiBoards: 9, leaderAlive: true }), hist1221, {});
  check('12-21 真实盘面（50→86、3→4 板）判运化 3 成', rv.phase === 'yunhua' && rv.positionPct === 30, rv.phase + ' ' + rv.positionPct + '成');
}

console.log('=== 1. 阶段触发 ===');

// 冰点：连续亏钱效应枯竭
let r = CYCLE.judgeCycle(
  day({ date: '20260110', limitUp: 22, maxBoards: 2, multiBoards: 3, iceStreak: 5 }),
  [day({ date: '20260108', limitUp: 25, iceStreak: 4 }), day({ date: '20260109', limitUp: 20, iceStreak: 5 }),
   day({ date: '20260110', limitUp: 22, maxBoards: 2, multiBoards: 3, iceStreak: 5 })], {});
check('冰点期', r.phase === 'ice', r.phase);
check('冰点期仓位为 0-1 成', r.positionPct <= 5, String(r.positionPct));

// 退潮：跌停多 + 炸板率高
r = withPrev(day({ date: '20260109', limitUp: 40, limitDown: 8 }),
  day({ date: '20260110', limitUp: 28, broken: 22, limitDown: 16, maxBoards: 2, multiBoards: 2, brokenRate: 44 }));
check('退潮期', r.phase === 'retreat', r.phase + ' 涨停' + r.metrics.limitUp + ' 跌停' + r.metrics.limitDown);

// 切割：昨日 5 板今日断板、涨停骤降
r = withPrev(day({ date: '20260109', limitUp: 90, maxBoards: 5, multiBoards: 14 }),
  day({ date: '20260110', limitUp: 52, maxBoards: 3, multiBoards: 6, brokenRate: 26 }));
check('切割期', r.phase === 'cut', r.phase);

// 余温：高度还在，跟风掉队、封板变差
r = withPrev(day({ date: '20260109', limitUp: 95, maxBoards: 5, multiBoards: 15, brokenRate: 15 }),
  day({ date: '20260110', limitUp: 68, maxBoards: 6, multiBoards: 9, brokenRate: 24 }));
check('余温期', r.phase === 'yuwin', r.phase + ' 涨停' + r.metrics.limitUp);

// 确认攻击：连续两日三项成立
const confirmPrev = day({ date: '20260109', limitUp: 120, maxBoards: 6, multiBoards: 18, brokenRate: 14 });
r = withPrev(confirmPrev, day({ date: '20260110', limitUp: 132, maxBoards: 7, multiBoards: 20, brokenRate: 12 }));
check('确认攻击', r.phase === 'confirm', r.phase);
check('确认攻击仓位 70%', r.positionPct === 70, String(r.positionPct));

// 切割 · 硬 A 杀：昨领涨断板 + 今日跌幅 ≤ −7% → 文案走「领涨直接 A 杀」（v2.3.62 修 normDay 透传 leaderPct）
r = withPrev(day({ date: '20260109', limitUp: 90, maxBoards: 5, multiBoards: 14 }),
  day({ date: '20260110', limitUp: 40, maxBoards: 3, multiBoards: 6, brokenRate: 30, leaderAlive: false, leaderPct: -8.5 }));
check('领涨 A 杀（硬）：leaderPct 透传进判定', r.phase === 'cut' && r.reasons.some(x => x.includes('领涨直接 A 杀') && x.includes('-8.5')), r.reasons.join(' | ').slice(0, 160));
check('normDay 带 leaderPct', CYCLE.normDay({ date: '20260110', leaderPct: -8.5 }).leaderPct === -8.5, '');
// 同一形态但没有 leaderPct 时退回「温和版」——缺数据不臆断为硬 A 杀
r = withPrev(day({ date: '20260109', limitUp: 90, maxBoards: 5, multiBoards: 14 }),
  day({ date: '20260110', limitUp: 40, maxBoards: 3, multiBoards: 6, brokenRate: 30, leaderAlive: false }));
check('缺 leaderPct 不进硬 A 杀分支', r.phase === 'cut' && r.reasons.some(x => x.includes('温和版')), r.reasons.join(' | ').slice(0, 120));

/* ---------- 1b. 空间板 10 板三条件体检（v2.3.65） ---------- */
console.log('\n=== 1b. 空间板 10 板三条件体检 ===');
{
  const mk = (top, leaders, prevMaxList) => {
    const today = day({ date: '20260201', maxBoards: top, leaders: leaders });
    const hist = prevMaxList.map((m, i) => day({ date: '2026010' + (i + 1), maxBoards: m }));
    return { today: today, hist: hist.concat([today]) };
  };
  // 护法在：5 板空间板 + 4 板次空间
  let x = mk(5, [{ code: 'A', name: '甲', lbc: 5 }, { code: 'B', name: '乙', lbc: 4 }], [4, 4, 3]);
  let tb = CYCLE.tenBoardCheck(CYCLE.normDay(x.today), x.hist.map(CYCLE.normDay));
  check('10 板三条件固定三条', tb && tb.conds.length === 3, JSON.stringify(tb && tb.conds.length));
  check('① 无阳极高潮：无数据 → null 需人工确认', tb.conds[0].ok === null && tb.conds[0].text.includes('人工确认'), tb.conds[0].text.slice(0, 40));
  check('② 有次空间票 → 护法协同成立', tb.conds[1].ok === true && tb.conds[1].text.includes('乙 4板'), tb.conds[1].text);
  check('③ 最高板 5 > 前高 4 → 升维成立', tb.conds[2].ok === true, tb.conds[2].text);
  check('距 10 板差 5 个身位', tb.to10 === 5, String(tb.to10));
  // 护法无：5 板 + 3 板（差两个身位）
  x = mk(5, [{ code: 'A', name: '甲', lbc: 5 }, { code: 'C', name: '丙', lbc: 3 }], [6, 5]);
  tb = CYCLE.tenBoardCheck(CYCLE.normDay(x.today), x.hist.map(CYCLE.normDay));
  check('② 没有次空间票 → 护法不成立', tb.conds[1].ok === false, tb.conds[1].text);
  check('③ 5 板未过前高 6 板 → 升维不成立', tb.conds[2].ok === false, tb.conds[2].text);
  check('有明确不满足项 → meetsAll=false', tb.meetsAll === false, String(tb.meetsAll));
  // 护法判定不了：前 8 名全是最高板
  x = mk(4, Array.from({ length: 8 }, (_, i) => ({ code: 'S' + i, name: 'S' + i, lbc: 4 })), [4]);
  tb = CYCLE.tenBoardCheck(CYCLE.normDay(x.today), x.hist.map(CYCLE.normDay));
  check('② 前 8 全是最高板 → 次空间被挤出 → null 不猜', tb.conds[1].ok === null, tb.conds[1].text);
  // 缺 leaders → 护法 null；历史不足 → 升维 null
  tb = CYCLE.tenBoardCheck(CYCLE.normDay({ date: '20260202', maxBoards: 3 }), []);
  check('缺 leaders → 护法 null', tb.conds[1].ok === null, tb.conds[1].text);
  check('历史不足 → 升维 null', tb.conds[2].ok === null, tb.conds[2].text);
  check('全为 null → meetsAll=null', tb.meetsAll === null, String(tb.meetsAll));
  // 前交易日领涨命中护法 → 文案注明
  x = mk(5, [{ code: 'A', name: '甲', lbc: 5 }, { code: 'B', name: '乙', lbc: 4 }], [4]);
  x.today.leaderCodePrev = 'B';
  tb = CYCLE.tenBoardCheck(CYCLE.normDay(x.today), x.hist.map(CYCLE.normDay));
  check('护法＝前交易日领涨 → 文案注明', tb.conds[1].text.includes('前交易日领涨'), tb.conds[1].text);
  // judgeCycle 输出带 tenBoard
  const jj = withPrev(day({ date: '20260109', limitUp: 60 }), day({ date: '20260110', limitUp: 60, maxBoards: 4, leaders: [{ code: 'A', name: '甲', lbc: 4 }, { code: 'B', name: '乙', lbc: 3 }] }));
  check('judgeCycle 结果带 tenBoard', !!(jj.tenBoard && jj.tenBoard.conds), String(!!jj.tenBoard));
  check('normDay 透传 leaders', Array.isArray(CYCLE.normDay({ date: '20260201', leaders: [{ code: 'A', lbc: 4 }] }).leaders), '');
}

/* ---------- 2. 今日真实数据 ---------- */
console.log('\n=== 2. 今日真实数据（7 连冰 → 涨停 146） ===');
const live = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/_cycle_sample.json'), 'utf8'));
r = CYCLE.judgeCycle(live.today, live.history, {});
console.log('  判定：' + r.name + ' / ' + r.position);
check('冰点后第一天判为运化攻击', r.phase === 'yunhua', r.phase);
check('运化期仓位 30%（不是 70%）', r.positionPct === 30, String(r.positionPct));
check('识别出 7 日冰点', (r.iceStreak === 0 && r.reasons.some(x => x.includes('7 日冰点'))) ||
  r.reasons.some(x => x.includes('冰点')), r.reasons.join(' | ').slice(0, 80));
check('提示不要直接上 7 成', r.warnings.some(x => x.includes('7 成')), '');

/* ---------- 3. 渲染 ---------- */
console.log('\n=== 3. 渲染 ===');
sandbox.__live = live;
const out = vm.runInContext(`
  state.cycleData = __live;
  state.cycleResult = CYCLE.judgeCycle(__live.today, __live.history, {});
  state.marketCtx = { regime: '震荡', regimeDesc: '测试', hotSectors: [{name:'机器人'}], fundFlowTop3Yi: 1.2, breadth: 0.6, avgIndexChange: 0.5, hotAvgChange: 2 };
  state.analyses = []; state.watchlist = []; state.recommendations = [];
  renderDashVerdict();
  renderDragonCycle();
  renderStatCards();
  ({ dv: document.getElementById('dashVerdict').innerHTML,
     cyc: document.getElementById('dragonCycle').innerHTML,
     stat: document.getElementById('statCards').innerHTML });
`, sandbox);

check('结论条有内容', out.dv.length > 200, String(out.dv.length));
check('结论条显示阶段名', out.dv.includes(r.name), '');
check('结论条显示仓位数字', /\d+<small>%<\/small>/.test(out.dv), '');
check('阶段卡有内容', out.cyc.length > 300, String(out.cyc.length));
check('阶段卡含三项指标', out.cyc.includes('持续度') && out.cyc.includes('包容度') && out.cyc.includes('强硬度'), '');
check('阶段卡含升级/降档', out.cyc.includes('怎么升级') && out.cyc.includes('怎么降档'), '');
check('阶段卡含 10 板三条件体检', out.cyc.includes('空间板 10 板三条件') && out.cyc.includes('距 10 板还差'), '');
check('无 undefined', !/undefined/.test(out.dv + out.cyc + out.stat), '');
check('无 NaN', !/NaN/.test(out.dv + out.cyc + out.stat), '');
check('柱子数量 = 12', (out.cyc.match(/<div class="cyc-bar[\s"]/g) || []).length === 12,
  String((out.cyc.match(/<div class="cyc-bar[\s"]/g) || []).length));

console.log('\n' + (fail ? 'FAILED ' + fail : 'ALL_CYCLE_PASSED'));
process.exit(fail ? 1 : 0);
