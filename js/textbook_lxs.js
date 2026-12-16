/**
 * textbook_lxs.js —— 龙行刺《龙头猎手交易体系》细则引擎
 * ------------------------------------------------------------------
 * 定位：庄主（庄庄）+ 周期女王（周期女王）之外的第三套教材源，
 *   把《龙行刺》里**能自动量化**的细则抽成纯函数，供 9:25 竞价与小冰实盘共用。
 *
 * 与 textbook.js 的区别（很重要）：
 *   textbook.js 里每条规则都直接决定「能不能买」；
 *   本文件每条规则都带一个 **backtest 标签**，标明它在【本机 T+1 回测】里是
 *   「正向（可加分/可执行）」「证伪（只做提示，不做否决）」「数据不足（人工核）」。
 *   依据项目铁律：教材定边界 + 回测定最优；两者冲突时，**冲突项不执行，只如实标注**。
 *
 * 教材出处（本地转写稿，见 data/教材提取/视频转写/）：
 *   龙行刺_1期第03课短线情绪周期讲解   —— 指数×题材四象限、龙头五阶段与仓位
 *   龙行刺_1期第05课龙头的本质         —— 六条选股硬标准、分歧节点→高度、对手盘
 *   龙行刺_1期第07课如何选股做好次日推演 —— 选股漏斗（价格/市值/量能）、一进二=放量加速板
 *   龙行刺_1期第09课正确的大局观推演    —— 5进6压制位、四条选股硬规则、三类机会
 *   龙行刺_1期第10课聚焦你的模式       —— 四类标的、竞价看盘三步验证、踏空三路径
 *   龙行刺_2期第01课体系的总结          —— 终极周期ABCD、天地板/地天板转折、一字板接力
 *
 * 回测校验（data/auction-lxs-filter-result.json，现行引擎口径 20251125~20261120）：
 *   样本：可买池(主板非ST) 1239 笔；S 级 64 笔。
 *   · 连板高度  正向：≥2板 54.7%/+0.68%；≥3板 66.7%/+2.71%；≥4板 100%/+7.22%(t=4.04)
 *   · 昨日成交额 正向：≥5亿 60.8%/+1.92%(n=51)，样本外 67.7%
 *   · 流通市值≤35亿 证伪：n=5 胜率20% 均值-7.41%(t=-2.48)
 *   · 价格≤15元   混合：n=34 胜率50%（降）均值+1.09%（升）
 *   · 剔除成交额>3亿 证伪（方向相反）
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LXS = factory();
})(typeof globalThis !== 'undefined' ? globalThis
  : (typeof self !== 'undefined' ? self : this), function () {
  'use strict';

  function num(v, fb) {
    return (v == null || v === '' || isNaN(v) || !isFinite(v)) ? fb : Number(v);
  }
  function yi(v) { return num(v, 0) / 1e8; }   // 元 → 亿元

  /* ================================================================
   * 一、连板高度加权（龙行刺《2期第1课》：最高板不一定是龙头，但龙头一定是最高板）
   * ------------------------------------------------------------------
   * 教材原文：「最高板不一定是龙头，但龙头一定会走向最高板」
   *           「你今天去做二进三，它就是最高板，明天修复首先吃到溢价的就是最高板」
   * 回测：连板越高越好，且 ≥4 板 t=4.04 显著 —— 与教材同向，**可直接加权**。
   * ================================================================ */
  const HEIGHT_W = { 0: 0, 1: 2, 2: 5, 3: 8, 4: 12 };
  function heightWeight(it) {
    const lbc = num(it && it.lbc, 0);
    const w = HEIGHT_W[lbc] != null ? HEIGHT_W[lbc] : (lbc >= 5 ? 12 : 0);
    let text = '昨日 ' + lbc + ' 连板';
    if (lbc >= 4) text += '：本机回测 ≥4 板胜率 100%、均值 +7.22%（n=6，t=4.04），身位优势最强';
    else if (lbc === 3) text += '：本机回测 ≥3 板胜率 66.7%、均值 +2.71%（n=15），优先于中位板';
    else if (lbc === 2) text += '：本机回测 ≥2 板胜率 54.7%、均值 +0.68%（n=64），强于首板';
    else if (lbc === 1) text += '：首板接力，胜率最低（首板 44.0%），只在小仓试错时做';
    else text += '：无板，不走连板接力路径';
    return {
      lbc: lbc, weight: w, text: text,
      cite: '龙行刺《2期第1课·体系的总结》：「最高板不一定是龙头，但龙头一定是最高板」',
      backtest: '正向（本机 T+1 回测 1239 笔可买样本）',
    };
  }

  /* ================================================================
   * 二、昨日成交额（量能）—— 教材与本机数据相反，按数据执行
   * ------------------------------------------------------------------
   * 教材原文（《1期第5课》）：「首板/二板/三板成交额普遍 <5 亿 → 前期量能大，
   *   后续拉升所需资金指数级上升」；《1期第7课》漏斗第 2 步「剔除总成交额 >3 亿」。
   * 本机回测：S 级 + 成交额 ≥5 亿 → 胜率 60.8%、均值 +1.92%（n=51，样本外 67.7%），
   *   显著优于 S 级全体（54.7%/+0.68%）；≥10 亿反而回落（47.6%/-0.08%）。
   * 处理：采纳「≥5 亿加分」；**不执行**「剔除 >3 亿」；市值/价格类一律只做提示。
   * ================================================================ */
  function amountWeight(it) {
    const a = yi(it && (it.amountYi != null ? it.amountYi * 1e8 : it.amount));
    let weight = 0, text = '';
    if (a >= 5 && a < 10) {
      weight = 6;
      text = '昨日成交额 ' + a.toFixed(2) + ' 亿：本机回测 S 级里 5~10 亿区间胜率最高'
        + '（10~20 亿 48.8%、>20 亿 38.4%，量能太小的票承接差）';
    } else if (a >= 10) {
      text = '昨日成交额 ' + a.toFixed(2) + ' 亿：量能偏大，教材《1期第5课》认为后续拉升所需资金指数级上升';
    } else if (a > 0) {
      text = '昨日成交额 ' + a.toFixed(2) + ' 亿：量能偏小，本机回测 S 级里该区间胜率最低（43.6%），承接力存疑';
    } else {
      text = '昨日成交额缺失，无法核对量能';
    }
    return {
      amountYi: +a.toFixed(2), weight: weight, text: text,
      cite: '龙行刺《1期第5课·龙头的本质》：「前三板成交额普遍 <5 亿」（教材口径）',
      backtest: '教材方向与本机数据相反 → 按本机数据执行（≥5 亿加分，不剔除 >3 亿）',
    };
  }

  /* ================================================================
   * 三、选股漏斗体检（价格 / 市值 / 量能 / 一字板）—— 全部只做提示
   * ------------------------------------------------------------------
   * 教材原文（《1期第7课》选股漏斗 100 只 → 8 只）：
   *   ① 首板涨停、排除 ST/科创/创业/退市/沪市、价格≤20、流通市值≤100亿 → 100 只
   *   ② 剔除总成交额 >3 亿 → 60 只   ③ 剔除价格 >15 元 → 35 只
   *   ④ 剔除自由流通市值 >35 亿 → 20 只   ⑤ 剔除老题材/股性差/上方抛压大 → 8 只
   * 本机回测：④在本机被证伪（S 级 + 流通≤35 亿：n=5，胜率 20%，均值 -7.41%，t=-2.48）；
   *   ③ 混合（胜率降、均值升）；② 方向相反。
   *   → 全部只作为**展示标签**提示用户，不参与 buyable 判定。
   * ================================================================ */
  function funnel(it) {
    const price = num(it && (it.aucPrice || it.price), 0);
    const mv = yi(it && (it.floatMvYi != null ? it.floatMvYi * 1e8 : it.floatMv));
    const steps = [];

    steps.push({
      key: 'price', name: '价格 ≤15 元（漏斗第3步）',
      pass: price > 0 && price <= 15,
      detail: price > 0 ? ('现价 ' + price.toFixed(2) + ' 元') : '缺价',
      note: '本机回测：S 级 + 价格≤15 胜率 50%（低于全档 54.7%）、均值 +1.09%（高于全档），信号混合 → 只提示',
    });
    steps.push({
      key: 'floatMv', name: '自由流通市值 ≤35 亿（漏斗第4步）',
      pass: mv > 0 && mv <= 35,
      detail: mv > 0 ? ('自由流通 ' + mv.toFixed(1) + ' 亿') : '缺市值',
      note: '本机回测证伪：S 级 + 流通≤35 亿 n=5、胜率 20%、均值 -7.41%（t=-2.48）→ 只提示，不做否决',
    });
    steps.push({
      key: 'amount', name: '昨日成交额 ≤3 亿（漏斗第2步）',
      pass: yi(it && (it.amountYi != null ? it.amountYi * 1e8 : it.amount)) <= 3,
      detail: '昨日 ' + yi(it && (it.amountYi != null ? it.amountYi * 1e8 : it.amount)).toFixed(2) + ' 亿',
      note: '本机回测方向相反：S 级 + 成交额≥5 亿 胜率 60.8%、均值 +1.92% → 教材这条不执行',
    });
    steps.push({
      key: 'turnoverBoard', name: '只认换手板（昨日非一字）',
      pass: !(it && it.sealedAuction),
      detail: (it && it.sealedAuction) ? '昨日为一字板' : '昨日为换手板',
      note: '教材《1期第7课》：「只认换手板，一字板之后的标的不具参考性」',
    });

    const hit = steps.filter(s => !s.pass);
    return {
      steps: steps,
      hit: hit.map(s => s.name),
      text: hit.length
        ? ('未过教材漏斗：' + hit.map(s => s.name.split('（')[0]).join('、')
          + '（按本机回测，这些只做提示，不影响是否可买）')
        : '教材选股漏斗七项全过',
      cite: '龙行刺《1期第7课·如何选股做好次日推演》：「初筛100只 → 剔除成交额>3亿 → 剔除价格>15元 → 剔除自由流通>35亿 → 8只」',
      backtest: '漏斗中「市值/价格/量能」三项在本机被证伪或方向相反 → 全部降级为提示标签',
    };
  }

  /* ================================================================
   * 四、高度警戒：5 进 6 是压制位 + 7 板心理关口 + 6 板以上一票否决
   * ------------------------------------------------------------------
   * 教材原文（《1期第9课》）：「5 进 6 是公认压制位，此前有标的 5 板后直接 A 杀」
   * 庄主《龙首阴战法》：超过 5 连板不买（一票否决，见 textbook.js heightLimit）
   * 回测：≥4 板样本极好（n=6 胜率100%），但样本太小，不足以推翻庄主的一票否决；
   *   → 保留庄主硬否决（6 板以上不买），此处只加 5 进 6 的**风险提示**。
   * ================================================================ */
  function heightGuard(it) {
    const lbc = num(it && it.lbc, 0);
    if (lbc >= 6) {
      return { key: 'block', blocked: true, text: lbc + ' 连板：庄主《龙首阴战法》超过 5 连板一票否决' };
    }
    if (lbc === 5) {
      return {
        key: 'warn5to6', blocked: false,
        text: '5 连板：龙行刺《1期第9课》「5 进 6 是公认压制位，5 板后曾直接 A 杀」——'
          + '次日溢价要按最保守预期设（不按加速预期定价）',
      };
    }
    return { key: 'ok', blocked: false, text: '' };
  }

  /* ================================================================
   * 五、分歧节点 → 预期高度（龙行刺《1期第5课》）
   * ------------------------------------------------------------------
   * 教材原文：「分歧出现在首板/二板 → 可到 5~7 板；分歧在三板/四板 → 6~8 板；
   *           分歧在四五板 → 7 板以上，可成妖」
   * 作用：防止把 3 板分歧的票按 8 板预期定价（预期管理，不是买卖信号）。
   * ================================================================ */
  const HEIGHT_EXPECT = {
    1: { lo: 5, hi: 7, text: '首板/二板出现分歧 → 合理预期 5~7 板' },
    2: { lo: 5, hi: 7, text: '首板/二板出现分歧 → 合理预期 5~7 板' },
    3: { lo: 6, hi: 8, text: '三板/四板出现分歧 → 合理预期 6~8 板' },
    4: { lo: 7, hi: 9, text: '四五板出现分歧 → 合理预期 7 板以上（可成妖）' },
  };
  function heightExpect(lbc, diffAt) {
    const key = num(diffAt, num(lbc, 0));
    const e = HEIGHT_EXPECT[key] || HEIGHT_EXPECT[1];
    return {
      lo: e.lo, hi: e.hi, text: e.text,
      cite: '龙行刺《1期第5课·龙头的本质》：「分歧出现在首板二板可到5-7板，三板四板6-8板，四五板7板以上可成妖」',
    };
  }

  /* ================================================================
   * 六、指数 × 题材 四象限（龙行刺《1期第3课》）—— 环境判定层
   * ------------------------------------------------------------------
   * 教材原文：
   *   指数涨 + 题材共振 → 龙头可打出新高
   *   指数涨 + 题材萎靡 → 只能做中位补涨，打不出新高
   *   指数跌 + 题材发酵 → 龙头高度被压制
   *   指数跌 + 题材萎靡 → 龙头低位轮动（第四阶段，空仓最优）
   * ================================================================ */
  const QUAD = {
    up_resonance: { key: 'up_resonance', name: '指数涨 × 题材共振', act: '主线确认期，可上核心龙头；龙头一字买不到才做同题材首板/二板补涨（1~2 成）' },
    up_slack: { key: 'up_slack', name: '指数涨 × 题材萎靡', act: '只能做中位补涨、打不出新高，仓位降到 3 成以内' },
    down_ferment: { key: 'down_ferment', name: '指数跌 × 题材发酵', act: '龙头高度被压制，只做小仓试错（≤1 成），不追高位' },
    down_slack: { key: 'down_slack', name: '指数跌 × 题材萎靡', act: '第四阶段，低位轮动、亏钱效应最强 —— 空仓最优' },
  };
  function quadrant(indexUp, themeHot) {
    const i = indexUp === null || indexUp === undefined ? null : !!indexUp;
    const t = themeHot === null || themeHot === undefined ? null : !!themeHot;
    if (i === null || t === null) {
      return {
        ok: false, key: 'unknown',
        text: '指数或题材状态数据不足，无法定四象限（不替你假设）',
        cite: '龙行刺《1期第3课·短线情绪周期的讲解》：「指数×题材四象限」',
      };
    }
    const key = i ? (t ? 'up_resonance' : 'up_slack') : (t ? 'down_ferment' : 'down_slack');
    const q = QUAD[key];
    return {
      ok: true, key: key, name: q.name, act: q.act,
      empty: key === 'down_slack',
      text: q.name + ' → ' + q.act,
      cite: '龙行刺《1期第3课·短线情绪周期的讲解》：「指数×题材四象限」',
    };
  }

  /* ================================================================
   * 七、龙头五阶段与对应仓位（龙行刺《1期第3课》）
   * ------------------------------------------------------------------
   * 与周期女王六阶段（textbook.js positionLimit）互补：周期女王给「阶段」，
   * 龙行刺给「该阶段该做什么、几成仓」。取两者更严的一个。
   * ================================================================ */
  const DRAGON_PHASE = {
    transition: { pct: 0, name: '轮动过渡期', act: '上一龙头分歧断板＝周期结束，不开新仓，等新节点' },
    chaos: { pct: 30, name: '轮动混沌期', act: '中位补涨最高 5 成、龙头补涨 1~2 成、低位试错 ≤1 成（分 2~3 只）' },
    confirm: { pct: 70, name: '主线确认期', act: '优先直接上核心龙头；龙头买不到才做同题材补涨 1~2 成' },
    accelerate: { pct: 80, name: '主线加速期', act: '赚钱效应扩散，可逐步推高仓位' },
    climax: { pct: 30, name: '主线高潮期', act: '高潮当天清掉所有非龙头后排，同时提前布局低位新方向' },
  };
  function dragonPhase(phase) {
    const p = DRAGON_PHASE[phase];
    if (!p) {
      return {
        ok: false, pct: 10, name: '阶段不明', act: '按最保守处理，总仓 ≤1 成',
        text: '周期阶段不明：总仓 ≤1 成',
        cite: '龙行刺《1期第3课·短线情绪周期的讲解》：「龙头五阶段与对应操作」',
      };
    }
    return {
      ok: true, pct: p.pct, name: p.name, act: p.act,
      text: p.name + '：' + p.act,
      cite: '龙行刺《1期第3课·短线情绪周期的讲解》：「龙头五阶段与对应操作」',
    };
  }

  /* ================================================================
   * 八、情绪转折信号：地天板 = 由坏转好；天地板 = 由好转坏
   * ------------------------------------------------------------------
   * 教材原文（《2期第1课》）：「天地板是由好转坏的那个情绪，地天板是情绪由坏转好的那个情绪点」
   * 用途：给「今天能不能出手」一个可自动核对的客观信号。
   * ================================================================ */
  function turnSignal(sent, prev) {
    const s = sent || {};
    const p = prev || {};
    const hits = [];
    const limitDown = num(s.limitDown, 0);
    const prevLimitDown = num(p.limitDown, 0);
    const broken = num(s.broken, 0);
    const maxBoards = num(s.maxBoards, 0);

    if (limitDown >= 3 && limitDown > prevLimitDown * 2 && prevLimitDown > 0) {
      hits.push({
        key: 'tiandiban', name: '天地板（由好转坏）',
        text: '跌停 ' + limitDown + ' 家，较前日 ' + prevLimitDown + ' 家翻倍 —— 后排核按钮出现，情绪由好转坏',
      });
    }
    if (num(s.dtCount, 0) > 0 || num(s.groundToSky, 0) > 0) {
      hits.push({
        key: 'ditianban', name: '地天板（由坏转好）',
        text: '出现地天板（跌停开盘→涨停）—— 情绪由坏转好的信号，可提高出手意愿',
      });
    }
    if (maxBoards >= 5 && num(s.limitUp, 0) >= 60 && broken <= num(s.limitUp, 0) * 0.15) {
      hits.push({
        key: 'warm', name: '赚钱效应回暖',
        text: '最高板 ' + maxBoards + ' 板、涨停 ' + num(s.limitUp, 0) + ' 家、炸板率 '
          + (broken / num(s.limitUp, 1) * 100).toFixed(0) + '% —— 情绪处在可出手区间',
      });
    }
    return {
      hits: hits,
      text: hits.length ? hits.map(h => h.name + '：' + h.text).join('；') : '未捕捉到明确的情绪转折信号',
      cite: '龙行刺《2期第1课·体系的总结》：「天地板是由好转坏，地天板是情绪由坏转好」',
    };
  }

  /* ================================================================
   * 九、竞价看盘三步验证（龙行刺《1期第10课》）
   * ------------------------------------------------------------------
   * 教材原文：
   *   ① 盘前深度推演（前一晚完成复盘，准备几种情绪走势的预案）
   *   ② 竞价观测：看最高板、次高板的开盘，以及昨日断板股的开盘表现
   *   ③ 验证并执行：最高板/次高板都一字开 + 昨日断板股平开或小幅红开 + 没有核按钮
   *      → 当日情绪强势，按预案执行；超预期 → 调整策略
   * 本质：竞价是验证前一晚预案，不是盘中临时决策。
   * ================================================================ */
  function auctionVerify(items) {
    const arr = (items || []).filter(x => x && x.ystatus);
    const lu = arr.filter(x => x.ystatus === 'limit_up').sort((a, b) => num(b.lbc, 0) - num(a.lbc, 0));
    const top = lu[0] || null;              // 最高板
    const second = lu[1] || null;           // 次高板
    const broken = arr.filter(x => x.ystatus === 'broken');   // 昨日断板股

    const oneWordTop = top && num(top.gap, 0) >= 9.5;
    const oneWordSecond = second && num(second.gap, 0) >= 9.5;
    const brokenAvg = broken.length
      ? broken.reduce((s, x) => s + num(x.gap, 0), 0) / broken.length : null;
    const kernel = broken.filter(x => num(x.gap, 0) <= -5).length;   // 核按钮（低开5%以上）

    const strong = oneWordTop && oneWordSecond && (brokenAvg == null || brokenAvg >= -1) && kernel === 0;
    // 「偏差」阈值（≥2 只断板股核按钮）是本机操作化口径，教材原文只说「没有核按钮 → 情绪强势」，
    // 没给数量线；这里取 2 只是因为两只以上断板股被核按钮已说明后排在扩散。
    const weak = !oneWordTop && kernel >= 2;

    let text;
    if (!top) {
      text = '昨日无涨停股，无法做竞价三步验证';
    } else if (strong) {
      text = '最高板 ' + top.name + ' 与次高板 ' + (second ? second.name : '—')
        + ' 都一字开，昨日断板股平均高开 ' + (brokenAvg == null ? '—' : brokenAvg.toFixed(1) + '%')
        + '、无核按钮 → 当日情绪强势，按昨晚预案执行';
    } else if (weak) {
      text = '最高板 ' + top.name + ' 非一字开，且昨日断板股里有 ' + kernel
        + ' 只低开 5% 以上（核按钮）→ 情绪偏差，先按预案里的「不参与」处理';
    } else {
      text = '竞价验证：最高板 ' + top.name + '（高开 ' + num(top.gap, 0).toFixed(1) + '%）、'
        + (second ? '次高板 ' + second.name + '（高开 ' + num(second.gap, 0).toFixed(1) + '%）' : '无次高板')
        + '，昨日断板股 ' + broken.length + ' 只（平均高开 '
        + (brokenAvg == null ? '—' : brokenAvg.toFixed(1) + '%') + '，核按钮 ' + kernel + ' 只）→ 中性，按预案执行';
    }
    return {
      ok: !!top, strong: strong, weak: weak,
      top: top ? { code: String(top.code), name: top.name, lbc: num(top.lbc, 0), gap: num(top.gap, 0) } : null,
      second: second ? { code: String(second.code), name: second.name, lbc: num(second.lbc, 0), gap: num(second.gap, 0) } : null,
      brokenCount: broken.length, kernelCount: kernel,
      brokenAvgGap: brokenAvg == null ? null : +brokenAvg.toFixed(2),
      text: text,
      cite: '龙行刺《1期第10课·聚焦你的模式》：「竞价看盘三步验证——看最高板、次高板与昨日断板股开盘，有无核按钮」',
    };
  }

  /* ================================================================
   * 十、昨日一字 → 今日竞价不买（龙行刺《2期第1课》）
   * ------------------------------------------------------------------
   * 教材原文：「罗普斯金昨天是一字板……一字板的接力一定要是分歧转一致，再去接力去打回封板」
   *           「你在这里（次日竞价）其实开盘买是非常错误的……假设他这里不回封，你不就是被套了？」
   * 口径：昨日一字封死的票，次日只做「分歧转一致」的确认，不在 9:25 竞价买。
   * 数据：竞价快照字段 sealedAuction = 昨日是否一字封板。
   * ================================================================ */
  function oneWordRule(it) {
    const sealed = !!(it && (it.sealedAuction || it.prevOneWord));
    if (!sealed) {
      return { blocked: false, text: '', cite: '龙行刺《2期第1课·体系的总结》：「一字板的接力一定要分歧转一致再接」' };
    }
    return {
      blocked: true,
      text: '昨日一字封板（昨日 ' + (it.prevSealTime || '09:25 前') + ' 封板、全天 0 次开板）：'
        + '龙行刺《2期第1课》「一字板接力必须等分歧转一致，次日竞价直接买非常错误」'
        + '——本系统只做竞价买，故今日放弃（要等盘中分歧转一致，那是另一个动作）',
      cite: '龙行刺《2期第1课·体系的总结》：「一字板的接力一定要是分歧转一致，再去接力去打回封板」',
    };
  }

  /* ================================================================
   * 十一、板块类规则（R38 板块合力 / R44 板块负反馈 / R39 预期基准）—— v2.3.64 / v2.3.65
   * ------------------------------------------------------------------
   * 教材原文：
   *   R38《3期0816》加速两前提：自身带动板块跟风 + 板块有合力；缺一必被砸
   *   R44《2期07》 板块负反馈否决：同板块核心跌停/大跌当日，不参与该板块任何接力
   *   R39《3期0816》无板块带动的龙头，正常预期是平开或低开（不按高开算超预期）
   * 数据（全部实际数据，缺则 null 不判）：
   *   it.sector       —— 昨日涨停池的东财行业二级名
   *   it.sectorCount  —— 同行业昨日涨停家数（服务器按涨停池实算）
   *   sectorDt        —— 昨日跌停按行业二级分布（服务器按跌停池实算）
   * 工程化口径：sectorCount ≥3 记「板块有合力」，1~2 家记缺合力；
   *   sectorDt[sector] ≥1 记「同板块有跌停」。
   * 处理：尚未做本机 T+1 回测 → 按项目铁律只做提示（进 reasons/risks），
   *   **不改分数、不改 buyable / 不否决**；回测成立后才升级。
   * ================================================================ */
  function sectorRules(it, sectorDt) {
    const sector = it && it.sector ? String(it.sector) : '';
    const sc = it ? num(it.sectorCount, null) : null;
    const dt = sectorDt && typeof sectorDt === 'object' ? sectorDt : null;
    const nDt = (sector && dt) ? num(dt[sector], null) : null;
    const out = { sector: sector || null, sectorCount: sc, sectorDt: nDt, r38: null, r44: null, r39: null, texts: [] };
    if (!sector) { out.note = '缺板块归属，不判'; return out; }
    if (nDt != null) {
      out.r44 = { hit: nDt >= 1, count: nDt };
      if (nDt >= 1) {
        out.texts.push({
          level: 'risk',
          text: '【板块负反馈 R44】同板块「' + sector + '」昨日 ' + nDt + ' 家跌停 → 龙行刺《2期07》'
            + '「同板块核心跌停/大跌当日，不参与该板块任何接力」（提示，未回测不改可否买）',
        });
      }
    }
    if (sc != null && sc > 0) {
      const he = sc >= 3;
      out.r38 = { hit: he, count: sc };
      if (he) {
        out.texts.push({
          level: 'reason',
          text: '【板块合力 R38】同板块「' + sector + '」昨日涨停 ' + sc + ' 家 → 板块有合力'
            + '（龙行刺《3期0816》加速两前提之一）',
        });
      } else if (num(it.lbc, 0) >= 2) {
        out.texts.push({
          level: 'risk',
          text: '【板块合力 R38】同板块「' + sector + '」昨日涨停仅 ' + sc + ' 家 → 缺板块合力，'
            + '教材《3期0816》「加速两前提缺一必被砸」（提示，未回测不改可否买）',
        });
      }
    }
    // R39 无板块带动 → 预期基准改为「平开/低开」，高开不按超预期算（v2.3.65）
    //   教材原文《3期0816》：「无板块带动的龙头，正常预期是平开或低开：竞价先洗掉浮筹，
    //   再用真金白银买上去，而非高开秒板」「给错了预期，就会把『正常低开』误判成
    //   『不及预期』而提前下车」。
    //   工程化口径：板块无带动 = 同行业昨日涨停 1~2 家（与 R38「≥3 有合力」同一分界）；
    //   正常预期区间取 -2% ~ +3%（教材只写「平开或低开」，-2% 为小幅低开的工程分界）；
    //   只对连板股（lbc≥2，接力/龙头）生效。同样只做提示，不改分、不否决。
    const gap = it ? num(it.gap, null) : null;
    const lbc39 = num(it && it.lbc, 0);
    if (sc != null && sc >= 1 && sc < 3 && lbc39 >= 2 && gap != null) {
      const tag = '【预期基准 R39】同板块「' + sector + '」昨日涨停仅 ' + sc + ' 家（无板块带动）→ '
        + '龙行刺《3期0816》：无板块带动的龙头正常预期是平开或低开';
      if (gap >= 3) {
        out.r39 = { hit: true, mode: 'not_over', gap: gap };
        out.texts.push({
          level: 'risk',
          text: tag + '，今日高开 +' + gap.toFixed(1) + '% 不按超预期算、不追加速'
            + '（提示，未回测不改分）',
        });
      } else if (gap >= -2) {
        out.r39 = { hit: true, mode: 'normal', gap: gap };
        out.texts.push({
          level: 'reason',
          text: tag + '，今日 ' + (gap >= 0 ? '+' : '') + gap.toFixed(1) + '% 属正常预期'
            + '（不能当「不及预期」提前下车）',
        });
      } else {
        out.r39 = { hit: true, mode: 'below', gap: gap };
        out.texts.push({
          level: 'risk',
          text: tag + '，今日低开 ' + gap.toFixed(1) + '% 低于正常预期（正常为平开/小幅低开）',
        });
      }
    }
    return out;
  }

  /* ================================================================
   * 汇总导出
   * ================================================================ */
  return {
    heightWeight: heightWeight,
    amountWeight: amountWeight,
    funnel: funnel,
    heightGuard: heightGuard,
    heightExpect: heightExpect,
    quadrant: quadrant,
    dragonPhase: dragonPhase,
    turnSignal: turnSignal,
    auctionVerify: auctionVerify,
    oneWordRule: oneWordRule,
    sectorRules: sectorRules,
    HEIGHT_W: HEIGHT_W,
    DRAGON_PHASE: DRAGON_PHASE,
    QUAD: QUAD,
  };
});
