/**
 * 战法有效性验证
 * 用快照内真实历史 K 线，对每个"可量化战法"独立检验其信号后的未来收益，
 * 输出：命中次数、未来5/10/20日平均收益、胜率、相对全体基准的超额。
 * 严格无前视：每个历史时点只用 kline[0..t]。
 * 输出：data/tactics-validation.json
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.dirname(__dirname);
global.window = global;
['js/indicators.js', 'js/engine.js', 'js/tactics.js'].forEach(f =>
  vm.runInThisContext(fs.readFileSync(path.join(ROOT, f), 'utf-8'), { filename: f }));

const snap = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'market-snapshot.json'), 'utf-8'));
const lib = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'tactics-library.json'), 'utf-8'));
const stocks = snap.stocks.filter(s => TACTICS.isMainBoard(s.code));
const HOLD = [5, 10, 20];
const START = 60;
const END = Math.min(stocks[0].kline.length - 1 - 20, 105);

function mean(a) { return a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0; }
function pct(a, b) { return b ? (a / b - 1) * 100 : 0; }

// 每个战法的信号判定函数（输入：截断kline + quote + 市场上下文）
const SIGNAL = {
  'MOS三层框架': (k, q, ctx) => {
    const ind = TDX.computeIndicators(k); if (!ind) return false;
    const s = ind.summary;
    return (s.trendValue <= 40 && s.trendChange > 13) ||
      (s.shortAboveLong && s.macdGolden && s.trendValue < 90);
  },
  '筹码峰突破(近似)': (k, q, ctx) => {
    const cl = TACTICS.chipCluster(k, 40); if (!cl) return false;
    const last = k[k.length - 1];
    const prevVol = k.slice(-21, -1).reduce((a, b) => a + b.volume, 0) / 20;
    return last.close > cl.center * 1.02 && prevVol && last.volume / prevVol >= 1.2;
  },
  '超跌反弹': (k, q, ctx) => {
    if (k.length < 60) return false;
    const r20 = TACTICS.relativeStrength(k, 20), r60 = TACTICS.relativeStrength(k, 60);
    const r5v = k.slice(-5).reduce((a, b) => a + b.volume, 0) / 5;
    const p20v = k.slice(-25, -5).reduce((a, b) => a + b.volume, 0) / 20;
    return r60 > 8 && r20 < -6 && p20v && r5v / p20v > 1.05;
  },
  '强者恒强': (k, q, ctx) => {
    if (k.length < 60) return false;
    const r20 = TACTICS.relativeStrength(k, 20);
    const ind = TDX.computeIndicators(k);
    return r20 > 3 && ind && ind.summary.shortAboveLong;
  }
};

// 收集所有时点的基准收益
const baseline = { f5: [], f10: [], f20: [] };
for (let t = START; t <= END; t++) {
  stocks.forEach(s => {
    HOLD.forEach(h => {
      if (t + h < s.kline.length) baseline['f' + h].push(pct(s.kline[t + h].close, s.kline[t].close));
    });
  });
}
const baseAvg = {};
HOLD.forEach(h => { baseAvg['f' + h] = mean(baseline['f' + h]); });

// 逐战法验证
const results = {};
Object.keys(SIGNAL).forEach(name => {
  const sig = { f5: [], f10: [], f20: [] };
  let hitCount = 0;
  for (let t = START; t <= END; t++) {
    stocks.forEach(s => {
      const k = s.kline.slice(0, t + 1);
      const q = { price: k[t].close, changePct: pct(k[t].close, k[t - 1].close) };
      if (!SIGNAL[name](k, q, {})) return;
      hitCount++;
      HOLD.forEach(h => {
        if (t + h < s.kline.length) sig['f' + h].push(pct(s.kline[t + h].close, s.kline[t].close));
      });
    });
  }
  results[name] = {
    hitCount,
    metrics: {}
  };
  HOLD.forEach(h => {
    const v = sig['f' + h];
    if (!v.length) { results[name].metrics['f' + h] = null; return; }
    results[name].metrics['f' + h] = {
      n: v.length,
      avg: +mean(v).toFixed(3),
      median: +v.slice().sort((a, b) => a - b)[Math.floor(v.length / 2)].toFixed(3),
      winRate: +(v.filter(x => x > 0).length / v.length * 100).toFixed(1),
      baseline: +baseAvg['f' + h].toFixed(3),
      excess: +(mean(v) - baseAvg['f' + h]).toFixed(3)
    };
  });
});

const out = {
  meta: {
    generatedAt: new Date().toISOString(),
    universe: '主板小冰 ' + stocks.length + ' 只',
    window: stocks[0].kline[START].date + ' ~ ' + stocks[0].kline[END].date,
    decisionDays: END - START + 1,
    noLookAhead: true,
    note: '每个历史时点仅用当日及之前K线。战法信号用K线可得数据近似；无真实筹码/竞价/龙虎榜数据的战法未纳入自动验证。'
  },
  baseline: Object.fromEntries(HOLD.map(h => ['f' + h, +baseAvg['f' + h].toFixed(3)])),
  results,
  nonQuantified: (lib.tactics || []).filter(t => t.quantifiable === false)
    .map(t => ({ name: t.name, reason: t.limits, applicability: t.applicable }))
};

fs.writeFileSync(path.join(ROOT, 'data', 'tactics-validation.json'), JSON.stringify(out, null, 2), 'utf-8');

console.log('=== 战法有效性验证（真实历史数据，无前视）===');
console.log('窗口:', out.meta.window, '决策日', out.meta.decisionDays, '基准20日:', out.baseline.f20 + '%\n');
Object.keys(results).forEach(name => {
  const r = results[name];
  console.log(`【${name}】命中 ${r.hitCount} 次`);
  HOLD.forEach(h => {
    const m = r.metrics['f' + h];
    if (m) console.log(`  ${h}日: 平均 ${m.avg}% 中位 ${m.median}% 胜率 ${m.winRate}% 超额 ${m.excess > 0 ? '+' : ''}${m.excess} (n=${m.n})`);
  });
});
console.log('\n未纳入自动验证（数据不可得）:', out.nonQuantified.map(x => x.name).join('、'));
console.log('\n结果已写入 data/tactics-validation.json');
