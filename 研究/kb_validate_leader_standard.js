// 龙头六条硬标准中「可算的 4 条」逐条验证（价<15 元、K线干净、主流题材 无字段，跳过）
// 只读 data/kb-samples.json，不改引擎、不进评分
const fs = require('fs');
const path = require('path');
const S = require(path.join(__dirname, '..', 'data', 'kb-samples.json'));
const rows = Array.isArray(S) ? S : (S.samples || S.rows || []);
const base = rows.filter(r => r.main && !r.st && r.buyable);

const stat = (arr) => {
  const n = arr.length;
  if (!n) return { n: 0, mean: null, win: null, t: null };
  const rets = arr.map(r => r.ret);
  const mean = rets.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, n - 1));
  const win = arr.filter(r => r.ret > 0).length / n * 100;
  const t = n > 1 ? mean / (sd / Math.sqrt(n)) : null;
  return { n, mean: +mean.toFixed(3), win: +win.toFixed(1), t: t === null ? null : +t.toFixed(2) };
};

const out = { baseline: stat(base), rules: {}, combined: {} };

// 标准1：深市 0 字开头优先
out.rules.deep0 = stat(base.filter(r => r.code.startsWith('0')));
out.rules.sh6 = stat(base.filter(r => r.code.startsWith('6')));
out.rules.gem3 = stat(base.filter(r => r.code.startsWith('3')));

// 标准2：自由流通市值 < 50 亿
out.rules.mvLt50 = stat(base.filter(r => r.floatMvYi != null && r.floatMvYi < 50));
out.rules.mv50to100 = stat(base.filter(r => r.floatMvYi != null && r.floatMvYi >= 50 && r.floatMvYi < 100));
out.rules.mvGe100 = stat(base.filter(r => r.floatMvYi != null && r.floatMvYi >= 100));

// 标准3：首板成交额 < 5 亿（amountYi 为 D 日成交额）
out.rules.amtLt5 = stat(base.filter(r => r.amountYi != null && r.amountYi < 5));
out.rules.amt5to10 = stat(base.filter(r => r.amountYi != null && r.amountYi >= 5 && r.amountYi < 10));
out.rules.amtGe10 = stat(base.filter(r => r.amountYi != null && r.amountYi >= 10));

// 组合：0 开头 + 市值<50 亿 + 成交额<5 亿
const combo = base.filter(r => r.code.startsWith('0') && r.floatMvYi != null && r.floatMvYi < 50 && r.amountYi != null && r.amountYi < 5);
out.combined.full3 = stat(combo);

// 只做 1 进 2（lbc=1）口径下再看一遍，避免被板阶结构干扰
const b1 = base.filter(r => r.lbc === 1);
out.lbc1 = {
  all: stat(b1),
  full3: stat(b1.filter(r => r.code.startsWith('0') && r.floatMvYi != null && r.floatMvYi < 50 && r.amountYi != null && r.amountYi < 5)),
  fail3: stat(b1.filter(r => !(r.code.startsWith('0') && r.floatMvYi != null && r.floatMvYi < 50 && r.amountYi != null && r.amountYi < 5)))
};

const p = path.join(__dirname, '..', 'data', 'kb-leader-standard-validation.json');
fs.writeFileSync(p, JSON.stringify(out, null, 1));
console.log('written', p);
console.log('baseline', JSON.stringify(out.baseline));
for (const [k, v] of Object.entries(out.rules)) console.log(k, JSON.stringify(v));
console.log('combine3', JSON.stringify(out.combined.full3), 'comboN=', combo.length);
console.log('lbc1', JSON.stringify(out.lbc1));
