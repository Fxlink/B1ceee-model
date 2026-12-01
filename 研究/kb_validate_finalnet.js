// 最后一层闭环：环境闸门全绿 + 个股硬门槛 叠加后，还剩多少笔、期望多少
const fs = require('fs');
const path = require('path');
const S = require(path.join(__dirname, '..', 'data', 'kb-samples.json'));
const rows = S.rows || [];
const BT = require(path.join(__dirname, '..', 'data', 'dragon-backtest-input.json'));
const base = rows.filter(r => r.main && !r.st && r.buyable);

const stat = (arr) => {
  const n = arr.length;
  if (!n) return { n: 0, mean: null, win: null, t: null };
  const m = arr.reduce((a, b) => a + b.ret, 0) / n;
  const sd = Math.sqrt(arr.reduce((a, b) => a + (b.ret - m) ** 2, 0) / Math.max(1, n - 1));
  const win = arr.filter(r => r.ret > 0).length / n * 100;
  return { n, mean: +m.toFixed(3), win: +win.toFixed(1), t: sd > 0 ? +((m / (sd / Math.sqrt(n)))).toFixed(2) : null };
};
const boot = (arr, iters = 3000) => {
  if (arr.length < 2) return null;
  const means = [];
  for (let i = 0; i < iters; i++) {
    let s = 0;
    for (let j = 0; j < arr.length; j++) s += arr[Math.floor(Math.random() * arr.length)].ret;
    means.push(s / arr.length);
  }
  means.sort((a, b) => a - b);
  return { lo: +means[Math.floor(iters * 0.025)].toFixed(3), hi: +means[Math.floor(iters * 0.975)].toFixed(3) };
};

// 逐日市场结构（pools 口径）
const info = {};
for (const r of rows) {
  const d = r.D;
  if (!info[d]) info[d] = { nLimit: 0, maxBoards: 0, dist: {} };
  info[d].nLimit = Math.max(info[d].nLimit, r.limitUpCount || 0);
  info[d].maxBoards = Math.max(info[d].maxBoards, r.maxBoards || 0);
  if (r.lbcDist) for (const [k, v] of Object.entries(r.lbcDist)) info[d].dist[k] = Math.max(info[d].dist[k] || 0, v);
}

// K 线（核按钮/反包）
const cal = BT.calendar || [];
const K = {}, LU = {};
for (const [code, bars] of Object.entries(BT.klines)) {
  const p = code.slice(0, 2);
  const lp = (p === '30' || p === '68') ? 0.20 : 0.10;
  const m = {}, lu = [];
  bars.forEach((b, i) => {
    const prevC = i > 0 ? bars[i - 1][2] : null;
    const isLU = prevC ? (b[2] / prevC - 1) >= lp * 0.985 : false;
    m[b[0]] = { i, isLU, open: b[1] };
    if (isLU) lu.push(b[0]);
  });
  K[code] = { bars, m };
  LU[code] = lu;
}
const luSet = {};
for (const d of cal) {
  const s = new Set();
  for (const [code, k] of Object.entries(K)) if (k.m[d] && k.m[d].isLU) s.add(code);
  luSet[d] = s;
}

const gate = (d) => {
  const i = cal.indexOf(d);
  if (i < 1) return null;
  const cur = info[d], prev = info[cal[i - 1]];
  if (!cur || !prev) return null;
  let red = 0;
  // 1 最高板降
  const rise = cur.maxBoards > prev.maxBoards ? 1 : (cur.maxBoards === prev.maxBoards ? 0 : -1);
  if (rise < 0) red++;
  // 2 空档（空 1 档 = 红；口径敏感，仅参考）
  let gaps = 0;
  for (let b = 2; b <= cur.maxBoards; b++) if (!cur.dist[b]) gaps++;
  if (gaps === 1) red++;
  // 3 核按钮
  const prevD = cal[i - 1];
  let nuke = 0;
  for (const code of luSet[prevD]) {
    const k = K[code], e = k.m[d];
    if (!e || e.isLU) continue;
    const pc = k.bars[e.i - 1][2];
    if ((e.open / pc - 1) * 100 <= -5) nuke++;
  }
  if (nuke >= 2) red++;
  // 4 反包
  let fanbao = 0;
  if (i >= 2) {
    const d2 = cal[i - 2], d1 = cal[i - 1];
    for (const code of luSet[d2]) {
      if (luSet[d1].has(code)) continue;
      if (luSet[d].has(code)) fanbao++;
    }
  }
  if (fanbao === 0) red++;
  // 5 家数
  if (!(cur.nLimit >= 100)) red++;
  return { red, rise, gaps, nuke, fanbao, nLimit: cur.nLimit };
};

const cache = {};
const gOf = (d) => (cache[d] !== undefined ? cache[d] : (cache[d] = gate(d)));

const withGate = base.map(r => ({ ...r, g: gOf(r.D1), gD: gOf(r.D) })).filter(r => r.g);

// 个股硬门槛
const stockOk = (r) => r.lbc === 1
  && r.floatMvYi >= 50 && r.floatMvYi < 100
  && r.amountYi >= 5 && r.amountYi < 10
  && r.turnover < 30
  && r.firstTime > 570;

const layers = {
  'A 仅基线': withGate,
  'B 闸门全绿': withGate.filter(r => r.g.red === 0),
  'C 仅个股硬门槛': withGate.filter(stockOk),
  'D 闸门全绿 + 个股硬门槛': withGate.filter(r => r.g.red === 0 && stockOk(r)),
  'E 闸门全绿(含5红制) + 1进2': withGate.filter(r => r.g.red === 0 && r.lbc === 1)
};

const out = { coverage: { baseN: base.length, withGate: withGate.length }, layers: {}, detail: {} };
for (const [k, v] of Object.entries(layers)) {
  out.layers[k] = { ...stat(v), bootCI: boot(v) };
}
// 分年（2025/2026）看 D 层稳定性
for (const y of ['2025', '2026']) {
  const a = layers['D 闸门全绿 + 个股硬门槛'].filter(r => String(r.D1).startsWith(y));
  out.detail['D_' + y] = stat(a);
}
out.detail.D_list = layers['D 闸门全绿 + 个股硬门槛'].map(r => ({ D1: r.D1, code: r.code, name: r.name, gap: r.gap, mv: r.floatMvYi, amt: r.amountYi, ret: r.ret }));

// 稳定性：按时间对半切（前 120 天 / 后 120 天）
const dates = [...new Set(withGate.map(r => r.D1))].sort();
const midDate = dates[Math.floor(dates.length / 2)];
const B = layers['B 闸门全绿'];
out.splitHalf = {
  midDate,
  B_first: stat(B.filter(r => r.D1 < midDate)),
  B_second: stat(B.filter(r => r.D1 >= midDate)),
  E_first: stat(layers['E 闸门全绿(含5红制) + 1进2'].filter(r => r.D1 < midDate)),
  E_second: stat(layers['E 闸门全绿(含5红制) + 1进2'].filter(r => r.D1 >= midDate))
};

const p = path.join(__dirname, '..', 'data', 'kb-final-net.json');
fs.writeFileSync(p, JSON.stringify(out, null, 1));
console.log('written', p);
for (const [k, v] of Object.entries(out.layers)) console.log(k, JSON.stringify(v));
console.log('D by year', JSON.stringify(out.detail.D_2025), JSON.stringify(out.detail.D_2026));
