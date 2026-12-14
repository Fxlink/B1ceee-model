/**
 * eval_teacher_replay.js —— 在“小冰可执行池”内重放庄主/周期女王
 *
 * 重要口径：
 *  - 只重放“昨日涨停、次日竞价可执行”的 1,211 个候选，不是全市场；
 *  - 统一用 D2 尾盘卖（retClose），不叠加各自止损，先只比较入场规则；
 *  - 周期女王缺历史周期阶段，只重放“领涨唯一化”这一条，周期闸标“不可比”；
 *  - 每天只取一只主买（按各自 bonus 分数排序），与线上 pick 一致。
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const rows = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'xiaobing-learning-t1-rows.json'), 'utf8'));
const ZZ = require(path.join(ROOT, 'js', 'zhuangzhu.js'));
const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
const pct = v => +(v * 100).toFixed(1);

function stat(list) {
  const v = list.map(r => r.retClose).filter(x => isFinite(x));
  if (!v.length) return { n: 0, win: null, avg: null };
  return { n: v.length, win: pct(v.filter(x => x > 0).length / v.length), avg: +mean(v).toFixed(2) };
}

function byDay(list, picker) {
  const days = {};
  for (const r of list) {
    if (!days[r.D]) days[r.D] = [];
    days[r.D].push(r);
  }
  const picked = [];
  for (const d of Object.keys(days)) {
    const best = picker(days[d]);
    if (best) picked.push(best);
  }
  return picked;
}

function toP(r) {
  return Object.assign({}, r, {
    // 线上 pick 用的关键字段
    gap: r.gap,
    lbc: r.lbc,
    grade: r.grade,
    breakCount: r.breakCount,
    amountYi: r.amountYi,
    turnover: r.turnover,
    floatMvYi: r.floatMvYi,
    label: r.label,
    main: r.main,
    st: r.st
  });
}

// 庄主：真实调用 js/zhuangzhu.js 的 evaluate，保留其 gap 3-5、lbc 1-3、非高位板口径
const zzAll = [];
for (const r of rows) {
  const ev = ZZ.evaluate(toP(r), {});
  if (ev.pass) zzAll.push({ row: r, score: ev.score || 0, plan: ev.plan });
}
const zzPicked = byDay(zzAll.map(x => Object.assign({ _score: x.score }, x.row)), list => list.sort((a, b) => b._score - a._score)[0]);

// 周期女王：缺历史周期阶段，只重放“只打领涨”（昨日连板 = 当日最高板）
const zqAll = rows.filter(r => r.lbc != null && r.maxBoards != null && r.lbc >= r.maxBoards);
const zqPicked = byDay(zqAll, list => list.sort((a, b) => (b.score || 0) - (a.score || 0))[0]);

// 龙行刺已单独校验，这里只引用其总体
const lxs = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'xiaobing-teacher-lxs-summary.json'), 'utf8'));

const out = {
  generatedAt: new Date().toISOString(),
  universe: {
    note: '小冰可执行池（昨日涨停、次日竞价可执行），非全市场；统一 D2 尾盘卖，未叠加各自止损',
    rows: rows.length,
    days: new Set(rows.map(r => r.D)).size
  },
  zhuangzhu: {
    rule: '竞价高开 3–5%、昨日涨停、不做 ≥4 板；每天取 bonus 最高一只',
    eligibleRows: zzAll.length,
    pickedDays: zzPicked.length,
    allEligible: stat(zzAll.map(x => x.row)),
    onePerDay: stat(zzPicked),
    note: '重放在小冰可执行池内，可能低估庄主的真实覆盖面；未叠加“收盘确认止损”'
  },
  zqnvwang: {
    rule: '只打领涨（昨日连板 = 当日最高板）；周期阶段闸不可比，未纳入',
    eligibleRows: zqAll.length,
    pickedDays: zqPicked.length,
    allEligible: stat(zqAll),
    onePerDay: stat(zqPicked),
    note: '缺 224 天历史周期阶段，不能声称复现周期女王完整战法；只能看作“领涨规则”重放'
  },
  lxs: lxs.overall,
  caveat: [
    '三人重放都只在小冰可执行池内，不是全市场样本；',
    '统一 D2 尾盘卖，未叠加各自止损/卖点，先隔离入场规则；',
    '周期女王缺周期阶段，庄主缺板块主线全量，结论只能作参考，不能直接上线。'
  ]
};

fs.writeFileSync(path.join(ROOT, 'data', 'xiaobing-teacher-replay.json'), JSON.stringify(out, null, 2));

const md = [];
md.push('# 小冰战法学习 · 三人教材重放');
md.push('');
md.push('- 生成日期：' + new Date().toISOString().slice(0, 10));
md.push('- 样本：小冰可执行池 ' + rows.length + ' 个候选、' + out.universe.days + ' 个信号日');
md.push('- 统一口径：D2 尾盘卖（retClose），不叠加各自止损；每天只取一只主买');
md.push('');
md.push('## 一、庄主');
md.push('');
md.push('- 规则：竞价高开 3–5%、昨日涨停、不做 ≥4 板');
md.push('- 池内达标：' + zzAll.length + ' 个候选；出票日：' + zzPicked.length + ' 天');
md.push('');
md.push('| 口径 | 笔数 | 胜率 | 均值 |');
md.push('|---|---:|---:|---:|');
md.push(`| 全部达标候选 | ${out.zhuangzhu.allEligible.n} | ${out.zhuangzhu.allEligible.win}% | ${out.zhuangzhu.allEligible.avg}% |`);
md.push(`| 每天一只主买 | ${out.zhuangzhu.onePerDay.n} | ${out.zhuangzhu.onePerDay.win}% | ${out.zhuangzhu.onePerDay.avg}% |`);
md.push('');
md.push('## 二、周期女王');
md.push('');
md.push('- 规则：只打领涨（昨日连板 = 当日最高板）；周期阶段闸缺历史数据，未纳入');
md.push('- 池内达标：' + zqAll.length + ' 个候选；出票日：' + zqPicked.length + ' 天');
md.push('');
md.push('| 口径 | 笔数 | 胜率 | 均值 |');
md.push('|---|---:|---:|---:|');
md.push(`| 全部领涨候选 | ${out.zqnvwang.allEligible.n} | ${out.zqnvwang.allEligible.win}% | ${out.zqnvwang.allEligible.avg}% |`);
md.push(`| 每天一只主买 | ${out.zqnvwang.onePerDay.n} | ${out.zqnvwang.onePerDay.win}% | ${out.zqnvwang.onePerDay.avg}% |`);
md.push('');
md.push('## 三、龙行刺（已完成）');
md.push('');
md.push(`- 792 笔：${lxs.overall.cons.win}% / ${lxs.overall.cons.avg}%（retCons）`);
md.push('');
md.push('## 四、结论');
md.push('');
md.push('1. 庄主规则在小冰池内' + (out.zhuangzhu.onePerDay.win >= 60 ? '仍保持较高胜率' : '没有明显高于小冰基线') + '；但不能当成完整庄主战法，池子只含小冰可执行票。');
md.push('2. 周期女王只重放了“领涨”，缺周期阶段闸；' + (out.zqnvwang.onePerDay.win >= 60 ? '领涨规则本身不弱' : '领涨规则本身也不高') + '，不能声称复现完整战法。');
md.push('3. 三人重放的最大价值不是“抄参数”，而是确认谁真的高胜率；目前只有小冰自己的 S50+gate 是 75.0% / +5.12%。');
md.push('4. 任何迁移只做减法门槛，不做分数加分；且必须在小冰样本外重新验证。');
md.push('');

fs.writeFileSync(path.join(ROOT, '文档', '小冰战法学习_三人重放.md'), md.join('\n'), 'utf8');
console.log(JSON.stringify(out, null, 2));
