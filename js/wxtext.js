/**
 * 每日竞价荐股文案（微信群可直接复制粘贴）
 *
 * 设计原则：
 * 1. 纯文本，不用表格/HTML —— 微信粘贴后不会乱版
 * 2. 一条控制在 600 字内，手机上一屏能看完
 * 3. **说人话**：写「9:30 开盘后按 12.30 附近买，10万本金买 2万（16手）」，
 *    不写「买入区间 12.30-12.45，仓位 ≤20%」——群里的朋友看得懂才叫有用
 * 4. 结论先行：先写「今天能不能买」，再写「怎么买」
 * 5. 阶段纪律优先于个股分数：阶段是 0 仓位时，A 级也只写观察，不写买入
 * 6. **买不到的不叫候选**：一字板 / 高开超 8% 无法在竞价成交，一律归入「买不到」，
 *    绝不给出「买点 7.99」这种实际是涨停排队价、根本买不进的假买点
 *
 * 依赖：state.auctionResult（AUCTION.build 的产物）、state.cycleResult、
 *      PLAIN（大白话层，缺失时自动回退到术语版）
 */
const WX_VERSION = '1.1.0';

function wxN(v, fb) {
  const n = typeof v === 'number' ? v : parseFloat(v);
  return isFinite(n) ? n : (fb === undefined ? null : fb);
}

/** +6.20% / -2.39% */
function wxPct(v, d) {
  const n = wxN(v);
  if (n == null) return '—';
  return (n >= 0 ? '+' : '') + n.toFixed(d == null ? 2 : d) + '%';
}

/** 从「11.90 元（跌破昨收＝断板）」里取第一个数字 */
function wxNum(s, fb) {
  const m = String(s == null ? '' : s).match(/-?\d+(?:\.\d+)?/);
  return m ? m[0] : (fb === undefined ? null : fb);
}

/** 20261124 / 2026-11-24 / 2026/11/24 → 11月24日 */
function wxDateLabel(s) {
  const t = String(s == null ? '' : s).replace(/\D/g, '');
  if (t.length >= 8) return (+t.slice(4, 6)) + '月' + (+t.slice(6, 8)) + '日';
  return '';
}

/** 高开/低开/一字，微信里没有颜色，必须用文字说清 */
function wxGapText(g) {
  const n = wxN(g, 0);
  if (n >= 9.8) return '一开盘就涨停';
  if (n > 0.2) return '高开' + wxPct(n);
  if (n < -0.2) return '低开' + wxPct(n);
  return '平开';
}

function wxLine() { return '─'.repeat(16); }

/** 钱：10万 / 2350块 */
function wxMoney(v) {
  return window.PLAIN ? PLAIN.money(v) : (Math.round(wxN(v, 0) / 1000) / 10 + '万');
}
function wxHands(v) {
  return window.PLAIN ? PLAIN.hands(v) : (Math.round(wxN(v, 0)) + '股');
}

/**
 * 小冰名打码：群里不能出现完整小冰名（容易被平台/关键词检测），
 * 龙江交通 → 龙j交通，克来机电 → 克l机电。代码保留，方便自己查。
 */
function wxName(name) {
  if (window.PLAIN && PLAIN.mask) return PLAIN.mask(name);
  const s = String(name || '');
  return s.length > 2 ? s.slice(0, 1) + '·' + s.slice(2) : s;
}

/**
 * 一只票在群里怎么写：3 行，全是能照着做的动作
 * ① 华d重机 002685 高开6.2%
 *    9:30 开盘后按 7.82-7.94 买，买2万（25手）
 *    跌7.58就卖（最多亏750）
 */
function wxPickLines(p, mark) {
  const plan = p.plan || {};
  const cap = window.PLAIN ? PLAIN.getCap() : 100000;
  const pl = window.PLAIN ? PLAIN.item(p, cap) : null;
  const nm = wxName(p.name);
  const g = wxN(p.gap, 0);
  const gapTxt = g >= 9.8 ? '一字' : (g > 0.2 ? '高开' + g.toFixed(1) + '%'
    : g < -0.2 ? '低开' + Math.abs(g).toFixed(1) + '%' : '平开');
  const out = [];

  if (!pl) {
    out.push(mark + ' ' + nm + ' ' + p.code);
    out.push('   9:30 开盘后按 ' + (String(plan.buyZone || '').replace(/\s*元.*$/, '') || '—')
      + ' 附近买｜止损 ' + (wxNum(plan.stopLoss) || '—'));
    return out;
  }

  // S 级（昨日已 2 板以上）是回测里最抗滑点的一档，群里直接标「优先」
  const tag = p.grade === 'S' ? '（强中强·优先）' : '';
  out.push(mark + ' ' + nm + ' ' + p.code + ' ' + gapTxt + tag);

  if (pl.can === 'chase' || pl.can === 'no') {
    out.push('   ' + pl.canText + '，不碰');
    return out;
  }

  const sz = pl.sizing || {};
  const zoneTxt = pl.zone && pl.zone.low !== pl.zone.high
    ? pl.zone.low.toFixed(2) + '-' + pl.zone.high.toFixed(2)
    : (pl.zone ? pl.zone.low.toFixed(2) : pl.priceTxt);

  out.push('   9:30 开盘后按 ' + zoneTxt + ' 附近买，买' + wxMoney(sz.cost || 0)
    + '（' + wxHands(sz.shares || 0) + '）');
  out.push('   跌' + (pl.stop ? pl.stop.toFixed(2) : '—') + '就卖'
    + (sz.loss ? '（亏' + wxMoney(sz.loss) + '）' : ''));
  return out;
}

/**
 * 生成每日微信文案（大白话版，直接粘群里）
 * @param {Object} r    state.auctionResult
 * @param {Object} cyc  state.cycleResult（可为 null）
 * @param {Object} opt  { now:Date, maxPicks:number, stamp:string, cap:number }
 */
function buildWxDaily(r, cyc, opt) {
  opt = opt || {};
  const now = opt.now instanceof Date ? opt.now : new Date();
  const maxPicks = opt.maxPicks || 3;
  const stamp = opt.stamp || (
    String(now.getHours()).padStart(2, '0') + ':' +
    String(now.getMinutes()).padStart(2, '0') + ':' +
    String(now.getSeconds()).padStart(2, '0')
  );

  if (!r || !r.meta) {
    return {
      text: '竞价数据还没取到。\n\n交易日 9:15 之后打开工作台，点「取当日竞价数据」，9:25 出结果后这里会自动生成当天文案。',
      stamp, canOpen: false, pickCount: 0, title: '等待竞价数据'
    };
  }

  const m = r.meta;
  const v = r.verdict || {};
  const s = m.sentiment || {};

  // 只有「竞价能成交」的才算候选；一字板 / 高开超 8% 一律归入买不到
  const picksAll = r.picks || [];
  const doable = picksAll.filter(p => p.buyable);
  const noExec = picksAll.filter(p => !p.buyable);

  const canOpen = cyc ? wxN(cyc.positionPct, 0) > 5 : true;
  const posPct = cyc ? wxN(cyc.positionPct, 0) : null;
  const posTxt = posPct == null ? '' : (posPct > 0 ? Math.round(posPct / 10) + '成仓' : '空仓');
  const dayLabel = wxDateLabel(m.auctionDate) || wxDateLabel(m.baseDate)
    || ((now.getMonth() + 1) + '月' + now.getDate() + '日');
  const cap = window.PLAIN ? PLAIN.getCap() : 100000;
  const phase = cyc ? String(cyc.name).replace(/（.*?）/g, '') : (v.title || '');

  const L = [];
  L.push('🐉 龙轩龙战法 · ' + dayLabel + ' 9:25');
  L.push('');

  // 一行说清：今天能不能买、什么阶段、多少钱
  const nShow = Math.min(doable.length, maxPicks);
  if (!canOpen) L.push('今天不买｜' + phase + (posTxt ? ' · ' + posTxt : ''));
  else if (!nShow) L.push('今天没有能买的｜' + phase + (posTxt ? ' · ' + posTxt : ''));
  else L.push('今天能买 ' + nShow + ' 只｜' + phase + (posTxt ? ' · ' + posTxt : '') + '｜按' + wxMoney(cap));

  // 市场一眼
  const facts = [];
  if (s.limitUp != null) facts.push('涨停' + s.limitUp + '家');
  if (s.brokenRate != null) facts.push('炸板' + Math.round(wxN(s.brokenRate, 0)) + '%');
  if (s.maxBoards != null) facts.push('最高' + s.maxBoards + '板');
  if (facts.length) L.push(facts.join(' '));

  // ── 能买的 ──
  if (canOpen && nShow) {
    L.push('');
    doable.slice(0, maxPicks).forEach((p, i) => {
      wxPickLines(p, ['①', '②', '③'][i] || ('(' + (i + 1) + ')')).forEach(x => L.push(x));
    });
  } else if (!canOpen) {
    L.push('这个阶段不参与，空仓看戏');
    if (picksAll.length) {
      L.push('只看不买：' + picksAll.slice(0, maxPicks).map(p => wxName(p.name)).join('、'));
    }
  } else {
    L.push(picksAll.length
      ? '看着强的 ' + picksAll.slice(0, 2).map(p => wxName(p.name)).join('、') + ' 全是一字板或高开太多，买不到就不追'
      : '竞价没给出能下手的票，空仓等明天');
  }

  // ── 买不到的（防止手痒） ──
  const noChase = [];
  noExec.slice(0, 3).forEach(p => {
    const gap = wxN(p.gap, 0);
    if (gap >= 9.8) noChase.push(wxName(p.name) + '（一字板）');
    else if (gap >= 7) noChase.push(wxName(p.name) + '（高开' + Math.round(gap) + '%）');
    else noChase.push(wxName(p.name));
  });
  if (noChase.length && doable.length) {
    L.push('');
    L.push('买不到：' + noChase.slice(0, 3).join('、'));
  }

  L.push('');
  L.push('规矩：一字板不追，T+1 当天买次日才能卖，破止损按次日开盘执行');
  L.push('── ' + stamp.slice(0, 5) + ' 定稿 · 我的操作计划，不构成投资建议');

  const effective = canOpen ? nShow : 0;
  return {
    text: L.join('\n'),
    stamp,
    canOpen: effective > 0,
    pickCount: effective,
    title: !canOpen ? '不开仓' : (effective ? '能买 ' + effective + ' 只' : '没有能买的')
  };
}

/** 极简版：抬头 + 结论 + 第一只票的三行，适合直接甩群里 */
function buildWxBrief(r, cyc, opt) {
  const full = buildWxDaily(r, cyc, opt);
  const lines = full.text.split('\n');
  const head = (lines[0] || '').trim();
  const concl = (lines.find(x => /^今天/.test(x)) || '').trim();
  const idx = lines.findIndex(x => /^①/.test(x));
  if (!full.canOpen || idx < 0) return head + '\n' + (concl || '今天不买');
  return [head, concl, lines.slice(idx, idx + 3).join('\n')].filter(Boolean).join('\n');
}

/**
 * 公众号文章版：复盘长文
 * 结构对齐「市场 → 方向 → 观察名单 → 纪律 → 风险提示」，
 * 全篇只写观察与条件，不写「推荐 / 买入评级 / 目标价」，避免合规风险
 */
function buildArtDaily(r, cyc, opt) {
  opt = opt || {};
  const now = opt.now instanceof Date ? opt.now : new Date();
  if (!r || !r.meta) {
    return {
      text: '竞价数据还没取到，文章需要在拿到当日数据后生成。\n\n交易日 9:15 之后点「取当日竞价数据」，9:25 出结果后再来生成。',
      title: '等待竞价数据', stamp: '', wordCount: 0
    };
  }

  const m = r.meta;
  const s = m.sentiment || {};
  const cycM = (cyc && cyc.metrics) || {};
  const prev = cycM.prev || {};
  const dayLabel = wxDateLabel(m.auctionDate) || wxDateLabel(m.baseDate)
    || ((now.getMonth() + 1) + '月' + now.getDate() + '日');

  const picksAll = r.picks || [];
  const doable = picksAll.filter(p => p.buyable).slice(0, 3);
  const noExec = picksAll.filter(p => !p.buyable).slice(0, 4);
  const canOpen = cyc ? wxN(cyc.positionPct, 0) > 5 : true;
  const sectors = (m.sectorRank || []).slice(0, 4);
  const cap = window.PLAIN ? PLAIN.getCap() : 100000;

  const phaseName = cyc ? String(cyc.name).replace(/（.*?）/g, '') : '数据未就绪';
  const title = dayLabel + '复盘：' + phaseName
    + (canOpen ? (doable.length ? '，先看 ' + doable.length + ' 只' : '，没有能下手的') : '，只观察不动手');

  const L = [];
  L.push(title);
  L.push('');

  // 一、市场
  L.push('一、今天的市场');
  const facts = [];
  if (s.limitUp != null) facts.push('涨停 ' + s.limitUp + ' 家' + (prev.limitUp != null ? '（昨天 ' + prev.limitUp + ' 家）' : ''));
  if (s.brokenRate != null) facts.push('炸板率 ' + wxN(s.brokenRate, 0).toFixed(1) + '%');
  if (s.limitDown != null) facts.push('跌停 ' + s.limitDown + ' 家');
  if (s.maxBoards != null) facts.push('最高 ' + s.maxBoards + ' 板');
  if (s.multiBoards != null || prev.multiBoards != null) {
    facts.push('连板 ' + (s.multiBoards != null ? s.multiBoards + ' 家' : '—')
      + (prev.multiBoards != null ? '（昨天 ' + prev.multiBoards + ' 家）' : ''));
  }
  if (facts.length) L.push(facts.join('，') + '。');
  if (cyc) {
    L.push('按周期阶段划分，今天处在「' + phaseName + '」，对应的总仓位是 '
      + (wxN(cyc.positionPct, 0) / 10).toFixed(0) + ' 成。');
    if (cyc.desc) L.push(cyc.desc);
  }
  L.push('');

  // 二、方向
  if (sectors.length) {
    L.push('二、钱往哪里去了');
    L.push('昨天涨停最多的板块：' + sectors.map(x => x.name + ' ' + x.count + ' 家').join('，') + '。');
    L.push(sectors.length >= 3 ? '前几个板块基本是同一批资金在做，所以能连着几天不散。'
      : '板块比较散，还没形成主线，这种时候追热点容易一日游。');
    L.push('');
  }

  // 三、观察名单
  L.push(sectors.length ? '三、明天重点看这几只（只观察，不是推荐）' : '二、明天重点看这几只（只观察，不是推荐）');
  if (!canOpen) {
    L.push('阶段是「' + phaseName + '」，仓位归零，明天不参与任何开新仓的动作。');
    if (picksAll.length) L.push('盘面里比较强的是：' + picksAll.slice(0, 5).map(p => p.name + '（' + p.code + '）').join('、') + '，记下来看它们能不能走成，但不参与。');
  } else if (!doable.length) {
    L.push('竞价没有给出能正常买进去的票，明天不找票。');
    if (picksAll.length) L.push('竞价较强的是 ' + picksAll.slice(0, 4).map(p => p.name).join('、') + '，但都是一字板或者高开太多，买不到就没有意义。');
  } else {
    doable.forEach((p, i) => {
      const pl = window.PLAIN ? PLAIN.item(p, cap) : null;
      L.push((i + 1) + '. ' + p.name + '（' + p.code + '）');
      L.push('   今早竞价 ' + wxN(p.aucPrice, 0).toFixed(2) + '，' + wxGapText(p.gap)
        + (p.amRatio != null ? '，盘前抢单的钱相当于昨天全天的 ' + wxN(p.amRatio, 0).toFixed(1) + '%' : '') + '。');
      const ystatus = p.ystatus === 'limit_up'
        ? (p.lbc > 1 ? p.lbc + ' 连板' : '首板')
        : p.ystatus === 'broken' ? '昨天涨停被砸开' : '昨天没涨停';
      L.push('   它昨天是什么身份：' + ystatus + (p.breakCount ? '，开板 ' + p.breakCount + ' 次' : '') + '。');
      if (pl && pl.zone) {
        L.push('   什么价位可以接：' + (pl.zone.low === pl.zone.high ? pl.zone.low.toFixed(2)
          : pl.zone.low.toFixed(2) + ' 到 ' + pl.zone.high.toFixed(2)) + '，并且分时不能跌破均价线。');
      }
      if (pl && pl.stop) {
        L.push('   什么情况算走坏了：跌破 ' + pl.stop.toFixed(2) + '，或者高开后半小时还回不到均价线上。');
      }
      L.push('');
    });
  }

  if (noExec.length && canOpen) {
    L.push('另外这几只一字板，买不到就不追，写下来防止手痒：'
      + noExec.map(p => p.name + '（' + p.code + '）').join('、') + '。');
    L.push('');
  }

  // 四、纪律
  L.push(canOpen ? (doable.length ? '四、我的纪律' : '三、我的纪律') : '三、我的纪律');
  L.push('· 一字板买不到就不买，不排单、不追价。');
  L.push('· 账户 T+1，买入当天不能卖；止损线是次日开盘执行线。');
  L.push('· 阶段给多少仓位就做多少，不满仓单只，不加杠杆。');
  L.push('· 跌破止损次日开盘无条件走，不给自己找理由。');
  L.push('');

  // 五、风险提示（合规固定段）
  const notice = (window.COMPLIANCE && window.COMPLIANCE.NOTICE_LONG) || [
    '【风险提示】',
    '本文为个人复盘记录，不构成投资建议。文中个股仅为盘面案例，不代表推荐。',
    '股市有风险，交易需谨慎。'
  ].join('\n');
  L.push(notice);

  const text = L.join('\n');
  return {
    text,
    title,
    stamp: String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0'),
    wordCount: text.replace(/\s/g, '').length
  };
}

window.WX = {
  VERSION: WX_VERSION,
  buildDaily: buildWxDaily,
  buildBrief: buildWxBrief,
  buildArticle: buildArtDaily,
  _utils: { wxN, wxPct, wxDateLabel, wxGapText, wxNum, wxPickLines, wxMoney, wxHands }
};
