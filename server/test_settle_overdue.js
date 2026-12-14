/**
 * test_settle_overdue.js —— 结算补跑通道单测
 * 背景：四人账本的卖点大多是「D2 收盘卖」，只有 hm>=1500 才成立。
 * 线上采集器只在早盘跑，收盘那段漏了，于是小冰 8 笔、庄主 12 笔从 12-03 一直挂着。
 * 口径（用户 2026-12-12 拍板）：到期未结算的仓位，按【卖出日收盘价】补平；
 * 拿不到卖出日收盘价就保持挂单，绝不编价、绝不拿今天的现价顶替。
 */
const path = require('path');
const { settleLedger } = require(path.join(__dirname, 'auto_track_once.js'));

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? '  → ' + extra : '')); }
}

function mkLedger(positions) {
  return {
    startDate: '20261203',
    feeModel: 'default',
    accounts: {
      zhuangzhu: {
        initial: 100000, cash: 1000, realized: 0, fees: 0, closed: 0, wins: 0,
        positions: positions.slice()
      }
    }
  };
}
const pos = (o) => Object.assign({
  id: 'p1', strategy: 'zhuangzhu', code: '000001', name: '测试股',
  buyDate: '20261203', sellDate: '20261204', buyPrice: 10, qty: 100,
  buyFee: 5, buyDayLow: 9.5, weakDate: null
}, o || {});

console.log('== 1. 到期未结算的仓位按卖出日收盘价补平 ==');
{
  const led = mkLedger([pos()]);
  const cp = { '000001|20261204': 10.8 };
  const out = settleLedger(led, { '000001': { price: 11, open: 10.5 } }, '20261211', 930,
    { overdueOnly: true, closePrices: cp });
  const a = led.accounts.zhuangzhu;
  ok('平掉 1 笔', out.filter(x => x.closePrice).length === 1, JSON.stringify(out));
  ok('持仓清空', a.positions.length === 0);
  ok('已平计数 +1', a.closed === 1);
  ok('现金回补（>1000）', a.cash > 1000, String(a.cash));
  ok('成交价取卖出日收盘价 10.8', out[0] && out[0].closePrice === 10.8, String(out[0] && out[0].closePrice));
  ok('不再用开盘价 10.5', out[0] && out[0].closePrice !== 10.5);
  ok('原因里写明按卖出日收盘价', out[0] && /卖出日收盘价/.test(out[0].reason || ''), out[0] && out[0].reason);
}

console.log('== 2. 缺收盘价时不编价，仓位继续挂着 ==');
{
  const led = mkLedger([pos()]);
  const out = settleLedger(led, { '000001': { price: 11, open: 10.5 } }, '20261211', 930,
    { overdueOnly: true, closePrices: {} });
  ok('不平仓', out.filter(x => x.closePrice).length === 0);
  ok('标记待补收盘价', out.length === 1 && out[0].pendingClose === '000001|20261204', JSON.stringify(out));
  ok('持仓仍在', led.accounts.zhuangzhu.positions.length === 1);
}

console.log('== 3. 未到卖出日的不动 ==');
{
  const led = mkLedger([pos({ sellDate: '20261211' })]);
  const out = settleLedger(led, { '000001': { price: 11, open: 10.5 } }, '20261211', 930,
    { overdueOnly: true, closePrices: { '000001|20261211': 10.9 } });
  ok('不平仓', out.filter(x => x.closePrice).length === 0);
  ok('持仓仍在', led.accounts.zhuangzhu.positions.length === 1);
}

console.log('== 4. 正常通道不受影响（买入当日不平） ==');
{
  const led = mkLedger([pos({ buyDate: '20261211', sellDate: '20261212' })]);
  const out = settleLedger(led, { '000001': { price: 11, open: 10.5 } }, '20261211', 1501);
  ok('当日买入不平仓', out.filter(x => x.closePrice).length === 0);
}

console.log('== 5. 正常通道在 15:00 后按 D2 收盘卖（用当日现价） ==');
{
  const led = mkLedger([pos({ buyDate: '20261210', sellDate: '20261211' })]);
  const out = settleLedger(led, { '000001': { price: 11, open: 10.5 } }, '20261211', 1501);
  ok('平掉 1 笔', out.filter(x => x.closePrice).length === 1, JSON.stringify(out));
  ok('成交价取现价', out[0] && out[0].closePrice === 11, String(out[0] && out[0].closePrice));
}

console.log('== 6. 每日补跑通道（sameDayOnly）不碰陈旧仓位 ==');
{
  const led = mkLedger([pos()]);
  const out = settleLedger(led, { '000001': { price: 11, open: 10.5 } }, '20261211', 1501,
    { sameDayOnly: true });
  ok('卖出日 ≠ 今天时不平仓', out.filter(x => x.closePrice).length === 0, JSON.stringify(out));
  ok('持仓仍在', led.accounts.zhuangzhu.positions.length === 1);
}

console.log('== 7. 每日补跑通道照常结掉"今天到期"的仓位 ==');
{
  const led = mkLedger([pos({ buyDate: '20261210', sellDate: '20261211' })]);
  const out = settleLedger(led, { '000001': { price: 11, open: 10.5 } }, '20261211', 1501,
    { sameDayOnly: true });
  ok('平掉 1 笔', out.filter(x => x.closePrice).length === 1, JSON.stringify(out));
  ok('成交价取当日现价 11', out[0] && out[0].closePrice === 11);
}

console.log('== 8. T+1：龙行刺当日买入触及 4% 止损，也不许当日卖 ==');
{
  const led = mkLedger([pos({
    id: 'l1', strategy: 'lxs', code: '603929', name: '亚翔集成',
    buyDate: '20261210', sellDate: '20261211', buyPrice: 25, planStop: 24
  })]);
  const out = settleLedger(led, { '603929': { price: 23.8, open: 25 } }, '20261210', 1000);
  ok('不当日平仓', out.filter(x => x.closePrice).length === 0, JSON.stringify(out));
  ok('标记 T+1 锁定', out.some(x => x.t1Hold === '20261210'), JSON.stringify(out));
  ok('持仓仍在', led.accounts.zhuangzhu.positions.length === 1);
}

console.log('== 9. T+1：次日开盘按止损口径正常卖出 ==');
{
  const led = mkLedger([pos({
    id: 'l2', strategy: 'lxs', code: '603929', name: '亚翔集成',
    buyDate: '20261210', sellDate: '20261211', buyPrice: 25, planStop: 24
  })]);
  // 次日现价 24.6 未再破止损 → 走「次日开盘无条件走」，按次日开盘价 24.2 成交
  const out = settleLedger(led, { '603929': { price: 24.6, open: 24.2 } }, '20261211', 935);
  ok('次日开盘卖出 1 笔', out.filter(x => x.closePrice).length === 1, JSON.stringify(out));
  ok('按次开盘价成交', out[0] && out[0].closePrice === 24.2, String(out[0] && out[0].closePrice));
  ok('持仓清空', led.accounts.zhuangzhu.positions.length === 0);
}

console.log('== 10. 小冰同学：次日盘中现价跌破 planStop 即刻卖出（不等收盘） ==');
{
  const led = mkLedger([pos({
    id: 'x1', strategy: 'xiaobing', code: '002017', name: '东信和平',
    buyDate: '20261210', sellDate: '20261211', buyPrice: 16.55, planStop: 16.01
  })]);
  const out = settleLedger(led, { '002017': { price: 15.99, open: 17.07, low: 15.99 } }, '20261211', 1030);
  ok('盘中即卖出 1 笔', out.filter(x => x.closePrice).length === 1, JSON.stringify(out));
  ok('成交价取现价 15.99（不编价）', out[0] && out[0].closePrice === 15.99, String(out[0] && out[0].closePrice));
  ok('原因写明盘中跌破计划止损', out[0] && /盘中跌破计划止损/.test(out[0].reason || ''), out[0] && out[0].reason);
  ok('持仓清空', led.accounts.zhuangzhu.positions.length === 0);
}

console.log('== 11. 小冰同学：当日买入即破止损 → T+1 只提示，不平仓 ==');
{
  const led = mkLedger([pos({
    id: 'x2', strategy: 'xiaobing', code: '002017', name: '东信和平',
    buyDate: '20261211', sellDate: '20261212', buyPrice: 16.55, planStop: 16.01
  })]);
  const out = settleLedger(led, { '002017': { price: 15.9, open: 16.55, low: 15.9 } }, '20261211', 1030);
  ok('不当日平仓', out.filter(x => x.closePrice).length === 0, JSON.stringify(out));
  ok('标记 T+1 锁定并写明次日执行', out.some(x => x.t1Hold === '20261211'), JSON.stringify(out));
  ok('持仓仍在', led.accounts.zhuangzhu.positions.length === 1);
}

console.log('== 12. 小冰同学：现价在止损上方 → 不拿当日最低价兜底（严格现价口径） ==');
{
  const led = mkLedger([pos({
    id: 'x3', strategy: 'xiaobing', code: '002017', name: '东信和平',
    buyDate: '20261210', sellDate: '20261211', buyPrice: 16.55, planStop: 16.01
  })]);
  // 当日最低 15.99 破过止损，但现价已回到 16.41 → 按用户口径不卖，等 15:00 收盘卖
  const out = settleLedger(led, { '002017': { price: 16.41, open: 17.07, low: 15.99 } }, '20261211', 1100);
  ok('盘中不卖', out.filter(x => x.closePrice).length === 0, JSON.stringify(out));
  ok('持仓仍在', led.accounts.zhuangzhu.positions.length === 1);
}

console.log('== 13. 小冰同学：没破止损时，15:00 后仍按 D2 收盘卖 ==');
{
  const led = mkLedger([pos({
    id: 'x4', strategy: 'xiaobing', code: '002017', name: '东信和平',
    buyDate: '20261210', sellDate: '20261211', buyPrice: 16.55, planStop: 16.01
  })]);
  const out = settleLedger(led, { '002017': { price: 16.41, open: 17.07, low: 15.99 } }, '20261211', 1501);
  ok('收盘卖 1 笔', out.filter(x => x.closePrice).length === 1, JSON.stringify(out));
  ok('原因仍是 D2 收盘卖', out[0] && /D2 收盘卖/.test(out[0].reason || ''), out[0] && out[0].reason);
}

console.log('== 14. 其他三人口径不变（庄主仍走次日开盘，不因新增止损被改） ==');
{
  const led = mkLedger([pos({ strategy: 'zhuangzhu', weakDate: '20261210', buyDate: '20261209', sellDate: '20261211' })]);
  const out = settleLedger(led, { '000001': { price: 9.2, open: 9.6, low: 9.1 } }, '20261211', 940);
  ok('按次日开盘价卖出', out.filter(x => x.closePrice).length === 1 && out[0].closePrice === 9.6,
    JSON.stringify(out));
}

console.log('\n===== ' + pass + ' 通过 / ' + fail + ' 失败 =====');
process.exitCode = fail ? 1 : 0;
