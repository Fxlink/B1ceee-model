/* ============================================================================
 * 单批规则验证：市场宽度类 3 条（都用 kb-samples.json 现成字段，零新数据）
 * ----------------------------------------------------------------------------
 * 教材主张：
 *   A. 涨停家数 50–100 为活跃区（清北 第01讲/第03讲）
 *   B. 梯队出现空档（单断/双断）＝高危（清北 第03讲/0209/1215）
 *   C. 二放三缩＝极品接力结构（清北 特训营·指令）
 *
 * 口径同 kb_validate_rules.js：main && !st && buyable（1239 笔基线），
 * T+1、扣 0.15%；门槛 n≥100 且 |t|≥1.6 才允许下结论。
 *
 * 用法：node 研究/kb_validate_breadth.js
 * 输出：data/kb-breadth-validation.json
 * ========================================================================== */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const rows = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'kb-samples.json'), 'utf8')).rows;
const bars = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'dragon-backtest-input.json'), 'utf8')).klines;

const K = Object.create(null);
for (const code of Object.keys(bars)) {
  const b = bars[code];
  const pos = Object.create(null);
  for (let i = 0; i < b.length; i++) pos[b[i][0]] = i;
  K[code] = { pos, b };
}

function stat(list) {
  const vals = list.map(r => r.ret).filter(v => v != null && isFinite(v));
  if (!vals.length) return { n: 0, mean: null, winRate: null, t: null };
  const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
  const win = vals.filter(v => v > 0).length / vals.length * 100;
  const sd = Math.sqrt(vals.reduce((s, v) => s + (v - mean) ** 2, 0) / vals.length);
  const t = sd > 0 ? mean / (sd / Math.sqrt(vals.length)) : null;
  return { n: vals.length, mean: +mean.toFixed(3), winRate: +win.toFixed(1), t: t == null ? null : +t.toFixed(2) };
}
const verdict = s => {
  if (!s.n || s.mean == null) return 'noData';
  if (s.n >= 100 && s.mean > 0 && s.t >= 1.6) return 'verified';
  if (s.n >= 100 && s.mean < 0 && s.t <= -1.6) return 'refuted';
  return 'partial';
};

const BASE = rows.filter(r => r.main && !r.st && r.buyable);

/* ---------- A. 涨停家数分档 ---------- */
const bands = [[0, 30, '<30'], [30, 50, '30–50'], [50, 100, '50–100'], [100, 1e9, '≥100']];
const A = bands.map(([lo, hi, label]) => {
  const sub = BASE.filter(r => r.limitUpCount >= lo && r.limitUpCount < hi);
  return Object.assign({ band: label }, stat(sub));
});

/* ---------- B. 梯队是否空档 ---------- */
function gapInfo(r) {
  const d = r.lbcDist || {};
  const max = r.maxBoards || 0;
  const missing = [];
  for (let k = 2; k <= max; k++) if (!d[k]) missing.push(k);
  return { max, missingN: missing.length, missing: missing.join('/') };
}
const withGap = BASE.filter(r => gapInfo(r).missingN === 0);
const withGap1 = BASE.filter(r => gapInfo(r).missingN === 1);
const withGap2 = BASE.filter(r => gapInfo(r).missingN >= 2);

/* ---------- C. 二放三缩（lbc=3 自身量能结构） ---------- */
const third = BASE.filter(r => r.lbc === 3);
(function () {
  third.forEach(r => {
    const kd = K[r.code]; if (!kd) return;
    const i0 = kd.pos[r.D]; if (i0 == null || i0 - 2 < 0) return;
    const v3 = kd.b[i0][5];      // 三板日量
    const v2 = kd.b[i0 - 1][5];  // 二板日量
    const v1 = kd.b[i0 - 2][5];  // 首板日量
    if (!(v1 > 0 && v2 > 0 && v3 > 0)) return;
    r._vol = { v1, v2, v3, twoUp: v2 > v1, threeDown: v3 < v2 };
  });
})();
const t3 = third.filter(r => r._vol);
const t3ok = t3.filter(r => r._vol.twoUp && r._vol.threeDown);
const t3no = t3.filter(r => !(r._vol.twoUp && r._vol.threeDown));

const out = {
  generatedAt: new Date().toISOString().slice(0, 19).replace('T', ' '),
  baseline: BASE.length,
  A_limitUpBands: A.map(x => Object.assign(x, { verdict: verdict(x) })),
  B_gapLadder: [
    Object.assign({ band: '无空档' }, stat(withGap), { verdict: verdict(stat(withGap)) }),
    Object.assign({ band: '空 1 档' }, stat(withGap1), { verdict: verdict(stat(withGap1)) }),
    Object.assign({ band: '空 ≥2 档' }, stat(withGap2), { verdict: verdict(stat(withGap2)) }),
  ],
  C_twoUpThreeDown: {
    sample: t3.length,
    ok: Object.assign({ share: t3.length ? +(t3ok.length / t3.length * 100).toFixed(1) : null }, stat(t3ok), { verdict: verdict(stat(t3ok)) }),
    no: Object.assign({}, stat(t3no), { verdict: verdict(stat(t3no)) }),
  },
};
fs.writeFileSync(path.join(ROOT, 'data', 'kb-breadth-validation.json'), JSON.stringify(out, null, 2), 'utf8');

const f = n => (n == null ? '—' : n);
console.log('基线', BASE.length, '笔\n');
console.log('A 涨停家数分档');
A.forEach(x => console.log(`  ${x.band.padEnd(7)} n=${String(f(x.n)).padEnd(5)} 均值${f(x.mean)}% 胜率${f(x.winRate)}% t=${f(x.t)} → ${verdict(x)}`));
console.log('\nB 梯队空档');
[['无空档', withGap], ['空1档', withGap1], ['空≥2档', withGap2]].forEach(([l, s]) => {
  const z = stat(s);
  console.log(`  ${l.padEnd(7)} n=${String(f(z.n)).padEnd(5)} 均值${f(z.mean)}% 胜率${f(z.winRate)}% t=${f(z.t)} → ${verdict(z)}`);
});
console.log('\nC 二放三缩（三板样本 n=' + t3.length + '，可算量能 ' + t3ok.length + '+' + t3no.length + '）');
[t3ok, t3no].forEach((s, i) => {
  const z = stat(s);
  console.log(`  ${i === 0 ? '满足' : '不满足'} n=${String(f(z.n)).padEnd(4)} 均值${f(z.mean)}% 胜率${f(z.winRate)}% t=${f(z.t)}`);
});
