/**
 * push_intraday_once.js —— 盘中扫描：出现 S 级票立刻推飞书（v2.3.109）
 *
 * 由计划任务每 2 分钟触发；自身做时间窗与交易日守卫，窗口外直接退出（几乎零开销）。
 * 判定完全复用 9:25 同一套引擎（AUCTION.build），所以周期闸门、S 级硬门槛与盘前一致：
 * 退潮期、赚钱效应枯竭时引擎自己就不出 S，不会误推。
 *
 * 去重：data/live/intraday-<YYYYMMDD>.txt 记录当天已推过的代码，同一只票只推一次。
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
  const line = '[' + new Date().toISOString().replace('T', ' ').slice(0, 19) + '] ' +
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

/** 只在 A 股连续竞价时段跑：9:30-11:30 / 13:00-14:57，且必须是交易日 */
function inWindow(d) {
  const day = d.getDay();
  if (day === 0 || day === 6) return false;
  const m = d.getHours() * 60 + d.getMinutes();
  return (m >= 570 && m <= 690) || (m >= 780 && m <= 897);
}

async function main() {
  const now = new Date();
  if (!inWindow(now)) { return; }  // 静默退出，避免刷日志

  const a = await getJSON('/api/auction');
  const data = (a && a.data) || {};
  if (!data.auctionDate) { log('intraday skip: 无 auctionDate'); return; }
  const dateCn = String(data.auctionDate).replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3');
  const today = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());
  if (dateCn !== today) { log('intraday skip: 快照日期 ' + dateCn + ' 非今日'); return; }
  if (data.tradeDay === false) { log('intraday skip: 非交易日'); return; }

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

  const result = ENG.AUCTION.build(data, { holdings: [] }, cycleRes);
  const picks = (result.picks || []).filter(p => p.grade === 'S');
  if (!picks.length) { return; }

  const f = path.join(LIVE, 'intraday-' + today.replace(/-/g, '') + '.txt');
  let pushed = [];
  try { pushed = fs.readFileSync(f, 'utf8').split(/\r?\n/).map(s => s.trim()).filter(Boolean); } catch (e) {}
  const fresh = picks.filter(p => pushed.indexOf(String(p.code)) < 0);
  if (!fresh.length) { return; }

  let hook = '';
  try { hook = fs.readFileSync(path.join(LIVE, 'feishu-webhook.txt'), 'utf8').split(/\r?\n/)[0].trim(); } catch (e) {}
  if (!hook) { log('intraday err: 没有 webhook'); return; }

  const hhmm = pad(now.getHours()) + ':' + pad(now.getMinutes());
  const lines = fresh.map(p => {
    const plan = p.plan || {};
    const zone = (plan.buyLow != null && plan.buyHigh != null && plan.buyLow != plan.buyHigh)
      ? (money(plan.buyLow) + '~' + money(plan.buyHigh))
      : money(plan.buyLow != null ? plan.buyLow : plan.buyHigh);
    const pos = String(plan.position || '').replace(/\s+/g, '');
    const why = (p.reasons || []).slice(0, 2).join('；');
    return '**' + p.code + ' ' + (p.name || '') + '** ' + (p.score != null ? p.score + '分' : '') +
      '\n现价 ' + money(p.aucPrice) + '（高开 ' + (p.gap != null ? Number(p.gap).toFixed(2) : '-') + '%）' +
      '\n买区 **' + zone + '** ｜ 止损 **' + money(plan.stopPrice) + '** ｜ 仓位 ' + (pos || '-') +
      (why ? '\n' + why : '');
  });

  const payload = {
    msg_type: 'interactive',
    card: {
      config: { wide_screen_mode: true },
      header: {
        template: 'orange',
        title: { tag: 'plain_text', content: '⚡ 小冰盘中提示 · 出现 S 级 ' + hhmm }
      },
      elements: [
        { tag: 'div', text: { tag: 'lark_md', content: lines.join('\n\n') } },
        { tag: 'hr' },
        { tag: 'div', text: { tag: 'lark_md', content: '周期：' + ((result.verdict && result.verdict.phase) || '-') +
          ' ｜ 仓位上限 ' + ((result.verdict && result.verdict.posText) || '-') +
          '\n竞价筛选出 S 级，盘中做到价再挂；破止损走人。不构成投资建议。' } }
      ]
    }
  };

  const r = await postHook(hook, payload);
  if (r && r.code === 0) {
    fs.appendFileSync(f, fresh.map(p => String(p.code)).join('\r\n') + '\r\n');
    log('intraday ok: 推送 ' + fresh.map(p => p.code + ' ' + p.name).join('、'));
  } else {
    log('intraday err: ' + JSON.stringify(r).slice(0, 200));
  }
}

main().catch(e => log('intraday fail: ' + e.message));
