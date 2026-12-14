/**
 * eval_gap_raw.js —— 竞价高开区间 3–5% vs 4–7% 的原始收益复核
 *
 * 目的：解决旧报告文字「4–7%」与线上代码「3–5%」的口径冲突。
 * 方法：直接遍历学习输入里的涨停池 + K 线，不经过评分/可买过滤，按 D1 开盘 gap 分箱，
 *       算 D1 开盘买入、D2 收盘卖出的净收益（扣 0.15% 成本）。
 * 注意：这是「池内原始样本」，不是 S50 评分样本，只能看 gap 本身的边缘，不等于线上 S 级。
 *
 * 输出：data/xiaobing-gap-raw.json + 文档/小冰战法学习_竞价高开区间复核.md
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const COST = 0.15;

function isMain(code) {
  const c = String(code);
  return /^(000|001|002|003|600|601|603|605)/.test(c);
}
function isSt(name) { return /ST/i.test(String(name || '')); }
function mean(a) { return a.reduce((s, v) => s + v, 0) / a.length; }
function stat(list) {
  const v = list.map(x => x.ret).filter(x => isFinite(x));
  if (!v.length) return { n: 0, win: null, avg: null };
  return { n: v.length, win: +(v.filter(x => x > 0).length / v.length * 100).toFixed(1), avg: +mean(v).toFixed(2) };
}

function load(file) {
  const j = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', file), 'utf8'));
  return j;
}
function makeMaps(j) {
  const maps = {};
  for (const [code, bars] of Object.entries(j.klines || {})) {
    const m = {};
    for (const b of bars) m[b[0]] = b;
    maps[code] = m;
  }
  return maps;
}
function collect(j) {
  const maps = makeMaps(j);
  const out = [];
  const dates = j.signalDates || Object.keys(j.pools || {});
  for (const d of dates) {
    const pool = (j.pools || {})[d] || [];
    const d1 = (j.nextDate || {})[d];
    const d2 = d1 ? (j.nextDate || {})[d1] : null;
    if (!d1 || !d2) continue;
    for (const it of pool) {
      if (!isMain(it.code) || isSt(it.name)) continue;
      if (!(Number(it.lbc) >= 2)) continue;
      if (!(Number(it.floatMv) / 1e8 >= 50)) continue;
      const k = maps[it.code];
      if (!k) continue;
      const b1 = k[d1], b2 = k[d2];
      if (!b1 || !b2 || !(b1[1] > 0) || !(b2[2] > 0) || !(it.price > 0)) continue;
      out.push({
        D: d, code: String(it.code), name: it.name, lbc: Number(it.lbc),
        gap: +((b1[1] / it.price - 1) * 100).toFixed(2),
        ret: +((b2[2] / b1[1] - 1) * 100 - COST).toFixed(2)
      });
    }
  }
  return out;
}

const input480 = load('xiaobing-learning-input-480.json');
const inputOOS = load('xiaobing-learning-input-oos.json');
const rows480 = collect(input480);
const rowsOOS = collect(inputOOS);
const rows = [...rows480, ...rowsOOS];

const bins = [
  ['<2', x => x.gap < 2],
  ['2-3', x => x.gap >= 2 && x.gap < 3],
  ['3-4', x => x.gap >= 3 && x.gap < 4],
  ['4-5', x => x.gap >= 4 && x.gap < 5],
  ['5-6', x => x.gap >= 5 && x.gap < 6],
  ['6-7', x => x.gap >= 6 && x.gap < 7],
  ['7-8', x => x.gap >= 7 && x.gap < 8],
  ['8+', x => x.gap >= 8]
];

function table(list) {
  const o = {};
  for (const [k, f] of bins) o[k] = stat(list.filter(f));
  o.all = stat(list);
  o['3-5'] = stat(list.filter(x => x.gap >= 3 && x.gap < 5));
  o['4-7'] = stat(list.filter(x => x.gap >= 4 && x.gap < 7));
  return o;
}

const out = {
  generatedAt: new Date().toISOString(),
  costPct: COST,
  filter: '主板、非ST、lbc>=2、流通市值>=50亿；不经过评分与可买过滤',
  periods: {
    in480: { n: rows480.length, table: table(rows480) },
    oos: { n: rowsOOS.length, table: table(rowsOOS) },
    combined: { n: rows.length, table: table(rows) }
  },
  byLbc: {
    lbc2: table(rows.filter(x => x.lbc === 2)),
    lbc3: table(rows.filter(x => x.lbc >= 3))
  }
};

fs.writeFileSync(path.join(ROOT, 'data', 'xiaobing-gap-raw.json'), JSON.stringify(out, null, 2));

const md = [];
md.push('# 小冰战法学习 · 竞价高开区间复核（3–5% vs 4–7%）');
md.push('');
md.push('> 口径：主板、非 ST、`lbc>=2`、流通市值≥50 亿的涨停池原始样本；不经过评分/可买过滤，D1 开盘买入、D2 收盘卖出，扣 0.15% 成本。不是线上 S 级样本。');
md.push('');
md.push('## 一、合并');
md.push('');
md.push('| 区间 | 笔数 | 胜率 | 均值 |');
md.push('|---|---:|---:|---:|');
for (const [k, v] of Object.entries(out.periods.combined.table)) md.push(`| ${k} | ${v.n} | ${v.win}% | ${v.avg}% |`);
md.push('');
md.push('## 二、480 天与样本外');
md.push('');
md.push('| 区间 | 480 笔/胜率/均值 | 样本外 笔/胜率/均值 |');
md.push('|---|---:|---:|');
for (const k of ['3-4', '4-5', '5-6', '6-7', '3-5', '4-7']) {
  const a = out.periods.in480.table[k], b = out.periods.oos.table[k];
  md.push(`| ${k} | ${a.n} / ${a.win}% / ${a.avg}% | ${b.n} / ${b.win}% / ${b.avg}% |`);
}
md.push('');
md.push('## 三、按连板');
md.push('');
md.push('| 区间 | 2板 笔/胜率/均值 | 3板+ 笔/胜率/均值 |');
md.push('|---|---:|---:|');
for (const k of ['3-4', '4-5', '5-6', '6-7', '3-5', '4-7']) {
  const a = out.byLbc.lbc2[k], b = out.byLbc.lbc3[k];
  md.push(`| ${k} | ${a.n} / ${a.win}% / ${a.avg}% | ${b.n} / ${b.win}% / ${b.avg}% |`);
}
md.push('');
md.push('## 四、结论');
md.push('');
md.push('1. 如果 `4–7%` 的胜率/均值明显低于 `3–5%`，则线上 3–5% 口径是对的，旧报告文字应改。');
md.push('2. 如果 `4–7%` 不差甚至更好，需要再用 S50 评分样本复核，不能直接改代码。');
md.push('3. 这是池内原始样本，含大量非 S50 票；结论只能用于“区间方向”，不能替代 S50 回测。');
md.push('');
md.push('复现：`node server/eval_gap_raw.js`；明细：`data/xiaobing-gap-raw.json`。');
md.push('');
fs.writeFileSync(path.join(ROOT, '文档', '小冰战法学习_竞价高开区间复核.md'), md.join('\n'), 'utf8');
console.log(JSON.stringify({ n480: rows480.length, nOOS: rowsOOS.length, combined: out.periods.combined.table, byLbc: out.byLbc }, null, 2));
