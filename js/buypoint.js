/**
 * 今日买点（BUY POINT）—— 交易时唯一要看的页面
 *
 * 设计原则（别推翻）：
 *   1. 只回答一个问题：**现在这个时刻，我该买什么、挂什么价、买多少、跌破哪走**。
 *      不解释战法、不摆指标、不讲道理。道理在「战法辅助」页里。
 *   2. 一切判断都来自 AUCTION 已经算好的字段（grade / buyable / plan），
 *      这里只做「用现价去比对买点」这一件事，绝不重新打分。两套逻辑必然打架。
 *   3. 每个状态都必须给出**动作**（买 / 等 / 别追 / 走），只给颜色不给动作等于没说。
 *
 * 状态机（judge）：
 *   现价 vs 买点区间 vs 止损价 vs 涨停价 —— 四个数比大小，没有模糊地带。
 *
 * UMD：浏览器挂 window.BP，Node 里 require 同一份（测试口径与页面必须一致）。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./board.js'));
  else root.BP = factory(root.BOARD);
})(typeof self !== 'undefined' ? self : this, function (BOARD) {
  var BP_VERSION = '1.0.0';

  /* ---------------- 小工具 ---------------- */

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
  function money(n) {
    var v = num(n, 0);
    if (v >= 1e8) return (v / 1e8).toFixed(2).replace(/\.?0+$/, '') + '亿';
    if (v >= 1e4) return (v / 1e4).toFixed(1).replace(/\.0$/, '') + '万';
    return String(Math.round(v));
  }
  function ymd(d) {
    var t = d || new Date();
    return t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0');
  }
  /**
   * 日期归一化。后端给的 auctionDate 是 '20261124' 这种 8 位数字，
   * 前端 ymd() 是 '2026-11-24'。不归一会把今天的数据判成"昨天的"，整页作废。
   */
  function normDate(s) {
    var v = String(s == null ? '' : s).replace(/[^0-9]/g, '');
    if (v.length === 8) return v.slice(0, 4) + '-' + v.slice(4, 6) + '-' + v.slice(6, 8);
    return String(s == null ? '' : s);
  }
  function hms(d) {
    var t = d || new Date();
    return [t.getHours(), t.getMinutes(), t.getSeconds()].map(function (x) { return String(x).padStart(2, '0'); }).join(':');
  }

  /* ---------------- 时段 ---------------- */

  /**
   * 当前处于交易的哪个阶段。
   * decisive = 9:25 竞价结果是否已经出来（没出来之前任何"买点价"都是上一交易日的，不能用）
   * live     = 现价是否还在跳动（决定要不要高频刷新）
   */
  /**
   * 三个大阶段（2026-12-01 按用户交易时段切分）。
   * 细分时段（phase.key）照旧保留，但页面顶部只显示这三个——因为它回答的是
   * 「现在这个钟点，我该做哪件事」，比十六个细分状态更有用。
   *
   *   buy    9:15–14:57  竞价选股 + 全天条件触发买入（v1.14.22 起取消“仅早盘可下单”）
   *   sell   14:57–15:30 尾盘收尾：停止开新仓，持仓兑现
   *   review 15:30–次日9:15 盘后复盘
   */
  var STAGE = {
    buy: { key: 'buy', label: '竞价选股 · 全天买', range: '9:15–14:57', act: '选股 → 条件触发买入',
      hint: '9:25 竞价定名单；全天任何时刻现价进入买点区间（竞价价 -0.5%~+1%）即买（教材：低吸/半路是全天盘中动作）；14:57 后停止开新仓' },
    sell: { key: 'sell', label: '尾盘收尾', range: '14:57–15:30', act: '停止开新仓 · 持仓兑现',
      hint: '14:57 收盘集合竞价前停止开新仓。昨日买入的持仓兑现——回测 1239 笔显示尾盘卖优于开盘卖，14:50 前后处理' },
    review: { key: 'review', label: '盘后复盘', range: '15:30–次日 9:15', act: '复盘 → 备选',
      hint: '复盘当日、筛明日候选；次日 9:15 竞价开始验证' },
  };

  /**
   * 时段机 —— v1.14.22 起取消“仅早盘可下单”，窗口按教材全天买点重划：
   *   用户做不到 9:24 挂单/9:25 撮合，最快 9:30 开盘后成交，且可能比开盘价稍高。
   *   → 9:15-9:25 竞价只用来「选股」（9:20 后量价才真实），不是成交窗口。
   *   → 买入窗口 = 9:30-14:57 全天连续：现价进入买点区间即买（开盘价 -0.5%~+1%，容忍滑点），
   *     盘中回踩买点下限企稳同样可买（教材：DC 低吸/半路是全天盘中动作，不限早盘）。
   *   → 14:57 后（收盘集合竞价）停止开新仓，进入持仓兑现窗口（当日买入的仍不能卖，T+1）。
   *
   * 教材依据：庄主《集合竞价》9:20-9:25 量价真实；《短线市场三大定律》10 点前的板有溢价、
   *   物极必反（高潮不打板）；周期女王先判周期再出手。
   *
   * 卖出窗口 10:30–15:30 的额外依据（本机 240 日 1239 笔回测，2026-12-01）：
   *   次日开盘相对前日收盘平均跳空 -0.226%，而卖出日盘中「收盘/开盘」平均 +0.369%，
   *   → 开盘是卖出日最差的价格，尾盘更好。S/A/B/C/D 五个档位全部同向。
   */
  function phase(now) {
    var t = now || new Date();
    var d = t.getDay();
    var hms = t.getHours() * 10000 + t.getMinutes() * 100 + t.getSeconds();
    var st = function (name) { return STAGE[name]; };
    if (d === 0 || d === 6) {
      return { key: 'holiday', label: '周末休市', decisive: false, live: false, stage: st('review'), hint: '下一个交易日 9:30 开盘后再买' };
    }
    if (hms < 91500) return { key: 'pre', label: '盘前', decisive: false, live: false, stage: st('review'), hint: '9:15 开始才有竞价数据（只用于选股），买入等 9:30 开盘' };
    if (hms < 92000) return { key: 'auction_open', label: '竞价可撤单', decisive: false, live: true, stage: st('buy'), hint: '9:15-9:20 可撤单，主力会诱多诱空，别当真' };
    if (hms < 92500) return { key: 'auction_locked', label: '竞价锁单中', decisive: false, live: true, stage: st('buy'), hint: '9:20-9:25 不可撤单，量价才真实——这段只用来选股，不是成交窗口' };
    // 9:25-9:30：竞价结果已出、选股名单已定（结论可以给），但还不能成交。
    // 所以 decisive=true（结论确定），文案强调 9:30 开盘才下单。
    if (hms < 93000) return { key: 'auction_done', label: '竞价已定 · 等开盘', decisive: true, live: true, stage: st('buy'), hint: '9:25 竞价出结果，名单已定；9:30 开盘后全天条件触发，现价进买点区间就买' };
    if (hms < 103000) return { key: 'early', label: '上午 · 条件买入', decisive: true, live: true, stage: st('buy'), hint: '9:30 起全天条件触发：现价进入买点区间（竞价价 -0.5%~+1%）就买，回踩企稳也可低吸' };
    if (hms < 113000) return { key: 'trade', label: '盘中 · 条件买入', decisive: true, live: true, stage: st('buy'), hint: '全天买点窗口内（至 14:57）：现价进入买点区间即买，不再限早盘' };
    if (hms < 130000) return { key: 'noon', label: '午间休市', decisive: true, live: false, stage: st('buy'), hint: '13:00 继续条件触发买入，窗口一直到 14:57' };
    if (hms < 145700) return { key: 'afternoon', label: '午后 · 条件买入', decisive: true, live: true, stage: st('buy'), hint: '全天买点窗口内：现价进入买点区间即买；14:57 后停止开新仓' };
    if (hms < 150000) return { key: 'tail', label: '尾盘收尾 · 停止开新仓', decisive: true, live: true, stage: st('sell'), hint: '收盘集合竞价阶段，不再开新仓；持仓留到 14:50 前后该处理的已处理' };
    if (hms < 153000) return { key: 'closed', label: '已收盘', decisive: true, live: false, stage: st('review'), hint: '今天结束了，明天 9:30 开盘后继续全天条件触发买入' };
    return { key: 'after', label: '盘后复盘', decisive: true, live: false, stage: st('review'), hint: '复盘当日、筛明日候选；次日 9:15 竞价开始验证' };
  }

  /** 当前大阶段（buy / sell / review），给页面顶部时段条用 */
  function stageOf(now) { return phase(now).stage; }

  /** 当前时段是不是「买入窗口」（v1.14.22 起 = 9:30-14:57 全天，14:57 收盘集合竞价前截止） */
  function isBuyWindow(ph) {
    return !!ph && (ph.key === 'early' || ph.key === 'trade' || ph.key === 'noon' || ph.key === 'afternoon');
  }

  /* ---------------- 买点区间 ---------------- */

  /**
   * 与 auction.js buildPlan 完全同一口径。
   * 优先用 plan 里已经算好的数值（v3.1 起 buildPlan 会写 buyLow/buyHigh），
   * 老数据没有就按同样的规则重算一遍，保证不会出现"页面和战法页价格不一样"。
   */
  function zone(p) {
    var plan = (p && p.plan) || {};
    if (num(plan.buyLow, null) != null && num(plan.buyHigh, null) != null) {
      return { low: r2(num(plan.buyLow)), high: r2(num(plan.buyHigh)) };
    }
    var px = num(p && p.aucPrice, 0);
    if (!px) return { low: null, high: null };
    if (p.ystatus === 'broken' && num(p.gap, 0) >= 2) {
      return { low: r2(px * 1.01), high: r2(px * 1.03) };
    }
    // 兜底口径与 auction_order.js 一致：开盘价 -0.5%~+1%（上限容忍 9:30 下单滑点）
    return { low: r2(px * 0.995), high: r2(px * 1.01) };
  }

  /** 止损价：与 buildPlan 一致（aucPrice × 0.965），老数据兜底 */
  function stopOf(p) {
    var plan = (p && p.plan) || {};
    if (num(plan.stopPrice, null) != null) return r2(num(plan.stopPrice));
    var px = num(p && p.aucPrice, 0);
    return px ? r2(px * 0.965) : null;
  }

  /* ---------------- 单只票实时判定 ---------------- */

  /**
   * @param p  AUCTION picks 里的一项
   * @param q  /api/quotes 的报价（可为 null，比如盘前没数据）
   * @param ph phase() 结果
   * @returns {key,tone,tag,action,cur,zone,stop,gapPct}
   *   tone: buy(能买) | ok(略高也能) | wait(等) | warn(别追) | bad(走/别碰) | limit(买不到) | gray(没数据)
   */
  function judge(p, q, ph) {
    var z = zone(p);
    var stop = stopOf(p);
    var lu = num(p && p.limitUp, 0);
    var cur = q ? num(q.price, 0) : 0;
    var base = { cur: cur ? r2(cur) : null, zone: z, stop: stop };

    function out(key, tone, tag, action) {
      return Object.assign(base, { key: key, tone: tone, tag: tag, action: action });
    }

    // ---- 账户只买主板：非主板的票任何时段都不给买点 ----
    // 这是账户约束，不是行情判断，所以排在时段判断之前（不然会先被"窗口已过"盖掉）
    if (BOARD && !BOARD.isMain(p && p.code)) {
      return out('noboard', 'gray', '非主板·买不了',
        '这是' + BOARD.boardName(p.code) + '，你的账户只做主板，直接跳过');
    }

    // ---- 先判「现在是不是买点窗口」----
    // v1.14.22 起取消早盘限制：9:30-14:57 全天条件触发（9:25 竞价只选股，不成交）。
    // 只有收盘集合竞价（14:57-15:00）及盘后才是 offwindow。
    if (ph) {
      var k = ph.key;
      if (k === 'tail' || k === 'closed' || k === 'after') {
        return out('offwindow', 'gray', '今日买入已截止',
          '买入窗口 = 9:30–14:57（全天条件触发）；14:57 收盘集合竞价前已停止开新仓，明天再来');
      }
      // 竞价还没定，买点价是上一交易日的，不能当今天的用
      if (!ph.decisive && k !== 'auction_done') {
        return out('pending', 'gray', '等竞价', '9:25 竞价出结果后生成买点，9:30 开盘后全天条件触发买入');
      }
    }
    if (!cur) {
      return out('noquote', 'gray', '没行情', '点「刷新」重取一次；还不行就看行情软件');
    }

    if (lu > 0 && cur >= lu - 0.0001) {
      return out('limit', 'limit', '已封板', '买不到了，撤单别排（排队大概率不成交）');
    }
    if (stop && cur <= stop) {
      return out('stop', 'bad', '已破位', '跌破 ' + stop.toFixed(2) + ' 了，别买。手上若已有：今天买的今天不能卖（T+1），以前买的按纪律走');
    }
    // 高出买点上限 1% 就算追高。为什么是 1% 不是 2%：
    // 回测里 gap 4-7% 是甜点，7-8% 已经是负期望；竞价价再往上走 1%，
    // 相当于把一只 5% 高开的票买成 6%，已经从甜点区滑到边缘了。
    if (z.high && cur > z.high * 1.01) {
      return out('chase', 'warn', '已冲高', '高出买点 ' + ((cur / z.high - 1) * 100).toFixed(1) + '%，追进去就是接最后一棒，放弃');
    }
    if (z.high && cur > z.high) {
      return out('above', 'ok', '略高于买点', '比买点高一点点（' + ((cur / z.high - 1) * 100).toFixed(1) + '%），可以小仓接，别满仓');
    }
    if (z.low && cur >= z.low) {
      var how = (ph && ph.key === 'auction_done')
        ? '9:30 开盘后按 ' + cur.toFixed(2) + ' 附近买（买点区间内），股数见下表'
        : '现在就买 ' + cur.toFixed(2) + '，股数见下表';
      return out('in', 'buy', '就在买点', how);
    }
    // 低于买点下限
    if (cur <= num(p.aucPrice, cur) * 0.98) {
      return out('weak', 'bad', '走弱了', '跌穿竞价价 2%，说明竞价那波买盘被打掉了，别接');
    }
    return out('below', 'wait', '等站回', '现价 ' + cur.toFixed(2) + '，等它站回 ' + z.low.toFixed(2) + ' 以上再买');
  }

  /* ---------------- 今日总结论 ---------------- */

  /** 能买的票 = S/A 级且 buyable（B 级要开盘确认，不算"现在买"） */
  function execPicks(r) {
    if (!r || !r.picks) return [];
    return r.picks.filter(function (p) {
      // 只买主板：创业板/科创板/北交所不进执行清单，否则"买几只"会算多
      if (BOARD && !BOARD.isMain(p.code)) return false;
      return (p.grade === 'S' || p.grade === 'A') && p.buyable;
    });
  }

  /**
   * @param r      AUCTION.build 结果
   * @param quotes {code: quote}
   * @param now    Date
   * @returns {key,tone,title,sub,count,rows,why[],stale}
   *   key: nodata | stale | empty | buy | wait | over | pending
   */
  function verdict(r, quotes, now) {
    var t = now || new Date();
    var ph = phase(t);
    quotes = quotes || {};

    if (!r) {
      return { key: 'nodata', tone: 'gray', title: '还没取数', sub: '点右上角刷新，或等几秒自动加载', count: 0, rows: [], why: [], ph: ph };
    }

    // 数据不是今天的 → 说清楚，别让人拿昨天的票今天买
    var aucDate = normDate(r.meta && r.meta.auctionDate);
    var stale = !!(aucDate && aucDate !== ymd(t));

    var exec = execPicks(r);
    var rows = exec.map(function (p) {
      var j = judge(p, quotes[p.code], ph);
      return { p: p, j: j };
    });

    // 还能动手的：就在买点 / 略高于买点
    var canNow = rows.filter(function (x) { return x.j.tone === 'buy' || x.j.tone === 'ok'; });
    var waiting = rows.filter(function (x) { return x.j.tone === 'wait'; });
    var why = [];
    var v = r.verdict || {};

    // 竞价还没定：先等。此时即使数据是上一交易日的也不用报警，
    // 只在副标题里说清楚"现在看的是哪天的"，免得用户以为今天已经有结论了。
    if (!ph.decisive) {
      return {
        key: 'pending', tone: 'gray', title: '等竞价',
        sub: stale ? ('现在显示的是 ' + aucDate.slice(5) + ' 的记录，今天 9:25 出结果后会自动换成今天的')
                   : ph.hint,
        count: 0, rows: rows, why: [], ph: ph, stale: stale,
      };
    }

    if (stale) {
      var d = aucDate ? aucDate.slice(5) : '上次';
      return {
        key: 'stale', tone: 'gray', title: '这不是今天的买点',
        sub: '当前是 ' + d + ' 的竞价数据，今天的 9:25 结果还没出来',
        count: 0, rows: rows, why: ['9:25 之前页面显示的是上一交易日的记录，不能照着买'], stale: true, ph: ph,
      };
    }

    if (!exec.length) {
      // 空仓：把理由摊开，别只给一句"没有"
      if (v.aCount === 0) why.push('今天竞价没有一只达到 A 级（≥82 分），不够格');
      if (v.execCount === 0 && v.aCount > 0) why.push('有 A 级，但全是一字板 / 排队板，买不到');
      if (v.heat != null && v.heat < 40) why.push('情绪分只有 ' + v.heat + '，属于退潮期，做了也容易冲高回落');
      else if (v.heat != null && v.heat < 55) why.push('情绪分 ' + v.heat + '，偏弱，只够最强的做');
      why.push('空仓也是仓位。不买不会亏，乱买才会');
      return {
        key: 'empty', tone: 'empty', title: v.title || '今天空仓',
        sub: v.desc || '没有值得动手的票', count: 0, rows: rows, why: why, ph: ph, heat: v.heat,
      };
    }

    if (!canNow.length) {
      // 有票，但都过了买点 / 封板了 / 破位了
      var kinds = {};
      rows.forEach(function (x) { kinds[x.j.key] = (kinds[x.j.key] || 0) + 1; });

      // 全部取不到现价 → 这是取数问题，不能说成"买点已过"（会让人以为真的错过了）
      if (rows.length && kinds.noquote === rows.length) {
        return {
          key: 'noquote', tone: 'gray', title: '行情没取到',
          sub: '竞价数据有 ' + rows.length + ' 只，但现价没取到，点「立即刷新」重试',
          count: 0, rows: rows, why: ['可能是数据服务刚启动、或行情接口超时；这不是"买点已过"'], ph: ph,
        };
      }

      // 时段不在买点窗口里（收盘集合竞价及盘后）—— 这跟"错过了某只票"是两件事，不能混着说
      if ((kinds.offwindow || 0) === rows.length) {
        return {
          key: 'offwindow', tone: 'gray',
          title: '今日买入已截止',
          sub: '买入窗口 = 9:30–14:57（全天条件触发）；14:57 收盘集合竞价前已停止开新仓',
          count: 0, rows: rows,
          why: [
            '14:57 后是收盘集合竞价，再开新仓属于追尾盘，不在教材买点口径内',
            '今天已经过去，明天 9:25 竞价出名单后，9:30 起全天条件触发买入',
            '现在要看的是手上有没有票：今天买的今天不能卖（T+1），明天开盘处理',
          ], ph: ph,
        };
      }

      if (kinds.limit) why.push('已封涨停，排队买不到');
      if (kinds.chase) why.push('已经冲过买点，追进去就是接最后一棒');
      if (kinds.stop) why.push('已经跌破止损位，不是买点是卖点');
      if (kinds.weak) why.push('竞价买盘被打掉，走弱了');
      if (kinds.noquote) why.push('还有 ' + kinds.noquote + ' 只取不到现价，点「立即刷新」重试');
      if (waiting.length) why.push('还有 ' + waiting.length + ' 只在回踩，等它站回买点');
      if (!why.length) why.push('这几只现在都不在可买区间，等下一次刷新');

      var judged = rows.length - (kinds.noquote || 0);
      return {
        key: 'over', tone: 'warn', title: '买点已过',
        sub: judged + ' 只都错过了，现在不动手', count: 0, rows: rows, why: why, ph: ph,
      };
    }

    var names = canNow.map(function (x) { return x.p.name; });
    return {
      key: 'buy', tone: 'buy',
      title: '买 ' + canNow.length + ' 只',
      sub: names.join('、') + ' —— 现在就在买点里',
      count: canNow.length, rows: rows, why: why, ph: ph,
      heat: v.heat,
    };
  }

  /* ---------------- 仓位换算 ---------------- */

  /**
   * 按本金和该票的仓位上限，算能买多少（整手）。
   * @param cap  本金
   * @param pct  该票仓位百分比（从 plan.position "≤20%" 取）
   * @returns {ok,shares,cost,note}
   */
  function sizing(cap, price, pct) {
    var c = num(cap, 0), px = num(price, 0), pc = num(pct, 0);
    if (!c || !px || !pc) return { ok: false, shares: 0, cost: 0, note: '本金或价格缺失' };
    var budget = c * pc / 100;
    var shares = Math.floor(budget / px / 100) * 100;
    if (shares < 100) {
      return { ok: false, shares: 0, cost: 0, note: '一手要 ' + money(px * 100) + '，本金不够这只' };
    }
    return { ok: true, shares: shares, cost: r2(shares * px), note: '' };
  }

  /** 从 "≤20%" 里取 20；取不到给默认值 */
  function pctOf(txt, fb) {
    var m = String(txt == null ? '' : txt).match(/(\d+(?:\.\d+)?)\s*%/);
    return m ? parseFloat(m[1]) : (fb === undefined ? 20 : fb);
  }

  /** 一手需要多少钱（用于"买不起"提示） */
  function minLot(price) {
    return r2(num(price, 0) * 100);
  }

  /* ---------------- 教材依据 ---------------- */

  /**
   * 把一条打分理由挂到教材出处上。
   *
   * 原则：**只引真实存在的原文**。
   *   - 有 PDF 原文的（庄主《集合竞价》《短线市场三大定律》）引原文句子；
   *   - 纯回测结论的写明"回测 240 天"；
   *   - 课程只引**标题**（庄主竞价系列/周期女王系列…），不编课程内容——那些视频还没逐字转录。
   * 宁可写"回测"，也不要编一句像教材的话。
   */
  function srcOf(text) {
    var s = String(text || '');
    if (/弱转强/.test(s)) {
      return '《集合竞价》原文：「空头转多头（弱转强）挂买单，一般是当前价位往上多挂 1%-3%」';
    }
    if (/高开/.test(s)) {
      return '240 天回测：高开 4%-7% 是唯一正期望区间（教材只讲量价方向，未给具体比例）';
    }
    if (/开板/.test(s)) {
      return '240 天回测：开板次数 IC +0.059（烂板＝筹码换手充分），与直觉相反';
    }
    if (/竞价额占昨日成交/.test(s)) {
      return '庄主《集合竞价》竞价额占比口径：竞价成交额/昨日成交额 ≥4% 有资金抢筹（参考补强：<2亿要10%-20%、>20亿要4%以上，公式 竞额比%=DYNAINFO(15)/REF(AMOUNT,1)*100）';
    }
    if (/昨日成交/.test(s)) {
      return '240 天回测：昨日成交 5-10 亿是流动性与弹性的平衡点（IC +0.061，t=3.44）';
    }
    if (/梯队/.test(s) && /涨停/.test(s)) {
      return '《短线市场三大定律》原文：「选择那些表现最强板块中的最强个股」「是否对板块有带动作用」';
    }
    if (/封单/.test(s)) {
      return '《短线市场三大定律》原文：「最后从分时技术上来看，是否封单最多，是否第一时间涨停，是否竞价开盘最高」';
    }
    return '240 天回测结论';
  }

  /** 这只票该看哪几节课（只写课程标题，代表主题，不代表已转录的原文） */
  function lessonsOf(p) {
    var out = [];
    if (p.ystatus === 'broken') out.push('庄主《龙头战法之弱转强》');
    out.push('庄主《集合竞价干货》');
    if ((p.lbc || 0) >= 2) out.push('庄主《短线市场三大定律》强者恒强');
    else out.push('庄主《集合竞价识别反包》');
    if ((p.sectorCount || 0) >= 5) out.push('周期女王《确认攻击》攻击阵型');
    return out;
  }

  /**
   * 单只票的「依据 · 解析」。
   * 每一块都回答一个"凭什么"：凭什么选它、凭什么这个价、凭什么这个止损、凭什么这个仓位。
   */
  function basisHtml(p, j, cap, open) {
    var z = j.zone, stop = j.stop;
    var pct = pctOf(p.plan && p.plan.position, 20);
    var sz = sizing(cap, j.cur || z.low || p.aucPrice, pct);
    var px = num(p.aucPrice, 0);

    // 1) 凭什么选它
    var picks = (p.reasons || []).map(function (r) {
      return '<li>' + esc(r) + '<em>' + esc(srcOf(r)) + '</em></li>';
    });
    var risks = (p.risks || []).map(function (r) {
      return '<li class="bp-bs-risk">' + esc(r) + '<em>' + esc(srcOf(r)) + '</em></li>';
    });

    // 2) 买点价怎么算的
    var zoneNote;
    if (p.ystatus === 'broken' && num(p.gap, 0) >= 2) {
      zoneNote = '昨日炸板、今日高开 ' + p.gap + '%（弱转强），按教材「挂买单，现价往上 1%-3%」：' +
        px.toFixed(2) + ' × 1.01~1.03 = ' + z.low.toFixed(2) + '~' + z.high.toFixed(2) + '。';
    } else {
      zoneNote = '以 9:30 开盘价（9:25 竞价已定）' + px.toFixed(2) + ' 为基准，买点 -0.5%~+1%（上限容忍下单滑点）：' +
        px.toFixed(2) + ' × 0.995~1.01 = ' + z.low.toFixed(2) + '~' + z.high.toFixed(2) + '。买得比开盘价稍高一点也正常。';
    }

    var blocks = [];
    blocks.push('<div class="bp-bs-sec">' +
      '<div class="bp-bs-h">为什么是这只票</div>' +
      (picks.length ? '<ul>' + picks.join('') + '</ul>' : '<p class="bp-bs-mute">没有命中任何加分项，只是分数刚好过线。</p>') +
      (risks.length ? '<div class="bp-bs-sub">要盯住的风险</div><ul>' + risks.join('') + '</ul>' : '') +
      '</div>');

    blocks.push('<div class="bp-bs-sec">' +
      '<div class="bp-bs-h">买点价怎么算的</div>' +
      '<p>' + esc(zoneNote) + '<em>《集合竞价》原文：「9:20-9:25 不可撤单，此时价格与量才是真实意图」——竞价用来选股；你最快 9:30 开盘成交，故按开盘价买入</em></p>' +
      '</div>');

    blocks.push('<div class="bp-bs-sec">' +
      '<div class="bp-bs-h">止损为什么是 ' + (stop != null ? stop.toFixed(2) : '—') + '（-3.5%）</div>' +
      '<p>' + (stop != null ? px.toFixed(2) + ' × 0.965 = ' + stop.toFixed(2) + '。' : '') +
      '<em>240 天回测：止损放在 -2.5%~-4.5% 之间结果几乎一致——赚钱靠选股，不靠止损松紧。<br>' +
      '注意这是 <b>T+1 下的次日执行线</b>：今天买的今天卖不掉，所以它约束的是「明天开盘怎么办」，不是盘中触价就走。</em></p>' +
      '</div>');

    blocks.push('<div class="bp-bs-sec">' +
      '<div class="bp-bs-h">仓位为什么是 ' + pct + '%</div>' +
      '<p>' + (sz.ok ? '本金 ' + money(cap) + ' × ' + pct + '% ÷ ' + (j.cur || z.low).toFixed(2) + ' ≈ ' + (sz.shares / 100) + ' 手（' + money(sz.cost) + '）。' : '') +
      '<em>《短线市场三大定律》第三定律（能量传递）：赚钱效应强时资金不断进场、热点有持续性，此时才敢上仓位；亏钱效应里强势股没有后继者。所以 10-20% 是「先活下来」的上限，不是收益最大化。<br>' +
      '3 板以上降到 10%，是回测里高位板隔日溢价最不稳定。</em></p>' +
      '</div>');

    blocks.push('<div class="bp-bs-sec">' +
      '<div class="bp-bs-h">什么时候卖（受 T+1 约束）</div>' +
      '<p><b>今天买的今天不能卖</b>，最早下一个交易日。所以计划只有一条：<b>次日开盘处理</b>。' +
      '<br>次日开盘 ≤ ' + (stop != null ? stop.toFixed(2) : '止损价') + ' → 无条件卖（跳空低开就按开盘价卖，别挂止损价等）；' +
      '开盘明显高于买入价 → 兑现；介于两者之间 → 开盘走，不留恋。' +
      '<em>《如何处理套牢、失败与止损》原文：「短期跌幅已深……该卖的管它亏损多少还是要卖，不要痴心妄想它弹回买点」「翻本的心态就是赌」。这也是为什么不做「扛两天看看」。</em></p>' +
      '</div>');

    var ls = lessonsOf(p);
    blocks.push('<div class="bp-bs-sec bp-bs-last">' +
      '<div class="bp-bs-h">对应课程（按主题索引，视频未逐字转录）</div>' +
      '<p class="bp-bs-more">' + ls.map(esc).join(' · ') + '</p>' +
      '</div>');

    return '<details class="bp-basis" data-code="' + esc(p.code) + '"' + (open ? ' open' : '') + '>' +
      '<summary>📖 依据 · 解析（为什么买、价怎么算、亏多少走）</summary>' +
      '<div class="bp-bs-body">' + blocks.join('') + '</div>' +
      '</details>';
  }

  /* ---------------- 渲染 ---------------- */

  var TONE_ICON = { buy: '✅', ok: '✅', wait: '⏳', warn: '⚠', bad: '⛔', limit: '🔒', gray: '·' };

  function cardHtml(x, cap, openBasis) {
    var p = x.p, j = x.j;
    var z = j.zone;
    var pct = pctOf((p.plan && p.plan.position), 20);
    var px = j.cur || z.low || p.aucPrice;
    var sz = sizing(cap, px, pct);
    var doText;

    if (j.tone === 'buy' || j.tone === 'ok') {
      doText = sz.ok
        ? '现在就挂 <b>' + (j.cur ? j.cur.toFixed(2) : z.high) + '</b> 附近，买 <b>' + (sz.shares / 100) + ' 手</b>（约 ' + money(sz.cost) + '，占本金 ' + pct + '%）'
        : '价格可以，但' + (sz.note || '本金算不出整手');
    } else if (j.tone === 'wait') {
      doText = '先别动，等它站回 <b>' + (z.low ? z.low.toFixed(2) : '—') + '</b> 以上再挂';
    } else if (j.tone === 'warn') {
      doText = '放弃这只。高出买点 ' + (z.high ? ((j.cur / z.high - 1) * 100).toFixed(1) : '—') + '%，追进去就是接棒';
    } else if (j.tone === 'bad') {
      doText = '不买。' + (j.key === 'stop' ? '已跌破止损位 ' + j.stop.toFixed(2) : '竞价买盘被打掉了');
    } else if (j.tone === 'limit') {
      doText = '买不到。已封涨停，别去排队';
    } else {
      doText = j.action;
    }

    var facts = [];
    if (p.gap != null) facts.push('竞价 ' + (p.gap > 0 ? '+' : '') + p.gap + '%');
    if (p.lbc) facts.push(p.lbc + ' 连板');
    else if (p.ystatus === 'broken') facts.push('昨日炸板');
    else if (p.ystatus === 'limit_up') facts.push('首板');
    if (p.amRatio != null) facts.push('竞价额占昨日 ' + p.amRatio.toFixed(1) + '%');
    if (p.amountYi) facts.push('昨日成交 ' + p.amountYi + ' 亿');

    return '<div class="bp-card bp-t-' + j.tone + '">' +
      '<div class="bp-head">' +
        '<span class="bp-grade bp-g' + esc(p.grade) + '">' + esc(p.grade) + '</span>' +
        '<span class="bp-name">' + esc(p.name) + '</span>' +
        '<span class="bp-code">' + esc(p.code) + '</span>' +
        '<span class="bp-tag bp-tag-' + j.tone + '">' + TONE_ICON[j.tone] + ' ' + esc(j.tag) + '</span>' +
      '</div>' +
      '<div class="bp-nums">' +
        '<div class="bp-num bp-num-cur"><span>现价</span><b class="' + (j.cur && j.cur >= p.aucPrice ? 'up' : 'down') + '">' +
          (j.cur ? j.cur.toFixed(2) : '—') + '</b></div>' +
        '<div class="bp-num"><span>买点</span><b>' +
          (z.low != null ? z.low.toFixed(2) + '<i>~</i>' + z.high.toFixed(2) : '—') + '</b></div>' +
        '<div class="bp-num"><span>止损</span><b class="down">' + (j.stop != null ? j.stop.toFixed(2) : '—') + '</b></div>' +
        '<div class="bp-num"><span>目标</span><b class="up">' + (p.limitUp ? p.limitUp.toFixed(2) : '—') + '</b></div>' +
      '</div>' +
      '<div class="bp-do">' + doText + '</div>' +
      '<div class="bp-facts">' + facts.map(esc).join(' · ') + '</div>' +
      basisHtml(p, j, cap, openBasis) +
    '</div>';
  }

  /**
   * 盘后（买点窗口已过）不铺个股卡片：每张卡都重复同一句「窗口已过」，
   * 信息密度极低。只留一行名单，记录今天选了谁，明天 9:25 会重新生成。
   */
  function offlistHtml(rows) {
    if (!rows || !rows.length) return '';
    var items = rows.map(function (x) {
      var z = x.j && x.j.zone;
      var zone = z && z.low != null ? z.low.toFixed(2) + '~' + z.high.toFixed(2) : '—';
      return '<span class="bp-off-item"><span class="bp-grade bp-g' + esc(x.p.grade) + '">' + esc(x.p.grade) + '</span>' +
        '<b>' + esc(x.p.name) + '</b><em>' + esc(x.p.code) + '</em>' +
        '<span class="bp-off-zone">' + zone + '</span></span>';
    }).join('');
    return '<div class="bp-offlist"><div class="bp-offlist-h">今日买入名单（买点窗口已过，明天 9:25 重新选）</div>' +
      '<div class="bp-offlist-body">' + items + '</div></div>';
  }

  /**
   * 渲染整个「今日买点」页面
   * @param host 容器 DOM
   * @param ctx  {result, quotes, capital, updatedAt, loading, error, onRefresh}
   */
  function render(host, ctx) {
    if (!host) return;
    ctx = ctx || {};
    var now = ctx.now || new Date();   // 允许注入时间，便于测试盘后/盘中两种渲染
    var ph = phase(now);
    var v = verdict(ctx.result, ctx.quotes, now);
    var cap = num(ctx.capital, 100000);
    // ?expand=1 一次性展开所有依据（截图核对、或想看全的时候用）
    var openAll = false;
    try { openAll = typeof location !== 'undefined' && /[?&]expand=1/.test(location.search); } catch (e) { /* Node 下没有 location */ }

    var cls = v.tone === 'buy' ? 'bp-buy' : v.tone === 'empty' ? 'bp-empty'
      : v.tone === 'warn' ? 'bp-warn' : 'bp-gray';

    var side = '<div class="bp-side">' +
      '<div class="bp-clock" id="bpClock">' + hms(now) + '</div>' +
      '<div class="bp-phase">' + esc(ph.label) + '</div>' +
      '<div class="bp-upd">' + (ctx.updatedAt ? '数据 ' + esc(ctx.updatedAt) : (ctx.loading ? '取数中…' : '还没刷新')) + '</div>' +
      '<button class="bp-btn" data-bp-refresh>' + (ctx.loading ? '取数中…' : '↻ 立即刷新') + '</button>' +
      '</div>';

    var hero = '<div class="bp-hero ' + cls + '">' +
      '<div class="bp-hero-main">' +
        '<div class="bp-kicker">今日买点 · ' + esc(now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0')) + '</div>' +
        '<div class="bp-title' + (v.key === 'buy' || v.key === 'empty' ? ' bp-big' : '') + '">' + esc(v.title) + '</div>' +
        '<div class="bp-sub">' + esc(v.sub) + '</div>' +
      '</div>' + side +
    '</div>';

    var why = v.why && v.why.length
      ? '<div class="bp-why"><div class="bp-why-h">为什么</div><ul>' +
        v.why.map(function (w) { return '<li>' + esc(w) + '</li>'; }).join('') + '</ul>' +
        '<div class="bp-why-src">判断标准：情绪分（《短线市场三大定律》周期位置）＋ A 级数量（回测校准阈值 82 分）＋ 可成交性（《集合竞价》未匹配买量）</div></div>'
      : '';

    // 排序：能买的排最前面。原先按分数排，结果 6 只封板把 2 只真能买的挤到第二屏，
    // 交易时往下翻就是耽误时间。买不到的收进折叠，想知道"市场有多强"再点开。
    var ORDER = { buy: 0, ok: 1, wait: 2, warn: 3, bad: 4, limit: 5, noquote: 6, pending: 7 };
    var GRADE = { S: 0, A: 1, B: 2, C: 3, D: 4 };
    function cmp(a, b) {
      var d = (ORDER[a.j.tone] == null ? 9 : ORDER[a.j.tone]) - (ORDER[b.j.tone] == null ? 9 : ORDER[b.j.tone]);
      if (d) return d;
      var g = (GRADE[a.p.grade] == null ? 9 : GRADE[a.p.grade]) - (GRADE[b.p.grade] == null ? 9 : GRADE[b.p.grade]);
      if (g) return g;
      return (b.p.score || 0) - (a.p.score || 0);
    }
    // 主卡片 = 真正能下手的（就在买点 / 略高于买点），必须和标题的"买 N 只"数量一致。
    // "等回踩"的虽然还有机会，但现在不能动，放折叠里，否则标题说 2 只、下面摆 3 张卡会让人懵。
    var mainRows = v.rows.filter(function (x) { return x.j.tone === 'buy' || x.j.tone === 'ok'; });
    var skipRows = v.rows.filter(function (x) { return mainRows.indexOf(x) < 0; });
    mainRows = mainRows.slice().sort(cmp);
    skipRows = skipRows.slice().sort(cmp);
    if (!mainRows.length) { mainRows = skipRows; skipRows = []; }   // 一只都不能买时，直接把原因摊开

    var offwindow = v.key === 'offwindow';
    var cards = offwindow
      ? offlistHtml(v.rows)   // 盘后：一行名单，不铺重复卡片
      : (mainRows.length ? '<div class="bp-cards">' + mainRows.map(function (x) { return cardHtml(x, cap, openAll); }).join('') + '</div>' : '');

    var skipHtml = '';
    if (skipRows.length && !offwindow) {
      var waitN = skipRows.filter(function (x) { return x.j.tone === 'wait'; }).length;
      var skipTitle = waitN
        ? '还有 ' + waitN + ' 只在等回踩' + (skipRows.length > waitN ? '，另 ' + (skipRows.length - waitN) + ' 只买不到' : '') + '（点开看）'
        : '这 ' + skipRows.length + ' 只现在买不到 / 不能买（点开看原因）';
      skipHtml = '<details class="bp-rest"><summary>' + esc(skipTitle) + '</summary><div class="bp-cards bp-cards-dim">' +
        skipRows.map(function (x) { return cardHtml(x, cap, openAll); }).join('') + '</div></details>';
    }

    // 没进买点的票（B 级 / 一字板 / 不满足可成交）单独列，别混进买点里
    var rest = [];
    if (ctx.result && ctx.result.picks) {
      ctx.result.picks.forEach(function (p) {
        var isExec = (p.grade === 'S' || p.grade === 'A') && p.buyable;
        if (isExec) return;
        var why2 = !p.buyable
          ? (p.label === '一字板' ? '一字板，买不到'
            : p.gap < 4 ? '竞价高开不足 ' + (p.gap || 0).toFixed(1) + '%，开盘没优势'
            : p.gap > 7 ? '竞价高开 ' + (p.gap || 0).toFixed(1) + '%，太高了不敢接'
            : (p.risks && p.risks[0]) || '不满足可成交条件')
          : (p.grade === 'B' ? 'B 级，要开盘看 5 分钟承接才能决定' : '评级不够');
        rest.push({ p: p, why: why2 });
      });
    }
    var restHtml = rest.length
      ? '<details class="bp-rest"><summary>还有 ' + rest.length + ' 只没进买点（点开看为什么）</summary><div class="bp-rest-body">' +
        rest.map(function (x) {
          return '<div class="bp-rest-row"><span class="bp-grade bp-g' + esc(x.p.grade) + '">' + esc(x.p.grade) + '</span>' +
            '<b>' + esc(x.p.name) + '</b><span class="bp-rest-code">' + esc(x.p.code) + '</span>' +
            '<span class="bp-rest-why">' + esc(x.why) + '</span></div>';
        }).join('') + '</div></details>'
      : '';

    var foot = '<div class="bp-foot">' +
      '<span>本金 <b>' + money(cap) + '</b>（在「战法辅助」页可改）</span>' +
      '<span>' + esc(ph.hint) + '</span>' +
      '<span>规则：买入＝竞价价附近 / 止损＝-3.5%（次日开盘执行线）/ T+1：今天买入明天才能卖，封板次日看开盘再决定</span>' +
      '</div>' +
      '<div class="bp-disclaimer">⚠ 不构成投资建议。价格来自实时行情，可能延迟数秒；下单前请在行情软件里再确认一次现价与涨跌停价。</div>';

    host.innerHTML = hero + (ctx.error ? '<div class="bp-err">' + esc(ctx.error) + '</div>' : '') +
      why + cards + skipHtml + restHtml + foot;
  }

  /** 仪表盘顶部的一行结论条（点击跳「今日买点」） */
  function renderStrip(host, ctx) {
    if (!host) return;
    ctx = ctx || {};
    var v = verdict(ctx.result, ctx.quotes, new Date());
    var tone = v.tone === 'buy' ? 'buy' : v.tone === 'empty' ? 'empty' : v.tone === 'warn' ? 'warn' : 'gray';
    var icon = v.key === 'buy' ? '🔴' : v.key === 'empty' ? '⬜' : v.key === 'over' ? '🟠' : '⚪';
    host.innerHTML = '<div class="bp-strip bp-s-' + tone + '" data-goto-view="today">' +
      '<span class="bp-strip-icon">' + icon + '</span>' +
      '<span class="bp-strip-main"><b>' + esc(v.title) + '</b><em>' + esc(v.sub) + '</em></span>' +
      '<span class="bp-strip-go">看买点 →</span>' +
    '</div>';
  }

  return {
    BP_VERSION: BP_VERSION,
    phase: phase,
    zone: zone,
    stopOf: stopOf,
    judge: judge,
    verdict: verdict,
    execPicks: execPicks,
    sizing: sizing,
    pctOf: pctOf,
    srcOf: srcOf,
    basisHtml: basisHtml,
    offlistHtml: offlistHtml,
    lessonsOf: lessonsOf,
    render: render,
    renderStrip: renderStrip,
    money: money,
    ymd: ymd,
    normDate: normDate,
  };
});
