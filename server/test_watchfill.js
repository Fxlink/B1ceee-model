/**
 * 自选股补数据验证：把 /api/watchdata 的结果塞进快照，确认能出分析。
 * 对应问题："通达信自选有这些，工作台只显示 2 只"。
 * 运行：node server/test_watchfill.js
 */
const fs = require('fs'); const vm = require('vm'); const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const sandbox = { console, Math, JSON, Number, String, Array, Object, Date, isNaN, isFinite, parseInt, parseFloat };
sandbox.window = sandbox; vm.createContext(sandbox);
['js/indicators.js', 'js/engine.js'].forEach(f =>
  vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), sandbox, { filename: f }));

const snap = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/market-snapshot.json'), 'utf8'));
const wd = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/_watchdata_sample.json'), 'utf8'));
sandbox.__snap = snap; sandbox.__wd = wd;

const out = vm.runInContext(`
  const stocks = __snap.stocks.slice();
  (__wd.stocks || []).forEach(s => {
    const q = s.quote || {};
    stocks.push({
      code: s.code, name: s.name, setcode: s.setcode, sector: s.sector || '未分类',
      quote: { price: q.price, changePct: q.changePct, preClose: q.preClose, open: q.open,
        high: q.high, low: q.low, volume: q.volume, amount: q.amount,
        turnoverRate: q.turnoverRate, floatMv: q.floatMv, totalMv: q.totalMv,
        volumeRatio: q.volumeRatio, pe: q.pe, pb: q.pb },
      kline: s.kline, fundFlow: null, extra: true
    });
  });
  const snap2 = Object.assign({}, __snap, { stocks });
  const ctx = ENGINE.analyzeMarket(snap2);
  const list = stocks.filter(s => s.kline && s.kline.length >= 30)
    .map(s => ENGINE.analyzeStock(s, ctx));
  ({ total: stocks.length, analyzed: list.length,
     rows: list.filter(a => ['603528','003021'].includes(a.code))
       .map(a => ({ code: a.code, name: a.name, score: a.score, price: a.price, chg: a.changePct, sig: a.signals.length })) });
`, sandbox);

console.log('快照小冰数', out.total, '可分析', out.analyzed);
let fail = 0;
out.rows.forEach(r => {
  const ok = r.score != null && isFinite(r.score) && r.price > 0 && r.chg != null;
  console.log((ok ? 'PASS' : 'FAIL'), r.code, r.name, 'score=' + r.score, 'price=' + r.price, 'chg=' + r.chg + '%');
  if (!ok) fail++;
});
if (out.rows.length !== 2) { console.log('FAIL 补入的小冰未出现在分析结果中'); fail++; }
console.log(fail ? ('FAILED ' + fail) : 'ALL_WATCHFILL_PASSED');
