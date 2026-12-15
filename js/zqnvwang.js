/**
 * zqnvwang.js —— 周期女王战法单模块（UMD：浏览器 / Node 共用）
 *
 * 教材源：
 *   周期女王_周期体系 / 确认攻击的识别与把握 / 余温与孕化阶段的识别与应对 / 自然之力仓随势动
 *
 * 口径（教材原话锚点）：
 *   · 退潮期「任何模式都失效，最好的方式是空仓」；余温「整个阶段全部舍弃，一股都不碰」
 *   · 切割期「等不到真风雨不出手」；冰点期「不动手，只记笔记」
 *   · 运化攻击 3 成试错；确认攻击 5–7 成
 *   · 只打领涨：一个不死不找下一个；昨日领涨＝今日领涨
 *   · 九死处理比一生更重要——示弱就走
 *
 * 与融合版的区别：这里不看竞价高开、不看成交额带，只看「周期在哪一段 + 谁是领涨」。
 * 成交额带等底座否决仍生效（账户级安全），但周期阶段是本模块的第一道闸。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./strategybase.js'));
  else root.ZQNVWANG = factory(root.SB);
})(typeof self !== 'undefined' ? self : this, function (SB) {
  'use strict';

  var MODULE = 'zqnvwang';
  var TITLE = '周期女王战法';

  var QUOTES = {
    retreat: { quote: '退潮初期不能参与，任何模式都失效；退潮期最好的方式是空仓。', src: '周期女王《周期体系》' },
    yuwin: { quote: '整个余温阶段全部舍弃，一股都不碰；余温补跌最昂贵。', src: '周期女王《余温与孕化阶段的识别与应对》' },
    ice: { quote: '冰点期不动手，只记笔记，等否极泰来的第一根阳线。', src: '周期女王《周期体系》' },
    pos: { quote: '弱势取势止于三分，强势取势止于七分；试错 3 成，确认攻击 5–7 成。', src: '周期女王《自然之力仓随势动》' },
    leader: { quote: '盯着一个领涨打持续，上一个领涨彻底示弱了，再去找下一个领涨。', src: '周期女王《用状态交易》' },
    nine: { quote: '九死处理比一生更重要——不持续、不包容、不强硬的票，手起刀落。', src: '周期女王《确认攻击的识别与把握》' }
  };

  var OK = {
    yunhua: { pct: 30, text: '运化攻击（孕育期）：教材 3 成试错，一只一只试' },
    confirm: { pct: 70, text: '确认攻击（主升期）：教材 5–7 成，容错度最高' }
  };
  var NO = {
    retreat: { text: '退潮期：教材「任何模式都失效，最好的方式是空仓」', src: 'retreat' },
    yuwin: { text: '余温期：教材「整个余温阶段全部舍弃，一股都不碰」', src: 'yuwin' },
    cut: { text: '切割期：旧周期正在终结，「等不到真风雨不出手」', src: 'retreat' },
    ice: { text: '冰点期：「不动手，只记笔记」，等第一根阳线', src: 'ice' },
    unknown: { text: '阶段不明：退潮/余温/切割/运化/确认信号都未明确命中，按教材从严防守不出手', src: 'unknown' }
  };

  function phaseOf(ctx) {
    var c = ctx && ctx.cycle;
    return c && c.phase ? String(c.phase) : null;
  }

  function plan(p, ctx) {
    var ph = phaseOf(ctx);
    var pos = OK[ph] ? OK[ph].pct : 0;
    return {
      buy: SB.buyRange(p) || { from: null, to: null, basis: '9:30 后按开盘价买领涨，不追高' },
      stop: '领涨示弱即处理：收盘不再新高或破前一日最低 → 次日开盘走（九死处理）',
      positionPct: pos,
      sell: 'T+1，次日（D2）收盘卖；先示弱就先走，不等收盘',
      sellDay: 'D2',
      note: OK[ph] ? OK[ph].text : null
    };
  }

  function evaluate(p, ctx) {
    ctx = ctx || {};
    // 周期女王本人只看「周期阶段 + 领涨」，不套账户安全线（成交额/梯队/换手/市值）
    var all = SB.vetoes(p, Object.assign({}, ctx, { looseSafety: true }));
    var ph = phaseOf(ctx);
    if (!ph) {
      all.push({ id: 'phase', name: '周期阶段', reason: '周期数据未加载，无法确认非退潮/余温——按教材从严，不推' });
    } else if (NO[ph]) {
      all.push({ id: 'phase', name: '周期阶段', reason: NO[ph].text });
    }

    var lbc = SB.num(p.lbc);
    var top = SB.num(ctx.maxBoards);
    // 教材「昨日领涨＝今日领涨」：领涨本人延续即认可；当日最高板是空间板代理。
    var lead = ctx.leader && ctx.leader.ok ? ctx.leader : null;
    var isLeader = !!lead && String(lead.code) === String(p.code);
    if (top === null && !isLeader) {
      all.push({ id: 'leader', name: '领涨身份', reason: '缺当日最高板与前交易日领涨数据，无法确认是不是领涨' });
    } else if (!isLeader && (top === null || lbc === null || lbc < top)) {
      all.push({ id: 'leader', name: '非领涨', reason: '连板 ' + (lbc === null ? '缺' : lbc) + ' 板 < 当日最高 ' + top + ' 板，且不是前交易日领涨；教材只打领涨，跟风不做' });
    }

    var bonus = SB.bonus(p, ctx);
    return {
      code: String(p.code || ''),
      name: p.name || '',
      module: MODULE,
      title: TITLE,
      pass: all.length === 0,
      vetoes: all,
      bonus: bonus,
      score: bonus.reduce(function (a, x) { return a + x.w; }, 0),
      plan: plan(p, ctx),
      manual: [{ id: 'hardness', text: '强硬度（炸板率）与领涨交权需要盘面确认；领涨身份＝前交易日领涨本人（十日榜前10内首封最早）或当日最高板，家数/梯队仍为代理' }],
      quotes: Object.keys(QUOTES)
    };
  }

  /** 只出 1 只：领涨唯一化 */
  function pick(picks, ctx) {
    var list = (picks || []).map(function (p) { return evaluate(p, ctx); });
    var sum = SB.summarize(list, TITLE);
    sum.module = MODULE;
    sum.quotes = QUOTES;
    var ph = phaseOf(ctx);
    sum.phase = ph;
    var dayw = (ctx && ctx.dayWord) || '今天';
    if (sum.empty) {
      sum.conclusion = {
        text: ph && NO[ph] ? dayw + '周期不让你出手' : dayw + '没有符合条件的领涨票',
        reason: (ph && NO[ph]) ? NO[ph].text : ((sum.rejected[0] && sum.rejected[0].vetoes[0] && sum.rejected[0].vetoes[0].reason) || '全部未过门槛')
      };
    } else {
      sum.conclusion = {
        text: '周期＝' + ((ctx.cycle && ctx.cycle.name) || ph) + '，' + dayw + '打领涨 ' + (sum.main.name || sum.main.code),
        reason: (OK[ph] && OK[ph].text) || '教材阶段允许出手'
      };
    }
    return sum;
  }

  return { MODULE: MODULE, TITLE: TITLE, QUOTES: QUOTES, OK: OK, NO: NO, evaluate: evaluate, pick: pick, plan: plan };
});
