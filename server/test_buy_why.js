/**
 * v2.3.25 用例：买点口径「为什么买 / 为什么追板」
 * 要求（用户 2026-12-14）：每种教材买点都要能说清为什么买、为什么敢追板。
 */
const assert = require('assert');
const { whyFor } = require('../js/buy-why.js');

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + ' — ' + e.message); }
}

console.log('买点口径说明  v2.3.25');

t('小冰同学：说清买的是开盘溢价延续，并明确不追板', () => {
  const w = whyFor({ strategy: 'xiaobing' });
  assert.strictEqual(w.label, '小冰同学');
  assert.ok(/溢价|情绪/.test(w.why));
  assert.ok(/不追板/.test(w.whyBoard));
  assert.ok(/9:30/.test(w.whyEntry));
});
t('庄主（竞价弱转强）：说清预期差，并说清追的是超预期不是高度', () => {
  const w = whyFor({ strategy: 'zhuangzhu' });
  assert.ok(/弱转强|预期/.test(w.why));
  assert.ok(/超预期/.test(w.whyBoard));
  assert.ok(!/回封/.test(w.why));
});
t('庄主（开板回封）：理由切到「承接住抛压的二次确认」', () => {
  const w = whyFor({ strategy: 'zhuangzhu', openBreak: true });
  assert.ok(/抛压|二次确认/.test(w.why));
  assert.ok(/封不回去/.test(w.whyNot));
});
t('周期女王：只讲回踩洗礼，且明确不追板', () => {
  const w = whyFor({ strategy: 'zqnvwang' });
  assert.ok(/回踩|洗礼/.test(w.why));
  assert.ok(/不追板/.test(w.whyBoard));
  assert.ok(/没有回踩/.test(w.whyNot));
});
t('龙行刺（打板）：讲板位确认 + 2 进 3 兵家必争', () => {
  const w = whyFor({ strategy: 'lxs', buyMode: 'limit' });
  assert.ok(/板位确认/.test(w.why) || /埋点/.test(w.why));
  assert.ok(/2 进 3/.test(w.whyBoard));
  assert.ok(/加速再加速/.test(w.whyNot));
});
t('龙行刺（开板回封）：讲买三·回封＝分歧转一致，唯一承认的开板可买', () => {
  const w = whyFor({ strategy: 'lxs', openBreak: true });
  assert.ok(/回封/.test(w.why));
  assert.ok(/分歧转一致/.test(w.why));
  assert.ok(/4%/.test(w.whyEntry));
});
t('unknown 策略不抛错，返回空口径而非崩', () => {
  const w = whyFor({ strategy: 'nobody' });
  assert.strictEqual(typeof w.why, 'string');
  assert.strictEqual(w.whyBoard, '');
});
t('空对象安全', () => {
  const w = whyFor({});
  assert.strictEqual(typeof w.why, 'string');
});
t('前端与后端共用同一份口径真源（index.html 引入 js/buy-why.js）', () => {
  const fs = require('fs');
  const root = require('path').join(__dirname, '..');
  const html = fs.readFileSync(require('path').join(root, 'index.html'), 'utf8');
  assert.ok(/js\/buy-why\.js/.test(html), 'index.html 未引入 buy-why.js');
  const app = fs.readFileSync(require('path').join(root, 'js/app.js'), 'utf8');
  assert.ok(/auctionWhyBlocks/.test(app), '竞价卡片未接入口径说明');
  assert.ok(/为什么买/.test(app), '前端未渲染「为什么买」');
});
t('服务端不再保留重复的 buy_why.js（单一真源）', () => {
  const fs = require('fs');
  assert.ok(!fs.existsSync(require('path').join(__dirname, 'buy_why.js')));
});

console.log('\n通过 ' + pass + ' / ' + (pass + fail));process.exit(fail ? 1 : 0);
