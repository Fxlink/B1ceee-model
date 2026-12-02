// 三套单战法回测（庄主 / 周期女王 / 龙行刺）—— 只读数据，不改引擎
// 口径：D=涨停日（信号日）→ D1 开盘买 → D2 开盘卖，ret 已含成本（与基线 -0.686% 同源）
// 用法：node 研究\kb_validate_strategies.js
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const S = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'kb-samples.json'), 'utf8'));
const rows = S.rows || [];
const base = rows.filter(r => r.main && !r.st && r.buyable);

const stat = (arr) => {
  const n = arr.length;
  if (!n) return { n: 0, mean: null, win: null, t: null };
  const m = arr.reduce((a, b) => a + b.ret, 0) / n;
  const sd = Math.sqrt(arr.reduce((a, b) => a + (b.ret - m) ** 2, 0) / Math.max(1, n - 1));
  const win = arr.filter(r => r.ret > 0).length / n * 100;
  return { n, mean: +m.toFixed(3), win: +win.toFixed(1), t: +((m / (sd / Math.sqrt(n))) || 0).toFixed(2) };
};
const show = (label, arr) => {
  const s = stat(arr);
  console.log(String(label).padEnd(34, ' '), `n=${String(s.n).padStart(4)} 均值=${s.mean == null ? '—' : s.mean + '%'} 胜率=${s.win == null ? '—' : s.win + '%'} t=${s.t == null ? '—' : s.t}`);
  return s;
};

// ---------- 每日环境（信号日 D 收盘后可见） ----------
const env = {};
for (const r of rows) {
  const e = env[r.D] || (env[r.D] = { limitUp: r.limitUpCount, maxBoards: r.maxBoards, multiBoards: 0, dist: {} });
  e.limitUp = Math.max(e.limitUp || 0, r.limitUpCount || 0);
  e.maxBoards = Math.max(e.maxBoards || 0, r.maxBoards || 0);
  if (r.lbcDist) for (const [k, v] of Object.entries(r.lbcDist)) e.dist[k] = Math.max(e.dist[k] || 0, v);
  if (r.lbc >= 2) e.multiBoards = Math.max(e.multiBoards, (r.lbcDist && r.lbcDist['2']) ? 0 : 0);
}
// 连板家数用 lbcDist 的 2 板及以上累加
for (const d of Object.keys(env)) {
  const e = env[d];
  e.multiBoards = Object.entries(e.dist).reduce((a, [k, v]) => a + (Number(k) >= 2 ? v : 0), 0);
  let teamGap = 0;
  for (let b = 2; b <= (e.maxBoards || 0); b++) if (!e.dist[b]) teamGap++;
  e.teamGap = teamGap;
}
const dates = Object.keys(env).sort();
const prevOf = (d) => { const i = dates.indexOf(d); return i > 0 ? env[dates[i - 1]] : null; };

// 周期阶段代理（炸板率为盲区，按家数/最高板/梯队判）
const phaseOf = (d) => {
  const e = env[d] || {};
  const p = prevOf(d);
  if (!p) return 'unknown';
  const up = e.limitUp || 0;
  if (up < 50) return 'ice';
  const shrinking = up < (p.limitUp || 0) * 0.8 || (e.maxBoards || 0) < (p.maxBoards || 0);
  if (up >= 80 && (e.maxBoards || 0) >= 4 && (e.teamGap || 0) <= 1 && (e.multiBoards || 0) >= (p.multiBoards || 0)) return 'confirm';
  if (shrinking) return 'retreat';
  if (up >= 50 && up < 80) return 'yunhua';
  return 'yunhua';
};

const withEnv = base.map(r => ({ ...r, e: env[r.D], phase: phaseOf(r.D) }));

const out = { generatedAt: new Date().toISOString(), baseline: stat(base), universe: base.length, sections: {} };

console.log('=== 基线 ===');
show('全池 main&&!st&&buyable', base);
console.log('\n=== 环境（按信号日） ===');
show('环境 家数>=70', withEnv.filter(r => r.e.limitUp >= 70));
show('环境 家数>=80', withEnv.filter(r => r.e.limitUp >= 80));
show('环境 家数<50', withEnv.filter(r => r.e.limitUp < 50));
show('环境 梯队空0档', withEnv.filter(r => r.e.teamGap === 0));
show('环境 梯队空>=2档', withEnv.filter(r => r.e.teamGap >= 2));
console.log('\n--- 周期阶段代理 ---');
for (const ph of ['ice', 'retreat', 'yunhua', 'confirm', 'unknown']) show('阶段 ' + ph, withEnv.filter(r => r.phase === ph));

console.log('\n=== 庄主：竞价高开分档 ===');
const gapBands = [[-99, -2], [-2, 0], [0, 1], [1, 3], [3, 4], [4, 5], [5, 7], [7, 99]];
for (const [a, b] of gapBands) show(`gap ${a}~${b}%`, withEnv.filter(r => r.gap != null && r.gap >= a && r.gap < b));
show('gap 3~5%（庄主甜点）', withEnv.filter(r => r.gap >= 3 && r.gap < 5));
show('gap 3~5% + lbc<=3', withEnv.filter(r => r.gap >= 3 && r.gap < 5 && r.lbc <= 3));
show('gap 3~5% + lbc==1', withEnv.filter(r => r.gap >= 3 && r.gap < 5 && r.lbc === 1));
show('gap 3~5% + lbc>=4', withEnv.filter(r => r.gap >= 3 && r.gap < 5 && r.lbc >= 4));
show('gap 3~5% + grade A/S', withEnv.filter(r => r.gap >= 3 && r.gap < 5 && ['A', 'S'].includes(r.grade)));
show('gap 3~5% + 家数>=70', withEnv.filter(r => r.gap >= 3 && r.gap < 5 && r.e.limitUp >= 70));
show('gap 3~5% + 开板>=2', withEnv.filter(r => r.gap >= 3 && r.gap < 5 && r.breakCount >= 2));

console.log('\n=== 龙行刺：板阶 / 成交额 / 市值 ===');
for (const [a, b] of [[1, 1], [2, 2], [3, 3], [4, 5], [6, 99]]) {
  const t = `lbc ${a}~${b}`;
  show(t, withEnv.filter(r => r.lbc >= a && r.lbc <= b));
}
show('成交额 <5亿', withEnv.filter(r => r.amountYi < 5));
show('成交额 5~20亿', withEnv.filter(r => r.amountYi >= 5 && r.amountYi <= 20));
show('成交额 >20亿', withEnv.filter(r => r.amountYi > 20));
show('流通市值 <=35亿', withEnv.filter(r => r.floatMvYi <= 35));
show('流通市值 >35亿', withEnv.filter(r => r.floatMvYi > 35));
show('lbc==1 + 成交额5~20', withEnv.filter(r => r.lbc === 1 && r.amountYi >= 5 && r.amountYi <= 20));
show('lbc==1 + 5~20 + 市值>35', withEnv.filter(r => r.lbc === 1 && r.amountYi >= 5 && r.amountYi <= 20 && r.floatMvYi > 35));
show('lbc>=4 + 5~20 + 市值>35', withEnv.filter(r => r.lbc >= 4 && r.amountYi >= 5 && r.amountYi <= 20 && r.floatMvYi > 35));
show('换手>=30%', withEnv.filter(r => r.turnover >= 30));
show('换手<30%', withEnv.filter(r => r.turnover < 30));

console.log('\n=== 周期女王：领涨（信号日身位最高） ===');
const maxB = (d) => (env[d] || {}).maxBoards || 0;
show('领涨 lbc==当日最高板', withEnv.filter(r => r.lbc === maxB(r.D)));
show('领涨 + 阶段confirm', withEnv.filter(r => r.lbc === maxB(r.D) && r.phase === 'confirm'));
show('领涨 + 阶段yunhua', withEnv.filter(r => r.lbc === maxB(r.D) && r.phase === 'yunhua'));
show('阶段confirm + lbc>=2', withEnv.filter(r => r.phase === 'confirm' && r.lbc >= 2));

// ---------- 组合候选（各模块主口径） ----------
const cand = {
  zhuangzhu: {
    '庄主·竞价甜点': r => r.gap >= 3 && r.gap < 5 && r.lbc <= 3,
    '庄主·竞价甜点+家数70': r => r.gap >= 3 && r.gap < 5 && r.lbc <= 3 && r.e.limitUp >= 70
  },
  zqnvwang: {
    '女王·确认攻击打领涨': r => r.phase === 'confirm' && r.lbc === maxB(r.D),
    '女王·运化打领涨': r => r.phase === 'yunhua' && r.lbc === maxB(r.D)
  },
  lxs: {
    '龙行刺·首板+成交额带': r => r.lbc === 1 && r.amountYi >= 5 && r.amountYi <= 20,
    '龙行刺·首板+带+市值': r => r.lbc === 1 && r.amountYi >= 5 && r.amountYi <= 20 && r.floatMvYi > 35,
    '龙行刺·强中强>=4板': r => r.lbc >= 4 && r.amountYi >= 5 && r.amountYi <= 20
  }
};
console.log('\n=== 组合候选 ===');
for (const [mod, list] of Object.entries(cand)) {
  out.sections[mod] = {};
  for (const [name, fn] of Object.entries(list)) {
    const arr = withEnv.filter(fn);
    out.sections[mod][name] = { ...stat(arr), perDay: +(arr.length / Math.max(1, new Set(arr.map(r => r.D1)).size)).toFixed(2) };
    show(`${mod} | ${name}`, arr);
    console.log('    日均笔数=' + out.sections[mod][name].perDay);
  }
}

out.baseline = stat(base);
out.env = { '>=70': stat(withEnv.filter(r => r.e.limitUp >= 70)), '>=80': stat(withEnv.filter(r => r.e.limitUp >= 80)), '<50': stat(withEnv.filter(r => r.e.limitUp < 50)) };
fs.writeFileSync(path.join(ROOT, 'data', 'kb-strategies-validation.json'), JSON.stringify(out, null, 1));
console.log('\nwritten data/kb-strategies-validation.json');
