/**
 * 可配置选股规则引擎
 * 用户可配置：指标阈值、维度权重、筛选规则
 * 输出：候选列表 + 每条命中原因
 */

const RULE_STORAGE_KEY = 'stock_workbench_rules_v1';

/** 默认规则配置 */
const DEFAULT_RULES = {
  // 维度权重（总和自动归一）
  weights: {
    trend: 24,
    tech: 22,
    fund: 18,
    fundamental: 12,
    style: 14,
    risk: 10
  },
  // 指标阈值
  thresholds: {
    trendOversold: 13,      // 趋势线超卖阈值
    trendOverbought: 90,    // 趋势线超买阈值
    v12Trigger: 13,         // 趋势线变化率触发值
    rsiOverbought: 80,
    rsiOversold: 25,
    atrPctHigh: 6,          // ATR占比高波动
    turnoverHigh: 20,       // 高换手阈值
    mainNetInYi: 1,         // 主力净流入阈值（亿元）
    minScore: 45,           // 入选最低评分
    maxRiskLevel: 4         // 最高风险等级（0-4）
  },
  // 筛选规则开关
  filters: {
    excludeHighRisk: false,      // 排除高风险(≥3)
    requireBuySignal: false,     // 必须有买入信号
    requireMainInflow: false,    // 必须主力净流入
    requireUptrend: false,       // 必须均线多头
    excludeLimitUp: true,        // 排除涨停追高
    requireHotSector: false      // 必须属于热点板块
  },
  // 自动刷新
  refresh: {
    enabled: true,
    intervalSec: 10,             // 盘中 10 秒跟手；用户可在设置里改
    syncTdxWatchlist: true       // 自动同步通达信自选股
  }
};

function loadRules() {
  try {
    const saved = localStorage.getItem(RULE_STORAGE_KEY);
    if (!saved) return JSON.parse(JSON.stringify(DEFAULT_RULES));
    const parsed = JSON.parse(saved);
    // 合并默认值，兼容新增字段
    return {
      weights: { ...DEFAULT_RULES.weights, ...(parsed.weights || {}) },
      thresholds: { ...DEFAULT_RULES.thresholds, ...(parsed.thresholds || {}) },
      filters: { ...DEFAULT_RULES.filters, ...(parsed.filters || {}) },
      refresh: { ...DEFAULT_RULES.refresh, ...(parsed.refresh || {}) }
    };
  } catch (e) {
    return JSON.parse(JSON.stringify(DEFAULT_RULES));
  }
}

function saveRules(rules) {
  localStorage.setItem(RULE_STORAGE_KEY, JSON.stringify(rules));
}

function resetRules() {
  localStorage.removeItem(RULE_STORAGE_KEY);
  return JSON.parse(JSON.stringify(DEFAULT_RULES));
}

/**
 * 根据规则对个股重新评分（使用用户自定义权重）
 */
function rescoreStock(analysis, rules) {
  const d = analysis.dimensions;
  const w = rules.weights;
  const totalW = Object.values(w).reduce((a, b) => a + b, 0) || 1;
  const riskScore = 100 - (d.risk.level || 0) * 18;
  const score = Math.round((
    d.trend.score * w.trend +
    d.tech.score * w.tech +
    d.fund.score * w.fund +
    d.fundamental.score * w.fundamental +
    d.style.score * w.style +
    riskScore * w.risk
  ) / totalW);
  return Math.max(0, Math.min(100, score));
}

/**
 * 应用筛选规则，返回 {passed, reasons, rejected}
 */
function applyFilters(analysis, stock, rules, marketCtx, realtimeQuote) {
  const t = rules.thresholds;
  const f = rules.filters;
  const s = analysis.indicators?.summary || {};
  const reasons = [];
  const rejected = [];

  // 评分门槛
  if (analysis.score < t.minScore) {
    rejected.push(`评分 ${analysis.score} < 门槛 ${t.minScore}`);
  } else {
    reasons.push(`综合评分 ${analysis.score} ≥ ${t.minScore}`);
  }

  // 风险等级
  if (analysis.riskLevel > t.maxRiskLevel) {
    rejected.push(`风险等级 ${analysis.riskLabel} 超过上限`);
  }
  if (f.excludeHighRisk && analysis.riskLevel >= 3) {
    rejected.push('规则排除高风险标的');
  }

  // 买入信号
  const hasBuy = analysis.signals.some(x => x.type === 'buy');
  if (f.requireBuySignal && !hasBuy) rejected.push('无买入信号');

  // 主力净流入（用实时或快照）
  const mainNet = realtimeQuote?.mainNet ?? stock?.fundFlow?.mainNet;
  if (f.requireMainInflow && !(mainNet > 0)) rejected.push('主力资金非净流入');
  if (mainNet > t.mainNetInYi * 1e8) reasons.push(`主力净流入 ${(mainNet / 1e8).toFixed(2)} 亿`);

  // 均线多头
  if (f.requireUptrend && !s.shortAboveLong) rejected.push('非均线多头排列');
  if (s.shortAboveLong) reasons.push('短期均线组在长期组上方');

  // 排除涨停
  const chg = realtimeQuote?.changePct ?? analysis.changePct;
  if (f.excludeLimitUp && chg >= 9.5) rejected.push('涨停/接近涨停，避免追高');

  // 热点板块
  const sector = analysis.sector || '';
  const hot = (marketCtx?.hotSectors || []).find(x => sector && (x.name.includes(sector) || sector.includes(x.name)));
  if (f.requireHotSector && !hot) rejected.push('非当前热点板块');
  if (hot) reasons.push(`属热点板块「${hot.name}」`);

  // 趋势线信号（核心指标）
  if (s.trendValue != null) {
    if (s.trendValue <= t.trendOversold) reasons.push(`趋势线 ${s.trendValue.toFixed(1)} ≤ ${t.trendOversold}（超卖区）`);
    if (s.trendValue >= t.trendOverbought) rejected.push(`趋势线 ${s.trendValue.toFixed(1)} ≥ ${t.trendOverbought}（超买区）`);
    if (s.trendChange > t.v12Trigger) reasons.push(`趋势线变化率 ${s.trendChange.toFixed(1)}% > ${t.v12Trigger}%`);
  }

  // RSI
  if (s.rsi != null) {
    if (s.rsi >= t.rsiOverbought) rejected.push(`RSI ${s.rsi.toFixed(0)} 超买`);
    if (s.rsi <= t.rsiOversold) reasons.push(`RSI ${s.rsi.toFixed(0)} 超卖`);
  }

  return { passed: rejected.length === 0, reasons, rejected };
}

/**
 * 主入口：根据规则生成候选列表
 */
function runScreening(analyses, stocksById, marketCtx, rules, realtimeQuotes) {
  const results = [];
  for (const a of analyses) {
    const stock = stocksById[a.code];
    const rt = realtimeQuotes?.[a.code] || null;

    // 用实时行情覆盖价格与涨跌幅
    const enriched = {
      ...a,
      price: rt?.price ?? a.price,
      changePct: rt?.changePct ?? a.changePct,
      score: rescoreStock(a, rules)
    };

    const filterResult = applyFilters(enriched, stock, rules, marketCtx, rt);
    results.push({
      ...enriched,
      ...filterResult,
      realtime: rt,
      // 选股信号原因 = 筛选理由 + 买入信号文本
      signalReasons: [
        ...filterResult.reasons,
        ...enriched.signals.filter(x => x.type === 'buy').map(x => x.text)
      ]
    });
  }
  return results;
}

/**
 * 生成个股分析结论
 */
function buildConclusion(candidate, rules, marketCtx) {
  const parts = [];
  const s = candidate.indicators?.summary || {};

  // 总体判断
  if (candidate.score >= 70) parts.push(`综合评分 ${candidate.score}，排名靠前，值得重点关注。`);
  else if (candidate.score >= 55) parts.push(`综合评分 ${candidate.score}，具备一定优势，可继续跟踪。`);
  else parts.push(`综合评分 ${candidate.score}，未达优选标准，建议观察。`);

  // 市场背景
  parts.push(`当前市场为「${marketCtx.regime}」，${marketCtx.regimeDesc}。`);

  // 核心逻辑
  if (candidate.signalReasons.length) {
    parts.push(`核心依据：${candidate.signalReasons.slice(0, 3).join('；')}。`);
  }

  // 风险
  parts.push(`风险等级为「${candidate.riskLabel}」。${candidate.dimensions.risk.points[0] || ''}`);

  // 操作建议
  parts.push(`操作上：${candidate.trade.condition}；参考买入 ${candidate.trade.entry}，止损 ${candidate.trade.stop}。`);

  return parts.join('');
}

window.RULES = {
  DEFAULT_RULES, loadRules, saveRules, resetRules,
  rescoreStock, applyFilters, runScreening, buildConclusion,
  RULE_STORAGE_KEY
};
