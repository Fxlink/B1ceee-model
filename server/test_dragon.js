/**
 * 龙轩龙战法 · 端到端验证脚本
 * ------------------------------------------------------------------
 * 用 data/_pool_today.json（/api/pool 的真实快照）跑一遍龙轩引擎，
 * 检查：情绪档位、接力池评分与计划、狙击池评分与计划、空仓判定。
 *
 * 运行：node server/test_dragon.js
 */
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

const sandbox = {
  console, Math, JSON, Number, String, Array, Object, Date,
  isNaN, isFinite, parseInt, parseFloat
};
sandbox.window = sandbox;
vm.createContext(sandbox);

['js/indicators.js', 'js/engine.js', 'js/dragonxuan.js'].forEach(f => {
  vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), sandbox, { filename: f });
});

const snap = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/market-snapshot.json'), 'utf8'));
const poolFile = path.join(ROOT, 'data/_pool_today.json');
if (!fs.existsSync(poolFile)) {
  console.error('缺少 data/_pool_today.json，请先执行：curl -s http://localhost:8765/api/pool -o data/_pool_today.json');
  process.exit(1);
}
const pool = JSON.parse(fs.readFileSync(poolFile, 'utf8')).data;

const mkt = sandbox.ENGINE.analyzeMarket(snap);
const result = sandbox.DRAGON.buildDragonPool(pool, mkt);

const line = '-'.repeat(70);

console.log(line);
console.log('数据日期:', result.date, '  更新时间:', result.updatedAt);
console.log('情绪：涨停', result.counts.ztTotal, '| 炸板', result.counts.brokenTotal,
  '| 跌停', result.counts.limitDownTotal, '| 炸板率', result.state.metrics.brokenRate + '%',
  '| 最高板', result.state.metrics.maxBoards, '| 连板', result.state.metrics.multiBoards);
console.log(line);
console.log('【市场档位】', result.state.emoji, result.state.name, '|', result.state.position);
console.log('动作:', result.state.action);
console.log('理由:');
result.state.reasons.forEach(r => console.log('  ·', r));
if (result.state.warnings.length) {
  console.log('提示:');
  result.state.warnings.forEach(r => console.log('  ⚠', r));
}
console.log('恢复/降档:', result.state.resume);

console.log(line);
console.log('【接力池】主板涨停', result.counts.mainBoardZt, '只 → 合格', result.counts.relayQualified, '只');
console.log('剔除统计:', JSON.stringify(result.excluded));
result.relay.forEach((r, i) => {
  console.log(`\n${i + 1}. [${r.grade}] ${r.name}(${r.code}) ${r.sector}`);
  console.log(`   收 ${r.price} (${r.changePct}%) | ${r.lbc}板 | ${r.boardType} | 首封 ${r.firstTime} | 开板 ${r.breakCount} 次`);
  console.log(`   封单 ${(r.sealFund / 1e8).toFixed(2)}亿 | 封成比 ${r.sealRatio.toFixed(1)} | 换手 ${r.turnover}% | 流通 ${r.floatMv.toFixed(0)}亿 | 评分 ${r.score}`);
  console.log('   理由: ' + r.reasons.slice(0, 3).join('；'));
  if (r.risks.length) console.log('   风险: ' + r.risks.slice(0, 2).join('；'));
  const p = r.plan;
  console.log(`   计划: 涨停价 ${p.limitPrice} | 竞价参与 ${p.auctionRange} | 止损 ${p.stop}`);
  console.log(`   触发: ${p.trigger}`);
});

if (result.relayWatch.length) {
  console.log('\n【接力-仅观察】');
  result.relayWatch.forEach(r => console.log(`  ${r.name}(${r.code}) ${r.boardType} 评分${r.score} ${r.unbuyable ? '一字板买不到' : '分数不足'}`));
}

console.log(line);
console.log('【狙击池】合格', result.counts.sniperQualified, '只');
result.sniper.forEach((s, i) => {
  console.log(`\n${i + 1}. [${s.grade}] ${s.name}(${s.code}) ${s.sector}`);
  console.log(`   收 ${s.price} (${s.changePct}%) | 量比 ${s.volumeRatio} | 换手 ${s.turnover}% | 流通 ${s.floatMv.toFixed(0)}亿 | 评分 ${s.score}`);
  console.log('   理由: ' + s.reasons.slice(0, 2).join('；'));
  if (s.risks.length) console.log('   风险: ' + s.risks.slice(0, 2).join('；'));
  const p = s.plan;
  console.log(`   计划: 扫货区 ${p.sweepZone} | 涨停 ${p.limitPrice} | 止损 ${p.stop}`);
});

console.log(line);
console.log('【结论】', result.cash.active ? '空仓 — ' + (result.cash.title || '') : '可操作 — ' + result.state.action);
result.cash.reasons.forEach(r => console.log('  ·', r));

console.log(line);
// 断言
const errs = [];
if (!['attack', 'select', 'defend', 'cash'].includes(result.state.code)) errs.push('档位非法');
if (result.counts.ztTotal < 100) errs.push('涨停池数量异常');
result.relay.forEach(r => {
  if (!sandbox.DRAGON.isMainBoard(r.code)) errs.push(r.code + ' 非主板进入接力池');
  if (!r.plan || !r.plan.limitPrice) errs.push(r.code + ' 缺计划');
  if (r.plan.limitPrice <= r.price) errs.push(r.code + ' 涨停价低于现价');
});
result.sniper.forEach(s => {
  if (!sandbox.DRAGON.isMainBoard(s.code)) errs.push(s.code + ' 非主板进入狙击池');
  if (s.plan.limitPrice <= s.price) errs.push(s.code + ' 狙击涨停价低于现价');
});
console.log(errs.length ? 'FAIL: ' + errs.join(' | ') : 'ALL_ASSERTIONS_PASSED');

/* ---------- 附加：弱势/空仓场景回归 ---------- */
console.log('\n' + line);
console.log('【空仓场景回归】');
const weakPool = {
  date: '20261123',
  sentiment: { date: '20261123', limitUp: 24, broken: 30, limitDown: 18, brokenRate: 55.56, maxBoards: 2, multiBoards: 2 },
  zt: [], zb: [], dt: [], gainers: [], gainersAvailable: true, time: '2026-11-23 15:00:00'
};
const weak = sandbox.DRAGON.buildDragonPool(weakPool, mkt);
console.log('档位:', weak.state.name, '| 仓位:', weak.state.position, '| 空仓横幅:', weak.cash.active);
weak.state.reasons.forEach(x => console.log('  ·', x));
console.log('恢复条件:', weak.state.resume);
if (weak.state.code !== 'cash') { console.log('FAIL: 弱势数据未判定为空仓'); process.exit(1); }
if (!weak.cash.active) { console.log('FAIL: 空仓横幅未激活'); process.exit(1); }

const midPool = {
  date: '20261123',
  sentiment: { date: '20261123', limitUp: 92, broken: 18, limitDown: 2, brokenRate: 16.36, maxBoards: 5, multiBoards: 10 },
  zt: [], zb: [], dt: [], gainers: [], gainersAvailable: true, time: ''
};
const mid = sandbox.DRAGON.buildDragonPool(midPool, mkt);
console.log('中等情绪档位:', mid.state.name, '(应为进攻档)');
if (mid.state.code !== 'attack') { console.log('FAIL: 中等偏强情绪未判定为进攻档'); process.exit(1); }

const thinPool = {
  date: '20261123',
  sentiment: { date: '20261123', limitUp: 46, broken: 26, limitDown: 9, brokenRate: 36.11, maxBoards: 3, multiBoards: 4 },
  zt: [], zb: [], dt: [], gainers: [], gainersAvailable: true, time: ''
};
const thin = sandbox.DRAGON.buildDragonPool(thinPool, mkt);
console.log('偏弱情绪档位:', thin.state.name, '(应不低于防守档)');
if (!['defend', 'cash'].includes(thin.state.code)) { console.log('FAIL: 偏弱情绪未降档'); process.exit(1); }
console.log('CASH_SCENARIOS_PASSED');
