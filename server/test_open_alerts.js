/**
 * 一字/封板票「开板 → 回封」提醒回归测试（v2.3.23）
 * 口径：现价 < 涨停价 - 0.005 判开板；回到涨停价判回封；同票同事件一天只记一条。
 */
const assert = require('assert');
const { applyOpenAlerts } = require('./auto_track_once.js');

const DATE = '20261214';
const NOW = '2026-12-14T02:35:00.000Z';
let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + ' → ' + e.message); }
}
const item = (code, name, limitUp, lbc, oneWord) => ({ code, name, limitUp, lbc, oneWord: oneWord !== false });
const mk = () => ({ date: DATE, updatedAt: null, records: [], alerts: [] });

// 1. 一字票封死不动：不产生任何提醒
t('封死涨停不提醒', () => {
  const s = mk();
  const n = applyOpenAlerts(s, [item('000721', '西安饮食', 10.05, 6)], { '000721': { price: 10.05 } }, DATE, '09:40:00', NOW);
  assert.strictEqual(n, 0);
  assert.strictEqual(s.alerts.length, 0);
});

// 2. 跌破涨停价：记一条 open，字段齐全
t('开板记一条', () => {
  const s = mk();
  const n = applyOpenAlerts(s, [item('000721', '西安饮食', 10.05, 6)], { '000721': { price: 9.8 } }, DATE, '09:52:11', NOW);
  assert.strictEqual(n, 1);
  const a = s.alerts[0];
  assert.strictEqual(a.type, 'open');
  assert.strictEqual(a.code, '000721');
  assert.strictEqual(a.name, '西安饮食');
  assert.strictEqual(a.price, 9.8);
  assert.strictEqual(a.limitUp, 10.05);
  assert.strictEqual(a.lbc, 6);
  assert.strictEqual(a.at, '09:52:11');
  assert.strictEqual(a.ts, DATE + ' 09:52:11');
  assert.strictEqual(a.id, DATE + '|open|000721');
});

// 3. 同一分钟反复跑：不重复记
t('开板不重复', () => {
  const s = mk();
  for (let i = 0; i < 5; i++) {
    applyOpenAlerts(s, [item('000721', '西安饮食', 10.05, 6)], { '000721': { price: 9.7 } }, DATE, '09:53:00', NOW);
  }
  assert.strictEqual(s.alerts.length, 1);
});

// 4. 回到涨停价：补一条 reseal
t('回封记一条', () => {
  const s = mk();
  applyOpenAlerts(s, [item('000721', '西安饮食', 10.05, 6)], { '000721': { price: 9.7 } }, DATE, '09:53:00', NOW);
  const n = applyOpenAlerts(s, [item('000721', '西安饮食', 10.05, 6)], { '000721': { price: 10.05 } }, DATE, '10:06:30', NOW);
  assert.strictEqual(n, 1);
  assert.strictEqual(s.alerts.length, 2);
  assert.strictEqual(s.alerts[1].type, 'reseal');
  assert.strictEqual(s.alerts[1].at, '10:06:30');
  const n2 = applyOpenAlerts(s, [item('000721', '西安饮食', 10.05, 6)], { '000721': { price: 10.05 } }, DATE, '10:07:00', NOW);
  assert.strictEqual(n2, 0, '回封也只记一次');
});

// 5. 从没开过板就直接封着：不能凭空造回封
t('未开板不记回封', () => {
  const s = mk();
  const n = applyOpenAlerts(s, [item('600797', '浙大网新', 12.1, 3)], { '600797': { price: 12.1 } }, DATE, '10:00:00', NOW);
  assert.strictEqual(n, 0);
});

// 6. 报价缺失 / 涨停价缺失：跳过，不猜
t('缺报价跳过', () => {
  const s = mk();
  assert.strictEqual(applyOpenAlerts(s, [item('000818', '航锦科技', 11.35, 2)], {}, DATE, '10:00:00', NOW), 0);
  assert.strictEqual(applyOpenAlerts(s, [item('000818', '航锦科技', null, 2)], { '000818': { price: 10.5 } }, DATE, '10:00:00', NOW), 0);
  assert.strictEqual(s.alerts.length, 0);
});

// 7. 非一字票（正常可买）不进提醒通道
t('非一字票不动', () => {
  const s = mk();
  const n = applyOpenAlerts(s, [item('002017', '东信和平', 17.5, 1, false)], { '002017': { price: 16.4 } }, DATE, '10:00:00', NOW);
  assert.strictEqual(n, 0);
});

// 8. 同一天多只票同时开板：各记一条
t('多票各记一条', () => {
  const s = mk();
  const list = [item('000721', '西安饮食', 10.05, 6), item('600571', '信雅达', 9.9, 2)];
  const n = applyOpenAlerts(s, list, { '000721': { price: 9.9 }, '600571': { price: 9.7 } }, DATE, '10:12:00', NOW);
  assert.strictEqual(n, 2);
  assert.deepStrictEqual(s.alerts.map(a => a.code).sort(), ['000721', '600571']);
  assert.ok(s.updatedAlertsAt, '应写 updatedAlertsAt');
});

// 9. 账本里没有 alerts 字段时自动补上（老账本兼容）
t('老账本自动补 alerts', () => {
  const s = { date: DATE, updatedAt: null, records: [] };
  applyOpenAlerts(s, [item('001259', '利仁科技', 40.27, 1)], { '001259': { price: 38.5 } }, DATE, '10:20:00', NOW);
  assert.ok(Array.isArray(s.alerts) && s.alerts.length === 1);
});

// 10. 涨停价用快照兜底：a.limitUp 缺失时读 quotes 里的 limitUp
t('涨停价兜底取行情字段', () => {
  const s = mk();
  const n = applyOpenAlerts(s, [item('001259', '利仁科技', null, 1)], { '001259': { price: 39.0, limitUp: 40.27 } }, DATE, '10:20:00', NOW);
  assert.strictEqual(n, 1);
  assert.strictEqual(s.alerts[0].limitUp, 40.27);
});

console.log('\n  开板提醒 ' + pass + '/' + (pass + fail) + ' 通过');
if (fail) process.exitCode = 1;
