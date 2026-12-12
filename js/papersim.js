/**
 * papersim.js —— 小冰实盘 · 模拟交易引擎（UMD，浏览器 / Node 共用同一套逻辑）
 *
 * 定位：
 *   从每个交易日 9:30 开始，用 10 万元本金做「纸上模拟交易」，不接真实交易。
 *   选股复用「小冰第一步战法」（AO = js/auction_order.js）的判定口径——
 *   主板 + 高开 4%~7% +（S 级连板强中强 或 A 级首板高分 ≥82），
 *   符合条件就模拟买入；持仓满足卖出条件就模拟卖出；没有合适标的就空仓。
 *
 * 铁律（与真实账户同一套）：
 *   - T+1：当天买入当天不能卖，最早次日才能卖。
 *   - 买点窗口（v1.14.22 起取消“仅早盘可下单”）：全天 9:30–14:57 条件触发买入——
 *     现价进入买点区间（竞价价 -0.5%~+1%）即模拟成交，不再是“只做开盘一笔”；
 *     14:57 后（收盘集合竞价前）停止开新仓，只做卖出/持仓管理。
 *     依据教材：清北「七种买入」覆盖隔夜/竞价/DC 低吸/半路/打板/回封等全天买点，
 *     「DC 低吸：等下杀有承接再买」「低吸是全天盘中动作」，故不再用早盘硬窗口砍买卖点。
 *   - 一字板/封死涨停买不进：现价封死在涨停价附近就跳过，不生成买不进的交易。
 *   - 卖出条件 = 次日开盘执行线：跌破止损价（买入价 -3.5%）次日开盘卖；
 *     冲高吃溢价（开盘高开幅度过大）也按次日开盘卖；不封板且次日走弱则执行止损。
 *   - 去重：同一信号（code + 日期）绝不重复买入；只在有真实信号 + 真实报价时记账，
 *     绝不为凑数生成不存在的交易。
 *   - 空仓是正常结论，不降标准硬塞。
 *
 * 账本：data/live/papersim/account.json（跨日持久账户状态，有记忆）
 *       + data/live/papersim.jsonl（append-only 事件流水，可追溯）。
 *   引擎本身是纯函数，落盘由后端（tdx_bridge.py / live_record.js）负责。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(
    require('./auction_order.js'));
  else root.PS = factory(root.AO);
})(typeof self !== 'undefined' ? self : this, function (AO) {
  'use strict';

  var TB = (typeof window !== 'undefined' && window.TEXTBOOK) ? window.TEXTBOOK
    : (typeof require === 'function' ? require('./textbook.js') : null);
  /** 龙行刺《龙头猎手交易体系》细则引擎：五阶段仓位、连板高度、量能 */
  var LXS = (typeof window !== 'undefined' && window.LXS) ? window.LXS
    : (typeof require === 'function' ? require('./textbook_lxs.js') : null);

  var INIT_CAPITAL = 100000;         // 本金 10 万
  var STOP_RATE = 0.965;             // 止损线 = 买入价 × 0.965（与 AO 一致：-3.5%）
  var T_OPEN = 93000;                // 9:30:00 连续竞价开始
  var T_BUY_END = 145700;            // 14:57:00 买入截止（收盘集合竞价前停止开新仓；v1.14.22 起全天可条件触发买入）
  var T_CLOSE = 150000;              // 15:00:00 收盘
  var DAILY_DRAWDOWN_LIMIT = -0.05;  // 单日回撤停手线：当日账户浮亏达 -5% 停止开新仓，只做持仓管理（庄主「定义风险」）
  var MAIN_PREFIX = ['600', '601', '603', '605', '000', '001', '002', '003'];

  function num(v, fb) { return (v == null || v === '' || isNaN(v) || !isFinite(v)) ? fb : Number(v); }
  function r2(v) { return v == null || !isFinite(v) ? null : +Number(v).toFixed(2); }
  function isMain(code) { return MAIN_PREFIX.indexOf(String(code || '').slice(0, 3)) >= 0; }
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
  function isWeekend(d) {
    var day = (d || new Date()).getDay();
    return day === 0 || day === 6;
  }

  /**
   * 交易日阶段（模拟交易只发生在 9:30 之后）
   *   pre       9:30 前，未开盘，不产生任何交易
   *   buywin    9:30–14:57 条件买入窗口（全天任何时刻现价进买点区间即买；v1.14.22 起不再限早盘）
   *   trading   14:57–15:00 收盘集合竞价（停止开新仓，只做卖出/持仓管理）
   *   after     15:00 后，收盘，当日不再交易
   *   holiday   周末/休市
   */
  function phase(now) {
    var t = now || new Date();
    if (isWeekend(t)) return { key: 'holiday', label: '周末休市', trading: false, canBuy: false };
    var s = hms(t);
    if (s < T_OPEN) return { key: 'pre', label: '未开盘（<9:30）', trading: false, canBuy: false };
    if (s <= T_BUY_END) return { key: 'buywin', label: '条件买入窗口 9:30–14:57（全天触发）', trading: true, canBuy: true };
    if (s <= T_CLOSE) return { key: 'trading', label: '尾盘收盘集合竞价（停止开新仓）', trading: true, canBuy: false };
    return { key: 'after', label: '已收盘', trading: false, canBuy: false };
  }

  /**
   * 用「小冰第一步战法」把一只竞价候选翻译成可执行的模拟买点。
   * 直接复用 AO.judge：主板 / 只收 S 级（≥82 分且昨日 ≥2 板）/ 高开 3~5%。
   * A 级只观察、不建仓（AO.judge 会直接 drop），B/C/D 进不了 picks。
   * 返回 null 表示不合口径（不买）；否则返回挂单/止损/仓位信息。
   */
  function plan(p, ctx) {
    ctx = ctx || {};
    if (!AO || !AO.judge) return null;
    var j = AO.judge(p, ctx);
    if (!j || j.act !== 'order') return null;
    var px = num(j.aucPrice, num(j.orderLow, null));
    var lo = num(j.orderLow, px);
    var hi = num(j.orderHigh, px);
    var mid = (lo + hi) / 2;
    var stop = num(j.stop, r2(px * STOP_RATE));
    return {
      code: String(p.code), name: p.name, grade: j.grade, score: j.score,
      gap: j.gap, aucPrice: px, orderLow: lo, orderHigh: hi,
      stop: stop, lu: num(p.lu, num(p.limitUp, 0)),
      why: j.why, reasons: j.reasons || [],
      // ── 教材依据（庄主 + 周期女王），随信号带下来 ──
      expectation: p.expectation || null,   // 庄主《短线预期与超预期》超预期判定
      resonance: p.resonance || null,       // 庄主《第四讲》竞价三要素共振
      relay: (TB && TB.relayPath) ? TB.relayPath(p) : null,  // 庄主《稳健打板圣经》接力路径
      heightBlocked: !!p.heightBlocked,
      // ── 龙行刺依据（v3.3）────────────────────────────────
      lxs: p.lxs || null
    };
  }

  /**
   * 计算模拟买入股数与金额。
   * 仓位口径（v3.2 教材化）：
   *   基准仓位 S 级 20% / A 级 10%（与 AO.build 一致）；
   *   再乘以「周期阶段仓位上限系数」（周期女王《仓随势动》：弱势取势止于三分、强势止于七分、
   *   永不满仓；退潮/余温/切割/冰点 = 0 成，空仓）。
   *   阶段上限：confirm 70% 总仓 / 单票 40%；yunhua 30% / 单票 20%；
   *              ice 5%；retreat/cut/yuwin = 0（直接不买）。
   * 按买入价中值取整到 100 股。可用资金不足时按整手下调，买不起就不买。
   */
  function size(pl, available, cap, phase) {
    // 2026-12-07 闸门：只有 S 级会走到这里（A 级已被 AO.judge 拦掉），基准 20%。
    // 0.10 只作兜底，正常不会命中。
    var pct = pl.grade === 'S' ? 0.20 : 0.10;
    var mid = (num(pl.orderLow, 0) + num(pl.orderHigh, 0)) / 2;
    var limit = phaseLimit(phase);

    // 周期阶段禁止出手 → 不买（教材：退潮期最好的方式是空仓）
    if (limit.pct <= 0) return null;

    // limit.pct / limit.per 都是「百分数」（如 70 = 70%），换算成小数再乘本金。
    var pctTotal = limit.pct / 100;      // 该阶段总仓位上限
    var pctPer = limit.per / 100;        // 该阶段单票仓位上限
    var budget = Math.min(available, cap * pct, cap * pctPer, cap * pctTotal);
    if (!mid || mid <= 0) return null;
    var shares = Math.floor(budget / mid / 100) * 100;
    if (shares < 100) return null;           // 一手都买不起 → 不买
    var amount = r2(shares * mid);
    if (amount > available + 1e-6) {          // 兜底：资金不够则按可用资金再取整
      shares = Math.floor(available / mid / 100) * 100;
      if (shares < 100) return null;
      amount = r2(shares * mid);
    }
    return { shares: shares, amount: amount, price: r2(mid), positionPct: pct,
      posLimit: limit.text, basePct: pct };
  }

  /** 周期女王六阶段 → 龙行刺五阶段 的对照（只映射两边都有意义的阶段） */
  var LXS_PHASE_MAP = {
    confirm: 'confirm',        // 确认攻击 → 主线确认期
    yunhua: 'chaos',           // 运化攻击 → 轮动混沌期
    accelerate: 'accelerate',  // 主线加速期
    climax: 'climax'           // 主线高潮期
    // ice / retreat / cut / yuwin 在龙行刺五阶段里没有对应（都是 0 成，周期女王更严，无需对照）
  };

  /**
   * 周期阶段 → 仓位上限（周期女王《仓随势动》）
   * 没传阶段时按「阶段不明 = 最多 1 成试错」处理，不假设安全。
   *
   * v3.3 叠加龙行刺《1期第3课》「龙头五阶段与对应操作」：
   *   周期女王给「现在处于哪个阶段」，龙行刺给「这个阶段该做什么、几成仓」。
   *   两个口径**取更严的一个**（min），谁更保守听谁的。
   *   龙行刺没有对应阶段的（如冰点/退潮/切割/余温），一律以周期女王口径为准，不擅自调低。
   */
  function phaseLimit(phase) {
    var base = (TB && TB.positionLimit) ? TB.positionLimit(phase)
      : { pct: 10, per: 10, text: '阶段不明：最多 1 成试错（看不懂的阶段不做）' };
    if (!LXS || !LXS.dragonPhase) return base;
    var lxsPhase = LXS_PHASE_MAP[phase];
    if (!lxsPhase) return base;                 // 龙行刺无对应阶段 → 不动
    var d = LXS.dragonPhase(lxsPhase);
    if (!d || !d.ok) return base;
    if (d.pct < base.pct) {
      return { pct: d.pct, per: Math.min(base.per, d.pct),
        text: base.text + '；龙行刺五阶段【' + d.name + '】更严 → 按 ' + d.pct + '% 执行（' + d.act + '）' };
    }
    return { pct: base.pct, per: base.per,
      text: base.text + '；龙行刺五阶段【' + d.name + '】' + d.act };
  }

  /**
   * 主入口：驱动一个交易日的模拟交易。
   *
   * 入参：
   *   acct    账户状态 { capital, cash, positions, trades, ... }（引擎只读必要字段，不直接写盘）
   *   signal  当日竞价信号（signals.jsonl 的一行，含 picks）
   *   quotes  code -> 实时报价 { price, open, high, low, preClose, changePct }
   *   ctx     { now, date, capital, phase（周期阶段 key）, phaseName }
   *
   * 返回：{ actions, cash, positions, trades }
   *   actions  本轮新产生的动作 [{type:'buy'|'sell'|'skip'|'hold', ...}]
   *   trades   完整操作流水（含历史，由调用方合并持久化）
   *
   * 去重：买入前检查 positions 里是否已有该 code（当日/持仓中），有则不再买。
   * 卖出：只卖「昨日及更早买入」的持仓（T+1），当日买入的锁死到今天卖不了。
   */
  function tick(acct, signal, quotes, ctx) {
    ctx = ctx || {};
    var now = ctx.now || new Date();
    var date = ctx.date || ymd(now);
    var cap = num(ctx.capital, num(acct && acct.capital, INIT_CAPITAL));
    var cash = num(acct && acct.cash, cap);
    var positions = (acct && acct.positions) ? acct.positions.slice() : [];
    var trades = (acct && acct.trades) ? acct.trades.slice() : [];
    var actions = [];

    var ph = phase(now);
    if (!ph.trading) {
      return { actions: [], cash: cash, positions: positions, trades: trades,
               phase: ph, date: date, capital: cap, note: ph.label };
    }

    // ── 周期阶段 → 仓位上限（周期女王《仓随势动》）──────────────────
    // 教材：弱势取势止于三分，强势取势止于七分；退潮/余温/切割 = 0 成，空仓休息。
    var limit = phaseLimit(ctx.phase);
    var cycleNote = ctx.phase
      ? ('周期阶段：' + (ctx.phaseName || ctx.phase) + ' → ' + limit.text)
      : ('未接入周期阶段判定 → ' + limit.text + '（不替你假设安全）');

    // ---- 1) 先处理卖出：T+1，只能卖「买入日期 < 今日」的持仓 ----
    //     卖出条件（次日开盘执行线）：
    //       a. 现价跌破止损价 → 次日开盘卖（止损离场）
    //       b. 现价 >= 涨停价 - 0.005（封板）→ 持有（还能再涨，T+1 也不急卖）
    //       c. 冲高：现价高于买入价但未封板 → 按纪律可持有/次日冲高吃溢价，这里不主动追卖
    //      —— 模拟口径统一为「触发止损就次日开盘卖」，其余继续持有。
    var byCode = {};
    positions.forEach(function (pos, i) { byCode[String(pos.code)] = i; });

    Object.keys(byCode).forEach(function (code) {
      var i = byCode[code];
      var pos = positions[i];
      if (!pos || pos.sold) return;
      // T+1：当日买入当日不能卖
      if (String(pos.date) === String(date)) return;
      var q = quotes[code];
      if (!q) return;                       // 没报价不猜，等下一轮
      var cur = num(q.price, 0);
      var stop = num(pos.stop, 0);
      var lu = num(pos.lu, 0);
      var buy = num(pos.buy, 0);
      if (!cur || !stop || !buy) return;

      var reason = null;
      // 封板：持有，不卖（庄主：封住涨停说明资金认可，次日还有溢价）
      if (lu > 0 && cur >= lu - 0.005) {
        return;
      }
      // 跌破止损线 → 卖出（次日开盘执行线）
      if (cur <= stop) {
        reason = '跌破止损 ' + stop + '（买入 ' + buy + ' 的 -3.5%），次日开盘执行线离场';
      }

      if (!reason) return;

      var px = cur;                          // 模拟：按触发时现价成交（保守口径）
      var amount = r2(px * pos.shares);
      cash = r2(cash + amount);
      pos.sold = true;
      pos.sellPrice = px;
      pos.sellAt = hhmm(now);
      pos.sellDate = date;
      pos.sellReason = reason;
      pos.pnl = r2((px - buy) * pos.shares);
      pos.pnlPct = r2(((px / buy) - 1) * 100);

      var tr = {
        type: 'sell', date: date, at: hhmm(now), code: code, name: pos.name,
        price: px, shares: pos.shares, amount: amount, reason: reason,
        cashAfter: cash
      };
      trades.push(tr);
      actions.push(tr);
    });

    // ---- 2) 再处理买入：小冰第一步战法选票 ----
    //     买入窗口约束（v1.14.22）：全天 9:30–14:57 条件触发，14:57 收盘集合竞价前停止开新仓；
    //     是否可买由 phase().canBuy 决定，具体买点由 AO.judge 的买点区间过滤（下方 plan()）。
    var picks = (signal && signal.picks) || [];
    // 已持仓（含今日已买）的 code 不再重复买
    var holdingCodes = {};
    positions.forEach(function (p) { if (p && !p.sold) holdingCodes[String(p.code)] = 1; });

    var buyOrder = picks
      .map(function (p) {
        var pl = plan(p, ctx);
        return pl ? { p: p, pl: pl } : null;
      })
      .filter(Boolean)
      .sort(function (a, b) {
        var gr = { S: 0, A: 1 };
        var d = (gr[a.pl.grade] == null ? 9 : gr[a.pl.grade]) - (gr[b.pl.grade] == null ? 9 : gr[b.pl.grade]);
        return d !== 0 ? d : num(b.pl.score, 0) - num(a.pl.score, 0);
      });

    for (var k = 0; k < buyOrder.length; k++) {
      var it = buyOrder[k];
      var code = it.pl.code;
      if (holdingCodes[code]) continue;        // 去重：同一信号不重复买
      // 买入窗口约束：14:57 收盘集合竞价前才开新仓（v1.14.22 起全天条件触发，不再限早盘）
      if (!ph.canBuy) continue;

      // ── 风控优先级 1：单日回撤停手（庄主「定义风险」：先想风险，不是盈利）──
      //   必须在周期仓位/总仓校验之前：回撤停手是账户级红线，
      //   仓位上限只是单次下单约束，回撤触顶时任何理由都不该再开新仓。
      if (dailyDrawdown({ capital: cap, cash: cash, positions: positions }, quotes) <= DAILY_DRAWDOWN_LIMIT) {
        actions.push({ type: 'skip', date: date, at: hhmm(now), code: code, name: it.pl.name,
          reason: '当日回撤已达 -5% 停手线，停止开新仓（只做持仓管理）' });
        continue;
      }

      // ── 周期阶段红线：退潮/余温/切割/冰点 → 0 成，直接不买 ──
      if (limit.pct <= 0) {
        actions.push({ type: 'skip', date: date, at: hhmm(now), code: code, name: it.pl.name,
          reason: cycleNote + ' —— 教材规定该阶段空仓，不开新仓' });
        continue;
      }
      // ── 总仓位占用校验：该阶段总仓上限（周期女王：弱势三分、强势七分、永不满仓）──
      var heldValue = 0;
      positions.forEach(function (p) {
        if (p && !p.sold) {
          var q = quotes && quotes[p.code];
          var cur = q ? num(q.price, 0) : num(p.buy, 0);
          heldValue += (cur || 0) * num(p.shares, 0);
        }
      });
      if (heldValue >= cap * (limit.pct / 100)) {
        actions.push({ type: 'skip', date: date, at: hhmm(now), code: code, name: it.pl.name,
          reason: '总仓位已到该阶段上限（' + limit.text + '，当前约 '
            + r2(heldValue / cap * 100) + '%），不再加仓' });
        continue;
      }
      // 一字板 / 封死涨停买不进：现价封死在涨停价附近，模拟里也买不进去，跳过
      var q = quotes[code];
      if (q) {
        var luNow = num(q.limitUp, 0);
        var curNow = num(q.price, 0);
        // 已封死涨停（现价 ≈ 涨停价），或一字板开盘（开盘价即涨停价且现价未打开）
        if (luNow > 0 && curNow >= luNow - 0.005) {
          actions.push({ type: 'skip', date: date, at: hhmm(now), code: code, name: it.pl.name,
            reason: '一字板/封死涨停，买不进，跳过' });
          continue;
        }
      }
      var s = size(it.pl, cash, cap, ctx.phase);
      if (!s) continue;                        // 资金不足 / 买不起整手 / 阶段限仓 → 跳过

      // 教材依据快照：记进持仓与流水，事后能回头验证「当时为什么买」
      var basis = {
        cycle: cycleNote,
        posLimit: limit.text,
        grade: it.pl.grade,
        expectation: it.pl.expectation || null,
        resonance: it.pl.resonance || null,
        relay: it.pl.relay || null,
        // ── 龙行刺依据（v3.3）──────────────────────────────
        lxsHeight: (it.pl.lxs && it.pl.lxs.height) || null,   // 连板高度（回测同向）
        lxsAmount: (it.pl.lxs && it.pl.lxs.amount) || null,   // 昨日量能（回测同向）
        lxsFunnel: (it.pl.lxs && it.pl.lxs.funnel) || null,   // 教材漏斗体检（仅提示）
        lxsOneWord: (it.pl.lxs && it.pl.lxs.oneWord) || null, // 昨日一字 → 不买
        lxsExpect: (it.pl.lxs && it.pl.lxs.expect) || null,   // 分歧节点→高度预期
        reasons: it.pl.reasons || []
      };

      var pos = {
        code: code, name: it.pl.name, grade: it.pl.grade, score: it.pl.score,
        date: date, buyAt: hhmm(now),
        buy: s.price, shares: s.shares, amount: s.amount,
        stop: it.pl.stop, lu: it.pl.lu,
        positionPct: s.positionPct,
        cycle: ctx.phase || null, cycleName: ctx.phaseName || null,
        basis: basis,
        why: it.pl.why, reasons: it.pl.reasons,
        sold: false, sellPrice: null, sellAt: null, sellDate: null,
        sellReason: null, pnl: null, pnlPct: null
      };
      cash = r2(cash - s.amount);
      positions.push(pos);
      holdingCodes[code] = 1;

      var trBuy = {
        type: 'buy', date: date, at: hhmm(now), code: code, name: it.pl.name,
        price: s.price, shares: s.shares, amount: s.amount,
        reason: (it.pl.why || '') + '（' + (it.pl.reasons && it.pl.reasons[0] ? it.pl.reasons[0] : '小冰第一步战法') + '）',
        cycle: cycleNote, posLimit: limit.text, basis: basis,
        cashAfter: cash
      };
      trades.push(trBuy);
      actions.push(trBuy);
    }

    // ---- 3) 汇总 ----
    var posValue = 0;
    positions.forEach(function (p) {
      if (p.sold) return;
      var q = quotes[p.code];
      var cur = q ? num(q.price, 0) : num(p.buy, 0);
      p.markPrice = cur || null;
      posValue += (cur || 0) * p.shares;
    });

    return {
      actions: actions,
      cash: cash,
      positions: positions,
      trades: trades,
      phase: ph, date: date, capital: cap,
      note: actions.length ? ('本轮 ' + actions.length + ' 笔：' +
        actions.map(function (a) { return (a.type === 'buy' ? '买' : '卖') + a.name; }).join('、')) :
        '无操作（' + (buyOrder.length ? '候选已持仓或资金不足' : '无符合小冰第一步战法的标的') + '）'
    };
  }

  /**
   * 单日浮亏比例（供「单日-5%回撤停手」风控使用）。
   * 口径：用「今日开盘基准」（现金 + 各持仓按今日开盘价计值）为分母，
   * 与当前市值（现金 + 持仓按现价计值）比较，得出当日回撤。
   * 若无今日开盘价，退化为用买入成本，保证有值可算。
   */
  function dailyDrawdown(acct, quotes) {
    var cap = num(acct && acct.capital, INIT_CAPITAL);
    var cash = num(acct && acct.cash, 0);
    var pos = (acct && acct.positions) || [];
    var openBase = cash;
    var curVal = cash;
    pos.forEach(function (p) {
      if (p.sold) return;
      var q = quotes && quotes[p.code];
      var open = q ? num(q.open, 0) : 0;   // 今日开盘价
      var cur = q ? num(q.price, 0) : num(p.buy, 0);
      var base = open > 0 ? open : num(p.buy, 0);  // 无开盘价则用成本价兜底
      openBase += base * p.shares;
      curVal += (cur || 0) * p.shares;
    });
    if (openBase <= 0) return 0;
    return (curVal - openBase) / openBase;
  }

  /**
   * 复盘 / 错题本：把已结算持仓按「纪律本质」归类（周期女王「千金方」思想——按本质归类而非表象）。
   * 入参：acct（账本），含 positions（sold=true 的是已结算）、trades。
   * 返回：{ summary, lessons }，lessons 按纪律本质分组，供页面可视化展示。
   */
  var DISCIPLINE = {
    // 纪律本质分类（key -> 中文名 + 判定描述）
    stop_loss:      { name: '止损纪律',    hint: '跌破 -3.5% 止损线时，是否次日开盘果断离场' },
    chase_high:     { name: '追高/接飞刀', hint: '高开 >7% 或盘中追高，次日吃溢价反被杀' },
    hold_too_long:  { name: '恋战不卖',    hint: '个股示弱（失去自强/封不住板）仍持有，不等反弹' },
    wrong_cycle:    { name: '周期不对',    hint: '退潮/余温期强行开仓，被通杀' },
    wrong_pick:     { name: '选票错误',    hint: '信号本身不成立（非主线/量能不足/一字买不进硬排）' },
    size_error:     { name: '仓位失控',    hint: '超过单票 20% 上限或满仓一只' },
    other:          { name: '其他',        hint: '未能归入以上类别的亏损' }
  };

  /** 把一笔已结算持仓归类到纪律本质。返回 DISCIPLINE 的 key。 */
  function classifyLesson(pos) {
    var r = String(pos.sellReason || '');
    var gap = num(pos.gap, null);
    var pnlPct = num(pos.pnlPct, 0);
    // 1) 高开追高：gap > 7%（超出甜点区上沿）
    if (gap != null && gap > 7) return 'chase_high';
    // 2) 周期不对：余温/孕化/退潮/情绪（周期女王的「周期不对就不出手」是最高优先级纪律）
    if (/余温|孕化|退潮|情绪/.test(r)) return 'wrong_cycle';
    // 3) 止损执行（跌破止损离场）：sellReason 含「止损」→ 归 stop_loss
    if (/止损/.test(r)) return 'stop_loss';
    // 4) 恋战：个股示弱 / 失去自强 / 冲高回落 / 封不住（但不含"退潮"——那已归周期）
    if (/示弱|失去自强|恋战|冲高回落|封不住/.test(r)) return 'hold_too_long';
    // 5) 选票错误：一字/量能/炸板/非主线
    if (/一字|量能|炸板|非主线|主线/.test(r)) return 'wrong_pick';
    // 6) 仓位失控
    if (/仓位|满仓|超上限/.test(r)) return 'size_error';
    // 7) 兜底：亏损归 other
    if (pnlPct < 0) return 'other';
    return null; // 盈利单不归入错题本
  }

  function review(acct) {
    var positions = (acct && acct.positions) || [];
    var settled = positions.filter(function (p) { return p && p.sold && p.pnl != null; });
    var lessons = {};
    var win = 0, loss = 0, totalPnl = 0, maxLoss = 0, maxWin = 0;
    settled.forEach(function (p) {
      var pnl = num(p.pnl, 0);
      totalPnl += pnl;
      if (pnl >= 0) { win++; if (pnl > maxWin) maxWin = pnl; }
      else { loss++; if (pnl < maxLoss) maxLoss = pnl; }
      var k = classifyLesson(p);
      if (!k) return; // 盈利单不记错题
      if (!lessons[k]) lessons[k] = [];
      lessons[k].push({
        code: p.code, name: p.name, grade: p.grade,
        buy: p.buy, sellPrice: p.sellPrice, shares: p.shares,
        pnl: r2(pnl), pnlPct: r2(num(p.pnlPct, 0)),
        buyDate: p.date, sellDate: p.sellDate,
        reason: p.sellReason || '', why: p.why || ''
      });
    });
    var total = win + loss;
    var summary = {
      settled: settled.length, win: win, loss: loss,
      winRate: total ? r2(win / total * 100) : null,
      totalPnl: r2(totalPnl),
      maxLoss: r2(maxLoss), maxWin: r2(maxWin)
    };
    // 按分类名称排序，保证输出稳定
    var order = Object.keys(DISCIPLINE);
    var sorted = {};
    order.forEach(function (k) { if (lessons[k]) sorted[k] = lessons[k]; });
    Object.keys(lessons).forEach(function (k) { if (!sorted[k]) sorted[k] = lessons[k]; });
    return { summary: summary, lessons: sorted };
  }

  /** 账户总市值 / 浮动盈亏（供页面展示）。用账本 capital，不用硬编码 INIT_CAPITAL。 */
  function equity(acct, quotes) {
    var cap = num(acct && acct.capital, INIT_CAPITAL);
    var cash = num(acct && acct.cash, 0);
    var pos = (acct && acct.positions) || [];
    var mv = 0, cost = 0;
    pos.forEach(function (p) {
      if (p.sold) return;
      var q = quotes && quotes[p.code];
      var cur = q ? num(q.price, 0) : num(p.buy, 0);
      mv += (cur || 0) * p.shares;
      cost += num(p.amount, 0);
    });
    var total = r2(cash + mv);
    var pnl = r2(total - cap);
    return {
      capital: cap, cash: r2(cash),
      marketValue: r2(mv), total: total,
      pnl: pnl, pnlPct: r2((pnl / cap) * 100),
      cost: r2(cost),
      positions: pos.filter(function (p) { return !p.sold; }).length
    };
  }

  return {
    INIT_CAPITAL: INIT_CAPITAL,
    STOP_RATE: STOP_RATE,
    T_BUY_END: T_BUY_END,
    DAILY_DRAWDOWN_LIMIT: DAILY_DRAWDOWN_LIMIT,
    MAIN_PREFIX: MAIN_PREFIX,
    phase: phase,
    phaseLimit: phaseLimit,
    plan: plan,
    size: size,
    tick: tick,
    equity: equity,
    dailyDrawdown: dailyDrawdown,
    review: review,
    classifyLesson: classifyLesson,
    DISCIPLINE: DISCIPLINE,
    isMain: isMain,
    ymd: ymd,
    hhmm: hhmm
  };
});
