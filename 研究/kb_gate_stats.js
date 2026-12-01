// 闸门逐日信号 · 统计口径（2026-12-01）
// 输入：data/kb-gate-daily.json（225 个交易日逐日「做/不做」）
// 输出：data/kb-gate-stats.json + 控制台摘要
// 目的：把「多少天能做、能出手几笔、最长空仓多久」算成结论，而不是只给一张表。
//
// 闸门共 5 项：最高板不降 / 梯队空档≠1 / 核按钮<2 / 有反包 / 涨停家数≥阈值
// 前 4 项与阈值无关，只有第 5 项可调档，所以这里按 70 / 80 / 100 三档重算，
// 其余 4 项沿用逐日表里已经判好的结果（fail 字段里含 limit 就是第 5 项没过）。
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', 'data', 'kb-gate-daily.json');
const OUT = path.join(__dirname, '..', 'data', 'kb-gate-stats.json');
const d = JSON.parse(fs.readFileSync(SRC, 'utf8'));
const daily = d.daily || [];

const numLimit = s => { const m = String(s || '').match(/(\d+)/); return m ? +m[1] : 0; };

/** 按阈值重算「做/不做」，返回该档的完整统计 */
function run(threshold) {
  const rows = daily.map(x => {
    const otherReds = x.reds - (/limit/.test(x.fail || '') ? 1 : 0);
    const limit = numLimit(x.limitUp);
    const green = otherReds === 0 && limit >= threshold;
    return {
      date: x.date, green, otherReds, limit,
      n1to2Qualified: x.n1to2Qualified || 0,
      avgRet: x.avgRet,
    };
  });

  const days = rows.length;
  const greenDays = rows.filter(r => r.green);
  const tradeDays = greenDays.filter(r => r.n1to2Qualified > 0);
  const trades = tradeDays.reduce((s, r) => s + r.n1to2Qualified, 0);

  // 连续空仓（不做）区间
  const streaks = [];
  let cur = null;
  for (const r of rows) {
    if (!r.green) {
      if (!cur) cur = { from: r.date, days: 0 };
      cur.days++; cur.to = r.date;
    } else if (cur) { streaks.push(cur); cur = null; }
  }
  if (cur) streaks.push(cur);
  const maxStreak = streaks.reduce((a, b) => (b.days > (a ? a.days : 0) ? b : a), null);

  // 空仓区间长度分布
  const buckets = [
    ['1-5 天', 1, 5], ['6-10 天', 6, 10], ['11-20 天', 11, 20],
    ['21-40 天', 21, 40], ['40 天以上', 41, 9999],
  ];
  const dist = buckets.map(([label, lo, hi]) => {
    const g = streaks.filter(s => s.days >= lo && s.days <= hi);
    return { band: label, streakCount: g.length, days: g.reduce((a, b) => a + b.days, 0) };
  });

  // 按月/按年出手
  const monthly = {};
  const yearly = {};
  for (const r of tradeDays) {
    const m = r.date.slice(0, 6);
    monthly[m] = (monthly[m] || 0) + 1;
    const y = r.date.slice(0, 4);
    yearly[y] = (yearly[y] || 0) + 1;
  }

  // 出手日的平均个股表现（等权，简单参考）
  const avgRets = tradeDays.map(r => r.avgRet).filter(v => v != null && isFinite(v));
  const retMean = avgRets.length
    ? +(avgRets.reduce((a, b) => a + b, 0) / avgRets.length).toFixed(3) : null;

  // 两次出手之间的日历间隔（交易日数）
  const idx = rows.map((r, i) => (r.green ? i : -1)).filter(i => i >= 0);
  const gapsBetween = idx.slice(1).map((v, k) => v - idx[k]);
  const avgGap = gapsBetween.length
    ? +(gapsBetween.reduce((a, b) => a + b, 0) / gapsBetween.length).toFixed(1) : null;

  return {
    threshold,
    days,
    greenDays: greenDays.length,
    greenRate: +(greenDays.length / days * 100).toFixed(1),
    tradeDays: tradeDays.length,
    trades,
    tradesPerTradeDay: tradeDays.length ? +(trades / tradeDays.length).toFixed(1) : null,
    maxNoTradeStreak: maxStreak ? maxStreak.days : 0,
    maxNoTradeFrom: maxStreak ? maxStreak.from : null,
    maxNoTradeTo: maxStreak ? maxStreak.to : null,
    streakDist: dist,
    monthWithTrades: Object.keys(monthly).length,
    monthTotal: new Set(rows.map(r => r.date.slice(0, 6))).size,
    monthly,
    yearly,
    avgGapBetweenTrades: avgGap,
    avgTradeDayRet: retMean,
    worstStreaks: streaks.slice().sort((a, b) => b.days - a.days).slice(0, 5),
  };
}

const out = {
  generatedAt: new Date().toISOString().slice(0, 19).replace('T', ' '),
  source: 'data/kb-gate-daily.json（' + daily.length + ' 个交易日，2025-11-26 ~ 2026-11-19）',
  note: '「做/不做」只由闸门决定，与个股评分无关；trades 是当日 1进2 合格票数之和，'
    + '代表「按闸门出手时会看多少只」，不等于实际成交笔数（实盘还受资金与单人盯盘上限约束）。',
  bands: [70, 80, 100].map(run),
};
fs.writeFileSync(OUT, JSON.stringify(out, null, 1), 'utf8');

for (const b of out.bands) {
  console.log('\n=== 涨停家数 ≥ ' + b.threshold + ' 家 ===');
  console.log('交易日 ' + b.days + ' 天，可做 ' + b.greenDays + ' 天（' + b.greenRate + '%），'
    + '其中真有合格票 ' + b.tradeDays + ' 天');
  console.log('累计候选 ' + b.trades + ' 笔，出手日平均 ' + b.tradesPerTradeDay + ' 笔/天');
  console.log('最长空仓 ' + b.maxNoTradeStreak + ' 天（' + b.maxNoTradeFrom + ' → ' + b.maxNoTradeTo + '）');
  console.log('两次出手平均间隔 ' + b.avgGapBetweenTrades + ' 个交易日');
  console.log('有出手的月份 ' + b.monthWithTrades + '/' + b.monthTotal);
  console.log('空仓区间分布：' + b.streakDist.map(x => x.band + '×' + x.streakCount).join('，'));
}
console.log('\n已写入 ' + OUT);
