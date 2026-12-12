/**
 * 实时刷新与通达信联动控制器
 * - 定时拉取实时行情（经本地桥接服务）
 * - 同步通达信自选股
 * - 刷新状态管理与回调
 */

// 与静态页面同源（数据服务同时托管页面与 API）
const API_BASE = location.protocol + '//' + location.host;

const realtime = {
  rules: null,
  quotes: {},
  tdxWatchlist: [],
  status: {
    state: 'idle',        // idle | loading | ok | error | offline
    lastSuccess: null,
    lastAttempt: null,
    error: null,
    countdown: 0,
    tick: 0,
    quoteSource: null,
    quoteStale: false,
    quoteMeta: null,
    dataHealth: null
  },
  timer: null,
  countdownTimer: null,
  callbacks: {},
  // 需要额外关注、但不在快照池里的代码（持仓/自选）。返回逗号分隔字符串，
  // 由 app.js 注入；不注入时退回旧行为（只拉快照池）。
  codeProvider: null,

  init(rules) {
    this.rules = rules;
    this.applySchedule();
    // 首次同步通达信自选股
    if (rules.refresh.syncTdxWatchlist) this.syncTdxWatchlist();
    // 立即刷新一次行情
    this.refresh(true);
  },

  setCodeProvider(fn) { this.codeProvider = typeof fn === 'function' ? fn : null; },

  /** 组装本次要拉的代码：快照池由服务端兜底，这里只补「快照池没有但我要看」的票 */
  extraCodes() {
    if (!this.codeProvider) return '';
    try { return String(this.codeProvider() || '').trim(); } catch (e) { return ''; }
  },

  on(event, fn) { (this.callbacks[event] ||= []).push(fn); },
  emit(event, data) { (this.callbacks[event] || []).forEach(fn => fn(data)); },

  applySchedule() {
    if (this.timer) clearInterval(this.timer);
    if (this.countdownTimer) clearInterval(this.countdownTimer);
    const cfg = this.rules?.refresh || {};
    if (!cfg.enabled) {
      this.status.state = 'idle';
      this.status.countdown = 0;
      this.emit('status', this.status);
      return;
    }
    const ms = Math.max(5, cfg.intervalSec || 30) * 1000;
    this.timer = setInterval(() => this.refresh(false), ms);
    this.countdownTimer = setInterval(() => {
      if (this.status.countdown > 0) {
        this.status.countdown--;
        this.emit('status', this.status);
      }
    }, 1000);
    this.resetCountdown();
  },

  resetCountdown() {
    this.status.countdown = Math.max(5, this.rules?.refresh?.intervalSec || 30);
    this.emit('status', this.status);
  },

  // 防抖：连续 N 次健康探测失败才真正判定离线，避免单次抖动/慢请求误报「服务离线」。
  // 一旦曾经连通过（lastSuccess 存在），偶发 1~2 次失败只当 loading，不降级为 offline。
  async checkService() {
    const FAIL_THRESHOLD = 3;   // 连续 3 次失败才离线
    const TIMEOUT_MS = 2500;
    for (let i = 0; i < FAIL_THRESHOLD; i++) {
      try {
        const r = await fetch(API_BASE + '/api/health?t=' + Date.now(),
          { signal: AbortSignal.timeout(TIMEOUT_MS), cache: 'no-store' });
        if (r.ok) {
          this._failStreak = 0;
          try {
            const h = await r.json();
            this.status.dataHealth = h.dataHealth || null;
          } catch (e) { /* health 1.0 兼容：旧版没有 dataHealth */ }
          return true;
        }
      } catch (e) { /* 继续重试 */ }
      this._failStreak = (this._failStreak || 0) + 1;
      if (i + 1 < FAIL_THRESHOLD) await new Promise(res => setTimeout(res, 400));
    }
    return false;
  },

  async refresh(manual = false) {
    this.status.state = 'loading';
    this.status.lastAttempt = new Date();
    this.emit('status', this.status);
    this.emit('refreshing', { manual });

    const alive = await this.checkService();
    if (!alive) {
      // 曾经连通过且已有行情数据：偶发探测失败不判离线，保留已有数据，标为 error 并静默重试。
      // 只有从未成功过（真正首次启动失败）才判定 offline。
      const everConnected = Object.keys(this.quotes || {}).length > 0 || !!this.status.lastSuccess;
      if (everConnected) {
        this.status.state = 'error';
        this.status.error = '行情探测暂时失败，保留上次数据';
        this.emit('status', this.status);
        return;  // 不 emit error，避免弹 toast 打扰
      }
      this.status.state = 'offline';
      this.status.error = '本地数据服务未启动';
      this.emit('status', this.status);
      this.emit('error', { message: this.status.error });
      return;
    }

    try {
      // 带上自选+持仓的 codes：/api/quotes 不传 codes 时只返回 11-23 的旧快照池，
      // 持仓股（如 600227）不在池里就永远拿不到现价 —— 这是「昨日买入·今日操作」页现价为空的老病根。
      const extra = this.extraCodes();
      const url = API_BASE + '/api/quotes' + (extra ? ('?codes=' + encodeURIComponent(extra) + '&t=' + Date.now()) : '');
      const r = await fetch(url);
      const j = await r.json();
      if (!j.ok || !j.data) throw new Error(j.error || '行情返回为空');
      const prevCount = Object.keys(this.quotes).length;
      // 传了 codes 时服务端只返回这些票，不能整体覆盖掉快照池行情，必须合并
      this.quotes = extra ? Object.assign({}, this.quotes, j.data) : j.data;
      this.status.quoteMeta = j.quoteMeta || null;
      this.status.quoteSource = (j.quoteMeta && j.quoteMeta.source) || null;
      this.status.quoteStale = !!(j.quoteMeta && j.quoteMeta.stale);
      this.status.state = 'ok';
      this.status.lastSuccess = new Date();
      this.status.error = null;
      this.status.tick++;
      this.resetCountdown();
      this.emit('status', this.status);
      this.emit('quotes', { quotes: this.quotes, manual, count: Object.keys(this.quotes).length, prevCount });
    } catch (e) {
      this.status.state = 'error';
      this.status.error = e.message;
      this.emit('status', this.status);
      this.emit('error', { message: e.message });
    }
  },

  async syncTdxWatchlist() {
    try {
      const r = await fetch(API_BASE + '/api/tdx/watchlist');
      const j = await r.json();
      if (j.ok && Array.isArray(j.items)) {
        this.tdxWatchlist = j.items;
        this.tdxSources = j.sources || [];
        this.emit('tdxWatchlist', { items: j.items, sources: j.sources || [], tdxRunning: j.tdxRunning });
      }
    } catch (e) {
      this.emit('tdxWatchlist', { items: [], error: e.message });
    }
  },

  async writeTdxWatchlist(items) {
    try {
      const r = await fetch(API_BASE + '/api/tdx/watchlist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items })
      });
      const j = await r.json();
      if (j.ok) this.tdxWatchlist = items;
      return j;
    } catch (e) {
      return { ok: false, error: e.message };
    }
  },

  updateRules(rules) {
    this.rules = rules;
    this.applySchedule();
  },

  getStatusText() {
    const s = this.status;
    const map = {
      idle: '自动刷新已关闭',
      loading: '正在刷新…',
      ok: '实时数据已连接',
      error: '刷新失败',
      offline: '数据服务离线'
    };
    return map[s.state] || s.state;
  }
};

window.REALTIME = realtime;
window.API_BASE = API_BASE;
