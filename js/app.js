/**
 * 小冰第一步 - 主应用
 * 数据：data/market-snapshot.json（真实行情快照）
 * 自选股：localStorage 持久化
 */

const STORAGE_KEY = 'stock_workbench_watchlist_v1';
const DEFAULT_WATCHLIST = ['300308', '300502', '300394', '300476', '601899', '603893', '600519', '300750'];

const state = {
  snapshot: null,
  analyses: [],
  marketCtx: null,
  recommendations: [],
  watchlist: [],
  tenDayRank: null,   // 十日追龙：主板10日涨幅榜前30（唯一自选口径）
  activeView: 'today',
  selectedCode: null,
  sortField: 'score',
  sortDir: 'desc',
  filterRisk: 'all',
  filterSignal: 'all',
  search: '',
  charts: {},
  // 新增
  rules: null,
  screening: [],
  realtimeQuotes: {},
  mode: 'standalone',   // standalone | tdx | float
  candidatesSort: 'score',
  candidatesSearch: '',
  tdxItems: [],
  tdxSources: [],
  tdxPending: [],
  tacticsLib: null,
  tacticsResult: null,
  holdings: [],
  portfolioResult: null,
  editingHoldingCode: null,
  execCollapsed: {},
  lhb: {},              // code -> 龙虎榜结构（教材五条检查）
  lhbLoading: false,
  btDragon: null,       // 接力打板回测结果（用于页面警示）
  btDaily: [],          // 竞价回测逐日（近 30 日表现）
  btSentiment: {},      // 不同情绪档位的历史胜率（结合当前行情）
  btT1: null,           // T+1 账户口径回测基准（实盘对照只能用它，T+0 版会高估）
  // 龙轩龙战法
  dragonData: null,
  dragonResult: null,
  dragonLoading: false,
  dragonError: null,
  // 周期阶段机（周期女王体系）
  cycleData: null,
  cycleResult: null,
  zzResult: null,
  lxsResult: null,
  cycleLoading: false,
  cycleError: null,
  // 盘后复盘（落盘快照，可翻看历史交易日）
  recap: { dates: [], current: null, recap: null, loading: false, error: null, selected: null },
  phaseBack: null,
  // 9:25 竞价博弈
  auctionData: null,
  auctionResult: null,
  wxText: '',
  // 复盘发布
  pubTab: 'group',
  pubGroup: '',
  pubArticle: '',
  pubGroupEdited: false,
  pubArticleEdited: false,
  auctionLoading: false,
  auctionError: null,
  auctionTab: 'auction',
  auctionTimer: null,
  // 实盘跟踪（后台采集器写的日志）
  live: null,
  liveLoading: false,
  liveError: null,
  // 今日买点（交易时那一个页面）
  today: {
    result: null,          // AUCTION.build 结果
    data: null,            // /api/auction 原始数据（判断数据日期用）
    quotes: {},            // code -> 实时报价
    quoteAt: null,         // 报价时间
    loading: false,
    error: null,
    updatedAt: null,       // 上次成功取数时间
    timer: null,           // 心跳计时器
    lastAuc: 0,            // 上次取竞价的时间戳（ms）
    lastQuote: 0,          // 上次取报价的时间戳（ms）
    blocks: null,          // /api/blocks 同花顺官方板块判读结果
    blocksLoading: false,
    blocksAt: 0,           // 上次取板块判读的时间戳（ms）
    tick: 0                // 秒计数器（时钟用）
  },
  // 早盘触发式观察清单：服务端落记录（含 9:25 竞价锁单快照 lock），状态按实时现价每次重算
  morning: {
    date: null, recs: [], watches: [], lock: null, syncedKey: null, error: null, loading: false, locking: false
  },
  // 小冰实盘：10 万本金模拟交易账本（9:30 起，T+1）
  papersim: {
    data: null, loading: false, error: null, lastLoad: 0, timer: null,
    reflections: {}  // 错题本手动反思：{ "code|buyDate": "反思文字" }，存 localStorage
  },
  // 置顶「今日建议买入」表格：当前展开看依据的股票代码
  buyTable: { toggled: {} },   // 今日建议买入表：S级默认展开/A级默认折叠，toggled 记录手动切换过的票 {code: 是否展开}
  // 自选股补数据（快照池外的股票）
  watchFill: { loading: false, done: [], failed: [] },
  // 尾盘扫板（14:00 后那一个页面）
  tail: {
    data: null,
    loading: false,
    error: null,
    lastLoad: 0,
    timer: null
  },
  // 我的持仓·盘中实时监控定时器（30 秒一轮，只在持仓页跑）
  holdTimer: null,
  // 做T胜率统计缓存 {code: {data, at}}
  tstats: {}
};

// URL 参数决定运行模式
function detectMode() {
  const p = new URLSearchParams(location.search);
  if (p.get('mode') === 'float') return 'float';
  if (p.get('mode') === 'tdx') return 'tdx';
  return 'standalone';
}

/** ?view=live 直接打开某个页面（方便收藏成书签、或从别的程序跳过来） */
function applyViewParam() {
  const v = new URLSearchParams(location.search).get('view');
  if (!v) return;
  const el = document.querySelector('.nav-item[data-view="' + v + '"]');
  if (!el) return;
  state.activeView = v;
  if (v !== 'portfolio') stopHoldingTick();
  const more = el.closest('.nav-more');
  if (more) more.open = true;
  document.querySelectorAll('.nav-item').forEach(x => x.classList.toggle('active', x === el));
}

/* ============ 初始化 ============ */

async function init() {
  loadPhaseBack(); // 同阶段历史表，非阻塞
  try {
    const resp = await fetch('data/market-snapshot.json?t=' + Date.now());
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    state.snapshot = await resp.json();
  } catch (e) {
    document.querySelector('.main').innerHTML =
      `<div class="error-box"><h2>数据加载失败</h2><p>${e.message}</p><p>请确保通过本地HTTP服务打开（而非双击HTML），且 data/market-snapshot.json 存在。</p></div>`;
    return;
  }

  const saved = localStorage.getItem(STORAGE_KEY);
  state.watchlist = saved ? JSON.parse(saved) : [...DEFAULT_WATCHLIST];

  state.mode = detectMode();
  applyViewParam();
  state.rules = RULES.loadRules();

  // ⚠ 持仓必须在「并入自选」之前加载好：旧代码把这段放在后面，
  // 导致 state.holdings 还是 undefined，持仓股从未进自选，实时行情永远取不到。
  state.holdings = PORTFOLIO.loadHoldings();

  // 服务端账本优先：持仓是「每天收盘后报给助手、由助手更新」的账本，
  // 服务端有账本就以它为准（覆盖本地缓存），没有才用本地/默认值并上传初始化。
  let remoteHoldings = null;
  try { remoteHoldings = await PORTFOLIO.loadHoldingsRemote(); } catch (e) { remoteHoldings = null; }
  if (remoteHoldings !== null) {
    state.holdings = remoteHoldings;
    PORTFOLIO.saveHoldingsLocal(state.holdings);
  }
  // 持仓跟踪面板先渲染（不依赖竞价数据，早一点让用户看到「买了的票怎么办」）
  else {
    // 一次性补齐默认持仓（仅首次运行该版本时，把缺失的默认票补进来；标记写入后不再补，
    // 用户主动删除的持仓不会被重新加回）。用于新持仓入账而不覆盖浏览器里已有的持仓。
    try {
      const MIG_KEY = 'stock_workbench_holdings_migrate_20261126';
      if (!localStorage.getItem(MIG_KEY)) {
        const have = new Set(state.holdings.map(h => String(h.code)));
        let added = false;
        for (const d of PORTFOLIO.DEFAULT_HOLDINGS) {
          if (!have.has(String(d.code))) {
            state.holdings.push(JSON.parse(JSON.stringify(d)));
            added = true;
          }
        }
        if (added) PORTFOLIO.saveHoldingsLocal(state.holdings);
        localStorage.setItem(MIG_KEY, '1');
      }
    } catch (e) { /* 补齐失败不影响主流程 */ }
    // 首次把本地账本落到服务端，之后以服务端为唯一真源
    if (state.holdings.length) PORTFOLIO.pushHoldings(state.holdings);
  }
  // 持仓跟踪面板先渲染（不依赖竞价数据，早一点让用户看到「买了的票怎么办」）
  try { if (typeof renderTrackPanel === 'function') renderTrackPanel(); } catch (e) { /* ignore */ }

  // 十日追龙：自选标的限定为「A股主板10日涨幅榜前30」，覆盖浏览器旧自选。
  // 榜单由 server/fetch_ten_day_rank.py 用真实日K生成，不是手工挑票。
  await loadTenDayRank();

  // 持仓股自动纳入自选：确保「昨日买入·今日操作」页的实时行情能刷到持仓股
  // （/api/quotes 只覆盖快照池 + 传入的 codes，不认 self watchlist 之外的票）
  try {
    const heldCodes = (state.holdings || []).map(h => String(h.code)).filter(Boolean);
    if (heldCodes.length) {
      const merged = [...new Set([...state.watchlist, ...heldCodes])];
      if (merged.length !== state.watchlist.length) {
        state.watchlist = merged;
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state.watchlist));
      }
    }
  } catch (e) { /* 忽略 */ }

  // 加载战法库（结构化规则来自文件夹内战法文档）
  try {
    const tResp = await fetch('data/tactics-library.json?t=' + Date.now());
    if (tResp.ok) state.tacticsLib = await tResp.json();
  } catch (e) { console.warn('战法库加载失败', e); }

  // 主战法要按「近一个月表现 + 当前行情」选，这里取逐日回测与情绪分档
  try {
    const bResp = await fetch('data/auction-backtest-result.json?t=' + Date.now());
    if (bResp.ok) {
      const bj = await bResp.json();
      state.btDaily = bj.dailyEquity || [];
      state.btSentiment = bj.bySentiment || {};
    }
  } catch (e) { console.warn('回测逐日数据加载失败', e); }

  // T+1 账户口径基准：实盘是「次日开盘卖」，旧 T+0 基准会高估期望，只能用它对照
  try {
    const t1Resp = await fetch('data/auction-backtest-t1-result.json?t=' + Date.now());
    if (t1Resp.ok) state.btT1 = await t1Resp.json();
  } catch (e) { console.warn('T+1 回测基准加载失败', e); }

  rebuild();
  bindEvents();
  bindViewJump();
  setupRealtime();
  showAppVersion();
  setupFloatWindow();
  render();

  // 短线池数据来自数据服务，异步加载不阻塞首屏
  loadDragonPool();
  // 周期阶段机（近 40 日情绪序列，判断处在轮回哪一段）
  loadCycle();
  // 今日买点：进页面就取一次（默认首页就是它），之后按交易时段节奏自动刷新。
  // 竞价窗口内 loadToday() 已经包含 /api/auction，不再单独预取，避免同一个接口取两次。
  startTodayLoop();
  startStageLoop();
  startMarketLoop();
  startTailLoop();
  if (state.activeView === 'today' || state.activeView === 'dashboard') loadToday();
  if (state.activeView === 'tailboard') loadTailboard();
  // 自选股里不在快照池的股票，补行情与日K，否则页面上看不到
  fillWatchlistData();
  // 持仓股单独兜底拉一次现价（不依赖自选是否同步成功）
  ensureHoldingQuotes();

  // 通过 URL 指定股票：?code=300308 直接打开详情
  const focusCode = new URLSearchParams(location.search).get('code');
  if (focusCode && state.analyses.find(a => a.code === focusCode)) {
    setTimeout(() => openDetail(focusCode), 400);
  }
}

function rebuild() {
  state.marketCtx = ENGINE.analyzeMarket(state.snapshot);
  state.analyses = state.snapshot.stocks
    .filter(s => s.kline && s.kline.length >= 30)
    .map(s => ENGINE.analyzeStock(s, state.marketCtx));
  state.recommendations = ENGINE.buildRecommendations(state.analyses, state.marketCtx, 8);
  runScreening();
  runTactics();
  runPortfolio();
}

/** 运行持仓分析 */
function runPortfolio() {
  if (!window.PORTFOLIO) return;
  state.portfolioResult = PORTFOLIO.analyzePortfolio(
    state.holdings, state.snapshot, state.realtimeQuotes,
    state.tacticsLib, state.analyses,
    { totalCapital: (window.PLAIN && PLAIN.getCap) ? PLAIN.getCap() : null }
  );
  loadLhbForHoldings();
}

/**
 * 持仓行情兜底：只给「还没有现价」的持仓股单独拉一次。
 * 全量刷新走的是快照池 + 自选，若自选同步失败（或用户清过缓存），持仓会一直空着，
 * 页面上就成了「现价 —、市值 —、盈亏 —」——这里主动补一刀，拿不到就静默。
 */
let _holdingQuoteAt = 0;
async function ensureHoldingQuotes() {
  const codes = (state.holdings || []).map(h => String(h.code)).filter(Boolean);
  if (!codes.length) return;
  const quotes = state.realtimeQuotes || {};
  const missing = codes.filter(c => !quotes[c] || quotes[c].price == null);
  if (!missing.length) return;
  const now = Date.now();
  if (now - _holdingQuoteAt < 20000) return;   // 20 秒节流，别把接口打爆
  _holdingQuoteAt = now;
  try {
    const r = await fetch('api/quotes?codes=' + encodeURIComponent(missing.join(',')) + '&t=' + Date.now());
    const j = await r.json();
    if (!j.ok || !j.data) return;
    const merged = Object.assign({}, state.realtimeQuotes || {});
    let changed = false;
    Object.keys(j.data).forEach(c => {
      const q = j.data[c];
      if (q && q.price != null) { merged[c] = q; changed = true; }
    });
    if (!changed) return;
    state.realtimeQuotes = merged;
    runPortfolio();
    render();
  } catch (e) { /* 静默：行情拿不到时页面要显示「待行情」，不能崩 */ }
}

/**
 * 拉取持仓的当日龙虎榜（教材《龙虎榜游资掘金》五条检查）。
 * 只对有持仓、且当日可能上榜的股票发起请求，失败静默降级。
 */
async function loadLhbForHoldings() {
  if (state.lhbLoading) return;
  const codes = (state.holdings || []).map(h => h.code)
    .filter(c => c && !state.lhb[c]);   // 已取过的不重复请求
  if (!codes.length) return;
  state.lhbLoading = true;
  const day = ((state.snapshot && state.snapshot.meta && state.snapshot.meta.tradeDate) || '')
    .replace(/-/g, '');
  try {
    await Promise.all(codes.map(async code => {
      // 先看当天，没有再看最近 5 个交易日内的上榜记录
      const urls = [`api/lhb?code=${code}&t=${Date.now()}`];
      if (day) urls.unshift(`api/lhb?code=${code}&date=${day}&t=${Date.now()}`);
      for (const u of urls) {
        try {
          const r = await fetch(u);
          const j = await r.json();
          if (j.ok && j.data && j.data.listed) { state.lhb[code] = j.data; return; }
          if (j.ok && j.data) state.lhb[code] = j.data;
        } catch (e) { /* 忽略，继续尝试下一个 */ }
      }
    }));
  } finally {
    state.lhbLoading = false;
    if (state.activeView === 'portfolio') render();
  }
}

/** 运行战法辅助评估（主板筛选 + 交易计划） */
function runTactics() {
  if (!state.tacticsLib || !window.TACTICS) return;
  try {
    state.tacticsResult = TACTICS.screenMainBoard(state.snapshot, state.tacticsLib);
  } catch (e) {
    console.error('战法评估失败', e);
  }
}

/** 运行选股（应用规则 + 实时行情） */
function runScreening() {
  const byId = Object.fromEntries(state.snapshot.stocks.map(s => [s.code, s]));
  state.screening = RULES.runScreening(state.analyses, byId, state.marketCtx, state.rules, state.realtimeQuotes);
}

/** 设置实时刷新与回调 */
function setupRealtime() {
  // 先注入代码供给函数再 init：init 内部会立刻 refresh 一次，
  // 晚一步注入就又变成「只拉快照池」，持仓股照样没价。
  REALTIME.setCodeProvider(() => [...new Set([
    ...(state.watchlist || []),
    ...(state.holdings || []).map(h => String(h.code))
  ])].filter(Boolean).join(','));

  REALTIME.init(state.rules);

  REALTIME.on('status', renderRefreshStatus);
  REALTIME.on('quotes', ({ quotes, manual }) => {
    state.realtimeQuotes = quotes;
    runScreening();
    runPortfolio();
    render();
    refreshDetailPrereq();   // 盘中报价一变，教材四前提立即重算，不等用户手动核对
    // 兜底：自选同步失败、或接口只回了部分票时，持仓仍可能缺价，单独补一次
    ensureHoldingQuotes();
    if (manual) showToast('行情已刷新');
  });
  REALTIME.on('error', ({ message }) => showToast('刷新失败：' + message));
  REALTIME.on('tdxWatchlist', ({ items, sources, tdxRunning }) => {
    state.tdxItems = items || [];
    state.tdxSources = sources || [];
    updateTdxInfo();
    // 十日追龙口径固定为榜单前30，通达信自选不再覆盖或塞票
    if (state.tenDayRank) { state.tdxPending = []; return; }
    // 记录"通达信有、工作台还没有"的差异，页面上给一键导入，避免静默塞一堆股票
    const codes = (items || []).map(x => x.code).filter(Boolean);
    state.tdxPending = codes.filter(c => !state.watchlist.includes(c));
    if (!state.watchlist.length && codes.length) {
      state.watchlist = [...new Set(codes)];
      state.tdxPending = [];
      saveWatchlist();
      fillWatchlistData();
      render();
    }
    // tdx模式下自动导入自选股
    if (state.mode === 'tdx' && state.tdxItems.length) {
      state.watchlist = [...new Set(state.tdxItems.map(x => x.code))];
      saveWatchlist();
      render();
    }
  });
}

function updateTdxInfo() {
  const el = document.getElementById('tdxInfo');
  if (!el) return;
  const srcs = (state.tdxSources || []).map(s => `${s.file} ${s.count}只`).join(' / ');
  el.textContent = `已读取通达信自选股 ${state.tdxItems.length} 只${srcs ? '（' + srcs + '）' : ''}`;
}

function renderRefreshStatus() {
  const s = REALTIME.status;
  const rsText = document.getElementById('rsText');
  const rsCount = document.getElementById('rsCount');
  const dot = document.getElementById('statusDot');
  const fbStatus = document.getElementById('fbStatus');
  if (!rsText) return;

  const labels = {
    loading: '↻ 正在刷新…',
    ok: '● 实时已连接',
    error: '✕ 刷新失败',
    offline: '○ 服务离线（用快照）',
    idle: '○ 自动刷新关闭'
  };
  let label = labels[s.state] || s.state;
  // Phase 2：行情源透明化。腾讯主通道不显示后缀；备用/缓存必须让人看见。
  if (s.state === 'ok') {
    if (s.quoteStale) label = '● 实时已连接 · 缓存旧值';
    else if (s.quoteSource && s.quoteSource !== 'tencent' && s.quoteSource !== 'unknown') {
      label = '● 实时已连接 · ' + s.quoteSource.replace('tencent+eastmoney', '东财备用');
    }
  }
  rsText.textContent = label;
  rsText.className = 'rs-text st-' + s.state;
  rsCount.textContent = s.countdown > 0 ? `${s.countdown}s` : '';
  if (dot) dot.className = 'dot ' + (s.quoteStale ? 'st-error' : 'st-' + s.state);
  if (fbStatus) fbStatus.textContent = s.state === 'ok'
    ? `实时 ${new Date(s.lastSuccess).toLocaleTimeString('zh-CN', { hour12: false })}`
    : labels[s.state];

  if (s.error) rsText.title = s.error;
  else if (s.quoteMeta) {
    rsText.title = '行情源：' + (s.quoteMeta.source || '—')
      + (s.quoteMeta.latencyMs != null ? ' · ' + s.quoteMeta.latencyMs + 'ms' : '')
      + (s.quoteMeta.stale ? '（缓存旧值，非实时）' : '');
  }

  renderHealthChip();
}

const EOD_STEP_LABELS = { klineRaw: '日K', tenDayRank: '十日榜', minute5: '5分钟K', poolSnapshot: '池快照' };

// 采集器 + EOD 四步健康上屏：默认只给一个紧凑芯片，悬停看每步明细
function renderHealthChip() {
  const chip = document.getElementById('healthChip');
  if (!chip) return;
  const dh = (REALTIME.status && REALTIME.status.dataHealth) || null;
  if (!dh) { chip.style.display = 'none'; return; }
  chip.style.display = 'inline-flex';
  const dot = document.getElementById('hcDot');
  const text = document.getElementById('hcText');

  const col = dh.collector || {};
  const collectorOk = !!(col.running && col.status === 'ok');
  const eod = dh.eod || {};
  const stepKeys = Object.keys(eod);
  const eodOk = stepKeys.length ? stepKeys.every(k => eod[k] && eod[k].ok) : null;

  let cls, label;
  if (!collectorOk) { cls = 'bad'; label = '采集器异常'; }
  else if (eodOk === false) { cls = 'bad'; label = 'EOD 异常'; }
  else if (eodOk === null) { cls = 'ok'; label = '采集正常'; }
  else { cls = 'ok'; label = '数据正常'; }
  dot.className = 'hc-dot ' + cls;
  text.textContent = label;

  const lines = [];
  lines.push('采集器：' + (collectorOk
    ? '正常（PID ' + (col.pid || '—') + ' · 心跳 ' + (col.lastHeartbeat || '—') + '）'
    : '异常/离线'));
  if (stepKeys.length) {
    lines.push('EOD（' + (eod[stepKeys[0]].date || '') + '）：');
    stepKeys.forEach(k => {
      const e = eod[k] || {};
      lines.push('  ' + (EOD_STEP_LABELS[k] || k) + '：' + (e.ok ? '✓' : '✕') + (e.msg ? ' ' + e.msg : ''));
    });
  } else {
    lines.push('EOD：今日批量任务尚未运行');
  }
  const wd = dh.watchdog || {};
  if (wd.checks != null) lines.push('看门狗：检查 ' + wd.checks + ' · 拉起 ' + (wd.spawns || 0));
  chip.title = lines.join('\n');
}

function saveWatchlist() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state.watchlist));
}

/** 十日追龙：从服务端生成的真实榜单加载前30只，作为唯一自选口径 */
async function loadTenDayRank(notify) {
  try {
    const resp = await fetch('data/live/ten_day_rank.json?t=' + Date.now());
    if (!resp.ok) return false;
    const d = await resp.json();
    const codes = (d.top30 || []).map(x => String(x.code)).filter(Boolean);
    if (!codes.length) return false;
    state.tenDayRank = d;
    state.watchlist = codes;
    saveWatchlist();
    if (notify) showToast(`十日追龙：已载入 ${d.tradeDate} 榜单前30`);
    return true;
  } catch (e) {
    console.warn('十日追龙榜单加载失败', e);
    return false;
  }
}

/* ============ 事件绑定 ============ */

function bindEvents() {
  // 「今日买点」页的刷新按钮（内容是动态渲染的，用委托）
  document.addEventListener('click', e => {
    const b = e.target && e.target.closest ? e.target.closest('[data-bp-refresh]') : null;
    if (!b) return;
    e.preventDefault();
    if (state.today.loading) return;
    showToast('正在刷新现价…');
    loadToday({ force: true });
  });

  // 复盘错题本：写/改反思（用 prompt 轻量输入，不引入新依赖）
  document.addEventListener('click', e => {
    const btn = e.target && e.target.closest ? e.target.closest('[data-rv-key]') : null;
    if (!btn) return;
    e.preventDefault();
    const key = btn.dataset.rvKey;
    const cur = (state.papersim.reflections && state.papersim.reflections[key]) || '';
    const text = window.prompt('写下这笔的反思（犯了哪条纪律？本质是什么？）', cur);
    if (text === null) return; // 取消
    setReflection(key, text);
    if (state.activeView === 'papersim') renderPapersim();
    showToast(text && text.trim() ? '反思已保存' : '反思已清除');
  });

  document.getElementById('tacticsRefreshBtn')?.addEventListener('click', () => {
    runTactics(); renderTactics(); showToast('战法评估已刷新');
  });
  document.getElementById('auctionRefreshBtn')?.addEventListener('click', () => {
    loadAuction();
    showToast('正在取当日竞价数据…');
  });
  document.getElementById('liveRunBtn')?.addEventListener('click', async () => {
    const btn = document.getElementById('liveRunBtn');
    if (btn) { btn.disabled = true; btn.textContent = '正在记账…'; }
    try {
      const r = await fetch('/api/live/run', { method: 'POST' });
      const j = await r.json();
      showToast(j.message || (j.ok ? '已启动' : '启动失败'));
      // 采集要跑十几秒，等一下再读
      setTimeout(() => { loadLive(true); }, 12000);
      setTimeout(() => {
        const b = document.getElementById('liveRunBtn');
        if (b) { b.disabled = false; b.textContent = '▶ 立即记一笔'; }
      }, 13000);
    } catch (e) {
      showToast('启动失败：' + e.message);
      if (btn) { btn.disabled = false; btn.textContent = '▶ 立即记一笔'; }
    }
  });
  document.querySelectorAll('#tacticsTabs .tab-btn').forEach(b => {
    b.addEventListener('click', () => switchTacticsTab(b.dataset.tab));
  });
  document.getElementById('papersimRunBtn')?.addEventListener('click', async () => {
    const btn = document.getElementById('papersimRunBtn');
    if (btn) { btn.disabled = true; btn.textContent = '正在跑一轮…'; }
    try {
      await runPapersim();
      showToast('已跑一轮模拟交易');
    } catch (e) {
      showToast('运行失败：' + e.message);
    }
    if (btn) { btn.disabled = false; btn.textContent = '▶ 立即跑一轮'; }
  });
  setupPortfolioEvents();
  document.getElementById('poolRefresh')?.addEventListener('click', () => {
    loadDragonPool();
    showToast('正在刷新涨停池…');
  });
  // ---- 窄屏抽屉导航（v2.3.19） ----
  function closeMobileNav() {
    document.body.classList.remove('mobile-nav-open');
    const scrim = document.getElementById('navScrim');
    if (scrim) scrim.hidden = true;
  }
  document.getElementById('navToggle')?.addEventListener('click', () => {
    const open = document.body.classList.toggle('mobile-nav-open');
    const scrim = document.getElementById('navScrim');
    if (scrim) scrim.hidden = !open;
  });
  document.getElementById('navScrim')?.addEventListener('click', closeMobileNav);

  document.querySelectorAll('.nav-item').forEach(el => {
    el.addEventListener('click', () => {
      state.activeView = el.dataset.view;
      if (state.activeView !== 'portfolio') stopHoldingTick();
      document.querySelectorAll('.nav-item').forEach(x => x.classList.toggle('active', x === el));
      // 从「更多功能」进去就自动收起抽屉，界面保持干净
      const more = el.closest('.nav-more');
      if (more) more.open = false;
      closeMobileNav();
      render();
      // 尾盘扫板是实时数据，进页面就拉一次，别让人看空白
      if (state.activeView === 'tailboard' && !state.tail.data) loadTailboard();
      // 小冰实盘也是实时数据，进页面就拉一次
      if (state.activeView === 'papersim' && !state.papersim.data) loadPapersim();
      // 账户页要按当前本人显示本派周期；周期结果没加载过时先拉一次
      if (state.activeView === 'papersim' && !state.cycleResult) loadCycle();
      // 盘后复盘：进页面就拉当日落盘快照（无数据时给空态提示）
      if (state.activeView === 'recap' && !state.recap.loading && !state.recap.recap) loadRecap();
    });
  });

  // ---- 复盘发布 ----
  document.getElementById('pubTabs')?.addEventListener('click', e => {
    const b = e.target.closest('[data-ptab]');
    if (b) switchPubTab(b.dataset.ptab);
  });
  document.getElementById('pubRefresh')?.addEventListener('click', async () => {
    if (!state.auctionResult) {
      showToast('正在取当日竞价数据…');
      await loadAuction();
    }
    ensurePubContent(true);
    renderPublish();
    showToast(state.auctionResult ? '已按最新数据重新生成' : '还没取到竞价数据，请先去竞价页取数据');
  });

  // ---- 盘后复盘：历史交易日切换 + 手动重新生成 ----
  document.getElementById('recapDate')?.addEventListener('change', e => {
    const v = e.target.value;
    state.recap.selected = v || null;
    loadRecap(v || null);
  });
  document.getElementById('recapRefresh')?.addEventListener('click', async () => {
    showToast('正在重新生成当日复盘…');
    try {
      await fetch('api/recap/run', { method: 'POST' });
    } catch (e) { /* 网络异常交给 loadRecap 报错 */ }
    await loadRecap(state.recap.selected || null);
    showToast(state.recap.recap ? '复盘已更新' : '今日尚无复盘数据（收盘后自动生成）');
  });
  [['group', 'pubGroupText'], ['article', 'pubArticleText']].forEach(([kind, id]) => {
    const ta = document.getElementById(id);
    if (!ta) return;
    ta.addEventListener('input', () => {
      if (kind === 'group') { state.pubGroup = ta.value; state.pubGroupEdited = true; }
      else { state.pubArticle = ta.value; state.pubArticleEdited = true; }
      renderPubCheck(kind);
    });
  });
  [['group', 'pubGroupCopy', 'pubGroupText'], ['article', 'pubArticleCopy', 'pubArticleText']].forEach(([kind, btnId, taId]) => {
    document.getElementById(btnId)?.addEventListener('click', () => {
      const ta = document.getElementById(taId);
      const text = ta ? ta.value : '';
      if (!text) { showToast('还没有内容，先点右上「重新生成」'); return; }
      copyToClipboard(text);
    });
    document.getElementById('pub' + (kind === 'group' ? 'Group' : 'Article') + 'Sanitize')?.addEventListener('click', () => {
      const ta = document.getElementById(taId);
      if (!ta || !window.COMPLIANCE) return;
      const before = COMPLIANCE.check(ta.value).total;
      ta.value = COMPLIANCE.sanitize(ta.value);
      if (kind === 'group') state.pubGroup = ta.value; else state.pubArticle = ta.value;
      renderPubCheck(kind);
      showToast(before ? `已替换 ${before} 处高风险表述` : '没有需要替换的表述');
    });
  });

  document.getElementById('searchInput')?.addEventListener('input', e => {
    state.search = e.target.value.trim();
    renderWatchGroups();
  });
  document.getElementById('sortField')?.addEventListener('change', e => {
    state.sortField = e.target.value; renderWatchGroups();
  });
  document.getElementById('sortDir')?.addEventListener('change', e => {
    state.sortDir = e.target.value; renderWatchGroups();
  });
  document.getElementById('filterRisk')?.addEventListener('change', e => {
    state.filterRisk = e.target.value; renderWatchGroups();
  });
  document.getElementById('filterSignal')?.addEventListener('change', e => {
    state.filterSignal = e.target.value; renderWatchGroups();
  });
  document.getElementById('addWatchBtn')?.addEventListener('click', showAddModal);
  document.getElementById('tenDayRefreshBtn')?.addEventListener('click', async () => {
    if (await loadTenDayRank(true)) { fillWatchlistData(); render(); }
  });
  document.getElementById('modalClose')?.addEventListener('click', closeModal);
  document.getElementById('modalConfirm')?.addEventListener('click', confirmAddWatch);
  document.getElementById('modalSearch')?.addEventListener('input', renderModalCandidates);
  document.getElementById('refreshBtn')?.addEventListener('click', () => {
    REALTIME.refresh(true);
    rebuild(); render();
  });
  // exportReport() 保留（侧栏按钮已于 2026-12-01 按需求移除），如需恢复入口，
  // 在「更多」里加一个 nav-item 调用即可。当前无 UI 入口。

  // 规则配置
  document.getElementById('saveRulesBtn')?.addEventListener('click', () => {
    collectRulesFromUI();
    RULES.saveRules(state.rules);
    REALTIME.updateRules(state.rules);
    rebuild(); render();
    showToast('规则已保存并重新选股');
  });
  document.getElementById('resetRulesBtn')?.addEventListener('click', () => {
    state.rules = RULES.resetRules();
    REALTIME.updateRules(state.rules);
    renderRulesConfig();
    rebuild(); render();
    showToast('已恢复默认规则');
  });

  // 选股结果
  document.getElementById('candidateSearch')?.addEventListener('input', e => {
    state.candidatesSearch = e.target.value.trim(); renderCandidates();
  });
  document.getElementById('candidateSort')?.addEventListener('change', e => {
    state.candidatesSort = e.target.value; renderCandidates();
  });

  // 通达信联动（入口在「更多 → 量化选股」配置页的「⑤ 通达信联动」；
  // 侧栏原有的 syncTdxBtn / pushTdxBtn 两个快捷按钮已于 2026-12-01 移除）
  ['syncTdxBtn2'].forEach(id => document.getElementById(id)?.addEventListener('click', async () => {
    await REALTIME.syncTdxWatchlist();
    if (state.tenDayRank) { showToast('十日追龙口径固定为榜单前30，未导入通达信自选'); return; }
    state.watchlist = [...new Set([...state.watchlist, ...REALTIME.tdxWatchlist.map(x => x.code)])];
    saveWatchlist(); render();
    fillWatchlistData();
    showToast(`已从通达信导入 ${REALTIME.tdxWatchlist.length} 只自选股，正在补行情…`);
  }));
  ['pushTdxBtn2'].forEach(id => document.getElementById(id)?.addEventListener('click', async () => {
    const items = state.watchlist.map(code => {
      const s = state.snapshot.stocks.find(x => x.code === code);
      const tdx = REALTIME.tdxWatchlist.find(x => x.code === code);
      return { code, setcode: tdx?.setcode || s?.setcode || (code.startsWith('6') ? '1' : '0') };
    });
    const r = await REALTIME.writeTdxWatchlist(items);
    showToast(r.ok ? r.message : ('写入失败：' + (r.error || r.message)));
  }));

  // 悬浮窗按钮
  document.getElementById('fbHide')?.addEventListener('click', () => {
    if (window.chrome?.webview) window.chrome.webview.postMessage({ type: 'hide' });
    else { document.body.style.opacity = '0.08'; showToast('已隐藏，双击标题栏恢复'); }
  });
  document.getElementById('fbTop')?.addEventListener('click', async () => {
    if (window.chrome?.webview) window.chrome.webview.postMessage({ type: 'toggleTop' });
    else showToast('置顶请在启动器中选择');
  });
  document.getElementById('fbClose')?.addEventListener('click', () => {
    if (window.chrome?.webview) window.chrome.webview.postMessage({ type: 'close' });
    else window.close();
  });
  // 双击悬浮栏恢复
  document.getElementById('floatBar')?.addEventListener('dblclick', () => { document.body.style.opacity = '1'; });
}

/* ============ 渲染主入口 ============ */

function render() {
  renderHeader();
  if (state.activeView === 'today') renderToday();
  else if (state.activeView === 'papersim') renderPapersim();
  else if (state.activeView === 'tailboard') renderTailboard();
  else if (state.activeView === 'dashboard') renderDashboard();
  else if (state.activeView === 'screener') { renderRulesConfig(); renderCandidates(); }
  else if (state.activeView === 'tactics') { switchTacticsTab(state.auctionTab); renderAuction(); renderTactics(); }
  else if (state.activeView === 'live') renderLive();
  else if (state.activeView === 'portfolio') { renderPortfolio(); startHoldingTick(); }
  else if (state.activeView === 'watchlist') renderWatchlist();
  else if (state.activeView === 'recommend') renderRecommend();
  else if (state.activeView === 'recap') renderRecap();
  else if (state.activeView === 'publish') renderPublish();
  else if (state.activeView === 'market') renderMarket();
  // 战法学习：案例库是静态文件，进页面才拉一次，不占首屏
  else if (state.activeView === 'lesson') { if (window.LESSON) window.LESSON.init(); }
  document.getElementById('view-' + state.activeView)?.classList.add('visible');
  document.querySelectorAll('.view').forEach(v => {
    if (v.id !== 'view-' + state.activeView) v.classList.remove('visible');
  });
}

function renderHeader() {
  const m = state.marketCtx;
  // 顶栏同时给两层：周期阶段（该不该出手、几成仓）+ 风格四档（做哪种票）。
  // 只写四档时，用户看不出「弱势调整」是刚开始还是已经跌了一个月。
  const c = state.cycleResult;
  const regimeText = c ? `${c.name} · ${m.regime}` : m.regime;
  const regimeDesc = c
    ? `${c.positionPct}% 仓位 · ${m.regimeDesc}`
    : m.regimeDesc;
  document.getElementById('marketRegime').textContent = regimeText;
  document.getElementById('marketRegimeDesc').textContent = regimeDesc;
  // 日期优先用「实时行情时间」（最新），快照 tradeDate 是静态的、可能停在旧交易日
  let date = '';
  const rt = state.realtimeQuotes || {};
  const rtKeys = Object.keys(rt);
  if (rtKeys.length) {
    const latest = rtKeys.reduce((a, b) => ((rt[a] && rt[a].time) > (rt[b] && rt[b].time) ? a : b), rtKeys[0]);
    let t = rt[latest] && (rt[latest].time || rt[latest].updateTime);
    if (t) {
      // 腾讯行情 f[30] 形如 20261126161455 (YYYYMMDDHHMMSS)，转成 2026-11-26 16:14
      const m = String(t).match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/);
      if (m) date = m[1] + '-' + m[2] + '-' + m[3] + ' ' + m[4] + ':' + m[5];
      else date = t;
    }
  }
  if (!date) {
    // 9:15 盘前腾讯还没行情时间，快照 meta 停在上个交易日 —— 优先用当日实时数据的日期
    const cdd = state.cycleData && state.cycleData.date;
    if (cdd && cdd.length === 8) date = cdd.slice(0, 4) + '-' + cdd.slice(4, 6) + '-' + cdd.slice(6, 8) + '（实时）';
  }
  if (!date) date = (state.snapshot && state.snapshot.meta && state.snapshot.meta.tradeDate)
    || (state.snapshot && state.snapshot.meta && state.snapshot.meta.generatedAt) || '';
  document.getElementById('snapshotDate').textContent = '数据日期：' + date;
  const cnt = state.watchlist.length;
  document.getElementById('watchCount').textContent = cnt;
}

/* ============ 视图0：今日买点（交易时只看这一页） ============ */

function pad2(n) { return String(n).padStart(2, '0'); }
function clockText(d) {
  const t = d || new Date();
  return pad2(t.getHours()) + ':' + pad2(t.getMinutes()) + ':' + pad2(t.getSeconds());
}

/** 本金：与「战法辅助」页共用同一个存值，别让两处数字不一样 */
function todayCapital() {
  if (window.PLAIN && PLAIN.getCap) { try { return PLAIN.getCap(); } catch (e) { /* fallthrough */ } }
  return 100000;
}

/** T+1 回测结果 → LIVE.stats / TOP 需要的基准形状。S+A 恰等于 >=82 分那档 */
function t1Base() {
  const orig = (window.AUCTION && AUCTION.BACKTEST_BASE) || {};
  const t1 = state.btT1;
  if (!t1 || !t1.byGrade) return orig;
  const base = Object.assign({}, orig);
  const put = (key, s) => {
    if (!s || !s.n) return;
    base[key] = Object.assign({}, base[key] || {}, {
      trades: s.n, winRate: s.winRate, avgRet: s.mean,
      outTrades: s.n, outWinRate: s.winRate, outAvgRet: s.mean,
    });
  };
  put('sLevel', t1.byGrade.S);
  put('aLevel', t1.byGrade.A);
  put('topLevel', (t1.byScoreCum || {})['>=82']);
  base.note = 'T+1 账户口径（买入当日不卖、次日开盘卖）；T+0 对照见 auction-backtest-result.json';
  return base;
}

/** 阶段页顶部：当前胜率最高的战法 + 买点（早盘 / 尾盘共用同一张卡） */
function renderTopStrategy(stage) {
  const host = document.getElementById(stage === 'pm' ? 'tailTop' : 'todayTop');
  if (!host || !window.TOP) return;
  const senti = (state.today.data && state.today.data.sentiment) || {};
  const style = (state.snapshot && state.snapshot.market && state.snapshot.market.style) || {};
  const res = state.today.result || {};
  TOP.render(host, {
    tacticsLib: state.tacticsLib,
    backtest: t1Base(),
    btDaily: state.btDaily,
    backtestSentiment: state.btSentiment,
    market: {
      limitUp: senti.limitUp != null ? senti.limitUp : style.limitUp,
      heat: res.heat,
      regime: (state.cycleResult && state.cycleResult.phase) || style.regime || ''
    },
    live: state.live,
    result: state.today.result
  }, stage);
}

/* ============ 早盘触发式观察清单（记录 + 9:25 竞价锁单 + 实时状态） ============ */
const MORNING_STORE = 'stock_workbench_morning_v1';
const MORNING_LOCK_STORE = 'stock_workbench_morning_lock_v1';

function morningDate() {
  return window.MR ? MR.ymd(new Date()) : BP.ymd(new Date());
}

function readMorningLocal(date) {
  try {
    const raw = JSON.parse(localStorage.getItem(MORNING_STORE) || '{}');
    const hit = raw[date];
    return hit && Array.isArray(hit.recs) ? hit.recs : [];
  } catch (e) { return []; }
}

function writeMorningLocal(date, recs) {
  try {
    const raw = JSON.parse(localStorage.getItem(MORNING_STORE) || '{}');
    raw[date] = { recs: recs, savedAt: new Date().toISOString() };
    localStorage.setItem(MORNING_STORE, JSON.stringify(raw));
  } catch (e) { /* 本地缓存失败不影响服务端记录 */ }
}

function readLockLocal(date) {
  try {
    const raw = JSON.parse(localStorage.getItem(MORNING_LOCK_STORE) || '{}');
    return raw[date] || null;
  } catch (e) { return null; }
}

function writeLockLocal(date, lock) {
  try {
    const raw = JSON.parse(localStorage.getItem(MORNING_LOCK_STORE) || '{}');
    raw[date] = lock;
    localStorage.setItem(MORNING_LOCK_STORE, JSON.stringify(raw));
  } catch (e) { /* 同上 */ }
}

function morningSyncKey(date, recs) {
  return date + '|' + (recs || []).map(r => r.code + ':' + r.score).join(',');
}

/** 从 9:25 竞价结果推导今天的推荐 + 触发式观察票，只同步新代码，不覆盖用户标记 */
async function syncMorning() {
  if (!window.MR || !state.today.result) return;
  const date = morningDate();
  state.morning.date = date;
  const recs = MR.fromAuction(state.today.result, {
    capital: todayCapital(), maxOrders: 5, now: new Date(), date: date
  });
  state.morning.recs = MR.merge(state.morning.recs, recs);
  // 观察票：没进推荐的 A/S/B/C 级主板票，给「开盘怎样走再看」的触发条件
  state.morning.watches = MR.watchFromAuction(state.today.result, state.morning.recs, {
    now: new Date(), date: date
  });
  const key = morningSyncKey(date, recs);
  if (!recs.length || state.morning.syncedKey === key) return;

  try {
    const r = await fetch('api/morning', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date: date, recs: recs })
    });
    const j = await r.json();
    if (j.ok && j.data && Array.isArray(j.data.recs)) state.morning.recs = j.data.recs;
    else throw new Error(j.error || j.message || '写入失败');
    state.morning.syncedKey = key;
    state.morning.error = null;
    writeMorningLocal(date, state.morning.recs);
  } catch (e) {
    // 服务没起也能用：先落浏览器本地，等服务端起来再同步
    state.morning.error = '记录暂存在本机：' + e.message;
    writeMorningLocal(date, state.morning.recs);
  }
}

/** 读当天记录（服务端优先，失败退回本机缓存） */
async function loadMorning() {
  if (!window.MR) return;
  const date = morningDate();
  state.morning.date = date;
  try {
    const r = await fetch('api/morning?date=' + date + '&t=' + Date.now());
    const j = await r.json();
    if (j.ok && j.data) {
      state.morning.recs = j.data.recs || [];
      state.morning.syncedKey = morningSyncKey(date, state.morning.recs);
      state.morning.error = null;
      if (j.data.lock) state.morning.lock = j.data.lock;
      writeMorningLocal(date, state.morning.recs);
      return;
    }
    throw new Error(j.error || '读取失败');
  } catch (e) {
    state.morning.recs = readMorningLocal(date);
  }
  if (!state.morning.lock) state.morning.lock = readLockLocal(date);
}

/**
 * 9:25 竞价锁单：竞价结果出来后，把当日买入清单快照定死（服务端 + 本机各存一份）。
 * 锁定后推荐清单不再随行情重算——用户在 9:25 竞价看到的就是最后版本（锁定状态显示在「今日推荐」区头部）。
 */
async function ensureLock(force) {
  if (!window.WL || !window.AO || !state.today.result || !state.today.result.picks) return;
  const date = morningDate();
  if (state.morning.lock && state.morning.lock.date === date) return;   // 当天已锁
  if (state.morning.locking) return;
  const ph = BP.phase(new Date());
  const lockable = ['auction_done', 'early', 'trade', 'noon', 'afternoon', 'tail'];
  if (!force && lockable.indexOf(ph.key) === -1) return;   // 9:25 竞价出结果前不自动锁（竞价还在变）
  state.morning.locking = true;
  try {
    const plan = AO.build(state.today.result, { capital: todayCapital(), maxOrders: 2 });
    const lock = WL.lockSnapshot(plan, new Date());
    lock.date = date;
    try {
      const r = await fetch('api/morning/lock', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date: date, lock: lock })
      });
      const j = await r.json();
      if (!j.ok) throw new Error(j.error || j.message || '锁单写入失败');
      state.morning.error = null;
    } catch (e) {
      state.morning.error = '锁单暂存在本机：' + e.message;
    }
    state.morning.lock = lock;
    writeLockLocal(date, lock);
    renderToday();
  } finally {
    state.morning.locking = false;
  }
}

/** 手动点「现在锁定挂单」 */
async function lockNow() { await ensureLock(true); }

/** 用户对某只票标记「已买 / 放弃 / 撤销」 */
async function markMorning(code, action) {
  const rec = state.morning.recs.find(r => String(r.code) === String(code));
  if (!rec) return;
  const date = morningDate();
  const q = (state.today.quotes || {})[code];
  const price = q && q.price ? q.price : null;

  if (action === 'undo') {
    rec.mark = null; rec.markAt = null; rec.tradePrice = null;
  } else {
    rec.mark = action;
    rec.markAt = clockText();
    rec.tradePrice = action === 'bought' ? price : null;
  }
  writeMorningLocal(date, state.morning.recs);
  renderToday();

  try {
    const r = await fetch('api/morning/mark', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date: date, code: code, action: action, price: price })
    });
    const j = await r.json();
    if (j.ok && j.data && Array.isArray(j.data.recs)) state.morning.recs = j.data.recs;
    else throw new Error(j.error || j.message || '标记失败');
    state.morning.error = null;
  } catch (e) {
    state.morning.error = '标记暂存在本机：' + e.message;
  }
  renderToday();
}

function renderBuyTable() {
  const host = document.getElementById('todayBuyTable');
  if (!host || !window.MR) return;
  // 现价实时化：优先用全局实时行情（REALTIME 每次刷新都更新），
  // 叠在 buyTable 自带的 today.quotes 之上。哪个报价时间新用哪个，避免两套数据源不同步。
  const quotes = Object.assign({}, state.today.quotes || {}, state.realtimeQuotes || {});
  // 教材门槛判定输入：pick 级字段（gap/lbc/ystatus/amountYi…）+ 周期状态
  const res = state.today.result;
  const pickOf = {};
  if (res) {
    (res.picks || []).concat(res.watch || [], res.drops || []).forEach(p => { if (p && p.code) pickOf[p.code] = p; });
  }
  // 放弃列表（AO 口径未过的票）→ 仅观察区，写明为什么不买
  let drops = [];
  if (res && res.picks && window.AO) {
    try { drops = AO.build(res, { capital: todayCapital(), maxOrders: 2 }).drops || []; } catch (e) { drops = []; }
  }
  // 9:25 锁单快照（锁定后推荐清单不再随行情重算）
  const lock = (state.morning.lock && state.morning.lock.date === morningDate()) ? state.morning.lock : null;
  MR.renderTable(host, {
    recs: state.morning.recs,
    watches: state.morning.watches || [],
    drops,
    resultPicks: res ? (res.picks || []).concat(res.watch || []) : [],
    pickOf,
    cycle: state.cycleResult || null,
    lock,
    quotes,
    now: new Date(),
    toggled: state.buyTable.toggled
  });
  host.onclick = function (ev) {
    // 锁单按钮（原竞价挂单执行卡的能力并入推荐区头部）
    const aoBtn = ev.target && ev.target.closest ? ev.target.closest('[data-ao-action]') : null;
    if (aoBtn) {
      ev.preventDefault();
      if (aoBtn.getAttribute('data-ao-action') === 'lock') lockNow();
      return;
    }
    // 操作按钮沿用 markMorning（已买/放弃/撤销），不触发行展开
    const btn = ev.target && ev.target.closest ? ev.target.closest('[data-mr-action]') : null;
    if (btn) {
      ev.preventDefault();
      ev.stopPropagation();
      markMorning(btn.getAttribute('data-code'), btn.getAttribute('data-mr-action'));
      return;
    }
    // 点击行 → 展开/收起（S级默认展开看教材依据，点击切换并记录）
    const row = ev.target && ev.target.closest ? ev.target.closest('[data-bt-toggle]') : null;
    if (!row) return;
    const code = row.getAttribute('data-code');
    const isOpen = row.classList.contains('bt-open');
    state.buyTable.toggled[code] = !isOpen;
    renderBuyTable();
  };
}

/** 早盘页顶部一行统计（v1.14.23：原战法胜率大卡精简为一行；尾盘页仍用整卡 renderTopStrategy('pm')） */
function renderTopLine() {
  const host = document.getElementById('todayTop');
  if (!host) return;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const base = t1Base() || {};
  const top = base.topLevel || {};
  const wr = top.winRate == null ? '—'
    : (top.winRate <= 1 ? (top.winRate * 100).toFixed(1) + '%' : top.winRate + '%');
  const avg = top.avgRet == null ? '—' : (top.avgRet > 0 ? '+' : '') + Number(top.avgRet).toFixed(2) + '%';
  const cyc = state.cycleResult;
  const cycTxt = cyc ? esc(cyc.name || cyc.phase) + '（仓位 ' + esc(cyc.position || '—') + '）' : '周期加载中…';
  const d = state.today.data || {};
  const lockTxt = d.frozen
    ? '<span class="topline-item locked"><b>名单锁单</b> ' + esc(String(d.frozenAt || '').slice(11, 16)) + ' 版 · 名单全天不变，现价照常更新</span>'
    : '<span class="topline-item unlocked"><b>名单</b> 竞价快照未锁定</span>';
  host.innerHTML = '<div class="topline">' +
    '<span class="topline-item"><b>当前口径</b> 集大成：庄主 / 周期女王 / 龙行刺三家买点全收</span>' +
    '<span class="topline-item"><b>T+1 回测</b> ' + esc(top.trades || '—') + ' 笔 · 胜率 ' + wr + ' · 均值 ' + avg + '</span>' +
    lockTxt +
    '<span class="topline-item"><b>周期</b> ' + cycTxt + '</span></div>';
}

function renderToday() {
  renderBuyTable();
  renderTopLine();
  renderTodayDot();
  renderTodayReview();
  renderStrategyTabs();
  renderTrackPanel();
}

/* ===== 三套单战法：格式化小工具 ===== */
function stratEsc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}
function stratNum(v) {
  if (v === null || v === undefined || v === '' || isNaN(v) || !isFinite(v)) return null;
  return Number(v);
}
function stratYi(v) {
  const n = stratNum(v);
  return n == null ? '—' : (Math.abs(n) >= 100 ? n.toFixed(0) : n.toFixed(1)) + ' 亿';
}
function stratPct(v) {
  const n = stratNum(v);
  return n == null ? '—' : (n > 0 ? '+' : '') + n.toFixed(1) + '%';
}
function stratInt(v, unit) {
  const n = stratNum(v);
  return n == null ? '—' : n + (unit || '');
}
// 理由文本里同时带「数值」和「依据」两段时，表格只取依据；但括号里的教材原文不能被切断
function stratTail(s) {
  const t = String(s == null ? '' : s);
  const i = t.indexOf('：');
  return (i > 0 && t.slice(0, i).indexOf('（') < 0) ? t.slice(i + 1) : t;
}

/**
 * 全市场板块状态：前20（涨停强度榜）里的板块占比 + 连板梯队 + 空档。
 * 数据来自 state.today.result.all（昨日涨停/炸板池，带 sector 与 lbc）。
 * 口径与「研究/kb_sector_mainline.py」一致：前20 占 ≥5 只 且 高/中/低三层齐全 = 主线确认。
 */
function stratMarketState(res) {
  const all = (res && res.all) || [];
  const lbcOf = x => Number(x.lbc) || 0;
  const ftOf = x => String(x.firstTime || '99:99:99');
  const top20 = all.slice()
    .sort((a, b) => lbcOf(b) - lbcOf(a) || (ftOf(a) < ftOf(b) ? -1 : (ftOf(a) > ftOf(b) ? 1 : 0)))
    .slice(0, 20);
  const by = {};
  all.forEach(x => {
    const s = x.sector || '未归类';
    (by[s] = by[s] || { pool: [], top: [] }).pool.push(x);
  });
  top20.forEach(x => {
    const s = x.sector || '未归类';
    (by[s] = by[s] || { pool: [], top: [] }).top.push(x);
  });
  const rows = Object.keys(by).map(s => {
    const g = by[s];
    const lbcs = g.pool.map(lbcOf);
    const tiers = { low: false, mid: false, high: false };
    lbcs.forEach(n => { if (n <= 1) tiers.low = true; else if (n === 2) tiers.mid = true; else tiers.high = true; });
    return {
      sector: s, topN: g.top.length, poolN: g.pool.length,
      max: lbcs.length ? Math.max.apply(null, lbcs) : 0,
      tiers: tiers, full: tiers.low && tiers.mid && tiers.high
    };
  }).sort((a, b) => b.topN - a.topN || b.poolN - a.poolN);
  // 概念标签聚合（与行业板块同口径，取全池概念出现次数；一只票可挂多个概念）
  const cBy = {};
  all.forEach(x => {
    (x.concept || []).forEach(c => {
      (cBy[c] = cBy[c] || { poolN: 0, topN: 0 }).poolN++;
    });
  });
  top20.forEach(x => {
    (x.concept || []).forEach(c => {
      if (cBy[c]) cBy[c].topN++;
    });
  });
  const conceptRows = Object.keys(cBy).map(c => ({
    concept: c, poolN: cBy[c].poolN, topN: cBy[c].topN,
  })).sort((a, b) => b.poolN - a.poolN || b.topN - a.topN).slice(0, 6);

  const ok = rows.filter(r => r.topN >= 5 && r.full && r.sector !== '其他' && r.sector !== '未归类')[0] || null;
  const weak = rows.filter(r => r.topN >= 5 && r.sector !== '其他' && r.sector !== '未归类')[0] || null;
  const max = all.length ? Math.max.apply(null, all.map(lbcOf)) : 0;
  let gap = 0;
  for (let b = 2; b <= max; b++) if (!all.some(x => lbcOf(x) === b)) gap++;
  const ladder = [];
  for (let b = 1; b <= max; b++) ladder.push({ b: b, n: all.filter(x => lbcOf(x) === b).length });
  const tiersLabel = r => ((r.tiers.high ? '高' : '') + (r.tiers.mid ? '中' : '') + (r.tiers.low ? '低' : '')) || '断档';
  return { all: all, top20: top20, rows: rows.slice(0, 6), conceptRows: conceptRows, mainline: ok, weak: weak, max: max, gap: gap, ladder: ladder, tiersLabel: tiersLabel };
}

/**
 * 四页签：融合版（早盘追龙）之外，三套单战法各自出一份名单。
 * 数据同源（state.today.result 的 picks/watch），但判定规则各自独立：
 *   庄主 = 竞价 3–7%（首板 1进2）/ 3–5%（连板弱转强）+ 强者恒强（不做 4 板以上）
 *   周期女王 = 阶段闸 + 只打领涨
 *   龙行刺 = 确认/加速期核心龙头优先（底座合格可买即主买），买不到才退首板/二板；高潮期首阴反包只提示
 * 三套共用底座否决（成交额出带、梯队空≥2、换手≥30%、市值≤50亿、一字买不到）。
 * 注：市值这条 2026-12-15 由 ≤35 亿上调到 ≤50 亿（回测：35–50 亿档 -1.06%/34%、5 季全负）。
 *     龙行刺本门另有教材原文「流通市值 >35 亿」，按教材口径单独生效，不受这条影响。
 */
/* ===== 交易日闸门（2026-12-12）=====
 * 休市日（周末/法定假日）页面上不能出现「今天出 N 只」这类新推荐：服务端 /api/auction
 * 在休市日返回的是上一交易日的复盘数据（tradeDay=false、auctionDate=上一交易日）。
 * 这里统一给出「今天到底是不是交易日 / 手上这份名单是哪天的」，各渲染处按它改口径。 */
function dayGate() {
  const d = (state.today && state.today.data) || {};
  const raw = String(d.auctionDate || '').replace(/-/g, '');
  const now = new Date();
  const p = n => (n < 10 ? '0' : '') + n;
  const todayYmd = '' + now.getFullYear() + p(now.getMonth() + 1) + p(now.getDate());
  const wd = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][now.getDay()];
  const isToday = !!raw && raw === todayYmd;
  // 拿不到日期（接口异常/样例数据）时不冒充休市，退回原来的「今天」口径
  const known = !!raw || d.tradeDay === true || d.tradeDay === false;
  const tradeDay = (d.tradeDay === false) ? false : (isToday || d.tradeDay === true || !known);
  const label = raw ? raw.slice(4, 6) + '-' + raw.slice(6, 8) : '—';
  const todayLabel = todayYmd.slice(4, 6) + '-' + todayYmd.slice(6, 8);
  const stale = known && !isToday;
  let title = '';
  if (stale && !tradeDay) title = '今天 ' + todayLabel + ' ' + wd + ' 休市，不出新推荐';
  else if (stale) title = '今天 ' + todayLabel + ' ' + wd + ' 竞价还没出，不出新推荐';
  return {
    tradeDay: tradeDay, isToday: isToday, stale: stale, label: label, wd: wd,
    todayLabel: todayLabel, title: title,
    dayWord: stale ? ('上一交易日 ' + label + ' ') : '今天'
  };
}

function renderStrategyTabs() {
  const bar = document.getElementById('todayTabs');
  if (!bar) return;
  const key = state.todayTab || (function () { try { const u = new URLSearchParams(location.search).get('ttab'); return (u === 'zhuangzhu' || u === 'zqnvwang' || u === 'lxs' || u === 'fusion') ? u : ''; } catch (e) { return ''; } })() || 'fusion';
  bar.onclick = ev => {
    const b = ev.target && ev.target.closest ? ev.target.closest('[data-ttab]') : null;
    if (!b) return;
    state.todayTab = b.getAttribute('data-ttab');
    renderStrategyTabs();
  };
  bar.querySelectorAll('.tab-btn').forEach(x => x.classList.toggle('active', x.getAttribute('data-ttab') === key));
  ['fusion', 'zhuangzhu', 'zqnvwang', 'lxs'].forEach(k => {
    const el = document.getElementById('ttab-' + k);
    if (el) el.classList.toggle('hidden', k !== key);
  });

  const res = state.today.result;
  if (res && !state.today.blocks && !state.today.blocksLoading && typeof loadBlocks === 'function') loadBlocks();
  const picks = res ? (res.picks || []).concat(res.watch || []) : [];
  // 三套单战法按本人教材从当日全池自己挑（v1.14.27），不沿用我这边的筛后池
  const pool = res ? ((res.all && res.all.length) ? res.all : picks) : [];
  const mkEarly = stratMarketState(res);
  // 梯队空档按「全市场连板梯队」算，不能只看推荐名单 —— 只看名单会把没进推荐的档位算成断档，
  // 导致所有票被 teamGap 误杀（v1.14.25 修正）。
  const maxB = mkEarly.max || 0;
  const teamGap = maxB >= 2 ? mkEarly.gap : null;
  const ctx = { cycle: state.cycleResult || null, zzCycle: state.zzResult || null, lxsCycle: state.lxsResult || null, maxBoards: maxB || null, teamGap };
  const DG = dayGate();
  ctx.dayWord = DG.dayWord;   // 战法模块据此把「今天出」换成「上一交易日 12-11 出」
  const esc = stratEsc;

  const meta = (res && res.meta) || {};
  const senti = meta.sentiment || {};
  const cycle = state.cycleResult || null;
  const mk = mkEarly;
  const rawByCode = {};
  mk.all.forEach(x => { rawByCode[String(x.code)] = x; });

  const cycleTxt = cycle
    ? esc(cycle.name || cycle.phase || '—') + (cycle.position ? '（仓位 ' + esc(cycle.position) + '）' : '')
    : '—';
  const marketStrip = `
    <div class="strat-market">
      <div class="sm-item"><span>昨日涨停</span><b>${stratInt(senti.limitUp, ' 只')}</b></div>
      <div class="sm-item"><span>炸板率</span><b>${stratNum(senti.brokenRate) == null ? '—' : senti.brokenRate.toFixed(1) + '%'}</b></div>
      <div class="sm-item"><span>最高板</span><b>${mk.max} 板</b></div>
      <div class="sm-item"><span>梯队空档</span><b>${mk.max < 2 ? '—' : (mk.gap === 0 ? '无空档' : '空 ' + mk.gap + ' 档')}</b></div>
      <div class="sm-item"><span>连板数</span><b>${stratInt(senti.multiBoards, ' 只')}</b></div>
      <div class="sm-item"><span>跌停</span><b>${stratInt(senti.limitDown, ' 只')}</b></div>
      <div class="sm-item"><span>上涨/下跌</span><b>${(stratNum(senti.advCount) == null || stratNum(senti.decCount) == null) ? '—' : stratInt(senti.advCount, ' ↑') + ' / ' + stratInt(senti.decCount, ' ↓')}</b></div>
      <div class="sm-item"><span>周期</span><b>${cycleTxt}</b></div>
      <div class="sm-item"><span>上证</span><b>${meta.index && stratNum(meta.index.changePct) != null ? stratPct(meta.index.changePct) : '—'}</b></div>
    </div>`;

  const lockBar = (state.today.data && state.today.data.frozen)
    ? `<div class="strat-lockbar ok">名单已锁定（${esc(String(state.today.data.frozenAt || '').slice(11, 16))} 版）· 之后只更新现价，不改名单</div>`
    : (DG.stale
      ? `<div class="strat-lockbar warn">今天${DG.tradeDay ? '竞价还没出' : '休市'}，没有今天的竞价快照；下面是 ${esc(DG.label)} 的复盘</div>`
      : `<div class="strat-lockbar warn">竞价快照还没锁定：9:25 之后名单仍可能变，先按顶部「现在锁定」定死</div>`);

  const off = (state.today.blocks && state.today.blocks.ok) ? state.today.blocks : null;
  const offMain = off && off.status === 'mainline_ok' ? off.mainline : null;
  const offWeak = off && off.status === 'mainline_weak' ? off.weak : null;
  const selfHeat = mk.rows.filter(r => r.sector !== '其他' && r.sector !== '未归类').slice(0, 3).map(r => esc(r.sector) + ' ' + r.topN + '/' + r.poolN).join(' · ');
  const sectorBox = `
    <div class="strat-sector">
      <span class="ss-label">板块主线（${off ? '同花顺官方概念板块' : '系统自算'}）</span>
      ${off
        ? (offMain
          ? `<span class="ss-ok">${esc(offMain.name)}<em>官方涨停 ${offMain.lu} 只 / 连板 ${offMain.ccb} 只 · 前20 占 ${offMain.topN} 只 · 梯队 ${esc(offMain.ladder)} · 最高 ${offMain.maxBoard} 板</em></span>`
          : (offWeak
            ? `<span class="ss-weak">${esc(offWeak.name)}<em>前20 占 ${offWeak.topN} 只，但梯队${esc(offWeak.ladder)}不全 → 未确认主线</em></span>`
            : `<span class="ss-none">官方板块榜里没有板块在前20 占到 5 只 → 今日无主线</span>`))
        : (mk.mainline
          ? `<span class="ss-ok">${esc(mk.mainline.sector)}<em>前20 占 ${mk.mainline.topN} 只 / 全池 ${mk.mainline.poolN} 只 · 梯队 ${mk.tiersLabel(mk.mainline)} · 最高 ${mk.mainline.max} 板</em></span>`
          : (mk.weak
            ? `<span class="ss-weak">${esc(mk.weak.sector)}<em>前20 占 ${mk.weak.topN} 只，但梯队${mk.tiersLabel(mk.weak)}不全 → 未确认主线</em></span>`
            : `<span class="ss-none">无板块在前20 占到 5 只 → 今日无主线</span>`))}
      ${off ? `<div class="ss-rank">同花顺板块热度（涨停/连板）：${(off.heat || []).slice(0, 5).map(b => esc(b.name) + ' ' + b.lu + '/' + b.ccb).join(' · ') || '—'}</div>` : ''}
      ${off ? '' : `<div class="ss-rank">板块热度（前 20 / 全池）：${selfHeat || '—'}</div>`}
      ${mk.conceptRows.length ? `<div class="ss-rank">概念热度（全池）：${mk.conceptRows.map(c => esc(c.concept) + ' ' + c.poolN).join(' · ')}</div>` : ''}
    </div>
    <div class="strat-ladder">
      <span class="sl-label">连板梯队（全市场昨日）</span>
      ${mk.ladder.length ? mk.ladder.map(x => `<span class="sl-item ${x.n ? '' : 'void'}"><b>${x.b} 板</b>${x.n ? x.n + ' 只' : '空档'}</span>`).join('') : '<span class="sl-item void">暂无数据</span>'}
    </div>`;

  const mods = [
    { k: 'zhuangzhu', eng: window.ZHUANGZHU, name: '庄主', rules: ['周期闸：庄主五阶段——退潮/冰点/阶段不明不出手', '首板 1进2：竞价高开 3–7%', '连板弱转强：竞价高开 3–5%', '昨日涨停、不做 ≥4 板', '单票 3 成仓', '收盘确认止损', 'T+1 次日收盘卖'] },
    { k: 'zqnvwang', eng: window.ZQNVWANG, name: '周期女王', rules: ['阶段闸：退潮/冰点空仓', '运化 30% · 确认 70%', '只打领涨（连板最高）', '示弱即走'] },
    { k: 'lxs', eng: window.LXS, name: '龙行刺', rules: ['确认/加速期：核心龙头优先作主买', '龙头一字买不到 → 退同题材首板/二板', '底座：成交额 5–20 亿、市值 >35 亿、可买到', '买一：竞价高开 3–7% 接；>7% 等回封', '高潮期：首阴反包只提示，不开新仓', '固定 4% 止损', 'T+1：次日开盘卖'] }
  ];

  // 每套战法的选股逻辑与口径（页面底部展开，跟代码里的判定一一对应）
  const SPECS = {
    zhuangzhu: [
      { h: '⓪ 第一道闸：庄主自己的周期（五阶段）', p: '《龙头战法之短线情绪周期》：启动期（高度 ≤4 板、3–4 板试盘先锋，3 成）→ 发酵期（空间龙头晋级、连板增多、无天地板，7 成，必须把握）→ 高潮期（连板 ≥15、总龙头筑顶、补涨龙出现，风险出现，4 成不加仓）→ 退潮期（先杀中位后灭高标，0 成、不做低吸）→ 冰点期（高度压 3–4 板、好板无溢价，只记笔记）。退潮/冰点/阶段不明时本人不出手，票只记录不下单。' },
      { h: '① 数据与时点', p: '池子＝昨日涨停池 + 昨日炸板池 + 自选/持仓；时点＝9:25 竞价快照。只认 9:20–9:25 不可撤单段，量价才是真实意图。' },
      { h: '② 账户铁律', p: '主板（60/00 开头）、T+1、一字/秒板买不进（一字硬板封死，排单也成交不了）。' },
      { h: '③ 本门口径（庄主教材原文）', p: '两个买点，高开上限不同：①首板 1进2——竞价高开 3–7% 都接（《1 进 2》原文上限 7%，5–7% 这段是回测最好的一段：46.6%/−0.04%）；②连板弱转强——高开 3–5%（《集合竞价》：超 5% 空间不够、容易冲高回落）。不足 3% 一律不接，资金不认可。昨日涨停且不做 ≥4 板（物极必反、高位板溢价不足即断板）。强者恒强——同条件下连板高者优先，开板换过手加分。' },
      { h: '④ 不再套的账户线', p: '庄主本人不按成交额带/梯队空/换手/市值这些账户安全线选票，本门已全部去掉；只保留主板、T+1、一字/秒板买不到这类硬约束（买不到就不算他的票）。' },
      { h: '⑤ 板块主线', p: '主线＝前 20 涨停强度榜里占 ≥5 只，且该板块全池成员高（≥3 板）/中（2 板）/低（首板）三层齐全。板块名取同花顺官方概念板块，与 App 一致。' },
      { h: '⑥ 交易计划', p: '9:30 开盘价买入，单票 3 成仓；止损＝收盘确认跌破买入日最低价，次日开盘无条件走；D2 收盘卖出。' },
      { h: '⑦ 出处', p: '《集合竞价》《短线市场三大定律》《龙头板块如何形成》《龙头低吸战法》《建立属于你的交易系统》。' }
    ],
    zqnvwang: [
      { h: '① 第一道闸：周期阶段', p: '退潮期「任何模式都失效，最好的方式是空仓」；余温期「整个阶段全部舍弃，一股都不碰」；切割期「等不到真风雨不出手」；冰点期「不动手，只记笔记」。只有运化攻击（3 成试错）与确认攻击（5–7 成）允许出手。' },
      { h: '② 只打领涨', p: '领涨＝10 日涨幅榜前 10 中，前交易日涨停时间最早的那只；昨日领涨＝今日领涨，领涨本人延续即认可。一个不死不找下一个，跟风票一律不做。' },
      { h: '③ 示弱即走', p: '「九死处理比一生更重要」——领涨一旦示弱立刻离场，不等反弹、不扛单。' },
      { h: '④ 不看的与仍生效的', p: '本门不看竞价高开幅度、不看成交额带、也不套梯队/换手/市值这些账户安全线（那是我的线，不是她的）；只保留主板/T+1/一字买不到这类硬约束。' },
      { h: '⑤ 交易计划', p: '9:30 开盘价买入；仓位按阶段给（运化 30%、确认 70%）；D2 收盘卖或示弱即走。' },
      { h: '⑥ 出处', p: '《周期体系》《确认攻击的识别与把握》《余温与孕化阶段的识别与应对》《自然之力仓随势动》。' }
    ],
    lxs: [
      { h: '⓪ 第一道闸：龙行刺自己的周期（龙头五阶段）', p: '《1期第03课·短线情绪周期的讲解》：轮动过渡期（上一龙头分歧断板＝周期结束，0 成不开新仓）→ 轮动混沌期（中位补涨最高 5 成、龙头补涨 1–2 成、低位试错 ≤1 成且分 2–3 只；本门实盘单票 3 成）→ 主线确认期（优先直接上核心龙头，7 成）→ 主线加速期（确认后次日加速，8 成）→ 主线高潮期（高潮当天清掉非龙头后排，3 成）。过渡窗口与阶段不明时本人不出手，票只照常展示不下单。' },
      { h: '① 确认/加速期：核心龙头优先（教材，v2.3.72 起）', p: '《1期第03课·龙头五阶段》：主线确认后优先直接上核心龙头，不要因为「涨太多」去做低位小弟；龙头一字买不到时，才退同题材首板/二板补涨（1–2 成）。加速期龙头继续晋级、赚钱效应扩散，跟随核心龙头。底座（成交额 5–20 亿、市值 >35 亿、一字可买到、梯队/换手）照旧否决；板阶（2/3 板、≥4 板）不再作为主轨否决——高板龙头合格即进主买。' },
      { h: '①-2 买一的高开区间（v2.3.42）', p: '教材只写「高开 3% 以上、放量加速」，没写上界。本机回测（23627 笔）：首板 5–7% 46.6%/−0.04% 最好，3–5% 45.1%/−0.24%，8% 以上 44.1%/−1.42%（t=−6.62）。按「教材没写的账户线按回测调」，买一上限收到 7%：高开 3–7% 按 9:30 开盘价接；高开 >7% 不追，改走教材买三「回封」，等涨停打开后再封回来才以涨停价成交。' },
      { h: '② 高潮期：首阴反包只提示，不开新龙头仓', p: '高潮当天先清掉非龙头后排；龙头只做「首阴反包」，需同时满足①题材空间大、同题材还在冒首板二板；②赚钱效应正在高潮、龙头辨识度足够。两条不同时满足就不接，本阶段不新开龙头仓。' },
      { h: '③ 量能与市值（教材原文）', p: '成交额 5–20 亿、流通市值 >35 亿——这两条是龙行刺书里的，保留。换手 ≥30%、梯队空 ≥2 档、2 板这些是我的账户安全线，本门已去掉。' },
      { h: '④ 审美三滤（R34）', p: '辨识度 / 题材级别 / 形态美感没有量化数据项，只提示不拦门槛——满足加分，不满足不否决。' },
      { h: '⑤ 交易计划', p: '9:30 开盘价买入；固定 4% 止损（T+1：当日买当日不能卖，破位次日开盘走）；不破位次日开盘无条件走；D2 收盘卖出。' },
      { h: '⑥ 出处', p: '《1期05课 龙头的本质》《1期07课 如何选股做好次日推演》《1期09课 正确的大局观推演》《2期01课 体系的总结》《龙虎榜游资掘金·佛山低位首板》。' }
    ]
  };

  mods.forEach(m => {
    const host = document.getElementById('ttab-' + m.k);
    if (!host) return;
    if (!m.eng) { host.innerHTML = '<div class="strat-empty">模块未加载</div>'; return; }
    const r = m.eng.pick(pool, ctx);
    const main = r.main;
    const raw = main ? (rawByCode[String(main.code)] || {}) : null;

    let card = '';
    if (main) {
      const sector = (raw && raw.sector) || '';
      const inMain = !!(mk.mainline && sector && sector === mk.mainline.sector);
      const peers = sector
        ? mk.all.filter(x => x.sector === sector && String(x.code) !== String(main.code))
            .sort((a, b) => (Number(b.lbc) || 0) - (Number(a.lbc) || 0))
            .slice(0, 6)
        : [];
      const sealRatio = (stratNum(raw && raw.sealFund) && stratNum(raw && raw.amount))
        ? (raw.sealFund / raw.amount * 100) : null;
      const reasons = ((raw && raw.reasons) || []).slice(0, 3);
      const risks = ((raw && raw.risks) || []).slice(0, 2);
      const bonus = main.bonus || [];
      const stopTxt = (main.plan && main.plan.stop) || '';
      const stopShort = stopTxt.split(/[，（]/)[0] || '';
      const stopNote = stopTxt.slice(stopShort.length).replace(/^[，（]/u, '');
      card = `
      <div class="strat-main">
        <div class="strat-name">${esc(main.name)} <em>${esc(main.code)}</em>
          ${raw && raw.grade ? `<span class="strat-grade g-${esc(raw.grade)}">${esc(raw.grade)}</span>` : ''}
          ${sector ? `<span class="strat-sector-tag">${esc(sector)}${inMain ? ' · 主线' : ''}</span>` : ''}
          ${(raw && raw.concept && raw.concept.length) ? `<span class="strat-concept">${raw.concept.slice(0, 3).map(c => '#' + esc(c)).join(' ')}</span>` : ''}
          ${raw && stratNum(raw.score) != null ? `<span class="strat-score">评分 ${stratNum(raw.score)}</span>` : ''}
        </div>
        <div class="strat-metrics">
          <div class="sm"><span>昨日板阶</span><b>${raw && raw.lbc ? esc(raw.lbc) + ' 板' : '—'}</b></div>
          <div class="sm"><span>首封时间</span><b>${esc((raw && raw.firstTime) || '—')}</b></div>
          <div class="sm"><span>开板次数</span><b>${stratInt(raw && raw.breakCount, ' 次')}</b></div>
          <div class="sm"><span>封单/成交</span><b>${sealRatio == null ? '—' : sealRatio.toFixed(1) + '%'}</b></div>
          <div class="sm"><span>竞价高开</span><b class="${stratNum(raw && raw.gap) > 0 ? 'up' : ''}">${stratPct(raw && raw.gap)}</b></div>
          <div class="sm"><span>竞价额占昨额</span><b>${stratNum(raw && raw.amRatio) == null ? (raw && raw.amValid === false ? '—（非竞价时段）' : '—') : stratNum(raw.amRatio).toFixed(1) + '%'}</b></div>
          <div class="sm"><span>昨日成交</span><b>${stratYi(raw && raw.amountYi)}</b></div>
          <div class="sm"><span>换手</span><b>${stratNum(raw && raw.turnover) == null ? '—' : stratNum(raw.turnover).toFixed(1) + '%'}</b></div>
          <div class="sm"><span>流通市值</span><b>${stratYi(raw && raw.floatMvYi)}</b></div>
          <div class="sm"><span>同板块涨停</span><b>${stratInt(raw && raw.sectorCount, ' 只')}</b></div>
        </div>
        <div class="strat-plan">
          <div><span>买点</span><b>${main.plan && main.plan.buy ? (main.plan.buy.from != null ? esc(main.plan.buy.from) + '–' + esc(main.plan.buy.to) + ' 元' : '9:30 开盘价') : '9:30 开盘价'}</b></div>
          <div><span>仓位</span><b>${main.plan ? main.plan.positionPct : 0}%</b></div>
          <div><span>止损</span><b>${esc(stopShort)}</b></div>
          <div><span>卖出</span><b>${esc((main.plan && main.plan.sellDay) || 'D2')} 收盘</b></div>
        </div>
        ${stopNote ? `<div class="strat-plan-note">止损细则：${esc(stopNote)}</div>` : ''}
        ${bonus.length ? `<div class="strat-tags">${bonus.map(x => `<span class="strat-tag">+ ${esc(x.text)}</span>`).join('')}</div>` : ''}
        ${(reasons.length || risks.length || peers.length) ? `<details class="strat-detail-fold"><summary>依据 / 风险 / 同板块</summary><div class="strat-detail-body">
          ${reasons.length ? `<ul class="strat-why">${reasons.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
          ${risks.length ? `<ul class="strat-risk">${risks.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
          ${peers.length ? `<div class="strat-peers">同板块其他涨停（${esc(sector)}）：${peers.map(p => esc(p.name) + '(' + (Number(p.lbc) || 1) + '板)').join('、')}</div>` : ''}
        </div></details>` : ''}
        ${(main.manual && main.manual.length) ? `<div class="strat-manual">人工复核：${esc(main.manual[0].text)}</div>` : ''}
      </div>`;
    }

    const alts = (r.alts && r.alts.length) ? `
      <div class="strat-sub"><b>备选（达标但非主买）</b>
        <table class="strat-table"><thead><tr><th>名称</th><th>板阶</th><th>竞价</th><th>成交额</th><th>评分</th></tr></thead><tbody>
        ${r.alts.map(a => {
          const q = rawByCode[String(a.code)] || {};
          return `<tr><td><b>${esc(a.name)}</b> <em>${esc(a.code)}</em></td><td>${q.lbc ? esc(q.lbc) + ' 板' : '—'}</td><td>${stratPct(q.gap)}</td><td>${stratYi(q.amountYi)}</td><td>${stratInt(q.score)}</td></tr>`;
        }).join('')}
        </tbody></table></div>` : '';

    const strongList = (r.strong || []).filter(a => !main || String(a.code) !== String(main.code));
    const strong = strongList.length ? `
      <div class="strat-sub strong"><b>高标观察（≥4 板，只提示不主买）</b>
        <table class="strat-table"><thead><tr><th>名称</th><th>板阶</th><th>竞价</th><th>成交额</th><th>评分</th></tr></thead><tbody>
        ${strongList.map(a => {
          const q = rawByCode[String(a.code)] || {};
          return `<tr><td><b>${esc(a.name)}</b> <em>${esc(a.code)}</em></td><td>${q.lbc ? esc(q.lbc) + ' 板' : '—'}</td><td>${stratPct(q.gap)}</td><td>${stratYi(q.amountYi)}</td><td>${stratInt(q.score)}</td></tr>`;
        }).join('')}
        </tbody></table></div>` : '';

    const near = (!main && r.rejected && r.rejected.length)
      ? r.rejected.slice().sort((a, b) => (a.vetoes || []).length - (b.vetoes || []).length).slice(0, 3)
      : [];
    const nextTip = near.length ? `
      <div class="strat-next"><b>${DG.stale ? DG.label + ' 不买' : '今天不买'}，下一步盯什么</b>
        ${near.map(x => {
          const q = rawByCode[String(x.code)] || {};
          return `<div class="sn-row"><em>${esc(x.name)} ${esc(x.code)}</em>竞价 ${stratPct(q.gap)} · 卡 ${x.vetoes.length} 条：${esc(x.vetoes.map(v => v.name).join('、'))}</div>`;
        }).join('')}
        <div class="sn-note">这几只是${DG.stale ? DG.label : '今天'}离门槛最近的；条件一旦达成才进主买，不提前埋伏。</div>
      </div>` : '';

    const rej = (r.rejected && r.rejected.length) ? `
      <details class="strat-fold">
        <summary>未过门槛 ${r.rejected.length} 只（逐条列出卡在哪）</summary>
        <table class="strat-table rej"><thead><tr><th>名称</th><th>卡在哪</th><th>具体数值</th></tr></thead><tbody>
        ${r.rejected.slice(0, 15).map(x => {
          const q = rawByCode[String(x.code)] || {};
          const v = x.vetoes[0] || {};
          return `<tr><td><b>${esc(x.name)}</b> <em>${esc(x.code)}</em></td><td>${esc(v.name || '')}</td><td>${esc(stratTail(v.reason))}</td></tr>`;
        }).join('')}
        </tbody></table>
        ${r.rejected.length > 15 ? `<div class="strat-foot">其余 ${r.rejected.length - 15} 只同样卡在上述条件，未逐条列出。</div>` : ''}
      </details>` : '';

    const spec = SPECS[m.k] || [];
    const specBox = spec.length ? `
      <details class="strat-spec">
        <summary>${esc(m.name)} · 选股逻辑与口径</summary>
        <div class="spec-body">
          ${spec.map(s => `<div class="spec-sec"><b>${esc(s.h)}</b><p>${esc(s.p)}</p></div>`).join('')}
        </div>
      </details>` : '';

    // 庄主自己的周期条（五阶段），与女王六阶段各归各，不混用
    const zz = (m.k === 'zhuangzhu') ? (state.zzResult || null) : null;
    const zzCap = zz && zz.positionPct != null ? Number(zz.positionPct)
      : (zz && window.ZZ_CYCLE && window.ZZ_CYCLE.positionCap ? window.ZZ_CYCLE.positionCap(zz.phase) : null);
    const zzGate = zz && zz.gated ? (zz.gates || []).filter(g => g.hit).map(g => g.name).join(' + ') : '';
    const zzStrip = zz ? `
      <div class="strat-phase${zzCap === 0 ? ' no' : ''}">
        <b>${zz.emoji} 庄主·${esc(zz.name)}</b>
        <span>仓位上限 ${zzCap == null ? '—' : zzCap + '%'}${zzGate ? '（择时空仓：' + esc(zzGate) + '）' : zzCap === 0 ? '（本人不出手）' : ''}</span>
        <em>${esc(zz.action || '')}</em>
      </div>` : '';

    // 周期女王自己的六阶段周期条，与庄主/龙行刺各归各，不混用
    const qn = (m.k === 'zqnvwang') ? (state.cycleResult || null) : null;
    const qnCap = qn && qn.positionPct != null ? Number(qn.positionPct) : null;
    const qnStrip = qn ? `
      <div class="strat-phase${qnCap === 0 ? ' no' : ''}">
        <b>${qn.emoji} 周期女王·${esc(qn.name)}</b>
        <span>仓位上限 ${qnCap == null ? '—' : qnCap + '%'}${qnCap === 0 ? '（本人不出手）' : ''}</span>
        <em>${esc(qn.action || '')}</em>
      </div>` : '';

    // 龙行刺自己的「龙头五阶段」周期条，也不借用庄主/女王的名字
    const lx = (m.k === 'lxs') ? (state.lxsResult || null) : null;
    const lxCap = lx && lx.positionPct != null ? Number(lx.positionPct)
      : (lx && window.LXS_CYCLE && window.LXS_CYCLE.positionCap ? window.LXS_CYCLE.positionCap(lx.phase) : null);
    const lxStrip = lx ? `
      <div class="strat-phase${lxCap === 0 ? ' no' : ''}">
        <b>${lx.emoji} 龙行刺·${esc(lx.name)}</b>
        <span>仓位上限 ${lxCap == null ? '—' : lxCap + '%'}${lxCap === 0 ? '（本人不出手）' : ''}</span>
        <em>${esc(lx.action || '')}</em>
      </div>` : '';

    // 教材建议位：确认/加速期龙头合格即作主买（leaderMain）；高潮期只讲首阴反包、不新开龙头仓
    const hint = (m.k === 'lxs' && r.leaderHint) ? r.leaderHint : null;
    const lmMain = !!(r.main && r.main.leaderMain);
    const lxHint = hint ? `
      <div class="strat-hint">
        <b>教材建议：${esc(hint.name)} ${esc(hint.code)}（${esc(hint.lbc)} 板）${hint.safe ? '· 底座可过' : '· 底座卡 ' + hint.veto.length + ' 条'}${hint.buyable === false ? '· 一字/秒板买不到' : ''}</b>
        <p>${esc(hint.text)}</p>
        <em>${lmMain ? '该龙头已是本门主买；若龙头一字买不到，再退同题材首板/二板（1–2 成）。' : '本门主轨打昨日首板 1 进 2；龙头为教材原话对照，底座卡住或买不到时不自动下单。'}</em>
      </div>` : '';

    const bodyHtml = `
      <div id="hold-${m.k}"></div>
      ${lockBar}${marketStrip}${sectorBox}
      <div class="strat-head ${r.empty ? 'no' : 'ok'}">
        <div class="strat-verdict">${r.empty
          ? (DG.stale ? DG.label + ' 空仓（复盘）' : '今天不买')
          : (DG.stale ? DG.label + ' 出了 1 只（复盘）' : '今天出 1 只')}</div>
        <div class="strat-concl">${esc(r.conclusion.text)}</div>
        <div class="strat-reason">${esc(r.conclusion.reason)}</div>
        <div class="strat-rules">${m.rules.map(x => `<span>${esc(x)}</span>`).join('')}</div>
      </div>
      ${zzStrip}
      ${qnStrip}
      ${lxStrip}
      ${lxHint}
      ${card}${nextTip}${strong}${alts}${rej}
      <div class="strat-foot">口径：本模块教材原文 + 1239 笔回测验证过的硬否决；回测为正但不显著的条件只当提示，不当保证。${off ? '板块主线取自同花顺官方概念板块榜（涨停家数前 20），按「前20 占 ≥5 只 + 梯队三层」判读，与同花顺 App 板块名一致，请顺手核对一眼。' : '板块主线由系统按「前20 占 ≥5 只 + 梯队三层」判读，请复核板块名是否与你的人工判断一致。'}</div>
      ${specBox}`;

    // 休市/竞价未出：顶部一行说清「今天不出推荐」，名单默认折叠成「上一交易日复盘」。
    if (DG.stale) {
      host.innerHTML = `
        <div class="strat-offbar">
          <b>${esc(DG.title)}</b>
          <em>${DG.tradeDay ? '下面是上一交易日的复盘，不是今天的新推荐' : '以下是 ' + esc(DG.label) + ' 的复盘名单，点开可查，不是今天的新推荐'}</em>
        </div>
        <details class="strat-review">
          <summary>${esc(DG.label)} 复盘名单 · ${esc(m.name)}（点开看当时选了什么）</summary>
          ${bodyHtml}
        </details>`;
    } else {
      host.innerHTML = bodyHtml;
    }
  });
  // 页签内容刚重建，顺手把每人的持仓块填上（只在引价刷新时单独刷这块，不重排整页）
  if (typeof renderHoldBoxes === 'function') renderHoldBoxes();
}

/* ===================== 持仓跟踪（买了就记，之后每天给处置） =====================
 * 用户场景：早上看到「庄主」推荐黑芝麻，买了；下午想知道还能不能补、还是等明天卖。
 * 账本放服务端 data/live/holdings.json（与真实持仓同一份，重启/换浏览器都还在），
 * 每条带 strategy（哪套战法选的）+ buyPrice + planStop + planSellDay，
 * 页面用实时价算浮盈，并按该战法规则给「补 / 不补 / 走 / 明日卖」的处置建议。
 */
const TRACK = {
  rows: [], loading: false, saving: false, loadedAt: 0, err: null,
  quotes() { return Object.assign({}, state.today.quotes || {}, state.realtimeQuotes || {}); },
  normalize(h) {
    if (!h || typeof h !== 'object') return null;
    const code = String(h.code || '').trim();
    if (!/^\d{6}$/.test(code)) return null;
    const n = v => (v === null || v === undefined || v === '' || isNaN(v)) ? null : Number(v);
    return Object.assign({}, h, {
      code: code,
      name: h.name || code,
      strategy: h.strategy || 'manual',
      buyPrice: n(h.buyPrice != null ? h.buyPrice : h.cost),
      planStop: n(h.planStop != null ? h.planStop : h.stop),
      buyAt: h.buyAt || h.addedAt || '',
      status: h.status || 'holding'
    });
  },
  localRead() {
    try {
      const arr = JSON.parse(localStorage.getItem('XB_TRACKED_V1') || '[]');
      return Array.isArray(arr) ? arr.map(h => TRACK.normalize(h)).filter(Boolean) : [];
    } catch (e) { return []; }
  },
  localWrite() {
    try { localStorage.setItem('XB_TRACKED_V1', JSON.stringify(TRACK.rows)); } catch (e) { /* ignore */ }
  },
  async load(force) {
    if (TRACK.loading) return;
    if (!force && TRACK.loadedAt && Date.now() - TRACK.loadedAt < 60000) return;
    TRACK.loading = true;
    try {
      const r = await fetch('api/holdings?t=' + Date.now());
      const j = await r.json();
      if (j.ok && j.data && Array.isArray(j.data.holdings)) {
        TRACK.rows = j.data.holdings.map(h => TRACK.normalize(h)).filter(Boolean);
        TRACK.loadedAt = Date.now();
        TRACK.err = null;
        TRACK.localWrite();
      } else throw new Error(j.error || '读取失败');
    } catch (e) {
      TRACK.err = '持仓读不到，先用本机缓存：' + e.message;
      TRACK.rows = TRACK.localRead();
    } finally {
      TRACK.loading = false;
      renderTrackPanel();
    }
  },
  async save() {
    TRACK.localWrite();
    if (TRACK.saving) return;
    TRACK.saving = true;
    try {
      const r = await fetch('api/holdings', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ holdings: TRACK.rows })
      });
      const j = await r.json();
      if (!j.ok) throw new Error(j.error || j.message || '保存失败');
      TRACK.err = null;
    } catch (e) {
      TRACK.err = '持仓已存在本机，服务端没写上：' + e.message;
    } finally {
      TRACK.saving = false;
    }
  },
  active() { return TRACK.rows.filter(h => h.status !== 'closed'); },
  /** 记一笔：同代码只留一条（再买同一只就更新成本和止损） */
  async add(rec) {
    const n = TRACK.normalize(rec);
    if (!n) return;
    if (!n.buyPrice) {
      const q = TRACK.quotes()[n.code];
      if (q && q.price) n.buyPrice = Number(q.price);
    }
    if (!n.buyAt) n.buyAt = new Date().toISOString().slice(0, 10);
    if (!n.planSellDay) n.planSellDay = nextTradeDay(n.buyAt);
    const i = TRACK.rows.findIndex(x => x.code === n.code && x.status !== 'closed');
    if (i >= 0) TRACK.rows[i] = Object.assign({}, TRACK.rows[i], n);
    else TRACK.rows.push(n);
    await TRACK.save();
    renderTrackPanel();
  },
  async close(code) {
    TRACK.rows = TRACK.rows.map(h => h.code === code
      ? Object.assign({}, h, { status: 'closed', closeAt: clockText() }) : h);
    await TRACK.save();
    renderTrackPanel();
  }
};

function nextTradeDay(ymd) {
  try {
    const d = new Date(ymd + 'T00:00:00');
    do { d.setDate(d.getDate() + 1); } while (d.getDay() === 0 || d.getDay() === 6);
    const m = ('0' + (d.getMonth() + 1)).slice(-2), dd = ('0' + d.getDate()).slice(-2);
    return m + '-' + dd;
  } catch (e) { return ''; }
}

/** 处置建议：按战法规则 + 现价 vs 止损/成本
 *  T+1 硬门槛：今天买入的票今天卖不掉，所有卖点（含 4% 止损）只能提示、第二天才执行。
 */
function trackAdvise(h, priceIn, todayYmd) {
  const q = TRACK.quotes()[h.code] || {};
  const price = (p => isNaN(p) ? null : Number(p))(priceIn != null ? priceIn : q.price);
  const cost = h.buyPrice || (h.cost != null ? Number(h.cost) : null);
  const stop = h.planStop || (h.stop != null ? Number(h.stop) : null);
  const st = h.strategy || 'manual';
  const nameOf = { zhuangzhu: '庄主', zqnvwang: '周期女王', lxs: '龙行刺', xiaobing: '小冰同学', manual: '手工/实盘' }[st] || st;
  const today = String(todayYmd || AUTO.dataDate || (typeof AUTO.date === 'function' ? AUTO.date() : '') || '');
  const t1Locked = !!(h.buyDate && today && String(h.buyDate) === today);
  if (price == null) {
    return { tone: '', text: '等实时报价…先按止损 ' + (stop == null ? '—' : stop.toFixed(2)) + ' 盯住' };
  }
  const pnl = cost ? (price / cost - 1) * 100 : null;
  const sellTxt = h.planSellDay ? ('，计划 ' + h.planSellDay + ' 收盘卖出') : '';
  if (t1Locked) {
    // 今日买入 → T+1 锁仓，当日卖不掉
    const broke = stop != null && price <= stop + 1e-6;
    const tail = broke
      ? '现价 ' + price.toFixed(2) + ' 已破止损 ' + stop.toFixed(2) + '，但今日买入 T+1 卖不掉：明日开盘走，不补仓'
      : '明日再按本人卖点执行' + (stop != null ? '（止损 ' + stop.toFixed(2) + '）' : '');
    return { tone: broke ? 'warn' : '', text: '今日买入，T+1 锁仓当日不能卖：' + tail };
  }
  if (stop != null && price <= stop + 1e-6) {
    return { tone: 'bad', text: '现价 ' + price.toFixed(2) + ' 已跌破止损 ' + stop.toFixed(2) + '：按铁律离场，不补仓' };
  }
  if (st === 'zqnvwang') {
    if (h.buyDayLow != null) {
      if (price < Number(h.buyDayLow) - 1e-6) return { tone: 'bad', text: '现价 ' + price.toFixed(2) + ' 已跌破买入日最低价 ' + Number(h.buyDayLow).toFixed(2) + '：示弱即走（T+1，次日开盘执行）' };
      return { tone: '', text: '盘中未破买入日最低价 ' + Number(h.buyDayLow).toFixed(2) + '：跌破即示弱走，否则 D2 收盘卖' };
    }
    return { tone: 'warn', text: '周期女王只吃一波：T+1 冲高不封板就卖，不补仓' + sellTxt };
  }
  if (st === 'lxs') {
    if (stop != null) return { tone: '', text: '龙行刺：' + stop.toFixed(2) + ' 是 4% 止损线，破了次日开盘走（T+1 当日卖不掉）；不破就等次日开盘无条件走' };
    return { tone: 'warn', text: '龙行刺：次日必须强开/连板，不连板即走，不补仓' + sellTxt };
  }
  if (st === 'zhuangzhu') {
    if (h.buyDayLow != null) {
      if (price < Number(h.buyDayLow) - 1e-6) return { tone: 'bad', text: '现价 ' + price.toFixed(2) + ' 已跌破买入日最低价 ' + Number(h.buyDayLow).toFixed(2) + '：收盘确认后次日开盘走，不补' };
      return { tone: '', text: '盘中未破买入日最低价 ' + Number(h.buyDayLow).toFixed(2) + '：收盘再确认，破了次日开盘走；不破 D2 收盘卖' };
    }
    if (pnl != null && pnl <= -3) {
      return { tone: 'warn', text: '已回踩 ' + pnl.toFixed(1) + '%、未破买入日最低价：收盘确认前可小仓补（≤原仓一半），破位就不补' + sellTxt };
    }
    return { tone: '', text: '庄主做趋势：不破买入日最低价可持有；冲高不封板减半，D2 收盘走' + sellTxt };
  }
  if (st === 'xiaobing') {
    if (pnl != null && pnl <= -2) {
      return { tone: 'warn', text: '回踩 ' + pnl.toFixed(1) + '%、未破止损：可小仓补（≤原仓一半）；破止损无条件走' + sellTxt };
    }
    return { tone: '', text: '小冰同学按挂单计划：未破止损持有，冲高不封板减半' + sellTxt };
  }
  return { tone: '', text: '未绑定战法：按止损 ' + (stop == null ? '—' : stop.toFixed(2)) + ' 执行，跌破即走' };
}

/* ===== 自动跟踪（v2.3.10）：四个人四本账，各按本人教材选票、各按本人买点成交 =====
 * 服务端 9:24 起自己抓竞价并冻结，Node 脚本按四人各自的教材从当日全池挑票、按各自买点触发入账；
 * 前端只读展示"每人手里有什么、今天各买了什么价"，不参与选股。
 * 「今日推荐 · 教材门槛」是另一件事：今天在观察的票，不随自动跟踪改动。
 */
const AUTO = {
  rows: [], history: [], accounts: {}, alerts: [], entry: null, at: 0, loading: false, err: null, updatedAt: null, dataDate: null,
  date() {
    const d = (state.today && state.today.data && state.today.data.auctionDate) || '';
    return String(d).replace(/-/g, '');
  },
  async load(force) {
    if (AUTO.loading) return;
    if (!force && AUTO.at && Date.now() - AUTO.at < 30000) return;
    AUTO.loading = true;
    try {
      const r = await fetch('api/auto-track?date=' + AUTO.date() + '&t=' + Date.now());
      const j = await r.json();
      if (j.ok && j.data) {
        AUTO.rows = j.data.records || [];
        AUTO.history = j.data.history || [];
        AUTO.accounts = j.data.accounts || {};
        AUTO.alerts = j.data.alerts || [];
        AUTO.entry = j.data.entry || null;
        AUTO.dataDate = j.data.date || null;
        AUTO.updatedAt = j.data.updatedAt || null;
        AUTO.err = null;
      } else throw new Error(j.error || '读取失败');
    } catch (e) {
      AUTO.err = '自动跟踪未连上：' + e.message;
    } finally {
      AUTO.loading = false;
      AUTO.at = Date.now();
      renderTrackPanel();
      if (state.activeView === 'papersim') renderFourAccounts();
    }
  },
  active() { return AUTO.rows.filter(r => r.status !== 'closed' && r.status !== 'planned' && r.status !== 'skipped'); },
  codes() {
    const set = new Set(AUTO.active().map(r => r.code));
    Object.keys(AUTO.accounts || {}).forEach(k => (AUTO.accounts[k].positions || [])
      .forEach(p => { if (p && p.code) set.add(String(p.code)); }));
    return Array.from(set);
  },
  resonance(code) {
    const ks = {};
    AUTO.active().forEach(r => { if (r.code === code) ks[r.strategy] = 1; });
    return Object.keys(ks);
  }
};

/** 模式×周期 择优统计（小冰取长补短）：数据从服务端 mode-stats.json 读取，小样本不择优 */
const MODESTAT = {
  stats: null, at: 0, loading: false,
  async load(force) {
    if (this.loading) return;
    if (!force && this.at && Date.now() - this.at < 60000) return;
    this.loading = true;
    try {
      const r = await fetch('data/live/mode-stats.json?t=' + Date.now());
      const j = await r.json();
      if (j && j.cells) this.stats = j;
      this.at = Date.now();
    } catch (e) { this.stats = null; }
    finally { this.loading = false; }
  }
};

const STRAT_NAME = { xiaobing: '小冰同学', zhuangzhu: '庄主', zqnvwang: '周期女王', lxs: '龙行刺', manual: '实盘' };

/** 四本账的固定顺序与各人买点（口径要能一眼看懂，别再统一写成一回事） */
const TRACK_ORDER = ['xiaobing', 'zhuangzhu', 'zqnvwang', 'lxs'];
const TRACK_BUYPOINT = {
  xiaobing: '集大成 · 按选中它的那本教材买',
  zhuangzhu: '竞价区间买 · 落进本人区间才成交',
  zqnvwang: '回踩买 · 9:30–10:30，示弱即走',
  lxs: '三买点 · 竞价弱转强／回封首封不买'
};

function ymdToMmdd(ymd) {
  const s = String(ymd || '');
  return s.length === 8 ? s.slice(4, 6) + '-' + s.slice(6, 8) : (s || '—');
}

function trackTimeText(v) {
  if (!v) return '等待服务端 9:24 自动抓取';
  const d = new Date(v);
  if (isNaN(d.getTime())) return String(v).replace('T', ' ').slice(0, 19);
  const p = n => (n < 10 ? '0' : '') + n;
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' +
    p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

/** 自动追踪（v2.3.12）：置顶的实时成交流——今天谁买了什么、什么价、现在浮盈浮亏多少；
 *  谁卖了什么、盈亏多少。最新在上，最多 30 条。细账（止损、卖出日、处置建议、最近结算）
 *  仍在下面各人页签的持仓块里。 */
function yuan(v) {
  if (v == null || isNaN(v)) return '—';
  return '¥' + Number(v).toLocaleString('zh-CN', { maximumFractionDigits: 0 });
}

/** 今天结算掉的记录：今日文件 + 最近几天的历史里，closedAt 落在今天的那些 */
function trackClosedToday(today) {
  const seen = {};
  const out = [];
  const push = r => {
    if (!r || !(Number(r.closePrice) > 0)) return;
    const at = String(r.closedAt || r.closeTs || '').slice(0, 10).replace(/-/g, '');
    if (at ? at !== today : String(r.date || '') !== today) return;
    const key = r.id || (r.strategy + '|' + r.code);
    if (seen[key]) return;
    seen[key] = 1;
    out.push(r);
  };
  (AUTO.rows || []).forEach(push);
  (AUTO.history || []).forEach(d => (d.records || []).forEach(push));
  return out;
}

function hhmmOf(v) {
  const m = String(v || '').match(/(\d{2}):(\d{2})/);
  return m ? m[1] + ':' + m[2] : '';
}
function sellSortKey(v) {
  const s = String(v || '');
  if (!s) return '';
  const d = new Date(s);
  if (isNaN(d.getTime())) return s.replace(/[-:T]/g, '').slice(0, 11);
  const p = n => (n < 10 ? '0' : '') + n;
  return '' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + ' ' +
    p(d.getHours()) + ':' + p(d.getMinutes());
}
function mmddText(ymd) {
  return String(ymd || '').length === 8 ? ymd.slice(4, 6) + '-' + ymd.slice(6, 8) : '—';
}
/** 报价里取现价（今日竞价报价 + 实时报价合并） */
function feedQuote(code) {
  return (state.today.quotes || {})[code] || (state.realtimeQuotes || {})[code] || {};
}

/** 组装今日成交事件：买入腿（在持的今日买入 + 当日已平掉的）+ 今日卖出腿，按时间倒序 */
function trackFeedEvents(today) {
  const evs = [];
  const seen = {};
  // 为什么买：成交腿也要带口径，从当日记录里按「谁+票」取
  const whyMap = {};
  const putWhy = r => {
    if (!r || !r.code) return;
    const k = String(r.strategy) + '|' + String(r.code);
    if (!whyMap[k] && r.whyBuy) whyMap[k] = { why: r.whyBuy, whyBoard: r.whyBoard, whyEntry: r.whyEntry, teach: r.teach || null, alsoBy: r.alsoBy || null };
  };
  (AUTO.rows || []).forEach(putWhy);
  (AUTO.history || []).forEach(d => (d.records || []).forEach(putWhy));
  const addBuy = (person, code, name, qty, cost, buyDate, buyTs) => {
    if (!code || !(Number(qty) > 0)) return;
    const key = 'b|' + person + '|' + code + '|' + (buyTs || '') + '|' + qty;
    if (seen[key]) return;
    seen[key] = 1;
    const w = whyMap[String(person) + '|' + String(code)] || {};
    evs.push({ type: 'buy', person, ymd: String(buyDate || ''), hhmm: hhmmOf(buyTs),
      code: String(code), name: name || code, qty: Number(qty), cost: Number(cost),
      why: w.why || '', whyBoard: w.whyBoard || '', whyEntry: w.whyEntry || '',
      teach: w.teach || null, alsoBy: w.alsoBy || null });
  };
  TRACK_ORDER.forEach(k => {
    const a = AUTO.accounts[k] || {};
    (a.positions || []).forEach(p => {
      if (!p || String(p.buyDate) !== String(today)) return;
      addBuy(k, p.code, p.name, p.qty, p.buyPrice, p.buyDate, p.buyTs);
    });
  });
  const collectClosed = r => {
    if (!r || String(r.buyDate) !== String(today)) return;
    addBuy(r.strategy, r.code, r.name, r.qty, r.buyPrice, r.buyDate, r.buyTs);
  };
  (AUTO.rows || []).forEach(collectClosed);
  (AUTO.history || []).forEach(d => (d.records || []).forEach(collectClosed));

  trackClosedToday(today).forEach(r => {
    if (!r || !(Number(r.qty) > 0)) return;
    const sk = sellSortKey(r.closedAt || r.closeTs);
    evs.push({ type: 'sell', person: r.strategy, tsKey: sk, ymd: sk.slice(0, 8), hhmm: sk.slice(9, 14),
      code: String(r.code), name: r.name || r.code, qty: Number(r.qty),
      price: Number(r.closePrice), pnlPct: r.pnlPct, reason: r.closeReason });
  });

  // 一字/封板票的开板/回封提醒 + 「可买入」信号提醒：都不是成交，单独成行
  (AUTO.alerts || []).forEach(a => {
    if (!a || !a.code) return;
    const ts = String(a.ts || '').trim();
    const ymd = ts.slice(0, 10).replace(/-/g, '');
    // 已回填次日表现的历史午后样本保留进流，供复盘看胜率；其余非今日事件不展示
    const keptSample = a.afterCutoff && a.nextStatus === 'closed';
    if (ymd && ymd !== String(today) && !keptSample) return;
    const key = 'a|' + a.code + '|' + (a.type || '') + '|' + (a.strategy || '') + '|' + ts;
    if (seen[key]) return;
    seen[key] = 1;
    if (a.type === 'buyable') {
      evs.push({ type: 'buyable', person: a.strategy || null,
        tsKey: (ymd || '19700101') + ' ' + (hhmmOf(ts) || '00:00'),
        ymd: ymd, hhmm: hhmmOf(ts), code: String(a.code), name: a.name || a.code,
        price: a.price, limitUp: a.limitUp, qty: a.qty, reason: a.reason, basis: a.basis,
        why: a.why, whyBoard: a.whyBoard });
      return;
    }
    evs.push({ type: 'alert', alertType: a.type || 'open', person: null,
      tsKey: ts.slice(0, 10).replace(/-/g, '') + ' ' + (hhmmOf(ts) || '00:00'),
      ymd: ymd, hhmm: hhmmOf(ts), code: String(a.code), name: a.name || a.code,
      price: a.price, limitUp: a.limitUp, lbc: a.lbc, afterCutoff: !!a.afterCutoff, reason: a.reason || '',
      nextStatus: a.nextStatus || null, nextPnlPct: a.nextPnlPct, nextVsLimitPct: a.nextVsLimitPct,
      nextClose: a.nextClose, nextOpen: a.nextOpen, samplePrice: a.samplePrice, sampleLimitUp: a.sampleLimitUp });
  });

  evs.forEach(e => { if (!e.tsKey) e.tsKey = (e.ymd || '19700101') + ' ' + (e.hhmm || '00:00'); });
  evs.sort((a, b) => b.tsKey.localeCompare(a.tsKey));
  return evs.slice(0, 30);
}

function renderTrackPanel() {
  const host = document.getElementById('trackPanel');
  if (!host) return;
  if (!AUTO.at && !AUTO.loading) AUTO.load();
  const today = String(AUTO.dataDate || AUTO.date() || '');
  const events = trackFeedEvents(today);

  const rows = events.map(e => {
    const name = stratEsc(e.name);
    const code = stratEsc(e.code);
    if (e.type === 'buy') {
      const q = feedQuote(e.code);
      const price = q.price != null && !isNaN(q.price) ? Number(q.price) : null;
      const float = (price != null && e.cost) ? (price / e.cost - 1) * 100 : null;
      const priceTxt = price == null ? '—' : price.toFixed(2);
      const floatTxt = float == null ? '—' : (float > 0 ? '+' : '') + float.toFixed(1) + '%';
      const floatCls = float == null ? '' : (float > 0 ? 'up' : 'dn');
      const timeTxt = mmddText(e.ymd) + ' ' + (e.hhmm || '—');
      return `<div class="feed-row buy">
        <span class="feed-time">${stratEsc(timeTxt)}</span>
        <span class="feed-person">${stratEsc(STRAT_NAME[e.person] || e.person)}</span>
        <span class="feed-act buy">买入</span>
        <span class="feed-stock">${name} <em>${code}</em></span>
        <span class="feed-meta">${e.qty} 股 · 成本 ${e.cost == null ? '—' : e.cost.toFixed(2)} · 现价 ${priceTxt} · 浮动 <i class="${floatCls}">${floatTxt}</i></span>
        ${e.teach ? `<span class="feed-basis"><b>买点来自：</b>${stratEsc(STRAT_NAME[e.teach] || e.teach)} 教材${(e.alsoBy && e.alsoBy.length) ? ' · 另 ' + e.alsoBy.map(x => stratEsc(STRAT_NAME[x] || x)).join('/') + ' 也认可' : ''}</span>` : ''}
        ${e.why ? `<span class="feed-basis"><b>为什么买：</b>${stratEsc(e.why)}</span>` : ''}
        ${e.whyEntry ? `<span class="feed-basis"><b>买点：</b>${stratEsc(e.whyEntry)}</span>` : ''}
        ${e.whyBoard ? `<span class="feed-basis"><b>为什么敢追板：</b>${stratEsc(e.whyBoard)}</span>` : ''}
      </div>`;
    }
    const timeTxt = mmddText(e.ymd) + ' ' + (e.hhmm || '—');
    if (e.type === 'alert') {
      const isOpen = e.alertType !== 'reseal';
      const pxTxt = e.price == null ? '—' : Number(e.price).toFixed(2);
      const luTxt = e.limitUp == null ? '—' : Number(e.limitUp).toFixed(2);
      const lbcTxt = Number(e.lbc) >= 2 ? ' · ' + Number(e.lbc) + ' 连板' : '';
      const actTxt = (e.afterCutoff ? '午后' : '') + (isOpen ? '开板' : '回封');
      const metaTxt = e.afterCutoff
        ? '10:30 后观察 · 实盘未参与，仅留样本'
        : '现价 ' + pxTxt + ' · 涨停 ' + luTxt + lbcTxt + ' · 开板后回封即按本人买点成交';
      let sampleTxt = '';
      if (e.afterCutoff) {
        if (e.nextStatus === 'closed') {
          const p = e.nextPnlPct == null ? null : Number(e.nextPnlPct);
          const v = e.nextVsLimitPct == null ? null : Number(e.nextVsLimitPct);
          const pCls = p == null ? '' : (p > 0 ? 'up' : 'dn');
          sampleTxt = `<span class="feed-meta late-sample">次日收盘 ${e.nextClose == null ? '—' : Number(e.nextClose).toFixed(2)}` +
            ` · 相对触发价 <i class="${pCls}">${p == null ? '—' : (p > 0 ? '+' : '') + p.toFixed(2) + '%'}</i>` +
            (v == null ? '' : ` · 相对涨停 <i class="${v > 0 ? 'up' : 'dn'}">${v > 0 ? '+' : ''}${v.toFixed(2) + '%'}</i>`) + '</span>';
        } else if (e.nextStatus === 'pending') {
          sampleTxt = `<span class="feed-meta late-sample">次日表现待回填（样本留档）</span>`;
        } else {
          sampleTxt = `<span class="feed-meta late-sample">次日价暂缺，待重试回填</span>`;
        }
      }
      return `<div class="feed-row alert${e.afterCutoff ? ' late' : ''}">
        <span class="feed-time">${stratEsc(timeTxt)}</span>
        <span class="feed-person">盯盘</span>
        <span class="feed-act alert">${actTxt}</span>
        <span class="feed-stock">${name} <em>${code}</em></span>
        <span class="feed-meta">${stratEsc(metaTxt)}</span>
        ${sampleTxt}
      </div>`;
    }
    if (e.type === 'buyable') {
      const pxTxt = e.price == null ? '—' : Number(e.price).toFixed(2);
      const luTxt = e.limitUp == null ? '—' : Number(e.limitUp).toFixed(2);
      const qtyTxt = Number(e.qty) > 0 ? ' · ' + Number(e.qty) + ' 股' : '';
      return `<div class="feed-row buyable">
        <span class="feed-time">${stratEsc(timeTxt)}</span>
        <span class="feed-person">${stratEsc(STRAT_NAME[e.person] || e.person || '—')}</span>
        <span class="feed-act buyable">可买</span>
        <span class="feed-stock">${name} <em>${code}</em></span>
        <span class="feed-meta">触发 ${pxTxt} · 涨停 ${luTxt}${qtyTxt} · ${stratEsc(e.reason || '本人买点成立')}</span>
        ${e.why ? `<span class="feed-basis"><b>为什么买：</b>${stratEsc(e.why)}</span>` : ''}
        ${e.whyBoard ? `<span class="feed-basis"><b>为什么敢追板：</b>${stratEsc(e.whyBoard)}</span>` : ''}
        ${e.basis ? `<span class="feed-basis"><b>口径：</b>${stratEsc(e.basis)}</span>` : ''}
      </div>`;
    }
    const pnlCls = e.pnlPct == null ? '' : (Number(e.pnlPct) > 0 ? 'up' : 'dn');
    const pnlTxt = e.pnlPct == null ? '—' : (Number(e.pnlPct) > 0 ? '+' : '') + Number(e.pnlPct).toFixed(1) + '%';
    return `<div class="feed-row sell">
      <span class="feed-time">${stratEsc(timeTxt)}</span>
      <span class="feed-person">${stratEsc(STRAT_NAME[e.person] || e.person)}</span>
      <span class="feed-act sell">卖出</span>
      <span class="feed-stock">${name} <em>${code}</em></span>
      <span class="feed-meta">${e.qty} 股 · 卖价 ${e.price == null ? '—' : e.price.toFixed(2)} · 盈亏 <i class="${pnlCls}">${pnlTxt}</i></span>
    </div>`;
  }).join('');

  const head = `<div class="track-head"><b>自动追踪 · 实时成交流</b><em>四人四本账：今天谁买了什么、什么价，谁卖了什么、盈亏多少 · 最新在上 · 每人 10 万本金</em></div>
    <div class="track-sub">无需任何操作。服务端 9:24 起自己抓竞价，9:25 后第一笔即锁定；盘中约 10 秒刷一次现价、30 秒同步一次成交。更新时间：${stratEsc(trackTimeText(AUTO.updatedAt))}　·　持仓与处置建议看下面各人页签</div>`;
  const body = events.length
    ? `<div class="feed-list">${rows}</div>`
    : `<div class="track-empty">今天还没有成交记录，9:25 竞价后第一笔触发会出现在这里；一字/封板票开板只算提醒，不算成交。</div>`;

  const noteTxt = '口径：四个人四本账，各自从当日全池按本人教材选票、按本人买点成交、按本人卖点卖出，互不共用资金与仓位；同一只票被两人以上买到，会在各自那条各记一遍。买入行的浮动＝现价相对成本；卖出行的盈亏＝该笔扣完费用的净额比例。到期没结算的仓位按卖出日收盘价补平。'
    + (AUTO.err ? '<span class="track-err">' + stratEsc(AUTO.err) + '</span>' : '');
  host.innerHTML = `<div class="track-box">${head}${body}
    <details class="track-note-fold"><summary>口径说明</summary><div class="track-note">${noteTxt}</div></details>
    <div class="track-note track-note-wide">${noteTxt}</div></div>`;
  renderHoldBoxes();
}

/** 各人页签里的"手里的票 + 怎么操作"：成本、股数、现价、浮动、止损、卖出日、处置建议 */
function personHoldBox(k) {
  if (!(AUTO.at || AUTO.loading) || !AUTO.accounts[k]) {
    return `<div class="tp-card"><div class="tp-head"><b>${STRAT_NAME[k] || k} · 手里的票</b></div>
      <div class="track-empty">持仓还没读到。</div></div>`;
  }
  const a = AUTO.accounts[k];
  const poss = (a.positions || []).slice()
    .sort((x, y) => String(y.buyDate || '').localeCompare(String(x.buyDate || '')));
  const today = String(AUTO.dataDate || AUTO.date() || '');
  const hist = (AUTO.history || []).flatMap(d => (d.records || [])
    .filter(r => String(r.strategy) === k && Number(r.closePrice) > 0)
    .map(r => ({ date: d.date, r: r })));
  const rows = poss.map(p => {
    const q = (state.today.quotes || {})[p.code] || (state.realtimeQuotes || {})[p.code] || {};
    const price = q.price != null && !isNaN(q.price) ? Number(q.price) : null;
    const cost = p.buyPrice != null ? Number(p.buyPrice) : null;
    const pnl = (price != null && cost) ? (price / cost - 1) * 100 : null;
    const ad = trackAdvise(Object.assign({}, p, { planSellDay: ymdToMmdd(p.sellDate) }), price);
    const isNew = String(p.buyDate) === String(today);
    const buyT = (String(p.buyTs || '').match(/(\d{2}:\d{2})/) || [])[1] || '';
    const buyTxt = (String(p.buyDate || '').length === 8 ? ymdToMmdd(p.buyDate) : '') + (buyT ? ' ' + buyT : '');
    return `<tr${isNew ? ' class="tp-new-row"' : ''}>
      <td data-label="名称"><b>${stratEsc(p.name)}</b> <em>${stratEsc(p.code)}</em>${isNew ? '<span class="tp-new">今日</span>' : ''}</td>
      <td data-label="买入">${stratEsc(buyTxt || '—')}</td>
      <td data-label="成本">${cost == null ? '—' : cost.toFixed(2)}</td>
      <td data-label="股数">${p.qty == null ? '—' : Number(p.qty)}</td>
      <td data-label="现价">${price == null ? '—' : price.toFixed(2)}</td>
      <td data-label="浮动" class="${pnl == null ? '' : (pnl > 0 ? 'up' : 'dn')}">${pnl == null ? '—' : (pnl > 0 ? '+' : '') + pnl.toFixed(1) + '%'}</td>
      <td data-label="止损">${p.planStop == null ? '—' : Number(p.planStop).toFixed(2)}</td>
      <td data-label="卖出日">${stratEsc(ymdToMmdd(p.sellDate))}</td>
      <td data-label="处置建议" class="track-adv ${ad.tone}">${stratEsc(ad.text)}</td>
    </tr>`;
  }).join('');
  const histBox = hist.length ? `<details class="track-hist"><summary>${STRAT_NAME[k] || k} 最近结算（${hist.length} 笔）</summary>
    <table class="track-table">
      <thead><tr><th>日期</th><th>名称</th><th>买价</th><th>股数</th><th>卖价</th><th>盈亏</th><th>原因</th></tr></thead>
      <tbody>${hist.slice(0, 12).map(x => `<tr>
        <td data-label="日期">${stratEsc(ymdToMmdd(String(x.date || '')))}</td>
        <td data-label="名称"><b>${stratEsc(x.r.name)}</b> <em>${stratEsc(x.r.code)}</em></td>
        <td data-label="买价">${x.r.buyPrice == null ? '—' : Number(x.r.buyPrice).toFixed(2)}</td>
        <td data-label="股数">${x.r.qty == null ? '—' : Number(x.r.qty)}</td>
        <td data-label="卖价">${Number(x.r.closePrice).toFixed(2)}</td>
        <td data-label="盈亏" class="${x.r.pnlPct == null ? '' : (Number(x.r.pnlPct) > 0 ? 'up' : 'dn')}">${x.r.pnlPct == null ? '—' : (Number(x.r.pnlPct) > 0 ? '+' : '') + Number(x.r.pnlPct).toFixed(1) + '%'}</td>
        <td data-label="原因" class="track-adv">${stratEsc(x.r.closeReason || '—')}</td>
      </tr>`).join('')}</tbody>
    </table></details>` : '';
  return `<div class="tp-card">
    <div class="tp-head"><b>${STRAT_NAME[k] || k} · 手里的票</b><span class="tp-buy">${TRACK_BUYPOINT[k] || ''}</span>
      <div class="tp-stats">
        <span class="tp-num">在手 <b>${poss.length}</b></span>
        <span class="tp-num">现金 <b>${yuan(a.cash)}</b></span>
        <span class="tp-num">总资产 <b>${yuan(a.equity)}</b></span>
      </div>
    </div>
    ${poss.length ? `<table class="track-table tp-table">
      <thead><tr><th>名称</th><th>买入</th><th>成本</th><th>股数</th><th>现价</th><th>浮动</th><th>止损</th><th>卖出日</th><th>处置建议</th></tr></thead>
      <tbody>${rows}</tbody></table>`
      : `<div class="track-empty">${dayGate().stale
        ? '今天' + (dayGate().tradeDay ? '竞价还没出' : '休市') + '，' + (STRAT_NAME[k] || k) + '空仓。'
        : '今天还没买，等买点触发（9:25 后才有记录）。'}</div>`}
    ${histBox}
  </div>`;
}

/** 四个页签里的持仓块统一刷新（不动页签里其它内容，避免每次跟着现价重排整页） */
function renderHoldBoxes() {
  TRACK_ORDER.forEach(k => {
    const el = document.getElementById('hold-' + k);
    if (el) el.innerHTML = personHoldBox(k);
  });
}

/**
 * 今日复盘：9:25 选出来的票，现在走到哪一步了，每一条结论都挂教材/回测依据。
 * 数据来自采集器写的 signals.jsonl（预测）+ results.jsonl（结果），
 * 盘中还没结算的就用实时报价算浮盈浮亏，收盘后采集器自动补齐。
 */
function renderTodayReview() {
  const host = document.getElementById('todayReview');
  if (!host || !window.REVIEW || !window.BP) return;
  if (!state.live && !state.liveLoading) loadLive();
  // 按天显示：跟随「最新一天的竞价信号」走。
  // - 今天(如11-26)有记录就显示今天；明天9:15采集器写入新一天(11-27)后自动切过去。
  // - 跨天但新数据尚未落盘时，继续显示最近的一天，不出现空窗。
  // signals.jsonl 是按时间追加的，最后一条即最新一天。
  const sigs = (state.live && state.live.signals) || [];
  const sig = sigs.length ? sigs[sigs.length - 1] : null;
  REVIEW.render(host, {
    signal: sig,
    results: (state.live && state.live.results) || [],
    quotes: state.today.quotes,
  });

  // 采集健康度：断档、补采这两件事必须显式写在页面上，
  // 否则用户只会看到「今天没票」而不知道是没采到还是真没票。
  const meta = (state.live && state.live.signalMeta) || null;
  if (meta && (meta.gapDays > 0 || meta.catchupToday)) {
    const tip = document.createElement('div');
    tip.className = 'live-meta-tip';
    const bits = [];
    if (meta.catchupToday) {
      bits.push('<span class="lmt-tag catchup">盘中补采</span>' +
        '今天这条信号是 <b>' + stratEsc(String(meta.lastAt || '').slice(11, 16) || '9:30 后') + '</b> 补记的：' +
        '沿用的是 9:25 冻结的竞价快照（没有被盘中价污染），但买点已经过了，只作当日记账与复盘，不能再挂单。');
    }
    if (meta.gapDays > 0) {
      bits.push('<span class="lmt-tag gap">记录断档</span>' +
        stratEsc(meta.gapNote || ('信号断档 ' + meta.gapDays + ' 个工作日')) +
        (meta.lastDate ? '｜最近一条有效信号：' + stratEsc(mmddText(meta.lastDate)) : '') +
        '。断档的原因通常是采集器当时没在跑，不是系统当天没票。');
    }
    tip.innerHTML = bits.map(b => '<div class="lmt-row">' + b + '</div>').join('');
    host.appendChild(tip);
  }
}

/** 侧栏那个小圆点：能买就红点亮起来，空仓就是灰的 */
function renderTodayDot() {
  const el = document.getElementById('todayDot');
  if (!el || !window.BP) return;
  const v = BP.verdict(state.today.result, state.today.quotes, new Date());
  el.className = 'nav-dot' + (v.key === 'buy' ? ' on' : '');
  el.textContent = v.key === 'buy' ? String(v.count) : '';
}

/**
 * 取数。
 * 竞价数据重（要扫全市场涨停池），90 秒内不重复取；
 * 现价轻（一次批量报价），每次刷新都取。
 */
async function loadToday(opts) {
  const o = opts || {};
  if (state.today.loading) return;
  if (!window.AUCTION) return;
  state.today.loading = true;
  state.today.error = null;
  if (o.force) state.today.lastAuc = 0;
  if (state.activeView === 'today') renderToday();

  try {
    const now = Date.now();
    const needAuc = o.force || !state.today.result || (now - state.today.lastAuc > 90000);

    if (needAuc) {
      const codes = [...new Set([
        ...(state.watchlist || []),
        ...(state.holdings || []).map(h => h.code)
      ])].filter(Boolean).join(',');
      const r = await fetch('api/auction?codes=' + encodeURIComponent(codes) + '&t=' + Date.now());
      const j = await r.json();
      if (!j.ok) throw new Error(j.error || '竞价接口返回失败');
      state.today.data = j.data;
      const built = AUCTION.build(j.data, {
        holdings: (state.holdings || []).map(h => h.code),
        watchlist: state.watchlist || []
      }, state.cycleResult);
      state.today.result = built;
      state.today.lastAuc = Date.now();
      state.today.updatedAt = j.data.time || clockText();
      // 战法辅助页直接复用，避免同一个数据取两次
      state.auctionData = j.data;
      state.auctionResult = built;
    }

    // 9:25 竞价结果出来后自动锁定买入清单（当天一次），并把今天可买的票落记录
    await ensureLock();
    await syncMorning();
    await loadMorning();
    await loadBlocks();
    await loadTodayQuotes();
  } catch (e) {
    state.today.error = '取数失败：' + e.message + '（确认「启动工作台.bat」在跑）';
  } finally {
    state.today.loading = false;
    if (state.activeView === 'today') renderToday();
    else if (state.activeView === 'dashboard') renderDashToday();
  }
}

/** 同花顺官方概念板块判读（10 分钟一次，失败不阻塞主流程） */
async function loadBlocks() {
  if (state.today.blocksLoading) return;
  const now = Date.now();
  // 跟随竞价的基准日（昨日身份口径），保证板块判读和涨停池是同一天
  const base = (state.today.data && state.today.data.baseDate) || '';
  const cur = state.today.blocks;
  if (cur && cur.ok && (now - (state.today.blocksAt || 0) < 600000) && (!base || cur.date === base)) return;
  state.today.blocksLoading = true;
  try {
    const r = await fetch('api/blocks?t=' + now + (base ? '&date=' + base : ''));
    const j = await r.json();
    state.today.blocks = j;
    state.today.blocksAt = Date.now();
  } catch (e) {
    state.today.blocks = { ok: false, error: e.message };
  } finally {
    state.today.blocksLoading = false;
    if (state.activeView === 'today') renderStrategyTabs();
  }
}

/** 只取现价（批量，轻） */
async function loadTodayQuotes() {
  const picks = (state.today.result && state.today.result.picks) || [];
  // 必须把「今天 9:25 已选出的票」也带上——盘中重新打分会让评级变化，
  // 早上选的几只可能已经不在当前 picks 里，但复盘要用它们的现价。
  const sigCodes = [];
  // 跟随最新一天的竞价信号（与 renderTodayReview 保持一致），补的是复盘那只票的现价
  const sigs = (state.live && state.live.signals) || [];
  const sig = sigs.length ? sigs[sigs.length - 1] : null;
  if (sig) (sig.picks || []).forEach(p => { if (p.code) sigCodes.push(p.code); });

  const morningCodes = (state.morning.recs || []).map(r => r.code);
  const watchCodes = ((state.today.result && state.today.result.watch) || []).map(x => x.code);
  // 自动跟踪也要现价：自动入账的票可能不在今日 picks 里，不带上就永远显示「—」
  const trackCodes = (typeof AUTO !== 'undefined' ? AUTO.codes() : []);
  const codes = [...new Set([...sigCodes, ...picks.map(p => p.code), ...morningCodes, ...watchCodes, ...trackCodes])].slice(0, 45).join(',');
  if (!codes) { state.today.lastQuote = Date.now(); return; }
  try {
    const r = await fetch('api/quotes?codes=' + codes + '&t=' + Date.now());
    const j = await r.json();
    if (j.ok && j.data && !j.data.error) {
      state.today.quotes = j.data;
      state.today.quoteAt = j.time || clockText();
    }
  } catch (e) { /* 报价失败不清空旧价，页面继续用上一次的 */ }
  state.today.lastQuote = Date.now();
  if (typeof renderTrackPanel === 'function') renderTrackPanel();
}

/** 仪表盘顶部那一行结论 */
function renderDashToday() {
  const host = document.getElementById('dashToday');
  if (!host || !window.BP) return;
  BP.renderStrip(host, { result: state.today.result, quotes: state.today.quotes });
}

/**
 * 心跳：每秒走一次，负责刷新时钟 + 按节奏拉数。
 * 不用 setInterval 直接拉数据，因为交易时段和非交易时段节奏差 10 倍。
 */
function todayTick() {
  const now = new Date();
  const el = document.getElementById('bpClock');
  if (el) el.textContent = clockText(now);
  if (document.hidden) return;                       // 页面在后台就不折腾
  if (state.activeView !== 'today' && state.activeView !== 'dashboard') return;

  const ph = window.BP ? BP.phase(now) : { live: false };
  const gap = ph.live ? 10000 : 180000;              // 盘中 10 秒，其它 3 分钟
  if (Date.now() - (state.today.lastQuote || 0) < gap) return;
  loadToday();
}

function startTodayLoop() {
  if (state.today.timer) clearInterval(state.today.timer);
  state.today.timer = setInterval(todayTick, 1000);
}

/* ============ 交易时段三段（全局顶栏） ============
 * 2026-12-01 按用户实际作息切分：
 *   9:15–14:57  竞价选股 + 全天条件买入——9:25 竞价定名单，9:30 起现价进买点区间即买（v1.14.22 起取消早盘限制），14:57 后停止开新仓
 *   14:57–15:30 尾盘收尾（卖出）——持仓兑现；回测证明尾盘卖优于开盘卖，14:50 前后兑现
 *   15:30–次日9:15 盘后复盘——复盘 + 筛明日候选
 * 只在阶段真正变化时重绘，避免每秒重排 DOM。 */
const STAGE_ORDER = ['buy', 'sell', 'review'];

function renderStageBar() {
  const host = document.getElementById('stageBar');
  if (!host || !window.BP || !BP.phase) return;
  const ph = BP.phase(new Date());
  const st = ph.stage || { key: 'review' };
  const sig = st.key + '|' + ph.key + '|' + ph.label;
  if (host.dataset.sig === sig) return;
  host.dataset.sig = sig;

  // 标签用 STAGE 里定义的三个大阶段；BP 没暴露时退化成静态文案
  const meta = {
    buy: { name: '竞价选股 · 全天买', range: '9:15–14:57', act: '选股 → 条件触发买入' },
    sell: { name: '尾盘收尾', range: '14:57–15:30', act: '停止开新仓 · 持仓兑现' },
    review: { name: '盘后复盘', range: '15:30–次日 9:15', act: '复盘 → 备选' },
  };
  host.innerHTML = STAGE_ORDER.map(k => {
    const m = meta[k];
    const on = k === st.key;
    return `<div class="sb-item${on ? ' on' : ''}">
      <b>${m.name}</b><em>${m.range}</em>
      <small>${on ? esc(ph.label) + ' · ' + m.act : m.act}</small>
    </div>`;
  }).join('');
}

function startStageLoop() {
  if (state.stageTimer) clearInterval(state.stageTimer);
  renderStageBar();
  state.stageTimer = setInterval(renderStageBar, 1000);
}

/* ============ 交易日实时刷新（9:15 起整个界面切到当天数据） ============
 * 2026-12-01 用户要求：9:15 打开就该是今天这个交易日的实时数据，不能再看到昨天的池子。
 * 三件事：
 *   1) 日切——页面跨日开着时，到点自动整体换到新交易日（不要手动刷新）
 *   2) 9:10–15:05 每 90 秒重拉周期数据（当日涨停/炸板池在盘中会长出来）
 *   3) 短线池每 3 分钟重拉（池子来源是昨日涨停+炸板，成交额会变，但不必更勤）
 * 竞价（9:15–9:25）本身由 loadToday() 的 10 秒节奏负责，这里不重复拉。 */
function startMarketLoop() {
  if (state.marketTimer) clearInterval(state.marketTimer);
  state.marketTimer = setInterval(marketTick, 30000);
  marketTick();
}

/**
 * 重拉行情快照（仪表盘 / 市场风格 / 选股评分都建立在它上面）。
 * 快照原本是静态文件，长期停在 11-23，整个界面等于在看六天前的行情。
 * 服务端 /api/snapshot/refresh 用现有清单重拉 20 只的行情与日K，这里再重新读文件。
 */
async function reloadSnapshot(reason) {
  if (state.snapLoading) return;
  state.snapLoading = true;
  try {
    const r = await fetch('api/snapshot/refresh?reason=' + encodeURIComponent(reason || 'day') + '&t=' + Date.now());
    const j = await r.json();
    if (!j.ok) console.warn('快照刷新失败：', j.msg || '');
  } catch (e) {
    console.warn('快照刷新请求失败', e);
  }
  try {
    const resp = await fetch('data/market-snapshot.json?t=' + Date.now());
    if (resp.ok) {
      state.snapshot = await resp.json();
      rebuild();
      render();
    }
  } catch (e) {
    console.warn('快照重新读取失败', e);
  } finally {
    state.snapLoading = false;
  }
}

function todayIso() {
  const d = new Date();
  return '' + d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

function marketTick() {
  const now = new Date();
  const dayKey = '' + now.getFullYear() + pad2(now.getMonth() + 1) + pad2(now.getDate());
  const hm = now.getHours() * 100 + now.getMinutes();
  const weekday = now.getDay() >= 1 && now.getDay() <= 5;
  const inWindow = weekday && hm >= 910 && hm <= 1535;

  // 日切：从旧交易日跨到新交易日，整页数据必须重新取
  if (state.dayKey !== dayKey) {
    const hadDay = !!state.dayKey;
    state.dayKey = dayKey;
    if (weekday && hm >= 900) {
      if (hadDay) {
        loadDragonPool();
        loadCycle();
        if (state.activeView === 'today' || state.activeView === 'dashboard') loadToday();
        if (state.activeView === 'tailboard') loadTailboard();
      }
      reloadSnapshot(hadDay ? 'day' : 'stale');
      state.snapTried = dayKey;
    }
    return;
  }

  // 兜底：页面开着但快照还停在旧交易日（服务刚重启/昨天没收盘）→ 每天只拉一次
  const td = state.snapshot && state.snapshot.meta && state.snapshot.meta.tradeDate;
  if (weekday && hm >= 910 && td && td !== todayIso() && state.snapTried !== dayKey) {
    state.snapTried = dayKey;
    reloadSnapshot('stale');
  }

  if (!inWindow || document.hidden) return;
  const nowMs = Date.now();
  if (nowMs - (state.lastCycleAt || 0) > 90000) loadCycle();
  if (nowMs - (state.lastDragonAt || 0) > 180000) loadDragonPool();
}

/* ============ 视图1：仪表盘 ============ */

function renderDashboard() {
  renderDashToday();
  renderDashVerdict();
  renderStatCards();
  renderMarketMini();
  renderTopRecommend();
  renderWatchBrief();
  renderAllocationChart();
}

/**
 * 仪表盘一号位：今天该干什么。
 * 之前仪表盘一打开是一堆数字，用户要自己拼结论；这里把结论放最前面。
 */
function renderDashVerdict() {
  const host = document.getElementById('dashVerdict');
  if (!host) return;
  const c = state.cycleResult;
  const m = state.marketCtx;

  if (!c) {
    host.innerHTML = `<div class="dv-card dv-wait">
      <div class="dv-left">
        <div class="dv-tag">今日结论</div>
        <div class="dv-title">${state.cycleLoading ? '正在读取情绪数据…' : '情绪数据未就绪'}</div>
        <div class="dv-sub">${escHtml(state.cycleError || '需要本地数据服务（' + (location.port || '8765') + ' 端口）在线才能判断周期阶段')}</div>
      </div>
    </div>`;
    return;
  }

  const T = c.metrics || {};
  const P = T.prev || {};
  const dZt = T.dLimitUp != null ? T.dLimitUp : (P.limitUp != null ? T.limitUp - P.limitUp : null);
  const pct = Math.max(0, Math.min(100, c.positionPct || 0));

  // 三个最该看的数字（教材口径：涨停家数看赚钱效应、炸板率看强硬度、最高板看高度）
  const facts = [
    { k: '涨停家数', v: T.limitUp != null ? T.limitUp : '—', u: '家',
      d: dZt != null ? `${dZt >= 0 ? '+' : ''}${dZt}` : '', up: dZt > 0, hint: '赚钱效应的宽度' },
    { k: '炸板率', v: T.brokenRate != null ? T.brokenRate.toFixed(1) : '—', u: '%',
      d: T.dBrokenRate != null ? `${T.dBrokenRate >= 0 ? '+' : ''}${T.dBrokenRate.toFixed(1)}` : '',
      up: T.dBrokenRate < 0, hint: '封板质量，越低越好' },
    { k: '最高板', v: T.maxBoards != null ? T.maxBoards : '—', u: '板',
      d: T.dMaxBoards != null ? `${T.dMaxBoards >= 0 ? '+' : ''}${T.dMaxBoards}` : '', up: T.dMaxBoards > 0,
      hint: '市场高度标杆' },
    { k: '连板家数', v: T.multiBoards != null ? T.multiBoards : '—', u: '家',
      d: T.dMultiBoards != null ? `${T.dMultiBoards >= 0 ? '+' : ''}${T.dMultiBoards}` : '', up: T.dMultiBoards > 0,
      hint: '梯队厚度' }
  ];

  const phaseCls = 'dv-' + c.phase;
  host.innerHTML = `
  <div class="dv-card ${phaseCls}">
    <div class="dv-main">
      <div class="dv-left">
        <div class="dv-tag">今日结论 · ${escHtml(c.season || '')}</div>
        <div class="dv-title"><span class="dv-emoji">${c.emoji}</span>${escHtml(c.name)}</div>
        <div class="dv-line">${escHtml(c.action)}</div>
      </div>
      <div class="dv-pos">
        <div class="dv-pos-num">${pct}<small>%</small></div>
        <div class="dv-pos-lbl">建议总仓位</div>
      </div>
    </div>

    <div class="dv-facts">
      ${facts.map(f => `<div class="dv-fact">
        <div class="dv-fk">${escHtml(f.k)}</div>
        <div class="dv-fv">${f.v}<small>${f.u}</small>${f.d ? `<em class="${f.up ? 'up' : 'down'}">${f.d}</em>` : ''}</div>
        <div class="dv-fh">${escHtml(f.hint)}</div>
      </div>`).join('')}
    </div>

    ${(c.warnings || []).length ? `<div class="dv-warn">⚠ ${escHtml(c.warnings[0])}</div>` : ''}

    <div class="dv-nav">
      <button class="dv-btn" data-goto-view="recommend">看周期阶段详情 →</button>
      <button class="dv-btn" data-goto-view="tactics">9:25 竞价博弈 →</button>
      <button class="dv-btn" data-goto-view="portfolio">持仓处置建议 →</button>
      <span class="dv-base">依据 ${escHtml((c.citation || '').split('；')[0])}</span>
    </div>
  </div>`;
}

/** 全局导航委托：任何带 data-goto-view 的按钮都跳到对应视图 */
/** 侧栏底部显示当前版本（读 VERSION 文件，缺失就留 —） */
async function showAppVersion() {
  const el = document.getElementById('appVer');
  if (!el) return;
  try {
    const r = await fetch('VERSION', { cache: 'no-store' });
    const v = (await r.text()).trim();
    if (v) el.textContent = 'v' + v;
  } catch (e) { /* 离线打开时忽略 */ }
}

function bindViewJump() {
  if (window.__viewJumpBound) return;
  window.__viewJumpBound = true;
  document.addEventListener('click', e => {
    const btn = e.target && e.target.closest ? e.target.closest('[data-goto-view]') : null;
    if (!btn) return;
    e.preventDefault();
    const tab = document.querySelector(`[data-view="${btn.dataset.gotoView}"]`);
    if (tab) tab.click();
  });
}

function renderStatCards() {
  const a = state.analyses;
  const wl = state.watchlist.filter(c => a.some(x => x.code === c));
  const up = a.filter(x => x.changePct > 0).length;
  const highRisk = a.filter(x => x.riskLevel >= 3).length;
  const buySignals = a.filter(x => x.signals && x.signals.some(s => s.type === 'buy')).length;
  const sellSignals = a.filter(x => x.signals && x.signals.some(s => s.type === 'sell')).length;
  const missing = state.watchlist.length - wl.length;

  const cards = [
    { icon: '📋', label: '我的自选', value: state.watchlist.length, unit: '只',
      sub: missing > 0 ? `${wl.length} 只已出分析，${missing} 只缺数据` : `${wl.length} 只全部已出分析`, cls: 'blue' },
    { icon: '📈', label: '今日上涨', value: up, unit: '只',
      sub: a.length ? `占已分析 ${(up / a.length * 100).toFixed(0)}%` : '暂无数据', cls: 'red' },
    { icon: '🟢', label: '买入信号', value: buySignals, unit: '只',
      sub: '指标共振触发', cls: 'green' },
    { icon: '🔴', label: '卖出/减仓信号', value: sellSignals, unit: '只',
      sub: '优先处理这一栏', cls: 'orange' },
    { icon: '⚠️', label: '高风险标的', value: highRisk, unit: '只',
      sub: '风险 ≥ 3 级，控制仓位', cls: 'purple' }
  ];
  document.getElementById('statCards').innerHTML = cards.map(c => `
    <div class="stat-card ${c.cls}">
      <div class="stat-label"><span class="sc-icon">${c.icon}</span>${c.label}</div>
      <div class="stat-value">${c.value}<small>${c.unit}</small></div>
      <div class="stat-sub">${c.sub}</div>
    </div>`).join('');
}

function renderMarketMini() {
  const m = state.marketCtx;
  const idx = state.snapshot.market.indices || [];
  document.getElementById('marketMini').innerHTML = `
    <div class="panel-title">市场概览 <span class="badge ${m.regime === '弱势调整' ? 'green' : 'red'}">${m.regime}</span></div>
    <div class="idx-grid">${idx.map(i => `
      <div class="idx-item">
        <div class="idx-name">${i.name}</div>
        <div class="idx-price ${i.changePct >= 0 ? 'up' : 'down'}">${num(i.price).toFixed(2)}</div>
        <div class="idx-chg ${i.changePct >= 0 ? 'up' : 'down'}">${i.changePct >= 0 ? '+' : ''}${num(i.changePct).toFixed(2)}%</div>
      </div>`).join('')}</div>
    <div class="market-desc">${m.regimeDesc}</div>
    <div class="market-metrics">
      <div><span>热点板块</span><b>${(m.hotSectors || []).slice(0, 3).map(x => x.name).join('、') || '—'}</b></div>
      <div><span>主力净流入TOP3</span><b>${m.fundFlowTop3Yi.toFixed(1)} 亿</b></div>
      <div><span>市场宽度</span><b>${(m.breadth * 100).toFixed(0)}% 上涨</b></div>
    </div>`;
}

function renderTopRecommend() {
  const host = document.getElementById('topRecommend');
  if (!host) return;
  const d = state.dragonResult;
  const relay = (d && d.relay) || [];

  // 优先展示龙轩龙战法今日候选；池子没取到时回退到趋势评分榜
  if (d) {
    const rows = relay.slice(0, 5);
    host.innerHTML = `
      <div class="panel-title">今日短线候选 <small class="pt-hint">龙轩龙战法 · 接力 ${d.counts ? d.counts.relayQualified : 0} 只</small>
        <button class="link-btn" data-goto="recommend">查看全部 →</button></div>
      ${rows.length ? `<table class="mini-table"><thead><tr><th>#</th><th>股票</th><th>板型</th><th>评分</th><th>次日竞价买点</th></tr></thead><tbody>
      ${rows.map((x, i) => `<tr data-code="${x.code}" class="clickable-row">
        <td class="rank">${i + 1}</td>
        <td><b>${escHtml(x.name)}</b><br><small>${x.code}</small></td>
        <td><small>${escHtml(x.boardType || x.type || '—')}</small></td>
        <td><span class="score-badge">${x.score != null ? x.score : '—'}</span></td>
        <td class="reason-cell"><small>${escHtml((x.plan && (x.plan.buyZone || x.plan.entry)) || '—')}</small></td>
      </tr>`).join('')}
      </tbody></table>` : `<div class="empty">今日没有评分达标的接力标的，空仓就是操作</div>`}
      <div class="mini-note">仅作“明天谁会被抢”的观察排序，接力打板经 240 日回测为负期望，不构成买入依据</div>`;
    host.querySelectorAll('.clickable-row').forEach(tr => {
      tr.addEventListener('click', () => openDetail(tr.dataset.code));
    });
    host.querySelector('[data-goto="recommend"]')?.addEventListener('click', () => {
      document.querySelector('[data-view="recommend"]')?.click();
    });
    return;
  }

  const recs = state.recommendations.slice(0, 5);
  host.innerHTML = `
    <div class="panel-title">趋势评分榜 <small class="pt-hint">等待短线池数据…</small>
      <button class="link-btn" data-goto="recommend">查看全部 →</button></div>
    <table class="mini-table"><thead><tr><th>#</th><th>股票</th><th>评分</th><th>风险</th><th>核心理由</th></tr></thead><tbody>
    ${recs.map(r => `<tr data-code="${r.code}" class="clickable-row">
      <td class="rank">${r.rank}</td>
      <td><b>${r.name}</b><br><small>${r.code}</small></td>
      <td><span class="score-badge">${r.score}</span></td>
      <td><span class="risk-tag r${r.riskLevel}">${r.riskLabel}</span></td>
      <td class="reason-cell">${r.reasons[0] || '—'}</td>
    </tr>`).join('')}
    </tbody></table>`;
  document.querySelectorAll('#topRecommend .clickable-row').forEach(tr => {
    tr.addEventListener('click', () => openDetail(tr.dataset.code));
  });
  document.querySelector('#topRecommend [data-goto="recommend"]')?.addEventListener('click', () => {
    document.querySelector('[data-view="recommend"]')?.click();
  });
}

/** 盘中一切展示价格的地方都要走这里：实时报价覆盖静态快照价。
 *  之前速览/列表读 state.analyses 里的昨日快照，导致龙江交通已跌到 4.50 还显示涨停 4.61。 */
function liveAnalysis(a) {
  if (!a) return a;
  const q = (state.realtimeQuotes || {})[a.code];
  if (!q || q.price == null) return a;
  return Object.assign({}, a, {
    price: q.price,
    changePct: q.changePct != null ? q.changePct : a.changePct,
    preClose: q.preClose != null ? q.preClose : a.preClose,
    open: q.open != null ? q.open : a.open,
    high: q.high != null ? q.high : a.high,
    low: q.low != null ? q.low : a.low,
    volumeRatio: q.volumeRatio != null ? q.volumeRatio : a.volumeRatio,
    turnoverRate: q.turnoverRate != null ? q.turnoverRate : a.turnoverRate,
    quoteTime: q.time || a.quoteTime,
    realtime: true,
  });
}

/** 实时行情时间：14:56:40 这样展示，方便一眼看出数据新不新 */
function quoteClock() {
  const ts = Object.values(state.realtimeQuotes || {}).map(q => q && q.time).filter(Boolean);
  if (!ts.length) return '';
  const t = String(ts[0]);
  if (/^\d{14}$/.test(t)) return t.slice(8, 10) + ':' + t.slice(10, 12) + ':' + t.slice(12, 14);
  return t;
}

function renderWatchBrief() {
  const list = state.watchlist.map(c => liveAnalysis(state.analyses.find(a => a.code === c))).filter(Boolean);
  const qt = quoteClock();
  document.getElementById('watchBrief').innerHTML = `
    <div class="panel-title">自选股速览 ${qt ? '<span class="wq-clock" title="行情时间">实时 ' + qt + '</span>' : ''} <button class="link-btn" data-goto-watch="watchlist">管理 →</button></div>
    <div class="watch-grid">${list.map(a => `
      <div class="watch-chip clickable" data-code="${a.code}">
        <div class="wc-name">${a.name}</div>
        <div class="wc-price ${a.changePct >= 0 ? 'up' : 'down'}">${num(a.price).toFixed(2)} <small>${a.changePct >= 0 ? '+' : ''}${num(a.changePct).toFixed(2)}%</small></div>
        <div class="wc-score">评分 <b>${a.score}</b> <span class="risk-tag r${a.riskLevel}">${a.riskLabel}</span></div>
      </div>`).join('') || '<div class="empty">自选股为空，点击「管理自选股」添加</div>'}</div>`;
  document.querySelectorAll('#watchBrief .clickable').forEach(el => {
    el.addEventListener('click', () => openDetail(el.dataset.code));
  });
  document.querySelector('[data-goto-watch]')?.addEventListener('click', () => {
    document.querySelector('[data-view="watchlist"]').click();
  });
}

function renderAllocationChart() {
  const scores = state.analyses.slice(0, 10);
  const el = document.getElementById('scoreChart');
  if (!el) return;
  if (state.charts.score) state.charts.score.destroy();
  state.charts.score = new Chart(el.getContext('2d'), {
    type: 'bar',
    data: {
      labels: scores.map(x => x.name),
      datasets: [{
        label: '综合评分',
        data: scores.map(x => x.score),
        backgroundColor: scores.map(x => x.score >= 70 ? '#c0392b' : x.score >= 55 ? '#e67e22' : '#7f8c8d'),
        borderRadius: 4
      }]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { display: false }, title: { display: true, text: '股票池综合评分排名（前10）' } },
      scales: { y: { beginAtZero: true, max: 100 } }
    }
  });
}

/* ============ 视图2：自选股 ============ */

function renderWatchlist() {
  renderWatchGuide();
  renderWatchPlain();
  renderWatchHint();
  renderWatchGroups();
  renderWatchBasis();
}

/** 自选股数据来源与补齐状态：解决"通达信有、工作台不显示"的困惑 */
function renderWatchHint() {
  const el = document.getElementById('watchHint');
  if (!el) return;
  const total = (state.watchlist || []).length;
  const shown = (state.watchlist || []).filter(c => state.analyses.some(a => a.code === c)).length;
  const pending = state.watchFill.pending || 0;
  const failed = (state.watchFill.failed || []).length;
  const srcText = (state.tdxSources || []).map(s => `${s.file} ${s.count} 只`).join(' / ');
  el.innerHTML = `
    <span>十日追龙 <b>${total}</b> 只 · 已出分析 <b>${shown}</b> 只</span>
    ${state.tenDayRank ? `<span class="wh-src">${state.tenDayRank.tradeDate} 主板10日涨幅榜前30（样本 ${state.tenDayRank.ranked}）</span>` : ''}
    <button class="mini-btn" id="tenDayRefreshBtn">刷新十日榜</button>
    ${pending ? `<span class="wh-load">正在补 ${pending} 只行情…</span>` : ''}
    ${failed ? `<span class="wh-warn">${failed} 只无有效日K（停牌/新股/代码异常），无法分析</span>` : ''}
    ${srcText ? `<span class="wh-src">通达信文件：${srcText}</span>` : ''}
    ${(state.tdxPending || []).length ? `<button class="mini-btn" id="watchImportBtn">导入通达信未同步的 ${state.tdxPending.length} 只</button>` : ''}
    ${total > shown && !pending ? `<button class="mini-btn" id="watchFillBtn">补齐未显示的自选股行情</button>` : ''}
    <span class="wh-note">通达信运行时 zxg.blk 可能滞后于界面，关闭通达信后点「同步通达信自选」最准</span>
  `;
  document.getElementById('watchImportBtn')?.addEventListener('click', () => {
    state.watchlist = [...new Set([...state.watchlist, ...(state.tdxPending || [])])];
    state.tdxPending = [];
    saveWatchlist(); render();
    fillWatchlistData();
    showToast('已导入通达信自选股，正在补行情…');
  });
  document.getElementById('watchFillBtn')?.addEventListener('click', () => {
    state.watchFill.failed = [];
    fillWatchlistData();
  });
}

function getFilteredStocks() {
  let list = state.watchlist.map(c => liveAnalysis(state.analyses.find(a => a.code === c))).filter(Boolean);
  if (state.search) {
    list = list.filter(a => a.name.includes(state.search) || a.code.includes(state.search) || (a.sector || '').includes(state.search));
  }
  if (state.filterRisk !== 'all') list = list.filter(a => a.riskLevel === Number(state.filterRisk));
  if (state.filterSignal !== 'all') {
    list = list.filter(a => a.signals.some(s => s.type === state.filterSignal));
  }
  const key = state.sortField;
  list.sort((a, b) => {
    let va = key === 'changePct' ? a.changePct : key === 'price' ? a.price : a.score;
    let vb = key === 'changePct' ? b.changePct : key === 'price' ? b.price : b.score;
    return state.sortDir === 'desc' ? vb - va : va - vb;
  });
  return list;
}

/* ---- 自选股：结论先行（分组 → 一句话诊断 → 详情） ---- */

/** 评分档位，与页面上的标尺一一对应 */
function scoreBand(score) {
  const v = Number(score) || 0;
  if (v >= 75) return { key: 'strong', label: '强' };
  if (v >= 60) return { key: 'mid', label: '中' };
  if (v >= 45) return { key: 'weak', label: '偏弱' };
  return { key: 'bad', label: '弱' };
}

/**
 * 一句话诊断：直接用大白话翻译层
 * 返回 { text: 人话结论, tone, can, canText }，术语解释留在详情页
 */
function watchOneLiner(a) {
  if (!a || !a.indicators || !a.indicators.summary) {
    return { text: '日K 数据不够，没法判断趋势（可能停牌、次新或代码有问题），先别动它', tone: 'none', can: 'none', canText: '数据不足' };
  }
  if (window.PLAIN) {
    const w = PLAIN.watch(a, PLAIN.getCap());
    const toneMap = { buy: 'buy', wait: 'watch', no: 'sell', none: 'none' };
    return { text: w.head, tone: toneMap[w.can] || 'watch', can: w.can, canText: w.canText, detail: w, basis: w.basis || null };
  }
  const s = a.indicators.summary;
  const buy = a.signals.filter(x => x.type === 'buy').length;
  const sell = a.signals.filter(x => x.type === 'sell').length;
  const ma20 = s.ma20;
  if (!s.shortAboveLong) {
    return { text: ma20 && a.price < ma20
      ? `趋势向下，价格在 20 日线（${ma20.toFixed(2)}）下面，现在买是接刀子`
      : '均线还没转多头，等它站上 20 日线再说',
      tone: 'sell', can: 'no', canText: '现在别买' };
  }
  if (sell >= 2) return { text: `已经出现 ${sell} 个卖出信号，该减不该买`, tone: 'sell', can: 'no', canText: '该减仓' };
  if (buy >= 2) return { text: `技术面有 ${buy} 个转强信号，但教材要求先核对非退潮期、近期涨停、板块龙头/前排、支撑位盘中确认，不能凭信号直接买（庄主《龙头低吸战法》）`, tone: 'buy', can: 'buy', canText: '教材参考', basis: (window.TEACH || {}).low || null };
  if (buy >= 1) return { text: '趋势刚转强，教材只给「试错3成、单只7成极限」的仓位原则，不构成买入指令（周期女王《确认攻击的识别与把握》）', tone: 'buy', can: 'wait', canText: '教材参考：试错', basis: (window.TEACH || {}).attack || null };
  return { text: '方向偏多但没有买点，拿着可以，别追', tone: 'watch', can: 'wait', canText: '先看着' };
}

/**
 * 三档分组：教材四前提是一票否决的硬门槛，不满足就不许进低吸组。
 * 分组优先级：前提不满足 → weak；待确认 → mid；四条全过 → 再看技术面。
 */
function watchGroupOf(a) {
  const pq = window.PLAIN && window.PLAIN.prereq ? PLAIN.prereq(a, prereqCtx(a)) : null;
  if (pq) {
    if (pq.verdict === 'no') return 'weak';   // 教材前提不满足：直接踢出低吸组
    if (pq.verdict === 'wait') return 'mid';  // 待盘中确认：也不冒充可低吸
  }
  const buy = a.signals.filter(x => x.type === 'buy').length;
  const sell = a.signals.filter(x => x.type === 'sell').length;
  const s = (a.indicators && a.indicators.summary) || {};
  const maOk = !!s.shortAboveLong;                       // 短期均线组在长期组上方
  const belowMa20 = !!(s.ma20 && a.price < s.ma20);
  if (!maOk && (sell > 0 || belowMa20)) return 'weak';   // 空头且跌破 MA20 / 有卖出信号
  if (maOk && buy > 0 && sell === 0) return 'focus';     // 四前提全过 + 技术面多头
  return 'mid';
}

const WATCH_GROUPS = [
  { key: 'focus', icon: '🔴', name: '教材参考：龙头低吸（盘中动作）', desc: '四条教材前提系统已全部核对通过，且技术面多头。低吸属盘中参考、不进竞价主干，不是明天开盘就买' },
  { key: 'mid', icon: '🟡', name: '等待确认，别动手', desc: '教材前提还有盘中项待确认，或方向不明、信号打架。前提确认前不买' },
  { key: 'weak', icon: '⚪', name: '现在别买，有票就减', desc: '教材前提不满足（含退潮 / 余温期空仓），或趋势向下、卖出信号已出。空仓正常' }
];

/**
 * 十日追龙 · 教材体检标签（2026-12-01 新增）
 * ① 周期女王《翻倍个股的表现形式》：一升（>100%）/ 鱼身（30%~80%，可介入）/ 鱼尾（>80%，规避）/ 鱼头（<30%，刺多）
 * ② 龙行刺《1期第5课》六条选股硬标准中可核对的项：15 元以下、流通盘小（十日榜只有总市值，按总市值口径标注）
 *    —— 这两条在本机回测里方向相反（见下方提示），所以只做提示，不改变分组与结论。
 */
function rankLxsBadges(a) {
  const rank = state.tenDayRank || null;
  const row = rank && rank.top30 ? rank.top30.find(x => String(x.code) === String(a.code)) : null;
  if (!row) return '';
  const out = [];
  const TBX = window.TEXTBOOK;
  if (TBX && TBX.yisheng) {
    const y = TBX.yisheng(row);
    const short = y.doubled ? '一升' : y.zone === 'body' ? '鱼身' : y.zone === 'tail' ? '鱼尾' : y.zone === 'head' ? '鱼头' : '—';
    const cls = y.doubled ? 'c-none' : (y.zone === 'body' ? 'c-buy' : (y.zone === 'tail' ? 'c-no' : 'c-wait'));
    out.push(`<span class="wl-rank-badge ${cls}" title="${esc(y.text)}">${esc(short)}</span>`);
  }
  // 龙行刺硬标准体检（仅提示，不改结论）
  const px = Number(row.price || 0);
  const mc = Number(row.mktcapWan || 0) / 10000;   // 万元 → 亿元
  if (px > 15) out.push(`<span class="wl-rank-badge c-wait" title="龙行刺《1期第7课》选股漏斗第3步：剔除价格>15元。本机回测该条件方向不明（胜率略降、均值略升），故只提示不否决。">价 ${px.toFixed(2)}>15</span>`);
  if (mc > 50) out.push(`<span class="wl-rank-badge c-wait" title="龙行刺《1期第5课》：总市值 50 亿以下。本机回测中「流通≤35亿」被证伪（S级 n=5 胜率20% 均值-7.41%），故只提示不否决。">总市值 ${mc.toFixed(0)}亿</span>`);
  return out.join('');
}

function watchRow(a) {
  const d = watchOneLiner(a);
  const band = scoreBand(a.score);
  const buy = a.signals.filter(x => x.type === 'buy').length;
  const sell = a.signals.filter(x => x.type === 'sell').length;
  const sig = buy || sell
    ? `${buy ? `<span class="sig buy">买${buy}</span>` : ''}${sell ? `<span class="sig sell">卖${sell}</span>` : ''}`
    : '<span class="sig neutral">无信号</span>';
  const pq = window.PLAIN && window.PLAIN.prereq ? PLAIN.prereq(a, prereqCtx(a)) : null;
  // 徽章跟核对结果走：不满足就别再挂"教材参考"，待确认也不冒充可买
  const canCls = pq && pq.verdict === 'no' ? 'c-no'
    : pq && pq.verdict === 'wait' ? 'c-wait'
      : d.can === 'buy' ? 'c-buy' : d.can === 'wait' ? 'c-wait' : d.can === 'none' ? 'c-none' : 'c-no';
  const badgeText = pq && pq.verdict === 'no' ? '别买'
    : pq && pq.verdict === 'wait' ? '待确认'
      : d.canText || '';
  const pqTag = pq ? `<span class="wl-pq pq-${pq.verdict}">${pq.verdict === 'ok' ? '✅ 四条已核对' : pq.verdict === 'no' ? '⛔ 前提不满足' : '⏳ ' + pq.items.filter(i => i.state === 'unknown').length + ' 条待盘中确认'}</span>` : '';
  const rankBadges = rankLxsBadges(a);
  return `<div class="wl-row" data-code="${a.code}">
    <div class="wl-id"><b>${a.name}</b><small>${a.code} · ${a.sector || '—'}${(a.concept || []).length ? '　' + a.concept.slice(0, 3).map(c => '#' + esc(c)).join(' ') : ''}</small>${rankBadges}</div>
    <div class="wl-diag t-${d.tone}"><span class="wl-can ${canCls}">${esc(badgeText)}</span>${esc(d.text)}${d.basis ? `<details class="wl-src"><summary>教材原文依据 · ${esc(d.basis.source)}</summary><div>${esc(d.basis.quote)}<br><small>出处：${esc(d.basis.file)}</small>${d.basis.limit ? `<br><small>边界：${esc(d.basis.limit)}</small>` : ''}</div></details>` : ''}${pqTag}</div>
    <div class="wl-sc">
      <span class="wl-bar"><i class="b-${band.key}" style="width:${Math.max(4, Math.min(100, a.score))}%"></i></span>
      <b>${a.score}</b><small>${band.label}</small>
    </div>
    <div class="wl-chg ${a.changePct >= 0 ? 'up' : 'down'}">${a.changePct >= 0 ? '+' : ''}${a.changePct.toFixed(2)}%</div>
    <div class="wl-risk r${a.riskLevel}">${a.riskLabel}风险</div>
    <div class="wl-sig">${sig}</div>
    <button class="mini-btn" data-remove="${a.code}">移除</button>
  </div>`;
}

/** 顶部一行总结：本金多少、能买几只、别碰几只 */
function renderWatchPlain() {
  const el = document.getElementById('watchPlain');
  if (!el || !window.PLAIN) return;
  const all = (state.watchlist || []).map(c => state.analyses.find(a => a.code === c)).filter(Boolean);
  if (!all.length) { el.innerHTML = ''; return; }
  const cap = PLAIN.getCap();
  // 统计口径跟分组一致：四前提全过才算教材参考，待确认单列，不满足一律进别碰
  const buckets = { focus: [], mid: [], weak: [] };
  all.forEach(a => buckets[watchGroupOf(a)].push(a));
  const nBuy = buckets.focus.length, nWait = buckets.mid.length, nNo = buckets.weak.length;
  const buyNames = buckets.focus.map(a => a.name);
  const blockedNames = buckets.weak.filter(a =>
    window.PLAIN && window.PLAIN.prereq && PLAIN.prereq(a, prereqCtx(a)).verdict === 'no').map(a => a.name);

  el.innerHTML = `
    <div class="wp-bar">
      <div class="wp-main">
        <b>按 ${PLAIN.money(cap)} 本金看：</b>
        自选 ${all.length} 只，
        <span class="wp-n c-buy">教材参考 ${nBuy} 只</span>、
        <span class="wp-n c-wait">等待确认 ${nWait} 只</span>、
        <span class="wp-n c-no">别碰 ${nNo} 只</span>
        ${buyNames.length ? `<div class="wp-names">四条前提全过的教材参考（盘中动作，非买入指令）：${buyNames.slice(0, 5).map(esc).join('、')}</div>` : '<div class="wp-names">没有一只四条前提全部通过 —— 空仓正常，不是错过。</div>'}
        ${blockedNames.length ? `<div class="wp-names">前提不满足已踢出低吸组：${blockedNames.slice(0, 6).map(esc).join('、')}</div>` : ''}
        <div class="wp-basis-note">依据：${esc(((window.TEACH || {}).low || {}).quote || '')}（庄主《龙头低吸战法》）；周期女王《确认攻击的识别与把握》：试错3成、单只7成是极限。低吸是盘中动作，不进竞价主干；本账户 9:25 选股、9:30 开盘后全天（至 14:57）符合条件即买，14:57 后停止开新仓。</div>
      </div>
      <div class="pc-cap">
        <label>我的本金</label>
        <input id="watchCap" type="number" min="5000" step="10000" value="${cap}">
        <button class="mini-btn" id="watchCapSave">按这个算</button>
      </div>
    </div>`;

  const save = () => {
    const v = Number(document.getElementById('watchCap').value);
    if (!PLAIN.setCap(v)) { showToast('本金至少 5000 元'); return; }
    showToast('已按 ' + PLAIN.money(PLAIN.getCap()) + ' 本金重算');
    renderWatchlist();
    if (state.auctionResult) renderAuction();
  };
  document.getElementById('watchCapSave')?.addEventListener('click', save);
  document.getElementById('watchCap')?.addEventListener('keydown', e => { if (e.key === 'Enter') save(); });
}

function renderWatchGroups() {
  const el = document.getElementById('watchGroups');
  if (!el) return;
  const list = getFilteredStocks();
  if (!list.length) {
    const total = (state.watchlist || []).length;
    const analyzed = (state.watchlist || []).filter(c => state.analyses.some(a => a.code === c)).length;
    const msg = (total > analyzed)
      ? `榜单 ${total} 只的行情分析还没补齐（已出分析 ${analyzed} 只）；点上方「补齐未显示的自选股行情」，或稍后刷新十日榜。`
      : '这一页没有标的可显示。<br><small>点右上「+ 添加自选股」加标的；如果你刚才设了风险等级或信号筛选，先把上面两个下拉框改成「全部」。</small>';
    el.innerHTML = `<div class="wl-empty">${msg}</div>`;
    return;
  }
  const buckets = { focus: [], mid: [], weak: [] };
  list.forEach(a => (buckets[watchGroupOf(a)] || buckets.mid).push(a));

  el.innerHTML = WATCH_GROUPS.map(g => {
    const rows = buckets[g.key];
    if (!rows.length) return '';
    return `<div class="wl-group g-${g.key}">
      <div class="wl-gh">
        <span class="wl-icon">${g.icon}</span><b>${g.name}</b><em>${rows.length} 只</em>
        <span class="wl-gd">${g.desc}</span>
      </div>
      ${rows.map(watchRow).join('')}
    </div>`;
  }).join('');

  el.querySelectorAll('.wl-row').forEach(row => {
    row.addEventListener('click', e => {
      if (e.target.closest('[data-remove]')) return;
      openDetail(row.dataset.code);
    });
  });
  el.querySelectorAll('[data-remove]').forEach(btn => btn.addEventListener('click', e => {
    e.stopPropagation();
    state.watchlist = state.watchlist.filter(c => c !== btn.dataset.remove);
    saveWatchlist(); render(); showToast('已移除自选股');
  }));
}

/** 顶部阅读指南：只渲染一次，不随筛选变化 */
function renderWatchGuide() {
  const el = document.getElementById('watchGuide');
  if (!el) return;
  el.innerHTML = `
    <div class="wl-guide">
      <div class="wg-head"><b>这一页只回答一个问题：明天开盘，这只票我该买、该等、还是该卖</b>
        <span>三步：看颜色 → 读那句话 → 想知道为什么就点名字</span></div>
      <div class="wg-steps">
        <div><i>1</i><b>先看颜色</b><p>🔴 红 = 四条前提系统全核对通过，才算教材参考（盘中动作，不是明天开盘就买）；🟡 黄 = 前提还有项待确认，别动手；⚪ 灰 = 前提不满足 / 退潮期空仓，别碰。<b>前提不满足的票不会出现在红色组里。</b></p></div>
        <div><i>2</i><b>再读那句话</b><p>每只票后面跟一句大白话，说清现在什么状况、你该干什么。<b>看到"现在别买"就真的别买</b>；看到红色也要先点开「教材原文依据」核对前提。</p></div>
        <div><i>3</i><b>要动手才看细节</b><p>点开红色行的「教材原文依据」，对照四个前提（非退潮期 / 近期涨停 / 板块龙头或前排 / 支撑位盘中确认）逐条核对；不全就不买，空仓正常。</p></div>
      </div>
      <div class="wg-scale">
        <span class="wgs-t">评分标尺</span>
        <span class="wgs"><i class="b-strong"></i>≥75 强</span>
        <span class="wgs"><i class="b-mid"></i>60–74 中</span>
        <span class="wgs"><i class="b-weak"></i>45–59 偏弱</span>
        <span class="wgs"><i class="b-bad"></i>&lt;45 弱</span>
        <span class="wgs-note">分数只说明"技术状态强不强"，<b>不代表能买</b>。所有"能买 / 低吸"的判断都必须附教材原文（每行「教材原文依据」可点开），没有原文的一律不买；退潮 / 余温期按教材空仓。</span>
      </div>
    </div>`;
}

/** 页脚：每个数字的算法出处 + 失效场景，避免把评分当信仰 */
function renderWatchBasis() {
  const el = document.getElementById('watchBasis');
  if (!el) return;
  const rows = [
    ['综合评分',
      '趋势 30% + 技术 25% + 资金 20% + 基本面 15% + 风格 10%，再按风险等级每级乘 −18%',
      '《指标速查表》§三 三层组合流程：方向 → 择时 → 执行 → 退出',
      '震荡市里均线反复穿插，分数会在 45–65 之间来回跳，不能当买卖点用'],
    ['趋势维度（30%）',
      '短期均线组（EMA10 起的 5 层 EMA3 递进）与长期均线组（EMA45 起 5 层）的上下关系；价格 vs MA20/MA60；20 日、60 日涨幅',
      '《通达信指标知识整理》MOS看盘系统：短期组在长期组上方为多头，反之为空头',
      '横盘时两组贴合，"多头/空头"没有方向含义，此时分数参考价值最低'],
    ['技术维度（25%）',
      '趋势线（55 日）≤13 且变化率 >13 记买入；≥90 记卖临界；MACD 金叉/死叉；顶/底背离结构',
      '《指标速查表》§二 信号速记（T2.0 副图2、MOS看盘系统）',
      '单边下跌中趋势线会长期趴在 13 以下，反复触发"准备现金"，那是下跌中继不是买点'],
    ['资金维度（20%）',
      '类 MACD 能量柱的正负，判断主力进 / 撤',
      'MOS看盘系统 副图能量柱',
      '只看方向不看大小，缩量上涨也会是正柱，容易高估'],
    ['风险维度',
      'ATR 波动幅度 + 价格相对支撑 / 阻力的位置 + 买卖信号冲突数，合成 0–4 级',
      '《指标速查表》：阻力 = 昨收与最高取大 + 振幅 × 7/8；支撑 = 昨收与最低取小 + 振幅 × 0.5/8',
      '支撑阻力是**当日分时口径**，隔夜后失效，不能直接当波段止损'],
    ['买入 / 卖出信号',
      '把上面各条指标信号逐条列出：买 = 转强证据，卖 = 转弱证据，两者都有就是分歧',
      '三层流程：方向（MOS 看盘系统）→ 择时（T2.0 副图2）→ 执行（T2.0 分时主图）',
      '信号只是"条件成立"不等于"一定涨"；题材、大盘系统性风险、突发利空指标看不到'],
    ['买入 / 低吸判断',
      '均线多头 + 转强信号只给「教材参考」，不直接给买入指令；退潮期、近期涨停、板块龙头或前排、支撑位盘中确认需人工对照原文核对',
      '庄主《龙头低吸战法》：退潮期不做低吸，买点 = 支撑位 = 筹码集中位置 = 主力成本；周期女王《确认攻击的识别与把握》：试错3成、单只7成是极限',
      '原文在 data/教材提取/视频转写/庄主_龙头低吸战法.md、周期女王_确认攻击的识别与把握.md；竞价高开 4~7% 来自 T+1 回测不是教材原文；低吸是盘中动作，不进竞价主干']
  ];
  el.innerHTML = `<details class="wl-basis">
    <summary>评分口径与教材依据（点开看每个数字怎么来的）</summary>
    <table class="basis-table">
      <thead><tr><th style="width:110px">看什么</th><th>系统怎么算</th><th style="width:220px">教材 / 源码依据</th><th style="width:230px">什么时候会失效</th></tr></thead>
      <tbody>${rows.map(r => `<tr>
        <td><b>${r[0]}</b></td>
        <td>${r[1]}</td>
        <td class="bt-src">${r[2]}</td>
        <td class="bt-limit">${r[3]}</td>
      </tr>`).join('')}</tbody>
    </table>
    <p class="basis-note">公式原文可在 <code>指标知识库/指标速查表.md</code>、<code>指标知识库/通达信指标知识整理.md</code>、<code>T2.0指标源码/</code> 里逐条核对；教材原文在 <code>data/教材提取/视频转写/</code>（庄主《龙头低吸战法》、周期女王《确认攻击的识别与把握》）。教材仍在持续转写，未完成转写的内容不拿来当买点依据。</p>
  </details>`;
}

function showAddModal() {
  document.getElementById('addModal').classList.add('show');
  document.getElementById('modalSearch').value = '';
  renderModalCandidates();
}
function closeModal() { document.getElementById('addModal').classList.remove('show'); }
function renderModalCandidates() {
  const kw = document.getElementById('modalSearch').value.trim();
  const list = state.analyses.filter(a =>
    (!kw || a.name.includes(kw) || a.code.includes(kw)) && !state.watchlist.includes(a.code));
  document.getElementById('modalCandidates').innerHTML = list.map(a => `
    <label class="candidate"><input type="checkbox" value="${a.code}"> <span>${a.name} <small>${a.code}</small></span> <span class="score-badge">${a.score}</span></label>
  `).join('') || '<div class="empty">没有可添加的股票</div>';
}
function confirmAddWatch() {
  const checked = [...document.querySelectorAll('#modalCandidates input:checked')].map(x => x.value);
  state.watchlist = [...new Set([...state.watchlist, ...checked])];
  saveWatchlist(); closeModal(); render(); showToast(`已添加 ${checked.length} 只自选股`);
}

/* ============ 视图3：龙轩龙战法 ============ */

function escHtml(t) {
  return String(t == null ? '' : t)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
function esc(t) { return escHtml(t); }

/* ---------- 周期状态辅助（女王六阶段 / 庄主五阶段，各归各叫法） ---------- */
function phaseEmoji(phase) {
  const map = {
    confirm: '🟥', yunhua: '🟧', yuwin: '🟨', cut: '🟦', retreat: '🟩', ice: '🧊',
    iceRepair: '🌱',
    start: '🟢', ferment: '🟠', climax: '🟡', unknown: '⬜'
  };
  return map[phase] || '⬜';
}
function phaseName(phase) {
  const map = {
    confirm: '确认攻击·夏', yunhua: '运化攻击·春', yuwin: '余温期·秋冬交界',
    cut: '切割期·秋冬→春', retreat: '退潮期·秋冬', ice: '冰点期·至暗',
    iceRepair: '冰点修复·春芽',
    start: '启动期·春试盘', ferment: '发酵期·春夏扩散', climax: '高潮期·夏末筑顶',
    unknown: '阶段不明·防守'
  };
  return map[phase] || '未知';
}

/* ============ 9:25 竞价博弈 ============ */

/**
 * 取当日竞价数据（9:25 后使用）。
 * 池子＝昨日涨停池+昨日炸板池+自选/持仓；用昨日身份 × 今日竞价强度判断
 * 今天有没有值得博弈的短线票。
 */
async function loadAuction(silent) {
  if (state.auctionLoading || !window.AUCTION) return;
  state.auctionLoading = true;
  state.auctionTried = true;
  const btn = document.getElementById('auctionRefreshBtn');
  if (btn && !silent) { btn.disabled = true; btn.textContent = '取数中…'; }
  try {
    const codes = [...new Set([
      ...(state.watchlist || []),
      ...(state.holdings || []).map(h => h.code)
    ])].filter(Boolean).join(',');
    const r = await fetch('api/auction?codes=' + encodeURIComponent(codes) + '&t=' + Date.now());
    const j = await r.json();
    if (!j.ok) throw new Error(j.error || '接口返回失败');
    state.auctionData = j.data;
    state.auctionError = null;
    state.auctionResult = AUCTION.build(j.data, {
      holdings: (state.holdings || []).map(h => h.code),
      watchlist: state.watchlist || []
    }, state.cycleResult);
    // 数据变了，发布素材要重新生成
    state.pubGroup = '';
    state.pubArticle = '';
    scheduleAuctionRefresh();
  } catch (e) {
    state.auctionError = '竞价数据获取失败：' + e.message;
    state.auctionResult = null;
  } finally {
    state.auctionLoading = false;
    if (btn) { btn.disabled = false; btn.textContent = '↻ 取当日竞价数据'; }
    if (state.activeView === 'tactics') render();
  }
}

/** 竞价窗口内自动刷新（9:20-9:35 每 30 秒），出窗口自动停 */
function scheduleAuctionRefresh() {
  if (state.auctionTimer) { clearInterval(state.auctionTimer); state.auctionTimer = null; }
  const now = new Date();
  const hm = now.getHours() * 100 + now.getMinutes();
  const inWindow = now.getDay() >= 1 && now.getDay() <= 5 && hm >= 920 && hm <= 935;
  if (!inWindow) return;
  state.auctionTimer = setInterval(() => {
    const t = new Date();
    const h = t.getHours() * 100 + t.getMinutes();
    if (h < 920 || h > 935) { clearInterval(state.auctionTimer); state.auctionTimer = null; return; }
    loadAuction(true);
  }, 30000);
}

/* ============ 自选股补数据 ============ */

/**
 * 自选股里不在快照池中的股票，补行情 + 日K，否则自选股页面根本不显示。
 * 之前"通达信明明有这些，工作台只显示 2 只"就是这个原因：
 * 数据池只有 21 只，与自选交集仅 2 只。
 */
async function fillWatchlistData() {
  if (state.watchFill.loading || !state.snapshot) return;
  const known = new Set(state.snapshot.stocks.map(s => s.code));
  const missing = (state.watchlist || []).filter(c => c && !known.has(c));
  if (!missing.length) return;
  state.watchFill.loading = true;
  state.watchFill.pending = missing.length;
  if (state.activeView === 'watchlist') renderWatchlist();
  try {
    const r = await fetch('api/watchdata?codes=' + encodeURIComponent(missing.join(',')) + '&t=' + Date.now());
    const j = await r.json();
    if (!j.ok) throw new Error(j.error || '接口返回失败');
    let added = 0;
    (j.data.stocks || []).forEach(s => {
      if (!s.kline || s.kline.length < 30) { state.watchFill.failed.push(s.code); return; }
      const q = s.quote || {};
      state.snapshot.stocks.push({
        code: s.code, name: s.name, setcode: s.setcode, sector: s.sector || '未分类',
        concept: s.concept || [],
        quote: {
          price: q.price, changePct: q.changePct, preClose: q.preClose, open: q.open,
          high: q.high, low: q.low, volume: q.volume, amount: q.amount,
          turnoverRate: q.turnoverRate, floatMv: q.floatMv, totalMv: q.totalMv,
          volumeRatio: q.volumeRatio, pe: q.pe, pb: q.pb
        },
        kline: s.kline, fundFlow: null, extra: true
      });
      state.watchFill.done.push(s.code);
      added++;
    });
    if (added) rebuild();
  } catch (e) {
    showToast('自选股行情补充失败：' + e.message);
  } finally {
    state.watchFill.loading = false;
    state.watchFill.pending = 0;
    render();
  }
}

/** 拉取涨停池/炸板池/跌停池/涨幅榜，并跑龙轩引擎 */
async function loadDragonPool() {
  if (state.dragonLoading || !window.DRAGON) return;
  state.dragonLoading = true;
  const btn = document.getElementById('poolRefresh');
  if (btn) { btn.disabled = true; btn.textContent = '加载中…'; }
  // 回测结论（静态文件，失败不影响主流程）
  if (!state.btDragon) {
    try {
      const br = await fetch('data/dragon-backtest-result.json?t=' + Date.now());
      if (br.ok) state.btDragon = await br.json();
    } catch (e) { /* 忽略 */ }
  }
  try {
    const r = await fetch('api/pool?t=' + Date.now());
    const j = await r.json();
    if (!j.ok) throw new Error(j.error || '接口返回失败');
    state.dragonData = j.data;
    state.dragonWarning = j.warning || null;
    state.dragonError = null;
    state.dragonResult = DRAGON.buildDragonPool(j.data, state.marketCtx);
  } catch (e) {
    state.dragonError = '短线池数据获取失败：' + e.message;
    state.dragonResult = null;
  } finally {
    state.dragonLoading = false;
    state.lastDragonAt = Date.now();
    if (btn) { btn.disabled = false; btn.textContent = '刷新数据'; }
    if (state.activeView === 'recommend') render();
  }
}

/**
 * 周期阶段机数据（周期女王体系）：近 40 日情绪序列 + 今日/昨日
 * 与龙轩四档并存——四档回答「今天强度多少」，阶段机回答「处在轮回哪一段」
 */
async function loadCycle() {
  if (state.cycleLoading) return;
  state.cycleLoading = true;
  try {
    const r = await fetch('api/cycle?t=' + Date.now());
    const j = await r.json();
    if (!j.ok) throw new Error(j.error || '接口返回失败');
    state.cycleData = j.data;
    // 判定用 base（最后一根完整交易日收盘）：9:15~15:00 当日池是残缺的，
    // 拿它判周期会永远判成冰点。today 只用于展示「今天实时跑到哪」
    const judgeOn = (j.data && (j.data.base || j.data.today)) || null;
    const gap = (j.data.historyGap || j.data.staleGap) || null;
    state.cycleResult = (window.CYCLE && judgeOn)
      ? CYCLE.judgeCycle(judgeOn, j.data.history, {
          prevPhase: state.cycleResult ? state.cycleResult.phase : null,
          dataGap: gap
        })
      : null;
    state.zzResult = (window.ZZ_CYCLE && judgeOn)
      ? ZZ_CYCLE.judgeZZCycle(judgeOn, j.data.history, { dataGap: gap })
      : null;
    state.lxsResult = (window.LXS_CYCLE && judgeOn)
      ? LXS_CYCLE.judgeLXSCycle(judgeOn, j.data.history, { dataGap: gap })
      : null;
    state.cycleError = null;
  } catch (e) {
    state.cycleError = '周期数据获取失败：' + e.message;
    state.cycleResult = null;
  } finally {
    state.cycleLoading = false;
    state.lastCycleAt = Date.now();
    if (['recommend', 'dashboard', 'market', 'today', 'papersim'].indexOf(state.activeView) >= 0) render();
  }
}

/* ================= 盘后复盘（落盘快照，可翻看历史交易日） ================= */

function recapEsc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function recapFmtDate(d) {
  if (!d) return '—';
  const s = String(d);
  return s.length === 8 ? s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6, 8) : s;
}

function recapFmtAmount(v) {
  if (v == null || isNaN(v)) return '—';
  return (Number(v) / 1e8).toFixed(1) + ' 亿';
}

async function loadRecap(date) {
  if (state.recap.loading) return;
  state.recap.loading = true;
  state.recap.selected = date || state.recap.selected || null;
  try {
    const params = [];
    if (state.recap.selected) params.push('date=' + encodeURIComponent(state.recap.selected));
    params.push('t=' + Date.now());
    const r = await fetch('api/recap?' + params.join('&'));
    const j = await r.json();
    if (!j.ok) throw new Error(j.error || '接口返回失败');
    state.recap.dates = j.data.dates || [];
    state.recap.current = j.data.current;
    state.recap.recap = j.data.recap;
    state.recap.error = null;
  } catch (e) {
    state.recap.error = '复盘数据获取失败：' + e.message;
    state.recap.recap = null;
  } finally {
    state.recap.loading = false;
    render();
  }
}

function recapMetric(label, value, cls) {
  return `<div class="rc-metric"><span class="rc-m-label">${label}</span>`
    + `<span class="rc-m-value ${cls || ''}">${value == null ? '—' : value}</span></div>`;
}

const RECAP_PICK_STATUS = {
  planned: '计划中', open: '已持仓', holding: '已持仓', closed: '已了结', skipped: '未触发'
};

function recapPickRow(x) {
  const esc = recapEsc;
  if (!x || !x.code) return '';
  const raw = x.status || 'planned';
  const st = RECAP_PICK_STATUS[raw] || raw;
  const stCls = (raw === 'open' || raw === 'holding') ? 'is-open' : (raw === 'closed' ? 'is-closed'
    : (raw === 'skipped' ? 'is-skip' : 'is-plan'));
  const mode = x.mode ? `<em class="rc-pick-mode">${esc(x.mode)}</em>` : '';
  const f2 = v => Number(v).toFixed(2);
  let px = '';
  let pnl = '';
  if (x.buyPrice != null) {
    px = '买 ' + f2(x.buyPrice) + (x.qty ? ' × ' + x.qty : '');
    if (raw === 'closed' && x.closePrice != null) px += ' → ' + f2(x.closePrice);
    if (x.positionPct != null) px += '　仓位 ' + Number(x.positionPct) + '%';
    if (x.pnlAmount != null) {
      const amt = Number(x.pnlAmount);
      const pct = x.pnlPct != null
        ? ' ' + (Number(x.pnlPct) > 0 ? '+' : '') + Number(x.pnlPct).toFixed(2) + '%' : '';
      pnl = `<span class="rc-pick-pnl ${amt >= 0 ? 'is-profit' : 'is-loss'}">`
        + (amt > 0 ? '+' : '') + Math.round(amt) + ' 元' + esc(pct) + '</span>';
    }
  } else {
    const lo = x.planLow != null ? f2(x.planLow) : null;
    const pp = x.planPrice != null ? f2(x.planPrice) : null;
    if (lo && pp && lo !== pp) px = '区间 ' + lo + '~' + pp;
    else if (lo || pp) px = '区间 ' + (lo || pp);
  }
  return `<li class="rc-pick"><b>${esc(x.code)}</b>${esc(x.name)}${mode}`
    + `<span class="rc-pick-st ${stCls}">${esc(st)}</span>`
    + (px ? `<span class="rc-pick-px">${esc(px)}</span>` : '') + pnl + `</li>`;
}

function renderRecapPicks(picks) {
  if (picks == null) {
    return `<div class="rc-picks"><div class="rc-picks-head">今日选票</div>`
      + `<div class="rc-picks-empty">该日复盘未记录选票</div></div>`;
  }
  if (!picks.length) {
    return `<div class="rc-picks"><div class="rc-picks-head">今日选票</div>`
      + `<div class="rc-picks-empty">当日未出票</div></div>`;
  }
  const cnt = {};
  picks.forEach(x => {
    let k = x.status || 'planned';
    if (k === 'holding') k = 'open';
    cnt[k] = (cnt[k] || 0) + 1;
  });
  const parts = [];
  if (cnt.open) parts.push(cnt.open + ' 只已持仓');
  if (cnt.planned) parts.push(cnt.planned + ' 只计划中');
  if (cnt.closed) parts.push(cnt.closed + ' 只已了结');
  if (cnt.skipped) parts.push(cnt.skipped + ' 只未触发');
  return `<div class="rc-picks"><div class="rc-picks-head">今日选票 <em>${picks.length} 只</em>`
    + (parts.length ? `<small>${esc(parts.join(' · '))}</small>` : '') + `</div>`
    + `<ul class="rc-pick-list">${picks.map(recapPickRow).join('')}</ul></div>`;
}

function renderRecapSchool(title, s, picks) {
  const esc = recapEsc;
  if (!s) {
    return `<div class="rc-school"><div class="rc-school-head"><span class="rc-school-emoji">—</span>`
      + `<div><h3>${esc(title)}</h3><p class="rc-school-phase">阶段不明</p></div></div>`
      + `<div class="rc-empty">本派判定数据不足，不臆测阶段</div>`
      + renderRecapPicks(picks) + `</div>`;
  }
  const reasons = (s.reasons || []).map(r => `<li>${esc(r)}</li>`).join('');
  const warnings = (s.warnings || []).map(w => `<li class="rc-risk">${esc(w)}</li>`).join('');
  const gates = (s.gates || []).map(g => `<span class="rc-gate">${esc(g.name || g)}</span>`).join('');
  let plan = '';
  if (s.nextUpgrade) plan += `<div class="rc-plan-row"><b>转好条件</b>：${esc(s.nextUpgrade)}</div>`;
  if (s.nextDowngrade) plan += `<div class="rc-plan-row"><b>转差信号</b>：${esc(s.nextDowngrade)}</div>`;
  const detailParts = [];
  if (s.desc) detailParts.push(`<p class="rc-desc">${esc(s.desc)}</p>`);
  if (gates) detailParts.push(`<div class="rc-gates">${gates}</div>`);
  if (reasons) detailParts.push(`<ul class="rc-reasons">${reasons}</ul>`);
  if (warnings) detailParts.push(`<ul class="rc-warnings">${warnings}</ul>`);
  if (plan) detailParts.push(`<div class="rc-plan">${plan}</div>`);
  const fold = detailParts.length
    ? `<details class="rc-fold"><summary>依据 / 明细</summary><div class="rc-fold-body">${detailParts.join('')}</div></details>` : '';
  return `<div class="rc-school">
    <div class="rc-school-head">
      <span class="rc-school-emoji">${esc(s.emoji || '•')}</span>
      <div><h3>${esc(title)}</h3><p class="rc-school-phase">${esc(s.name)}${s.season ? ' · ' + esc(s.season) : ''}</p></div>
      <span class="rc-position">${esc(s.position)}</span>
    </div>
    ${s.action ? `<div class="rc-action">${esc(s.action)}</div>` : ''}
    ${renderRecapPicks(picks)}
    ${fold}
  </div>`;
}

function renderRecapItem(x, kind) {
  const esc = recapEsc;
  if (!x) return '';
  const plan = x.plan || {};
  const px = x.changePct == null ? '' : (x.changePct >= 0 ? '+' : '') + Number(x.changePct).toFixed(2) + '%';
  const pxCls = x.changePct >= 0 ? 'up' : 'down';
  const meta = [x.sector, x.lbc ? x.lbc + '板' : '', x.boardType || '', x.grade ? '等级 ' + x.grade : '']
    .filter(Boolean).join(' · ');
  const score = x.score == null ? '' : `<span class="rc-item-score">评分 ${x.score}</span>`;
  const reasons = (x.reasons || []).map(r => `<li>${esc(r)}</li>`).join('');
  const risks = (x.risks || []).map(r => `<li class="rc-risk">${esc(r)}</li>`).join('');
  let planHtml = '';
  if (plan) {
    const rows = [];
    if (plan.type) rows.push(`<div class="rc-plan-row"><b>计划</b>：${esc(plan.type)}</div>`);
    if (plan.trigger) rows.push(`<div class="rc-plan-row"><b>触发</b>：${esc(plan.trigger)}</div>`);
    if (plan.entry) rows.push(`<div class="rc-plan-row"><b>买点</b>：${esc(plan.entry)}</div>`);
    if (plan.target) rows.push(`<div class="rc-plan-row"><b>目标</b>：${esc(plan.target)}</div>`);
    if (plan.stop) rows.push(`<div class="rc-plan-row"><b>止损</b>：${esc(plan.stop)}</div>`);
    if (plan.breakDown) rows.push(`<div class="rc-plan-row"><b>破位</b>：${esc(plan.breakDown)}</div>`);
    if (plan.position) rows.push(`<div class="rc-plan-row"><b>仓位</b>：${esc(plan.position)}</div>`);
    if (Array.isArray(plan.abandon) && plan.abandon.length) {
      rows.push(`<div class="rc-plan-row"><b>放弃</b>：<ul class="rc-abandon">`
        + plan.abandon.map(a => `<li>${esc(a)}</li>`).join('') + `</ul></div>`);
    }
    planHtml = rows.join('');
  }
  const itemDetail = [];
  if (reasons) itemDetail.push(`<ul class="rc-reasons">${reasons}</ul>`);
  if (risks) itemDetail.push(`<ul class="rc-warnings">${risks}</ul>`);
  if (planHtml) itemDetail.push(`<div class="rc-plan">${planHtml}</div>`);
  const itemFold = itemDetail.length
    ? `<details class="rc-fold"><summary>买点 / 风险明细</summary><div class="rc-fold-body">${itemDetail.join('')}</div></details>` : '';
  return `<div class="rc-item ${kind === 'watch' ? 'rc-item-watch' : ''}">
    <div class="rc-item-head">
      <span class="rc-item-name">${esc(x.name)}</span>
      <span class="rc-item-code">${esc(x.code)}</span>
      <span class="rc-item-px ${pxCls}">${px}</span>
      ${score}
    </div>
    <div class="rc-item-meta">${esc(meta)}</div>
    ${itemFold}
  </div>`;
}

function rcFmtActual(c) {
  if (c.actual == null) return '—';
  return c.pct ? Number(c.actual).toFixed(1) + '%' : String(c.actual);
}

/* 同阶段历史回验（data/phase-followback.json，由 server/backtest_phase_follow.js 产出）
   只回测结论层硬闸（冰点/冰点修复/退潮），口径是「情绪指标」，不是选股收益。 */
const PHASE_BACK_NAME = {
  ice: '冰点期', iceRepair: '冰点修复', retreat: '退潮期',
  cut: '切割期', yuwin: '余温期', yunhua: '运化攻击', confirm: '确认攻击', unknown: '其他（硬闸未触发）'
};

async function loadPhaseBack() {
  try {
    const r = await fetch('data/phase-followback.json?t=' + Math.floor(Date.now() / 1800000));
    if (!r.ok) return;
    state.phaseBack = await r.json();
    if (state.recap && state.recap.recap) renderRecap();
  } catch (e) { /* 静态表缺失不影响复盘主功能 */ }
}

function phaseBackLine(phase) {
  const d = state.phaseBack;
  if (!d || !d.byPhase || !d.range || !phase) return '';
  let g = d.byPhase[phase];
  let name = PHASE_BACK_NAME[phase] || phase;
  // 运化/确认/切割/余温这些阶段由三派阶段卡决定，历史上无法离线复现，
  // 统一落到「硬闸未触发日」那一组，并如实标注口径。
  if (!g || !g.verified) {
    g = d.byPhase.unknown;
    name = '硬闸未触发日（仓位由阶段卡定）';
  }
  if (!g || !g.verified) return '';
  const bits = [`「${name}」近 ${d.range.days} 个交易日出现 ${g.days} 次`];
  if (g.strongRate != null) bits.push(`次日情绪走强 ${g.strongRate}%（走强 ${g.strong} / 持平 ${g.flat} / 转弱 ${g.weak}）`);
  if (g.avgZtChg != null) bits.push(`次日涨停平均 ${g.avgZtChg > 0 ? '+' : ''}${g.avgZtChg}%`);
  if (g.avgPremium != null) bits.push(`当日涨停票次日溢价 ${g.avgPremium}%`);
  const tip = (d.meta && d.meta.strongNote) || '';
  return `<div class="rc-v-back" title="${recapEsc(tip)}">📊 同阶段历史：${recapEsc(bits.join('，'))}<i>（走强＝情绪回升口径，非选股收益）</i></div>`;
}

function renderRecapVerdict(v) {
  if (!v) return '';
  const cls = v.action === 'no-trade' ? 'defend' : (v.action === 'trial' ? 'trial' : 'attack');
  const crit = (v.criteria || []).map(c => {
    const tag = c.actual == null
      ? '<i class="rc-v-tag miss">缺数据</i>'
      : `<i class="rc-v-tag ${c.hit ? 'hit' : 'miss'}">${c.hit ? '命中' : '未命中'}</i>`;
    return `<li class="rc-v-crit ${c.hit ? 'is-hit' : ''}">
      <span class="rc-v-label">${recapEsc(c.label)}</span>
      <b class="rc-v-actual">${rcFmtActual(c)}</b>
      <span class="rc-v-thr">阈值 ${recapEsc(c.threshold)}</span>
      ${tag}
    </li>`;
  }).join('');
  const notes = (v.notes || []).map(n => `<li>${recapEsc(n)}</li>`).join('');
  const vDetail = [`<ul class="rc-v-crits">${crit}</ul>`];
  if (notes) vDetail.push(`<ul class="rc-v-notes">${notes}</ul>`);
  if (v.caliberNote) vDetail.push(`<div class="rc-v-caliber">${recapEsc(v.caliberNote)}</div>`);
  const vFold = `<details class="rc-fold"><summary>判据核对与备注</summary><div class="rc-fold-body">${vDetail.join('')}</div></details>`;
  return `<section class="rc-verdict rc-v-${cls}">
    <div class="rc-v-head">
      <span class="rc-v-action">${recapEsc(v.actionText)}</span>
      <span class="rc-v-phase">${v.phaseEmoji} ${recapEsc(v.phaseName)}</span>
    </div>
    <div class="rc-v-summary">${recapEsc(v.retreat.text)}；${recapEsc(v.ice.text)}${v.repair && v.repair.met ? '；' + recapEsc(v.repair.text) : ''}</div>
    <div class="rc-v-playbook">${recapEsc(v.playbook)}</div>
    ${v.followThrough ? `<div class="rc-v-follow ft-${recapEsc(v.followThrough.state || 'pending')}">↳ ${recapEsc(v.followThrough.text)}</div>` : ''}
    ${phaseBackLine(v.phase)}
    ${vFold}
  </section>`;
}

function renderRecap() {
  const body = document.getElementById('recapBody');
  const disclaimer = document.getElementById('recapDisclaimer');
  const sel = document.getElementById('recapDate');
  if (!body) return;

  // 日期下拉：填入可翻看的历史交易日
  if (sel) {
    sel.innerHTML = state.recap.dates.map(d =>
      `<option value="${recapEsc(d)}" ${d === state.recap.current ? 'selected' : ''}>${recapFmtDate(d)}</option>`
    ).join('');
  }

  if (state.recap.error) {
    body.innerHTML = `<div class="rc-empty rc-error">${recapEsc(state.recap.error)}</div>`;
    if (disclaimer) disclaimer.textContent = '';
    return;
  }
  if (!state.recap.recap) {
    body.innerHTML = `<div class="rc-empty">收盘后 15:32 自动生成当日盘后复盘；当前暂无记录，也可点「重新生成」手动拉取。</div>`;
    if (disclaimer) disclaimer.textContent = '';
    return;
  }

  const r = state.recap.recap;
  const m = r.market || {};
  const w = r.watch || null;
  const leader = m.leader || null;
  const leaderText = leader ? `${recapEsc(leader.name)}（${recapEsc(leader.code)}，${leader.lbc || '—'}板）` : '—';

  const metrics = [
    recapMetric('涨停', m.limitUp, 'up'),
    recapMetric('跌停', m.limitDown, 'down'),
    recapMetric('炸板率', m.brokenRate == null ? '—' : Number(m.brokenRate).toFixed(1) + '%'),
    recapMetric('最高板', m.maxBoards),
    recapMetric('连板', m.multiBoards),
    recapMetric('首板', m.firstBoard),
    recapMetric('一字板', m.oneWord),
    recapMetric('天地板', m.skyGround),
    recapMetric('地天板', m.earthSky),
    recapMetric('上涨', m.advCount, 'up'),
    recapMetric('下跌', m.decCount, 'down'),
    recapMetric('广度', m.breadthTotal),
    recapMetric('成交额', recapFmtAmount(m.marketAmount)),
    recapMetric('领涨', leaderText)
  ].join('');

  const fp = r.fourPicks || null;
  const schools = [
    renderRecapSchool('周期女王', r.schools && r.schools.qn, fp ? fp.qn : null),
    renderRecapSchool('庄主', r.schools && r.schools.zz, fp ? fp.zz : null),
    renderRecapSchool('龙行刺', r.schools && r.schools.lxs, fp ? fp.lxs : null)
  ].join('');

  const verdictHtml = renderRecapVerdict(r.verdict);
  const xbPicksHtml = fp
    ? `<div class="rc-xb-picks"><h3>小冰同学 · 今日选票</h3>${renderRecapPicks(fp.xiaobing)}</div>`
    : '';

  let watchHtml = '';
  if (!w) {
    watchHtml = `<div class="rc-empty">当日短线池快照缺失，未生成接力 / 狙击观察名单。</div>`;
  } else {
    const cash = w.cash || null;
    const stateLab = (w.state && (w.state.name || w.state.code)) || '';
    let banner = '';
    if (cash && cash.active) {
      const reasons = (cash.reasons || []).map(x => `<li>${esc(x)}</li>`).join('');
      banner = `<div class="rc-cash">
        <div class="rc-cash-title">${esc(cash.title || stateLab || '空仓观望')}</div>
        ${reasons ? `<ul class="rc-reasons">${reasons}</ul>` : ''}
      </div>`;
    } else if (stateLab) {
      banner = `<div class="rc-cash rc-cash-info">情绪档位：${esc(stateLab)}</div>`;
    }

    const relay = (w.relay || []).map(x => renderRecapItem(x, 'relay')).join('');
    const sniper = (w.sniper || []).map(x => renderRecapItem(x, 'sniper')).join('');
    const watchList = (w.relayWatch || []).map(x => renderRecapItem(x, 'watch')).join('');

    watchHtml = banner
      + `<div class="rc-group"><h3>接力候选（明日竞价接力）</h3>${relay || '<div class="rc-empty">本档无合格接力标的</div>'}</div>`
      + `<div class="rc-group"><h3>狙击候选（盘中低位首板）</h3>${sniper || '<div class="rc-empty">本档无合格狙击标的</div>'}</div>`
      + `<div class="rc-group"><h3>只看不做（观察名单）</h3>${watchList || '<div class="rc-empty">无观察标的</div>'}</div>`;
  }

  const genAt = r.generatedAt ? recapFmtDate(r.generatedAt.slice(0, 10)) : '—';
  body.innerHTML = `
    <div class="rc-meta">
      <span class="rc-meta-date">复盘交易日：<b>${recapFmtDate(r.date)}</b></span>
      <span class="rc-meta-time">生成于 ${genAt}</span>
    </div>
    ${verdictHtml}
    ${xbPicksHtml}
    <div class="rc-metrics">${metrics}</div>
    <div class="rc-schools">${schools}</div>
    <div class="rc-watch">${watchHtml}</div>`;

  if (disclaimer) disclaimer.textContent = r.disclaimer || '';
}

function renderRecommend() {
  const timeEl = document.getElementById('poolTime');
  if (timeEl) {
    timeEl.textContent = state.dragonResult
      ? `数据 ${state.dragonResult.date} ${state.dragonResult.updatedAt}${state.dragonResult.stale ? '（缓存）' : ''}`
      : (state.dragonLoading ? '加载中…' : '未获取');
  }

  const r = state.dragonResult;

  // 周期阶段卡走独立数据源，不依赖短线池是否取到
  renderDragonCycle();

  // 未拿到数据
  if (!r) {
    ['dragonAlert', 'dragonState', 'dragonSentiment', 'dragonCash', 'dragonRelay', 'dragonSniper', 'dragonFoot'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.innerHTML = '';
    });
    const host = document.getElementById('dragonState');
    if (host) host.innerHTML = `<div class="dragon-empty">
      <h3>${state.dragonLoading ? '正在获取涨停池数据…' : '短线池数据不可用'}</h3>
      <p>${escHtml(state.dragonError || '等待数据服务响应')}</p>
      <p class="muted">短线池依赖本地数据服务抓取当日涨停池、炸板池、跌停池。请确认数据服务已启动（${location.port || '8765'} 端口），再点右上角「刷新数据」。</p>
    </div>`;
    return;
  }

  renderDragonWarnings(r);
  renderDragonState(r);
  renderDragonSentiment(r);
  renderDragonCash(r);
  renderDragonRelay(r);
  renderDragonSniper(r);
  renderDragonFoot(r);

  const btn = document.getElementById('poolRefresh');
  if (btn && !btn.dataset.bound) {
    btn.dataset.bound = '1';
  }
}

/** 数据降级/缓存提示 + 回测结论警示 */
function renderDragonWarnings(r) {
  const msgs = [];
  if (r.stale) msgs.push('实时接口暂时不可用，当前显示的是上次缓存数据，请以交易软件为准。');
  if (r.gainersAvailable === false) msgs.push('涨幅榜接口不可用，狙击池本次为空（不是"没有标的"，而是没取到数据）。');
  (r.warnings || []).forEach(w => { if (w && !msgs.some(m => m.includes(w))) msgs.push(w); });
  const host = document.getElementById('dragonAlert');
  if (!host) return;

  // 回测结论：接力池已被 240 日逐日回测证伪，必须显式警示
  let bt = '';
  const b = state.btDragon;
  if (b && b.overall) {
    const s = b.overall.strat.cons, k = b.overall.bench.cons;
    if (s && s.n) {
      bt = `<div class="dragon-alert danger">
        <div><b>⚠ 回测警示（${b.window.signalDays} 个交易日 · ${s.n} 笔）</b></div>
        <div>接力池 Top5 次日竞价买入：均值 <b>${s.mean}%</b>、胜率 <b>${s.winRate}%</b>；
          同期「全部主板涨停等权」均值 ${k.mean}%、胜率 ${k.winRate}%。
          逐日超额 <b>${b.overall.daily.excessConsMean}</b> 个百分点，评分 IC ${b.overall.ic.mean}（反向）。</div>
        <div>结论：<b>本池评分对「次日开盘买入后的收益」是反向的</b>，只能当"明日谁会被高开抢"的观察工具，
          <b>不能作为买入信号</b>。详见「打板回测报告.md」。</div>
      </div>`;
    }
  }

  host.innerHTML = (bt || '') + (msgs.length
    ? `<div class="dragon-alert">${msgs.map(m => `<div>⚠ ${escHtml(m)}</div>`).join('')}</div>`
    : '');
}

/* ============ 周期阶段机（周期女王体系） ============ */
/**
 * 四档 vs 阶段机：四档看「今天有多强」，阶段机看「处在轮回哪一段」。
 * 涨停 146 家的第一天：四档会判「进攻 60-80%」，阶段机判「运化 3 成」。
 * 后者才是教材口径——没走出连续验证之前，那不是确认攻击。
 */
/**
 * 周期卡 HTML —— 抽成纯函数，仪表盘、龙头页、市场风格页共用同一份渲染。
 * 之前市场风格页只有「强势普涨/弱势调整」四档，用户看不出处在轮回哪一段，
 * 而四档是「今天有多强」的截面，不是「该不该出手」的定位，必须两套并存讲清楚。
 */
function cycleCardHtml(c) {
  if (!c) {
    return state.cycleLoading
      ? '<div class="cyc-card cyc-loading">正在计算周期阶段…</div>'
      : (state.cycleError ? `<div class="cyc-card cyc-loading">${escHtml(state.cycleError)}</div>` : '');
  }

  const cls = 'cyc-' + c.phase;
  const pct = Math.max(0, Math.min(100, c.positionPct || 0));
  const hist = (c.history || []).slice(-12);
  const maxZt = Math.max.apply(null, hist.map(h => h.limitUp || 0).concat([1]));
  const bars = hist.map(h => {
    const hp = Math.round((h.limitUp || 0) / maxZt * 100);
    const isToday = h.date === (c.metrics && c.metrics.date);
    const ice = (h.limitUp || 0) < 50;
    return `<div class="cyc-bar${ice ? ' ice' : ''}${isToday ? ' now' : ''}" title="${h.date} 涨停${h.limitUp}家 最高${h.maxBoards}板">
      <i style="height:${Math.max(hp, 3)}%"></i>
      <span>${(h.limitUp || 0)}</span>
    </div>`;
  }).join('');

  // 数据缺口：情绪序列缺交易日时，"昨日环比"跨天比，方向会判反，必须显式说明。
  // 只有 historyGap（序列中间缺）才走这里；基准落后（staleGap）由下面的 staleHtml 说，
  // 两者不能同时渲染，否则同一件事讲两遍、还会出现「undefined 家」。
  const gap = (c.dataGap && c.dataGap.prevDate) ? c.dataGap : null;
  const gapHtml = gap ? `
    <div class="cyc-gap">
      <b>⚠ 情绪序列缺 ${gap.days} 个交易日</b>（${gap.from} ~ ${gap.to}），
      引擎看到的「上一天」其实是 ${gap.prevDate}${gap.prevLimitUp != null ? ' 的 ' + gap.prevLimitUp + ' 家' : ''}，
      不是真正的昨日。上面所有「环比」数字都跨了缺口，只能当趋势参考，不能当真实环比。
      <em>补法：每个交易日收盘后跑一次 <code>python3 server/build_sentiment_history.py</code>（东财历史涨停池不可回溯，实测同一天换 pagesize 会返回 75~403 个不同代码，不能拿来补）。</em>
    </div>` : '';

  // 基准日条：判定用的是哪一天的收盘，今天实时跑到哪，必须写在卡上，
  // 否则 9:15 看到「涨停 146 家」会以为是今天
  const cd = state.cycleData || {};
  const asOf = cd.asOf || (c.metrics && c.metrics.date) || '';
  const live = cd.live || null;
  const nowZt = live && live.limitUp != null ? live.limitUp : null;
  const asOfTxt = asOf ? `${asOf.slice(0, 4)}-${asOf.slice(4, 6)}-${asOf.slice(6, 8)}` : '—';
  const liveTxt = (cd.intraday && nowZt != null)
    ? `今日实时 ${nowZt} 家（未收盘，只作观察）`
    : (live && live.date === asOf ? '已收盘，判定即当日' : '');
  const asOfHtml = `
    <div class="cyc-asof">
      <span>判定基准：<b>${asOfTxt} 收盘</b></span>
      ${liveTxt ? `<span class="cyc-live">${escHtml(liveTxt)}</span>` : ''}
    </div>`;
  const staleGap = cd.staleGap || null;
  const staleHtml = (staleGap && staleGap.days > 0) ? `
    <div class="cyc-gap">
      <b>⚠ 判定基准停在 ${staleGap.baseDate}，落后 ${staleGap.days} 个交易日</b>
      收盘情绪没写进 data/sentiment-history.json（缺 ${staleGap.from} ~ ${staleGap.to}），
      上面的阶段与仓位是拿那天的市场判的，今天开盘后应当先跑一次补齐。
    </div>` : '';

  return `
  <div class="cyc-card ${cls}">
    <div class="cyc-head">
      <div class="cyc-title">
        <span class="cyc-emoji">${c.emoji}</span>
        <div>
          <div class="cyc-name">${escHtml(c.name)}<span class="cyc-season">${escHtml(c.season)}</span></div>
          <div class="cyc-sub">${escHtml(c.action)}</div>
        </div>
      </div>
      <div class="cyc-pos">
        <div class="cyc-pos-num">${pct}<small>%</small></div>
        <div class="cyc-pos-lbl">该给的仓位</div>
      </div>
    </div>

    ${asOfHtml}
    ${staleHtml}
    ${gapHtml}

    <div class="cyc-bar-wrap">${bars}</div>
    <div class="cyc-bar-cap">
      ${gap ? '近 12 条情绪记录（中间有缺口，<b>不是连续交易日</b>）' : '近 12 个交易日涨停家数（灰＝冰点 &lt;50 家，红框＝今日）'}
      ${c.iceStreak ? `<b class="cyc-ice">连续冰点 ${c.iceStreak} 日</b>` : ''}
    </div>

    <div class="cyc-body">
      <div class="cyc-col">
        <h5>为什么是这个阶段</h5>
        <ul class="cyc-why">${(c.reasons || []).map(x => `<li>${escHtml(x)}</li>`).join('')}</ul>
        ${(c.warnings || []).length ? `<h5 class="cyc-warn-t">必须知道的风险</h5>
        <ul class="cyc-warn">${c.warnings.map(x => `<li>${escHtml(x)}</li>`).join('')}</ul>` : ''}
      </div>
      <div class="cyc-col">
        <h5>三项核心指标（教材：持续度 / 包容度 / 强硬度）</h5>
        <div class="cyc-check">
          ${(c.checklist || []).map(x => `<div class="cc-row ${x.ok ? 'ok' : 'no'}">
            <span class="cc-i">${x.ok ? '✓' : '✕'}</span><span>${escHtml(x.text)}</span></div>`).join('')}
        </div>
        ${(c.tenBoard && c.tenBoard.conds) ? `<h5 class="cyc-next-t">空间板 10 板三条件（周期女王《用状态交易实战篇》）</h5>
        <div class="cyc-check">
          ${c.tenBoard.conds.map(x => `<div class="cc-row ${x.ok === null ? 'na' : (x.ok ? 'ok' : 'no')}">
            <span class="cc-i">${x.ok === null ? '?' : (x.ok ? '✓' : '✕')}</span><span>${escHtml(x.text)}</span></div>`).join('')}
        </div>
        <div class="cyc-note">当前空间板 ${c.tenBoard.height} 板，距 10 板还差 ${c.tenBoard.to10} 个身位（三条件：已满足 ${c.tenBoard.met} / 不满足 ${c.tenBoard.unmet} / 待人工确认 ${c.tenBoard.unknown}）</div>` : ''}
        <h5 class="cyc-next-t">怎么升级 / 怎么降档</h5>
        <div class="cyc-next"><b>→</b> ${escHtml(c.nextUpgrade || '')}</div>
        <div class="cyc-next down"><b>←</b> ${escHtml(c.nextDowngrade || '')}</div>
        ${c.posNote ? `<div class="cyc-note">${escHtml(c.posNote)}</div>` : ''}
      </div>
    </div>

    <div class="cyc-foot">
      <span>${escHtml(c.desc)}</span>
      <span class="cyc-cite">教材依据：${escHtml(c.citation || '')}</span>
    </div>
  </div>`;
}

/* 庄主五阶段紧凑卡：与女王卡并列展示，两套叫法各归各、互不冒充 */
function zzCardHtml(c) {
  if (!c) return '';
  const pct = Math.max(0, Math.min(100, c.positionPct || 0));
  const cls = 'cyc-' + c.phase;
  return `
  <div class="cyc-card zz-card ${cls}">
    <div class="cyc-head">
      <div class="cyc-title">
        <span class="cyc-emoji">${c.emoji}</span>
        <div>
          <div class="cyc-name">庄主·${escHtml(c.name)}<span class="cyc-season">${escHtml(c.season)}</span></div>
          <div class="cyc-sub">${escHtml(c.action)}</div>
        </div>
      </div>
      <div class="cyc-pos">
        <div class="cyc-pos-num">${pct}<small>%</small></div>
        <div class="cyc-pos-lbl">该给的仓位</div>
      </div>
    </div>
    <div class="cyc-body">
      <div class="cyc-col">
        <h5>为什么是这个阶段（庄主教材口径）</h5>
        <ul class="cyc-why">${(c.reasons || []).map(x => `<li>${escHtml(x)}</li>`).join('')}</ul>
        ${(c.warnings || []).length ? `<h5 class="cyc-warn-t">必须知道的风险</h5>
        <ul class="cyc-warn">${c.warnings.map(x => `<li>${escHtml(x)}</li>`).join('')}</ul>` : ''}
      </div>
      <div class="cyc-col">
        <h5>阶段指标（高度 / 阵型 / 承接）</h5>
        <div class="cyc-check">
          ${(c.checklist || []).map(x => `<div class="cc-row ${x.ok ? 'ok' : 'no'}">
            <span class="cc-i">${x.ok ? '✓' : '✕'}</span><span>${escHtml(x.text)}</span></div>`).join('')}
        </div>
        <h5 class="cyc-next-t">怎么升级 / 怎么降档</h5>
        <div class="cyc-next"><b>→</b> ${escHtml(c.nextUpgrade || '')}</div>
        <div class="cyc-next down"><b>←</b> ${escHtml(c.nextDowngrade || '')}</div>
      </div>
    </div>
    <div class="cyc-foot">
      <span>${escHtml(c.desc)}</span>
      <span class="cyc-cite">教材依据：${escHtml(c.citation || '')}</span>
    </div>
  </div>`;
}

function renderDragonCycle() {
  const host = document.getElementById('dragonCycle');
  if (!host) return;
  const queen = cycleCardHtml(state.cycleResult);
  const zz = zzCardHtml(state.zzResult);
  host.innerHTML = queen + (zz ? `<div class="cyc-divider">庄主体系独立判定（不与女王阶段混用）</div>` + zz : '');
}

/** 档位卡：先回答"今天该不该出手" */
function renderDragonState(r) {
  const s = r.state;
  const host = document.getElementById('dragonState');
  if (!host) return;
  const cls = { attack: 'st-attack', select: 'st-select', defend: 'st-defend', cash: 'st-cash' }[s.code] || '';
  host.innerHTML = `
    <div class="dragon-state ${cls}">
      <div class="ds-left">
        <div class="ds-emoji">${s.emoji}</div>
        <div class="ds-name">
          <h3>${s.name}</h3>
          <span class="ds-pos">${escHtml(s.position)}</span>
        </div>
      </div>
      <div class="ds-mid">
        <div class="ds-action">${escHtml(s.action)}</div>
        <div class="ds-desc">${escHtml(s.desc)}</div>
        <div class="ds-reasons">${s.reasons.map(x => `<span class="ds-chip">${escHtml(x)}</span>`).join('')}</div>
        ${s.warnings.length ? `<div class="ds-warn">${s.warnings.map(x => `<div>⚠ ${escHtml(x)}</div>`).join('')}</div>` : ''}
      </div>
      <div class="ds-right">
        <div class="ds-resume-title">${s.code === 'cash' ? '何时恢复' : '降档信号'}</div>
        <div class="ds-resume">${escHtml(s.resume)}</div>
      </div>
    </div>
    <div class="dragon-cite">教材依据：${escHtml(s.citation)}</div>`;
}

/** 情绪六指标 */
function renderDragonSentiment(r) {
  const m = r.state.metrics;
  const host = document.getElementById('dragonSentiment');
  if (!host) return;
  const cell = (label, value, note, tone) => `
    <div class="dsi ${tone || ''}">
      <div class="dsi-label">${label}</div>
      <div class="dsi-value">${value}</div>
      <div class="dsi-note">${note}</div>
    </div>`;
  const br = m.brokenRate;
  const fmtN = v => (v == null || isNaN(v)) ? '—' : v;
  const ztTone = m.limitUp == null ? '' : (m.limitUp >= 80 ? 'good' : m.limitUp >= 50 ? '' : 'warn');
  const dtTone = m.limitDown == null ? '' : (m.limitDown <= 5 ? 'good' : m.limitDown < 15 ? 'warn' : 'danger');
  const mbTone = m.maxBoards == null ? '' : (m.maxBoards >= 4 ? 'good' : m.maxBoards >= 3 ? '' : 'warn');
  const mbNote = m.maxBoards == null ? '无数据' : (m.maxBoards >= 4 ? '有高度有标杆' : m.maxBoards >= 3 ? '高度一般' : '缺乏标杆');
  const multiTone = m.multiBoards == null ? '' : (m.multiBoards >= 8 ? 'good' : 'warn');
  host.innerHTML = `<div class="dragon-senti">
    ${cell('涨停家数', fmtN(m.limitUp), m.limitUp == null ? '无数据' : (m.limitUp >= 80 ? '赚钱效应扩散' : m.limitUp >= 50 ? '中等' : '偏弱'), ztTone)}
    ${cell('炸板率', br != null ? br.toFixed(1) + '%' : '—', br == null ? '无数据' : br <= 20 ? '封板质量好' : br <= 28 ? '分歧加大' : '打板易被埋', br != null && br <= 20 ? 'good' : br != null && br <= 28 ? 'warn' : 'danger')}
    ${cell('跌停家数', fmtN(m.limitDown), m.limitDown == null ? '无数据' : (m.limitDown <= 5 ? '亏钱效应轻微' : m.limitDown < 15 ? '亏钱效应抬头' : '亏钱效应扩散'), dtTone)}
    ${cell('最高连板', m.maxBoards == null ? '—' : m.maxBoards + ' 板', mbNote, mbTone)}
    ${cell('连板家数', fmtN(m.multiBoards), m.multiBoards == null ? '无数据' : (m.multiBoards >= 8 ? '梯队完整' : '梯队偏薄'), multiTone)}
    ${cell('指数均值', m.avgIndex != null ? (m.avgIndex >= 0 ? '+' : '') + m.avgIndex.toFixed(2) + '%' : '—', m.avgIndex != null && m.avgIndex > 0 ? '大盘配合' : '大盘拖累', m.avgIndex != null && m.avgIndex > 0 ? 'good' : 'warn')}
  </div>`;
}

/** 空仓/观望横幅 */
function renderDragonCash(r) {
  const host = document.getElementById('dragonCash');
  if (!host) return;
  if (!r.cash.active) { host.innerHTML = ''; return; }
  const cash = r.state.code === 'cash';
  host.innerHTML = `<div class="dragon-cash ${cash ? 'is-cash' : 'is-wait'}">
    <div class="dcash-icon">${cash ? '🟩' : '⏸'}</div>
    <div class="dcash-body">
      <h3>${escHtml(r.cash.title || (cash ? '今日不交易：空仓' : '暂无合格标的：空仓等待'))}</h3>
      <ul>${r.cash.reasons.map(x => `<li>${escHtml(x)}</li>`).join('')}</ul>
      <div class="dcash-resume">${escHtml(r.state.resume)}</div>
    </div>
  </div>`;
}

/** 接力池卡片 */
function relayCard(x, idx) {
  const p = x.plan;
  const lbcTxt = x.lbc === 1 ? '首板' : x.lbc + ' 连板';
  return `
  <div class="dragon-card grade-${x.grade}">
    <div class="dc-head">
      <div class="dc-idx">${idx + 1}</div>
      <span class="dc-grade g${x.grade}">${x.grade}</span>
      <div class="dc-title">
        <h3>${escHtml(x.name)} <small>${x.code}</small></h3>
        <span class="sector">${escHtml(x.sector)}</span>
      </div>
      <div class="dc-price">
        <div class="dcp-v">${x.price.toFixed(2)}</div>
        <div class="${x.changePct >= 0 ? 'up' : 'down'}">${x.changePct >= 0 ? '+' : ''}${x.changePct.toFixed(2)}%</div>
      </div>
      <div class="dc-score"><div class="dcs-num">${x.score}</div><div class="dcs-label">打板评分</div></div>
    </div>
    <div class="dc-metrics">
      <div><span>梯队</span><b>${lbcTxt}</b></div>
      <div><span>板型</span><b>${escHtml(x.boardType)}</b></div>
      <div><span>首封</span><b>${escHtml(x.firstTime || '—')}</b></div>
      <div><span>开板</span><b>${x.breakCount} 次</b></div>
      <div><span>封单</span><b>${(x.sealFund / 1e8).toFixed(2)} 亿</b></div>
      <div><span>封成比</span><b>${x.sealRatio.toFixed(1)}</b></div>
      <div><span>换手</span><b>${x.turnover.toFixed(1)}%</b></div>
      <div><span>流通</span><b>${x.floatMv.toFixed(0)} 亿</b></div>
    </div>
    <div class="dc-body">
      <div class="dc-col">
        <h5>为什么是它</h5>
        <ul>${x.reasons.map(t => `<li>${escHtml(t)}</li>`).join('') || '<li>无突出优势，仅达及格线</li>'}</ul>
      </div>
      <div class="dc-col">
        <h5>风险点</h5>
        <ul class="risk">${x.risks.map(t => `<li>${escHtml(t)}</li>`).join('') || '<li>未识别到显著风险，但仍可能失败</li>'}</ul>
      </div>
      <div class="dc-col plan">
        <h5>明日执行（T+1 竞价接力）</h5>
        <div class="dp-row"><span>竞价参与区</span><b>${p.auctionRange}<em>（${p.auctionPct}）</em></b></div>
        <div class="dp-row"><span>涨停目标</span><b>${p.limitPrice.toFixed(2)}</b></div>
        <div class="dp-row stop"><span>止损</span><b>${p.stop}</b></div>
        <div class="dp-row"><span>破位离场</span><b>${p.breakDown}</b></div>
        <div class="dp-row"><span>持仓周期</span><b>${escHtml(p.holding)}</b></div>
        <div class="dp-row"><span>单票仓位</span><b>${escHtml(p.position)}</b></div>
      </div>
    </div>
    <div class="dc-trigger"><b>触发条件：</b>${escHtml(p.trigger)}</div>
    <div class="dc-abandon">
      <b>放弃条件（任一触发就不做）：</b>
      <ul>${p.abandon.map(t => `<li>${escHtml(t)}</li>`).join('')}</ul>
    </div>
    <div class="dc-cite">教材依据：${p.citation.map(t => escHtml(t)).join('；')}</div>
  </div>`;
}

/** 狙击池卡片 */
function sniperCard(x, idx) {
  const p = x.plan;
  return `
  <div class="dragon-card sniper grade-${x.grade}">
    <div class="dc-head">
      <div class="dc-idx">${idx + 1}</div>
      <span class="dc-grade g${x.grade}">${x.grade}</span>
      <div class="dc-title">
        <h3>${escHtml(x.name)} <small>${x.code}</small></h3>
        <span class="sector">${escHtml(x.sector)}</span>
      </div>
      <div class="dc-price">
        <div class="dcp-v">${x.price.toFixed(2)}</div>
        <div class="${x.changePct >= 0 ? 'up' : 'down'}">${x.changePct >= 0 ? '+' : ''}${x.changePct.toFixed(2)}%</div>
      </div>
      <div class="dc-score"><div class="dcs-num">${x.score}</div><div class="dcs-label">狙击评分</div></div>
    </div>
    <div class="dc-metrics">
      <div><span>今日涨幅</span><b>${x.changePct.toFixed(2)}%</b></div>
      <div><span>量比</span><b>${x.volumeRatio.toFixed(2)}</b></div>
      <div><span>换手</span><b>${x.turnover.toFixed(1)}%</b></div>
      <div><span>流通</span><b>${x.floatMv.toFixed(0)} 亿</b></div>
      <div><span>扫货区</span><b>${p.sweepZone}</b></div>
      <div><span>涨停目标</span><b>${p.limitPrice.toFixed(2)}</b></div>
    </div>
    <div class="dc-body">
      <div class="dc-col">
        <h5>为什么进观察名单</h5>
        <ul>${x.reasons.map(t => `<li>${escHtml(t)}</li>`).join('')}</ul>
      </div>
      <div class="dc-col">
        <h5>风险点</h5>
        <ul class="risk">${x.risks.map(t => `<li>${escHtml(t)}</li>`).join('') || '<li>未识别到显著风险，但仍可能失败</li>'}</ul>
      </div>
      <div class="dc-col plan">
        <h5>明日盘中执行（9:30–10:30）</h5>
        <div class="dp-row"><span>扫货买入区</span><b>${p.sweepZone}</b></div>
        <div class="dp-row"><span>涨停目标</span><b>${p.limitPrice.toFixed(2)}</b></div>
        <div class="dp-row stop"><span>止损</span><b>${p.stop}</b></div>
        <div class="dp-row"><span>持仓周期</span><b>${escHtml(p.holding)}</b></div>
        <div class="dp-row"><span>单票仓位</span><b>${escHtml(p.position)}</b></div>
      </div>
    </div>
    <div class="dc-trigger"><b>触发条件：</b>${escHtml(p.trigger)}</div>
    <div class="dc-abandon">
      <b>放弃条件（任一触发就不做）：</b>
      <ul>${p.abandon.map(t => `<li>${escHtml(t)}</li>`).join('')}</ul>
    </div>
    <div class="dc-cite">教材依据：${p.citation.map(t => escHtml(t)).join('；')}</div>
  </div>`;
}

function renderDragonRelay(r) {
  const host = document.getElementById('dragonRelay');
  if (!host) return;
  const list = r.relay;
  host.innerHTML = `
    <div class="dragon-sec-head">
      <div>
        <h3>① 接力池 <small>T+1 · 今日已封板，明日竞价强转强则接力</small></h3>
        <p>从今日 ${r.counts.ztTotal} 只涨停中筛出主板 ${r.counts.mainBoardZt} 只，评分达线且买得到的 ${r.counts.relayQualified} 只。一字板买不到，单独列出。</p>
      </div>
    </div>
    ${list.length ? list.map(relayCard).join('') : '<div class="dragon-empty small">今日无评分 ≥52 的主板涨停股，接力池为空</div>'}
    ${r.relayWatch.length ? `<div class="dragon-watch">
      <div class="dw-title">仅观察（不参与）</div>
      <div class="dw-list">${r.relayWatch.map(x => `<span class="dw-item">${escHtml(x.name)}(${x.code}) · ${escHtml(x.boardType)} · ${x.score}分 · ${x.unbuyable ? '一字板买不到' : '分数不足'}</span>`).join('')}</div>
    </div>` : ''}`;
}

function renderDragonSniper(r) {
  const host = document.getElementById('dragonSniper');
  if (!host) return;
  const list = r.sniper;
  host.innerHTML = `
    <div class="dragon-sec-head">
      <div>
        <h3>② 狙击池 <small>明日盘中 9:30–10:30 · 佛山式低位首板</small></h3>
        <p>今日涨幅 4%~9.5% 且未封板、量比 ≥1.8 的主板股，作为明日盘中观察名单。真正买点必须等盘中「扫货 5% + 诱空缩量 + 再度放量」出现，盘后无法预先确认。</p>
      </div>
    </div>
    ${list.length ? list.map(sniperCard).join('')
      : (r.gainersAvailable === false
        ? '<div class="dragon-empty small">涨幅榜数据未取到，狙击池本次无法生成（不代表没有标的）</div>'
        : '<div class="dragon-empty small">今日无评分达线（≥68）且量比 ≥2 的主板强势股，狙击池为空</div>')}`;
}

function renderDragonFoot(r) {
  const host = document.getElementById('dragonFoot');
  if (!host) return;
  const ex = r.excluded;
  host.innerHTML = `<div class="dragon-foot">
    <div class="df-stats">
      剔除统计：ST ${ex.st} 只 · 非主板 ${ex.notMainBoard} 只 · 一字板/低分 ${r.relayWatch.length} 只
      ｜炸板池 ${r.counts.brokenTotal} 只 · 跌停池 ${r.counts.limitDownTotal} 只
    </div>
    <div class="df-note">
      说明：本页所有价位、股数、仓位均由当日收盘数据按固定规则推算，不含对未来的预测；
      打板是高风险交易，「放弃条件」与止损纪律比买点更重要。
    </div>
    <div class="df-disclaimer">${escHtml(r.disclaimer)}</div>
  </div>`;
}

/* ============ 视图4：市场风格 ============ */

function renderMarket() {
  const host = document.getElementById('marketDetail');
  if (!host) return;
  const m = state.marketCtx;
  const cyc = state.cycleResult;
  const cycTag = cyc ? `${cyc.emoji} ${cyc.name} · ${cyc.season}` : (state.cycleLoading ? '计算中…' : '未就绪');
  document.getElementById('marketDetail').innerHTML = `
    <div class="mk-sec-head">
      <div>
        <h3>当前周期定位 <span class="mk-sec-tag">${escHtml(cycTag)}</span></h3>
        <p>情绪轮回走到哪一段 —— 它决定<b>今天能不能出手、给几成仓</b>。这一层比下面的四档重要：阶段错了，选股再准也是逆着走。</p>
      </div>
    </div>
    ${cycleCardHtml(cyc)}

    <div class="mk-sec-head">
      <div>
        <h3>市场风格四档 <span class="mk-sec-tag">${escHtml(m.regime)}</span></h3>
        <p>截面上「今天有多强」—— 它决定<b>做哪种票</b>：普涨做扩散、结构性只做主线、弱势只做超跌反抽。和周期定位一起看，不要单看一个。</p>
      </div>
    </div>
    <div class="market-hero">
      <div class="mh-regime">${m.regime}</div>
      <div class="mh-desc">${m.regimeDesc}</div>
      <div class="mh-metrics">
        <div><span>指数平均涨跌</span><b class="${m.avgIndexChange >= 0 ? 'up' : 'down'}">${m.avgIndexChange >= 0 ? '+' : ''}${m.avgIndexChange.toFixed(2)}%</b></div>
        <div><span>市场宽度</span><b>${(m.breadth * 100).toFixed(0)}%</b></div>
        <div><span>热点平均涨幅</span><b class="${m.hotAvgChange >= 0 ? 'up' : 'down'}">${m.hotAvgChange >= 0 ? '+' : ''}${m.hotAvgChange.toFixed(1)}%</b></div>
        <div><span>主力TOP3净流入</span><b>${m.fundFlowTop3Yi.toFixed(1)}亿</b></div>
      </div>
    </div>
    <div class="two-col">
      <div class="panel">
        <div class="panel-title">热点板块</div>
        <div class="sector-list">${(m.hotSectors || []).map(s => `
          <div class="sector-row"><span>${s.name}</span><b class="${num(s.changePct) >= 0 ? 'up' : 'down'}">${num(s.changePct) >= 0 ? '+' : ''}${num(s.changePct).toFixed(2)}%</b><small>领涨：${s.leader || '—'}</small></div>
        `).join('') || '<div class="empty">暂无板块数据</div>'}</div>
      </div>
      <div class="panel">
        <div class="panel-title">主力资金流向代表股</div>
        <div class="sector-list">${(m.fundFlowLeaders || []).slice(0, 10).map(s => `
          <div class="sector-row clickable" data-code="${s.code}"><span>${s.name} <small>${s.code}</small></span><b class="up">${(num(s.mainNet) / 1e8).toFixed(2)}亿</b><small>${num(s.changePct).toFixed(2)}%</small></div>
        `).join('') || '<div class="empty">暂无资金流数据</div>'}</div>
      </div>
    </div>
    <div class="panel">
      <div class="panel-title">市场风格雷达</div>
      <div class="chart-box tall"><canvas id="marketRadar"></canvas></div>
    </div>`;
  document.querySelectorAll('#marketDetail .clickable').forEach(el => el.addEventListener('click', () => openDetail(el.dataset.code)));

  setTimeout(() => {
    const el = document.getElementById('marketRadar');
    if (!el) return;
    if (state.charts.radar) state.charts.radar.destroy();
    state.charts.radar = new Chart(el.getContext('2d'), {
      type: 'radar',
      data: {
        labels: ['动量', '热度', '资金', '强弱'],
        datasets: [{ label: '市场风格评分', data: [m.scores.momentum, m.scores.hot, m.scores.fund, m.scores.strength],
          backgroundColor: 'rgba(192,57,43,0.2)', borderColor: '#c0392b', pointBackgroundColor: '#c0392b' }]
      },
      options: { responsive: true, maintainAspectRatio: false, scales: { r: { min: 0, max: 100 } } }
    });
  }, 50);
}

/* ============ 个股详情抽屉 ============ */

/** 教材四前提的核对上下文：全部来自系统已有数据，不让用户自己核对 */
function prereqCtx(a) {
  const rank = state.tenDayRank || null;
  const all = (rank && rank.top30) || [];
  const row = all.find(x => String(x.code) === String(a.code)) || null;
  const pw = (window.PLAIN && window.PLAIN.watch(a, window.PLAIN.getCap())) || null;
  return {
    cycle: state.cycleResult || null,
    rankAll: all,
    rankRow: row,
    quotes: state.realtimeQuotes || {},
    zone: pw && pw.zone ? pw.zone : null
  };
}

function prereqHtml(prq) {
  if (!prq) return '';
  const icon = { ok: '✅', no: '⛔', unknown: '⏳' };
  const label = { ok: '满足', no: '不满足', unknown: '待盘中确认' };
  return `
    <div class="pq-verdict v-${prq.verdict}">${esc(prq.verdictText)}</div>
    <div class="pq-list">${prq.items.map(it => `
      <div class="pq-item s-${it.state}">
        <span class="pq-flag">${icon[it.state]}</span>
        <div class="pq-text"><b>${esc(it.label)}</b><em>${label[it.state]}</em><p>${esc(it.detail)}</p></div>
      </div>`).join('')}</div>
    <details class="pq-basis"><summary>教材原文依据 · ${esc(prq.basis.source)}</summary>
      <div>${esc(prq.basis.quote)}<br><small>出处：${esc(prq.basis.file)}</small><br><small>边界：${esc(prq.basis.limit)}</small></div>
    </details>
    <p class="pq-note">${esc(prq.note)}</p>`;
}

/** 实时行情到来时只重算核对区块，不重绘整个抽屉 */
function refreshDetailPrereq() {
  const box = document.getElementById('prereqBox');
  if (!box || !state.selectedCode || !window.PLAIN) return;
  const a = state.analyses.find(x => x.code === state.selectedCode);
  if (!a) return;
  box.innerHTML = prereqHtml(PLAIN.prereq(a, prereqCtx(a)));
}

function openDetail(code) {
  const a = state.analyses.find(x => x.code === code);
  if (!a) return;
  state.selectedCode = code;
  const ind = a.indicators;
  const q = state.snapshot.stocks.find(s => s.code === code)?.quote || {};
  const body = document.getElementById('detailBody');
  // 结论先行：点进来第一眼看到的是"这只票明天怎么做"，不是一堆指标
  const pw = window.PLAIN ? PLAIN.watch(a, PLAIN.getCap()) : null;
  const pqDetail = window.PLAIN && window.PLAIN.prereq ? PLAIN.prereq(a, prereqCtx(a)) : null;
  // 结论徽章同样跟四前提走：不满足就别写"教材参考"
  const detailCan = pqDetail && pqDetail.verdict === 'no' ? '别买'
    : pqDetail && pqDetail.verdict === 'wait' ? '待确认' : (pw ? pw.canText : '');
  const detailCls = pqDetail && pqDetail.verdict === 'no' ? 'no'
    : pqDetail && pqDetail.verdict === 'wait' ? 'wait' : (pw ? pw.can : '');
  const plainSec = pw ? `
    <div class="detail-section">
      <h3>先看结论：这只票明天怎么做</h3>
      <div class="pi-card can-${detailCls}">
        <div class="pi-top">
          <span class="pi-can">${esc(detailCan)}</span>
          <span class="pi-price">现价 <b>${a.price.toFixed(2)}</b></span>
        </div>
        <p class="pi-head">${esc(pw.head)}</p>
        <div class="pi-steps">${pw.steps.map(s => `
          <div class="pi-step"><i>${esc(s.k)}</i><span>${esc(s.v)}</span></div>`).join('')}</div>
        ${pw.why.length ? `<p class="pi-why-one">凭什么这么判断：${esc(pw.why.join('；'))}</p>` : ''}
      </div>
    </div>` : '';

  const prereqSec = window.PLAIN ? `
    <div class="detail-section">
      <h3>教材四前提 · 系统实时核对</h3>
      <div id="prereqBox">${prereqHtml(PLAIN.prereq(a, prereqCtx(a)))}</div>
    </div>` : '';

  body.innerHTML = `
    <div class="detail-head">
      <div><h2>${a.name} <small>${a.code} · ${a.sector}</small></h2>
      <div class="detail-price ${a.changePct >= 0 ? 'up' : 'down'}">${a.price.toFixed(2)} <span>${a.changePct >= 0 ? '+' : ''}${a.changePct.toFixed(2)}%</span></div></div>
      <div class="detail-score"><div>${a.score}</div><small>综合评分</small></div>
      <button id="detailClose" class="close-btn">✕</button>
    </div>

    ${plainSec}
    ${prereqSec}

    <div class="detail-section">
      <h3>① 行情概览</h3>
      <div class="kv-grid">
        <div><span>今开</span><b>${num(q.open, null)?.toFixed?.(2) ?? '—'}</b></div>
        <div><span>最高</span><b>${num(q.high, null)?.toFixed?.(2) ?? '—'}</b></div>
        <div><span>最低</span><b>${num(q.low, null)?.toFixed?.(2) ?? '—'}</b></div>
        <div><span>昨收</span><b>${num(q.preClose, null)?.toFixed?.(2) ?? '—'}</b></div>
        <div><span>成交量</span><b>${q.volume ? (q.volume / 1e4).toFixed(1) + '万手' : '—'}</b></div>
        <div><span>成交额</span><b>${q.amount ? (q.amount / 1e8).toFixed(2) + '亿' : '—'}</b></div>
        <div><span>换手率</span><b>${num(q.turnoverRate, null)?.toFixed?.(2) ?? '—'}%</b></div>
        <div><span>振幅</span><b>${num(q.amplitude, null)?.toFixed?.(2) ?? '—'}%</b></div>
      </div>
    </div>

    <div class="detail-section">
      <h3>② 趋势表现</h3>
      <div class="dim-score"><span>趋势得分</span><div class="bar"><i style="width:${a.dimensions.trend.score}%"></i></div><b>${a.dimensions.trend.score}</b></div>
      <ul class="point-list">${a.dimensions.trend.points.map(p => `<li>${p}</li>`).join('')}</ul>
      <div class="kv-grid compact">
        <div><span>5日涨幅</span><b class="${ind?.summary.ret5 >= 0 ? 'up' : 'down'}">${ind?.summary.ret5 != null ? ind.summary.ret5.toFixed(1) + '%' : '—'}</b></div>
        <div><span>20日涨幅</span><b class="${ind?.summary.ret20 >= 0 ? 'up' : 'down'}">${ind?.summary.ret20 != null ? ind.summary.ret20.toFixed(1) + '%' : '—'}</b></div>
        <div><span>60日涨幅</span><b class="${ind?.summary.ret60 >= 0 ? 'up' : 'down'}">${ind?.summary.ret60 != null ? ind.summary.ret60.toFixed(1) + '%' : '—'}</b></div>
        <div><span>MA20 / MA60</span><b>${ind?.summary.ma20?.toFixed(2) ?? '—'} / ${ind?.summary.ma60?.toFixed(2) ?? '—'}</b></div>
      </div>
    </div>

    <div class="detail-section">
      <h3>③ 关键技术指标 <small>基于三层指标框架</small></h3>
      <div class="chart-box"><canvas id="detailChart"></canvas></div>
      <div class="ind-grid">
        <div><span>趋势线(55日)</span><b>${ind?.summary.trendValue?.toFixed(1) ?? '—'}</b><small>≤13超卖 ≥90超买</small></div>
        <div><span>变化率V12</span><b>${ind?.summary.trendChange?.toFixed(1) ?? '—'}%</b><small>>13触发买入</small></div>
        <div><span>主力能量柱</span><b class="${ind?.summary.energy >= 0 ? 'up' : 'down'}">${ind?.summary.energy?.toFixed(2) ?? '—'}</b><small>正=主力进</small></div>
        <div><span>RSI(14)</span><b>${ind?.summary.rsi?.toFixed(0) ?? '—'}</b><small>超买80/超卖25</small></div>
        <div><span>KDJ J值</span><b>${ind?.summary.j?.toFixed(0) ?? '—'}</b><small>K ${ind?.summary.k?.toFixed(0) ?? '—'} / D ${ind?.summary.d?.toFixed(0) ?? '—'}</small></div>
        <div><span>ATR波动</span><b>${ind?.summary.atrPct?.toFixed(1) ?? '—'}%</b><small>14日真实波幅</small></div>
        <div><span>日内阻力</span><b class="up">${ind?.summary.resistance?.toFixed(2) ?? '—'}</b><small>振幅7/8位</small></div>
        <div><span>日内支撑</span><b class="down">${ind?.summary.support?.toFixed(2) ?? '—'}</b><small>振幅0.5/8位</small></div>
      </div>
      <div class="dim-score"><span>技术得分</span><div class="bar"><i style="width:${a.dimensions.tech.score}%"></i></div><b>${a.dimensions.tech.score}</b></div>
      <ul class="point-list">${a.dimensions.tech.points.map(p => `<li>${p}</li>`).join('')}</ul>
    </div>

    <div class="detail-section">
      <h3>④ 基本面摘要</h3>
      <div class="kv-grid">
        <div><span>PE(TTM)</span><b>${num(q.pe, null)?.toFixed?.(1) ?? '—'}</b></div>
        <div><span>PB</span><b>${num(q.pb, null)?.toFixed?.(2) ?? '—'}</b></div>
        <div><span>ROE</span><b>${num(q.roe, null)?.toFixed?.(1) ?? '—'}%</b></div>
        <div><span>总市值</span><b>${q.totalMv ? (q.totalMv / 1e8).toFixed(0) + '亿' : '—'}</b></div>
      </div>
      <ul class="point-list">${a.dimensions.fundamental.points.map(p => `<li>${p}</li>`).join('')}</ul>
    </div>

    <div class="detail-section">
      <h3>⑤ 风险提示 <span class="risk-tag r${a.riskLevel}">${a.riskLabel}风险</span></h3>
      <ul class="point-list risk">${a.dimensions.risk.points.map(p => `<li>${p}</li>`).join('')}</ul>
    </div>

    <div class="detail-section">
      <h3>⑥ 操作信号与交易计划</h3>
      <div class="sig-list">${a.signals.map(s => `<div class="sig-item ${s.type}">${s.text}</div>`).join('')}</div>
      <div class="trade-plan">
        <div><span>买入区间</span><b>${a.trade.entry}</b></div>
        <div><span>执行条件</span><b>${a.trade.condition}</b></div>
        <div><span>目标位</span><b>${a.trade.target}</b></div>
        <div class="stop"><span>止损</span><b>${a.trade.stop}</b></div>
        <div><span>持有策略</span><b>${a.trade.holding}</b></div>
      </div>
    </div>
    <div class="disclaimer">⚠️ 以上分析基于技术指标与公开数据，仅供研究参考，不构成投资建议。股市有风险，决策需自主。</div>
  `;
  document.getElementById('detailDrawer').classList.add('show');
  document.getElementById('drawerMask').classList.add('show');
  document.getElementById('detailClose').addEventListener('click', closeDetail);
  renderDetailChart(a);
}

function closeDetail() {
  document.getElementById('detailDrawer').classList.remove('show');
  document.getElementById('drawerMask').classList.remove('show');
}

function renderDetailChart(a) {
  const el = document.getElementById('detailChart');
  const ind = a.indicators;
  if (!el || !ind) return;
  const kline = state.snapshot.stocks.find(s => s.code === a.code).kline;
  const labels = kline.map(b => b.date);
  if (state.charts.detail) state.charts.detail.destroy();
  state.charts.detail = new Chart(el.getContext('2d'), {
    type: 'line',
    data: {
      labels,
      datasets: [
        { label: '收盘价', data: kline.map(b => b.close), borderColor: '#2c3e50', backgroundColor: 'rgba(44,62,80,0.05)', borderWidth: 2, pointRadius: 0, fill: true },
        { label: 'MA20', data: ind.ma20, borderColor: '#e67e22', borderWidth: 1.5, pointRadius: 0 },
        { label: 'MA60', data: ind.ma60, borderColor: '#8e44ad', borderWidth: 1.5, pointRadius: 0 },
        { label: '日内支撑', data: ind.resistanceSupport.map(x => x.support), borderColor: '#27ae60', borderWidth: 1, borderDash: [5, 4], pointRadius: 0 },
        { label: '日内阻力', data: ind.resistanceSupport.map(x => x.resistance), borderColor: '#c0392b', borderWidth: 1, borderDash: [5, 4], pointRadius: 0 }
      ]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: { legend: { labels: { boxWidth: 12, font: { size: 11 } } } },
      scales: { x: { ticks: { maxTicksLimit: 8, font: { size: 10 } } }, y: { ticks: { font: { size: 10 } } } }
    }
  });
}

/* ============ 悬浮窗模式 ============ */

function setupFloatWindow() {
  if (state.mode !== 'float') return;
  document.body.classList.add('float-mode');
  const bar = document.getElementById('floatBar');
  if (bar) bar.style.display = 'flex';

  // 拖动：通过 webview 消息交给宿主窗口移动
  let dragging = false, sx = 0, sy = 0;
  bar.addEventListener('mousedown', e => {
    if (e.target.tagName === 'BUTTON') return;
    dragging = true; sx = e.clientX; sy = e.clientY;
  });
  document.addEventListener('mousemove', e => {
    if (!dragging) return;
    const dx = e.clientX - sx, dy = e.clientY - sy;
    if (Math.abs(dx) + Math.abs(dy) > 2 && window.chrome?.webview) {
      window.chrome.webview.postMessage({ type: 'drag', dx, dy });
    }
    sx = e.clientX; sy = e.clientY;
  });
  document.addEventListener('mouseup', () => { dragging = false; });
}

/* ============ 规则配置 UI ============ */

const WEIGHT_LABELS = { trend: '趋势表现', tech: '技术指标', fund: '资金面', fundamental: '基本面', style: '风格契合', risk: '风险控制' };
const THRESHOLD_LABELS = {
  minScore: '入选最低评分', trendOversold: '趋势线超卖(≤)', trendOverbought: '趋势线超买(≥)',
  v12Trigger: '趋势线变化率触发(>)', rsiOverbought: 'RSI超买(≥)', rsiOversold: 'RSI超卖(≤)',
  atrPctHigh: 'ATR波动高位(%)', turnoverHigh: '高换手阈值(%)', mainNetInYi: '主力净流入(亿)', maxRiskLevel: '最高风险等级(0-4)'
};
const FILTER_LABELS = {
  excludeHighRisk: '排除高风险(≥中高)',
  requireBuySignal: '必须出现买入信号',
  requireMainInflow: '必须主力净流入',
  requireUptrend: '必须均线多头排列',
  excludeLimitUp: '排除涨停追高',
  requireHotSector: '必须属于热点板块'
};

function renderRulesConfig() {
  const r = state.rules;
  if (!r) return;

  // 权重
  const wEl = document.getElementById('weightsConfig');
  if (wEl) wEl.innerHTML = Object.entries(r.weights).map(([k, v]) => `
    <label class="cfg-row"><span>${WEIGHT_LABELS[k] || k}</span>
      <input type="range" min="0" max="50" step="1" value="${v}" data-weight="${k}">
      <b data-weight-val="${k}">${v}%</b>
    </label>`).join('');

  // 阈值
  const tEl = document.getElementById('thresholdsConfig');
  if (tEl) tEl.innerHTML = Object.entries(r.thresholds).map(([k, v]) => `
    <label class="cfg-row"><span>${THRESHOLD_LABELS[k] || k}</span>
      <input type="number" value="${v}" step="any" data-threshold="${k}"></label>`).join('');

  // 筛选开关
  const fEl = document.getElementById('filtersConfig');
  if (fEl) fEl.innerHTML = Object.entries(r.filters).map(([k, v]) => `
    <label class="cfg-row check"><input type="checkbox" data-filter="${k}" ${v ? 'checked' : ''}>
      <span>${FILTER_LABELS[k] || k}</span></label>`).join('');

  // 刷新设置
  const rfEl = document.getElementById('refreshConfig');
  if (rfEl) rfEl.innerHTML = `
    <label class="cfg-row check"><input type="checkbox" data-refresh="enabled" ${r.refresh.enabled ? 'checked' : ''}><span>启用自动刷新</span></label>
    <label class="cfg-row"><span>刷新间隔(秒)</span><input type="number" min="5" max="300" step="5" value="${r.refresh.intervalSec}" data-refresh="intervalSec"></label>
    <label class="cfg-row check"><input type="checkbox" data-refresh="syncTdxWatchlist" ${r.refresh.syncTdxWatchlist ? 'checked' : ''}><span>启动时同步通达信自选股</span></label>
    <p class="hint">当前状态：<b>${REALTIME.getStatusText()}</b></p>`;

  // 权重合计
  const total = Object.values(r.weights).reduce((a, b) => a + b, 0);
  const wt = document.getElementById('weightTotal');
  if (wt) { wt.textContent = total; wt.style.color = total === 100 ? '' : '#c0392b'; }

  // 滑块即时反馈
  wEl?.querySelectorAll('input[type=range]').forEach(el => el.addEventListener('input', () => {
    const valEl = wEl.querySelector(`[data-weight-val="${el.dataset.weight}"]`);
    if (valEl) valEl.textContent = el.value + '%';
    const sum = [...wEl.querySelectorAll('input[type=range]')].reduce((a, x) => a + Number(x.value), 0);
    const t = document.getElementById('weightTotal');
    if (t) { t.textContent = sum; t.style.color = sum === 100 ? '' : '#c0392b'; }
  }));
}

function collectRulesFromUI() {
  const r = state.rules;
  document.querySelectorAll('[data-weight]').forEach(el => { r.weights[el.dataset.weight] = Number(el.value); });
  document.querySelectorAll('[data-threshold]').forEach(el => { r.thresholds[el.dataset.threshold] = Number(el.value); });
  document.querySelectorAll('[data-filter]').forEach(el => { r.filters[el.dataset.filter] = el.checked; });
  document.querySelectorAll('[data-refresh]').forEach(el => {
    const key = el.dataset.refresh;
    r.refresh[key] = el.type === 'checkbox' ? el.checked : Number(el.value);
  });
}

/* ============ 选股结果 ============ */

function renderCandidates() {
  const list = document.getElementById('candidateList');
  if (!list) return;

  let items = state.screening.filter(x => x.passed);
  if (state.candidatesSearch) {
    const kw = state.candidatesSearch;
    items = items.filter(x => x.name.includes(kw) || x.code.includes(kw) || x.sector.includes(kw));
  }
  if (state.candidatesSort === 'changePct') items.sort((a, b) => b.changePct - a.changePct);
  else if (state.candidatesSort === 'risk') items.sort((a, b) => a.riskLevel - b.riskLevel);
  else if (state.candidatesSort === 'reasons') items.sort((a, b) => b.signalReasons.length - a.signalReasons.length);
  else items.sort((a, b) => b.score - a.score);

  const passed = state.screening.filter(x => x.passed).length;
  document.getElementById('candidateCount').textContent = passed;
  const s = REALTIME.status;
  document.getElementById('screeningMeta').textContent =
    `基于 ${state.screening.length} 只股票 · ${s.state === 'ok' ? '实时行情' : '快照行情'} · 规则命中 ${passed} 只`;

  list.innerHTML = items.length ? items.map(x => `
    <div class="candidate-card" data-code="${x.code}">
      <div class="cc-main">
        <div class="cc-rank"></div>
        <div class="cc-ident">
          <h4>${x.name} <small>${x.code}</small></h4>
          <span>${x.sector}</span>
        </div>
        <div class="cc-price">
          <b>${num(x.price).toFixed(2)}</b>
          <span class="${x.changePct >= 0 ? 'up' : 'down'}">${x.changePct >= 0 ? '+' : ''}${num(x.changePct).toFixed(2)}%</span>
          ${x.realtime ? '<em class="rt-tag">实时</em>' : ''}
        </div>
        <div class="cc-score"><b>${x.score}</b><span>评分</span></div>
        <div><span class="risk-tag r${x.riskLevel}">${x.riskLabel}</span></div>
        <button class="mini-btn cc-detail">详情</button>
      </div>
      <div class="cc-reasons">
        ${x.signalReasons.slice(0, 4).map(r => `<span class="reason-chip">✓ ${r}</span>`).join('')}
      </div>
    </div>`).join('') : '<div class="empty">当前规则下无候选股，请放宽阈值或筛选条件</div>';

  list.querySelectorAll('.candidate-card').forEach(card => {
    card.addEventListener('click', e => {
      if (e.target.closest('.cc-detail') || e.target.closest('.cc-ident')) openScreeningDetail(card.dataset.code);
    });
  });
}

/** 打开候选股的完整分析详情（含选股原因与分析结论） */
function openScreeningDetail(code) {
  const c = state.screening.find(x => x.code === code);
  if (!c) return;
  openDetail(code);

  // 在详情抽屉顶部插入「选股信号原因 + 分析结论」
  const body = document.getElementById('detailBody');
  const conclusion = RULES.buildConclusion(c, state.rules, state.marketCtx);
  const html = `
    <div class="detail-section screening-summary">
      <h3>★ 本次选股分析</h3>
      <div class="analysis-conclusion">${conclusion}</div>
      <h4>命中信号原因</h4>
      <div class="sig-reasons">
        ${c.signalReasons.length ? c.signalReasons.map(r => `<div class="reason-item">✓ ${r}</div>`).join('') : '<div class="reason-item">无明确命中信号</div>'}
      </div>
      <h4>被规则排除的原因</h4>
      <div class="reject-reasons">
        ${c.rejected.length ? c.rejected.map(r => `<div class="reject-item">✕ ${r}</div>`).join('') : '<div class="reject-item muted">无</div>'}
      </div>
    </div>`;
  body.insertAdjacentHTML('afterbegin', html);
}

/* ============ 工具函数 ============ */

function num(v, fallback = 0) {
  return (v == null || isNaN(v) || !isFinite(v)) ? fallback : v;
}
function showToast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), 2200);
}
function exportReport() {
  const data = {
    generatedAt: new Date().toISOString(),
    market: state.marketCtx,
    watchlist: state.watchlist,
    analyses: state.analyses.map(a => ({
      code: a.code, name: a.name, score: a.score, risk: a.riskLabel,
      dimensions: Object.fromEntries(Object.entries(a.dimensions).map(([k, v]) => [k, v.score ?? v.level])),
      signals: a.signals, trade: a.trade
    })),
    recommendations: state.recommendations
  };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = '股票分析报告_' + (state.snapshot.meta.tradeDate || 'today') + '.json';
  a.click(); URL.revokeObjectURL(url);
  showToast('分析报告已导出');
}

/* ============ 视图：战法辅助 ============ */

function renderTactics() {
  const r = state.tacticsResult;
  const metaEl = document.getElementById('tacticsMeta');
  const mktEl = document.getElementById('tacticsMarket');
  const candEl = document.getElementById('tacticsCandidates');
  const watchEl = document.getElementById('tacticsWatch');
  const libEl = document.getElementById('tacticsLibrary');
  if (!r) {
    metaEl.innerHTML = '<span>战法库未加载或评估失败</span>';
    return;
  }

  const m = r.meta;
  metaEl.innerHTML = `
    <span><b>数据时间</b> ${m.snapshotDate}</span>
    <span><b>评估时间</b> ${new Date(m.generatedAt).toLocaleString('zh-CN')}</span>
    <span><b>筛选范围</b> 主板 ${m.mainBoardCount} 只 / 全池 ${m.totalPool} 只</span>
    <span><b>市场风格</b> ${m.regime}</span>
    <span><b>池内20日均值</b> ${m.avgRet20 != null ? m.avgRet20 + '%' : 'N/A'}</span>
  `;

  const mc = r.marketCtx;
  mktEl.innerHTML = `
    <div class="box"><h4>主要指数</h4>${(mc.indices || []).map(i =>
      `<div class="tm-row"><span>${i.name}</span><b class="${i.changePct >= 0 ? 'up' : 'down'}">${i.changePct >= 0 ? '+' : ''}${i.changePct}%</b></div>`).join('')}</div>
    <div class="box"><h4>热点板块（前8）</h4>${(mc.hotSectors || []).map(h =>
      `<div class="tm-row"><span>${h.name}</span><b class="${h.changePct >= 0 ? 'up' : 'down'}">${h.changePct >= 0 ? '+' : ''}${h.changePct}%</b></div>`).join('') || '<div class="tm-row"><span>无数据</span></div>'}</div>
  `;

  // 候选卡片
  if (!r.candidates.length) {
    candEl.innerHTML = '<div class="tactics-watch"><div class="tw-row"><span>当前无满足条件的交易标的</span><b class="tw-tag">建议空仓/观望</b></div></div>';
  } else {
    candEl.innerHTML = r.candidates.map(c => {
      const p = c.plan;
      const verdictMap = {};
      (state.tacticsLib.tactics || []).forEach(t => { verdictMap[t.name] = t.validation ? t.validation.verdict : ''; });
      const hits = c.hits.filter(h => h.hit).map(h => {
        const v = verdictMap[h.name] || '';
        const cls = h.isRisk || v.startsWith('失效') || v.includes('样本不足') ? 'risk' : '';
        return `<span class="thit ${cls}" title="${h.detail}｜回测：${v || '未验证'}">${h.name}${v ? '（' + v + '）' : ''}</span>`;
      }).join('');
      return `
      <div class="tactic-card">
        <div class="tc-head">
          <div><h4>${c.name} <span class="code">${c.code} · ${c.board} · ${c.sector}</span></h4>
            <div class="code">现价 ${c.price} 元 <span class="${c.changePct >= 0 ? 'up' : 'down'}">${c.changePct >= 0 ? '+' : ''}${c.changePct}%</span></div></div>
          <div class="tc-score"><b>${c.score != null ? c.score : '—'}</b><small>综合评分</small></div>
        </div>
        <div class="tc-body">
          <div class="tc-hits">${hits || '<span class="thit">无明确战法命中</span>'}</div>
          <div class="tc-plan">
            <div class="row"><span class="lbl">建议买入区间</span><span class="val up">${p.buyZone}</span></div>
            <div class="row"><span class="lbl">触发条件</span><span class="val">${p.trigger}</span></div>
            <div class="row"><span class="lbl">预期目标价区间</span><span class="val up">${p.targetZone}</span></div>
            <div class="row"><span class="lbl">持仓周期</span><span class="val">${p.holdPeriod}</span></div>
            <div class="row full"><span class="lbl">止盈条件</span><span class="val">${p.takeProfit}</span></div>
            <div class="row full"><span class="lbl">止损条件</span><span class="val down">${p.stopLoss}</span></div>
            <div class="row full tc-logic"><span class="lbl">买入逻辑</span>${p.logic}</div>
            ${p.validationWarning ? `<div class="row full" style="color:#b3372b"><span class="lbl">有效性警示</span>${p.validationWarning}</div>` : ''}
          </div>
        </div>
        <div class="tc-foot"><span>建议仓位 <b>${p.position}</b></span><span class="tc-risk">风险等级：${p.riskLabel}（${p.riskLevel}/4）</span></div>
      </div>`;
    }).join('');
  }

  // 观望列表
  watchEl.innerHTML = r.watchlist.map(c => `
    <div class="tw-row">
      <span><b>${c.name}</b> <span class="code">${c.code}</span></span>
      <span class="tw-reason">${(c.plan.reasons || []).join('；')}</span>
      <span class="tw-tag">${c.plan.position || '观望'} · ${c.plan.riskLabel}</span>
    </div>`).join('') || '<div class="tw-row"><span>无</span></div>';

  // 战法库
  const lib = state.tacticsLib;
  const allTactics = [
    ...(lib.principles || []).map(p => ({ ...p, cat: '核心定律' })),
    ...(lib.tactics || [])
  ];
  libEl.innerHTML = allTactics.map(t => {
    const cond = t.conditions
      ? Object.entries(t.conditions).map(([k, v]) => `<p><b>${k}</b>：${v}</p>`).join('')
      : `<p>${t.rule || ''}</p>`;
    const valid = t.validity ? Object.entries(t.validity).map(([k, v]) => `${k}: ${v}`).join('；') : '未验证';
    return `
    <div class="tlib-card">
      <h4>${t.name}<span class="cat">${t.cat || t.category || '战法'}</span></h4>
      ${cond}
      <p><b>适用</b>：${t.applicable || '—'}</p>
      <p><b>失效场景</b>：${(t.invalidScenarios || [t.invalid || '—']).join('；')}</p>
      ${t.validation ? `<p style="background:${t.validation.verdict.startsWith('有效') ? '#eaf5ef' : '#fdeeee'};padding:8px;border-radius:6px"><b>回测结论</b>：${t.validation.verdict}<br>${t.validation.backtest}</p>` : ''}
      <p class="tagline"><b>有效性</b> ${valid}<br><b>限制</b> ${t.limits || '—'}${t.validation ? '<br><b>警示</b> ' + t.validation.warning : ''}　<b>来源</b> ${t.source || '—'}</p>
    </div>`;
  }).join('');
}

/* ============ 视图：9:25 竞价博弈 ============ */

function fmtAmt(v) {
  const n = Number(v);
  if (!isFinite(n) || n <= 0) return '—';
  if (n >= 1e8) return (n / 1e8).toFixed(2) + ' 亿';
  if (n >= 1e4) return (n / 1e4).toFixed(0) + ' 万';
  return n.toFixed(0) + ' 元';
}

/**
 * 竞价卡片上的「为什么买」：同一只票被哪几套教材看上都写出来（最多两条，避免堆字）
 * 数据取自自动追踪当日记录，口径文案与推送/追踪页共用 js/buy-why.js
 */
function auctionWhyBlocks(code) {
  if (!window.BUY_WHY || !window.AUTO || !AUTO.rows) return '';
  const hits = AUTO.rows.filter(r => r && String(r.code) === String(code) && r.strategy)
    .slice(0, 2);
  if (!hits.length) return '';
  return hits.map(r => {
    const w = BUY_WHY.whyFor(r);
    const board = (w.whyBoard && r.strategy !== 'zqnvwang' && r.strategy !== 'xiaobing')
      ? `<span class="ac-why-line"><i>为什么敢追板</i>${esc(w.whyBoard)}</span>` : '';
    return `<div class="ac-why-item">
      <b>${esc(w.label)}</b>
      <span class="ac-why-line"><i>为什么买</i>${esc(w.why)}</span>
      ${board}
    </div>`;
  }).join('');
}

function auctionCard(c) {
  const p = c.plan;
  const gradeCls = 'ag-' + c.grade;
  const gapCls = c.gap >= 0 ? 'up' : 'down';
  const tags = c.tags.map(t => `<span class="a-tag">${t}</span>`).join('');
  const reasons = c.reasons.slice(0, 4).map(t => `<li>${esc(t)}</li>`).join('');
  const risks = c.risks.slice(0, 4).map(t => `<li>${esc(t)}</li>`).join('');
  const pl = window.PLAIN ? PLAIN.item(c, PLAIN.getCap()) : null;

  // 预期差判断（庄主《短线预期与超预期》）
  const expectation = (() => {
    const expReason = c.reasons.find(r => /超预期|符合预期|不及预期/.test(r));
    const expRisk = c.risks.find(r => /溢价消失|不及预期/.test(r));
    if (expReason && /超预期/.test(expReason)) {
      return { cls: 'exp-over', text: '超预期', tip: '实际强于预期 → 吃肉成功率80%' };
    } else if (expRisk && /溢价消失|不及预期/.test(expRisk)) {
      return { cls: 'exp-under', text: '不及预期', tip: '实际弱于预期 → 必须执行纪律' };
    } else if (expReason && /符合预期/.test(expReason)) {
      return { cls: 'exp-normal', text: '符合预期', tip: '按正常逻辑处理' };
    }
    return null;
  })();
  const expBadge = expectation ? `<span class="exp-badge ${expectation.cls}" title="${esc(expectation.tip)}">${expectation.text}</span>` : '';

  // 主线板块标记（庄主三板斧）
  const isMainSector = c.sectorCount >= 5;
  const sectorBadge = isMainSector ? `<span class="sector-badge" title="庄主：前20占5只+连板梯队=主线">⭐主线</span>` : '';

  // 龙行刺标签（2026-12-01）：身位 / 量能 / 教材漏斗体检 / 优先级
  // 只做展示与标注，不改分数（回测证明：给连板/量能加分会把中庸票灌进 S 档，
  // S 级均值会从 +0.68% 变成 -0.77%）。
  const lxs = c.lxs || null;
  const lxsBadges = lxs ? [
    lxs.height ? `<span class="a-tag lxs-lbc" title="${esc(lxs.height.text)}">${esc(lxs.height.text.split('：')[0])}</span>` : '',
    lxs.amount && lxs.amount.amountYi ? `<span class="a-tag lxs-amt" title="${esc(lxs.amount.text)}">昨日 ${lxs.amount.amountYi} 亿</span>` : '',
    lxs.guard && lxs.guard.text ? `<span class="a-tag warn" title="${esc(lxs.guard.text)}">⚠ ${esc(lxs.guard.text.split('：')[0])}</span>` : '',
    lxs.oneWord && lxs.oneWord.blocked ? '<span class="a-tag warn">⛔ 昨日一字·今日竞价不买</span>' : '',
    lxs.priority ? `<span class="a-tag lxs-priority" title="${esc(lxs.priority)}">★ 首推</span>` : '',
    lxs.funnel && lxs.funnel.hit && lxs.funnel.hit.length
      ? `<span class="a-tag" title="${esc(lxs.funnel.text)}">漏斗提示 ${lxs.funnel.hit.length}</span>` : '',
  ].join('') : '';

  const oneWordBadge = c.oneWord ? '<span class="a-tag warn">⛔ 一字/封板·9:25 买不到</span>' : '';

  // 大白话在前：先说能不能买、挂多少钱、买多少，专业指标收进折叠区
  const plainBlock = pl ? `
    <div class="pi-card can-${pl.can}">
      <div class="pi-top">
        <span class="pi-can">${esc(pl.canText)}</span>
        <span class="pi-price">竞价 <b>${pl.priceTxt}</b> <em class="${gapCls}">${pl.gapTxt}</em></span>
      </div>
      <p class="pi-head">${esc(pl.head)}</p>
      ${pl.warn ? `<p class="pi-warn">⚠ ${esc(pl.warn)}</p>` : ''}
      <div class="pi-steps">${pl.steps.map(s => `
        <div class="pi-step"><i>${esc(s.k)}</i><span>${esc(s.v)}</span></div>`).join('')}</div>
    </div>` : '';

  return `
  <div class="auction-card ${gradeCls}">
    <div class="ac-head">
      <div>
        <h4>${c.name} <span class="code">${c.code} · ${c.sector || '未分类'}${sectorBadge}${oneWordBadge}</span>${expBadge}${lxsBadges}</h4>
        <div class="ac-price">
          竞价 <b class="${gapCls}">${c.aucPrice}</b>
          <span class="${gapCls}">${c.gap >= 0 ? '+' : ''}${c.gap.toFixed(2)}%</span>
          <span class="ac-pre">昨收 ${c.preClose}</span>
        </div>
      </div>
      <div class="ac-score">
        <b class="${gradeCls}">${c.score}</b>
        <small>${c.grade} · ${c.label}</small>
      </div>
    </div>
    ${plainBlock}
    ${(() => { const b = auctionWhyBlocks(c.code); return b ? `<div class="ac-why"><div class="ac-why-head">这套口径为什么买</div>${b}</div>` : ''; })()}
    <details class="ac-more">
      <summary>看详细数据与依据（${c.reasons.length + c.risks.length} 条信号）</summary>
      <div class="ac-metrics">
        <span><i>竞价成交额</i><b>${c.amValid === false || c.aucAmt == null ? '—' : fmtAmt(c.aucAmt)}</b></span>
        <span><i>占昨日成交</i><b>${c.amRatio != null ? c.amRatio.toFixed(1) + '%' : '—'}</b></span>
        <span><i>竞价换手</i><b>${c.aucTurn != null ? c.aucTurn.toFixed(2) + '%' : '—'}</b></span>
        <span><i>未匹配买量</i><b>${c.bidRatio != null ? c.bidRatio.toFixed(0) + '%' : '—'}</b></span>
        <span><i>流通盘</i><b>${c.floatMv ? c.floatMv.toFixed(0) + ' 亿' : '—'}</b></span>
        <span><i>板块涨停</i><b>${c.sectorCount} 只</b></span>
      </div>
      <div class="ac-tags">${tags}${c.buyable ? '' : '<span class="a-tag warn">不可成交/需确认</span>'}</div>
      <div class="ac-body">
        <div class="ac-col">
          <h5>竞价给的信号（术语版）</h5>
          <ul class="ac-yes">${reasons || '<li>无正向信号</li>'}</ul>
          ${risks ? `<h5 class="risk-title">风险</h5><ul class="ac-no">${risks}</ul>` : ''}
        </div>
        <div class="ac-col ac-plan">
          <div class="row"><span class="lbl">挂单时间</span><span class="val">${p.orderTime}</span></div>
          <div class="row"><span class="lbl">买入区间</span><span class="val up">${p.buyZone}</span></div>
          <div class="row"><span class="lbl">开盘确认</span><span class="val">${p.trigger}</span></div>
          <div class="row"><span class="lbl">止损</span><span class="val down">${p.stopLoss}</span></div>
          <div class="row"><span class="lbl">目标</span><span class="val">${p.target}</span></div>
          <div class="row"><span class="lbl">持有</span><span class="val">${p.hold}</span></div>
          <div class="row"><span class="lbl">仓位</span><span class="val">${p.position}</span></div>
        </div>
      </div>
    </details>
  </div>`;
}

/* ---- 只看不做（A 级）：不给挂单价、不给仓位 ---- */
/**
 * A 级只观察行。刻意不显示买点区间/股数/止损，
 * 避免「页面写着 9.30 买 X 元」被当成下单指令——A 级在回测里不是正期望。
 */
function auctionWatchRow(c) {
  const gapCls = c.gap >= 0 ? 'up' : 'down';
  const why = (c.risks && c.risks[0]) || (c.reasons && c.reasons[0]) || '高分但昨日板数不够';
  const lbc = c.lbc || 0;
  const upTxt = lbc >= 1
    ? '今天封住 → 明天 ' + (lbc + 1) + ' 板，才够格进 ①'
    : '今天封板 → 明天才算连板候选';
  const owBadge = c.oneWord ? '<span class="aw-tag" style="color:#c0392b">⛔ 一字/封板·9:25 买不到</span>' : '';
  return `<div class="aw-item">
    <div class="aw-row">
      <span class="aw-name"><b>${esc(c.name)}</b><span class="code">${c.code}</span></span>
      <span class="aw-px ${gapCls}">${c.aucPrice} <small>${c.gap >= 0 ? '+' : ''}${c.gap.toFixed(2)}%</small></span>
      <span class="aw-score">${c.score} 分</span>
      <span class="aw-tag">A 级</span>
      ${owBadge}
      <span class="aw-why">${esc(why)}</span>
      <span class="aw-tag">只看不做</span>
    </div>
    <div class="aw-next">${esc(upTxt)}</div>
  </div>`;
}

/* ---- 一字/封板票：符合模式但竞价买不到，实盘一律不买（2026-12-14 用户拍板） ---- */
function auctionOneWordRow(c) {
  const gapCls = c.gap >= 0 ? 'up' : 'down';
  const lbc = Number(c.lbc) || 0;
  const lbcTxt = lbc >= 2 ? lbc + ' 连板' : (lbc === 1 ? '首板' : '板数未知');
  const sealTxt = (c.sealFund != null && Number(c.sealFund) > 0)
    ? '封单 ' + Number(c.sealFund).toFixed(2) + ' 亿' : '封单 —';
  const brk = Number(c.breakCount) || 0;
  const brkTxt = brk > 0 ? '竞价已开板 ' + brk + ' 次' : '竞价封死未开板';
  const sector = c.sector ? esc(c.sector) : '未分类';
  return `<div class="ow-item">
    <div class="ow-row">
      <span class="ow-name"><b>${esc(c.name)}</b><span class="code">${c.code}</span></span>
      <span class="ow-px ${gapCls}">${c.aucPrice} <small>${c.gap >= 0 ? '+' : ''}${c.gap.toFixed(2)}%</small></span>
      <span class="ow-lbc">${lbcTxt}</span>
      <span class="ow-seal">${sealTxt}</span>
      <span class="ow-brk ${brk > 0 ? 'warn' : ''}">${brkTxt}</span>
      <span class="ow-sec">${sector}</span>
      <span class="ow-score">${c.score} 分 · ${c.grade}</span>
      <span class="ow-tag">⛔ 9:25 买不到</span>
    </div>
    <div class="ow-next">竞价封死＝当下买不进，硬排单只会给封单抬轿子。<b>盘中开板后不是一律不买</b>：只要重新封回（涨停价），龙行刺买三·回封、庄主弱转强·回封就会按涨停价成交并推一条「可买入」通知；小冰（9:30 开盘价口径）与女王（要等回踩）开板不追。</div>
  </div>`;
}

function renderAuctionOneWord(r) {
  const host = document.getElementById('auctionOneWord');
  if (!host) return;
  const all = (r.all || []).filter(c => c.oneWord);
  // 排序：连板高的在前，同样板数看封单，最后看分数
  all.sort((a, b) => (Number(b.lbc) || 0) - (Number(a.lbc) || 0)
    || (Number(b.sealFund) || 0) - (Number(a.sealFund) || 0)
    || (Number(b.score) || 0) - (Number(a.score) || 0));
  host.innerHTML = all.length
    ? all.slice(0, 20).map(auctionOneWordRow).join('')
    : '<div class="auction-empty">今天竞价没有一字/封板票。</div>';
}

/* ---- 顶部一句话结论条：今天能挂几只、几只只观察、几只回避 ---- */
function renderAuctionTriage(r) {
  const el = document.getElementById('auctionTriage');
  if (!el) return;
  if (!r || !r.verdict) { el.innerHTML = ''; return; }

  const g = (window.AUCTION && AUCTION.GATES) || { exec: ['S'], watch: ['A'] };
  const picks = (r.picks || []).filter(c => g.exec.indexOf(c.grade) >= 0);
  const watch = (r.watch || []).filter(c => g.watch.indexOf(c.grade) >= 0);
  const blocked = (r.blocked || r.drops || []).filter(c => !c.oneWord);
  const oneWordList = (r.all || []).filter(c => c.oneWord);
  const execOk = picks.filter(c => c.buyable);

  const now = new Date();
  const hm = now.getHours() * 60 + now.getMinutes();
  const DG = dayGate();
  let clock = '';
  if (DG.tradeDay && !DG.stale && now.getDay() >= 1 && now.getDay() <= 5) {
    if (hm < 9 * 60 + 25) clock = '距 9:25 竞价定稿 ' + (9 * 60 + 25 - hm) + ' 分钟';
    else if (hm < 9 * 60 + 30) clock = '距 9:30 开盘 ' + (9 * 60 + 30 - hm) + ' 分钟';
  }

  const canBuy = execOk.length > 0;
  const line = DG.stale
    ? (DG.tradeDay
      ? `今天 ${esc(DG.todayLabel)} 竞价还没出，不出新推荐`
      : `今天 ${esc(DG.todayLabel)} ${esc(DG.wd)} 休市，不出推荐`)
    : (canBuy
      ? `今天能挂单 <em>${execOk.length}</em> 只（S 级）`
      : `今天可挂单 <em class="zero">0</em> 只 —— 空仓，不找替代品`);

  el.innerHTML = `
    <div class="av-triage ${canBuy ? '' : 'av-t-empty'}">
      <div class="avt-line">
        ${line}
        ${clock ? `<span class="avt-clock">${esc(clock)}</span>` : ''}
      </div>
      <div class="avt-line" style="margin-top:8px">
        <span class="avt-chip exec">可挂单 S<small>${picks.length} 只</small></span>
        <span class="avt-chip watch">只看不做 A<small>${watch.length} 只</small></span>
        ${oneWordList.length ? `<span class="avt-chip oneword">一字/封板 9:25 买不到<small>${oneWordList.length} 只</small></span>` : ''}
        <span class="avt-chip block">${DG.stale ? DG.label + ' 复盘 B/C/D' : '今日回避 B/C/D'}<small>${blocked.length} 只</small></span>
      </div>
      ${DG.stale ? `<div class="avt-sub">以上是 <b>${esc(DG.label)}</b> 的复盘统计，不是今天的新名单。今天${DG.tradeDay ? '竞价' : '休市'}，没有可执行推荐。</div>` : ''}
      <div class="avt-sub">
        规矩只有一条：<b>只有 S 级（≥82 分且昨日 ≥2 板）能下单</b>。A 级再高分也只观察——
        T+1 回测里 A 级开盘卖 -0.20%，扣成本后不是正期望；B 级以下更不用说。
        ${picks.length && !execOk.length ? '今天有 S 级但一字/量能不满足，买不到就不追。' : ''}
      </div>
    </div>`;
}

/* ---- 大白话总卡：今天能买什么、买多少 ---- */

/** 本金输入 + 一句话结论 + 每只票的操作步骤 */
/**
 * 历史基准条：让人知道"这套条件过去一年到底是什么水平"
 * 数据来自 server/backtest_auction.js（240 个交易日逐日回测，扣 0.15% 成本）
 */
function renderBacktestFoot(r) {
  const b = (r && r.backtest) || (window.AUCTION && AUCTION.BACKTEST_BASE);
  if (!b) return '';
  const S = b.sLevel || null;
  const A = b.aLevel || {};
  const T = b.topLevel || A;
  const O = b.outSample || {};
  const C = b.closeSell || null;
  const K = b.risk || null;
  const sgn = v => (v > 0 ? '+' : '') + v + '%';
  // ret 已格式化好（单组或多个组用 " / " 分隔时不好统一加号）
  const row = (cls, name, n, win, ret, extra) => `
    <div class="bt-row ${cls}"><i>${name}</i><b>${n} 笔</b><em>胜率 ${win}%</em><em>每笔 ${ret}</em><em>${extra || ''}</em></div>`;
  return `
    <div class="bt-foot">
      <div class="bt-head"><b>历史基准</b><span>${esc(b.window)} · ${b.days} 个交易日逐日回测 · 已扣双边 0.15% 成本 · 卖出＝次日尾盘（10:30–15:30 窗口）</span></div>
      <div class="bt-rows">
        ${S && C ? row('s', 'S 级（强中强·昨日≥2板）', C.sLevel.trades, C.sLevel.winRate, sgn(C.sLevel.avgRet), '开盘卖只有 ' + sgn(C.sLevel.openAvgRet)) : (S ? row('s', 'S 级（强中强·昨日≥2板）', S.trades, S.winRate, sgn(S.avgRet), '盈亏比 ' + S.plRatio) : '')}
        ${C ? row('', 'A 级（首板里的高分）', C.aLevel.trades, C.aLevel.winRate, sgn(C.aLevel.avgRet), '开盘卖 ' + sgn(C.aLevel.openAvgRet)) : row('', 'A 级（首板里的高分）', A.trades, A.winRate, sgn(A.avgRet), '盈亏比 ' + A.plRatio)}
        ${C ? row('', 'S+A 合计', C.topLevel.trades, C.topLevel.winRate, sgn(C.topLevel.avgRet), '开盘卖 ' + sgn(C.topLevel.openAvgRet)) : row('', 'S+A 合计', T.trades, T.winRate, sgn(T.avgRet), '')}
        ${C ? row('sub', '全部可买（对照，别拿这个当战法）', C.allBuyable.trades, C.allBuyable.winRate, sgn(C.allBuyable.avgRet), '开盘卖 ' + sgn(C.allBuyable.openAvgRet)) : ''}
        ${O.sTrades ? row('sub', 'S 级样本外（后 120 天没参与过调参）', O.sTrades, O.sWinRate, sgn(O.sAvgRet), '样本外仍为正＝没过度拟合') : ''}
      </div>
      ${K ? `
      <div class="bt-risk">
        <div class="bt-rk"><i>按这个打法跑一年</i><b>${sgn(K.dailyOneTotalRet)}</b><small>每日最多 1 只 · 单笔 20% 仓</small></div>
        <div class="bt-rk"><i>最大回撤</i><b class="down">${K.maxDrawdown}%</b><small>账户从高点最深回吐</small></div>
        <div class="bt-rk"><i>最长连亏</i><b>${K.maxLoseStreak} 笔</b><small>连亏 5 笔以上的段占 ${K.loseStreak5Rate}%</small></div>
        <div class="bt-rk"><i>随机抽同池票能追平吗</i><b>${K.randomP <= 0.05 ? '不能' : '能'}</b><small>概率 ${(K.randomP * 100).toFixed(0)}%，说明评分有用</small></div>
      </div>` : ''}
      <p class="bt-note">
        <b>先看这条：利润很薄，卖点差一点就归零。</b>
        同一批 ${C ? C.allBuyable.trades : 1239} 笔样本，只是把卖出从「次日开盘」换成「次日尾盘」，
        全池就从 ${C ? sgn(C.allBuyable.openAvgRet) : '—'} 变成 ${C ? sgn(C.allBuyable.avgRet) : '—'}，
        S 级从 ${C ? sgn(C.sLevel.openAvgRet) : '—'} 变成 ${C ? sgn(C.sLevel.avgRet) : '—'}。
        原因是次日开盘相对前日收盘平均还低开 0.23%，而卖出日盘中「收盘/开盘」平均 +0.37%——
        <b>开盘是当天最差的价格</b>。所以卖出窗口定在 10:30–15:30，14:50 前后兑现。
      </p>
      <p class="bt-note">
        胜率不到五成是正常的——它靠"赚的时候赚得多、亏的时候亏得少"赚钱，不是靠买得多准。
        每天平均 ${b.perDay} 只 S+A${b.sPerDay ? '（其中 S 级只有 ' + b.sPerDay + ' 只，约 4 个交易日 1 只）' : ''}，没有就是没有，空仓不丢人。
        滚动 60 日胜率在 ${K ? K.rollingMin + '% ~ ' + K.rollingMax + '%' : '36%~57%'} 之间波动属正常；连续两个月明显低于 36%，就该停下来重新验证。
        以上是历史统计，不构成投资建议。
      </p>
    </div>`;
}

function renderAuctionPlain() {
  const el = document.getElementById('auctionPlain');
  if (!el) return;
  if (!window.PLAIN) { el.innerHTML = ''; return; }
  const r = state.auctionResult;
  if (state.auctionError || !r) { el.innerHTML = ''; return; }

  const cap = PLAIN.getCap();
  const d = PLAIN.day(r, state.cycleResult, cap);
  const badge = d.can ? 'can' : 'stop';
  const badgeText = d.can ? (d.buyable.length === 1 ? '今天能买 1 只' : '今天能买 ' + d.buyable.length + ' 只') : '今天不买';

  el.innerHTML = `
    <div class="plain-card">
      <div class="pc-head">
        <div class="pc-title">
          <span class="pc-badge ${badge}">${esc(badgeText)}</span>
          <h3>${esc(d.title)}</h3>
          <p>${esc(d.sub)}</p>
        </div>
        <div class="pc-cap">
          <label>我的本金</label>
          <input id="plainCap" type="number" min="5000" step="10000" value="${cap}">
          <button class="mini-btn" id="plainCapSave">按这个算</button>
        </div>
      </div>
      ${d.items.length ? `<div class="pc-list">${d.items.map(x => `
        <div class="pi-card can-${x.can}">
          <div class="pi-top">
            <div class="pi-id"><b>${esc(x.name)}</b><span class="code">${x.code}</span></div>
            <span class="pi-can">${esc(x.canText)}</span>
            <span class="pi-price">竞价 <b>${x.priceTxt}</b> <em class="${x.gap >= 0 ? 'up' : 'down'}">${x.gapTxt}</em></span>
          </div>
          <p class="pi-head">${esc(x.head)}</p>
          ${x.warn ? `<p class="pi-warn">⚠ ${esc(x.warn)}</p>` : ''}
          <div class="pi-steps">${x.steps.map(s => `
            <div class="pi-step"><i>${esc(s.k)}</i><span>${esc(s.v)}</span></div>`).join('')}</div>
          <p class="pi-why-one">一句话理由：${esc(x.why.slice(0, 3).join('；'))}</p>
        </div>`).join('')}</div>` : ''}
      <p class="pc-foot">本金只影响"买几手"的换算，不影响该不该买。仓位比例来自当前的周期阶段和昨日连板高度，不会因为你本金大就让你多买。</p>
    </div>`;

  const save = () => {
    const v = Number(document.getElementById('plainCap').value);
    if (!PLAIN.setCap(v)) { showToast('本金至少 5000 元'); return; }
    showToast('已按 ' + PLAIN.money(PLAIN.getCap()) + ' 本金重算');
    renderAuction();
    renderWatchlist();
  };
  document.getElementById('plainCapSave')?.addEventListener('click', save);
  document.getElementById('plainCap')?.addEventListener('keydown', e => { if (e.key === 'Enter') save(); });
}

function renderAuction() {
  // 历史基准常驻显示（不依赖是否取到数据，盘前也能看到这套东西什么水平）
  const btEl = document.getElementById('auctionBacktest');
  if (btEl) btEl.innerHTML = renderBacktestFoot({ backtest: window.AUCTION && AUCTION.BACKTEST_BASE });

  const alertEl = document.getElementById('auctionAlert');
  const verdictEl = document.getElementById('auctionVerdict');
  const holdEl = document.getElementById('auctionHoldings');
  const picksEl = document.getElementById('auctionPicks');
  const dropsEl = document.getElementById('auctionDrops');
  const timeEl = document.getElementById('auctionTime');
  if (!alertEl || !verdictEl) return;

  if (state.auctionError) {
    alertEl.innerHTML = `<div class="dragon-alert danger">${esc(state.auctionError)}</div>`;
    verdictEl.innerHTML = '';
    if (holdEl) holdEl.innerHTML = '';
    picksEl.innerHTML = '<div class="auction-empty">未取到竞价数据。请在交易日的 9:15-9:30 点「取当日竞价数据」；非交易时段只能复盘。</div>';
    dropsEl.innerHTML = '';
    const owEl0 = document.getElementById('auctionOneWord');
    if (owEl0) owEl0.innerHTML = '';
    const triageEl0 = document.getElementById('auctionTriage');
    if (triageEl0) triageEl0.innerHTML = '';
    const watchEl0 = document.getElementById('auctionWatch');
    if (watchEl0) watchEl0.innerHTML = '';
    if (timeEl) timeEl.textContent = '—';
    const plainEl0 = document.getElementById('auctionPlain');
    if (plainEl0) plainEl0.innerHTML = '';
    const wxHost0 = document.getElementById('auctionWx');
    if (wxHost0) wxHost0.innerHTML = '';
    return;
  }
  const r = state.auctionResult;
  if (!r) {
    alertEl.innerHTML = `<div class="dragon-alert">正在取当日竞价数据…（首次约 5-10 秒）</div>`;
    verdictEl.innerHTML = '';
    if (holdEl) holdEl.innerHTML = '';
    picksEl.innerHTML = '';
    dropsEl.innerHTML = '';
    const owEl1 = document.getElementById('auctionOneWord');
    if (owEl1) owEl1.innerHTML = '';
    const triageEl1 = document.getElementById('auctionTriage');
    if (triageEl1) triageEl1.innerHTML = '';
    const watchEl1 = document.getElementById('auctionWatch');
    if (watchEl1) watchEl1.innerHTML = '';
    if (timeEl) timeEl.textContent = '—';
    const plainEl1 = document.getElementById('auctionPlain');
    if (plainEl1) plainEl1.innerHTML = '';
    const wxHost0 = document.getElementById('auctionWx');
    if (wxHost0) wxHost0.innerHTML = '';
    return;
  }

  const m = r.meta;
  const ph = m.phase;
  if (timeEl) timeEl.textContent = '数据 ' + (m.dataTime || '—').slice(5, 16) + ' · ' + ph.label;

  // 阶段提示
  const warnings = [];
  if (m.stale) warnings.push('拿到的行情日期不是当日，可能未开盘/休市，请 9:25 后再取');
  (m.warnings || []).forEach(w => warnings.push(w));
  alertEl.innerHTML = `
    <div class="auction-phase ${ph.usable ? '' : 'warn'}">
      <span class="ap-badge">${ph.label}</span>
      <span class="ap-hint">${esc(ph.hint)}</span>
      <span class="ap-meta">基准日 ${m.baseDate} · 竞价日 ${m.auctionDate} · ${m.mode === 'replay' ? '复盘还原' : '实时快照'} · 扫描 ${m.total} 只</span>
    </div>
    ${warnings.length ? `<div class="dragon-alert">${warnings.map(esc).join('；')}</div>` : ''}
  `;

  // 总判断
  const v = r.verdict;
  const s = m.sentiment || {};
  
  // 周期状态徽章（周期女王六阶段）
  const phaseBadge = v.phase ? `
    <div class="av-phase phase-${v.phase}">
      <span class="ph-emoji">${phaseEmoji(v.phase)}</span>
      <span class="ph-name">${phaseName(v.phase)}</span>
      <span class="ph-pos">仓位上限 ${v.maxPos != null ? v.maxPos + '%' : '—'}</span>
    </div>` : '';
  
  // 主线板块高亮（庄主三板斧）
  const mainSectors = (m.sectorRank || []).filter(x => x.count >= 5).slice(0, 3);
  const sectorHtml = (m.sectorRank || []).length ? `
    <div class="av-sectors">
      <b>板块强度：</b>
      ${m.sectorRank.slice(0, 6).map(x => {
        const isMain = x.count >= 5;
        return `<span class="${isMain ? 'sector-main' : 'sector-normal'}">${esc(x.name)} ${x.count}只${isMain ? '⭐' : ''}</span>`;
      }).join('')}
      ${mainSectors.length ? `<small class="sector-tip">⭐ = 主线板块（庄主：前20占5只+连板梯队=主线）</small>` : ''}
    </div>` : '';

  // ── 教材上下文（2026-12-01 新增：庄主 + 周期女王细则落地到页面）──
  // ① 空仓红线（庄主《超短择时》）：触发即今日一笔不做
  const emptyHtml = (v.emptyHits || []).length ? `
    <div class="av-emptyline">
      <b>⛔ 空仓红线（庄主《超短择时》：先知道什么时候最不该做）</b>
      ${v.emptyHits.map(h => `<div class="av-empty-item"><b>${esc(h.name)}</b> ${esc(h.text)}<br><small>${esc(h.cite || '')}</small></div>`).join('')}
    </div>` : '';
  // ② 前交易日领涨（周期女王《确认攻击》）：该盯哪一只
  const lead = m.leader || v.leader;
  const leadHtml = lead && lead.ok ? `
    <div class="av-leader">
      <b>👑 前交易日领涨：</b>${esc(lead.text)}
      ${lead.ranking && lead.ranking.length > 1 ? `<small class="av-leader-list">涨停时间排序：${lead.ranking.map(x => esc(x.name) + ' ' + esc(x.firstTime)).join('　')}</small>` : ''}
      <br><small>周期女王：「10日涨幅榜前10个中，前交易日涨停时间最早的那一个是领涨」——攻击阵型核心＝空间板＋前交易日领涨</small>
    </div>` : '';
  // ③ 进攻方向（庄主《如何推演预判》）：一字板定方向
  const dir = m.direction || v.direction;
  const dirHtml = dir && dir.ok ? `
    <div class="av-direction">
      <b>🎯 今日进攻方向：</b>${esc(dir.text)}
      <br><small>${esc(dir.cite || '')}</small>
    </div>` : '';
  // ④ 教材仓位口径（周期女王《仓随势动》）
  const posHtml = v.posText ? `<span class="av-poslimit">📊 教材仓位：${esc(v.posText)}</span>` : '';
  // ⑥ 晋级率环境闸（C2 宽口径：≥30% 强势接力 / <10% 冰点接力，缺则不显示）
  const promoHtml = v.promo && v.promo.key !== 'unknown'
    ? `<span class="av-promo promo-${v.promo.key}">🔁 ${esc(v.promo.label)}${s.nextPromote != null ? '（' + Number(s.nextPromote).toFixed(1) + '%）' : ''}</span>`
    : '';
  // 徽章行：仓位口径 + 晋级率闸共用同一行，统一 gap，避免左右间距不对称
  const badgesHtml = (posHtml || promoHtml) ? `<div class="av-badges">${posHtml}${promoHtml}</div>` : '';
  // ⑤ 龙行刺上下文（2026-12-01 新增）：竞价三步验证 / 指数×题材四象限 / 情绪转折
  const lxsVerify = m.verify || v.verify;
  const lxsQuad = m.quadrant || v.quadrant;
  const lxsTurn = m.turn || v.turn;
  const lxsHtml = `
    ${lxsVerify && lxsVerify.ok ? `
      <div class="av-lxs ${lxsVerify.strong ? 'strong' : (lxsVerify.weak ? 'weak' : 'neutral')}">
        <b>🔎 竞价三步验证（龙行刺《1期第10课》）</b> ${esc(lxsVerify.text)}
        <br><small>${esc(lxsVerify.cite || '')}</small>
      </div>` : ''}
    ${lxsQuad && lxsQuad.ok ? `
      <div class="av-lxs ${lxsQuad.empty ? 'weak' : 'neutral'}">
        <b>🧭 指数×题材四象限（龙行刺《1期第3课》）</b> ${esc(lxsQuad.text)}
        ${m.index ? `<br><small>上证指数 ${esc(m.index.name || '')} ${m.index.changePct >= 0 ? '+' : ''}${m.index.changePct}%</small>` : ''}
      </div>` : (lxsQuad ? `<div class="av-lxs neutral"><b>🧭 指数×题材四象限</b> ${esc(lxsQuad.text)}</div>` : '')}
    ${lxsTurn && lxsTurn.hits && lxsTurn.hits.length ? `
      <div class="av-lxs neutral">
        <b>🔄 情绪转折（龙行刺《2期第1课》）</b> ${esc(lxsTurn.text)}
      </div>` : ''}`;
  
  verdictEl.innerHTML = `
    <div class="av-card lv-${v.level}">
      ${phaseBadge}
      <div class="av-head">
        <div class="av-title"><span class="av-badge lv-${v.level}">${esc(v.title)}</span>
          <span class="av-desc">${esc(v.desc)}</span></div>
        <div class="av-heat"><b>${v.heat != null ? v.heat : '—'}</b><small>${v.phase ? '周期分' : '情绪分'}</small></div>
      </div>
      <div class="av-metrics">
        <span><i>昨日涨停</i><b>${s.limitUp != null ? s.limitUp : '—'}</b></span>
        <span><i>炸板率</i><b>${s.brokenRate != null ? s.brokenRate + '%' : '—'}</b></span>
        <span><i>最高连板</i><b>${s.maxBoards != null ? s.maxBoards + ' 板' : '—'}</b></span>
        <span><i>连板家数</i><b>${s.multiBoards != null ? s.multiBoards : '—'}</b></span>
        <span><i>跌停</i><b>${s.limitDown != null ? s.limitDown : '—'}</b></span>
        <span><i>上涨/下跌</i><b>${(s.advCount == null || s.decCount == null) ? '—' : s.advCount + ' ↑ / ' + s.decCount + ' ↓'}</b></span>
        <span><i>竞价高开占比</i><b>${m.breadth != null ? m.breadth + '%' : '—'}</b></span>
        <span><i>S 级可挂单</i><b>${v.sCount != null ? v.sCount : '—'} / ${v.execCount != null ? v.execCount : '—'}</b></span>
        <span><i>A 级只观察</i><b>${v.watchCount != null ? v.watchCount : '—'}</b></span>
      </div>
      ${badgesHtml}
      ${emptyHtml}
      ${leadHtml}
      ${dirHtml}
      ${lxsHtml}
      ${v.notes.length ? `<ul class="av-notes">${v.notes.map(t => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}
      ${sectorHtml}
    </div>`;

  // 持仓竞价处置（优先级最高：先决定手上的票今天怎么处理）
  if (holdEl) {
    if (!r.holdings.length) holdEl.innerHTML = '';
    else holdEl.innerHTML = `
      <div class="section-head sub"><div><h3>持仓竞价处置</h3><p>先看手上的票竞价给的是溢价还是折价，再决定要不要开新仓</p></div></div>
      <div class="auction-hold-list">
        ${r.holdings.map(c => {
          const bad = c.ystatus === 'limit_up' && c.gap < 1;
          const good = c.gap >= 3;
          const level = bad ? 'sell' : good ? 'hold' : 'watch';
          const text = bad
            ? `昨日涨停今日竞价仅 ${c.gap.toFixed(2)}%，溢价消失 → 教材做法：竞价挂卖单（现价往下 5%-10% 挂，按开盘价成交）`
            : good
              ? `竞价高开 ${c.gap.toFixed(2)}%，溢价正常 → 持有，看开盘 5 分钟能否站稳均价线`
              : `竞价 ${c.gap.toFixed(2)}%，中性 → 开盘看承接，跌破 ${c.plan.stopLoss} 就走`;
          return `<div class="ah-row ${level}">
            <span class="ah-name">${c.name} <span class="code">${c.code}</span></span>
            <span class="ah-gap ${c.gap >= 0 ? 'up' : 'down'}">${c.gap >= 0 ? '+' : ''}${c.gap.toFixed(2)}%</span>
            <span class="ah-text">${esc(text)}</span>
            <span class="ah-tag">${bad ? '竞价减' : good ? '持有' : '观察'}</span>
          </div>`;
        }).join('')}
      </div>`;
  }

  // ── ① 可挂单（S 级）：只有这一块能下单 ─────────────────────────
  const picks = r.picks.filter(c => c.grade === 'S');
  picksEl.innerHTML = picks.length
    ? picks.slice(0, 8).map(auctionCard).join('')
    : '<div class="auction-empty">今天没有 S 级（≥82 分且昨日 ≥2 板）。按纪律空仓——A 级看下方「只看不做」，不挂单、不找替代品。</div>';

  // ── ② 只看不做（A 级）：不给挂单价、不给仓位 ───────────────────
  const watchEl = document.getElementById('auctionWatch');
  if (watchEl) {
    const w = (r.watch || []).filter(c => c.grade === 'A');
    watchEl.innerHTML = w.length
      ? w.slice(0, 12).map(auctionWatchRow).join('')
      : '<div class="aw-empty">今天没有 A 级高分票。没有就是没有，不下调标准去找。</div>';
  }

  // ── ③ 今日回避（B/C/D）：折叠一行，点开才看 ─────────────────────
  // 一字/封板票已单独在上一块展示（它们不是"该回避的垃圾票"，是"买不到的好票"），
  // 这里剔掉，避免同一只票在一个页面出现两遍、两种说法。
  renderAuctionOneWord(r);
  const rest = (r.blocked || r.drops || []).filter(c => !c.oneWord);
  const sumEl = document.getElementById('auctionBlockSummary');
  if (sumEl) sumEl.innerHTML = `③ 今日回避（B / C / D）<small>${rest.length} 只 · 点开看为什么，不看也不影响操作</small>`;
  dropsEl.innerHTML = rest.length ? `
    <table class="auction-table">
      <thead><tr><th>股票</th><th>竞价</th><th>高开</th><th>竞价额占比</th><th>昨日</th><th>评分</th><th>为什么不碰</th></tr></thead>
      <tbody>${rest.slice(0, 20).map(c => `
        <tr>
          <td><b>${c.name}</b> <small class="code">${c.code}</small></td>
          <td>${c.aucPrice}</td>
          <td class="${c.gap >= 0 ? 'up' : 'down'}">${c.gap >= 0 ? '+' : ''}${c.gap.toFixed(2)}%</td>
          <td>${c.amRatio != null ? c.amRatio.toFixed(1) + '%' : '—'}</td>
          <td>${c.ystatus === 'limit_up' ? (c.lbc > 1 ? c.lbc + '板' : '首板') : c.ystatus === 'broken' ? '炸板' : '—'}</td>
          <td><span class="ag-${c.grade}">${c.score}</span></td>
          <td class="ac-why">${esc((c.risks[0] || c.reasons[0] || '—'))}</td>
        </tr>`).join('')}</tbody>
    </table>` : '<div class="auction-empty">今日无回避项。</div>';

  // 顶部一句话结论条（一屏先看这一行）
  renderAuctionTriage(r);

  // 大白话总卡（在候选之前，先回答"今天能买什么"）
  renderAuctionPlain();

  // 微信群文案（9:25 竞价定稿后自动生成）
  renderAuctionWx(r);
}

/* ---- 微信群文案：一键复制 ---- */

function copyToClipboard(text) {
  const ok = () => showToast('已复制，去微信粘一下');
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(ok).catch(() => fallbackCopy(text, ok));
  } else {
    fallbackCopy(text, ok);
  }
}

function fallbackCopy(text, done) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.cssText = 'position:fixed;top:-1000px;left:-1000px;opacity:0';
  document.body.appendChild(ta);
  ta.select();
  ta.setSelectionRange(0, text.length);
  let ok = false;
  try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
  document.body.removeChild(ta);
  if (ok) done(); else showToast('复制失败，请手动选中文本复制');
}

/** 文案卡：9:25 定稿后自动跟着数据更新 */
function renderAuctionWx(r) {
  const host = document.getElementById('auctionWx');
  if (!host) return;
  if (!window.WX) { host.innerHTML = ''; return; }

  const ph = (r.meta && r.meta.phase) || {};
  const ready = ph.usable !== false;              // 9:15 前 / 竞价可撤单阶段不可用
  const out = WX.buildDaily(r, state.cycleResult, { now: new Date() });
  state.wxText = out.text;

  const isReplay = (r.meta && r.meta.mode) === 'replay';
  const status = ready
    ? `${out.stamp.slice(0, 5)} 定稿 · ${out.title}${isReplay ? '（复盘还原当日竞价）' : ''}`
    : `${ph.label || '盘前'}｜9:25 出结果后自动生成`;

  host.innerHTML = `
    <div class="wx-card ${ready ? '' : 'wx-wait'}">
      <div class="wx-head">
        <div>
          <h4>微信群文案 <span class="wx-tag">${ready ? '可直接复制' : '待 9:25 生成'}</span></h4>
          <p>${esc(status)}｜纯文本，粘到群里不会乱版</p>
        </div>
        <div class="wx-actions">
          <button class="mini-btn" id="wxCopyBrief">复制精简版</button>
          <button class="primary-btn" id="wxCopyFull">复制全文</button>
        </div>
      </div>
      <pre class="wx-pre" id="wxText">${esc(out.text)}</pre>
    </div>`;

  const full = out.text;
  const brief = WX.buildBrief(r, state.cycleResult, { now: new Date() });
  document.getElementById('wxCopyFull')?.addEventListener('click', () => copyToClipboard(full));
  document.getElementById('wxCopyBrief')?.addEventListener('click', () => copyToClipboard(brief));
  document.getElementById('wxText')?.addEventListener('click', () => copyToClipboard(full));
}

function switchTacticsTab(tab) {
  state.auctionTab = tab;
  document.querySelectorAll('#tacticsTabs .tab-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.tab === tab);
  });
  document.getElementById('tab-auction')?.classList.toggle('hidden', tab !== 'auction');
  document.getElementById('tab-screen')?.classList.toggle('hidden', tab !== 'screen');
  if (tab === 'auction' && !state.auctionResult && !state.auctionLoading && !state.auctionTried) loadAuction();
}

/* ============ 视图：复盘发布（群消息 / 公众号文章 / 合规） ============ */

/** 内容生成：数据未变就复用，避免覆盖用户改过的文本 */
function ensurePubContent(force) {
  if (!window.WX) return;
  const now = new Date();
  if (force || !state.pubGroup) {
    state.pubGroup = WX.buildDaily(state.auctionResult, state.cycleResult, { now }).text;
    state.pubGroupEdited = false;
  }
  if (force || !state.pubArticle) {
    state.pubArticle = WX.buildArticle(state.auctionResult, state.cycleResult, { now }).text;
    state.pubArticleEdited = false;
  }
}

function switchPubTab(tab) {
  state.pubTab = tab;
  document.querySelectorAll('#pubTabs .tab-btn').forEach(b =>
    b.classList.toggle('active', b.dataset.ptab === tab));
  ['group', 'article', 'rules'].forEach(k => {
    const el = document.getElementById('ptab-' + k);
    if (el) el.classList.toggle('hidden', k !== tab);
  });
}

/** 合规体检条 */
function renderPubCheck(kind) {
  const textEl = document.getElementById(kind === 'group' ? 'pubGroupText' : 'pubArticleText');
  const host = document.getElementById(kind === 'group' ? 'pubGroupCheck' : 'pubArticleCheck');
  if (!host || !textEl) return;
  if (!window.COMPLIANCE) { host.innerHTML = ''; return; }
  const text = textEl.value || '';
  const res = COMPLIANCE.check(text);
  const cls = res.total === 0 ? 'ok' : res.level === 'high' ? 'bad' : 'warn';
  const icon = cls === 'ok' ? '✅' : cls === 'bad' ? '⛔' : '⚠️';
  host.innerHTML = `
    <div class="pub-check ${cls}">
      <span class="pc-icon">${icon}</span>
      <span class="pc-main">${esc(COMPLIANCE.summary(res))}</span>
      ${res.hits.length ? `<span class="pc-words">${res.hits.slice(0, 8).map(h =>
        `<em class="lv-${h.level}">${esc(h.word)}×${h.count} → ${esc(h.fix)}</em>`).join('')}</span>` : ''}
      <span class="pc-len">${text.length} 字</span>
    </div>`;
}

/** 合规要点：把「为什么这么写」讲清楚 */
function renderPubRules() {
  const el = document.getElementById('ptab-rules');
  if (!el || el.dataset.done) return;
  el.dataset.done = '1';
  const rules = (window.COMPLIANCE && COMPLIANCE.RULES) || [];
  const lvName = { high: '必须改', mid: '建议改', low: '注意' };
  el.innerHTML = `
    <div class="pub-rules">
      <div class="pr-sec">
        <h4>一、为什么要有这一页</h4>
        <ul>
          <li><b>无资质荐股的风险</b>：未取得证券投资咨询业务资格，公开推荐个股、预测涨跌，可能触及《证券法》关于证券投资咨询业务须经核准的规定。</li>
          <li><b>不得作确定性判断</b>：不使用「必涨」「一定」「稳赚」「翻倍」这类表述，不对收益作任何承诺。</li>
          <li><b>不得诱导交易</b>：不代客理财、不带单喊单、不建收费群、不导流到私域卖课卖软件。</li>
          <li><b>必须提示风险</b>：每份公开发布的内容都要带风险提示，说明是个人记录、不构成投资建议。</li>
        </ul>
      </div>
      <div class="pr-sec">
        <h4>二、系统怎么帮你规避</h4>
        <ul>
          <li>模板句式层面：只写「观察点」「失效条件」「能否承接」，<b>不写买入价指令、不写目标价、不写推荐评级</b>。</li>
          <li>发布前自动扫描 ${rules.reduce((n, r) => n + r.words.length, 0)} 个高风险词，分三级：必须改 / 建议改 / 注意。</li>
          <li>「一键净化」把确定性表述换成条件式表述（例：必涨 → 需观察能否延续）。</li>
          <li>文章自带固定风险提示段：个人复盘记录、不构成投资建议、不具备业务资格、风险自担。</li>
        </ul>
      </div>
      <div class="pr-sec">
        <h4>三、高风险词清单</h4>
        <table class="basis-table">
          <thead><tr><th style="width:110px">问题类型</th><th style="width:70px">级别</th><th>典型用词</th><th style="width:130px">建议替换</th></tr></thead>
          <tbody>${rules.map(r => `<tr>
            <td><b>${r.type}</b></td>
            <td><span class="lv-tag lv-${r.level}">${lvName[r.level]}</span></td>
            <td class="bt-src">${r.words.join('、')}</td>
            <td>${r.fix}</td>
          </tr>`).join('')}</tbody>
        </table>
      </div>
      <div class="pr-sec">
        <h4>四、仍然需要你自己把关</h4>
        <ul>
          <li><b>事实准确性</b>：数据、个股名称、涨跌幅要自己核一遍，写错数字比说错话更容易被人抓住。</li>
          <li><b>不承诺、不辩解</b>：读者追问「能不能涨」时，回答方向也别说「我保证」。</li>
          <li><b>平台规则优先</b>：公众号、视频号、雪球等平台另有金融内容规范，以平台要求为准。</li>
          <li><b>个股只作案例</b>：涉及具体标的，尽量讲方法与盘面现象，不做买卖指令。</li>
        </ul>
      </div>
    </div>`;
}

function renderPublish() {
  ensurePubContent(false);
  const has = !!state.auctionResult;

  const timeEl = document.getElementById('pubTime');
  if (timeEl) {
    timeEl.textContent = has
      ? ((state.auctionResult.meta.dataTime || '—').slice(5, 16) + ' 数据')
      : '暂无竞价数据';
  }

  const g = document.getElementById('pubGroupText');
  const a = document.getElementById('pubArticleText');
  if (g && g.value !== (state.pubGroup || '')) g.value = state.pubGroup || '';
  if (a && a.value !== (state.pubArticle || '')) a.value = state.pubArticle || '';

  if (!has) {
    const tip = '还没有当日竞价数据。先去「战法辅助 → 9:25 竞价博弈」点「取当日竞价数据」，或点这里右上「重新生成」。';
    if (g) g.placeholder = tip;
    if (a) a.placeholder = tip;
  }

  renderPubCheck('group');
  renderPubCheck('article');
  renderPubRules();
  switchPubTab(state.pubTab || 'group');
}

/* ============ 视图：持仓分析 ============ */

function money(v) {
  if (v == null) return '—';
  return '¥' + Number(v).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function startHoldingTick() {
  if (state.holdTimer) return;
  const tick = async () => {
    if (state.activeView !== 'portfolio') return;
    const codes = (state.holdings || []).map(h => String(h.code)).filter(Boolean);
    if (!codes.length) return;
    try {
      const r = await fetch('api/quotes?codes=' + codes.join(',') + '&t=' + Date.now());
      const j = await r.json();
      if (!j.ok || !j.data) return;
      state.realtimeQuotes = Object.assign({}, state.realtimeQuotes || {}, j.data);
      runPortfolio();
      ensureTStats(codes);
      renderPortfolio();
      const t = document.getElementById('myHoldTime');
      if (t) t.textContent = '实时 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false });
    } catch (e) { /* 行情取不到就保持上一帧，不弹错 */ }
  };
  state.holdTimer = setInterval(tick, 30000);
  tick();
}

function stopHoldingTick() {
  if (state.holdTimer) { clearInterval(state.holdTimer); state.holdTimer = null; }
}

/** 从字符串里取第一个价格数字（"13.91~13.69" 取 13.91） */
function pickNum(s) {
  const clean = String(s == null ? '' : s).replace(/\d{1,2}:\d{2}(:\d{2})?/g, ' ');
  const m = clean.match(/\d+(\.\d+)?/);
  return m ? Number(m[0]) : null;
}

/**
 * 盘中实时监控条：把执行单的条件单逐条对照现价，盘中每 30 秒重算一次。
 * 只做"到价 / 还差几个点"的客观提示，不预判方向。
 */
function renderLiveBoard(x) {
  const ep = x && x.executionPlan;
  if (!ep || !ep.orders || !ep.orders.length) return '';
  const p = x.price;
  const rows = ep.orders.map(o => {
    const px = pickNum(o.price);
    const t = String(o.trigger || '');
    const down = /跌破|低开|跌到|下行|破位|低于/.test(t);
    const up = /上涨|冲高|涨到|高开|涨破|封板|回封|高于/.test(t);
    const hit = (px != null && p != null)
      ? (down ? p <= px : (up ? p >= px : false))
      : false;
    const diff = (px != null && p != null) ? (p / px - 1) * 100 : null;
    const st = hit ? '<span class="lv-hit">已到价</span>'
      : (diff != null ? '<span class="lv-wait">' + (down ? '高于 ' : '还差 ') + Math.abs(diff).toFixed(1) + '%</span>'
        : '<span class="lv-wait">按时点执行</span>');
    return '<div class="lv-row"><span class="lv-id">' + o.id + '</span>'
      + '<span class="lv-tr">' + o.trigger + '</span>'
      + '<span class="lv-px">' + o.price + '</span>'
      + '<span class="lv-sh">' + o.shares + '</span>' + st + '</div>';
  }).join('');
  return '<div class="live-board"><div class="lv-head">盘中实时监控'
    + '<small>现价 ' + (p != null ? p : '待行情') + '｜每 30 秒刷新，到价就该动手</small></div>'
    + rows
    + (x.cost != null ? '<div class="lv-foot">补仓：只回踩 ' + (Math.round(x.cost * 0.965 * 100) / 100)
      + ' 附近且不破止损时补 ≤1/4 仓；做T：按下方「做T价位」先卖后买、当日接回；破止损不补、不摊薄。</div>' : '')
    + '</div>';
}

/**
 * 做T胜率：拉 /api/tstats，按已积累的分时回放出各口径胜率，挑胜率最高的口径给今日价位。
 * 60 秒节流；胜率每天收盘后随分时样本增加而变化。
 */
async function ensureTStats(codes) {
  const list = (codes || []).filter(Boolean);
  if (!list.length) return;
  const now = Date.now();
  const todo = list.filter(c => {
    const s = state.tstats[c];
    return !s || now - s.at > 60000;
  });
  if (!todo.length) return;
  await Promise.all(todo.map(async c => {
    try {
      const r = await fetch('api/tstats?code=' + c + '&t=' + Date.now());
      const j = await r.json();
      if (j.ok && j.data) state.tstats[c] = { data: j.data, at: Date.now() };
    } catch (e) { /* 拿不到就保留上一轮 */ }
  }));
  if (state.activeView === 'portfolio') renderPortfolio();
}

function renderTWin(x) {
  const s = (state.tstats || {})[x.code];
  if (!s) return '<div class="twin"><div class="tw-head">做T · 按胜率 <small>计算中…</small></div></div>';
  const d = s.data;
  const t = d.today || {};
  const best = d.best || null;
  const p = x.price;
  let sig = '等数据';
  if (t.sellLevel != null && t.buyLevel != null && p != null) {
    if (d.bestId === 'T2') {
      sig = p <= t.buyLevel ? '现在可先买 1/3（' + t.buyLevel + '），冲到 ' + t.sellLevel + ' 卖出同等股数'
        : (p >= t.sellLevel ? '已到卖点，把先前补的 1/3 卖掉' : '等回踩 ' + t.buyLevel + ' 或冲 ' + t.sellLevel);
    } else {
      sig = p >= t.sellLevel ? '现在先卖 1/3，回落到 ' + t.buyLevel + ' 接回'
        : (p <= t.buyLevel ? '已到接回价 ' + t.buyLevel + '，把 1/3 接回来' : '等冲 ' + t.sellLevel + ' 再卖，不追');
    }
  }
  const rate = best
    ? best.winRate + '%（' + best.rounds + ' 笔 / ' + best.wins + ' 胜）'
    : '样本不足，暂用教材默认';
  const rank = (d.tactics || []).map(v => v.name + ' ' + v.winRate + '%（' + v.rounds + ' 笔）').join('｜');
  return '<div class="twin">'
    + '<div class="tw-head">做T · 按胜率 <small>' + (d.days || 0) + ' 个交易日样本' + (d.sampleOk ? '，胜率已生效' : '，不足 5 天仅供参考') + '</small></div>'
    + '<div class="tw-row"><span class="tw-k">采用口径</span><b>' + (best ? best.name : '默认：开盘 +2% 卖 1/3，回落 1.5% 接回（先卖后买）') + '</b><span class="tw-rate">' + (best ? '胜率 ' + rate : rate) + '</span></div>'
    + (t.sellLevel != null ? '<div class="tw-row"><span class="tw-k">今日价位</span>卖 ' + t.sellLevel + ' / 接回 ' + t.buyLevel + '（' + (t.mode || '') + '）</div>' : '')
    + '<div class="tw-act">' + sig + '</div>'
    + (rank ? '<div class="tw-rank">' + (d.sampleOk ? '各口径胜率：' : '样本回放（天数不足，不作依据）：') + rank + '</div>' : '')
    + '</div>';
}

function renderPortfolio() {
  const r = state.portfolioResult;
  const sumEl = document.getElementById('portfolioSummary');
  const listEl = document.getElementById('portfolioList');
  if (!listEl) return;
  if (!r) { listEl.innerHTML = '<div class="empty-portfolio">持仓分析数据未就绪</div>'; return; }

  const tip = document.getElementById('stageHoldTip');
  if (tip) {
    const n = r.rows.length;
    tip.innerHTML = n
      ? '<b>已录入 ' + n + ' 只真实持仓。</b>盘中每 30 秒对照一次现价：条件单到价就提示「已到价」，补仓 / 做T / 减半 / 清仓都在卡片里；卖光后点「已清仓」才移除。T+1 下今天新买的票明天才能卖。'
      : '<b>还没录入你自己的持仓。</b>点右上「+ 录入我的持仓」，填代码、股数、成本价，盘中就按这只票实时给动作。';
  }

  if (!sumEl) return;
  const timeEl = document.getElementById('myHoldTime');
  if (timeEl && (!timeEl.textContent || timeEl.textContent === '—')) {
    timeEl.textContent = '实时 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false });
  }

  const s = r.summary;
  // 没有行情就不要摆出 ¥0.00 / +0%：那看起来像真数据，其实是「没取到」。
  const pricedCount = s.pricedCount != null ? s.pricedCount : r.rows.filter(x => x.price != null).length;
  const totalCount = s.holdingCount != null ? s.holdingCount : r.rows.length;
  const noQuote = totalCount > 0 && pricedCount === 0;
  const partQuote = pricedCount > 0 && pricedCount < totalCount;
  const pendingTxt = noQuote ? '待行情' : '—';
  const pnlCls = s.totalProfit == null ? '' : (s.totalProfit >= 0 ? 'up' : 'down');
  const pctCls = s.totalProfitPct == null ? '' : (s.totalProfitPct >= 0 ? 'up' : 'down');
  sumEl.innerHTML = `
    <div class="ps-card"><div class="lbl">持仓市值</div><div class="val">${s.totalMarketValue != null ? money(s.totalMarketValue) : pendingTxt}</div></div>
    <div class="ps-card"><div class="lbl">持仓成本</div><div class="val">${money(s.totalCost)}</div></div>
    <div class="ps-card"><div class="lbl">累计盈亏</div><div class="val ${pnlCls}">${s.totalProfit != null ? money(s.totalProfit) : pendingTxt}</div></div>
    <div class="ps-card"><div class="lbl">盈亏比例</div><div class="val ${pctCls}">${s.totalProfitPct != null ? (s.totalProfitPct >= 0 ? '+' : '') + s.totalProfitPct + '%' : pendingTxt}</div></div>
    <div class="ps-card"><div class="lbl">最大持仓占比 / 更新时间</div><div class="val small">${s.maxPositionPct != null ? round1(s.maxPositionPct) + '%' : '—'} <span style="font-size:11px;color:var(--muted)">${r.meta.updatedAt}</span></div></div>
  `;
  if (noQuote || partQuote) {
    sumEl.innerHTML += `<div class="ps-note">${noQuote
      ? `这只票的现价还没取到（行情覆盖 ${pricedCount}/${totalCount}），所以市值、盈亏先显示「待行情」，不拿 0 元糊弄你。`
      : `行情只覆盖了 ${pricedCount}/${totalCount} 只，缺价的票不参与市值/盈亏汇总。`} 确认「启动工作台.bat」在跑后点右上「立即刷新」。</div>`;
  }
  listEl.innerHTML = r.rows.length ? r.rows.map(x => {
    const rec = x.recommendation;
    const pnl = x.profit != null ? `${x.profit >= 0 ? '+' : ''}${money(x.profit)}` : '—';
    const pnlCls = x.profit == null ? '' : (x.profit >= 0 ? 'up' : 'down');
    const chgHtml = x.changePct != null
      ? `<span class="${x.changePct >= 0 ? 'up' : 'down'}">${x.changePct >= 0 ? '+' : ''}${x.changePct}%</span>`
      : '<span style="color:var(--muted)">行情待取</span>';
    return `
    <div class="holding-card">
      ${renderRealtimeAction(x)}
      <div class="hc-head">
        <div>
          <h4>${x.name} <span class="code">${x.code} · ${x.note ? x.note : '持仓'}</span></h4>
          <div class="code">现价 ${x.price != null ? x.price + ' 元' : '—'} ${chgHtml}</div>
        </div>
        <div class="hc-actions"><button data-edit="${x.code}">编辑</button><button class="hc-clear" data-clear="${x.code}">已清仓</button></div>
      </div>
      ${renderLiveBoard(x)}
      ${renderTWin(x)}
      <div class="hc-metrics">
        <div class="hm"><span class="lbl">持仓数量</span><span class="val">${x.quantity != null ? x.quantity.toLocaleString('zh-CN') + ' 股' : '未录入'}</span></div>
        <div class="hm"><span class="lbl">成本价 / 现价</span><span class="val small">${x.cost != null ? x.cost : '—'} / ${x.price != null ? x.price : '—'}</span></div>
        <div class="hm"><span class="lbl">市值</span><span class="val small">${money(x.marketValue)}</span></div>
        <div class="hm"><span class="lbl">盈亏 / 比例</span><span class="val small ${pnlCls}">${pnl} ${x.profitPct != null ? '(' + (x.profitPct >= 0 ? '+' : '') + x.profitPct + '%)' : ''}</span></div>
      </div>
      <div class="hc-advice">
        <div class="advice-badge ${rec.level}">${rec.action}<small>风险 ${x.riskLevel}/4</small></div>
      </div>
      <details class="hc-fold">
        <summary>建议依据 / 复盘 / 龙虎榜</summary>
        <div class="advice-body">
          <h5>建议依据</h5>
          <ul>${rec.reasons.map(t => `<li>${t}</li>`).join('')}</ul>
          ${rec.riskNotes.length ? `<h5 class="risk-title">风险提示</h5><ul class="risk">${rec.riskNotes.map(t => `<li>${t}</li>`).join('')}</ul>` : ''}
          <div class="advice-time">依据行情更新时间：${rec.updatedAt}｜持仓占比 ${x.positionPct != null ? x.positionPct + '%' : '—'}｜${rec.disclaimer}</div>
        </div>
        ${renderHoldingReview(x)}
        ${renderTobBlock(x)}
      </details>
      ${renderExecutionPlan(x.executionPlan, x.code)}
    </div>`;
  }).join('') : '<div class="empty-portfolio">暂无记录，点击右上角「+ 录入昨天买入」开始</div>';

  listEl.querySelectorAll('[data-edit]').forEach(btn => {
    btn.addEventListener('click', () => openHoldingModal(btn.dataset.edit));
  });
  listEl.querySelectorAll('[data-clear]').forEach(btn => {
    btn.addEventListener('click', () => clearHolding(btn.dataset.clear));
  });
  if (r.rows.length) ensureTStats(r.rows.map(x => String(x.code)));
  listEl.querySelectorAll('[data-eptoggle]').forEach(btn => {
    btn.addEventListener('click', () => {
      const code = btn.dataset.eptoggle;
      state.execCollapsed[code] = !state.execCollapsed[code];
      render();
    });
  });
}

/** 短期持有天数（自然日，用于 2~3 天不长涨就走的时间止损） */
function daysHeldOf(code) {
  const h = (state.holdings || []).find(v => v.code === code);
  if (!h || !h.addedAt) return null;
  const a = new Date(h.addedAt);
  if (isNaN(a.getTime())) return null;
  // 基准日取「今天」与「快照交易日」里较晚的那个：
  // 本项目的 market-snapshot.json 是固定日期的历史快照（如 11-23），
  // 直接拿它当基准，会把今天刚买的票算成 0 天甚至负数。
  const today = new Date();
  const snapStr = state.snapshot && state.snapshot.meta && state.snapshot.meta.tradeDate;
  const snapD = snapStr ? new Date(snapStr) : null;
  const base = (snapD && !isNaN(snapD.getTime()) && snapD > today) ? snapD : today;
  const d = Math.floor((base - a) / 86400000);
  return d < 0 ? 0 : d + 1;   // 当天算第 1 天
}

/**
 * 渲染「龙虎榜结构 + 做T价位 + 时间止损」区块。
 * 龙虎榜按教材《龙虎榜游资掘金》五条检查；做T价位按《做t》课程规则。
 */
function renderTobBlock(x) {
  if (!window.TOB) return '';
  const snap = state.snapshot || {};
  const stock = (snap.stocks || []).find(s => s.code === x.code);
  const kline = (stock && stock.kline) || (x.kline || []);
  const quote = (state.realtimeQuotes || {})[x.code] || {};
  const limitUp = quote.limitUp || (x.price ? Math.round(x.price * 1.1 * 100) / 100 : null);

  const tplan = kline.length >= 6
    ? TOB.buildTPlan({ price: x.price, cost: x.cost, qty: x.quantity, kline, limitUp })
    : null;

  const rowForStop = Object.assign({}, x, {
    holding: { daysHeld: daysHeldOf(x.code) },
    validCount: (x.validTactics || []).length,
  });
  const stop = TOB.timeStopCheck(rowForStop);

  const lhb = (state.lhb || {})[x.code];
  const lhbSum = TOB.lhbSummary(lhb);

  const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const pr = v => (v == null ? '—' : Number(v).toFixed(2));

  /* --- 龙虎榜结构 --- */
  let lhbHtml = '';
  if (lhbSum) {
    lhbHtml = `
      <div class="tob-card">
        <div class="tob-head"><h5>🏛 龙虎榜结构 <small>教材《龙虎榜游资掘金》五条</small></h5>
          <span class="tob-tag ${lhbSum.tone}">${lhbSum.passed != null ? lhbSum.passed + '/5 通过' : '—'}</span></div>
        <div class="tob-verdict ${lhbSum.tone}">${esc(lhbSum.text)}</div>
        <div class="tob-sub">${esc(lhbSum.detail || '')}</div>
        ${lhb && lhb.listed ? `
        <div class="lhb-grid">
          <div class="lhb-col">
            <div class="lhb-title">买入席位（合计 ${lhb.buySum} 亿）</div>
            ${(lhb.buys || []).map(s => `<div class="lhb-row"><span>${esc(s.name.replace(/证券.*$/, ''))}</span><em class="seat-${s.tag}">${esc(s.tagName.split('（')[0])}</em><b>${s.buy.toFixed(0)}万</b></div>`).join('')}
          </div>
          <div class="lhb-col">
            <div class="lhb-title">卖出席位（合计 ${lhb.sellSum} 亿）</div>
            ${(lhb.sells || []).map(s => `<div class="lhb-row"><span>${esc(s.name.replace(/证券.*$/, ''))}</span><em class="seat-${s.tag}">${esc(s.tagName.split('（')[0])}</em><b>${s.sell.toFixed(0)}万</b></div>`).join('')}
          </div>
        </div>
        <div class="lhb-checks">
          ${(lhb.checks || []).map(c => `<div class="lhb-check ${c.pass ? 'ok' : 'bad'}">
            <span>${c.pass ? '✅' : '❌'} ${esc(c.name)}</span><em>${esc(c.detail)}</em></div>`).join('')}
        </div>` : `<div class="tob-sub">${esc((lhb && lhb.message) || '')}</div>`}
      </div>`;
  }

  /* --- 做T价位表 --- */
  let tobHtml = '';
  if (tplan) {
    tobHtml = `
      <div class="tob-card">
        <div class="tob-head"><h5>🔁 次日做T价位 <small>教材《做t》03/04 讲</small></h5>
          <span class="tob-tag ${tplan.tradable ? 'good' : 'warn'}">${tplan.tradable ? '股性够T' : 'T空间不足'}</span></div>
        <div class="tob-sub">当日均价 ${pr(tplan.vwap)}｜收盘乖离 ${tplan.deviation != null ? (tplan.deviation >= 0 ? '+' : '') + tplan.deviation + '%' : '—'}｜振幅 ${tplan.amplitude != null ? tplan.amplitude + '%' : '—'}｜5日线 ${pr(tplan.ma5)}</div>
        <div class="tob-note">${esc(tplan.tradableNote)}</div>
        ${tplan.deviationNote ? `<div class="tob-note warn">${esc(tplan.deviationNote)}</div>` : ''}
        ${tplan.ma5Above ? `<div class="tob-note">5 日线 ${pr(tplan.ma5)} 在现价上方，属压力位，不能当买回点；只有站回 5 日线才算转强。</div>` : ''}
        <div class="tob-tables">
          <div>
            <div class="tob-tb-title sell">卖出档（先卖后买）</div>
            ${tplan.sells.filter(s => s.price != null).map(s => `
              <div class="tob-tb-row">
                <span class="tt-name">${esc(s.tag)}</span>
                <b class="tt-price">${pr(s.price)}</b>
                <span class="tt-act">${esc(s.action)}</span>
              </div>`).join('')}
          </div>
          <div>
            <div class="tob-tb-title buy">买回档</div>
            ${tplan.buys.filter(s => s.price != null).map(s => `
              <div class="tob-tb-row">
                <span class="tt-name">${esc(s.tag)}</span>
                <b class="tt-price">${pr(s.price)}</b>
                <span class="tt-act">${esc(s.action)}</span>
              </div>`).join('')}
          </div>
        </div>
        <div class="tob-cite">规则出处：${tplan.sells.map(s => esc(s.tag)).join(' / ')}。${esc(tplan.disclaimer)}</div>
      </div>`;
  }

  /* --- 时间止损 --- */
  const stopHtml = `
    <div class="tob-stop ${stop.level}">
      <b>⏱ 短线时间止损</b>
      <span>${esc(stop.text)}</span>
      ${stop.rule ? `<em>规则：${esc(stop.rule)}</em>` : ''}
    </div>`;

  return `<div class="tob-wrap">${stopHtml}${lhbHtml}${tobHtml}</div>`;
}

/** 渲染次日(T+1)操作执行单 */
/**
 * 渲染「实时操作指令」卡片：结合当前时间 + 实时行情，套教材盘中时间硬规则，
 * 实时给出"现在这一刻该做什么"。放在持仓卡最顶部，最醒目。
 */
function renderRealtimeAction(x) {
  const ra = x.realtimeAction;
  if (!ra) return '';
  const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const cls = ra.level === 'good' ? 'ra-good' : ra.level === 'warn' ? 'ra-warn' : ra.level === 'danger' ? 'ra-danger' : 'ra-neutral';
  const lines = (ra.lines || []).map(l => '<li>' + esc(l) + '</li>').join('');
  const t1 = x.isTodayT1 ? '<span class="ra-t1">T+1 今日不可卖</span>' : '';
  return `
    <div class="realtime-action ${cls}">
      <div class="ra-head">
        <div class="ra-title">⚡ 实时指令 <small>${esc(ra.phaseLabel)} · 数据时间 ${esc(ra.now ? ra.now.toLocaleTimeString('zh-CN', { hour12: false }) : '')}</small></div>
        <div class="ra-action">${esc(ra.action)} ${t1}</div>
      </div>
      <ul class="ra-lines">${lines}</ul>
    </div>`;
}

/**
 * 渲染「持仓复盘」卡片：回顾今天这笔买入的操作质量，点出明天核心矛盾。
 * 放在建议依据之前，与下方「次日执行单」形成「今日复盘 → 明日计划」闭环。
 * 注意：函数名不要与早盘925的 renderTodayReview() 冲突，否则后者被覆盖导致刷新报错。
 */
function renderHoldingReview(x) {
  if (!x || !x.todayReview) return '';
  const rv = x.todayReview;
  if (!rv) return '';
  const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const tone = rv.verdict.level === 'good' ? 'good' : rv.verdict.level === 'warn' ? 'warn' : 'neutral';
  const checks = (rv.checks || []).map(c => {
    const mark = c.ok === true ? '<span class="tr-ok">✓</span>'
      : c.ok === false ? '<span class="tr-bad">✗</span>'
      : '<span class="tr-neutral">·</span>';
    return '<li class="' + (c.ok === true ? 'tr-good' : c.ok === false ? 'tr-warn' : '') + '">' + mark + esc(c.text) + '</li>';
  }).join('');
  return `
    <div class="today-review tr-${tone}">
      <div class="tr-head">
        <div class="tr-title">📋 今日复盘 <small>回顾这笔买入的操作质量</small></div>
        <div class="tr-verdict tr-v-${tone}">${esc(rv.verdict.text)}</div>
      </div>
      <ul class="tr-checks">${checks}</ul>
      <div class="tr-tomorrow"><b>明日怎么做：</b>${esc(rv.tomorrow)}</div>
    </div>`;
}

function renderExecutionPlan(ep, code) {
  if (!ep) return '';
  const collapsed = !!state.execCollapsed[code];
  const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const body = collapsed ? '' : `
    <div class="ep-sec">
      <div class="ep-sec-title">① 关键价位 <span>主板 ±10% 推算，除权除息日以交易所为准</span></div>
      <div class="ep-prices">${ep.prices.map(p => `
        <div class="ep-price tone-${p.tone}"><div class="ep-p-label">${esc(p.label)}</div>
          <div class="ep-p-value">${esc(p.value)}</div><div class="ep-p-note">${esc(p.note)}</div></div>`).join('')}</div>
    </div>
    <div class="ep-sec">
      <div class="ep-sec-title">② 分时执行时间轴 <span>硬阈值已标 ■，按顺序触发、不事后放宽</span></div>
      <div class="ep-timeline">${ep.timeline.map(t => `
        <div class="ep-tl level-${t.level}">
          <div class="ep-tl-time">${esc(t.time)}<small>${esc(t.phase)}</small></div>
          <div class="ep-tl-main"><div class="ep-tl-cond"><b>触发</b>${esc(t.condition)}</div>
            <div class="ep-tl-act"><b>动作</b>${esc(t.action)}</div></div>
        </div>`).join('')}</div>
    </div>
    <div class="ep-sec">
      <div class="ep-sec-title">③ 情景分支 <span>明确"什么情况下不减仓"</span></div>
      <div class="ep-branches">${ep.branches.map(b => `
        <div class="ep-branch level-${b.level}"><div class="ep-b-title">${esc(b.scenario)}</div>
          <div class="ep-b-row"><span>条件</span>${esc(b.condition)}</div>
          <div class="ep-b-row"><span>动作</span>${esc(b.action)}</div></div>`).join('')}</div>
    </div>
    <div class="ep-sec">
      <div class="ep-sec-title">④ 可照抄的条件单 <span>股数按 100 股整手向下取整</span></div>
      <table class="ep-orders"><thead><tr><th>单号</th><th>触发条件</th><th>委托价</th><th>股数</th><th>说明</th></tr></thead>
        <tbody>${ep.orders.map(o => `<tr><td>${esc(o.id)}</td><td>${esc(o.trigger)}</td><td>${esc(o.price)}</td><td class="ep-o-sh">${esc(o.shares)}</td><td>${esc(o.note)}</td></tr>`).join('')}</tbody></table>
    </div>
    <div class="ep-sec">
      <div class="ep-sec-title">⑤ 执行前复核</div>
      <ul class="ep-check">${ep.checklist.map(c => `<li>${esc(c)}</li>`).join('')}</ul>
      <div class="ep-disc">${esc(ep.disclaimer)}</div>
    </div>`;
  return `
    <div class="exec-plan">
      <div class="ep-head" data-eptoggle="${esc(code)}">
        <div class="ep-head-l"><span class="ep-badge">执行单</span><b>${esc(ep.meta.title)}</b>
          <span class="ep-based">${esc(ep.meta.basedOn)}</span></div>
        <div class="ep-head-r"><span class="ep-limit">涨停 ${esc(ep.meta.limitUp)} / 跌停 ${esc(ep.meta.limitDown)}</span>
          <span class="ep-toggle">${collapsed ? '展开 ▼' : '收起 ▲'}</span></div>
      </div>
      <div class="ep-meta">建议动作 <b>${esc(ep.meta.action)}</b>｜数据时间 ${esc(ep.meta.quoteTime)}｜${esc(ep.meta.isLimitUp ? '今日涨停，次日核心是能否连板' : '今日非涨停，按趋势与止损管理')}</div>
      ${body}
    </div>`;
}

function round1(v) { return v == null ? '—' : Number(v).toFixed(1); }

function setupPortfolioEvents() {
  document.getElementById('addHoldingBtn')?.addEventListener('click', () => openHoldingModal(null));
  document.getElementById('holdingModalClose')?.addEventListener('click', closeHoldingModal);
  document.getElementById('holdingSave')?.addEventListener('click', saveHoldingFromModal);
  document.getElementById('holdingDelete')?.addEventListener('click', deleteCurrentHolding);
  document.getElementById('holdingModal')?.addEventListener('click', e => {
    if (e.target.id === 'holdingModal') closeHoldingModal();
  });
}

function openHoldingModal(code) {
  const h = code ? state.holdings.find(x => x.code === code) : null;
  state.editingHoldingCode = code;
  document.getElementById('holdingModalTitle').textContent = h ? '编辑我的持仓' : '录入我的持仓';
  document.getElementById('hfCode').value = h ? h.code : '';
  document.getElementById('hfName').value = h ? (h.name || '') : '';
  document.getElementById('hfQty').value = h && h.quantity != null ? h.quantity : '';
  document.getElementById('hfCost').value = h ? h.cost : '';
  document.getElementById('hfNote').value = h ? (h.note || '') : '';
  document.getElementById('hfCode').disabled = !!h;
  document.getElementById('holdingDelete').style.display = h ? '' : 'none';
  document.getElementById('holdingModal').classList.add('show');
}

function closeHoldingModal() {
  document.getElementById('holdingModal').classList.remove('show');
  state.editingHoldingCode = null;
}

function saveHoldingFromModal() {
  const code = (document.getElementById('hfCode').value || '').trim();
  const name = (document.getElementById('hfName').value || '').trim();
  const qtyRaw = document.getElementById('hfQty').value;
  const costRaw = document.getElementById('hfCost').value;
  const note = (document.getElementById('hfNote').value || '').trim();
  if (!/^\d{6}$/.test(code)) { showToast('请输入 6 位股票代码'); return; }
  const cost = Number(costRaw);
  if (!costRaw || !isFinite(cost) || cost <= 0) { showToast('请输入有效的成本价'); return; }
  const qty = qtyRaw === '' ? null : Number(qtyRaw);
  if (qty != null && (!isFinite(qty) || qty < 0)) { showToast('持仓数量无效'); return; }

  // 自动识别名称
  const found = (state.snapshot.stocks || []).find(s => s.code === code);
  const finalName = name || (found ? found.name : code);

  if (state.editingHoldingCode) {
    const h = state.holdings.find(x => x.code === state.editingHoldingCode);
    if (h) Object.assign(h, { name: finalName, quantity: qty, cost, note });
  } else {
    if (state.holdings.some(x => x.code === code)) { showToast('该股票已在持仓中，请直接编辑'); return; }
    state.holdings.push({ code, name: finalName, quantity: qty, cost, note, addedAt: new Date().toISOString().slice(0, 10) });
  }
  PORTFOLIO.saveHoldings(state.holdings);
  closeHoldingModal();
  runPortfolio();
  render();
  showToast('持仓已保存');
}

function clearHolding(code) {
  const h = (state.holdings || []).find(x => String(x.code) === String(code));
  if (!h) return;
  const ok = window.confirm('确认「' + (h.name || code) + '」已经全部卖出（清仓）？\n确认后这只票才从持仓表移除，盘中不再提示补仓 / 做T / 卖出。');
  if (!ok) return;
  state.holdings = state.holdings.filter(x => String(x.code) !== String(code));
  PORTFOLIO.saveHoldings(state.holdings);
  runPortfolio();
  render();
  showToast((h.name || code) + ' 已按清仓移除');
}

function deleteCurrentHolding() {
  const code = state.editingHoldingCode;
  if (!code) return;
  state.holdings = state.holdings.filter(x => x.code !== code);
  PORTFOLIO.saveHoldings(state.holdings);
  closeHoldingModal();
  runPortfolio();
  render();
  showToast('持仓已删除');
}

/* ============ 实盘跟踪（后台采集器记账） ============ */

async function loadLive(force) {
  if (state.liveLoading) return;
  if (state.live && !force) return;
  state.liveLoading = true;
  try {
    const r = await fetch('/api/live');
    const j = await r.json();
    if (j.ok) { state.live = j.data; state.liveError = null; }
    else state.liveError = j.error || '读取失败';
  } catch (e) {
    state.liveError = e.message;
  } finally {
    state.liveLoading = false;
    renderLive();
    if (state.activeView === 'today') {
      renderTodayReview();
      // 复盘要用「9:25 已选出的票」的现价，日志到了再补取一次（只补一次，避免循环）
      if (state.today.result && !state.today.quoteMerged) {
        state.today.quoteMerged = true;
        loadTodayQuotes().then(() => { if (state.activeView === 'today') renderToday(); });
      }
    }
  }
}

function renderLive() {
  const host = document.getElementById('liveBody');
  if (!host) return;
  if (!state.live) {
    if (!state.liveLoading) loadLive();
    host.innerHTML = '<div class="lv-loading">正在读取实盘日志…' +
      (state.liveError ? '<br><span class="down">' + state.liveError + '</span>' : '') + '</div>';
    return;
  }
  const d = state.live;
  // 采集器状态：status.json 的心跳 + 进程是否真在（后端用 tasklist 查过）
  const st = Object.assign({}, d.status || {});
  if (d.collector && d.collector.pid && d.collector.running === false) {
    st.lastHeartbeat = null;   // 进程已退出，别显示成"在跑"
  }
  if (typeof LIVE !== 'undefined') {
    LIVE.render(host, {
      status: st,
      signals: d.signals || [],
      results: d.results || [],
      base: t1Base(),
      onRefresh: () => loadLive(true)
    });
  }
  const t = document.getElementById('liveTime');
  if (t) {
    const n = (d.signals || []).length;
    t.textContent = n ? ('已记 ' + n + ' 个交易日 · ' + (d.time || '')) : '还没有记录';
  }
}

/* ============ 尾盘扫板（14:00 后） ============ */

async function loadTailboard() {
  if (state.tail.loading) return;
  state.tail.loading = true;
  state.tail.lastLoad = Date.now();
  try {
    // 首选 /api/tailboard（15 秒缓存，跟得上封板动作）；
    // 老版本服务没有这个路由，退回 /api/pool —— 两者同形状，适配器只写一份
    let raw = null;
    try {
      const r = await fetch('/api/tailboard?t=' + Date.now());
      const j = await r.json();
      if (j.ok && j.data) raw = j.data;
    } catch (e) { /* 走下面的退回分支 */ }
    if (!raw) {
      const r2 = await fetch('/api/pool?t=' + Date.now());
      const j2 = await r2.json();
      if (j2.ok && j2.data) raw = j2.data;
      else throw new Error(j2.error || '读取失败');
    }
    state.tail.data = window.TB ? TB.fromPool(raw) : raw;
    state.tail.error = null;
  } catch (e) {
    state.tail.error = e.message;
  } finally {
    state.tail.loading = false;
    if (state.activeView === 'tailboard') renderTailboard();
    renderTailDot();
  }
}

function renderTailboard() {
  const host = document.getElementById('tailBody');
  if (!host) return;
  renderTopStrategy('pm');
  if (typeof TB === 'undefined') {
    host.innerHTML = '<div class="tb-loading">尾盘扫板模块没加载（js/tailboard.js 404）</div>';
    return;
  }
  if (!state.tail.data) {
    if (!state.tail.loading) loadTailboard();
    host.innerHTML = '<div class="tb-loading">正在取涨停池与炸板池…' +
      (state.tail.error ? '<br><span class="down">' + state.tail.error + '</span>' : '') + '</div>';
    return;
  }
  state.tail.phKey = TB.phase(new Date()).key;
  TB.render(host, state.tail.data, new Date(), { onRefresh: () => loadTailboard(true) });
}

function renderTailDot() {
  const el = document.getElementById('tailDot');
  if (!el || !window.TB || !state.tail.data) return;
  const a = TB.analyze(state.tail.data, new Date());
  // 只有真买点窗口（14:00 后）才点灯；早盘预览不点，免得误以为随时能买
  const live = a.phase.key === 'scan' || a.phase.key === 'half' || a.phase.key === 'late';
  el.className = 'nav-dot' + (live && a.cnt.scan > 0 ? ' on' : '');
  el.textContent = live && a.cnt.scan > 0 ? String(a.cnt.scan) : '';
}

/* ============ 小冰实盘 · 模拟交易 ============ */

/** 取当日模拟账户（后端账本） */
async function loadPapersim(force) {
  if (state.papersim.loading) return;
  state.papersim.loading = true;
  state.papersim.lastLoad = Date.now();
  try {
    const r = await fetch('/api/papersim?t=' + Date.now());
    const j = await r.json();
    if (!j.ok) throw new Error(j.error || '读取失败');
    state.papersim.data = j.data || null;
    state.papersim.error = null;
    // 顺手取持仓现价，算浮盈浮亏
    const codes = ((state.papersim.data && state.papersim.data.positions) || [])
      .filter(p => !p.sold).map(p => p.code).join(',');
    if (codes) {
      try {
        const qr = await fetch('/api/quotes?codes=' + codes + '&t=' + Date.now());
        const qj = await qr.json();
        if (qj.ok && qj.data) state.papersim.quotes = qj.data;
      } catch (e) { /* 报价拿不到不影响账本展示 */ }
    }
  } catch (e) {
    state.papersim.error = e.message;
  } finally {
    state.papersim.loading = false;
    if (state.activeView === 'papersim') renderPapersim();
    renderPapersimDot();
  }
}

/** 手动跑一轮：让后端采集器立即执行一次模拟 tick（需要采集器在跑） */
async function runPapersim() {
  // 直接调用 /api/papersim 的 GET 只会读；真正的 tick 由采集器 jobPaperSim 跑。
  // 这里触发一轮采集器 --now（里面含小冰实盘 tick），然后刷新账本。
  try {
    const r = await fetch('/api/live/run', { method: 'POST' });
    const j = await r.json();
    if (!j.ok) throw new Error(j.message || j.error || '触发失败');
  } catch (e) { /* 采集器没起也能看已有账本 */ }
  await new Promise(res => setTimeout(res, 1500));
  await loadPapersim(true);
}

/** 侧栏小圆点：当前有持仓就点亮 */
function renderPapersimDot() {
  const el = document.getElementById('papersimDot');
  if (!el) return;
  const d = state.papersim.data;
  const held = d ? (d.positions || []).filter(p => !p.sold).length : 0;
  el.className = 'nav-dot' + (held > 0 ? ' on' : '');
  el.textContent = held > 0 ? String(held) : '';
}

/* ===== 小冰实盘 · 四个人的账户（每人 10 万，按战法仓位，四页签切换） ===== */
const FOUR = {
  keys: ['xiaobing', 'zhuangzhu', 'zqnvwang', 'lxs'],
  name: { xiaobing: '小冰同学', zhuangzhu: '庄主', zqnvwang: '周期女王', lxs: '龙行刺' },
  rules: { xiaobing: '集大成 · 四家教材买点都收', zhuangzhu: '仓位 3 成', zqnvwang: '按阶段 3/7 成', lxs: '仓位 3 成' },
  tab() {
    const u = new URLSearchParams(location.search).get('ftab');
    if (u && FOUR.keys.indexOf(u) >= 0) return u;
    return state.fourTab && FOUR.keys.indexOf(state.fourTab) >= 0 ? state.fourTab : 'xiaobing';
  }
};

function renderFourAccounts() {
  const host = document.getElementById('fourAccounts');
  if (!host) return;
  if (typeof AUTO === 'undefined') { host.innerHTML = ''; return; }
  if (!AUTO.at && !AUTO.loading) AUTO.load();
  if (typeof MODESTAT !== 'undefined') MODESTAT.load();
  const acc = (AUTO.accounts || {});
  let quotes = Object.assign({}, state.faQuotes || {}, state.today.quotes || {}, state.realtimeQuotes || {});
  const posCodes = [];
  Object.keys(acc).forEach(k => (acc[k].positions || []).forEach(p => { if (p.code) posCodes.push(p.code); }));
  const allCodes = AUTO.active().map(r => r.code).concat(posCodes);
  const need = Array.from(new Set(allCodes)).filter(c => { const q = quotes[c]; return !q || q.price == null; });
  if (need.length && !state.faQuoteLoading && Date.now() - (state.faQuoteAt || 0) > 15000) {
    state.faQuoteLoading = true;
    fetch('api/quotes?codes=' + need.join(',') + '&t=' + Date.now()).then(r => r.json()).then(j => {
      if (j && j.ok && j.data) state.faQuotes = Object.assign({}, state.faQuotes || {}, j.data);
    }).catch(() => { }).finally(() => {
      state.faQuoteLoading = false;
      state.faQuoteAt = Date.now();
      renderFourAccounts();
    });
  }
  const tab = FOUR.tab();
  const ledMissing = Object.keys(acc).length > 0 && Object.keys(acc).every(k => acc[k] && acc[k].ledgerMissing);

  const pnlOf = k => {
    const a = acc[k] || {};
    const ps = a.positions || [];
    let mv = 0, cost = 0;
    ps.forEach(r => {
      const q = quotes[r.code] || {};
      const px = q.price != null ? Number(q.price) : Number(r.buyPrice);
      mv += px * Number(r.qty || 0);
      cost += Number(r.buyPrice || 0) * Number(r.qty || 0);
    });
    const initial = Number(a.initial || 100000);
    const cash = Number(a.cash != null ? a.cash : initial);
    const equity = cash + mv;
    return {
      initial: initial, cash: cash, mv: mv, cost: cost, equity: equity,
      pnl: equity - initial, unreal: mv - cost,
      realized: Number(a.realized || 0), fees: Number(a.fees || 0), open: ps.length
    };
  };

  const tabs = FOUR.keys.map(k => {
    const a = acc[k] || {};
    const p = pnlOf(k).pnl;
    return `<button class="fa-tab ${k === tab ? 'active' : ''}" data-fa="${k}">
      <b>${FOUR.name[k]}</b>
      <em class="${p >= 0 ? 'up' : 'down'}">${p >= 0 ? '+' : ''}${p.toFixed(0)}</em>
      <small>${a.winRate == null ? '无结算' : '胜率 ' + a.winRate + '%'}</small>
    </button>`;
  }).join('');

  const a = acc[tab] || { initial: 100000, cash: 100000, closed: 0, wins: 0, winRate: null, realized: 0, fees: 0, positions: [] };
  const p = pnlOf(tab);
  const equity = p.equity;

  const rows = (a.positions || []).slice();
  const closed = [];
  (AUTO.history || []).forEach(h => (h.records || []).forEach(r => { if (r.strategy === tab) closed.push(r); }));
  const rawPlans = AUTO.rows.filter(r => r.strategy === tab && r.status !== 'closed'
    && (r.status === 'planned' || r.planLow != null || r.planPrice != null));
  let plans = rawPlans;
  if (typeof MODE_SELECT !== 'undefined' && MODESTAT.stats) {
    plans = MODE_SELECT.rank(rawPlans, MODESTAT.stats);
  }

  // 小冰同学并集账户：模式择优汇总（按模式跨阶段汇总样本/胜率/期望，样本不足不择优）
  let modePanel = '';
  if (tab === 'xiaobing' && typeof MODE_SELECT !== 'undefined' && MODESTAT.stats && MODESTAT.stats.cells) {
    const byMode = {};
    Object.keys(MODESTAT.stats.cells).forEach(k => {
      const c = MODESTAT.stats.cells[k];
      if (!byMode[c.mode]) byMode[c.mode] = { mode: c.mode, n: 0, wins: 0, pnlSum: 0, phases: [] };
      const b = byMode[c.mode];
      b.n += c.n; b.wins += c.wins; b.pnlSum += (c.meanPnl || 0) * c.n;
      const ph = c.phase || 'unknown';
      if (b.phases.indexOf(ph) < 0) b.phases.push(ph);
    });
    const rows = Object.keys(byMode).map(m => {
      const b = byMode[m];
      const md = MODE_SELECT.MODES[m] || {};
      const wr = b.n ? (b.wins / b.n * 100).toFixed(1) + '%' : '—';
      const mp = b.n ? (b.pnlSum / b.n).toFixed(2) + '%' : '—';
      const enough = b.n >= MODE_SELECT.MIN_SAMPLE;
      return `<div class="fa-mode-row ${enough ? 'is-enough' : ''}"><span><b>${stratEsc(md.label || m)}</b><em>${stratEsc(b.phases.join('/'))}</em></span><span>样本 ${b.n} · 胜率 ${wr} · 均盈 ${mp}${enough ? '' : ' · 样本不足'}</span></div>`;
    }).join('');
    const base = MODESTAT.stats.baseline || {};
    const baseTxt = base.n ? ` · 全局 ${base.n} 笔 · 胜率 ${(base.winRate * 100).toFixed(1)}% · 均盈 ${(base.meanPnl || 0).toFixed(2)}%` : '';
    modePanel = `<details class="fa-mode-fold" open>
      <summary><b>模式择优（取长补短）</b><em>按三家各自阶段统计 · 每格≥${MODE_SELECT.MIN_SAMPLE}笔才覆盖教材默认 · 随实盘积累调优${baseTxt}</em></summary>
      <div class="fa-mode-rows">${rows || '<div class="fa-mode-row">暂无可统计的已结算记录，保持教材默认顺序。</div>'}</div>
    </details>`;
  }

  const planPx = r => {
    const lo = r.planLow == null ? null : Number(r.planLow);
    const hi = r.planHigh == null ? null : Number(r.planHigh);
    if (lo != null && hi != null && hi !== lo) return lo.toFixed(2) + '–' + hi.toFixed(2);
    if (lo != null) return lo.toFixed(2);
    if (r.planPrice != null) return Number(r.planPrice).toFixed(2);
    return '09:30 开盘价';
  };
  const planBox = plans.length ? `
    <div class="fa-plan">
      <div class="fa-head"><b>今日计划买点</b><em>9:25 生成 · ${FOUR.rules[tab]} · 盘中触发后按实际成交价入账 · 涨停价/一字板自动跳过</em></div>
      <table class="track-table tp-table fa-plan-table">
        <thead><tr><th>名称</th><th>计划买点</th><th>计划时间</th><th>触发条件</th><th>状态</th></tr></thead>
        <tbody>${plans.map(r => {
          const filled = r.status === 'holding' && r.buyPrice != null;
          const skipped = r.status === 'skipped';
          // v2.3.29：小冰同学的并集票带 teach，标出买点来自哪本教材、还有谁认可
          const kd = r.teach || r.strategy;
          const srcTag = r.teach
            ? `<div class="fa-src">买点来自 ${stratEsc(FOUR.name[kd] || kd)} 教材${(r.alsoBy && r.alsoBy.length) ? ' · 另 ' + r.alsoBy.map(x => stratEsc(FOUR.name[x] && FOUR.name[x].replace('同学', '') || x)).join('/') + ' 也认可' : ''}</div>`
            : '';
          const modeBadge = r.modeLabel
            ? `<div class="fa-mode">${stratEsc(r.modeLabel)}${r.favored ? ' · <b class="up">优选</b>' : ''}</div>`
            : '';
          return `<tr>
            <td data-label="名称" class="pl-name"><b>${stratEsc(r.name)}</b> <em>${stratEsc(r.code)}</em>${srcTag}${modeBadge}</td>
            <td data-label="计划买点"><b>${planPx(r)}</b></td>
            <td data-label="计划时间"><b>${stratEsc(r.planTime || '09:30')}</b></td>
            <td data-label="触发条件" class="pl-long">${stratEsc(r.planNote || r.planText || '—')}${r.whyBuy ? `<div class="fa-why">为什么买：${stratEsc(r.whyBuy)}</div>` : ''}${r.whyBoard && kd !== 'zqnvwang' && kd !== 'xiaobing' ? `<div class="fa-why">为什么敢追板：${stratEsc(r.whyBoard)}</div>` : ''}${r.rankReason ? `<div class="fa-why">模式择优：${stratEsc(r.rankReason)}</div>` : ''}</td>
            <td data-label="状态" class="${filled ? 'up' : (skipped ? 'dn' : '')}">${filled
              ? '已成交 ' + Number(r.buyPrice).toFixed(2) + ' @ ' + stratEsc(r.buyTs || r.recTime || r.recSec || '—')
              : (skipped ? '已跳过 · ' + stratEsc(r.skipReason || '不跟') : '等触发')}</td>
          </tr>`;
        }).join('')}</tbody>
      </table>
    </div>` : '';

  const holdings = rows.length ? `
    <table class="track-table tp-table">
      <thead><tr><th>名称</th><th>确认买入</th><th>成本</th><th>股数</th><th>现价</th><th>浮动</th><th>止损</th><th>计划卖</th><th>处置建议</th></tr></thead>
      <tbody>${rows.map(r => {
        const q = quotes[r.code] || {};
        const price = q.price != null ? Number(q.price) : null;
        const pnl = price && r.buyPrice ? (price / r.buyPrice - 1) * 100 : null;
        const ad = trackAdvise(Object.assign({}, r, { planSellDay: r.sellDate }), price);
        const sellDay = r.sellDate ? String(r.sellDate).slice(4, 6) + '-' + String(r.sellDate).slice(6, 8) : null;
        return `<tr>
          <td data-label="名称"><b>${stratEsc(r.name)}</b> <em>${stratEsc(r.code)}</em></td>
          <td data-label="确认买入"><b>${stratEsc(r.buyTs || '—')}</b></td>
          <td data-label="成本">${r.buyPrice == null ? '—' : Number(r.buyPrice).toFixed(2)}</td>
          <td data-label="股数">${r.qty || '—'}</td>
          <td data-label="现价">${price == null ? '—' : price.toFixed(2)}</td>
          <td data-label="浮动" class="${pnl == null ? '' : (pnl > 0 ? 'up' : 'dn')}">${pnl == null ? '—' : (pnl > 0 ? '+' : '') + pnl.toFixed(1) + '%'}</td>
          <td data-label="止损">${r.planStop == null ? '—' : Number(r.planStop).toFixed(2)}</td>
          <td data-label="计划卖">${sellDay || '—'}</td>
          <td data-label="处置建议" class="track-adv ${ad.tone}">${stratEsc(ad.text)}</td>
        </tr>`;
      }).join('')}</tbody>
    </table>` : '<div class="track-empty">这套战法现在空仓（没有持仓）。</div>';

  const closedBox = closed.length ? `
    <details class="track-hist">
      <summary>已结算（${closed.length} 笔）</summary>
      <table class="track-table">
        <thead><tr><th>日期</th><th>名称</th><th>推荐时间</th><th>买价</th><th>卖价</th><th>盈亏</th><th>卖出原因</th></tr></thead>
        <tbody>${closed.map(r => `<tr>
          <td data-label="日期">${String(r.date || '').slice(4, 6)}-${String(r.date || '').slice(6, 8)}</td>
          <td data-label="名称"><b>${stratEsc(r.name)}</b> <em>${stratEsc(r.code)}</em></td>
          <td data-label="推荐时间"><b>${stratEsc(r.recTime || '—')}</b></td>
          <td data-label="买价">${r.buyPrice == null ? '—' : Number(r.buyPrice).toFixed(2)}</td>
          <td data-label="卖价">${r.closePrice == null ? '—' : Number(r.closePrice).toFixed(2)}</td>
          <td data-label="盈亏" class="${(r.pnlPct || 0) > 0 ? 'up' : 'dn'}">${r.pnlPct == null ? '—' : (r.pnlPct > 0 ? '+' : '') + Number(r.pnlPct).toFixed(1) + '%'}</td>
          <td data-label="卖出原因" class="track-adv">${stratEsc(r.closeReason || '—')}</td>
        </tr>`).join('')}</tbody>
      </table>
    </details>` : '';

  host.innerHTML = `
    <div class="fa-box">
      <div class="fa-head"><b>四个人的账户</b><em>每人起始 10 万 · 自负盈亏、跨日滚动（不再每天回满）· 买卖扣手续费 · 买入按确认那一刻的现价，时间精确到秒</em></div>
      ${ledMissing ? '<div class="fa-warn">资金账本还没建立：下个交易日 9:24 起自动建账（每人 10 万起、买卖滚动）。想把 12/03 以来的账按新口径重算，在服务器运行「工具\\资金账本重算.bat」。</div>' : ''}
      <div class="fa-tabs">${tabs}</div>
      <div class="fa-body">
        <div class="fa-stats">
          <div class="fa-stat"><span>起始本金</span><b>${p.initial.toLocaleString('zh-CN')}</b></div>
          <div class="fa-stat"><span>可用现金</span><b>${p.cash.toLocaleString('zh-CN')}</b></div>
          <div class="fa-stat"><span>持仓市值</span><b>${p.mv.toLocaleString('zh-CN', { maximumFractionDigits: 0 })}</b></div>
          <div class="fa-stat"><span>总资产</span><b class="${p.pnl > 0 ? 'up' : (p.pnl < 0 ? 'dn' : '')}">${equity.toLocaleString('zh-CN', { maximumFractionDigits: 0 })}</b></div>
          <div class="fa-stat"><span>累计盈亏</span><b class="${p.pnl >= 0 ? 'up' : 'dn'}">${p.pnl >= 0 ? '+' : ''}${p.pnl.toFixed(0)}（${((p.pnl / p.initial) * 100).toFixed(2)}%）</b></div>
          <div class="fa-stat"><span>已实现（净）</span><b class="${p.realized >= 0 ? 'up' : 'dn'}">${p.realized >= 0 ? '+' : ''}${p.realized.toFixed(0)}</b></div>
          <div class="fa-stat"><span>手续费合计</span><b>${p.fees.toFixed(0)}</b></div>
          <div class="fa-stat"><span>已结算</span><b>${a.closed || 0} 笔 · 胜 ${a.wins || 0} 笔</b></div>
          <div class="fa-stat"><span>胜率</span><b>${a.winRate == null ? '—' : a.winRate + '%'}</b></div>
          ${tab === 'xiaobing' ? `<div class="fa-stat fa-entry"><span>小冰同学买点</span><b>按来源教材</b><i>同一只票沿用选中它的那本教材的买价区间与止损，不混口径</i></div>` : (tab === 'xiaobing' && AUTO.entry ? `<div class="fa-stat fa-entry"><span>小冰同学买点</span><b>${stratEsc((AUTO.entry.config && AUTO.entry.config.mode) === 'open' ? '开盘价' : ((AUTO.entry.config && AUTO.entry.config.note) || AUTO.entry.config.mode))}</b><i>分时样本 ${AUTO.entry.sampleDays || 0} 天，够 10 天后自动重估</i></div>` : '')}
          <div class="fa-stat"><span>持仓</span><b>${rows.length} 只（${FOUR.rules[tab]}）</b></div>
          <div class="fa-stat"><span>待触发计划</span><b>${plans.filter(r => r.status === 'planned').length} 只</b></div>
        </div>
        ${modePanel}
        ${planBox}
        ${holdings}
        ${closedBox}
        <details class="fa-note-fold"><summary>口径与费用说明（点开看）</summary><div class="track-note">口径：9:25 出计划买点与区间，<b>盘中现价进入本人区间才确认成交</b>，成交价取确认那一刻的现价快照、时间记到秒（例如 10:07:33），不再统一按 9:30 开盘价。买入从现金扣（成交额 + 佣金万 2.5 最低 5 元 + 过户费 0.001%），卖出回款扣（佣金 + 印花税 0.05% + 过户费），结算的盈亏是扣完双边费用的净额。每人起始 10 万、跨日滚动：亏了本金变少，第二天只能拿剩下的钱下单，买不起 1 手就不做。四人统一不买一字板、不在涨停价买入。<b>T+1 硬门槛（散户实情）：今天买的票今天一律不卖</b>，任何卖点当日触发都只提示、次日才执行。各人卖点按教材：小冰同学 D2 收盘、庄主破买入日低点次日开盘走、周期女王跌破买入日最低价次日走、龙行刺 4% 止损一破次日开盘走。</div></details>
      </div>
    </div>`;
  host.querySelectorAll('.fa-tab').forEach(b => b.onclick = () => {
    state.fourTab = b.getAttribute('data-fa');
    renderFourAccounts();
  });
}

function renderPapersim() {
  renderTrackPanel();
  renderFourAccounts();
  const host = document.getElementById('papersimBody');
  if (!host) return;
  if (typeof PS === 'undefined') {
    host.innerHTML = '<div class="ps-loading">小冰实盘引擎没加载（js/papersim.js 404）</div>';
    return;
  }
  const timeEl = document.getElementById('papersimTime');
  const ph = PS.phase(new Date());
  if (timeEl) timeEl.textContent = ph.label + ' · ' + PS.hhmm(new Date());

  if (!state.papersim.data) {
    if (!state.papersim.loading) loadPapersim();
    host.innerHTML = '<div class="ps-loading">正在读模拟账户…' +
      (state.papersim.error ? '<br><span class="down">' + esc(state.papersim.error) + '</span>' : '') + '</div>';
    return;
  }

  const d = state.papersim.data;
  const quotes = state.papersim.quotes || {};
  const eq = PS.equity(d, quotes);
  const positions = (d.positions || []);
  const held = positions.filter(p => !p.sold);
  const trades = (d.trades || []).slice().reverse();   // 最新在前

  // 顶部看板：资金/市值/盈亏
  const pnlCls = eq.pnl >= 0 ? 'up' : 'down';
  const cap = eq.capital;
  const cards = [
    { k: '可用资金', v: '¥' + eq.cash.toLocaleString('zh-CN'), c: '' },
    { k: '持仓市值', v: '¥' + eq.marketValue.toLocaleString('zh-CN'), c: '' },
    { k: '总资产', v: '¥' + eq.total.toLocaleString('zh-CN'), c: '' },
    { k: '浮动盈亏', v: (eq.pnl >= 0 ? '+' : '') + eq.pnl.toLocaleString('zh-CN') +
        '（' + (eq.pnlPct >= 0 ? '+' : '') + eq.pnlPct + '%）', c: pnlCls },
  ];
  const statHtml = '<div class="ps-stats">' + cards.map(c =>
    '<div class="ps-stat"><div class="ps-stat-k">' + esc(c.k) + '</div>' +
    '<div class="ps-stat-v ' + esc(c.c) + '">' + esc(c.v) + '</div></div>').join('') +
    '</div>';

  // ── 周期阶段控仓（周期女王《仓随势动》，2026-12-01）──────────────
  // 小冰实盘按周期阶段限仓：退潮/余温/切割 = 0 成，确认攻击 = 7 成。
  // 这里把当前阶段和对应仓位上限显式写出来，让人知道"为什么今天仓位这么小"。
  const phaseInfo = state.cycleResult || null;
  const psLimit = (typeof PS !== 'undefined' && PS.phaseLimit)
    ? PS.phaseLimit(phaseInfo ? phaseInfo.phase : null) : null;
  const cycleHtml = phaseInfo ? `
    <div class="ps-cycle">
      <span class="pc-badge">📊 ${esc(phaseInfo.name || phaseInfo.phase)}</span>
      <span class="pc-limit">${esc(psLimit ? psLimit.text : '')}</span>
      <small>周期女王《仓随势动》：「弱势取势止于三分，强势取势止于七分」；「永远给自己留有活路」</small>
    </div>` : `
    <div class="ps-cycle ps-cycle-unknown">
      <span class="pc-badge">📊 周期未接入</span>
      <span class="pc-limit">${esc(psLimit ? psLimit.text : '')}</span>
      <small>系统没取到当日周期判定，按最保守处理，不替你假设安全</small>
    </div>`;

  // 当前持仓表
  let posHtml = '';
  if (held.length) {
    const rows = held.map(p => {
      const q = quotes[p.code];
      const cur = q ? q.price : null;
      const pct = q ? q.changePct : null;
      const pnl = cur != null ? (cur - p.buy) * p.shares : null;
      const pnlPct = cur != null ? ((cur / p.buy) - 1) * 100 : null;
      const cls = pnl != null ? (pnl >= 0 ? 'up' : 'down') : '';
      return '<tr>' +
        '<td><b>' + esc(p.name) + '</b><span class="ps-code">' + esc(p.code) + '</span></td>' +
        '<td>' + esc(p.grade) + '级 · ' + esc(p.score) + '分</td>' +
        '<td>' + esc(p.shares) + '</td>' +
        '<td>' + esc(p.buy) + '</td>' +
        '<td>' + (cur != null ? esc(cur) + (pct != null ? ' <small class="' + (pct >= 0 ? 'up' : 'down') + '">' + (pct >= 0 ? '+' : '') + pct + '%</small>' : '') : '—') + '</td>' +
        '<td class="' + cls + '">' + (pnl != null ? (pnl >= 0 ? '+' : '') + pnl.toLocaleString('zh-CN') + '<br><small>' + (pnlPct >= 0 ? '+' : '') + pnlPct.toFixed(2) + '%</small>' : '—') + '</td>' +
        '<td>' + esc(p.stop) + '（次日执行）</td>' +
        '</tr>';
    }).join('');
    posHtml = '<div class="ps-sec"><div class="ps-sec-title">当前持仓（' + held.length + ' 只）</div>' +
      '<table class="ps-table"><thead><tr><th>标的</th><th>评级</th><th>数量</th><th>成本</th><th>现价</th><th>浮盈亏</th><th>止损线</th></tr></thead>' +
      '<tbody>' + rows + '</tbody></table></div>';
  } else {
    posHtml = '<div class="ps-sec"><div class="ps-sec-title">当前持仓（空仓）</div>' +
      '<div class="ps-empty">' + (trades.length ? '已全部卖出，等待下一个符合战法的信号。' : '没有符合小冰第一步战法的标的，保持空仓（空仓也是仓位）。') + '</div></div>';
  }

  // 操作记录表
  let tradeHtml = '';
  if (trades.length) {
    const rows = trades.map(t => {
      const isBuy = t.type === 'buy';
      return '<tr class="' + (isBuy ? 'ps-buy' : 'ps-sell') + '">' +
        '<td>' + esc((t.date || '') + ' ' + (t.at || '')) + '</td>' +
        '<td><b>' + esc(t.name) + '</b><span class="ps-code">' + esc(t.code) + '</span></td>' +
        '<td><span class="ps-dir ' + (isBuy ? 'ps-dir-buy' : 'ps-dir-sell') + '">' + (isBuy ? '买入' : '卖出') + '</span></td>' +
        '<td>' + esc(t.price) + '</td>' +
        '<td>' + esc(t.shares) + '</td>' +
        '<td>¥' + (Number(t.amount) || 0).toLocaleString('zh-CN') + '</td>' +
        '<td class="ps-reason">' + esc(t.reason || '') +
          (t.cycle ? '<br><small class="ps-basis">📖 ' + esc(t.cycle) + '</small>' : '') +
          (t.posLimit ? '<br><small class="ps-basis">仓位上限：' + esc(t.posLimit) + '</small>' : '') +
        '</td>' +
        '<td>¥' + (Number(t.cashAfter) != null ? Number(t.cashAfter).toLocaleString('zh-CN') : '—') + '</td>' +
        '</tr>';
    }).join('');
    tradeHtml = '<div class="ps-sec"><div class="ps-sec-title">操作记录（最新在前，共 ' + trades.length + ' 笔）</div>' +
      '<table class="ps-table"><thead><tr><th>时间</th><th>标的</th><th>方向</th><th>价格</th><th>数量</th><th>金额</th><th>原因</th><th>成交后资金</th></tr></thead>' +
      '<tbody>' + rows + '</tbody></table></div>';
  } else {
    tradeHtml = '<div class="ps-sec"><div class="ps-sec-title">操作记录</div>' +
      '<div class="ps-empty">暂无操作。9:30 后若出现符合战法的标的会自动模拟买入。</div></div>';
  }

  host.innerHTML = statHtml + cycleHtml + posHtml + tradeHtml + renderReview(d) +
    '<div class="ps-note">T+1：当天买入当天不能卖，止损价是次日开盘执行线。' +
    '模拟交易复用当日 9:25 竞价信号，只在有真实信号 + 真实报价时才记账，不生成不存在的交易。' +
    '仓位受周期阶段约束（周期女王《仓随势动》），每笔买入都记录当时的教材依据。</div>';
}

/**
 * 复盘 / 错题本：按纪律本质归类已结算持仓（周期女王「千金方」——按本质而非表象归类）。
 * 手动反思存 localStorage（key: papersimReflections），不污染后端账本结构。
 */
function reviewStorageKey() { return 'papersimReflections'; }

function loadReflections() {
  try {
    const raw = localStorage.getItem(reviewStorageKey());
    state.papersim.reflections = raw ? JSON.parse(raw) : {};
  } catch (e) { state.papersim.reflections = {}; }
}

function saveReflections() {
  try { localStorage.setItem(reviewStorageKey(), JSON.stringify(state.papersim.reflections || {})); }
  catch (e) { /* 忽略存储失败 */ }
}

function setReflection(key, text) {
  if (!state.papersim.reflections) state.papersim.reflections = {};
  if (text && text.trim()) state.papersim.reflections[key] = text.trim();
  else delete state.papersim.reflections[key];
  saveReflections();
}

function reviewKey(code, buyDate) { return code + '|' + (buyDate || ''); }

function renderReview(d) {
  if (typeof PS === 'undefined' || !PS.review) return '';
  loadReflections();
  const rv = PS.review(d);
  const s = rv.summary;
  const lessons = rv.lessons;
  const disc = PS.DISCIPLINE || {};

  // 顶部统计条
  const winRate = s.winRate != null ? s.winRate.toFixed(1) + '%' : '—';
  const statHtml =
    '<div class="rv-summary">' +
      '<div class="rv-sum-item"><div class="rv-sum-k">已结算</div><div class="rv-sum-v">' + s.settled + ' 笔</div></div>' +
      '<div class="rv-sum-item"><div class="rv-sum-k">胜率</div><div class="rv-sum-v ' + (s.winRate != null && s.winRate >= 50 ? 'up' : 'down') + '">' + winRate + '</div></div>' +
      '<div class="rv-sum-item"><div class="rv-sum-k">累计盈亏</div><div class="rv-sum-v ' + (s.totalPnl >= 0 ? 'up' : 'down') + '">' + (s.totalPnl >= 0 ? '+' : '') + (Number(s.totalPnl) || 0).toLocaleString('zh-CN') + '</div></div>' +
      '<div class="rv-sum-item"><div class="rv-sum-k">最大单笔亏损</div><div class="rv-sum-v down">' + (Number(s.maxLoss) || 0).toLocaleString('zh-CN') + '</div></div>' +
    '</div>';

  if (!s.settled) {
    return '<div class="ps-sec"><div class="ps-sec-title">复盘 · 错题本</div>' +
      '<div class="ps-empty">暂无已结算的交易。每笔卖出结算后，会自动按「纪律本质」归类到这里（周期女王「千金方」：按本质而非表象记错）。</div></div>';
  }

  // 分类明细
  const groups = Object.keys(lessons).map(k => {
    const meta = disc[k] || { name: k, hint: '' };
    const items = lessons[k];
    const rows = items.map(it => {
      const key = reviewKey(it.code, it.buyDate);
      const refl = state.papersim.reflections[key] || '';
      const pnlCls = it.pnl >= 0 ? 'up' : 'down';
      return '<div class="rv-item">' +
        '<div class="rv-item-head">' +
          '<span class="rv-name">' + esc(it.name) + ' <span class="ps-code">' + esc(it.code) + ' · ' + esc(it.grade) + '级</span></span>' +
          '<span class="rv-pnl ' + pnlCls + '">' + (it.pnl >= 0 ? '+' : '') + (Number(it.pnl) || 0).toLocaleString('zh-CN') +
            ' <small>(' + (it.pnlPct >= 0 ? '+' : '') + it.pnlPct + '%)</small></span>' +
        '</div>' +
        '<div class="rv-item-meta">买 ' + esc(it.buy) + ' × ' + esc(it.shares) + ' → 卖 ' + esc(it.sellPrice) +
          ' · ' + esc(it.buyDate || '') + ' ~ ' + esc(it.sellDate || '') + '</div>' +
        '<div class="rv-item-reason">' + esc(it.reason || it.why || '') + '</div>' +
        '<div class="rv-refl">' +
          '<span class="rv-refl-label">反思：</span>' +
          (refl
            ? '<span class="rv-refl-text">' + esc(refl) + '</span> <button class="rv-refl-edit" data-rv-key="' + esc(key) + '">改</button>'
            : '<button class="rv-refl-add" data-rv-key="' + esc(key) + '">＋ 写反思（犯了哪条纪律？本质是什么？）</button>') +
        '</div>' +
      '</div>';
    }).join('');
    return '<div class="rv-group">' +
      '<div class="rv-group-title">' + esc(meta.name) + '<span class="rv-group-count">' + items.length + ' 笔</span>' +
        '<span class="rv-group-hint">' + esc(meta.hint) + '</span></div>' +
      rows + '</div>';
  }).join('');

  return '<div class="ps-sec"><div class="ps-sec-title">复盘 · 错题本（周期女王「千金方」）</div>' +
    statHtml + groups +
    '<div class="rv-tip">纪律本质归类：止损纪律 / 追高接飞刀 / 恋战不卖 / 周期不对 / 选票错误 / 仓位失控。犯错的本质会以不同表象反复出现——抓本质才能治本。</div></div>';
}


/**
 * 心跳：交易时段每 30 秒拉一次（14:00 前放宽到 2 分钟），
 * 跨时段（14:25 两点半、14:57 截止）立刻重绘，否则文案会停在上一档。
 */
function startTailLoop() {
  if (state.tail.timer) clearInterval(state.tail.timer);
  state.tail.timer = setInterval(() => {
    if (!window.TB) return;
    const ph = TB.phase(new Date());
    const onPage = state.activeView === 'tailboard';
    const gap = ph.live ? 30000 : 120000;
    if ((onPage || ph.live) && Date.now() - state.tail.lastLoad > gap) {
      loadTailboard();
      return;
    }
    if (onPage && state.tail.phKey && state.tail.phKey !== ph.key) renderTailboard();
  }, 5000);
}

document.addEventListener('DOMContentLoaded', init);
