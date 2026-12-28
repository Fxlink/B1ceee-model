#!/usr/bin/env node
/* ============================================================================
 * 9:25 竞价战法 · 实盘采集器（后台常驻）
 * ----------------------------------------------------------------------------
 * 干什么：
 *   找一台常年开机的电脑跑着这个脚本，它每个交易日自动做三件事
 *     1) 09:25:15 后  取当日竞价快照 → 用线上同一套引擎（js/auction.js）打分
 *                     → 把 S/A/B 级且「买得到」的票记进日志（这是"预测"）
 *     2) 15:02  后    收盘结算：买价、最高、最低、收盘、是否触损/触板
 *                     → 按回测同一口径算出这笔赚亏多少，写进日志
 *     3) 次日 09:31   昨天封住涨停的票，用今天开盘价把结果补完
 *
 * 为什么只追加不改写：
 *   signals.jsonl / results.jsonl 都是 append-only，每行一个 JSON。
 *   好处是换电脑直接拷目录就走、文件被人为改坏也能逐行读回来、
 *   而且能追溯"当时到底记了什么"（事后改参数也不会篡改历史）。
 *   封板票次日补结算会追加一条 amend 行，统计时后写的覆盖先写的。
 *
 * 用法：
 *   node server/live_record.js              # 常驻（推荐，配 VBS 静默启动）
 *   node server/live_record.js --now        # 只跑一次当前该跑的任务，然后退出
 *   node server/live_record.js --signal     # 强制重采今天信号（覆盖写一行）
 *   node server/live_record.js --settle 2026-11-24
 *   node server/live_record.js --status     # 打印统计（不依赖数据服务）
 *   node server/live_record.js --verify     # 自检日志完整性
 * ========================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const vm = require('vm');
// 用 execFileSync 而不是 execSync：后者会经过 cmd.exe，交易时段每分钟轮询时
// 会反复闪出黑色控制台窗口。execFileSync 直接起目标程序，配合 windowsHide 完全无窗。
const { spawn, execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const LIVE = require(path.join(ROOT, 'js', 'live.js'));

const VERSION = '1.0.0';
const LIVE_DIR = path.join(ROOT, 'data', 'live');
const F_SIG = path.join(LIVE_DIR, 'signals.jsonl');
const F_RES = path.join(LIVE_DIR, 'results.jsonl');
const F_ST = path.join(LIVE_DIR, 'status.json');
const F_LOG = path.join(ROOT, 'server', '_live.log');
const PS_DIR = path.join(LIVE_DIR, 'papersim');      // 小冰实盘账本目录
const PS_ACCT = path.join(PS_DIR, 'account.json');   // 单一跨日持久账本（记忆核心）
const PS_LOG = path.join(LIVE_DIR, 'papersim.jsonl'); // append-only 事件流水（可追溯）
const PORT = Number(process.env.WORKBENCH_PORT || 8765);

// 采集时点（本地时间，HHMMSS）
// 9:25:05 之后：竞价已在 9:25 撮合完成，腾讯快照通常 3~5 秒内刷新到撮合价，
//               留 5 秒余量避免取到 9:24 的旧价。
const T_SIGNAL = 92505;
const T_NEXT = 93100;    // 次日开盘后补结算封板票
const T_SETTLE = 150200; // 收盘后结算
const T_NEXT_DAY_GUARD = 153000;
const T_PAPERSIM = 93000; // 9:30:00 小冰实盘模拟交易开始

/* ---------------- 引擎加载（与回测、页面完全同一份代码） ---------------- */
/**
 * 把若干 js 文件加载进同一个 vm 沙箱。
 * 关键：必须同沙箱——auction.js 内部靠 window.TEXTBOOK 取教材引擎，
 * 若各文件分开加载，后加载的 auction.js 在沙箱里找不到 window.TEXTBOOK，
 * 而它的 require('./textbook.js') 又会相对「调用方」解析（在 server/ 目录下必然找不到）。
 */
function loadEngines(files) {
  // 注意：沙箱里绝不能放 `module`——js/*.js 的 UMD 会优先走 module.exports 分支，
  // 结果全局对象上没有 TEXTBOOK/AUCTION，auction.js 就找不到教材引擎。
  const sb = {
    console, Math, JSON, Number, String, Array, Object, Date, Boolean, RegExp,
    isFinite, isNaN, parseFloat, parseInt,
    // 相对路径一律按 js/ 解析：js/*.js 里的 require('./xxx.js') 指的是同目录模块，
    // 若直接用调用方的 require，就会解析成 server/xxx.js → MODULE_NOT_FOUND。
    // 2026-12-14 事故根因：v2.3.0 给 auction.js 加了 require('./policy230.js')，
    // 而这里既没把 policy230.js 放进沙箱、注入的又是 server/ 的 require，
    // 于是采集器每次拉起都在加载阶段崩掉（_collector.log: Cannot find module）。
    require: function (p) {
      return require(/^\.\//.test(p) ? path.join(ROOT, 'js', p) : p);
    },
  };
  sb.window = sb;
  sb.self = sb;
  vm.createContext(sb);
  files.forEach((f) => {
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', f), 'utf8'), sb, { filename: f });
  });
  return sb;
}

// 教材细则引擎（庄主 + 周期女王）→ 龙行刺细则 → 板别 → 教材边界层 → 竞价引擎 → 周期阶段机
// 顺序有依赖：auction.js 顶部要读 window.TEXTBOOK / BOARD / LXS / POLICY，先加载的先挂上。
const SB = loadEngines(['textbook.js', 'textbook_lxs.js', 'board.js', 'policy230.js', 'auction.js', 'cycle.js']);
const TEXTBOOK = SB.TEXTBOOK;
const AUCTION = SB.AUCTION;
const CYCLE = SB.CYCLE;

// 小冰实盘模拟交易引擎（与页面共用 js/papersim.js 同一份代码）
const PS = require(path.join(ROOT, 'js', 'papersim.js'));

/* ---------------- 基础设施 ---------------- */
function p2(v) { return v == null ? null : Math.round(v * 100) / 100; }
function ymd(d) {
  const t = d || new Date();
  return t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0');
}
function hhmm(d) {
  const t = d || new Date();
  return t.getHours() * 100 + t.getMinutes();
}
/** HHMMSS，用于精确到秒的时点判断（9:25:05 这种） */
function clock(d) {
  const t = d || new Date();
  return t.getHours() * 10000 + t.getMinutes() * 100 + t.getSeconds();
}
function fmt(d) {
  const t = d || new Date();
  return ymd(t) + ' ' + String(t.getHours()).padStart(2, '0') + ':' +
    String(t.getMinutes()).padStart(2, '0') + ':' + String(t.getSeconds()).padStart(2, '0');
}
function ensureDir(p) { if (!fs.existsSync(p)) fs.mkdirSync(p, { recursive: true }); }

function log(msg) {
  const line = '[' + fmt() + '] ' + msg;
  console.log(line);
  try {
    ensureDir(LIVE_DIR);
    // 日志超过 3MB 就滚一次，避免无限长大
    if (fs.existsSync(F_LOG) && fs.statSync(F_LOG).size > 3 * 1024 * 1024) {
      fs.renameSync(F_LOG, F_LOG + '.1');
    }
    fs.appendFileSync(F_LOG, line + '\r\n');
  } catch (e) { /* 日志写不进去不能影响主流程 */ }
}

function readJsonl(file) {
  if (!fs.existsSync(file)) return [];
  const out = [];
  fs.readFileSync(file, 'utf8').split(/\r?\n/).forEach((line, i) => {
    const s = line.trim();
    if (!s) return;
    try { out.push(JSON.parse(s)); } catch (e) { log('!! ' + path.basename(file) + ' 第 ' + (i + 1) + ' 行无法解析，已跳过'); }
  });
  return out;
}

function appendJsonl(file, obj) {
  ensureDir(path.dirname(file));
  fs.appendFileSync(file, JSON.stringify(obj) + '\n');
}

function api(p, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port: PORT, path: p, timeout: timeoutMs || 40000 }, res => {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', d => { buf += d; });
      res.on('end', () => {
        try { resolve(JSON.parse(buf)); } catch (e) {
          reject(new Error('接口返回不是 JSON：' + buf.slice(0, 120)));
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('接口超时 ' + p)));
    req.on('error', reject);
  });
}

function probeHealth() {
  return api('/api/health', 4000).then(j => !!j.ok).catch(() => false);
}

/** 连续探测几次再下结论：多实例时请求会被随机分发，单次超时不代表服务死了 */
async function probeHealthRetry(n) {
  for (let i = 0; i < (n || 1); i++) {
    if (await probeHealth()) return true;
    if (i + 1 < n) await new Promise(r => setTimeout(r, 700));
  }
  return false;
}

/** 找出占用 8765 的进程。注意：一个端口出现多个监听者时，请求会被随机分到旧实例。 */
function portOwners() {
  try {
    const out = execFileSync('netstat', ['-ano', '-p', 'TCP'], {
      encoding: 'utf8', timeout: 6000, windowsHide: true
    });
    const set = new Set();
    const re = new RegExp(':' + PORT + '\\b');
    out.split(/\r?\n/).forEach(function (line) {
      if (!/LISTENING/i.test(line) || !re.test(line)) return;
      const f = line.trim().split(/\s+/);
      const pid = f[f.length - 1];
      if (/^\d+$/.test(pid) && Number(pid) > 4) set.add(pid);
    });
    return Array.from(set);
  } catch (e) { return []; }
}

function killOwners(pids, reason) {
  let killed = 0;
  pids.forEach(function (pid) {
    try {
      execFileSync('taskkill', ['/PID', String(pid), '/F'], {
        stdio: 'ignore', timeout: 6000, windowsHide: true
      });
      killed++;
    } catch (e) { /* 权限不足或已经退出 */ }
  });
  if (killed) log('已结束 ' + killed + ' 个服务进程（' + reason + '）');
  else log('!! 有 ' + pids.length + ' 个服务进程占着端口但无法结束（' + reason + '），需要重启电脑');
}

/** 数据服务没起就自己拉起来（静默，不弹窗） */
let serviceDownUntil = 0;
let lastCleanup = 0;
async function ensureService() {
  if (serviceDownUntil > Date.now()) return false;

  let owners = portOwners();

  // 多个实例先清干净。清不掉就停手 —— 绝不在有人占端口时继续 spawn。
  // 这正是「服务越修越多、最后全卡死」的根因：以前健康检查一超时就再起一个。
  if (owners.length > 1 && Date.now() - lastCleanup > 5 * 60 * 1000) {
    lastCleanup = Date.now();
    log('发现 ' + owners.length + ' 个服务在抢 ' + PORT + ' 端口，尝试清理');
    killOwners(owners, '多个监听');
    await new Promise(r => setTimeout(r, 1500));
    owners = portOwners();
    if (owners.length > 1) {
      serviceDownUntil = Date.now() + 5 * 60 * 1000;
      log('!! 无法清除 ' + owners.length + ' 个残留服务，暂停拉起。PID：' + owners.join(','));
      return false;
    }
    log('已清理到 ' + owners.length + ' 个服务实例');
  }

  // 铁律：端口上有实例时，只检查健康，不再拉起第二个。
  // 单个实例卡住时页面可能暂时打不开，但重试比增殖安全得多。
  if (owners.length > 0) {
    if (await probeHealthRetry(3)) return true;
    serviceDownUntil = Date.now() + 60 * 1000;
    log('!! 端口有服务但接口无响应，本次不重复拉起（PID ' + owners.join(',') + '）');
    return false;
  }

  // 端口确实空了，才允许拉起唯一一个。
  // 关键：统一走 start_daemon.py --service，它用 CREATE_BREAKAWAY_FROM_JOB 起服务，
  // 与双击 bat 走的是同一条强脱离路径，避免 node spawn(detached) 不带该 flag 导致
  // 服务在受限 Job 里被回收（"服务老掉线"的架构根因之一）。
  const daemon = path.join(ROOT, 'server', 'start_daemon.py');
  const bridgeLog = path.join(ROOT, 'server', '_bridge.log');
  let launched = false;
  // 先找能执行 start_daemon.py 的 python.exe（--service 内部会自己找 pythonw）
  const pyCands = [
    process.env.WORKBENCH_PYTHON || '',
    process.env.WORKBENCH_PYTHONW || '',
    'C:\\Users\\' + (process.env.USERNAME || 'b') + '\\AppData\\Local\\Programs\\Python\\Python312\\python.exe',
    'python.exe', 'python',
  ].filter(Boolean);
  for (const py of pyCands) {
    try {
      const fd = fs.openSync(bridgeLog, 'a');
      const child = spawn(py, [daemon, '--service'], {
        cwd: ROOT, detached: true, stdio: ['ignore', fd, fd], windowsHide: true,
      });
      child.on('error', (e) => log('经 start_daemon 拉起失败(' + py + ')：' + e.message));
      child.unref();
      try { fs.closeSync(fd); } catch (e2) { /* ignore */ }
      launched = true;
      break;
    } catch (e) { /* 试下一个 */ }
  }
  if (!launched) log('!! 找不到 python 执行 start_daemon.py --service，无法拉起服务');
  log('端口空闲，经 start_daemon 拉起唯一数据服务（最多等 25 秒）');
  for (let i = 0; i < 25; i++) {
    await new Promise(r => setTimeout(r, 1000));
    if (await probeHealthRetry(2)) { log('数据服务已就绪'); return true; }
    if (portOwners().length > 1) {   // 双保险：发现增殖立刻停
      log('!! 检测到多个服务实例，停止等待');
      break;
    }
  }
  serviceDownUntil = Date.now() + 5 * 60 * 1000;   // 失败后冷却 5 分钟，别刷日志
  log('!! 数据服务启动失败，暂停 5 分钟后再试。请双击「启动工作台.bat」');
  return false;
}

/** 简易节流：同名任务至少间隔 ms 才允许再跑 */
const lastTry = {};
function canTry(key, ms) {
  const now = Date.now();
  if (lastTry[key] && now - lastTry[key] < ms) return false;
  lastTry[key] = now;
  return true;
}

/* ---------------- 状态心跳 ---------------- */
const state = {
  pid: process.pid,
  version: VERSION,
  mode: 'loop',                 // loop=常驻；oneshot=命令行一次性跑
  startedAt: fmt(),
  lastHeartbeat: null,
  lastTask: null,
  lastTaskAt: null,
  note: '',
};

function nextTasks() {
  const now = new Date();
  const out = [];
  const today = ymd(now);
  const rows = readJsonl(F_SIG).filter(r => r.date === today);
  const sig = rows.length > 0;
  // 基准日错记成今天的那种行等于没采到：必须重新排一次采集
  const bad = sig && String(rows[rows.length - 1].baseDate || '').replace(/-/g, '') === today.replace(/-/g, '');
  const res = readJsonl(F_RES).filter(r => r.date === today);
  if ((!sig || bad) && clock(now) < T_SETTLE) out.push({ date: today, time: '09:25', label: bad ? '重采竞价信号（基准日异常）' : '采集竞价信号' });
  if (!sig || bad) out.push({ date: today, time: '15:02', label: '补采信号 + 收盘结算' });
  else if (!res.length) out.push({ date: today, time: '15:02', label: '收盘结算' });
  const pend = readJsonl(F_RES).some(r => r.pendingNext && !r.amend);
  if (pend) out.push({ date: today, time: '09:31', label: '补结算昨天封板的票' });
  return out;
}

function writeStatus() {
  state.lastHeartbeat = fmt();
  state.nextTasks = nextTasks();
  try {
    ensureDir(LIVE_DIR);
    let out = state;
    // 命令行一次性命令不要抢走常驻进程的心跳，否则页面会误判「采集器已停止」
    if (state.mode === 'oneshot' && fs.existsSync(F_ST)) {
      try {
        const old = JSON.parse(fs.readFileSync(F_ST, 'utf8'));
        if (old && old.pid && old.mode === 'loop') {
          out = Object.assign({}, old, {
            lastTask: state.lastTask || old.lastTask,
            lastTaskAt: state.lastTaskAt || old.lastTaskAt,
          });
        }
      } catch (e) { /* 旧文件坏了就按新写 */ }
    }
    fs.writeFileSync(F_ST, JSON.stringify(out, null, 2));
  } catch (e) { /* ignore */ }
}

/** 单实例检测：常驻模式启动前看看是不是已经有一个在跑 */
function runningPid() {
  try {
    if (!fs.existsSync(F_ST)) return null;
    const st = JSON.parse(fs.readFileSync(F_ST, 'utf8'));
    const pid = Number(st.pid);
    if (!pid || pid === process.pid) return null;
    process.kill(pid, 0);            // 探活：进程不存在会抛错
    return st.mode === 'loop' ? pid : null;
  } catch (e) {
    return null;
  }
}

/* ---------------- 任务一：9:25 采集信号 ---------------- */
/**
 * 取周期阶段判定（周期女王六阶段）。
 * 数据源 /api/cycle → 与页面同一份 js/cycle.js 判定 → 保证前后端口径一致。
 * 取不到就返回 null：教材规定「不替你假设安全」，由调用方按最保守处理。
 */
async function fetchCycle() {
  try {
    const j = await api('/api/cycle', 15000);
    if (!j.ok || !j.data) return null;
    const d = j.data;
    if (!d.today) return null;
    /* v2.3.88 修（2026-12-22）：判定基准必须用 base（最后一根完整交易日收盘），
       不能拿 9:25 残缺的 today —— 教材与 build_cycle 注释都写明「9:25 一律用 base」。
       旧写法传 today，9:25 只有 5 家涨停，判出「涨停 48→5」，把修复日硬判成切割期。
       同时把缺口信息传进去，缺日时 cycle.js 才能降级告警而不是硬算环比。 */
    const judgeOn = d.base || d.today;
    const gap = d.staleGap || d.historyGap || null;
    const res = CYCLE.judgeCycle(judgeOn, d.history || [], { prevPhase: null, dataGap: gap });
    return res || null;
  } catch (e) {
    log('周期阶段判定获取失败：' + e.message);
    return null;
  }
}

async function jobSignal(force) {
  const today = ymd();
  const prev = readJsonl(F_SIG).filter(r => r.date === today);
  const prevLast = prev.length ? prev[prev.length - 1] : null;
  // 2026-12-14 事故自愈：已经记过一行，但 baseDate 写成了今天自己（拿自己当日涨停池冒充昨日池，
  // 候选全是一字板 → 0 只可买）。这种行必须重算一次，否则页面会一直显示错的信号。
  const compact = s => String(s || '').replace(/-/g, '');
  const badBase = prevLast && compact(prevLast.baseDate) === compact(today);
  if (prev.length && !force && !badBase) return { skipped: 'exists' };
  if (badBase) log('发现 ' + today + ' 的信号基准日错记成今天，重算一次');

  const j = await api('/api/auction');
  if (!j.ok) throw new Error('竞价接口失败：' + (j.error || '未知'));
  const data = j.data || {};
  const items = data.items || [];

  if (!items.length) {
    log('接口没返回任何竞价数据 —— 大概率休市或接口异常，今天不记样本');
    state.note = '今日无竞价数据（休市或接口异常）';
    return { skipped: 'empty' };
  }

  // 休市判定：腾讯快照的时间戳不是今天 → 返回的是上一交易日的残留
  const qt = String(items[0].quoteTime || '');
  const todayCompact = today.replace(/-/g, '');
  const isToday = qt.slice(0, 8) === todayCompact;
  if (!isToday && data.mode === 'live') {
    log('快照日期 ' + qt.slice(0, 8) + ' 不是今天（' + todayCompact + '），判定休市，不记样本');
    state.note = '今日休市';
    return { skipped: 'holiday' };
  }

  // 周期阶段（周期女王六阶段）——决定小冰实盘的仓位上限
  const cycle = await fetchCycle();

  const row = buildSignalRow(data, today, cycle);
  // 兜底防线：基准日拿成了今天自己 → 昨日涨停池不可信（候选会全是一字板），
  // 这种行必须打上标记，别让页面把它当成正常信号。
  if (compact(data.baseDate) === compact(today)) {
    row.baseBad = true;
    row.warnings = (row.warnings || []).concat([
      '基准日异常：竞价接口返回的基准日就是今天（' + data.baseDate + '），' +
      '昨日涨停池等于今日自己的池子，候选不可信；本条只作占位，服务器指数日K恢复后会自动重算'
    ]);
    log('!! 基准日异常（=今天），本条信号只作占位，候选不可信');
  }
  // 补采标注：9:30 之后才跑出来的信号，竞价快照是 9:25 冻结的（没被盘中价污染），
  // 但买点已经过了 —— 页面和 APK 都要能看出「这是补记，不是现在还能挂单」。
  const runAt = clock(new Date());
  row.catchup = runAt > 930;
  if (row.catchup) {
    row.catchupAt = fmt();
    row.catchupNote = '盘中补采：沿用 9:25 冻结竞价快照（未被盘中价污染），买点已过，只作当日记账与复盘，不可再挂单';
    row.warnings = (row.warnings || []).concat([row.catchupNote]);
  }
  // 重算时先删掉当天那行错的，避免 signals.jsonl 里同一天两份互相打架
  if (badBase) {
    const keep = readJsonl(F_SIG).filter(r => r.date !== today);
    fs.writeFileSync(F_SIG, keep.map(r => JSON.stringify(r)).join('\n') + (keep.length ? '\n' : ''), 'utf8');
  }
  appendJsonl(F_SIG, row);
  const picks = row.picks;

  state.lastTask = 'signal ' + today + '（' + picks.length + ' 只可买）';
  state.lastTaskAt = fmt();
  log('已记信号 ' + today + '：' + row.title +
    '｜周期 ' + (row.cycleName || '未知') + '（' + (row.cyclePosition || '—') + '）' +
    '｜情绪分 ' + row.heat +
    '｜候选 ' + row.total + ' 只 → 可买 S/A/B ' + picks.length + ' 只' +
    (picks.length ? '：' + picks.map(p => p.code + '(' + p.grade + p.score + ')').join(' ') : ''));

  // 顺手把当天"封住涨停持次日"的旧单补结算掉（可能昨天记的）
  try { await jobNextOpen(); } catch (e) { log('次日补结算失败：' + e.message); }
  return { ok: true, picks: picks.length };
}

/** 把 /api/auction 的返回变成一行日志（纯函数，便于 --dry 演练） */
function buildSignalRow(data, today, cycle) {
  const built = AUCTION.build(data, { holdings: [] });
  const all = built.all || [];

  const picks = [];
  const blocked = [];
  all.forEach((x) => {
    // 2026-12-07 闸门：只记录 S 级为可执行推荐；A 级进 blocked（只观察），B/C/D 完全不记。
    if (x.grade === 'A') {
      blocked.push({
        code: x.code, name: x.name, grade: x.grade, gap: x.gap,
        reason: 'A 级只观察，不挂单（T+1 回测开盘卖 -0.20%）',
      });
      return;
    }
    if (x.grade !== 'S') return;
    // 空仓红线/阶段禁止：一条都不做时不能再挂「可买」，否则页面出现「今日不参与却推荐 1 只」的自相矛盾。
    if (built.verdict && built.verdict.level === 'empty') {
      blocked.push({
        code: x.code, name: x.name, grade: x.grade, gap: x.gap,
        reason: '今日不参与（' + (built.verdict.title || '空仓') + '）'
          + (built.verdict.desc ? '：' + built.verdict.desc : ''),
      });
      return;
    }
    if (!x.buyable) {
      blocked.push({
        code: x.code, name: x.name, grade: x.grade, gap: x.gap,
        reason: x.risks && x.risks.length ? x.risks[0] : '不满足可成交条件',
      });
      return;
    }
    const buy = p2(x.aucPrice);
    picks.push({
      code: x.code, name: x.name, grade: x.grade, score: x.score, label: x.label,
      gap: p2(x.gap), buy: buy,
      stop: p2(buy * 0.965),                 // 与 buildPlan 一致：统一 -3.5%
      lu: p2(x.limitUp), preClose: p2(x.preClose),
      lbc: x.lbc, ystatus: x.ystatus,
      amountYi: x.amountYi, aucVol: x.aucVol, aucAmt: x.aucAmt, amRatio: x.amRatio, aucTurn: x.aucTurn,
      breakCount: x.breakCount, sealFund: x.sealFund,
      sector: x.sector, sectorCount: x.sectorCount,
      // ── 教材依据（庄主 + 周期女王）：随信号落盘，事后能回溯「当时为什么买」──
      firstTime: x.firstTime,
      expectation: x.expectation || null,   // 超预期判定
      resonance: x.resonance || null,       // 竞价三要素共振
      heightBlocked: !!x.heightBlocked,
      tags: x.tags || [],
      reasons: x.reasons || [],
      risks: (x.risks || []).slice(0, 3),
      rank: picks.length + 1,
    });
  });

  return {
    v: 2,
    date: today,
    at: fmt(),
    baseDate: data.baseDate || null,
    mode: data.mode || null,
    phase: built.meta.phase ? built.meta.phase.label : null,
    // ── 周期阶段（周期女王六阶段）：小冰实盘按它控仓，教材原文 ──
    cyclePhase: (cycle && cycle.phase) || null,
    cycleName: (cycle && cycle.name) || null,
    cyclePosition: (cycle && cycle.position) || null,
    cycleReason: ((cycle && cycle.reasons) || []).slice(0, 3),
    late: data.mode === 'replay',            // 开盘后才补采，竞价量价是还原的
    heat: built.verdict.heat,
    level: built.verdict.level,
    title: built.verdict.title,
    desc: built.verdict.desc,
    // ── 教材上下文：前交易日领涨 + 进攻方向 + 空仓红线 ──
    leader: built.meta.leader || null,
    direction: built.meta.direction || null,
    emptyHits: built.verdict.emptyHits || [],
    breadth: built.meta.breadth,
    sentiment: built.meta.sentiment,
    total: all.length,
    // 当日全池分数分布（10 档，0-9 分别代表 0-10 分、10-20 分…90-100 分）。
    // 只存分布不存明细：将来回看「阈值是不是越来越高」「分数有没有通胀」用得上，
    // 又不至于让日志每天多几 KB。
    dist: (function () {
      const d = new Array(10).fill(0);
      all.forEach(x => { d[Math.min(9, Math.max(0, Math.floor(x.score / 10)))]++; });
      return d;
    })(),
    picks: picks,
    blocked: blocked.slice(0, 20),
    warnings: built.meta.warnings || [],
    source: 'live_record.js v' + VERSION,
  };
}

/* ---------------- 任务二：收盘结算 ---------------- */
/** 取某只票某日的日 K（用现成接口，不自己拼 URL，保证和页面同源） */
async function barOf(code, date) {
  // 先看实时快照：交易时段内 / 刚收盘时最准，且带当日最高最低
  try {
    const q = await api('/api/quotes?codes=' + code, 12000);
    if (q.ok && q.data && q.data[code]) {
      const d = q.data[code];
      const qt = String(d.time || '');
      if (qt.slice(0, 8) === date.replace(/-/g, '') && d.high > 0 && d.low > 0) {
        return { open: d.open, high: d.high, low: d.low, close: d.price, src: 'quote', t: qt };
      }
    }
  } catch (e) { /* 落到日 K */ }
  try {
    const k = await api('/api/kline?code=' + code + '&n=12', 15000);
    if (k.ok && k.data) {
      const row = k.data.find(r => String(r.date).replace(/-/g, '') === date.replace(/-/g, ''));
      if (row && row.high > 0) {
        return { open: row.open, high: row.high, low: row.low, close: row.close, src: 'kline' };
      }
    }
  } catch (e) { /* ignore */ }
  return null;
}

function settledKeys() {
  const m = {};
  readJsonl(F_RES).forEach(r => {
    if (r.amend) return;              // 修正行单独判断
    m[r.date + '|' + r.code] = r;
  });
  return m;
}

async function jobSettle(date) {
  const sig = readJsonl(F_SIG).filter(r => r.date === date).pop();
  if (!sig) { log('没有 ' + date + ' 的信号记录，无法结算'); return { skipped: 'nosignal' }; }
  if (!sig.picks || !sig.picks.length) { log(date + ' 当天没有可买标的，无需结算'); return { skipped: 'nopick' }; }

  const today = ymd();
  if (date === today && clock() < T_SETTLE) {
    return { skipped: 'tooearly' };
  }

  const done = settledKeys();
  const pending = sig.picks.filter(p => !done[date + '|' + p.code]);
  if (!pending.length) return { skipped: 'done' };

  let n = 0, fail = 0;
  const rows = [];
  for (const p of pending) {
    const bar = await barOf(p.code, date);
    if (!bar) { fail++; log('  ' + p.code + ' ' + date + ' 拿不到日线，下轮重试'); continue; }
    const st = LIVE.settleTrade({ buy: p.buy, stop: p.stop, lu: p.lu }, bar, null);
    const row = {
      v: 1, date: date, code: p.code, name: p.name, grade: p.grade, score: p.score,
      rank: p.rank,
      buy: p.buy, stop: p.stop, lu: p.lu,
      open: p2(bar.open), high: p2(bar.high), low: p2(bar.low), close: p2(bar.close),
      hitStop: st.hitStop, touchLu: st.touchLu, sealLu: st.sealLu,
      exitType: st.exitType, exitPx: st.exitPx,
      ret: st.ret, retReal: st.retReal,
      pendingNext: st.needNext,        // 封住涨停 → 次日开盘卖，等 09:31 补
      src: bar.src,
      settledAt: fmt(),
    };
    appendJsonl(F_RES, row);
    rows.push(row);
    n++;
    await new Promise(r => setTimeout(r, 120));   // 别把免费接口打挂
  }

  state.lastTask = 'settle ' + date + '（' + n + ' 笔）';
  state.lastTaskAt = fmt();
  // T+1 下 15:02 这一趟基本都拿不到结果（ret=null，等次日开盘），
  // 平均收益只对有结果的笔算，否则会把「待次日」显示成 0%。
  const real = rows.filter(r => r.ret != null);
  if (real.length) {
    const avg = real.reduce((s, r) => s + r.ret, 0) / real.length;
    log('已结算 ' + date + '：' + real.length + ' 笔，平均 ' + (avg > 0 ? '+' : '') + avg.toFixed(2) + '%｜' +
      real.map(r => r.code + ' ' + r.exitType + ' ' + (r.ret > 0 ? '+' : '') + r.ret + '%').join('，'));
  }
  if (real.length < rows.length) {
    log('另有 ' + (rows.length - real.length) + ' 笔按 T+1 规则要等次日开盘才能卖出，明早 09:31 自动补结算');
  } else if (!rows.length && fail) {
    log('!! ' + date + ' 有 ' + fail + ' 笔拿不到日线，未结算（稍后自动重试）');
  }
  return { ok: true, settled: n, fail: fail };
}

/* ---------------- 任务三：次日开盘补结算 ----------------
 * T+1 下这一趟是主力：所有当日买入的票都要等次日开盘才卖得掉，
 * 所以每天要把「pendingNext」的记录用次日开盘价补结算掉。
 * （旧 T+0 口径只有封板票才走这里，名字里的「封板票」已经过时） */
async function jobNextOpen() {
  const all = readJsonl(F_RES);
  const amended = {};
  all.forEach(r => { if (r.amend) amended[r.date + '|' + r.code] = true; });
  const pend = all.filter(r => r.pendingNext && !r.amend && !amended[r.date + '|' + r.code]);
  if (!pend.length) return { skipped: 'none' };

  const today = ymd();
  if (clock() < T_NEXT) return { skipped: 'tooearly' };   // 还没开盘，拿不到次日开盘价

  let n = 0;
  for (const r of pend) {
    if (r.date === today) continue;   // 今天封板的票明天才结算
    let bar2 = null;
    try {
      const q = await api('/api/quotes?codes=' + r.code, 12000);
      if (q.ok && q.data && q.data[r.code]) {
        const d = q.data[r.code];
        if (String(d.time || '').slice(0, 8) === today.replace(/-/g, '') && d.open > 0) {
          bar2 = { open: d.open };
        }
      }
    } catch (e) { /* ignore */ }
    if (!bar2) { log('  ' + r.code + ' 拿不到今日开盘价，下轮再试'); continue; }

    const st = LIVE.settleTrade(
      { buy: r.buy, stop: r.stop, lu: r.lu },
      { open: r.open, high: r.high, low: r.low, close: r.close },
      bar2
    );
    appendJsonl(F_RES, Object.assign({}, r, {
      amend: true, exitType: st.exitType, exitPx: st.exitPx,
      ret: st.ret, retReal: st.retReal, nextOpen: p2(bar2.open),
      pendingNext: false, settledAt: fmt(),
    }));
    n++;
    log('  补结算 ' + r.code + '（' + r.date + ' 封板）→ 次日开盘 ' + p2(bar2.open) + ' 卖，' + (st.ret > 0 ? '+' : '') + st.ret + '%');
    await new Promise(res => setTimeout(res, 150));
  }
  if (n) { state.lastTask = 'nextopen +' + n; state.lastTaskAt = fmt(); }
  return { ok: true, amended: n };
}

/* ---------------- 任务四：小冰实盘模拟交易 ----------------
 * 从 9:30 起，用 5 万本金模拟交易（不接真实下单）。
 * 账本是「单一跨日持久账本」account.json：cash / positions / trades 跨日延续，
 * 昨日买入的持仓今天仍在，T+1 卖出判断依赖它。有记忆、全自动，无需手动启动。
 * 每日新动作 append 到 papersim.jsonl 事件流水，便于追溯。 */
function readPaperSim() {
  // 跨日账本：读 account.json；不存在则全新 10 万空仓
  if (!fs.existsSync(PS_ACCT)) {
    return { capital: 100000, cash: 100000, positions: [], trades: [], updatedAt: null };
  }
  try {
    const d = JSON.parse(fs.readFileSync(PS_ACCT, 'utf8'));
    return { capital: d.capital || 100000, cash: d.cash != null ? d.cash : 100000,
             positions: d.positions || [], trades: d.trades || [],
             updatedAt: d.updatedAt || null };
  } catch (e) {
    log('小冰实盘账本损坏，回退空账本：' + e.message);
    return { capital: 100000, cash: 100000, positions: [], trades: [], updatedAt: null };
  }
}

function writePaperSim(data) {
  ensureDir(PS_DIR);
  const state = { capital: data.capital || 100000, cash: data.cash,
                  positions: data.positions || [], trades: data.trades || [],
                  updatedAt: fmt() };
  const tmp = PS_ACCT + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, PS_ACCT);
  return state;
}

function appendPaperSimEvents(events) {
  if (!events || !events.length) return;
  ensureDir(LIVE_DIR);
  try {
    const fd = fs.openSync(PS_LOG, 'a');
    events.forEach(e => {
      fs.writeSync(fd, JSON.stringify(Object.assign({ at: fmt() }, e)) + '\n');
    });
    fs.closeSync(fd);
  } catch (e) { log('小冰实盘事件流水写入失败：' + e.message); }
}

async function jobPaperSim() {
  const today = ymd();
  const sig = readJsonl(F_SIG).filter(r => r.date === today).pop();
  if (!sig) return { skipped: 'nosignal' };           // 还没采到竞价信号

  // 读跨日账本：昨日持仓 + 现金都在这里（记忆）
  const acct = readPaperSim();
  const codes = new Set();
  (sig.picks || []).forEach(p => { if (p.code) codes.add(p.code); });
  (acct.positions || []).forEach(p => { if (p.code && !p.sold) codes.add(p.code); });
  if (!codes.size) return { skipped: 'nocodes' };

  const quotes = {};
  try {
    const q = await api('/api/quotes?codes=' + [...codes].join(','), 15000);
    if (q.ok && q.data) Object.assign(quotes, q.data);
  } catch (e) { /* 报价失败则本轮跳过，不硬凑 */ }

  const r = PS.tick(
    { capital: acct.capital, cash: acct.cash, positions: acct.positions, trades: acct.trades },
    sig, quotes, {
      now: new Date(), date: today, capital: acct.capital || 100000,
      // 周期阶段（周期女王六阶段）→ 教材仓位上限
      phase: sig.cyclePhase || null,
      phaseName: sig.cycleName || null
    }
  );

  // 有动作才写账本 + 事件流水；无动作账本不动（避免无意义写盘）
  if (r.actions && r.actions.length) {
    writePaperSim({ capital: r.capital, cash: r.cash, positions: r.positions, trades: r.trades });
    appendPaperSimEvents(r.actions);
    state.lastTask = 'papersim ' + today + '（' + r.actions.length + ' 笔）';
    state.lastTaskAt = fmt();
    log('小冰实盘 ' + today + '：' + r.actions.map(a =>
      (a.type === 'buy' ? '买 ' : '卖 ') + a.name + ' ' + a.price + '×' + a.shares).join('；'));
    return { ok: true, actions: r.actions.length };
  }
  return { skipped: 'noaction' };
}

/* ---------------- 调度 ---------------- */
let busy = false;

async function tick(once) {
  if (busy) return;
  busy = true;
  try {
    const now = new Date();
    const wd = now.getDay();
    const today = ymd(now);
    const ck = clock(now);

    // 周末不干活（节假日靠接口返回的数据日期判定）
    if (wd === 0 || wd === 6) {
      state.note = '周末休市';
      return;
    }

    // 周末写下的标记不能带进工作日，否则整个周一都显示「周末休市」
    if (state.note === '周末休市') state.note = '';

    const canRun = await ensureService();
    if (!canRun) return;

    // 3) 次日开盘补结算（每 2 分钟最多试一次，失败了才需要重试）
    if (ck >= T_NEXT && canTry('nextopen', 120000)) {
      try { await jobNextOpen(); } catch (e) { log('次日补结算异常：' + e.message); }
    }

    // 1) 9:25 采集（开机晚了也补，mode=replay 会用 9:30 第一根还原竞价价）
    if (ck >= T_SIGNAL && ck < T_NEXT_DAY_GUARD && canTry('signal', 120000)) {
      try { await jobSignal(false); } catch (e) { log('采集信号失败：' + e.message); }
    }

    // 2) 收盘结算
    if (ck >= T_SETTLE && canTry('settle', 120000)) {
      try { await jobSettle(today); } catch (e) { log('收盘结算失败：' + e.message); }
    }

    // 4) 小冰实盘模拟交易（9:30 起，每 1 分钟最多跑一次；只买当日竞价信号）
    if (ck >= T_PAPERSIM && ck < T_SETTLE && canTry('papersim', 60000)) {
      try { await jobPaperSim(); } catch (e) { log('小冰实盘异常：' + e.message); }
    }
  } catch (e) {
    log('!! 调度异常：' + e.message);
  } finally {
    writeStatus();
    busy = false;
    if (once) process.exit(0);
  }
}

function printStatus() {
  const sig = readJsonl(F_SIG);
  const res = readJsonl(F_RES);
  const st = LIVE.stats(sig, res, AUCTION.BACKTEST_BASE);
  console.log('\n=== 实盘日志 ===');
  console.log(' 信号 ' + sig.length + ' 个交易日，结果 ' + res.length + ' 行（含修正）');
  if (sig.length) console.log(' 最近一次采集：' + (sig[sig.length - 1].at || sig[sig.length - 1].date));
  const si = LIVE.statusInfo(fs.existsSync(F_ST) ? JSON.parse(fs.readFileSync(F_ST, 'utf8')) : null);
  console.log(' 采集器：' + si.text);
  console.log('        ' + si.detail);
  console.log('\n=== 胜率（与回测同口径）===');
  ['S', 'A', 'B', '*'].forEach(g => {
    const s = st.byGrade[g];
    if (!s || !s.n) return;
    const nm = g === '*' ? '全部' : g + ' 级';
    console.log(' ' + nm.padEnd(6) + ' ' + String(s.n).padStart(4) + ' 笔  胜率 ' +
      String(s.winRate).padStart(5) + '%  均值 ' + (s.avg > 0 ? '+' : '') + s.avg + '%  盈亏比 ' + (s.plRatio || '—'));
  });
  if (st.trades) {
    console.log('\n 现实口径（卖出打 0.5% 折）S+A 均值 ' + st.real.top.avg + '%');
    console.log(' 每日 1 只 × 20% 仓：累计 ' + st.equity.totalRet + '%，最大回撤 ' +
      st.equity.maxDrawdown + '%，最长连亏 ' + st.equity.maxLoseStreak + ' 笔');
  }
  console.log('\n 结论：' + st.verdict);
  console.log('');
}

function verify() {
  const sig = readJsonl(F_SIG);
  const res = readJsonl(F_RES);
  let bad = 0;
  sig.forEach(r => {
    if (!r.date || !Array.isArray(r.picks)) { bad++; console.log(' 坏行(信号)：' + JSON.stringify(r).slice(0, 80)); }
  });
  res.forEach(r => {
    if (!r.date || !r.code || r.ret == null) { bad++; console.log(' 坏行(结果)：' + JSON.stringify(r).slice(0, 80)); }
  });
  console.log('自检：信号 ' + sig.length + ' 行，结果 ' + res.length + ' 行，坏行 ' + bad);
  console.log('位置：' + LIVE_DIR);
  return bad;
}

/* ---------------- 入口 ---------------- */
(async function main() {
  const argv = process.argv.slice(2);
  ensureDir(LIVE_DIR);

  if (argv.includes('--status')) { printStatus(); return; }
  if (argv.includes('--verify')) { process.exit(verify() ? 1 : 0); }
  if (argv.includes('--dry')) {
    // 演练：拿一份本地竞价样本走一遍打分，不写日志、不联网
    // 用法：node server/live_record.js --dry [json文件]
    const fi = argv.indexOf('--dry');
    const arg = argv[fi + 1];
    const file = arg && !arg.startsWith('--') ? path.resolve(arg) : path.join(ROOT, 'data', '_auc_probe.json');
    if (!fs.existsSync(file)) { console.log('找不到样本文件：' + file); process.exit(1); }
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    const data = j.data || j;
    const row = buildSignalRow(data, ymd());
    console.log('\n=== 演练 ' + path.basename(file) + '（不写日志）===');
    console.log(' 情绪 ' + row.heat + ' 分 · ' + row.title + '｜' + row.desc);
    console.log(' 参与打分 ' + row.total + ' 只 → 可买 S/A/B ' + row.picks.length + ' 只');
    if (row.picks.length) {
      row.picks.forEach(p => console.log('   ' + p.grade + ' ' + p.code + ' ' + p.name +
        ' 分' + p.score + ' 高开' + p.gap + '% 买' + p.buy + ' 止损' + p.stop + ' 目标' + p.lu));
    }
    if (row.blocked.length) {
      console.log(' 不可成交（记下来只为复盘）:');
      row.blocked.slice(0, 5).forEach(b => console.log('   ' + b.grade + ' ' + b.code + ' ' + b.name + ' —— ' + b.reason));
    }
    console.log('');
    return;
  }
  if (argv.includes('--signal')) {
    state.mode = 'oneshot';
    if (!(await ensureService())) process.exit(1);
    await jobSignal(true); writeStatus(); return;
  }
  const si = argv.indexOf('--settle');
  if (si >= 0) {
    state.mode = 'oneshot';
    if (!(await ensureService())) process.exit(1);
    await jobSettle(argv[si + 1] || ymd()); writeStatus(); return;
  }
  if (argv.includes('--nextopen')) {
    state.mode = 'oneshot';
    if (!(await ensureService())) process.exit(1);
    await jobNextOpen(); writeStatus(); return;
  }
  if (argv.includes('--now')) { state.mode = 'oneshot'; await tick(true); return; }

  // 默认常驻：已经有一个在跑就别再起一个
  const other = runningPid();
  if (other) {
    console.log('已有采集器在运行（PID ' + other + '），本次不重复启动。');
    return;
  }
  log('实盘采集器启动 v' + VERSION + '｜PID ' + process.pid + '｜端口 ' + PORT);
  log('任务表：09:25 采信号 → 15:02 结算 → 次日 09:31 补结算封板票');
  writeStatus();
  await tick(false);
  setInterval(() => { tick(false); }, 20000);
  // 心跳：即使不 busy 也每分钟写一次，页面据此判断"还活着"
  setInterval(() => { writeStatus(); }, 60000);

  process.on('SIGINT', () => { log('收到停止信号，退出'); process.exit(0); });
  process.on('uncaughtException', e => { log('!! 未捕获异常：' + (e && e.message)); });
})().catch(e => { log('启动失败：' + (e && e.message)); process.exit(1); });
