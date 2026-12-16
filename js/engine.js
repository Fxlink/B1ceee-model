/**
 * 分析与推荐引擎
 * 基于已整理的三层组合框架：
 *   方向(MOS看盘系统) → 择时(T2.0副图2) → 执行(T2.0分时/副图1)
 * 输出：市场风格判定、个股六维分析、综合评分、推荐理由、买点、止损、风险等级
 */

const RISK_LABELS = ['低', '中低', '中', '中高', '高'];

/** 安全数值：null/NaN → fallback */
function num(v, fallback = 0) {
  return (v == null || isNaN(v) || !isFinite(v)) ? fallback : v;
}
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

/* ============ 市场风格分析 ============ */

function analyzeMarket(snapshot) {
  const m = snapshot.market || {};
  const idx = m.indices || [];
  const sectors = m.hotSectors || [];
  const flows = m.fundFlowLeaders || [];

  const avgIdx = idx.length
    ? idx.reduce((a, b) => a + num(b.changePct), 0) / idx.length
    : 0;
  const upIdx = idx.filter(x => num(x.changePct) > 0).length;
  const idxStrength = idx.length ? upIdx / idx.length : 0.5;

  // 热点强度：热门板块平均涨幅
  const hotAvg = sectors.length
    ? sectors.reduce((a, b) => a + num(b.changePct), 0) / sectors.length
    : 0;
  // 资金集中度：前3主力净额合计（亿元）
  const flowTop = flows.slice(0, 3).reduce((a, b) => a + num(b.mainNet), 0) / 1e8;

  const breadthUp = m.style?.breadthUp;
  const breadthDown = m.style?.breadthDown;
  let breadth = 0.5;
  if (breadthUp != null && breadthDown != null && (breadthUp + breadthDown) > 0) {
    breadth = breadthUp / (breadthUp + breadthDown);
  }

  let regime, regimeDesc;
  if (avgIdx > 0.8 && breadth > 0.6 && hotAvg > 2) {
    regime = '强势普涨'; regimeDesc = '指数上行、赚钱效应扩散、热点活跃，适合积极进攻';
  } else if (avgIdx > 0 && hotAvg > 1.5) {
    regime = '结构性行情'; regimeDesc = '指数温和向上，热点集中，宜聚焦主线龙头';
  } else if (avgIdx < -0.8 && breadth < 0.4) {
    regime = '弱势调整'; regimeDesc = '指数下行、亏钱效应显现，宜降低仓位与频率';
  } else {
    regime = '震荡整理'; regimeDesc = '方向不明，控制仓位，等待信号确认';
  }

  return {
    regime, regimeDesc,
    avgIndexChange: avgIdx,
    indexStrength: idxStrength,
    hotSectors: sectors,
    hotAvgChange: hotAvg,
    fundFlowTop3Yi: flowTop,
    breadth,
    limitUp: m.style?.limitUp ?? null,
    limitDown: m.style?.limitDown ?? null,
    // 市场维度评分（用于推荐权重）
    scores: {
      momentum: clamp(50 + avgIdx * 12, 0, 100),
      hot: clamp(50 + hotAvg * 10, 0, 100),
      fund: clamp(50 + flowTop * 2, 0, 100),
      strength: clamp(breadth * 100, 0, 100)
    }
  };
}

/* ============ 个股六维分析 ============ */

function analyzeStock(stock, marketCtx) {
  const ind = window.TDX.computeIndicators(stock.kline || []);
  const q = stock.quote || {};
  const s = ind ? ind.summary : null;
  const price = num(q.price, s ? s.price : 0);

  // 1) 趋势表现
  const trendScore = scoreTrend(s, price);
  // 2) 技术指标
  const techScore = scoreTech(s);
  // 3) 资金面
  const fundScore = scoreFund(stock, s);
  // 4) 基本面
  const fundamentalScore = scoreFundamental(q);
  // 5) 波动与风险
  const risk = assessRisk(q, s);
  // 6) 风格契合
  const styleScore = scoreStyle(stock, marketCtx, s);

  const weights = { trend: 0.24, tech: 0.22, fund: 0.18, fundamental: 0.12, style: 0.14, risk: 0.10 };
  const total = Math.round(
    trendScore.score * weights.trend +
    techScore.score * weights.tech +
    fundScore.score * weights.fund +
    fundamentalScore.score * weights.fundamental +
    styleScore.score * weights.style +
    (100 - risk.level * 18) * weights.risk
  );

  const signals = buildSignals(s, ind, q);
  const trade = buildTradePlan(s, q, risk, total);

  return {
    code: stock.code, name: stock.name, sector: stock.sector || '—',
    concept: stock.concept || [],
    price, changePct: num(q.changePct),
    dimensions: { trend: trendScore, tech: techScore, fund: fundScore, fundamental: fundamentalScore, style: styleScore, risk },
    score: clamp(total, 0, 100),
    signals,
    trade,
    riskLevel: risk.level,
    riskLabel: RISK_LABELS[risk.level] || '中',
    indicators: ind
  };
}

function scoreTrend(s, price) {
  if (!s) return { score: 50, points: [], summary: '数据不足' };
  const pts = [];
  let sc = 50;
  if (s.shortAboveLong) { sc += 14; pts.push('短期均线组位于长期组上方（多头排列）'); }
  else { sc -= 12; pts.push('短期均线组低于长期组（空头排列）'); }
  if (s.ma20 && price > s.ma20) { sc += 8; pts.push('价格站上20日均线'); }
  else { sc -= 6; pts.push('价格位于20日均线下方'); }
  if (s.ma60 && price > s.ma60) { sc += 6; pts.push('价格站上60日均线'); }
  if (s.ret20 != null) {
    if (s.ret20 > 10) { sc += 10; pts.push(`20日涨幅 ${s.ret20.toFixed(1)}%，趋势强劲`); }
    else if (s.ret20 < -10) { sc -= 10; pts.push(`20日跌幅 ${s.ret20.toFixed(1)}%，趋势走弱`); }
  }
  if (s.ret60 != null && s.ret60 > 20) { sc += 6; pts.push('60日涨幅超20%，中期强势'); }
  return { score: clamp(sc, 0, 100), points: pts, summary: s.shortAboveLong ? '均线多头，趋势向上' : '均线空头，趋势偏弱' };
}

function scoreTech(s) {
  if (!s) return { score: 50, points: [], summary: '数据不足' };
  const pts = []; let sc = 50;
  if (s.trendValue <= 13) { sc += 16; pts.push(`趋势线 ${s.trendValue.toFixed(1)} 处于超卖区（≤13），接近副图2「准备现金」区`); }
  else if (s.trendValue >= 90) { sc -= 16; pts.push(`趋势线 ${s.trendValue.toFixed(1)} 处于超买区（≥90），警惕「卖临界」`); }
  if (s.trendChange > 13 && s.trendValue <= 40) { sc += 18; pts.push(`趋势线变化率 ${s.trendChange.toFixed(1)}% >13，触发副图2「买入」条件`); }
  if (s.macdGolden) { sc += 10; pts.push('MACD 金叉'); }
  if (s.macdDeath) { sc -= 10; pts.push('MACD 死叉'); }
  if (s.energy > 0) { sc += 8; pts.push('类MACD能量柱为正（主力进）'); }
  else { sc -= 6; pts.push('类MACD能量柱为负（主力撤）'); }
  if (s.rsi > 80) { sc -= 8; pts.push(`RSI ${s.rsi.toFixed(0)} 超买`); }
  else if (s.rsi < 25) { sc += 6; pts.push(`RSI ${s.rsi.toFixed(0)} 超卖`); }
  if (s.latestDiv) {
    if (s.latestDiv.type === 'bottom') { sc += 12; pts.push('近期出现「底部结构」背离信号'); }
    else { sc -= 12; pts.push('近期出现「顶部结构」背离信号'); }
  }
  return { score: clamp(sc, 0, 100), points: pts, summary: s.trendValue <= 13 ? '低位待启动' : s.trendValue >= 90 ? '高位需警惕' : '中性区间' };
}

function scoreFund(stock, s) {
  const pts = []; let sc = 50;
  const mainNet = num(stock.fundFlow?.mainNet, null);
  if (mainNet != null) {
    if (mainNet > 1e8) { sc += 22; pts.push(`主力净流入 ${(mainNet / 1e8).toFixed(2)} 亿元`); }
    else if (mainNet > 0) { sc += 10; pts.push(`主力小幅净流入 ${(mainNet / 1e8).toFixed(2)} 亿元`); }
    else if (mainNet < -1e8) { sc -= 18; pts.push(`主力净流出 ${(Math.abs(mainNet) / 1e8).toFixed(2)} 亿元`); }
  }
  if (s && s.volRatio5 > 1.5) { sc += 10; pts.push(`近5日量能为20日均量的 ${s.volRatio5.toFixed(1)} 倍`); }
  else if (s && s.volRatio5 < 0.6) { sc -= 6; pts.push('成交量萎缩，资金关注度下降'); }
  if (!pts.length) pts.push('暂无可用资金流数据');
  return { score: clamp(sc, 0, 100), points: pts, summary: sc > 60 ? '资金流入' : sc < 40 ? '资金流出' : '资金平衡' };
}

function scoreFundamental(q) {
  const pts = []; let sc = 50;
  const pe = num(q.pe, null), pb = num(q.pb, null), roe = num(q.roe, null), mv = num(q.totalMv, null);
  if (pe > 0 && pe < 30) { sc += 10; pts.push(`PE(TTM) ${pe.toFixed(1)}，估值合理`); }
  else if (pe >= 60) { sc -= 8; pts.push(`PE(TTM) ${pe.toFixed(1)}，估值偏高`); }
  if (pb > 0 && pb < 3) { sc += 6; pts.push(`PB ${pb.toFixed(2)}`); }
  if (roe > 15) { sc += 12; pts.push(`ROE ${roe.toFixed(1)}%，盈利质量较好`); }
  else if (roe > 0 && roe < 5) { sc -= 6; pts.push(`ROE ${roe.toFixed(1)}%，盈利偏弱`); }
  if (mv > 0) pts.push(`总市值 ${(mv / 1e8).toFixed(0)} 亿元`);
  if (!pts.length) pts.push('财务数据暂缺，基本面未纳入评分');
  return { score: clamp(sc, 0, 100), points: pts, summary: sc >= 60 ? '基本面良好' : sc <= 40 ? '基本面偏弱' : '基本面中性' };
}

function assessRisk(q, s) {
  const pts = []; let level = 1;
  const atrPct = s ? num(s.atrPct) : 0;
  const turnover = num(q.turnoverRate);
  const amplitude = num(q.amplitude);
  const change = Math.abs(num(q.changePct));
  const pe = num(q.pe, null);

  if (atrPct > 6 || amplitude > 12) { level += 2; pts.push(`ATR占比 ${atrPct.toFixed(1)}% / 振幅 ${amplitude.toFixed(1)}%，波动很高`); }
  else if (atrPct > 3.5 || amplitude > 7) { level += 1; pts.push(`波动偏高（ATR ${atrPct.toFixed(1)}%）`); }
  else pts.push(`波动适中（ATR ${atrPct.toFixed(1)}%）`);

  if (turnover > 20) { level += 1; pts.push(`换手率 ${turnover.toFixed(1)}%，筹码极不稳定`); }
  else if (turnover > 10) { level += 1; pts.push(`换手率 ${turnover.toFixed(1)}%，交投过热`); }

  if (change > 9.5) { level += 1; pts.push('当日涨停/接近涨停，追高风险大'); }
  if (pe > 100) { level += 1; pts.push('估值极高'); }
  if (s && s.trendValue >= 90) { level += 1; pts.push('趋势线处于超买高位'); }

  level = clamp(level, 0, 4);
  return { level, points: pts, atrPct, turnover, amplitude };
}

function scoreStyle(stock, marketCtx, s) {
  const pts = []; let sc = 50;
  const sector = stock.sector || '';
  const hot = (marketCtx.hotSectors || []).find(x => sector && (x.name.includes(sector) || sector.includes(x.name)));
  if (hot) { sc += 20; pts.push(`所属「${hot.name}」为当前热点（+${num(hot.changePct).toFixed(1)}%）`); }
  const flow = (marketCtx.fundFlowLeaders || []).find(x => x.code === stock.code);
  if (flow) { sc += 18; pts.push('位列当日主力净流入榜'); }
  if (marketCtx.regime === '强势普涨') sc += 8;
  else if (marketCtx.regime === '弱势调整') sc -= 12;
  if (s && s.trendValue <= 40 && s.trendChange > 0) { sc += 8; pts.push('低位转强，契合当下资金偏好'); }
  if (!pts.length) pts.push('与市场主线契合度一般');
  return { score: clamp(sc, 0, 100), points: pts, summary: sc >= 65 ? '契合热点' : '契合度一般' };
}

/* ============ 信号汇总 ============ */

function buildSignals(s, ind, q) {
  const out = [];
  if (!s) return [{ type: 'neutral', text: 'K线数据不足，无法生成信号' }];
  if (s.macdGolden) out.push({ type: 'buy', text: 'MACD 金叉：短线转强（MOS看盘系统确认位）' });
  if (s.macdDeath) out.push({ type: 'sell', text: 'MACD 死叉：顶部结构确认信号' });
  if (s.trendValue <= 13 && s.trendChange > 13) out.push({ type: 'buy', text: '副图2「买入」：趋势线≤13 且变化率>13，低位拐点' });
  else if (s.trendValue <= 13) out.push({ type: 'watch', text: '副图2「准备现金」：趋势线进入超卖区，等待拐点' });
  if (s.trendValue > 90) out.push({ type: 'sell', text: '副图2「卖临界」：趋势线>90，高位警戒' });
  if (s.trendValue > 90 && s.trendChange < 0 && s.energy < 0) out.push({ type: 'sell', text: '副图2「逃顶」：高位回落且主力资金减弱' });
  if (s.latestDiv?.type === 'bottom') out.push({ type: 'buy', text: 'MOS「●底部结构」：MACD底背离 + 金叉确认' });
  if (s.latestDiv?.type === 'top') out.push({ type: 'sell', text: 'MOS「●顶部结构」：MACD顶背离 + 死叉确认' });
  if (s.shortAboveLong) out.push({ type: 'buy', text: '短期均线组上穿长期组：中期多头趋势' });
  if (s.energy > 0) out.push({ type: 'buy', text: '类MACD能量柱为正（主力进）' });
  else out.push({ type: 'sell', text: '类MACD能量柱为负（主力撤）' });
  if (s.price && s.resistance && s.price > s.resistance) out.push({ type: 'watch', text: '价格突破日内阻力（7/8位），关注量能配合' });
  if (s.price && s.support && s.price < s.support) out.push({ type: 'sell', text: '价格跌破日内支撑（0.5/8位）' });
  if (!out.length) out.push({ type: 'neutral', text: '暂无明确信号，观望为主' });
  return out;
}

/* ============ 交易计划 ============ */

function buildTradePlan(s, q, risk, score) {
  if (!s) return { entry: '数据不足', stop: '—', target: '—', condition: '—' };
  const p = s.price;
  const support = s.support, resistance = s.resistance;
  const atr = s.atr || p * 0.03;

  let entry, condition, target;
  if (s.trendValue <= 13) {
    entry = `${(support * 1.01).toFixed(2)} ~ ${(p * 1.01).toFixed(2)}`;
    condition = '等待趋势线拐头（V12>13）且MACD金叉后分批低吸';
    target = resistance ? resistance.toFixed(2) : (p * 1.12).toFixed(2);
  } else if (s.trendValue >= 90) {
    entry = '暂不推荐新开仓';
    condition = '高位区，等待趋势线回落至50以下再评估';
    target = '—';
  } else {
    entry = `${(p * 0.985).toFixed(2)} ~ ${(p * 1.005).toFixed(2)}`;
    condition = '回踩20日均线不破、量能温和放大时介入';
    target = resistance ? resistance.toFixed(2) : (p * 1.08).toFixed(2);
  }

  // 止损：取 ATR 倍数与支撑位下方二者中更近者（更严格）
  const atrStop = p - 1.5 * atr;
  const structStop = support * 0.98;
  const stop = Math.max(atrStop, structStop);

  const stopPct = p ? (p - stop) / p * 100 : 0;
  return {
    entry,
    stop: `${stop.toFixed(2)}（约 -${stopPct.toFixed(1)}%）`,
    target,
    condition,
    holding: risk.level <= 1 ? '中线持有，跟踪均线组' : '短线为主，严格止盈止损'
  };
}

/* ============ 推荐股池 ============ */

function buildRecommendations(analyses, marketCtx, limit = 8) {
  const ranked = analyses
    .filter(a => a.score >= 45)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);

  return ranked.map((a, i) => {
    const reasons = [];
    const dims = a.dimensions;
    if (dims.trend.score >= 65) reasons.push(dims.trend.summary);
    if (dims.tech.score >= 65) reasons.push(dims.tech.summary);
    if (dims.fund.score >= 60) reasons.push(dims.fund.points[0]);
    if (dims.style.score >= 65) reasons.push(dims.style.points[0]);
    if (dims.fundamental.score >= 65) reasons.push(dims.fundamental.summary);
    const buySignals = a.signals.filter(x => x.type === 'buy').slice(0, 2).map(x => x.text);
    reasons.push(...buySignals);
    if (!reasons.length) reasons.push('综合评分靠前，但缺乏突出单项，建议观察');

    return {
      rank: i + 1,
      code: a.code, name: a.name, sector: a.sector,
      price: a.price, changePct: a.changePct,
      score: a.score,
      reasons: [...new Set(reasons)].filter(Boolean).slice(0, 5),
      entry: a.trade.entry,
      stop: a.trade.stop,
      target: a.trade.target,
      condition: a.trade.condition,
      riskLevel: a.riskLevel,
      riskLabel: a.riskLabel,
      signals: a.signals
    };
  });
}

/** 综合解释：为什么给出这个推荐 */
function explainRecommendation(rec, marketCtx) {
  const parts = [];
  parts.push(`【市场环境】${marketCtx.regime}：${marketCtx.regimeDesc}`);
  parts.push(`【评分构成】综合 ${rec.score} 分（趋势24% + 技术22% + 资金18% + 基本面12% + 风格14% + 风控10%）`);
  parts.push(`【推荐理由】${rec.reasons.join('；')}`);
  parts.push(`【风险等级】${rec.riskLabel}，${rec.riskLevel >= 3 ? '波动或换手偏高，务必控制仓位' : '风险相对可控'}`);
  parts.push(`【执行要点】${rec.condition}；参考买入区间 ${rec.entry}；止损 ${rec.stop}`);
  return parts;
}

window.ENGINE = {
  analyzeMarket, analyzeStock, buildRecommendations, explainRecommendation,
  num, clamp, RISK_LABELS
};
