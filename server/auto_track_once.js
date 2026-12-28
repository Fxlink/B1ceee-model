/**
 * auto_track_once.js —— 自动跟踪（推荐即视为已买，固定 1 手）
 *
 * 设计：
 *  - 由服务端调度线程在 9:24~15:05 周期性调用，不依赖浏览器是否打开；
 *  - 取 /api/auction（服务端已冻结的当日快照）→ AUCTION.build → 四套战法各自 pick；
 *  - 四套分开记账（同一票被多套推荐 = 多条记录，前端标「共振」）；
 *  - 成本＝当日开盘价（9:31 后取），数量固定 100 股；
 *  - 到计划卖出日（D2）收盘后自动结算归档；
 *  - 落盘 data/live/auto-track/<auctionDate>.json，可重复执行（幂等）。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const vm = require('vm');
const { spawn } = require('child_process');
const { whyFor } = require('../js/buy-why.js');

const ROOT = path.resolve(__dirname, '..');
const BASE = process.env.XB_API || 'http://127.0.0.1:8765';
const DIR = path.join(ROOT, 'data', 'live', 'auto-track');
const LED = require(path.join(__dirname, 'live_ledger.js'));
// v2.3.0 教材边界层：回封买点判定（纯函数，可单测）
const POLICY = require(path.join(ROOT, 'js', 'policy230.js'));
// 小冰取长补短：模式×周期 胜率/期望择优层（纯函数，可单测）
const MODE_SELECT = require(path.join(ROOT, 'js', 'mode_select.js'));

/** 教材统一时间闸门：10:30 后不再开新仓（庄主/龙行刺多篇一致） */
const CUTOFF_HM = 1030;

function getJSON(p, timeout) {
  return new Promise((resolve, reject) => {
    const req = http.get(BASE + p, { timeout: timeout || 45000 }, r => {
      let d = '';
      r.setEncoding('utf8');
      r.on('data', c => { d += c; });
      r.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout ' + p)); });
    req.on('error', reject);
  });
}

function pad(n) { return (n < 10 ? '0' : '') + n; }

/**
 * 盘中成交即时推飞书（v2.3.106）
 * ------------------------------------------------------------
 * 用户口径（2026-12-25）：四人里谁在盘中买进去了，那一秒就推一条，不要等到收盘复盘。
 * 这里只负责在成交点拉起 python 推送脚本；文案与去重都在 feishu_push.py（--mode fill），
 * 同一天同一门同一票只推一次（data/live/feishu-filled-<date>.txt 记标记）。
 * 异步 spawn，不阻塞每分钟的主循环；失败只打日志，绝不能影响记账。
 */
function _appendPushLog(msg) {
  const d = new Date();
  const p = n => (n < 10 ? '0' : '') + n;
  const stamp = '[' + d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
    ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()) + '] ';
  try {
    fs.appendFileSync(path.join(ROOT, 'data', 'live', 'feishu-push.log'), stamp + msg + '\r\n', 'utf8');
  } catch (e) {}
  console.log('  ' + msg);
}

/**
 * 找 python：bridge 常以 SYSTEM 身份起，此时 LOCALAPPDATA 指向 systemprofile，
 * 那里没有 Python，v2.3.106 的 spawn 于是 ENOENT 静默失败（2026-12-28 三笔成交一条都没推出去）。
 */
function _findPy() {
  const cands = [];
  if (process.env.XB_PY) cands.push(process.env.XB_PY);
  const roots = [process.env.LOCALAPPDATA || '', 'C:\\Users\\Administrator\\AppData\\Local'];
  roots.filter(Boolean).forEach(r => {
    ['Python313', 'Python312', 'Python311', 'Python310'].forEach(v => {
      cands.push(path.join(r, 'Programs', 'Python', v, 'python.exe'));
    });
  });
  for (const p of cands) {
    try { if (fs.existsSync(p)) return p; } catch (e) {}
  }
  return 'python';
}

function notifyFill(rec, strategy, side, srcDate) {
  const { execFileSync } = require('child_process');
  const py = _findPy();
  const argv = [path.join(__dirname, 'feishu_push.py'), '--mode', 'fill',
    '--code', String(rec.code), '--strategy', String(strategy || rec.account || '')];
  if (side === 'sell') {
    // v2.3.107：卖出时平仓记录写在「买入日」文件里，要按 sourceDate 去取那条已了结记录
    argv.push('--side', 'sell');
    if (srcDate) argv.push('--date', String(srcDate));
  }
  const tag = (side === 'sell' ? 'sell ' : 'buy ') + String(rec.code) + '/' + String(strategy || rec.account || '');
  // v2.3.115：改同步执行并把结果写进 feishu-push.log。原来异步 spawn + stdio:'ignore'，
  // 一旦 python 起不来就静默失败，日志里连一行都没有，等于功能假通。
  try {
    // 不传 encoding：拿 Buffer 自己按 utf8 解，Windows 默认按 GBK 解会把中文日志变乱码
    const out = execFileSync(py, argv, {
      cwd: ROOT, timeout: 15000, windowsHide: true,
      env: Object.assign({}, process.env, { PYTHONIOENCODING: 'utf-8' })
    });
    _appendPushLog('fill ok: ' + tag + ' | ' + String(out.toString('utf8')).trim().slice(0, 120));
  } catch (e) {
    const det = (((e.stdout || '').toString('utf8')) + ((e.stderr || '').toString('utf8')) + (e.message || '')).replace(/[\r\n]+/g, ' ').slice(0, 300);
    _appendPushLog('fill FAIL: ' + tag + ' | py=' + py + ' | ' + det);
  }
}
function nextTradeDay(ymd) {
  const d = new Date(ymd.slice(0, 4) + '-' + ymd.slice(4, 6) + '-' + ymd.slice(6, 8) + 'T00:00:00');
  do { d.setDate(d.getDate() + 1); } while (d.getDay() === 0 || d.getDay() === 6);
  return '' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate());
}

function loadEngines() {
  global.window = global;
  global.self = global;
  // auction.js 顶部的 TB / BOARD / LXS 是「教材细则引擎」，不是战法模块——名字相近但职责不同
  global.TEXTBOOK = require(path.join(ROOT, 'js', 'textbook.js'));
  global.BOARD = require(path.join(ROOT, 'js', 'board.js'));
  global.LXS = require(path.join(ROOT, 'js', 'textbook_lxs.js'));
  global.POLICY = POLICY;   // auction.js 里的边界层审计要用（浏览器端由 index.html 先加载）
  vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'js', 'auction.js'), 'utf8'), { filename: 'auction.js' });
  const CYCLE = require(path.join(ROOT, 'js', 'cycle.js'));
  const ZZ_CYCLE = require(path.join(ROOT, 'js', 'zz_cycle.js'));
  const LXS_CYCLE = require(path.join(ROOT, 'js', 'lxs_cycle.js'));
  return {
    AUCTION: global.AUCTION,
    AO: require(path.join(ROOT, 'js', 'auction_order.js')),
    ZZ: require(path.join(ROOT, 'js', 'zhuangzhu.js')),
    ZQ: require(path.join(ROOT, 'js', 'zqnvwang.js')),
    LXS_ENG: require(path.join(ROOT, 'js', 'lxs.js')),
    CYCLE: CYCLE,
    ZZ_CYCLE: ZZ_CYCLE,
    LXS_CYCLE: LXS_CYCLE,
    STYLE: require(path.join(ROOT, 'js', 'market_style.js'))
  };
}

function strategise(result, cycleRes, zzRes, lxsRes) {
  const all = (result && result.all) || [];
  const maxBoards = all.length ? Math.max.apply(null, all.map(x => Number(x.lbc) || 0)) : 0;
  let teamGap = null;
  if (maxBoards >= 2) {
    teamGap = 0;
    for (let b = 2; b <= maxBoards; b++) if (!all.some(x => (Number(x.lbc) || 0) === b)) teamGap++;
  }
  const picks = ((result && result.picks) || []).concat((result && result.watch) || []);
  const ctx = { cycle: cycleRes || null, zzCycle: zzRes || null, lxsCycle: lxsRes || null, maxBoards: maxBoards || null, teamGap: teamGap,
                leader: (result && result.leader) || null };
  return { picks, ctx, maxBoards, teamGap };
}

function numOf(txt) {
  const m = String(txt || '').match(/(\d+(?:\.\d+)?)/);
  return m ? Number(m[1]) : null;
}

function httpsJSON(url) {
  return new Promise((resolve, reject) => {
    const req = require('https').get(url, { timeout: 20000, headers: { 'User-Agent': 'Mozilla/5.0' } }, r => {
      let d = '';
      r.setEncoding('utf8');
      r.on('data', c => { d += c; });
      r.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('https timeout')); });
    req.on('error', reject);
  });
}

function round2(x) { return Math.round(x * 100) / 100; }

/* ---------------- 风控兜底止损（教材外，只防「破位一路阴跌扛到底」） ----------------
 * 教材卖点永远优先，兜底只在教材卖点没触发时才生效：
 *  - 小冰同学：教材本身就是「破计划止损位就走」，自己的 planStop 说了算，不套兜底；
 *  - 庄主：教材「收盘确认破买入日最低价 → 次日开盘走」，盘中不怂，所以兜底放到 -8%；
 *  - 周期女王：教材「示弱即走」，破买入日最低价的规则排在前，兜底 -5% 只补没有低点参考的仓位；
 *  - 龙行刺：固定 4% 止损，自带 stopPct，不用兜底。
 * 想调松/调紧就改这张表，不用动逻辑。 */
const RISK_GUARD_PCT = { zhuangzhu: 8, zqnvwang: 5 };

/**
 * 周期女王是否必须「先冲高、再回落进区间」才买（教材：回踩低吸 / 风雨杀下来）。
 * true  = 严格按教材，只做回踩（成交笔数会明显变少，但不会追高）
 * false = 只要现价落进买点区间就算（旧行为，等于允许平开/阴跌直接接）
 * 想回退旧行为，把这里改成 false 即可，不用动逻辑。
 */
const ZQN_NEED_PULLBACK = true;

/* ---------------- 三家「像本人操作实盘」的硬口径（v2.3.29） ----------------
 * 用户 2026-12-14：庄主 / 周期女王 / 龙行刺 各守本派，就像本人自己下单。
 * 庄主教材原话是「只给 1 只主买，其余达标票进备选」——所以备选不进仓，
 * 只在页面上挂一条观察；不去替本人「多分几只」。
 * 想恢复「主买 + 备选都买」：把这里改成 false。 */
const ZZ_ONLY_MAIN = true;

/* ---------------- 小冰同学＝集大成：四家教材买点并集（v2.3.29） ----------------
 * 用户口径（2026-12-14）：小冰同学可以结合所有教材；庄主/周期女王/龙行刺各守本派，
 * 像本人操作实盘一样，不掺别人的口径。
 * 所以三家的 cands 原样不动；这里额外把「三家当天成立的买点」并进 xiaobing 账户：
 *   - 同一只票在 xiaobing 名下只留一条（去重），记 fromTeach＝买点来自谁、alsoBy＝还有谁认可；
 *   - 买价/止损/卖出口径一律沿用「给出这个买点的那家教材」，不自己拍数字；
 *   - 一字板仍然谁都不买（执行层照拦）。
 * 想关掉并集、让小冰回到原来的 S 级强中强单一口径：把 enable 改成 false。 */
const TEACH_LABEL = { xiaobing: '小冰同学', zhuangzhu: '庄主', zqnvwang: '周期女王', lxs: '龙行刺' };
// 同一只票被多家选中时，谁的买点口径优先（越靠前越优先）
const XB_UNION_SRC_ORDER = ['lxs', 'zhuangzhu', 'zqnvwang'];

const XB_UNION = (function () {
  const def = { enable: true, maxPositions: 3, totalPct: 60, perStockMaxPct: 20 };
  try {
    const c = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'live', 'xiaobing-union.json'), 'utf8'));
    return Object.assign(def, c || {});
  } catch (e) { return def; }
})();

/**
 * 把小冰同学变成「集大成者」：三家教材当天成立的买点并进 xiaobing 账户。
 * 纯函数：不改入参对象里的 strategy，返回新的候选数组，方便单测。
 * @param {Array} cands 四家候选（strategy 已就位）
 * @param {object} opts {enable,maxPositions,totalPct}
 */
function buildXiaobingUnion(cands, opts) {
  const o = Object.assign({ enable: true }, opts || {});
  const list = (cands || []).slice();
  if (!o.enable) return { cands: list, added: 0, marked: 0 };

  const byCode = {};
  list.forEach(c => {
    if (!c || !c.code) return;
    if (c.watchOnly) return;          // 观察票（庄主备选）不参与并集，免得被当成买点
    const k = String(c.code);
    (byCode[k] = byCode[k] || []).push(c);
  });

  let added = 0, marked = 0;
  Object.keys(byCode).forEach(code => {
    const group = byCode[code];
    const self = group.filter(c => c.strategy === 'xiaobing');
    const others = group.filter(c => c.strategy !== 'xiaobing');
    if (!others.length) return;

    // ① 小冰本源已经选中这只票：只补「另几家也认可」的标注，不重复建单
    if (self.length) {
      const from = Array.from(new Set(others.map(c => c.strategy)));
      self.forEach(s => {
        s.alsoBy = Array.from(new Set((s.alsoBy || []).concat(from)))
          .filter(x => x && x !== 'xiaobing');
      });
      marked++;
      return;
    }

    // ② 本源没选、三家有人选：按优先级挑一家做买点来源，其余记为 alsoBy
    const sorted = others.slice().sort((a, b) =>
      XB_UNION_SRC_ORDER.indexOf(a.strategy) - XB_UNION_SRC_ORDER.indexOf(b.strategy));
    const src = sorted[0];
    const alsoBy = Array.from(new Set(sorted.slice(1).map(c => c.strategy)))
      .filter(x => x && x !== src.strategy);
    list.push(Object.assign({}, src, {
      strategy: 'xiaobing',      // 记账进小冰同学账户
      teach: src.strategy,       // 但买点/止损/卖出一律按这家教材
      fromTeach: src.strategy,
      alsoBy: alsoBy,
      pct: 20, basePct: 20,
      planText: (src.planText || '') + '｜小冰同学沿用' +
        (TEACH_LABEL[src.strategy] || src.strategy) + '口径'
    }));
    added++;
  });

  return { cands: list, added: added, marked: marked };
}

/* ---------------- 资金账本：跨日结算 + 真实下单时间 ---------------- */

function hms(d) {
  const p = n => (n < 10 ? '0' : '') + n;
  return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

/** 'HH:MM:SS' → HHMM 数字（与 CUTOFF_HM / todayHm 同口径）；解析不出返回 null */
function hmOf(t) {
  if (!t) return null;
  const p = String(t).split(':').map(Number);
  if (p.length < 2 || !isFinite(p[0])) return null;
  return p[0] * 100 + p[1];
}

/** 取一条 alert 的日期（YYYYMMDD）；缺省从 ts 前 8 位兜底 */
function alertDate(z) {
  if (z && z.date && /^\d{8}$/.test(String(z.date))) return String(z.date);
  if (z && z.ts) { const m = String(z.ts).match(/(\d{8})/); if (m) return m[1]; }
  return null;
}

/** 判定 alert 时刻是否在 10:30 之后（优先 at，其次 ts 里的 HH:MM:SS） */
function alertAfterCutoff(z) {
  const hm = hmOf(z.at) != null ? hmOf(z.at) : hmOf(String(z.ts || '').slice(9, 17));
  return hm != null && hm > CUTOFF_HM;
}

/**
 * 归一化午后观察样本（v2.3.35）：给历史旧记录补 afterCutoff 标记与样本元信息。
 * 幂等：已有回填结果不覆盖；早盘事件（afterCutoff=false）不补样本字段。
 * 样本口径：假设次日收盘卖出，与实盘 T+1「D2 收盘卖」一致，供早盘/午后胜率对照。
 */
function normalizeAlert(z) {
  if (!z || typeof z !== 'object') return z;
  const d = alertDate(z);
  if (z.afterCutoff == null) z.afterCutoff = alertAfterCutoff(z);
  if (!z.afterCutoff) return z;
  if (!d) return z;
  if (z.sampleDate == null) z.sampleDate = d;
  if (z.samplePrice == null) z.samplePrice = z.price != null ? Number(z.price) : null;
  if (z.sampleLimitUp == null) z.sampleLimitUp = z.limitUp != null ? Number(z.limitUp) : null;
  if (z.nextDate == null) z.nextDate = nextTradeDay(d);
  if (z.nextStatus == null) z.nextStatus = 'pending';
  if (!z.reason) z.reason = '10:30 后午后观察，实盘未参与，仅留样本';
  return z;
}

function normalizeAlerts(alerts) {
  if (!Array.isArray(alerts)) return [];
  return alerts.map(normalizeAlert);
}

/** 把结论写回「买入那天的账本文件」，让历史页与资金账本对得上 */
function closeRecordInFile(pos, res) {
  if (!pos || !pos.sourceDate) return;
  const f = path.join(DIR, pos.sourceDate + '.json');
  let doc = null;
  try { doc = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return; }
  const r = (doc.records || []).find(x => x.id === pos.id);
  if (!r) return;
  r.status = 'closed';
  r.closePrice = res.closePrice;
  r.closeReason = res.reason;
  r.pnlAmount = res.netPnl;          // 已扣双边费用
  r.pnlPct = res.netPct;
  r.pnlGross = res.grossPnl;
  r.sellFee = res.sellFee;
  r.closedAt = new Date().toISOString();
  try { fs.writeFileSync(f, JSON.stringify(doc, null, 1), 'utf8'); } catch (e) { }
}

const CLOSE_JSON = path.join(ROOT, 'data', 'close_prices.json');

/** 卖出日收盘价缓存（"code|YYYYMMDD" -> 收盘价），由 export_close_prices.py 生成 */
function loadClosePrices() {
  try { return JSON.parse(fs.readFileSync(CLOSE_JSON, 'utf8')) || {}; } catch (e) { return {}; }
}

/** 账本里所有"已过卖出日还挂着"的 (code|卖出日) */
function overduePairs(led, date) {
  const set = new Set();
  Object.keys(led.accounts || {}).forEach(k => ((led.accounts[k] || {}).positions || []).forEach(p => {
    if (p && p.code && p.sellDate && String(date) > String(p.sellDate)) set.add(String(p.code) + '|' + p.sellDate);
  }));
  return Array.from(set);
}

/** 缺哪个就补哪个：缓存 → 本地服务 /api/kline（腾讯/东财网络前复权日K）→ psql 直查 daily_bars；
 *  都拿不到就原样返回，绝不编价格、绝不拿今天的现价顶替 */
async function ensureClosePrices(pairs) {
  const want = (pairs || []).slice();
  let have = loadClosePrices();
  let missing = want.filter(x => !(Number(have[x]) > 0));
  if (!missing.length) return have;

  const got = await readCloseViaKline(missing);
  if (Object.keys(got).length) {
    have = Object.assign({}, have, got);
    saveClosePrices(have);
    missing = want.filter(x => !(Number(have[x]) > 0));
    if (!missing.length) return have;
  }

  const got2 = readCloseViaPsql(missing);
  if (Object.keys(got2).length) {
    have = Object.assign({}, have, got2);
    saveClosePrices(have);
  }
  return have;
}

/** 用本地服务 /api/kline 取日线收盘价（腾讯/东财网络前复权日K，不依赖通达信本地客户端） */
async function readCloseViaKline(keys) {
  const out = {};
  const byCode = {};
  keys.forEach(k => {
    const i = k.indexOf('|');
    (byCode[k.slice(0, i)] = byCode[k.slice(0, i)] || []).push(k.slice(i + 1));
  });
  for (const code of Object.keys(byCode)) {
    try {
      const j = await getJSON('/api/kline?code=' + code + '&n=120', 30000);
      const rows = (j && j.data) || [];
      rows.forEach(r => {
        const d = String(r.date || '').replace(/-/g, '');
        const key = code + '|' + d;
        if (byCode[code].indexOf(d) >= 0 && Number(r.close) > 0) out[key] = Number(r.close);
      });
    } catch (e) {
      // 单只取不到不影响其它票
    }
  }
  return out;
}

/** 用本机 psql 直查 daily_bars 的收盘价，返回 {"code|date": close} */
function readCloseViaPsql(keys) {
  const out = {};
  const psqlCands = [
    path.join(ROOT, 'pg', 'pgsql', 'bin', 'psql.exe'),
    path.join(ROOT, 'pg', 'bin', 'psql.exe'),
    'psql'
  ];
  let psql = null;
  for (const c of psqlCands) {
    if (c === 'psql') { psql = c; break; }
    if (fs.existsSync(c)) { psql = c; break; }
  }
  const list = keys.map(k => {
    const i = k.indexOf('|');
    return "('" + k.slice(0, i) + "','" + k.slice(i + 1) + "')";
  }).join(',');
  const sql = "select code||'|'||to_char(trade_date,'YYYYMMDD')||'|'||c from daily_bars where " +
    "(code, to_char(trade_date,'YYYYMMDD')) in (" + list + ")";
  try {
    const { execFileSync } = require('child_process');
    const env = Object.assign({}, process.env, { PGPASSWORD: '' });
    const r = execFileSync(psql, ['-w', '-h', '127.0.0.1', '-p', String(process.env.XB_PGPORT || 5433),
      '-U', process.env.XB_PGUSER || 'postgres', '-d', process.env.XB_PGDATABASE || 'xiaobing',
      '-A', '-t', '-c', sql], { env: env, timeout: 30000, encoding: 'utf8' });
    String(r).split(/\r?\n/).forEach(line => {
      const p = line.trim().split('|');
      if (p.length === 3 && p[2] && Number(p[2]) > 0) out[p[0] + '|' + p[1]] = Number(p[2]);
    });
  } catch (e) {
    // psql 不在或库连不上，交给 python 兜底
  }
  return out;
}

function saveClosePrices(map) {
  try {
    fs.mkdirSync(path.dirname(CLOSE_JSON), { recursive: true });
    fs.writeFileSync(CLOSE_JSON, JSON.stringify(map, null, 1), 'utf8');
  } catch (e) { }
}

/** 跨日结算：拿账本里的持仓（不是今天的新票）逐条按本人教材判断卖点 */
function settleLedger(led, quotes, date, hm, opts) {
  const overdueOnly = !!(opts && opts.overdueOnly);
  const sameDayOnly = !!(opts && opts.sameDayOnly);
  const out = [];
  Object.keys(led.accounts).forEach(k => {
    const a = led.accounts[k];
    const list = (a.positions || []).slice();
    list.forEach(p => {
      const x = quotes[p.code] || {};
      const price = Number(x.price) > 0 ? Number(x.price) : null;
      const openPx = Number(x.open) > 0 ? Number(x.open) : null;
      const isLaterDay = p.buyDate && date > p.buyDate;
      // v2.3.29：小冰同学的并集仓位带 teach，卖出按「给这个买点的那家教材」执行
      const kind = p.teach || p.strategy;
      // 风控兜底止损：仓位自带 planStop 就用自带的，没有就按本人兜底比例现算
      // （老仓位没写 planStop 也能兜住，不用等下一次买入才生效）
      const guardStop = p.planStop != null
        ? Number(p.planStop)
        : (p.buyPrice && RISK_GUARD_PCT[kind]
          ? +(Number(p.buyPrice) * (1 - RISK_GUARD_PCT[kind] / 100)).toFixed(2)
          : null);

      // 买入当日最低价：止损与「破买入日低点」都要用
      if (p.buyDate === date && Number(x.low) > 0) {
        const low = Number(x.low);
        if (p.buyDayLow == null || low < p.buyDayLow) p.buyDayLow = low;
      }

      // 补结算通道：已经过了计划卖出日、却因为收盘那段没跑而一直挂着的仓位。
      // 口径：按【卖出日收盘价】平仓（用户 2026-12-12 拍板）。拿不到收盘价就不编价，仓位继续挂着。
      if (overdueOnly) {
        const overdue = p.sellDate && date > String(p.sellDate);
        if (!overdue) return;
        const map = (opts && opts.closePrices) || {};
        const key = String(p.code) + '|' + String(p.sellDate);
        const closePx = Number(map[key]) > 0 ? Number(map[key]) : null;
        if (!closePx) {
          out.push({ account: k, code: p.code, name: p.name, pendingClose: key });
          return;
        }
        const res0 = LED.closePosition(led, k, p.id, closePx, '到期未结算，补按卖出日收盘价平仓（' +
          p.sellDate + ' 收盘 ' + closePx + '）', { date: date });
        if (res0 && res0.blocked) {
          out.push({ account: k, code: p.code, name: p.name, t1Hold: date });
          return;
        }
        if (res0) {
          closeRecordInFile(p, res0);
          out.push(Object.assign({ account: k, id: p.id, code: p.code, name: p.name }, res0));
        }
        return;
      }

      // 每日补跑通道用：只处理「今天正好是卖出日」的，
      // 避免把缺收盘价的陈旧仓位按今天的现价顶替（那是另一种编价）
      if (sameDayOnly && String(p.sellDate || '') !== String(date)) return;

      let act = null;   // [price, reason]
      if (kind === 'lxs') {
        if (p.planStop && price && price <= p.planStop + 1e-6) {
          act = [price, '盘中触及 4% 止损（固定止损，不扛单）'];
        } else if (p.sellDate && date >= p.sellDate && openPx && hm >= 930) {
          act = [openPx, '次日开盘无条件走'];
        }
      } else if (kind === 'zqnvwang') {
        // 教材卖点优先：「跌破买入日最低价，示弱即走」
        if (p.buyDayLow && price && isLaterDay && price < p.buyDayLow) {
          act = [price, '跌破买入日最低价，示弱即走'];
        } else if (guardStop != null && price && price <= guardStop + 1e-6) {
          act = [price, '盘中跌破风控止损 ' + guardStop + '（现价 ' + price + '，教材外兜底，不扛到 D2）'];
        } else if (p.sellDate && date >= p.sellDate && hm >= 1500 && price) {
          act = [price, 'D2 收盘卖'];
        }
      } else if (kind === 'zhuangzhu') {
        if (p.weakDate) {
          if (date > p.weakDate && openPx && hm >= 930) {
            act = [openPx, '收盘确认破买入日最低价，次日开盘走'];
          }
        } else if (guardStop != null && price && price <= guardStop + 1e-6) {
          // 教材是「收盘确认破位才走」，这里只做兜底：跌幅深到兜底线就先卖，避免一路阴跌扛到收盘
          act = [price, '盘中跌破风控止损 ' + guardStop + '（现价 ' + price + '，教材外兜底，不扛单）'];
        } else if (isLaterDay && hm >= 1500 && price) {
          if (p.buyDayLow && price < p.buyDayLow) {
            p.weakDate = date;
            out.push({ account: k, code: p.code, name: p.name, markedWeak: date });
          } else if (p.sellDate && date >= p.sellDate) {
            act = [price, 'D2 收盘卖'];
          }
        }
      } else {
        // 小冰同学：教材口径是「破计划止损位就走，不扛单」——止损不能等到收盘。
        // 2026-12-14 用户拍板：盘中「现价」跌破 planStop 即刻卖出（严格现价，不拿当日最低价兜底，
        // 避免插针误杀），卖出记录照常落账 → APK 看到新卖出记录就推一条通知。
        // 同一天买入仍受 T+1 约束：只提示、不成交（下面的 isLaterDay 闸门负责）。
        if (p.planStop && price && price <= Number(p.planStop) + 1e-6) {
          act = [price, '盘中跌破计划止损 ' + p.planStop + '（现价 ' + price + '，不扛单即时卖）'];
        } else if (p.sellDate && date >= p.sellDate && hm >= 1500 && price) {
          act = [price, 'D2 收盘卖'];
        }
      }

      if (act) {
        // T+1 硬门槛：今天买的今天卖不掉（A 股散户实情）。
        // 不论哪套战法的卖点提前触发（尤其龙行刺 4% 止损），当日一律只提示、不成交。
        if (!isLaterDay) {
          out.push({
            account: k, code: p.code, name: p.name, t1Hold: date,
            note: act[1] + '｜T+1：今日买入当日不能卖，次日开盘再执行'
          });
          return;
        }
        const res = LED.closePosition(led, k, p.id, act[0], act[1], { date: date });
        if (res && res.blocked) {
          out.push({ account: k, code: p.code, name: p.name, t1Hold: date });
          return;
        }
        if (res) {
          closeRecordInFile(p, res);
          out.push(Object.assign({ account: k, id: p.id, code: p.code, name: p.name,
            sourceDate: p.sourceDate }, res));
        }
      }
    });
  });
  return out;
}

/** 现价是否进入计划区间（含端点）；返回成交价或 null */
function inPlanRange(plan, price) {
  const px = Number(price);
  if (!(px > 0)) return null;
  if (plan.planLow != null && px < Number(plan.planLow) - 1e-6) return null;
  if (plan.planHigh != null && px > Number(plan.planHigh) + 1e-6) return null;
  return round2(px);
}

/**
 * 周期女王的「回踩到位」判定（教材：只做回踩低吸）
 * 顺序必须成立：①今日最高价曾经高过买点区间上沿（冲高过）
 *              ②现价低于今日最高（已经回落）
 *              ③现价落在买点区间内
 * 只要有一条不成立，就不是回踩，按教材不买。
 * @returns {{ok:boolean, why:string}}
 */
function pullbackOk(plan, pxNow, dayHigh) {
  const px = Number(pxNow);
  const hi = Number(dayHigh);
  if (!(px > 0)) return { ok: false, why: '没有现价' };
  if (!(hi > 0)) return { ok: false, why: '没有当日最高价，无法确认是否冲高' };
  if (plan.planHigh == null) return { ok: false, why: '没有买点区间上沿' };
  const touched = hi > Number(plan.planHigh) + 1e-9;
  if (!touched) {
    return { ok: false, why: '今日还没冲高过买点上沿 ' + round2(plan.planHigh) + '，不算回踩' };
  }
  if (!(px < hi - 1e-9)) {
    return { ok: false, why: '现价就是今日最高，还没开始回落' };
  }
  if (inPlanRange(plan, px) == null) {
    return { ok: false, why: '回落了但还没进买点区间' };
  }
  return { ok: true, why: '已冲高 ' + round2(hi) + '、回落到 ' + round2(px) + '（区间内），回踩成立' };
}

/** 涨停幅度：主板 10%（ST 5%），创业板/科创板 20% */
function limitPctOf(code, name) {
  const s = String(code || '').replace(/^(sh|sz)/i, '');
  if (/^(30|68)/.test(s)) return 20;
  if (/ST/i.test(String(name || ''))) return 5;
  return 10;
}

/** 当日涨停价；一字板、涨停价买入一律不参与（实盘跟不进） */
function limitUpPrice(preClose, code, name) {
  const pc = Number(preClose);
  if (!(pc > 0)) return null;
  return round2(pc * (1 + limitPctOf(code, name) / 100));
}

function atLimitUp(px, li) {
  return px != null && li != null && Number(px) >= li - 0.005;
}

/** 当日 1 分钟 K（东财 klt=1），带本地缓存：data/live/minute/<date>/<code>.json */
async function minuteBars(code, date) {
  const dir = path.join(ROOT, 'data', 'live', 'minute', date);
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, String(code) + '.json');
  const now = new Date();
  const todayYmd = '' + now.getFullYear() + pad(now.getMonth() + 1) + pad(now.getDate());
  const isTodayLive = date === todayYmd && (now.getHours() * 100 + now.getMinutes()) < 1505;
  if (!isTodayLive) {
    try {
      const cached = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (Array.isArray(cached.bars) && cached.bars.length) return cached.bars;
    } catch (e) { }
  }
  try {
    // 由本地 Python 服务去取东财 1 分钟 K（Node 直连会被拦），并落缓存
    const j = await getJSON('/api/minute?code=' + code + '&date=' + date);
    const bars = (j && j.ok && j.data && j.data.bars) || [];
    if (bars.length) return bars;
    return [];
  } catch (e) { return []; }
}

/** 庄主买点：现价回到昨收 +3%~+6% 区间；用分钟高低价判触价，成交价取区间边界 */
function hitZhuangzhu(bars, preClose, openPx) {
  if (!preClose) return null;
  const lo = preClose * 1.03, hi = preClose * 1.06;
  let prev = openPx && openPx > 0 ? openPx : null;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    if (b.l <= hi + 1e-6 && b.h >= lo - 1e-6) {
      let px;
      if (prev != null && prev < lo) px = lo;
      else if (prev != null && prev > hi) px = hi;
      else px = Math.min(Math.max(b.o, lo), hi);
      return { t: b.t, px: round2(px) };
    }
    prev = b.c;
  }
  return null;
}

function fmtHM(d) {
  const p = n => (n < 10 ? '0' : '') + n;
  return p(d.getHours()) + ':' + p(d.getMinutes());
}

/** 四个人的计划买点：9:25 就把「多少钱、什么时候」写清楚，盘中触发后再补实际成交 */
function planFor(c, x, pool, entry) {
  // v2.3.29：小冰同学的并集票带 teach（买点来自谁），计划一律按那家教材算
  const kind = c.teach || c.strategy;
  const meta = pool.find(a => String(a.code) === String(c.code)) || {};
  const auc = numOf(c.aucPrice) || numOf(c.buyMid) || numOf(x.aucPrice)
    || numOf(meta.aucPrice) || numOf(meta.price) || numOf(x.price);
  const preClose = Number(x.preClose) > 0 ? Number(x.preClose) : numOf(meta.preClose);
  const lim = limitUpPrice(preClose, c.code, c.name || meta.name);
  const time = '09:30';
  // 9:30 开盘价：教材买点区间的下沿就是它（开盘价起，最高不超昨收+5%）
  const openPx = Number(x.open) > 0 ? Number(x.open) : null;
  const out = { planTime: time, planLow: null, planHigh: null, planPrice: null, planNote: '', planWindow: '', limitUp: lim, skip: false, skipReason: '', allowAtLimit: false, lxsMode: null };
  out.planWindow = kind === 'xiaobing'
    ? ((entry && entry.mode) === 'open' ? '09:30–09:33'
      : ((entry && entry.mode) === 'delay' ? '09:30 后 ' + Number((entry && entry.delayMin) || 5) + ' 分钟起 3 分钟内' : '09:35–10:30'))
    // 庄主/周期女王：教材允许盘中回踩买，窗口放到 10:30（原来只到 09:33，回踩点永远等不到）
    : '09:30–10:30';

  // 一字板：9:25 竞价价就在涨停，当下确实跟不进。
  // v2.3.24：但如果盘中开板了（c.openBreak=true），不整只丢掉——
  // 教材里盘中唯一明确的买点是「回封」（龙行刺买三；庄主「弱转强=重新封回最强承接」），
  // 所以只给回封买点，其余人（小冰开盘价、女王要回踩）开板也不追。
  if (atLimitUp(auc, lim) && !c.openBreak) {
    out.skip = true;
    out.skipReason = '竞价即涨停（一字板），实盘无法跟买';
    return out;
  }
  if (c.openBreak) {
    const lu = c.limitUp != null ? round2(Number(c.limitUp)) : lim;
    if (kind === 'lxs' || kind === 'zhuangzhu') {
      out.limitUp = lu;
      out.planLow = lu;
      out.planHigh = lu;
      out.planPrice = lu;
      out.planWindow = '09:30–10:30';
      out.allowAtLimit = true;      // 回封买点本身就是涨停价成交
      out.lxsMode = kind === 'lxs' ? 'refill' : null;
      out.openBreakMode = 'reseal';
      out.planNote = kind === 'lxs'
        ? '买三·回封：竞价封死买不到，盘中开板后再次封回才以涨停价成交（≤10:30）'
        : '弱转强·回封：竞价封死买不到，开板后重新封回＝承接转强，以涨停价成交（≤10:30）';
      return out;
    }
    out.skip = true;
    out.skipReason = kind === 'xiaobing'
      ? '一字开板：小冰按 9:30 开盘价成交，开板后不追'
      : '一字开板：周期女王要等回踩，封板票没有回踩过程，今日不追';
    return out;
  }

  if (kind === 'xiaobing') {
    out.planLow = numOf(c.orderLow);
    out.planHigh = numOf(c.orderHigh);
    const mode = (entry && entry.mode) || 'open';
    out.planNote = mode === 'delay'
      ? '09:30 后 ' + Number((entry && entry.delayMin) || 5) + ' 分钟按当时价买入'
      : (mode === 'pullback_avg'
        ? '09:35 后首次回踩分时均价买入'
        : '09:30 开盘价买入（小冰当前最优）');
  } else if (c.strategy === 'lxs') {
    // 龙行刺三买点（教材）：买一竞价弱转强 / 买二打板 / 买三爆量回封。
    // 用户 2026-12-12 口径：打板取保守版——首封买不到，只算「封→开→再封」那一笔。
    const gapPct = preClose > 0 ? (auc / preClose - 1) * 100 : null;
    // 买一「竞价弱转强」：教材只写了「高开 3% 以上、放量加速」，没写上界。
    // 本机回测（23627 笔，D1 开盘买 / D2 收盘卖 / 扣 0.15%）：
    //   首板 5–7% 46.6%/−0.04% 最好，3–5% 45.1%/−0.24%，8% 以上 44.1%/−1.42%（t=−6.62）。
    // 按用户口径「教材没写的账户线按回测调」，买一上限收到 7%：
    //   高开 >7% 不按竞价追，改走教材买三「回封」——空间不够就等它打开再封回来。
    if (gapPct != null && gapPct >= 3 && gapPct <= 7) {
      out.lxsMode = 'auction';
      out.planLow = round2(auc * 0.995);
      out.planHigh = round2(auc * 1.01);
      out.planWindow = '09:30–09:33';
      out.planNote = '买一·竞价弱转强：高开 ' + gapPct.toFixed(1) + '%，9:30 按开盘价买（不打板、不排首封；≥5% 属 1进2 甜点段）';
    } else {
      out.lxsMode = 'refill';
      out.planLow = lim;
      out.planHigh = lim;
      out.planWindow = '09:30–10:30';
      out.planNote = gapPct != null && gapPct > 7
        ? '高开 ' + gapPct.toFixed(1) + '% 超 7%（回测 8% 以上 44.1%/−1.42%），不按竞价追：改走买三·回封，涨停打开后再次封回才以涨停价成交（≤10:30）'
        : '买三·回封：首封不买，等涨停打开后再次封回才以涨停价成交（保守口径，≤10:30）';
      out.allowAtLimit = true;   // 回封买点本身就是涨停价成交，不能被「贴涨停就跳过」拦掉
    }
  } else {
    const b = c.planBuy || {};
    out.planLow = numOf(b.from);
    out.planHigh = numOf(b.to);
    out.planNote = b.basis || (kind === 'zhuangzhu'
      ? '9:30 开盘价起，最高不超过昨收 +5%'
      : '9:30 后按开盘价买，不追高');
    if (kind === 'zqnvwang' && ZQN_NEED_PULLBACK) {
      out.planNote += '；教材要回踩：先冲高、再回落进区间才买，平开/阴跌直接接不算';
    }
  }

  if (out.planLow == null) out.planLow = auc;
  if (out.planHigh == null) out.planHigh = out.planLow;

  // v2.3.27 修复「单点计划永远触发不了」（以教材口径为准，不是自定容忍带）
  // ------------------------------------------------------------------
  // 教材的买点本来就是区间，SB.buyRange 的定义是：
  //   下沿 = 9:30 开盘价；上沿 = 昨收 ×(1 + min(5, max(高开幅度,3)+1)%)，即「开盘价起，最高不超昨收+5%」。
  // 但 buyRange 拿不到 openPrice/preClose 时返回 null，这里就用竞价价补成了**单点**，
  // 而快照 10 秒一取，价格几乎不可能正好等于那一分钱 → 一整天 0 成交
  // （2026-12-14 实测 002045 国光电器：计划 9.87，开盘也 9.87，第一次快照已是 9.9，全天 skipped）。
  // 这里按同一条教材公式还原区间；下沿严格＝开盘价，不做「低于开盘价也买」的放宽——
  // 教材「超预期开盘直接上车」，低开＝不及预期，本来就不该买。
  if (!out.allowAtLimit && kind !== 'xiaobing' && out.planLow != null &&
      Math.abs(Number(out.planHigh) - Number(out.planLow)) < 1e-9) {
    const openRef = Number(openPx) > 0 ? Number(openPx) : Number(auc);
    if (openRef > 0 && preClose > 0) {
      const gapPct = (Number(auc) / preClose - 1) * 100;
      const upPct = Math.min(5, Math.max(gapPct, 3) + 1);
      const hi = Math.max(openRef, round2(preClose * (1 + upPct / 100)));
      if (hi > openRef + 1e-9) {
        out.planLow = round2(openRef);
        out.planHigh = hi;
        out.planNote = (out.planNote || '') +
          '（教材区间：开盘价 ' + round2(openRef) + ' 起，最高昨收 +' + upPct.toFixed(1) + '%）';
      } else if (openRef > round2(preClose * (1 + upPct / 100)) + 1e-9) {
        // 开盘价就已高过教材允许的上沿：不是「等不到」，是「不该追」，要写清楚
        out.skip = true;
        out.skipReason = '开盘价 ' + round2(openRef) + ' 已超教材上限（昨收 +' +
          upPct.toFixed(1) + '% ＝ ' + round2(preClose * (1 + upPct / 100)) + '），按教材不追';
        return out;
      }
    }
  }

  // 计划价本身碰到涨停：单点计划直接废弃；区间计划把上沿压到涨停价下一分钱
  // 例外：回封买点（allowAtLimit）本来就以涨停价成交，不做这条拦截
  if (lim != null && !out.allowAtLimit) {
    if (atLimitUp(out.planLow, lim)) {
      out.skip = true;
      out.skipReason = '计划买点即涨停价，无法跟买';
      return out;
    }
    if (out.planHigh != null && out.planHigh >= lim - 0.005) {
      const cap = round2(lim - 0.01);
      if (out.planLow != null && cap < out.planLow) {
        out.skip = true;
        out.skipReason = '计划区间贴着涨停价，无法跟买';
        return out;
      }
      out.planHigh = cap;
    }
    if (out.planPrice != null && atLimitUp(out.planPrice, lim)) out.planPrice = null;
  }
  if (out.planLow != null && out.planHigh != null && out.planLow === out.planHigh) {
    out.planPrice = out.planLow;
  }
  return out;
}

/** 小冰买点（可配置，等分时样本够了由 optimize_xiaobing_entry.js 写入最优）
 *  open：9:30 开盘价；delay：开盘后 N 分钟的价；pullback_avg：回踩分时均价即买 */
function hitXiaobing(bars, cfg, openPx) {
  const mode = (cfg && cfg.mode) || 'open';
  if (mode === 'open') return openPx ? { t: '0930', px: round2(openPx) } : null;
  if (!bars || !bars.length) return null;
  if (mode === 'delay') {
    const target = 930 + Number(cfg.delayMin || 5);
    for (let i = 0; i < bars.length; i++) {
      if (Number(bars[i].t) >= target) return { t: bars[i].t, px: round2(bars[i].o) };
    }
    return null;
  }
  if (mode === 'pullback_avg') {
    let pv = 0, vv = 0;
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      pv += b.c * b.v; vv += b.v;
      if (vv > 0 && Number(b.t) >= 935) {
        const avg = pv / vv;
        if (b.l <= avg) return { t: b.t, px: round2(avg) };
      }
    }
    return null;
  }
  return openPx ? { t: '0930', px: round2(openPx) } : null;
}

async function main() {
  const au = await getJSON('/api/auction');
  if (!au.ok || !au.data || !(au.data.items || []).length) { console.log('skip: auction empty'); return; }
  const data = au.data;
  const date = String(data.auctionDate || '').replace(/-/g, '');
  if (!/^\d{8}$/.test(date)) { console.log('skip: no date'); return; }

  const ENG = loadEngines();
  let cycleRes = null;
  let zzRes = null;
  let lxsRes = null;
  let cycleHistory = [];
  try {
    const cy = await getJSON('/api/cycle');
    if (cy.ok && cy.data) {
      cycleHistory = cy.data.history || [];
      const on = cy.data.base || cy.data.today || null;
      if (on && ENG.CYCLE && ENG.CYCLE.judgeCycle) {
        cycleRes = ENG.CYCLE.judgeCycle(on, cy.data.history, { prevPhase: null, dataGap: cy.data.historyGap || cy.data.staleGap || null });
      }
      if (on && ENG.ZZ_CYCLE && ENG.ZZ_CYCLE.judgeZZCycle) {
        zzRes = ENG.ZZ_CYCLE.judgeZZCycle(on, cy.data.history, { dataGap: cy.data.historyGap || cy.data.staleGap || null });
      }
      if (on && ENG.LXS_CYCLE && ENG.LXS_CYCLE.judgeLXSCycle) {
        lxsRes = ENG.LXS_CYCLE.judgeLXSCycle(on, cy.data.history, { dataGap: cy.data.historyGap || cy.data.staleGap || null });
      }
    }
  } catch (e) { /* 周期缺失不影响四套硬门槛，只影响周期女王 */ }

  const { AUCTION, AO, ZZ, ZQ, LXS_ENG, STYLE } = ENG;
  const result = AUCTION.build(data, { holdings: [] }, cycleRes);
  const { picks, ctx } = strategise(result, cycleRes, zzRes, lxsRes);

  /* 市场风格层（影子）：只记录，不直接改线上买点。
   * 等实盘 20 笔确认后，再把 styleGate 从 shadow 切 enforce。 */
  let style = null;
  try {
    style = STYLE.classify({
      sentiment: result.sentiment || (data && data.sentiment) || {},
      direction: result.direction || null,
      cycle: cycleRes || null,
      index: result.index || null,
      breadth: result.breadth,
      history: cycleHistory,
      date: date
    });
  } catch (e) { style = null; }
  // 三人按各自教材从「当日全池」自己挑，不沿用我这边的筛后池
  const pool = (result && result.all && result.all.length) ? result.all : picks;

  // 龙行刺自己的「龙头五阶段」闸门（教材《1期第03课·短线情绪周期》）：过渡/阶段不明＝本人不出手；
  // 其余阶段按本派给的上限，再与他「单票 3 成」取更严的一个；混沌期低位试错只给 1 成。
  const lxsPhase = (ctx.lxsCycle && ctx.lxsCycle.phase) || null;
  const lxsCap = (ctx.lxsCycle && ctx.lxsCycle.positionPct != null)
    ? Number(ctx.lxsCycle.positionPct)
    : (ENG.LXS_CYCLE && ENG.LXS_CYCLE.positionCap ? ENG.LXS_CYCLE.positionCap(lxsPhase) : null);
  const lxsBlocked = lxsCap === 0;
  const lxsPct = lxsCap == null ? 30 : Math.min(30, lxsCap);
  const lxsTag = ctx.lxsCycle ? ('龙行刺周期 ' + (ctx.lxsCycle.name || lxsPhase) + ' · 上限 ' + lxsCap + '%') : '龙行刺周期未取到';
  if (ctx.lxsCycle) {
    console.log('[龙行刺] ' + lxsTag + (lxsBlocked ? ' → 本阶段不出手，今日不建仓' : ' · 单票按 ' + lxsPct + '%'));
  }

  let cands = [];
  try {
    (AO.build(result, { capital: 100000, maxOrders: 2 }).chosen || []).forEach(o => cands.push({
      strategy: 'xiaobing', code: o.code, name: o.name, stop: o.stop, pct: 20, basePct: 20,
      lbc: o.lbc != null ? Number(o.lbc) : null,
      orderLow: o.orderLow, orderHigh: o.orderHigh, aucPrice: o.aucPrice, buyMid: o.buyMid,
      mode: 'xb', planText: '9:30 后按小冰买点触发，T+1 次日收盘卖'
    }));
  } catch (e) { }
  // 庄主自己的五阶段闸门（教材《龙头战法之短线情绪周期》）：退潮/冰点/阶段不明时本人不出手；
  // 启动/发酵/高潮按阶段给上限，再与他「单票 3 成」取更严的一个（开板回封也一并受此闸门）。
  const zzPhase = (ctx.zzCycle && ctx.zzCycle.phase) || null;
  // 择时空仓信号（庄主《超短择时》：情绪背离 / 龙头断板当天被动空间板）会把 positionPct 压到 0，
  // 优先读它，读不到再退回按阶段给的仓位上限。
  const zzCap = (ctx.zzCycle && ctx.zzCycle.positionPct != null)
    ? Number(ctx.zzCycle.positionPct)
    : (ENG.ZZ_CYCLE && ENG.ZZ_CYCLE.positionCap ? ENG.ZZ_CYCLE.positionCap(zzPhase) : null);
  const zzBlock = zzCap === 0;
  const zzPct = zzCap == null ? 30 : Math.min(30, zzCap);
  const zzTag = ctx.zzCycle
    ? ('庄主周期 ' + (ctx.zzCycle.name || zzPhase)
      + (ctx.zzCycle.gated ? ' · 择时空仓(' + (ctx.zzCycle.gates || []).filter(g => g.hit).map(g => g.name).join('+') + ')' : '')
      + ' · 上限 ' + zzCap + '%')
    : '庄主周期未取到';
  try {
    if (zzBlock) {
      // 本人阶段不出手：不进候选（不建仓、不推送、也不混进小冰并集），
      // 页面「庄主」页签仍会照常展示他看到的票和阶段，只是不下单。
      console.log('[庄主] ' + zzTag + ' → 本阶段不出手，今日不建仓');
    } else {
    const r = ZZ.pick(pool, ctx);
    const mains = r.main ? [r.main] : [];
    const alts = r.alts || [];
    mains.forEach(v => cands.push({
      strategy: 'zhuangzhu', code: v.code, name: v.name, stop: numOf(v.plan && v.plan.stop),
      planBuy: (v.plan && v.plan.buy) || null,
      pct: zzPct, basePct: zzPct, mode: 'range',
      planText: ((v.plan && v.plan.stop) || '') + '（' + zzTag + '）'
    }));
    // 庄主教材：备选只观察，不占仓位（像本人在操作实盘）
    if (!ZZ_ONLY_MAIN) {
      alts.forEach(v => cands.push({
        strategy: 'zhuangzhu', code: v.code, name: v.name, stop: numOf(v.plan && v.plan.stop),
        planBuy: (v.plan && v.plan.buy) || null,
        pct: zzPct, basePct: zzPct, mode: 'range',
        planText: ((v.plan && v.plan.stop) || '') + '（' + zzTag + '）'
      }));
    } else {
      alts.forEach(v => cands.push({
        strategy: 'zhuangzhu', code: v.code, name: v.name, stop: numOf(v.plan && v.plan.stop),
        planBuy: (v.plan && v.plan.buy) || null,
        pct: 0, basePct: 0, mode: 'range', watchOnly: true,
        planText: '庄主备选（教材只给 1 只主买，备选只观察不下单）'
      }));
    }
    }
  } catch (e) { }
  try {
    const r = ZQ.pick(pool, ctx);
    if (r.main) {
      // 周期女王：运化期试错，单只压到 2 成以内（教材「单只个股 7 成是极限」，探路阶段只给 2 成）
      const zqPct = Math.min(20, Number((r.main.plan && r.main.plan.positionPct) || 30));
      cands.push({
        strategy: 'zqnvwang', code: r.main.code, name: r.main.name, stop: null,
        planBuy: (r.main.plan && r.main.plan.buy) || null,
        pct: zqPct, basePct: zqPct,
        mode: 'range', planText: '领涨确认后回踩买（09:30–10:30），示弱即走，D2 收盘卖'
      });
    }
  } catch (e) { }
  try {
    if (lxsBlocked) {
      // 本人阶段不出手（过渡窗口/阶段不明）：不建仓、不推送，也不混进小冰并集；
      // 「龙行刺」页签照常展示他看到的票与阶段，只是不下单。
    } else {
      const r = LXS_ENG.pick(pool, ctx);
      if (r.main) {
        const lm = !!r.main.leaderMain;
        cands.push({
          strategy: 'lxs', code: r.main.code, name: r.main.name, stopPct: 4,
          planBuy: (r.main.plan && r.main.plan.buy) || null,
          pct: lxsPct, basePct: lxsPct,
          leaderMain: lm,
          mode: 'lxs', planText: (lm ? '确认/加速期龙头主买：' : '')
            + '龙行刺三买点：买一竞价弱转强 / 买三回封（首封不买）；固定 4% 止损，次日开盘走（' + lxsTag + '）'
        });
      }
    }
  } catch (e) { }

  // 小冰买点：默认开盘价；等分时样本够了由 optimize_xiaobing_entry.js 写入更优买点
  let XB_ENTRY = { mode: 'open', note: '开盘价（基准，待分时样本优化）' };
  try {
    const c = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'live', 'xiaobing-entry.json'), 'utf8'));
    if (c && c.mode) XB_ENTRY = c;
  } catch (e) { }

  fs.mkdirSync(DIR, { recursive: true });
  const file = path.join(DIR, date + '.json');
  let store = { date: date, updatedAt: null, records: [] };
  try { store = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { }
  if (!Array.isArray(store.records)) store.records = [];
  if (!Array.isArray(store.alerts)) store.alerts = [];
  store.alerts = normalizeAlerts(store.alerts);
  const byId = {};
  store.records.forEach(r => { byId[r.id] = r; });

  const sellDay = nextTradeDay(date);
  const sellDayTxt = sellDay.slice(4, 6) + '-' + sellDay.slice(6, 8);

  // 跨日资金账本：现金 + 持仓都在这里，买卖都要落这笔账
  const led = LED.load(ROOT);
  if (!led.startDate) led.startDate = date;

  // 候选 + 账本持仓 + 一字/封板票一起报价（结算昨日持仓也要行情；封板票要盯开板）
  let quotes = {};
  const codeset = new Set(cands.map(c => String(c.code)).filter(Boolean));
  Object.keys(led.accounts).forEach(k => (led.accounts[k].positions || [])
    .forEach(p => p && p.code && codeset.add(String(p.code))));
  // 一字/封板票照旧不进候选（实盘四人不买），但要把报价拉回来判"有没有开板"
  (result.all || []).filter(a => a && a.oneWord && a.code)
    .forEach(a => codeset.add(String(a.code)));
  const uniq = Array.from(codeset);
  if (uniq.length) {
    try {
      const q = await getJSON('/api/quotes?codes=' + uniq.join(','));
      if (q.ok && q.data) quotes = q.data;
    } catch (e) { }
  }

  /* ── 一字/封板票的开板 / 回封提醒（v2.3.23）─────────────────────
   * 口径：一字票 9:25 买不到，实盘四人不买，但它们一旦开板就是"封单被砸开"的分歧信号，
   * 值得推一条通知让人回头看明天怎么走。判定只认真实盘口（现价 vs 涨停价），
   * 不猜封单、不编价；同一只票每种事件一天只记一条，避免每分钟刷屏。 */
  try {
    const nAlert = applyOpenAlerts(store, result.all || [], quotes, date, hms(new Date()));
    if (nAlert) console.log('  盘口提醒新增 ' + nAlert + ' 条（一字/封板开板·回封）');
  } catch (e) { /* 提醒失败不影响主流程 */ }

  // ── 开板票补进候选：回封才是教材承认的买点（v2.3.24）─────────────────
  // 9:25 封死买不到是事实；开板后再次封回（龙行刺买三 / 庄主弱转强）才是买点，
  // 所以只补「回封」这一档，小冰（开盘价口径）和女王（要回踩）开板也不追。
  try {
    (result.all || []).filter(a => a && a.oneWord && a.code).forEach(a => {
      const code = String(a.code);
      const x = quotes[code] || {};
      const lu = Number(a.limitUp || x.limitUp);
      const px = Number(x.price);
      if (!(lu > 0) || !(px > 0)) return;
      const brokeOpen = px < lu - 0.005 ||
        (store.alerts || []).some(z => z && z.code === code && z.type === 'open');
      if (!brokeOpen) return;                       // 还封着：首封不买
      if (!cands.some(c => String(c.code) === code && c.openBreak)) {
        if (!lxsBlocked) cands.push({
          strategy: 'lxs', code: code, name: a.name || code, stopPct: 4, mode: 'lxs',
          openBreak: true, limitUp: lu, lbc: a.lbc != null ? Number(a.lbc) : null,
          pct: lxsPct, basePct: lxsPct,
          planText: '开板回封（买三）：涨停价成交，固定 4% 止损，次日开盘走（' + lxsTag + '）'
        });
        if (!zzBlock) cands.push({
          strategy: 'zhuangzhu', code: code, name: a.name || code, pct: zzPct, basePct: zzPct, mode: 'range',
          openBreak: true, limitUp: lu, lbc: a.lbc != null ? Number(a.lbc) : null,
          planText: '开板回封（弱转强）：涨停价成交，破买入日低点次日开盘走'
        });
      }
      console.log('  开板票进候选 ' + (a.name || code) + '（' + code + '）涨停 ' + round2(lu) +
        ' 现价 ' + round2(px) + '（回封才成交）');
    });
  } catch (e) { }

  /* ── 小冰同学＝集大成：把三家教材当天成立的买点并进 xiaobing 账户（v2.3.29）──
   * 用户 2026-12-14 口径：
   *   · 小冰同学可以结合所有教材 → 四家买点并集，同一只票只留一条；
   *   · 庄主 / 周期女王 / 龙行刺 各守本派，像本人操作实盘，不掺别人的口径。
   * 并集票带 teach，买价/止损/卖出都走那家教材（见 planFor / settleLedger）。
   * 一字板仍是谁都不买：执行层的 buyable/涨停闸门不动。 */
  try {
    const u = buildXiaobingUnion(cands, XB_UNION);
    if (u.added || u.marked) {
      console.log('  小冰同学并集：新增 ' + u.added + ' 只（来自其他教材），' +
        u.marked + ' 只被多家同时选中（已去重）');
    }
    cands = u.cands;
  } catch (e) { console.error('小冰同学并集失败：' + e.message); }

  // 先结算跨日持仓（释放出来的现金今天还能用），再考虑新单
  const nowD = new Date();
  const todayHm = Number(pad(nowD.getHours()) + pad(nowD.getMinutes()));
  let settled = [];
  try {
    settled = settleLedger(led, quotes, date, todayHm);
    // 再把「过了卖出日却还挂着」的老仓补平（收盘那段没跑到时的兜底），按卖出日收盘价
    const cp = await ensureClosePrices(overduePairs(led, date));
    const overdue = settleLedger(led, quotes, date, todayHm, { overdueOnly: true, closePrices: cp });
    if (overdue.filter(x => x.closePrice).length) {
      console.log('  补结算到期持仓 ' + overdue.filter(x => x.closePrice).length + ' 笔（按卖出日收盘价）');
    }
    const pend = overdue.filter(x => x.pendingClose);
    if (pend.length) {
      console.log('  暂缺卖出日收盘价，保持挂单 ' + pend.length + ' 笔：' +
        pend.map(x => x.pendingClose).join(', '));
    }
    settled = settled.concat(overdue);
  } catch (e) { console.error('结算持仓失败：' + e.message); }
  settled.forEach(s => {
    if (s.markedWeak) {
      console.log('  标记弱势 ' + s.name + '（' + s.code + '）收盘破买入日低点，次日开盘走');
    } else if (s.t1Hold) {
      console.log('  T+1 锁定 ' + s.name + '（' + s.code + '）：' + (s.note || '今日买入当日不能卖，次日再执行'));
    } else if (s.closePrice) {
      console.log('  卖出 ' + s.name + '（' + s.code + '）@' + s.closePrice +
        '  净' + (s.netPnl >= 0 ? '+' : '') + s.netPnl + ' 元 · ' + s.reason);
      // v2.3.107：卖出（止损/止盈/到期）也即时推一条，不等 15:45 复盘
      try { notifyFill(s, s.account, 'sell', s.sourceDate); } catch (e) { }
    }
  });

  for (const c of cands) {
    if (!c.code) continue;
    // v2.3.29：小冰同学的并集票带 teach，买点/口径/执行都按那家教材走；三家人 teach 为空，行为不变
    const kind = c.teach || c.strategy;
    const x = quotes[String(c.code)] || {};
    const meta = pool.find(a => String(a.code) === String(c.code)) || {};
    const preClose = Number(x.preClose) > 0 ? Number(x.preClose) : numOf(meta.preClose);
    const openPx = Number(x.open) > 0 ? Number(x.open) : null;
    const id = date + '|' + c.strategy + '|' + c.code;
    const plan = planFor(c, x, pool, XB_ENTRY);
    const whyText = whyFor({
      strategy: kind, openBreak: !!c.openBreak,
      buyMode: c.mode, mode: c.mode
    });

    let r = byId[id];
    // 一字板 / 计划价即涨停：不生成新计划；已有未成交计划标记跳过，避免页面上出现跟不进的买点
    if (plan.skip) {
      if (r && r.status !== 'closed' && r.status !== 'holding') {
        r.status = 'skipped';
        r.skipReason = plan.skipReason;
        r.planNote = plan.skipReason + '（不参与）';
        r.updatedAt = new Date().toISOString();
      }
      continue;
    }
    if (!r) {
      r = byId[id] = {
        id: id, date: date, strategy: c.strategy, code: String(c.code), name: c.name || c.code,
        teach: c.teach || null,                 // 并集票：买点来自哪家教材
        fromTeach: c.fromTeach || null,
        alsoBy: (c.alsoBy && c.alsoBy.length) ? c.alsoBy.slice() : null,
        watchOnly: !!c.watchOnly,               // 只观察不下单（庄主备选）
        buyPrice: null, qty: 0, positionPct: c.pct || 30, basePct: c.basePct || c.pct || 30, initial: 100000,
        recTime: null, recTs: null,
        planStop: c.stop != null ? Number(c.stop) : null,
        stopPct: c.stopPct != null ? Number(c.stopPct) : null,
        planSellDay: sellDayTxt, sellDate: sellDay,
        planText: c.planText || '',
        planTime: plan.planTime, planLow: plan.planLow, planHigh: plan.planHigh,
        planPrice: plan.planPrice, planNote: plan.planNote,
        limitUp: plan.limitUp != null ? plan.limitUp : null,
        openBreak: !!c.openBreak, openBreakMode: plan.openBreakMode || null,
        whyBuy: whyText.why, whyEntry: whyText.whyEntry, whyNot: whyText.whyNot, whyBoard: whyText.whyBoard,
        status: 'planned', source: 'auto', buyMode: c.mode,
        mode: MODE_SELECT.classifyMode(c),
        phaseAtBuy: {
          zhuangzhu: (zzRes && zzRes.phase) || null,
          zqnvwang: (cycleRes && cycleRes.phase) || null,
          lxs: (lxsRes && lxsRes.phase) || null
        },
        lbc: c.lbc != null ? Number(c.lbc) : null,
        lbc3Pass: c.lbc != null ? Number(c.lbc) >= 3 : null,
        skipReason: null,
        buyDate: null, buyDayLow: null, weakDate: null, closeReason: null,
        createdAt: new Date().toISOString(), updatedAt: null,
        marketStyle: style ? style.state : null,
        marketStyleLabel: style ? style.label : null,
        marketStyleMode: style ? style.mode : null,
        marketStyleAllow: style ? !!style.allowXiaobing : null,
        marketStyleCap: style ? style.positionCap : null,
        marketStyleMinMv: style ? style.minFloatMv : null,
        marketStyleNote: style ? (style.reasons || []).join('；') : null,
        marketStyleChange: style && style.change ? !!style.change.flag : null,
        tempBandPass: style && style.tempBand ? !!style.tempBand.pass : null,
        tempBandTier: style && style.tempBand ? (style.tempBand.tier || 'observe') : null,
        tempBandVerified: style && style.tempBand ? !!style.tempBand.verified : null,
        tempBandCaveat: style && style.tempBand ? (style.tempBand.caveat || '') : null,
        tempBandLabel: style && style.tempBand ? style.tempBand.label : null,
        tempBandReason: style && style.tempBand ? style.tempBand.reason : null,
        closePrice: null, closedAt: null, pnlPct: null, pnlAmount: null
      };
    } else {
      if (r.status === 'closed') continue;
      // 同日重跑：把计划补全，但不覆盖已成交的时间与价格
      if (!r.planTime) r.planTime = plan.planTime;
      if (r.planLow == null) r.planLow = plan.planLow;
      if (r.planHigh == null) r.planHigh = plan.planHigh;
      if (r.planPrice == null) r.planPrice = plan.planPrice;
      if (!r.planNote) r.planNote = plan.planNote;
      if (!r.whyBuy) { r.whyBuy = whyText.why; r.whyEntry = whyText.whyEntry; r.whyNot = whyText.whyNot; r.whyBoard = whyText.whyBoard; }
      if (r.basePct == null) r.basePct = c.basePct || c.pct || 30;
      if (r.buyMode == null) r.buyMode = c.mode;
      if (r.mode == null) r.mode = MODE_SELECT.classifyMode(c);
      // 历史记录的买入阶段不回填（拿今天的阶段会误标）；缺失即 unknown，由统计层兜底
      // 并集标注补齐（同日重跑时不丢来源信息）
      if (!r.teach && c.teach) r.teach = c.teach;
      if (!r.fromTeach && c.fromTeach) r.fromTeach = c.fromTeach;
      if (c.alsoBy && c.alsoBy.length) {
        r.alsoBy = Array.from(new Set((r.alsoBy || []).concat(c.alsoBy)));
      }
    }

    if (style) {
      r.marketStyle = style.state;
      r.marketStyleLabel = style.label;
      r.marketStyleMode = style.mode;
      r.marketStyleAllow = !!style.allowXiaobing;
      r.marketStyleCap = style.positionCap;
      r.marketStyleMinMv = style.minFloatMv;
      r.marketStyleNote = (style.reasons || []).join('；');
      r.marketStyleChange = !!(style.change && style.change.flag);
      r.lbc = c.lbc != null ? Number(c.lbc) : r.lbc;
      r.lbc3Pass = c.lbc != null ? Number(c.lbc) >= 3 : r.lbc3Pass;
      r.tempBandPass = style.tempBand ? !!style.tempBand.pass : null;
      r.tempBandTier = style.tempBand ? (style.tempBand.tier || 'observe') : null;
      r.tempBandVerified = style.tempBand ? !!style.tempBand.verified : null;
      r.tempBandCaveat = style.tempBand ? (style.tempBand.caveat || '') : null;
      r.tempBandLabel = style.tempBand ? style.tempBand.label : null;
      r.tempBandReason = style.tempBand ? style.tempBand.reason : null;
    }

    let trig = null;
    if (kind === 'xiaobing' && style) {
      const gate = STYLE.gateItem(meta, style);
      r.styleGate = !!gate.pass;
      r.styleGateReason = gate.reason || '';
    }
    const pxNow = Number(x.price) > 0 ? Number(x.price) : null;
    if (kind === 'xiaobing') {
      const mode = (XB_ENTRY && XB_ENTRY.mode) || 'open';
      if (todayHm > CUTOFF_HM) {
        // 教材「10:30 后不开新仓」对小冰同样生效（用户 2026-12-12 确认）
        // 这里不置 trig，后面统一的「超过 10:30 未触发 → 计划作废」会处理状态
      } else if (mode === 'pullback_avg') {
        const t = hitXiaobing(await minuteBars(c.code, date), XB_ENTRY, openPx);
        if (t && t.px && pxNow) trig = { px: pxNow };
      } else if (mode === 'delay') {
        if (todayHm >= 930 + Number(XB_ENTRY.delayMin || 5) && pxNow) trig = { px: pxNow };
      } else if (todayHm >= 930 && pxNow) {
        trig = { px: pxNow };
      }
      if (trig) {
        // 小冰的下单区间（高开 3%~5%）没过就等，出了区间就不追
        const okPx = inPlanRange(plan, trig.px);
        trig = okPx ? { px: okPx } : null;
      }
    } else if (kind === 'lxs' && plan.lxsMode === 'refill') {
      // 龙行刺买三·回封：用 1 分钟 K 判「封 → 开 → 再封」，成交价＝涨停价，成交时刻＝回封那一分钟
      const bars = await minuteBars(c.code, date);
      // 午后分支放宽 cutoff 到全天，只为攒「午后回封」观察样本；10:30 后不买入
      const hit = POLICY.refillHit(bars, plan.limitUp, todayHm <= CUTOFF_HM ? '1030' : '1500');
      if (hit && Number(hit.t) <= todayHm) {
        if (todayHm <= CUTOFF_HM) {
          trig = { px: hit.px, at: hit.t, filled: true, firstSeal: hit.firstSeal };
        } else {
          pushLateObservation(store, r, plan, {
            at: String(hit.t).slice(0, 2) + ':' + String(hit.t).slice(2, 4),
            price: hit.px, limitUp: plan.limitUp, reason: '龙行刺买三·回封（午后观察）'
          });
        }
      }
    } else if (c.openBreak && kind === 'zhuangzhu') {
      // 庄主开板回封：必须「开过板 + 现在回到涨停价」才算成立，首封不买
      if (pxNow && atLimitUp(pxNow, plan.limitUp)) {
        if (todayHm >= 930 && todayHm <= CUTOFF_HM) {
          trig = { px: plan.limitUp, filled: true };
        } else if (todayHm > CUTOFF_HM) {
          pushLateObservation(store, r, plan, {
            at: hms(nowD), price: plan.limitUp, limitUp: plan.limitUp, reason: '庄主弱转强·回封（午后观察）'
          });
        }
      }
    } else if (kind === 'zqnvwang') {
      // 周期女王教材核心是「回踩低吸」：先冲高、再被风雨杀下来、落回买点区间才买。
      // 开盘就躺在区间里（平开/一路阴跌）不算回踩；一直不回落也不买（她不追高）。
      // 这里只判顺序「先高过区间上沿 → 再回落到区间内」，不额外设回落幅度，
      // 避免又变成我拍的数字。
      if (todayHm >= 930 && todayHm <= CUTOFF_HM && pxNow) {
        const dayHigh = Number(x.high) > 0 ? Number(x.high) : null;
        const okPx = inPlanRange(plan, pxNow);
        if (ZQN_NEED_PULLBACK) {
          const pb = pullbackOk(plan, pxNow, dayHigh);
          if (pb.ok) trig = { px: okPx, pullback: true, pullbackWhy: pb.why };
          else if (okPx) {
            // 价格到了区间但回踩没走完：按教材不买，但这条要推给人看（用户要「可参考」）
            try {
              pushBuyable(store, r, {
                at: hms(nowD), price: okPx, limitUp: plan.limitUp, qty: 0,
                reason: '已进入买点区间，但未构成回踩：' + pb.why + '；按教材暂不买入'
              });
            } catch (e) { }
          }
        } else if (okPx) {
          trig = { px: okPx };
        }
      }
    } else if (todayHm >= 930 && todayHm <= CUTOFF_HM) {
      // 庄主/周期女王/龙行刺竞价档：现价落进本人计划区间才确认，不再一律 9:30 开盘价
      const okPx = inPlanRange(plan, pxNow);
      if (okPx) trig = { px: okPx };
    }

    // 教材时间闸门：10:30 后没触发的计划一律作废，不留「下午再买」的口子
    if (!trig && todayHm > CUTOFF_HM && r.status === 'planned') {
      r.status = 'skipped';
      r.skipReason = '超过 10:30 未触发，今日不再开新仓（教材：10:30 后不开新仓）';
      r.planNote = r.skipReason;
      r.updatedAt = new Date().toISOString();
      continue;
    }
    if (!trig || !trig.px) continue;

    // 触发那一刻就在涨停价：不买。回封档例外（它本来就是以涨停价成交）
    if (atLimitUp(trig.px, plan.limitUp) && !trig.filled) {
      const terminal = c.strategy !== 'xiaobing' || ((XB_ENTRY && XB_ENTRY.mode) || 'open') === 'open';
      r.skipReason = '触发价即涨停，无法跟买';
      if (terminal) {
        r.status = 'skipped';
        r.planNote = '涨停价无法跟买，已跳过（不参与）';
      }
      r.updatedAt = new Date().toISOString();
      // 买点成立但挂不进：这是一条真「可买信号」，只是当场成交不了，照样推给人看
      try {
        pushBuyable(store, r, {
          at: hms(nowD), price: trig.px, limitUp: plan.limitUp,
          reason: '触发价即涨停，挂不进；信号成立，仅供参考'
        });
      } catch (e) { }
      continue;
    }

    // 确认时刻取真实的当前时刻（含秒），成交价取这一刻的现价快照
    const buyTs = date + ' ' + hms(nowD);
    r.status = 'holding';
    if (r.buyPrice == null) r.buyPrice = round2(trig.px);
    if (!r.recTime) {
      if (trig.at) {
        // 回封成交：时刻取回封那一分钟，不是程序跑到的那一分钟
        r.recTime = String(trig.at).slice(0, 2) + ':' + String(trig.at).slice(2, 4);
        r.recTs = date + ' ' + r.recTime + ':00';
        r.recSec = r.recTime + ':00';
        r.priceSource = 'minute-refill';
        r.firstSeal = trig.firstSeal || null;
      } else {
        r.recTime = hms(nowD).slice(0, 5);
        r.recTs = buyTs;
        r.recSec = hms(nowD);
        r.priceSource = 'live-snapshot';
      }
    }
    if (!r.buyDate) r.buyDate = date;
  }

  const active = Object.keys(byId).map(k => byId[k])
    .filter(r => r.status !== 'closed' && r.status !== 'planned');

  // ── v2.3.0：给当日候选池全量落 1 分钟 K（data/live/minute/<date>/<code>.json）──
  // 目的：攒「首封时刻」的真样本。日 K 判不出 10:30 前封板，只有分钟数据能判；
  // 之前只有 pullback/回封分支才会顺手取几分钟，样本几乎为零。这里统一落盘，一天几只、成本很低。
  // 失败不影响主流程（取不到就跳过，明天再取）。
  try {
    const minuteCodes = Array.from(new Set(active.map(r => String(r.code)).filter(Boolean)));
    for (const mc of minuteCodes) {
      try { await minuteBars(mc, date); } catch (e) { }
    }
    if (minuteCodes.length) console.log('  分钟K入库 ' + minuteCodes.length + ' 只（' + date + '）');
  } catch (e) { }

  const today = new Date();
  const todayYmd = '' + today.getFullYear() + pad(today.getMonth() + 1) + pad(today.getDate());

  // ---- 建仓：按「当前权益 × 本人仓位」分给今天计划里的几只，现金不够就少买/不做 ----
  if (active.length) {
    const need = Array.from(new Set(active.map(r => String(r.code))));
    try {
      const q = await getJSON('/api/quotes?codes=' + need.join(','));
      if (q.ok && q.data) quotes = Object.assign(quotes, q.data);
    } catch (e) { }

    const groups = {};
    active.forEach(r => { (groups[r.strategy] = groups[r.strategy] || []).push(r); });
    Object.keys(groups).forEach(k => {
      const acct = led.accounts[k];
      if (!acct) return;
      const list = groups[k];
      // v2.3.29：小冰同学是集大成账户，按「总仓位 target ÷ 当日可买只数」分摊，
      // 且单票不超过 perStockMaxPct（默认 20%），避免并集票一多就单票吃满或总仓爆掉。
      // 另外三人保持原口径（basePct ÷ n），不受并集影响。
      const isXB = k === 'xiaobing';
      if (isXB && XB_UNION.enable && Number(XB_UNION.maxPositions) > 0 &&
          list.length > Number(XB_UNION.maxPositions)) {
        // 名额不够时：本源票（S 级强中强）优先，其次按教材优先级（龙行刺 > 庄主 > 女王）
        const rank = r => (r.teach ? XB_UNION_SRC_ORDER.indexOf(r.teach) + 1 : 0);
        const ordered = list.slice().sort((a, b) =>
          rank(a) - rank(b) || String(a.code).localeCompare(String(b.code)));
        const allowed = {};
        ordered.slice(0, Number(XB_UNION.maxPositions)).forEach(r => { allowed[r.id] = true; });
        list.forEach(r => {
          if (!allowed[r.id] && !r.ledgerDone) r.quotaFull = true;
        });
      }
      const baseVals = list.map(x => Number(x.basePct || x.positionPct || 0)).filter(v => v > 0);
      const base = isXB
        ? (XB_UNION.enable ? Number(XB_UNION.totalPct) || 60 : (baseVals.length ? Math.max.apply(null, baseVals) : 20))
        : (baseVals.length ? Math.max.apply(null, baseVals) : 30);
      // 分摊只按「真要下单的票」算，观察票不占名额
      const n = list.filter(r => !r.watchOnly && !r.quotaFull).length || 1;
      const perPct = isXB
        ? Math.min(base / n, Number(XB_UNION.perStockMaxPct) || 20)
        : base / n;
      const eq = LED.equityOf(acct, null).equity;   // 现金 + 持仓成本，亏了就自然变小
      list.forEach(r => {
        const x = quotes[r.code] || {};
        const lowPx = Number(x.low) > 0 ? Number(x.low) : null;
        const kind = r.teach || r.strategy;   // 并集票按来源教材止损/卖出
        if (!r.buyDate) r.buyDate = date;
        if (lowPx && (r.buyDayLow == null || lowPx < r.buyDayLow)) r.buyDayLow = lowPx;
        if (kind === 'lxs' && r.stopPct != null && r.buyPrice) r.planStop = +(r.buyPrice * (1 - r.stopPct / 100)).toFixed(2);
        // 庄主/周期女王没有自带 planStop 时，按兜底比例写一条，落进账本后续每轮都按它判
        if (r.planStop == null && r.buyPrice && RISK_GUARD_PCT[kind]) {
          r.planStop = +(Number(r.buyPrice) * (1 - RISK_GUARD_PCT[kind] / 100)).toFixed(2);
          r.guardStop = true;
          r.stopBasis = '风控兜底 -' + RISK_GUARD_PCT[kind] + '%（教材外，只防破位扛到底）';
        }
        if (!r.buyPrice || r.ledgerDone) return;

        // 庄主备选：教材只给 1 只主买，备选只观察、不下单
        if (r.watchOnly) {
          try {
            pushBuyable(store, r, {
              at: r.recSec || hms(nowD), price: r.buyPrice, limitUp: r.limitUp, qty: 0,
              reason: '庄主备选（教材只给 1 只主买），只观察不下单'
            });
          } catch (e) { }
          r.status = 'skipped';
          r.skipReason = '庄主备选，只观察不下单';
          r.planNote = r.skipReason;
          r.buyPrice = null; r.recTime = null; r.recTs = null; r.recSec = null;
          r.skippedAt = new Date().toISOString();
          return;
        }

        // 小冰同学当日名额已满：买点成立但不占名额，推参考让人知道
        if (r.quotaFull) {
          try {
            pushBuyable(store, r, {
              at: r.recSec || hms(nowD), price: r.buyPrice, limitUp: r.limitUp, qty: 0,
              reason: '小冰同学当日名额已满（最多 ' + XB_UNION.maxPositions + ' 只），买点成立，仅供参考'
            });
          } catch (e) { }
          r.status = 'skipped';
          r.skipReason = '当日名额已满（最多 ' + XB_UNION.maxPositions + ' 只），仅供观察';
          r.planNote = r.skipReason;
          r.buyPrice = null; r.recTime = null; r.recTs = null; r.recSec = null;
          r.skippedAt = new Date().toISOString();
          return;
        }

        const budget = Math.min(eq * (perPct / 100), acct.cash);
        let qty = LED.qtyForBudget(budget, r.buyPrice, led.feeModel);
        const maxQ = LED.affordableQty(acct.cash, r.buyPrice, led.feeModel);
        if (qty > maxQ) qty = maxQ;
        if (qty < 100) {
          // 买点成立了、只是钱不够：这条也算「可买信号」，推一条参考，别让它静默消失
          try {
            pushBuyable(store, r, {
              at: r.recSec || hms(nowD), price: r.buyPrice, limitUp: r.limitUp, qty: 0,
              reason: '资金不足（现金 ' + Math.round(acct.cash) + ' 元，连 1 手都买不起）；买点成立，仅供参考'
            });
          } catch (e) { }
          r.status = 'skipped';
          r.skipReason = '资金不足，买不起 1 手';
          r.planNote = '资金不足（现金 ' + acct.cash.toFixed(0) + ' 元），今日不做';
          r.buyPrice = null; r.recTime = null; r.recTs = null; r.recSec = null;
          r.skippedAt = new Date().toISOString();
          return;
        }
        const pos = {
          id: r.id, strategy: k, code: r.code, name: r.name,
          teach: r.teach || null,     // 并集票：买卖规则按来源教材
          buyDate: r.buyDate || date, buyTs: r.recTs, buyPrice: r.buyPrice, qty: qty,
          planStop: r.planStop, stopPct: r.stopPct, sellDate: r.sellDate,
          guardStop: !!r.guardStop, stopBasis: r.stopBasis || null,
          sourceDate: r.date || date,
          buyDayLow: r.buyDayLow != null ? r.buyDayLow : r.buyPrice,
          weakDate: null, planText: r.planText || ''
        };
        const res = LED.openPosition(led, k, pos);
        if (!res.ok) {
          try {
            pushBuyable(store, r, {
              at: r.recSec || hms(nowD), price: r.buyPrice, limitUp: r.limitUp, qty: 0,
              reason: '账本拒单（' + (res.error || '资金/仓位限制') + '）；买点成立，仅供参考'
            });
          } catch (e) { }
          r.status = 'skipped';
          r.skipReason = '资金不足，买不起 1 手';
          r.buyPrice = null; r.recTs = null; r.recSec = null;
          return;
        }
        r.qty = qty; r.amount = res.amount; r.buyFee = res.fee;
        r.positionPct = eq > 0 ? +(res.amount / eq * 100).toFixed(2) : null;
        r.cashAfter = led.accounts[k].cash;
        r.sized = true; r.ledgerDone = true;
        console.log('  买入 ' + r.name + '（' + r.code + '）' + r.recSec + ' @' + r.buyPrice +
          ' ×' + qty + '股 费用' + res.fee + ' 余现金' + led.accounts[k].cash);
        // v2.3.106：成交即推飞书（异步，失败不影响记账）
        try { notifyFill(r, k); } catch (e) { }
      });
    });
  }

  // 卖出统一在上面 settleLedger 里做：跨日持仓和当天新仓走同一套本人教材规则，
  // 这里不再重复判断，避免同一条记录被卖两次。

  store.records = Object.keys(byId).map(k => byId[k]);
  store.updatedAt = new Date().toISOString();
  fs.writeFileSync(file, JSON.stringify(store, null, 1), 'utf8');
  LED.save(ROOT, led);
  rebuildModeStats();
  // 回填午后观察样本次日表现（幂等；取不到次日价标 missing 下次重试，不编价）
  try {
    const nLate = await backfillLateSamples(date);
    if (nLate) console.log('  午后样本回填次日表现 ' + nLate + ' 笔');
  } catch (e) { console.error('午后样本回填失败：' + e.message); }
  console.log('auto-track ' + date + ' records=' + store.records.length + ' active=' + store.records.filter(r => r.status !== 'closed').length);
}

/** 重建「模式×周期」统计：扫描全部日账本，聚合已结算记录，落盘 mode-stats.json */
function rebuildModeStats() {
  try {
    const files = fs.existsSync(DIR) ? fs.readdirSync(DIR).filter(f => /^\d{8}\.json$/.test(f)) : [];
    const records = [];
    files.forEach(f => {
      try {
        const doc = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
        (doc.records || []).forEach(r => records.push(r));
      } catch (e) { /* 单文件损坏不影响其余 */ }
    });
    const stats = MODE_SELECT.buildStats(records);
    const out = path.join(ROOT, 'data', 'live', 'mode-stats.json');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(stats, null, 1), 'utf8');
    return stats;
  } catch (e) {
    console.error('模式统计重建失败：' + e.message);
    return null;
  }
}

/**
 * 只结算通道（15:00 收盘窗口专用）
 * ------------------------------------------------------------
 * 四套教材的卖点大多是「D2 收盘卖」，只有在 15:00 之后判才成立。
 * 早盘那次运行里的 hm 是 9xx，永远进不了 1500 分支，于是仓位一直挂着、
 * 现金被吃干净。这里单独开一条只读持仓、只做结算的通道，供 15:00 调度调用。
 */
/** 仅跑历史午后样本归一化 + 次日胜率回填（供 Python 桥接层非交易时段手动触发）。 */
async function backfillOnly() {
  const now = new Date();
  const p2 = n => (n < 10 ? '0' : '') + n;
  const date = '' + now.getFullYear() + p2(now.getMonth() + 1) + p2(now.getDate());
  const n = await backfillLateSamples(date);
  console.log('backfill-only ' + date + ' filled=' + n);
}

async function settleOnly() {
  const now = new Date();
  const p2 = n => (n < 10 ? '0' : '') + n;
  const date = '' + now.getFullYear() + p2(now.getMonth() + 1) + p2(now.getDate());
  const led = LED.load(ROOT);
  const codeset = new Set();
  Object.keys(led.accounts).forEach(k => (led.accounts[k].positions || [])
    .forEach(p => p && p.code && codeset.add(String(p.code))));
  if (!codeset.size) { console.log('settle-only ' + date + '：无持仓，跳过'); return; }
  let quotes = {};
  try {
    const q = await getJSON('/api/quotes?codes=' + Array.from(codeset).join(','));
    if (q.ok && q.data) quotes = q.data;
  } catch (e) { }
  // ① 先补「已经过了卖出日还挂着」的：一律按卖出日收盘价（查缓存/本地日线），拿不到就继续挂
  const cp = await ensureClosePrices(overduePairs(led, date));
  const overdueOut = settleLedger(led, quotes, date, 1501, { overdueOnly: true, closePrices: cp });
  // ② 再走正常通道：只处理"今天正好是卖出日"的，按当日现价（15:00 后的真收盘）
  const todayOut = settleLedger(led, quotes, date, 1501, { sameDayOnly: true });
  const out = overdueOut.concat(todayOut);
  out.forEach(s => {
    if (s.markedWeak) console.log('  标记弱势 ' + s.name + '（' + s.code + '）');
    else if (s.t1Hold) console.log('  T+1 锁定 ' + s.name + '（' + s.code + '）：' + (s.note || '今日买入当日不能卖'));
    else if (s.pendingClose) console.log('  暂缺卖出日收盘价，保持挂单 ' + s.name + '（' + s.code + '）' + s.pendingClose);
    else if (s.closePrice) {
      console.log('  卖出 ' + s.name + '（' + s.code + '）@' + s.closePrice +
        ' 净' + (s.netPnl >= 0 ? '+' : '') + s.netPnl + ' · ' + s.reason);
      try { notifyFill(s, s.account, 'sell', s.sourceDate); } catch (e) { }
    }
  });
  LED.save(ROOT, led);
  rebuildModeStats();
  const n = out.filter(x => x.closePrice).length;
  const left = Object.keys(led.accounts).reduce((s, k) => s + (led.accounts[k].positions || []).length, 0);
  const pending = out.filter(x => x.pendingClose).length;
  console.log('settle-only ' + date + ' 平仓=' + n + ' 剩余持仓=' + left +
    (pending ? '（其中暂缺收盘价 ' + pending + ' 笔）' : ''));
}

/**
 * 「可买入」参考提醒（v2.3.24）
 * 用户口径：不只要成交才推，凡是按本人教材买点成立的票都要推一条参考（哪怕最后没买成）。
 * 这里只记事实：谁、什么票、触发价、涨停价、为什么没成交；同一天同一人同一票只记一条。
 */
function pushBuyable(store, r, info) {
  if (!store || !r || !r.code) return 0;
  if (!Array.isArray(store.alerts)) store.alerts = [];
  const id = String(r.date) + '|buyable|' + r.strategy + '|' + r.code;
  if (store.alerts.some(z => z && z.id === id)) return 0;
  const at = (info && info.at) || '';
  store.alerts.push({
    id: id, type: 'buyable', strategy: r.strategy, code: String(r.code), name: r.name || String(r.code),
    teach: r.teach || null,                    // 并集票：买点来自哪家教材（APK 标题会标）
    alsoBy: (r.alsoBy && r.alsoBy.length) ? r.alsoBy.slice() : null,
    at: at, ts: r.date + ' ' + at,
    price: info && info.price != null ? round2(info.price) : null,
    limitUp: info && info.limitUp != null ? round2(info.limitUp) : null,
    qty: info && info.qty != null ? Number(info.qty) : null,
    reason: (info && info.reason) || '',
    basis: (info && info.basis) || r.planNote || '',
    why: r.whyBuy || '', whyEntry: r.whyEntry || '', whyBoard: r.whyBoard || '',
    created: new Date().toISOString()
  });
  return 1;
}

/**
 * 一字/封板票的开板 / 回封提醒（v2.3.23）
 * ------------------------------------------------------------
 * 一字票 9:25 买不到，实盘四人不买，但盘中一旦开板就是「封单被砸开」的分歧信号，
 * 值得推一条通知让人回头看明天怎么走。
 * 口径：
 *  - 只认真实盘口：现价 < 涨停价 - 0.005 即判开板；回到涨停价判回封；
 *  - 同一只票每种事件一天只记一条，避免每分钟刷屏；
 *  - 拿不到现价或涨停价的直接跳过，不猜、不编。
 * 返回本次新增条数；alerts 直接写进 store 里（随当日账本一起落盘）。
 */
function applyOpenAlerts(store, items, quotes, date, hmsText, nowIso) {
  if (!store || typeof store !== 'object') return 0;
  if (!Array.isArray(store.alerts)) store.alerts = [];
  const out = items || [];
  const q = quotes || {};
  const at = String(hmsText || '').slice(0, 8);
  // 10:30 后产生的开板/回封：照常入账本留样本（攒午后回封胜率），但标记 afterCutoff，
  // APK 端读到即静默、不弹通知；页面照常展示并标注「午后观察·实盘未参与」。
  const hm = hmOf(at);
  const afterCutoff = hm != null && hm > CUTOFF_HM;
  let added = 0;
  const push = (type, a, px, lu) => {
    store.alerts.push({
      id: date + '|' + type + '|' + a.code,
      type: type, code: String(a.code), name: a.name || String(a.code),
      at: at, ts: date + ' ' + at,
      price: round2(px), limitUp: round2(lu),
      lbc: a.lbc == null ? null : Number(a.lbc),
      afterCutoff: afterCutoff,
      reason: afterCutoff ? '10:30 后午后观察，实盘未参与，仅留样本' : '',
      created: nowIso || new Date().toISOString()
    });
    added++;
  };
  out.filter(a => a && a.oneWord && a.code).forEach(a => {
    const code = String(a.code);
    const x = q[code] || {};
    const px = Number(x.price);
    const lu = Number(a.limitUp || x.limitUp);
    if (!(px > 0) || !(lu > 0)) return;
    const had = t => store.alerts.some(z => z && z.code === code && z.type === t);
    const isOpen = px < lu - 0.005;
    if (isOpen && !had('open')) push('open', a, px, lu);
    else if (!isOpen && had('open') && !had('reseal')) push('reseal', a, px, lu);
  });
  if (added) store.updatedAlertsAt = nowIso || new Date().toISOString();
  return added;
}

/**
 * 10:30 后的回封/开板观察样本（v2.3.34）
 * 口径：10:30 后不开新仓，这些票不买入；但盘口一旦回封/开板，照样记一条进账本留档，
 * 供后续统计「午后回封板次日胜率」。APK 端读到 afterCutoff=true 直接静默，不弹通知；
 * 页面照常展示并标注「午后观察·实盘未参与」。同票同事件一天只记一条。
 */
function pushLateObservation(store, r, plan, info) {
  if (!store || !r || !r.code) return 0;
  if (!Array.isArray(store.alerts)) store.alerts = [];
  const type = (info && info.type) || 'reseal';
  const id = String(r.date) + '|late-' + type + '|' + r.code;
  if (store.alerts.some(z => z && z.id === id)) return 0;
  const at = (info && info.at) || '';
  store.alerts.push({
    id: id, type: type, strategy: r.strategy, code: String(r.code), name: r.name || String(r.code),
    teach: r.teach || null, at: at, ts: r.date + ' ' + at,
    price: info && info.price != null ? round2(info.price) : null,
    limitUp: info && info.limitUp != null ? round2(info.limitUp) : null,
    lbc: plan && plan.lbc != null ? Number(plan.lbc) : null,
    afterCutoff: true,
    reason: '10:30 后午后观察，实盘未参与，仅留样本' + ((info && info.reason) ? '：' + info.reason : ''),
    created: new Date().toISOString()
  });
  return 1;
}

/** 拉一只票的日K，返回 {YYYYMMDD: {open, close}}（前复权，本地通达信/腾讯日K） */
async function klineNextRows(code) {
  const out = {};
  try {
    const j = await getJSON('/api/kline?code=' + code + '&n=120', 30000);
    const rows = (j && j.data) || [];
    rows.forEach(r => {
      const d = String(r.date || '').replace(/-/g, '');
      out[d] = { open: Number(r.open), close: Number(r.close) };
    });
  } catch (e) { /* 单只取不到不影响其它样本 */ }
  return out;
}

/**
 * 回填午后观察样本次日表现（v2.3.35）。
 * 遍历每日账本里的 afterCutoff 样本：次日交易日已到且尚未 closed 时，取次日 open/close，
 * 按「次日收盘相对触发价」算样本胜率（同时记相对涨停价溢价）；取不到次日价标 missing，下次重试，不编价。
 * 幂等：已 closed 的不重复算。返回本次新回填（closed）条数。
 */
async function backfillLateSamples(date, opts) {
  const dir = (opts && opts.dir) || DIR;
  if (!fs.existsSync(dir)) return 0;
  const fetchRows = (opts && opts.fetchRows) || klineNextRows;
  let filled = 0;
  let files = [];
  try { files = fs.readdirSync(dir).filter(f => /^\d{8}\.json$/.test(f)); } catch (e) { return 0; }
  for (const f of files) {
    const fp = path.join(dir, f);
    let doc = null;
    try { doc = JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { continue; }
    if (!Array.isArray(doc.alerts) || !doc.alerts.length) continue;
    const before = JSON.stringify(doc.alerts);
    doc.alerts.forEach(normalizeAlert);
    const marked = before !== JSON.stringify(doc.alerts);
    const todo = doc.alerts.filter(z => z.afterCutoff && z.nextStatus !== 'closed' &&
      z.nextDate && String(z.nextDate) <= String(date));
    if (!todo.length) {
      // 仅补了历史标记/样本元信息、次日尚未到：也要把标记落盘，避免下次再重复归一化。
      if (marked) {
        doc.updatedAt = new Date().toISOString();
        fs.writeFileSync(fp, JSON.stringify(doc, null, 1), 'utf8');
      }
      continue;
    }

    const byCode = {};
    todo.forEach(z => { (byCode[z.code] = byCode[z.code] || []).push(z); });
    let changed = false;
    for (const code of Object.keys(byCode)) {
      const rows = await fetchRows(code);
      for (const z of byCode[code]) {
        const row = rows[z.nextDate];
        if (!row || !(Number(row.close) > 0)) {
          if (z.nextStatus !== 'closed') { z.nextStatus = 'missing'; changed = true; }
          continue;
        }
        z.nextOpen = Number(row.open);
        z.nextClose = Number(row.close);
        const sp = Number(z.samplePrice);
        const lu = Number(z.sampleLimitUp);
        if (sp > 0) z.nextPnlPct = round2((Number(row.close) - sp) / sp * 100);
        if (lu > 0) z.nextVsLimitPct = round2((Number(row.close) - lu) / lu * 100);
        z.nextStatus = 'closed';
        changed = true;
        filled++;
      }
    }
    if (marked || changed) {
      doc.updatedAt = new Date().toISOString();
      fs.writeFileSync(fp, JSON.stringify(doc, null, 1), 'utf8');
    }
  }
  return filled;
}

if (require.main === module) {
  if (process.argv.includes('--settle-only')) {
    settleOnly().catch(e => { console.error('settle-only failed: ' + e.message); process.exitCode = 1; });
  } else if (process.argv.includes('--backfill-only')) {
    backfillOnly().catch(e => { console.error('backfill-only failed: ' + e.message); process.exitCode = 1; });
  } else {
    main().catch(e => { console.error('auto-track failed: ' + e.message); process.exitCode = 1; });
  }
}

module.exports = { settleLedger, settleOnly, backfillOnly, ensureClosePrices, overduePairs, applyOpenAlerts, pushBuyable, pushLateObservation, planFor, pullbackOk, inPlanRange, buildXiaobingUnion, XB_UNION, TEACH_LABEL, normalizeAlerts, normalizeAlert, backfillLateSamples, klineNextRows, rebuildModeStats, MODE_SELECT, notifyFill, _findPy };
