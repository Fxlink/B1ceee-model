/**
 * 尾盘扫板（TAIL BOARD）—— 14:00 之后的「回封板 / 尾盘换手板」扫描
 *
 * 这个页只回答一个问题：**现在（14 点后）有没有能扫的板，哪几只能扫，哪几只必须放弃。**
 *
 * 教材依据（尾盘只有这两种买法，其余都不是买点）：
 *   《清北首板模式》6.4：「不管是早盘、午盘、尾盘的换手板，都统称换手板吧。
 *        即经过买卖对方的分歧，股价经过对抗后的涨停」
 *      买入方式：「观察 5 分钟或者 4 分钟快速涨幅榜……也是看到资金的买入才跟随，
 *        你不是大资金没必要顶在前面」——所以必须「正在封」或「刚封上」，不能提前埋。
 *      放弃条件：「反复开板 2 次以上的，那就放弃，即便最终能封板」
 *   《错题集》13：「指数高潮当天不打板、不追高，最多玩玩强势人气股的低吸，
 *        确认安全下午再打回封板」——「下午回封板」的出处。
 *   《清北首板模式》6.2：「10 点以前的板，10 点以后的快速板意义不太大。
 *        只有越快涨停的个股溢价才会越高，第二天才能在有较高收益的情况下从容出货」
 *   《集合竞价》：「尾盘竞价看法基本一样的，只是做尾盘竞价的少，意义不大。」
 *
 * 状态机（judge），顺序不可改（先排除硬伤，再看时点）：
 *   开板 ≥2 次                         → drop   原文硬规则，封住了也放弃
 *   换手 <2%                           → drop   不是换手板（一字锁死，也买不到）
 *   涨停池（当前封着）
 *     最后封 ≥14:00 且 首封 <10:00     → scan   午后回封板（教材最认的一种）
 *     最后封 ≥14:00 且 首封 ≥14:00     → watch  尾盘新首板（6.2：10 点后意义不大）
 *     最后封 <14:00                    → hold   早就封住，这是持股不是买点
 *   炸板池（当前没封）
 *     涨幅 ≥7% 且 开板 ≤1 且 换手 ≥3%  → watch  盯着，回封那一刻才扫
 *     其余                              → drop
 *
 * 降级只加标记、不改状态机的骨架：
 *   板块家数 =1（独苗）  → scan 降 watch
 *   封单 <2000 万        → scan 降 watch（风控经验值，非教材，用标 * 注明）
 *
 * UMD：浏览器挂 window.TB，Node 里 require 同一份（测试与页面同一口径）。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./board.js'));
  else root.TB = factory(root.BOARD);
})(typeof self !== 'undefined' ? self : this, function (BOARD) {
  var TB_VERSION = '1.0.0';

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
  /** 千万/亿，给封单用 */
  function money(v) {
    var n = num(v, 0);
    if (!n) return '—';
    if (n >= 1e8) return (n / 1e8).toFixed(2) + ' 亿';
    return Math.round(n / 1e4) + ' 万';
  }
  /** '14:32:10' / '143210' → 分钟数，只用于比大小 */
  function hm(v) {
    var s = String(v == null ? '' : v).replace(/[^0-9]/g, '');
    if (s.length < 4) return null;
    return parseInt(s.slice(0, 2), 10) * 60 + parseInt(s.slice(2, 4), 10);
  }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  /* ---------------- 时段机 ---------------- */

  /**
   * 14:00 才开始扫，14:25-14:35 是「两点半那波」（用户实证：这波最容易出新板）。
   * @returns {{key:string,label:string,live:boolean,star:boolean,hint:string}}
   */
  function phase(now) {
    var t = now || new Date();
    var d = t.getDay();
    var m = t.getHours() * 60 + t.getMinutes();
    if (d === 0 || d === 6) {
      return { key: 'off', label: '周末休市', live: false, star: false, hint: '下一个交易日 14:00 再看' };
    }
    if (m < 9 * 60 + 30) {
      return { key: 'off', label: '未开盘', live: false, star: false, hint: '14:00 开始扫，现在没数据' };
    }
    if (m < 11 * 60 + 30) {
      return { key: 'early', label: '早盘', live: true, star: false, hint: '早盘板看 9:25 竞价那个页；这里是 14:00 后用的' };
    }
    if (m < 13 * 60) {
      return { key: 'off', label: '午间休市', live: false, star: false, hint: '13:00 开盘，14:00 开始扫' };
    }
    if (m < 14 * 60) {
      return { key: 'early', label: '未到点', live: true, star: false, hint: '下面是预览，14:00 后才是尾盘买点窗口' };
    }
    if (m < 14 * 60 + 25) {
      return { key: 'scan', label: '扫描中', live: true, star: false, hint: '14:00-14:25，第一波回封在这段出现' };
    }
    if (m < 14 * 60 + 35) {
      return { key: 'half', label: '两点半这波', live: true, star: true, hint: '14:25-14:35，尾盘封板最集中的一段，盯紧' };
    }
    if (m < 14 * 60 + 57) {
      return { key: 'late', label: '尾段', live: true, star: false, hint: '14:35 后新开的板，明天溢价最差' };
    }
    return { key: 'over', label: '已截止', live: false, star: false, hint: '今天收工，明天 14:00 再看' };
  }

  /* ---------------- 判定 ---------------- */

  var MIN_TURN = 2;      // % 低于这个不是换手板
  var MIN_SEAL = 2e7;    // 元 封单低于这个算薄（风控经验值）
  var ZB_NEAR = 3;       // % 炸板票距涨停必须缩到这个范围内才算「快回封」
  var ZB_TURN = 3;       // % 炸板票换手至少这个

  var ACT = {
    scan: '扫板：见封单再加，封单不增不下手',
    watch: '只盯不买：等它真的封上去再说',
    hold: '不是买点：已经封住了，有货就拿着，没货别追',
    drop: '放弃：这只不符合教材条件',
  };

  /**
   * @param {object} row 一条池子记录（后端 /api/tailboard 的 items 元素）
   * @param {object} ctx {sectorCount:{板块:只数}}
   */
  function judge(row, ctx) {
    ctx = ctx || {};
    var sc = ctx.sectorCount || {};
    var sector = row.sector || '';
    var secN = sector ? num(sc[sector], 0) : 0;

    var brk = num(row.breakCount, 0);
    var turn = num(row.turnover, 0);
    var seal = num(row.sealFund, 0);
    var chg = num(row.changePct, 0);
    var first = hm(row.firstTime);
    var last = hm(row.lastTime);
    var pool = row.pool || 'zt';
    var flags = [];

    // 距涨停（炸板池才有意义）。注意 20cm 的票不能拿「涨幅」当门槛：
    // 创业板涨 7% 离涨停还有 12%，算不上「快回封」，所以一律用距板比例判断。
    var limitPx = num(row.limitPrice, 0);
    var px = num(row.price, 0);
    var toLimit = (pool === 'zb' && limitPx > 0 && px > 0) ? (limitPx / px - 1) * 100 : 0;

    function out(key, why, basis) {
      return {
        key: key, tone: key === 'scan' ? 'go' : key === 'watch' ? 'wait' : key === 'hold' ? 'hold' : 'no',
        tag: key === 'scan' ? '可扫' : key === 'watch' ? '盯回封' : key === 'hold' ? '已封·无买点' : '放弃',
        act: ACT[key], why: why, basis: basis || '', flags: flags,
        secN: secN, toLimit: r2(toLimit),
      };
    }

    // 0) 账户只买主板：创业板/科创板/北交所直接划走，不参与后面任何判断。
    //    这是账户约束，不是行情判断，所以排在最前面。
    if (BOARD && !BOARD.isMain(row.code)) {
      return {
        key: 'noboard', tone: 'no', tag: '非主板',
        act: '买不了：这是' + BOARD.boardName(row.code) + '，你的账户只做主板',
        why: [BOARD.boardName(row.code) + ' ' + row.code + '，不在可买范围'],
        basis: '', flags: flags, secN: secN, toLimit: r2(toLimit),
      };
    }

    // 1) 原文硬规则：反复开板 2 次以上，即便最终封板也放弃
    if (brk >= 2) {
      return out('drop', ['开板 ' + brk + ' 次，分歧过大'],
        '《清北首板模式》6.4：「反复开板 2 次以上的，那就放弃，即便最终能封板」');
    }

    // 2) 换手太低：一字锁死，既不是换手板，也根本买不到
    if (turn != null && turn < MIN_TURN) {
      return out('drop', ['换手仅 ' + r2(turn) + '%，筹码没换手'],
        '《清北首板模式》6.4：换手板是「经过买卖对方的分歧，股价经过对抗后的涨停」；换手过低＝一字锁死，排不进也买不到');
    }

    if (pool === 'zt') {
      // 3) 当前封着。买点只在「14:00 之后最后封上」这一刻
      if (last == null || last < 14 * 60) {
        return out('hold', ['已在 ' + (row.lastTime || '—') + ' 封住，之后没再开板'],
          '《清北首板模式》6.4：买点是「看到资金的买入才跟随」，封板动作已经过去了，现在进去是追已封的板');
      }
      var isReSeal = first != null && first < 10 * 60;
      if (isReSeal) {
        var key1 = 'scan';
        if (secN === 1) { flags.push('独苗'); key1 = 'watch'; }
        if (seal > 0 && seal < MIN_SEAL) { flags.push('封单薄*'); key1 = 'watch'; }
        return out(key1, [
          '首封 ' + row.firstTime + '，开板 ' + brk + ' 次后 ' + row.lastTime + ' 回封',
          '换手 ' + r2(turn) + '%，封单 ' + money(seal),
          secN >= 3 ? ('板块 ' + sector + ' 今日 ' + secN + ' 只涨停（主线）')
            : ('板块 ' + sector + ' 今日 ' + secN + ' 只涨停'),
        ], '《错题集》13：「确认安全下午再打回封板」——早盘封过、开板换手、下午回封，是尾盘唯一被教材认可的板');
      }
      // 尾盘才第一次封：教材不看好
      var key2 = 'watch';
      return out(key2, [
        '首封就是 ' + row.firstTime + '，之前没封过',
        '换手 ' + r2(turn) + '%，封单 ' + money(seal),
        '不是回封板，是尾盘新首板',
      ], '《清北首板模式》6.2：「10 点以前的板，10 点以后的快速板意义不太大。只有越快涨停的个股溢价才会越高」');
    }

    // 4) 炸板池：现在没封，只能盯，不能买。
    //    门槛统一用「距涨停」：主板涨 7% 距板 2.8%（合格），创业板涨 7% 距板 12%（不合格）
    if (toLimit > 0 && toLimit <= ZB_NEAR && turn != null && turn >= ZB_TURN) {
      return out('watch', [
        '曾封 ' + (row.firstTime || '—') + '，现在 +' + r2(chg) + '%',
        '距涨停只剩 ' + r2(toLimit) + '%，换手 ' + r2(turn) + '%',
        '回封那一刻才扫，不预先埋单',
      ], '《清北首板模式》6.4：换手板买入「是看到资金的买入才跟随，你不是大资金没必要顶在前面」');
    }

    return out('drop', [
      '现在 +' + r2(chg) + '%，距涨停还有 ' + r2(toLimit) + '%',
      turn != null && turn < ZB_TURN ? ('换手 ' + r2(turn) + '%，承接不足') : '没有回封的资金动作',
    ], '《清北首板模式》6.4：换手板要「经过买卖对方的分歧，股价经过对抗后的涨停」，对抗输了就不是买点');
  }

  /* ---------------- 数据适配 ---------------- */

  /**
   * 把后端池子（{zt:[], zb:[]}）适配成本模块的形状。
   * /api/tailboard 与 /api/pool 刻意同形状，所以适配器只写这一份，
   * 页面、测试、命令行都走它，避免两套口径。
   */
  function fromPool(d) {
    d = d || {};
    var zt = d.zt || [], zb = d.zb || [];
    var items = [], i;
    for (i = 0; i < zt.length; i++) items.push(Object.assign({}, zt[i], { pool: 'zt' }));
    for (i = 0; i < zb.length; i++) items.push(Object.assign({}, zb[i], { pool: 'zb' }));
    // 板块家数只数涨停池：炸板的不算，否则「炸了一堆」会被当成主线
    var cnt = {};
    for (i = 0; i < zt.length; i++) {
      var s = zt[i].sector;
      if (s) cnt[s] = (cnt[s] || 0) + 1;
    }
    return {
      date: d.date, time: d.time, items: items, sectorCount: cnt,
      ztTotal: d.ztTotal != null ? d.ztTotal : zt.length,
      zbTotal: d.zbTotal != null ? d.zbTotal : zb.length,
    };
  }

  /* ---------------- 汇总 ---------------- */

  var ORDER = { scan: 0, watch: 1, hold: 2, drop: 3 };

  function analyze(data, now) {
    var ph = phase(now);
    // 传进来的是原始池子（有 zt/zb 没 items）就先适配，调用方不用记这件事
    if (data && !data.items && (data.zt || data.zb)) data = fromPool(data);
    var items = (data && data.items) || [];
    var ctx = { sectorCount: (data && data.sectorCount) || {} };
    var all = items.map(function (it) {
      var j = judge(it, ctx);
      return Object.assign({}, it, { j: j });
    });
    // 非主板的单独放一边：既不进四个统计桶，也不占页面位置
    var skipped = [];
    var rows = [];
    all.forEach(function (r) {
      if (r.j.key === 'noboard') skipped.push(r); else rows.push(r);
    });
    rows.sort(function (a, b) {
      var d = ORDER[a.j.key] - ORDER[b.j.key];
      if (d) return d;
      // 同一档里，离涨停最近的排前面：回封候选要先看最可能封上的那只
      var ta = a.pool === 'zb' ? num(a.j.toLimit, 999) : -1;
      var tb = b.pool === 'zb' ? num(b.j.toLimit, 999) : -1;
      if (ta !== tb) return ta - tb;
      // 再按换手高的在前（分歧对抗更充分）
      return (num(b.turnover, 0) - num(a.turnover, 0));
    });
    var cnt = { scan: 0, watch: 0, hold: 0, drop: 0 };
    rows.forEach(function (r) { cnt[r.j.key]++; });
    return { phase: ph, rows: rows, skipped: skipped, cnt: cnt, v: verdict(cnt, ph, rows) };
  }

  function verdict(cnt, ph, rows) {
    if (ph.key === 'off') {
      return { tone: 'gray', title: ph.label, sub: ph.hint };
    }
    if (!rows || !rows.length) {
      return { tone: 'gray', title: '没有数据', sub: '今天涨停池是空的，或者接口没取到' };
    }
    if (ph.key === 'early') {
      return { tone: 'gray', title: '还没到 14:00', sub: ph.hint + '（当前 ' + cnt.scan + ' 只可扫 / ' + cnt.watch + ' 只盯）' };
    }
    if (cnt.scan > 0) {
      return {
        tone: 'go', title: '可扫 ' + cnt.scan + ' 只',
        sub: '回封板已经站住了，见封单再加；封单不增就别下手',
      };
    }
    if (cnt.watch > 0) {
      return {
        tone: 'wait', title: '盯 ' + cnt.watch + ' 只，先别买',
        sub: '都在等回封。回封那一刻才扫，没封上就一直看着',
      };
    }
    return {
      tone: 'gray', title: '这一波没有可扫的',
      sub: '开板次数、换手、封单没有一个同时过关。空着等下一波，别凑合',
    };
  }

  /* ---------------- 渲染 ---------------- */

  function rowCard(r) {
    var j = r.j;
    var cls = j.key === 'scan' ? 'tb-t-go' : j.key === 'watch' ? 'tb-t-wait'
      : j.key === 'hold' ? 'tb-t-hold' : 'tb-t-no';
    var h = [];
    h.push('<div class="tb-card ' + cls + '">');
    h.push('<div class="tb-card-top">');
    h.push('<div class="tb-nm"><b>' + esc(r.name) + '</b><code>' + esc(r.code) + '</code>');
    if (num(r.lbc, 0) > 0) h.push('<i class="tb-lb">' + num(r.lbc) + '板</i>');
    h.push('</div>');
    h.push('<span class="tb-tag tb-tag-' + j.tone + '">' + esc(j.tag) + '</span>');
    h.push('</div>');

    // 关键四数：开板 / 换手 / 封单 / 板块
    h.push('<div class="tb-nums">');
    h.push('<div class="tb-n"><em>开板</em><b class="' + (num(r.breakCount, 0) >= 2 ? 'down' : '') + '">' +
      num(r.breakCount, 0) + ' 次</b></div>');
    h.push('<div class="tb-n"><em>换手</em><b>' + r2(r.turnover) + '%</b></div>');
    h.push(r.pool === 'zt'
      ? '<div class="tb-n"><em>封单</em><b>' + money(r.sealFund) + '</b></div>'
      : '<div class="tb-n"><em>距板</em><b>' + (j.toLimit != null ? j.toLimit + '%' : '—') + '</b></div>');
    h.push('<div class="tb-n"><em>板块</em><b>' + esc(r.sector || '—') +
      (j.secN ? '<i class="tb-secn">' + j.secN + '</i>' : '') + '</b></div>');
    h.push('</div>');

    if (r.pool === 'zt') {
      h.push('<div class="tb-time">首封 <b>' + esc(r.firstTime || '—') + '</b> → 最后封 <b>' +
        esc(r.lastTime || '—') + '</b></div>');
    } else {
      h.push('<div class="tb-time">现价 <b>' + r2(r.price) + '</b> · 距涨停 <b>' +
        (j.toLimit != null ? j.toLimit + '%' : '—') + '</b> · 首封 <b>' + esc(r.firstTime || '—') + '</b></div>');
    }

    if (j.flags.length) {
      h.push('<div class="tb-flags">' + j.flags.map(function (f) {
        return '<span class="tb-flag">' + esc(f) + '</span>';
      }).join('') + '</div>');
    }

    h.push('<div class="tb-act">' + esc(j.act) + '</div>');
    h.push('<ul class="tb-why">' + j.why.map(function (w) {
      return '<li>' + esc(w) + '</li>';
    }).join('') + '</ul>');
    if (j.basis) h.push('<div class="tb-basis">' + esc(j.basis) + '</div>');
    h.push('</div>');
    return h.join('');
  }

  function render(host, data, now, opts) {
    if (!host) return;
    opts = opts || {};
    var a = analyze(data, now);
    var ph = a.phase, cnt = a.cnt, v = a.v;
    var h = [];

    // hero
    var heroCls = v.tone === 'go' ? 'tb-go' : v.tone === 'wait' ? 'tb-wait' : 'tb-gray';
    h.push('<div class="tb-hero ' + heroCls + '">');
    h.push('<div class="tb-hero-main">');
    h.push('<div class="tb-kicker">尾盘扫板 · 14:00 后 · 教材只认「回封板」一种</div>');
    h.push('<div class="tb-title">' + esc(v.title) + '</div>');
    h.push('<div class="tb-sub">' + esc(v.sub) + '</div>');
    h.push('</div>');
    h.push('<div class="tb-side">');
    h.push('<div class="tb-clock">' + (ph.star ? '★ ' : '') + esc(ph.label) + '</div>');
    h.push('<div class="tb-hint">' + esc(ph.hint) + '</div>');
    if (data && data.time) h.push('<div class="tb-upd">行情 ' + esc(data.time) + '</div>');
    h.push('<button class="tb-btn" data-tb-refresh="1">刷新</button>');
    h.push('</div></div>');

    // 统计条
    h.push('<div class="tb-stats">');
    [['可扫', cnt.scan, 'go'], ['盯回封', cnt.watch, 'wait'], ['已封·无买点', cnt.hold, 'hold'], ['放弃', cnt.drop, 'no']]
      .forEach(function (x) {
        h.push('<div class="tb-stat tb-s-' + x[2] + '"><b>' + x[1] + '</b><em>' + x[0] + '</em></div>');
      });
    var ztN = (data && data.ztTotal) || 0, zbN = (data && data.zbTotal) || 0;
    h.push('<div class="tb-stat tb-s-all"><b>' + ztN + '/' + zbN + '</b><em>涨停/炸板</em></div>');
    h.push('</div>');

    if (a.skipped && a.skipped.length) {
      h.push('<div class="tb-skip">已按「只买主板」滤掉 <b>' + a.skipped.length +
        '</b> 只（创业板 / 科创板 / 北交所），不参与判定、也不占位置</div>');
    }

    // 可扫
    var goRows = a.rows.filter(function (r) { return r.j.key === 'scan'; });
    if (goRows.length) {
      h.push('<div class="tb-sec"><h3>现在就能扫</h3><div class="tb-cards">' +
        goRows.map(rowCard).join('') + '</div></div>');
    }

    // 盯
    var waitRows = a.rows.filter(function (r) { return r.j.key === 'watch'; });
    if (waitRows.length) {
      h.push('<div class="tb-sec"><h3>盯住等回封<span class="tb-note">没封上就一直看着，不许预先埋单</span></h3>' +
        '<div class="tb-cards">' + waitRows.slice(0, 12).map(rowCard).join('') + '</div></div>');
    }

    // 折叠：已封 / 放弃
    var holdRows = a.rows.filter(function (r) { return r.j.key === 'hold'; });
    var noRows = a.rows.filter(function (r) { return r.j.key === 'drop'; });
    if (holdRows.length) {
      h.push('<details class="tb-fold"><summary>已封住、没有买点的 ' + holdRows.length + ' 只</summary>' +
        '<div class="tb-cards">' + holdRows.slice(0, 20).map(rowCard).join('') + '</div></details>');
    }
    if (noRows.length) {
      h.push('<details class="tb-fold"><summary>被放弃的 ' + noRows.length + ' 只（附原因）</summary>' +
        '<div class="tb-cards">' + noRows.slice(0, 20).map(rowCard).join('') + '</div></details>');
    }

    // 教材脚注
    h.push('<div class="tb-foot">' +
      '<b>判定只有 4 条，全部来自原文：</b>' +
      '① 开板 ≥2 次直接放弃（6.4）· ' +
      '② 换手 &lt;2% 不是换手板（6.4）· ' +
      '③ 只在「首封 10 点前 + 14:00 后回封」时才可扫（错题集 13）· ' +
      '④ 看到封单增加才下手，不预埋（6.4）' +
      '<br><span class="tb-muted">带 * 的「封单薄」是风控经验值，不是教材原文。</span>' +
      '</div>');

    host.innerHTML = h.join('');
    if (opts.onRefresh) {
      var btn = host.querySelector('[data-tb-refresh]');
      if (btn) btn.addEventListener('click', opts.onRefresh);
    }
  }

  return {
    TB_VERSION: TB_VERSION,
    phase: phase,
    fromPool: fromPool,
    judge: judge,
    analyze: analyze,
    verdict: verdict,
    render: render,
    money: money,
    hm: hm,
    MIN_TURN: MIN_TURN,
    MIN_SEAL: MIN_SEAL,
  };
});
