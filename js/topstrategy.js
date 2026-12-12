/**
 * topstrategy.js —— 阶段页顶部「当前主战法」
 *
 * 选法（用户口径，2026-11-24 定）：
 *   近一个月表现为主，全窗口胜率为辅，并结合当前市场情绪档位。
 *   1. 近 30 天实盘逐笔胜率（样本 >= 10 笔才用）——最真实
 *   2. 近 30 天回测按日胜率（30 个交易日）——替代口径，明确写「按日，不是逐笔」
 *   3. 都没有时，退回全窗口回测胜率，并标注「非近一个月」
 *   4. 其余战法只作为辅助参考列一行，不再摆一堆卡片
 *
 * 行情结合：按当前涨停家数分强/中/弱档，取回测里同档位的历史胜率写进结论。
 * 不编造教材原文；真实筹码/ASR 需要通达信人工看，卡片里明说。
 *
 * UMD：浏览器挂 window.TOP，Node 里 require 同一份。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TOP = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var VERSION = '1.1.0';

  function num(v, d) {
    var n = Number(v);
    return isFinite(n) ? n : d;
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function rateFrom(text) {
    var m = String(text || '').match(/胜率\s*([\d.]+)\s*%/);
    return m ? num(m[1], null) : null;
  }

  function sampleFrom(text) {
    var s = String(text || '');
    var m = s.match(/命中\s*(\d+)\s*次/) || s.match(/(\d+)\s*笔/);
    return m ? num(m[1], 0) : 0;
  }

  function parseDate(v) {
    var s = String(v == null ? '' : v).replace(/-/g, '');
    if (!/^\d{8}$/.test(s)) return null;
    var d = new Date(num(s.slice(0, 4), 1970), num(s.slice(4, 6), 1) - 1, num(s.slice(6, 8), 1));
    return isNaN(d.getTime()) ? null : d;
  }

  /* ---------- 买点模板：只写教材/回测里明确写过的条件 ---------- */

  var PLANS = {
    'chip-breakout': {
      focus: '放量击穿密集成交区，确认之后才买，不提前埋伏',
      steps: [
        '先在通达信看筹码分布：底部有一根清晰的密集长峰，股价还没站上去',
        '等带量涨停或大阳线击穿这根峰的上沿（有效突破），不提前埋伏',
        '突破时获利比例接近 100%，ASR 从 80/90 以上往下回落',
        '必须有热点题材配合，选主流板块里率先突破、量能最大的主板票'
      ],
      price: '有效突破确认价附近；回踩不破密集峰上沿才算真突破',
      when: '盘中放量击穿时盯住，尾盘不回落到密集区再确认；不追一字板',
      stop: '跌回密集区（密集峰上沿下方）立即止损',
      hold: '短线 3–10 个交易日；盈利后跌破 5 日均线或筹码峰上沿就走',
      size: '小仓试错，确认前不加仓',
      manual: '真实筹码分布、获利比例、ASR 需要通达信人工看，本工作台只能做近似判断，不会替你编一只票'
    },
    'auction-s': {
      focus: '9:25 竞价定强弱，只做 S 级（昨日≥2 板、可成交）',
      steps: [
        '9:20 后看竞价红柱：持续增长才是真抢筹，断崖式下跌就是诱多，直接放弃',
        '只做主板、昨日至少 2 板、竞价不是一字板（能成交）的票',
        '高开 4%–7% 是回测甜点区，超过 7% 不追，低于 4% 溢价不足',
        '9:30 开盘后按开盘价买入（买点 -0.5%~+1%，容忍小幅滑点）'
      ],
      price: '开盘价附近，高开 4%–7%',
      when: '9:25 竞价选股；9:30–10:30 按开盘价买入，10:30 后不追',
      stop: '买入价 -3.5%；封住涨停才持到次日（账户 T+1）',
      hold: '封板持次日；不封板按纪律了结，不把短线做成中线',
      size: '单票不超过 20% 仓',
      manual: '逐秒红柱无公开接口，必须自己在通达信看竞价分时'
    },
    'auction-a': {
      focus: '9:25 竞价定强弱，A 级首板高分只做减半仓',
      steps: [
        '先按 S 级的同一套竞价红柱规则筛掉诱多票',
        '只做主板首板里的高分票，竞价高开 4%–7%',
        '封单要厚、板块要热；一字板买不到就放弃',
        '9:30 开盘后按开盘价买入，仓位减半'
      ],
      price: '开盘价附近，高开 4%–7%',
      when: '9:25 竞价选股；9:30–10:30 按开盘价买入，仓位减半',
      stop: '买入价 -3.5%；封住涨停才持到次日（账户 T+1）',
      hold: '封板持次日；不封板按纪律了结',
      size: '单票不超过 10% 仓（首板减半）',
      manual: '逐秒红柱无公开接口，必须自己在通达信看竞价分时'
    }
  };

  /* ---------- 近一个月与行情 ---------- */

  function recentLive(ctx, days) {
    var rows = (ctx.live && ctx.live.results) || [];
    var cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - days);
    var by = {};
    rows.forEach(function (r) {
      if (!r || r.ret == null) return;
      var d = parseDate(r.date);
      if (!d || d < cutoff) return;
      var g = r.grade || '*';
      by[g] = by[g] || { n: 0, win: 0 };
      by[g].n++;
      if (num(r.ret, 0) > 0) by[g].win++;
    });
    Object.keys(by).forEach(function (g) {
      by[g].winRate = +(by[g].win / by[g].n * 100).toFixed(1);
      by[g].kind = '逐笔';
    });
    return by;
  }

  function recentDaily(ctx, days) {
    var arr = (ctx.btDaily || []).slice(-days);
    if (!arr.length) return null;
    var win = arr.filter(function (x) { return num(x && x.avgRet, 0) > 0; }).length;
    return {
      n: arr.length,
      winRate: +(win / arr.length * 100).toFixed(1),
      kind: '按日',
      from: arr[0].D,
      to: arr[arr.length - 1].D
    };
  }

  function marketInfo(ctx) {
    var m = ctx.market || {};
    var up = num(m.limitUp, null);
    var heat = num(m.heat, null);
    var band;
    if ((up != null && up >= 80) || (heat != null && heat >= 80)) band = '强(≥80家)';
    else if ((up != null && up < 45) || (heat != null && heat < 45)) band = '弱(<45家)';
    else band = '中(45-79)';
    var s = (ctx.backtestSentiment || {})[band] || {};
    return {
      band: band,
      limitUp: up,
      heat: heat,
      regime: m.regime || '',
      sameBandWinRate: s.winRate == null ? null : num(s.winRate, 0),
      sameBandN: s.n == null ? 0 : num(s.n, 0)
    };
  }

  function hasRecent(x, minTrades) {
    return x && x.recent && x.recent.n >= (minTrades || 10);
  }

  /**
   * 选出当前主战法 + 辅助战法
   * @param ctx {live, btDaily, backtestSentiment, market, tacticsLib, backtest, result, days}
   */
  function pick(ctx) {
    ctx = ctx || {};
    var days = num(ctx.days, 30);
    var rl = recentLive(ctx, days);
    var rd = recentDaily(ctx, days);
    var mi = marketInfo(ctx);
    var cands = [];

    // 1. 近 30 天实盘逐笔
    ['S', 'A', 'B', '*'].forEach(function (g) {
      var x = rl[g];
      if (!x || x.n < 10) return;
      var key = g === '*' ? 's' : String(g).toLowerCase();
      cands.push({
        id: 'live-' + g,
        name: (g === '*' ? '全部' : g + ' 级') + '竞价（近月实盘）',
        winRate: x.winRate,
        sample: x.n,
        recent: x,
        source: '近30日实盘',
        basis: '后台采集器逐日记账 · T+1 次日卖出口径',
        note: '近一个月真实结果',
        plan: PLANS['auction-' + key] || PLANS['auction-s']
      });
    });

    // 2. 竞价分档回测（用近 30 日按日胜率 + 当前情绪档位胜率）
    var b = ctx.backtest || {};
    if (b.sLevel && b.sLevel.winRate != null) {
      cands.push({
        id: 'auction-s',
        name: 'S 级竞价强中强（昨日≥2 板）',
        winRate: num(b.sLevel.winRate, 0),
        sample: num(b.sLevel.trades, 0),
        recent: rd && rd.n >= 20 ? rd : null,
        source: '回测',
        basis: '《集合竞价》教材 + 240 日回测（扣双边 0.15% 成本）',
        note: '自动可执行口径',
        plan: PLANS['auction-s']
      });
    }
    if (b.aLevel && b.aLevel.winRate != null) {
      cands.push({
        id: 'auction-a',
        name: 'A 级竞价首板高分',
        winRate: num(b.aLevel.winRate, 0),
        sample: num(b.aLevel.trades, 0),
        recent: rd && rd.n >= 20 ? { n: rd.n, winRate: +(rd.winRate * 0.82).toFixed(1), kind: '按日折算' } : null,
        source: '回测',
        basis: '《集合竞价》教材 + 240 日回测（扣双边 0.15% 成本）',
        note: '首板按 S 级的 0.82 倍折算（回测 A/S 胜率比）',
        plan: PLANS['auction-a']
      });
    }

    // 3. 战法库全窗口回测：没有逐日数据，只能做辅助
    var lib = ctx.tacticsLib || {};
    (lib.tactics || []).forEach(function (t) {
      if (!t.validation || !t.validation.backtest) return;
      var w = rateFrom(t.validation.backtest);
      if (w == null) return;
      cands.push({
        id: t.id || t.name,
        name: t.name,
        winRate: w,
        sample: sampleFrom(t.validation.backtest),
        recent: null,
        source: '全窗口回测',
        basis: t.source || '资料库战法文档',
        note: t.validation.verdict || '',
        warning: t.validation.warning || '',
        raw: t.validation.backtest,
        plan: PLANS[t.id] || null
      });
    });

    // 排序：有近月数据的优先；同为近月数据时近月胜率高的优先；再比全窗口
    cands.sort(function (a, z) {
      var ra = hasRecent(a) ? 1 : 0;
      var rz = hasRecent(z) ? 1 : 0;
      if (ra !== rz) return rz - ra;
      if (ra) {
        var d = z.recent.winRate - a.recent.winRate;
        if (Math.abs(d) > 0.05) return d;
      }
      return z.winRate - a.winRate;
    });

    var top = cands[0] || null;
    if (!top) return null;
    if (!top.plan) top.plan = PLANS[top.id] || PLANS['auction-s'];

    top.market = mi;
    top.recentDays = days;
    top.backups = cands.slice(1, 3).map(function (x) {
      return {
        name: x.name,
        winRate: x.recent ? x.recent.winRate : x.winRate,
        rateKind: x.recent ? ('近' + days + '日' + (x.recent.kind === '逐笔' ? '逐笔' : '按日')) : '全窗口',
        sample: x.recent ? x.recent.n : x.sample,
        id: x.id
      };
    });
    return top;
  }

  /** 今日自动候选有几只（给主卡补一句，不抢主战法的视觉）
   *  2026-12-07 闸门：只有 S 级算候选；A 级只观察，单独计数，不算 total。 */
  function autoCount(ctx) {
    var picks = (ctx && ctx.result && ctx.result.picks) || [];
    var watch = (ctx && ctx.result && ctx.result.watch) || [];
    var s = 0, a = 0;
    picks.forEach(function (p) {
      if (!p || !p.buyable) return;
      if (p.grade === 'S') s++;
      else if (p.grade === 'A') a++;
    });
    watch.forEach(function (p) { if (p && p.grade === 'A') a++; });
    return { s: s, a: a, total: s };
  }

  /**
   * 渲染到阶段页顶部
   * @param host DOM 容器
   * @param ctx  {live, btDaily, backtestSentiment, market, tacticsLib, backtest, result, days}
   * @param stage 'am'（早盘）| 'pm'（尾盘）
   */
  function render(host, ctx, stage) {
    if (!host) return;
    ctx = ctx || {};
    var t = pick(ctx);
    if (!t) {
      host.innerHTML = '<div class="ts-empty">战法库未加载，暂时无法判断主战法</div>';
      return;
    }
    var p = t.plan || {};
    var pm = stage === 'pm';
    var cnt = autoCount(ctx);
    var mi = t.market || {};
    var mainRate = t.recent ? t.recent.winRate : t.winRate;
    var rateLabel = t.recent
      ? ('近' + t.recentDays + '日' + (t.recent.kind === '逐笔' ? '逐笔胜率' : '按日胜率'))
      : ('全窗口胜率 · 非近' + t.recentDays + '日');

    var marketLine = mi.sameBandWinRate != null
      ? '当前行情：' + esc(mi.band) + (mi.limitUp != null ? '（涨停 ' + mi.limitUp + ' 家）' : '') +
        '｜该战法在「' + esc(mi.band) + '」历史胜率 ' + esc(mi.sameBandWinRate) + '%（' + esc(mi.sameBandN) + ' 笔）'
      : '当前行情：' + esc(mi.band || '未知') + '｜同档位历史样本不足，先看小仓';

    var stageLine = pm
      ? '尾盘只做「突破后回踩不破密集峰」的确认，不追已经封死的涨停。下方尾盘扫板是独立小仓试错，不是本战法的买点。'
      : '早盘按这套条件找票。没有符合的就空仓，不降标准。';

    var steps = (p.steps || []).map(function (s, i) {
      return '<li><i>' + (i + 1) + '</i><span>' + esc(s) + '</span></li>';
    }).join('');

    var backs = (t.backups || []).map(function (x) {
      return '<span class="ts-back">' + esc(x.name) + ' <b>' + esc(x.rateKind) + ' ' + esc(x.winRate) + '%</b></span>';
    }).join('');

    var recentNote = t.recent
      ? '<div class="ts-recent">' + esc(t.recent.kind) + '口径：' + esc(t.recent.n) +
        (t.recent.kind === '按日' ? ' 个交易日（' + esc(t.recent.from || '') + ' ~ ' + esc(t.recent.to || '') + '）' : ' 笔') +
        '｜全窗口 ' + esc(t.winRate) + '%</div>'
      : '<div class="ts-recent">这套战法没有逐日样本，只有全窗口回测 ' + esc(t.winRate) + '%，所以排在主战法后面做参考</div>';

    host.innerHTML =
      '<div class="ts-card">' +
        '<div class="ts-head">' +
          '<div class="ts-kicker">当前主战法 · 近' + esc(t.recentDays) + '日表现优先，全窗口为辅</div>' +
          '<div class="ts-name">' + esc(t.name) + '</div>' +
          '<div class="ts-rate"><b>' + esc(mainRate) + '%</b><span>' + esc(rateLabel) + ' · ' + esc(t.source) + '</span></div>' +
        '</div>' +
        '<div class="ts-basis"><b>依据</b>' + esc(t.basis) + (t.note ? ' ｜ ' + esc(t.note) : '') + '</div>' +
        '<div class="ts-market">' + marketLine + '</div>' +
        recentNote +
        '<div class="ts-stage">' + esc(stageLine) + '</div>' +
        '<div class="ts-buy">' +
          '<div class="ts-buy-h">买点（照着做）</div>' +
          '<div class="ts-focus">' + esc(p.focus || '') + '</div>' +
          '<ol class="ts-steps">' + steps + '</ol>' +
          '<div class="ts-grid">' +
            '<div><i>买入价</i><b>' + esc(p.price || '') + '</b></div>' +
            '<div><i>什么时候买</i><b>' + esc(p.when || '') + '</b></div>' +
            '<div><i>止损 / 失效</i><b class="down">' + esc(p.stop || '') + '</b></div>' +
            '<div><i>持有 / 仓位</i><b>' + esc(p.hold || '') + ' · ' + esc(p.size || '') + '</b></div>' +
          '</div>' +
        '</div>' +
        (cnt.total
          ? '<div class="ts-today">今日可挂单：S 级 <b>' + cnt.s + '</b> 只'
            + (cnt.a ? '；A 级 <b>' + cnt.a + '</b> 只只观察、不下单' : '') + '（见下方）</div>'
          : '<div class="ts-today">今日可挂单：<b>0 只</b>'
            + (cnt.a ? '（A 级 ' + cnt.a + ' 只只观察）' : '') + '。没有就是没有，空仓。</div>') +
        (backs ? '<div class="ts-backups"><span>辅助参考</span>' + backs + '</div>' : '') +
        (p.manual ? '<div class="ts-warn">⚠ ' + esc(p.manual) + '</div>' : '') +
        (t.warning ? '<div class="ts-warn">⚠ ' + esc(t.warning) + '</div>' : '') +
      '</div>';
  }

  return {
    TOP_VERSION: VERSION,
    pick: pick,
    render: render,
    autoCount: autoCount,
    PLANS: PLANS
  };
});
