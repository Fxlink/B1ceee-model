/**
 * 市场风格状态机（小冰学习层）
 * ------------------------------------------------------------------
 * 目的：解决「历史高胜率规则遇到风格切换就失效」的问题。
 *
 * 庄主思维不是「这只票分数高就买」，而是先定三件事：
 *   1) 今天有没有进攻方向（一字板/大幅高开最集中的板块）
 *   2) 市场温度够不够（涨停家数、最高板、炸板率）
 *   3) 个股是否符合预期差（超预期/符合预期，而不是不及预期）
 *
 * 本模块只做「状态判定 + 仓位上限 + 是否允许小冰开新仓」，
 * 不直接改 auction.js 的评分，也不改现有 S/A/B/C 阈值。
 */
(function (global) {
  'use strict';

  const VERSION = '1.0.1';
  const n = (v, d) => {
    if (v == null || v === '' || isNaN(v) || !isFinite(v)) return d === undefined ? 0 : d;
    return Number(v);
  };
  const avg = a => a.length ? a.reduce((s, v) => s + v, 0) / a.length : null;
  const max = a => a.length ? Math.max.apply(null, a) : null;

  function normHistory(history) {
    return (history || []).map(h => ({
      date: String((h && h.date) || '').replace(/-/g, ''),
      limitUp: n(h && h.limitUp, 0),
      broken: n(h && h.broken, 0),
      brokenRate: h && h.brokenRate != null ? n(h.brokenRate, null) : null,
      maxBoards: n(h && h.maxBoards, 0),
      multiBoards: n(h && h.multiBoards, 0)
    })).filter(h => h.date || h.limitUp > 0);
  }

  function detectChange(history, cur) {
    const prev = normHistory(history).filter(h => !cur.date || h.date !== cur.date).slice(-5);
    if (prev.length < 3) return { flag: false, signals: [], detail: '历史不足 3 日，不做切换判断' };

    const avgLimit = avg(prev.map(h => h.limitUp));
    const maxBoardPrev = max(prev.map(h => h.maxBoards));
    const brs = prev.map(h => h.brokenRate).filter(v => v != null);
    const avgBroken = avg(brs);

    const signals = [];
    if (avgLimit > 0 && cur.limitUp < avgLimit * 0.7) {
      signals.push('涨停家数较近5日均值骤降 ' + Math.round((1 - cur.limitUp / avgLimit) * 100) + '%');
    }
    if (maxBoardPrev >= 4 && cur.maxBoards <= maxBoardPrev - 2) {
      signals.push('最高板从 ' + maxBoardPrev + ' 降到 ' + cur.maxBoards);
    }
    if (cur.brokenRate != null && avgBroken != null && cur.brokenRate > avgBroken + 10) {
      signals.push('炸板率较近5日均值上升 ' + (cur.brokenRate - avgBroken).toFixed(1) + 'pct');
    }

    return {
      flag: signals.length >= 2,
      signals: signals,
      detail: signals.length ? signals.join('；') : '近5日温度平稳',
      avgLimit: avgLimit == null ? null : +avgLimit.toFixed(1),
      maxBoardPrev: maxBoardPrev,
      avgBroken: avgBroken == null ? null : +avgBroken.toFixed(1)
    };
  }

  /**
   * @param {Object} input
   *   sentiment: {limitUp, broken, limitDown, brokenRate, maxBoards, multiBoards}
   *   direction: TB.attackDirection 的返回，可为 null
   *   cycle: cycle.judgeCycle 的返回，可为 null
   *   index: {pct} 或 {changePct}
   *   history: 近 N 日情绪，含/不含今日都可
   *   date: 今日 YYYYMMDD
   */
  function classify(input) {
    input = input || {};
    const s = input.sentiment || {};
    const date = String(input.date || '');
    const limitUp = n(s.limitUp, 0);
    const broken = n(s.broken, 0);
    const brokenRate = s.brokenRate != null
      ? n(s.brokenRate, null)
      : ((limitUp + broken) > 0 ? broken / (limitUp + broken) * 100 : null);
    const maxBoards = n(s.maxBoards, 0);
    const multiBoards = n(s.multiBoards, 0);
    const breadth = input.breadth != null ? n(input.breadth, null) : null;
    const idx = input.index || {};
    const indexPct = idx.pct != null ? n(idx.pct, null)
      : (idx.changePct != null ? n(idx.changePct, null) : null);

    const direction = input.direction || null;
    const dirKnown = direction !== null && direction !== undefined;
    const dirOk = !!(direction && direction.ok && n(direction.count, 0) >= 2);
    const cycle = input.cycle || null;
    const cyclePhase = cycle && cycle.phase ? String(cycle.phase) : '';
    const cycleCap = cycle && cycle.positionPct != null ? n(cycle.positionPct, null) : null;

    const change = detectChange(input.history, { date, limitUp, maxBoards, brokenRate });

    /* 弱市观察项（不参与决策）：只做“中温中高”，避开太冷与最高板≥6 的过热段。
       480 天阈值敏感性复核：S50 + 45≤涨停<60 + 最高板≤5 = 20 笔 80.0% / +6.11%；
       最高板≤6 在 50–55 家涨停段只有 54.5% / -1.37%，所以候选收紧到 ≤5。
       2023–2024 样本外只触发 3 笔 33.3% / -2.21%，未验证；
       已从“主影子候选”降为观察项，只记录，不参与 allowXiaobing / gateItem。 */
    const tempBandPass = limitUp >= 45 && limitUp < 60 && maxBoards > 0 && maxBoards <= 5;
    let tempBandReason;
    if (limitUp < 45) tempBandReason = '涨停 ' + limitUp + ' 家 <45，太冷，弱市候选不做';
    else if (limitUp >= 60) tempBandReason = '涨停 ' + limitUp + ' 家 ≥60，温度过热/拥挤，弱市候选不做';
    else if (maxBoards <= 0) tempBandReason = '缺最高板数据，弱市候选无法确认';
    else if (maxBoards >= 6) tempBandReason = '最高板 ' + maxBoards + ' ≥6，过热段，弱市候选不做';
    else tempBandReason = '涨停 ' + limitUp + ' 家、最高 ' + maxBoards + ' 板，落在中温中高带';

    let state = 'unknown';
    let label = '阶段不明';
    let mode = 'none';
    let allow = false;
    let baseCap = 0;
    let minFloatMv = null;
    const reasons = [];

    /* 1) 周期阶段优先：退潮/切割/余温/冰点，直接不做了 */
    if (['retreat', 'cut', 'yuwin'].indexOf(cyclePhase) >= 0) {
      state = 'retreat'; label = '退潮/切割/余温';
      reasons.push('周期阶段=' + cyclePhase + '，教材口径 0 成，不做新仓');
    } else if (cyclePhase === 'ice') {
      state = 'ice'; label = '冰点期';
      reasons.push('周期阶段=ice，0~1 成，只观察');
    } else if (change.flag) {
      state = 'switch'; label = '风格切换';
      reasons.push('温度结构出现切换信号：' + change.detail);
    } else if (limitUp >= 80 && maxBoards >= 5 && (brokenRate == null || brokenRate <= 25)) {
      state = 'attack'; label = '进攻/主升';
      reasons.push('涨停 ' + limitUp + ' 家、最高 ' + maxBoards + ' 板、炸板率 '
        + (brokenRate == null ? '—' : brokenRate.toFixed(1) + '%') + '，温度支持进攻');
    } else if (limitUp >= 45 && maxBoards >= 4) {
      state = 'split'; label = '分歧/轮动';
      reasons.push('涨停 ' + limitUp + ' 家、最高 ' + maxBoards + ' 板，有温度但未到主升');
    } else {
      state = 'retreat'; label = '退潮/弱市';
      reasons.push('涨停 ' + limitUp + ' 家、最高 ' + maxBoards + ' 板，温度不足，不做新仓');
    }

    /* 2) 庄主进攻方向：强市但无方向，降为分歧，不给基础档 */
    if (state === 'attack' && dirKnown && !dirOk) {
      state = 'split'; label = '有温度、无主线';
      reasons.push('庄主：竞价没有形成 2 只以上的进攻方向，强市也不给基础档');
    }
    if (state === 'attack' && dirOk) {
      reasons.push('庄主进攻方向：' + (direction.sector || '未知') + '（' + direction.count + ' 只）');
    }

    /* 3) 状态 → 小冰权限 */
    if (state === 'attack') { mode = 'base'; allow = true; baseCap = 70; minFloatMv = 50; }
    else if (state === 'split') { mode = 'strict'; allow = true; baseCap = 30; minFloatMv = 60; }
    else if (state === 'ice') { mode = 'none'; allow = false; baseCap = 5; minFloatMv = null; }
    else { mode = 'none'; allow = false; baseCap = 0; minFloatMv = null; }

    if (minFloatMv != null) reasons.push('个股门槛：流通市值 ≥' + minFloatMv + ' 亿');

    const cap = cycleCap == null ? baseCap : Math.min(baseCap, cycleCap);
    if (cycleCap != null) reasons.push('周期仓位上限 ' + cycleCap + '%，取更严的 ' + cap + '%');

    return {
      version: VERSION,
      date: date,
      state: state,
      label: label,
      mode: mode,                 // base | strict | none
      allowXiaobing: allow,       // 是否允许小冰开新仓
      positionCap: cap,           // 单笔/总仓上限（百分数）
      minFloatMv: minFloatMv,     // 个股流通市值门槛（亿元），null=不限
      reasons: reasons,
      metrics: {
        limitUp: limitUp,
        broken: broken,
        brokenRate: brokenRate == null ? null : +brokenRate.toFixed(1),
        maxBoards: maxBoards,
        multiBoards: multiBoards,
        breadth: breadth,
        indexPct: indexPct
      },
      direction: direction ? {
        ok: dirOk,
        sector: direction.sector || null,
        count: n(direction.count, 0),
        text: direction.text || ''
      } : null,
      change: change,
      tempBand: {
        pass: tempBandPass,
        tier: 'observe',
        verified: false,
        caveat: '2023–2024样本外3笔负期望，未验证',
        label: tempBandPass ? '中温中高（≤5板）· 观察项' : '不适配',
        reason: tempBandReason,
        limitUp: limitUp,
        maxBoards: maxBoards
      }
    };
  }

  function floatMvYi(item) {
    if (!item) return null;
    if (item.floatMvYi != null && isFinite(Number(item.floatMvYi))) return Number(item.floatMvYi);
    if (item.floatMv != null && isFinite(Number(item.floatMv))) return Number(item.floatMv) / 1e8;
    return null;
  }

  /**
   * 庄主个股闸门：方向 + 预期差 + 可成交性 + 风格对应的市值门槛
   * 只做加法，不替代现有 buyable / 涨停 / 一字板过滤。
   */
  function gateItem(item, style) {
    item = item || {};
    style = style || {};
    if (!style.allowXiaobing) return { pass: false, reason: '市场风格不允许开新仓（' + (style.label || style.state || '未知') + '）' };

    const mv = floatMvYi(item);
    if (style.minFloatMv != null && mv != null && mv < style.minFloatMv) {
      return { pass: false, reason: '流通市值 ' + mv.toFixed(1) + ' 亿，低于当前风格门槛 ' + style.minFloatMv + ' 亿' };
    }

    const exp = item.expectation && item.expectation.key;
    if (exp === 'under' || exp === 'bad') {
      return { pass: false, reason: '庄主预期差：' + (item.expectation.text || '不及预期/强转弱') };
    }

    const dir = style.direction;
    if (dir && dir.ok && dir.sector && item.sector && item.sector !== dir.sector && style.state === 'attack') {
      return { pass: false, reason: '不在今日进攻方向「' + dir.sector + '」' };
    }

    return { pass: true, reason: '' };
  }

  const API = { VERSION, classify, gateItem, detectChange };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  global.MARKET_STYLE = API;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
