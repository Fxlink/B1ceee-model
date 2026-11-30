/**
 * 战法辅助引擎 v1
 * ------------------------------------------------------------------
 * 职责：
 *   1. 仅筛选主板小冰（沪市60x / 深市000x、002x；排除创业板300x、科创板688x、北交所）
 *   2. 用 data/tactics-library.json 中"可量化"战法对个股打分
 *   3. 输出完整交易计划：买入区间 / 触发条件 / 买入逻辑 / 目标区间 /
 *      卖出与止盈止损 / 持仓周期 / 风险等级
 *   4. 不满足条件时明确给出"空仓/观望"，并标注数据时间与判断依据
 *   5. 不承诺收益，所有输出均为规则化计算结果
 */

const TACTICS_VERSION = '1.0.0';

/** 主板判定：60xxxx（沪主板）、000xxx/001xxx/002xxx/003xxx（深主板，中小板已并入） */
function isMainBoard(code) {
  const c = String(code);
  return /^(60[0135]\d{3}|00[0123]\d{3})$/.test(c);
}
function boardName(code) {
  const c = String(code);
  if (/^60/.test(c)) return '沪市主板';
  if (/^00/.test(c)) return '深市主板';
  return '非主板';
}

function num(v, fb = null) {
  return (v == null || v === '' || isNaN(v) || !isFinite(v)) ? fb : Number(v);
}
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function round(v, n = 2) { return v == null ? null : +Number(v).toFixed(n); }

/** 截面相对强度：个股近期收益 - 全池均值 */
function relativeStrength(kline, n) {
  if (!kline || kline.length < n + 1) return null;
  const cur = kline[kline.length - 1].close;
  const prev = kline[kline.length - 1 - n].close;
  return prev ? (cur / prev - 1) * 100 : null;
}

/** 成交量加权均价近似"筹码密集区"中心（K线可得的近似） */
function chipCluster(kline, lookback = 40) {
  const bars = (kline || []).slice(-lookback);
  if (!bars.length) return null;
  let sumPV = 0, sumV = 0;
  bars.forEach(b => {
    const mid = (num(b.high, 0) + num(b.low, 0) + num(b.close, 0)) / 3;
    const v = num(b.volume, 0);
    sumPV += mid * v; sumV += v;
  });
  if (!sumV) return null;
  const center = sumPV / sumV;
  // 估算集中度：价格落在 center±8% 内的成交量占比
  let inBand = 0;
  bars.forEach(b => {
    const mid = (num(b.high, 0) + num(b.low, 0) + num(b.close, 0)) / 3;
    if (Math.abs(mid - center) / center <= 0.08) inBand += num(b.volume, 0);
  });
  return {
    center: round(center),
    concentration: round(inBand / sumV * 100, 1),
    lookback
  };
}

/** 判断放量突破密集区 */
function breakoutCheck(kline, cluster) {
  if (!kline || kline.length < 2 || !cluster) return null;
  const last = kline[kline.length - 1];
  const prevVolAvg = kline.slice(-21, -1).reduce((a, b) => a + num(b.volume, 0), 0) / 20;
  const volRatio = prevVolAvg ? num(last.volume, 0) / prevVolAvg : 1;
  const brokeUpper = last.close > cluster.center * 1.02;
  const nearResistance = Math.abs(last.close - cluster.center) / cluster.center < 0.12;
  return {
    volRatio: round(volRatio),
    brokeUpper,
    nearResistance,
    valid: brokeUpper && volRatio >= 1.2
  };
}

/** 超跌识别：20日跌幅 + 前期活跃 */
function oversoldCheck(kline) {
  if (!kline || kline.length < 60) return null;
  const ret20 = relativeStrength(kline, 20);
  const ret60 = relativeStrength(kline, 60);
  const recent5 = kline.slice(-5).reduce((a, b) => a + num(b.volume, 0), 0) / 5;
  const prior20 = kline.slice(-25, -5).reduce((a, b) => a + num(b.volume, 0), 0) / 20;
  const volRevive = prior20 ? recent5 / prior20 : 1;
  return {
    ret20: round(ret20),
    ret60: round(ret60),
    volRevive: round(volRevive),
    // 前期活跃：60日曾有明显涨幅；近期回调；量能回暖
    valid: ret60 != null && ret60 > 8 && ret20 != null && ret20 < -6 && volRevive > 1.05
  };
}

/** 物极必反：一致缩量上涨风险 */
function exhaustionCheck(kline, quote) {
  if (!kline || kline.length < 6 || !quote) return null;
  const last = kline[kline.length - 1];
  const prevVolAvg = kline.slice(-6, -1).reduce((a, b) => a + num(b.volume, 0), 0) / 5;
  const volRatio = prevVolAvg ? num(last.volume, 0) / prevVolAvg : 1;
  const chg = num(quote.changePct, 0);
  // 大涨但缩量 = 一致缩量，警惕物极必反
  return {
    volRatio: round(volRatio),
    changePct: round(chg),
    risk: chg > 7 && volRatio < 0.8
  };
}

/**
 * 对单只主板小冰生成战法评估 + 交易计划
 */
function evaluateStock(stock, marketCtx, snapshotMeta, tacticsLib) {
  const kline = stock.kline || [];
  const quote = stock.quote || {};
  const price = num(quote.price, kline.length ? kline[kline.length - 1].close : null);
  const ind = window.TDX ? window.TDX.computeIndicators(kline) : null;
  const s = ind ? ind.summary : {};

  const cluster = chipCluster(kline, 40);
  const breakout = breakoutCheck(kline, cluster);
  const oversold = oversoldCheck(kline);
  const exhaustion = exhaustionCheck(kline, quote);

  // 相对强度：与全池20日均值比较（marketCtx.avgRet20 由调用方注入）
  const rs20 = relativeStrength(kline, 20);
  const relStrong = rs20 != null && marketCtx.avgRet20 != null && (rs20 - marketCtx.avgRet20) > 3;

  // 板块热度
  const hot = (marketCtx.hotSectors || []).find(x =>
    stock.sector && (x.name.includes(stock.sector) || stock.sector.includes(x.name)));
  const inHotSector = !!hot;

  // ---- 战法命中 ----
  const hits = [];
  const add = (id, name, ok, detail) => hits.push({ id, name, hit: !!ok, detail });

  const t = {};
  (tacticsLib.tactics || []).forEach(x => { t[x.id] = x; });

  // MOS 两条独立路径：
  //   A 抄底路径：趋势线超卖区(≤40) + V12变化率>13% → T2.0副图2触发买入（此时均线可为空头）
  //   B 顺势路径：均线多头 + MACD金叉 且趋势线未超买
  const mosOversoldPath = s.trendValue <= 40 && s.trendChange > 13;
  const mosTrendPath = s.shortAboveLong && s.macdGolden && s.trendValue < 90;
  add('mos-three-layer', 'MOS三层框架',
    mosOversoldPath || mosTrendPath,
    `趋势线${round(s.trendValue, 1)}、V12=${round(s.trendChange, 1)}%、均线${s.shortAboveLong ? '多头' : '空头'}、MACD${s.macdGolden ? '金叉' : '非金叉'}（${mosOversoldPath ? '超卖触发路径' : mosTrendPath ? '顺势路径' : '未触发'}）`);

  add('chip-breakout', '筹码峰突破(近似)',
    breakout && breakout.valid,
    breakout ? `放量${breakout.volRatio}倍${breakout.brokeUpper ? '突破' : '未突破'}密集区${cluster.center}元` : '数据不足');

  add('oversold-rebound', '超跌反弹',
    oversold && oversold.valid,
    oversold ? `20日${oversold.ret20}%、60日${oversold.ret60}%、量能回暖${oversold.volRevive}倍` : '数据不足');

  add('strong-momentum', '强者恒强',
    relStrong && inHotSector && s.shortAboveLong,
    `20日相对强度${rs20 != null ? round(rs20, 1) + '%' : 'N/A'}、${inHotSector ? '热点板块' : '非热点'}`);

  // 物极必反 = 风险信号
  const exhaustionRisk = exhaustion && exhaustion.risk;
  if (exhaustionRisk) {
    hits.push({ id: 'law-extreme', name: '物极必反(风险)', hit: true, detail: `大涨${exhaustion.changePct}%但缩量${exhaustion.volRatio}倍，警惕一致见顶`, isRisk: true });
  }

  // 用回测验证结论给战法分级：有效 / 部分有效 / 失效 / 未验证
  const verdictById = {};
  (tacticsLib.tactics || []).forEach(x => {
    verdictById[x.id] = x.validation ? x.validation.verdict : '未验证';
  });
  const gradeOf = h => {
    const v = verdictById[h.id] || '未验证';
    if (v.startsWith('有效')) return 3;
    if (v.startsWith('部分有效')) return 2;
    if (v.startsWith('失效') || v.includes('失效') || v.includes('样本不足')) return 0;
    return 1;
  };
  positive_sort(hits);
  function positive_sort(arr) {
    arr.sort((a, b) => {
      if (!!a.isRisk !== !!b.isRisk) return a.isRisk ? 1 : -1;
      return gradeOf(b) - gradeOf(a);
    });
  }
  // 只把"有效/部分有效/未验证"的战法算作正向依据；失效战法单独标注
  const positive = hits.filter(h => h.hit && !h.isRisk && gradeOf(h) >= 1);
  const ineffectiveHits = hits.filter(h => h.hit && !h.isRisk && gradeOf(h) === 0);
  const hitCount = positive.length;

  // ---- 交易计划 ----
  const atrPct = num(s.atrPct, 2.5);
  const buyLow = round(price * (1 - Math.min(atrPct, 5) / 100 * 0.8));
  const buyHigh = round(price * (1 + 0.8 / 100));
  // 止损必须低于买入区间下沿；密集区在上方时不能用它做止损参考
  const clusterFloor = (cluster && cluster.center < price) ? cluster.center * 0.97 : null;
  const stopCandidates = [price * (1 - 2.5 / 100), clusterFloor].filter(x => x != null && x < price);
  const stopLoss = round(Math.min(...stopCandidates));
  const target1 = round(price * (1 + Math.max(4, atrPct * 1.6) / 100));
  const target2 = round(price * (1 + Math.max(8, atrPct * 3.0) / 100));

  // 风险等级：基于ATR、换手、涨幅、趋势
  let risk = 1;
  if (atrPct > 3) risk++;
  if (num(quote.turnoverRate, 0) > 10) risk++;
  if (num(quote.changePct, 0) > 7) risk++;
  if (s.trendValue >= 90) risk++;
  risk = clamp(risk, 0, 4);
  const RISK_LABELS = ['低', '中低', '中', '中高', '高'];

  // ---- 是否给出交易信号 ----
  // 必须至少命中一个可量化战法，且无物极必反风险，且非追高涨停
  const isLimitUp = num(quote.changePct, 0) >= 9.5;
  const tradable = hitCount >= 1 && !exhaustionRisk && !isLimitUp && price > 0;

  let plan;
  if (tradable) {
    const primary = positive[0];
    plan = {
      action: '关注/等待触发',
      buyZone: `${buyLow} ~ ${buyHigh} 元`,
      trigger: buildTrigger(primary.id, cluster, s, price),
      logic: buildLogic(positive, stock, marketCtx),
      targetZone: `${target1} ~ ${target2} 元`,
      takeProfit: `第一目标 ${target1} 元减仓1/3；第二目标 ${target2} 元再减1/3，剩余看趋势线是否进入超买`,
      stopLoss: `跌破 ${stopLoss} 元（约-2.5%或密集区下沿）无条件止损`,
      holdPeriod: primary.id === 'oversold-rebound' ? '3-8 个交易日（短线）'
        : primary.id === 'chip-breakout' ? '3-10 个交易日（短线）'
          : '1-4 周（波段）',
      riskLevel: risk,
      riskLabel: RISK_LABELS[risk],
      position: risk >= 3 ? '轻仓试错（≤10%）' : risk === 2 ? '标准仓位（≤20%）' : '可适度参与（≤30%）',
      validationWarning: ineffectiveHits.length
        ? `注意：同时命中 ${ineffectiveHits.map(h => h.name).join('、')}，该战法在近期回测中单独使用失效，不作为买入依据`
        : null
    };
  } else {
    const reasons = [];
    if (hitCount === 0) {
      reasons.push(ineffectiveHits.length
        ? `仅命中回测失效战法（${ineffectiveHits.map(h => h.name).join('、')}），不足以支撑交易`
        : '未命中任何可量化战法（趋势/突破/超跌/强势条件均不满足）');
    }
    if (exhaustionRisk) reasons.push('触发"物极必反"风险：大涨但缩量，一致见顶概率上升');
    if (isLimitUp) reasons.push('已涨停/接近涨停，避免追高（战法要求不提前买、不追一字）');
    if (!price) reasons.push('无有效价格数据');
    plan = {
      action: '空仓/观望',
      buyZone: '—（不建议买入）',
      trigger: '需等待条件满足后再评估',
      logic: '不满足交易条件，明确观望',
      targetZone: '—',
      takeProfit: '—',
      stopLoss: '—',
      holdPeriod: '—',
      riskLevel: risk,
      riskLabel: RISK_LABELS[risk],
      position: '空仓',
      reasons
    };
  }

  return {
    code: stock.code,
    name: stock.name,
    sector: stock.sector,
    board: boardName(stock.code),
    price: round(price),
    changePct: round(num(quote.changePct, 0)),
    score: window.ENGINE && window.ENGINE.num ? null : null, // 由调用方用引擎评分注入
    hits,
    hitCount,
    ineffectiveHits,
    primary: positive[0] || null,
    isRisk: { exhaustion: !!exhaustionRisk, limitUp: isLimitUp },
    indicators: {
      trendValue: round(s.trendValue, 1),
      trendChange: round(s.trendChange, 1),
      shortAboveLong: !!s.shortAboveLong,
      macdGolden: !!s.macdGolden,
      macdDeath: !!s.macdDeath,
      rsi: round(s.rsi, 0),
      atrPct: round(atrPct, 1),
      ret20: round(relativeStrength(kline, 20), 1),
      ret60: round(relativeStrength(kline, 60), 1),
      cluster,
      breakout,
      oversold,
      exhaustion
    },
    plan
  };
}

function buildTrigger(id, cluster, s, price) {
  if (id === 'chip-breakout' && cluster) {
    return `股价放量站稳 ${round(cluster.center * 1.02)} 元（密集峰上沿+2%）且量比≥1.2 时买入，不提前埋伏`;
  }
  if (id === 'oversold-rebound') {
    return `回调至 20 日均线下方后，出现放量止跌阳线（量能较前5日放大）时介入`;
  }
  if (id === 'strong-momentum') {
    return `回踩 5/10 日均线不破、板块维持热点时低吸；一致缩量涨停不追`;
  }
  return `趋势线 ${round(s.trendValue, 1)} 自低位回升且 V12 变化率 >13% 时触发（T2.0副图2买入条件）`;
}

function buildLogic(positive, stock, marketCtx) {
  const names = positive.map(h => h.name).join(' + ');
  const regime = marketCtx.regime || '震荡整理';
  return `当前市场「${regime}」，${stock.sector}板块${(marketCtx.hotSectors || []).some(x => x.name.includes(stock.sector)) ? '属热点' : '非热点'}。命中战法：${names}。依据：${positive.map(h => h.detail).join('；')}。`;
}

/**
 * 主入口：筛选主板候选股
 */
function screenMainBoard(snapshot, tacticsLib) {
  const stocks = (snapshot.stocks || []).filter(s => isMainBoard(s.code));
  const market = snapshot.market || {};
  const klineRets = stocks.map(s => relativeStrength(s.kline, 20)).filter(x => x != null);
  const avgRet20 = klineRets.length ? klineRets.reduce((a, b) => a + b, 0) / klineRets.length : null;
  const marketCtx = {
    regime: window.ENGINE && snapshot ? (window.ENGINE.analyzeMarket(snapshot).regime) : '震荡整理',
    hotSectors: market.hotSectors || [],
    avgRet20
  };

  const results = stocks.map(s => {
    const ev = evaluateStock(s, marketCtx, snapshot.meta || {}, tacticsLib);
    // 用引擎综合评分补充
    if (window.ENGINE) {
      const a = window.ENGINE.analyzeStock({ ...s, fundFlow: null }, { ...marketCtx, regimeDesc: '' });
      ev.score = a.score;
      ev.engineSignals = a.signals || [];
    }
    return ev;
  });

  // 排序：有信号的在前，按战法命中数+评分
  results.sort((a, b) => {
    const aa = a.plan.action === '空仓/观望' ? 0 : 1;
    const bb = b.plan.action === '空仓/观望' ? 0 : 1;
    if (aa !== bb) return bb - aa;
    if (b.hitCount !== a.hitCount) return b.hitCount - a.hitCount;
    return (b.score || 0) - (a.score || 0);
  });

  const advised = results.filter(r => r.plan.action !== '空仓/观望');
  const watch = results.filter(r => r.plan.action === '空仓/观望');

  return {
    meta: {
      version: TACTICS_VERSION,
      snapshotDate: (snapshot.meta || {}).tradeDate || (snapshot.meta || {}).generatedAt || '未知',
      generatedAt: new Date().toISOString(),
      mainBoardCount: stocks.length,
      totalPool: (snapshot.stocks || []).length,
      regime: marketCtx.regime,
      avgRet20: round(avgRet20, 2),
      disclaimer: '本结果为规则化计算结果，不构成投资建议，不承诺收益。战法中依赖实时盘口/龙虎榜/筹码分布的部分无法自动获取，仅作人工复核提示。'
    },
    marketCtx: {
      regime: marketCtx.regime,
      indices: (market.indices || []).map(i => ({ name: i.name, changePct: round(i.changePct, 2) })),
      hotSectors: (market.hotSectors || []).slice(0, 8).map(h => ({ name: h.name, changePct: round(h.changePct, 2) })),
      avgRet20: round(avgRet20, 2)
    },
    candidates: advised,
    watchlist: watch,
    all: results
  };
}

window.TACTICS = {
  TACTICS_VERSION,
  isMainBoard,
  boardName,
  evaluateStock,
  screenMainBoard,
  chipCluster,
  relativeStrength
};
