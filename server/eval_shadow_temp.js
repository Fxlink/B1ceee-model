/**
 * eval_shadow_temp.js —— 前向观察台账：中温中高（≤5板）
 *
 * 扫描 data/live/auto-track/*.json，统计已结算的小冰记录：
 *   tempBandPass=true  vs  false  vs  无字段（旧记录）
 *
 * 只读，不改任何交易记录。当前已降为观察项，不参与仓位；等前向样本够了再评估。
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const DIR = path.join(ROOT, 'data', 'live', 'auto-track');

function stat(list) {
  const v = list.map(r => Number(r.pnlPct)).filter(x => isFinite(x));
  if (!v.length) return { n: 0, win: null, avg: null, sum: null };
  return {
    n: v.length,
    win: +(v.filter(x => x > 0).length / v.length * 100).toFixed(1),
    avg: +(v.reduce((s, x) => s + x, 0) / v.length).toFixed(2),
    sum: +v.reduce((s, x) => s + x, 0).toFixed(2)
  };
}

const files = fs.existsSync(DIR)
  ? fs.readdirSync(DIR).filter(f => /^\d{8}\.json$/.test(f)).sort()
  : [];
const rows = [];
for (const f of files) {
  let doc;
  try { doc = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')); } catch (e) { continue; }
  for (const r of (doc.records || [])) {
    if (r.strategy !== 'xiaobing') continue;
    rows.push({ date: doc.date || f.slice(0, 8), ...r });
  }
}

const closed = rows.filter(r => r.status === 'closed' && r.pnlPct != null && isFinite(Number(r.pnlPct)));
const pass = closed.filter(r => r.tempBandPass === true);
const block = closed.filter(r => r.tempBandPass === false);
const old = closed.filter(r => r.tempBandPass == null);
const lbc3 = closed.filter(r => r.lbc3Pass === true);
const lbc2 = closed.filter(r => r.lbc3Pass === false);
const lbc3Stat = stat(lbc3);
const lbc2Stat = stat(lbc2);
const lbc3Edge = (lbc3Stat.win != null && lbc2Stat.win != null) ? +(lbc3Stat.win - lbc2Stat.win).toFixed(1) : null;
const lbc3AvgDiff = (lbc3Stat.avg != null && lbc2Stat.avg != null) ? +(lbc3Stat.avg - lbc2Stat.avg).toFixed(2) : null;
const lbc3Ready = lbc3Stat.n >= 20;
const lbc3Verdict = !lbc3Ready ? 'waiting'
  : (lbc3Edge != null && lbc3Edge >= 10 && lbc3Stat.avg != null && lbc3Stat.avg > 0 && (lbc2Stat.avg == null || lbc3Stat.avg >= lbc2Stat.avg)
    ? 'candidate' : 'reject');

const out = {
  generatedAt: new Date().toISOString(),
  mode: 'observe',
  thresholds: { minPass: 20, winEdgePp: 3, avgNotBelowBaseline: true },
  progress: { pass: pass.length, need: 20, ready: pass.length >= 20 },
  lbc3Thresholds: { minPass: 20, winEdgePp: 10, avgPositive: true, avgNotBelowLbc2: true },
  lbc3Progress: {
    n: lbc3Stat.n,
    need: 20,
    ready: lbc3Ready,
    win: lbc3Stat.win,
    avg: lbc3Stat.avg,
    baseline: lbc2Stat,
    winEdgePp: lbc3Edge,
    avgDiff: lbc3AvgDiff,
    verdict: lbc3Verdict
  },
  files,
  totalXiaobing: rows.length,
  closed: closed.length,
  holding: rows.filter(r => r.status === 'holding').length,
  groups: {
    pass: stat(pass),
    block: stat(block),
    noField: stat(old),
    lbc3: lbc3Stat,
    lbc2: lbc2Stat
  },
  trades: closed.map(r => ({
    date: r.date, code: r.code, name: r.name,
    tempBandPass: r.tempBandPass == null ? null : !!r.tempBandPass,
    tempBandTier: r.tempBandTier || null,
    tempBandVerified: r.tempBandVerified == null ? null : !!r.tempBandVerified,
    tempBandCaveat: r.tempBandCaveat || null,
    tempBandLabel: r.tempBandLabel || null,
    tempBandReason: r.tempBandReason || null,
    lbc: r.lbc == null ? null : Number(r.lbc),
    lbc3Pass: r.lbc3Pass == null ? null : !!r.lbc3Pass,
    pnlPct: Number(r.pnlPct)
  })),
  note: closed.length ? null : '还没有已结算且带 tempBand 的小冰记录；下一交易日 auto_track 生成并结算后再看。'
};

fs.writeFileSync(path.join(ROOT, 'data', 'xiaobing-shadow-temp.json'), JSON.stringify(out, null, 2));
console.log(JSON.stringify({ files: files.length, xiaobing: rows.length, closed: closed.length, progress: out.progress, lbc3Progress: out.lbc3Progress, groups: out.groups, note: out.note }, null, 2));
