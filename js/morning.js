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
 *
 * v1.14.23 页面重构（早盘追龙去重）：
 *   - 页面只保留一个「今日推荐」区（renderTable）：推荐行 = 教材三系硬门槛（teachgate.js）
 *     全过的票，逐票附「教材解释 · 为什么可以买」（出处原文）；
 *   - 未过门槛的推荐/观察/放弃票统一进「仅观察」区（同一卡片内渲染），写明不满足哪条教材条件；
 *   - 观察票盘中若门槛全过（且已开盘）自动升级为「盘中新增」推荐；
 *   - 原独立的 mr-card 渲染（render）已删除——触发式清单不再单独成卡。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(
    require('./auction_order.js'), require('./teachgate.js'));
  else root.MR = factory(root.AO, root.TG);
})(typeof self !== 'undefined' ? self : this, function (AO, TG) {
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
        gap: o.gap, aucPrice: o.aucPrice, lbc: num(o.lbc, 0),
        buyLow: o.orderLow, buyHigh: o.orderHigh, stop: o.stop,
        shares: o.shares, amount: o.amount, lu: num(o.lu, 0),
        slot: slot, rank: i + 1,
        reason: o.why, reasons: o.reasons || [],
        source: '9:25 竞价 · 只做 S 级（≥82 分且昨日 ≥2 板）· 高开 3%~5%',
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
      // S 级已进推荐列表；观察票只留给 A 级（2026-12-07 闸门：A 只观察，B/C/D 不再进列表）
      var lbc = num(p.lbc, 0);
      if (p.grade === 'S' && lbc >= 2) return false;
      return !known[String(p.code)] && p.grade === 'A';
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
        reason: 'A 级：高分但昨日板数不够（要 ≥2 板才是 S）。只观察，今天不下单；封板才谈明天',
        lbc: num(p.lbc, 0),
        triggers: triggers({ buyLow: low, buyHigh: high, stop: stop, lu: num(p.limitUp != null ? p.limitUp : p.lu, 0), lbc: num(p.lbc, 0) }),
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
    var lbc = num(rec.lbc, 0);
    var first = lbc === 1;
    var hi = first ? 7 : 5;

    // ① 明确可买/不可买（依据竞价 gap，不是盘中区间）
    if (gap != null) {
      if (lu > 0 && gap >= 9.5) {
        out.push({ tone: 'no', cond: '竞价一字板（gap ' + gap + '%）', act: '不可买：封死买不到，放弃排单' });
      } else if (gap > hi) {
        out.push({
          tone: 'no', cond: '高开 ' + gap + '% 超过 ' + hi + '%',
          act: '不可买：超出' + (first ? '首板 1进2 的 7% 上限' : '连板弱转强的 5% 上限') + '，冲涨停空间小、容易冲高回落'
        });
      } else if (gap < 3) {
        out.push({ tone: 'no', cond: '高开 ' + gap + '% 不足 3%', act: '不可买：资金认可度不够，接力盘不愿接' });
      } else {
        out.push({
          tone: 'buy', cond: '竞价高开 ' + gap + '%，落在 3%~' + hi + '% 区间',
          act: '可买：9:30 按开盘价买入，目标是 10:30 前涨停' + (first && gap >= 5 ? '（首板 5%~7% 是 1进2 甜点段）' : '')
        });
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

  /**
   * 「今日推荐」总表（v1.14.23：早盘追龙页唯一推荐卡，取代原「建议买入表 + 竞价挂单执行卡 +
   * 触发式观察清单」三张重复卡片；9:15 观察盘亦并入本卡「仅观察」区）。
   *
   * 结构：
   *   推荐区 = 教材三系硬门槛（teachgate.js）全过的票；每行带「教材✓n/4」徽章，
   *            点开展开「教材解释 · 为什么可以买」（逐条门槛解释 + 教材原文出处）。
   *   仅观察区 = 未过门槛的推荐 / 观察 / 放弃票 + 竞价中的实时候选，
   *              逐条写明不满足哪条教材条件（不是买入建议）。
   *   观察票盘中门槛全过（且已开盘）自动升级为「盘中新增」推荐。
   *
   * ctx: {
   *   recs,                 // 9:25 竞价推荐记录
   *   watches,              // 触发式观察票（MR.watchFromAuction）
   *   drops,                // AO.build 的放弃列表（元素含 why）
   *   resultPicks,          // 竞价原始候选（9:25 前实时进仅观察区）
   *   pickOf: {code: pick}, // 教材门槛判定输入；缺省时跳过门槛显示（行为同旧版）
   *   cycle,                // cycleResult；缺省同上
   *   lock,                 // 9:25 锁单快照 {lockedAt,...} 或 null
   *   quotes, now, toggled
   * }
   */
  function renderTable(host, ctx) {
    ctx = ctx || {};
    var recs = ctx.recs || [];
    var quotes = ctx.quotes || {};
    var now = ctx.now || new Date();
    var toggled = ctx.toggled || {};   // 手动切换过的展开状态：{code: 是否展开}，优先于评级默认
    var ph = phase(now);
    var sNow = hms(now);
    var esc = function (s) {
      return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
      });
    };
    var st = summary(recs, quotes, now);

    // ---- 教材门槛：推荐区只出硬门槛全过的票（pickOf/cycle 缺省时跳过门槛显示） ----
    var pickOf = ctx.pickOf || null;
    var cycle = ctx.cycle || null;
    function gateOf(code) {
      if (!pickOf || !TG) return null;                 // 未提供门槛输入：跳过判定（行为同旧版）
      var p = pickOf[String(code)];
      return TG.evaluate(p || {}, { cycle: cycle });   // 缺 pick 数据从严：判不过并写明缺数据
    }

    // ---- 分类：推荐区 recRows / 仅观察区 obs ----
    var recRows = [], obs = [];
    recs.forEach(function (r) {
      var g = gateOf(r.code);
      if (g && !g.pass) { obs.push({ kind: 'rec', r: r, g: g }); return; }
      recRows.push({ r: r, g: g });
    });
    (ctx.watches || []).forEach(function (w) {
      var g = gateOf(w.code);
      // 2026-12-07 闸门：观察区只有 A 级，A 级无论门槛是否全过都不许升级进推荐区。
      // 只有 S 级（gradeRank 0）才允许「盘中新增」——否则页面会给 A 级出买入指令。
      if (g && g.pass && gradeRank(w.grade) === 0 && sNow >= 93000 && ph.key !== 'holiday') {
        recRows.push({ r: w, g: g, added: true });          // 盘中新增：观察票升级为推荐
      } else if (g && g.pass) {
        obs.push({ kind: 'watch-ready', w: w, g: g });      // 已达标，等开盘执行
      } else {
        obs.push({ kind: 'watch', w: w, g: g });
      }
    });
    (ctx.drops || []).forEach(function (d) { obs.push({ kind: 'drop', d: d, g: gateOf(d.code) }); });
    // 9:25 前：竞价实时候选全部进仅观察区（竞价未定价，不做推荐）
    if (ph.key === 'pending' && ctx.resultPicks && ctx.resultPicks.length) {
      var inRec = {};
      recRows.forEach(function (x) { inRec[String(x.r.code)] = 1; });
      obs = obs.concat(ctx.resultPicks.filter(function (p) {
        return p && p.code && !inRec[String(p.code)];
      }).map(function (p) {
        return { kind: 'live', p: p, g: gateOf(p.code) };
      }));
    }

    // ---- 现价与涨跌：优先用报价自带涨跌幅，否则按昨收算 ----
    function pxOf(code) {
      var q = quotes[code];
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
    var rows = recRows.map(function (it) { it.s = status(it.r, quotes[it.r.code], now); return it; });
    rows.sort(function (a, b) {
      var g = gradeRank(a.r.grade) - gradeRank(b.r.grade);
      if (g !== 0) return g;
      var d = tierOf(a.s) - tierOf(b.s);
      return d !== 0 ? d : num(a.r.rank, 99) - num(b.r.rank, 99);
    });

    // ---- 锁单行（原竞价挂单执行卡的锁定能力并入推荐区头部） ----
    var lockHtml = '';
    if (ctx.lock && ctx.lock.lockedAt) {
      lockHtml = '<div class="ao-lock ao-locked">🔒 已于 ' + esc(ctx.lock.lockedAt) + ' 锁定买入清单——9:25 竞价定好的版本，之后不再随行情变动。</div>';
    } else if (recRows.length && (ph.key === 'auction' || ph.key === 'early')) {
      lockHtml = '<div class="ao-lock">⏳ 清单按 9:25 竞价结果生成，9:30 开盘后全天（至 14:57）符合条件即买' +
        ' <button class="ao-lockbtn" data-ao-action="lock">🔒 现在锁定</button></div>';
    }

    // ---- 仅观察区（未过教材门槛，逐条写明原因；不是买入建议） ----
    var obsRows = obs.map(function (o) {
      if (o.kind === 'drop') {
        var d = o.d;
        return '<div class="ob-row"><div class="ob-row-h"><b>' + esc(d.name) + '</b><span class="ob-code">' + esc(d.code) + '</span>' +
          (d.grade ? '<span class="ob-grade">' + esc(d.grade) + '</span>' : '') +
          '<span class="ob-tag ob-tag-no">不买</span></div>' +
          '<div class="ob-why">' + esc(d.why || '') + '</div></div>';
      }
      var p = o.r || o.w || o.p, g = o.g;
      var badge = p.grade ? '<span class="ob-grade">' + esc(p.grade) + '</span>' : '';
      var score = p.score != null ? '<span class="ob-score">' + esc(p.score) + '分</span>' : '';
      var gateTxt;
      if (o.kind === 'watch-ready') {
        gateTxt = '教材门槛已全过，等 9:30 开盘后按触发条件执行：触发区 ' + esc(p.buyLow) + '~' + esc(p.buyHigh) + '。';
      } else if (g && g.failed.length) {
        gateTxt = '不满足教材条件：' + g.failed.map(function (x) { return '「' + x + '」'; }).join('；');
      } else {
        gateTxt = esc(p.reason || (o.w && o.w.reason) || '未达教材口径');
      }
      return '<div class="ob-row"><div class="ob-row-h"><b>' + esc(p.name) + '</b><span class="ob-code">' + esc(p.code) + '</span>' +
        badge + score + '<span class="ob-tag">未过门槛</span></div>' +
        '<div class="ob-why">' + gateTxt + '</div></div>';
    }).join('');
    var obsHtml = obs.length
      ? '<div class="ob-card"><div class="ob-head"><span class="ob-kicker">仅观察 · 未过教材门槛</span>' +
        '<span class="ob-count">' + obs.length + ' 只（不是买入建议）</span></div>' +
        '<div class="ob-note">每只票写明不满足哪条教材条件；条件补齐（周期转攻击 / 回踩企稳进触发区）后按触发条件再看，9:25 竞价定价前不推荐。</div>' +
        obsRows + '</div>'
      : '';

    // ---- 推荐区主卡 ----
    var head = '<tr><th>#</th><th>股票</th><th>评级·教材</th><th>买点区间</th><th>现价</th><th>状态</th><th class="bt-th-act">明细 ▾ 点击行展开</th></tr>';
    var addedN = rows.filter(function (it) { return it.added; }).length;
    var mainCard;
    if (!rows.length) {
      mainCard = '<div class="bt-card bt-empty">' +
        '<div class="bt-head"><div class="bt-title">★ 今日推荐 · 教材门槛</div>' +
        '<div class="bt-count">' + esc(hhmm(now)) + '</div></div>' +
        '<div class="bt-none">' + (cycle && cycle.phase && TG && TG.CYCLE_NO[String(cycle.phase)]
          ? '今日无推荐：' + esc(TG.CYCLE_NO[String(cycle.phase)])
          : '今天没有教材门槛全过的票 → 空仓。不降标准，空仓也是仓位。') + '</div></div>';
    } else {
      var body = rows.map(function (it) {
        var r = it.r, s = it.s, g = it.g;
        var px = pxOf(r.code);
        var pctTxt = px && px.pct != null
          ? '<span class="' + (px.pct > 0 ? 'bt-up' : px.pct < 0 ? 'bt-down' : '') + '">' +
            (px.pct > 0 ? '+' : '') + px.pct + '%</span>' : '';
        var detail = isOpen(r);
        var isS = gradeRank(r.grade) === 0;
        var tgBadge = '';
        if (g && TG) {
          var b = TG.badge(g);
          tgBadge = ' <span class="tg-badge ' + b.cls + '" title="教材三系硬门槛全过，点开看逐条解释与原文出处">' + b.text + '</span>';
        }
        var addedTag = it.added ? '<span class="bt-added">盘中新增</span>' : '';
        return '<tr class="bt-trow bt-tier' + tierOf(s) + ' bt-g-' + esc(String(r.grade || '').toUpperCase().charAt(0)) + (detail ? ' bt-open' : '') +
            '" data-bt-toggle="1" data-code="' + esc(r.code) + '">' +
          '<td class="bt-rank">' + esc(r.rank || '—') + '</td>' +
          '<td class="bt-name"><b>' + esc(r.name) + '</b><span class="bt-code">' + esc(r.code) + '</span></td>' +
          '<td><span class="bt-grade">' + esc(r.grade) + '</span><span class="bt-score">' + esc(r.score) + '分</span>' + tgBadge + addedTag + '</td>' +
          '<td class="bt-px">' + esc(r.buyLow) + '~' + esc(r.buyHigh) + '</td>' +
          '<td class="bt-cur">' + (px ? esc(px.price) : '—') + ' ' + pctTxt + '</td>' +
          '<td><span class="mr-status mr-s-' + esc(s.key) + '">' + esc(s.label) + '</span></td>' +
          '<td class="bt-act-hint">' + (detail ? '▲ 收起' : (isS ? '▼ 看教材依据' : '▼ 点开参考')) + '</td>' +
          '</tr>' +
          (detail
            ? '<tr class="bt-detail-row"><td colspan="7">' + tableDetailHtml(r, s, esc, g) + '</td></tr>'
            : '');
      }).join('');
      mainCard = '<div class="bt-card">' +
        '<div class="bt-head"><div class="bt-title">★ 今日推荐 · 教材门槛（先看这里）</div>' +
          '<div class="bt-sub">' + esc(ph.label) + ' · 主板 S 级（≥82 分且昨日 ≥2 板 + 高开 3%~5%）' +
          ' · 教材三系硬门槛（周期女王·庄主·龙行刺）全过才进推荐区，<b>点开行看「教材解释 · 为什么可以买」</b></div>' +
          '<div class="bt-count">可买 <b>' + st.buy + '</b>｜已买 ' + st.bought + '｜推荐 ' + rows.length + ' 只' +
          (addedN ? '（含盘中新增 ' + addedN + '）' : '') + '｜' + esc(hhmm(now)) + '</div></div>' +
        lockHtml +
        '<div class="bt-scroll"><table class="bt-table"><thead>' + head + '</thead><tbody>' + body + '</tbody></table></div>' +
        '<div class="bt-note">T+1：今天买的明天才能卖；止损价是次日开盘执行线。全天（至 14:57）符合条件即买，14:57 后停止开新仓，状态更新到收盘。</div>' +
        '</div>';
    }

    // 全空（连观察票都没有）
    if (!rows.length && !obs.length) {
      host.innerHTML = '<div class="bt-card bt-empty">' +
        '<div class="bt-title">★ 今日推荐 · 教材门槛</div>' +
        '<div class="bt-none">' + (ph.key === 'pending'
          ? '9:25 竞价出结果后，这里第一时间列出今天买什么。竞价中（9:15-9:25）的实时候选在下方「仅观察」区实时更新。'
          : '今天没有符合「主板 S 级（≥82 分且昨日 ≥2 板）+ 高开 3%~5%」的票 → 空仓。不降标准，空仓也是仓位。') +
        '</div></div>';
      return;
    }

    host.innerHTML = mainCard + obsHtml;
  }

  /** 推荐行展开：教材解释（为什么可以买）+ 为什么是它 + 触发条件 + 实际成交 + 操作 */
  function tableDetailHtml(r, s, esc, g) {
    // 教材解释（v1.14.23）：逐条通过门槛的解释 + 教材原文出处；挂不上教材的票进不了推荐区
    var teachHtml = '';
    if (g && TG && g.pass) {
      var lis = g.explain.map(function (x) {
        return '<li><b>' + esc(x.name) + '</b>（' + esc(x.sys) + '）：' + esc(x.text) + '</li>';
      }).join('');
      var qs = g.quotes.map(function (k) {
        var q = TG.QUOTES[k];
        return q ? '<div class="tg-quote">「' + esc(q.quote) + '」<span class="tg-src">—— ' + esc(q.source) + '（' + esc(q.file) + '）</span></div>' : '';
      }).join('');
      var soft = g.soft.map(function (x) {
        return '<li>' + esc(x.name) + '（' + esc(x.sys) + '）：' + esc(x.note) + '</li>';
      }).join('');
      teachHtml = '<div class="bt-dsec bt-dteach"><div class="bt-dh">教材解释 · 为什么可以买（逐条门槛 + 原文出处）</div>' +
        '<ul class="tg-pass">' + lis + '</ul>' +
        '<div class="tg-quotes">' + qs + '</div>' +
        (soft ? '<ul class="tg-soft">' + soft + '</ul>' : '') + '</div>';
    }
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

    return teachHtml +
      '<div class="bt-dsec bt-dwhy"><div class="bt-dh">为什么是它（依据）</div><ul class="mr-reasons">' + reasons + '</ul>' +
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
    renderTable: renderTable,
    ymd: ymd
  };
});
