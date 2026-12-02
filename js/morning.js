/**
 * morning.js —— 9:25 竞价后的触发式观察清单 + 记录 + 实时状态（UMD，浏览器 / Node 共用）
 *
 * 用户 2026-11-26 早盘流程定稿（第三阶段），v1.14.22 调整：
 *   9:25 竞价结束 → 基于竞价结果给出「开盘怎样走可以买」的触发条件；
 *   9:30 起全天（至 14:57）实时更新每只票的实际走势与状态，并记录开盘价/最高/最低；
 *   取消原「10:00 后不再建议开仓」限制——按教材（清北「七种买入」/庄主低吸为全天盘中动作），
 *   全天任何时刻现价进入买点区间都允许买；14:57（收盘集合竞价前）停止开新仓，
 *   状态继续更新到收盘，全部用作复盘。
 *
 * 候选来源只有一个：AO.build 的「主板 + 首板 + 高分（≥82）+ 高开 4%~7%」清单。
 *   - 主买（chosen，最多 2 只）+ 备选（standby，最多 3 只）→ 推荐记录（可买）
 *   - 其余 A/S/B/C 级主板票 → 触发式观察票（watchFromAuction），只给触发条件、不给买入承诺
 *
 * 状态口径（每 10 秒随现价重算，不写死在记录里）：
 *   pending 等竞价 / wait 等触发 / buy 可买 / near 略高可小仓 / sealed 已封板买不进 /
 *   chase 追高放弃 / broken 破位放弃 / observe 买入截止·仅观察(14:57-15:00) /
 *   expired 收盘结束 / bought 已买（用户标记）/ skipped 已放弃 / noquote 无行情
 *
 * 触发条件（写清楚「开盘怎样走可以买」）——成交口径按用户实际（2026-11-26）：
 *   用户最快 9:30 开盘后成交（做不到 9:24 挂单/9:25 撮合），且可能比开盘价稍高一点。
 *   ① 9:30 开盘价落在买点区间（开盘价 -0.5%~+1%，上限容忍滑点）→ 可买入一笔
 *   ② 开盘后回踩买点下限附近企稳、不破止损 → 可低吸
 *      （庄主《分时承接的核心》：缩量回踩 10–15 分钟后再度放量红柱才接）
 *   ③ 冲高超过买点上限 1% → 放弃；封板 → 买不进；跌破止损 → 放弃
 *
 * T+1：标记"已买"只记成交价和时间；当天不能卖，止损价是次日开盘执行线。
 *
 * 落盘：服务端 data/live/morning/YYYY-MM-DD.json（记录 + 9:24 选股锁单快照 lock，9:30 才买入）
 *       + data/live/morning.jsonl（事件日志）。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(
    require('./auction_order.js'));
  else root.MR = factory(root.AO);
})(typeof self !== 'undefined' ? self : this, function (AO) {
  'use strict';

  var END = 145700;           // 14:57:00 买入截止（收盘集合竞价前停止开新仓，v1.14.22 起全天可条件触发买入）
  var OBS_END = 150000;       // 状态一直更新到收盘，之后当日观察结束
  var MAX_RECS = 5;
  var MAX_WATCH = 6;

  function num(v, fb) { return (v == null || v === '' || isNaN(v) || !isFinite(v)) ? fb : Number(v); }
  function r2(v) { return v == null || !isFinite(v) ? null : +Number(v).toFixed(2); }
  function ymd(d) {
    var t = d || new Date();
    return t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0');
  }
  function hms(d) {
    var t = d || new Date();
    return t.getHours() * 10000 + t.getMinutes() * 100 + t.getSeconds();
  }
  function hhmm(d) {
    var t = d || new Date();
    return String(t.getHours()).padStart(2, '0') + ':' + String(t.getMinutes()).padStart(2, '0') + ':' + String(t.getSeconds()).padStart(2, '0');
  }

  /** 当前处在哪个窗口 */
  function phase(now) {
    var t = now || new Date();
    var day = t.getDay();
    var s = hms(t);
    if (day === 0 || day === 6) return { key: 'holiday', label: '周末休市', open: false, hint: '下一个交易日 9:25 选股、9:30 开盘后买入' };
    if (s < 92500) return { key: 'pending', label: '等竞价', open: false, hint: '9:15 起先看上方观察盘；9:25 出结果后生成今日清单' };
    if (s < 93000) return { key: 'auction', label: '竞价已定案', open: true, hint: '主买这一笔已锁定，9:30 开盘后按触发条件全天可买；下面是触发条件' };
    if (s < END) return { key: 'early', label: '9:30–14:57 全天买点窗口', open: true, hint: '现价进入买点区间即买（教材：低吸/半路是全天盘中动作）；14:57 后停止开新仓' };
    if (s < OBS_END) return { key: 'observe', label: '14:57–15:00 买入截止·仅观察', open: false, hint: '收盘集合竞价前停止开新仓；状态更新到收盘用作复盘' };
    return { key: 'expired', label: '已收盘', open: false, hint: '当日观察结束，记录保留用于复盘' };
  }

  /**
   * 从当天竞价结果生成推荐记录（纯函数，不落盘）。
   * result: AUCTION.build 的结果；ctx: {capital, maxOrders, now}
   */
  function fromAuction(result, ctx) {
    ctx = ctx || {};
    if (!AO || !result || !result.picks) return [];
    // maxOrders 固定 2：chosen 是竞价主买，standby 是 10 点前补充备选。
    var plan = AO.build(result, {
      capital: num(ctx.capital, 100000),
      maxOrders: 2
    });
    var all = (plan.chosen || []).map(function (o) { return [o, '主买']; })
      .concat((plan.standby || []).map(function (o) { return [o, '备选']; }));
    var now = ctx.now || new Date();
    var at = ctx.at || hhmm(now);
    var date = ctx.date || ymd(now);

    return all.slice(0, MAX_RECS).map(function (pair, i) {
      var o = pair[0], slot = pair[1];
      return {
        code: o.code, name: o.name, grade: o.grade, score: o.score,
        gap: o.gap, aucPrice: o.aucPrice,
        buyLow: o.orderLow, buyHigh: o.orderHigh, stop: o.stop,
        shares: o.shares, amount: o.amount, lu: num(o.lu, 0),
        slot: slot, rank: i + 1,
        reason: o.why, reasons: o.reasons || [],
        source: '9:25 竞价 · 主板高开 4%~7%（S 级连板优先 / A 级首板）',
        date: date, createdAt: at,
        mark: null, markAt: null, tradePrice: null
      };
    });
  }

  /**
   * 触发式观察票：竞价结果里没进推荐、但值得盯开盘走势的主板票。
   * 只给触发条件（开盘怎样走再看），不是买入建议。
   * result: AUCTION.build；recs: fromAuction 的推荐（这些 code 不重复出）。
   */
  function watchFromAuction(result, recs, ctx) {
    ctx = ctx || {};
    var known = {};
    (recs || []).forEach(function (r) { known[String(r.code)] = 1; });
    var pool = ((result && result.picks) || []).concat((result && result.watch) || []);
    var items = pool.filter(function (p) {
      // 账户只买主板：非主板连观察都不给（避免诱导盯盘）
      if (!p || !p.code || !AO.isMain(p.code)) return false;
      // S 级连板（可买路径）已进推荐/放弃列表，不进观察票；观察票只留给 A/B/C 级未达口径的
      var lbc = num(p.lbc, 0);
      if (p.grade === 'S' && lbc >= 2) return false;
      return !known[String(p.code)] &&
        (p.grade === 'A' || p.grade === 'B' || p.grade === 'C');
    });
    items.sort(function (a, b) { return num(b.score, 0) - num(a.score, 0); });
    var now = ctx.now || new Date();
    return items.slice(0, MAX_WATCH).map(function (p) {
      var plan = p.plan || {};
      var low = num(plan.buyLow, null);
      var high = num(plan.buyHigh, null);
      var px = num(p.aucPrice, null);
      if (low == null && px) { low = r2(px * 0.995); high = r2(px * 1.005); }
      var stop = num(plan.stopPrice, null);
      if (stop == null && px) stop = r2(px * 0.965);
      return {
        code: p.code, name: p.name, grade: p.grade, score: p.score,
        gap: num(p.gap, null), aucPrice: px,
        buyLow: low, buyHigh: high, stop: stop,
        lu: num(p.limitUp != null ? p.limitUp : p.lu, 0),
        reason: p.grade === 'B' ? '观察确认档：条件不够硬，开盘走势好再升级'
          : p.grade === 'C' ? '评分未达可买线（<82），仅观察走势，不推荐买'
          : 'A 级但未达挂单口径（高开/量能/一字），看开盘走势定弃留',
        triggers: triggers({ buyLow: low, buyHigh: high, stop: stop, lu: num(p.limitUp != null ? p.limitUp : p.lu, 0) }),
        date: ctx.date || ymd(now), createdAt: hhmm(now)
      };
    });
  }

  /** 「开盘怎样走可以买」触发条件（明确可买/不可买，每只票都有完整逻辑） */
  function triggers(rec) {
    var gap = num(rec.gap, null);
    var low = num(rec.buyLow, null), high = num(rec.buyHigh, null);
    var stop = num(rec.stop, null), lu = num(rec.lu, 0);
    var out = [];

    // ① 明确可买/不可买（依据竞价 gap，不是盘中区间）
    if (gap != null) {
      if (lu > 0 && gap >= 9.5) {
        out.push({ tone: 'no', cond: '竞价一字板（gap ' + gap + '%）', act: '不可买：封死买不到，放弃排单' });
      } else if (gap > 5) {
        out.push({ tone: 'no', cond: '高开 ' + gap + '% 超过 5%', act: '不可买：已经涨太多，冲涨停空间小、容易冲高回落（参考 603687 大胜达）' });
      } else if (gap < 3) {
        out.push({ tone: 'no', cond: '高开 ' + gap + '% 不足 3%', act: '不可买：资金认可度不够，接力盘不愿接' });
      } else {
        out.push({ tone: 'buy', cond: '竞价高开 ' + gap + '%，落在 3%~5% 区间', act: '可买：9:30 按开盘价买入，目标是 10:30 前涨停' });
      }
    }

    // ② 买入后怎么卖（完整的卖出逻辑）
    if (stop != null) {
      out.push({ tone: 'bad', cond: '跌破 ' + stop, act: '止损：次日开盘执行，不抗单' });
    }
    if (lu > 0) {
      out.push({ tone: 'limit', cond: '10:30 前封板 ' + lu, act: '持有：涨停封住则次日视情况处理；10:30 前不涨停 = 弱，次日开盘直接走' });
    }
    out.push({ tone: 'warn', cond: '10:30 前未涨停', act: '卖出：无论盈亏，次日开盘直接走（10:30 前的板才有溢价）' });

    return out;
  }

  /** 本地/服务端合并：按 code 去重，用户标记（已买/放弃）优先保留 */
  function merge(existing, incoming) {
    var out = [];
    var by = {};
    (existing || []).forEach(function (r) {
      if (!r || !r.code) return;
      var c = String(r.code);
      by[c] = out.length;
      out.push(Object.assign({}, r, { code: c }));
    });
    (incoming || []).forEach(function (r) {
      if (!r || !r.code) return;
      var c = String(r.code);
      var i = by[c];
      if (i == null) {
        by[c] = out.length;
        out.push(Object.assign({}, r, { code: c }));
        return;
      }
      // 保留用户的操作标记（不管标记来自旧记录还是新传入），其余字段用新推导覆盖
      var old = out[i];
      out[i] = Object.assign({}, old, r, {
        code: c,
        mark: r.mark || old.mark || null,
        markAt: r.markAt || old.markAt || null,
        tradePrice: r.tradePrice == null ? old.tradePrice : r.tradePrice
      });
    });
    out.sort(function (a, b) { return num(a.rank, 99) - num(b.rank, 99); });
    return out;
  }

  /** 开盘走势：从 /api/quotes 报价里取 开盘价/最高/最低 相对昨收的百分比 */
  function walkOf(q) {
    if (!q) return null;
    var pre = num(q.preClose, 0);
    var open = num(q.open, 0);
    var high = num(q.high, 0);
    var low = num(q.low, 0);
    if (!open && !high && !low) return null;
    function pct(v) { return pre > 0 && v > 0 ? +(((v / pre) - 1) * 100).toFixed(2) : null; }
    return {
      open: open > 0 ? r2(open) : null,
      openPct: pct(open),
      high: high > 0 ? r2(high) : null,
      highPct: pct(high),
      low: low > 0 ? r2(low) : null,
      lowPct: pct(low)
    };
  }

  /**
   * 单条实时状态。q 为 /api/quotes 的报价；mark 为 'bought' / 'skipped'。
   * 返回 {key,tone,label,detail,price,actionable,walk}
   */
  function status(rec, q, now) {
    var t = now || new Date();
    var s = hms(t);
    var ph = phase(t);
    var cur = q ? num(q.price, 0) : 0;
    var walk = walkOf(q);
    var base = { price: cur ? r2(cur) : null, rec: rec, walk: walk };
    function out(key, tone, label, detail, actionable) {
      return Object.assign(base, { key: key, tone: tone, label: label, detail: detail, actionable: !!actionable });
    }

    if (rec.mark === 'bought') {
      return out('bought', 'ok', '已买入',
        '成交价 ' + (rec.tradePrice == null ? '未填' : rec.tradePrice + ' 元') +
        '（' + (rec.markAt || '—') + '）。T+1：今天不能卖，止损 ' + rec.stop + ' 元是明天开盘的执行线。', false);
    }
    // 标记值可能来自旧版 'skipped' 或当前 'skip'，两者都按已放弃处理
    if (rec.mark === 'skip' || rec.mark === 'skipped') {
      return out('skipped', 'gray', '已放弃', '记录保留，便于复盘为什么没买。', false);
    }
    if (ph.key === 'holiday') return out('holiday', 'gray', '休市', ph.hint, false);
    if (s < 92500) return out('pending', 'gray', '等竞价', '9:25 出结果后才生成今日清单。', false);
    if (s >= OBS_END) return out('expired', 'gray', '观察结束', '已收盘，当日观察结束；记录保留用于复盘。', false);
    if (!cur) return out('noquote', 'gray', '没行情', '刷新后仍没有就看通达信，不靠猜。', false);

    var walkTxt = walk && walk.open
      ? '开盘 ' + walk.open + (walk.openPct == null ? '' : '（' + (walk.openPct > 0 ? '+' : '') + walk.openPct + '%）') +
        (walk.high != null ? ' → 最高 ' + walk.high + (walk.highPct == null ? '' : '（' + (walk.highPct > 0 ? '+' : '') + walk.highPct + '%）') : '') +
        '。' : '';

    var lu = num(rec.lu, 0);
    if (lu > 0 && cur >= lu - 0.005) {
      return out('sealed', 'limit', '已封板·买不进', walkTxt + '封板就别排队了，等开板是盘中动作，赶不上。', false);
    }
    var stop = num(rec.stop, 0);
    if (stop > 0 && cur <= stop) {
      return out('broken', 'bad', '已破位·放弃', walkTxt + '跌到 ' + stop + ' 以下，竞价那波买盘被打掉了，别接。', false);
    }
    var high = num(rec.buyHigh, 0);
    if (high > 0 && cur > high * 1.01) {
      return out('chase', 'warn', '已冲高·放弃', walkTxt + '比买点高 ' + ((cur / high - 1) * 100).toFixed(1) + '%，追进去就是接最后一棒。', false);
    }
    var low = num(rec.buyLow, 0);
    if (high > 0 && cur > high) {
      if (s >= END) {
        return out('observe', 'wait', '买入截止·仅观察', walkTxt + '已过 14:57 停止开新仓线；记录继续到收盘复盘。', false);
      }
      return out('near', 'ok', '略高于买点·可小仓', walkTxt + '现价 ' + r2(cur) + '，买点上限 ' + high + '，只给小仓，别满仓。', true);
    }
    if (low > 0 && cur >= low) {
      if (s >= END) {
        return out('observe', 'wait', '买入截止·仅观察', walkTxt + '已过 14:57 停止开新仓线；记录继续到收盘复盘。', false);
      }
      return out('buy', 'buy', '可买', walkTxt + '现价 ' + r2(cur) + ' 在买点 ' + low + '~' + high + ' 内（全天条件触发），点了「已买」就记下来。', true);
    }
    return out('wait', 'wait', '等触发买点', walkTxt + '现价 ' + r2(cur) + '，等回落到 ' + low + ' 附近企稳；不追。', false);
  }

  /**
   * 观察票的实时状态：触发条件有没有被盘面兑现。
   * 返回 {key,tone,label,detail,price,actionable,walk}
   */
  function watchStatus(w, q, now) {
    var t = now || new Date();
    var s = hms(t);
    var ph = phase(t);
    var cur = q ? num(q.price, 0) : 0;
    var walk = walkOf(q);
    var base = { price: cur ? r2(cur) : null, rec: w, walk: walk };
    function out(key, tone, label, detail, actionable) {
      return Object.assign(base, { key: key, tone: tone, label: label, detail: detail, actionable: !!actionable });
    }
    if (ph.key === 'holiday') return out('holiday', 'gray', '休市', ph.hint, false);
    if (s < 93000) return out('pending', 'gray', '等开盘', '9:30 连续竞价开始后按触发条件盯走势。', false);
    if (s >= OBS_END) return out('expired', 'gray', '观察结束', '已收盘，当日观察结束。', false);
    if (!cur) return out('noquote', 'gray', '没行情', '刷新后仍没有就看通达信，不靠猜。', false);

    var walkTxt = walk && walk.open
      ? '开盘 ' + walk.open + (walk.openPct == null ? '' : '（' + (walk.openPct > 0 ? '+' : '') + walk.openPct + '%）') + '。' : '';
    var lu = num(w.lu, 0);
    if (lu > 0 && cur >= lu - 0.005) return out('sealed', 'limit', '已封板', walkTxt + '封板买不进；它封住会带板块情绪，记下来。', false);
    var stop = num(w.stop, 0);
    if (stop > 0 && cur <= stop) return out('broken', 'bad', '已破位', walkTxt + '跌破 ' + stop + '，观察触发条件已失效。', false);
    var high = num(w.buyHigh, 0);
    var low = num(w.buyLow, 0);
    if (high > 0 && cur > high * 1.01) return out('chase', 'warn', '冲高了', walkTxt + '超过触发区上限，不追，看它能不能封板。', false);
    if (low != null && high != null && cur >= low && cur <= high) {
      if (s >= END) return out('observe', 'wait', '触发·买入截止', walkTxt + '进入触发区但已过 14:57 停止开新仓线，只记录。', false);
      return out('armed', 'buy', '触发中', walkTxt + '现价进入触发区 ' + low + '~' + high + '（全天条件触发）；要不要买先对照推荐记录的口径。', true);
    }
    return out('wait', 'wait', '等触发', walkTxt + '现价 ' + r2(cur) + '，等进入 ' + low + '~' + high + ' 或破位。', false);
  }

  /** 汇总：给页面顶部一行看板用 */
  function summary(recs, quotes, now) {
    var st = { total: (recs || []).length, buy: 0, sealed: 0, bought: 0, observe: 0, other: 0 };
    (recs || []).forEach(function (r) {
      var s = status(r, (quotes || {})[r.code], now);
      if (s.key === 'buy' || s.key === 'near') st.buy++;
      else if (s.key === 'sealed') st.sealed++;
      else if (s.key === 'bought') st.bought++;
      else if (s.key === 'observe') st.observe++;
      else st.other++;
    });
    return st;
  }

  /** 页面渲染（纯字符串，事件在 app.js 里用 data 属性委托） */
  function render(host, ctx) {
    if (!host) return;
    ctx = ctx || {};
    var recs = ctx.recs || [];
    var watches = ctx.watches || [];
    var quotes = ctx.quotes || {};
    var now = ctx.now || new Date();
    var ph = phase(now);
    var esc = function (s) {
      return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
      });
    };
    var money = function (v) { return v == null ? '—' : '¥' + Number(v).toLocaleString('zh-CN'); };
    var st = summary(recs, quotes, now);

    if (!recs.length && !watches.length) {
      host.innerHTML = '<div class="mr-card mr-empty"><div class="mr-h">9:25 后的触发式观察清单</div>' +
        '<div class="mr-none">今天没有符合条件的主板首板高分票 → 空仓。<p>不降标准；9:25 结果出来后自动更新。</p></div></div>';
      return;
    }

    var walkHtml = function (w) {
      if (!w || !w.open) return '';
      var f = function (v, p) { return v == null ? '' : (p == null ? '' : (p > 0 ? '（+' + p + '%）' : '（' + p + '%）')); };
      return '<div class="mr-walk">开盘 <b>' + esc(w.open) + f(w.open, w.openPct) + '</b>' +
        (w.high != null ? ' → 最高 ' + esc(w.high) + f(w.high, w.highPct) : '') +
        (w.low != null ? ' → 最低 ' + esc(w.low) + f(w.low, w.lowPct) : '') + '</div>';
    };

    var triggerHtml = function (rec) {
      var list = triggers(rec);
      if (!list.length) return '';
      return '<details class="mr-trig"><summary>开盘怎样走可以买（触发条件）</summary><ul>' +
        list.map(function (x) {
          return '<li class="mr-t-' + esc(x.tone) + '"><span class="mr-t-cond">' + esc(x.cond) + '</span>' +
            '<span class="mr-t-act">' + esc(x.act) + '</span></li>';
        }).join('') + '</ul></details>';
    };

    var rows = recs.map(function (r) {
      var s = status(r, quotes[r.code], now);
      var reasons = (r.reasons || []).slice(0, 4).map(function (x) {
        return '<li>' + esc(x) + '</li>';
      }).join('');
      var buttons = r.mark
        ? '<span class="mr-mark">' + (r.mark === 'bought' ? '已记买入' : '已记放弃') +
          ' <button class="mr-undo" data-mr-action="undo" data-code="' + esc(r.code) + '">撤销标记</button></span>'
        : '<button class="mr-btn mr-buy" data-mr-action="bought" data-code="' + esc(r.code) + '">已买</button>' +
          '<button class="mr-btn mr-skip" data-mr-action="skip" data-code="' + esc(r.code) + '">放弃</button>';
      return '<div class="mr-row mr-t-' + esc(s.tone) + '">' +
        '<div class="mr-row-h"><span class="mr-rank">' + (r.rank || '—') + '</span>' +
          '<b>' + esc(r.name) + '</b><span class="mr-code">' + esc(r.code) + '</span>' +
          '<span class="mr-grade">' + esc(r.grade) + '</span><span class="mr-score">' + esc(r.score) + ' 分</span>' +
          '<span class="mr-slot">' + esc(r.slot) + '</span>' +
          '<span class="mr-status mr-s-' + esc(s.key) + '">' + esc(s.label) + '</span></div>' +
        '<div class="mr-line"><span>买点 <b>' + esc(r.buyLow) + '~' + esc(r.buyHigh) + '</b></span>' +
          '<span>现价 <b>' + (s.price == null ? '—' : esc(s.price)) + '</b></span>' +
          '<span>高开 <b>' + (r.gap == null ? '—' : Number(r.gap).toFixed(1) + '%') + '</b></span>' +
          '<span>' + esc(r.shares) + ' 股 ≈ ' + money(r.amount) + '</span>' +
          '<span>次日止损 ' + esc(r.stop) + '</span></div>' +
        walkHtml(s.walk) +
        '<div class="mr-detail">' + esc(s.detail) + '</div>' +
        '<ul class="mr-reasons">' + reasons + '</ul>' +
        triggerHtml(r) +
        '<div class="mr-ops">' + buttons + '</div>' +
        '</div>';
    }).join('');

    var watchRows = watches.map(function (w) {
      var s = watchStatus(w, quotes[w.code], now);
      return '<div class="mr-row mr-watch mr-t-' + esc(s.tone) + '">' +
        '<div class="mr-row-h"><span class="mr-wtag">观察</span>' +
          '<b>' + esc(w.name) + '</b><span class="mr-code">' + esc(w.code) + '</span>' +
          '<span class="mr-grade">' + esc(w.grade) + '</span><span class="mr-score">' + esc(w.score) + ' 分</span>' +
          '<span class="mr-status mr-s-' + esc(s.key) + '">' + esc(s.label) + '</span></div>' +
        '<div class="mr-line"><span>触发区 <b>' + esc(w.buyLow == null ? '—' : w.buyLow) + '~' + esc(w.buyHigh == null ? '—' : w.buyHigh) + '</b></span>' +
          '<span>现价 <b>' + (s.price == null ? '—' : esc(s.price)) + '</b></span>' +
          '<span>竞价高开 <b>' + (w.gap == null ? '—' : Number(w.gap).toFixed(1) + '%') + '</b></span></div>' +
        walkHtml(s.walk) +
        '<div class="mr-detail">' + esc(s.detail) + ' ' + esc(w.reason || '') + '</div>' +
        triggerHtml(w) +
        '</div>';
    }).join('');

    var watchSec = watches.length
      ? '<div class="mr-wsec"><div class="mr-wsec-h">触发式观察票（不是买入建议——开盘走势对了才升级，全程不违反挂单口径）</div>' + watchRows + '</div>'
      : '';

    host.innerHTML = '<div class="mr-card">' +
      '<div class="mr-head"><div class="mr-kicker">9:25 后 · 触发式观察清单（记录已落盘）</div>' +
        '<div class="mr-phase">' + esc(ph.label) + ' · ' + esc(ph.hint) + '</div>' +
        '<div class="mr-count">推荐 ' + st.total + ' 只｜可买 <b>' + st.buy + '</b>｜封板买不进 ' + st.sealed +
          '｜已记买入 ' + st.bought + (st.observe ? '｜仅观察 ' + st.observe : '') +
          '｜' + esc(hhmm(now)) + '</div></div>' +
      '<div class="mr-note">记录 9:25 就落盘，盘中只更新状态、不临时加票；全天（至 14:57）符合条件即买，14:57 后停止开新仓，状态更新到收盘复盘用。T+1：今天买的明天才能卖。</div>' +
      rows + watchSec + '</div>';
  }

  /**
   * 今日建议买入 · 置顶总表（第一眼看到买什么）。
   * 可买的排最前，点击行展开"为什么是它 + 触发条件 + 实际成交"。
   * ctx: {recs, quotes, now, expand}；返回 HTML 写入 host，展开状态由调用方保存。
   */
  function renderTable(host, ctx) {
    ctx = ctx || {};
    var recs = ctx.recs || [];
    var quotes = ctx.quotes || {};
    var now = ctx.now || new Date();
    var toggled = ctx.toggled || {};   // 手动切换过的展开状态：{code: 是否展开}，优先于评级默认
    var ph = phase(now);
    var esc = function (s) {
      return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
      });
    };
    var st = summary(recs, quotes, now);

    if (!recs.length) {
      host.innerHTML = '<div class="bt-card bt-empty">' +
        '<div class="bt-title">今日建议买入</div>' +
        '<div class="bt-none">' + (ph.key === 'pending'
          ? '9:25 竞价出结果后，这里第一时间列出今天买什么。现在先看下方 9:15 观察盘。'
          : '今天没有符合「主板首板高分票 + 高开 4%~7%」的票 → 空仓。不降标准，空仓也是仓位。') +
        '</div></div>';
      return;
    }

    // 现价与涨跌：优先用报价自带涨跌幅，否则按昨收算
    function pxOf(r) {
      var q = quotes[r.code];
      if (!q) return null;
      var p = num(q.price, 0);
      if (!p) return null;
      var pct = num(q.changePct, null);
      if (pct == null) {
        var pre = num(q.preClose, 0);
        pct = pre > 0 ? +(((p / pre) - 1) * 100).toFixed(2) : null;
      }
      return { price: r2(p), pct: pct };
    }

    // 排序：S 级排最前（优先购买）→ A 级 → 其余；同级内 可买最前 → 已买 → 观察 → 放弃，再按 rank
    function tierOf(s) {
      if (s.actionable) return 0;
      if (s.key === 'bought') return 1;
      if (s.key === 'wait' || s.key === 'observe' || s.key === 'noquote' || s.key === 'pending') return 2;
      return 3;
    }
    // 评级权重：S=0（最优先买）A=1 B=2 C=3 其余=4
    function gradeRank(g) {
      var x = String(g || '').toUpperCase().charAt(0);
      return { S: 0, A: 1, B: 2, C: 3 }[x] == null ? 4 : { S: 0, A: 1, B: 2, C: 3 }[x];
    }
    // 展开默认：S 级默认全展开（一眼看清为什么买），A 级及以下默认折叠（点开参考）
    function defaultOpen(r) { return gradeRank(r.grade) === 0; }
    function isOpen(r) {
      var k = String(r.code);
      return Object.prototype.hasOwnProperty.call(toggled, k) ? !!toggled[k] : defaultOpen(r);
    }
    var rows = recs.map(function (r) { return { r: r, s: status(r, quotes[r.code], now) }; });
    rows.sort(function (a, b) {
      var g = gradeRank(a.r.grade) - gradeRank(b.r.grade);
      if (g !== 0) return g;
      var d = tierOf(a.s) - tierOf(b.s);
      return d !== 0 ? d : num(a.r.rank, 99) - num(b.r.rank, 99);
    });

    var head = '<tr><th>#</th><th>股票</th><th>评级</th><th>买点区间</th><th>现价</th><th>状态</th><th class="bt-th-act">明细 ▾ 点击行展开</th></tr>';

    var body = rows.map(function (it) {
      var r = it.r, s = it.s;
      var px = pxOf(r);
      var pctTxt = px && px.pct != null
        ? '<span class="' + (px.pct > 0 ? 'bt-up' : px.pct < 0 ? 'bt-down' : '') + '">' +
          (px.pct > 0 ? '+' : '') + px.pct + '%</span>' : '';
      var detail = isOpen(r);
      var isS = gradeRank(r.grade) === 0;
      return '<tr class="bt-trow bt-tier' + tierOf(s) + ' bt-g-' + esc(String(r.grade || '').toUpperCase().charAt(0)) + (detail ? ' bt-open' : '') +
          '" data-bt-toggle="1" data-code="' + esc(r.code) + '">' +
        '<td class="bt-rank">' + esc(r.rank || '—') + '</td>' +
        '<td class="bt-name"><b>' + esc(r.name) + '</b><span class="bt-code">' + esc(r.code) + '</span></td>' +
        '<td><span class="bt-grade">' + esc(r.grade) + '</span><span class="bt-score">' + esc(r.score) + '分</span></td>' +
        '<td class="bt-px">' + esc(r.buyLow) + '~' + esc(r.buyHigh) + '</td>' +
        '<td class="bt-cur">' + (px ? esc(px.price) : '—') + ' ' + pctTxt + '</td>' +
        '<td><span class="mr-status mr-s-' + esc(s.key) + '">' + esc(s.label) + '</span></td>' +
        '<td class="bt-act-hint">' + (detail ? '▲ 收起' : (isS ? '▼ 看依据' : '▼ 点开参考')) + '</td>' +
        '</tr>' +
        (detail
          ? '<tr class="bt-detail-row"><td colspan="7">' + tableDetailHtml(r, s, esc) + '</td></tr>'
          : '');
    }).join('');

    host.innerHTML = '<div class="bt-card">' +
      '<div class="bt-head"><div class="bt-title">★ 今日建议买入（先看这里）</div>' +
        '<div class="bt-sub">' + esc(ph.label) + ' · 主板首板高分票（≥82 分 + 高开 4%~7%）· <b>S 级排最前且默认展开（优先买）</b> · A 级折叠，点开参考</div>' +
        '<div class="bt-count">可买 <b>' + st.buy + '</b>｜已买 ' + st.bought + '｜共 ' + st.total + ' 只｜' + esc(hhmm(now)) + '</div></div>' +
      '<div class="bt-scroll"><table class="bt-table"><thead>' + head + '</thead><tbody>' + body + '</tbody></table></div>' +
      '<div class="bt-note">T+1：今天买的明天才能卖；止损价是次日开盘执行线。全天（至 14:57）符合条件即买，14:57 后停止开新仓，状态更新到收盘。</div>' +
      '</div>';
  }

  /** 置顶表格展开行：为什么是它 + 触发条件 + 实际成交记录 + 操作按钮 */
  function tableDetailHtml(r, s, esc) {
    var reasons = (r.reasons || []).map(function (x) {
      return '<li>' + esc(x) + '</li>';
    }).join('');
    var trig = (triggers(r) || []).map(function (x) {
      return '<li class="mr-t-' + esc(x.tone) + '"><span class="mr-t-cond">' + esc(x.cond) + '</span>' +
        '<span class="mr-t-act">' + esc(x.act) + '</span></li>';
    }).join('');
    var w = s.walk;
    var walkTxt = w && w.open
      ? '开盘 <b>' + esc(w.open) + '</b>' + (w.openPct == null ? '' : '（' + (w.openPct > 0 ? '+' : '') + w.openPct + '%）') +
        (w.high != null ? ' → 最高 <b>' + esc(w.high) + '</b>' + (w.highPct == null ? '' : '（' + (w.highPct > 0 ? '+' : '') + w.highPct + '%）') : '') +
        (w.low != null ? ' → 最低 <b>' + esc(w.low) + '</b>' + (w.lowPct == null ? '' : '（' + w.lowPct + '%）') : '')
      : '';
    var trade = r.tradePrice != null
      ? '<span class="bt-trade">✅ 实际成交 <b>' + esc(r.tradePrice) + '</b> 元 × ' +
        esc(r.tradeShares || r.shares || '—') + ' 股' + (r.tradeNote ? '（' + esc(r.tradeNote) + '）' : '') + '</span>'
      : '';
    var buttons = r.mark
      ? '<span class="mr-mark">' + (r.mark === 'bought' ? '已记买入' : '已记放弃') +
        ' <button class="mr-undo" data-mr-action="undo" data-code="' + esc(r.code) + '">撤销标记</button></span>'
      : '<button class="mr-btn mr-buy" data-mr-action="bought" data-code="' + esc(r.code) + '">已买</button>' +
        '<button class="mr-btn mr-skip" data-mr-action="skip" data-code="' + esc(r.code) + '">放弃</button>';
    var amountTxt = r.amount != null ? ' ≈ ¥' + Number(r.amount).toLocaleString('zh-CN') : '';

    return '<div class="bt-dsec bt-dwhy"><div class="bt-dh">为什么是它（依据）</div><ul class="mr-reasons">' + reasons + '</ul>' +
        '<p class="bt-dwhy-line">' + esc(r.reason || '') + '</p></div>' +
      '<div class="bt-dsec"><div class="bt-dh">开盘怎样走可以买（触发条件）</div><ul class="mr-trig-list">' + trig + '</ul></div>' +
      (walkTxt ? '<div class="bt-dsec"><div class="bt-dh">实际走势</div><div class="mr-walk">' + walkTxt + '</div>' +
        '<div class="bt-ddetail">' + esc(s.detail) + '</div></div>' : '') +
      (trade ? '<div class="bt-dsec">' + trade + '</div>' : '') +
      '<div class="bt-dsec bt-dops"><span>仓位 ' + esc(r.slot || '—') + ' · ' + esc(r.shares) + ' 股' + amountTxt +
        ' · 次日止损 <b>' + esc(r.stop) + '</b></span><span class="bt-dbtns">' + buttons + '</span></div>';
  }

  return {
    END: END,
    OBS_END: OBS_END,
    phase: phase,
    fromAuction: fromAuction,
    watchFromAuction: watchFromAuction,
    triggers: triggers,
    watchStatus: watchStatus,
    walkOf: walkOf,
    merge: merge,
    status: status,
    summary: summary,
    render: render,
    renderTable: renderTable,
    ymd: ymd
  };
});
