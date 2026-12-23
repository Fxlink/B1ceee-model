/**
 * 周期阶段机 —— 依据《周期女王（完）》
 *   万法归一 · 余温与孕化（运化）阶段的识别与应对
 *   周期自然之力 · 仓随势动 / 用状态交易
 *
 * 与原有「四档情绪」的区别（这是升级的核心）：
 *   四档看的是绝对水平（涨停 146 家＝进攻档 → 60-80% 仓位）；
 *   周期阶段机看的是「处在轮回的哪一段」——同样 146 家涨停，
 *   如果是冰点后的第一天，那是「运化攻击」的试错期，只给 3 成；
 *   要连续满足「持续度 + 包容度 + 强硬度」，才算「确认攻击」，才给 7 成。
 *
 * 教材原话锚点：
 *   - 「一轮攻击周期在领涨示弱交权完成切割之前是余温阶段」（余温最吃人）
 *   - 「切割完成的条件只有两种：上一轮领涨直接杀 / 每天一个空间板换人无持续」
 *   - 「切割进入新周期之后，在新周期的攻击没有确认之前，它都是运化攻击阶段」
 *   - 「运化阶段的特性就是横向跟纵向都不确定……这个阶段的试错没有包容度，
 *      应对策略要么舍弃，要么控制仓位」
 *   - 「弱势取势止于三分，强势取势止于七分」——仓位只分 3 成与 7 成
 *   - 「杀到绝望不敢动手，否极泰来动于阴」
 *   - 「盯着一个领涨打持续，当上一个领涨彻底示弱了，再去找下一个领涨」
 *     （情绪指标唯一化：一个不死不找下一个，一个死了找下一个）
 *   - 「昨日领涨 = 今日领涨（重合）」——上升周期内前交易日领涨和今日领涨是同一只，
 *     只有发生在交权（领涨示弱）时才去看今日领涨
 *   - 「九死处理比一生更重要」——一生好处理，关键是对九死（不持续/不包容/不强硬的票）
 *     能否手起刀落，这决定收益率
 *   - 「确认攻击后三种演化」：① 领涨不换人一路打到头；② 状态持续但领涨交权换人接力；
 *     ③ 状态无持续、直接切割进下一轮用化攻击（完结篇）
 *   - 「确认攻击但启动已涨 60%~70%，距 10 日翻倍空间过近，大概率走不到终点、提前交权」
 *     （完结篇·皇庭国际形态，高位不追的旁证）
 */
(function (global) {
  'use strict';

  const CYCLE_VERSION = '1.1.3';

  /* judgeCycle 计算出的缺口信息，交给 pack 带进结果（pack 在闭包外层，读不到局部变量） */
  let lastGap = null;

  const n = (v, d) => {
    const x = typeof v === 'number' ? v : parseFloat(v);
    return isFinite(x) ? x : (d === undefined ? 0 : d);
  };

  /* ---------------- 阶段元数据 ---------------- */
  const PHASES = {
    retreat: {
      key: 'retreat', name: '退潮期', emoji: '🟩', season: '秋冬',
      position: '0 成（空仓休息）',
      positionPct: 0,
      action: '直接休息，一笔都不做。秋冬不出门打猎。',
      desc: '亏钱效应扩散、跌停增多、炸板率高企。此阶段的正确操作是关掉交易软件，等下一个周期。',
      color: 'cash'
    },
    cut: {
      key: 'cut', name: '切割期', emoji: '🟦', season: '秋冬→春',
      position: '0 成（等真风雨）',
      positionPct: 0,
      action: '等不到真风雨不出手。看着，不下单。',
      desc: '上一轮周期正在终结：要么领涨直接 A 杀，要么每天换一个空间板杀。切割是一个过程，确认需要 2–3 天。',
      color: 'defend'
    },
    yuwin: {
      key: 'yuwin', name: '余温期', emoji: '🟨', season: '秋冬交界',
      position: '0 成（全部舍弃）',
      positionPct: 0,
      action: '整个余温阶段全部舍弃，一股都不碰；持仓中失去持续/包容/强硬的票，手起刀落（九死处理比一生更重要）。',
      desc: '盛极而衰、日内繁华、有今天没明天。这是短线最容易亏钱的两个阶段之一（余温 + 运化初期），90% 的亏损出在这里。',
      color: 'defend'
    },
    ice: {
      key: 'ice', name: '冰点期', emoji: '🧊', season: '至暗',
      position: '0–1 成（只观察）',
      positionPct: 5,
      action: '不动手，只记笔记，等否极泰来的第一根阳线。',
      desc: '连续多日涨停家数枯竭、连板梯队断裂。杀到绝望不敢动手时，转机才出现——但转机要等它自己走出来。',
      color: 'cash'
    },
    yunhua: {
      key: 'yunhua', name: '运化攻击（孕育期）', emoji: '🟧', season: '春·播种',
      position: '3 成探路（探成功加，探失败撤）',
      positionPct: 30,
      action: '只用 3 成仓试错，一只一只试；不确认就撤，宁可错过。',
      desc: '切割之后、攻击确认之前。横向不确定（同身位多选一）、纵向不确定（唯一候选不知能否持续扩散），试错期包容度小。',
      color: 'select'
    },
    confirm: {
      key: 'confirm', name: '确认攻击（主升期）', emoji: '🟥', season: '夏·生长',
      position: '7 成（7+3 组合，不满仓一只）',
      positionPct: 70,
      action: '领涨不换人，就盯着一个打持续；剩余 3 成蹭情绪打酱油，同时留修正子弹。',
      desc: '持续度、包容度、强硬度三者同时成立，领涨个股日日新高并带动阵型扩散。这才是能上仓位的阶段。',
      color: 'attack'
    },
    /* 兜底：任何教材阶段信号都没命中。刻意不并入 yuwin——
       「阶段不明」不能冒充「余温」，两者文案、风险含义不同；防守仓位 0 成，等信号清晰。 */
    unknown: {
      key: 'unknown', name: '阶段不明·防守', emoji: '⬜', season: '未定',
      position: '0 成（信号不清，不动手）',
      positionPct: 0,
      action: '没有出现明确的教材阶段信号，按不确定处理，等盘面走出来再判。',
      desc: '持续/包容/强硬与退潮/切割/余温信号都不充分。看不懂的阶段不做，本身就是一种能力。',
      color: 'cash'
    }
  };

  /* ---------------- 单日指标标准化 ---------------- */
  function normDay(d) {
    if (!d) return null;
    const zt = n(d.limitUp);
    // 炸板家数缺失时必须留空，不能默认成 0：n(undefined) 会返回 0，
    // 于是炸板率算出 0%，「强硬度」假性通过，直接把退潮判成能上仓位的阶段。
    // 2026-11-30 那条补齐记录只有 brokenInPool、没有 broken，就是这么踩的。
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
      sealRatio: n(d.sealRatio),
      iceStreak: n(d.iceStreak),
      leader: d.leader || null,
      // 形态/承接类字段（bridge 日级汇总；缺则为 null，不默认 0）
      skyGround: d.skyGround != null ? n(d.skyGround) : null,   // 天地板家数
      earthSky: d.earthSky != null ? n(d.earthSky) : null,      // 地天板家数（跌停→涨停）
      bigLoss: d.bigLoss != null ? n(d.bigLoss) : null,         // 炸板大面家数（收盘较昨收 ≤−7%）
      oneWord: d.oneWord != null ? n(d.oneWord) : null,         // 一字板家数
      nextPremium: d.nextPremium != null ? n(d.nextPremium) : null, // 昨涨停票次日开盘均溢价 %（T+1 回填）
      nextPromote: d.nextPromote != null ? n(d.nextPromote) : null, // 昨涨停票次日晋级率 %（T+1 回填）
      leaderAlive: d.leaderAlive == null ? null : !!d.leaderAlive, // 昨领涨今是否仍在涨停/未跌停
      leaderOverlap: d.leaderOverlap != null ? n(d.leaderOverlap) : null, // 昨今领涨代码重合数
      // v2.3.62 补透传：v2.3.60 把 leaderPct 写进判定（aKillHard ≤ −7%），但 normDay 没带进来，
      // 导致「领涨直接 A 杀（硬）」分支永远不成立，文案一直落到「温和版」。
      leaderPct: d.leaderPct != null ? n(d.leaderPct) : null,   // 昨领涨今日涨跌幅 %
      leaderCodePrev: d.leaderCodePrev || null,
      leaders: Array.isArray(d.leaders) ? d.leaders : null,   // 涨停池前 8 名（含 lbc）——10 板三条件「护法协同」原料
      marketAmount: d.marketAmount != null ? n(d.marketAmount) : null // 两市成交额（元）
    };
  }

  /**
   * 阶段判定主函数
   * @param {Object} today   今日情绪（limitUp/broken/limitDown/maxBoards/multiBoards/brokenRate）
   * @param {Array}  history 近 N 日序列（升序，含今日）
   * @param {Object} opt     { prevLimitLeaderAlive: bool, prevPhase: string }
   */
  function judgeCycle(today, history, opt) {
    opt = opt || {};
    const T = normDay(today) || normDay({});
    const hist = (history || []).map(normDay).filter(Boolean);
    /* v2.3.88 修（2026-12-22）：history 在 9:25 竞价时**不含今日**（今日还没收盘落盘），
       末尾那条就是「昨日」；旧写法固定取倒数第二条，等于把「前日」当昨日。
       实测 12-21/12-22 连续两天把 1217（涨停 48、最高 4 板）当成「昨」，
       判出「最高板 4→3 高度掉档」的切割期，而真实昨日 1218 是 3 板、高度没掉。
       现在按日期对齐：末尾那条等于今日（或基准日）才算「含今日」，否则末尾即昨日。 */
    const _lastD = hist.length ? String(hist[hist.length - 1].date || '') : '';
    const _tD = String(T.date || '');
    const _histHasToday = !!(_lastD && _tD && _lastD === _tD);
    const P = (_histHasToday && hist.length >= 2)
      ? hist[hist.length - 2]
      : (!_histHasToday ? (hist[hist.length - 1] || null) : null);

    const reasons = [];
    const warnings = [];
    const checklist = [];

    /* 情绪序列缺口：history 里「上一条」不一定是真正的上一个交易日。
     * 2026-12-01 踩过：缺 11-24~11-30，引擎拿 11-23 的 146 家当"昨"，
     * 判出「涨停 -55%」，而真实上一天是另外一个量级 —— 方向对、数字全错。
     * 缺口存在时不断言环比，只按绝对水平和炸板率读，并显式告诉用户。 */
    const gap = opt.dataGap || null;
    lastGap = gap;
    if (gap && gap.days > 0) {
      warnings.push(`情绪序列缺 ${gap.days} 个交易日（${gap.from}~${gap.to}），`
        + `「昨日」实际取的是 ${gap.prevDate || gap.baseDate || '更早的一天'}，所有环比数字跨了缺口，不可当真实环比读。`
        + '本阶段结论以绝对水平（涨停家数/最高板/炸板率）为主。');
    }

    const dZt = P ? T.limitUp - P.limitUp : 0;
    const dZtPct = P && P.limitUp ? dZt / P.limitUp * 100 : null;
    const dMax = P ? T.maxBoards - P.maxBoards : 0;
    const dMulti = P ? T.multiBoards - P.multiBoards : 0;
    const dRate = P && T.brokenRate != null && P.brokenRate != null ? T.brokenRate - P.brokenRate : null;
    const iceStreak = T.iceStreak || 0;
    const prevIce = P ? P.iceStreak : 0;

    /* ===== 三项核心指标（教材：持续度 / 包容度 / 强硬度） ===== */
    const sustain = {
      ok: T.maxBoards >= 4 && dMax >= 0,
      text: `持续度：最高 ${T.maxBoards} 板${P ? `（昨 ${P.maxBoards} 板，${dMax >= 0 ? '+' : ''}${dMax}）` : ''}`
    };
    const contain = {
      ok: T.limitUp >= 80 && dMulti >= 0,
      text: `包容度：涨停 ${T.limitUp} 家、连板 ${T.multiBoards} 家${P ? `（昨 ${P.limitUp}/${P.multiBoards}）` : ''}`
    };
    const hard = {
      ok: T.brokenRate != null && T.brokenRate <= 22,
      text: `强硬度：炸板率 ${T.brokenRate != null ? T.brokenRate.toFixed(1) + '%' : '—'}`
    };
    checklist.push(sustain, contain, hard);

    /* ===== 1) 冰点期：连续 ≥3 日涨停枯竭，且今天还没起来 ===== */
    if (iceStreak >= 3) {
      reasons.push(`连续 ${iceStreak} 个交易日涨停不足 50 家，赚钱效应枯竭`);
      if (T.maxBoards <= 3) reasons.push(`最高板仅 ${T.maxBoards} 板，无人接力`);
      reasons.push('杀到绝望不敢动手，才是否极泰来动于阴的位置——但转机要等它自己走出来');
      warnings.push('冰点不等于见底，冰点里抄底是最贵的学费。等第一根放量长阳再谈。');
      return pack('ice', T, P, { dZt, dZtPct, dMax, dMulti, dRate }, reasons, warnings, checklist, hist);
    }

    /* ===== 2) 退潮期：亏钱效应确立 ===== */
    const retreatHit = [];
    if (T.limitUp > 0 && T.limitUp < 45) retreatHit.push(`涨停仅 ${T.limitUp} 家，赚钱效应枯竭`);
    if (T.limitDown >= 12) retreatHit.push(`跌停 ${T.limitDown} 家，亏钱效应扩散`);
    if (T.brokenRate != null && T.brokenRate > 35) retreatHit.push(`炸板率 ${T.brokenRate.toFixed(1)}%，打板即被埋`);
    if (retreatHit.length >= 2) {
      reasons.push(...retreatHit);
      reasons.push('秋冬退潮，按仓随势动直接休息 0 成');
      return pack('retreat', T, P, { dZt, dZtPct, dMax, dMulti, dRate }, reasons, warnings, checklist, hist);
    }

    /* ===== 3) 切割期：上一轮的高度断了 =====
       教材：切割条件只有两种——① 上一轮领涨直接 A 杀；② 每天换一个空间板、无人能持续。
       两者的共同前提是「**高度断了**」：空间板还在创新高就不是切割，是新周期在长。
       v2.3.60 修正：旧版只要领涨断板就判切割（哪怕今天有更高的板顶上），
       把「换人继续涨」也算成切割，导致全年一半以上天数被判切割、女王几乎不给出手机
       会。现在要求 maxBoards 真掉档，A 杀另看昨日领涨今日跌幅（leaderPct ≤ −7%）。 */
    const heightBroken = P && T.maxBoards < P.maxBoards;
    const fading = P && T.limitUp < P.limitUp;
    // ① 领涨直接 A 杀：昨领涨今天不在涨停池（或进了跌停池），且当日跌幅够狠。
    //    数据缺失（leaderAlive=null）时不臆断 A 杀，交给后续规则。
    const aKill = T.leaderAlive === false;
    const aKillHard = aKill && T.leaderPct != null && T.leaderPct <= -7;
    // ② 换空间板：高度掉档 + 跟风收缩。
    const spaceSwap = heightBroken && fading;
    if (heightBroken && (aKill || spaceSwap)) {
      if (aKillHard) reasons.push(`上一轮领涨今天已掉队，当日 ${T.leaderPct.toFixed(1)}% → 教材路径①：领涨直接 A 杀`);
      else if (aKill) reasons.push('上一轮领涨今天已断板，且高度掉档 → 教材路径①：领涨直接 A 杀（温和版，跌幅未到 −7%）');
      if (spaceSwap) {
        reasons.push(`最高板 ${P.maxBoards} → ${T.maxBoards}，上一轮的高度断了；涨停 ${P.limitUp} → ${T.limitUp} 家，跟风同步收缩`);
        if (T.maxBoards >= 2) {
          reasons.push('新高度仍在出现 → 属于「换空间板」式切割（教材第二种路径），比 A 杀温和但同样不能接');
        } else {
          reasons.push('高度塌到 2 板以下 → 属于「领涨直接 A 杀」（教材第一种路径）');
        }
      }
      reasons.push('切割是一个过程，需要 2–3 天才能确认完成；这期间等真风雨，不出手');
      warnings.push('切割期最容易被骗：看到新出现的板以为新周期开始了，实际上它只是这一轮的垫脚石。');
      return pack('cut', T, P, { dZt, dZtPct, dMax, dMulti, dRate }, reasons, warnings, checklist, hist);
    }

    /* ===== 4) 余温期：领涨还在，但跟风已经掉队（最吃人） ===== */
    // 教材：领涨示弱但未切割之前都是余温。量化特征：高度不减甚至还在，
    // 但涨停家数、连板家数环比明显下降，炸板率抬升。
    const leaderStillThere = T.maxBoards >= (P ? P.maxBoards : 0) && T.maxBoards >= 4;
    const followDropping = (dZtPct != null && dZtPct <= -15) || (dMulti < 0);
    const qualityWorse = dRate != null ? dRate > 3 : (T.brokenRate != null && T.brokenRate > 28);
    if (leaderStillThere && followDropping && (qualityWorse || T.multiBoards <= 5)) {
      reasons.push(`最高板还在 ${T.maxBoards} 板撑着，但涨停家数 ${dZtPct != null ? (dZtPct > 0 ? '+' : '') + dZtPct.toFixed(0) + '%' : '—'}、连板 ${T.multiBoards} 家`);
      reasons.push('领涨示弱但尚未完成切割 → 余温期：日内繁华、有今天没明天');
      reasons.push('这一段的正确做法是全部舍弃，不是抢反弹');
      warnings.push('余温里最典型的死法：上一轮死了就去买“下一个”，一买一个坑。');
      return pack('yuwin', T, P, { dZt, dZtPct, dMax, dMulti, dRate }, reasons, warnings, checklist, hist);
    }

    /* ===== 5) 确认攻击：三项同时成立且不是第一天 ===== */
    const allThree = sustain.ok && contain.ok && hard.ok;
    const prevConfirm = opt.prevPhase === 'confirm' ||
      (!!P && (P.limitUp >= 80 && P.maxBoards >= 4 && P.multiBoards >= 8 &&
        (P.brokenRate == null || P.brokenRate <= 22)));
    if (allThree && prevConfirm) {
      reasons.push(sustain.text + '：高度未断，领涨仍在');
      reasons.push(contain.text + '：跟风能赚钱，阵型在扩散');
      reasons.push(hard.text + '：封板质量好，强硬度成立');
      reasons.push('三项连续成立 → 确认攻击，可按 7 成仓位（7+3 组合）');
      reasons.push('领涨不换人＝昨日领涨与今日领涨重合（教材：一个不死不找下一个），盯着一个领涨打持续即可');
      return pack('confirm', T, P, { dZt, dZtPct, dMax, dMulti, dRate }, reasons, warnings, checklist, hist);
    }

    /* ===== 6) 运化攻击（孕育期） ===== */
    // 教材：孕育＝「新标的有、阵型没成型」，判据是**高度在长**（新空间板打出来了）
    // 或赚钱效应快速修复（涨停 +30% / 冰点后第一根长阳），二者有其一即可 3 成试错。
    const heightRising = !!(P && T.maxBoards > P.maxBoards) && (dZt == null || dZt >= 0);
    const rebounding = (dZtPct != null && dZtPct >= 30) || (prevIce >= 3 && T.limitUp >= 80) || heightRising;
    const newLeader = T.maxBoards >= 3;
    if (rebounding && newLeader) {
      const missing = [];
      if (!sustain.ok) missing.push('持续度未验证（高度不够或未晋级）');
      if (!contain.ok) missing.push('包容度不足（涨停/连板家数不够）');
      if (!hard.ok) missing.push('强硬度不足（炸板率偏高）');
      if (!prevConfirm) missing.push('只有一天，还没走出连续验证');

      reasons.push(`涨停 ${P ? P.limitUp + '→' : ''}${T.limitUp} 家${dZtPct != null ? `（${dZtPct > 0 ? '+' : ''}${dZtPct.toFixed(0)}%）` : ''}，赚钱效应快速修复`);
      if (prevIce >= 3) reasons.push(`此前连续 ${prevIce} 日冰点，今天是冰点后的第一根阳线（否极泰来）`);
      reasons.push(`最高板 ${T.maxBoards} 板、连板 ${T.multiBoards} 家，新标的有，但阵型未成型`);
      reasons.push(`未满足确认条件：${missing.join('；') || '持续性待验证'}`);
      reasons.push('按教材，运化阶段只给 3 成探路，探成功再加，探失败就撤');
      warnings.push('运化期横向纵向都不确定，九死一生多选一。同身位里只有一只会走出来，试错必须小仓。');
      warnings.push('不要因为“今天涨停 146 家”就直接上 7 成——那是确认期才有的仓位。');
      return pack('yunhua', T, P, { dZt, dZtPct, dMax, dMulti, dRate }, reasons, warnings, checklist, hist);
    }

    /* ===== 7) 兜底：阶段不明，防守 0 成（不冒充余温） ===== */
    reasons.push(`涨停 ${T.limitUp} 家、炸板率 ${T.brokenRate != null ? T.brokenRate.toFixed(1) + '%' : '—'}，方向不明`);
    if (P) reasons.push(`环比：涨停 ${dZt >= 0 ? '+' : ''}${dZt} 家、连板 ${dMulti >= 0 ? '+' : ''}${dMulti} 家、最高板 ${dMax >= 0 ? '+' : ''}${dMax}`);
    reasons.push('退潮/切割/余温/运化/确认的教材信号都未明确命中 → 按「阶段不明」处理，仓位给 0，等信号清晰');
    warnings.push('看不懂的阶段不做，本身就是一种能力。');
    return pack('unknown', T, P, { dZt, dZtPct, dMax, dMulti, dRate }, reasons, warnings, checklist, hist);
  }

  /* ---------------- 空间板 10 板三条件体检（周期女王《用状态交易实战篇》五） ----------------
   * 教材原文：空间板走到 10 板以上需要同时满足三条——
   *   ① 确认攻击状态后，整个攻击周期一直在分歧中前行（没有经历阳极高潮，做多情绪没极致释放）；
   *   ② 有一个护法协同攻击（护法身位比空间板低一个身位＝次空间；护法大多符合前交易日领涨最早涨停时间标准）；
   *   ③ 升维空间（千锤百炼打不死，日日新高可持续）。
   * 口径（只用实际数据，判不了就 null，不臆想）：
   *   ① 本系统没有「阳极高潮 / 分歧转一致过程」的量化字段 → ok=null，写明需人工确认；
   *   ② 涨停池前 8 名（leaders）里找身位 = 最高板 − 1 的票；
   *      前 8 名全是最高板时次空间可能被挤出名单 → ok=null（不猜）；
   *   ③ 高度口径：最高板 vs 近 20 个交易日（不含今日）的最高板，严格大于 = 升维在走；
   *      教材原意是龙头个股「日日新高」，日线级只拿得到连板高度 → 文案写明是「高度口径」。
   */
  function tenBoardCheck(T, hist) {
    if (!T) return null;
    const top = n(T.maxBoards);
    if (top <= 0) return null;
    const conds = [];
    conds.push({
      key: 'noClimax', ok: null,
      text: '① 确认攻击后无阳极高潮：本系统无「阳极高潮」量化字段，需人工确认（教材：整个攻击周期一直在分歧中前行、做多情绪没极致释放）'
    });
    const leaders = Array.isArray(T.leaders) ? T.leaders : null;
    if (!leaders || !leaders.length) {
      conds.push({ key: 'guard', ok: null, text: '② 护法协同（次空间）：涨停池名单缺数据，不判' });
    } else {
      const sec = leaders.filter(x => x && n(x.lbc, -1) === top - 1);
      const allTop = leaders.length >= 8 && leaders.every(x => x && n(x.lbc) >= top);
      if (sec.length) {
        const nm = sec.slice(0, 3).map(x => (x.name || x.code) + ' ' + n(x.lbc) + '板').join('、');
        const isPrev = T.leaderCodePrev && sec.some(x => String(x.code) === String(T.leaderCodePrev));
        conds.push({
          key: 'guard', ok: true,
          text: '② 护法协同：有 —— ' + nm + '（次空间，比空间板 ' + top + ' 板低一个身位）'
            + (isPrev ? '，且正是前交易日领涨（教材：护法大多符合前交易日领涨最早涨停时间标准）' : '')
        });
      } else if (allTop) {
        conds.push({ key: 'guard', ok: null, text: '② 护法协同（次空间）：前 8 名全是 ' + top + ' 板，次空间可能被挤出名单，不判' });
      } else {
        conds.push({ key: 'guard', ok: false, text: '② 护法协同：无 —— 涨停池前 8 名里没有 ' + (top - 1) + ' 板（次空间）的票' });
      }
    }
    const prev20 = (hist || []).filter(h => h && h.date !== T.date).slice(-20);
    const prevMax = prev20.length ? Math.max.apply(null, prev20.map(h => n(h.maxBoards))) : null;
    if (prevMax == null) {
      conds.push({ key: 'upgrade', ok: null, text: '③ 升维空间（高度口径）：历史序列不足，不判' });
    } else if (top > prevMax) {
      conds.push({ key: 'upgrade', ok: true, text: '③ 升维空间（高度口径）：最高 ' + top + ' 板，创近 ' + prev20.length + ' 日新高（前高 ' + prevMax + ' 板）' });
    } else {
      conds.push({ key: 'upgrade', ok: false, text: '③ 升维空间（高度口径）：最高 ' + top + ' 板，未超过近 ' + prev20.length + ' 日前高 ' + prevMax + ' 板' });
    }
    const yes = conds.filter(c => c.ok === true).length;
    const no = conds.filter(c => c.ok === false).length;
    const unk = conds.filter(c => c.ok === null).length;
    return {
      height: top,
      to10: Math.max(0, 10 - top),
      conds: conds,
      met: yes, unmet: no, unknown: unk,
      meetsAll: no > 0 ? false : (unk === 0 ? true : null)
    };
  }

  /* ---------------- 打包输出 ---------------- */
  function pack(code, T, P, d, reasons, warnings, checklist, hist) {
    const m = PHASES[code];
    const NEXT = {
      ice: '破冰条件：涨停家数回到 80 家以上 + 出现 3 板以上新标杆，即为“否极泰来”，转 3 成探路',
      retreat: '退潮结束条件：跌停回落到 8 家以内、炸板率 < 25%，再看是否进入切割',
      cut: '切割确认条件（满足其一）：① 上一轮领涨直接 A 杀；② 每天换一个空间板杀、无人能持续。确认后 2–3 天才算完成',
      yuwin: '余温结束的唯一信号是真风雨：领涨 A 杀，或空间板连续换人。在此之前不参与',
      yunhua: '升级条件：连续 2 日满足「最高板 ≥4 且不减 + 涨停 ≥80 + 连板 ≥8 + 炸板率 ≤22%」→ 确认攻击，仓位提到 7 成',
      confirm: '降档信号：领涨断板无法新高、炸板率升破 28%、连板家数掉一半——任意一条出现立刻降回 3 成'
    };
    const BACK = {
      ice: '更差：冰点后继续缩量阴跌、跌停增加 → 仍是退潮',
      retreat: '更差：跌停继续增加、出现连续 A 杀 → 切割',
      cut: '更差：切割后无量无标 → 继续冰点',
      yuwin: '更差：领涨直接 A 杀 → 切割期',
      yunhua: '更差：试错标的一只只死 → 回到切割/冰点',
      confirm: '更差：领涨见顶、阵型瓦解 → 余温'
    };

    // 仓位随「个人能力」再打折：教材说 3 成探路、7 成确认，但用户画像是短线 2-3 天
    const posNote = code === 'confirm'
      ? '教材仓位 7 成；因为接力打板历史回测为负期望，建议实盘按 5 成执行'
      : code === 'yunhua'
        ? '教材仓位 3 成；建议只做 1 只、不超过 2 成'
        : '';

    return {
      school: 'zqnvwang',
      phase: code, name: m.name, emoji: m.emoji, season: m.season,
      position: m.position, positionPct: m.positionPct, posNote,
      action: m.action, desc: m.desc, color: m.color,
      reasons, warnings, checklist,
      metrics: Object.assign({}, T, {
        prev: P, dLimitUp: d.dZt, dLimitUpPct: d.dZtPct,
        dMaxBoards: d.dMax, dMultiBoards: d.dMulti, dBrokenRate: d.dRate
      }),
      iceStreak: T.iceStreak || 0,
      history: hist.slice(-12),
      tenBoard: tenBoardCheck(T, hist),
      dataGap: lastGap,
      nextUpgrade: NEXT[code], nextDowngrade: BACK[code],
      citation: '《周期女王（完）》万法归一 · 余温与孕化 / 用势交易 / 用状态交易 / 翻倍个股表现形式 / 应对思维 / 完结篇 / 道法术器 / 缘起心法 / 女王复盘日常；周期自然之力 · 仓随势动 / 实战应对 / 九死一生 / 以一多元（转写稿见 data/教材提取/视频转写/）'
    };
  }

  /* ---------------- 领涨健康度（持续度） ---------------- */
  /**
   * 教材：领涨的唯一标准是「日日新高、持续」。断板不算死，无法新高才算。
   * @param {Object} leader {code,name,lbc,firstTime}
   * @param {Object} quote  今日行情 {price,high,preClose,limitUp,changePct}
   * @param {Array}  kline  近 N 日 [{date,high,close,...}]
   */
  function leaderHealth(leader, quote, kline) {
    if (!leader) return null;
    const q = quote || {};
    const k = (kline || []).slice(-12);
    const prevHigh = k.length >= 2 ? Math.max.apply(null, k.slice(0, -1).map(r => n(r.high))) : null;
    const todayHigh = q.high != null ? n(q.high) : (k.length ? n(k[k.length - 1].high) : null);
    const limitUp = q.limitUp != null ? n(q.limitUp) : null;
    const price = q.price != null ? n(q.price) : null;
    const sealed = limitUp && price != null && price >= limitUp - 0.005;

    const newHigh = prevHigh != null && todayHigh != null ? todayHigh > prevHigh : null;
    let state, text;
    if (sealed && newHigh !== false) {
      state = 'strong'; text = '日日新高且封板 → 持续度成立，领涨地位未动摇';
    } else if (newHigh === false) {
      state = 'break'; text = '无法新高 → 持续度破坏，按教材视为“示弱”，进入余温/切割观察';
    } else if (!sealed) {
      state = 'open'; text = '未封板 → 断板≠死，关键看明天能否新高';
    } else {
      state = 'unknown'; text = '数据不足，人工确认是否新高';
    }
    return {
      code: leader.code, name: leader.name, lbc: leader.lbc, firstTime: leader.firstTime,
      state, text, newHigh, sealed,
      prevHigh: prevHigh != null ? +prevHigh.toFixed(2) : null,
      todayHigh: todayHigh != null ? +todayHigh.toFixed(2) : null
    };
  }

  const api = { CYCLE_VERSION, PHASES, judgeCycle, leaderHealth, normDay, tenBoardCheck };
  global.CYCLE = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
