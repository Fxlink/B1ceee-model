/**
 * 小冰买点优化器（不写死买点）
 * 用真实分钟数据回放：对每个「小冰当日推荐」的票，在多个候选买点下算买入价，
 * 统一按教材卖出（D2 收盘），统计各买点的胜率与平均收益，样本够才写回配置。
 *
 * 用法：node server/optimize_xiaobing_entry.js [--force]
 * 数据来源：data/live/minute/<date>/<code>.json（服务端每天交易时段自动落盘）
 * 输出：data/live/xiaobing-entry-report.json，样本达标时更新 data/live/xiaobing-entry.json
 */
const fs = require('fs');
const path = require('path');
const http = require('http');

const ROOT = path.resolve(__dirname, '..');
const MIN_DIR = path.join(ROOT, 'data', 'live', 'minute');
const TRACK_DIR = path.join(ROOT, 'data', 'live', 'auto-track');
const CFG_FILE = path.join(ROOT, 'data', 'live', 'xiaobing-entry.json');
const REP_FILE = path.join(ROOT, 'data', 'live', 'xiaobing-entry-report.json');
const HOST = '127.0.0.1';
const PORT = 8765;
const MIN_DAYS = 10;     // 至少 10 个交易日的分时样本
const MIN_TRADES = 20;   // 至少 20 笔
const EDGE = 1.0;        // 最优买点要比「开盘价」平均收益高 1 个百分点才换

function getJSON(urlPath) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: HOST, port: PORT, path: urlPath, timeout: 12000 }, res => {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', d => { buf += d; });
      res.on('end', () => {
        try { resolve(JSON.parse(buf)); } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
  });
}

function round2(x) { return Math.round(x * 100) / 100; }
function mean(a) { return a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0; }

// 候选买点：开盘价、开盘后 N 分钟、尾盘、回踩当日均价
const MODES = [
  { key: 'open', label: '开盘价 9:30', pick: (b, ctx) => b[0] ? b[0].o : null },
  { key: 'd5', label: '9:35', pick: (b, ctx) => at(b, '0935') },
  { key: 'd15', label: '9:45', pick: (b, ctx) => at(b, '0945') },
  { key: 'd30', label: '10:00', pick: (b, ctx) => at(b, '1000') },
  { key: 'd60', label: '10:30', pick: (b, ctx) => at(b, '1030') },
  { key: 'd120', label: '11:30', pick: (b, ctx) => at(b, '1130') },
  { key: 'pm', label: '13:30', pick: (b, ctx) => at(b, '1330') },
  { key: 'tail', label: '14:57 尾盘', pick: (b, ctx) => at(b, '1457') },
  { key: 'vwap', label: '首次回踩均价', pick: (b, ctx) => vwapTouch(b) },
  { key: 'pull1', label: '回踩开盘-1%', pick: (b, ctx) => pullback(b, 0.99) },
];

function at(bars, hm) {
  const b = bars.find(x => x.t >= hm);
  return b ? b.c : null;
}

// 用累计成交额/成交量估算均价，取第一次价格回落到均价附近的那一分钟价
function vwapTouch(bars) {
  let vol = 0;
  let amt = 0;
  for (const b of bars) {
    if (b.v > 0 && b.a > 0) { vol += b.v; amt += b.a; }
    const vwap = vol > 0 ? amt / vol : null;
    if (vwap && b.l <= vwap && b.h >= vwap) return round2(vwap);
  }
  return null;
}

function pullback(bars, ratio) {
  const px = bars[0].o * ratio;
  const hit = bars.find(b => b.l <= px);
  return hit ? round2(Math.min(px, hit.o)) : null;
}

function loadMinute(date, code) {
  const f = path.join(MIN_DIR, date, code + '.json');
  if (!fs.existsSync(f)) return null;
  try {
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    const bars = (j.bars || j.data && j.data.bars || []).filter(b => b && b.t && b.h != null);
    return bars.length ? bars : null;
  } catch (e) { return null; }
}

function xiaobingRecs() {
  if (!fs.existsSync(TRACK_DIR)) return [];
  const out = [];
  for (const f of fs.readdirSync(TRACK_DIR)) {
    if (!/^\d{8}\.json$/.test(f)) continue;
    try {
      const j = JSON.parse(fs.readFileSync(path.join(TRACK_DIR, f), 'utf8'));
      for (const r of (j.records || [])) {
        if (r.strategy !== 'xiaobing') continue;
        out.push({ date: r.date || f.slice(0, 8), code: r.code, name: r.name, buyPrice: r.buyPrice });
      }
    } catch (e) { /* ignore */ }
  }
  return out;
}

async function exitPrices(code) {
  const j = await getJSON('/api/kline?code=' + code + '&n=120');
  const rows = (j && j.data) || [];
  const map = {};
  rows.forEach((r, i) => { map[String(r.date).replace(/-/g, '')] = { close: r.close, i }; });
  return { rows, map };
}

function nextTradingDates(rows, date, n) {
  const out = [];
  const clean = rows.map(r => String(r.date).replace(/-/g, ''));
  const idx = clean.indexOf(date);
  for (let k = 1; k <= n && idx >= 0 && idx + k < clean.length; k++) out.push(clean[idx + k]);
  return out;
}

(async function main() {
  const force = process.argv.includes('--force');
  const recs = xiaobingRecs();
  const days = fs.existsSync(MIN_DIR) ? fs.readdirSync(MIN_DIR).filter(d => /^\d{8}$/.test(d)) : [];
  const stats = {};
  MODES.forEach(m => { stats[m.key] = { mode: m.key, label: m.label, trades: 0, wins: 0, rets: [] }; });
  const missing = [];

  for (const r of recs) {
    const bars = loadMinute(r.date, r.code);
    if (!bars) { missing.push(r.date + ' ' + r.code); continue; }
    const k = await exitPrices(r.code);
    const d2 = nextTradingDates(k.rows, r.date, 2)[1];
    if (!d2) { missing.push(r.date + ' ' + r.code + ' 无D2'); continue; }
    const exitPx = k.map[d2].close;
    let volumeAcc = 0, amountAcc = 0;
    for (const b of bars) {
      volumeAcc += b.v || 0; amountAcc += b.a || 0;
      b.a = b.a || (b.v ? b.v * 100 * b.c : 0);   // 东财无成交额时用近似
    }
    for (const m of MODES) {
      const px = m.pick(bars, { open: bars[0].o });
      if (px == null) continue;
      const ret = (exitPx / px - 1) * 100;
      const s = stats[m.key];
      s.trades++; s.rets.push(ret);
      if (ret > 0) s.wins++;
    }
  }

  for (const key of Object.keys(stats)) {
    const s = stats[key];
    s.avg = s.trades ? round2(mean(s.rets)) : null;
    s.winRate = s.trades ? round2(s.wins / s.trades * 100) : null;
    delete s.rets;
  }
  const report = {
    generatedAt: new Date().toISOString(),
    sampleDays: days.length,
    records: recs.length,
    evaluated: MODES[0] ? stats.open.trades : 0,
    missing: missing.slice(0, 30),
    modes: stats,
  };
  fs.writeFileSync(REP_FILE, JSON.stringify(report, null, 2));

  const ranked = Object.values(stats).filter(s => s.trades >= 3 && s.avg != null)
    .sort((a, b) => b.avg - a.avg);
  console.log('分时样本天数：' + days.length + '，可评估笔数：' + report.evaluated);
  ranked.forEach(s => console.log('  ' + s.label + '  笔数 ' + s.trades + '  胜率 ' + s.winRate + '%  平均 ' + s.avg + '%'));

  const base = stats.open;
  let chosen = null;
  if (days.length >= MIN_DAYS && report.evaluated >= MIN_TRADES) {
    const best = ranked[0];
    if (best && base.avg != null && best.mode !== 'open' && best.avg >= base.avg + EDGE && best.winRate >= base.winRate) chosen = best;
  }
  if (chosen || force) {
    const pick = chosen || (ranked[0] || base);
    const cfg = {
      mode: pick.mode,
      delayMin: 0,
      note: '按已积累 ' + days.length + ' 天分时样本自动重估：' + pick.label +
            '，样本 ' + pick.trades + ' 笔，胜率 ' + pick.winRate + '%，平均 ' + pick.avg + '%',
      updatedAt: new Date().toISOString(),
      sampleDays: days.length,
    };
    fs.writeFileSync(CFG_FILE, JSON.stringify(cfg, null, 2));
    console.log('已写回买点配置：' + pick.label);
  } else {
    console.log('样本不足或优势不明显，继续沿用当前买点配置。');
  }
})().catch(e => { console.error(e); process.exit(1); });
