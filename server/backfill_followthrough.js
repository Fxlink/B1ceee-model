/* 周期判定后验（follow-through）：用「次日」的落盘情绪回填每个复盘日的验证。
   目的：v2.3.92 的冰点修复口子是否真的有效，必须用修复日之后的走势来验收；
   这里只做「次日读数 + 走强/持平/转弱」的客观记录，不改任何判定结论。
   写入 data/daily-recap.json 每条记录的 verdict.followThrough，幂等重算。 */
const path = require('path');
const fs = require('fs');
const ROOT = path.join(__dirname, '..');

const hdoc = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'sentiment-history.json'), 'utf8'));
const all = (hdoc && hdoc.history) ? hdoc.history : hdoc;
const file = path.join(ROOT, 'data', 'daily-recap.json');
const raw = fs.readFileSync(file, 'utf8');
const db = JSON.parse(raw);
if (!fs.existsSync(file + '.bak_v2393')) fs.writeFileSync(file + '.bak_v2393', raw, 'utf8');

const n = v => (v == null || isNaN(Number(v))) ? null : Number(v);
const pct = (a, b) => (a == null || b == null || a === 0) ? null : Math.round((b / a - 1) * 1000) / 10;
const rows = [];

for (const day of (db.history || [])) {
  const d = String(day.date || '');
  const i = all.findIndex(x => x && String(x.date) === d);
  if (i < 0) { rows.push(d + ' 缺情绪记录'); continue; }
  const cur = all[i], nxt = all[i + 1] || null;
  const v = day.verdict || {};
  if (!nxt) {
    v.followThrough = { date: null, state: 'pending', text: '次日数据未落盘，暂无法验证' };
    day.verdict = v;
    rows.push(`${d} ${v.phaseName || '—'} -> pending`);
    continue;
  }
  const zt0 = n(cur.limitUp), zt1 = n(nxt.limitUp);
  const dt0 = n(cur.limitDown), dt1 = n(nxt.limitDown);
  const rt0 = n(cur.brokenRate), rt1 = n(nxt.brokenRate);
  const mb0 = n(cur.maxBoards), mb1 = n(nxt.maxBoards);
  const ztChg = pct(zt0, zt1);
  const rtChg = (rt0 != null && rt1 != null) ? Math.round((rt1 - rt0) * 100) / 100 : null;

  // 走强 / 持平 / 转弱：以次日涨停相对变化为主，炸板率变化为辅
  let state = 'flat';
  if (ztChg != null && ztChg >= 10) state = 'strong';
  else if (ztChg != null && ztChg <= -10) state = 'weak';
  else if (rtChg != null && rtChg <= -8 && !(ztChg != null && ztChg < 0)) state = 'strong';
  else if (rtChg != null && rtChg >= 8 && !(ztChg != null && ztChg > 0)) state = 'weak';

  const label = { strong: '走强', flat: '持平', weak: '转弱' }[state];
  const parts = [];
  if (zt0 != null && zt1 != null) parts.push(`涨停 ${zt0}→${zt1}（${ztChg > 0 ? '+' : ''}${ztChg}%）`);
  if (dt0 != null && dt1 != null) parts.push(`跌停 ${dt0}→${dt1}`);
  if (rt0 != null && rt1 != null) parts.push(`炸板率 ${rt0}%→${rt1}%`);
  if (mb0 != null && mb1 != null) parts.push(`最高板 ${mb0}→${mb1}`);
  if (n(cur.nextPremium) != null) parts.push(`当日涨停票次日溢价 ${cur.nextPremium}%`);
  if (cur.leaderAlive != null) parts.push(`领涨${cur.leaderAlive ? '存活' : '未存活'}`);

  v.followThrough = {
    date: String(nxt.date),
    state,
    label,
    zt: { prev: zt0, now: zt1, chgPct: ztChg },
    dt: { prev: dt0, now: dt1 },
    rate: { prev: rt0, now: rt1, chg: rtChg },
    maxBoards: { prev: mb0, now: mb1 },
    nextPremium: n(cur.nextPremium),
    leaderAlive: cur.leaderAlive == null ? null : !!cur.leaderAlive,
    text: `次日（${nxt.date}）${label}：` + parts.join('，')
  };
  day.verdict = v;
  rows.push(`${d} ${String(v.phaseName || '—').padEnd(8)} -> 次日 ${label}  ${parts.join(' | ')}`);
}

const tmp = file + '.tmp';
fs.writeFileSync(tmp, JSON.stringify({ history: db.history }, null, 1), 'utf8');
fs.copyFileSync(tmp, file);
try { fs.unlinkSync(tmp); } catch (e) {}
fs.writeFileSync(path.join(ROOT, 'js', '_ft.txt'), rows.join('\n'), 'utf8');
console.log(rows.join('\n'));
