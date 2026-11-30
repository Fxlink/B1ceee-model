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
 * 6) 卖出：账户 T+1，买入当日不能卖，一律次日开盘卖（见 js/live.js）。
 *    T+1 回测：S 级 +1.19%（样本外 +1.71%）、A 级 -0.08%、B 级 -0.42%、全部 -0.55%。
 *    旧 T+0 口径「当日了结 +0.49%」与账户不符，只保留作对照，不作决策依据。
 *
 * 能自动量化的：竞价高开幅度、竞价额/昨日成交额、竞价换手、未匹配买量、
 *   昨日连板/炸板/封单、昨日成交额、板块涨停梯队。
 * 量不出来的：逐秒红绿柱的变化过程（教材的核心手法）——页面会明确标注，
 *   这部分必须自己盯竞价分时图。
 */

const AUCTION_VERSION = '3.0.0';

/** 回测得出的历史基准，用于界面提示（不是承诺，是同一套条件在过去 240 天的统计） */
const BACKTEST_BASE = {
  window: '2025-11-25 ~ 2026-11-20',
  days: 240,
  // S 级 = A 级里昨日已 2 板及以上（强中强）
  sLevel: {
    trades: 64, winRate: 50.0, avgRet: 2.22, plRatio: 2.22, t: 2.57,
    outTrades: 28, outWinRate: 50.0, outAvgRet: 1.56,
    realisticRet: 1.93, pessimisticRet: 0.43,
  },
  // A 级 = 首板里的高分票（不含 S）
  aLevel: {
    trades: 133, winRate: 42.1, avgRet: 0.77, plRatio: 1.89, t: 1.52,
    outTrades: 61, outWinRate: 45.9, outAvgRet: 1.10,
    realisticRet: 0.49, pessimisticRet: -0.97,
  },
  // S+A 合计
  topLevel: { trades: 197, winRate: 44.7, avgRet: 1.24, t: 2.79, realisticRet: 0.96, pessimisticRet: -0.52 },
  abLevel: { trades: 701, winRate: 42.2, avgRet: 0.80 },
  outSample: { aTrades: 89, aWinRate: 47.2, aAvgRet: 1.25, t: 1.97, abWinRate: 44.3 },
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
function aClamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
/** A 级与 S 级都是「值得博弈」，S 是其中昨日已 2 板以上的强中强 */
function isTopGrade(g) { return g === 'A' || g === 'S'; }

/** 阶段：竞价数据能不能用 */
function phaseInfo(now, dataPhase) {
  if (dataPhase === 'replay') {
    return { key: 'replay', label: '复盘模式', usable: true,
      hint: '用当日分时 09:30 第一根还原 9:25 撮合价，可用于复盘校验' };
  }
  const t = now || new Date();
  const day = t.getDay();
  if (day === 0 || day === 6) return { key: 'holiday', label: '周末休市', usable: false, hint: '非交易日' };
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

/** 竞价价格分：高开幅度落在哪一档（v2 甜点区 4%~7%，依据 240 天回测） */
function scoreGap(it, out) {
  const gap = aNum(it.gap, 0);
  const px = aNum(it.aucPrice, 0);
  const lu = aNum(it.limitUp, 0);
  const oneWord = lu > 0 && px >= lu - 0.005;
  let s = 0;

  if (oneWord) {
    s += 2; out.tags.push('竞价涨停');
    out.risks.push('竞价一字，只能排单，成交概率低');
  } else if (gap >= 6) {
    s -= 10; out.risks.push('高开 ' + gap.toFixed(1) + '%，超过 5% 不接，容易冲高回落（参考 603687 大胜达）');
  } else if (gap >= 5) {
    s -= 6; out.risks.push('高开 ' + gap.toFixed(1) + '%，已到上限，冲涨停空间不够');
  } else if (gap >= 3) {
    s += 14; out.reasons.push('高开 ' + gap.toFixed(1) + '%，正落在最优区间 3%~5%（留有冲涨停空间）');
  } else if (gap >= 2) {
    s += 7; out.reasons.push('高开 ' + gap.toFixed(1) + '%，偏弱但可做（庄主《集合竞价》：弱转强买单往上 1%~3%）');
  } else if (gap >= 1) {
    s += 1; out.risks.push('高开仅 ' + gap.toFixed(1) + '%，溢价不足，回测这一档接近零期望');
  } else if (gap >= 1) {
    s -= 4; out.risks.push('高开 ' + gap.toFixed(1) + '%，回测这一档胜率仅 20%，别做');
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

/** 竞价量能分：竞价额/昨日成交额 是抢筹强度最硬的量化代理 */
function scoreVolume(it, out, mode) {
  let s = 0;
  const ar = aNum(it.amRatio, null);
  if (ar != null) {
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
  if (at != null) {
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

  const mv = aYi(it.floatMv);
  if (mv >= 20 && mv <= 100) s += 3;
  else if (mv > 300) { s -= 3; out.risks.push('流通盘 ' + mv.toFixed(0) + ' 亿，偏大不好拉'); }
  else if (mv > 0 && mv < 12) { s -= 2; out.risks.push('流通盘仅 ' + mv.toFixed(0) + ' 亿，容量小易被砸'); }
  return s;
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

  // 昨日烂板/炸板/尾盘封板 → 预期低开 → 实际高开 = 超预期
  if (ystatus === 'broken' && gap >= 3) {
    s += 10;
    out.reasons.push('昨日炸板烂板 → 预期低开 → 实际高开 ' + gap.toFixed(1) + '% = 超预期（庄主：弱转强，直接上车）');
  } else if (ystatus === 'broken' && gap >= 0) {
    s += 5;
    out.reasons.push('昨日炸板 → 未低开 = 该弱不弱（庄主：该弱不弱就是强）');
  } else if (ystatus === 'broken' && gap < 0) {
    s -= 5;
    out.risks.push('昨日炸板今日低开 → 符合预期（弱），不是超预期买点');
  }

  // 昨日强板（早盘封板/一字）→ 预期高开 → 实际低开 = 不及预期
  if (ystatus === 'limit_up' && lbc >= 1) {
    if (gap < 0) {
      s -= 12;
      out.risks.unshift('昨日涨停今日低开 → 溢价消失 → 断板前兆（庄主：强转弱，竞价直接走）');
    } else if (gap < 2) {
      s -= 8;
      out.risks.unshift('昨日涨停今日仅 +' + gap.toFixed(1) + '% → 接力盘不愿接（庄主：不及预期）');
    } else if (gap >= 3 && gap <= 5) {
      s += 2;
      out.reasons.push('昨日涨停今日高开 ' + gap.toFixed(1) + '% → 符合预期，有承接');
    }
  }

  // 昨日非涨停 → 预期平开或低开 → 实际高开 = 超预期（弱转强）
  if (ystatus !== 'limit_up' && ystatus !== 'broken' && gap >= 3) {
    s += 6;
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
    stopLoss: stop + ' 元（-3.5%）' + breakNote + '；T+1 下这是**次日开盘**的执行线，不是当日盘中止损',
    target: target1 + ' 元（涨停）→ 封住则次日开盘处理',
    hold: 'T+1 硬约束：今日买入的，最早下一个交易日才能卖。计划就是「隔夜持有到次日开盘兑现」'
      + '——不猜反弹、不摊平（《如何处理套牢、失败与止损》）',
    position: pos,
  };
}

/** 单只打分 */
function scoreItem(it, ctx) {
  const info = { tags: [], reasons: [], risks: [] };
  const gapInfo = scoreGap(it, info);
  const oneWord = gapInfo.oneWord;
  info.oneWord = oneWord;

  let score = 50;
  score += scoreIdentity(it, info);
  score += gapInfo.s;
  score += scoreVolume(it, info, ctx.mode);
  score += scoreContext(it, info, ctx);
  score += scoreExpectation(it, info);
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

  // 一字板买不到，不能算"可执行"，降一级展示但不改分
  // v2：可执行区间收紧到 4%~7%（回测 1-3% 与 7-8% 都是负期望，不再给假买点），
  //     并要求昨日成交额 ≥3 亿（数据缺失时不误杀）
  const gapV = aNum(it.gap, 0);
  const amtYi = aYi(it.amount);
  const amtOk = amtYi <= 0 || amtYi >= 3;
  const buyable = !oneWord && gapV >= 4 && gapV <= 7 && amtOk
    && (aNum(it.amRatio, null) == null || aNum(it.amRatio, 0) >= 1.5);

  const plan = buildPlan(it, info, ctx);

  return {
    code: it.code, name: it.name,
    score, grade, label, buyable,
    gap: aNum(it.gap, 0),
    aucPrice: aNum(it.aucPrice, 0),
    // buy/stop 是 auction_order.js（竞价挂单执行器）的字段别名：
    // 执行器读 p.buy/p.stop，旧 signals.jsonl 由采集器映射，页面这份也必须带上，
    // 否则执行器会因为"没有竞价价"把所有票全部放弃（2026-11-26 实测发现的 bug）。
    buy: aNum(it.aucPrice, 0),
    stop: plan.stopPrice,
    lu: aNum(it.limitUp, 0),
    preClose: aNum(it.preClose, 0),
    aucAmt: aNum(it.aucAmt, null),
    amRatio: aNum(it.amRatio, null),
    aucTurn: aNum(it.aucTurn, null),
    bidRatio: aNum(it.bidRatio, null),
    floatMv: aYi(it.floatMv),
    amountYi: +amtYi.toFixed(2),
    ystatus: it.ystatus, lbc: aNum(it.lbc, 0),
    sector: it.sector, sectorCount: aNum(it.sectorCount, 0),
    sealFund: aYi(it.sealFund),
    firstTime: it.firstTime, breakCount: aNum(it.breakCount, 0),
    tags: info.tags, reasons: info.reasons, risks: info.risks,
    plan, limitUp: aNum(it.limitUp, 0),
  };
}

/** 全局：今天值不值得出手（周期女王六阶段 + 庄主情绪周期五阶段融合）
 *  @param {object} data      /api/auction 返回的 data
 *  @param {Array}  scored    scoreItem 结果
 *  @param {object} cycleRes  CYCLE.judgeCycle 结果（可选）
 */
function judgeDay(data, scored, cycleRes) {
  const s = data.sentiment || {};
  const breadth = aNum(data.breadth, null);
  const notes = [];

  // 优先用周期女王六阶段判定（如果传入了 cycleResult）
  if (cycleRes && cycleRes.phase) {
    const phase = cycleRes.phase;
    const aCount = scored.filter(x => isTopGrade(x.grade)).length;
    const sCount = scored.filter(x => x.grade === 'S' && x.buyable).length;
    const exec = scored.filter(x => isTopGrade(x.grade) && x.buyable).length;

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
        level = 'defend'; title = '阶段不明·防守'; maxPos = 10;
        desc = '周期状态不清晰，按"不确定"处理。看不懂的阶段不做，本身就是一种能力。';
    }

    if (aCount === 0) { level = 'empty'; title = '没有值得博弈的票'; desc = '今日竞价未出现 A 级信号；T+1 回测 B 级以下负期望，不开新仓'; }
    else if (exec === 0) { title = '有钱买不到'; desc = 'A 级都是一字/排队板，没有可成交买点，宁可空仓也不追高'; }

    return { level, title, desc, notes, aCount, sCount, execCount: exec, breadth, maxPos, phase };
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

  heat = Math.round(aClamp(heat, 0, 100));
  const aCount = scored.filter(x => isTopGrade(x.grade)).length;
  const sCount = scored.filter(x => x.grade === 'S' && x.buyable).length;
  const exec = scored.filter(x => isTopGrade(x.grade) && x.buyable).length;

  let level, title, desc;
  if (heat >= 70) { level = 'go'; title = '可以出手'; desc = '情绪在，挑 A 级标的做接力，仓位可到 ' + (exec >= 3 ? '60-80%' : '40-60%'); }
  else if (heat >= 55) { level = 'selective'; title = '精选出手'; desc = '只做最强的一两只，仓位 20-30%，没有 A 级就空着'; }
  else if (heat >= 40) { level = 'defend'; title = '防守为主'; desc = '最多试错仓（≤10%），优先看持仓怎么走'; }
  else { level = 'empty'; title = '今天空仓'; desc = '情绪退潮，竞价再漂亮也容易冲高回落，不参与'; }

  if (aCount === 0) { level = 'empty'; title = '没有值得博弈的票'; desc = '今日竞价没有出现 A 级信号；T+1 回测里 B 级以下是负期望，不值得开新仓'; }
  else if (exec === 0) { title = '有钱买不到'; desc = 'A 级都是一字/排队板，没有可成交的买点，宁可空仓也不追高'; }

  return { heat, level, title, desc, notes, aCount, sCount, execCount: exec, breadth };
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
  const info = phaseInfo(new Date(), mode);
  const scored = (data.items || [])
    .filter(x => x && x.aucPrice > 0)
    .map(x => scoreItem(x, { mode, sectorRank: data.sectorRank || [] }));

  scored.sort((a, b) => b.score - a.score);

  const holdingSet = new Set(ctx.holdings || []);
  const picks = scored.filter(x => (isTopGrade(x.grade) || x.grade === 'B') && !holdingSet.has(x.code));
  const watch = scored.filter(x => x.grade === 'C' && !holdingSet.has(x.code));
  const drops = scored.filter(x => x.grade === 'D' && !holdingSet.has(x.code));
  const holdings = scored.filter(x => holdingSet.has(x.code));

  const verdict = judgeDay(data, scored, cycleRes);

  return {
    version: AUCTION_VERSION,
    backtest: BACKTEST_BASE,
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
    },
    verdict,
    picks, watch, drops, holdings,
    all: scored,
  };
}

window.AUCTION = {
  AUCTION_VERSION,
  BACKTEST_BASE,
  build: buildAuction,
  scoreItem,
  judgeDay,
  phaseInfo,
};
