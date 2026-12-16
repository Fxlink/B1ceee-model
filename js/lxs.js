/**
 * lxs.js —— 龙行刺战法单模块（UMD：浏览器 / Node 共用）
 *
 * 教材源：
 *   龙行刺_1期第05课龙头的本质            —— 六条选股硬标准
 *   龙行刺_1期第07课如何选股做好次日推演  —— 选股漏斗（价格/市值/量能）；一进二＝放量加速板
 *   龙行刺_1期第09课正确的大局观推演      —— 四条选股硬规则、5 进 6 压制位
 *   龙行刺_2期第01课体系的总结            —— 终极周期 ABCD、连板高度与接力
 *   龙虎榜游资掘金·佛山低位首板          —— 固定止损 4%、T+1 卖出
 *
 * 口径（教材 + 本机回测）：
 *   · 主轨：昨日首板（lbc=1）→ 今日 1 进 2；2 板/3 板不做（2 进 3 回测 −1.97%）
 *   · 强中强支路：≥4 板高标单列（回测 +1.76%/n=22、组合后 +2.92%/n=13，样本小只做提示）
 *   · 成交额 5–20 亿、市值 >35 亿：底座否决
 *   · 止损 4%，T+1 次日卖出
 *
 * 与融合版的区别：不看竞价评分档位，不看周期阶段；只做「板阶 + 量能 + 市值」这条教材主线。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./strategybase.js'));
  else root.LXS = factory(root.SB);
})(typeof self !== 'undefined' ? self : this, function (SB) {
  'use strict';

  var MODULE = 'lxs';
  var TITLE = '龙行刺战法';

  var QUOTES = {
    ladder: { quote: '一进二是放量加速板，是确定性最高的一段；再往上每加一板，对手盘就换一批人。', src: '龙行刺《如何选股做好次日推演》' },
    amount: { quote: '量能不能造假——成交额不够的票，拉起来没人接。', src: '龙行刺《选股漏斗》' },
    mv: { quote: '流通市值太小的票，一点资金就能拉飞，也一点资金就能砸死。', src: '龙行刺《龙头的本质》' },
    stop: { quote: '固定止损 4%，T+1 卖出，不扛单。', src: '龙虎榜游资掘金·佛山低位首板' },
    space: { quote: '5 进 6 是压制位，高度到了这里要防兑现。', src: '龙行刺《大局观推演》' }
  };

  function own(p) {
    var fails = [];
    // 量能与市值：龙行刺教材原文（成交额 5–20 亿、流通市值 >35 亿），保留
    var amt = SB.num(p.amountYi);
    if (amt === null) {
      fails.push({ id: 'amountUnknown', name: '成交额', reason: '缺昨日成交额，教材「5–20 亿」无法确认' });
    } else if (amt < 5) {
      fails.push({ id: 'amountLow', name: '成交额 <5 亿', reason: '成交额 ' + amt.toFixed(1) + ' 亿：教材只做 5–20 亿，量不够拉起来没人接' });
    } else if (amt > 20) {
      fails.push({ id: 'amountHigh', name: '成交额 >20 亿', reason: '成交额 ' + amt.toFixed(1) + ' 亿：体量过大，教材不接' });
    }
    var mv = SB.num(p.floatMvYi);
    if (mv !== null && mv <= 35) {
      fails.push({ id: 'floatMv', name: '流通市值 ≤35 亿', reason: '流通市值 ' + mv + ' 亿：太小，一点资金就能砸死（教材 >35 亿）' });
    }
    var lbc = SB.num(p.lbc);
    if (lbc === null) {
      fails.push({ id: 'lbc', name: '板阶', reason: '缺连板数，板阶无法确认' });
    } else if (lbc === 1) {
      // 主轨：昨日首板 → 今日 1 进 2
    } else if (lbc === 2 || lbc === 3) {
      fails.push({ id: 'ladder', name: '板阶不做', reason: lbc + ' 板（' + lbc + ' 进 ' + (lbc + 1) + '）：回测 ' + (lbc === 2 ? '−1.97%' : '−1.92%') + '，教材不做这一段' });
    } else if (lbc >= 4) {
      fails.push({ id: 'strongBranch', name: '强中强支路', reason: lbc + ' 板高标：只进「强中强」支路，不进主轨' });
    }
    return fails;
  }

  function plan(p) {
    // 买一「竞价弱转强」：教材只写高开 3% 以上，上界按回测收到 7%（8% 以上 44.1%/−1.42%，t=−6.62）。
    // 高开 >7% 不按竞价追，改走教材买三「回封」：等涨停打开后再封回，以涨停价成交。
    var gap = SB.num(p.gap);
    var lim = SB.num(p.limitUp);
    if (gap !== null && gap > 7 && lim) {
      return {
        buy: { from: lim, to: lim, basis: '高开 ' + gap.toFixed(1) + '% 超 7%：买一不追，改走买三·回封（涨停打开后再封回，以涨停价 ' + lim + ' 成交）' },
        stop: '固定 4% 止损，次日开盘无条件走（龙行刺：不扛单）',
        positionPct: 30,
        sell: 'T+1，次日（D2）收盘卖',
        sellDay: 'D2',
        note: '买一不成立（高开超 7%），只等回封；回封未出现则今日不做'
      };
    }
    return {
      buy: SB.buyRange(Object.assign({}, p, { gapCeil: 7 })) || { from: null, to: null, basis: '9:30 后按开盘价买，放量加速才动手（高开 3–7%）' },
      stop: '固定 4% 止损，次日开盘无条件走（龙行刺：不扛单）',
      positionPct: 30,
      sell: 'T+1，次日（D2）收盘卖',
      sellDay: 'D2',
      note: '高度到 5 进 6 要防兑现'
    };
  }

  function evaluate(p, ctx) {
    ctx = ctx || {};
    var all = SB.vetoes(p, Object.assign({}, ctx, { looseSafety: true, gapCeil: 7 })).concat(own(p));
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
      plan: plan(p),
      manual: [{ id: 'aesthetic', text: '辨识度 / 题材级别 / 形态美感无量化数据，只提示不拦（R34 审美三滤）' }],
      quotes: Object.keys(QUOTES)
    };
  }

  // 底座否决（不含板阶）：板阶规则在主轨（1 进 2）与龙头优先两套口径里分别判断。
  function baseVetoes(p, ctx) {
    return SB.vetoes(p, Object.assign({}, ctx, { looseSafety: true, gapCeil: 7 }))
      .concat(own(p).filter(function (x) {
        return ['amountUnknown', 'amountLow', 'amountHigh', 'floatMv'].indexOf(x.id) >= 0;
      }));
  }

  // 龙头优先口径下的判定对象：绕过「2/3 板不做、≥4 板只进强中强支路」的板阶否决，
  // 但底座（主板/一字/成交额/市值/梯队/换手）照旧否决；一字买不到同样不成立。
  function leaderVerdict(p, ctx) {
    var veto = baseVetoes(p, ctx);
    var bonus = SB.bonus(p, ctx);
    return {
      code: String(p.code || ''),
      name: p.name || '',
      module: MODULE,
      title: TITLE,
      pass: veto.length === 0 && p.buyable !== false,
      vetoes: veto,
      bonus: bonus,
      score: bonus.reduce(function (a, x) { return a + x.w; }, 0),
      plan: plan(p),
      manual: [{ id: 'aesthetic', text: '辨识度 / 题材级别 / 形态美感无量化数据，只提示不拦（R34 审美三滤）' }],
      quotes: Object.keys(QUOTES),
      leaderMain: true
    };
  }

  /** 主轨出 1 只，强中强支路单列 */
  function pick(picks, ctx) {
    var list = (picks || []).map(function (p) { return evaluate(p, ctx); });
    var sum = SB.summarize(list, TITLE);
    sum.module = MODULE;
    sum.quotes = QUOTES;

    // 强中强支路：≥4 板 + 底座全过（成交额带、市值、梯队、换手）
    var strong = list.filter(function (v) {
      var src = (picks || []).find(function (p) { return String(p.code) === v.code; });
      var lbc = src ? SB.num(src.lbc) : null;
      return lbc >= 4 && SB.vetoes(src, Object.assign({}, ctx, { looseSafety: true })).length === 0;
    });
    sum.strong = strong;

    var phase = (ctx && ctx.lxsCycle && ctx.lxsCycle.phase) || null;

    // 核心龙头定位：优先周期判定的领涨；取不到再取池内最高板（≥3 板）。
    var leaderRef = (ctx && ctx.lxsCycle && ctx.lxsCycle.metrics && ctx.lxsCycle.metrics.leader)
      || (ctx && ctx.leader) || null;
    var leaderP = null;
    if (leaderRef && leaderRef.code) {
      leaderP = (picks || []).find(function (p) { return String(p.code) === String(leaderRef.code); }) || null;
    }
    if (!leaderP) {
      var arr = (picks || []).slice().sort(function (a, b) { return SB.num(b.lbc) - SB.num(a.lbc); });
      var top = arr.length ? SB.num(arr[0].lbc) : null;
      if (top != null && top >= 3) leaderP = arr[0];
    }

    // 教材建议卡（确认/加速/高潮都出；高潮只讲首阴反包，不新开龙头仓）。
    var leaderHint = null;
    if ((phase === 'confirm' || phase === 'accelerate' || phase === 'climax') && leaderP) {
      var base = baseVetoes(leaderP, ctx);
      leaderHint = {
        code: String(leaderP.code || ''), name: leaderP.name || '', lbc: SB.num(leaderP.lbc),
        buyable: leaderP.buyable !== false,
        safe: base.length === 0,
        veto: base.map(function (x) { return x.reason; }),
        phase: phase,
        text: phase === 'climax'
          ? '教材：高潮当天先清掉非龙头后排，龙头只做「首阴反包」——①题材空间大、同题材还在冒首板二板；②赚钱效应正在高潮、龙头辨识度足够。两条不同时满足就不接。'
          : '教材：主线确认后优先直接上核心龙头，不要因为「涨太多」去做低位小弟（龙头一字买不到才退到同题材首板/二板，1–2 成）。'
      };
    }

    // 主轨默认结论（1 进 2）。
    sum.conclusion = sum.empty
      ? { text: ((ctx && ctx.dayWord) || '今天') + '龙行刺口径没有合格标的', reason: (function () {
          var mine = ['lbc', 'amountLow', 'amountHigh', 'amountUnknown', 'floatMv', 'strongBranch'];
          var hit = null;
          (sum.rejected || []).forEach(function (v) {
            if (hit) return;
            var f = (v.vetoes || []).filter(function (x) { return mine.indexOf(x.id) >= 0; });
            if (f.length) hit = f[0];
          });
          return (hit && hit.reason) || '全部未过板阶与量能门槛';
        })() }
      : { text: '龙行刺口径' + ((ctx && ctx.dayWord) || '今天') + '打 ' + (sum.main.name || sum.main.code) + '（首板进 1 进 2）', reason: '昨日首板 + 成交额 5–20 亿 + 市值 >35 亿' };

    // 教材龙头优先（确认/加速期）：核心龙头底座合格且买得到 → 龙头作主买；
    // 龙头买不到 / 底座卡住 / 无龙头 → 回退主轨 1 进 2。高潮期不新开龙头仓，维持提示卡。
    if ((phase === 'confirm' || phase === 'accelerate') && leaderP) {
      var lv = leaderVerdict(leaderP, ctx);
      if (lv.pass) {
        var fallback = (sum.main ? [sum.main].concat(sum.alts || []) : []).filter(function (x) {
          return String(x.code) !== String(lv.code);
        });
        sum.main = lv;
        sum.alts = fallback.slice(0, 3);
        sum.rejected = (sum.rejected || []).filter(function (x) { return String(x.code) !== String(lv.code); });
        sum.leaderMain = true;
        sum.conclusion = {
          text: '龙行刺口径' + ((ctx && ctx.dayWord) || '今天') + '主买核心龙头 ' + (lv.name || lv.code) + '（' + SB.num(leaderP.lbc) + ' 板）',
          reason: phase === 'confirm'
            ? '确认期优先直接上核心龙头；龙头一字买不到才退同题材首板/二板'
            : '加速期龙头继续晋级、赚钱效应扩散，跟随核心龙头'
        };
      } else {
        sum.leaderMain = false;
      }
    }

    sum.leaderHint = leaderHint;
    return sum;
  }

  return { MODULE: MODULE, TITLE: TITLE, QUOTES: QUOTES, own: own, evaluate: evaluate, pick: pick, plan: plan };
});
