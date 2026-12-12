/**
 * 实盘跟踪（Live Journal）统计与展示
 * ------------------------------------------------------------------
 * 干什么：把后台采集器每天记下来的「9:25 信号 + 收盘结果」算成
 *        可对照的胜率、平均收益、资金曲线，并和回测基准比。
 *
 * 数据来源（append-only，永不改写，可跨机器带走）：
 *   data/live/signals.jsonl   每个交易日 1 行：当天竞价打分选出的票
 *   data/live/results.jsonl   每笔 1 行：收盘结算后的实际结果
 *   data/live/status.json     采集器心跳（进程是否在跑、下次任务几点）
 *
 * 口径必须和 server/backtest_auction.js 一致，否则对照没意义：
 *   · 买入价 = 当日开盘价（A 股 9:25 竞价撮合价就是开盘价）
 *   · 止损   = 买入价 × 0.965
 *   · 卖出   = 触损走止损 / 封涨停持次日开盘 / 触板未封卖一半 / 其他收盘卖
 *   · 收益   = 卖出/买入 − 1 − 0.15%（双边成本）
 *   · 胜     = 扣成本后收益 > 0
 *   · 现实口径 retReal = 卖出价再打 0.995 折（竞价挂单的滑点）
 *
 * 本文件同时被浏览器（window.LIVE）和 Node（module.exports）使用，
 * 保证「页面看到的胜率」和「命令行 --status 打印的胜率」是同一个数。
 */
(function (root) {
  'use strict';

  var VERSION = '1.0.0';
  var COST = 0.0015;        // 双边成本 0.15%
  var SLIP_SELL = 0.995;    // 现实口径：卖出价打 0.5% 折

  /* ---------------- 小工具 ---------------- */

  function num(v, fb) {
    if (v === null || v === undefined || v === '' || isNaN(v) || !isFinite(v)) {
      return fb === undefined ? null : fb;
    }
    return Number(v);
  }
  function r1(v) { return v == null ? null : Math.round(v * 10) / 10; }
  function r2(v) { return v == null ? null : Math.round(v * 100) / 100; }
  function pct(part, all) { return all ? Math.round(part / all * 1000) / 10 : null; }

  /** 日期标准化：20261124 / 2026-11-24 / ISO → 2026-11-24 */
  function dstr(s) {
    var t = String(s || '').slice(0, 10);
    if (/^\d{8}$/.test(t)) return t.slice(0, 4) + '-' + t.slice(4, 6) + '-' + t.slice(6, 8);
    return t;
  }

  /** 结算一笔 —— **A 股 T+1 口径**（买入当日不可卖出）。
   *
   * v1.6.1 起默认走 T+1。旧口径是 T+0：当日触损就当日止损、当日收盘卖。
   * A 股今天买的明天才能卖，那个口径实盘里根本执行不了，而且会让胜率虚高
   * ——当日破位的那笔其实要扛过夜，次日开盘往往更差。
   *
   * T+1 口径：
   *   · 买入日 D：只买不卖。当天涨多少跌多少都不构成卖出。
   *   · 次日 D+1：开盘价卖出。这是打板「次日冲高兑现」的标准做法，也对应
   *     《如何处理套牢、失败与止损》「该卖的管它亏损多少还是要卖」——不猜反弹。
   *   · stop 止损价保留，但只作**次日开盘前的预警**：开盘价已经 ≤ stop 时照样
   *     开盘卖，而不是挂在 stop 价等成交（跳空会直接跳过去）。
   *   · 收益 = 次日开盘价 / 买入价 − 1 − 0.15%
   *
   * @param {object} p  {buy, stop, lu}
   * @param {object} b  买入当日 K 线 {open, high, low, close}
   * @param {object} b2 次日 K 线（T+1 必需；缺失时返回 needNext=true）
   * @param {object} [opt] {mode:'t1_open'|'t1_close'|'t0'}
   */
  function settleTrade(p, b, b2, opt) {
    opt = opt || {};
    var mode = opt.mode || 't1_open';
    var buy = num(p.buy, 0), stop = num(p.stop, 0), lu = num(p.lu, 0);
    var high = num(b && b.high, 0), low = num(b && b.low, 0), close = num(b && b.close, 0);
    var touchLu = lu > 0 && high >= lu - 1e-6;
    var sealLu = lu > 0 && close >= lu - 1e-6;
    var hitStop = low > 0 && stop > 0 && low <= stop + 1e-9;

    /* ---- 旧 T+0 口径，只用于和历史记录对账，不要用于新数据 ---- */
    if (mode === 't0') {
      var t0Type, t0Px;
      if (hitStop) { t0Type = 'stop'; t0Px = stop; }
      else if (sealLu) {
        if (b2 && num(b2.open, 0) > 0) { t0Type = 'seal→nextOpen'; t0Px = num(b2.open); }
        else { t0Type = 'seal→close'; t0Px = close; }
      } else if (touchLu) { t0Type = 'touch→half'; t0Px = 0.5 * lu + 0.5 * close; }
      else { t0Type = 'close'; t0Px = close; }
      var t0ret = buy > 0 ? (t0Px / buy - 1) * 100 - COST * 100 : null;
      var t0real = buy > 0 ? (t0Px * SLIP_SELL / buy - 1) * 100 - COST * 100 : null;
      return {
        hitStop: hitStop, touchLu: touchLu, sealLu: sealLu, dayStop: hitStop,
        exitType: t0Type, exitPx: r2(t0Px),
        ret: t0ret == null ? null : +t0ret.toFixed(2),
        retReal: t0real == null ? null : +t0real.toFixed(2),
        needNext: !hitStop && sealLu && !(b2 && num(b2.open, 0) > 0),
      };
    }

    /* ---- T+1：买入当日不产生任何卖出 ---- */
    var nOpen = b2 ? num(b2.open, 0) : 0;
    var nClose = b2 ? num(b2.close, 0) : 0;

    // 还没有次日数据 → 这笔结算不了，等明天开盘
    if (!(nOpen > 0)) {
      return {
        hitStop: hitStop, touchLu: touchLu, sealLu: sealLu,
        dayStop: hitStop,          // 当日是否破位（只用于提示，不构成卖出）
        exitType: 'wait_next', exitPx: null,
        ret: null, retReal: null,
        needNext: true,
      };
    }

    var useClose = mode === 't1_close' && nClose > 0;
    var exitPx = useClose ? nClose : nOpen;
    var ret = buy > 0 ? (exitPx / buy - 1) * 100 - COST * 100 : null;
    var retReal = buy > 0 ? (exitPx * SLIP_SELL / buy - 1) * 100 - COST * 100 : null;

    return {
      hitStop: hitStop, touchLu: touchLu, sealLu: sealLu,
      dayStop: hitStop,
      exitType: useClose ? 't1_close' : 't1_open',
      exitPx: r2(exitPx),
      ret: ret == null ? null : +ret.toFixed(2),
      retReal: retReal == null ? null : +retReal.toFixed(2),
      // 开盘价已经跌破止损位：说明是跳空低开，预警标记，照样开盘卖
      gapThrough: !!(stop > 0 && nOpen <= stop),
      needNext: false,
    };
  }

  /* ---------------- 统计 ---------------- */

  function seriesStats(rows, field) {
    var vals = rows.map(function (r) { return num(r[field]); })
      .filter(function (v) { return v != null && isFinite(v); });
    if (!vals.length) return { n: 0, winRate: null, avg: null, med: null, plRatio: null };
    var wins = vals.filter(function (v) { return v > 0; });
    var losses = vals.filter(function (v) { return v <= 0; });
    var sum = vals.reduce(function (a, b) { return a + b; }, 0);
    var s = vals.slice().sort(function (a, b) { return a - b; });
    var avgWin = wins.length ? wins.reduce(function (a, b) { return a + b; }, 0) / wins.length : 0;
    var avgLoss = losses.length ? Math.abs(losses.reduce(function (a, b) { return a + b; }, 0) / losses.length) : 0;
    return {
      n: vals.length,
      winRate: pct(wins.length, vals.length),
      avg: +(sum / vals.length).toFixed(2),
      med: +s[Math.floor((s.length - 1) / 2)].toFixed(2),
      plRatio: avgLoss > 0 ? +(avgWin / avgLoss).toFixed(2) : null,
    };
  }

  /** 每日最多买 n 只（按当日排名取前 n），20% 仓复利
   * 与回测 server/backtest_auction_risk.js 的「每日 1 只 / 20% 仓」同口径 */
  function equityCurve(results, opt) {
    opt = opt || {};
    var perDay = opt.perDay || 1;
    var posPct = opt.posPct == null ? 20 : opt.posPct;
    var field = opt.field || 'retReal';
    var byDate = {};
    results.forEach(function (r) {
      var d = dstr(r.date);
      (byDate[d] = byDate[d] || []).push(r);
    });
    var dates = Object.keys(byDate).sort();
    var eq = 100, peak = 100, maxDD = 0, streak = 0, maxStreak = 0;
    var curve = [];
    dates.forEach(function (d) {
      var picks = byDate[d].slice().sort(function (a, b) { return (num(a.rank, 99) - num(b.rank, 99)); }).slice(0, perDay);
      var dayRet = 0;
      picks.forEach(function (r) {
        var v = num(r[field], null);
        if (v != null) dayRet += v * posPct / 100;
      });
      eq = eq * (1 + dayRet / 100);
      peak = Math.max(peak, eq);
      var dd = (eq / peak - 1) * 100;
      if (dd < maxDD) maxDD = dd;
      var allLoss = picks.length && picks.every(function (r) { return num(r[field], 0) <= 0; });
      streak = allLoss ? streak + 1 : 0;
      if (streak > maxStreak) maxStreak = streak;
      curve.push({
        date: d, eq: +eq.toFixed(2), dayRet: +dayRet.toFixed(2),
        picks: picks.length, codes: picks.map(function (r) { return r.code; }),
      });
    });
    return {
      curve: curve,
      totalRet: curve.length ? +(eq - 100).toFixed(1) : 0,
      maxDrawdown: +maxDD.toFixed(1),
      maxLoseStreak: maxStreak,
      days: curve.length,
    };
  }

  /** 滚动 N 笔胜率序列 */
  function rollingWin(results, n) {
    n = n || 20;
    var rows = results.slice().sort(function (a, b) {
      return String(a.date) < String(b.date) ? -1 : String(a.date) > String(b.date) ? 1 : 0;
    });
    var out = [];
    for (var i = n - 1; i < rows.length; i++) {
      var win = 0, cnt = 0;
      for (var k = i - n + 1; k <= i; k++) {
        var v = num(rows[k].ret, null);
        if (v == null) continue;
        cnt++;
        if (v > 0) win++;
      }
      if (cnt) out.push({ date: dstr(rows[i].date), winRate: pct(win, cnt), n: cnt });
    }
    return out;
  }

  /** 与回测基准对照。基准来自 js/auction.js 的 BACKTEST_BASE。 */
  function deviation(byGrade, base) {
    base = base || {};
    var map = [
      { g: 'S', name: 'S 级（强中强·昨日≥2板）', b: base.sLevel },
      { g: 'A', name: 'A 级（首板高分）', b: base.aLevel },
      { g: '*', name: 'S+A 合计', b: base.topLevel },
    ];
    return map.map(function (m) {
      var act = byGrade[m.g] || { n: 0 };
      var b = m.b || null;
      if (!act.n || !b || b.winRate == null) {
        return { grade: m.g, name: m.name, n: act.n || 0, actual: null, baseline: b ? b.winRate : null,
                 diff: null, flag: 'nodata', text: '样本不足，暂不比较' };
      }
      var diff = +(act.winRate - b.winRate).toFixed(1);
      var flag, text;
      if (act.n < 10) { flag = 'thin'; text = '仅 ' + act.n + ' 笔，波动大，先看趋势'; }
      else if (diff <= -25) { flag = 'red'; text = '低于基准 ' + Math.abs(diff) + ' 个百分点，警惕失效'; }
      else if (diff <= -15) { flag = 'yellow'; text = '低于基准 ' + Math.abs(diff) + ' 个百分点，继续观察'; }
      else if (diff >= 15) { flag = 'green'; text = '高于基准 ' + diff + ' 个百分点'; }
      else if (diff > 3) { flag = 'ok'; text = '略高于基准（+' + diff + '）'; }
      else if (diff < -3) { flag = 'ok'; text = '略低于基准（' + diff + '）'; }
      else { flag = 'ok'; text = '与基准基本一致（' + (diff > 0 ? '+' : '') + diff + '）'; }

      /* T+1 下胜率会骗人：次日经常小高开（赢的次数多），一旦低开就是大面。
       * 所以收益均值明显低于基准时，必须把灯调暗，不能因为胜率达标就判有效。
       * 基准没给 avgRet（老数据）时跳过这一段，保持向后兼容。 */
      var diffAvg = null;
      if (b.avgRet != null && act.avg != null) {
        diffAvg = +(act.avg - b.avgRet).toFixed(2);
        if (diffAvg <= -3) {
          if (flag !== 'red') text += '；收益均值低 ' + Math.abs(diffAvg) + '%';
          flag = 'red';
        } else if (diffAvg <= -1.5 && (flag === 'green' || flag === 'ok')) {
          text += '；收益均值低 ' + Math.abs(diffAvg) + '%';
          flag = 'yellow';
        }
      }
      return { grade: m.g, name: m.name, n: act.n, actual: act.winRate,
               baseline: b.winRate, diff: diff, diffAvg: diffAvg, flag: flag, text: text };
    });
  }

  /**
   * 主统计入口
   * @param {Array} signals  signals.jsonl 解析后的数组
   * @param {Array} results  results.jsonl 解析后的数组
   * @param {object} base    BACKTEST_BASE（可选）
   */
  function stats(signals, results, base) {
    signals = signals || [];
    // 去重：同一个 (date, code) 出现多次时，后写的覆盖先写的。
    // 之所以会有重复行 —— 封住涨停的票当天只知「要等次日开盘卖」，
    // 次日补结算时追加一条修正行而不是回头改文件（日志只追加、不改写，可追溯）。
    var uniq = {};
    (results || []).forEach(function (r) {
      if (!r || r.code == null) return;
      uniq[dstr(r.date) + '|' + r.code] = r;
    });
    results = Object.keys(uniq).map(function (k) { return uniq[k]; })
      .filter(function (r) { return num(r.ret, null) != null; });

    var byGrade = {};
    ['S', 'A', 'B'].forEach(function (g) {
      byGrade[g] = seriesStats(results.filter(function (r) { return r.grade === g; }), 'ret');
    });
    byGrade['*'] = seriesStats(results, 'ret');

    // 现实口径（卖出打 0.5% 折）单独算均值。2026-12-07 起只统计 S 级——
    // A 级已不进执行清单，混进来会把「只做 S」的真实水平冲淡。
    var realAll = seriesStats(results, 'retReal');
    var realTop = seriesStats(results.filter(function (r) { return r.grade === 'S'; }), 'retReal');

    var eq1 = equityCurve(results, { perDay: 1, posPct: 20, field: 'retReal' });
    var roll = rollingWin(results, 20);
    var rollMin = roll.length ? Math.min.apply(null, roll.map(function (x) { return x.winRate; })) : null;

    var trades = results.length;
    var dateList = Object.keys(results.reduce(function (o, r) { o[dstr(r.date)] = 1; return o; }, {})).sort();
    var days = dateList.length;

    var flags = deviation(byGrade, base);

    // 总体一句话结论
    var level = 'idle', verdict = '还没有实盘样本';
    if (trades > 0 && trades < 10) {
      level = 'thin';
      verdict = '已记 ' + trades + ' 笔，样本太少（建议 20 笔以上再看胜率）';
    } else if (trades >= 10) {
      var bad = flags.filter(function (f) { return f.flag === 'red'; });
      var warn = flags.filter(function (f) { return f.flag === 'yellow'; });
      var allStat = byGrade['*'] || {};
      var negAvg = allStat.avg != null && allStat.avg < 0;   // T+1 下平均就在亏钱
      var thinAll = trades < 20;                             // 单日样本不下「有效」结论
      if (bad.length) { level = 'red'; verdict = '有分档明显低于回测基准，先降仓位，别急着加'; }
      else if (negAvg) {
        level = 'yellow';
        verdict = '已记 ' + trades + ' 笔，T+1 次日开盘卖平均 ' + allStat.avg.toFixed(2) +
          '%，实际在亏钱；先降仓观察，别按 T+0 回测的仓位做';
      }
      else if (warn.length) {
        level = 'yellow'; verdict = '有一档偏弱但还在正常波动范围，按原计划做、不加仓';
      }
      else {
        level = 'green';
        verdict = thinAll
          ? '与 T+1 回测基准方向一致，但仅 ' + trades + ' 笔属初步观察，暂不定论'
          : '与 T+1 回测基准一致或更好，战法在当前市场仍然有效';
      }
      if (base && base.risk && rollMin != null && rollMin < base.risk.rollingMin - 5) {
        level = 'yellow';
        verdict += '；20 笔滚动胜率最低到 ' + rollMin + '%，低于回测窗口下沿';
      }
    }

    return {
      version: VERSION,
      days: days,
      trades: trades,
      byGrade: byGrade,
      real: { all: realAll, top: realTop },
      equity: eq1,
      rolling: roll,
      rollingMin: rollMin,
      flags: flags,
      level: level,
      verdict: verdict,
      firstDate: dateList.length ? dateList[0] : null,
      lastDate: dateList.length ? dateList[dateList.length - 1] : null,
    };
  }

  /* ---------------- 采集器状态解读 ---------------- */

  function statusInfo(st, now) {
    st = st || {};
    var t = now ? new Date(now) : new Date();
    if (!st.pid || !st.lastHeartbeat) {
      return { alive: false, dot: 'off', text: '后台采集未启动', detail: '双击「部署/安装服务器服务.bat」注册开机自启；或运行 工具/启动实盘采集.bat 前台查看' };
    }
    var beat = new Date(String(st.lastHeartbeat).replace(' ', 'T'));
    var mins = (t - beat) / 60000;
    var alive = mins >= -5 && mins < 3;
    var next = (st.nextTasks || []).slice(0, 2).map(function (x) {
      return (x.date || '') + ' ' + (x.time || '') + ' ' + (x.label || '');
    });
    return {
      alive: alive,
      dot: alive ? 'on' : 'stale',
      text: alive ? '后台采集中（PID ' + st.pid + '）' : '采集器已停止（最后心跳 ' + (st.lastHeartbeat || '—') + '）',
      detail: (st.lastTask ? '最近任务：' + st.lastTask + '（' + (st.lastTaskAt || '') + '）' : '还没有执行过任务') +
              (st.note ? ' ｜ ' + st.note : '') +
              (next.length ? ' ｜ 下一项：' + next.join('，') : ''),
      note: st.note || '',
      lastHeartbeat: st.lastHeartbeat,
      nextTasks: st.nextTasks || [],
      uptime: st.startedAt || null,
    };
  }

  var LIVE = {
    VERSION: VERSION, COST: COST,
    settleTrade: settleTrade,
    stats: stats,
    equityCurve: equityCurve,
    rollingWin: rollingWin,
    seriesStats: seriesStats,
    statusInfo: statusInfo,
    dstr: dstr,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = LIVE;
  else root.LIVE = LIVE;

  /* ================= 以下是浏览器渲染部分（Node 下自动跳过） ================= */
  if (typeof document === 'undefined') return;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function cls(flag) {
    return { green: 'lv-ok', ok: 'lv-ok', yellow: 'lv-warn', red: 'lv-bad', thin: 'lv-thin', nodata: 'lv-thin' }[flag] || 'lv-thin';
  }

  /** 折线图（纯 SVG，无外部依赖；红涨绿跌口径：高于 100 用红） */
  function sparkline(curve, w, h) {
    if (!curve.length) return '';
    var pad = 4;
    var vals = curve.map(function (x) { return x.eq; });
    var min = Math.min.apply(null, vals.concat([100]));
    var max = Math.max.apply(null, vals.concat([100]));
    if (max - min < 1) { max = min + 1; }
    var X = function (i) { return pad + (w - pad * 2) * (curve.length === 1 ? 0.5 : i / (curve.length - 1)); };
    var Y = function (v) { return h - pad - (h - pad * 2) * (v - min) / (max - min); };
    var d = curve.map(function (p, i) { return (i ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(p.eq).toFixed(1); }).join(' ');
    var y100 = Y(100).toFixed(1);
    var last = curve[curve.length - 1];
    var up = last.eq >= 100;
    var color = up ? '#c0392b' : '#1e8449';
    return '<svg class="lv-spark" viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none">' +
      '<line x1="' + pad + '" y1="' + y100 + '" x2="' + (w - pad) + '" y2="' + y100 + '" stroke="#c9c9c9" stroke-dasharray="3 3" stroke-width="1"/>' +
      '<path d="' + d + ' L ' + X(curve.length - 1).toFixed(1) + ' ' + y100 + ' L ' + X(0).toFixed(1) + ' ' + y100 + ' Z" fill="' + color + '" opacity="0.08"/>' +
      '<path d="' + d + '" fill="none" stroke="' + color + '" stroke-width="1.8" stroke-linejoin="round"/>' +
      '<circle cx="' + X(curve.length - 1).toFixed(1) + '" cy="' + Y(last.eq).toFixed(1) + '" r="2.6" fill="' + color + '"/>' +
      '</svg>';
  }

  var EXIT_LABEL = {
    'stop': '止损', 'seal→nextOpen': '封板→次日开盘卖', 'seal→close': '封板→收盘卖',
    'touch→half': '触板未封·半仓', 'close': '收盘卖',
  };

  /**
   * 渲染整页
   * @param {object} o { status, signals, results, base, capital }
   */
  function render(host, o) {
    if (!host) return;
    o = o || {};
    var base = o.base || null;
    var st = stats(o.signals, o.results, base);
    var si = statusInfo(o.status);

    var html = '';

    /* 1. 采集器状态 */
    html += '<div class="lv-status">' +
      '<span class="lv-dot ' + si.dot + '"></span>' +
      '<div class="lv-status-main"><b>' + esc(si.text) + '</b>' +
      '<span class="lv-status-detail">' + esc(si.detail) + '</span></div>' +
      '<button class="mini-btn" id="lvRefresh">↻ 刷新</button>' +
      '</div>';

    /* 2. 结论横幅 */
    html += '<div class="lv-verdict ' + cls(st.level) + '">' +
      '<b>' + esc(st.verdict) + '</b>' +
      '<span>' + (st.trades ? ('累计 ' + st.trades + ' 笔 / ' + st.days + ' 个交易日' +
        (st.firstDate ? '（' + st.firstDate + ' 起）' : '')) : '采集器每交易日 9:25 记一笔信号，收盘后自动结算') + '</span>' +
      '</div>';

    /* 3. 四个大数字 */
    var s = st.byGrade.S || {}, a = st.byGrade.A || {}, all = st.byGrade['*'] || {};
    function big(label, val, sub, kind) {
      return '<div class="lv-big ' + (kind || '') + '"><span class="lb">' + esc(label) + '</span>' +
        '<span class="bv">' + (val == null ? '—' : esc(val)) + '</span>' +
        '<span class="bs">' + esc(sub || '') + '</span></div>';
    }
    html += '<div class="lv-bigs">' +
      big('累计样本', st.trades ? st.trades + ' 笔' : '0 笔', st.days + ' 个交易日') +
      big('S 级胜率', s.winRate == null ? '—' : s.winRate + '%', s.n ? s.n + ' 笔 · 均值 ' + s.avg + '%' : '还没出现 S 级') +
      big('A 级胜率（仅观察）', a.winRate == null ? '—' : a.winRate + '%', a.n ? a.n + ' 笔 · 均值 ' + a.avg + '%' : '还没出现 A 级') +
      big('S 级平均单笔', st.real.top && st.real.top.n ? (st.real.top.avg > 0 ? '+' : '') + st.real.top.avg + '%' : '—',
        st.real.top && st.real.top.n ? '扣滑点后 · 理想口径 ' + (st.real.top.avg + 0.5 >= 0 ? '+' : '') + (st.real.top.avg + 0.5).toFixed(2) + '%' : '还没有 S 级样本',
        st.real.top && st.real.top.n && st.real.top.avg > 0 ? 'up' : '')
      + '</div>';

    /* 4. 与回测基准对照 */
    if (base) {
      html += '<div class="lv-sec"><h4>和回测基准比（同一套条件在过去 ' + (base.days || 240) + ' 个交易日的成绩）</h4>' +
        '<div class="lv-table-wrap"><table class="lv-table"><thead><tr>' +
        '<th>分档</th><th>实盘笔数</th><th>实盘胜率</th><th>回测胜率</th><th>差值</th><th>怎么理解</th>' +
        '</tr></thead><tbody>';
      st.flags.forEach(function (f) {
        html += '<tr><td>' + esc(f.name) + '</td><td>' + (f.n || 0) + '</td>' +
          '<td>' + (f.actual == null ? '—' : f.actual + '%') + '</td>' +
          '<td>' + (f.baseline == null ? '—' : f.baseline + '%') + '</td>' +
          '<td class="' + (f.diff == null ? '' : (f.diff >= 0 ? 'num-up' : 'num-down')) + '">' +
          (f.diff == null ? '—' : (f.diff > 0 ? '+' : '') + f.diff) + '</td>' +
          '<td class="' + cls(f.flag) + '">' + esc(f.text) + '</td></tr>';
      });
      html += '</tbody></table></div>' +
        '<p class="lv-note">胜率口径与回测一致（扣 0.15% 双边成本，收益 &gt; 0 算赢）。回测是 240 个交易日的统计结果，不是承诺。</p></div>';
    }

    /* 5. 资金曲线 */
    if (st.equity.curve.length) {
      var e = st.equity;
      html += '<div class="lv-sec"><h4>假如每天照做 1 只、每只 20% 仓位</h4>' +
        '<div class="lv-eq"><div class="lv-eq-chart">' + sparkline(e.curve, 620, 150) + '</div>' +
        '<div class="lv-eq-nums">' +
        '<div><span>累计</span><b class="' + (e.totalRet >= 0 ? 'num-up' : 'num-down') + '">' +
        (e.totalRet > 0 ? '+' : '') + e.totalRet + '%</b></div>' +
        '<div><span>最大回撤</span><b class="num-down">' + e.maxDrawdown + '%</b></div>' +
        '<div><span>最长连亏</span><b>' + e.maxLoseStreak + ' 笔</b></div>' +
        '<div><span>交易天数</span><b>' + e.days + ' 天</b></div>' +
        '</div></div>' +
        '<p class="lv-note">按「现实口径」计算：卖出价打 0.5% 折，已扣双边成本。回测同一规则一年 +' +
        ((base && base.risk && base.risk.dailyOneTotalRet) || 48) + '%、回撤 ' + ((base && base.risk && base.risk.maxDrawdown) || -6.2) + '%。</p></div>';
    }

    /* 6. 明细 */
    var rows = (o.results || []).slice().sort(function (x, y) {
      return String(y.date) < String(x.date) ? -1 : String(y.date) > String(x.date) ? 1 : (num(x.rank, 99) - num(y.rank, 99));
    });
    if (rows.length) {
      html += '<div class="lv-sec"><h4>逐笔明细（最近 60 笔）</h4>' +
        '<div class="lv-table-wrap"><table class="lv-table lv-detail"><thead><tr>' +
        '<th>日期</th><th>代码</th><th>级</th><th>买价</th><th>最高</th><th>收盘</th><th>怎么卖的</th><th>收益</th><th>扣滑点</th>' +
        '</tr></thead><tbody>';
      rows.slice(0, 60).forEach(function (r) {
        html += '<tr><td>' + esc(dstr(r.date)) + '</td><td>' + esc(r.code) + '</td>' +
          '<td><span class="lv-g lv-g-' + esc(r.grade) + '">' + esc(r.grade) + '</span></td>' +
          '<td>' + (r.buy == null ? '—' : num(r.buy).toFixed(2)) + '</td>' +
          '<td>' + (r.high == null ? '—' : num(r.high).toFixed(2)) + '</td>' +
          '<td>' + (r.close == null ? '—' : num(r.close).toFixed(2)) + '</td>' +
          '<td>' + esc(EXIT_LABEL[r.exitType] || r.exitType || '—') + '</td>' +
          '<td class="' + (num(r.ret, 0) > 0 ? 'num-up' : 'num-down') + '">' +
          (r.ret == null ? '—' : (r.ret > 0 ? '+' : '') + r.ret + '%') + '</td>' +
          '<td class="' + (num(r.retReal, 0) > 0 ? 'num-up' : 'num-down') + '">' +
          (r.retReal == null ? '—' : (r.retReal > 0 ? '+' : '') + r.retReal + '%') + '</td></tr>';
      });
      html += '</tbody></table></div></div>';
    } else {
      html += '<div class="lv-sec lv-empty"><h4>还没有样本</h4>' +
        '<p>后台采集器会在每个交易日自动记录：</p>' +
        '<ul><li><b>9:25</b> 竞价结果出来后，按同一套引擎打分，把当天 S/A 级可买的票记下来</li>' +
        '<li><b>15:05</b> 收盘后结算：买价、最高价、收盘价、有没有触止损，全部写进本地日志</li>' +
        '<li><b>次日 9:31</b> 如果昨天封住涨停，用今天开盘价结算</li></ul>' +
        '<p>数据存在 <code>data/live/signals.jsonl</code> 与 <code>data/live/results.jsonl</code>，只追加不改写，换电脑直接拷走。</p></div>';
    }

    /* 7. 说明 */
    html += '<div class="disclaimer-full">⚠ 这里的胜率是「照规则机械执行」的统计结果，不是你的实盘收益。' +
      '真实收益还受是否真按 9:30 开盘价成交、有没有临时改主意、仓位是否打满影响。' +
      '样本少于 20 笔时数字会跳得很厉害，别拿它判断战法好坏。</div>';

    host.innerHTML = html;

    var btn = document.getElementById('lvRefresh');
    if (btn && o.onRefresh) btn.addEventListener('click', o.onRefresh);
  }

  LIVE.render = render;
  LIVE.sparkline = sparkline;
})(typeof window !== 'undefined' ? window : this);
