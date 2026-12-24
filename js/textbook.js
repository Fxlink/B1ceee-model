/**
 * textbook.js —— 教材细则引擎（庄主 + 周期女王）
 * ------------------------------------------------------------------
 * 定位：把两套教材里「能自动量化」的细则抽成独立、可测试的纯函数，
 *   供早盘 9:25 竞价（auction.js）、小冰实盘（papersim.js）共用。
 *
 * 设计原则（对齐项目铁律：教材定边界 + 实盘/回测胜率定最优档）：
 *   1. 只收「教材明确写了、且系统能自动核对」的规则，收进来的每条都带原文出处；
 *   2. 教材管「能不能做」（边界 / 一票否决 / 仓位上限），回测管「做哪档最优」（分数与档位）；
 *      两边不打架：教材只否决和限仓，不改分数；
 *   3. 量不出来的（逐秒红绿柱、盘口承接真伪）一律标注为人工项，不假装能算。
 *
 * 教材出处（本地转写稿，见 data/教材提取/视频转写/）：
 *   庄主：
 *     - 短线预期与超预期 / 第四讲预期与竞价 / 短线择时 / 稳健打板圣经
 *     - 龙头战法之短线情绪周期 / 龙头板块如何形成 / 如何推演预判 / 龙首阴战法
 *   周期女王：
 *     - 确认攻击的识别与把握 / 用状态交易实战篇 / 万法归一用状态交易
 *     - 翻倍个股的表现形式 / 余温与孕化阶段的识别与应对 / 自然之力落到实处看个股
 *     - 自然之力仓随势动 / 周期女王_十日区间涨幅榜多轨迹同列方法
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TEXTBOOK = factory();
})(typeof globalThis !== 'undefined' ? globalThis
  : (typeof self !== 'undefined' ? self : this), function () {
  'use strict';

  function num(v, fb) {
    return (v == null || v === '' || isNaN(v) || !isFinite(v)) ? fb : Number(v);
  }
  function t2m(t) {
    // 'HH:MM:SS' → 分钟数；无法解析返回 null
    if (!t) return null;
    const m = String(t).match(/^(\d{1,2}):(\d{2})/);
    if (!m) return null;
    return Number(m[1]) * 60 + Number(m[2]);
  }

  /* ================================================================
   * 一、庄主《短线预期与超预期》—— 竞价超预期判定
   * ================================================================
   * 原文：「烂板/尾板=弱股表现，但次日直接一字开或大单快速封板=超预期」
   *       「超预期开盘直接上车」
   *       「不及预期及时下车换强」
   *
   * 口径（能量化）：
   *   预期基准 = 昨日身份决定今日合理开盘
   *     昨日涨停  → 预期高开（≥2% 才算给溢价）
   *     昨日炸板  → 预期低开/平开
   *     昨日非涨停 → 预期平开
   *   超预期 = 实际高开幅度显著高于基准
   *   不及预期 = 实际低于基准
   */
  function expectation(it) {
    const gap = num(it && it.gap, 0);
    const st = it && it.ystatus;
    const lbc = num(it && it.lbc, 0);

    if (st === 'limit_up') {
      // 昨日涨停 → 合理预期是「有溢价高开」
      if (gap >= 3) return { key: 'over', text: '昨日涨停→今日高开 ' + gap.toFixed(1) + '%，超预期' };
      if (gap >= 2) return { key: 'meet', text: '昨日涨停→今日高开 ' + gap.toFixed(1) + '%，符合预期（有承接）' };
      if (gap >= 0) return { key: 'under', text: '昨日涨停→今日仅 +' + gap.toFixed(1) + '%，不及预期（接力盘不愿接）' };
      return { key: 'bad', text: '昨日涨停→今日低开 ' + gap.toFixed(1) + '%，严重不及预期（断板前兆）' };
    }
    if (st === 'broken') {
      // 昨日炸板（弱）→ 合理预期是「低开或平开」，今日高开 = 弱转强 = 超预期
      if (gap >= 3) return { key: 'over', text: '昨日炸板（弱）→今日高开 ' + gap.toFixed(1) + '%，弱转强超预期' };
      if (gap >= 0) return { key: 'meet', text: '昨日炸板→今日未低开，该弱不弱' };
      return { key: 'under', text: '昨日炸板→今日低开 ' + gap.toFixed(1) + '%，符合弱势预期，非买点' };
    }
    // 昨日非涨停
    if (gap >= 3) return { key: 'over', text: '昨日非涨停→今日高开 ' + gap.toFixed(1) + '%，超预期' };
    if (gap >= 0) return { key: 'meet', text: '昨日非涨停→今日平开/小高开，无预期差' };
    return { key: 'under', text: '昨日非涨停→今日低开 ' + gap.toFixed(1) + '%，不及预期' };
  }

  /* ================================================================
   * 二、庄主《第四讲：预期与竞价》—— 目标个股三要素 + 承接共振
   * ================================================================
   * 原文：「竞价涨幅：跟整个市场比、跟昨天的自己比」
   *       「竞价量：跟昨天自己比，是昨日最高量能一半可缩量，但不能放量太多」
   *       「竞价金额：跟市场比、跟昨天自己比」
   *       「寻找共振个股：竞价额、竞价量、竞价涨幅共振 = 承接变强」
   *       「今天比昨天强，主动性买入远大于主动/被动卖出」
   *
   * 口径：三要素同时转强 → 承接变强，给正分；共振项越多分越高。
   * 承接变强 + 合适接力时机共振 = 确定性极高。
   */
  function resonance(it) {
    const gap = num(it && it.gap, 0);
    const rawRatio = num(it && it.amRatio, null);   // 竞价额 / 昨日成交额 %
    const rawTurn = num(it && it.aucTurn, null);     // 竞价换手 %
    // 数据有效性：竞价额不可能超过昨日全天成交额；竞价换手在收盘后快照里是全天换手（可达几千%）。
    // 服务端会给出 auctionValid 标记（快照是否落在 9:15~9:30 竞价时段）。
    // 这两种情况下该要素按「数据缺失」处理，不参与共振判定（不拿脏数据当强信号）。
    const invalid = (it && it.auctionValid === false);
    const amRatio = (!invalid && rawRatio != null && rawRatio <= 100) ? rawRatio : null;
    const aucTurn = (!invalid && rawTurn != null && rawTurn <= 30 && rawTurn >= 0) ? rawTurn : null;
    const items = [];

    // 要素1：竞价涨幅（vs 昨日自己）—— 这个维度任何时候都有效
    if (gap >= 3) items.push({ key: 'gap', ok: true, text: '竞价涨幅 +' + gap.toFixed(1) + '%，强于昨日自己' });
    else if (gap >= 2) items.push({ key: 'gap', ok: null, text: '竞价涨幅 +' + gap.toFixed(1) + '%，中等' });
    else if (gap >= 1) items.push({ key: 'gap', ok: false, text: '竞价涨幅仅 +' + gap.toFixed(1) + '%' });
    else items.push({ key: 'gap', ok: false, text: '竞价涨幅 ' + gap.toFixed(1) + '%，弱于昨日自己' });

    // 要素2：竞价量（vs 昨日自己，amRatio = 竞价额占昨日成交比）
    if (amRatio == null) items.push({ key: 'amt', ok: null, text: rawRatio != null ? '竞价量数据无效（非竞价时段快照）' : '竞价量数据缺失' });
    else if (amRatio >= 4) items.push({ key: 'amt', ok: true, text: '竞价量达昨日成交 ' + amRatio.toFixed(1) + '%，明显放量' });
    else if (amRatio >= 1.5) items.push({ key: 'amt', ok: null, text: '竞价量昨日成交 ' + amRatio.toFixed(1) + '%，不算放量也不算缩量' });
    else items.push({ key: 'amt', ok: false, text: '竞价量不足昨日成交 1.5%，没人抢' });

    // 要素3：竞价换手（参与度，配合金额看）
    if (aucTurn == null) items.push({ key: 'turn', ok: null, text: rawTurn != null ? '竞价换手数据无效（非竞价时段快照）' : '竞价换手数据缺失' });
    else if (aucTurn >= 1.5) items.push({ key: 'turn', ok: true, text: '竞价换手 ' + aucTurn.toFixed(2) + '%，参与度高' });
    else if (aucTurn >= 0.3) items.push({ key: 'turn', ok: null, text: '竞价换手 ' + aucTurn.toFixed(2) + '%，参与度一般' });
    else items.push({ key: 'turn', ok: false, text: '竞价换手不足 0.3%，几乎没人参与' });

    const strong = items.filter(x => x.ok === true).length;
    const weak = items.filter(x => x.ok === false).length;
    let score = 0, state, text;
    if (strong >= 3) { score = 10; state = 'strong'; text = '竞价三要素全部共振（涨幅/量/换手）→ 承接变强'; }
    else if (strong === 2 && weak <= 1) { score = 5; state = 'good'; text = '竞价两要素共振，承接在增强'; }
    else if (weak >= 3) { score = -8; state = 'bad'; text = '竞价三要素全部偏弱 → 承接变差'; }
    else { score = 0; state = 'mid'; text = '竞价三要素未形成共振'; }
    return { score, state, text, items, strong, weak };
  }

  /* ================================================================
   * 三、周期女王《确认攻击的识别与把握》—— 前交易日领涨认定
   * ================================================================
   * 原文：「10cm 10日涨幅榜前10个中，前交易日涨停时间最早的那一个是领涨」
   *       「领涨不是每天选，选不出可以不选；一个不死不找下一个，一个死了再找下一个」
   *       「多个涨停时间早的个股同时出现时，溯源看前一天谁的涨停时间早，顺延」
   *
   * 口径：对一批昨日涨停的候选，按首次涨停时间排序，最早的那只 = 领涨。
   * 注意：只在「有涨停时间的样本」里比较，缺失的不参与排名（不替用户假设）。
   */
  function findLeader(items, rankTop10) {
    const pool = (items || []).filter(x => x && x.ystatus === 'limit_up' && t2m(x.firstTime) != null);
    if (!pool.length) {
      return { code: null, name: null, firstTime: null, ok: false,
        text: '没有可用的昨日涨停时间数据，本日无法认定前交易日领涨（不替你假设）' };
    }
    // 教材口径：先圈定「10 日涨幅榜前 10」，再在交集里按首封时间最早认定领涨。
    // rankTop10 可传榜单前 10 数组（{code,name,ret10}）或代码集合；缺失时退回昨日涨停池近似并明确标注。
    const rankCodes = new Set();
    if (Array.isArray(rankTop10)) {
      rankTop10.forEach(x => { if (x && x.code) rankCodes.add(String(x.code)); });
    } else if (rankTop10 && typeof rankTop10 === 'object') {
      Object.keys(rankTop10).forEach(k => rankCodes.add(String(k)));
    }
    const inRank = rankCodes.size > 0;
    let candidates = pool;
    let rankNote = '';
    if (inRank) {
      const inside = pool.filter(x => rankCodes.has(String(x.code)));
      if (!inside.length) {
        return { code: null, name: null, firstTime: null, ok: false, inRank: true,
          text: '十日涨幅榜前 10 内无昨日涨停样本，本日不认定领涨（不拿最高板冒充）' };
      }
      candidates = inside;
      rankNote = '十日榜前10 内 ';
    }
    const sorted = candidates.slice().sort((a, b) => t2m(a.firstTime) - t2m(b.firstTime));
    const lead = sorted[0];
    const mins = t2m(lead.firstTime);
    // 9:25~9:35 封板 = 秒板/早盘板，是最强表态
    const earliest = mins != null && mins <= 9 * 60 + 35;
    return {
      code: String(lead.code), name: lead.name, firstTime: lead.firstTime,
      lbc: num(lead.lbc, 0), sector: lead.sector,
      ok: true, earliest, inRank: inRank,
      poolSize: pool.length, rankSize: candidates.length,
      text: '昨日涨停池 ' + pool.length + ' 只里，' + rankNote + lead.name + '（' + lead.code + '）首次涨停 '
        + lead.firstTime + ' 最早 = 前交易日领涨'
        + (inRank ? '' : '（榜单缺失，按昨日涨停池近似）')
        + (earliest ? '（9:35 前封板，最强表态）' : ''),
      ranking: sorted.slice(0, 5).map(x => ({
        code: String(x.code), name: x.name, firstTime: x.firstTime, lbc: num(x.lbc, 0)
      }))
    };
  }

  /* ================================================================
   * 四、周期女王《翻倍个股的表现形式》—— 一升个股（10 日翻倍）
   * ================================================================
   * 原文：「10 个交易日内主升浪起飞、涨幅超过 100% 的个股」
   *       「所有 10 日翻倍的一升个股，无论哪种表象，最终都会进入 10 日涨幅榜前 10，无一可逃脱」
   *       「重点抓取 30%→80% 之间鱼身厚肉阶段；规避启动初期刺多的鱼头，以及涨幅 80% 之后风险较高的鱼尾」
   *
   * 口径：
   *   一升 = ret10 > 100%
   *   鱼身 = 涨幅 30%~80% 之间（可介入区间，刺少肉厚）
   *   鱼尾 = 涨幅 > 80%（风险高，教材说规避）
   */
  function yisheng(row) {
    if (!row) return null;
    const ret10 = num(row.ret10, 0);
    const doubled = ret10 > 100;
    let zone, zoneOk, zoneText;
    if (ret10 >= 80) {
      zone = 'tail'; zoneOk = false;
      zoneText = '10 日已涨 ' + ret10.toFixed(1) + '%，属鱼尾区（教材：涨幅 80% 之后风险较高，规避）';
    } else if (ret10 >= 30) {
      zone = 'body'; zoneOk = true;
      zoneText = '10 日涨幅 ' + ret10.toFixed(1) + '%，落在鱼身厚肉区（30%~80%，刺少肉厚）';
    } else if (ret10 > 0) {
      zone = 'head'; zoneOk = false;
      zoneText = '10 日仅涨 ' + ret10.toFixed(1) + '%，仍在鱼头/启动初期（刺多，性价比低）';
    } else {
      zone = 'none'; zoneOk = false;
      zoneText = '10 日涨幅 ' + ret10.toFixed(1) + '%，不在强势区';
    }
    return {
      code: String(row.code || ''), name: row.name, ret10: ret10,
      doubled, zone, zoneOk, zoneText,
      limitups: num(row.limitups, 0),
      text: (doubled ? '一升个股（10 日涨幅 >100%）' : '非一升（10 日涨幅 ' + ret10.toFixed(1) + '%）')
        + '；' + zoneText
    };
  }

  /* ================================================================
   * 五、庄主《超短择时》—— 空仓信号（次日是否参与竞价的红线）
   * ================================================================
   * 原文：「连板吹哨（后排天地板/核按钮）」
   *       「情绪背离（极端地板+极端涨停同身位）」
   *       「龙头断板当天的被动空间板（风向标，不是操作标的）」
   *
   * 口径：这三个信号任意一个成立 → 当日不参与竞价接力，直接空仓。
   * 注意：这是「能不能做」的边界，不是评分项。
   */
  function emptySignals(sent, extra) {
    const s = sentimentOf(sent);
    const e = extra || {};
    const hits = [];

    // ① 连板吹哨：最高板很高，但跌停/炸板同时多 → 后排核按钮
    if (s.maxBoards >= 5 && s.limitDown >= 10) {
      hits.push({
        key: 'whistle', name: '连板吹哨',
        text: '最高板 ' + s.maxBoards + ' 板，但跌停 ' + s.limitDown + ' 家 —— 后排天地板/核按钮',
        cite: '庄主《超短择时》：「连板吹哨（后排天地板/核按钮）」'
      });
    }
    // ② 情绪背离：极端跌停 + 涨停同时很多（同身位）
    //    2026-12-22 复核：原阈值「跌停≥8 且涨停≥60」在近一年 247 个交易日里命中 71 天（29%），
    //    把「强势扩散里旧题材出清」也一票否决（例：12-21 涨停 86 同时跌停 10、涨跌家数 4387/746）。
    //    教材原意是「极端地板 + 极端涨停同身位」，地板必须真的是极端：跌停≥25 家，
    //    或跌停/涨停 ≥30%（有热度但地板同样拥挤）。校准后一年命中 23 天，均为真背离样例。
    if (s.limitUp >= 60 && (s.limitDown >= 25
        || (s.limitUp > 0 && s.limitDown / s.limitUp >= 0.3))) {
      const ratio = s.limitUp > 0 ? Math.round(s.limitDown / s.limitUp * 100) : 0;
      hits.push({
        key: 'diverge', name: '情绪背离',
        text: '涨停 ' + s.limitUp + ' 家同时跌停 ' + s.limitDown + ' 家（跌停/涨停 ' + ratio
          + '%）—— 极端地板与极端涨停同身位',
        cite: '庄主《超短择时》：「情绪背离（极端地板+极端涨停同身位）」'
      });
    }
    // ③ 龙头断板当天的被动空间板：昨日空间板今天断板
    if (e.prevLeader && e.prevLeaderAlive === false && num(e.prevLeader.lbc, 0) >= 3) {
      hits.push({
        key: 'spaceboard', name: '被动空间板',
        text: '昨日空间板 ' + (e.prevLeader.name || e.prevLeader.code) + '（'
          + num(e.prevLeader.lbc, 0) + ' 板）已断板，它只是风向标不是操作标的',
        cite: '庄主《超短择时》：「龙头断板当天的被动空间板（风向标，不是操作标的）」'
      });
    }
    // ④ 周期女王《万法归一完结篇》：切割未完成前的所有上涨都属于余温
    const phase = e.phase || '';
    if (/^(retreat|yuwin|cut|ice)$/.test(phase)) {
      hits.push({
        key: 'phase', name: '周期阶段禁止出手',
        text: '当前周期阶段：' + (e.phaseName || phase) + '，教材规定该阶段不参与',
        cite: '周期女王《万法归一完结篇》：「等不到真风雨，你可以不出手」'
      });
    }
    return hits;
  }

  function sentimentOf(s) {
    const x = s || {};
    return {
      limitUp: num(x.limitUp, 0), broken: num(x.broken, 0),
      limitDown: num(x.limitDown, 0), brokenRate: num(x.brokenRate, null),
      maxBoards: num(x.maxBoards, 0), multiBoards: num(x.multiBoards, 0)
    };
  }

  /* ================================================================
   * 六、周期女王《仓随势动》—— 阶段 → 仓位上限
   * ================================================================
   * 原文：「弱势取势止于三分，强势取势止于七分。永远给自己留有活路。」
   *       「单只个股最多七成，永不满仓」
   *       「秋冬退潮时期：0 成休息；探路给 3 成，确定给 6-7 成」
   *
   * 口径：上限是「硬约束」，用来卡住小冰实盘的单票仓位与总仓位。
   */
  // 单位：pct / per 都是「百分数」（70 = 70%），不是小数。用的时候记得 /100。
  const PHASE_POS = {
    confirm: { pct: 70, per: 40, text: '确认攻击：7 成（7+3 组合，不满仓一只）' },
    yunhua:  { pct: 30, per: 20, text: '运化攻击：3 成探路（探成功加，探失败撤）' },
    ice:     { pct: 5,  per: 5,  text: '冰点期：0~1 成，只观察' },
    iceRepair: { pct: 30, per: 20, text: '冰点修复：3 成探路（炸板率/涨停/跌停环比修复确认，站稳再加，破位立撤）' },
    retreat: { pct: 0,  per: 0,  text: '退潮期：0 成，直接休息' },
    cut:     { pct: 0,  per: 0,  text: '切割期：0 成，等真风雨' },
    yuwin:   { pct: 0,  per: 0,  text: '余温期：0 成，全部舍弃' }
  };
  const DEFAULT_POS = { pct: 10, per: 10, text: '阶段不明：最多 1 成试错（看不懂的阶段不做）' };

  function positionLimit(phase) {
    return PHASE_POS[phase] || DEFAULT_POS;
  }

  /* ================================================================
   * 七、庄主《龙首阴战法》—— 连板高度硬上限
   * ================================================================
   * 原文：「超过 5 个连续涨停不买（连续涨停后突然下杀威力大，一天可亏 20 点）」
   *
   * 口径：连板数 ≥ 6 一票否决（连板数 5 提示风险）。
   * 注：这是教材边界，与回测「连板高度 IC -0.05（越高越差）」方向一致。
   */
  function heightLimit(it) {
    const lbc = num(it && it.lbc, 0);
    if (lbc >= 6) {
      return { blocked: true, text: '已 ' + lbc + ' 连板，超过 5 个连续涨停，教材明令不买',
        cite: '庄主《龙首阴战法》：「超过 5 个连续涨停不买」' };
    }
    if (lbc === 5) {
      return { blocked: false, text: '5 连板，接近教材上限（超过 5 板不买），风险显著上升',
        cite: '庄主《龙首阴战法》：「超过 5 个连续涨停不买」' };
    }
    return { blocked: false, text: '' };
  }

  /* ================================================================
   * 八、庄主《龙头板块如何形成》—— 主线板块三板斧量化
   * ================================================================
   * 原文：「板块涨幅连续前排」「前 20 名中某板块占 5 只以上，且连续一段时期」
   *       「主线一大特征是有连板梯队（高标—中位—低位涨停票）」
   *       「判断主线三板斧：看涨幅榜、看成交量、看走势」
   *
   * 口径：板块涨停家数 ≥5 且进入板块涨幅榜前 3 = 主线；再加连板梯队加分。
   */
  function mainSector(sectorCount, sectorRank, sector, lbcMax) {
    const sc = num(sectorCount, 0);
    const sname = (sector && String(sector).trim()) ? String(sector) : '未标注板块';
    const rankList = sectorRank || [];
    const idx = rankList.findIndex(x => x.name === sector || x.sector === sector);
    const inTop3 = idx >= 0 && idx < 3;
    const rankNo = idx >= 0 ? idx + 1 : null;
    const hasLadder = num(lbcMax, 0) >= 2;
    const isMain = sc >= 5 && inTop3;
    if (isMain) {
      return { isMain: true, score: 8, ladder: hasLadder,
        text: '「' + sname + '」昨日 ' + sc + ' 只涨停，板块涨幅榜第 ' + rankNo
          + ' 名 → 主线板块' + (hasLadder ? '（有连板梯队，高标—中位—低位齐全）' : '') };
    }
    if (sc >= 5) {
      return { isMain: false, score: 6, ladder: hasLadder,
        text: '「' + sname + '」昨日 ' + sc + ' 只涨停，梯队完整但未进板块涨幅榜前 3' };
    }
    if (sc >= 3) {
      return { isMain: false, score: 4, ladder: false,
        text: '「' + sname + '」昨日 ' + sc + ' 只涨停，属支线' };
    }
    return { isMain: false, score: -3, ladder: false,
      text: '「' + sname + '」昨日仅 ' + sc + ' 只涨停，非主线（庄主：竞价没动、盘中跟板块涨停的=跟风，不是目标）' };
  }

  /* ================================================================
   * 九、庄主《如何推演预判》—— 一字板定进攻方向
   * ================================================================
   * 原文：「一个板块出现多个一字板，且板块内许多个股强势高开 → 该板块就是当日唯一值得重点进攻的方向」
   *       「要信早信、要上早上第一时间上车」
   *
   * 口径：统计竞价一字/高开≥7% 的个股按板块聚合，最多者为进攻方向。
   */
  function attackDirection(items) {
    const buckets = {};
    (items || []).forEach(x => {
      if (!x) return;
      const gap = num(x.gap, 0);
      const oneWord = x.aucPrice != null && x.limitUp != null && num(x.aucPrice, 0) >= num(x.limitUp, 0) - 0.005;
      if (!oneWord && gap < 7) return;
      const sec = x.sector || '未知板块';
      if (!buckets[sec]) buckets[sec] = { sector: sec, count: 0, codes: [], oneWord: 0 };
      buckets[sec].count++;
      if (oneWord) buckets[sec].oneWord++;
      buckets[sec].codes.push({ code: x.code, name: x.name, gap: gap, oneWord: oneWord });
    });
    const arr = Object.values(buckets).sort((a, b) => b.count - a.count);
    if (!arr.length) {
      return { ok: false, sector: null, count: 0,
        text: '竞价没有一字板/高开≥7% 的个股，今日无「进攻方向」可依（庄主：一字板定进攻方向）' };
    }
    const top = arr[0];
    return {
      ok: top.count >= 2, sector: top.sector, count: top.count,
      oneWord: top.oneWord, codes: top.codes.slice(0, 6),
      text: '竞价一字/大幅高开个股最集中的是「' + top.sector + '」（' + top.count + ' 只，其中一字 '
        + top.oneWord + ' 只）→ 今日唯一值得重点进攻的方向',
      cite: '庄主《如何推演预判》：「一个板块出现多个一字板，且板块内许多个股强势高开 → 该板块就是当日唯一值得重点进攻的方向」',
      all: arr.slice(0, 4)
    };
  }

  /* ================================================================
   * 十、庄主《稳健打板圣经》—— 1 进 2 值博率最高
   * ================================================================
   * 原文：「1进2打板值博率更高但复盘功课更多」
   *       「行情不好不打缩量消息板」
   *
   * 口径：lbc=1 → 1 進 2（首板次日接力），lbc≥2 → 连板接力。
   */
  function relayPath(it) {
    const lbc = num(it && it.lbc, 0);
    if (lbc === 1) return { key: 'one2two', text: '1 進 2（首板次日接力）—— 教材：值博率更高，但复盘功课要更多' };
    if (lbc >= 2) return { key: 'lianban', text: lbc + ' 连板接力 —— 强者恒强，但高度越高溢价越薄' };
    return { key: 'none', text: '无板，不走接力路径' };
  }

  /* ================================================================
   * 汇总导出
   * ================================================================ */
  return {
    expectation: expectation,
    resonance: resonance,
    findLeader: findLeader,
    yisheng: yisheng,
    emptySignals: emptySignals,
    sentimentOf: sentimentOf,
    positionLimit: positionLimit,
    PHASE_POS: PHASE_POS,
    heightLimit: heightLimit,
    mainSector: mainSector,
    attackDirection: attackDirection,
    relayPath: relayPath,
    t2m: t2m,
  };
});
