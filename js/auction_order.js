/**
 * auction_order.js —— 竞价挂单一笔执行器（UMD，浏览器 / Node 共用同一套判定）
 *
 * 为什么单独一个模块：
 *   用户的真实交易窗口 = 9:30 开盘后按开盘价买入（做不到 9:24 挂单/9:25 撮合，最快 9:30 成交，
 *   且成交可能比开盘价稍高一点）。选股仍用 9:25 竞价数据，只把"成交口径"改成开盘价。
 *   之前早盘页混了"9:30-9:35 看承接再接""等回踩""追高放弃"这些盘中动作，
 *   对一个只在开盘买一笔的人全是噪音，甚至会诱导他做做不到的动作。
 *
 * 本模块把当日竞价结论翻译成"9:30 开盘后可完成的一笔"：
 *   - 每只候选：买点区间（开盘价 -0.5%~+1%，上限容忍滑点）、股数（按本金/仓位）、放弃条件
 *   - 买不到的一字板直接排除，不让人白排队
 *   - 明确 T+1：今天买、最早明天卖，止损（按预计买入价算）是次日开盘执行线
 *   - 明确边界：只做开盘买入一笔，不参与盘中打板/尾盘
 *   - 买点窗口：9:30-14:57（v1.14.22 起取消“仅早盘可下单”，全天条件触发；14:57 收盘集合竞价前停止开新仓，只做持仓管理）
 *
 * 2026-11-26 用户口径收紧（优先级高于教材/回测的一般结论）：
 *   只做「主板 + 首板 + 高分票（≥82 分） + 竞价高开 4%~7%」。
 *   连板（S 级）虽然回测均值更高，但不属于首板，放弃；
 *   昨日炸板的弱转强也是非首板，同样放弃；高开不足 4% 或超过 7% 一律放弃。
 *
 * 教材依据（小冰第一步：只认庄主 + 周期女王两套体系）：
 *   庄主《集合竞价》：9:24:40-9:24:55 挂单；弱转强买单往上 1%-3%；强转弱卖单往下 5%-10%；
 *                9:20-9:25 不可撤单量价才真实；一字硬板买不到。
 *   庄主《短线市场三大定律》：强者恒强——昨日身份决定今日溢价，2 板说明资金连续两日认可。
 *   周期女王《余温与孕化》《确认攻击》《仓随势动》：先判周期状态再出手，攻击期可重仓、孕化期只试错。
 *   周期女王《翻倍个股的表现形式》：10 日翻倍的一生个股可「多表象合于一身」（连板/断板反包/趋势/二波），
 *       不执着于它走哪种表象，只看它是否「日日新高、延续势」。S 级连板只是其中一种入场代理，
 *       不是唯一形态——这正是「数板又不数板」：数板是为了有抓手，本质是判断个股持续·包容·强硬。
 *   账户限制：T+1，买入当日不能卖。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AO = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var MAIN_PREFIX = ['600', '601', '603', '605', '000', '001', '002', '003'];

  function num(v, fb) { return (v == null || v === '' || isNaN(v) || !isFinite(v)) ? fb : Number(v); }
  function round(v, n) { return v == null || !isFinite(v) ? null : +Number(v).toFixed(n); }
  function isMain(code) { return MAIN_PREFIX.indexOf(String(code || '').slice(0, 3)) >= 0; }
  function money(v) { return v == null ? '—' : '¥' + Number(v).toLocaleString('zh-CN'); }

  // 买入幅度（用户 2026-11-26 口径）：做不到 9:24 挂单/9:25 撮合，最快 9:30 开盘后成交，
  // 且实际成交可能比开盘价略高一点（下单滑点）。所以买点区间做成非对称：
  //   下限 -0.5%（回落是好买点）、上限 +1%（容忍"比开盘价稍高一点点"的滑点，仍算合理买点）。
  // 买入价基准 = 9:30 开盘价（= 9:25 竞价撮合价，数值相同）；选股仍用 9:25 竞价数据，只改成交口径与话术。
  var ORDER_RULE = {
    normal: { lo: -0.005, hi: 0.01, label: '主板首板高分票：开盘价 -0.5%~+1% 买入（容忍小幅滑点）' },
    oneWord: { lo: 0, hi: 0, label: '一字板：买不到，放弃排单' }
  };

  // 可执行口径（用户 2026-11-26 两次明确）：
  //   主路径 = 主板 + 首板 + 高分 + 高开 4%~7%（A 级）
  //   优先路径 = 主板 + S 级连板强中强（≥2 板）+ 非一字开盘 + 高开 4%~7%（庄主《短线市场三大定律》
  //              「强者恒强」——昨日 2 板说明资金连续两日认可，T+1 回测 S 级是唯一稳定正期望档位）
  var CRITERIA = {
    minScore: 82, gapLow: 3, gapHigh: 5,
    text: '主板 + 高开 3%~5%：只做昨日有板、今日竞价非一字、9:30 开盘买、博 10:30 前涨停的票。超过 5% 不接（容易冲高回落），低于 3% 不接（资金不认可）。'
  };

  /**
   * 判断一只票今天该不该在竞价挂单，以及挂什么价。
   * p 字段：code,name,grade,buyable,label,gap,buy(竞价价),lu,stop,preClose,
   *          ystatus(limit_up/broken/...), amRatio, amountYi, lbc
   */
  function judge(p, ctx) {
    ctx = ctx || {};
    var reasons = [];
    var drop = function (why, tag) {
      return { code: p.code, name: p.name, grade: p.grade, score: p.score, act: 'drop',
        why: why, reasons: [tag] };
    };

    // 1) 板别：账户只能买主板
    if (!isMain(p.code)) return drop('非主板（创业板/科创板/北交所），账户不能买', '板块限制');

    // 2) 一字板 / 秒板：封死买不进，竞价一笔不参与
    if (p.label === '一字板' || p.buyable === false && (p.gap || 0) >= 9.5) {
      return drop('一字/秒板封死，竞价买不进，放弃（不排队等开板）', '买不到');
    }

    // 3) 首板 or S 级连板强中强：两条可买路径。
    //    a. 首板 A 级：昨日首板涨停（lbc=1）——原口径。
    //    b. S 级连板强中强：lbc≥2 且非一字开盘（能竞价买进的连板，庄主《短线市场三大定律》
    //       「强者恒强」，回测唯一稳定正期望档位，优先级高于 A 级）。
    //    其余（炸板、非涨停）不做。
    var lbc = num(p.lbc, null);
    var isFirstBoard = lbc === 1 && p.ystatus === 'limit_up';
    var isSStrong = p.grade === 'S' && lbc >= 2;
    if (!isFirstBoard && !isSStrong) {
      return drop('只做两类：①首板 A 级（昨日首板涨停）②S 级连板强中强（≥2 板、非一字）。炸板/非涨停不做', '不符合口径');
    }

    // 4) 高分：≥82 分；评级 S（连板）或 A（首板）
    var score = num(p.score, null);
    if (score == null || score < CRITERIA.minScore || (p.grade !== 'A' && p.grade !== 'S')) {
      return drop('评分 ' + (score == null ? '缺失' : score) + '，要 ≥' +
        CRITERIA.minScore + ' 分（A/S 级）', '评分不足');
    }

    // 5) 高开甜点区 4%~7%，含端点；弱转强的低开/小高开不在此列
    var gap = num(p.gap, null);
    if (gap == null) return drop('没有高开幅度，无法判定 4%~7%', '无高开数据');
    if (gap > CRITERIA.gapHigh) {
      return drop('高开 ' + gap.toFixed(1) + '% 超过 5%，空间不够、容易冲高回落，不接（参考 603687 大胜达：高开 6.1% 后回落亏损）', '高开过高');
    }
    if (gap < CRITERIA.gapLow) {
      return drop('高开 ' + gap.toFixed(1) + '% 不足 3%，资金认可度不够，不接', '高开不足');
    }

    // 6) 可成交：竞价额/成交额/封板状态不满足就不给买点
    if (p.buyable === false) {
      return drop('竞价量能或成交额不满足可成交条件，放弃', '不可成交');
    }

    var px = num(p.buy, null);
    if (px == null) px = num(p.aucPrice, null);   // 兜底：页面竞价结果用的是 aucPrice 字段
    if (px == null) px = num(p.open, null);       // 再兜底：开盘价字段
    if (px == null) return drop('没有开盘价（竞价价），无法算买点，放弃', '无报价');

    // px 即 9:25 竞价形成的开盘价，也是用户 9:30 成交的基准价
    var rule = ORDER_RULE.normal;
    var lo = round(px * (1 + rule.lo), 2);
    var hi = round(px * (1 + rule.hi), 2);
    var mid = round((lo + hi) / 2, 2);   // 预计买入中值（容忍滑点后的实际成交估计）

    // 止损：预计买入价 -3.5%（次日开盘执行线，不是当日盘中）。
    // 用户可能买得比开盘价稍高，故按买入中值算；但仍不低于数据给的 stop（保持纪律不放松）。
    var stop = round(mid * 0.965, 2);
    if (p.stop != null) stop = Math.max(stop, round(num(p.stop, stop), 2));

    if (isSStrong) {
      reasons.push('S 级连板强中强：昨日 ' + lbc + ' 板（非一字开盘，能竞价买进）');
      reasons.push('高分 ' + score + ' 分，庄主《短线市场三大定律》「强者恒强」');
      reasons.push('T+1 回测 S 级 +1.19%/胜率 60.9%，样本外仍 +1.71%——唯一稳定正期望档位');
      reasons.push('竞价高开 ' + gap.toFixed(1) + '%，落在 3%~5% 区间（庄主《集合竞价》：弱转强买单往上 1%~3%，3%~5% 留有冲涨停空间）');
    } else {
      reasons.push('主板首板：昨日首板涨停（lbc=1）');
      reasons.push('高分 ' + score + ' 分（A 级门槛 ≥' + CRITERIA.minScore + '）');
      reasons.push('竞价高开 ' + gap.toFixed(1) + '%，落在 3%~5% 区间（有冲涨停空间，又不至于高开太多）');
      reasons.push('竞价额占比 ' + (num(p.amRatio, 0)).toFixed(1) + '%（教材 ≥4% 有资金抢筹）');
    }

    return {
      code: p.code, name: p.name, grade: p.grade, score: score, act: 'order',
      gap: gap, aucPrice: px, lu: num(p.lu, 0),
      orderLow: lo, orderHigh: hi,
      orderPrice: lo === hi ? lo : lo + '~' + hi,
      buyMid: mid,               // 预计买入价（开盘价 -0.5%~+1% 中值，含滑点）
      stop: stop,
      why: isSStrong
        ? 'S 级连板强中强：9:30 按开盘价买入，目标是 10:30 前涨停。庄主《短线市场三大定律》「强者恒强」——昨日 ' + lbc + ' 板说明资金连续认可，今日竞价非一字且有承接，开盘直接买。'
        : 'A 级首板：9:30 按开盘价买入，目标是 10:30 前涨停。昨日首板涨停，今日竞价高开 3%~5% 说明有接力资金，开盘直接买。',
      reasons: reasons
    };
  }

  /**
   * 主入口：把当日竞价结论变成"竞价挂单一笔"执行方案。
   * result: signals.jsonl 的一条（含 picks）；capital: 本金；maxOrders: 最多买几只
   */
  function build(result, ctx) {
    ctx = ctx || {};
    var picks = (result && result.picks) || [];
    var cap = num(ctx.capital, 100000);
    var maxOrders = num(ctx.maxOrders, 2);   // 竞价一笔，最多 2 只，默认 1~2
    var now = ctx.now || new Date();

    var judged = picks.map(function (p) { return judge(p, ctx); });
    var orders = judged.filter(function (x) { return x.act === 'order'; });
    var drops = judged.filter(function (x) { return x.act === 'drop'; });

    // 排序：S 级连板强中强优先（正期望最高），其次 A 级首板；同级别按分数。
    var GRADE_RANK = { S: 0, A: 1 };
    orders.sort(function (a, b) {
      var d = (GRADE_RANK[a.grade] == null ? 9 : GRADE_RANK[a.grade]) -
              (GRADE_RANK[b.grade] == null ? 9 : GRADE_RANK[b.grade]);
      return d !== 0 ? d : num(b.score, 0) - num(a.score, 0);
    });
    var chosen = orders.slice(0, maxOrders);
    var standby = orders.slice(maxOrders);

    // 每只的股数：S 级 20%、A 级 10%，按挂单中值取整到 100 股。
    // 备选（standby）也要算，10 点前补充推荐直接复用，不能出现空股数。
    orders.forEach(function (o) {
      var pct = o.grade === 'S' ? 0.20 : 0.10;
      var mid = (num(o.orderLow, 0) + num(o.orderHigh, 0)) / 2;
      var shares = mid > 0 ? Math.floor(cap * pct / mid / 100) * 100 : 0;
      o.positionPct = o.grade === 'S' ? '20%' : '10%';
      o.shares = shares;
      o.amount = shares * mid;
    });

    return {
      kind: '开盘买入一笔（博 10:30 前涨停）',
      criteria: CRITERIA,
      strict: true,
      orderWindow: '9:30 开盘瞬间',
      dealTime: '9:30 开盘后按开盘价买入（或挂略高于开盘价的限价单）；只做开盘一笔，不低吸、不追高、不排单。',
      canBuy: chosen.length,
      chosen: chosen,
      standby: standby,
      drops: drops,
      capital: cap,
      now: now,
      boundary: [
        '优先买 S 级连板强中强（≥2 板、非一字开盘能买进）——庄主《短线市场三大定律》「强者恒强」，T+1 回测唯一稳定正期望档位（+1.19%/60.9%）；其次才是 A 级首板高分票。',
        '口径：主板 + 昨日有板 + 今日竞价非一字 + 高开 3%~5% + 9:30 开盘买。只做博 10:30 前涨停的票，没有涨停预期的直接放弃。',
        '一字板/秒板封死买不到，放弃排单；昨日炸板、非涨停不做；高开超过 5% 不接（容易冲高回落，参考 603687 大胜达）。',
        '9:30 开盘后按开盘价买入（或挂略高于开盘价的限价单）；开盘价在 9:25 竞价就已确定。只做开盘一笔，不低吸、不追高。',
        '10:30 前不涨停 = 弱，次日开盘直接走（不管盈亏）；涨停封住则次日开盘视情况处理。',
        'T+1：今天买入当天不能卖；止损 ' + (chosen[0] ? chosen[0].stop + ' 元' : '（买入后算）') + ' 是次日开盘执行线，不是当日盘中卖出。',
        '每只推荐票都有完整的买入/卖出逻辑：为什么选、什么价格买、什么条件不能买、什么时候卖。没有逻辑的票不推荐。'
      ],
      disclaimer: '规则化推演，不构成投资建议、不承诺收益。买点按 9:30 开盘价推算（含小幅滑点容忍），实际成交价以行情软件为准；下单前复核。'
    };
  }

  return {
    build: build,
    judge: judge,
    isMain: isMain,
    CRITERIA: CRITERIA,
    ORDER_RULE: ORDER_RULE
  };
});
