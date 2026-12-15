/**
 * eval_gap_lbc1.js —— 庄主两个买点的高开区间复核：首板 1进2（3–7%）vs 连板弱转强（3–5%）
 *
 * 背景：庄主教材里是两个买点——
 *   · 《1 进 2》：昨日首板 → 今日高开 3–7% 接（lbc=1）
 *   · 《集合竞价》弱转强：昨日连板/炸板 → 今日高开 3–5%，超 5% 空间不够（lbc>=2）
 * 线上模块目前统一按 3–5% 卡，等于把 1进2 的 5–7% 这一段丢掉了。
 *
 * 方法：与 eval_gap_raw.js 同源同口径（池内原始样本、D1 开盘买、D2 收盘卖、扣 0.15% 成本），
 *       但把 lbc=1 首板纳入，并按连板身位分组，专门看 5–7% 这一段到底行不行。
 *
 * 输出：data/xiaobing-gap-lbc1.json + 文档/小冰战法学习_1进2高开区间复核.md
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const COST = 0.15;

function isMain(code) { return /^(000|001|002|003|600|601|603|605)/.test(String(code)); }
function isSt(name) { return /ST/i.test(String(name || '')); }
function mean(a) { return a.reduce((s, v) => s + v, 0) / a.length; }
function stat(list) {
  const v = list.map(x => x.ret).filter(x => isFinite(x));
  if (!v.length) return { n: 0, win: null, avg: null, t: null };
  const m = mean(v);
  const sd = Math.sqrt(v.reduce((s, x) => s + (x - m) * (x - m), 0) / Math.max(1, v.length - 1));
  return { n: v.length, win: +(v.filter(x => x > 0).length / v.length * 100).toFixed(1), avg: +m.toFixed(2), t: +(sd ? m / (sd / Math.sqrt(v.length)) : 0).toFixed(2) };
}

function collect(j) {
  const maps = {};
  for (const [code, bars] of Object.entries(j.klines || {})) {
    const m = {};
    for (const b of bars) m[b[0]] = b;
    maps[code] = m;
  }
  const out = [];
  for (const d of Object.keys(j.pools || {})) {
    const d1 = (j.nextDate || {})[d];
    if (!d1) continue;
    const d2 = (j.nextDate || {})[d1];
    if (!d2) continue;
    for (const it of j.pools[d]) {
      if (!isMain(it.code) || isSt(it.name)) continue;
      const lbc = Number(it.lbc) || 0;
      if (lbc < 1 || lbc > 3) continue;                 // 庄主不做 ≥4 板
      if (!(Number(it.floatMv) / 1e8 >= 50)) continue;  // 与 v2.3.39 底座市值线对齐
      const k = maps[it.code];
      if (!k) continue;
      const b1 = k[d1], b2 = k[d2];
      if (!b1 || !b2 || !(b1[1] > 0) || !(b2[2] > 0) || !(it.price > 0)) continue;
      out.push({
        D: d, code: String(it.code), name: it.name, lbc: lbc,
        gap: +((b1[1] / it.price - 1) * 100).toFixed(2),
        ret: +((b2[2] / b1[1] - 1) * 100 - COST).toFixed(2)
      });
    }
  }
  return out;
}

function table(list) {
  const bins = [
    ['<0', x => x.gap < 0],
    ['0-2', x => x.gap >= 0 && x.gap < 2],
    ['2-3', x => x.gap >= 2 && x.gap < 3],
    ['3-4', x => x.gap >= 3 && x.gap < 4],
    ['4-5', x => x.gap >= 4 && x.gap < 5],
    ['5-6', x => x.gap >= 5 && x.gap < 6],
    ['6-7', x => x.gap >= 6 && x.gap < 7],
    ['7-8', x => x.gap >= 7 && x.gap < 8],
    ['8+', x => x.gap >= 8],
    ['3-5', x => x.gap >= 3 && x.gap < 5],
    ['5-7', x => x.gap >= 5 && x.gap < 7],
    ['3-7', x => x.gap >= 3 && x.gap < 7]
  ];
  const o = {};
  for (const [k, f] of bins) o[k] = stat(list.filter(f));
  o.all = stat(list);
  return o;
}

const j480 = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'xiaobing-learning-input-480.json'), 'utf8'));
const jOOS = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'xiaobing-learning-input-oos.json'), 'utf8'));
const r480 = collect(j480);
const rOOS = collect(jOOS);
const all = [...r480, ...rOOS];

const out = {
  generatedAt: new Date().toISOString().slice(0, 19).replace('T', ' '),
  costPct: COST,
  filter: '主板、非 ST、lbc 1–3、流通市值≥50 亿；不经过评分与可买过滤；D1 开盘买、D2 收盘卖',
  n: { in480: r480.length, oos: rOOS.length, all: all.length },
  byLbc: {
    first: { desc: '首板 1进2', table: table(all.filter(x => x.lbc === 1)) },
    lianban2: { desc: '2 板连板', table: table(all.filter(x => x.lbc === 2)) },
    lianban3: { desc: '3 板', table: table(all.filter(x => x.lbc === 3)) }
  },
  combined: table(all)
};

fs.writeFileSync(path.join(ROOT, 'data', 'xiaobing-gap-lbc1.json'), JSON.stringify(out, null, 2));

const md = [];
md.push('# 小冰战法学习 · 庄主两个买点的高开区间复核（1进2 3–7% vs 弱转强 3–5%）');
md.push('');
md.push('> 口径：主板、非 ST、连板 1–3（庄主不做 ≥4 板）、流通市值 ≥50 亿的涨停池原始样本；');
md.push('> 不经过评分/可买过滤，D1 开盘买入、D2 收盘卖出、扣 0.15% 成本。是「区间方向」证据，不等于线上 S 级胜率。');
md.push('> 输入：`xiaobing-learning-input-480.json`（2024-11-25~2026-11-20）+' + '`-oos.json`（2023-02-01~2024-11-22），合计 ' + all.length + ' 笔。');
md.push('');
for (const key of ['first', 'lianban2', 'lianban3']) {
  const g = out.byLbc[key];
  md.push('## ' + g.desc + '（' + g.table.all.n + ' 笔）');
  md.push('');
  md.push('| 高开区间 | 笔数 | 胜率 | 均值 | t |');
  md.push('|---|---:|---:|---:|---:|');
  for (const k of ['<0', '0-2', '2-3', '3-4', '4-5', '5-6', '6-7', '7-8', '8+', '3-5', '5-7', '3-7', 'all']) {
    const v = g.table[k];
    if (!v || !v.n) continue;
    md.push(`| ${k} | ${v.n} | ${v.win}% | ${v.avg}% | ${v.t} |`);
  }
  md.push('');
}
fs.writeFileSync(path.join(ROOT, '文档', '小冰战法学习_1进2高开区间复核.md'), md.join('\n'), 'utf8');

console.log('n =', out.n);
for (const key of ['first', 'lianban2', 'lianban3']) {
  const g = out.byLbc[key];
  console.log('\n[' + g.desc + '] n=' + g.table.all.n + ' 全区间 ' + g.table.all.win + '%/' + g.table.all.avg + '%');
  ['3-5', '5-7', '3-7', '7-8', '8+'].forEach(k => {
    const v = g.table[k];
    if (v && v.n) console.log('  ' + k.padEnd(4) + ' n=' + String(v.n).padStart(4) + ' 胜率=' + String(v.win).padStart(5) + '% 均值=' + String(v.avg).padStart(6) + '% t=' + v.t);
  });
}