// 闸门验证：按「每日执行卡」的六项环境检查，把 1239 笔基线按买入日环境分组
// 口径：D=涨停日，D1=买入日（开盘价买），D2 开盘卖（与 kb-samples 一致）
const fs = require('fs');
const path = require('path');
const S = require(path.join(__dirname, '..', 'data', 'kb-samples.json'));
const rows = S.rows || S.samples || [];
const BT = require(path.join(__dirname, '..', 'data', 'dragon-backtest-input.json'));
const base = rows.filter(r => r.main && !r.st && r.buyable);

const stat = (arr) => {
  const n = arr.length;
  if (!n) return { n: 0, mean: null, win: null, t: null };
  const m = arr.reduce((a, b) => a + b.ret, 0) / n;
  const sd = Math.sqrt(arr.reduce((a, b) => a + (b.ret - m) ** 2, 0) / Math.max(1, n - 1));
  const win = arr.filter(r => r.ret > 0).length / n * 100;
  return { n, mean: +m.toFixed(3), win: +win.toFixed(1), t: +((m / (sd / Math.sqrt(n))) || 0).toFixed(2) };
};

// ---- 从 K 线重建每日全市场涨停结构（bar = [date, open, close, high, low, vol, amt]）
const cal = BT.calendar || [];
const K = {};
for (const [code, bars] of Object.entries(BT.klines)) {
  const p = code.slice(0, 2);
  const lp = (p === '30' || p === '68') ? 0.20 : 0.10;
  const m = {};
  bars.forEach((b, i) => {
    const d = b[0];
    const prevC = i > 0 ? bars[i - 1][2] : null;
    const isLU = prevC ? (b[2] / prevC - 1) >= lp * 0.985 : false;
    m[d] = { i, isLU, open: b[1], close: b[2] };
  });
  K[code] = { bars, m };
}

// 逐日市场结构：优先用 pools 派生的准确口径（limitUpCount / maxBoards / lbcDist），
// K 线重建只用于「核按钮」「反包」这类需要个股开盘价的计算（K 线覆盖约 2509 只，会少算约 10%）
const dayInfo = {};for (const r of rows) {
  const d = r.D;
  if (!dayInfo[d]) dayInfo[d] = { nLimit: 0, maxBoards: 0, dist: {}, lbc: {} };
  const info = dayInfo[d];
  info.nLimit = Math.max(info.nLimit, r.limitUpCount || 0);
  info.maxBoards = Math.max(info.maxBoards, r.maxBoards || 0);
  if (r.lbcDist) for (const [k, v] of Object.entries(r.lbcDist)) info.dist[k] = Math.max(info.dist[k] || 0, v);
  info.lbc[r.code] = r.lbc;
}

const day = {}; // K 线重建的每日涨停集合（用于核按钮/反包）
for (const d of cal) {
  const codesLU = [];  for (const [code, k] of Object.entries(K)) {
    const e = k.m[d];
    if (e && e.isLU) codesLU.push(code);
  }
  // 连板数：向前数连续涨停天数
  const lbc = {};
  for (const code of codesLU) {
    const k = K[code];
    let n = 0;
    let i = k.m[d].i;
    while (i >= 0 && k.bars[i] && k.m[k.bars[i][0]].isLU) { n++; i--; }
    lbc[code] = n;
  }
  const dist = {};
  let maxB = 0;
  for (const code of codesLU) { dist[lbc[code]] = (dist[lbc[code]] || 0) + 1; maxB = Math.max(maxB, lbc[code]); }
  day[d] = { nLimit: codesLU.length, maxBoards: maxB, dist, codesLU, lbc, i: cal.indexOf(d) };
}

// 逐日计算闸门
const gateOf = (d, prevD) => {
  const cur = dayInfo[d] || day[d];
  const curK = day[d];
  const prev = prevD ? (dayInfo[prevD] || day[prevD]) : null;
  const prevK = prevD ? day[prevD] : null;
  const g = {};
  // 1 最高板 升/降
  g.heightRise = prev ? (cur.maxBoards > prev.maxBoards ? 1 : (cur.maxBoards === prev.maxBoards ? 0 : -1)) : 0;
  // 2 梯队空档：maxBoards 与 2 板之间缺失的档数
  let gapCnt = 0;
  for (let b = 2; b <= cur.maxBoards; b++) if (!cur.dist[b]) gapCnt++;
  g.teamGap = gapCnt;
  // 3 核按钮：昨日涨停、今日未涨停、今日开盘跌 ≤ -5%
  let nuke = 0;
  if (prevK && prevK.codesLU) {
    for (const code of prevK.codesLU) {
      const k = K[code];
      const e = k.m[d];
      if (!e || e.isLU) continue;
      const prevC = k.bars[e.i - 1][2];
      if ((e.open / prevC - 1) * 100 <= -5) nuke++;
    }
  }
  g.nuke = nuke;
  // 4 反包：前日涨停、昨日未涨停、今日涨停
  let fanbao = 0;
  const idx = curK ? curK.i : cal.indexOf(d);
  if (idx >= 2) {
    const d2 = cal[idx - 2], d1 = cal[idx - 1];
    for (const code of (day[d2] ? day[d2].codesLU : [])) {
      if (day[d1] && day[d1].codesLU.includes(code)) continue;
      if (curK && curK.codesLU && curK.codesLU.includes(code)) fanbao++;
    }
  }
  g.fanbao = fanbao;
  // 5 涨停家数
  g.nLimit = cur.nLimit;
  g.crowded = cur.nLimit >= 50 && cur.nLimit < 100;
  return g;
};

// 买入日 D1 的环境
const gateCache = {};
const getGate = (d) => {
  if (gateCache[d]) return gateCache[d];
  const i = cal.indexOf(d);
  return (gateCache[d] = gateOf(d, i > 0 ? cal[i - 1] : null));
};

// 【前视检验版】唯一改动：闸门从「买入日 D1」前移到「信号日 D」（9:25 真实可得）
const enriched = base.map(r => ({ ...r, g: getGate(r.D) })).filter(r => r.g && r.g.nLimit != null);

const bucket = (arr) => {
  const green = [], oneRed = [], twoRed = [];
  for (const r of arr) {
    const g = r.g;
    let red = 0;
    if (g.heightRise < 0) red++;
    if (g.teamGap >= 2) red++;
    if (g.nuke >= 2) red++;
    if (g.crowded) red++;
    if (red === 0) green.push(r); else if (red === 1) oneRed.push(r); else twoRed.push(r);
  }
  return { green, oneRed, twoRed };
};

const b = bucket(enriched);
// 全绿且家数≥100（即今天文档里那个「133 笔 +1.783%」的筛选层）
const gH = b.green.filter(r => r.g.nLimit >= 100);
const out = {
  greenHigh100: stat(gH),
  greenHigh100Days: new Set(gH.map(r => r.D1)).size,
  coverage: { baseN: base.length, withGate: enriched.length },
  baseline: stat(base),
  byRed: { '0红(全绿)': stat(b.green), '1红': stat(b.oneRed), '2红及以上': stat(b.twoRed) },
  single: {
    heightRise: { 升: stat(enriched.filter(r => r.g.heightRise > 0)), 平: stat(enriched.filter(r => r.g.heightRise === 0)), 降: stat(enriched.filter(r => r.g.heightRise < 0)) },
    teamGap: { 无空档: stat(enriched.filter(r => r.g.teamGap === 0)), 空1档: stat(enriched.filter(r => r.g.teamGap === 1)), 空2档以上: stat(enriched.filter(r => r.g.teamGap >= 2)) },
    nuke: { '0-1只': stat(enriched.filter(r => r.g.nuke <= 1)), '2只以上': stat(enriched.filter(r => r.g.nuke >= 2)) },
    fanbao: { 有反包: stat(enriched.filter(r => r.g.fanbao >= 1)), 无反包: stat(enriched.filter(r => r.g.fanbao === 0)) },
    nLimit: { '<30': stat(enriched.filter(r => r.g.nLimit < 30)), '30-50': stat(enriched.filter(r => r.g.nLimit >= 30 && r.g.nLimit < 50)), '50-100': stat(enriched.filter(r => r.g.nLimit >= 50 && r.g.nLimit < 100)), '>=100': stat(enriched.filter(r => r.g.nLimit >= 100)) }
  }
};

const p = path.join(__dirname, '..', 'data', 'kb-gate-lag.json');
fs.writeFileSync(p, JSON.stringify(out, null, 1));
console.log('written', p, JSON.stringify(out.coverage));
console.log('baseline', JSON.stringify(out.baseline));
for (const [k, v] of Object.entries(out.byRed)) console.log('red分档', k, JSON.stringify(v));
for (const [k, v] of Object.entries(out.single)) { console.log('--' + k); for (const [kk, vv] of Object.entries(v)) console.log('  ', kk, JSON.stringify(vv)); }
