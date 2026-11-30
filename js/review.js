/**
 * 复盘（REVIEW）—— 每天收盘后回答一个问题：今天选出来的票，到底选对没选对，为什么。
 *
 * 设计原则：
 *   1. **只复盘已经选出来的票**，不复盘"如果当时买别的"。事后找牛股是自欺欺人。
 *   2. 每条结论必须挂**教材原文或回测数字**，不能只写"走势偏弱"这种废话。
 *   3. 分三种时态：还没到买点（pending）/ 盘中进行中（open）/ 已结算（win|loss）。
 *      盘中就下结论是最容易骗自己的。
 *
 * UMD：浏览器 window.REVIEW，Node 里 require 同一份。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.REVIEW = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  var REVIEW_VERSION = '1.0.0';

  function num(v, fb) {
    var n = typeof v === 'number' ? v : parseFloat(v);
    return isFinite(n) ? n : (fb === undefined ? null : fb);
  }
  function r2(v) { return v == null || !isFinite(v) ? null : Math.round(v * 100) / 100; }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function pct(v) { return v == null ? '—' : (v > 0 ? '+' : '') + v.toFixed(2) + '%'; }
  function money(n) {
    var v = num(n, 0);
    if (v >= 1e8) return (v / 1e8).toFixed(2).replace(/\.?0+$/, '') + '亿';
    if (v >= 1e4) return (v / 1e4).toFixed(1).replace(/\.0$/, '') + '万';
    return String(Math.round(v));
  }

  /* ---------------- 单只票的时态 ---------------- */

  /**
   * @param p    signal.picks 里的一项（buy/stop/lu 是 9:25 就定死的）
   * @param r    results.jsonl 里这一笔的结算（可能还没结算）
   * @param q    实时报价（可能没有）
   * @returns {key, ret, cur, high, low, text}
   *   key: settled_seal | settled_touch | settled_stop | settled_close | open | pending
   */
  function statusOf(p, r, q) {
    var buy = num(p.buy, 0), stop = num(p.stop, 0), lu = num(p.lu, 0);

    if (r && num(r.ret, null) != null) {
      var key = 'settled_close';
      if (r.sealLu) key = 'settled_seal';
      else if (r.hitStop) key = 'settled_stop';
      else if (r.touchLu) key = 'settled_touch';
      return {
        key: key, ret: r.ret, retReal: num(r.retReal, null),
        cur: num(r.close, null), high: num(r.high, null), low: num(r.low, null),
        exitType: r.exitType,
      };
    }

    if (q && num(q.price, 0)) {
      var cur = num(q.price, 0);
      var hi = num(q.high, cur), lo = num(q.low, cur);
      var st = { key: 'open', ret: buy ? r2((cur / buy - 1) * 100) : null, cur: cur, high: hi, low: lo };
      if (lu && cur >= lu - 0.0001) st.key = 'open_limit';
      else if (stop && lo <= stop) st.key = 'open_broke';
      else if (lu && hi >= lu - 0.0001) st.key = 'open_touch';
      return st;
    }

    // 有 buy 说明 9:25 已经把这票选出来了，只是这会儿没取到价。
    // 不能跟"还没到买点"混为一谈——一个是没开市，一个是取数失败，处理方式完全不同。
    if (buy) return { key: 'noquote', ret: null, cur: null, high: null, low: null };

    return { key: 'pending', ret: null, cur: null, high: null, low: null };
  }

  /* ---------------- 教材依据 ---------------- */

  /**
   * 每种结局对应一条教材/回测结论。
   * 原则同 buypoint：有原文引原文，没原文只写回测，绝不编。
   */
  var LESSON = {
    settled_seal: {
      t: '封住涨停 → 持到次日开盘',
      d: '账户 T+1，当天买不能当天卖。封住涨停是唯一值得留到次日开盘的形态。',
      s: 'T+1 回测 240 天：S 级均值 +1.19%、胜率 60.9%（样本外 +1.71%）；全部样本 -0.55%',
      tone: 'good',
    },
    settled_touch: {
      t: '触板未封 → 一半涨停价、一半收盘卖',
      d: '摸到涨停又回来，说明封单顶不住。账户 T+1 当天卖不了，别在盘里赌回封。',
      s: '《集合竞价》：盘中触板未封＝封单被吃掉；T+1 回测高开 6-8% 组均值 -0.91%，旧「半仓当日了结」口径不适用',
      tone: 'mid',
    },
    settled_stop: {
      t: '触发止损 → 走，别想再等等',
      d: '跌破 -3.5% 说明买盘散了。账户 T+1 当天卖不了，这条线是次日开盘的执行参考。',
      s: 'T+1 回测：当日破位比例 53.2% 但当天不能卖；止损区间 -2.5%~-4.5% 差异很小，赚钱靠选股不靠止损松紧',
      tone: 'bad',
    },
    settled_close: {
      t: '没触板也没止损 → 收盘了结',
      d: '既没加速也没破位，是标准的"平庸一笔"。账户 T+1 当天了结做不到，只能等次日开盘。',
      s: 'T+1 回测 240 天：全部样本均值 -0.55%、胜率 44.5%；旧 T+0 口径 +0.49% 不适用于本账户',
      tone: 'mid',
    },
    open_limit: {
      t: '封着涨停（盘中）',
      d: '现在还在板上。按规则不动，等收盘看能不能封住。',
      s: '《三大定律》强者恒强：封住才持次日，封不住按触板处理',
      tone: 'good',
    },
    open_touch: {
      t: '摸过涨停但没封住（盘中）',
      d: '已经触板又打开，说明有资金在板上出货。别指望回封。',
      s: '《集合竞价》：封单被吃掉 = 抢筹的一方撤退；回测触板未封半仓处理最优',
      tone: 'mid',
    },
    open_broke: {
      t: '跌破止损（盘中）',
      d: '已经破位，但账户 T+1 当天卖不掉，只能记为风险、次日开盘执行。',
      s: 'T+1 回测：全部样本均值 -0.55%；破位后继续持有期望更差，止损优先',
      tone: 'bad',
    },
    open: {
      t: '还在区间内（盘中）',
      d: '没触板也没破位。账户 T+1 当天本来就卖不了，不动就是唯一动作。',
      s: 'T+1 回测：旧「当日了结 +0.49%」是 T+0 口径，本账户次日开盘卖均值 -0.55%',
      tone: 'mid',
    },
    pending: {
      t: '还没到买点',
      d: '9:25 的结果出来后才有真实价格，之前的都是上一交易日的。',
      s: '《集合竞价》：9:20-9:25 不可撤单，此时价格与量才是真实意图',
      tone: 'gray',
    },
    noquote: {
      t: '没取到现价（不是没买点）',
      d: '9:25 已经把这只选出来了，买点和止损都已经定死，只是页面这会儿没拿到它的实时价格。',
      s: '数据服务离线或行情接口超时时会出现；已记录的买入价/止损价不受影响',
      tone: 'gray',
    },
  };

  /** 亏损时的额外归因：是选股错还是执行错 */
  function blameOf(p, st) {
    if (st.key !== 'settled_stop' && st.key !== 'settled_close') return null;
    if (num(st.ret, 0) >= 0) return null;
    var gap = num(p.gap, 0);
    var amRatio = num(p.amRatio, null);
    if (gap >= 6 && amRatio != null && amRatio < 4) {
      return {
        t: '高开很高但竞价额不够 → 典型的诱多',
        d: '高开 ' + gap.toFixed(1) + '%，但竞价成交额只占昨日 ' + amRatio.toFixed(1) + '%（教材门槛 4%）。价格是抬上去的，没人真金白银接。',
        s: '《集合竞价》原文：「竞价成交额/昨日成交额 ≥4% 才算有资金抢筹，<1% 视为没人要」；「9:20 前红柱很长、之后断崖式下跌＝主力诱多」',
      };
    }
    if (gap >= 4 && gap <= 7) {
      return {
        t: '买点没错，是当天承接不足',
        d: '高开 ' + gap.toFixed(1) + '% 落在回测最优区间，买点本身没问题；亏在执行层面——开盘后没有资金接力。这种亏损是可接受的样本，不要因此改参数。',
        s: '回测 240 天：4%-7% 高开区间胜率最高，但仍有约 55% 的样本亏损——胜率本来就不是 100%',
      };
    }
    return {
      t: '这一笔属于正常亏损区间',
      d: '单笔亏损不构成任何结论。要看的是一批样本的胜率和均值。',
      s: '回测：S 级胜率 50%、A 级 44.7%，意味着每两笔就有一笔亏，这是策略的常态',
    };
  }

  /* ---------------- 一天的复盘 ---------------- */

  /**
   * @param sig      signals.jsonl 里当天那一条
   * @param results  results.jsonl 全量（按 date+code 取）
   * @param quotes   {code: quote} 实时报价
   * @param now      Date
   */
  function buildDay(sig, results, quotes, now) {
    if (!sig) return null;
    results = results || [];
    quotes = quotes || {};
    var t = now || new Date();

    var resMap = {};
    results.forEach(function (r) {
      if (r.date === sig.date) resMap[r.code] = r;
    });

    var rows = (sig.picks || []).map(function (p) {
      var r = resMap[p.code] || null;
      var st = statusOf(p, r, quotes[p.code]);
      var L = LESSON[st.key] || LESSON.pending;
      return {
        p: p, st: st, lesson: L, blame: blameOf(p, st),
        tone: L.tone,
        settled: st.key.indexOf('settled') === 0,
      };
    });

    var settled = rows.filter(function (x) { return x.settled && x.st.ret != null; });
    var win = settled.filter(function (x) { return x.st.ret > 0; });
    var lose = settled.filter(function (x) { return x.st.ret <= 0; });
    var sum = settled.reduce(function (a, x) { return a + x.st.ret; }, 0);

    // 全局教训：只在样本够的时候说
    var notes = [];
    if (settled.length >= 3) {
      var touch = rows.filter(function (x) { return x.st.key === 'settled_touch' || x.st.key === 'open_touch'; }).length;
      var stopN = rows.filter(function (x) { return x.st.key === 'settled_stop' || x.st.key === 'open_broke'; }).length;
      if (touch / rows.length >= 0.3) {
        notes.push({ t: '今天触板未封的比例偏高（' + touch + '/' + rows.length + '）',
          d: '说明封板质量差、板上抛压重。这种日子次日要降低仓位，别因为"今天买到涨停了"就加仓。',
          s: '回测：触板未封按半仓处理最优；连续出现该形态时应缩短持有周期' });
      }
      if (stopN / rows.length >= 0.4) {
        notes.push({ t: '今天破位比例高（' + stopN + '/' + rows.length + '）',
          d: '不是选股问题就是大盘问题。先看指数，再决定要不要动评分阈值——一次样本不够改参数。',
          s: '回测 240 天：单日大面积破位通常对应情绪退潮第一天' });
      }
      var avg = sum / settled.length;
      if (avg < 0 && (sig.heat || 0) >= 70) {
        notes.push({ t: '情绪分 ' + sig.heat + ' 但结果是负的',
          d: '情绪分是**昨日**的赚钱效应，有滞后性。昨天好不代表今天能接，这正是"退潮第一天最伤"的原因。',
          s: '《短线市场三大定律》周期位置：情绪高潮次日往往接分歧；回测情绪分与实际收益的相关性并不高' });
      }
    } else {
      notes.push({ t: '样本不足 ' + settled.length + ' 笔，不下结论',
        d: '一笔两笔的盈亏说明不了任何事。至少 20 笔才能谈胜率。',
        s: '统计常识：3 笔里赢 2 笔＝66.7%，但置信区间宽到没有意义' });
    }

    return {
      date: sig.date,
      at: sig.at,
      late: !!sig.late,
      heat: sig.heat,
      level: sig.level,
      title: sig.title,
      desc: sig.desc,
      total: rows.length,
      rows: rows,
      stats: {
        n: rows.length,
        settled: settled.length,
        win: win.length,
        lose: lose.length,
        winRate: settled.length ? +((win.length / settled.length) * 100).toFixed(1) : null,
        avg: settled.length ? +(sum / settled.length).toFixed(2) : null,
      },
      notes: notes,
      done: settled.length === rows.length && rows.length > 0,
    };
  }

  /* ---------------- 渲染 ---------------- */

  function rowHtml(x) {
    var p = x.p, st = x.st, L = x.lesson;
    var nums = [];
    nums.push('<span>买 ' + (num(p.buy, 0) || '—') + '</span>');
    if (st.cur != null) nums.push('<span>现 ' + st.cur.toFixed(2) + '</span>');
    if (st.high != null) nums.push('<span>高 ' + st.high.toFixed(2) + '</span>');
    if (st.low != null) nums.push('<span>低 ' + st.low.toFixed(2) + '</span>');

    return '<div class="rv-row rv-' + x.tone + '">' +
      '<div class="rv-head">' +
        '<span class="bp-grade bp-g' + esc(p.grade) + '">' + esc(p.grade) + '</span>' +
        '<b>' + esc(p.name) + '</b>' +
        '<span class="rv-code">' + esc(p.code) + '</span>' +
        '<span class="rv-ret ' + (st.ret > 0 ? 'up' : st.ret < 0 ? 'down' : '') + '">' + pct(st.ret) + '</span>' +
      '</div>' +
      '<div class="rv-nums">' + nums.join('') + '</div>' +
      '<div class="rv-lesson"><b>' + esc(L.t) + '</b>' + esc(L.d) +
        '<em>' + esc(L.s) + '</em></div>' +
      (x.blame ? '<div class="rv-blame"><b>亏在哪：' + esc(x.blame.t) + '</b>' + esc(x.blame.d) +
        '<em>' + esc(x.blame.s) + '</em></div>' : '') +
    '</div>';
  }

  function render(host, ctx) {
    if (!host) return;
    ctx = ctx || {};
    var day = buildDay(ctx.signal, ctx.results, ctx.quotes, new Date());
    if (!day) {
      host.innerHTML = '<div class="rv-empty">今天还没有记录。9:25 之后采集器会自动把选出来的票记下来。</div>';
      return;
    }

    var s = day.stats;
    var head = '<div class="rv-head-bar">' +
      '<div class="rv-title">今日复盘 · ' + esc(day.date) + '</div>' +
      '<div class="rv-sum">' +
        '<span>选出 <b>' + s.n + '</b> 只</span>' +
        '<span>已结算 <b>' + s.settled + '</b></span>' +
        (s.winRate != null ? '<span>胜率 <b>' + s.winRate + '%</b></span>' : '') +
        (s.avg != null ? '<span>平均 <b class="' + (s.avg > 0 ? 'up' : 'down') + '">' + pct(s.avg) + '</b></span>' : '') +
        '<span class="rv-tag">' + (day.done ? '已收盘' : '盘中 · 收盘后自动补齐') + '</span>' +
      '</div></div>';

    var notes = day.notes.map(function (n) {
      return '<div class="rv-note"><b>' + esc(n.t) + '</b>' + esc(n.d) + '<em>' + esc(n.s) + '</em></div>';
    }).join('');

    host.innerHTML = '<div class="rv-wrap">' + head +
      '<div class="rv-notes">' + notes + '</div>' +
      '<div class="rv-rows">' + day.rows.map(rowHtml).join('') + '</div>' +
      '<div class="rv-foot">复盘只针对当天已选出的票，不做事后选股。每一条结论都可用上面的教材原文或回测数据追溯。</div>' +
    '</div>';
  }

  return {
    REVIEW_VERSION: REVIEW_VERSION,
    LESSON: LESSON,
    statusOf: statusOf,
    blameOf: blameOf,
    buildDay: buildDay,
    render: render,
  };
});
