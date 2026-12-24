/* 回放 12 月：用改后的 buildVerdict 逐日复算，验证冰点修复出口。 */
const path = require('path');
const fs = require('fs');
const ROOT = 'D:/B1ceee/B1ceee-model';
const R = require(path.join(ROOT, 'server', 'build_daily_recap.js'));
const doc = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'sentiment-history.json'), 'utf8'));
const all = doc.history || doc;
const recs = all.filter(x => x && String(x.date).startsWith('202612')).sort((a, b) => String(a.date).localeCompare(String(b.date)));
const lines = [];
lines.push('date     zt  zb  dt  rate   ice re  -> phase（仓位）  repair读数');
for (const r of recs) {
  const idx = all.findIndex(x => x && x.date === r.date);
  const hist = all.slice(0, idx + 1);
  const v = R.buildVerdict(r, hist, { phase: 'unknown', name: '—' });
  lines.push([
    r.date,
    String(r.limitUp).padStart(3),
    String(r.broken).padStart(3),
    String(r.limitDown).padStart(3),
    String(r.brokenRate).padStart(6),
    String(v.ice.streak).padStart(2),
    String(v.retreat.hits).padStart(2),
    '->',
    v.phaseName + '(' + v.actionPct + '%)',
    'repair=' + v.repair.hits + '/2' + (v.repair.met ? ' MET' : '')
  ].join(' '));
}
console.log(lines.join('\n'));
