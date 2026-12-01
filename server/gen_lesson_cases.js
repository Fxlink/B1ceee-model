/* ============================================================================
 * 战法学习 · 真实案例抽取器
 * ----------------------------------------------------------------------------
 * 目的：给「战法学习」页面提供**可验证的真实历史案例**，而不是编故事。
 *
 * 数据来源：data/dragon-backtest-input.json（与 T+1 回测同一份，240 个交易日）
 *          历史涨停池 pools + 前复权日 K klines，全部是真实行情。
 *
 * 抽取方式：完全复用线上引擎（js/auction.js 的 scoreItem）+ js/live.js 的 T+1 结算，
 *          把每一天每一只票都过一遍，然后按「战法场景」归类，每类挑出
 *          **一个盈利案例 + 一个亏损案例**（有亏的必须给亏的，只给赚的是骗人）。
 *
 * 场景覆盖：见 SCENES 定义。每个场景标 `dataBacked`：
 *          - true  → 有历史数据支撑，附真实案例
 *          - false → 历史公开源没有该字段（如 9:25 竞价额、板块梯队、情绪快照），
 *                    只给教材原文与判定规则，**不编造案例**，页面会明说「无历史案例」。
 *
 * 用法：node server/gen_lesson_cases.js
 * 输出：data/lesson-cases.json
 * ========================================================================== */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const INPUT = path.join(ROOT, 'data', 'dragon-backtest-input.json');
const OUT = path.join(ROOT, 'data', 'lesson-cases.json');
const COST = 0.0015;

function loadAuction() {
  const sb = { console, Math, JSON, Number, String, Array, Object, Date, isFinite, isNaN, parseFloat, parseInt };
  sb.window = sb; sb.self = sb;
  vm.createContext(sb);
  ['textbook.js', 'textbook_lxs.js', 'board.js', 'auction.js', 'cycle.js'].forEach(f => {
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', f), 'utf8'), sb, { filename: f });
  });
  return sb.AUCTION;
}
const AUCTION = loadAuction();
const LIVE = require(path.join(ROOT, 'js', 'live.js'));

const raw = JSON.parse(fs.readFileSync(INPUT, 'utf8'));
const { signalDates, nextDate, klines } = raw;

const KDATA = Object.create(null);
for (const code of Object.keys(klines)) {
  const bars = klines[code];
  const pos = Object.create(null);
  for (let i = 0; i < bars.length; i++) pos[bars[i][0]] = i;
  KDATA[code] = { bars, pos };
}

const num = v => { const n = Number(v); return isFinite(n) ? n : 0; };
const r2 = v => Math.round(num(v) * 100) / 100;
const isST = name => /ST/i.test(name || '');
const isMainBoard = code => ['60', '00'].includes(String(code).slice(0, 2));
const dstr = d => d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6, 8);

function limitPct(code, name) {
  if (isST(name)) return 0.05;
  const p = String(code).slice(0, 2);
  if (p === '30' || p === '68') return 0.20;
  return 0.10;
}

function sectorOf(x) {
  const r = String(x.reason || '');
  return r ? r.split('+')[0].trim() : '未分类';
}

/* ---------- 全样本扫描：把每一天每一只票都过一遍 ---------- */
const SAMPLE = [];      // 全部「引擎认为可买」的样本
const REJECT = [];      // 引擎判定不可买 / 特殊场景的样本（用于反面教学）

console.log('扫描 ' + signalDates.length + ' 个交易日 ...');

for (const D of signalDates) {
  const D1 = nextDate[D];
  if (!D1) continue;
  const recs = raw.pools[D] || [];
  if (!recs.length) continue;

  const limitUpCount = recs.length;
  const maxBoards = recs.reduce((m, x) => Math.max(m, num(x.lbc)), 0);

  for (const x of recs) {
    const code = String(x.code);
    const kd = KDATA[code];
    if (!kd) continue;
    const i0 = kd.pos[D], i1 = kd.pos[D1];
    if (i0 == null || i1 == null) continue;

    const s0 = kd.bars[i0], n1 = kd.bars[i1];
    const preClose = s0[2];
    if (!(preClose > 0)) continue;

    const lp = limitPct(code, x.name);
    const lu = r2(preClose * (1 + lp));
    const open = n1[1];
    if (!(open > 0)) continue;
    const gap = (open / preClose - 1) * 100;

    const it = {
      code, name: x.name, aucPrice: open, preClose, gap, limitUp: lu,
      amRatio: null, aucTurn: null, bidRatio: null,
      floatMv: num(x.floatMv), ystatus: 'limit_up', lbc: num(x.lbc),
      sealFund: num(x.sealFund), amount: num(x.amountEst) || num(x.amount),
      breakCount: num(x.breakCount), firstTime: x.firstTime,
      sector: null, sectorCount: 0,
    };
    const sc = AUCTION.scoreItem(it, { mode: 'replay' });

    const stop = (preClose * 1.001 < open * 0.995)
      ? Math.max(r2(preClose * 1.001), r2(open * 0.965))
      : r2(open * 0.965);

    // T+1 结算（与线上实盘同一套）
    const d2 = kd.bars[i1 + 1];
    const t1 = LIVE.settleTrade(
      { buy: open, stop, lu },
      { open: n1[1], high: n1[3], low: n1[4], close: n1[2] },
      d2 && d2[1] > 0 ? { open: d2[1], close: d2[2] } : null
    );

    const row = {
      D, D1, date: dstr(D), nextDay: dstr(D1),
      code, name: x.name, sector: sectorOf(x),
      main: isMainBoard(code), st: isST(x.name),
      score: sc.score, grade: sc.grade,
      buyable: !!sc.buyable,
      gap: +gap.toFixed(2),
      lbc: num(x.lbc),
      breakCount: num(x.breakCount),
      firstTime: x.firstTime || null,
      sealFundYi: +(num(x.sealFund) / 1e8).toFixed(2),
      amountYi: +((num(x.amountEst) || num(x.amount)) / 1e8).toFixed(2),
      floatMvYi: +(num(x.floatMv) / 1e8).toFixed(1),
      turnover: num(x.turnover) ? +num(x.turnover).toFixed(1) : null,
      preClose, lu, open, stop,
      touchLu: n1[3] >= lu - 1e-6,
      sealLu: n1[2] >= lu - 1e-6,
      hitStop: n1[4] <= stop + 1e-9,
      next2Open: d2 ? d2[1] : null,
      ret: t1.ret, exitType: t1.exitType,
      limitUpCount, maxBoards,
      risks: sc.risks || [],
      reasons: sc.reasons || [],
      expectation: sc.expectation || null,
      lxs: sc.lxs || null,
    };
    (row.buyable ? SAMPLE : REJECT).push(row);
  }
}

console.log('可买样本 ' + SAMPLE.length + ' 笔，被否决 ' + REJECT.length + ' 笔');

/* ---------- 案例挑选工具 ---------- */
/* 全局去重：同一只票同一天不要在多个场景里反复出现，否则看着像只有几个案例 */
const USED = new Set();

/**
 * @param pool   候选池
 * @param filter 场景过滤
 * @param mode   'good' 取典型盈利 / 'bad' 取典型亏损
 * 没有收益数据的样本（如账户约束类）也会被选中，页面按 ret=null 展示「不适用」。
 */
function pickCase(pool, filter, mode) {
  const matched = pool.filter(filter);
  if (!matched.length) return null;
  const fresh = matched.filter(r => !USED.has(r.code + '#' + r.date));
  const list = fresh.length ? fresh : matched;

  const withRet = list.filter(r => r.ret != null);
  let pick;
  if (!withRet.length) {
    pick = list[0];                       // 无收益数据：只作规则演示
  } else {
    withRet.sort((a, b) => b.ret - a.ret);
    if (mode === 'good') {
      // 典型盈利：取「盈利中间区段」的中位偏上，不取最大值，避免每个案例都是 +7.9% 的妖股
      const mid = withRet.filter(r => r.ret > 0.5 && r.ret < 8);
      pick = mid.length ? mid[Math.floor(mid.length * 0.35)] : withRet[0];
    } else {
      const mid = withRet.filter(r => r.ret < -2 && r.ret > -8);    // 典型亏损，不要最惨的
      pick = mid.length ? mid[Math.floor(mid.length / 2)] : withRet[withRet.length - 1];
    }
  }
  if (pick) USED.add(pick.code + '#' + pick.date);
  return pick;
}

function slim(r) {
  if (!r) return null;
  return {
    date: r.date, nextDay: r.nextDay,
    code: r.code, name: r.name, sector: r.sector,
    grade: r.grade, score: r.score, lbc: r.lbc,
    gap: r.gap, open: r.open, preClose: r.preClose, stop: r.stop, lu: r.lu,
    breakCount: r.breakCount, firstTime: r.firstTime,
    amountYi: r.amountYi, floatMvYi: r.floatMvYi, turnover: r.turnover,
    sealFundYi: r.sealFundYi,
    touchLu: r.touchLu, sealLu: r.sealLu, hitStop: r.hitStop,
    next2Open: r.next2Open, ret: r.ret, exitType: r.exitType,
    // 引擎在历史池 sector 为 null 时会 push「「null」昨日仅 0 只涨停」这类脏文案，
    // 落盘前就清掉，别让脏数据进案例库（前端 cleanList 是第二道保险）。
    reasons: (r.reasons || []).filter(t => t && !/null/i.test(t)).slice(0, 3),
    risks: (r.risks || []).filter(t => t && !/null/i.test(t)).slice(0, 2),
  };
}

/* ---------- 场景定义 ---------- */
const M = r => r.main && !r.st;   // 主板非 ST

const SCENES = [
  /* ===== 一、竞价开盘判定（庄主《第四讲》/《短线预期与超预期》）===== */
  {
    id: 'auction_over',
    group: '一、竞价定生死',
    title: '超预期高开（昨日涨停 → 今日高开 3%~5%）',
    book: '庄主《短线预期与超预期》：昨日涨停，今日合理预期就是高开；高开且承接变强＝超预期，**直接上车**。',
    check: '昨日涨停 → 今日高开落在 3%~5% 甜点区，且开盘后不破 3%',
    exec: '9:25 竞价看到高开 3%~5% → 9:30 开盘按开盘价买入 → 10:30 后不再开新仓',
    risk: '高开幅度越大不代表越好：>7% 属追高区，一套就亏；一字板买不到不是超预期，是没机会。',
    filter: r => M(r) && r.gap >= 3 && r.gap <= 5 && r.lbc <= 2,
    noStat: '注意：gap 3%~5% 本身就是引擎的可买区间，所以这一档的统计 ≈ 全部可买样本（1239 笔 -0.686%/42.2%），不是「超预期」独有的收益。',
  },
  {
    id: 'auction_under',
    group: '一、竞价定生死',
    title: '不及预期（昨日涨停 → 今日平开或低开）',
    book: '庄主《短线预期与超预期》：昨日涨停今日却低开，是**严重不及预期**，断板前兆，应当及时下车换强。',
    check: '昨日涨停 → 今日 gap < 0（低开），属于承接彻底走坏',
    exec: '不买。持有该票的，次日开盘就是执行线，不留恋、不等反弹',
    risk: '低开不等于便宜。弱转强要走完四条件才算转强，单日低开抢反弹是在接下跌的刀。',
    filter: r => M(r) && r.gap < 0 && r.gap > -8,
    fromReject: true,
    noStat: '此档引擎一律判「不可买」，下面统计是「假如硬买会怎样」的对照值，不是战法收益。',
  },
  {
    id: 'auction_weak2strong',
    group: '一、竞价定生死',
    title: '弱转强（昨日炸板 → 今日高开）',
    book: '庄主《短线预期与超预期》：昨日炸板本该低开，今日反而高开＝**弱转强，超预期**；这是预期差最大的一种形态。',
    check: '昨日开过板（breakCount ≥ 1）→ 今日高开 ≥ 3%',
    exec: '确认高开且竞价承接不弱 → 开盘价买入，止损按开盘 ×0.965',
    risk: '假弱转强很多：昨日炸板今日高开但一路走低是诱多。龙行刺《1111 假弱转强三步》要求看承接，不能只看高开。',
    filter: r => M(r) && r.breakCount >= 1 && r.gap >= 3,
  },
  {
    id: 'auction_yizi',
    group: '一、竞价定生死',
    title: '竞价一字板（买不到，必须放弃）',
    book: '龙行刺 2期第01课：一字板是「没有交易机会」，不是机会。竞价直接顶一字，散户排不进去。',
    check: '开盘价 = 涨停价（gap ≈ 涨停幅度且开盘即封死）',
    exec: '直接放弃，不排队、不等开板。账户 9:30 只能按开盘价成交，买不到就是买不到',
    risk: '唯一例外是龙头一字带动的低位跟风，但那要买跟风不买一字本身。',
    filter: r => M(r) && Math.abs(r.gap - (limitPct(r.code, r.name) * 100)) < 0.6,
    fromReject: true,
    noStat: '一字板开盘即涨停，账户按开盘价根本买不到，下面的收益是「事后看」，不是可获取收益。',
  },

  /* ===== 二、身位与板阶 ===== */
  {
    id: 'board_1to2',
    group: '二、身位与板阶',
    title: '1 进 2（首板 → 二板）',
    book: '庄主《稳健打板圣经》：1 进 2 值博率最高，因为首板到二板是情绪最容易被点着的一段。',
    check: '昨日首板（lbc=1），今日高开 3%~5%，成交额与承接达标',
    exec: '开盘价买入 → 触板未封卖一半，封住持到次日开盘',
    risk: '首板质量差别极大：无量首板、后排首板、跟风首板都容易一日游。',
    filter: r => M(r) && r.lbc === 1,
  },
  {
    id: 'board_2to3',
    group: '二、身位与板阶',
    title: '2 进 3（二板 → 三板）',
    book: '龙行刺 1期第05课：二进三是「分歧节点」，走出来的才有高度预期。',
    check: '昨日 2 板，今日高开 3%~5% 且不破开盘价',
    exec: '同上；本档在 T+1 回测里胜率仅 35.3%、均值 -1.97%，是**最差板阶**',
    risk: '⚠️ 这是本机数据里明确亏钱的档位（n=136 / 35.3% / -1.97%）。教材说能打，回测说别打——按回测执行。',
    filter: r => M(r) && r.lbc === 2,
  },
  {
    id: 'board_3to4',
    group: '二、身位与板阶',
    title: '3 进 4（默认开仓区间）',
    book: '龙行刺 R18：默认开仓区间 3 进 4 / 4 进 5，这段是高度确认后最稳的一段。',
    check: '昨日 3 板，今日高开 3%~5%',
    exec: '开盘买入，止损开盘 ×0.965',
    risk: '3 板已是高位，一旦退潮期就是首杀对象；必须先过周期判定（退潮/切割期 0 成）。'
      + '口径注意：全部可买样本里 3 板档是 **-1.92%/43.8%（n=32）**，只有再叠加 S 级过滤才是正的（S 级内连板≥3：n=15 / +2.71%）。'
      + '也就是说这一档**必须靠 S 级评分筛，裸打 3 板是亏的**。',
    filter: r => M(r) && r.lbc === 3,
  },
  {
    id: 'board_4to5',
    group: '二、身位与板阶',
    title: '4 进 5（回测最优档）',
    book: '龙行刺 R18：4 进 5 仍属默认开仓区间；本机回测 4 板档（n=16）胜率 68.8%、均值 +1.55%。',
    check: '昨日 4 板，今日高开 3%~5%',
    exec: '开盘买入；这一档是 S 级里胜率最高的板阶（5 板以上 n=6 均值 +2.33%）',
    risk: '样本太小（n=16），不能把 68.8% 当常态。且 5 板后再往上是压制位。',
    filter: r => M(r) && r.lbc >= 4,
  },
  {
    id: 'board_5to6',
    group: '二、身位与板阶',
    title: '5 进 6 压制位 / 6 板以上（一票否决）',
    book: '庄主《龙首阴战法》：超过 5 个连续涨停不买。龙行刺 1期第09课：5 进 6 是压制位。',
    check: '昨日 5 板及以上 → 引擎 `checkHeight` 直接否决，不进推荐池',
    exec: '不买。不管竞价多漂亮，超过 5 板一律不做',
    risk: '⚠️ **这条在本机数据里是「用收益换安全」**：被否决的 6 板以上样本（见下方统计）整体其实是赚钱的，'
      + '否决它换来的是避开天地板尾部风险（单笔 -10% 起步、T+1 还跑不掉）。'
      + '教材给的是风险边界，回测给的是收益最优，两者在这一条上不一致 —— 系统按教材执行否决，'
      + '你要清楚这是主动放弃了这部分收益。',
    filter: r => M(r) && r.lbc >= 6,
    fromReject: true,
    noStat: '这些是**被引擎否决**的样本，统计值是「假如买了会怎样」，用于说明否决代价，不是战法收益。',
  },

  /* ===== 三、卖出与退出 ===== */
  {
    id: 'exit_seal',
    group: '三、卖出与退出',
    title: '买入即封板（持到次日开盘）',
    book: '小冰 playbook：封住就持有到次日开盘，不在封板当天卖（当日也卖不了，T+1）。',
    check: '买入当日收盘 = 涨停价（sealLu）',
    exec: '次日开盘卖出，收益 = 次日开盘价 / 买入价 - 成本',
    risk: '封板不等于安全：次日一字低开怎么办？账户 T+1 只能次日开盘走，这就是隔夜风险的真实代价。',
    filter: r => M(r) && r.sealLu,
    noStat: '⚠️ 这是**事后分类**：只有买完才知道封没封住，事前无法据此下单。95%+ 的胜率是幸存者偏差，不是可获取优势。',
  },
  {
    id: 'exit_touch',
    group: '三、卖出与退出',
    title: '触板未封（卖一半）',
    book: '小冰 playbook：触板未封＝承接不够，一半在涨停价走、一半留到收盘。',
    check: '买入当日最高触及涨停价，但收盘未封（touchLu && !sealLu）',
    exec: '涨停价卖一半，收盘价卖另一半',
    risk: '触板未封是最典型的「看起来很强实则出货」形态，次日大概率低开。',
    filter: r => M(r) && r.touchLu && !r.sealLu,
  },
  {
    id: 'exit_stop',
    group: '三、卖出与退出',
    title: '次日破止损（开盘执行线）',
    book: 'T+1 账户约束 + 庄主《定义风险》：止损价是**次日开盘执行线**，不是当日盘中卖出线。',
    check: '买入当日最低价跌破止损价（开盘 ×0.965）',
    exec: '当日无法卖（T+1），次日开盘无条件走，认亏',
    risk: '回测里止损触发率是真实成本。止损不是可选项，破位不走就是等死。',
    filter: r => M(r) && r.hitStop,
    noStat: '统计里那 15% 的「正收益」来自次日大幅高开——当日破了止损但次日开盘更高。'
      + '这是运气不是纪律，不能当成「不用止损」的理由。',
  },
  {
    id: 'exit_flat',
    group: '三、卖出与退出',
    title: '次日无条件平开走（T+1 默认结算）',
    book: 'T+1 账户铁律：买入当日不能卖，一律次日开盘卖出。这一档是系统默认结算方式。',
    check: '未封板、未触板、未破止损 → 次日开盘正常卖出',
    exec: '次日开盘卖，收益按实际开盘价结算（已扣双边 0.15% 成本）',
    risk: '这一档没有任何保护，收益完全取决于隔夜消息与次日情绪。',
    filter: r => M(r) && !r.sealLu && !r.touchLu && !r.hitStop,
  },

  {
    id: 'exit_openlimit_break',
    group: '三、卖出与退出',
    title: '开盘即涨停（一字开盘）：封住 vs 被砸开',
    book: '本机 2026-12-01 全市场回测（2509 只主板 × 240 日）：开盘价=涨停价的样本里，收盘封住 1628 笔、次日开盘 +4.78%（75.2% 高开）；'
      + '盘中开板没封回去的 469 笔，从当日收盘拿到次日开盘 −3.11%（t=−17.61），仅 17.1% 高开。',
    check: '买入日开盘价 = 涨停价（gap ≈ 涨停幅度）。每天约 2 笔炸板、7 笔封住',
    exec: '封住 → 持到次日开盘；砸开 → **当日了结，不留隔夜**（当天收盘走比拖过夜平均多拿 3.22 个点）。'
      + '下面案例的收益是「按开盘价买入 + 账户 T+1 结算」的对照值，用于对比两种结局的差距，不是你持仓的实际盈亏。',
    risk: '⚠️ 这不是买入信号：开盘价就是涨停价，账户按开盘价抢不到一字。它只回答「手里已经有这票，今天开盘顶一字、盘中开板了怎么办」。'
      + '另注意「开盘强」本身没有预测力——同一天同样顶一字，封住与炸板的次日表现差 7.9 个点，全看有没有封回去。',
    filter: r => M(r) && Math.abs(r.gap - limitPct(r.code, r.name) * 100) < 1.2,
    fromReject: true,
    noStat: '这些是**被引擎否决**的一字开盘样本（gap≈10% 远超可买区间 3%~8%），统计是「假如按开盘价买、次日开盘卖」的对照值，不是可获取收益；'
      + '真正可执行的是「已持仓时当日了结」，其增益按当日收盘价 / 次日开盘价计算。',
  },

  {
    id: 'rule_not_main',
    group: '四、账户硬约束',
    title: '非主板（创业板 / 科创板 / 北交所）',
    book: '账户口径：只能买主板 —— 沪市 600/601/603/605，深市 000/001/002/003。',
    check: '代码前两位不是 60 / 00 → 引擎 `aIsMain()` 判定不可买',
    exec: '直接排除，不管分数多高。曾有过 301313 被打 89 分 S 级的 bug，全靠这道闸拦回来',
    risk: '创业板 20% 涨跌幅看着诱人，账户根本买不了。列进推荐位＝浪费机会成本。',
    filter: r => !isMainBoard(r.code),
    fromReject: true,
    noStat: '账户约束场景只演示「代码判定」，不统计收益：这些票根本不在可交易范围。',
    emptyWhy: '回测输入的 K 线集只抓了主板票（2509 只），创业板/科创板/北交所**一条 K 线都没有**，'
      + '因此无法给这两类票的真实案例 —— 这也正好印证了账户口径：数据侧和交易侧都只做主板。',
  },
  {
    id: 'rule_st',
    group: '四、账户硬约束',
    title: 'ST 股（涨跌幅 5%，不碰）',
    book: '账户口径 + 庄主《三坑清单》：ST 涨跌幅 5%，涨跌停板结构与主板完全不同，战法参数全部失效。',
    check: '股票名称含 ST → 排除',
    exec: '直接排除。ST 的 5% 涨停板会把所有基于 10% 的 gap / 止损参数全部带偏',
    risk: 'ST 看似容易连板，实际流动性差、退市风险实在，不在账户可做范围内。',
    filter: r => isST(r.name),
    fromReject: true,
    noStat: '账户约束场景只演示排除规则，不统计收益。',
    emptyWhy: '历史涨停池数据源（同花顺涨停池）本身已剔除 ST，240 个交易日内 0 条 ST 记录，因此无法给真实案例。',
  },

  /* ===== 五、无历史数据的场景（只讲规则，不编案例）===== */
  {
    id: 'cycle_confirm',
    group: '五、周期与仓位（无历史案例）',
    title: '确认攻击期（7 成仓）',
    book: '周期女王《确认攻击》《仓随势动》：确认攻击期 7 成（7+3 组合，不满仓一只）。',
    check: '空间板确立 + 前交易日领涨出现 + 攻击阵型完整',
    exec: '总仓 ≤70%，单票 ≤40%；龙行刺五阶段更严时取更小值',
    risk: '阶段判错是最大的亏损来源——把退潮当确认，就是满仓接刀。',
    dataBacked: false,
    noDataWhy: '历史公开源没有 9:25 的情绪快照（涨停/跌停家数、板块梯队），无法重建当日周期判定，因此本场景不提供案例。',
  },
  {
    id: 'cycle_yunhua',
    group: '五、周期与仓位（无历史案例）',
    title: '运化攻击期（3 成探路）',
    book: '周期女王《仓随势动》：运化期 3 成探路，探成功加、探失败撤。',
    check: '上个龙头刚死、新方向未确认',
    exec: '总仓 ≤30%，单票 ≤20%',
    risk: '运化期最容易「假确认」，用重仓试错是这类亏损的典型死法。',
    dataBacked: false,
    noDataWhy: '同上，缺当日情绪快照，无法重建周期阶段。',
  },
  {
    id: 'cycle_retreat',
    group: '五、周期与仓位（无历史案例）',
    title: '退潮 / 余温 / 切割期（0 成，直接休息）',
    book: '周期女王《仓随势动》：退潮、余温、切割期一律 0 成。龙行刺 D 周期五禁令 + 总仓 1~2 成。',
    check: '批量天地板 / 连板高度被压 / 高位股集体 A 杀',
    exec: '不买。小冰实盘的阶段限仓函数对退潮期返回上限 0%，买入请求直接被拦',
    risk: '退潮期唯一的正确操作是空仓。任何「跌多了会反弹」的念头都要按回去。',
    dataBacked: false,
    noDataWhy: '周期判定需要当日涨跌停家数与板块数据，历史源不完整。',
  },
  {
    id: 'cycle_ice',
    group: '五、周期与仓位（无历史案例）',
    title: '冰点期（0~1 成，只观察）',
    book: '周期女王：冰点期 0~1 成，只观察不动手。',
    check: '涨停家数极少、连板高度 2 板以下、无空间板',
    exec: '总仓 ≤5%',
    risk: '冰点期抢反弹是典型接飞刀，等确认信号出现再动手。',
    dataBacked: false,
    noDataWhy: '缺当日情绪快照。',
  },
  {
    id: 'cycle_quadrant',
    group: '五、周期与仓位（无历史案例）',
    title: '指数 × 题材四象限（第四象限空仓）',
    book: '龙行刺 1期第03课：指数与题材的四种组合，只有「指数好＋题材好」才做，第四象限（双差）直接空仓。',
    check: '上证指数趋势 × 当日题材强度',
    exec: '引擎 `LXS.quadrant` 输出四象限；第四象限 verdict 直接判空仓',
    risk: '指数与题材背离时最容易骗人——指数红但题材死，看着安全实则无溢价。',
    dataBacked: false,
    noDataWhy: '历史源有指数日 K，但缺当日题材强度（板块涨停梯队），只能算半象限。',
  },
];

/* ---------- 生成 ---------- */
const out = {
  generatedAt: new Date().toISOString().slice(0, 19).replace('T', ' '),
  source: 'data/dragon-backtest-input.json（真实历史涨停池 + 前复权日K）',
  window: { from: dstr(signalDates[0]), to: dstr(signalDates[signalDates.length - 1]), days: signalDates.length },
  universe: { buyable: SAMPLE.length, rejected: REJECT.length },
  note: '案例全部来自历史真实行情，按线上引擎打分后复现 T+1 执行；收益已扣双边 0.15% 成本。这不是某个人的实际成交记录，是「如果按本战法执行会怎样」的复现。',
  scenes: [],
};

for (const s of SCENES) {
  const pool = s.fromReject ? REJECT : SAMPLE;
  const dataBacked = s.dataBacked !== false;
  const entry = {
    id: s.id, group: s.group, title: s.title,
    book: s.book, check: s.check, exec: s.exec, risk: s.risk,
    dataBacked,
    caseCount: 0,
    cases: [],
  };
  if (!dataBacked) {
    entry.noDataWhy = s.noDataWhy;
  } else {
    const good = pickCase(pool, s.filter, 'good');
    const bad = pickCase(pool, s.filter, 'bad');
    for (const c of [good, bad]) {
      if (!c) continue;
      entry.cases.push(slim(c));
    }
    entry.caseCount = entry.cases.length;
    if (s.noStat) entry.statNote = s.noStat;
    const all = pool.filter(s.filter).filter(r => r.ret != null);
    if (all.length) {
      const rets = all.map(r => r.ret);
      const wins = rets.filter(v => v > 0).length;
      entry.stat = {
        n: rets.length,
        winRate: +(wins / rets.length * 100).toFixed(1),
        mean: +(rets.reduce((a, b) => a + b, 0) / rets.length).toFixed(2),
      };
    }
    if (!entry.cases.length) {
      entry.noDataWhy = s.emptyWhy || '该场景在 240 个交易日的历史样本中没有匹配记录。';
    }
  }
  out.scenes.push(entry);
}

fs.writeFileSync(OUT, JSON.stringify(out, null, 2), 'utf8');

/* ---------- 控制台摘要 ---------- */
console.log('\n━━━ 战法学习 · 案例库 ━━━');
console.log('窗口 ' + out.window.from + ' ~ ' + out.window.to + '（' + out.window.days + ' 个交易日）');
console.log('可买 ' + out.universe.buyable + ' 笔 / 否决 ' + out.universe.rejected + ' 笔\n');
let bad = 0;
for (const s of out.scenes) {
  const st = s.stat ? `n=${String(s.stat.n).padStart(4)} 胜率=${String(s.stat.winRate).padStart(5)}% 均值=${String(s.stat.mean).padStart(6)}%` : '（无历史案例）';
  console.log('  ' + s.title.padEnd(34) + ' 案例 ' + s.caseCount + ' | ' + st);
  if (s.dataBacked && s.caseCount === 0) bad++;
  for (const c of s.cases) {
    console.log('      · ' + c.date + ' ' + c.code + ' ' + c.name + ' gap=' + c.gap + '% lbc=' + c.lbc + ' → 收益 ' + c.ret + '%');
  }
}
if (bad) console.log('\n[!] 有 ' + bad + ' 个场景未抽到案例，需检查过滤条件');
console.log('\n已写入 ' + OUT);
