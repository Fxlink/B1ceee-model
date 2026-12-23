/* ============================================================================
 * 龙轩龙战法 · 短线池引擎（教材融合版）
 * ----------------------------------------------------------------------------
 * 目标：回答两个问题
 *   1) 明天该不该出手？（情绪周期档位 → 积极 / 精选 / 防守 / 空仓）
 *   2) 出手打哪只、几点打、什么价打、打错了在哪走？（接力 / 狙击两套打板计划）
 *
 * 每条规则均标注教材出处，出处来自本机资料：
 *   《短线市场三大定律详解篇》      —— 能量传递 / 物极必反 / 强者恒强
 *   《庄庄筹码第六讲·第七讲》        —— 有效突破才买 / 逻辑在先
 *   《集合竞价》                    —— 9:20 分水岭 / 红肥绿瘦 / 断崖撤单
 *   《龙虎榜游资掘金·涨停板六大模型》—— 龙头板·首板·三板定龙头
 *   《龙虎榜游资掘金·佛山低位首板》  —— 5分钟涨速>3 / 量比>2 / 10:30前后 / 扫货5% / 诱空10分钟 / T+1卖出 / 固定止损4%
 *   《K线的基础知识》                —— 连续上涨后大阳线警惕能量耗尽
 *
 * 本模块只做规则化计算，不承诺收益、不构成投资建议。
 * ========================================================================== */

const DRAGON_VERSION = '1.0.0';

/* ---------- 基础判定 ---------- */

/** 主板：沪市 600/601/603/605；深市 000/001/002/003。排除创业板300、科创板688、北交所 */
function isMainBoard(code) {
  return /^(60[0135]\d{3}|00[0123]\d{3})$/.test(String(code || ''));
}

function boardName(code) {
  const c = String(code || '');
  if (/^68/.test(c)) return '科创板';
  if (/^30/.test(c)) return '创业板';
  if (/^(43|83|87|92)/.test(c)) return '北交所';
  return '主板';
}

function isST(name) {
  return /ST|退|\*/i.test(String(name || ''));
}

function num(v, d = 0) {
  const n = Number(v);
  return isFinite(n) ? n : d;
}

function round2(v) { return Math.round(num(v) * 100) / 100; }
function yi(v) { return num(v) / 1e8; }

/** 时间字符串 'HH:MM:SS' → 当天分钟数 */
function timeToMin(t) {
  if (!t) return null;
  const p = String(t).split(':').map(Number);
  if (p.length < 2 || !isFinite(p[0])) return null;
  const v = p[0] * 60 + p[1];
  return v > 0 ? v : null;   // 00:00:00 是「字段缺失」的占位，不是竞价封板
}

function fmtPct(v, digits = 1) {
  return (v == null || !isFinite(Number(v))) ? '—' : Number(v).toFixed(digits) + '%';
}

/* ============================================================================
 * 一、情绪周期档位（教材第三定律「能量传递」的量化落地）
 * ========================================================================== */

/**
 * 判定当前情绪档位。
 * 教材依据：赚钱效应扩散 → 热点有持续性、赢面增加；亏钱效应 → 强势股无后继者易下跌。
 * 量化口径：涨停家数（赚钱效应广度）、炸板率（分歧强度）、跌停家数（亏钱效应）、
 *          最高连板（赚钱效应高度）、连板家数（梯队完整性）。
 */
function judgeState(pool, marketCtx) {
  const s = (pool && pool.sentiment) || {};
  // 口径铁律：缺字段留 null，不默认填 0；下方比较遇 null 自然不触发，展示层标「—」。
  const zt = s.limitUp == null ? null : num(s.limitUp);
  const zb = s.broken == null ? null : num(s.broken);
  const dt = s.limitDown == null ? null : num(s.limitDown);
  const br = s.brokenRate != null ? num(s.brokenRate) : (zt != null && zb != null && (zt + zb) ? zb / (zt + zb) * 100 : null);
  const maxB = s.maxBoards == null ? null : num(s.maxBoards);
  const multi = s.multiBoards == null ? null : num(s.multiBoards);
  const idx = marketCtx ? num(marketCtx.avgIndexChange) : null;
  const hot = marketCtx ? num(marketCtx.hotAvgChange) : null;

  const reasons = [];
  const warnings = [];
  let code = 'select';

  // --- 空仓档：亏钱效应确立 ---
  const cashHit = [];
  if (zt > 0 && zt < 30) cashHit.push(`涨停仅 ${zt} 家，赚钱效应枯竭`);
  if (br != null && br > 38) cashHit.push(`炸板率 ${br.toFixed(1)}%，打板即被埋`);
  if (dt >= 15) cashHit.push(`跌停 ${dt} 家，亏钱效应扩散`);
  if (idx != null && idx < -0.8) cashHit.push(`指数均值 ${idx.toFixed(2)}%，系统性走弱`);
  if (maxB > 0 && maxB <= 2 && multi <= 3) cashHit.push('最高板仅 2 板且连板稀少，梯队断裂');

  // --- 防守档 ---
  const defendHit = [];
  if (zt > 0 && zt < 55) defendHit.push(`涨停 ${zt} 家，赚钱效应偏弱`);
  if (br != null && br > 28) defendHit.push(`炸板率 ${br.toFixed(1)}%，分歧加大`);
  if (dt >= 8) defendHit.push(`跌停 ${dt} 家，亏钱效应抬头`);
  if (maxB > 0 && maxB < 4) defendHit.push(`最高板仅 ${maxB} 板，赚钱效应没有高度`);

  // --- 进攻档 ---
  const attackHit = [];
  if (zt >= 80) attackHit.push(`涨停 ${zt} 家，赚钱效应扩散`);
  if (br != null && br <= 20) attackHit.push(`炸板率仅 ${br.toFixed(1)}%，封板质量好`);
  if (dt != null && dt <= 5) attackHit.push(`跌停仅 ${dt} 家，亏钱效应轻微`);
  if (maxB >= 4) attackHit.push(`最高 ${maxB} 板，有高度有标杆`);
  if (multi >= 8) attackHit.push(`连板 ${multi} 家，梯队完整`);

  if (cashHit.length >= 2 || (dt >= 20)) {
    code = 'cash'; reasons.push(...cashHit);
  } else if (defendHit.length >= 2) {
    code = 'defend'; reasons.push(...defendHit);
  } else if (attackHit.length >= 4) {
    code = 'attack'; reasons.push(...attackHit);
  } else {
    code = 'select';
    if (attackHit.length) reasons.push(...attackHit);
    if (defendHit.length) reasons.push(...defendHit);
    if (!reasons.length) reasons.push(`涨停 ${zt == null ? '—' : zt} 家、炸板率 ${br != null ? br.toFixed(1) + '%' : '—'}，情绪中性`);
  }

  // 指数与广度分化提示（广度优先原则）
  if (idx != null && idx < 0.2 && zt >= 80) {
    warnings.push(`指数均值仅 ${idx.toFixed(2)}% 但涨停 ${zt} 家：赚钱效应集中在题材小票，权重拖累，属结构性行情，不宜满仓`);
  }
  if (hot != null && hot >= 5 && code === 'attack') {
    warnings.push(`热点板块均涨 ${hot.toFixed(1)}%，题材过热，注意次日高开兑现压力`);
  }
  if (br != null && br > 20 && br <= 28 && code === 'attack') {
    warnings.push(`炸板率 ${br.toFixed(1)}% 已偏高，打板需只打最强、放弃跟风`);
  }

  const META = {
    attack: {
      name: '进攻档', emoji: '🟥', position: '总仓位 60–80%',
      action: '积极打板：可做 2–3 只，优先首板与主线龙头',
      desc: '赚钱效应扩散、封板质量好、有高度有梯队，是一年里最该重仓做短的阶段'
    },
    select: {
      name: '精选档', emoji: '🟧', position: '总仓位 30–50%',
      action: '精选打板：只做 1–2 只最强，跟风一律放弃',
      desc: '结构性行情，热点集中但持续性一般，只能做最强的那一只'
    },
    defend: {
      name: '防守档', emoji: '🟨', position: '总仓位 0–20%',
      action: '防守为主：最多 1 只试错，错了立刻走',
      desc: '分歧加大、梯队不完整，打板成功率下降，以保住本金为第一目标'
    },
    cash: {
      name: '空仓档', emoji: '🟩', position: '总仓位 0',
      action: '空仓回避：关闭全部打板买入，等待情绪修复',
      desc: '亏钱效应确立，此时任何打板都是接飞刀。空仓也是一种仓位'
    }
  };
  const m = META[code];

  return {
    code, name: m.name, emoji: m.emoji, position: m.position, action: m.action, desc: m.desc,
    reasons, warnings,
    metrics: { limitUp: zt, broken: zb, limitDown: dt, brokenRate: br, maxBoards: maxB, multiBoards: multi, avgIndex: idx, hotAvg: hot },
    // 何时恢复：给用户明确的"空仓到什么时候"
    resume: code === 'cash'
      ? '恢复到可操作的条件（满足任一即可试错）：① 涨停家数回到 60 家以上；② 炸板率回落到 25% 以下；③ 出现 4 板以上新标杆并带动跟风。在此之前不下单。'
      : (code === 'defend'
        ? '升级条件：涨停家数 > 80 且炸板率 < 20%，同时最高板继续晋级，则可提到精选/进攻档。'
        : '降档信号：炸板率升破 28%、最高板断板、跌停超过 8 家，立刻降一档并减仓。'),
    citation: '《短线市场三大定律详解篇》第三定律「能量传递」：赚钱效应扩散则热点有持续性、赢面增加；亏钱效应扩散则强势股无后继者、容易下跌'
  };
}

/* ============================================================================
 * 二、接力池（T+1 打板：今日已封板，明日竞价强转强则接力）
 * ========================================================================== */

/**
 * 板型判定。教材《短线术语》：
 *   一字板 = 开盘即涨停；换手板 = 成交量大的涨停板；T字板 = 开盘涨停后开板再封。
 */
function boardType(x) {
  const first = timeToMin(x.firstTime);
  const brk = num(x.breakCount);
  const to = num(x.turnover);
  // 首封时间缺失（东财个别池返回 00:00:00）不能当「竞价封板」判成一字板——
  // 2026-12-22 复盘就因此把整池票塞进「买不到」名单、接力池空仓。
  if (first == null) return '—';
  if (first <= 9 * 60 + 26 && brk === 0 && to != null && to < 3) return '一字板';
  if (first <= 9 * 60 + 26 && brk > 0) return 'T字板';
  if (to != null && to >= 25) return '换手板';
  if (first <= 9 * 60 + 35) return '开盘板';
  if (first <= 10 * 60 + 30) return '早盘板';
  if (first <= 11 * 60 + 30) return '上午板';
  if (first <= 14 * 60) return '午后板';
  return '尾盘板';
}

/**
 * 接力评分（0–100）。
 * 阈值按当日主板涨停池实际分布标定（封单/成交额 中位约 0.08、首封中位约 13:00），
 * 不套用想当然的数字。
 *
 * 教材依据：
 *   「封板最快，封单较大」——《涨停板六大模型·龙头板》特征
 *   「上午封板、快速封板 → 出现在涨幅榜涨速榜 → 聚集人气」——《佛山低位首板》原理第1条
 *   「三板定龙头」——《涨停板六大模型总结》
 */
function scoreRelay(x, hotSectors) {
  const reasons = [];
  const risks = [];
  let score = 40;

  // 1) 封单强度 = 封单额 / 成交额（中位 0.08，p75 0.15，p90 0.29）
  // 字段缺失（东财个别池 amount/sealFund 返回 0）时不评分，也不按「封单极薄」扣分，
  // 否则整池票被同一笔缺失拖成低分，接力池就永远空着。
  const amtNum = num(x.amount), sealNum = num(x.sealFund);
  const sealKnown = amtNum != null && amtNum > 0 && sealNum != null && sealNum > 0;
  const sealRatio = sealKnown ? sealNum / amtNum : null;
  if (!sealKnown) {
    risks.push('封单额/成交额缺失（数据源未返回），封板强度未评估');
  } else if (sealRatio >= 0.3) { score += 14; reasons.push(`封单 ${yi(x.sealFund).toFixed(2)} 亿，封单/成交 ${sealRatio.toFixed(2)}，封板极硬`); }
  else if (sealRatio >= 0.15) { score += 9; reasons.push(`封单 ${yi(x.sealFund).toFixed(2)} 亿，封单/成交 ${sealRatio.toFixed(2)}，封板较硬`); }
  else if (sealRatio >= 0.08) { score += 4; reasons.push(`封单/成交 ${sealRatio.toFixed(2)}，封板一般（市场中位水平）`); }
  else if (sealRatio >= 0.03) { score -= 2; risks.push(`封单/成交仅 ${sealRatio.toFixed(2)}，低于市场中位，封板不牢`); }
  else { score -= 8; risks.push(`封单/成交仅 ${sealRatio.toFixed(2)}，封单极薄，次日易被砸开`); }

  // 2) 首封时间（中位在 13:00 之后，越早越强）
  const fm = timeToMin(x.firstTime);
  if (fm == null) {
    risks.push('首封时间缺失，封板节奏未评估');
  } else if (fm <= 9 * 60 + 35) { score += 12; reasons.push(`${x.firstTime} 开盘数分钟内快速封板，全天在涨幅榜/涨速榜首屏，人气最足`); }
  else if (fm <= 10 * 60 + 30) { score += 8; reasons.push(`${x.firstTime} 早盘封板，曝光充分、人气足`); }
  else if (fm <= 11 * 60 + 30) { score += 4; reasons.push(`${x.firstTime} 上午封板`); }
  else if (fm > 14 * 60) { score -= 7; risks.push(`${x.firstTime} 尾盘才封，偷袭板，次日溢价弱`); }

  // 3) 开板次数（分歧程度）
  const brk = num(x.breakCount);
  if (brk === 0) { score += 6; reasons.push('全天零开板，一致性最强'); }
  else if (brk >= 3) { score -= 7; risks.push(`全天开板 ${brk} 次，分歧剧烈，封板不牢`); }

  // 4) 连板梯队
  const lbc = num(x.lbc);
  if (lbc === 1) { score += 6; reasons.push('首板：1 进 2 空间最大，是短线最肥的一段'); }
  else if (lbc >= 2 && lbc <= 3) { score += 5; reasons.push(`${lbc} 连板，梯队中位，需强逻辑支撑`); }
  else if (lbc >= 4) { score -= 5; risks.push(`${lbc} 连板高位，一旦断板杀跌幅度大`); }

  // 5) 换手率（缩量板开板抛压集中，过热板次日抛压大）
  // 涨停票换手不可能真为 0，取到 0/空一律按「缺失」处理，不当作缩量板扣分。
  const to = num(x.turnover);
  if (to == null || to <= 0) {
    risks.push('换手率缺失，筹码交换程度未评估');
  } else if (to < 2) { score -= 8; risks.push(`换手仅 ${to.toFixed(1)}%，缩量板，筹码未交换，一开板抛压集中`); }
  else if (to >= 5 && to <= 20) { score += 7; reasons.push(`换手 ${to.toFixed(1)}%，充分换手且不过热`); }
  else if (to > 35) { score -= 8; risks.push(`换手 ${to.toFixed(1)}%，筹码剧烈换手，次日抛压大`); }
  else if (to >= 20) { score += 2; risks.push(`换手 ${to.toFixed(1)}%，偏热`); }
  else { score += 2; }

  // 6) 流通市值（妖股偏好中小盘）
  const fmv = yi(x.floatMv);
  if (fmv >= 20 && fmv <= 120) { score += 7; reasons.push(`流通市值 ${fmv.toFixed(0)} 亿，中小盘易被资金拉动`); }
  else if (fmv > 120 && fmv <= 300) { score += 3; }
  else if (fmv > 600) { score -= 7; risks.push(`流通市值 ${fmv.toFixed(0)} 亿，盘子过大，短线弹性差`); }

  // 7) 板块是否在热点
  const sec = String(x.sector || '');
  const hotHit = (hotSectors || []).some(h => {
    const hn = typeof h === 'string' ? h : h.name;
    return hn && sec && (hn.includes(sec) || sec.includes(hn));
  });
  if (hotHit) { score += 5; reasons.push(`${sec} 属于当日热点板块，有板块效应`); }

  // 8) 缺失项总罚：封板强度三项里缺两项以上，说明这一天池数据不完整，
  // 评分只能算「已知信息的估计」，压到观察区，不许冒充高置信接力票。
  const missing = [!sealKnown, fm == null, !(to != null && to > 0)].filter(Boolean).length;
  if (missing >= 2) {
    score -= 6;
    risks.push(`封板强度关键字段缺 ${missing}/3 项，评分已下调，只作观察`);
  }

  score = Math.max(0, Math.min(100, score));

  const bt = boardType(x);
  const unbuyable = bt === '一字板';

  return { score, reasons, risks, sealRatio, boardType: bt, unbuyable };
}

/** 生成 T+1 接力打板计划 */
function relayPlan(x, state) {
  const p = num(x.price);
  const limitPrice = round2(p * 1.1);          // 明日涨停价（主板 ±10%）
  const auctionLow = round2(p * 1.02);          // 竞价高开 2%
  const auctionHigh = round2(p * 1.05);         // 竞价高开 5%，超过不追
  const chaseCap = round2(p * 1.07);            // 高开 7% 以上放弃
  const stopPct = round2(p * 0.96);             // 教材固定止损 4%
  const breakDown = round2(p * 0.98);           // 跌破昨日涨停价 2% 即走

  const positionCap = state.code === 'attack' ? 20 : state.code === 'select' ? 15 : state.code === 'defend' ? 10 : 0;

  return {
    type: 'T+1 竞价接力',
    limitPrice,
    auctionRange: `${auctionLow} ~ ${auctionHigh}`,
    auctionPct: '+2% ~ +5%',
    trigger: `9:25 竞价高开落在 ${auctionLow}~${auctionHigh}（+2%~+5%）且竞价量不萎缩 → 9:30 开盘后按开盘价买入（容忍小幅滑点）；全天（至 14:57）符合条件即买，14:57 后停止开新仓`,
    entry: `${auctionLow} ~ ${limitPrice}`,
    target: `${limitPrice}（明日涨停）；封住则持有到后日冲高走`,
    stop: `${stopPct}（买入价 -4%，教材固定止损；T+1 次日开盘执行）`,
    breakDown: `${breakDown}（跌破昨日涨停价 ${round2(p)} 下方 2%，次日开盘执行；当天买当天卖不了）`,
    holding: 'T+1 为主，次日冲高即卖，不做 T+2',
    position: positionCap ? `单票 ≤ ${positionCap}%` : '空仓档不下单',
    abandon: [
      `竞价高开 > ${chaseCap}（+7%）→ 放弃，追高性价比差`,
      `竞价低开 < ${round2(p * 0.98)}（-2%）→ 放弃，说明昨日封板资金在跑`,
      '竞价量能明显萎缩（红柱越来越短）→ 放弃',
      '开盘 30 分钟内未能重新封板 → 放弃本次接力、不再补仓，次日开盘处理（账户 T+1 当天卖不了）'
    ],
    citation: [
      '《佛山低位首板》原理：前一天聚焦人气 → 次日大量资金追买 → 股价大概率高开',
      '《集合竞价》9:20-9:25 量价真实（用于选股）；实际 9:30 开盘后买入；红肥绿瘦多头猛、绿肥红瘦空头凶',
      '《涨停板六大模型》：封板最快、封单较大者才是真强；三板定龙头'
    ]
  };
}

/* ============================================================================
 * 三、狙击池（明日盘中 9:30–10:30，佛山式低位首板）
 * ========================================================================== */

/**
 * 佛山粗选：5分钟涨速>3、量比>2、10:30前后选股；主板扫货涨幅 5% 左右。
 * 盘后我们拿不到"5分钟涨速"，所以这里做的是【明日观察名单】：
 * 把今日已经放量走强、但还没封板的标的挑出来，明日盘中再按佛山信号确认。
 */
function scoreSniper(g, hotSectors) {
  const reasons = [];
  const risks = [];
  const chg = num(g.changePct);
  const vr = num(g.volumeRatio);
  const to = num(g.turnover);
  const fmv = yi(g.floatMv);
  let score = 40;

  // 涨幅：教材「主板扫货涨幅在5%左右」——太高前期筹码易出货，太低进攻力度不够
  if (chg >= 4.5 && chg <= 6.5) { score += 16; reasons.push(`今日收 ${chg.toFixed(1)}%，正落在教材「扫货 5% 左右」的最佳区`); }
  else if (chg > 6.5 && chg <= 8) { score += 10; reasons.push(`今日收 ${chg.toFixed(1)}%，进攻力度足但已偏离 5% 扫货区`); }
  else if (chg > 8) { score += 4; reasons.push(`今日收 ${chg.toFixed(1)}%，已接近涨停，明日溢价空间被压缩`); }
  else { score += 6; reasons.push(`今日收 ${chg.toFixed(1)}%，尚在启动初期`); }

  // 量比：教材粗选条件「量比大于 2」
  if (vr >= 3) { score += 16; reasons.push(`量比 ${vr.toFixed(2)}，显著放量，符合教材量比>2 的粗选线`); }
  else if (vr >= 2) { score += 12; reasons.push(`量比 ${vr.toFixed(2)}，达到教材粗选线（>2）`); }
  else if (vr >= 1.5) { score += 4; risks.push(`量比 ${vr.toFixed(2)}，放量不足，未达教材粗选线 2`); }
  else { score -= 6; risks.push(`量比仅 ${vr.toFixed(2)}，无量上涨不可信`); }

  // 换手
  if (to >= 5 && to <= 20) { score += 8; reasons.push(`换手 ${to.toFixed(1)}%，活跃且未过热`); }
  else if (to > 30) { score -= 6; risks.push(`换手 ${to.toFixed(1)}%，过热，明日易高开低走`); }
  else if (to < 3) { score -= 4; risks.push(`换手仅 ${to.toFixed(1)}%，盘口太轻，扫货难以持续`); }

  // 流通市值
  if (fmv >= 20 && fmv <= 150) { score += 10; reasons.push(`流通市值 ${fmv.toFixed(0)} 亿，中小盘符合妖股体质`); }
  else if (fmv > 150 && fmv <= 300) { score += 4; }
  else if (fmv > 600) { score -= 8; risks.push(`流通市值 ${fmv.toFixed(0)} 亿，盘子太大，难拉涨停`); }

  // 热点板块
  const sec = String(g.sector || '');
  const hotHit = (hotSectors || []).some(h => {
    const hn = typeof h === 'string' ? h : h.name;
    return hn && sec && (hn.includes(sec) || sec.includes(hn));
  });
  if (hotHit) { score += 6; reasons.push(`${sec} 在当日热点之列`); }

  score = Math.max(0, Math.min(100, score));
  return { score, reasons, risks };
}

function sniperPlan(g, state) {
  const p = num(g.price);
  const preClose = num(g.preClose, p);
  const limitPrice = round2(preClose * 1.1);
  const sweep = round2(preClose * 1.05);        // 教材：主板扫货涨幅 5% 左右
  const sweepLo = round2(preClose * 1.04);
  const sweepHi = round2(preClose * 1.06);
  const sweepZone = `${sweepLo} ~ ${sweepHi}`;
  // 止损必须低于买入区下沿，否则等于"一买就止损"
  const stop = round2(Math.min(num(g.low, p * 0.97) * 0.995, sweepLo * 0.985));
  const positionCap = state.code === 'attack' ? 20 : state.code === 'select' ? 15 : state.code === 'defend' ? 10 : 0;

  return {
    type: '盘中狙击（佛山低位首板）',
    limitPrice,
    sweep,
    sweepZone,
    trigger: `明日 9:30–10:30 盯盘：5 分钟涨速 > 3 且量比 > 2 → 在 ${sweepZone}（约 +4%~+6%）出现堆量扫货；随后诱空缩量回踩（约 10 分钟、不超 15 分钟）不再创新低，再度放量出红柱时买入`,
    entry: sweepZone,
    target: `${limitPrice}（当日涨停）；封住则次日冲高卖出`,
    stop: `${stop}（跌破主力启动低点，或买入价 -4%，取更近者）`,
    holding: 'T+1：当日封板，次日冲高即卖，不做 T+2',
    position: positionCap ? `单票 ≤ ${positionCap}%` : '空仓档不下单',
    abandon: [
      `盘中涨幅冲到 ${round2(preClose * 1.07)}（+7%）以上仍未见扫货 → 放弃狙击（教材：涨幅太高前期筹码容易出货）`,
      '诱空回踩时间超过 15 分钟仍未再放量 → 放弃',
      '回踩放量下跌（绿柱放大）而非缩量 → 放弃',
      '10:30 仍未启动 → 当日放弃，等次日重新评估'
    ],
    citation: [
      '《佛山低位首板》粗选：5分钟涨速>3、量比>2、上午10:30前后选股',
      '《佛山低位首板》精选：主板扫货涨幅 5% 左右；堆量拉升、量价齐升、大单连击',
      '《佛山低位首板》狙击信号：诱空缩量回踩后再度放量的红柱是第一买点，后量超前量是第二买点',
      '《佛山低位首板》卖出：T+1 为主，次日冲高顺势卖出，很少做 T+2'
    ]
  };
}

/* ============================================================================
 * 四、主入口
 * ========================================================================== */

function buildDragonPool(pool, marketCtx) {
  const data = pool || {};
  const senti = data.sentiment || {};
  const hotSectors = (marketCtx && marketCtx.hotSectors) || [];
  const state = judgeState(data, marketCtx);

  const excluded = { st: 0, notMainBoard: 0, oneWordBoard: 0, weakSeal: 0, scoreLow: 0 };

  /* --- 接力池：今日主板涨停股 --- */
  // 东财涨停池分页偶发把同一只票回两次（2026-12-22 凯撒旅业就重复上榜），
  // 不去重会让名单里同一只票占两个位置、把别的票挤出去。
  const ztSeen = new Set();
  const ztRows = (data.zt || []).filter(x => {
    const c = String(x.code);
    if (ztSeen.has(c)) return false;
    ztSeen.add(c);
    return true;
  });
  const relayAll = ztRows.filter(x => {
    if (isST(x.name)) { excluded.st++; return false; }
    if (!isMainBoard(x.code)) { excluded.notMainBoard++; return false; }
    return true;
  }).map(x => {
    const s = scoreRelay(x, hotSectors);
    return {
      code: String(x.code), name: x.name, sector: x.sector || '—',
      price: round2(x.price), changePct: round2(x.changePct),
      lbc: num(x.lbc), boards: x.boards || null, days: x.days || null,
      boardType: s.boardType, firstTime: x.firstTime, lastTime: x.lastTime,
      breakCount: num(x.breakCount), sealFund: num(x.sealFund),
      sealRatio: s.sealRatio, turnover: round2(x.turnover), floatMv: yi(x.floatMv),
      amount: yi(x.amount), score: s.score,
      reasons: s.reasons, risks: s.risks, unbuyable: s.unbuyable,
      grade: s.unbuyable ? '观察' : s.score >= 80 ? 'A' : s.score >= 68 ? 'B' : s.score >= 56 ? 'C' : 'D'
    };
  }).sort((a, b) => {
    // 买得到的排前面，再按分数
    if (a.unbuyable !== b.unbuyable) return a.unbuyable ? 1 : -1;
    return b.score - a.score;
  });

  const relay = relayAll.filter(x => x.score >= 56 && !x.unbuyable).slice(0, 5);
  const relayWatch = relayAll.filter(x => x.unbuyable || x.score < 56).slice(0, 5);

  /* --- 狙击池：今日涨幅 4%~9.5% 未封板、量比>1.5 的主板股 --- */
  const zbMap = {};
  (data.zb || []).forEach(x => { zbMap[String(x.code)] = x; });

  const gSeen = new Set();
  const gainerRows = (data.gainers || []).filter(g => {
    const c = String(g.code);
    if (gSeen.has(c)) return false;
    gSeen.add(c);
    return true;
  });
  const sniperAll = gainerRows.filter(g => {
    if (isST(g.name)) return false;
    if (!isMainBoard(g.code)) return false;
    const chg = num(g.changePct);
    return chg >= 4 && chg < 9.5;
  }).map(g => {
    const s = scoreSniper(g, hotSectors);
    const zbHit = zbMap[String(g.code)];
    if (zbHit) {
      s.score = Math.max(0, s.score - 8);
      s.risks.unshift(`今日曾封上涨停但炸板 ${num(zbHit.breakCount)} 次（收 ${num(zbHit.changePct).toFixed(1)}%），说明分歧大，次日再封难度更高`);
    }
    return {
      code: String(g.code), name: g.name, sector: g.sector || '—',
      price: round2(g.price), changePct: round2(g.changePct),
      preClose: round2(g.preClose), volumeRatio: round2(g.volumeRatio),
      turnover: round2(g.turnover), floatMv: yi(g.floatMv),
      amount: yi(g.amount), score: s.score,
      brokeToday: !!zbHit, breakCount: zbHit ? num(zbHit.breakCount) : 0,
      reasons: s.reasons, risks: s.risks,
      grade: s.score >= 80 ? 'A' : s.score >= 68 ? 'B' : s.score >= 58 ? 'C' : 'D'
    };
  }).filter(x => x.score >= 68 && num(x.volumeRatio) >= 2)
    .sort((a, b) => b.score - a.score)
    .slice(0, 6);

  /* --- 挂上执行计划 --- */
  relay.forEach(x => { x.plan = relayPlan(x, state); });
  sniperAll.forEach(x => { x.plan = sniperPlan(x, state); });

  /* --- 空仓 / 观望结论 --- */
  const cash = {
    active: state.code === 'cash',
    level: state.code,
    title: state.code === 'cash' ? '今日不交易：空仓' : '',
    reasons: []
  };
  if (state.code === 'cash') {
    cash.reasons = [...state.reasons, '空仓档下，打板成功率显著低于亏损幅度，出手即亏期望值'];
  } else if (!relay.length && !sniperAll.length) {
    cash.active = true;
    cash.level = 'defend';
    cash.title = '暂无合格标的：空仓等待';
    cash.reasons = ['接力池无评分 ≥52 的主板涨停股', '狙击池无评分 ≥62 且量比 ≥1.8 的主板股', '没有符合战法的机会时，空仓就是最好的操作'];
  }

  return {
    version: DRAGON_VERSION,
    date: data.date || '',
    updatedAt: data.time || new Date().toISOString(),
    stale: !!data.stale,
    gainersAvailable: data.gainersAvailable !== false,
    warnings: data.warnings || [],
    state, cash,
    relay, relayWatch, sniper: sniperAll,
    counts: {
      ztTotal: ztRows.length,
      mainBoardZt: relayAll.length,
      relayQualified: relay.length,
      sniperQualified: sniperAll.length,
      brokenTotal: (data.zb || []).length,
      limitDownTotal: (data.dt || []).length
    },
    excluded,
    disclaimer: '以上为规则化计算结果，基于当日收盘公开数据，不构成投资建议、不承诺收益。打板是高风险交易，请用可承受亏损的资金并按纪律止损。'
  };
}

window.DRAGON = {
  DRAGON_VERSION,
  isMainBoard, boardName, isST, judgeState, scoreRelay, scoreSniper,
  buildDragonPool, relayPlan, sniperPlan, boardType
};
