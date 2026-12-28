/**
 * push_intraday_once.js —— 盘中实时监控：锁单里的票到位/破位立刻推飞书（v2.3.110）
 *
 * 为什么改：v2.3.109 每 2 分钟重跑竞价引擎，但 /api/auction 的价格是 9:25 冻结快照
 * （quoteTime 恒为 0925xx），输入不变 → 输出不变 → 永远和 9:25 同结果，功能实际是死的。
 * 现在改成拿 /api/quotes 的实时价，盯当天锁单（S 级 chosen + A 级 standby）：
 *   - hit   实时价进入买区 [orderLow, orderHigh] → 可挂
 *   - break 实时价跌破止损 → 放弃/走人
 * 一只票一种事件一天只推一次（data/live/intraday-<YYYYMMDD>.txt 去重）。
 *
 * 守卫：周末不跑；只在 9:30-11:30 / 13:00-14:57 跑；非交易日、无锁单、无事件都静默退出。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const BASE = process.env.XB_API || 'http://127.0.0.1:8765';
const LIVE = path.join(ROOT, 'data', 'live');

function log() {
  // 用本地时间（服务器为 CST）；toISOString 是 UTC，会让日志差 8 小时
  const d = new Date();
  const p = n => (n < 10 ? '0' : '') + n;
  const line = '[' + d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
    ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()) + '] ' +
    Array.prototype.slice.call(arguments).join(' ');
  console.log(line);
  try { fs.appendFileSync(path.join(LIVE, 'feishu-push.log'), line + '\r\n'); } catch (e) {}
}

function getJSON(p, timeout) {
  return new Promise((resolve, reject) => {
    const req = http.get(BASE + p, { timeout: timeout || 30000 }, r => {
      let d = ''; r.setEncoding('utf8');
      r.on('data', c => { d += c; });
      r.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout ' + p)); });
    req.on('error', reject);
  });
}

function postHook(url, body) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body), 'utf8');
    const u = new URL(url);
    const req = https.request({
      hostname: u.hostname, path: u.pathname + u.search, method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': data.length },
      timeout: 20000
    }, r => {
      let d = ''; r.setEncoding('utf8');
      r.on('data', c => { d += c; });
      r.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(new Error('bad resp ' + d)); } });
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('hook timeout')); });
    req.on('error', reject);
    req.write(data); req.end();
  });
}

function loadEngines() {
  global.window = global; global.self = global;
  global.TEXTBOOK = require(path.join(ROOT, 'js', 'textbook.js'));
  global.BOARD = require(path.join(ROOT, 'js', 'board.js'));
  global.LXS = require(path.join(ROOT, 'js', 'textbook_lxs.js'));
  global.POLICY = require(path.join(ROOT, 'js', 'policy230.js'));
  vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'js', 'auction.js'), 'utf8'), { filename: 'auction.js' });
  return { AUCTION: global.AUCTION, CYCLE: require(path.join(ROOT, 'js', 'cycle.js')) };
}

const pad = n => (n < 10 ? '0' : '') + n;
const money = v => (v == null ? '-' : String(Math.round(Number(v) * 100) / 100));
const num = v => (v == null ? null : Number(v));

function inWindow(d) {
  const day = d.getDay();
  if (day === 0 || day === 6) return false;
  const m = d.getHours() * 60 + d.getMinutes();
  return (m >= 570 && m <= 690) || (m >= 780 && m <= 897);
}

/** 读去重文件，兼容 code|event、HH:MM|code|event、HH:MM|code|event|price 三种格式 */
function readPushed(f) {
  const keys = [];
  try {
    for (const ln of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
      const s = ln.trim();
      if (!s) continue;
      const ps = s.split('|').map(x => x.trim());
      if (ps.length >= 3) {
        // HH:MM|code|event[|price]  → 取 code|event；code|event|price（无时间）同理
        const isTime = /^\d{1,2}:\d{2}$/.test(ps[0]);
        keys.push(isTime ? (ps[1] + '|' + ps[2]) : (ps[0] + '|' + ps[1]));
      } else if (ps.length === 2) {
        keys.push(ps[0] + '|' + ps[1]);
      }
    }
  } catch (e) {}
  return keys;
}

/** 锁单为空时兜底：自己跑一遍竞价引擎，拿 S 级 + A 级 */
async function fallbackFromEngine(data) {
  const ENG = loadEngines();
  let cycleRes = null;
  try {
    const cy = await getJSON('/api/cycle');
    const on = (cy.data && (cy.data.base || cy.data.today)) || null;
    if (on && ENG.CYCLE && ENG.CYCLE.judgeCycle) {
      cycleRes = ENG.CYCLE.judgeCycle(on, cy.data.history,
        { prevPhase: null, dataGap: cy.data.historyGap || cy.data.staleGap || null });
    }
  } catch (e) {}
  const r = ENG.AUCTION.build(data, { holdings: [] }, cycleRes);
  const map = (p) => {
    const pl = p.plan || {};
    return {
      code: p.code, name: p.name, grade: p.grade, score: p.score,
      orderLow: pl.buyLow, orderHigh: pl.buyHigh, stop: pl.stopPrice
    };
  };
  return {
    chosen: (r.picks || []).filter(p => p.grade === 'S').map(map),
    standby: (r.watch || []).map(map)
  };
}

async function main() {
  const now = new Date();
  if (!inWindow(now)) { return; }

  const a = await getJSON('/api/auction');
  const data = (a && a.data) || {};
  if (!data.auctionDate) { return; }
  const dateCn = String(data.auctionDate).replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3');
  const today = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());
  if (dateCn !== today) { return; }
  if (data.tradeDay === false) { return; }

  // 1) 当天锁单
  let plan = null;
  try {
    const m = await getJSON('/api/morning?date=' + dateCn);
    const lk = (m && m.data && m.data.lock) || null;
    if (lk && ((lk.chosen && lk.chosen.length) || (lk.standby && lk.standby.length))) {
      plan = { chosen: lk.chosen || [], standby: lk.standby || [] };
    }
  } catch (e) {}
  if (!plan) {
    plan = await fallbackFromEngine(data);   // 兜底：锁单没写成功时自己算
  }
  const watch = (plan.chosen || []).concat(plan.standby || [])
    .filter(o => o && o.code && (num(o.orderLow) != null || num(o.stop) != null));
  if (!watch.length) { return; }

  // 2) 实时价
  let quotes = {};
  try {
    const q = await getJSON('/api/quotes?codes=' + watch.map(o => o.code).join(','), 20000);
    quotes = (q && q.data) || {};
  } catch (e) { log('intraday err: 取实时价失败 ' + e.message); return; }

  // v2.3.121：S 级到位时要给「各户可买手数」，需要各账户可用现金
  let accts = {};
  try {
    const at = await getJSON('/api/auto-track?date=' + today.replace(/-/g, ''), 20000);
    accts = ((at && at.data) || {}).accounts || {};
  } catch (e) { log('intraday warn: 取账户资金失败 ' + e.message); }

  // 3) 逐票判事件
  const f = path.join(LIVE, 'intraday-' + today.replace(/-/g, '') + '.txt');
  const pushed = readPushed(f);
  const hhmm = pad(now.getHours()) + ':' + pad(now.getMinutes());
  const events = [];
  for (const o of watch) {
    const qq = quotes[o.code];
    if (!qq || qq.price == null) continue;
    const px = Number(qq.price);
    if (!isFinite(px) || px <= 0) continue;
    const lo = num(o.orderLow), hi = num(o.orderHigh), st = num(o.stop);
    const hadHit = pushed.indexOf(o.code + '|hit') >= 0;
    let ev = null;
    if (st != null && px <= st) ev = 'break';
    else if (lo != null && hi != null && px >= lo && px <= hi) ev = 'hit';
    else if (lo != null && hi == null && px <= lo) ev = 'hit';
    else if (hadHit && lo != null && px < lo * 0.99) ev = 'back';   // 到位后又跌回买区下沿 1% 以下
    // v2.3.117：没到位过、直接高开或拉升越过买区上沿 1% 以上 → 推一次「已拉过」，
    // 免得用户以为「群里没消息 = 没机会」，实际是这票已经走掉了（2026-12-28 600868/603906 就静默错过）。
    else if (!hadHit && hi != null && px > hi * 1.03) ev = 'miss';
    if (!ev) continue;
    const key = o.code + '|' + ev;
    if (pushed.indexOf(key) >= 0) continue;
    events.push({ o: o, q: qq, px: px, ev: ev, key: key, isS: o.grade === 'S' });
    pushed.push(key);
  }
  if (!events.length) { return; }

  let hook = '';
  try { hook = fs.readFileSync(path.join(LIVE, 'feishu-webhook.txt'), 'utf8').split(/\r?\n/)[0].trim(); } catch (e) {}
  if (!hook) { log('intraday err: 没有 webhook'); return; }

  const hits = events.filter(e => e.ev === 'hit');
  const backs = events.filter(e => e.ev === 'back');
  const breaks = events.filter(e => e.ev === 'break');
  const misses = events.filter(e => e.ev === 'miss');
  const pctText = e => (e.q.changePct != null ? (Number(e.q.changePct) > 0 ? '+' : '') + Number(e.q.changePct).toFixed(2) : '-') + '%';
  const parts = [];
  if (hits.length) {
    parts.push(hits.map(e => {
      const o = e.o;
      const tag = e.isS ? '**S 级可挂**' : '观察池到位（A 级，不挂单）';
      const zone = (o.orderLow != null && o.orderHigh != null && Number(o.orderLow) !== Number(o.orderHigh))
        ? money(o.orderLow) + '~' + money(o.orderHigh) : money(o.orderLow != null ? o.orderLow : o.orderHigh);
      let sug = '';
      if (e.isS) {
        const pct = Number(o.positionPct || o.basePct || 20);
        const lab = { xiaobing: '小冰', zhuangzhu: '庄主', lxs: '龙行刺', zqnvwang: '周期女王' };
        const bits = [];
        ['xiaobing', 'zhuangzhu', 'lxs', 'zqnvwang'].forEach(function (k) {
          const a = accts[k];
          if (!a || !e.px) return;
          const q = Math.floor((Number(a.cash || 0) * pct / 100) / e.px / 100) * 100;
          if (q >= 100) bits.push(lab[k] + ' ' + q);
        });
        if (bits.length) sug = '\n按 ' + pct + '% 仓位可买：' + bits.join(' ／ ');
      }
      return '**' + o.code + ' ' + (o.name || '') + '** ' + tag +
        '\n实时 **' + money(e.px) + '**（' + pctText(e) + '）' +
        ' ｜ 买区 ' + zone + ' ｜ 止损 ' + money(o.stop) +
        (o.score != null ? ' ｜ ' + o.score + '分' : '') + sug;
    }).join('\n\n'));
  }
  if (backs.length) {
    parts.push(backs.map(e => {
      const o = e.o;
      return '**' + o.code + ' ' + (o.name || '') + '** 到位后回落' +
        '\n实时 **' + money(e.px) + '**（' + pctText(e) + '）已跌破买区下沿 ' +
        money(o.orderLow) + ' → 撤单，不追';
    }).join('\n\n'));
  }
  if (breaks.length) {
    parts.push(breaks.map(e => {
      const o = e.o;
      return '**' + o.code + ' ' + (o.name || '') + '** 跌破止损' +
        '\n实时 **' + money(e.px) + '**（' + pctText(e) + '）' +
        ' ｜ 止损 ' + money(o.stop) + ' → 放弃，不接';
    }).join('\n\n'));
  }
  if (misses.length) {
    parts.push(misses.map(e => {
      const o = e.o;
      const hi = Number(o.orderHigh != null ? o.orderHigh : o.orderLow);
      const over = isFinite(hi) && hi > 0 ? ((e.px - hi) / hi * 100) : null;
      const zone = (o.orderLow != null && o.orderHigh != null && Number(o.orderLow) !== Number(o.orderHigh))
        ? money(o.orderLow) + '~' + money(o.orderHigh) : money(hi);
      return '**' + o.code + ' ' + (o.name || '') + '** 已拉过买区' +
        '\n实时 **' + money(e.px) + '**（' + pctText(e) + '）' +
        ' ｜ 买区 ' + zone +
        (over != null ? ' ｜ 高出 ' + over.toFixed(1) + '%' : '') +
        ' → 已拉开 3% 以上不追，回落到买区仍会提示';
    }).join('\n\n'));
  }

  const title = (hits.length ? '⚡ 小冰盘中提示 · 买区到位'
    : (breaks.length ? '⚠ 小冰盘中提示 · 跌破止损'
      : (backs.length ? '⚠ 小冰盘中提示 · 到位后回落' : '💤 小冰盘中提示 · 已拉过买区')));
  const payload = {
    msg_type: 'interactive',
    card: {
      config: { wide_screen_mode: true },
      header: { template: hits.length ? 'orange' : ((misses.length && !breaks.length && !backs.length) ? 'grey' : 'red'), title: { tag: 'plain_text', content: title + ' ' + hhmm } },
      elements: [
        { tag: 'div', text: { tag: 'lark_md', content: parts.join('\n\n———\n\n') } },
        { tag: 'hr' },
        { tag: 'div', text: { tag: 'lark_md', content: '依据 9:25 锁单清单用实时价监控；A 级只做盯盘记录，不挂单。不构成投资建议。' } }
      ]
    }
  };

  if (process.argv.indexOf('--dry') >= 0) {
    log('intraday DRY: ' + title + ' | ' + events.map(e => e.o.code + ' ' + e.ev + '@' + e.px).join('、'));
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  const r = await postHook(hook, payload);
  if (r && r.code === 0) {
    fs.appendFileSync(f, events.map(e => hhmm + '|' + e.key + '|' + money(e.px)).join('\r\n') + '\r\n');
    log('intraday ok: ' + events.map(e => e.o.code + ' ' + e.ev + '@' + e.px).join('、'));
  } else {
    log('intraday err: ' + JSON.stringify(r).slice(0, 200));
  }
}

main().catch(e => log('intraday fail: ' + e.message));
