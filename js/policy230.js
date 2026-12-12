/**
 * policy230.js —— v2.3.0「教材边界层」
 * （UMD，浏览器 / Node 共用；不依赖 DOM、不取数、纯函数）
 *
 * 为什么单独一层：
 *   237 篇教材精读后，真正需要改的不是「再加几个评分项」——那件事在 v1.14 已被证伪
 *   （把连板高度/成交额加成进总分，S 级从 64 笔膨胀到 136 笔、均值 +0.682% → -0.767%）。
 *   教材给的是**边界**（什么情况下根本不做、什么时候必须减、买点长什么样），
 *   回测给的是**档位**（哪一档有正期望）。所以本层只做两件事：
 *     ① 硬否决（block）：教材写死「不做」的情形，命中即不可买；
 *     ② 分档/提示（tier/note）：把教材的阈值翻译成可看的结论，不参与打分。
 *   分数与 S/A/B/C/D 阈值一律不动（js/auction.js 的 82 分阈值仍由回测决定）。
 *
 * 数据纪律（沿用 teachgate.js 口径）：**缺数据 ≠ 通过，也 ≠ 否决**。
 *   缺字段时记 note（写清缺什么、需要人工确认什么），不冒充 ok、不误杀。
 *   这样同一套代码在实时（字段全）与回测（竞价换手/分时/板块缺）都能跑。
 *
 * 出处索引（缩写）：
 *   LZ  = 龙行刺（R 规则体系）
 *   QB  = 清北游资
 *   ZZ  = 庄主
 *   ZQ  = 周期女王
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.POLICY = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var VERSION = '2.3.0';

  /* ───────────────────────── 可调参数 ───────────────────────── */
  var CONFIG = {
    // A1 竞价换手三档（清北 0224 / 2022 第 06·10 讲）：<1% 参与不足；1%~2% 唯一合格；>2% 主力做量
    turn: { low: 1, okLo: 1, okHi: 2, trap: 2 },

    // A2 高开预期分档（清北 战法第02讲）：按前一日【首次涨停时刻】给三档阈值
    //   before 10:00 → 超预期 >6 / 符合 4~6 / 不及 <4
    //   10:00~10:30  → 5 / 3~5 / <3
    //   10:30~11:00  → 4 / 2~4 / <2
    //   13:00~14:00  → 2 / 0~2 / 绿盘
    //   after 14:00  → 高开 / 平开 / 绿盘
    gapBuckets: [
      { key: 'early', from: 0, to: 600, over: 6, meetLo: 4, label: '10:00 前涨停' },
      { key: 'mid', from: 600, to: 630, over: 5, meetLo: 3, label: '10:00–10:30 涨停' },
      { key: 'late', from: 630, to: 660, over: 4, meetLo: 2, label: '10:30–11:00 涨停' },
      { key: 'noon', from: 660, to: 780, over: 3, meetLo: 0, label: '11:00–13:00 涨停' },
      { key: 'pm', from: 780, to: 840, over: 2, meetLo: 0, label: '13:00–14:00 涨停' },
      { key: 'tail', from: 840, to: 1500, over: 1, meetLo: 0, label: '14:00 后涨停' }
    ],

    // A3 弱转强（LZ 1期0730 + 1101 + 1125）：量≥前日最大量一半、高开≥3 点、只做龙头；低周期禁用
    w2s: { volRatio: 0.5, gapMin: 3, highBoardGapMax: 2 },

    // A4 补涨加速期（LZ 1026）：总龙 8~9 板以上断板才触发，窗口 2 日
    supply: { triggerMinBoard: 8, windowDays: 2, firstTarget: 0.8, laterTarget: 0.6 },

    // A5 仓位四份法（QB 2022 第01讲）：资金四份、单票 2.5 成、半仓滚动 2 只；竞价票 1 成
    size: { portions: 4, perPortion: 0.25, maxOrders: 2, auctionOnly: 0.1, highBoard: 0.1 },

    // A6 对手盘（LZ 3期0717）：近 120 日最大成交日换手 ×0.8
    opponent: { lookback: 120, ratio: 0.8 },

    // A7 盛极点（QB 2022 第11讲 / 0304）：二板晋级率 >40%
    peak: { advanceRate: 40, highBoard: 7 },

    // A8 日历（QB 1229 / 2022 第01讲 / 2021 第04讲）
    calendar: { monthEndDays: 3, lateMonthFrom: 15, yearEndFrom: 16 },

    // A9 5 分钟延后开关（QB 0406）：开仓延后到 5 分钟 K 线走 3 根。需 5 分钟数据，默认关（A/B 用）
    fiveMin: { on: false, bars: 3 }
  };

  function num(v, fb) {
    if (v === null || v === undefined || v === '' || isNaN(v) || !isFinite(v)) return fb === undefined ? null : fb;
    return Number(v);
  }
  function f(v, n) { return v == null || !isFinite(v) ? '—' : Number(v).toFixed(n == null ? 1 : n); }

  /* ───────────────────── A1 竞价换手三档 ───────────────────── */
  /**
   * @param {number|null} turn 竞价换手（%）
   * @param {boolean} valid    该字段在竞价时段内有效（scoreVolume 会判 dirty）
   */
  function turnTier(turn, valid) {
    var t = num(turn, null);
    if (t == null || valid === false) {
      return { key: 'unknown', ok: null, text: '竞价换手缺失或非竞价时段快照：三档无法判定（不拦不猜）' };
    }
    if (t < CONFIG.turn.low) {
      return { key: 'low', ok: false, text: '竞价换手 ' + f(t, 2) + '% < 1%：参与度不足（清北《竞价绝杀》）' };
    }
    if (t <= CONFIG.turn.okHi) {
      return { key: 'ok', ok: true, text: '竞价换手 ' + f(t, 2) + '% 落在 1%~2% 唯一合格区间' };
    }
    return {
      key: 'trap', ok: false, hard: true,
      text: '竞价换手 ' + f(t, 2) + '% > 2%：爆量多为主力刻意做量/接盘陷阱（清北 2022 第 06·10 讲），禁止竞价买入，只能 9:30 后看承接'
    };
  }

  /* ───────────────── A2 高开预期分档（按首次涨停时刻） ───────────────── */
  /** '09:35:12' → 575（分钟数） */
  function hhmm(t) {
    if (!t) return null;
    var m = String(t).match(/(\d{1,2}):(\d{2})/);
    if (!m) return null;
    return Number(m[1]) * 60 + Number(m[2]);
  }

  function bucketOf(min) {
    if (min == null) return null;
    var bs = CONFIG.gapBuckets;
    for (var i = 0; i < bs.length; i++) {
      if (min >= bs[i].from && min < bs[i].to) return bs[i];
    }
    return bs[bs.length - 1];
  }

  /**
   * 次日高开预期（清北《龙头涨停战法》第02讲）
   * @param {string} firstTime 昨日首次涨停时间 'HH:MM:SS'
   * @param {number|null} gap  今日高开幅度（%）
   * @param {object} opt       {oneWord:bool, broken:bool, lbc:number}
   */
  function gapExpect(firstTime, gap, opt) {
    opt = opt || {};
    var g = num(gap, null);
    var min = hhmm(firstTime);

    // 一字板：次日必须继续一字，否则一律按「不及预期」处理
    if (opt.oneWord) {
      return { key: 'oneWord', label: '昨日一字板', over: 9.8, meetLo: 9.8,
        verdict: g == null ? 'unknown' : (g >= 9.8 ? 'meet' : 'under'),
        text: g == null ? '昨日一字，次日须继续一字才算符合预期'
          : (g >= 9.8 ? '昨日一字今日继续一字：符合预期' : '昨日一字今日开板（高开 ' + f(g, 1) + '%）：按不及预期处理，竞价走') };
    }
    // 烂板（炸过 N 次）：预期降到 2% 以内
    if (opt.broken) {
      return { key: 'broken', label: '昨日炸板', over: 3, meetLo: 2,
        verdict: g == null ? 'unknown' : (g >= 3 ? 'over' : (g >= 2 ? 'meet' : 'under')),
        text: '昨日炸板：高开 ≥3% 算超预期，2%~3% 算符合，<2% 视为弱' };
    }
    var b = bucketOf(min);
    if (!b) {
      return { key: 'unknown', label: '缺首次涨停时间', verdict: 'unknown',
        text: '缺昨日首次涨停时刻，无法按教材分档（10:00/10:30/13:00/14:00 四档）' };
    }
    var v = 'unknown';
    if (g != null) v = g >= b.over ? 'over' : (g >= b.meetLo ? 'meet' : 'under');
    var txt = b.label + '：超预期 ≥' + b.over + '%，符合 ' + b.meetLo + '%~' + b.over + '%，< ' + b.meetLo + '% 为不及预期';
    if (g != null) {
      txt += '；今日高开 ' + f(g, 1) + '% → ' + (v === 'over' ? '超预期' : v === 'meet' ? '符合预期' : '不及预期');
    }
    return { key: b.key, label: b.label, over: b.over, meetLo: b.meetLo, verdict: v, text: txt };
  }

  /* ───────────────────── A3 弱转强三档 ───────────────────── */
  var LOW_PHASE = { retreat: 1, cut: 1, yuwin: 1, ice: 1 };
  var LOW_STAGE = { 4: 1, 5: 1 };   // 短线五阶段的 4 高潮 / 5 结束

  /**
   * @param {object} it  {ystatus, gap, lbc, aucVolRatio, breakCount}
   * @param {object} o   {phase, stage}
   */
  function weakToStrong(it, o) {
    o = o || {};
    it = it || {};
    var gap = num(it.gap, null);
    var lbc = num(it.lbc, 0);
    var isBroken = it.ystatus === 'broken';
    if (!isBroken) return { hit: false };

    var lowCycle = !!(o.phase && LOW_PHASE[o.phase]) || !!(o.stage && LOW_STAGE[o.stage]);
    if (lowCycle) {
      return {
        hit: true, allowed: false, tier: 'banned', hard: true,
        text: '低周期（' + (o.phase || ('阶段 ' + o.stage)) + '）专杀弱转强（LZ 1101）：昨天封得稳、今天天地板接一字跌停，两天亏 40 点 → 一律不做'
      };
    }
    if (gap == null) return { hit: true, allowed: false, tier: 'unknown', text: '昨日炸板但缺高开幅度，弱转强无法判定' };

    // 高位板：必须是平开/低开后换手走强，高开加速不算弱转强
    if (lbc >= 4) {
      if (gap > CONFIG.w2s.highBoardGapMax) {
        return {
          hit: true, allowed: false, tier: 'high-bad',
          text: '高位（' + lbc + ' 板）弱转强要求平开/低开后换手走强，今日高开 ' + f(gap, 1) + '% 属加速，不算弱转强（LZ 0113）'
        };
      }
      return { hit: true, allowed: true, tier: 'high-ok', text: '高位弱转强：平开/低开 ' + f(gap, 1) + '% 后换手走强，符合高价位口径' };
    }
    // 中低位：高开 ≥3 点，量能 ≥ 前日最大量一半（量能缺数据则只给形态结论）
    if (gap < CONFIG.w2s.gapMin) {
      return { hit: true, allowed: false, tier: 'gap-low', text: '弱转强要求高开 ≥3 点，今日仅 ' + f(gap, 1) + '%（LZ 1期0730）' };
    }
    var vr = num(it.aucVolRatio, null);
    if (vr == null) {
      return { hit: true, allowed: true, tier: 'normal', needVol: true,
        text: '弱转强形态成立（高开 ' + f(gap, 1) + '%）；竞价量需 ≥ 前日分时最大量一半，此字段缺，需人工核对' };
    }
    if (vr < CONFIG.w2s.volRatio) {
      return { hit: true, allowed: false, tier: 'vol-low', text: '弱转强竞价量仅前日最大量的 ' + f(vr * 100, 0) + '%，不足一半（LZ 1期0730）' };
    }
    return { hit: true, allowed: true, tier: 'normal', text: '弱转强：高开 ' + f(gap, 1) + '%、量能达标，只用于总龙/分支龙（LZ 1期0730）' };
  }

  /* ───────────────── A4 补涨加速期 + 目标位 ───────────────── */
  /**
   * @param {object} m {maxBoard 今日（昨日收盘）最高板, prevMaxBoard 前日最高板, brokenCount}
   */
  function supplyWave(m) {
    m = m || {};
    var cur = num(m.maxBoard, 0);
    var prev = num(m.prevMaxBoard, 0);
    if (!prev) return { active: false, note: '缺前日最高板，补涨加速期无法判定' };
    if (prev >= CONFIG.supply.triggerMinBoard && cur < prev) {
      var t1 = +(prev * CONFIG.supply.firstTarget).toFixed(1);
      var t2 = +(prev * CONFIG.supply.laterTarget).toFixed(1);
      return {
        active: true, days: CONFIG.supply.windowDays, from: prev + ' 板断板',
        target: { first: t1, later: t2 },
        text: '补涨加速期（' + prev + ' 板总龙断板后 ' + CONFIG.supply.windowDays + ' 日）：只做分支低位；'
          + '明牌一字不算超预期；首轮补涨目标 ' + t1 + ' 板（0.8×）、后续轮 ' + t2 + ' 板（0.6×）（LZ 1026/1108）'
      };
    }
    return { active: false, note: '未触发补涨加速期（需总龙 ≥' + CONFIG.supply.triggerMinBoard + ' 板后断板）' };
  }

  function supplyTarget(height, round) {
    var h = num(height, 0);
    if (!h) return null;
    var r = round === 2 ? CONFIG.supply.laterTarget : CONFIG.supply.firstTarget;
    return +Math.max(2, h * r).toFixed(1);
  }

  /* ───────────────────── A5 仓位四份法 ───────────────────── */
  function sizing(capital, opt) {
    opt = opt || {};
    var cap = num(capital, 100000);
    var per = cap * CONFIG.size.perPortion;
    return {
      portions: CONFIG.size.portions,
      perPortionPct: CONFIG.size.perPortion * 100,
      perPortionMoney: Math.round(per),
      maxOrders: num(opt.maxOrders, CONFIG.size.maxOrders),
      capPct: CONFIG.size.perPortion * num(opt.maxOrders, CONFIG.size.maxOrders) * 100,
      text: '清北四份法：资金分 4 份、单票 2.5 成（' + Math.round(per).toLocaleString('zh-CN')
        + ' 元），最多同时 2 只＝半仓滚动；竞价票单只只给 1 成；高位首次进场 ≤1 成'
    };
  }

  /* ───────────────── A6 对手盘（0.8 倍换手） ───────────────── */
  /**
   * @param {Array} kline [{turnover}] 近 N 日
   * @param {number} todayTurnover 今日预计换手（可选）
   */
  function opponent(kline, todayTurnover) {
    var ks = (kline || []).slice(-CONFIG.opponent.lookback);
    var max = null;
    for (var i = 0; i < ks.length; i++) {
      var t = num(ks[i] && ks[i].turnover, null);
      if (t != null && (max == null || t > max)) max = t;
    }
    if (max == null) {
      return { need: null, text: '缺历史换手（近 ' + CONFIG.opponent.lookback + ' 日）：对手盘 0.8 倍无法计算，需人工核对' };
    }
    var need = +(max * CONFIG.opponent.ratio).toFixed(2);
    var tt = num(todayTurnover, null);
    var enough = tt == null ? null : tt >= need;
    return {
      need: need, maxTurn: max, today: tt, enough: enough,
      text: '对手盘（LZ 3期0717）：近 ' + CONFIG.opponent.lookback + ' 日最大换手 ' + f(max, 2) + '% ×0.8 = '
        + f(need, 2) + '% 才推得动突破' + (tt == null ? '；今日换手未给，需盘中核对'
          : (enough ? '；今日 ' + f(tt, 2) + '% 已够' : '；今日仅 ' + f(tt, 2) + '%，点火推不上去'))
    };
  }

  /* ───────────────────── A7 盛极点 ───────────────────── */
  /**
   * 教材：二板晋级数 ÷ 前日首板数 >40% → 高位承接不足（清北 2022 第11讲/0304）
   * @param {object} s 情绪 {limitUp, multiBoards, maxBoards, brokenRate}
   */
  function peakPoint(s) {
    s = s || {};
    var lu = num(s.limitUp, 0);
    var mb = num(s.multiBoards, 0);
    var maxB = num(s.maxBoards, 0);
    var firstBoards = lu > mb ? lu - mb : 0;
    var rate = firstBoards > 0 ? mb / firstBoards * 100 : null;
    var hit = rate != null && rate > CONFIG.peak.advanceRate;
    var highZone = maxB >= CONFIG.peak.highBoard;
    if (!hit && !highZone) {
      return { hit: false, rate: rate, text: '未到盛极点（昨日连板/首板 ' + (rate == null ? '—' : f(rate, 0) + '%') + '，最高 ' + maxB + ' 板）' };
    }
    return {
      hit: true, rate: rate, highZone: highZone,
      hard: false,
      text: '盛极点预警：昨日 ' + lu + ' 家涨停中连板 ' + mb + ' 家、首板 ' + firstBoards + ' 家，晋级率 '
        + (rate == null ? '—' : f(rate, 0) + '%') + (hit ? '（>40% 高位承接不足）' : '')
        + (highZone ? '；最高 ' + maxB + ' 板已进心理关口' : '')
        + '。教材口径：4~5 高潮段只卖不买、不加仓（清北 1120/2022 第11讲）'
    };
  }

  /* ───────────────────── A8 日历闸门 ───────────────── */
  function pad2(x) { return (x < 10 ? '0' : '') + x; }
  function ymd(d) { return '' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()); }

  /** 自然月内最后 N 个「工作日」——节假日无法在此判定，返回 approximate:true 让人复核 */
  function lastBusinessDays(year, month, count) {
    var out = [];
    var d = new Date(year, month, 0);   // 当月最后一天
    while (out.length < count && d.getMonth() === month - 1) {
      var w = d.getDay();
      if (w !== 0 && w !== 6) out.push(ymd(d));
      d.setDate(d.getDate() - 1);
    }
    return out;
  }

  /**
   * @param {string|Date} date 交易日（YYYYMMDD 或 Date）
   * @param {object} opt {holidayWindow:bool}
   */
  function calendarGate(date, opt) {
    opt = opt || {};
    var d;
    if (date instanceof Date) d = date;
    else {
      var m = String(date || '').match(/(\d{4})(\d{2})(\d{2})/);
      if (!m) return { stop: false, notes: ['日期缺失，日历闸门未判'], tags: [] };
      d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    }
    var y = d.getFullYear(), mo = d.getMonth() + 1, day = d.getDate();
    var tags = [], notes = [], stop = false, posCut = 1;

    var tail = lastBusinessDays(y, mo, CONFIG.calendar.monthEndDays);
    if (tail.indexOf(ymd(d)) >= 0) {
      stop = true;
      notes.push('月末最后 ' + CONFIG.calendar.monthEndDays + ' 个交易日：主力游资集中撤离，教材口径基本不操作（清北 1229/0224；按自然月工作日近似，遇节假日需人工确认）');
    }
    if (day >= CONFIG.calendar.lateMonthFrom) {
      posCut = Math.min(posCut, 0.7);
      tags.push('月内第三周起降仓');
      notes.push('月内第三周起降档：上旬中旬积极、第三周起降仓、末周停手（清北 1229）');
    }
    if (mo === 12 && day >= CONFIG.calendar.yearEndFrom) {
      posCut = Math.min(posCut, 0.5);
      tags.push('12 月下半月降档');
      notes.push('12 月下半月：教材要求把仓位降到 1~2 成（清北 2021 第04讲）');
    }
    if (d.getDay() === 5) {
      tags.push('周五拿先手');
      notes.push('周五是拿先手窗口（周末消息发酵），可正常参与（清北 0406）');
    }
    if (opt.holidayWindow) {
      posCut = Math.min(posCut, 0.5);
      tags.push('节前降档');
      notes.push('节前窗口：节前最后一日启动的首板/二板是跨年新龙核心候选，但整体降档（清北 1229）');
    }
    return { stop: stop, posCut: posCut, tags: tags, notes: notes, date: ymd(d) };
  }

  /* ───────────────────── A9 黑名单 ───────────────────── */
  function digitSum(v) {
    var s = String(v == null ? '' : v).replace(/[^0-9]/g, '');
    var sum = 0;
    for (var i = 0; i < s.length; i++) sum += Number(s[i]);
    return sum;
  }

  /**
   * @param {object} it 竞价条目
   * @returns {{hard:Array, warn:Array, notes:Array}}
   */
  function blacklist(it) {
    it = it || {};
    var hard = [], warn = [], notes = [];
    var gap = num(it.gap, null);
    var lbc = num(it.lbc, 0);

    // 秒板 / 一字（封死买不到）
    if (gap != null && gap >= 9.5) {
      hard.push({ code: 'oneWord', text: '一字/秒板封死（高开 ' + f(gap, 1) + '%），竞价买不到，放弃排队等开板' });
    }
    // 双 T 板：昨日 T 字板，接力胜率仅 5%
    if (it.thsType === 'T字板') {
      warn.push({ code: 'doubleT', text: '昨日 T 字板：双 T 板接力胜率仅 5%，基本是出货板（清北 2021 第04讲）' });
    }
    // 次新：2022 明确不做
    if (num(it.isNew, 0) === 1) {
      hard.push({ code: 'newStock', text: '次新股：没有吸拉派落完整流程，纯情绪博弈，2022 起明确不做（清北 0304/0305）' });
    }
    // 断魂码：涨停价各位数字和 = 15
    var lu = num(it.limitUp, null);
    if (lu != null && digitSum(lu) === 15) {
      warn.push({ code: 'ghost', text: '涨停价 ' + lu + ' 各位数字和＝15，属「断魂码」，头部出现即规避（清北 战法第03讲）' });
    }
    // 整数关口 / 对数码：只提示
    if (lu != null && digitSum(lu) % 10 === 0) {
      warn.push({ code: 'round', text: '涨停价 ' + lu + ' 数字和为整数（关口码），第一目标位到了先止盈一半（清北 战法第03讲）' });
    }
    // 高位：5 板以上不参与（教材多篇一致；评分层已有 6 板否决，这里补 5 板提示）
    if (lbc >= 5) {
      warn.push({ code: 'highBoard', text: '昨日已 ' + lbc + ' 板：教材「5 板以上禁入」，只观察不接力' });
    }
    // 反包二板：昨日断板今日再板（强度低于加速线）
    if (it.ystatus === 'broken') {
      warn.push({ code: 'fanbao', text: '昨日炸板：反包二板强度低于涨停加速线，炸板概率高（清北 0224/第10讲）' });
    }
    // 需数据才能判的，逐条说明
    if (it.dayTurnMax == null && it.turnMax120 == null) {
      notes.push('跳年线/年线位置：需 250 日均线，本票未带，需人工核对（清北 0406）');
    }
    return { hard: hard, warn: warn, notes: notes };
  }

  /* ───────────────────── 单票总审计 ───────────────────── */
  /**
   * 把 A1~A9 里与单票相关的判定合到一起。
   * @param {object} it  竞价原始条目（含 aucTurn/gap/lbc/ystatus/amountYi/thsType/isNew/limitUp）
   * @param {object} o   {phase, stage, oneWord, broken, turnValid, leaderHeight}
   * @returns {{block:boolean, vetoes:Array, tags:Array, notes:Array, tiers:object}}
   */
  function audit(it, o) {
    o = o || {};
    it = it || {};
    var vetoes = [], tags = [], notes = [];
    var tiers = {};

    // A1 竞价换手
    tiers.turn = turnTier(it.aucTurn, o.turnValid);
    if (tiers.turn.key === 'trap') vetoes.push({ code: 'turnTrap', text: tiers.turn.text, cite: '清北 2022 第06·10讲' });
    else if (tiers.turn.key === 'ok') tags.push(tiers.turn.text);
    else if (tiers.turn.key === 'low') notes.push(tiers.turn.text);
    else notes.push(tiers.turn.text);

    // A2 高开分档（只给结论，不改 buyable——3%~5% 甜点区是回测定的，不动）
    tiers.gap = gapExpect(it.firstTime, it.gap, { oneWord: o.oneWord, broken: it.ystatus === 'broken', lbc: it.lbc });
    if (tiers.gap.verdict === 'over') tags.push('高开超预期（' + tiers.gap.label + '）');
    else if (tiers.gap.verdict === 'under') notes.push('高开不及预期：' + tiers.gap.text);

    // A3 弱转强
    tiers.w2s = weakToStrong(it, o);
    if (tiers.w2s.hit) {
      if (!tiers.w2s.allowed) {
        // 低周期禁用属硬否决；形态不达标（高开/量能/高位加速）也否决，但只对「昨日炸板」这条路径
        vetoes.push({ code: 'w2s-' + tiers.w2s.tier, text: tiers.w2s.text, cite: '龙行刺 1期0730/1101/1125' });
      } else {
        tags.push(tiers.w2s.text);
        if (tiers.w2s.needVol) notes.push('弱转强量能需人工核对：竞价量 ≥ 前日分时最大量一半');
      }
    }

    // A9 黑名单
    tiers.black = blacklist(it);
    tiers.black.hard.forEach(function (x) { vetoes.push({ code: x.code, text: x.text, cite: '教材黑名单' }); });
    tiers.black.warn.forEach(function (x) { notes.push(x.text); });
    tiers.black.notes.forEach(function (x) { notes.push(x); });

    // A6 对手盘（有 K 线才算）
    if (it.kline && it.kline.length) {
      tiers.opponent = opponent(it.kline, it.turnover);
      notes.push(tiers.opponent.text);
    }

    // A4 目标位（补涨波内才给）
    if (o.leaderHeight) {
      tiers.target = supplyTarget(o.leaderHeight, o.supplyRound || 1);
    }

    return {
      block: vetoes.length > 0,
      vetoes: vetoes, tags: tags, notes: notes, tiers: tiers,
      version: VERSION
    };
  }

  /* ───────────────────── 全局日级闸门 ───────────────────── */
  /**
   * @param {object} d
   *   date        交易日（YYYYMMDD / Date）
   *   sentiment   昨收情绪 {limitUp,multiBoards,maxBoards,brokenRate}
   *   prevMaxBoard 前日最高板（有 cycleRes 时取 cycleRes.metrics.prev.maxBoards）
   *   cyclePhase  'confirm'|'yunhua'|'ice'|'retreat'|'cut'|'yuwin'
   *   stage       短线五阶段 1~5（可选）
   *   holidayWindow 是否节前窗口
   */
  function dayGate(d) {
    d = d || {};
    var cal = calendarGate(d.date, { holidayWindow: !!d.holidayWindow });
    var peak = peakPoint(d.sentiment);
    var wave = supplyWave({ maxBoard: num(d.sentiment && d.sentiment.maxBoards, 0), prevMaxBoard: d.prevMaxBoard });
    var notes = cal.notes.slice();
    var maxPos = 100;

    if (cal.posCut < 1) {
      maxPos = Math.round(maxPos * cal.posCut);
      notes.push('日历降档：仓位上限压到 ' + maxPos + '%');
    }
    if (cal.stop) maxPos = 0;
    if (peak.hit) {
      maxPos = Math.min(maxPos, 30);
      notes.push(peak.text);
      notes.push('盛极点 → 仓位上限压到 30%，只减不加');
    }
    if (wave.active) notes.push(wave.text);

    return {
      date: cal.date,
      stop: cal.stop,
      maxPos: maxPos,
      posCut: cal.posCut,
      tags: cal.tags,
      peak: peak,
      supplyWave: wave,
      calendar: cal,
      notes: notes,
      sizing: sizing(d.capital, { maxOrders: d.maxOrders }),
      fiveMin: { on: !!CONFIG.fiveMin.on, text: CONFIG.fiveMin.on
        ? '开仓延后到 5 分钟 K 线走 ' + CONFIG.fiveMin.bars + ' 根（清北 0406）'
        : '开仓时点＝9:30 开盘价（现行口径）；清北「延后 5 分钟 3 根 K 线」作为开关默认关闭，供 A/B' },
      version: VERSION
    };
  }

  /* ───────────────── 回封买点（龙行刺买三） ───────────────── */
  /**
   * 回封买点（龙行刺 0724 / 0918）：首封不买，只有「封 → 开 → 再封」才成交。
   * 用户 2026-12-12 定口径：取保守版，只算开板后回封那一笔，不假装首封能排到。
   * @param {Array}  bars    1 分钟 K [{t:'0930', o,h,l,c,v}]
   * @param {number} limitUp 当日涨停价
   * @param {string} cutoff  截止时刻 'HHMM'，默认 '1030'（教材：10:30 后不开新仓）
   * @returns {{t,px,firstSeal}|null}
   */
  function refillHit(bars, limitUp, cutoff) {
    var li = num(limitUp, null);
    if (li == null || !bars || !bars.length) return null;
    var cut = cutoff || '1030';
    var sealed = false, opened = false, firstSeal = null;
    for (var i = 0; i < bars.length; i++) {
      var b = bars[i] || {};
      var t = String(b.t || '');
      if (!t) continue;
      if (t.length === 4 && t > cut) break;
      var h = num(b.h, null), l = num(b.l, null), c = num(b.c, null);
      if (h == null) continue;
      if (!sealed) {
        if (h >= li - 0.005) { sealed = true; firstSeal = t; }
        continue;
      }
      if (!opened) {
        if ((l != null && l < li - 0.005) || (c != null && c < li - 0.005)) opened = true;
        continue;
      }
      if (h >= li - 0.005) {
        return { t: t, px: +li.toFixed(2), firstSeal: firstSeal, opened: true };
      }
    }
    return null;
  }

  /* ───────────────────── 减仓/止盈话术 ───────────────────── */
  /**
   * 三笔减仓 + 三次止盈窗口（清北 0127/0406/第05讲）
   * @param {object} o {gap, lowPhase}
   */
  function reducePlan(o) {
    o = o || {};
    if (o.lowPhase) {
      return {
        tranches: 2,
        steps: [
          '第一笔：拉升冲高到 +5% 以上（或首次触及预期位）卖出 1/2',
          '第二笔：剩余 1/2 持有到反抽无力/封不住即清；退潮期不给自己「第三笔更低」的幻想'
        ],
        windows: ['竞价高开不及预期 → 直接挂单走', '绿盘后二次拉红 → 走'],
        text: '退潮/低周期：只分两笔（清北 0304/0305）'
      };
    }
    return {
      tranches: 3,
      steps: [
        '第一笔：首次拉升到 +5% 以上（或首次触及预期位）减 1/3',
        '第二笔：回拉破均线 / 冲板炸板再减 1/3',
        '第三笔：剩 1/3 持有到确认封不住时清仓'
      ],
      windows: ['竞价窗口：高开不及预期（<' + (o.gap != null ? o.gap : 4) + ' 点或按分档不及预期）直接挂单卖', '红盘反抽：第一波反抽不能新高 → 卖', '绿盘后二次拉红：最后一个体面离场点'],
      text: '三笔减仓 + 三次止盈窗口（清北 0127/2022 第14讲）：左侧优于右侧，不等缠论卖点'
    };
  }

  /* ───────────────────── 板块/梯队辅助：断板换发候选池 ───────────────────── */
  /**
   * 总龙断板日及前一日启动的首板，是新周期唯一搜索方向（清北 1222/1223/1229/第10讲）
   * 在 9:25 只有「昨日涨停池」可用，故：
   *   昨日 lbc==1 → 昨日首板 = 断板当日启动
   *   昨日 lbc==2 → 其首板是前日启动 = 断板前一日启动
   * @param {Array} items 竞价池
   * @param {object} o {prevMaxBoard, maxBoard}
   */
  function breakSwitch(items, o) {
    o = o || {};
    var broken = num(o.prevMaxBoard, 0) > 0 && num(o.maxBoard, 0) < num(o.prevMaxBoard, 0);
    if (!broken) {
      return {
        active: false,
        text: '总龙未断板（前日 ' + (o.prevMaxBoard == null ? '—' : o.prevMaxBoard) + ' 板 → 昨日 ' + (o.maxBoard == null ? '—' : o.maxBoard) + ' 板），不启用断板换发池'
      };
    }
    var pool = (items || []).filter(function (x) {
      var l = num(x.lbc, 0);
      return l === 1 || l === 2;
    });
    return {
      active: true,
      pool: pool.map(function (x) { return x.code; }),
      size: pool.length,
      text: '断板换发（清北 1222/1223/第九讲）：总龙 ' + o.prevMaxBoard + ' 板断板 → 新龙头只会在「昨日首板 / 昨日二板（前日启动）」里出，'
        + '池内 ' + pool.length + ' 只；其它时段启动的难成新龙，优先级降一档'
    };
  }

  return {
    VERSION: VERSION,
    CONFIG: CONFIG,
    turnTier: turnTier,
    gapExpect: gapExpect,
    weakToStrong: weakToStrong,
    supplyWave: supplyWave,
    supplyTarget: supplyTarget,
    sizing: sizing,
    opponent: opponent,
    peakPoint: peakPoint,
    calendarGate: calendarGate,
    blacklist: blacklist,
    audit: audit,
    dayGate: dayGate,
    refillHit: refillHit,
    reducePlan: reducePlan,
    breakSwitch: breakSwitch,
    digitSum: digitSum,
    hhmm: hhmm
  };
});
