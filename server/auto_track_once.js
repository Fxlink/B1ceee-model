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

const ROOT = path.resolve(__dirname, '..');
const BASE = 'http://127.0.0.1:8765';
const DIR = path.join(ROOT, 'data', 'live', 'auto-track');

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
  vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'js', 'auction.js'), 'utf8'), { filename: 'auction.js' });
  const CYCLE = require(path.join(ROOT, 'js', 'cycle.js'));
  return {
    AUCTION: global.AUCTION,
    AO: require(path.join(ROOT, 'js', 'auction_order.js')),
    ZZ: require(path.join(ROOT, 'js', 'zhuangzhu.js')),
    ZQ: require(path.join(ROOT, 'js', 'zqnvwang.js')),
    LXS_ENG: require(path.join(ROOT, 'js', 'lxs.js')),
    CYCLE: CYCLE
  };
}

function strategise(result, cycleRes) {
  const all = (result && result.all) || [];
  const maxBoards = all.length ? Math.max.apply(null, all.map(x => Number(x.lbc) || 0)) : 0;
  let teamGap = null;
  if (maxBoards >= 2) {
    teamGap = 0;
    for (let b = 2; b <= maxBoards; b++) if (!all.some(x => (Number(x.lbc) || 0) === b)) teamGap++;
  }
  const picks = ((result && result.picks) || []).concat((result && result.watch) || []);
  const ctx = { cycle: cycleRes || null, maxBoards: maxBoards || null, teamGap: teamGap };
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
  try {
    const cy = await getJSON('/api/cycle');
    if (cy.ok && cy.data && ENG.CYCLE && ENG.CYCLE.judgeCycle) {
      const on = cy.data.base || cy.data.today || null;
      if (on) cycleRes = ENG.CYCLE.judgeCycle(on, cy.data.history, { prevPhase: null, dataGap: cy.data.historyGap || cy.data.staleGap || null });
    }
  } catch (e) { /* 周期缺失不影响四套硬门槛，只影响周期女王 */ }

  const { AUCTION, AO, ZZ, ZQ, LXS_ENG } = ENG;
  const result = AUCTION.build(data, { holdings: [] }, cycleRes);
  const { picks, ctx } = strategise(result, cycleRes);
  // 三人按各自教材从「当日全池」自己挑，不沿用我这边的筛后池
  const pool = (result && result.all && result.all.length) ? result.all : picks;

  const cands = [];
  try {
    (AO.build(result, { capital: 100000, maxOrders: 2 }).chosen || []).forEach(o => cands.push({
      strategy: 'xiaobing', code: o.code, name: o.name, stop: o.stop, pct: 20, basePct: 20,
      mode: 'xb', planText: '9:30 后按小冰买点触发，T+1 次日收盘卖'
    }));
  } catch (e) { }
  try {
    const r = ZZ.pick(pool, ctx);
    (r.main ? [r.main] : []).concat(r.alts || []).forEach(v => cands.push({
      strategy: 'zhuangzhu', code: v.code, name: v.name, stop: numOf(v.plan && v.plan.stop),
      pct: 30, basePct: 30, mode: 'range', planText: (v.plan && v.plan.stop) || ''
    }));
  } catch (e) { }
  try {
    const r = ZQ.pick(pool, ctx);
    if (r.main) cands.push({
      strategy: 'zqnvwang', code: r.main.code, name: r.main.name, stop: null,
      pct: Number((r.main.plan && r.main.plan.positionPct) || 30), basePct: 30,
      mode: 'open', planText: '领涨确认即买，示弱即走，D2 收盘卖'
    });
  } catch (e) { }
  try {
    const r = LXS_ENG.pick(pool, ctx);
    if (r.main) cands.push({
      strategy: 'lxs', code: r.main.code, name: r.main.name, stopPct: 4,
      pct: Number((r.main.plan && r.main.plan.positionPct) || 30), basePct: 30,
      mode: 'open', planText: '开盘价买，固定 4% 止损，次日开盘无条件走'
    });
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
  const byId = {};
  store.records.forEach(r => { byId[r.id] = r; });

  const sellDay = nextTradeDay(date);
  const sellDayTxt = sellDay.slice(4, 6) + '-' + sellDay.slice(6, 8);

  // 候选批量报价（买入触发与后续结算共用）
  let quotes = {};
  const uniq = Array.from(new Set(cands.map(c => String(c.code)).filter(Boolean)));
  if (uniq.length) {
    try {
      const q = await getJSON('/api/quotes?codes=' + uniq.join(','));
      if (q.ok && q.data) quotes = q.data;
    } catch (e) { }
  }

  for (const c of cands) {
    if (!c.code) continue;
    const x = quotes[String(c.code)] || {};
    const preClose = Number(x.preClose) > 0 ? Number(x.preClose) : null;
    const openPx = Number(x.open) > 0 ? Number(x.open) : null;
    let trig = null;
    if (c.strategy === 'xiaobing') {
      trig = hitXiaobing(await minuteBars(c.code, date), XB_ENTRY, openPx);
    } else if (c.mode === 'range') {
      trig = hitZhuangzhu(await minuteBars(c.code, date), preClose, openPx);
    } else if (openPx) {
      trig = { t: '0930', px: round2(openPx) };
    }
    if (!trig || !trig.px) continue;

    const id = date + '|' + c.strategy + '|' + c.code;
    const recTime = String(trig.t).slice(0, 2) + ':' + String(trig.t).slice(2, 4);
    if (!byId[id]) {
      byId[id] = {
        id: id, date: date, strategy: c.strategy, code: String(c.code), name: c.name || c.code,
        buyPrice: round2(trig.px), qty: 0, positionPct: c.pct || 30, basePct: c.basePct || c.pct || 30, initial: 100000,
        recTime: recTime, recTs: date + ' ' + recTime,
        planStop: c.stop != null ? Number(c.stop) : null,
        stopPct: c.stopPct != null ? Number(c.stopPct) : null,
        planSellDay: sellDayTxt, sellDate: sellDay,
        planText: c.planText || '',
        status: 'holding', source: 'auto', buyMode: c.mode,
        buyDate: date, buyDayLow: null, weakDate: null, closeReason: null,
        createdAt: new Date().toISOString(), updatedAt: null,
        closePrice: null, closedAt: null, pnlPct: null, pnlAmount: null
      };
    } else {
      const r = byId[id];
      // 同日重跑：首触时间与价格固定，不随后续行情漂移
      if (!r.recTime) { r.recTime = recTime; r.recTs = date + ' ' + recTime; }
      if (r.buyPrice == null) r.buyPrice = round2(trig.px);
      if (r.basePct == null) r.basePct = c.basePct || c.pct || 30;
      if (r.buyMode == null) r.buyMode = c.mode;
    }
  }

  const active = Object.keys(byId).map(k => byId[k]).filter(r => r.status !== 'closed');

  const today = new Date();
  const todayYmd = '' + today.getFullYear() + pad(today.getMonth() + 1) + pad(today.getDate());
  const todayHm = Number(pad(today.getHours()) + pad(today.getMinutes()));

  // 当日最低价（止损依据）与同战法仓位平均分
  if (active.length) {
    const need = Array.from(new Set(active.map(r => String(r.code))));
    try {
      const q = await getJSON('/api/quotes?codes=' + need.join(','));
      if (q.ok && q.data) quotes = Object.assign(quotes, q.data);
    } catch (e) { }
    const groups = {};
    active.forEach(r => { (groups[r.strategy] = groups[r.strategy] || []).push(r); });
    Object.keys(groups).forEach(k => {
      const list = groups[k];
      const base = Number(list[0].basePct || list[0].positionPct || 30);
      const n = list.length || 1;
      list.forEach(r => {
        const x = quotes[r.code] || {};
        const lowPx = Number(x.low) > 0 ? Number(x.low) : null;
        if (!r.buyDate) r.buyDate = date;
        if (lowPx && (r.buyDayLow == null || lowPx < r.buyDayLow)) r.buyDayLow = lowPx;
        if (r.buyPrice && (!r.sized || r.positionPct !== +(base / n).toFixed(2))) {
          // 每人 10 万本金，按战法仓位平均分给当天触发的几只（最小 1 手）
          r.positionPct = +(base / n).toFixed(2);
          r.qty = Math.max(100, Math.floor((Number(r.initial || 100000) * (base / n) / 100) / r.buyPrice / 100) * 100);
          r.amount = +(r.qty * r.buyPrice).toFixed(2);
          r.sized = true;
        }
        if (r.strategy === 'lxs' && r.stopPct != null && r.buyPrice) r.planStop = +(r.buyPrice * (1 - r.stopPct / 100)).toFixed(2);
      });
    });
  }

  function closeRec(r, px, why) {
    r.status = 'closed';
    r.closePrice = px;
    r.closeReason = why;
    r.closedAt = new Date().toISOString();
    if (r.buyPrice) r.pnlPct = +(((px / r.buyPrice) - 1) * 100).toFixed(2);
    if (r.buyPrice && r.qty) r.pnlAmount = +((px - r.buyPrice) * r.qty).toFixed(2);
  }

  // 卖出：各按本人教材，盘中实时触发（服务端每 20~180 秒跑一次）
  active.forEach(r => {
    if (!r.buyPrice) return;
    const x = quotes[r.code] || {};
    const price = Number(x.price) > 0 ? Number(x.price) : null;
    const openPx = Number(x.open) > 0 ? Number(x.open) : null;
    const isLaterDay = r.buyDate && todayYmd > r.buyDate;

    if (r.strategy === 'lxs') {
      if (r.planStop && price && price <= r.planStop + 1e-6) {
        closeRec(r, price, '盘中触及 4% 止损（固定止损，不扛单）');
      } else if (r.sellDate && todayYmd >= r.sellDate && openPx && todayHm >= 930) {
        closeRec(r, openPx, '次日开盘无条件走');
      }
      return;
    }

    if (r.strategy === 'zqnvwang') {
      if (r.buyDayLow && price && isLaterDay && price < r.buyDayLow) {
        closeRec(r, price, '跌破买入日最低价，示弱即走');
      } else if (r.sellDate && todayYmd >= r.sellDate && todayHm >= 1500 && price) {
        closeRec(r, price, 'D2 收盘卖');
      }
      return;
    }

    if (r.strategy === 'zhuangzhu') {
      if (r.weakDate) {
        if (todayYmd > r.weakDate && openPx && todayHm >= 930) closeRec(r, openPx, '收盘确认破买入日最低价，次日开盘走');
        return;
      }
      if (isLaterDay && todayHm >= 1500 && price) {
        if (r.buyDayLow && price < r.buyDayLow) {
          r.weakDate = todayYmd;
          r.closeReason = '收盘确认破买入日最低价（待次日开盘走）';
        } else if (r.sellDate && todayYmd >= r.sellDate) {
          closeRec(r, price, 'D2 收盘卖');
        }
      }
      return;
    }

    // 小冰：D2 收盘结算
    if (r.sellDate && todayYmd >= r.sellDate && todayHm >= 1500 && price) {
      closeRec(r, price, 'D2 收盘卖');
    }
  });

  store.records = Object.keys(byId).map(k => byId[k]);
  store.updatedAt = new Date().toISOString();
  fs.writeFileSync(file, JSON.stringify(store, null, 1), 'utf8');
  console.log('auto-track ' + date + ' records=' + store.records.length + ' active=' + store.records.filter(r => r.status !== 'closed').length);
}

main().catch(e => { console.error('auto-track failed: ' + e.message); process.exitCode = 1; });
