/**
 * test_sell_stress.js —— 卖出链路压测 + 庄主/周期女王止损兜底（v2.3.23）
 *
 * 两件事：
 *  A. 兜底口径：教材卖点优先，兜底只在教材卖点没触发时生效
 *     - 庄主 -8%、女王 -5%（RISK_GUARD_PCT），小冰/龙行刺不套兜底
 *     - 当日买入受 T+1 约束，只提示不成交
 *  B. 压测：四本账 × 多只票，跑一段连续交易日，
 *     断言每笔仓位只平一次、现金/已平计数对得上、不留幽灵持仓、不出现 NaN
 */
const path = require('path');
const { settleLedger } = require(path.join(__dirname, 'auto_track_once.js'));

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? '  → ' + extra : '')); }
}

function mkLedger(acct, positions) {
  const one = (initial) => ({
    initial: initial, cash: initial, realized: 0, fees: 0, closed: 0, wins: 0,
    positions: positions.slice()
  });
  return {
    startDate: '20261201', feeModel: 'default',
    accounts: { xiaobing: one(100000), zhuangzhu: one(100000), zqnvwang: one(100000), lxs: one(100000) }
  };
}
function onlyOne(positions) {
  return { startDate: '20261201', feeModel: 'default', accounts: { [positions[0].strategy]: { initial: 100000, cash: 100000, realized: 0, fees: 0, closed: 0, wins: 0, positions: positions.slice() } } };
}
const pos = (o) => Object.assign({
  id: 'p1', strategy: 'zhuangzhu', code: '000001', name: '测试股',
  buyDate: '20261210', sellDate: '20261211', buyPrice: 10, qty: 100,
  buyFee: 5, buyDayLow: 9.5, weakDate: null, planStop: null
}, o || {});

console.log('== A1. 庄主：盘中跌破 -8% 兜底即卖（教材是收盘确认） ==');
{
  const led = onlyOne([pos({ strategy: 'zhuangzhu', buyPrice: 10, planStop: null })]);
  const out = settleLedger(led, { '000001': { price: 9.15, open: 10.2 } }, '20261211', 1005);
  const a = led.accounts.zhuangzhu;
  ok('卖 1 笔', out.filter(x => x.closePrice).length === 1, JSON.stringify(out));
  ok('成交价＝现价 9.15', out[0] && out[0].closePrice === 9.15, String(out[0] && out[0].closePrice));
  ok('原因写明风控兜底', out[0] && /风控止损/.test(out[0].reason || ''), out[0] && out[0].reason);
  ok('持仓清空', a.positions.length === 0);
}

console.log('== A2. 庄主：没到兜底线不卖，收盘破位才标记弱势 ==');
{
  const led = onlyOne([pos({ strategy: 'zhuangzhu', buyPrice: 10 })]);
  const out = settleLedger(led, { '000001': { price: 9.4, open: 10.2 } }, '20261211', 1005);
  ok('盘中不卖', led.accounts.zhuangzhu.positions.length === 1 && out.filter(x => x.closePrice).length === 0,
    JSON.stringify(out.map(x => x.closePrice)));
}

console.log('== A3. 庄主：收盘确认破买入日低点 → 记弱势，次日开盘走（兜底不抢这一步） ==');
{
  const led = onlyOne([pos({ strategy: 'zhuangzhu', buyPrice: 10, buyDayLow: 9.5 })]);
  const out1 = settleLedger(led, { '000001': { price: 9.45, open: 10.0 } }, '20261211', 1501);
  ok('标记弱势', out1.some(x => x.markedWeak === '20261211'), JSON.stringify(out1));
  ok('当天不成交', out1.filter(x => x.closePrice).length === 0);
  const out2 = settleLedger(led, { '000001': { price: 9.3, open: 9.4 } }, '20261211', 1502);
  ok('标记后同一天不重复卖', out2.filter(x => x.closePrice).length === 0, JSON.stringify(out2));
}

console.log('== A4. 周期女王：教材「破买入日最低价」优先于兜底 ==');
{
  const led = onlyOne([pos({ strategy: 'zqnvwang', buyPrice: 10, buyDayLow: 9.6, planStop: null })]);
  const out = settleLedger(led, { '000001': { price: 9.55, open: 10.1 } }, '20261211', 1010);
  ok('卖 1 笔', out.filter(x => x.closePrice).length === 1, JSON.stringify(out));
  ok('原因写「跌破买入日最低价」', out[0] && /买入日最低价/.test(out[0].reason || ''), out[0] && out[0].reason);
}

console.log('== A5. 周期女王：没有买入日低点参考时，-5% 兜底生效 ==');
{
  const led = onlyOne([pos({ strategy: 'zqnvwang', buyPrice: 10, buyDayLow: null, planStop: null })]);
  const out = settleLedger(led, { '000001': { price: 9.45, open: 10.1 } }, '20261211', 1010);
  ok('兜底卖 1 笔', out.filter(x => x.closePrice).length === 1, JSON.stringify(out));
  ok('原因写「风控止损 9.5」', out[0] && /风控止损 9.5/.test(out[0].reason || ''), out[0] && out[0].reason);
}

console.log('== A6. T+1：当日买入破兜底线只提示、不成交 ==');
{
  const led = onlyOne([pos({ strategy: 'zhuangzhu', buyDate: '20261211', sellDate: '20261212', buyPrice: 10 })]);
  const out = settleLedger(led, { '000001': { price: 8.9, open: 10 } }, '20261211', 1030);
  ok('不平仓', led.accounts.zhuangzhu.positions.length === 1 && out.filter(x => x.closePrice).length === 0,
    JSON.stringify(out.map(x => x.closePrice)));
  ok('给出 T+1 提示', out.some(x => x.t1Hold), JSON.stringify(out));
}

console.log('== A7. 小冰同学不套兜底：自带 planStop 才是唯一止损线 ==');
{
  const led = onlyOne([pos({ strategy: 'xiaobing', buyPrice: 10, planStop: 9.2 })]);
  const out = settleLedger(led, { '000001': { price: 9.4, open: 10 } }, '20261211', 1030);
  ok('未破 9.2 不卖', out.filter(x => x.closePrice).length === 0, JSON.stringify(out));
  const out2 = settleLedger(led, { '000001': { price: 9.19, open: 10 } }, '20261211', 1040);
  ok('破 9.2 即卖', out2.filter(x => x.closePrice).length === 1, JSON.stringify(out2));
}

console.log('== B1. 压测：四本账 240 笔仓位跑 20 个交易日，只平一次、账实相符 ==');
{
  const accs = ['xiaobing', 'zhuangzhu', 'zqnvwang', 'lxs'];
  const positions = [];
  const days = [];
  for (let i = 0; i < 20; i++) days.push('202612' + (i < 9 ? '0' + (i + 1) : (i + 1)));
  let n = 0;
  accs.forEach((strat, si) => {
    for (let j = 0; j < 60; j++) {
      const buyIdx = j % 15;                 // 分布在 15 个买入日
      const buyDate = days[buyIdx];
      const sellDate = days[Math.min(buyIdx + 1, days.length - 1)];
      n++;
      positions.push(pos({
        id: 'S' + n, strategy: strat, code: 'C' + String(n).padStart(3, '0'), name: '票' + n,
        buyDate: buyDate, sellDate: sellDate, buyPrice: 10 + (j % 7),
        qty: 100 * (1 + (j % 3)), buyFee: 5, buyDayLow: 9.4 + (j % 5) / 10,
        planStop: strat === 'xiaobing' ? 9.0 : (strat === 'lxs' ? 10 : null),
        stopPct: strat === 'lxs' ? 4 : null, weakDate: null
      }));
      if (si === 0) { /* 名额用满 */ }
    }
  });
  const led = mkLedger('xiaobing', positions);
  accs.forEach(k => {
    const total = positions.filter(p => p.strategy === k).length;
    led.accounts[k].positions = positions.filter(p => p.strategy === k);
    led.accounts[k].cash = 1000000 - total * 1000;   // 已经花出去的钱
  });
  const cashStart = accs.reduce((s, k) => s + led.accounts[k].cash, 0);

  const closedIds = {};
  let doubleSell = 0, nanHits = 0, cashBad = 0, cashDelta = 0, closedOnDay1 = 0;
  days.forEach((d, di) => {
    accs.forEach(k => {
      // 造行情：越往后越弱，制造止损、D2 收盘、破位各种路径
      const q = {};
      positions.filter(p => p.strategy === k).forEach((p, idx) => {
        const drift = 1 + ((di % 5) - 2) * 0.012 + (idx % 4) * 0.004;
        const px = +(p.buyPrice * drift).toFixed(2);
        q[p.code] = { price: px, open: +(px * 1.01).toFixed(2), low: +(Math.min(px, p.buyDayLow) * 0.995).toFixed(2) };
      });
      const before = led.accounts[k].cash;
      const out = settleLedger(led, q, d, 1501);
      out.filter(o => o.closePrice).forEach(o => {
        if (closedIds[o.id]) doubleSell++;
        closedIds[o.id] = 1;
        if (di === 0) closedOnDay1++;
        if (!isFinite(o.closePrice) || !isFinite(o.netPnl == null ? 0 : o.netPnl)) nanHits++;
        // 平仓现金流：卖出金额扣卖出费，必须等于这笔的现金增量
        cashDelta += o.amount - o.sellFee;
      });
      if (!isFinite(led.accounts[k].cash) || led.accounts[k].cash < before - 1e-6) cashBad++;
      if (!isFinite(led.accounts[k].realized)) cashBad++;
    });
  });

  const left = accs.reduce((s, k) => s + led.accounts[k].positions.length, 0);
  const closedTotal = accs.reduce((s, k) => s + led.accounts[k].closed, 0);
  const cashTotal = accs.reduce((s, k) => s + led.accounts[k].cash, 0);
  ok('总计 240 笔仓位', positions.length === 240, String(positions.length));
  ok('没有一笔被卖两次', doubleSell === 0, String(doubleSell));
  ok('没有 NaN 成交价/净盈亏', nanHits === 0, String(nanHits));
  ok('现金只增不减', cashBad === 0, String(cashBad));
  ok('已平计数 = 240（全部平掉）', closedTotal === 240 && left === 0, closedTotal + ' 笔 / 剩余 ' + left);
  ok('现金增量 = 各笔卖出净额之和', Math.abs((cashTotal - cashStart) - cashDelta) < 0.05,
    '实际 ' + (cashTotal - cashStart).toFixed(2) + ' vs 分笔 ' + cashDelta.toFixed(2));
  ok('第一天没有一把全平', closedOnDay1 < 240, String(closedOnDay1));
}

console.log('== B2. 压测：到期未结算补跑通道重复调用也不重复平 ==');
{
  const p1 = pos({ id: 'O1', strategy: 'zhuangzhu', buyDate: '20261201', sellDate: '20261202', buyPrice: 10 });
  const led = onlyOne([p1]);
  const cp = { '000001|20261202': 10.6 };
  const r1 = settleLedger(led, { '000001': { price: 10.2 } }, '20261210', 930, { overdueOnly: true, closePrices: cp });
  const r2 = settleLedger(led, { '000001': { price: 10.2 } }, '20261210', 935, { overdueOnly: true, closePrices: cp });
  ok('第一次补平', r1.filter(x => x.closePrice).length === 1, JSON.stringify(r1));
  ok('第二次不再平', r2.filter(x => x.closePrice).length === 0 && led.accounts.zhuangzhu.closed === 1,
    JSON.stringify(r2) + ' closed=' + led.accounts.zhuangzhu.closed);
}

console.log('\n  卖出链路 ' + pass + '/' + (pass + fail) + ' 通过');
if (fail) process.exitCode = 1;
