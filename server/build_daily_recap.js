/**
 * 每日盘后复盘构建器
 * ------------------------------------------------------------------
 * 收盘后（15:30 之后）由 bridge 后台线程或手动接口触发：
 *   1) 读取 data/sentiment-history.json 情绪序列（女王 / 庄主 / 龙行刺三派阶段判定共用）；
 *   2) 读取 data/pool-cache.json 当日涨停 / 炸板 / 涨幅榜快照（龙轩龙接力 / 狙击池）；
 *   3) 在 vm 沙箱内复用三套周期 JS + 龙轩龙 JS，不重复造判定逻辑；
 *   4) 把当日复盘结果落盘 data/daily-recap.json（按日期幂等替换，保留最近 250 个交易日）。
 *
 * 用法：
 *   node server/build_daily_recap.js            # 构建并落盘，打印摘要
 *   node server/build_daily_recap.js --print    # 仅打印完整 JSON，不落盘
 *   node server/build_daily_recap.js --date 20261217
 *
 * 口径说明：阶段判定、仓位、买点/放弃条件全部复用前端既有 JS，本脚本只做
 * 「读落盘数据 → 调判定 → 裁剪成复盘快照 → 再落盘」，不新增任何教材规则。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const RECAP_FILE = path.join(ROOT, 'data', 'daily-recap.json');
const MAX_KEEP = 250;

/* ---------------- 基础工具 ---------------- */

function readJSON(file, fallback) {
  try {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) { /* 落盘损坏时回退到空结构，不阻断主链路 */ }
  return fallback;
}

function num(v) {
  if (v == null || v === '' || isNaN(v)) return null;
  return Number(v);
}

function localDateStr(d) {
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate());
}

/* ---------------- JS 引擎加载（vm 沙箱，与测试同一套路） ---------------- */

function loadJSEnv() {
  const sandbox = {
    console, Math, JSON, Number, String, Array, Object, Date,
    isNaN, isFinite, parseInt, parseFloat, encodeURIComponent, decodeURIComponent
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  ['js/indicators.js', 'js/engine.js', 'js/dragonxuan.js',
   'js/cycle.js', 'js/zz_cycle.js', 'js/lxs_cycle.js'].forEach(f => {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), sandbox, { filename: f });
  });
  return sandbox;
}

/* ---------------- 结果裁剪 ---------------- */

function compactSchool(r) {
  if (!r) return null;
  return {
    school: r.school || null,
    phase: r.phase || 'unknown',
    name: r.name || '—',
    emoji: r.emoji || '',
    season: r.season || '',
    position: r.position || '',
    positionPct: num(r.positionPct),
    posNote: r.posNote || '',
    action: r.action || '',
    desc: r.desc || '',
    reasons: Array.isArray(r.reasons) ? r.reasons : [],
    warnings: Array.isArray(r.warnings) ? r.warnings : [],
    gates: Array.isArray(r.gates) ? r.gates : [],
    nextUpgrade: r.nextUpgrade || '',
    nextDowngrade: r.nextDowngrade || '',
    citation: r.citation || ''
  };
}

/* 四人各按自己教材挑票，落盘在 data/live/auto-track/<date>.json。
   复盘要「分别给出四人的选票」，不能只给一份，所以按 strategy 分组带进记录。 */
const FOUR_ACCOUNTS = [
  { key: 'qn', strategy: 'zqnvwang', name: '周期女王' },
  { key: 'zz', strategy: 'zhuangzhu', name: '庄主' },
  { key: 'lxs', strategy: 'lxs', name: '龙行刺' },
  { key: 'xiaobing', strategy: 'xiaobing', name: '小冰同学' }
];

function readFourPicks(date) {
  const out = { qn: [], zz: [], lxs: [], xiaobing: [] };
  if (!date) return out;
  const obj = readJSON(path.join(ROOT, 'data', 'live', 'auto-track', String(date) + '.json'), null);
  const recs = obj && Array.isArray(obj.records) ? obj.records : [];
  const byStrategy = {};
  FOUR_ACCOUNTS.forEach(a => { byStrategy[a.strategy] = a.key; });
  recs.forEach(r => {
    const key = r && byStrategy[r.strategy];
    if (!key) return;
    out[key].push({
      code: String(r.code || ''),
      name: r.name || '',
      mode: r.mode || '',
      status: r.status || '',
      planLow: num(r.planLow),
      planPrice: num(r.planPrice),
      buyPrice: num(r.buyPrice),
      qty: num(r.qty),
      positionPct: num(r.positionPct),
      closePrice: num(r.closePrice),
      pnlAmount: num(r.pnlAmount),
      pnlPct: num(r.pnlPct),
      closeReason: r.closeReason || '',
      note: r.note || ''
    });
  });
  return out;
}

function compactPlan(plan) {
  if (!plan || typeof plan !== 'object') return plan || null;
  const out = {};
  ['type', 'entry', 'entryPrice', 'trigger', 'target', 'abandon', 'stop', 'stopLoss',
   'breakDown', 'holding', 'position', 'note', 'planType', 'condition'].forEach(k => {
    if (plan[k] != null) out[k] = plan[k];
  });
  return Object.keys(out).length ? out : null;
}

function compactPoolItem(x) {
  if (!x) return null;
  return {
    code: String(x.code || ''),
    name: x.name || '',
    sector: x.sector || '—',
    price: num(x.price),
    changePct: num(x.changePct),
    lbc: num(x.lbc),
    score: num(x.score),
    grade: x.grade || '',
    boardType: x.boardType || '',
    reasons: Array.isArray(x.reasons) ? x.reasons : [],
    risks: Array.isArray(x.risks) ? x.risks : [],
    plan: compactPlan(x.plan)
  };
}

/* ---------------- 市场级结论层 ---------------- */

const VERDICT_PHASE_META = {
  ice: { name: '冰点期', emoji: '🧊' },
  iceRepair: { name: '冰点修复', emoji: '🌱' },
  retreat: { name: '退潮期', emoji: '🟩' }
};

/**
 * 市场级结论：周期定性 + 操作结论 + 修复信号。
 * 判据阈值与 js/cycle.js 保持一致，这里只做「命中核对 / 环比展示」，
 * 不新增任何教材规则；三派分卡仍沿用各自 judge 的既有判定，互不覆盖。
 */
function buildVerdict(base, history, qn) {
  const m = base || {};
  const zt = num(m.limitUp), dt = num(m.limitDown), rate = num(m.brokenRate);
  const prev = history.length >= 2 ? history[history.length - 2] : null;

  // 退潮三选二：涨停 <45、跌停 ≥12、炸板率 >35%，命中 ≥2 才构成退潮
  const hitZt = zt != null && zt > 0 && zt < 45;
  const hitDt = dt != null && dt >= 12;
  const hitRate = rate != null && rate > 35;
  const retreatHits = [hitZt, hitDt, hitRate].filter(Boolean).length;
  const retreatMet = retreatHits >= 2;

  // 冰点：按历史序列重算连续涨停 <50 的天数（落盘 iceStreak 缺字段时兜底）
  let iceStreak = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    const z = num(history[i].limitUp);
    if (z == null || z >= 50) break;
    iceStreak++;
  }
  const iceMet = iceStreak >= 3;

  /* 冰点修复出口（v2.3.92）
     教材口径：冰点里不抄底，但「否极泰来的第一根放量阳线」就是运化探路的买点。
     原实现里 iceMet 一律压 0 成，把三派自己的试错仓位也吃掉了，导致弱月里恒为不开仓。
     这里只补一个出口，不改冰点定义：连续冰点中，环比三项改善（炸板率 / 涨停 / 跌停）满足 ≥2 项，
     且退潮未同时成立（避免自相矛盾），判「冰点修复」，按运化 3 成探路。 */
  const prevRate = num(prev && prev.brokenRate);
  const prevZt = num(prev && prev.limitUp);
  const prevDt = num(prev && prev.limitDown);
  const repairRateDrop = (rate != null && prevRate != null) ? Math.round((prevRate - rate) * 100) / 100 : null;
  const repairZtLift = (zt != null && prevZt != null && prevZt > 0) ? Math.round((zt / prevZt - 1) * 10000) / 100 : null;
  const repairDtDrop = (dt != null && prevDt != null && prevDt > 0) ? Math.round((1 - dt / prevDt) * 10000) / 100 : null;
  const repairHits = [
    repairRateDrop != null && repairRateDrop >= 8,
    repairZtLift != null && repairZtLift >= 25,
    repairDtDrop != null && repairDtDrop >= 40
  ].filter(Boolean).length;
  const repairMet = iceMet && retreatHits <= 1 && repairHits >= 2;

  const qnPhase = qn && qn.phase ? qn.phase : 'unknown';
  const phase = repairMet ? 'iceRepair' : (iceMet ? 'ice' : (retreatMet ? 'retreat' : qnPhase));
  const meta = VERDICT_PHASE_META[phase] || { name: (qn && qn.name) || '阶段不明', emoji: (qn && qn.emoji) || '' };

  const actions = {
    ice: { code: 'no-trade', text: '不开仓（只观察）', pct: 0 },
    iceRepair: { code: 'trial', text: '冰点修复·3 成探路（探成功加，探失败撤）', pct: 30 },
    retreat: { code: 'no-trade', text: '不开仓（休息）', pct: 0 },
    cut: { code: 'no-trade', text: '不开仓（切割观察）', pct: 0 },
    yuwin: { code: 'no-trade', text: '不开仓（余温回避）', pct: 0 },
    unknown: { code: 'no-trade', text: '阶段不明，不做', pct: 0 },
    yunhua: { code: 'trial', text: '轻仓试错（3 成探路）', pct: 30 },
    confirm: { code: 'attack', text: '可按计划出手', pct: 70 }
  };
  const action = actions[phase] || actions.unknown;

  const criteria = [
    { key: 'retreat-zt', label: '退潮 · 涨停 < 45 家', threshold: '<45', actual: zt, hit: hitZt, pct: false },
    { key: 'retreat-dt', label: '退潮 · 跌停 ≥ 12 家', threshold: '≥12', actual: dt, hit: hitDt, pct: false },
    { key: 'retreat-rate', label: '退潮 · 炸板率 > 35%', threshold: '>35%', actual: rate, hit: hitRate, pct: true },
    { key: 'ice-streak', label: '冰点 · 连续 ≥3 日涨停 <50', threshold: '≥3 日', actual: iceStreak, hit: iceMet, pct: false },
    { key: 'ice-repair', label: '冰点修复 · 炸板率降≥8pct / 涨停+25% / 跌停降40%（满足2项）', threshold: '≥2 项', actual: repairHits, hit: repairMet, pct: false }
  ];

  // 修复信号（环比上一交易日；缺字段留 null，前端标 —，不填 0）
  const leader = m.leader || null;
  const recovery = {
    limitDown: { prev: num(prev && prev.limitDown), now: dt },
    maxBoards: { prev: num(prev && prev.maxBoards), now: num(m.maxBoards) },
    leader: leader ? {
      code: leader.code, name: leader.name,
      alive: m.leaderAlive == null ? null : !!m.leaderAlive,
      pct: num(m.leaderPct)
    } : null,
    breadth: { adv: num(m.advCount), dec: num(m.decCount) }
  };

  const notes = [];
  if (recovery.limitDown.prev != null && recovery.limitDown.now != null && recovery.limitDown.now < recovery.limitDown.prev) {
    notes.push(`跌停收敛 ${recovery.limitDown.prev}→${recovery.limitDown.now}`);
  }
  if (recovery.maxBoards.prev != null && recovery.maxBoards.now != null && recovery.maxBoards.now > recovery.maxBoards.prev) {
    notes.push(`最高板 ${recovery.maxBoards.prev}→${recovery.maxBoards.now} 板`);
  }
  if (recovery.leader) {
    const L = recovery.leader;
    if (L.alive === true) notes.push(`领涨 ${L.name} 存活${L.pct != null ? `（${L.pct}%）` : ''}`);
    else if (L.alive === false) notes.push(`领涨 ${L.name} 未存活${L.pct != null ? `（${L.pct}%）` : ''}`);
  }
  if (recovery.breadth.adv != null && recovery.breadth.dec != null) {
    notes.push(`上涨 ${recovery.breadth.adv} / 下跌 ${recovery.breadth.dec}`);
  }

  const playbooks = {
    ice: '冰点里不抄底，等否极泰来的第一根放量阳线再谈出手。',
    iceRepair: '冰点后第一根放量修复阳线：先 3 成探路，站稳再加，跌回破位立刻撤。',
    retreat: '退潮期直接休息，秋冬不出门打猎。',
    cut: '切割期等新标杆自己走出来，不接飞刀。',
    yuwin: '余温期日内繁华、有今天没明天，回避。',
    unknown: '阶段不明，看不懂不做，等信号清晰。',
    yunhua: '运化阶段只给 3 成探路，探成功再加，探失败就撤。',
    confirm: '阵型成型，按计划分批出手，跌破纪律线立刻撤。'
  };

  // 口径并存说明：女王卡按落盘记录判定，结论层按序列重算冰点计数，不一致时如实标注
  let caliberNote = '';
  if (phase === 'ice' && qnPhase !== 'ice') {
    caliberNote = `女王阶段卡按落盘记录判定为「${(qn && qn.name) || qnPhase}」；本结论层按历史序列重算连续冰点计数，两套口径并存。`;
  } else if (phase === 'iceRepair') {
    caliberNote = `女王阶段卡判「${(qn && qn.name) || qnPhase}」；本结论层识别为冰点修复（修复读数 ${repairHits}/3），按运化 3 成探路出手。`;
  }

  return {
    action: action.code,
    actionText: action.text,
    actionPct: action.pct,
    phase,
    phaseName: meta.name,
    phaseEmoji: meta.emoji,
    criteria,
    retreat: {
      hits: retreatHits, needed: 2, met: retreatMet,
      text: retreatMet ? `退潮三选二命中 ${retreatHits} 项，构成退潮` : `退潮三选二仅命中 ${retreatHits} 项，不构成退潮`
    },
    ice: {
      streak: iceStreak, met: iceMet,
      text: iceMet ? `连续 ${iceStreak} 个交易日涨停不足 50 家，命中冰点` : '未达到连续 3 日冰点标准'
    },
    repair: {
      hits: repairHits, needed: 2, met: repairMet,
      rateDrop: repairRateDrop, ztLift: repairZtLift, dtDrop: repairDtDrop,
      text: !iceMet ? '未处于连续冰点，无需修复判定'
        : (repairMet
          ? `冰点第 ${iceStreak} 日出现放量修复：炸板率 ${prevRate}%→${rate}%（降 ${repairRateDrop}pct）、涨停 ${prevZt}→${zt}（${repairZtLift > 0 ? '+' : ''}${repairZtLift}%）、跌停 ${prevDt}→${dt}，3 项命中 ${repairHits} 项`
          : `冰点第 ${iceStreak} 日修复读数不足（${repairHits}/2），继续空仓等待`)
    },
    recovery,
    notes,
    playbook: playbooks[phase] || playbooks.unknown,
    caliberNote
  };
}

/* ---------------- 复盘记录构建 ---------------- */

function build(opts) {
  opts = opts || {};
  const env = loadJSEnv();

  const hist = (readJSON(path.join(ROOT, 'data', 'sentiment-history.json'), {}) || {}).history || [];
  const history = hist.filter(h => h && h.date);
  const base = history[history.length - 1] || null;

  // 池来源优先级（2026-12-22 修）：归档重建池 > 实时缓存（且须与当日情绪一致）> null。
  // 背景：pool-cache.json 是采集器实时缓存，收盘抓取失真时只留 37/86 只，
  // 直接拿来重算十日追龙会让复盘展示「涨停 37 家」与市场层「86 家」自相矛盾。
  let pool = null;
  const poolDate = base && base.date ? String(base.date) : null;
  if (poolDate) {
    const arch = readJSON(path.join(ROOT, 'data', 'live', 'pool_archive', poolDate + '.json'), null);
    if (arch && Array.isArray(arch.zt) && arch.zt.length) pool = arch;
  }
  if (!pool) {
    const cached = readJSON(path.join(ROOT, 'data', 'pool-cache.json'), null);
    const cDate = cached && ((cached.sentiment && cached.sentiment.date) || cached.date);
    const cZt = cached && Array.isArray(cached.zt) ? cached.zt.length : 0;
    const expectZt = base && base.limitUp != null ? Number(base.limitUp) : null;
    const sameDay = !cDate || !poolDate || String(cDate) === poolDate;
    // 允许 20% 口径差（东财只算真正封板、情绪口径可能含曾封板），超过即视为残缺
    const enough = expectZt == null || expectZt <= 0 || cZt >= expectZt * 0.8;
    if (cached && sameDay && enough) pool = cached;
  }

  let marketCtx = null;
  const snap = readJSON(path.join(ROOT, 'data', 'market-snapshot.json'), null);
  if (snap && env.ENGINE && typeof env.ENGINE.analyzeMarket === 'function') {
    try { marketCtx = env.ENGINE.analyzeMarket(snap); } catch (e) { marketCtx = null; }
  }
  // 盘前重建复盘时 market-snapshot 还是昨日残留/O 点快照，指数均值与热门板块不可信，
  // 回看历史日期时一律不喂实时快照，只保留池内事实（judgeState 缺 marketCtx 照常判定）。
  const _today = localDateStr(new Date());
  const _rcDate = (opts.date && String(opts.date)) || (base && base.date) || '';
  if (!_rcDate || String(_rcDate) !== _today) marketCtx = null;

  const qn = base && env.CYCLE ? env.CYCLE.judgeCycle(base, history, {}) : null;
  const zz = base && env.ZZ_CYCLE ? env.ZZ_CYCLE.judgeZZCycle(base, history, {}) : null;
  const lxs = base && env.LXS_CYCLE ? env.LXS_CYCLE.judgeLXSCycle(base, history, {}) : null;

  let watch = null;
  if (pool && env.DRAGON && typeof env.DRAGON.buildDragonPool === 'function') {
    const pr = env.DRAGON.buildDragonPool(pool, marketCtx);
    watch = {
      state: pr.state || null,
      cash: pr.cash || null,
      counts: pr.counts || null,
      excluded: pr.excluded || null,
      warnings: Array.isArray(pr.warnings) ? pr.warnings : [],
      relay: (pr.relay || []).map(compactPoolItem).filter(Boolean),
      relayWatch: (pr.relayWatch || []).map(compactPoolItem).filter(Boolean),
      sniper: (pr.sniper || []).map(compactPoolItem).filter(Boolean)
    };
  }

  const verdict = buildVerdict(base, history, qn);

  const m = base || {};
  const market = {
    date: m.date || opts.date || localDateStr(new Date()),
    limitUp: num(m.limitUp), broken: num(m.broken), limitDown: num(m.limitDown),
    brokenRate: num(m.brokenRate),
    maxBoards: num(m.maxBoards), multiBoards: num(m.multiBoards),
    firstBoard: num(m.firstBoard), highBoard: num(m.highBoard),
    sealRatio: num(m.sealRatio), oneWord: num(m.oneWord),
    skyGround: num(m.skyGround), earthSky: num(m.earthSky), bigLoss: num(m.bigLoss),
    indexPct: num(m.indexPct), marketAmount: num(m.marketAmount),
    advCount: num(m.advCount), decCount: num(m.decCount), flatCount: num(m.flatCount),
    breadthTotal: num(m.breadthTotal),
    leader: m.leader || null, leaders: Array.isArray(m.leaders) ? m.leaders : null,
    leaderAlive: m.leaderAlive == null ? null : !!m.leaderAlive,
    leaderOverlap: num(m.leaderOverlap), leaderPct: num(m.leaderPct),
    nextPremium: num(m.nextPremium), nextPromote: num(m.nextPromote),
    nextGapUpRate: num(m.nextGapUpRate), leaderNextGap: num(m.leaderNextGap),
    sectorTop: Array.isArray(m.sectorTop) ? m.sectorTop : null,
    conceptTop: Array.isArray(m.conceptTop) ? m.conceptTop : null,
    source: m.source || null
  };

  return {
    date: market.date,
    generatedAt: new Date().toISOString(),
    market,
    verdict,
    schools: { qn: compactSchool(qn), zz: compactSchool(zz), lxs: compactSchool(lxs) },
    fourPicks: readFourPicks(market.date),
    watch,
    disclaimer: '以上为规则化计算结果，基于当日收盘公开数据，不构成投资建议、不承诺收益。打板是高风险交易，请用可承受亏损的资金并按纪律止损。'
  };
}

/* ---------------- 落盘（按日期幂等替换） ---------------- */

function persist(record, file) {
  const target = file || RECAP_FILE;
  const db = readJSON(target, { history: [] }) || {};
  let arr = Array.isArray(db.history) ? db.history : [];
  arr = arr.filter(x => x && x.date !== record.date);
  arr.push(record);
  arr.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  if (arr.length > MAX_KEEP) arr = arr.slice(-MAX_KEEP);
  const tmp = target + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ history: arr }, null, 1), 'utf8');
  fs.copyFileSync(tmp, target); // Windows 下 renameSync 覆盖已有文件会失败，先复制再删临时
  try { fs.unlinkSync(tmp); } catch (e) {}
  return arr;
}

/* ---------------- CLI 入口 ---------------- */

if (require.main === module) {
  const args = process.argv.slice(2);
  const printOnly = args.includes('--print');
  const di = args.indexOf('--date');
  const dateArg = di >= 0 ? args[di + 1] : null;

  /* v2.3.99：只补 fourPicks，不重建整条。
     原因：--date 重建虽能跑，但 build() 里 base 仍取情绪序列最后一条，
     且 relay/观察名单依赖 pool-cache（过期就取不到），整体重建会把历史条目洗空。
     本模式只给缺 fourPicks 的日期补选票字段，其余内容一律不动。 */
  if (args.includes('--backfill-picks') || args.includes('--refresh-picks')) {
    /* --backfill-picks：只给缺 fourPicks 的日期补；
       --refresh-picks ：对所有日期按当日 auto-track 记录重算并覆盖
                        （v2.3.104 起 fourPicks 增带 positionPct/closePrice/pnlAmount/pnlPct，
                         历史条目必须重算才能在页面上显示盈亏）。 */
    const force = args.includes('--refresh-picks');
    const store = readJSON(RECAP_FILE, {}) || {};
    const all = Array.isArray(store.history) ? store.history : [];
    let filled = 0, empty = 0, skipped = 0;
    all.forEach(rec => {
      if (!rec || !rec.date) return;
      if (rec.fourPicks && !force) { skipped += 1; return; }
      const fp = readFourPicks(rec.date);
      const n = ['qn', 'zz', 'lxs', 'xiaobing'].reduce((s, k) => s + ((fp[k] || []).length), 0);
      rec.fourPicks = fp;
      if (n) filled += 1; else empty += 1;
    });
    store.history = all;
    const tmp = RECAP_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(store, null, 1), 'utf8');
    fs.copyFileSync(tmp, RECAP_FILE);
    try { fs.unlinkSync(tmp); } catch (e) {}
    console.log('[补选票] 有票 %d 日、无票 %d 日、已有跳过 %d 日，共 %d 日', filled, empty, skipped, all.length);
    process.exit(0);
  }

  const record = build({ date: dateArg });
  let dates = [];
  if (!printOnly) {
    /* v2.3.88 守卫：复盘日期取自情绪序列最后一条。若今天早已收盘而最后一条不是今天，
       说明「当日情绪没落盘」——这轮写入的是旧日期（2026-12-21 就是这样只有 1217/1218）。
       不阻止写入（--date 补历史仍需可用），但必须喊出来，否则永远查不到断点。 */
    const _now = new Date();
    const _ymd = String(_now.getFullYear())
      + String(_now.getMonth() + 1).padStart(2, '0')
      + String(_now.getDate()).padStart(2, '0');
    if (!dateArg && record.date !== _ymd && _now.getHours() >= 15) {
      console.warn('[复盘] 警告：情绪序列最后一条是 %s，不是今天 %s —— 今日情绪疑似未落盘，本轮写的是旧日期',
        record.date, _ymd);
    }
    dates = persist(record).map(x => x.date);
  }

  if (printOnly) {
    console.log(JSON.stringify(record, null, 1));
  } else {
    const s = record.schools || {};
    const w = record.watch || {};
    console.log('[复盘] %s 落盘完成：女王 %s / 庄主 %s / 龙行刺 %s；接力 %d 只、狙击 %d 只、观察名单 %d 只（累计历史 %d 日）',
      record.date,
      (s.qn && s.qn.name) || '—', (s.zz && s.zz.name) || '—', (s.lxs && s.lxs.name) || '—',
      (w.relay || []).length, (w.sniper || []).length,
      (w.relayWatch || []).length, dates.length);
  }
}

if (typeof module === 'object' && module.exports) {
  module.exports = { build, persist, compactSchool, compactPoolItem, buildVerdict, RECAP_FILE };
}
