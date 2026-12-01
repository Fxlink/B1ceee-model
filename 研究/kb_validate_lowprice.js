/* ============================================================================
 * 单条规则验证：清北《模式体系》「首板最低价必须高于前一交易日最低价」
 * ----------------------------------------------------------------------------
 * 教材原话（清北_2021精选第02讲模式体系）：
 *   「首板硬条件：首板最低价必须高于前一交易日最低价；若首板最低价低于前一日
 *     最低价，后续几乎不可能连板。」→ 属突破板判断，是连板前提。
 *
 * 本脚本只做一件事：拿 1239 笔可买池基线去验这句话有没有区分度。
 *   不读引擎、不改引擎、不进评分，纯统计。
 *
 * 口径：
 *   · 样本 = data/kb-samples.json 的 rows（打分/结算与线上完全同口径，T+1、扣 0.15%）
 *   · 只取 main && !st && buyable（= 1239 笔基线）
 *   · 「首板最低价」取 D 当日 K 线 low；「前一日最低价」取 D 前一天 K 线 low
 *   · 主检验：lbc == 1（真正的首板样本，我们买的正是「首板次日」）
 *   · 附检验：lbc == 2（二板自身是否也遵守同一结构）
 *
 * 判定门槛沿用 kb_validate_rules.js 写死的那套：
 *   n ≥ 100 且 |t| ≥ 1.6 才允许下「有效 / 反向」结论，否则一律「证据不足」。
 *
 * 用法：node 研究/kb_validate_lowprice.js
 * 输出：data/kb-lowprice-validation.json + 控制台表格
 * ========================================================================== */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SAMPLES = path.join(ROOT, 'data', 'kb-samples.json');
const INPUT = path.join(ROOT, 'data', 'dragon-backtest-input.json');
const OUT = path.join(ROOT, 'data', 'kb-lowprice-validation.json');

const rows = JSON.parse(fs.readFileSync(SAMPLES, 'utf8')).rows;
const bars = JSON.parse(fs.readFileSync(INPUT, 'utf8')).klines;

/** code -> {pos: {date: index}, bars} */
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
  return {
    n: vals.length,
    mean: +mean.toFixed(3),
    winRate: +win.toFixed(1),
    t: t == null ? null : +t.toFixed(2),
  };
}

function judge(a, b) {
  // a = 通过组，b = 不通过组；看两组均值差的方向与显著性
    const diff = (a.mean == null || b.mean == null) ? null : a.mean - b.mean;
  if (a.n < 100 || b.n < 100) return { verdict: '证据不足（某组 n<100）', diff };
  if (diff == null) return { verdict: '无数据', diff };
  // 两组独立近似：合并标准误
  const se = Math.sqrt(
    Math.pow((a.mean / (a.t || 1e-9)), 2) / a.n +
    Math.pow((b.mean / (b.t || 1e-9)), 2) / b.n
  );
  const t = se > 0 ? diff / (se * Math.sqrt(a.n + b.n) / Math.sqrt(a.n + b.n)) : null;
  return { diff: +diff.toFixed(3), tDiff: t == null ? null : +t.toFixed(2), verdict: '见下' };
}

/** 给每笔样本补上「是否满足突破结构」 */
function annotate(list) {
  const out = [];
  const miss = { noBar: 0, noPrev: 0 };
  for (const r of list) {
    const kd = K[r.code];
    if (!kd) { miss.noBar++; continue; }
    const i0 = kd.pos[r.D];
    if (i0 == null) { miss.noBar++; continue; }
    if (i0 - 1 < 0) { miss.noPrev++; continue; }
    const low0 = kd.b[i0][4];        // D 当日最低
    const lowPrev = kd.b[i0 - 1][4]; // 前一交易日最低
    if (!(low0 > 0) || !(lowPrev > 0)) { miss.noPrev++; continue; }
    out.push(Object.assign({}, r, {
      low0, lowPrev,
      breakUp: low0 > lowPrev,       // 教材要求的「突破」
      lowGapPct: +((low0 / lowPrev - 1) * 100).toFixed(2),
    }));
  }
  return { list: out, miss };
}

const BASE = rows.filter(r => r.main && !r.st && r.buyable);
const A = annotate(BASE);

const firstBoard = A.list.filter(r => r.lbc === 1);
const secondBoard = A.list.filter(r => r.lbc === 2);

const pass1 = firstBoard.filter(r => r.breakUp);
const fail1 = firstBoard.filter(r => !r.breakUp);
const pass2 = secondBoard.filter(r => r.breakUp);
const fail2 = secondBoard.filter(r => !r.breakUp);

const res = {
  generatedAt: new Date().toISOString().slice(0, 19).replace('T', ' '),
  claim: '首板最低价必须高于前一交易日最低价（清北 2021 精选第02讲 模式体系）',
  universe: {
    baselineBuyable: BASE.length,
    annotated: A.list.length,
    miss: A.miss,
  },
  firstBoard: {
    all: stat(firstBoard),
    pass: stat(pass1),
    fail: stat(fail1),
    passShare: firstBoard.length ? +(pass1.length / firstBoard.length * 100).toFixed(1) : null,
    compare: judge(stat(pass1), stat(fail1)),
  },
  secondBoard: {
    all: stat(secondBoard),
    pass: stat(pass2),
    fail: stat(fail2),
    passShare: secondBoard.length ? +(pass2.length / secondBoard.length * 100).toFixed(1) : null,
    compare: judge(stat(pass2), stat(fail2)),
  },
};

fs.writeFileSync(OUT, JSON.stringify(res, null, 2), 'utf8');

const f = n => (n == null ? '—' : n);
console.log('基线可买池：', BASE.length, '笔；成功补到两日最低价：', A.list.length, '笔；缺：', JSON.stringify(A.miss));
console.log('');
console.log('【首板 lbc=1】n=' + firstBoard.length + '，其中满足“首板低 > 前日低”占 ' + res.firstBoard.passShare + '%');
console.log('  通过组  n=' + f(res.firstBoard.pass.n) + '  均值' + f(res.firstBoard.pass.mean) + '%  胜率' + f(res.firstBoard.pass.winRate) + '%  t=' + f(res.firstBoard.pass.t));
console.log('  不通过  n=' + f(res.firstBoard.fail.n) + '  均值' + f(res.firstBoard.fail.mean) + '%  胜率' + f(res.firstBoard.fail.winRate) + '%  t=' + f(res.firstBoard.fail.t));
console.log('  差值：', JSON.stringify(res.firstBoard.compare));
console.log('');
console.log('【二板 lbc=2】n=' + secondBoard.length + '，满足占 ' + res.secondBoard.passShare + '%');
console.log('  通过组  n=' + f(res.secondBoard.pass.n) + '  均值' + f(res.secondBoard.pass.mean) + '%  胜率' + f(res.secondBoard.pass.winRate) + '%  t=' + f(res.secondBoard.pass.t));
console.log('  不通过  n=' + f(res.secondBoard.fail.n) + '  均值' + f(res.secondBoard.fail.mean) + '%  胜率' + f(res.secondBoard.fail.winRate) + '%  t=' + f(res.secondBoard.fail.t));
console.log('');
console.log('已写入：', OUT);
