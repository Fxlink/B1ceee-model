/* 周期判定回测（phase follow-back）
   ------------------------------------------------------------------
   目的：把「结论层」的仓位建议（冰点 0 成 / 冰点修复 3 成 / 退潮 0 成）放到全历史上验证，
   回答「不开仓到底躲掉了多少机会、3 成探路到底值不值」这类问题，而不是靠感觉。

   做法：用与盘后复盘完全相同的 buildVerdict（同一个函数，不复制逻辑）逐日重算 phase 与仓位，
   再拿「次日」的落盘情绪读数打分，按阶段汇总。

   用法：
     node server/backtest_phase_follow.js                 # 读 data/sentiment-history.json
     node server/backtest_phase_follow.js --src <file>    # 指定输入（例如从线上拉下来的副本）
     node server/backtest_phase_follow.js --month 202612  # 额外打印指定月份的逐日序列
   产出：data/phase-followback.json + 控制台表格
*/
const path = require('path');
const fs = require('fs');
const { buildVerdict } = require('./build_daily_recap.js');

const ROOT = path.join(__dirname, '..');
const argv = process.argv.slice(2);
const argOf = (k, d) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const SRC = argOf('--src', path.join(ROOT, 'data', 'sentiment-history.json'));
const OUT = path.join(ROOT, 'data', 'phase-followback.json');

const n = v => (v == null || isNaN(Number(v))) ? null : Number(v);
const r1 = v => v == null ? null : Math.round(v * 10) / 10;
const r2 = v => v == null ? null : Math.round(v * 100) / 100;

const hdoc = JSON.parse(fs.readFileSync(SRC, 'utf8'));
const all = (hdoc && hdoc.history) ? hdoc.history : hdoc;
all.sort((a, b) => String(a.date).localeCompare(String(b.date)));

/* ---------- 1. 逐日重算结论层 ---------- */
const rows = [];
for (let i = 0; i < all.length; i++) {
  const cur = all[i];
  const hist = all.slice(0, i + 1);
  const v = buildVerdict(cur, hist, null);
  const nxt = all[i + 1] || null;

  const zt0 = n(cur.limitUp), dt0 = n(cur.limitDown), rt0 = n(cur.brokenRate);
  const row = {
    date: String(cur.date),
    phase: v.phase,
    phaseName: v.phaseName || null,
    pct: v.actionPct,
    actionText: v.actionText,
    zt: zt0, dt: dt0, rate: rt0, maxBoards: n(cur.maxBoards),
    iceStreak: v.ice ? v.ice.streak : null,
    repairHits: v.repair ? v.repair.hits : null,
    next: null
  };

  if (nxt) {
    const zt1 = n(nxt.limitUp), dt1 = n(nxt.limitDown), rt1 = n(nxt.brokenRate);
    const ztChg = (zt0 != null && zt1 != null && zt0 > 0) ? (zt1 / zt0 - 1) * 100 : null;
    const rtChg = (rt0 != null && rt1 != null) ? rt1 - rt0 : null;
    // 与 backfill_followthrough.js 完全一致的判定口径
    let state = 'flat';
    if (ztChg != null && ztChg >= 10) state = 'strong';
    else if (ztChg != null && ztChg <= -10) state = 'weak';
    else if (rtChg != null && rtChg <= -8 && !(ztChg != null && ztChg < 0)) state = 'strong';
    else if (rtChg != null && rtChg >= 8 && !(ztChg != null && ztChg > 0)) state = 'weak';
    row.next = {
      date: String(nxt.date), state,
      zt: zt1, dt: dt1, rate: r2(rt1), maxBoards: n(nxt.maxBoards),
      ztChg: r1(ztChg), rtChg: r1(rtChg),
      nextPremium: n(cur.nextPremium)
    };
  }
  rows.push(row);
}

/* ---------- 2. 按阶段汇总 ---------- */
function agg(list) {
  const valid = list.filter(x => x.next);
  const cnt = { strong: 0, flat: 0, weak: 0 };
  let ztSum = 0, ztN = 0, rtSum = 0, rtN = 0, pmSum = 0, pmN = 0, dtSum = 0, dtN = 0;
  for (const x of valid) {
    cnt[x.next.state] = (cnt[x.next.state] || 0) + 1;
    if (x.next.ztChg != null) { ztSum += x.next.ztChg; ztN++; }
    if (x.next.rtChg != null) { rtSum += x.next.rtChg; rtN++; }
    if (x.next.dt != null && x.dt != null) { dtSum += (x.next.dt - x.dt); dtN++; }
    if (x.next.nextPremium != null) { pmSum += x.next.nextPremium; pmN++; }
  }
  const t = valid.length;
  return {
    days: list.length, verified: t,
    strong: cnt.strong, flat: cnt.flat, weak: cnt.weak,
    strongRate: t ? r1(cnt.strong / t * 100) : null,
    weakRate: t ? r1(cnt.weak / t * 100) : null,
    avgZtChg: ztN ? r1(ztSum / ztN) : null,
    avgDtChg: dtN ? r1(dtSum / dtN) : null,
    avgRtChg: rtN ? r2(rtSum / rtN) : null,
    avgPremium: pmN ? r2(pmSum / pmN) : null,
    premiumN: pmN
  };
}

const phaseGroups = {};
for (const r of rows) (phaseGroups[r.phase] = phaseGroups[r.phase] || []).push(r);
const byPhase = {};
for (const k of Object.keys(phaseGroups)) byPhase[k] = agg(phaseGroups[k]);

const pctGroups = {};
for (const r of rows) { const k = String(r.pct); (pctGroups[k] = pctGroups[k] || []).push(r); }
const byPct = {};
for (const k of Object.keys(pctGroups)) byPct[k] = agg(pctGroups[k]);

// 近 60 个交易日 vs 全历史（看口径是否随市况漂移）
const recent = rows.slice(-60);
const byPhaseRecent = {};
const rg = {};
for (const r of recent) (rg[r.phase] = rg[r.phase] || []).push(r);
for (const k of Object.keys(rg)) byPhaseRecent[k] = agg(rg[k]);

const out = {
  generatedAt: new Date().toISOString(),
  src: path.basename(SRC),
  range: { from: rows.length ? rows[0].date : null, to: rows.length ? rows[rows.length - 1].date : null, days: rows.length },
  meta: {
    caliber: '本表只回测「结论层」的硬闸（冰点 / 冰点修复 / 退潮），这三项不依赖阶段卡，可全历史复现；其余日子仓位由三派阶段卡决定，不在此表统计。',
    strongNote: '走强 = 次日涨停环比 ≥ +10%，或炸板率降 ≥8pct 且涨停未回落；这是情绪指标口径，不等于打板赚钱。',
    premiumNote: '溢价 = 当日全部涨停票的次日平均涨幅，是「闭眼买全部涨停」的基准，不是选票结果。',
    alias: { unknown: '其他（硬闸未触发）' }
  },
  byPhase, byPct, byPhaseRecent,
  rows
};
fs.writeFileSync(OUT, JSON.stringify(out, null, 1), 'utf8');

/* ---------- 3. 打印 ---------- */
const PHASE_CN = {
  ice: '冰点期', iceRepair: '冰点修复', retreat: '退潮期',
  cut: '切割期', yuwin: '余温期', yunhua: '运化攻击', confirm: '确认攻击', unknown: '阶段不明'
};
const pad = (s, w) => { s = String(s); let len = 0; for (const ch of s) len += (ch.charCodeAt(0) > 255 ? 2 : 1); return s + ' '.repeat(Math.max(0, w - len)); };

console.log(`样本 ${out.range.from} ~ ${out.range.to}（${out.range.days} 个交易日）\n`);
console.log(pad('阶段', 12) + pad('天数', 6) + pad('可验证', 8) + pad('走强', 6) + pad('持平', 6) + pad('转弱', 6) + pad('走强率', 9) + pad('涨停环比', 11) + pad('炸板率变化', 12) + pad('跌停变化', 10) + '溢价');
for (const k of Object.keys(byPhase).sort((a, b) => byPhase[b].days - byPhase[a].days)) {
  const g = byPhase[k];
  console.log(pad(PHASE_CN[k] || k, 12) + pad(g.days, 6) + pad(g.verified, 8) + pad(g.strong, 6) + pad(g.flat, 6) + pad(g.weak, 6)
    + pad(g.strongRate == null ? '—' : g.strongRate + '%', 9)
    + pad(g.avgZtChg == null ? '—' : g.avgZtChg + '%', 11)
    + pad(g.avgRtChg == null ? '—' : g.avgRtChg + 'pct', 12)
    + pad(g.avgDtChg == null ? '—' : g.avgDtChg, 10)
    + (g.avgPremium == null ? '—' : g.avgPremium + '%（n=' + g.premiumN + '）'));
}

console.log('\n按仓位档（结论层给出的仓位 → 次日表现）');
console.log(pad('仓位', 8) + pad('天数', 6) + pad('走强率', 9) + pad('转弱率', 9) + pad('涨停环比', 11) + pad('炸板率变化', 12) + '溢价');
for (const k of Object.keys(byPct).sort((a, b) => Number(a) - Number(b))) {
  const g = byPct[k];
  console.log(pad(k + ' 成', 8) + pad(g.days, 6)
    + pad(g.strongRate == null ? '—' : g.strongRate + '%', 9)
    + pad(g.weakRate == null ? '—' : g.weakRate + '%', 9)
    + pad(g.avgZtChg == null ? '—' : g.avgZtChg + '%', 11)
    + pad(g.avgRtChg == null ? '—' : g.avgRtChg + 'pct', 12)
    + (g.avgPremium == null ? '—' : g.avgPremium + '%（n=' + g.premiumN + '）'));
}

console.log('\n近 60 个交易日');
for (const k of Object.keys(byPhaseRecent).sort((a, b) => byPhaseRecent[b].days - byPhaseRecent[a].days)) {
  const g = byPhaseRecent[k];
  console.log('  ' + pad(PHASE_CN[k] || k, 10) + pad(g.days + ' 天', 9) + '走强率 ' + pad(g.strongRate == null ? '—' : g.strongRate + '%', 8) + '涨停环比 ' + (g.avgZtChg == null ? '—' : g.avgZtChg + '%'));
}

const mon = argOf('--month', null);
if (mon) {
  console.log(`\n${mon} 逐日序列`);
  for (const r of rows.filter(x => x.date.startsWith(mon))) {
    const nx = r.next ? `次日 ${({ strong: '走强', flat: '持平', weak: '转弱' })[r.next.state]}（涨停 ${r.zt}→${r.next.zt}，炸板率 ${r.rate}%→${r.next.rate}%）` : '次日 未落盘';
    console.log(`  ${r.date}  ${pad(PHASE_CN[r.phase] || r.phase, 10)} ${pad(r.pct + ' 成', 6)} 涨停 ${pad(r.zt, 4)} 跌停 ${pad(r.dt, 4)} 炸板率 ${pad(r.rate + '%', 8)} → ${nx}`);
  }
}
