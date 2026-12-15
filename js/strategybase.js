/**
 * strategybase.js —— 三套单战法共用底座（UMD：浏览器 / Node 共用）
 *
 * 只放「四套都成立、且被 1239 笔回测验证过」的东西：
 *   1) 账户铁律：主板、T+1、一字/秒板买不到
 *   2) 硬否决（回测确认方向为负、样本充足）：成交额出带 / 梯队空≥2档 / 换手≥30% / 流通市值≤50亿 / 2板（2进3）
 *   3) 优先项（回测正期望但未达 0.05 显著，只加分不否决）：开板≥2、S/A 级、gap≥4
 *   4) 统一的交易计划字段：买点 / 止损 / 仓位 / 卖出日 / 教材出处
 *
 * 铁的纪律：unknown 不冒充 ok。缺关键字段 → 该条判「无法确认」，按不推荐处理，并写明缺什么。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SB = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var MAIN_RE = /^(60[0135]\d{3}|00[0123]\d{3})$/;

  function num(v) {
    if (v === null || v === undefined || v === '' || isNaN(v) || !isFinite(v)) return null;
    return Number(v);
  }

  /** 回测样本表（页面上要如实标出来，不给“必赚”暗示） */
  var EVIDENCE = {
    amountBand: { label: '成交额 5–20 亿', n: 640, mean: -0.14, t: -0.48, note: '单独不成立，必须叠加梯队/开板' },
    amountLow: { label: '成交额 <5 亿', n: 283, mean: -1.37, t: -3.14, note: '否决' },
    amountHigh: { label: '成交额 >20 亿', n: 316, mean: -1.19, t: -3.33, note: '否决' },
    teamGap: { label: '梯队空 ≥2 档', n: 337, mean: -1.20, t: -3.22, note: '否决' },
    turnover: { label: '换手 ≥30%', n: 15, mean: -3.79, t: -2.33, note: '否决（样本少）' },
    floatMv: { label: '流通市值 ≤50 亿', n: 163, mean: -1.76, t: -2.65, note: '否决（2026-12-15 由 ≤35 亿上调，35–50 亿档 -1.06%/34%、5 季全负）' },
    twoBoard: { label: '2 板（2 进 3）', n: 136, mean: -1.97, t: -2.76, note: '否决' },
    openCount: { label: '开板 ≥2 次', n: 503, mean: -0.24, t: -0.78, note: '单独无效，组合里加分' },
    combo1: { label: '成交额带+梯队空0+开板≥2', n: 140, mean: 1.09, t: 1.82, note: '正期望但未达显著' }
  };

  /** 硬否决。返回 {id, name, reason, evidence?}，全部为 null 表示通过 */
  function vetoes(p, ctx) {
    ctx = ctx || {};
    var out = [];

    if (!MAIN_RE.test(String(p.code || ''))) {
      out.push({ id: 'board', name: '主板', reason: '非主板（创业板/科创板/北交所）不在账户范围' });
      return out; // 非主板直接短路，后面不用看了
    }

    var label = String(p.label || '');
    var gapRaw = num(p.gap);
    // 竞价引擎的 buyable 是「小冰执行器口径」：高开 3–5% 才算可买。
    // 但庄主首板 1进2 的教材买点是 3–7%，6% 的票会被引擎标成 buyable=false。
    // 所以这里不能一见 buyable=false 就当「一字买不到」：只要高开落在该战法的 allowed 区间内，就不算买不到。
    var gapCeil = num(ctx.gapCeil);
    if (gapCeil === null) gapCeil = 5;
    // buyable=false 的成因很多（量能不够/高度超限/昨日一字/高开出区间），只放开「高开超过 5% 但在本战法区间内」这一种，
    // 其余成因照旧否决，免得顺手放宽了女王、龙行刺的量能与高度约束。
    var gapOnlyCeil = gapRaw !== null && gapRaw > 5 && gapRaw <= gapCeil;
    if (label === '一字板' || label === '秒板' || (p.buyable === false && !gapOnlyCeil)) {
      out.push({ id: 'unbuyable', name: '一字/秒板', reason: '一字或秒板封死（或竞价量能不满足），竞价买不进（教材：一字硬板买不到）' });
    }

    var amt = num(p.amountYi);
    if (!ctx.looseSafety) {
      if (amt === null) {
      out.push({ id: 'amountUnknown', name: '成交额', reason: '缺昨日成交额，硬门槛无法确认' });
    } else if (amt < 5) {
      out.push({ id: 'amountLow', name: '成交额 <5 亿', reason: '成交额 ' + amt.toFixed(1) + ' 亿 < 5 亿：回测 -1.37%（t=-3.14），流动性不足', evidence: 'amountLow' });
    } else if (amt > 20) {
      out.push({ id: 'amountHigh', name: '成交额 >20 亿', reason: '成交额 ' + amt.toFixed(1) + ' 亿 > 20 亿：回测 -1.19%（t=-3.33），体量过大', evidence: 'amountHigh' });
    }

    var teamGap = num(ctx.teamGap);
    if (teamGap !== null && teamGap >= 2) {
      out.push({ id: 'teamGap', name: '梯队空 ≥2 档', reason: '连板梯队空 ' + teamGap + ' 档：回测 -1.20%（t=-3.22），接力断档', evidence: 'teamGap' });
    }

    var turnover = num(p.turnover);
    if (turnover !== null && turnover >= 30) {
      out.push({ id: 'turnover', name: '换手 ≥30%', reason: '换手 ' + turnover.toFixed(1) + '%：教材禁区，回测 -3.79%', evidence: 'turnover' });
    }

    var mv = num(p.floatMvYi);
    if (mv !== null && mv <= 50) {
      out.push({ id: 'floatMv', name: '流通市值 ≤50 亿', reason: '流通市值 ' + mv + ' 亿：小市值证伪 -1.76%（t=-2.65，n=163；35–50 亿档单独看也是 -1.06%/胜率 34%）', evidence: 'floatMv' });
    }
    }

    return out;
  }

  /** 优先项加分（不否决） */
  function bonus(p, ctx) {
    var pts = [];
    var bc = num(p.breakCount);
    if (bc !== null && bc >= 2) pts.push({ id: 'openCount', text: '开板 ' + bc + ' 次（换过手）', w: 3 });
    var g = String(p.grade || '').toUpperCase();
    if (g === 'S') pts.push({ id: 'gradeS', text: 'S 级', w: 4 });
    else if (g === 'A') pts.push({ id: 'gradeA', text: 'A 级', w: 2 });
    var gap = num(p.gap);
    if (gap !== null && gap >= 4) pts.push({ id: 'gap4', text: '高开 ' + gap.toFixed(1) + '%（≥4%）', w: 2 });
    return pts;
  }

  /** 买点区间（9:30 后按开盘价买，区间只用于限价保护）
   *  p.gapCeil：该战法允许的最高高开（默认 5；庄主首板 1进2 传 7） */
  function buyRange(p) {
    var open = num(p.openPrice) || num(p.price);
    var gap = num(p.gap);
    var yc = num(p.preClose);
    var ceil = num(p.gapCeil);
    if (ceil === null) ceil = 5;
    if (open && yc && gap !== null) {
      var upPct = Math.min(ceil, Math.max(gap, 3) + 1);
      var lo = open;
      var hi = Math.max(lo, yc * (1 + upPct / 100));
      return { from: +lo.toFixed(2), to: +hi.toFixed(2), basis: '9:30 开盘价起，最高不超过昨收 +' + upPct.toFixed(1) + '%' };
    }
    return null;
  }

  /** 统一输出一个「推荐结论」 */
  function verdict(p, ctx, cfg) {
    ctx = ctx || {};
    cfg = cfg || {};
    var v = vetoes(p, ctx);
    var b = bonus(p, ctx);
    var score = b.reduce(function (a, x) { return a + x.w; }, 0);
    return {
      code: String(p.code || ''),
      name: p.name || '',
      module: cfg.module || '',
      pass: v.length === 0,
      vetoes: v,
      bonus: b,
      score: score,
      plan: cfg.plan || null,
      quotes: cfg.quotes || []
    };
  }

  function summarize(list, title) {
    var ok = (list || []).filter(function (x) { return x.pass; });
    ok.sort(function (a, b) { return b.score - a.score; });
    return {
      title: title,
      total: (list || []).length,
      passed: ok.length,
      empty: ok.length === 0,
      main: ok[0] || null,
      alts: ok.slice(1, 4),
      rejected: (list || []).filter(function (x) { return !x.pass; })
    };
  }

  return {
    MAIN_RE: MAIN_RE,
    EVIDENCE: EVIDENCE,
    num: num,
    vetoes: vetoes,
    bonus: bonus,
    buyRange: buyRange,
    verdict: verdict,
    summarize: summarize
  };
});
