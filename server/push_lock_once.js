/**
 * push_lock_once.js —— 推送前把「今日挂单锁单快照」写进服务端（v2.3.108）
 *
 * 背景（2026-12-28 事故）：盘前飞书卡的「今日竞价」段读 data/live/morning/<date>.json
 * 里的 lock，而这个文件**只有浏览器页面打开时才由前端 POST 写入**。服务器上没人开页面，
 * 文件就是空的 → 卡片永远打「竞价评级尚未生成」，S 级票根本进不了推送。
 *
 * 这个脚本由 feishu_premarket.bat 在推送前调用：拿 9:25 冻结快照自己跑一遍引擎，
 * 把 S 级（可挂单）与 A 级（只观察）按前端同一套字段写进 /api/morning/lock。
 * 幂等：同一交易日重复跑只是覆盖成同样的内容。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const BASE = process.env.XB_API || 'http://127.0.0.1:8765';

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

function postJSON(p, body, timeout) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body), 'utf8');
    const u = new URL(BASE + p);
    const req = http.request({
      hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': data.length },
      timeout: timeout || 30000
    }, r => {
      let d = '';
      r.setEncoding('utf8');
      r.on('data', c => { d += c; });
      r.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout ' + p)); });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

function loadEngines() {
  global.window = global;
  global.self = global;
  global.TEXTBOOK = require(path.join(ROOT, 'js', 'textbook.js'));
  global.BOARD = require(path.join(ROOT, 'js', 'board.js'));
  global.LXS = require(path.join(ROOT, 'js', 'textbook_lxs.js'));
  global.POLICY = require(path.join(ROOT, 'js', 'policy230.js'));
  vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'js', 'auction.js'), 'utf8'),
    { filename: 'auction.js' });
  return {
    AUCTION: global.AUCTION,
    CYCLE: require(path.join(ROOT, 'js', 'cycle.js'))
  };
}

const pad = n => (n < 10 ? '0' : '') + n;
function ymdToCn(s) {
  s = String(s || '').replace(/-/g, '');
  return s.length === 8 ? (s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6, 8)) : '';
}

/** 从「≤10%（试错仓）」这类文本里抠出百分比数字 */
function pctOf(v) {
  if (v == null) return null;
  if (typeof v === 'number' && isFinite(v)) return v;
  const m = String(v).match(/(\d+(?:\.\d+)?)\s*%/);
  return m ? Number(m[1]) : null;
}

/** 引擎出来的一只票 → 前端锁单快照字段（字段名与 watchline.js 保持一致） */
function toLockItem(p, idx) {
  const plan = p.plan || {};
  const buyLow = plan.buyLow != null ? plan.buyLow : (p.buyLow != null ? p.buyLow : null);
  const buyHigh = plan.buyHigh != null ? plan.buyHigh : (p.buyHigh != null ? p.buyHigh : null);
  const orderPrice = (buyLow != null && buyHigh != null)
    ? +(((Number(buyLow) + Number(buyHigh)) / 2).toFixed(2))
    : (buyLow != null ? buyLow : (p.orderPrice != null ? p.orderPrice : null));
  const out = {
    code: p.code, name: p.name || '', grade: p.grade || '',
    score: p.score != null ? p.score : null,
    gap: p.gap != null ? p.gap : null,
    aucPrice: p.aucPrice != null ? p.aucPrice : (p.price != null ? p.price : null),
    orderLow: buyLow, orderHigh: buyHigh, orderPrice: orderPrice,
    stop: plan.stopPrice != null ? plan.stopPrice : (p.stop != null ? p.stop : null),
    positionPct: pctOf(plan.position != null ? plan.position : p.positionPct)
  };
  if (p.rank != null) out.rank = p.rank; else out.rank = idx + 1;
  const why = (p.reasons && p.reasons.length) ? p.reasons.slice(0, 3).join('；') : '';
  if (why) out.why = why;
  return out;
}

/**
 * 9:25:00 起竞价快照要等到 9:25:5x 才 frozen。任务在 9:25:26 就醒了，
 * 早读会拿到「竞价未完成」的残缺数据 → S 级算空。这里自己轮询等冻结，
 * 最多等 150 秒；非交易日/快照日期不是今天则立刻退出，不空等。
 */
async function waitFrozen(maxMs) {
  const t0 = Date.now();
  let last = {};
  while (Date.now() - t0 < (maxMs || 150000)) {
    let d = {};
    try { const a = await getJSON('/api/auction'); d = (a && a.data) || {}; } catch (e) { d = {}; }
    last = d;
    if (d.frozen && d.frozenAt) { console.log('竞价已冻结 ' + d.frozenAt + '，进入 S 级计算'); return d; }
    if (d.auctionDate) {
      const cn0 = ymdToCn(d.auctionDate);
      const today0 = (() => { const n = new Date(); return n.getFullYear() + '-' + pad(n.getMonth() + 1) + '-' + pad(n.getDate()); })();
      if (cn0 && cn0 !== today0) { console.log('[skip] 快照日期 ' + cn0 + ' 非今日，不写锁单'); return null; }
    }
    if (d.tradeDay === false) { console.log('[skip] 非交易日，不写锁单'); return null; }
    await new Promise(r => setTimeout(r, 5000));
  }
  console.log('[warn] 等待冻结超时，按现有快照继续（phase=' + last.phase + '）');
  return last;
}

async function main() {
  const data = await waitFrozen();
  if (!data) { return; }
  if (!data.auctionDate) { console.log('[skip] /api/auction 没有 auctionDate，不写锁单'); return; }
  const cn = ymdToCn(data.auctionDate);
  if (!cn) { console.log('[skip] auctionDate 异常：' + data.auctionDate); return; }

  const ENG = loadEngines();
  let cycleRes = null;
  try {
    const cy = await getJSON('/api/cycle');
    const on = (cy.data && (cy.data.base || cy.data.today)) || null;
    if (on && ENG.CYCLE && ENG.CYCLE.judgeCycle) {
      cycleRes = ENG.CYCLE.judgeCycle(on, cy.data.history, {
        prevPhase: null, dataGap: cy.data.historyGap || cy.data.staleGap || null
      });
    }
  } catch (e) { /* 周期缺失不影响 S/A 硬门槛 */ }

  const result = ENG.AUCTION.build(data, { holdings: [] }, cycleRes);
  const verdict = result.verdict || {};
  const picks = result.picks || [];
  const watch = result.watch || [];

  const chosen = picks.filter(p => p.grade === 'S').map(toLockItem);
  const standby = watch.map(toLockItem);
  const now = new Date();
  const lock = {
    lockedAt: now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate()) +
      ' ' + pad(now.getHours()) + ':' + pad(now.getMinutes()) + ':' + pad(now.getSeconds()),
    date: cn,
    orderWindow: '9:25-9:30',
    canBuy: chosen.length > 0,
    criteria: verdict.title || verdict.desc || '',
    chosen: chosen,
    standby: standby
  };

  const r = await postJSON('/api/morning/lock', { date: cn, lock: lock });
  console.log('锁单写入 ' + cn + '：S=' + chosen.length + ' 观察=' + standby.length +
    ' canBuy=' + lock.canBuy + '  → ' + JSON.stringify(r).slice(0, 160));
  (chosen.length ? chosen : standby).forEach(o => {
    console.log('  ' + o.grade + ' ' + o.code + ' ' + o.name + ' ' + o.score + '分' +
      ' 买' + (o.orderLow != null ? o.orderLow : '-') + '~' + (o.orderHigh != null ? o.orderHigh : '-') +
      ' 止损' + (o.stop != null ? o.stop : '-') + ' 仓位' + (o.positionPct != null ? o.positionPct + '%' : '-'));
  });
}

main().catch(e => { console.error('push_lock_once 失败：' + e.message); process.exitCode = 1; });
