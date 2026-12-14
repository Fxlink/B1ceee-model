/**
 * 买点口径说明（v2.3.26 起为前后端同一份真源）
 * ------------------------------------------------------------
 * 用户要的不是「买了」，而是「为什么买、为什么敢追板」。
 * 浏览器直接引用（挂到 window.BUY_WHY），服务端 require 同一份，避免两边文案走偏。
 * 依据：文档/教学知识库_跨师总表.md、龙行刺体系学习总纲（4.1 三类埋点 / 4.4 弱转强四条件）、
 * 庄主战法提炼汇总（超预期·弱转强）、周期女王战法提炼汇总（回踩洗礼），
 * 以及已锁定的成交口径（9:30 开盘价、一字买不进、10:30 后不开新仓）。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.BUY_WHY = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const STRAT_LABEL = {
    xiaobing: '小冰同学', zhuangzhu: '庄主', zqnvwang: '周期女王', lxs: '龙行刺'
  };

  // 为什么追板（只有打板流派有意义；另外两家要说清"为什么不用追"）
  const WHY_BOARD = {
    lxs: '打板买的不是价格，是「板位确认」：封住涨停＝资金用真金白银投票确认了这个身位。' +
         '2 进 3 是兵家必争——前排一断板，2 进 3 一卡位就直接成为市场最高板。',
    zhuangzhu: '庄主追的不是高度，是「超预期」：昨天的烂板/尾盘板＝弱，今天直接快速封板＝资金抢筹，' +
               '这是最确定的预期差，追的是这个差，不是板数。',
    zqnvwang: '周期女王不追板：她要的是核心龙头被风雨洗礼后的回踩低吸，封板追高不符合她的口径。',
    xiaobing: '小冰同学不追板：买的是昨日强势票在开盘价那一段的溢价延续，追高就脱离了它的样本。'
  };

  function pick(strategy, openBreak, mode) {
    if (strategy === 'xiaobing') {
      return {
        why: '竞价量价确认过（高开落在 3%~5% 区间、涨停池身位够、风格闸门放行）才买；' +
             '买的是「昨日强势 → 今日开盘溢价延续」这一段，赚的是首日情绪溢价，不赌连续板。',
        whyEntry: '9:30 开盘后按开盘价买（≈9:25 竞价价），超过开盘价 +1% 算滑点放弃，10:30 后不开新仓。',
        whyNot: '一字/开盘即封＝筹码被别人锁死，排单只是给封单抬轿子，所以不买。'
      };
    }
    if (strategy === 'zhuangzhu') {
      if (openBreak) {
        return {
          why: '开板后重新封回＝承接住抛压的第二次确认：昨天的弱已经被今天的资金彻底扭转，' +
               '属于「弱转强」在盘中的再验证，所以敢在涨停价成交。',
          whyEntry: '以涨停价成交（回封价），不做半路；封不回去就不买。',
          whyNot: '打开后封不回去＝抛压没被消化、分歧没转一致，弱转强不成立，不买。'
        };
      }
      return {
        why: '弱转强：昨日烂板/尾盘板/炸板＝弱，今日竞价爆量高开＝预期被扭转，' +
             '买的是「预期差」出现的那一瞬间；烂板次日快速封板是最典型的超预期形态。',
        whyEntry: '按竞价超预期价买入，盘中允许回踩到买点区间；不及预期及时下车。',
        whyNot: '高开后一路走弱＝预期差消失，不买。'
      };
    }
    if (strategy === 'zqnvwang') {
      return {
        why: '只买核心龙头被风雨杀下来、退潮洗礼之后的低吸：大浪淘沙，胜者为金。' +
             '她要的是「谁能扛住洗礼」，不是谁今天封得最快。',
        whyEntry: '等回踩到买点区间再买，回踩没到位就不动手。',
        whyNot: '封板票没有回踩过程，开板也是打开不是回踩，所以不追。'
      };
    }
    if (openBreak || mode === 'refill') {
      return {
        why: '买三·回封：竞价封死根本买不到；盘中开板再重新封回＝分歧转一致，' +
             '是教材里唯一承认的「开板可买」——资金二次确认了这个板位，才以涨停价成交。',
        whyEntry: '以回封价（涨停价）成交，固定 4% 止损，次日开盘走。',
        whyNot: '开了不回封＝分歧没有转一致，不追。'
      };
    }
    return {
      why: '板位埋点：一进二（高低切换，资金避险）、二进三（反推，小弟走强反向确认中位）、' +
           '三进四（卡位，用更强走势把前序卡掉）。上板即确认，没上板就不算。',
      whyEntry: '9:30 后打板成交，10:30 后不开新仓，固定 4% 止损。',
      whyNot: '一字/秒板买不进；加速再加速＝无埋点（连两板且第二板加速），不再给买点。'
    };
  }

  /**
   * @param {object} r 记录/候选：{strategy, openBreak, buyMode, mode}
   * @returns {{label, why, whyEntry, whyNot, whyBoard}}
   */
  function whyFor(r) {
    const strategy = (r && r.strategy) || '';
    const openBreak = !!(r && r.openBreak);
    const mode = (r && (r.buyMode || r.mode)) || '';
    const p = pick(strategy, openBreak, mode);
    return {
      label: STRAT_LABEL[strategy] || strategy,
      why: p.why, whyEntry: p.whyEntry, whyNot: p.whyNot,
      whyBoard: WHY_BOARD[strategy] || ''
    };
  }

  return { whyFor, WHY_BOARD, STRAT_LABEL };
});
