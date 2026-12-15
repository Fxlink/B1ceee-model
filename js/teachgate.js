/**
 * teachgate.js —— 教材门槛（teach gate）：推荐票准入判定 + 「为什么可以买」教材解释
 * （UMD，浏览器 / Node 共用）
 *
 * v1.14.23 用户定稿：早盘追龙「推荐区」只出教材三系硬门槛全过的票；
 * 每条推荐必须挂教材解释（出处原文 + 逐条为什么能买），挂不上的进「仅观察」区。
 *
 * 三条教材主线（与项目交接文档口径一致）：
 *   ① 庄主《集合竞价》/《短线市场三大定律》——竞价量价与板阶：
 *      9:20-9:25 不可撤单量价才真实；弱转强买单往上 1%~3%；一字硬板买不到；
 *      「强者恒强」——昨日 2 板说明资金连续两日认可。
 *   ② 周期女王《周期体系》——先判周期状态再出手：
 *      退潮期空仓（任何模式都失效）；余温补跌最昂贵、整个余温阶段全部舍弃；
 *      切割期等真风雨；冰点期只记笔记；运化攻击 3 成试错、确认攻击 5-7 成。
 *   ③ 龙行刺体系（R 规则登记表）——成交额 5-20 亿为唯一回测确认硬门槛（R37/v1.14.17），
 *      R18 板阶只做首板 / 连板强中强；R34 审美三滤数据项不足，仅提示不卡门槛。
 *
 * 数据纪律（沿用 plainPrereq 口径）：unknown 绝不冒充 ok。
 *   缺关键数据（成交额缺失、周期未加载）→ 该门槛判不过并写明原因，票进「仅观察」。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TG = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function num(v, fb) { return (v == null || v === '' || isNaN(v) || !isFinite(v)) ? fb : Number(v); }

  /** 教材原文（出处 + 文件，供「教材解释」块引用，口径同 js/plain.js TEACH） */
  var QUOTES = {
    cycle: {
      quote: '退潮初期不能参与（任何模式都失效），退潮期最好的方式是空仓。整个余温阶段全部舍弃，一股都不碰。',
      source: '庄主《龙头低吸战法》 + 周期女王《周期体系》',
      file: 'data/教材提取/视频转写/庄主_龙头低吸战法.md'
    },
    attack: {
      quote: '确认攻击 = 容错度，春耕夏长阶段撒网打鱼不会太差；试错3成，单只个股7成是极限，弱势取势止于三分、强势取势止于七分。',
      source: '周期女王《确认攻击的识别与把握》',
      file: 'data/教材提取/视频转写/周期女王_确认攻击的识别与把握.md'
    },
    auction: {
      quote: '9:20-9:25 不可撤单，量价才真实；弱转强买单往上 1%-3%；一字硬板买不到。超过 5% 不接（容易冲高回落），低于 3% 不接（资金不认可）。',
      source: '庄主《集合竞价》',
      file: 'data/教材提取/视频转写/庄主_集合竞价.md'
    },
    strong: {
      quote: '强者恒强——昨日身份决定今日溢价，2 板说明资金连续两日认可。',
      source: '庄主《短线市场三大定律》',
      file: 'data/教材提取/视频转写/庄主_短线市场三大定律.md'
    },
    amount: {
      quote: '成交额 5–20 亿：全池回测 <5 亿 -1.373%（t=-3.14）、>20 亿 -1.2%，两头显著差；5–20 亿为唯一回测确认的硬门槛。',
      source: '龙行刺 R37 项目回测（v1.14.17，非教材原文，属教材+实盘训练口径）',
      file: '文档/龙行刺体系学习总纲.md'
    }
  };

  /** 周期女王：哪些周期允许出手（其余一律空仓/观望，做硬门槛拦截） */
  var CYCLE_OK = {
    yunhua: '运化攻击（孕育期）：教材 3 成试错仓，可撒网',
    confirm: '确认攻击（主升期）：教材 5–7 成仓，容错度最高'
  };
  var CYCLE_NO = {
    retreat: '退潮期：教材「退潮期最好的方式是空仓」——任何模式都失效，不做',
    yuwin: '余温期：「余温补跌最昂贵」「整个余温阶段全部舍弃，一股都不碰」',
    cut: '切割期：旧周期正在终结，「等不到真风雨不出手」，看着不下单',
    ice: '冰点期：「不动手，只记笔记」，等否极泰来的第一根阳线',
    unknown: '阶段不明：退潮/余温/切割/运化/确认信号都未明确命中，按教材从严防守不出手'
  };

  /** 门槛元数据与判定。check(p, ctx) → {pass, reason?, text?}（pass 时 text 为「为什么可以买」的一句话） */
  var GATES = [
    {
      id: 'cycle', sys: '周期女王', name: '周期环境', hard: true, quote: 'attack',
      check: function (p, ctx) {
        var c = ctx && ctx.cycle;
        var phase = c && c.phase ? String(c.phase) : null;
        if (!phase) return { pass: false, reason: '周期数据未加载，无法确认非退潮/余温——按教材从严，不推' };
        if (CYCLE_OK[phase]) return { pass: true, text: '周期=' + (c.name || phase) + '：' + CYCLE_OK[phase] };
        var r = CYCLE_NO[phase];
        return { pass: false, reason: r || ('周期=' + phase + '，不在教材可出手阶段') };
      }
    },
    {
      id: 'auction', sys: '庄主·集合竞价', name: '竞价量价', hard: true, quote: 'auction',
      check: function (p, ctx) {
        var label = p.label || '';
        var gap = num(p.gap, null);
        var buyable = p.buyable;
        // 庄主两个买点的高开上限不同（v2.3.41）：
        //   首板 1进2《1 进 2》3–7%；连板弱转强《集合竞价》3–5%
        var lbc = num(p.lbc, 0);
        var first = lbc === 1;
        var hi = first ? 7 : 5;
        if (label === '一字板' || (buyable === false && gap != null && gap >= 9.5)) {
          return { pass: false, reason: '一字/秒板封死，竞价买不进（教材：一字硬板买不到，放弃排单）' };
        }
        if (gap == null) return { pass: false, reason: '缺竞价高开幅度，无法判量价（9:20 后量价才真实）' };
        if (gap > hi) {
          return {
            pass: false,
            reason: '高开 ' + gap.toFixed(1) + '% 超过 ' + hi + '%（' + (first ? '首板 1进2 上限 7%' : '连板弱转强上限 5%')
              + '）：空间不够、容易冲高回落，教材不接'
          };
        }
        if (gap < 3) return { pass: false, reason: '高开 ' + gap.toFixed(1) + '% 不足 3%：资金认可度不够，教材不接' };
        var score = num(p.score, null);
        if (score == null || score < 82) return { pass: false, reason: '评分 ' + (score == null ? '缺失' : score) + ' 不足 82：竞价选票质量不够硬' };
        var g = String(p.grade || '').toUpperCase();
        if (g !== 'A' && g !== 'S') return { pass: false, reason: '评级 ' + (p.grade || '—') + ' 非 A/S：不在可买档' };
        return {
          pass: true,
          text: '竞价高开 ' + gap.toFixed(1) + '% 落在 3%~' + hi + '%（' + (first ? '首板 1进2 教材 3–7%' : '连板弱转强教材 3–5%')
            + '），9:20 后量价真实、非一字可成交；评分 ' + score + '（' + g + ' 级）'
        };
      }
    },
    {
      id: 'board', sys: '龙行刺 R18 + 庄主三大定律', name: '板阶', hard: true, quote: 'strong',
      check: function (p, ctx) {
        var lbc = num(p.lbc, null);
        var ystatus = p.ystatus;
        var g = String(p.grade || '').toUpperCase();
        if (lbc === 1 && ystatus === 'limit_up') {
          return { pass: true, text: '昨日首板涨停（1 板）：低位启动，符合板阶口径' };
        }
        if (g === 'S' && lbc != null && lbc >= 2) {
          return { pass: true, text: 'S 级连板强中强（' + lbc + ' 板、非一字开盘）：庄主「强者恒强」，资金连续认可' };
        }
        if (ystatus === 'broken') return { pass: false, reason: '昨日炸板：弱转强不属于板阶口径，不做' };
        return { pass: false, reason: '板阶不符（lbc=' + (lbc == null ? '缺' : lbc) + '、昨状态 ' + (ystatus || '缺') + '）：只做首板或 S 级连板强中强' };
      }
    },
    {
      id: 'amount', sys: '龙行刺 R37（回测硬门槛）', name: '成交额 5–20 亿', hard: true, quote: 'amount',
      check: function (p, ctx) {
        var yi = num(p.amountYi, null);
        if (yi == null) return { pass: false, reason: '缺昨日成交额数据：硬门槛无法确认，按从严不推' };
        if (yi < 5) return { pass: false, reason: '成交额 ' + yi.toFixed(1) + ' 亿 < 5 亿：全池回测 -1.373%（t=-3.14），流动性不足不接' };
        if (yi > 20) return { pass: false, reason: '成交额 ' + yi.toFixed(1) + ' 亿 > 20 亿：体量过大弹性不足，回测 -1.2%，不接' };
        return { pass: true, text: '成交额 ' + yi.toFixed(1) + ' 亿，落在 5–20 亿硬门槛内' };
      }
    }
  ];

  /** R34 审美三滤：数据项不足，只提示、不卡门槛（与 R42 加速一致处理） */
  var SOFT_NOTES = [
    {
      id: 'aesthetic', sys: '龙行刺 R34', name: '审美三滤',
      note: '辨识度 / 题材级别 / 形态美感暂无量化数据项，只提示不卡门槛——满足时加分，不满足不拦截'
    }
  ];

  /**
   * 判定一只票（竞价 pick 级字段）。
   * p: {code,name,grade,score,gap,label,buyable,amountYi,lbc,ystatus,...}
   * ctx: {cycle: cycleResult|null}
   * 返回 {pass, hard:[{id,sys,name,pass,reason?,text?}], soft:[...], failed:[reason...], explain:[{name,sys,text}], quotes:[QUOTES key...]}
   */
  function evaluate(p, ctx) {
    ctx = ctx || {};
    p = p || {};
    var hard = GATES.map(function (g) {
      var r = g.check(p, ctx);
      return { id: g.id, sys: g.sys, name: g.name, pass: !!r.pass, reason: r.reason || null, text: r.text || null, quote: g.quote };
    });
    var failed = hard.filter(function (g) { return !g.pass; }).map(function (g) { return g.name + '：' + g.reason; });
    var explain = hard.filter(function (g) { return g.pass; }).map(function (g) {
      return { id: g.id, name: g.name, sys: g.sys, text: g.text, quote: g.quote };
    });
    var quotes = [];
    explain.forEach(function (g) {
      if (g.quote && quotes.indexOf(g.quote) < 0) quotes.push(g.quote);
    });
    return { pass: failed.length === 0, hard: hard, soft: SOFT_NOTES.slice(), failed: failed, explain: explain, quotes: quotes };
  }

  /** 一行结论（列表徽章用） */
  function badge(g) {
    if (!g) return null;
    return g.pass
      ? { cls: 'tg-ok', text: '教材✓' + g.hard.filter(function (x) { return x.pass; }).length + '/' + g.hard.length }
      : { cls: 'tg-no', text: '未过教材门槛' };
  }

  return { GATES: GATES, SOFT_NOTES: SOFT_NOTES, QUOTES: QUOTES, CYCLE_OK: CYCLE_OK, CYCLE_NO: CYCLE_NO, evaluate: evaluate, badge: badge };
});
