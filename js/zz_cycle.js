/**
 * zz_cycle.js —— 庄主体系情绪周期五阶段分类器（UMD：浏览器 / Node 共用）
 *
 * 教材源（转写稿 data/教材提取/视频转写/）：
 *   ·《龙头战法之短线情绪周期》：启动期 / 发酵期 / 高潮期 / 退潮期 / 冰点期
 *   ·《超短择时》：连板吹哨 / 情绪背离 / 被动空间板 三条空仓信号
 *   ·《龙头低吸战法》：退潮期不做低吸
 *
 * 口径边界（重要）：
 *   - 「退潮 / 余温 / 切割 / 冰点 / 运化 / 确认」是周期女王体系的叫法，本模块不用；
 *     庄主体系只有下面五阶段，两套标签各归各，互不冒充。
 *   - 庄主教材给的是定性描述（高度、连板、天地板、溢价、龙头筑顶），没有给数字阈值；
 *     下面的数字是工程校准，用来把定性描述落成可执行规则，教材原话在 reasons/citation 里保留。
 *   - 缺关键字段（次日溢价、天地板计数等）时返回 unknown「阶段不明·防守」，不硬判阶段。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ZZ_CYCLE = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const VERSION = '1.0.0';

  const n = (v, d) => {
    const x = typeof v === 'number' ? v : parseFloat(v);
    return isFinite(x) ? x : (d === undefined ? 0 : d);
  };

  /* ---------------- 五阶段元数据 ---------------- */
  const PHASES = {
    start: {
      key: 'start', name: '启动期', emoji: '🟢', season: '春·试盘',
      position: '3 成（先锋试错）', positionPct: 30,
      action: '退潮/冰点后活跃资金试高度，3–4 板是试盘先锋；小仓试，错了就撤。',
      desc: '高度压在 4 板内、无明确主线，3–4 板品种是新题材试盘/先锋，不是主升。',
      color: 'select'
    },
    ferment: {
      key: 'ferment', name: '发酵期', emoji: '🟠', season: '春夏·扩散',
      position: '7 成（上仓位关键阶段）', positionPct: 70,
      action: '打破空间的龙头出现并带动板块，连板增多、无天地板，必须把握、上仓位。',
      desc: '赚钱周期龙头确立，阵型扩散；核了也能大长腿，容错度高，是庄主教材里最该做的一段。',
      color: 'attack'
    },
    climax: {
      key: 'climax', name: '高潮期', emoji: '🟡', season: '夏末·筑顶',
      position: '4 成（风险出现，不加仓）', positionPct: 40,
      action: '总龙头筑顶、加速缩量板/连续一字、补涨龙出现；持仓失去持续就走，不追补涨。',
      desc: '连板空间打开、连板 15 只以上，但风险此时出现；后半段先杀中位、再灭高标。',
      color: 'defend'
    },
    retreat: {
      key: 'retreat', name: '退潮期', emoji: '🟩', season: '秋冬·亏钱',
      position: '0 成（控回撤保利润）', positionPct: 0,
      action: '打空间都是坑，先杀中位后灭高标；控制回撤、保住利润，不开新仓。',
      desc: '分两段：①混沌期（看不清、局部抱团穿越）②亏钱周期（高位接力大面）。退潮期不做低吸。',
      color: 'cash'
    },
    ice: {
      key: 'ice', name: '冰点期', emoji: '🧊', season: '至暗',
      position: '0–1 成（只记笔记）', positionPct: 5,
      action: '高度压 3–4 板，好板次日无溢价杀跌；不动手，等否极泰来的第一根阳线。',
      desc: '连板高度压制、好板次日无溢价，冰点后有 2 冰 3 冰，也预示新周期开始。',
      color: 'cash'
    },
    unknown: {
      key: 'unknown', name: '阶段不明·防守', emoji: '⬜', season: '未定',
      position: '0 成（信号不清，不动手）', positionPct: 0,
      action: '缺关键形态/承接字段，或五阶段信号都不充分；等盘面走出来再判。',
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
    const dt = n(d.limitDown);
    const brokenRate = d.brokenRate != null
      ? n(d.brokenRate)
      : (zb != null && (zt + zb) > 0 ? zb / (zt + zb) * 100 : null);
    return {
      date: d.date || '',
      limitUp: zt,
      broken: zb,
      limitDown: dt,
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
      boardDist: d.boardDist || null,
      dtBoardDist: d.dtBoardDist || null,
      dtBoardComplete: d.dtBoardComplete === false ? false : true,
      dtMaxBoard: d.dtMaxBoard != null ? n(d.dtMaxBoard) : null
    };
  }

  /**
   * 庄主《超短择时》的两条「择时空仓」信号（与五阶段并行，不替换阶段标签）：
   *   ① 情绪背离：极端地板 + 极端涨停板同一身位 → 教材「此时不操作最好」
   *   ② 龙头断板当天的被动空间板 → 教材「是检测情绪用的风向标，不是操作标的」
   * 两者都只吃实际数据：身位分布来自涨停池 lbc 与跌停票逐票日 K 数出的板数；
   * 缺数据时 known=false，不触发（不臆断成立）。
   */
  function judgeGates(T, P) {
    const out = [];

    /* ① 情绪背离：同一身位（≥3 板）在涨停侧与跌停侧同时存在 */
    const zt = T.boardDist || null;
    const dt = T.dtBoardDist || null;
    const dtOk = !!(zt && dt && T.dtBoardComplete !== false);
    let diverge = null;
    if (dtOk) {
      const shared = Object.keys(dt)
        .map(Number)
        .filter(b => b >= 3 && (zt[String(b)] || 0) > 0)
        .sort((a, b) => b - a);
      if (shared.length) {
        const b = shared[0];
        diverge = { board: b, ztN: zt[String(b)] || 0, dtN: dt[String(b)] || 0 };
      }
    }
    out.push({
      key: 'emotionDiverge', name: '情绪背离',
      hit: !!diverge, known: dtOk,
      detail: diverge
        ? `${diverge.board} 板身位同时出现涨停 ${diverge.ztN} 只、跌停 ${diverge.dtN} 只，极端地板与极端涨停同一身位`
        : (dtOk ? '涨停/跌停两侧没有同身位的 ≥3 板分歧' : '身位分布缺数据（跌停票日 K 没取全），不判定'),
      quote: '情绪背离：极端地板+极端涨停板同一身位＝严重情绪背离，会修正（向上/向下看运气），此时不操作最好'
    });

    /* ② 龙头断板当天的被动空间板：昨领涨断板，今日最高板没打出新高 */
    const prevBoard = P ? n(P.maxBoards) : null;
    const leaderDead = T.leaderAlive === false;
    const passive = !!(leaderDead && prevBoard != null && T.maxBoards <= prevBoard);
    out.push({
      key: 'passiveSpace', name: '被动空间板',
      hit: passive, known: T.leaderAlive != null,
      detail: passive
        ? `昨领涨已断板，今日最高 ${T.maxBoards} 板没有超过昨高 ${prevBoard} 板 → 空间板是被动顶上去的`
        : (T.leaderAlive == null ? '昨领涨存活数据缺，不判定' : '昨领涨未断板 / 高度已打出新高，不成立'),
      quote: '龙头断板当天的被动空间板：赚钱效应后的情绪转折点，被动空间板是检测情绪用的风向标，不是操作标的（可上可下，纯赌大小）'
    });
    return out;
  }

  /**
   * 庄主五阶段判定主函数
   * @param {Object} today   今日情绪（limitUp/broken/limitDown/brokenRate/maxBoards/multiBoards/leader/leaders/...）
   * @param {Array}  history 近 N 日序列（升序，含今日）
   * @param {Object} opt     { dataGap: {days,from,to,prevDate,...} }
   */
  const judgeZZCycle = function (today, history, opt) {
    opt = opt || {};
    lastGap = opt.dataGap || null;
    const T = normDay(today) || normDay({});
    const hist = (history || []).map(normDay).filter(Boolean);
    const P = hist.length >= 2 ? hist[hist.length - 2] : null;
    lastGates = judgeGates(T, P);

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
    const dRate = P && T.brokenRate != null && P.brokenRate != null ? T.brokenRate - P.brokenRate : null;

    /* 补涨龙：leaders 里 2–3 板的数量 */
    const followDragons = (T.leaders || []).filter(l => {
      const b = n(l && l.lbc);
      return b >= 2 && b <= 3;
    }).length;

    /* 龙头筑顶：当日龙头炸板次数多，或封单较前一日明显萎缩 */
    const leader = T.leader || null;
    const prevLeader = (P && P.leader) || null;
    const sealShrink = !!(leader && prevLeader && leader.sealFund != null && prevLeader.sealFund != null
      && leader.sealFund < prevLeader.sealFund * 0.7);
    const leaderTop = !!(leader && ((leader.breakCount || 0) >= 3 || sealShrink));

    /* 承接/形态证据是否齐备（次日溢价是 T+1 回填，盘前可能缺） */
    const hasPremium = T.nextPremium != null && T.nextPromote != null;

    checklist.push(
      { ok: T.maxBoards >= 3, text: `高度：最高 ${T.maxBoards} 板${P ? `（昨 ${P.maxBoards} 板，${dMax >= 0 ? '+' : ''}${dMax}）` : ''}` },
      { ok: T.multiBoards >= 8, text: `阵型：连板 ${T.multiBoards} 家${P ? `（昨 ${P.multiBoards} 家，${dMulti >= 0 ? '+' : ''}${dMulti}）` : ''}` },
      { ok: T.brokenRate != null && T.brokenRate <= 25, text: `承接：炸板率 ${T.brokenRate != null ? T.brokenRate.toFixed(1) + '%' : '—'}` }
    );

    /* ===== 1) 冰点期：高度压制 + 好板无溢价 ===== */
    const premiumCold = hasPremium && (T.nextPremium <= 0 || T.nextPromote <= 20);
    if (T.maxBoards <= 3 && (premiumCold || (!hasPremium && T.maxBoards <= 2))) {
      reasons.push(`最高 ${T.maxBoards} 板，高度被压制`);
      if (hasPremium) reasons.push(`好板次日溢价 ${T.nextPremium.toFixed(1)}%、晋级率 ${T.nextPromote.toFixed(0)}%，无溢价承接`);
      else reasons.push('次日溢价数据未回填，仅按高度 ≤2 板从严判冰点');
      reasons.push('冰点期不动手，只记笔记；等否极泰来的第一根阳线');
      warnings.push('冰点不等于见底，冰点里抄底是最贵的学费。');
      return pack('ice', T, P, { dZt, dZtPct, dMax, dMulti, dRate }, reasons, warnings, checklist, hist);
    }

    /* ===== 2) 退潮期：打空间是坑 / 亏钱效应扩散 ===== */
    const retreatHits = [];
    if (hasPremium && T.nextPremium < 0) retreatHits.push(`次日溢价 ${T.nextPremium.toFixed(1)}%，打空间都是坑`);
    if (T.bigLoss != null && T.bigLoss >= 3) retreatHits.push(`炸板大面 ${T.bigLoss} 家，中位先杀`);
    if (T.limitDown >= 12 && T.brokenRate != null && T.brokenRate > 35) retreatHits.push(`跌停 ${T.limitDown} 家、炸板率 ${T.brokenRate.toFixed(1)}%，亏钱效应扩散`);
    if (retreatHits.length >= 2 || (hasPremium && T.nextPremium < -3)) {
      reasons.push(...retreatHits);
      reasons.push('庄主：退潮期先杀中位后灭高标，控回撤保利润，不开新仓；退潮期不做低吸');
      warnings.push('退潮期最容易接飞刀：看到反抽就以为新周期，多数是垫脚石。');
      return pack('retreat', T, P, { dZt, dZtPct, dMax, dMulti, dRate }, reasons, warnings, checklist, hist);
    }

    /* ===== 3) 高潮期：连板铺开 + 龙头筑顶 + 补涨龙在 ===== */
    if (T.multiBoards >= 15 && leaderTop && followDragons >= 2) {
      reasons.push(`连板 ${T.multiBoards} 家，阵型空间打开`);
      reasons.push(sealShrink ? `总龙头封单较昨日萎缩，进入筑顶段` : `总龙头已多次炸板（${leader.breakCount} 次），筑顶迹象`);
      reasons.push(`补涨龙 ${followDragons} 只（2–3 板梯队）；风险此时出现，持仓失去持续就走，不追补涨`);
      warnings.push('高潮期后半段先杀中位、再灭高标；连续加速板后不能再追。');
      return pack('climax', T, P, { dZt, dZtPct, dMax, dMulti, dRate }, reasons, warnings, checklist, hist);
    }

    /* ===== 4) 发酵期：空间龙头晋级 + 阵型增多 + 无天地板大面 ===== */
    const clean = (T.skyGround == null || T.skyGround === 0) && (T.bigLoss == null || T.bigLoss <= 1);
    if (T.maxBoards >= 3 && dMax >= 0 && dMulti >= 0 && clean) {
      reasons.push(`最高 ${T.maxBoards} 板且高度晋级，打破空间的龙头出现`);
      reasons.push(`连板 ${T.multiBoards} 家（${dMulti >= 0 ? '增多' : '持平'}），阵型在扩散`);
      reasons.push(clean ? '无天地板/炸板大面，承接尚可 → 发酵期，必须把握、上仓位' : '形态证据不足，暂不按发酵期上仓位');
      if (!clean) warnings.push('有天地板/大面出现，发酵成色不足，按小仓试错处理。');
      return pack(clean ? 'ferment' : 'unknown', T, P, { dZt, dZtPct, dMax, dMulti, dRate }, reasons, warnings, checklist, hist);
    }

    /* ===== 5) 启动期：高度压 4 板内、试盘先锋 ===== */
    if (T.maxBoards <= 4 && clean) {
      reasons.push(`最高 ${T.maxBoards} 板，高度压在 4 板内，属退潮/冰点后的试盘段`);
      reasons.push('3–4 板是新题材先锋品种，不是主升；小仓试，错了就撤');
      return pack('start', T, P, { dZt, dZtPct, dMax, dMulti, dRate }, reasons, warnings, checklist, hist);
    }

    /* ===== 6) 兜底：阶段不明 ===== */
    reasons.push(`涨停 ${T.limitUp} 家、最高 ${T.maxBoards} 板、连板 ${T.multiBoards} 家、炸板率 ${T.brokenRate != null ? T.brokenRate.toFixed(1) + '%' : '—'}`);
    if (!hasPremium) reasons.push('次日溢价/晋级率尚未回填，承接强弱无法确认');
    reasons.push('庄主五阶段信号都未明确命中 → 按「阶段不明」防守，0 成，等盘面走出来');
    warnings.push('看不懂的阶段不做，本身就是一种能力。');
    return pack('unknown', T, P, { dZt, dZtPct, dMax, dMulti, dRate }, reasons, warnings, checklist, hist);
  }

  /* ---------------- 打包输出 ---------------- */
  function pack(code, T, P, d, reasons, warnings, checklist, hist) {
    const m = PHASES[code];
    /* 择时空仓信号命中：阶段标签照给，仓位一律 0（教材：这两种情形「不操作最好」「不是操作标的」） */
    const gates = lastGates || [];
    const hitGates = gates.filter(g => g.hit);
    if (hitGates.length) {
      hitGates.forEach(g => reasons.unshift(`${g.name}：${g.detail}`));
      reasons.push('庄主《超短择时》：' + hitGates.map(g => g.name).join(' + ') + ' 命中 → 当日空仓，不做任何接力');
      warnings.push('这两种情形是「择时空仓」，不是「阶段仓位」：阶段再好看也不出手。');
    }
    const NEXT = {
      start: '升级条件：空间龙头晋级、连板增多、无天地板 → 进入发酵期，上仓位',
      ferment: '升级条件：连板 15+、龙头筑顶、补涨龙成梯队 → 转入高潮期，后半段减仓',
      climax: '降档信号：中位先杀、大面增多、龙头断板无法新高 → 退潮期，清仓保利润',
      retreat: '结束条件：跌停回落、炸板率收窄、出现逆转情绪（断板不核、最高板晋级）',
      ice: '破冰条件：涨停回到 80 家以上 + 3 板以上新标杆，否极泰来转启动/运化',
      unknown: '补齐形态/承接字段，或等盘面出现明确阶段信号后再判'
    };
    const BACK = {
      start: '更差：高度压回 2 板以下、无溢价 → 冰点',
      ferment: '更差：龙头断板、大面出现 → 退潮',
      climax: '更差：中位批量核按钮、龙头 A 杀 → 退潮',
      retreat: '更差：继续缩量阴跌、跌停增加 → 冰点',
      ice: '更差：冰点后反抽无力 → 仍在退潮',
      unknown: '更差：信号持续恶化 → 按退潮/冰点防守处理'
    };

    return {
      school: 'zhuangzhu',
      phase: code, name: m.name, emoji: m.emoji, season: m.season,
      position: hitGates.length ? ('0 成（择时空仓：' + hitGates.map(g => g.name).join(' + ') + '）') : m.position,
      positionPct: hitGates.length ? 0 : m.positionPct,
      gated: hitGates.length > 0,
      gates,
      action: m.action, desc: m.desc, color: hitGates.length ? 'cash' : m.color,
      reasons, warnings, checklist,
      metrics: Object.assign({}, T, {
        prev: P, dLimitUp: d.dZt, dLimitUpPct: d.dZtPct,
        dMaxBoards: d.dMax, dMultiBoards: d.dMulti, dBrokenRate: d.dRate
      }),
      history: hist.slice(-12),
      dataGap: lastGap,
      nextUpgrade: NEXT[code], nextDowngrade: BACK[code],
      citation: '庄主《龙头战法之短线情绪周期》启动/发酵/高潮/退潮/冰点五阶段；《超短择时》连板吹哨/情绪背离/被动空间板；《龙头低吸战法》退潮期不做低吸（转写稿见 data/教材提取/视频转写/）'
    };
  }

  let lastGap = null;
  let lastGates = [];

  /* 各阶段的仓位上限（庄主《龙头战法之短线情绪周期》+《建立属于你的交易系统》单票 3 成）：
     退潮/冰点/阶段不明 = 0（本人不出手）；启动 3 成试盘；发酵 7 成（关键上仓段）；高潮 4 成（风险出现，不加仓）。
     实盘下单再按「单票 3 成」二次收紧，取更严的一个。 */
  const CAP = { start: 30, ferment: 70, climax: 40, retreat: 0, ice: 0, unknown: 0 };
  function positionCap(phase) {
    const v = CAP[phase];
    return v == null ? 0 : v;
  }
  function allowNew(phase) {
    return positionCap(phase) > 0;
  }

  const api = { VERSION, PHASES, CAP, positionCap, allowNew, judgeZZCycle, judgeGates, normDay };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof self !== 'undefined') self.ZZ_CYCLE = api;
  return api;
});
