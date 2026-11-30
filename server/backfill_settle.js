/**
 * 历史实盘补结算（T+1 口径）
 * ------------------------------------------------------------------
 * 用途：服务没跑/当天没赶上次日 09:31 补结算时，用免费历史日 K 把
 *       data/live/results.jsonl 里 pendingNext 的旧行补齐。
 *
 * 原则：
 *   1. 只追加 amend 行，绝不改写历史行（日志只追加、可追溯）。
 *   2. 同一 (date, code) 已有 amend 行就跳过，可重复运行、幂等。
 *   3. 结算口径直接调用 js/live.js 的 settleTrade，不另写一套。
 *   4. 次日 K 线取不到就跳过，等下次再试，不编造价格。
 *
 * 运行：node server/backfill_settle.js [--dry-run]
 */
const fs = require('fs');
const path = require('path');
const LIVE = require(path.join(__dirname, '..', 'js', 'live.js'));

const ROOT = path.join(__dirname, '..');
const F_RES = path.join(ROOT, 'data', 'live', 'results.jsonl');
const DRY = process.argv.includes('--dry-run');

function readJsonl(p) {
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, 'utf8').split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l));
}
function appendJsonl(p, obj) { fs.appendFileSync(p, JSON.stringify(obj) + '\n', 'utf8'); }
function p2(x) { return Math.round(x * 100) / 100; }
function fmt() {
  const d = new Date(), z = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + z(d.getMonth() + 1) + '-' + z(d.getDate()) + ' ' + z(d.getHours()) + ':' + z(d.getMinutes()) + ':' + z(d.getSeconds());
}

/** 腾讯前复权日 K（与 server/tdx_bridge.py 的 fetch_kline 同源，免费接口） */
async function fetchKline(code, n) {
  const sym = (/^[69]/.test(String(code)) ? 'sh' : 'sz') + String(code).padStart(6, '0');
  const url = 'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=' + sym + ',day,,,' + (n || 20) + ',qfq';
  const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(12000) });
  const j = await r.json();
  const node = j && j.data && j.data[sym];
  const rows = node ? (node.qfqday || node.day || []) : [];
  return rows.filter(x => x.length >= 6).map(x => ({
    date: x[0], open: +x[1], close: +x[2], high: +x[3], low: +x[4], volume: +x[5]
  }));
}

async function main() {
  const all = readJsonl(F_RES);
  const done = new Set(all.filter(r => r.amend).map(r => r.date + '|' + r.code));
  const pend = all.filter(r => r.pendingNext && !r.amend && !done.has(r.date + '|' + r.code));
  if (!pend.length) { console.log('没有待补结算记录（或均已补过）'); return; }
  console.log('待补结算 ' + pend.length + ' 笔' + (DRY ? '（试算，不写文件）' : ''));

  const cache = {};
  let n = 0, skip = 0;
  for (const r of pend) {
    if (!cache[r.code]) {
      cache[r.code] = await fetchKline(r.code, 30).catch(e => { console.log('  取K线失败 ' + r.code + ': ' + e.message); return []; });
      await new Promise(res => setTimeout(res, 100));
    }
    const bars = cache[r.code];
    const i = bars.findIndex(b => b.date === r.date);
    const b2 = i >= 0 ? bars[i + 1] : null;   // 买入日的下一根日 K = 次日
    if (!b2 || !(b2.open > 0)) { console.log('  跳过 ' + r.code + '：拿不到次日开盘价'); skip++; continue; }

    const st = LIVE.settleTrade(
      { buy: r.buy, stop: r.stop, lu: r.lu },
      { open: r.open, high: r.high, low: r.low, close: r.close },
      b2
    );
    const line = Object.assign({}, r, {
      amend: true, exitType: st.exitType, exitPx: st.exitPx,
      ret: st.ret, retReal: st.retReal, nextOpen: p2(b2.open),
      pendingNext: false, settledAt: fmt(),
      via: 'backfill_settle.js',
    });
    console.log('  ' + r.date + ' ' + r.code + ' ' + r.name + ' 次日开盘 ' + b2.open + ' → ' + (st.ret >= 0 ? '+' : '') + st.ret + '%');
    if (!DRY) appendJsonl(F_RES, line);
    n++;
  }
  console.log('完成：补结算 ' + n + ' 笔，跳过 ' + skip + ' 笔' + (DRY ? '（试算）' : ''));
}
main().catch(e => { console.error(e); process.exitCode = 1; });

module.exports = { fetchKline, readJsonl, appendJsonl };
