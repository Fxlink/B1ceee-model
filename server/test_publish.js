/**
 * 复盘发布 · 生成质量与合规验证
 * 运行：node server/test_publish.js
 */
const fs = require('fs'); const vm = require('vm'); const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const sandbox = { console, Math, JSON, Number, String, Array, Object, Date, isNaN, isFinite, parseInt, parseFloat, RegExp };
sandbox.window = sandbox;
vm.createContext(sandbox);
['js/auction.js', 'js/cycle.js', 'js/compliance.js', 'js/wxtext.js']
  .forEach(f => vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), sandbox, { filename: f }));

const auc = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/_auction_sample.json'), 'utf8'));
const cycRaw = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/_cycle_sample.json'), 'utf8'));
sandbox.__auc = auc; sandbox.__cyc = cycRaw;

let fail = 0;
const check = (n, ok, extra) => { console.log((ok ? 'PASS' : 'FAIL'), n.padEnd(18), extra == null ? '' : extra); if (!ok) fail++; };

const out = vm.runInContext(`
  const r = AUCTION.build(__auc, { holdings: [] });
  const cyc = CYCLE.judgeCycle(__cyc.today, __cyc.history, {});
  const now = new Date(2026, 10, 24, 9, 25, 12);
  const art = WX.buildArticle(r, cyc, { now });
  const grp = WX.buildDaily(r, cyc, { now });
  const cycCash = Object.assign({}, cyc, { positionPct: 0, position: '0 成（空仓休息）' });
  const artCash = WX.buildArticle(r, cycCash, { now });
  const artNone = WX.buildArticle(null, cyc, { now });
  ({
    art: art.text, title: art.title, words: art.wordCount,
    grp: grp.text,
    artCash: artCash.text,
    artNone: artNone.text,
    chkArt: COMPLIANCE.check(art.text),
    chkGrp: COMPLIANCE.check(grp.text),
    chkBad: COMPLIANCE.check('这只票必涨，稳赚不赔，庄家已经进场，跟着我满仓干'),
    clean: COMPLIANCE.sanitize('这只票必涨，稳赚不赔，庄家已经进场，跟着我满仓干'),
    rules: COMPLIANCE.RULES.length,
    wordTotal: COMPLIANCE.RULES.reduce((n,x)=>n+x.words.length,0)
  })
`, sandbox);

console.log('===== 文章标题 =====');
console.log(out.title);
console.log('===== 文章正文（前 1800 字）=====');
console.log(out.art.slice(0, 1800));
console.log('...\n===== 合规检测 =====');

check('标题无夸张词', !/必涨|牛股|翻倍|暴涨|稳赚/.test(out.title), out.title);
check('文章含五段结构', ['一、', '二、', '三、'].every(k => out.art.includes(k)));
check('文章含风险提示', out.art.includes('不构成任何投资建议') && out.art.includes('不具备证券投资咨询'));
check('文章不写推荐', !/推荐买入|建议买入|目标价|买入评级/.test(out.art));
check('文章字数合理', out.words > 350 && out.words < 2000, out.words + ' 字');
check('文章无非法值', !/undefined|NaN|\[object/.test(out.art));
check('空仓阶段不列买点', out.artCash.includes('仓位归零') && !out.artCash.includes('观察点：能否'));
check('无数据有引导', out.artNone.includes('9:25') || out.artNone.includes('竞价数据'));

check('群消息本身合规', out.chkGrp.total === 0, '命中 ' + out.chkGrp.total + ' 处');
check('文章本身合规', out.chkArt.total === 0, '命中 ' + out.chkArt.total + ' 处');
check('能识别高危词', out.chkBad.total >= 4 && out.chkBad.level === 'high', out.chkBad.total + ' 处 / ' + out.chkBad.level);
check('能净化高危词', !/必涨|稳赚|庄家|满仓干/.test(out.clean), out.clean);
check('词库规模', out.wordTotal >= 30, out.wordTotal + ' 个词 / ' + out.rules + ' 类');

// 净化后应无 high 级命中
const after = vm.runInContext(`COMPLIANCE.check(${JSON.stringify(out.clean)})`, sandbox);
check('净化后无高危', after.level !== 'high', '剩余 ' + after.total + ' 处 / ' + after.level);

console.log(fail ? 'FAILED ' + fail : 'ALL_PUBLISH_PASSED');
process.exit(fail ? 1 : 0);
