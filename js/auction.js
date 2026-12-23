/**
 * 9:25 集合竞价博弈引擎 v2
 * ------------------------------------------------------------------
 * 定位：每天 9:25 竞价结果出来后，判断"今天有没有值得博弈的短线票"。
 * 依据教材《集合竞价》（庄主/快手庄庄）：
 *   1) 9:15-9:20 可撤单，主力可诱多诱空；9:20-9:25 不可撤单，量价才是真实意图
 *   2) 上方未匹配量看颜色（红肥绿瘦＝多头凶，绿肥红瘦＝空头凶）
 *   3) 教材挂单时间 9:24:40-9:24:55；本系统因用户最快 9:30 成交，改为 9:30 开盘后按开盘价买入
 *   4) 弱转强 → 买单往上 1%~+3%；强转弱 → 卖单往下 5%~-10%（幅度口径，非实际挂单时点）
 * 结合《短线市场三大定律》：强者恒强（昨日身份决定今日溢价）、
 *   物极必反（高位板溢价不足即断板）、能量传递（板块梯队决定跟风空间）。
 *
 * ── v2 改动依据（240 个交易日 / 5797 笔可执行样本的历史回测）──────────
 * server/backtest_auction.js / _tune.js / _robust.js / _risk.js（四层验证）
 *
 * 1) 开板次数：原来「开板≥2 次扣 6 分」→ 改为加分。
 *    回测：开板 0/1/2/3/4 次对应单笔 +0.57%/+0.95%/+1.16%/+1.29%/+1.30%，
 *    完全单调。烂板不是缺点，是筹码换过手的证明。
 * 2) 高开甜点区：3-5% 上移到 4-7%。回测 gap 1-2% 胜率仅 20%（止损率 78.7%），
 *    4-6% 胜率 43%、均值 +0.97%，6-8% 转为 -0.34%。
 * 3) 昨日成交额：新增分层。≥5 亿是关键门槛（+0.95% vs 全池 -0.02%），
 *    <3 亿给负分。之前引擎只看封单不看成交额，方向反了。
 * 4) 封单强度：从"封得越硬越好"降级（IC -0.097，封得越死次日越差）。
 * 5) 止损：统一 -3.5%。原来低开区用「昨收×1.001」，gap 1-2% 时止损距离
 *    只剩 1.4%，59.5% 的样本一买就贴损，胜率被压到 20%。
 * 6) 卖出：账户 T+1，买入当日不能卖；卖出窗口 10:30–15:30，推荐 14:50 前后兑现。
 *    （2026-12-01 改：原口径「次日开盘卖」，本机回测证明开盘是卖出日最差的价格——
 *      次日开盘相对前日收盘平均低开 -0.226%，盘中「收盘/开盘」平均 +0.369%，
 *      S/A/B/C/D 五档尾盘卖全部优于开盘卖，全池 -0.686% → -0.385%。）
 *    T+1 回测（现行引擎口径，20251125~20261120，1239 笔可买样本）：
 *      开盘卖 / 尾盘卖 两个口径并列：
 *      S 级 64 笔  +0.68% / +1.23%（胜率 54.7% / 53.1%）
 *      A 级 171 笔 -0.20% / +0.28%
 *      S+A 合计235 笔 +0.04% / +0.54%
 *      全部可买 1239 笔 -0.69% / -0.39%
 *      —— 只有 S 级是正期望，且 S 级内部的 alpha 几乎全在「连板≥3」（15 笔 +2.71%）。
 *    ⚠️ 2026-12-01：旧版本的「S 级 +1.19% / 60.9%」来自 gap 1%~8% 且不带教材引擎的旧引擎，
 *      已无法复现且高估战绩，已改为上列现行值（详见 BACKTEST_BASE 注释）。
 *    旧 T+0 口径「当日了结 +0.49%」与账户不符，只保留作对照，不作决策依据。
 *
 * 能自动量化的：竞价高开幅度、竞价额/昨日成交额、竞价换手、未匹配买量、
 *   昨日连板/炸板/封单、昨日成交额、板块涨停梯队。
 * 量不出来的：逐秒红绿柱的变化过程（教材的核心手法）——页面会明确标注，
 *   这部分必须自己盯竞价分时图。
 */

const AUCTION_VERSION = '3.4.0';
// v3.4.0（2026-12-07 用户口径）：评级闸门 GATES —— 只有 S 级进推荐/可挂单，
//   A 级只进观察（不给挂单价、不给仓位），B/C/D 不进列表只计数。
//   理由：现行 T+1 引擎下 A 级开盘卖 -0.20%、B 级 -0.42%，只有 S 级是正期望。

/** 教材细则引擎（庄主 + 周期女王）：只提供「能不能做」的边界与可复用细则 */
const TBOOK = (typeof window !== 'undefined' && window.TEXTBOOK) ? window.TEXTBOOK
  : (typeof require === 'function' ? require('./textbook.js') : null);
/** 板别判定（「我只能买主板」的唯一出处，见 js/board.js） */
const BOARD = (typeof window !== 'undefined' && window.BOARD) ? window.BOARD
  : (typeof require === 'function' ? require('./board.js') : null);
/** 龙行刺《龙头猎手交易体系》细则引擎：连板高度、量能、漏斗体检、四象限、竞价三步验证 */
const LXS = (typeof window !== 'undefined' && window.LXS) ? window.LXS
  : (typeof require === 'function' ? require('./textbook_lxs.js') : null);
/** v2.3.0 教材边界层：竞价换手三档 / 高开分档 / 弱转强三档 / 黑名单 / 日历闸门。
 *  只做「能不能做」的边界判定，不改评分、不改 S/A/B/C/D 阈值（阈值仍由回测决定）。 */
const POLICY = (typeof window !== 'undefined' && window.POLICY) ? window.POLICY
  : (typeof require === 'function' ? require('./policy230.js') : null);

/** 是否主板（沪 600/601/603/605 · 深 000/001/002/003）。取不到判定器时按「不可买」处理，不放行。 */
function aIsMain(code) {
  if (BOARD && BOARD.isMain) return !!BOARD.isMain(code);
  if (BOARD && BOARD.boardOf) return BOARD.boardOf(code) === 'main';
  // 兜底：直接按代码前缀判定（与 board.js 口径一致）
  const p = String(code || '').replace(/[^0-9]/g, '').slice(0, 3);
  return ['600', '601', '603', '605', '000', '001', '002', '003'].indexOf(p) >= 0;
}

/** 回测得出的历史基准，用于界面提示（不是承诺，是同一套条件在过去 240 天的统计） */
const BACKTEST_BASE = {
  window: '2025-11-25 ~ 2026-11-20',
  days: 240,
  // ⚠️ 2026-12-01 重新生成：旧数字（64 笔 / 胜率 50.0% / 均值 +2.22%）来自
  //    「引擎口径 = gap 1%~8%、不带教材引擎」的旧版本，已无法复现，且高估了战绩。
  //    下面是**现行引擎**（gap 3%~5%、带教材引擎与龙行刺引擎）的 T+1 口径实测值，
  //    来源 data/auction-backtest-t1-result.json（可用 server/backtest_auction_t1.js 复现）。
  // S 级 = 总分≥82 且昨日已 2 板及以上（强中强）
  sLevel: {
    trades: 64, winRate: 54.7, avgRet: 0.68, plRatio: 0.84, t: 0.65,
    outTrades: 35, outWinRate: 62.9, outAvgRet: 0.58,
  },
  // A 级 = 高分但未进 S 档（含 2 板以外的首板）
  aLevel: {
    trades: 171, winRate: 41.5, avgRet: -0.20, plRatio: 1.08, t: -0.13,
  },
  // S+A 合计
  topLevel: { trades: 235, winRate: 45.1, avgRet: 0.04, t: 0.08 },
  abLevel: { trades: 706, winRate: 43.9, avgRet: -0.12 },
  // 全部可买（主板非ST）—— 负期望，证明「不是所有能买的都值得买」
  allBuyable: { trades: 1239, winRate: 42.2, avgRet: -0.69, t: -3.47 },

  /* ★ 2026-12-01 新增：尾盘卖口径（卖出窗口 10:30–15:30，按次日收盘价结算）
   * 与上面各档逐条对照，是同一批 1239 笔样本，只是卖出价从「次日开盘」换成「次日收盘」。
   * 为什么改：开盘是卖出日最差的价格——次日开盘相对前日收盘平均低开 -0.226%，
   *   而卖出日盘中「收盘/开盘」平均 +0.369%。S/A/B/C/D 五档全部同向改善。
   *   全池 -0.69% → -0.39%（胜率 42.2% → 45.8%），S 级 +0.68% → +1.23%，
   *   A 级 -0.20% → +0.28%（转正），S+A +0.04% → +0.54%。
   * 诚实标注：按「市场最高连板」分组时不单调（max=3 +0.89、max=4 -0.35、5-6 +0.62、
   *   max=7 -0.93、max>=8 +0.78），说明这条边际不来自市场环境，而是收盘/开盘的结构差。
   *   样本外 S+A 尾盘卖 +1.36%/57%（t=1.79），但样本内 S+A 是 -0.34%，内外未完全同向。 */
  closeSell: {
    sLevel: { trades: 64, winRate: 53.1, avgRet: 1.23, t: 1.07, openAvgRet: 0.68 },
    aLevel: { trades: 171, winRate: 49.7, avgRet: 0.28, t: 0.45, openAvgRet: -0.20 },
    topLevel: { trades: 235, winRate: 50.6, avgRet: 0.54, t: 0.98, openAvgRet: 0.04 },
    allBuyable: { trades: 1239, winRate: 45.8, avgRet: -0.39, t: -1.71, openAvgRet: -0.69 },
    outSampleTop: { trades: 121, winRate: 57.0, avgRet: 1.36, t: 1.79 },
    edgePct: 0.30,
  },
  // 龙行刺连板高度分档（全部可买样本内，n 较小，仅供标注参考）
  byLbc: {
    首板: { trades: 1049, winRate: 42.5, avgRet: -0.53 },
    '2板': { trades: 136, winRate: 35.3, avgRet: -1.97 },
    '3板': { trades: 32, winRate: 43.8, avgRet: -1.92 },
    '4板': { trades: 16, winRate: 68.8, avgRet: 1.55 },
    '5板以上': { trades: 6, winRate: 66.7, avgRet: 2.33 },
  },
  // S 级内部再按连板拆：alpha 几乎全在「连板≥3」
  sLevelLbc3: { trades: 15, winRate: 66.7, avgRet: 2.71 },
  outSample: { sTrades: 35, sWinRate: 62.9, sAvgRet: 0.58 },
  perDay: 0.82,
  sPerDay: 0.27,
  // 实战可行性（server/backtest_auction_risk.js）
  risk: {
    dailyOneTotalRet: 48.0,
    maxDrawdown: -6.2,
    maxLoseStreak: 5,
    loseStreak5Rate: 5,
    randomP: 0.02,
    rollingMin: 36.7,
    rollingMax: 56.7,
    rollingNegWindows: 0,
  },
  note: 'S 级＝A 级且昨日已 2 板以上；A 级＝首板 + 高开 4-7% + 昨成交额≥5 亿 + 昨开板≥1 次 + 止损 -3.5% + 触板未封卖一半、封住持次日。',
};

function aNum(v, fb = null) {
  return (v == null || v === '' || isNaN(v) || !isFinite(v)) ? fb : Number(v);
}
function aRound(v, n = 2) { return v == null ? null : +Number(v).toFixed(n); }
function aYi(v) { return aNum(v, 0) / 1e8; }
// 概念标签降噪：东财 c 字段混入资金通道、指数成分、市值估值、地域、财报公司行为等
// 非题材标签，上屏前剔除；剔除后为空则留 null，不臆造空数组。
const CONCEPT_NOISE_RE = /(融资融券|股通|机构重仓|重仓|私募|基金|QFII|北向|富时|罗素|标准普尔|MSCI|HS300|深成|深证|中证|上证380|上证|创业板综|转债|AH股|增发|定增|盘股|成长$|价值$|价值股|风格|市盈率|市净率|破净|破发|股权分散|超跌|股东户数|回购|减持|增持|股权激励|受限|连续亏损|分红|中报|年报|三季报|海外业务|参股银行|专精特新|风险提示|板块$|特区|三角|京津冀|雄安|西部大开发|自贸区|振兴|昨日|今日|近期|最近|热股|振幅|连板|涨停|跌停|龙虎榜|质押|复盘|题材股|反转股|低价股|百元股|ST股|外资背景|控制权变更|养老金|解禁|贬值受益|社保|保险新进|百日新高|重组|并购|新进$|次新股)/;
function cleanConcept(list) {
  const out = (list || []).filter(t => t && typeof t === 'string' && !CONCEPT_NOISE_RE.test(t));
  return out.length ? out.slice(0, 6) : null;
}
function aClamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

/* ── 晋级率环境闸（C2 宽口径，回测 240 日 1211 笔）────────────────
 * 回测分档（开盘卖主口径，成本 0.15%）：
 *   晋级率 <10%  n=42  开 -4.11% / 收 -3.89%；10–20% n=516 开 -1.45% / 收 -0.96%；
 *   20–30% n=524 开 -0.27% / 收 +0.08%；≥30% n=129 开 +1.77% / 收 +1.03%，胜率 53.5%。
 * 单调梯度；≥30% 组 open t=3.93、close t=2.22 双显著。<10% 样本偏薄（n<100），
 * 只作谨慎提示、不硬否决。晋级率来自前一交易日记录 T+1 回填的 nextPromote；缺则 unknown。
 * 本闸只调热度/给标签，不改阶段闸门与空仓红线（否决层仍由周期机 + emptySignals 负责）。 */
function promoEnv(promo) {
  const p = aNum(promo, null);
  if (p == null) return { key: 'unknown', label: '晋级率未知', heat: 0, note: null };
  if (p >= 30) return { key: 'hot', label: '强势接力', heat: 8, note: '昨涨停票今日晋级率 ' + p.toFixed(1) + '%，接力环境强' };
  if (p < 10) return { key: 'freeze', label: '冰点接力', heat: -8, note: '昨涨停票今日晋级率仅 ' + p.toFixed(1) + '%，晋级极弱，追高易被套' };
  return { key: 'neutral', label: '中性接力', heat: 0, note: null };
}
/* ── 评级闸门（唯一真源，2026-12-07 用户口径）──────────────────────
 * 只有 S 级进推荐、可挂单、可建仓；A 级只进观察（不给挂单价、不给仓位）；
 * B/C/D 不进列表，只计数、折叠。
 * 依据（现行 T+1 引擎，240 日 1239 笔）：
 *   S 级 64 笔 胜率 54.7%，开盘卖 +0.68% / 尾盘卖 +1.23%（样本外 +0.58%）；
 *   A 级 171 笔 胜率 41.5%，开盘卖 -0.20% / 尾盘卖 +0.28%；B 级以下为负。
 * 除 S 以外没有任何一档是「扣掉成本后还能站住」的正期望，所以闸门只开 S。
 * 改动必须同时覆盖：picks/watch、auction_order.js 的 CRITERIA、papersim 建仓、
 * app.js 渲染、wxtext 文案、portfolio/plain 纪律、morning/buypoint/topstrategy/live。
 */
const GATES = {
  exec: ['S'],          // 可挂单 / 可建仓 / 可写「可买」
  watch: ['A'],         // 只观察：不出现挂单价、仓位、可买字样
  block: ['B', 'C', 'D'] // 不进列表，只计数并折叠
};
function isExecGrade(g) { return GATES.exec.indexOf(g) >= 0; }
function isWatchGrade(g) { return GATES.watch.indexOf(g) >= 0; }
function isTopGrade(g) { return isExecGrade(g) || isWatchGrade(g); }   // 「顶尖档」= S + A（仅用于展示分层）
function gradeText(g) {
  return isExecGrade(g) ? '可挂单' : isWatchGrade(g) ? '只观察' : '回避';
}

/** 阶段：竞价数据能不能用 */
function phaseInfo(now, dataPhase, tradeDay) {
  const t = now || new Date();
  const day = t.getDay();
  // 2026-12-12：休市日即使服务端给的是 replay（上一交易日复盘），也不能算「今天可用」
  if (tradeDay === false || day === 0 || day === 6) {
    return { key: 'holiday', label: '周末休市', usable: false,
      hint: tradeDay === false ? '今天不是交易日，看的是上一交易日的复盘' : '非交易日' };
  }
  if (dataPhase === 'replay') {
    return { key: 'replay', label: '复盘模式', usable: true,
      hint: '用当日分时 09:30 第一根还原 9:25 撮合价，可用于复盘校验' };
  }
  const hm = t.getHours() * 100 + t.getMinutes();
  if (hm < 915) return { key: 'pre', label: '盘前', usable: false, hint: '9:15 才开始有竞价数据' };
  if (hm < 920) return { key: 'auction_open', label: '竞价可撤单', usable: false,
    hint: '9:15-9:20 可撤单，主力会诱多诱空，此时结论仅供参考' };
  if (hm < 925) return { key: 'auction_locked', label: '竞价锁单中', usable: false,
    hint: '9:20-9:25 不可撤单，量价才真实；9:25 出结果后再看' };
  if (hm < 930) return { key: 'ready', label: '竞价已定', usable: true,
    hint: '9:25 竞价出结果（选股用），9:30 开盘后按开盘价买入' };
  if (hm < 1030) return { key: 'open', label: '买入窗口', usable: true,
    hint: '9:30-10:30 按开盘价买入一笔（容忍小幅滑点），10:30 后不再开新仓' };
  if (hm < 1500) return { key: 'after-buy', label: '已过买点', usable: true,
    hint: '10:30 后不再开新仓，只做持仓管理；当日无论涨跌都不卖（T+1）' };
  return { key: 'closed', label: '已收盘', usable: true, hint: '当日复盘' };
}

/** 昨日身份分：决定今天该不该给溢价（强者恒强 / 物极必反） */
function scoreIdentity(it, out) {
  let s = 0;
  const lbc = aNum(it.lbc, 0);
  const st = it.ystatus;

  if (st === 'limit_up') {
    // 回测：连板高度 IC -0.05（越高越差），只保留很弱的加分，避免"见板就追"
    if (lbc >= 6) { s += 1; out.tags.push(lbc + '连板'); out.risks.push('连板高度≥6，随时可能分歧'); }
    else if (lbc === 5) { s += 3; out.tags.push('5板'); }
    else if (lbc === 4) { s += 5; out.tags.push('4板'); }
    else if (lbc === 3) { s += 6; out.tags.push('3板'); }
    else if (lbc === 2) { s += 7; out.tags.push('2板'); }
    else { s += 6; out.tags.push('首板'); }

    // 封单：回测 IC -0.097，封得越死次日越差（溢价已被封单买走）。
    // 只留"封单太薄"的负分，硬封不再加分。
    const sealRatio = aNum(it.amount, 0) > 0 ? aNum(it.sealFund, 0) / aNum(it.amount, 0) : null;
    if (sealRatio != null) {
      if (sealRatio >= 0.3) { out.tags.push('硬封'); }
      else if (sealRatio < 0.06) { s -= 5; out.risks.push('昨日封单薄（占成交 ' + (sealRatio * 100).toFixed(0) + '%），容易开板'); }
    }

    // 开板次数：v2 反转。回测单调为正，烂板＝筹码换手充分
    const bc = aNum(it.breakCount, 0);
    if (bc >= 3) { s += 11; out.reasons.push('昨日开板 ' + bc + ' 次，筹码换手充分（回测最优区间）'); }
    else if (bc === 2) { s += 8; out.reasons.push('昨日开板 2 次，分歧换手'); }
    else if (bc === 1) { s += 5; out.reasons.push('昨日开板 1 次，不算硬封'); }
    else { out.risks.push('昨日一次没开板，封得太死，次日溢价通常已被榨干'); }
  } else if (st === 'broken') {
    s += 3; out.tags.push('昨日炸板');
    out.risks.push('昨日炸板，只有竞价超预期才值得试');
  } else {
    out.tags.push('非涨停股');
  }
  return s;
}

/** 竞价价格分：高开幅度落在哪一档
 *  v2.3.41：按身位分两套甜点区——庄主两个买点本来就不一样
 *    · 首板 1进2（lbc=1）：教材《1 进 2》3–7%，回测 5–7% 段 46.6%/−0.04% 比 3–5% 的 45.1%/−0.24% 还好，8% 以上才差
 *    · 连板弱转强（lbc≥2）：教材《集合竞价》3–5%，超 5% 空间不够
 */
function scoreGap(it, out) {
  const gap = aNum(it.gap, 0);
  const px = aNum(it.aucPrice, 0);
  const lu = aNum(it.limitUp, 0);
  const lbc = aNum(it.lbc, 0);
  const first = lbc === 1;          // 昨日首板 → 今天 1进2
  const hi = first ? 7 : 5;         // 该身位的教材上限
  const oneWord = lu > 0 && px >= lu - 0.005;
  let s = 0;

  if (oneWord) {
    // 2026-12-14 用户口径：一字/开盘封板票不再额外压分、不压评级，
    // 按其他维度真实评级后进推荐/观察列表展示（挂「一字·封板·实盘不买」标签）；
    // 实盘四账户仍由 buyable 闸门 + 执行器拦截，一字板一律不买。
    out.tags.push('竞价涨停');
    out.risks.unshift('一字/开盘封板：竞价买不到，实盘不买入（仅展示）');
  } else if (gap > hi + 1) {
    s -= 10; out.risks.push('高开 ' + gap.toFixed(1) + '%，超过' + (first ? ' 7%（1进2 上限）' : ' 5%') +
      '，回测这一档胜率明显掉档，不接');
  } else if (gap > hi) {
    s -= 4; out.risks.push('高开 ' + gap.toFixed(1) + '%，已贴' + (first ? ' 7%' : ' 5%') + '上限，空间不够别追');
  } else if (first && gap >= 5) {
    s += 10; out.reasons.push('首板 1进2 高开 ' + gap.toFixed(1) + '%，落在 5%~7% 甜点段（回测 46.6%，优于 3%~5% 的 45.1%）');
  } else if (gap >= 3) {
    s += 14; out.reasons.push('高开 ' + gap.toFixed(1) + '%，正落在最优区间 3%~' + hi + '%（留有冲涨停空间）');
  } else if (gap >= 2) {
    s += 7; out.reasons.push('高开 ' + gap.toFixed(1) + '%，偏弱但可做（庄主《集合竞价》：弱转强买单往上 1%~3%）');
  } else if (gap >= 1) {
    // 修正：原来这里有两条连续的 `gap >= 1` 分支，第二条永远不可达，
    // 导致 1%~2% 这档只加 1 分就过去了（回测该档胜率仅 20%）。这里合并成一条。
    s -= 4; out.risks.push('高开仅 ' + gap.toFixed(1) + '%，溢价不足，回测这一档胜率仅 20%，别做');
  } else if (gap >= -1) {
    s -= 6; out.risks.push('平开，溢价消失');
  } else if (gap >= -3) {
    s -= 9; out.risks.push('低开 ' + gap.toFixed(1) + '%，资金不认');
  } else {
    s -= 14; out.risks.push('大幅低开 ' + gap.toFixed(1) + '%，走弱');
  }

  // 昨日涨停今日却不给溢价 = 断板前兆（教材：强转弱，竞价直接走）
  if (it.ystatus === 'limit_up') {
    if (gap < 0) { s -= 10; out.risks.unshift('昨日涨停今日低开，溢价消失→断板，持仓者竞价走'); }
    else if (gap < 2) { s -= 8; out.risks.unshift('昨日涨停今日仅 +' + gap.toFixed(1) + '%，接力盘不愿接'); }
    else if (aNum(it.lbc, 0) >= 3 && gap < 3) { s -= 5; out.risks.push('高位板溢价不足，注意断板'); }
  }
  // 昨日炸板今日高开 = 弱转强（教材典型买点）
  if (it.ystatus === 'broken' && gap >= 2) {
    s += 8; out.reasons.push('昨日炸板今日高开 ' + gap.toFixed(1) + '%，弱转强');
  }
  return { s, oneWord, gap };
}

/** 竞价量能分：竞价额/昨日成交额 是抢筹强度最硬的量化代理
 *
 *  ⚠️ 有效性防护（2026-12-01 修复一个真 bug）：
 *   服务端的 auc_amt 取的是「当前快照的累计成交额」，只有在 9:15~9:30 竞价时段
 *   它才等于竞价成交额；收盘后取到的是全天成交额，与昨日全天成交额几乎相等，
 *   于是 amRatio 恒等于 100%、aucTurn 高达几千 %。
 *   实测 2026-11-30 收盘后快照：255 只票 amRatio 全部 = 100.0%，
 *   原来这里会给每只票都加「竞价额占昨日成交 100%，抢筹极强」+14 分 —— 全是假的。
 *   物理上竞价额不可能超过昨日全天成交额，所以 amRatio > 100% 即判定为脏数据。
 */
function scoreVolume(it, out, mode) {
  let s = 0;
  const ar = aNum(it.amRatio, null);
  // 数据有效性判断（三重保险，取任一成立即判无效）：
  //   ① 服务端 auctionValid=false —— 快照不在 9:15~9:30 竞价时段，取到的是全天数据；
  //   ② amRatio > 100 —— 竞价额不可能超过昨日全天成交额；
  //   ③ aucTurn > 30 —— 真实竞价换手在 0~3%，超过 30% 必然是全天换手。
  const dirty = (it.amValid === false)
    || (it.auctionValid === false && it.amValid !== true)
    || (ar != null && ar > 100)
    || (aNum(it.aucTurn, null) > 30);
  if (dirty) {
    out.risks.push('竞价量能数据无效（当前非竞价时段快照，取到的是全天成交数据），本项不计分');
  } else if (ar != null) {
    if (ar >= 12) { s += 14; out.reasons.push('竞价额占昨日成交 ' + ar.toFixed(1) + '%，抢筹极强'); }
    else if (ar >= 8) { s += 12; out.reasons.push('竞价额占昨日成交 ' + ar.toFixed(1) + '%，抢筹明显'); }
    else if (ar >= 4) { s += 8; out.reasons.push('竞价额占昨日成交 ' + ar.toFixed(1) + '%，有资金'); }
    else if (ar >= 2) { s += 4; }
    else if (ar >= 1) { s += 0; }
    else { s -= 8; out.risks.push('竞价额不足昨日成交 1%，没人抢'); }
  } else {
    s -= 2;
  }

  // 昨日成交额：v2 新增，回测里最稳的可量化因子之一（IC +0.061，t=3.44）
  // 逻辑：量太小的票没资金参与，拉起来也没人接；5-10 亿是流动性和弹性的平衡点
  const amt = aYi(it.amount);
  if (amt >= 20) { s += 4; out.reasons.push('昨日成交 ' + amt.toFixed(0) + ' 亿，量很足'); }
  else if (amt >= 10) { s += 7; out.reasons.push('昨日成交 ' + amt.toFixed(0) + ' 亿，资金活跃'); }
  else if (amt >= 5) { s += 9; out.reasons.push('昨日成交 ' + amt.toFixed(1) + ' 亿（回测最优区间）'); }
  else if (amt >= 3) { s += 3; }
  else if (amt > 0) { s -= 8; out.risks.push('昨日成交仅 ' + amt.toFixed(1) + ' 亿，资金关注度太低'); }

  const at = aNum(it.aucTurn, null);
  // 竞价换手同理：aucTurn 用的是「当前快照成交量 / 流通股本」，
  // 只有竞价时段才是竞价换手；收盘后是全天换手（实测最高 3053%），不能用来判断抢筹。
  const turnDirty = dirty || (at != null && (at > 30 || at < 0));
  if (turnDirty) {
    out.risks.push('竞价换手数据无效（当前非竞价时段快照，取到的是全天换手），本项不计分');
  } else if (at != null) {
    if (at >= 3) { s += 5; out.reasons.push('竞价换手 ' + at.toFixed(1) + '%，筹码在换手'); }
    else if (at >= 1.5) { s += 3; }
    else if (at < 0.3) { s -= 3; out.risks.push('竞价换手仅 ' + at.toFixed(2) + '%，参与度低'); }
  }

  if (mode === 'live') {
    const br = aNum(it.bidRatio, null);
    if (br != null && br >= 20) { s += 6; out.reasons.push('未匹配买量/昨日成交 ' + br.toFixed(0) + '%，买不到'); }
    else if (br != null && br >= 5) { s += 3; }
  }
  return s;
}

/** 板块梯队 + 市值适配 + 主线判断（庄主《龙头板块如何形成》三板斧） */
function scoreContext(it, out, ctx) {
  let s = 0;
  const sc = aNum(it.sectorCount, 0);

  // 庄主：主线板块前20名占5只以上且连续一段时期 + 有连板梯队（高标—中位—低位）
  // 教材细则引擎统一口径：sc>=5 且板块涨幅榜前3 = 主线
  if (TBOOK && TBOOK.mainSector) {
    const sectorRank = (ctx && ctx.sectorRank) || [];
    // 板块连板梯队：取该板块内最高连板数（ctx.sectorMaxLbc 由 build 预先统计）
    const lbcMax = (ctx && ctx.sectorMaxLbc && ctx.sectorMaxLbc[it.sector]) || 0;
    const ms = TBOOK.mainSector(sc, sectorRank, it.sector, lbcMax);
    s += ms.score;
    out.reasons.push(ms.text);
    if (ms.isMain) out.tags.push('主线板块');
    else if (sc <= 1) out.risks.push(ms.text);
  } else {
    const isMainSector = sc >= 5 && (ctx && ctx.sectorRank && ctx.sectorRank.slice(0, 3).some(x => x.sector === it.sector));
    if (isMainSector) {
      s += 8;
      out.reasons.push('「' + (it.sector || '同板块') + '」昨日 ' + sc + ' 只涨停，属主线板块（庄主：前20占5只+连板梯队=主线）');
    } else if (sc >= 5) {
      s += 6;
      out.reasons.push('「' + (it.sector || '同板块') + '」昨日 ' + sc + ' 只涨停，梯队完整');
    } else if (sc >= 3) {
      s += 4;
      out.reasons.push('「' + (it.sector || '同板块') + '」昨日 ' + sc + ' 只涨停');
    } else if (sc <= 1) {
      s -= 3;
      out.risks.push('板块跟风，非主线（庄主：竞价没动、盘中跟板块涨停的=跟风，不是目标）');
    }
  }

  const mv = aYi(it.floatMv);
  if (mv >= 20 && mv <= 100) s += 3;
  else if (mv > 300) { s -= 3; out.risks.push('流通盘 ' + mv.toFixed(0) + ' 亿，偏大不好拉'); }
  else if (mv > 0 && mv < 12) { s -= 2; out.risks.push('流通盘仅 ' + mv.toFixed(0) + ' 亿，容量小易被砸'); }
  return s;
}

/** 竞价三要素共振（庄主《第四讲：预期与竞价》）
 *  原文：「竞价涨幅 / 竞价量 / 竞价金额」三要素共振 = 承接变强
 *  原文：「今天比昨天强，主动性买入远大于主动/被动卖出」
 *
 *  【重要】只标记，不加分。
 *  项目铁律：教材定边界、回测定档位。分数阈值（82 分 = A/S 级）是 240 天回测
 *  校准出来的，一旦这里额外加分，分数分布整体上移、阈值就失效了（实测 82 分以上
 *  从个位数涨到 12 只）。所以共振信息只作为展示与排序参考，不进分数。
 */
function scoreResonance(it, out) {
  if (!TBOOK || !TBOOK.resonance) return 0;
  const r = TBOOK.resonance(it);
  out.resonance = r;
  if (r.score > 0) {
    out.tags.push('承接变强');
    out.reasons.push('竞价三要素：' + r.text);
  } else if (r.score < 0) {
    out.risks.push('竞价三要素：' + r.text);
  }
  return 0;
}

/** 前交易日领涨认定（周期女王《确认攻击的识别与把握》）
 *  原文：「10日涨幅榜前10个中，前交易日涨停时间最早的那一个是领涨」
 *  领涨 = 攻击阵型核心（空间板 + 前交易日领涨），是教材体系里最该盯的那一只。
 *
 *  【重要】只标记，不加分（同 scoreResonance：不能动分数分布）。
 *  领涨是「该盯哪只」的抓手，不是「这只更好」的证据——分数高低仍由回测口径决定。
 */
function scoreLeadership(it, out, ctx) {
  if (!TBOOK || !TBOOK.findLeader || !ctx || !ctx.leader) return 0;
  const lead = ctx.leader;
  if (!lead || !lead.ok) return 0;
  if (String(lead.code) === String(it.code)) {
    out.tags.push('前交易日领涨');
    out.reasons.push('前交易日领涨：' + lead.text + '（周期女王：攻击阵型核心＝空间板＋前交易日领涨）');
    return 0;
  }
  // 同板块的次新标的是「护法/协同」，教材：护法身位比空间板低一个身位
  if (lead.sector && lead.sector === it.sector && aNum(it.lbc, 0) >= 1) {
    out.tags.push('领涨同板块');
    out.reasons.push('与前交易日领涨同属「' + lead.sector + '」（护法/协同角色）');
  }
  return 0;
}

/** 高度硬上限（庄主《龙首阴战法》：超过 5 个连续涨停不买） */
function checkHeight(it, out) {
  if (!TBOOK || !TBOOK.heightLimit) return { blocked: false };
  const h = TBOOK.heightLimit(it);
  if (h.text) {
    if (h.blocked) out.risks.unshift(h.text + '（' + h.cite + '）');
    else out.risks.push(h.text);
  }
  return h;
}

/** 预期差判断（庄主《短线预期与超预期》）
 *  超预期 = 实际表现强于预期 → 吃肉成功率80%
 *  不及预期 = 实际表现弱于预期 → 必须执行纪律割肉
 */
function scoreExpectation(it, out) {
  let s = 0;
  const gap = aNum(it.gap, 0);
  const ystatus = it.ystatus;
  const lbc = aNum(it.lbc, 0);

  // 教材统一口径（庄主《短线预期与超预期》）：预期基准 = 昨日身份决定今日合理开盘
  //   昨日涨停 → 预期高开；昨日炸板 → 预期低开；昨日非涨停 → 预期平开
  // 实际显著高于基准 = 超预期（教材：直接上车）；显著低于基准 = 不及预期（教材：及时下车）
  //
  // 【重要】教材口径只用于「判定 + 标注」，不再叠加分数。
  // 原因：下面按 ystatus 分支的那几段已经把超预期/不及预期算过分了，
  // 教材口径再算一遍就是重复计分，会把整体分布推高、让回测校准的 82 分阈值失效
  // （实测 82 分以上从 5 只涨到 10 只）。此处保留判定结果供页面展示与说明。
  if (TBOOK && TBOOK.expectation) {
    const ex = TBOOK.expectation(it);
    out.expectation = ex;
    if (ex.key === 'over') {
      out.reasons.push(ex.text + '（庄主：超预期=直接上车，吃肉成功率 80%）');
    } else if (ex.key === 'under') {
      out.risks.push(ex.text + '（庄主：不及预期及时下车换强）');
    } else if (ex.key === 'bad') {
      out.risks.unshift(ex.text + '（庄主：强转弱，竞价直接走）');
    } else if (ex.key === 'meet') {
      out.reasons.push(ex.text);
    }
  }

  // 昨日烂板/炸板/尾盘封板 → 预期低开 → 实际高开 = 超预期
  if (ystatus === 'broken' && gap >= 3) {
    s += 6;
    out.reasons.push('昨日炸板烂板 → 预期低开 → 实际高开 ' + gap.toFixed(1) + '% = 弱转强（庄主：弱转强，直接上车）');
  } else if (ystatus === 'broken' && gap >= 0) {
    s += 3;
    out.reasons.push('昨日炸板 → 未低开 = 该弱不弱（庄主：该弱不弱就是强）');
  } else if (ystatus === 'broken' && gap < 0) {
    s -= 5;
    out.risks.push('昨日炸板今日低开 → 符合预期（弱），不是超预期买点');
  }

  // 昨日强板（早盘封板/一字）→ 预期高开 → 实际低开 = 不及预期
  if (ystatus === 'limit_up' && lbc >= 1) {
    if (gap < 0) {
      s -= 8;
      out.risks.unshift('昨日涨停今日低开 → 溢价消失 → 断板前兆（庄主：强转弱，竞价直接走）');
    } else if (gap < 2) {
      s -= 5;
      out.risks.unshift('昨日涨停今日仅 +' + gap.toFixed(1) + '% → 接力盘不愿接（庄主：不及预期）');
    } else if (gap >= 3 && gap <= 5) {
      s += 2;
      out.reasons.push('昨日涨停今日高开 ' + gap.toFixed(1) + '% → 符合预期，有承接');
    }
  }

  // 昨日非涨停 → 预期平开或低开 → 实际高开 = 超预期（弱转强）
  if (ystatus !== 'limit_up' && ystatus !== 'broken' && gap >= 3) {
    s += 5;
    out.reasons.push('昨日非涨停 → 今日高开 ' + gap.toFixed(1) + '% = 超预期弱转强');
  }

  return s;
}

/** 生成执行计划（教材挂单口径 + 240 天回测校准过的止损与卖出） */
function buildPlan(it, info, ctx) {
  const px = aNum(it.aucPrice, 0);
  const pre = aNum(it.preClose, 0);
  const lu = aNum(it.limitUp, 0);
  const isYesterdayLimit = it.ystatus === 'limit_up';
  const weakToStrong = it.ystatus === 'broken' && aNum(it.gap, 0) >= 2;

  // 买入价：教材"弱转强挂现价+1%~+3%"；强转强在开盘价上方 0.5% 内接
  let buyLow, buyHigh;
  if (info.oneWord) {
    buyLow = buyHigh = lu;
  } else if (weakToStrong) {
    buyLow = aRound(px * 1.01);
    buyHigh = aRound(px * 1.03);
  } else {
    buyLow = aRound(px * 0.995);
    buyHigh = aRound(px * 1.005);
  }

  // 止损：v2 统一 -3.5%。
  // 旧版对昨日涨停股用「昨收×1.001」当止损（跌破昨收＝断板），在 gap 只有 1~2% 时
  // 止损位离买入价只有 1.4%，59.5% 的样本一买就贴损，把胜率压到 20%。
  // 回测确认：止损放在 -2.5% ~ -4.5% 之间结果几乎一致，赚钱靠选股不靠止损松紧，
  // 所以取常规的 3.5%，宁可让「跌破昨收」做提示，不做硬止损。
  const stop = aRound(px * 0.965);
  const breakLine = isYesterdayLimit ? aRound(pre * 1.001) : null;
  const breakNote = breakLine != null && breakLine > stop
    ? '；跌到 ' + breakLine + '（昨收）算断板，先减一半'
    : '';
  const target1 = lu || aRound(px * 1.07);

  const pos = it.ystatus === 'limit_up'
    ? (aNum(it.lbc, 0) >= 3 ? '≤10%（高位板轻仓）' : '≤20%')
    : '≤10%（试错仓）';

  return {
    // buyLow/buyHigh/stopPrice 是给「今日买点」页用的**数值**版本。
    // buyZone/stopLoss 那些是给人看的中文串，不要拿去做数字比较（解析字符串迟早出错）。
    buyLow: buyLow, buyHigh: buyHigh, stopPrice: stop,
    orderTime: info.oneWord ? '一字封死买不到，放弃（9:30 开盘也买不进）'
      : '9:30 开盘后按开盘价买入一笔（买点＝开盘价 -0.5%~+1%，容忍小幅滑点）；10:30 后不再开新仓',
    buyZone: buyLow === buyHigh ? buyLow + ' 元（涨停排队）' : buyLow + ' ~ ' + buyHigh + ' 元',
    // T+1：当天买的当天不能卖；用户只在开盘买一笔，参与不了盘中确认，所以 trigger 只讲开盘买入与次日
    trigger: info.oneWord ? '一字封死买不到，不排队等开板（那是盘中动作，赶不上）'
      : '9:30 开盘后买入一笔即完成，不设盘中二买、不做回踩确认。当日无论涨跌都不卖（T+1）',
    stopLoss: stop + ' 元（-3.5%）' + breakNote + '；T+1 下这是**次日**的执行线，不是当日盘中止损',
    target: target1 + ' 元（涨停）→ 封住则次日卖出窗口处理（10:30–15:30，推荐 14:50 前后）',
    // 卖出窗口 2026-12-01 改：原来写死「次日开盘兑现」，但本机 240 日 1239 笔回测显示
    // 次日开盘相对前日收盘平均还低开 -0.226%，而卖出日盘中「收盘/开盘」平均 +0.369%，
    // → 开盘是整个卖出日最差的价格。改到 10:30–15:30 的盘中窗口后：
    //   全池均值 -0.686% → -0.385%，S 级 +0.682% → +1.229%，S/A/B/C/D 五档全部同向改善。
    hold: 'T+1 硬约束：今日买入的，最早次日（下一个交易日）才能卖。卖出窗口是次日的 10:30–15:30'
      + '，推荐 14:50 前后兑现——回测里尾盘卖的均值比开盘卖高 0.30 个点，开盘是当天最差的价格。'
      + '不猜反弹、不摊平（《如何处理套牢、失败与止损》）',
    position: pos,
  };
}

/** 单只打分 */
function scoreItem(it, ctx) {
  const info = { tags: [], reasons: [], risks: [] };
  const gapInfo = scoreGap(it, info);
  const oneWord = gapInfo.oneWord;
  info.oneWord = oneWord;

  // 教材硬边界：庄主《龙首阴战法》超过 5 连板不买（先判，后面仍然打分但会被否决）
  const height = checkHeight(it, info);

  // ── 龙行刺细则（连板高度 / 量能 / 漏斗体检 / 昨日一字）────────────
  // ⚠️ 重要：连板高度、量能这两条**只做展示与参考，不进分数**。
  //   曾经试过把「连板≥3 +8分 / 成交额≥5亿 +6分」直接加到总分里，
  //   回测（20251125~20261120，1239 笔可买样本）结果：S 级从 64 笔膨胀到 136 笔，
  //   均值由 +0.682% 变成 -0.767%、胜率 54.7%→44.9% —— **直接毁掉策略**。
  //   原因：原分档靠「总分≥82 且连板≥2」筛出高胜率票，加成把 2/3 板中庸票灌进 S 档。
  //   真相是：S 级内部的 alpha 几乎全在「连板≥3」（n=15，+2.71%），
  //   2 板那部分基本持平（≈0）—— 所以高度用来**标注优先级**，不用来抬分。
  //   漏斗（价格/市值/量能门槛）在本机被证伪或方向相反 → 只做提示标签。
  const lxsHeight = LXS ? LXS.heightWeight(it) : null;
  const lxsAmount = LXS ? LXS.amountWeight(it) : null;
  const lxsFunnel = LXS ? LXS.funnel(it) : null;
  const lxsGuard = LXS ? LXS.heightGuard(it) : null;
  const lxsOneWord = LXS ? LXS.oneWordRule(it) : null;
  // 龙行刺板块类规则（R38 板块合力 / R44 板块负反馈，v2.3.64）：只做提示，不改分数、不否决
  const lxsSector = (LXS && LXS.sectorRules) ? LXS.sectorRules(it, ctx && ctx.sectorDt) : null;

  let score = 50;
  score += scoreIdentity(it, info);
  score += gapInfo.s;
  score += scoreVolume(it, info, ctx.mode);
  score += scoreContext(it, info, ctx);
  score += scoreExpectation(it, info);
  score += scoreResonance(it, info);
  score += scoreLeadership(it, info, ctx);
  score = Math.round(aClamp(score, 0, 100));

  // v2 阈值按 240 天分数分层重新校准：
  //   >=82 分 197 笔 / 胜率 44.7% / 均值 +1.24%（t=2.79）
  //   >=84 分 115 笔 / 胜率 49.6% / 均值 +1.44%
  //   旧阈值 80 分只有 41.5%，属于"分数通胀"后门槛失效
  //
  // v3 新增 S 级（强中强）：A 级里昨日已经 2 板及以上的。
  //   回测（backtest_auction_risk.js 实验六）：
  //     A 级全部 197 笔 +1.24% / 胜率 44.7%
  //     A 级且≥2板 64 笔 +2.22% / 胜率 50.0%（样本外 28 笔 +1.56% / 50.0%）
  //   现实假设（买入按竞价价、卖出打 0.5% 折）下 +1.93%；
  //   最悲观假设（买入追 0.8%、止损滑 1%、触板少卖 1.5%）下仍 +0.43%，
  //   而普通 A 级在同一假设下是 -0.52%。→ 2 板是抗滑点的关键条件。
  //   教材口径：《短线市场三大定律》强者恒强——2 板说明资金已连续两日认可。
  let grade, label;
  if (score >= 82 && aNum(it.lbc, 0) >= 2) { grade = 'S'; label = '强中强'; }
  else if (score >= 82) { grade = 'A'; label = '值得博弈'; }
  else if (score >= 75) { grade = 'B'; label = '观察确认'; }
  else if (score >= 65) { grade = 'C'; label = '放弃'; }
  else { grade = 'D'; label = '回避'; }

  // 一字/封板票：展示不压级（2026-12-14 口径），但 buyable 闸门仍排除，实盘四账户不买。
  // v2：可执行区间收紧到 4%~7%（回测 1-3% 与 7-8% 都是负期望，不再给假买点），
  //     并要求昨日成交额 ≥3 亿（数据缺失时不误杀）
  // v3.2 修正：scoreGap 的最优区间是 3%~5%，AO.CRITERIA 也是 gapLow:3/gapHigh:5，
  //     但这里仍写着 4%~7% —— 导致 3.0%~4.0% 的票"打分很好却被判不可成交"，
  //     而 5.0%~7.0% 的票"打了低分却标成可买"，与执行器口径自相矛盾。
  //     统一到 3%~5%（与 scoreGap / auction_order.js CRITERIA / 用户明确口径一致）。
  const gapV = aNum(it.gap, 0);
  const amtYi = aYi(it.amount);
  const amtOk = amtYi <= 0 || amtYi >= 3;
  // 主板限制（账户硬约束，最高优先级）：创业板/科创板/北交所一律不可买。
  // 之前这条漏在评分引擎里，导致创业板票（如 301313）被打成 S 级并标 buyable，
  // 到执行器才被拦下——页面上却显示成"可买"。现在前置到引擎层。
  const mainOk = aIsMain(it.code);
  if (!mainOk) {
    info.risks.unshift('非主板（' + (BOARD && BOARD.boardName ? BOARD.boardName(it.code) : '非主板')
      + '），账户不能买');
  }
  // 龙行刺《2期第1课》：昨日一字封板的票，次日竞价直接买「非常错误」，
  // 必须等分歧转一致 —— 那是盘中动作，本系统赶不上，故今日直接放弃。
  if (lxsOneWord && lxsOneWord.blocked) {
    info.risks.unshift(lxsOneWord.text);
  }
  // 龙行刺《1期第9课》：5 进 6 是公认压制位（只提示，不否决——一票否决权归庄主《龙首阴战法》）
  if (lxsGuard && lxsGuard.text) {
    info.risks.push(lxsGuard.text);
  }
  // 龙行刺板块类规则（v2.3.64）：R44 板块负反馈 / R38 板块合力 —— 只提示，不改分、不否决
  if (lxsSector && lxsSector.texts && lxsSector.texts.length) {
    lxsSector.texts.forEach(function (t) {
      (t.level === 'risk' ? info.risks : info.reasons).push(t.text);
    });
  }
  // 教材选股漏斗体检：只做提示（本机回测证伪/方向相反），不改分数、不否决
  if (lxsFunnel && lxsFunnel.hit.length) {
    info.reasons.push('【教材漏斗提示】' + lxsFunnel.hit.map(n => n.split('（')[0]).join('、')
      + ' —— 教材建议，但本机回测不支持，不作为否决条件');
  }
  const buyable = mainOk && !oneWord && gapV >= 3 && gapV <= 5 && amtOk
    && (aNum(it.amRatio, null) == null || aNum(it.amRatio, 0) >= 1.5)
    // 教材硬边界：超过 5 连板不买（庄主《龙首阴战法》）
    && !height.blocked
    // 龙行刺《2期第1课》：昨日一字 → 今日竞价不买（要等分歧转一致，盘中动作）
    && !(lxsOneWord && lxsOneWord.blocked);

  // ── v2.3.0 教材边界层审计（只加否决/提示，不改分）──────────────────
  // 硬否决：竞价换手 >2% 爆量陷阱、一字秒板、次新、低周期弱转强、昨日一字开板
  // 只提示：竞价换手 <1%、高开不及预期、断魂码、T 字板、5 板以上
  // 缺数据（回测没有竞价换手/分时）：记 note，不冒充通过也不误杀。
  const pol = POLICY ? POLICY.audit(it, {
    oneWord: oneWord,
    phase: ctx && ctx.cyclePhase,
    stage: ctx && ctx.stage,
    supplyRound: ctx && ctx.supplyRound
  }) : null;
  if (pol) {
    pol.vetoes.forEach(function (v) { info.risks.unshift('【教材边界】' + v.text); });
    pol.tags.forEach(function (t) { info.tags.push('【边界✓】' + t); });
  }
  const buyableFinal = buyable && !(pol && pol.block);

  const plan = buildPlan(it, info, ctx);

  return {
    code: it.code, name: it.name,
    score, grade, label, buyable: buyableFinal,
    oneWord: oneWord,
    gap: aNum(it.gap, 0),
    aucPrice: aNum(it.aucPrice, 0),
    // buy/stop 是 auction_order.js（竞价挂单执行器）的字段别名：
    // 执行器读 p.buy/p.stop，旧 signals.jsonl 由采集器映射，页面这份也必须带上，
    // 否则执行器会因为"没有竞价价"把所有票全部放弃（2026-11-26 实测发现的 bug）。
    buy: aNum(it.aucPrice, 0),
    stop: plan.stopPrice,
    lu: aNum(it.limitUp, 0),
    preClose: aNum(it.preClose, 0),
    aucVol: aNum(it.aucVol, null),
    aucAmt: aNum(it.aucAmt, null),
    amRatio: aNum(it.amRatio, null),
    aucTurn: aNum(it.aucTurn, null),
    bidRatio: aNum(it.bidRatio, null),
    floatMv: aYi(it.floatMv),
    amountYi: +amtYi.toFixed(2),
    ystatus: it.ystatus, lbc: aNum(it.lbc, 0),
    sector: it.sector, sectorCount: aNum(it.sectorCount, 0),
    concept: cleanConcept(it.concept),
    sealFund: aYi(it.sealFund),
    firstTime: it.firstTime, breakCount: aNum(it.breakCount, 0),
    tags: info.tags, reasons: info.reasons, risks: info.risks,
    // ── 教材新增字段（v3.2）：每条结论都能指回教材原文 ──
    expectation: info.expectation || null,   // 庄主《短线预期与超预期》超预期判定
    resonance: info.resonance || null,       // 庄主《第四讲》竞价三要素共振
    heightBlocked: !!(height && height.blocked),
    // ── 龙行刺细则（v3.3）：只做展示与优先级标注，**不改分数** ──
    // 回测真相：S 级内部 alpha 几乎全在「连板≥3」（n=15，均值 +2.71%，样本偏小），
    //   2 板部分基本持平（≈0）。所以高度用来标「首推」，不用来抬分（抬分会毁掉分档）。
    lxs: {
      height: lxsHeight || null,             // 连板高度（附回测分档统计）
      amount: lxsAmount || null,             // 昨日成交额（附回测分档统计）
      funnel: lxsFunnel || null,             // 选股漏斗体检（仅提示）
      guard: lxsGuard || null,               // 5 进 6 压制位提示
      oneWord: lxsOneWord || null,           // 昨日一字 → 今日竞价否决
      sector: lxsSector || null,             // 板块合力 R38 / 板块负反馈 R44（只提示）
      expect: LXS ? LXS.heightExpect(aNum(it.lbc, 0), aNum(it.lbc, 0)) : null,  // 分歧节点→高度
      priority: (aNum(it.lbc, 0) >= 3 && (grade === 'S' || grade === 'A'))
        ? ('首推：' + aNum(it.lbc, 0) + ' 连板，S 级内「连板≥3」是回测里唯一稳定的正期望段'
           + '（n=15，胜率 66.7%、均值 +2.71%）')
        : null,
    },
    plan, limitUp: aNum(it.limitUp, 0),
    // v2.3.0 教材边界层审计结果（vetoes/tags/notes/tiers），页面可直接展示
    policy: pol,
  };
}

/** 全局：今天值不值得出手（周期女王六阶段 + 庄主情绪周期五阶段融合）
 *  @param {object} data      /api/auction 返回的 data
 *  @param {Array}  scored    scoreItem 结果
 *  @param {object} cycleRes  CYCLE.judgeCycle 结果（可选）
 */
function judgeDay(data, scored, cycleRes, tbCtx) {
  const s = data.sentiment || {};
  const breadth = aNum(data.breadth, null);
  const notes = [];
  tbCtx = tbCtx || {};
  const promo = promoEnv(aNum(s.nextPromote, null));

  // 优先用周期女王六阶段判定（如果传入了 cycleResult）
  if (cycleRes && cycleRes.phase) {
    const phase = cycleRes.phase;
    // 闸门口径：只有 S 进推荐/可挂单，A 只进观察
    const aCount = scored.filter(x => isExecGrade(x.grade)).length;
    const sCount = scored.filter(x => isExecGrade(x.grade) && x.buyable).length;
    const watchCount = scored.filter(x => isWatchGrade(x.grade)).length;
    const exec = scored.filter(x => isExecGrade(x.grade) && x.buyable).length;

    let level, title, desc, maxPos;
    switch (phase) {
      case 'confirm':
        level = 'go'; title = '确认攻击·可以出手'; maxPos = 70;
        desc = '周期女王：持续度+包容度+强硬度三维全过，领涨日日新高。庄主：发酵期/高潮期，必须把握、上仓位关键阶段。仓位 7 成（7+3 组合），不满仓一只。';
        notes.push(...cycleRes.reasons.slice(0, 3));
        break;
      case 'yunhua':
        level = 'selective'; title = '运化攻击·只试3成'; maxPos = 30;
        desc = '周期女王：切割后新攻击未确认，横向纵向都不确定。庄主：启动期，高度限制4板内。只给 3 成探路，探成功加，探失败撤。';
        notes.push(...cycleRes.reasons.slice(0, 3));
        notes.push('注意：运化期九死一生多选一，不要因为"今天涨停多"就上重仓');
        break;
      case 'ice':
        level = 'empty'; title = '冰点期·空仓观察'; maxPos = 0;
        desc = '周期女王：连续冰点，杀到绝望不敢动手才是否极泰来——但转机要等它自己走出来。庄主：冰点期，连板高度压制3-4板。空仓。';
        notes.push(...cycleRes.reasons.slice(0, 2));
        break;
      case 'retreat':
      case 'cut':
        level = 'empty'; title = '退潮/切割·直接休息'; maxPos = 0;
        desc = '周期女王：秋冬退潮，按仓随势动直接休息0成。庄主：退潮期先杀中位后灭高标。等切割完成、真风雨过去。';
        notes.push(...cycleRes.reasons.slice(0, 2));
        break;
      case 'yuwin':
        level = 'empty'; title = '余温期·全部舍弃'; maxPos = 0;
        desc = '周期女王：盛极而衰、有今天没明天，90%亏损出自余温。庄主：高潮期风险出现。持仓中失去持续的票手起刀落。';
        notes.push(...cycleRes.reasons.slice(0, 2));
        break;
      default:
        level = 'empty'; title = '阶段不明·防守'; maxPos = 0;
        desc = '退潮/切割/余温/运化/确认信号都未明确命中，按教材从严防守，看不懂的阶段不做，本身就是一种能力。';
    }

    // ── 庄主《超短择时》空仓红线：任意一条成立就一票否决 ──
    // 教材原文：「先知道什么时候最不该做」；空仓信号 = 连板吹哨 / 情绪背离 / 被动空间板
    const emptyHits = (TBOOK && TBOOK.emptySignals) ? TBOOK.emptySignals(s, {
      phase: phase, phaseName: cycleRes.name
    }) : [];
    if (emptyHits.length) {
      level = 'empty'; maxPos = 0;
      title = '空仓红线·今日不参与';
      desc = '庄主《超短择时》：' + emptyHits.map(h => h.name).join(' / ')
        + ' —— 先知道什么时候最不该做。今日一笔都不做，等信号自己走出来。';
      emptyHits.forEach(h => notes.push('【' + h.name + '】' + h.text + '　（' + h.cite + '）'));
    }

    if (aCount === 0) {
      level = 'empty';
      title = '今天没有可挂单的票';
      desc = '竞价没有 S 级（≥82 分且昨日 ≥2 板）。A 级只观察不下单，B 级以下负期望——今天空仓。';
    } else if (exec === 0) { title = '有钱买不到'; desc = 'S 级是一字/排队板，没有可成交买点，宁可空仓也不追高'; }

    // ── 教材上下文：前交易日领涨 + 进攻方向 ──
    const leader = tbCtx.leader || null;
    const direction = tbCtx.direction || null;
    if (leader && leader.ok && exec > 0) {
      notes.push('【前交易日领涨】' + leader.text);
    }
    if (direction && direction.ok) {
      notes.push('【进攻方向】' + direction.text);
    }

    // ── 龙行刺上下文：竞价三步验证 / 情绪转折 / 指数×题材四象限 ──
    const verify = tbCtx.verify || null;
    const turn = tbCtx.turn || null;
    const quadrant = tbCtx.quadrant || null;
    if (verify && verify.ok) {
      notes.push('【竞价三步验证】' + verify.text);
    }
    if (turn && turn.hits && turn.hits.length) {
      notes.push('【情绪转折】' + turn.text);
    }
    if (quadrant && quadrant.ok) {
      notes.push('【指数×题材四象限】' + quadrant.text);
      // 第四象限（指数跌 × 题材萎靡）= 教材写明的空仓最优区，直接压成空仓
      if (quadrant.empty) {
        level = 'empty'; maxPos = 0;
        title = '四象限空仓·今日不参与';
        desc = '龙行刺《1期第3课》指数×题材四象限：' + quadrant.name
          + ' → ' + quadrant.act + '。教材原文：指数跌 + 题材萎靡时龙头低位轮动，亏钱效应最强。';
      }
    }
    if (promo.note) notes.push('【晋级率环境】' + promo.note);

    return {
      level, title, desc, notes, aCount, sCount, watchCount, execCount: exec, breadth, maxPos, phase,
      emptyHits, leader, direction, promo,
      // 教材仓位口径（周期女王《仓随势动》：弱势三分、强势七分、永不满仓）
      posText: TBOOK && TBOOK.positionLimit ? TBOOK.positionLimit(phase).text : '',
      posLimit: TBOOK && TBOOK.positionLimit ? TBOOK.positionLimit(phase) : null,
    };
  }

  // 旧 heat 模型兜底（cycleResult 未传入时）
  let heat = 50;
  const lu = aNum(s.limitUp, 0);
  if (lu >= 100) { heat += 10; notes.push('昨日涨停 ' + lu + ' 家，赚钱效应强'); }
  else if (lu >= 60) { heat += 5; notes.push('昨日涨停 ' + lu + ' 家，情绪中性偏暖'); }
  else if (lu > 0) { heat -= 8; notes.push('昨日涨停仅 ' + lu + ' 家，赚钱效应弱'); }

  const br = aNum(s.brokenRate, null);
  if (br != null) {
    if (br <= 20) { heat += 8; notes.push('炸板率 ' + br + '%，接力顺畅'); }
    else if (br > 35) { heat -= 12; notes.push('炸板率 ' + br + '%，追高就被埋'); }
    else notes.push('炸板率 ' + br + '%，中性');
  }

  const mb = aNum(s.maxBoards, 0);
  if (mb >= 5) { heat += 6; notes.push('最高 ' + mb + ' 板，空间打开'); }
  else if (mb > 0 && mb <= 2) { heat -= 8; notes.push('最高仅 ' + mb + ' 板，无高度'); }

  if (breadth != null) {
    if (breadth >= 60) { heat += 10; notes.push('昨日涨停股今日竞价高开占比 ' + breadth + '%，承接强'); }
    else if (breadth < 35) { heat -= 10; notes.push('昨日涨停股今日竞价高开占比仅 ' + breadth + '%，普遍被砸'); }
    else notes.push('昨日涨停股今日竞价高开占比 ' + breadth + '%');
  }

  heat += promo.heat;
  if (promo.note) notes.push('【晋级率环境】' + promo.note);

  heat = Math.round(aClamp(heat, 0, 100));
  const aCount = scored.filter(x => isExecGrade(x.grade)).length;
  const sCount = scored.filter(x => isExecGrade(x.grade) && x.buyable).length;
  const watchCount = scored.filter(x => isWatchGrade(x.grade)).length;
  const exec = scored.filter(x => isExecGrade(x.grade) && x.buyable).length;

  let level, title, desc;
  if (heat >= 70) { level = 'go'; title = '可以出手'; desc = '情绪在，只做 S 级，仓位可到 ' + (exec >= 3 ? '60-80%' : '40-60%'); }
  else if (heat >= 55) { level = 'selective'; title = '精选出手'; desc = '只做最强的 S 级，仓位 20-30%，没有 S 级就空着'; }
  else if (heat >= 40) { level = 'defend'; title = '防守为主'; desc = '最多试错仓（≤10%），优先看持仓怎么走'; }
  else { level = 'empty'; title = '今天空仓'; desc = '情绪退潮，竞价再漂亮也容易冲高回落，不参与'; }

  // ── 庄主《超短择时》空仓红线（兜底路径同样适用）────────────────
  const emptyHits = (TBOOK && TBOOK.emptySignals) ? TBOOK.emptySignals(s, {}) : [];
  if (emptyHits.length) {
    level = 'empty'; title = '空仓红线·今日不参与';
    desc = '庄主《超短择时》：' + emptyHits.map(h => h.name).join(' / ') + ' —— 今日一笔都不做。';
    emptyHits.forEach(h => notes.push('【' + h.name + '】' + h.text + '　（' + h.cite + '）'));
  }

  if (aCount === 0) { level = 'empty'; title = '今天没有可挂单的票'; desc = '竞价没有 S 级（≥82 分且昨日 ≥2 板）；A 级只观察，B 级以下负期望，不开新仓'; }
  else if (exec === 0) { title = '有钱买不到'; desc = 'S 级是一字/排队板，没有可成交的买点，宁可空仓也不追高'; }

  const leader = tbCtx.leader || null;
  const direction = tbCtx.direction || null;
  if (leader && leader.ok && exec > 0) notes.push('【前交易日领涨】' + leader.text);
  if (direction && direction.ok) notes.push('【进攻方向】' + direction.text);

  // 龙行刺上下文（兜底路径同样适用）
  const verify = tbCtx.verify || null;
  const turn = tbCtx.turn || null;
  const quadrant = tbCtx.quadrant || null;
  if (verify && verify.ok) notes.push('【竞价三步验证】' + verify.text);
  if (turn && turn.hits && turn.hits.length) notes.push('【情绪转折】' + turn.text);
  if (quadrant && quadrant.ok) notes.push('【指数×题材四象限】' + quadrant.text);
  if (quadrant && quadrant.ok && quadrant.empty) {
    level = 'empty'; title = '四象限空仓·今日不参与';
    desc = '龙行刺《1期第3课》指数×题材四象限：' + quadrant.name + ' → ' + quadrant.act;
  }

  return { heat, level, title, desc, notes, aCount, sCount, watchCount, execCount: exec, breadth,
    emptyHits, leader, direction, promo, posText: '阶段未接入周期机，按回测档位执行' };
}

/**
 * 主入口
 * @param {object} data      /api/auction 返回的 data
 * @param {object} ctx       { holdings: ['601188'], watchlist: [...] }
 * @param {object} cycleRes  CYCLE.judgeCycle 结果（可选，传入则按六阶段判定）
 */
function buildAuction(data, ctx, cycleRes) {
  ctx = ctx || {};
  const mode = data.mode || 'live';
  const info = phaseInfo(new Date(), mode, data.tradeDay);
  const rawItems = (data.items || []).filter(x => x && x.aucPrice > 0);

  // ── 教材上下文预计算（庄主 + 周期女王）──────────────────────────
  // ① 板块连板梯队：庄主《龙头板块如何形成》——主线一大特征是有连板梯队
  const sectorMaxLbc = {};
  rawItems.forEach(x => {
    const sec = x.sector;
    if (!sec) return;
    const lbc = aNum(x.lbc, 0);
    if (lbc > (sectorMaxLbc[sec] || 0)) sectorMaxLbc[sec] = lbc;
  });

  // ② 前交易日领涨：周期女王《确认攻击》——10日涨幅榜前10中昨日涨停时间最早的
  const leader = TBOOK && TBOOK.findLeader ? TBOOK.findLeader(rawItems, data.tenDayTop10 || null) : null;

  // ③ 进攻方向：庄主《如何推演预判》——一字板定进攻方向
  const direction = TBOOK && TBOOK.attackDirection ? TBOOK.attackDirection(rawItems) : null;

  // ④ 龙行刺《1期第10课》竞价看盘三步验证：最高板/次高板/昨日断板股开盘 + 有无核按钮
  const verify = LXS ? LXS.auctionVerify(rawItems) : null;

  // ⑤ 龙行刺《2期第1课》情绪转折信号：地天板=由坏转好，天地板=由好转坏
  const turn = LXS ? LXS.turnSignal(data.sentiment || {}, {}) : null;

  // ⑥ 龙行刺《1期第3课》指数×题材四象限：指数状态来自后端行情，缺失就明说「数据不足」
  const idx = data.index || null;
  const indexUp = idx && typeof idx.changePct === 'number' ? idx.changePct > 0 : null;
  const senti = data.sentiment || {};
  const themeHot = (aNum(senti.maxBoards, 0) >= 4 && aNum(senti.multiBoards, 0) >= 6)
    ? true
    : (aNum(senti.maxBoards, 0) <= 2 && aNum(senti.multiBoards, 0) <= 3 ? false : null);
  const quadrant = LXS ? LXS.quadrant(indexUp, themeHot) : null;

  const scoreCtx = { mode, sectorRank: data.sectorRank || [], sectorMaxLbc, leader,
    sectorDt: data.sectorDt || null,
    // 周期阶段交给边界层：低周期（退潮/切割/余温/冰点）禁用弱转强
    cyclePhase: cycleRes && cycleRes.phase ? cycleRes.phase : null };
  const scored = rawItems.map(x => scoreItem(x, scoreCtx));

  scored.sort((a, b) => b.score - a.score);

  const holdingSet = new Set(ctx.holdings || []);
  // 账户硬约束：非主板（创业板/科创板/北交所）账户不能买，
  // 所以它们根本不进推荐/观察/回避列表，只留在 all 里供人工查看。
  // 之前它们会带着 S/A 级 + buyable=true 出现在 picks，导致页面与微信文案
  // 给出「可买」结论，到执行器才被拦（2026-12-01 修复主板过滤时暴露）。
  const tradable = scored.filter(x => aIsMain(x.code));
  // 闸门（GATES）：picks 只放 S（可挂单）；watch 只放 A（只观察）；
  // blocked 收 B/C/D（不进列表，只计数+折叠）。drops 保留旧名，等同 blocked，
  // 免得其它模块（复盘、文案）读 r.drops 时突然变空。
  const picks = tradable.filter(x => isExecGrade(x.grade) && !holdingSet.has(x.code));
  const watch = tradable.filter(x => isWatchGrade(x.grade) && !holdingSet.has(x.code));
  const blocked = tradable.filter(x => GATES.block.indexOf(x.grade) >= 0 && !holdingSet.has(x.code));
  const drops = blocked;
  const holdings = scored.filter(x => holdingSet.has(x.code));
  const nonMain = scored.filter(x => !aIsMain(x.code));

  const verdict = judgeDay(data, scored, cycleRes, { leader, direction, verify, turn, quadrant });

  // ── v2.3.0 日级教材闸门：日历（月末三天停手 / 月中降档）+ 盛极点 + 补涨加速期 ──
  const dayPol = POLICY ? POLICY.dayGate({
    date: data.auctionDate || data.baseDate,
    sentiment: senti,
    prevMaxBoard: cycleRes && cycleRes.metrics && cycleRes.metrics.prev
      ? cycleRes.metrics.prev.maxBoards : null,
    capital: 100000,
    maxOrders: 2
  }) : null;
  if (dayPol) {
    verdict.policy = dayPol;
    if (dayPol.stop) {
      verdict.level = 'empty';
      verdict.maxPos = 0;
      verdict.title = '教材日历闸门·今日停手';
      verdict.desc = '清北：' + (dayPol.calendar.notes.join('；') || '月末最后三个交易日基本不操作');
    } else if (verdict.maxPos != null && dayPol.maxPos < verdict.maxPos) {
      verdict.maxPos = dayPol.maxPos;
    }
    dayPol.notes.slice(0, 3).forEach(function (n) { verdict.notes.push('【教材边界】' + n); });
  }

  return {
    version: AUCTION_VERSION,
    backtest: BACKTEST_BASE,
    gates: GATES,
    meta: {
      phase: info,
      mode,
      dataPhase: data.phase,
      phaseDesc: data.phaseDesc,
      baseDate: data.baseDate,
      auctionDate: data.auctionDate,
      dataTime: data.time,
      breadth: aNum(data.breadth, null),
      sentiment: data.sentiment || {},
      sectorRank: data.sectorRank || [],
      warnings: data.warnings || [],
      stale: !!data.stale,
      total: scored.length,
      // ── 教材上下文（页面展示用）──────────────────────────────
      leader: leader || null,
      direction: direction || null,
      // ── 龙行刺上下文 ─────────────────────────────────────────
      verify: verify || null,        // 竞价三步验证
      turn: turn || null,            // 情绪转折信号
      quadrant: quadrant || null,    // 指数×题材四象限
      index: idx || null,            // 指数背景（上证指数涨跌幅）
      // ── v2.3.0 教材边界层（日级：日历/盛极点/补涨加速期/四份法）──
      policy: dayPol || null,
    },
    verdict,
    picks, watch, blocked, drops, holdings,
    watchCount: watch.length,
    blockedCount: blocked.length,
    all: scored,
  };
}

window.AUCTION = {
  AUCTION_VERSION,
  BACKTEST_BASE,
  GATES,
  isExecGrade,
  isWatchGrade,
  gradeText,
  build: buildAuction,
  scoreItem,
  judgeDay,
  phaseInfo,
};
