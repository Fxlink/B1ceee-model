/**
 * 微信群文案生成验证
 * 运行：node server/test_wx.js
 */
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const sandbox = { console, Math, JSON, Number, String, Array, Object, Date, isNaN, isFinite, parseInt, parseFloat, RegExp };
sandbox.window = sandbox;
vm.createContext(sandbox);
// 同沙箱加载：textbook/board 必须在 auction 之前，且沙箱里不能有 `module`
['js/textbook.js', 'js/board.js', 'js/policy230.js', 'js/auction.js', 'js/plain.js', 'js/cycle.js', 'js/wxtext.js'].forEach(f =>
  vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), sandbox, { filename: f }));

const auc = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/_auction_sample.json'), 'utf8'));
const cycRaw = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/_cycle_sample.json'), 'utf8'));

sandbox.__auc = auc;
sandbox.__cyc = cycRaw;

/**
 * 合成一份「有可买票」的样本。
 * 真实样本（2026-11-30）里主板票的高开全部避开 3%~5% 区间，当日本来就无票可买，
 * 无法覆盖「有票时文案长什么样」这条路径。合成样本固定用主板代码 + 合规高开。
 */
const aucWithBuy = JSON.parse(JSON.stringify(auc));
{
  const d = aucWithBuy.data || aucWithBuy;
  const base = (d.items || [])[0] || {};
  d.items = [{
    code: '600123', name: '合成主板票', sector: '测试板块', sectorCount: 6,
    preClose: 10, aucPrice: 10.4, gap: 4, limitUp: 11, limitDown: 9,
    aucAmt: 60000000, amRatio: 8, aucTurn: 1.5, bidRatio: 12,
    floatMv: 6e9, amount: 1.2e9, turnover: 12,
    ystatus: 'limit_up', lbc: 2, sealFund: 3e8, breakCount: 0,
    firstTime: '09:35:00', quoteTime: (d.baseDate || '20261130') + '092500',
  }];
  d.sectorRank = [{ name: '测试板块', count: 6 }];
}
sandbox.__aucWithBuy = aucWithBuy;

let fail = 0;
function check(name, cond, extra) {
  if (cond) console.log('PASS ' + name);
  else { console.log('FAIL ' + name + (extra ? ' :: ' + extra : '')); fail++; }
}

const out = vm.runInContext(`
  // ① 有可买票的合成样本：验证「能买」路径的文案完整
  const rBuy = AUCTION.build(__aucWithBuy, { holdings: [] });
  const cyc = CYCLE.judgeCycle(__cyc.today, __cyc.history, {});
  const full = WX.buildDaily(rBuy, cyc, { now: new Date(2026, 10, 24, 9, 25, 12) });
  const brief = WX.buildBrief(rBuy, cyc, { now: new Date(2026, 10, 24, 9, 25, 12) });
  const noData = WX.buildDaily(null, cyc, {});
  // 空仓阶段：把仓位强制为 0 的假 cycle
  const cycCash = Object.assign({}, cyc, { positionPct: 0, position: '0 成（空仓休息）' });
  const cash = WX.buildDaily(rBuy, cycCash, { now: new Date(2026, 10, 24, 9, 25, 12) });
  ({
    text: full.text, brief: brief, stamp: full.stamp, title: full.title,
    canOpen: full.canOpen, pickCount: full.pickCount,
    noData: noData.text, cash: cash.text, cashCanOpen: cash.canOpen,
    cycName: cyc.name, cycPct: cyc.positionPct,
    firstPick: (rBuy.picks[0] || {}).name, total: rBuy.meta.total,

    // ② 真实样本：当天主板票高开全部避开 3%~5%，本来就没有可买票
    rReal: (function () {
      const r = AUCTION.build(__auc, { holdings: [] });
      const t = WX.buildDaily(r, cyc, { now: new Date(2026, 10, 24, 9, 25, 12) });
      return { text: t.text, buyable: r.all.filter(x => x.buyable).length, picks: r.picks.length };
    })()
  })
`, sandbox);

console.log('--- 生成结果 ---');
console.log('阶段:', out.cycName, '仓位%:', out.cycPct, '| 候选:', out.pickCount, '| 标题:', out.title);
console.log('-----------------');
console.log(out.text);
console.log('-----------------');

check('文案含小冰池日期', /月\d+日/.test(out.text));
check('文案含阶段', out.text.includes(String(out.cycName).replace(/（.*?）/g, '')));
check('文案无 undefined', !/undefined/.test(out.text));
check('文案无 NaN', !/NaN/.test(out.text));
check('文案无 [object', !/\[object/.test(out.text));
check('文案含免责声明', out.text.includes('不构成投资建议'));
check('文案长度适中(<=600字)', out.text.length <= 600, 'len=' + out.text.length);
check('含候选区块或明确不出手', /今天能买|今天没有能买的|今天不买|没有可下手/.test(out.text));
check('时间戳格式', /^\d{2}:\d{2}:\d{2}$/.test(out.stamp));
check('精简版比全文短', out.brief.length < out.text.length, out.brief.length + ' vs ' + out.text.length);
check('无数据时有引导语', out.noData.includes('9:25') && out.noData.includes('取当日竞价数据'));
check('空仓阶段不写候选买入', out.cash.includes('今天不买'));
check('空仓阶段 canOpen=false', out.cashCanOpen === false);

// 大白话口径：群里的文案必须是「9:30 开盘后按什么价买、买几手、亏多少走」
check('说了 9:30 开盘后买', /9:30/.test(out.text), out.text.slice(0, 240));
check('不再说 9:24 挂单', !/9:24/.test(out.text));
check('说了买几手', /手/.test(out.text));
check('说了最多亏多少钱', /最多亏|亏\d|（亏/.test(out.text), out.text.slice(0, 200));
check('没写"仓位 ≤"这类术语', !/仓位\s*≤/.test(out.text));

// ── 无票时必须正确降级（2026-12-01 主板过滤后新增）────────────────────
// 真实样本当天主板票高开全部避开 3%~5% 区间，本来就没有可买票，
// 这时文案必须明说「今天没有能买的」，不能编出一只票来。
check('无票时明确说今天没有能买的',
  /今天没有能买的|没有可下手|今天不买/.test(out.rReal.text),
  out.rReal.text.slice(0, 160));
check('无票时不给买入手数建议',
  !/买\s*\d+(\.\d+)?\s*手/.test(out.rReal.text),
  out.rReal.text.slice(0, 200));
check('无票时 picks 为空或全不可买',
  out.rReal.buyable === 0, '可买 ' + out.rReal.buyable + ' 只');
check('无票文案同样无 undefined/NaN',
  !/undefined|NaN/.test(out.rReal.text), out.rReal.text.slice(0, 160));

console.log('--- 精简版 ---');
console.log(out.brief);
console.log('-----------------');
console.log(fail ? 'FAILED ' + fail : 'ALL_WX_PASSED');
process.exit(fail ? 1 : 0);
