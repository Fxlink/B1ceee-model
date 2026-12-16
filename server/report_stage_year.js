/**
 * report_stage_year.js —— 把三派的阶段机在整段历史上跑一遍，看「分别出手」的节奏对不对
 *
 * 用法：node server/report_stage_year.js [情绪历史json] [--since YYYYMMDD] [--md 输出.md]
 * 输出：Markdown（阶段分布 / 出手天数 / 女王余温是否真的 0 仓 / 最近 20 日对照）
 *
 * 只读历史，不改任何判定；目的是核对教材口径的「空仓纪律」是否真的生效。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const CYCLE = require(path.join(ROOT, 'js', 'cycle.js'));
const ZZ = require(path.join(ROOT, 'js', 'zz_cycle.js'));
const LXS = require(path.join(ROOT, 'js', 'lxs_cycle.js'));

const args = process.argv.slice(2);
const file = args.find(a => !a.startsWith('--') && a.endsWith('.json'))
  || path.join(ROOT, 'data', 'sentiment-history.json');
const si = args.indexOf('--since');
const since = si >= 0 ? args[si + 1] : null;
const mi = args.indexOf('--md');
const mdOut = mi >= 0 ? args[mi + 1] : '';

const data = JSON.parse(fs.readFileSync(file, 'utf8'));
const all = (data.history || []).slice().sort((a, b) => (a.date || '').localeCompare(b.date || ''));
const hist = since ? all.filter(h => h.date >= since) : all;
if (hist.length < 2) { console.error('样本不足'); process.exit(1); }

const rows = [];
for (let i = 0; i < hist.length; i++) {
  const h = hist[i];
  const idxAll = all.findIndex(x => x.date === h.date);
  const seq = all.slice(0, idxAll + 1);
  const a = CYCLE.judgeCycle(h, seq, {});
  const b = ZZ.judgeZZCycle(h, seq, {});
  const c = LXS.judgeLXSCycle(h, seq, {});
  rows.push({
    date: h.date, zt: h.limitUp, br: h.brokenRate, mx: h.maxBoards, mb: h.multiBoards,
    q: { name: a.name, key: a.key, pct: a.positionPct, gated: !!a.gated },
    z: { name: b.name, key: b.key, pct: b.positionPct, gated: !!b.gated },
    l: { name: c.name, key: c.key, pct: c.positionPct }
  });
}

const tally = (pick) => {
  const m = new Map();
  rows.forEach(r => {
    const v = pick(r);
    const k = v.name;
    if (!m.has(k)) m.set(k, { n: 0, pct: v.pct, key: v.key });
    m.get(k).n++;
  });
  return [...m.entries()].sort((a, b) => b[1].n - a[1].n);
};

const out = [];
const line = (s) => out.push(s);
line('# 三派阶段机全年跑通结果（' + hist[0].date + ' ~ ' + hist[hist.length - 1].date + '）');
line('');
line('- 样本：' + rows.length + ' 个交易日；数据来自 `data/sentiment-history.json`（实际重建值）');
line('- 只读复算，不改判定；「出手」＝该派 `positionPct > 0` 且未被择时空仓闸门压 0');
line('');

const secs = [
  ['周期女王（六阶段）', r => r.q, 'q'],
  ['庄主（五阶段）', r => r.z, 'z'],
  ['龙行刺（龙头五阶段）', r => r.l, 'l']
];

line('## 一、各派阶段分布');
line('');
line('| 门派 | 阶段 | 天数 | 占比 | 该阶段仓位 |');
line('| --- | --- | --- | --- | --- |');
secs.forEach(([name, pick]) => {
  tally(pick).forEach(([stage, v]) => {
    line('| ' + name + ' | ' + stage + ' | ' + v.n + ' | '
      + (v.n / rows.length * 100).toFixed(1) + '% | ' + (v.pct != null ? v.pct + '%' : '—') + ' |');
  });
});

const cnt = (pick) => rows.filter(r => pick(r).pct > 0 && !pick(r).gated).length;
line('');
line('## 二、出手天数（仓位 > 0 且未被空仓闸门压掉）');
line('');
line('| 门派 | 可出手天数 | 空仓天数 | 出手占比 |');
line('| --- | --- | --- | --- |');
secs.forEach(([name, pick]) => {
  const k = cnt(pick);
  line('| ' + name + ' | ' + k + ' | ' + (rows.length - k) + ' | '
    + (k / rows.length * 100).toFixed(1) + '% |');
});

line('');
line('## 三、女王「余温/运化/确认」逐日明细（教材：余温必须 0 仓）');
line('');
line('| 日期 | 阶段 | 仓位 | 涨停 | 炸板率 | 最高板 | 连板 | 闸门 |');
line('| --- | --- | --- | --- | --- | --- | --- | --- |');
rows.filter(r => r.q.key === 'fading' || r.q.key === 'brewing' || r.q.key === 'attack'
  || r.q.name.indexOf('余温') >= 0 || r.q.name.indexOf('运化') >= 0 || r.q.name.indexOf('确认') >= 0)
  .forEach(r => {
    line('| ' + r.date + ' | ' + r.q.name + ' | ' + r.q.pct + '% | ' + r.zt + ' | '
      + (r.br != null ? r.br : '—') + ' | ' + r.mx + ' | ' + r.mb + ' | ' + (r.q.gated ? '压 0' : '—') + ' |');
  });

line('');
line('## 四、最近 20 个交易日三派对照');
line('');
line('| 日期 | 涨停 | 炸板率 | 最高板 | 连板 | 女王 | 庄主 | 龙行刺 |');
line('| --- | --- | --- | --- | --- | --- | --- | --- |');
rows.slice(-20).forEach(r => {
  const st = (x) => x.name + '（' + (x.pct != null ? x.pct : '—') + '%' + (x.gated ? '·空仓门' : '') + '）';
  line('| ' + r.date + ' | ' + r.zt + ' | ' + (r.br != null ? r.br : '—') + ' | ' + r.mx + ' | ' + r.mb
    + ' | ' + st(r.q) + ' | ' + st(r.z) + ' | ' + st(r.l) + ' |');
});

const md = out.join('\n');
console.log(md);
if (mdOut) { fs.writeFileSync(mdOut, md + '\n', 'utf8'); console.log('\n已写 ' + mdOut); }