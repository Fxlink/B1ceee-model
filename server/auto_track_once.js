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

  const mains = [];
  try { (AO.build(result, { capital: 100000, maxOrders: 2 }).chosen || []).forEach(o => mains.push({ strategy: 'xiaobing', code: o.code, name: o.name, stop: o.stop, pct: 20, planText: '9:30 开盘价买入，T+1 次日收盘卖' })); } catch (e) { }
  try { const r = ZZ.pick(pool, ctx); if (r.main) mains.push({ strategy: 'zhuangzhu', code: r.main.code, name: r.main.name, stop: numOf(r.main.plan && r.main.plan.stop), pct: 30, planText: (r.main.plan && r.main.plan.stop) || '' }); } catch (e) { }
  try { const r = ZQ.pick(pool, ctx); if (r.main) mains.push({ strategy: 'zqnvwang', code: r.main.code, name: r.main.name, stop: null, pct: Number((r.main.plan && r.main.plan.positionPct) || 30), planText: '示弱即走，D2 收盘卖' }); } catch (e) { }
  try {
    const r = LXS_ENG.pick(pool, ctx);
    if (r.main) mains.push({ strategy: 'lxs', code: r.main.code, name: r.main.name, stopPct: 4, pct: Number((r.main.plan && r.main.plan.positionPct) || 30), planText: '固定 4% 止损，次日开盘无条件走' });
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

  mains.forEach(m => {
    if (!m.code) return;
    const id = date + '|' + m.strategy + '|' + m.code;
    if (byId[id]) return;
    byId[id] = {
      id: id, date: date, strategy: m.strategy, code: String(m.code), name: m.name || m.code,
      buyPrice: null, qty: 0, positionPct: m.pct || 30, initial: 100000,
      planStop: m.stop != null ? Number(m.stop) : null,
      stopPct: m.stopPct != null ? Number(m.stopPct) : null,
      planSellDay: sellDayTxt, sellDate: sellDay,
      planText: m.planText || '',
      status: 'holding', source: 'auto',
      buyDate: date, buyDayLow: null, weakDate: null, closeReason: null,
      createdAt: new Date().toISOString(), updatedAt: null,
      closePrice: null, closedAt: null, pnlPct: null, pnlAmount: null
    };
  });

  const active = Object.keys(byId).map(k => byId[k]).filter(r => r.status !== 'closed');

  const today = new Date();
  const todayYmd = '' + today.getFullYear() + pad(today.getMonth() + 1) + pad(today.getDate());
  const todayHm = Number(pad(today.getHours()) + pad(today.getMinutes()));

  // 报价：成本、最低价、以及按各自教材触发的卖出，都靠这一份
  let quotes = {};
  if (active.length) {
    try {
      const q = await getJSON('/api/quotes?codes=' + active.map(r => r.code).join(','));
      if (q.ok && q.data) quotes = q.data;
    } catch (e) { }
    active.forEach(r => {
      const x = quotes[r.code] || {};
      const openPx = Number(x.open) > 0 ? Number(x.open) : null;
      const lowPx = Number(x.low) > 0 ? Number(x.low) : null;
      if (!r.buyDate) r.buyDate = date;
      if (r.buyDayLow == null && lowPx) r.buyDayLow = lowPx;
      if (openPx && !r.buyPrice && todayHm >= 930) r.buyPrice = openPx;
      if (r.buyPrice && (!r.sized || !r.positionPct)) {
        // 每人 10 万本金，按战法仓位下单（最小 1 手）
        const DEF = { xiaobing: 20, zhuangzhu: 30, zqnvwang: 30, lxs: 30 };
        const pct = Number(r.positionPct || DEF[r.strategy] || 30);
        r.positionPct = pct;
        r.qty = Math.max(100, Math.floor((Number(r.initial || 100000) * pct / 100) / r.buyPrice / 100) * 100);
        r.amount = +(r.qty * r.buyPrice).toFixed(2);
        r.sized = true;
      }
      if (r.strategy === 'lxs' && r.stopPct != null && r.buyPrice) r.planStop = +(r.buyPrice * (1 - r.stopPct / 100)).toFixed(2);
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
