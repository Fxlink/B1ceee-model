/**
 * lxs_cycle.js —— 龙行刺体系「短线情绪周期·龙头五阶段」分类器（UMD：浏览器 / Node 共用）
 *
 * 教材源（转写稿 data/教材提取/视频转写/）：
 *   ·《1期第03课 短线情绪周期的讲解》：指数×题材四象限 + 龙头五阶段与对应操作
 *       - 第一阶段：上一龙头分歧断板＝周期结束，进入过渡窗口（不开新仓）
 *       - 第二阶段 轮动混沌期：中位补涨最高 5 成、龙头补涨 1~2 成、低位试错 ≤1 成（分 2~3 只）
 *       - 第三阶段 主线确认期：优先直接上核心龙头；龙头一字买不到才做同题材首板/二板（1~2 成）
 *       - 第四阶段 主线加速期：确认后次日加速、赚钱效应扩散，可逐步推高仓位
 *       - 第五阶段 主线高潮期：高潮当天清掉所有非龙头后排，同时提前布局低位新方向
 *   ·《2期第01课 体系的总结》：批量天地板停手 / 批量地天板转好；仓位三档（≤3 成 → 半仓 → 高潮止盈）
 *
 * 口径边界（重要）：
 *   - 龙行刺教材原文明确「没有绝对量化，综合盘感判断」，本模块的阈值是把定性描述落成可执行规则的
 *     工程校准，reasons 里同时给出教材原话与命中的数字，便于人工复核；后续按回测偏差调参。
 *   - 五阶段标签只属于龙行刺，不借用周期女王的退潮/余温/切割/运化/确认，也不借用庄主的启动/发酵/高潮/退潮/冰点。
 *   - 缺关键字段（领涨存活、天地板、次日溢价）时返回 unknown「阶段不明」，按 0 成从严，不硬判。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LXS_CYCLE = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const VERSION = '1.0.1';

  const n = (v, d) => {
    const x = typeof v === 'number' ? v : parseFloat(v);
    return isFinite(x) ? x : (d === undefined ? 0 : d);
  };

  /* ---------------- 五阶段元数据（仓位取教材口径） ---------------- */
  const PHASES = {
    transition: {
      key: 'transition', name: '轮动过渡期', emoji: '⬜', season: '旧周期终结',
      position: '0 成（过渡窗口不开新仓）', positionPct: 0,
      action: '上一龙头分歧断板＝周期结束，进入过渡窗口：不开新仓，等新节点（核心龙头打破高度）。',
      desc: '过渡窗口里最容易接飞刀：老龙头刚断板，中位还在补跌。教材要求空仓等新周期确认。',
      color: 'cash'
    },
    chaos: {
      key: 'chaos', name: '轮动混沌期', emoji: '🟫', season: '无主线·乱轮动',
      position: '≤5 成（本门单票 3 成、分 2~3 只）', positionPct: 30,
      action: '中位补涨用「弱转强/分歧转一致」介入（教材最高 5 成）；龙头补涨 1~2 成；低位试错必须分 2~3 只、≤1 成。',
      desc: '没有核心龙头，一天换一个板，套利为主、不留恋；本门实盘按单票 3 成执行。',
      color: 'select'
    },
    confirm: {
      key: 'confirm', name: '主线确认期', emoji: '🟧', season: '主线确立',
      position: '70%（优先直接上核心龙头）', positionPct: 70,
      action: '主线确认后龙头是唯一暴利标的：优先直接上核心龙头，不要嫌「涨太多」去做低位小弟；龙头一字买不到才做同题材首板/二板（1~2 成）。',
      desc: '核心龙头晋级、连板增多、炸板率低，赚钱效应回来了——本门最该上仓的一段。',
      color: 'attack'
    },
    accelerate: {
      key: 'accelerate', name: '主线加速期', emoji: '🟥', season: '赚钱效应扩散',
      position: '80%（可逐步推高）', positionPct: 80,
      action: '确认后次日加速、赚钱效应扩散，可逐步推高仓位；同身位换手标的小仓快进快出。',
      desc: '涨停家数扩张、连板继续增多、龙头继续晋级，这一段赚的是扩散的钱。',
      color: 'attack'
    },
    climax: {
      key: 'climax', name: '主线高潮期', emoji: '🟡', season: '高潮·由好转坏',
      position: '30%（高潮当天清后排、只留龙头）', positionPct: 30,
      action: '高潮当天清掉所有非龙头后排（高潮后马上分歧，后排先跌），同时提前布局低位新方向（换手二板）为下一周期埋点。',
      desc: '连板铺到极值、总龙头开始筑顶、补涨龙成群——风险在这一段出现，仓位必须降下来。',
      color: 'defend'
    },
    unknown: {
      key: 'unknown', name: '阶段不明·防守', emoji: '⬜', season: '未定',
      position: '0 成（信号不清，不动手）', positionPct: 0,
      action: '缺领涨存活/天地板等关键字段，或五阶段信号都不充分；等盘面走出来再判。',
      desc: '看不懂的阶段不做，本身就是一种能力。',
      color: 'cash'
    }
  };

  /* ---------------- 单日指标标准化 ---------------- */
  function normDay(d) {
    if (!d) return null;
    const zt = n(d.limitUp);
    const zbRaw = d.broken != null ? d.broken : d.brokenInPool;
    const zb = zbRaw != null ? n(zbRaw) : null;
    const brokenRate = d.brokenRate != null
      ? n(d.brokenRate)
      : (zb != null && (zt + zb) > 0 ? zb / (zt + zb) * 100 : null);
    return {
      date: d.date || '',
      limitUp: zt,
      broken: zb,
      limitDown: n(d.limitDown),
      brokenRate: brokenRate,
      maxBoards: n(d.maxBoards),
      multiBoards: n(d.multiBoards),
      firstBoard: n(d.firstBoard),
      highBoard: n(d.highBoard),
      leader: d.leader || null,
      leaders: d.leaders || [],
      skyGround: d.skyGround != null ? n(d.skyGround) : null,
      earthSky: d.earthSky != null ? n(d.earthSky) : null,
      bigLoss: d.bigLoss != null ? n(d.bigLoss) : null,
      oneWord: d.oneWord != null ? n(d.oneWord) : null,
      nextPremium: d.nextPremium != null ? n(d.nextPremium) : null,
      nextPromote: d.nextPromote != null ? n(d.nextPromote) : null,
      leaderAlive: d.leaderAlive == null ? null : !!d.leaderAlive,
      leaderOverlap: d.leaderOverlap != null ? n(d.leaderOverlap) : null,
      marketAmount: d.marketAmount != null ? n(d.marketAmount) : null,
      aKillStop: d.aKillStop != null ? n(d.aKillStop) : null,
      aKillPool: d.aKillPool != null ? n(d.aKillPool) : null,
      // v2.3.61 起历史字段：指数涨跌幅 + 全市场涨跌家数（R43 指强股弱背离用）
      indexPct: d.indexPct != null ? n(d.indexPct) : null,
      advCount: d.advCount != null ? n(d.advCount) : null,
      decCount: d.decCount != null ? n(d.decCount) : null
    };
  }

  /**
   * 五阶段判定
   * @param {Object} today   当日情绪（与 /api/cycle 的 base 记录同结构）
   * @param {Array}  history 升序序列（含今日）
   * @param {Object} opt     { dataGap }
   */
  function judgeLXSCycle(today, history, opt) {
    opt = opt || {};
    lastGap = opt.dataGap || null;
    const T = normDay(today) || normDay({});
    const hist = (history || []).map(normDay).filter(Boolean);
    const P = hist.length >= 2 ? hist[hist.length - 2] : null;

    const reasons = [];
    const warnings = [];
    const checklist = [];

    const gap = opt.dataGap || null;
    if (gap && gap.days > 0) {
      warnings.push(`情绪序列缺 ${gap.days} 个交易日（${gap.from}~${gap.to}），环比数字跨了缺口，本结论以绝对水平为主。`);
    }

    const dZt = P ? T.limitUp - P.limitUp : 0;
    const dZtPct = P && P.limitUp ? dZt / P.limitUp * 100 : null;
    const dMax = P ? T.maxBoards - P.maxBoards : 0;
    const dMulti = P ? T.multiBoards - P.multiBoards : 0;

    const leader = T.leader || null;
    const prevLeader = (P && P.leader) || null;
    const sealShrink = !!(leader && prevLeader && leader.sealFund != null && prevLeader.sealFund != null
      && leader.sealFund < prevLeader.sealFund * 0.7);
    const leaderTop = !!(leader && ((leader.breakCount || 0) >= 3 || sealShrink));
    /* 补涨龙：leaders 里 2–3 板的数量（教材「中位补涨 2–5 板」的核心区间） */
    const followDragons = (T.leaders || []).filter(l => {
      const b = n(l && l.lbc);
      return b >= 2 && b <= 3;
    }).length;
    /* 昨龙头是否还活着：优先用采集器的 ztCodes 判定；老记录没存代码时，
       用「今日领涨与昨日领涨是否同一只」兜底（同一只＝没换人＝还活着）。 */
    let leaderAlive = T.leaderAlive;
    if (leaderAlive == null && leader && prevLeader && leader.code && prevLeader.code) {
      leaderAlive = String(leader.code) === String(prevLeader.code);
    }
    /* 领涨是否还是同一只（教材：一个龙头不死不找下一个） */
    const sameLeader = leaderAlive === true
      || (T.leaderOverlap != null && T.leaderOverlap >= 1);
    /* 上一交易日数据可信度：gapfill 那几天有过 413 家涨停 / 135 家连板的脏值，
       跨这种缺口算环比会把方向判反，delta 类条件一律跳过，只按绝对水平读。 */
    const prevTrusted = !!(P && P.limitUp <= 300 && P.multiBoards <= 60);
    const leaderOk = !!(leader && n(leader.lbc) >= T.maxBoards);

    /* ===== 修复确认的两个信号（《2期第01课》§八）=====
       教材原话：「修复确认的两个信号：① 3 进 4 连板成功晋级；② 前期 A 杀下来的高位老标集体止跌。
                 两者同时出现才算修复成立。」
       ① 3 进 4 晋级：今日最高板 ≥4 且比昨日前进一步（3 板里有人进了 4 板）
       ② 集体止跌：昨日仍在 A 杀通道里的高位老标，今日收盘不低于前收的过半（≥2 只）
       两者只命中一个时记「修复未成立」，不给修复档仓位。 */
    const promote34 = !!(T.maxBoards >= 4 && P && T.maxBoards > n(P.maxBoards));
    const aKillKnown = T.aKillStop != null && T.aKillPool != null;
    const aKillStopped = !!(aKillKnown && T.aKillStop >= 2
      && T.aKillStop >= (T.aKillStop + T.aKillPool) / 2);
    const repairOk = promote34 && aKillStopped;
    let repairText;
    if (repairOk) {
      repairText = `修复成立：3 进 4 晋级（最高 ${P.maxBoards}→${T.maxBoards} 板）+ A 杀老标集体止跌（止跌 ${T.aKillStop} 只 / 在途 ${T.aKillPool} 只）`;
    } else if (!aKillKnown) {
      repairText = `修复信号待定：A 杀老标止跌数据未取到（${promote34 ? '3 进 4 已晋级' : '3 进 4 未晋级'}）`;
    } else {
      repairText = `修复未成立：${promote34 ? '3 进 4 已晋级' : '3 进 4 未晋级'}、A 杀老标止跌 ${T.aKillStop} 只 / 在途 ${T.aKillPool} 只（需两者同时成立）`;
    }
    lastRepair = { promote34, aKillStopped, aKillKnown, ok: repairOk, text: repairText,
      stop: T.aKillStop, pool: T.aKillPool };

    checklist.push(
      { ok: T.maxBoards >= 5, text: `高度：最高 ${T.maxBoards} 板${P ? `（昨 ${P.maxBoards} 板，${dMax >= 0 ? '+' : ''}${dMax}）` : ''}` },
      { ok: T.multiBoards >= 10, text: `阵型：连板 ${T.multiBoards} 家${P ? `（昨 ${P.multiBoards} 家，${dMulti >= 0 ? '+' : ''}${dMulti}）` : ''}` },
      { ok: T.brokenRate != null && T.brokenRate <= 25, text: `承接：炸板率 ${T.brokenRate != null ? T.brokenRate.toFixed(1) + '%' : '—'}` },
      { ok: sameLeader || leaderAlive === null, text: `龙头：${leader ? (leader.name || leader.code) + ' ' + (leader.lbc || '?') + ' 板' : '—'}${leaderAlive === true ? '（昨龙头今日仍在涨停池/未换人）' : leaderAlive === false ? '（昨龙头已断板/换人）' : '（存活数据缺）'}` },
      { ok: repairOk, text: `修复：${repairText}` }
    );

    /* ---- 教材《1期第03课》第四节「拐点信号与辅助指标」----
       亏钱→赚钱的转折：连板高度逐步抬升（5 进 6、6 进 7、7 进 8 依次突破）
       ＋ 两市成交额回到 1 万亿以上。
       只做 checklist 展示（教材也说「综合盘感判断，没有绝对量化」），不直接改阶段判定。 */
    const amtYi = T.marketAmount != null ? T.marketAmount / 1e8 : null;
    const amtOk = T.marketAmount != null ? T.marketAmount >= 1e12 : null;
    const heightLift = !!(P && T.maxBoards >= 6 && T.maxBoards > P.maxBoards);
    checklist.push({
      ok: !!(amtOk && heightLift),
      text: `量能拐点：两市成交额 ${amtYi != null ? amtYi.toFixed(0) + ' 亿' : '—'}（教材：回到 1 万亿以上）· 最高板 ${T.maxBoards} 板${P ? '（昨 ' + P.maxBoards + ' 板）' : ''}${heightLift ? '，5 进 6 以上依次突破' : '，高度未抬升到 6 板以上'}`
    });

    /* ---- R43 指强股弱＝背离（《2期07》）：指数上涨但下跌家数占多数 → 次日分歧预期 ----
       需要 indexPct + 全市场涨跌家数（v2.3.61 起有历史）；缺任一字段不判，不臆断。 */
    const breadthKnown = T.indexPct != null && T.advCount != null && T.decCount != null;
    if (breadthKnown && T.indexPct > 0 && T.decCount > T.advCount) {
      warnings.push(`指强股弱（R43）：指数涨 ${T.indexPct.toFixed(2)}%，但下跌 ${T.decCount} 家 > 上涨 ${T.advCount} 家 → 教材：次日按分歧预期，不追高`);
    }

    /* ===== 1) 批量天地板：情绪由好转坏，立刻停止高位接力（《2期第1课》） ===== */
    if ((T.skyGround != null && T.skyGround >= 3) || (T.bigLoss != null && T.bigLoss >= 5)) {
      reasons.push(`天地板 ${T.skyGround || 0} 只 / 大面 ${T.bigLoss || 0} 只 → 教材：批量天地板停手`);
      warnings.push('天地板成群时，任何「反抽」都先当诱多。');
      return pack('transition', T, P, { dZt, dZtPct, dMax, dMulti }, reasons, warnings, checklist, hist);
    }
    /* 批量地天板：情绪由坏转好（《2期第1课》举例：跨境通/实益达/龙芯科技先后地天板＝修复信号）。
       注意是「修复」不是「主线确认」——只给混沌试错档，不直接上确认/加速仓位。 */
    if (T.earthSky != null && T.earthSky >= 3) {
      reasons.push(`地天板 ${T.earthSky} 只 → 教材：批量地天板＝由坏转好的修复信号`);
      reasons.push('节奏：前一日低位震荡 → 次日修复 → 第三日才可能进加速；修复段先按混沌试错，不等主线确认不加仓');
      const lowTrial = T.maxBoards <= 4;
      const out = pack('chaos', T, P, { dZt, dZtPct, dMax, dMulti }, reasons, warnings, checklist, hist);
      if (lowTrial) { out.positionPct = 10; out.position = '≤1 成（低位试错，分 2~3 只）'; }
      if (repairOk) {
        out.positionPct = 50;
        out.position = '≤5 成（修复成立：教材「右侧确认修复可到半仓」）';
        out.reasons.push(repairText);
      }
      return out;
    }
    /* ===== 2) 轮动过渡期：上一龙头分歧断板＝周期结束 =====
       教材：「直到出现核心龙头打破高度才切换」——所以老龙头死、但新高已经打出来时，
       那是新周期的确认/加速，不算过渡窗口。 */
    if (leaderAlive === false && T.maxBoards <= (P ? P.maxBoards : 0)) {
      reasons.push(`上一龙头已分歧断板，且高度没打出来（最高 ${T.maxBoards} 板 ≤ 昨 ${P ? P.maxBoards : '—'} 板）→ 教材：断板＝周期结束，进入过渡窗口`);
      reasons.push('过渡窗口不开新仓，等核心龙头打破高度、连板重新抬升');
      warnings.push('老龙头刚断板时中位还在补跌，这一段接飞刀最贵。');
      return pack('transition', T, P, { dZt, dZtPct, dMax, dMulti }, reasons, warnings, checklist, hist);
    }

    /* ===== 2) 主线高潮期：连板铺到极值 + 总龙头筑顶 + 补涨龙成群 ===== */
    const climaxHit = T.multiBoards >= 15 && leaderTop && followDragons >= 2;
    if (climaxHit) {
      reasons.push(`连板 ${T.multiBoards} 家铺到阶段极值，补涨龙 ${followDragons} 只（2–3 板）`);
      reasons.push(sealShrink ? '总龙头封单较昨日明显萎缩 → 筑顶段' : `总龙头已 ${leader.breakCount} 次炸板 → 筑顶迹象`);
      reasons.push('教材：高潮当天清掉所有非龙头后排，只留龙头；仓位降到 3 成，同时提前布局低位新方向');
      warnings.push('高潮后马上分歧，后排先跌——明天不要再补后排。');
      return pack('climax', T, P, { dZt, dZtPct, dMax, dMulti }, reasons, warnings, checklist, hist);
    }

    /* ===== 3) 主线加速期：确认后次日加速、赚钱效应扩散 ===== */
    const accel = prevTrusted && T.maxBoards >= 5 && dMax >= 1 && dMulti > 0
      && dZtPct != null && dZtPct >= 15 && (T.skyGround == null || T.skyGround === 0);
    if (accel) {
      reasons.push(`最高板 ${P ? P.maxBoards + '→' : ''}${T.maxBoards} 板继续晋级，涨停 ${dZtPct > 0 ? '+' : ''}${dZtPct.toFixed(0)}%，连板 ${dMulti > 0 ? '+' : ''}${dMulti} 家`);
      reasons.push('赚钱效应扩散 → 教材：加速期可逐步推高仓位（本门单票仍 3 成、靠多加票）');
      return pack('accelerate', T, P, { dZt, dZtPct, dMax, dMulti }, reasons, warnings, checklist, hist);
    }

    /* ===== 4) 主线确认期：核心龙头晋级 + 阵型扩散 + 承接干净 =====
       老龙头死、但新高已经打出来（dMax≥1）＝新核心龙头接管，仍算确认，不是过渡。 */
    const confirm = T.maxBoards >= 5 && leaderOk
      && (prevTrusted ? (dMax >= 0 && dMulti >= 0) : T.multiBoards >= 10)
      && T.brokenRate != null && T.brokenRate <= 25
      && (leaderAlive !== false || dMax >= 1);
    if (confirm) {
      reasons.push(`最高 ${T.maxBoards} 板（领涨本人 ${leader ? (leader.name || leader.code) + ' ' + leader.lbc + ' 板' : '—'}）、连板 ${T.multiBoards} 家、炸板率 ${T.brokenRate.toFixed(1)}% → 核心龙头晋级、阵型在扩散`);
      if (!prevTrusted) reasons.push('上一交易日数据有脏值（gapfill），环比不参与判定，只按绝对水平读');
      reasons.push('教材：主线确认后优先直接上核心龙头，不要去做低位小弟');
      reasons.push('仓位按确认期给 7 成（本门实盘单票 3 成、多票分摊）');
      return pack('confirm', T, P, { dZt, dZtPct, dMax, dMulti }, reasons, warnings, checklist, hist);
    }

    /* ===== 5) 轮动混沌期：没有持续的核心龙头，一天换一个板 ===== */
    const chaos = T.brokenRate != null && (T.maxBoards <= 5 || (leaderAlive === false && dMax <= 0));
    if (chaos) {
      // 高度 ≤4 板时无「中位补涨」可做，只剩低位试错，教材只给 ≤1 成、且必须分 2~3 只
      const lowTrial = T.maxBoards <= 4;
      reasons.push(`最高 ${T.maxBoards} 板、连板 ${T.multiBoards} 家，高度打不开${leaderAlive === false ? '、领涨换人' : ''} → 轮动混沌`);
      if (lowTrial) {
        reasons.push('高度压在 4 板内，没有中位补涨可做 → 教材：只剩低位试错，≤1 成且必须分 2~3 只');
      } else {
        reasons.push('教材：中位补涨用弱转强介入（最高 5 成）；本门实盘单票 3 成');
      }
      warnings.push('混沌期一天换一个板，套利就走，别当主线拿。');
      const out = pack('chaos', T, P, { dZt, dZtPct, dMax, dMulti }, reasons, warnings, checklist, hist);
      if (lowTrial) {
        out.positionPct = 10;
        out.position = '≤1 成（低位试错，分 2~3 只）';
      }
      // 修复成立（3 进 4 晋级 + A 杀老标集体止跌）：教材给到半仓，高于混沌期默认档
      if (repairOk) {
        out.positionPct = 50;
        out.position = '≤5 成（修复成立：教材「右侧确认修复可到半仓」）';
        out.reasons.push(repairText);
      }
      return out;
    }

    /* ===== 6) 兜底：阶段不明 ===== */
    reasons.push(`涨停 ${T.limitUp} 家、最高 ${T.maxBoards} 板、连板 ${T.multiBoards} 家、炸板率 ${T.brokenRate != null ? T.brokenRate.toFixed(1) + '%' : '—'}`);
    if (T.leaderAlive === null) reasons.push('昨日龙头是否存活未取到，无法判断是否已进入过渡窗口');
    reasons.push('龙行刺五阶段信号都不充分 → 按「阶段不明」防守，0 成');
    warnings.push('看不懂的阶段不做，本身就是一种能力。');
    return pack('unknown', T, P, { dZt, dZtPct, dMax, dMulti }, reasons, warnings, checklist, hist);
  }

  /* ---------------- 打包输出 ---------------- */
  function pack(code, T, P, d, reasons, warnings, checklist, hist) {
    const m = PHASES[code];
    const NEXT = {
      transition: '升级条件：核心龙头打破前高、连板高度重新抬升（5 进 6、6 进 7 依次突破）→ 进入轮动混沌/确认',
      chaos: '升级条件：出现核心龙头且连续晋级、连板增多、炸板率 ≤25% → 主线确认期',
      confirm: '升级条件：确认后次日加速、涨停家数继续扩张 → 加速期',
      accelerate: '降档信号：连板铺到 15 家以上、总龙头炸板/封单萎缩、补涨龙成群 → 高潮期',
      climax: '降档信号：总龙头断板、批量天地板出现 → 过渡窗口，清后排等新周期',
      unknown: '补齐龙头存活/天地板等字段，或等盘面出现明确阶段信号后再判'
    };
    const BACK = {
      transition: '更差：批量天地板、跌停扩散 → 继续空仓',
      chaos: '更差：高度压回 3 板以内、无溢价 → 过渡/冰点式空仓',
      confirm: '更差：龙头断板 → 过渡窗口',
      accelerate: '更差：天地板成群 → 立刻停止高位接力',
      climax: '更差：先杀中位后灭高标 → 过渡',
      unknown: '更差：信号持续恶化 → 按过渡/空仓处理'
    };

    return {
      school: 'lxs',
      phase: code, name: m.name, emoji: m.emoji, season: m.season,
      position: m.position, positionPct: m.positionPct,
      action: m.action, desc: m.desc, color: m.color,
      reasons, warnings, checklist,
      metrics: Object.assign({}, T, {
        prev: P, dLimitUp: d.dZt, dLimitUpPct: d.dZtPct,
        dMaxBoards: d.dMax, dMultiBoards: d.dMulti
      }),
      history: hist.slice(-12),
      dataGap: lastGap,
      repair: lastRepair,
      nextUpgrade: NEXT[code], nextDowngrade: BACK[code],
      citation: '龙行刺《1期第03课·短线情绪周期的讲解》龙头五阶段与对应操作、《2期第01课·体系的总结》批量天地板/地天板与仓位三档（转写稿见 data/教材提取/视频转写/）'
    };
  }

  /* 仓位闸门：过渡/不明 = 0 成（本人不出手）；混沌 30、确认 70、加速 80、高潮 30 */
  const CAP = { transition: 0, chaos: 30, confirm: 70, accelerate: 80, climax: 30, unknown: 0 };
  function positionCap(phase) {
    const v = CAP[phase];
    return v == null ? 0 : v;
  }
  function allowNew(phase) {
    return positionCap(phase) > 0;
  }

  let lastGap = null;
  let lastRepair = null;

  const api = { VERSION, PHASES, CAP, positionCap, allowNew, judgeLXSCycle, normDay };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof self !== 'undefined') self.LXS_CYCLE = api;
  return api;
});