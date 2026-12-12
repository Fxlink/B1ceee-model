/**
 * watchline.js —— 9:15–9:25 集合竞价观察盘（UMD，浏览器 / Node 共用）
 *
 * 用户 2026-11-26 的早盘流程定稿：
 *   1. 9:15 竞价开始 → 实时观察主板候选票，分「可买入票」和「观察票」两栏
 *   2. 9:24:40 竞价定案 → 锁定当日买入清单（见 renderAuctionOrder + lockSnapshot；实际 9:30 开盘后买入）
 *   3. 9:25 之后 → 触发式观察清单与实时状态，归 js/morning.js 管
 *
 * 观察票从哪来：/api/auction 的候选池（昨日涨停池 + 昨日炸板池 + 自选/持仓），
 *   9:15 起 index 里的 aucPrice 就是集合竞价参考价，随实时行情每 10 秒更新。
 *
 * 「可买入票」口径与竞价挂单执行器完全同一套：AO.judge(p).act === 'order'
 *   （主板 + 昨日首板涨停 + 评分≥82 + 高开 4%~7% + 可成交）。
 *   观察票 = 主板且评级 S/A/B/C 但未达执行口径——写明「现在为什么不能买」。
 *   其余（非主板、D 级回避）收进折叠，不占屏幕。
 *
 * 时段依据（教材《集合竞价》，与 js/buypoint.js 同源）：
 *   9:15–9:20 可撤单，主力会挂假单诱多诱空 → 只看不动；
 *   9:20–9:25 不可撤单，量价才真实 → 观察盘进入「可信」阶段；
 *   9:24:40–9:25 竞价定案 → 提示按挂单卡确认买点，9:30 开盘后执行（用户做不到 9:25 撮合）。
 *
 * 锁单：WL.lockSnapshot(plan, now) 生成当日选股快照（含时间戳，9:30 才按开盘价买入），
 *   由 app.js 在 9:24:40 后自动 / 手动落到服务端 data/live/morning/YYYY-MM-DD.json 的
 *   lock 字段（见 tdx_bridge.py 的 /api/morning/lock）。锁定后页面不再重算挂单清单。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(
    require('./auction_order.js'), require('./board.js'));
  else root.WL = factory(root.AO, root.BOARD);
})(typeof self !== 'undefined' ? self : this, function (AO, BOARD) {
  'use strict';

  function num(v, fb) { return (v == null || v === '' || isNaN(v) || !isFinite(v)) ? fb : Number(v); }
  function r2(v) { return v == null || !isFinite(v) ? null : +Number(v).toFixed(2); }
  function hms(d) {
    var t = d || new Date();
    return t.getHours() * 10000 + t.getMinutes() * 100 + t.getSeconds();
  }
  function hhmm(d) {
    var t = d || new Date();
    return String(t.getHours()).padStart(2, '0') + ':' + String(t.getMinutes()).padStart(2, '0') + ':' + String(t.getSeconds()).padStart(2, '0');
  }
  function isMain(code) {
    if (BOARD && BOARD.isMain) return BOARD.isMain(code);
    return AO ? AO.isMain(code) : true;
  }

  /** 9:15–9:25 的细粒度时段（9:25 之后交给 js/morning.js） */
  function phase(now) {
    var t = now || new Date();
    var day = t.getDay();
    var s = hms(t);
    if (day === 0 || day === 6) return { key: 'holiday', label: '周末休市', live: false,
      hint: '下一个交易日 9:15 竞价开始后这里亮起来' };
    if (s < 91500) return { key: 'pre', label: '盘前', live: false,
      hint: '9:15 集合竞价开始后，这里实时显示观察票与可买入票' };
    if (s < 92000) return { key: 'auction_open', label: '9:15–9:20 竞价可撤单', live: true,
      hint: '可撤单阶段的竞价会有假单（诱多诱空），这里只看不动——《集合竞价》',
      warning: '⚠ 9:15–9:20 主力可以撤单演戏：高开可能是假、低开也可能是假。只观察，不下任何结论。' };
    if (s < 92440) return { key: 'auction_locked', label: '9:20–9:24 竞价锁单中', live: true,
      hint: '9:20 后不可撤单，量价才真实；可买入票此时基本定型——《集合竞价》' };
    if (s < 92600) return { key: 'order', label: '9:24:40–9:25 竞价定案', live: true,
      hint: '9:25 竞价即将出结果（选股用），买入清单马上锁定；实际买入等 9:30 开盘',
      warning: '⏰ 竞价即将定案：按下方「竞价挂单一笔」卡确认买点与股数，9:30 开盘后执行（做不到 9:25 撮合）。' };
    return { key: 'post', label: '9:25 竞价已定', live: true,
      hint: '买入清单已锁定；9:30 开盘后全天（至 14:57）符合条件即买，14:57 后停止开新仓' };
  }

  /**
   * 观察盘：把竞价结果分类成 可买入 / 观察 / 其他。
   * result: AUCTION.build 结果；quotes: /api/quotes 实时报价；ctx: {now}
   * 返回 {phase, orders, watch, excluded, updatedAt}
   */
  function observe(result, quotes, ctx) {
    ctx = ctx || {};
    var ph = phase(ctx.now || new Date());
    var q = quotes || {};
    var orders = [], watch = [], excluded = [];

    var picks = (result && (result.picks || []).concat(result.watch || []).concat(result.drops || [])) || [];
    picks.forEach(function (p) {
      if (!p || !p.code) return;
      var judge = AO ? AO.judge(p, {}) : null;
      var quote = q[p.code] || null;
      var pre = num(p.preClose, 0);
      var livePx = quote ? num(quote.price, 0) : 0;
      var px = livePx > 0 ? livePx : num(p.aucPrice, 0);
      var gapLive = pre > 0 && px > 0 ? (px / pre - 1) * 100 : num(p.gap, null);

      var item = {
        code: p.code, name: p.name, grade: p.grade, score: p.score,
        label: p.label || '', ystatus: p.ystatus, lbc: num(p.lbc, 0),
        aucPrice: num(p.aucPrice, null), preClose: pre || null,
        lu: num(p.limitUp != null ? p.limitUp : p.lu, null),
        gap: num(p.gap, null), amRatio: num(p.amRatio, null),
        // 实时覆盖：现价（竞价阶段=参考价）、相对昨收的实时高开幅度
        price: livePx > 0 ? r2(livePx) : null,
        gapLive: gapLive == null ? null : +gapLive.toFixed(2),
        quoteTime: quote ? (quote.time || null) : null,
        orderPrice: judge && judge.act === 'order' ? judge.orderPrice : null,
        reason: null
      };

      if (judge && judge.act === 'order') {
        item.kind = 'order';
        item.reason = judge.why;
        orders.push(item);
        return;
      }
      if (!isMain(p.code)) {
        item.kind = 'excluded';
        item.reason = '非主板（' + (BOARD && BOARD.boardName ? BOARD.boardName(p.code) : '') + '），账户不能买';
        excluded.push(item);
        return;
      }
      var g = p.grade;
      if (g === 'D' || num(p.score, 0) < 65) {
        item.kind = 'excluded';
        item.reason = '评分 ' + p.score + '，评级不足（D 级回避），不看';
        excluded.push(item);
        return;
      }
      // 2026-12-07 闸门：C 及以下不进列表，只留 A 级观察（S 级已在上面的可买分支）。
      if (g === 'B' || g === 'C') {
        item.kind = 'excluded';
        item.reason = g + ' 级不进列表（只有 S 级可挂单、A 级只观察）';
        excluded.push(item);
        return;
      }
      item.kind = 'watch';
      item.reason = judge && judge.why ? judge.why
        : (g === 'A' ? 'A 级只观察：不下单、不给仓位，封板才谈明天' : '未达挂单口径');
      watch.push(item);
    });

    orders.sort(function (a, b) { return num(b.score, 0) - num(a.score, 0); });
    watch.sort(function (a, b) { return num(b.score, 0) - num(a.score, 0); });
    return { phase: ph, orders: orders.slice(0, 8), watch: watch.slice(0, 10),
      excluded: excluded, updatedAt: ctx.now ? hhmm(ctx.now) : null };
  }

  /**
   * 锁单快照：9:24 竞价定案时把选股清单定死，之后不再随行情重算；买入仍按 9:30 开盘价执行。
   * plan: AO.build 的结果；now: 锁定时间。返回可 JSON 序列化的对象。
   */
  function lockSnapshot(plan, now) {
    var t = now || new Date();
    return {
      lockedAt: hhmm(t),
      date: (t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0')),
      orderWindow: plan ? plan.orderWindow : '9:30 开盘后',
      canBuy: plan ? plan.canBuy : 0,
      chosen: plan ? JSON.parse(JSON.stringify(plan.chosen || [])) : [],
      standby: plan ? JSON.parse(JSON.stringify(plan.standby || [])) : [],
      criteria: plan && plan.criteria ? plan.criteria.text : null
    };
  }

  /* ---------------- 渲染 ---------------- */

  function render(host, ctx) {
    if (!host) return;
    ctx = ctx || {};
    var esc = function (s) {
      return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
      });
    };
    var now = ctx.now || new Date();
    var o = observe(ctx.result, ctx.quotes, { now: now });
    var ph = o.phase;

    if (ph.key === 'pre' || ph.key === 'holiday') {
      host.innerHTML = '<div class="wl-card wl-idle"><div class="wl-head"><span class="wl-kicker">早盘观察盘</span>' +
        '<span class="wl-phase">' + esc(ph.label) + '</span></div>' +
        '<div class="wl-none">' + esc(ph.hint) + '</div></div>';
      return;
    }

    var rowHtml = function (it, kind) {
      var priceCell = it.price == null
        ? (it.aucPrice != null ? '<span class="wl-px">' + esc(it.aucPrice) + '</span><span class="wl-note">竞价参考</span>' : '<span class="wl-note">无行情</span>')
        : '<span class="wl-px">' + esc(it.price) + '</span><span class="wl-note">现价' + (it.quoteTime ? ' ' + esc(String(it.quoteTime).slice(-8)) : '') + '</span>';
      var gapCell = it.gapLive == null ? '—'
        : '<b class="' + (it.gapLive > 0 ? 'up' : it.gapLive < 0 ? 'down' : '') + '">' +
          (it.gapLive > 0 ? '+' : '') + esc(it.gapLive.toFixed(2)) + '%</b>';
      var idCell = kind === 'order'
        ? '<span class="wl-tag wl-tag-order">可买</span>'
        : '<span class="wl-tag wl-tag-watch">观察</span>';
      return '<div class="wl-row wl-' + esc(kind) + '">' +
        '<div class="wl-row-h">' + idCell +
          '<b>' + esc(it.name) + '</b><span class="wl-code">' + esc(it.code) + '</span>' +
          '<span class="wl-grade">' + esc(it.grade) + '</span><span class="wl-score">' + esc(it.score) + '分</span>' +
          priceCell + '<span class="wl-gap">高开 ' + gapCell + '</span>' +
          (kind === 'order' && it.orderPrice ? '<span class="wl-op">挂单 ' + esc(it.orderPrice) + '</span>' : '') +
        '</div>' +
        '<div class="wl-why">' + esc(it.reason || '') +
          (it.amRatio != null ? ' ｜ 竞价额占比 ' + esc(it.amRatio.toFixed ? it.amRatio.toFixed(1) : it.amRatio) + '%' : '') +
        '</div>' +
        '</div>';
    };

    var warn = ph.warning ? '<div class="wl-warning">' + esc(ph.warning) + '</div>' : '';
    var ordersHtml = o.orders.length
      ? o.orders.map(function (x) { return rowHtml(x, 'order'); }).join('')
      : '<div class="wl-none">还没有达到「主板 + 首板 + 高分 + 高开 4%~7%」的票。没有就是没有，不降标准。</div>';
    var watchHtml = o.watch.length
      ? o.watch.map(function (x) { return rowHtml(x, 'watch'); }).join('')
      : '<div class="wl-none">暂无观察票。</div>';
    var exclHtml = o.excluded.length
      ? '<details class="wl-excluded"><summary>不看 ' + o.excluded.length + ' 只（非主板/评级不足，点开看）</summary>' +
        o.excluded.map(function (x) {
          return '<div class="wl-excl-row"><b>' + esc(x.name) + '</b><span>' + esc(x.code) + '</span>' +
            '<span class="wl-why">' + esc(x.reason || '') + '</span></div>';
        }).join('') + '</details>'
      : '';

    host.innerHTML = '<div class="wl-card">' +
      '<div class="wl-head"><span class="wl-kicker">早盘观察盘（9:15 起 · 主板）</span>' +
        '<span class="wl-phase">' + esc(ph.label) + '</span>' +
        '<span class="wl-count">可买 <b>' + o.orders.length + '</b> ｜ 观察 ' + o.watch.length + ' ｜ ' + (o.updatedAt || '') + '</span></div>' +
      '<div class="wl-hint">' + esc(ph.hint) + '</div>' + warn +
      '<div class="wl-sec"><div class="wl-sec-h">可买入票（达到挂单口径）</div>' + ordersHtml + '</div>' +
      '<div class="wl-sec"><div class="wl-sec-h">观察票（不够硬，开盘走势好再看）</div>' + watchHtml + '</div>' +
      exclHtml +
      '</div>';
  }

  return {
    phase: phase,
    observe: observe,
    lockSnapshot: lockSnapshot,
    render: render
  };
});
