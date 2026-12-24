/* 用改后的 buildVerdict 重算已落盘复盘（默认全部历史日，幂等覆盖）。
   用途：v2.3.92 冰点修复出口上线后，把历史日期的结论层按新口径刷新一遍。
   注意：data/daily-recap.json 的 history 条目是「平铺」结构
   （{date, market, verdict, schools, watch}），没有 recap 包裹层。
   三派 schools 与 watch 名单不动，只重算 market 结论层 verdict。 */
const path = require('path');
const fs = require('fs');
const ROOT = path.join(__dirname, '..');
const R = require(path.join(__dirname, 'build_daily_recap.js'));

const hdoc = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'sentiment-history.json'), 'utf8'));
const all = (hdoc && hdoc.history) ? hdoc.history : hdoc;
const file = path.join(ROOT, 'data', 'daily-recap.json');
const raw = fs.readFileSync(file, 'utf8');
const db = JSON.parse(raw);
const rows = [];

// 只在首次运行时留原始备份，避免把已改过的文件当成备份
if (!fs.existsSync(file + '.bak_v2392')) fs.writeFileSync(file + '.bak_v2392', raw, 'utf8');

for (const day of (db.history || [])) {
  const d = String(day.date || '');
  if (day.recap) delete day.recap;           // 清理上一版脚本误写的包裹层（verdict 一律重算）
  const idx = all.findIndex(x => x && String(x.date) === d);
  if (idx < 0) { rows.push(d + ' 缺情绪记录，跳过'); continue; }
  const base = all[idx];
  const hist = all.slice(0, idx + 1);
  const oldV = day.verdict || {};
  const qnOld = (day.schools && day.schools.qn) || null;
  const qn = {
    phase: (qnOld && qnOld.phase) || 'unknown',
    name: (qnOld && qnOld.name) || '—',
    emoji: (qnOld && qnOld.emoji) || ''
  };
  const v = R.buildVerdict(base, hist, qn);
  day.verdict = v;
  rows.push(`${d}  ${String(oldV.phaseName || '—').padEnd(8)} -> ${v.phaseName}(${v.actionPct}%)  repair=${v.repair.hits}/2${v.repair.met ? ' MET' : ''}`);
}

const tmp = file + '.tmp';
fs.writeFileSync(tmp, JSON.stringify({ history: db.history }, null, 1), 'utf8');
fs.copyFileSync(tmp, file);
try { fs.unlinkSync(tmp); } catch (e) {}
fs.writeFileSync(path.join(ROOT, 'js', '_rv.txt'), rows.join('\n'), 'utf8');
console.log(rows.join('\n'));
