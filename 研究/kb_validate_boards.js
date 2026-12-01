// 板阶路由验证：1进2 / 2进3 / 3进4 的次日收益差，以及「超空间预期」是否成立
// 只读 data/kb-samples.json，不改引擎、不进评分
const fs = require('fs');
const path = require('path');
const S = require(path.join(__dirname, '..', 'data', 'kb-samples.json'));
const rows = Array.isArray(S) ? S : (S.samples || S.rows || []);

const base = rows.filter(r => r.main && !r.st && r.buyable);
const stat = (arr) => {
  const n = arr.length;
  if (!n) return { n: 0, mean: null, win: null, t: null };
  const rets = arr.map(r => r.ret);
  const mean = rets.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, n - 1));
  const win = arr.filter(r => r.ret > 0).length / n * 100;
  const t = n > 1 ? mean / (sd / Math.sqrt(n)) : null;
  return { n, mean: +mean.toFixed(3), win: +win.toFixed(1), t: t === null ? null : +t.toFixed(2) };
};

const out = {};
out.baseline = stat(base);

// 1) 按板阶分组（lbc = 当日已有连板数，1 即「1进2」场景）
const buckets = { '1(1进2)': [1], '2(2进3)': [2], '3(3进4)': [3], '4(4进5)': [4], '5+(5进6以上)': [5, 6, 7, 8, 9, 10] };
out.byBoard = {};
for (const [k, arr] of Object.entries(buckets)) {
  out.byBoard[k] = stat(base.filter(r => arr.includes(r.lbc)));
}

// 2) 全池（不要求 buyable）同分组，用于对照样本量
const allMain = rows.filter(r => r.main && !r.st);
out.byBoardAllPool = {};
for (const [k, arr] of Object.entries(buckets)) {
  out.byBoardAllPool[k] = stat(allMain.filter(r => arr.includes(r.lbc) && r.buyable));
}

// 3) 超空间预期：某日市场最高板 maxBoards 突破前 20 日最高，且该股本身就是最高板
const dates = [...new Set(rows.map(r => r.D))].sort();
const dayMax = {};
for (const r of rows) {
  if (r.maxBoards == null) continue;
  dayMax[r.D] = Math.max(dayMax[r.D] || 0, r.maxBoards);
}
const breakDates = [];
dates.forEach((d, i) => {
  const prev = dates.slice(Math.max(0, i - 20), i).map(x => dayMax[x] || 0);
  if (!prev.length) return;
  const prevMax = Math.max(...prev);
  const cur = dayMax[d] || 0;
  if (cur > prevMax) breakDates.push({ D: d, cur, prevMax, i });
});
out.superspaceDates = breakDates.map(b => ({ D: b.D, max: b.cur, prev20: b.prevMax }));
const superRows = rows.filter(r => breakDates.some(b => b.D === r.D && r.lbc === b.cur && r.main && !r.st));
out.superspaceLeader = {
  allPool: stat(superRows),
  buyable: stat(superRows.filter(r => r.buyable)),
  list: superRows.map(r => ({ D: r.D, code: r.code, name: r.name, lbc: r.lbc, gap: r.gap, ret: r.ret, buyable: r.buyable }))
};

// 4) H 段是否「突破档位 = 前 20 日最高」的对照：非突破日的高板票
const nonBreakHigh = rows.filter(r => r.main && !r.st && r.lbc >= 5 && !breakDates.some(b => b.D === r.D));
out.highBoardNonBreak = stat(nonBreakHigh);

const p = path.join(__dirname, '..', 'data', 'kb-board-validation.json');
fs.writeFileSync(p, JSON.stringify(out, null, 1));
console.log('written', p);
console.log('baseline', JSON.stringify(out.baseline));
for (const [k, v] of Object.entries(out.byBoard)) console.log(k, JSON.stringify(v));
console.log('superspace dates', breakDates.length, JSON.stringify(out.superspaceDates));
console.log('superspaceLeader', JSON.stringify(out.superspaceLeader.buyable), '| allPool', JSON.stringify(out.superspaceLeader.allPool));
console.log('highBoardNonBreak', JSON.stringify(out.highBoardNonBreak));
