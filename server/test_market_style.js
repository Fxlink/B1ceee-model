const assert = require('assert');
const S = require('../js/market_style.js');

function c(obj) { return S.classify(obj); }

// 1) 强市 + 有主线 → attack / base / allow
const strong = c({
  sentiment: { limitUp: 95, broken: 22, brokenRate: 18.8, maxBoards: 6, multiBoards: 15 },
  direction: { ok: true, sector: '算力', count: 4, text: '算力 4 只' },
  cycle: { phase: 'confirm', positionPct: 70 },
  history: [{ date: '20261201', limitUp: 88, maxBoards: 6, brokenRate: 20 },
            { date: '20261202', limitUp: 92, maxBoards: 6, brokenRate: 19 },
            { date: '20261203', limitUp: 90, maxBoards: 5, brokenRate: 21 }],
  date: '20261204'
});
assert.equal(strong.state, 'attack');
assert.equal(strong.mode, 'base');
assert.equal(strong.allowXiaobing, true);
assert.equal(strong.positionCap, 70);

// 2) 强市但无方向 → 降为 split / strict
const noDir = c({
  sentiment: { limitUp: 95, broken: 22, brokenRate: 18.8, maxBoards: 6, multiBoards: 15 },
  direction: { ok: false, sector: null, count: 0, text: '无方向' },
  cycle: { phase: 'confirm', positionPct: 70 },
  history: [],
  date: '20261204'
});
assert.equal(noDir.state, 'split');
assert.equal(noDir.mode, 'strict');
assert.equal(noDir.allowXiaobing, true);

// 3) 温度不够 → retreat / none
const weak = c({
  sentiment: { limitUp: 38, broken: 25, brokenRate: 39.7, maxBoards: 3, multiBoards: 4 },
  direction: { ok: false, count: 0 },
  cycle: { phase: 'yunhua', positionPct: 30 },
  history: [],
  date: '20261204'
});
assert.equal(weak.state, 'retreat');
assert.equal(weak.mode, 'none');
assert.equal(weak.allowXiaobing, false);
assert.equal(weak.positionCap, 0);

// 4) 周期退潮优先覆盖 → retreat
const cycleRetreat = c({
  sentiment: { limitUp: 120, broken: 10, brokenRate: 7.7, maxBoards: 8, multiBoards: 30 },
  direction: { ok: true, sector: '机器人', count: 5 },
  cycle: { phase: 'retreat', positionPct: 0 },
  history: [],
  date: '20261204'
});
assert.equal(cycleRetreat.state, 'retreat');
assert.equal(cycleRetreat.positionCap, 0);

// 5) 风格切换：涨停骤降 + 最高板骤降 → switch / none
const switchState = c({
  sentiment: { limitUp: 50, broken: 30, brokenRate: 37.5, maxBoards: 4, multiBoards: 5 },
  direction: { ok: true, sector: '算力', count: 2 },
  cycle: { phase: 'yunhua', positionPct: 30 },
  history: [{ date: '20261201', limitUp: 100, maxBoards: 6, brokenRate: 18 },
            { date: '20261202', limitUp: 98, maxBoards: 6, brokenRate: 17 },
            { date: '20261203', limitUp: 95, maxBoards: 6, brokenRate: 19 }],
  date: '20261204'
});
assert.equal(switchState.state, 'switch');
assert.equal(switchState.allowXiaobing, false);

// 6) 弱市候选（影子）：中温中高
const mid = c({
  sentiment: { limitUp: 55, broken: 10, brokenRate: 15.4, maxBoards: 5, multiBoards: 10 },
  direction: { ok: true, sector: '算力', count: 3 },
  cycle: { phase: 'yunhua', positionPct: 30 },
  history: [],
  date: '20261204'
});
assert.equal(mid.tempBand.pass, true);
assert.equal(mid.tempBand.tier, 'observe');
assert.equal(mid.tempBand.verified, false);
assert.equal(switchState.tempBand.pass, true);
assert.equal(strong.tempBand.pass, false);
assert.equal(weak.tempBand.pass, false);
const mid6 = c({
  sentiment: { limitUp: 55, broken: 10, brokenRate: 15.4, maxBoards: 6, multiBoards: 12 },
  direction: { ok: true, sector: '算力', count: 3 },
  cycle: { phase: 'yunhua', positionPct: 30 },
  history: [],
  date: '20261204'
});
assert.equal(mid6.tempBand.pass, false);

// 7) 个股闸门
assert.equal(S.gateItem({ expectation: { key: 'under', text: '不及预期' } }, strong).pass, false);
assert.equal(S.gateItem({ expectation: { key: 'over', text: '超预期' }, sector: '算力' }, strong).pass, true);
assert.equal(S.gateItem({ expectation: { key: 'over', text: '超预期' }, sector: '机器人' }, strong).pass, false);
assert.equal(S.gateItem({ expectation: { key: 'over', text: '超预期' }, sector: '算力' }, weak).pass, false);
assert.equal(S.gateItem({ expectation: { key: 'over', text: '超预期' }, sector: '算力', floatMvYi: 45 }, strong).pass, false);
assert.equal(S.gateItem({ expectation: { key: 'over', text: '超预期' }, floatMvYi: 55 }, noDir).pass, false);
assert.equal(S.gateItem({ expectation: { key: 'over', text: '超预期' }, floatMvYi: 65 }, noDir).pass, true);

console.log('market_style tests passed');
console.log(JSON.stringify({
  strong: { state: strong.state, mode: strong.mode, cap: strong.positionCap },
  noDir: { state: noDir.state, mode: noDir.mode },
  weak: { state: weak.state, mode: weak.mode },
  switch: { state: switchState.state, signals: switchState.change.signals }
}, null, 2));
