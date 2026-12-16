/**
 * report_three_views.js —— 用实际落盘的情绪序列，把三派各自的「今天是什么阶段」打出来
 *
 * 用法：node server/report_three_views.js [情绪历史json路径] [--date YYYYMMDD]
 *   默认读 data/sentiment-history.json（服务器侧就是真实数据），只打印不写库。
 * 目的：核对「四个人分别出手」的时点是否与本派教材一致，尤其是周期女王在余温期
 *      完全不出手这类硬纪律有没有真的被阶段机拦住。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const CYCLE = require(path.join(ROOT, 'js', 'cycle.js'));
const ZZ = require(path.join(ROOT, 'js', 'zz_cycle.js'));
const LXS = require(path.join(ROOT, 'js', 'lxs_cycle.js'));

const args = process.argv.slice(2);
let file = args.find(a => !a.startsWith('--')) || path.join(ROOT, 'data', 'sentiment-history.json');
let wantDate = null;
const di = args.indexOf('--date');
if (di >= 0) wantDate = args[di + 1];

const data = JSON.parse(fs.readFileSync(file, 'utf8'));
const hist = (data.history || []).slice().sort((a, b) => (a.date || '').localeCompare(b.date || ''));
if (!hist.length) { console.error('情绪历史为空：' + file); process.exit(1); }

const idx = wantDate ? hist.findIndex(h => h.date === wantDate) : hist.length - 1;
if (idx < 0) { console.error('找不到日期 ' + wantDate); process.exit(1); }
const today = hist[idx];
const before = hist.slice(0, idx + 1);

const print = (title, r) => {
  console.log('\n==== ' + title + '｜' + today.date + ' ====');
  console.log('阶段：' + r.name + '（' + (r.key || r.stage || '-') + '） 仓位：' + (r.position || '-')
    + (r.positionPct != null ? '（' + r.positionPct + '%）' : ''));
  if (r.gated) console.log('择时空仓信号：' + (r.gates || []).map(g => g.name).join('、'));
  (r.reasons || []).slice(0, 6).forEach(x => console.log('  · ' + x));
  (r.checklist || []).forEach(c => console.log('  [' + (c.ok ? '√' : '×') + '] ' + c.text));
  (r.warnings || []).slice(0, 3).forEach(x => console.log('  ! ' + x));
};

print('周期女王（六阶段）', CYCLE.judgeCycle(today, before, {}));
print('庄主（五阶段）', ZZ.judgeZZCycle(today, before, {}));
const lx = LXS.judgeLXSCycle(today, before, {});
print('龙行刺（龙头五阶段）', lx);
if (lx.repair) console.log('  ↳ 修复双信号：' + lx.repair.text);

// 近 10 日三派阶段对照，方便看「阶段怎么切换的」
console.log('\n近 10 个交易日三派阶段：');
console.log('日期      女王        庄主        龙行刺');
for (let i = Math.max(0, idx - 9); i <= idx; i++) {
  const h = hist[i];
  const seq = hist.slice(0, i + 1);
  const a = CYCLE.judgeCycle(h, seq, {});
  const b = ZZ.judgeZZCycle(h, seq, {});
  const c = LXS.judgeLXSCycle(h, seq, {});
  console.log('%s  %s  %s  %s', h.date,
    String(a.name).padEnd(10, ' '), String(b.name).padEnd(10, ' '), String(c.name));
}