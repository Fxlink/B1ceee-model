/**
 * zhuangzhu.js —— 庄主战法单模块（UMD：浏览器 / Node 共用）
 *
 * 教材源（本地转写稿 data/教材提取/视频转写/）：
 *   庄主_集合竞价.md                    —— 9:20–9:25 量价真实；弱转强买单往上 1%–3%；超 5% 不接
 *   庄主_短线市场三大定律.md            —— 强者恒强 / 物极必反 / 能量传递
 *   庄主_龙头板块如何形成.md            —— 主线板块＝前 20 占 5 只 + 有连板梯队
 *   庄主_龙头低吸战法.md                —— 止损：收盘确认破支撑，无条件下一次开盘执行
 *   庄主_建立属于你的交易系统.md        —— 按能承担的风险倒推仓位与止损
 *
 * 与融合版（早盘追龙）的区别：这里只认庄主自己的竞价＋强者恒强口径，
 * 不掺周期女王的环境判断、不掺龙行刺的成交额带（成交额带只作底座否决，不做加分）。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./strategybase.js'));
  else root.ZHUANGZHU = factory(root.SB);
})(typeof self !== 'undefined' ? self : this, function (SB) {
  'use strict';

  var MODULE = 'zhuangzhu';
  var TITLE = '庄主战法';

  var QUOTES = {
    auction: { quote: '9:20-9:25 不可撤单，量价才真实；弱转强买单往上 1%-3%；超过 5% 不接（容易冲高回落），低于 3% 不接（资金不认可）。', src: '庄主《集合竞价》' },
    strong: { quote: '强者恒强——昨日身份决定今日溢价，2 板说明资金连续两日认可。', src: '庄主《短线市场三大定律》' },
    fade: { quote: '物极必反——高位板溢价不足即断板，连板越高越要提防兑现。', src: '庄主《短线市场三大定律》' },
    sector: { quote: '主线板块＝前 20 名里占 5 只以上，且有连板梯队（高标—中位—低位）。', src: '庄主《龙头板块如何形成》' },
    stop: { quote: '止损：收盘确认——全天无明显放量且破了支撑位，无条件执行纪律。', src: '庄主《龙头低吸战法》' }
  };

  function rules(p) {
    var fails = [];
    var gap = SB.num(p.gap);
    var lbc = SB.num(p.lbc);
    var score = SB.num(p.score);
    // 庄主教材是两个买点，高开上限不同：
    //   · 首板 1进2（lbc=1）《1 进 2》：今日高开 3–7% 接（5–7% 这一段是 1进2 的甜点，旧口径被 5% 卡掉了）
    //   · 连板弱转强（lbc≥2）《集合竞价》：超 5% 空间不够、容易冲高回落，只做 3–5%
    // 回测（server/eval_gap_lbc1.js，23627 笔）：首板 5–7% 胜率 46.6%/均值 −0.04%，优于 3–5% 的 45.1%/−0.24%；
    //   首板 8% 以上 44.1%/−1.42%（t=−6.62）；连板 3–5% 与 5–7% 互有胜负、样本小，维持教材 3–5%。
    var ceil = (lbc === 1) ? 7 : 5;
    if (gap === null) fails.push({ id: 'gap', name: '竞价高开', reason: '缺竞价高开幅度，9:20 后量价无法判' });
    else if (gap < 3) fails.push({ id: 'gap', name: '竞价高开不足', reason: '高开 ' + gap.toFixed(1) + '% 不足 3%：资金认可度不够，教材不接' });
    else if (gap > ceil) {
      fails.push({ id: 'gap', name: '竞价高开过高',
        reason: lbc === 1
          ? '高开 ' + gap.toFixed(1) + '% 超 7%：1进2 空间不够（回测 8% 以上 44.1%/−1.42%，t=−6.62），教材不接'
          : '高开 ' + gap.toFixed(1) + '% 超 5%：连板弱转强空间不够、容易冲高回落（教材《集合竞价》），不接' });
    }

    if (lbc === null) fails.push({ id: 'lbc', name: '昨日身份', reason: '缺连板数，强者恒强无法确认' });
    else if (lbc < 1) fails.push({ id: 'lbc', name: '昨日未涨停', reason: '昨日未涨停，非强者恒强口径' });
    else if (lbc >= 4) fails.push({ id: 'lbc', name: '高位板', reason: lbc + ' 板属高位：教材「物极必反、高位板溢价不足即断板」，不接' });

    if (score !== null && score < 60) {
      // 教材没给竞价评分的硬阈值，这里只作提示，不否决
      // （低分只意味着优先级靠后，最终由人工拍板）
    }

    return fails;
  }

  function plan(p, ctx) {
    var gap = SB.num(p.gap);
    var lbc = SB.num(p.lbc);
    var ceil = (lbc === 1) ? 7 : 5;
    return {
      buy: SB.buyRange(Object.assign({}, p, { gapCeil: ceil })) || { from: null, to: null, basis: '9:30 后按开盘价买，' + (lbc === 1 ? '高开 3–7%' : '高开 3–5%') + ' 区间内才动手' },
      stop: '收盘确认破买入日最低价 → 次日开盘无条件走（庄主：收盘确认止损）',
      positionPct: 30, // 庄主：按能承担的风险定仓位，默认单票 3 成
      sell: 'T+1，次日（D2）收盘卖；期间老龙头负反馈/被卡位则次日开盘走',
      sellDay: 'D2',
      note: gap !== null && gap > ceil - 0.5 ? '已接近 ' + ceil + '% 上限，冲高回落风险偏高，宁可少买' : null
    };
  }

  /** 单票判定 */
  function evaluate(p, ctx) {
    ctx = ctx || {};
    // 庄主本人怎么选就怎么选：不套账户安全线（成交额带/梯队/换手/市值），只留主板与一字买不到
    // gapCeil 随身位走：首板 1进2 放到 7%，连板弱转强仍是 5%（否则竞价引擎按 3–5% 标的 buyable=false 会误判成「一字买不到」）
    var lbc = SB.num(p.lbc);
    var loose = Object.assign({}, ctx, { looseSafety: true, gapCeil: (lbc === 1) ? 7 : 5 });
    var all = SB.vetoes(p, loose).concat(rules(p));
    var bonus = SB.bonus(p, ctx);
    return {
      code: String(p.code || ''),
      name: p.name || '',
      module: MODULE,
      title: TITLE,
      pass: all.length === 0,
      vetoes: all,
      bonus: bonus,
      score: bonus.reduce(function (a, x) { return a + x.w; }, 0),
      plan: plan(p, ctx),
      manual: [{ id: 'sector', text: '板块主线已由系统按同花顺官方概念板块「前 20 占 ≥5 只 + 梯队三层」判读，板块名与同花顺 App 一致，复核一眼即可：' + QUOTES.sector.quote }],
      quotes: Object.keys(QUOTES)
    };
  }

  /** 出名单：按教材顺序只给 1 只主买，其余达标票进备选 */
  function pick(picks, ctx) {
    var list = (picks || []).map(function (p) { return evaluate(p, ctx); });
    var sum = SB.summarize(list, TITLE);
    sum.module = MODULE;
    sum.quotes = QUOTES;
    // 休市日/竞价未出时 ctx.dayWord＝「上一交易日 12-11 」，文案里不能再写「今天」
    var dayw = (ctx && ctx.dayWord) || '今天';
    sum.conclusion = sum.empty
      ? { text: dayw + '庄主口径没有可买的票', reason: (function () {
          var mine = ['gap', 'lbc'];
          var hit = null;
          (sum.rejected || []).forEach(function (v) {
            if (hit) return;
            var f = (v.vetoes || []).filter(function (x) { return mine.indexOf(x.id) >= 0; });
            if (f.length) hit = f[0];
          });
          return (hit && hit.reason) || '全部未过门槛';
        })() }
      : { text: '庄主口径' + dayw + '出 ' + (sum.main.name || sum.main.code) + ' 一只主买', reason: '竞价高开落在 3–5%、昨日涨停且非高位板' };
    return sum;
  }

  return { MODULE: MODULE, TITLE: TITLE, QUOTES: QUOTES, rules: rules, plan: plan, evaluate: evaluate, pick: pick };
});
