const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const Z = require('../js/zhuangzhu.js');
const Q = require('../js/zqnvwang.js');
const L = require('../js/lxs.js');
const CYCLE = require('../js/cycle.js');

const input = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/xiaobing-learning-input-week.json'), 'utf8'));
const weekPicks = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/xiaobing-week-picks-20261130.json'), 'utf8'));
const sentiment = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/sentiment-history.json'), 'utf8'));

const EXEC_DATES = ['20261130', '20261201', '20261202', '20261203', '20261204'];
const WEEKDAY = { '20261130': '周一', '20261201': '周二', '20261202': '周三', '20261203': '周四', '20261204': '周五' };
const signalByExec = {};
for (const [sig, exec] of Object.entries(input.nextDate || {})) signalByExec[exec] = sig;

const SNAP_CYCLE = {
  '20261201': { phase: 'yuwin', name: '余温期', position: '0 成（全部舍弃）', positionPct: 0, source: '12/1 09:25 快照' },
  '20261203': { phase: 'yuwin', name: '余温期', position: '0 成（全部舍弃）', positionPct: 0, source: '12/3 信号快照' }
};

const DAY_QUALITY = {
  '20261130': { live: false, selection: 'S50日线代理（asOf 12/05，非09:25实盘名单）', note: '小冰603203为事后代理，不能计入实盘胜率' },
  '20261201': { live: true, selection: '09:25快照', note: '小冰名单来自历史09:25快照' },
  '20261202': { live: false, selection: '无09:25快照，代理空名单', note: '只有日线代理，不能计入实盘胜率' },
  '20261203': { live: true, selection: '09:25快照', note: '小冰名单来自历史09:25快照' },
  '20261204': { live: false, selection: '无09:25快照，代理空名单', note: '只有日线代理，不能计入实盘胜率' }
};

function bar(code, date) {
  const rows = input.klines[String(code)] || [];
  return rows.find(r => r[0] === date) || null;
}
function nextBar(code, date) {
  const rows = input.klines[String(code)] || [];
  return rows.find(r => r[0] > date) || null;
}
function pct(v) { return v == null || !isFinite(v) ? null : +(v * 100).toFixed(2); }
function num(v) { return v == null || v === '' || !isFinite(Number(v)) ? null : Number(v); }

function cycleFor(execDate) {
  if (SNAP_CYCLE[execDate]) return SNAP_CYCLE[execDate];
  const sig = signalByExec[execDate];
  const today = (sentiment.history || []).find(x => x.date === sig);
  if (today) {
    const hist = (sentiment.history || []).filter(x => x.date < sig);
    try {
      const c = CYCLE.judgeCycle(today, hist, {});
      return { phase: c.phase, name: c.name, position: c.position, positionPct: c.positionPct, source: 'sentiment-history ' + sig, reasons: c.reasons };
    } catch (e) { /* fall through */ }
  }
  return { phase: 'yuwin', name: '余温期', position: '0 成（缺数据按余温）', positionPct: 0, source: '缺情绪数据，按余温空仓' };
}

function gradeFor(sig, code) {
  const d = (weekPicks.days || []).find(x => x.date === sig);
  const p = d && (d.picks || []).find(x => String(x.code) === String(code));
  return p ? p.grade : 'C';
}

function buildPool(execDate) {
  const sig = signalByExec[execDate];
  const raw = input.pools[sig] || [];
  const pool = [];
  for (const p of raw) {
    const code = String(p.code || '');
    if (!code) continue;
    const prevBar = bar(code, sig);
    const execBar = bar(code, execDate);
    const prevClose = num(p.price) || (prevBar ? num(prevBar[2]) : null);
    const open = execBar ? num(execBar[1]) : null;
    const gap = open && prevClose ? (open / prevClose - 1) * 100 : null;
    const oneWord = gap != null && gap >= 9.7;
    pool.push(Object.assign({}, p, {
      code,
      amountYi: num(p.amount) == null ? null : +(num(p.amount) / 1e8).toFixed(2),
      floatMvYi: num(p.floatMv) == null ? null : +(num(p.floatMv) / 1e8).toFixed(2),
      gap: gap == null ? null : +gap.toFixed(2),
      buyable: gap != null ? gap < 9.7 : false,
      label: oneWord ? '一字板' : '普通',
      grade: gradeFor(sig, code),
      preClose: prevClose,
      openPrice: open
      // 选股池只带 09:25 前可知字段；execClose/execHigh/execLow 属执行日未来数据，禁止进入候选
    }));
  }
  return { pool, signalDate: sig };
}

function outcome(code, execDate) {
  const e = bar(code, execDate);
  const n = nextBar(code, execDate);
  if (!e) return { buy: null, sell: null, retDay: null, retT1: null, retLast: null, t1Date: null, t1Missing: true };
  const buy = num(e[1]);
  const close = num(e[2]);
  const retDay = buy ? pct(close / buy - 1) : null;
  if (!n) return { buy, sell: null, retDay, retT1: null, retLast: retDay, t1Date: null, t1Missing: true };
  return {
    buy, sell: num(n[2]), retDay,
    retT1: buy ? pct(num(n[2]) / buy - 1) : null,
    retLast: buy ? pct(num(n[2]) / buy - 1) : null,
    t1Date: n[0], t1Missing: false
  };
}

function pickRow(v, account, role, pool, execDate) {
  const base = pool.find(x => x.code === String(v.code)) || {};
  const o = outcome(v.code, execDate);
  return {
    account, role,
    code: String(v.code), name: v.name || base.name || '',
    score: v.score, grade: base.grade || 'C',
    gap: base.gap, lbc: base.lbc, amountYi: base.amountYi, floatMvYi: base.floatMvYi,
    buyable: base.buyable, plan: v.plan || null,
    buy: o.buy, sell: o.sell, retDay: o.retDay, retT1: o.retT1, retLast: o.retLast, t1Date: o.t1Date, t1Missing: o.t1Missing
  };
}

function collect(sum, account, pool, execDate) {
  const picks = [];
  if (sum && sum.main) picks.push(pickRow(sum.main, account, '主', pool, execDate));
  if (sum && sum.alts) sum.alts.forEach((v, i) => picks.push(pickRow(v, account, '备选' + (i + 1), pool, execDate)));
  if (sum && sum.strong) sum.strong.forEach((v, i) => picks.push(pickRow(v, account, '强中强' + (i + 1), pool, execDate)));
  return { picks, conclusion: sum ? sum.conclusion : null, title: sum ? sum.title : null };
}

function smallIce(execDate, pool) {
  const d = (weekPicks.days || []).find(x => x.date === execDate) || {};
  const picks = (d.picks || []).map(p => {
    const base = pool.find(x => x.code === String(p.code)) || {};
    const o = outcome(p.code, execDate);
    const pointInTime = Object.assign({}, p);
    delete pointInTime.retClose;
    delete pointInTime.actualLedger;
    return Object.assign(pointInTime, {
      account: '小冰', role: '主', buyable: base.buyable == null ? true : base.buyable,
      buy: o.buy, sell: o.sell, retDay: o.retDay, retT1: o.retT1, retLast: o.retLast, t1Date: o.t1Date, t1Missing: o.t1Missing
    });
  });
  const note = execDate === '20261201' ? 'results.jsonl 同日 18 行（9 个代码，重复一轮），已包含华胜天成、神州数码；快照与执行器并非空，需核对执行时点。' : (d.note || '');
  return { picks, fallback: d.fallback || [], note, source: d.picks && d.picks.length ? 'week-picks' : 'empty' };
}

function dayRow(execDate) {
  const { pool, signalDate } = buildPool(execDate);
  const cycle = cycleFor(execDate);
  const maxBoards = pool.reduce((m, p) => Math.max(m, num(p.lbc) || 0), 0);
  const ctx = { cycle, maxBoards, teamGap: null, leader: null };
  const xb = smallIce(execDate, pool);
  const zz = collect(Z.pick(pool, ctx), '庄主', pool, execDate);
  const qn = collect(Q.pick(pool, ctx), '周期女王', pool, execDate);
  const lx = collect(L.pick(pool, ctx), '龙行刺', pool, execDate);
  return { date: execDate, weekday: WEEKDAY[execDate], signalDate, cycle, poolSize: pool.length, dataQuality: DAY_QUALITY[execDate] || { live: false, selection: 'unknown' }, accounts: { xiaobing: xb, zhuangzhu: zz, zqnvwang: qn, longxing: lx } };
}

const days = EXEC_DATES.map(dayRow);
const actualResults = {};
try {
  const lines = fs.readFileSync(path.join(ROOT, 'data/live/results.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean);
  for (const line of lines) {
    try {
      const r = JSON.parse(line);
      const d = String(r.date || '').replace(/-/g, '');
      if (!d) continue;
      if (!actualResults[d]) actualResults[d] = [];
      actualResults[d].push({ code: r.code, name: r.name, grade: r.grade, ret: r.ret, at: r.at || null });
    } catch (e) {}
  }
} catch (e) {}
const accountNames = { xiaobing: '小冰', zhuangzhu: '庄主', zqnvwang: '周期女王', longxing: '龙行刺' };
const stats = {};
for (const key of Object.keys(accountNames)) {
  const all = [];
  for (const d of days) for (const p of d.accounts[key].picks) if (p.buyable && !p.t1Missing && p.retT1 != null) all.push(Object.assign({}, p, { date: d.date }));
  const wins = all.filter(p => p.retT1 > 0).length;
  stats[key] = {
    label: accountNames[key], n: all.length, wins,
    winRate: all.length ? +(wins / all.length * 100).toFixed(1) : null,
    avgT1: all.length ? +(all.reduce((s, p) => s + p.retT1, 0) / all.length).toFixed(2) : null,
    avgDay: all.length ? +(all.reduce((s, p) => s + p.retDay, 0) / all.length).toFixed(2) : null,
    picks: all.map(p => ({ date: p.date, code: p.code, name: p.name, retT1: p.retT1 }))
  };
}
// attach dates to stats
for (const d of days) for (const key of Object.keys(accountNames)) for (const p of d.accounts[key].picks) p.date = d.date;

const mainStats = {};
for (const key of Object.keys(accountNames)) {
  const all = [];
  for (const d of days) for (const p of d.accounts[key].picks) if (p.role === '主' && p.buyable && !p.t1Missing && p.retT1 != null) all.push(Object.assign({}, p, { date: d.date }));
  const wins = all.filter(p => p.retT1 > 0).length;
  mainStats[key] = { label: accountNames[key], n: all.length, wins, winRate: all.length ? +(wins / all.length * 100).toFixed(1) : null, avgT1: all.length ? +(all.reduce((s, p) => s + p.retT1, 0) / all.length).toFixed(2) : null, picks: all.map(p => ({ date: p.date, code: p.code, name: p.name, retT1: p.retT1 })) };
}

// 只用有 09:25 快照的 12/1、12/3，单独出“实盘快照日”统计，避免代理日污染
const liveDays = days.filter(d => d.dataQuality && d.dataQuality.live);
const liveStats = {};
const mainLiveStats = {};
for (const key of Object.keys(accountNames)) {
  const all = [];
  const mains = [];
  for (const d of liveDays) for (const p of d.accounts[key].picks) {
    if (p.buyable && !p.t1Missing && p.retT1 != null) {
      all.push(Object.assign({}, p, { date: d.date }));
      if (p.role === '主') mains.push(Object.assign({}, p, { date: d.date }));
    }
  }
  const mk = (list) => {
    const wins = list.filter(p => p.retT1 > 0).length;
    return { label: accountNames[key], n: list.length, wins, winRate: list.length ? +(wins / list.length * 100).toFixed(1) : null, avgT1: list.length ? +(list.reduce((s, p) => s + p.retT1, 0) / list.length).toFixed(2) : null, picks: list.map(p => ({ date: p.date, code: p.code, name: p.name, retT1: p.retT1 })) };
  };
  liveStats[key] = mk(all);
  mainLiveStats[key] = mk(mains);
}

const out = {
  window: '20261130-20261204', generatedAt: new Date().toISOString(),
  method: '日线代理回放：信号池用前一日涨停池；开盘价取执行日 open；T+1 收益按下一交易日 close 计算；12/1、12/3 小冰名单来自历史 09:25 快照，其余为日线代理。选股池已剥离执行日 close/high/low，收益字段只用于事后评价，不回写选股。',
  caveat: '11/30 小冰 603203 是 asOf 12/05 的 S50 日线代理，不是 11/30 09:25 实盘名单；12/2、12/4 为代理空名单。只有 12/1、12/3 有 09:25 快照。全窗口统计只能叫代理回放，不能叫实盘胜率。',
  days, stats, mainStats, liveStats, mainLiveStats, actualResults
};
fs.writeFileSync(path.join(ROOT, 'data/xiaobing-week-four-accounts-20261130.json'), JSON.stringify(out, null, 2), 'utf8');

function retText(p) { return p.retT1 != null ? 'T+1 ' + p.retT1 + '%' : 'D2 缺，当日收盘 ' + (p.retDay == null ? '缺' : p.retDay + '%'); }
function names(list) { return list.map(p => p.name + '(' + p.code + ')' + (p.retT1 != null ? ' T+1 ' + p.retT1 + '%' : (p.retDay != null ? ' 收盘 ' + p.retDay + '%' : ''))).join('、') || '空'; }
const md = [];
md.push('# 小冰上周四账户复盘（2026-11-30 ~ 2026-12-04）');
md.push('');
md.push('> 口径：信号池取前一交易日涨停池，执行日开盘买，下一交易日收盘卖；12/1、12/3 小冰名单来自历史 09:25 快照，其余为日线代理。**11/30 小冰 603203 是 asOf 12/05 的 S50 日线代理，不是 09:25 实盘名单；全窗口统计是代理回放，不是实盘胜率。**');
md.push('');
md.push('## 一、五天四账户名单');
md.push('');
md.push('| 日期 | 周期 | 小冰 | 庄主 | 周期女王 | 龙行刺 |');
md.push('|---|---|---|---|---|---|');
for (const d of days) {
  md.push('| ' + d.weekday + ' ' + d.date.slice(4, 6) + '/' + d.date.slice(6) + ' | ' + d.cycle.name + ' | ' + names(d.accounts.xiaobing.picks) + ' | ' + names(d.accounts.zhuangzhu.picks) + ' | ' + names(d.accounts.zqnvwang.picks) + ' | ' + names(d.accounts.longxing.picks) + ' |');
}
md.push('');
md.push('## 二、逐日拆解');
for (const d of days) {
  md.push('');
  md.push('### ' + d.weekday + ' ' + d.date + '（信号日 ' + d.signalDate + '，' + d.cycle.name + '）');
  md.push('');
  md.push('- 小冰：' + (d.accounts.xiaobing.picks.length ? d.accounts.xiaobing.picks.map(p => p.name + ' ' + p.code + '（' + p.grade + '，' + retText(p) + '）').join('；') : '0 只') + '。' + (d.accounts.xiaobing.note || ''));
  md.push('- 庄主：' + (d.accounts.zhuangzhu.picks.length ? d.accounts.zhuangzhu.picks.map(p => p.name + ' ' + p.code + '（' + p.role + '，' + retText(p) + '）').join('；') : '0 只') + '。' + (d.accounts.zhuangzhu.conclusion ? d.accounts.zhuangzhu.conclusion.text : ''));
  md.push('- 周期女王：' + (d.accounts.zqnvwang.picks.length ? d.accounts.zqnvwang.picks.map(p => p.name + ' ' + p.code + '（' + retText(p) + '）').join('；') : '0 只') + '。' + (d.accounts.zqnvwang.conclusion ? d.accounts.zqnvwang.conclusion.text : ''));
  md.push('- 龙行刺：' + (d.accounts.longxing.picks.length ? d.accounts.longxing.picks.map(p => p.name + ' ' + p.code + '（' + p.role + '，' + retText(p) + '）').join('；') : '0 只') + '。' + (d.accounts.longxing.conclusion ? d.accounts.longxing.conclusion.text : ''));
}
md.push('');
md.push('## 三、实际执行记录对照');
md.push('');
md.push('| 日期 | results.jsonl 条数 | 代码 |');
md.push('|---|---|---|');
for (const d of ['20261201', '20261203']) {
  const list = actualResults[d] || [];
  const uniq = [];
  for (const x of list) if (!uniq.find(y => y.code === x.code)) uniq.push(x);
  md.push('| ' + d + ' | ' + list.length + ' 行 / ' + uniq.length + ' 代码 | ' + (uniq.map(x => (x.name || '') + '(' + x.code + ')').join('、') || '无') + ' |');
}
md.push('');
md.push('12/1 的 results 不是空：18 行，去重后 9 个代码，且包含小冰快照的华胜天成、神州数码；12/3 有 6 个代码，包含快照的荣联科技、红太阳。旧文档“12/1 picks 为空”的说法与本文件不符，应以后者为准。');
md.push('');
md.push('## 四、账户统计（仅可执行且有 T+1 的样本）');
md.push('');
md.push('| 账户 | 样本 | 胜率 | T+1 均值 | 当日收盘均值 |');
md.push('|---|---|---|---|---|');
for (const key of ['xiaobing', 'zhuangzhu', 'zqnvwang', 'longxing']) {
  const s = stats[key];
  md.push('| ' + s.label + ' | ' + s.n + ' | ' + (s.winRate == null ? '—' : s.winRate + '%') + ' | ' + (s.avgT1 == null ? '—' : s.avgT1 + '%') + ' | ' + (s.avgDay == null ? '—' : s.avgDay + '%') + ' |');
}
md.push('');
md.push('### 只看主买（不含备选/强中强）');
md.push('');
md.push('| 账户 | 主买样本 | 主买胜率 | 主买 T+1 均值 |');
md.push('|---|---|---|---|');
for (const key of ['xiaobing', 'zhuangzhu', 'zqnvwang', 'longxing']) {
  const s = mainStats[key];
  md.push('| ' + s.label + ' | ' + s.n + ' | ' + (s.winRate == null ? '—' : s.winRate + '%') + ' | ' + (s.avgT1 == null ? '—' : s.avgT1 + '%') + ' |');
}
md.push('');
md.push('## 五、实盘快照日统计（仅 12/1、12/3）');
md.push('');
md.push('> 只保留有 09:25 快照的两天，剔除 11/30 的 S50 代理名单和 12/2、12/4 的代理空名单。样本很小，只作时点数据校验，不作完整胜率结论。');
md.push('');
md.push('| 账户 | 样本 | 胜率 | T+1 均值 |');
md.push('|---|---|---|---|');
for (const key of ['xiaobing', 'zhuangzhu', 'zqnvwang', 'longxing']) {
  const s = liveStats[key];
  md.push('| ' + s.label + ' | ' + s.n + ' | ' + (s.winRate == null ? '—' : s.winRate + '%') + ' | ' + (s.avgT1 == null ? '—' : s.avgT1 + '%') + ' |');
}
md.push('');
md.push('| 账户 | 主买样本 | 主买胜率 | 主买 T+1 均值 |');
md.push('|---|---|---|---|');
for (const key of ['xiaobing', 'zhuangzhu', 'zqnvwang', 'longxing']) {
  const s = mainLiveStats[key];
  md.push('| ' + s.label + ' | ' + s.n + ' | ' + (s.winRate == null ? '—' : s.winRate + '%') + ' | ' + (s.avgT1 == null ? '—' : s.avgT1 + '%') + ' |');
}
md.push('');
md.push('## 六、初步结论与待验证点');
md.push('');
md.push('1. **11/30 周期女王按重建口径不是空仓，而是运化期试错了一笔。** 按 11/27 已知情绪判为运化攻击（孕育期），允许 3 成，名单打的是领涨克来机电；当日收盘 +4.98%，T+1 -5.51%，是“当天浮盈、次日闷杀”的典型样本。注意：这是用 09:25 价 + 前一日池重建的，不是当日实盘落盘快照。12/1、12/2、12/3、12/4 为余温，周期女王全部空仓。');
md.push('2. **庄主与龙行刺在弱周期里仍每天出票，但质量分层明显。** 庄主每天 4 只（1 主 + 3 备选），按 T+1 只有约四成胜率；龙行刺每天 5–8 只，首板主轨与“强中强”支路混在一起，胜率约五成，但单笔波动更大。');
md.push('3. **12/1、12/3 的名单与实盘账本仍有冲突，且旧文档有一处错误。** 12/1 results 18 行（9 个代码）包含华胜天成、神州数码，不是空；12/3 results 6 个代码包含荣联科技、红太阳，但实盘账本仍是黑芝麻+红太阳。说明“信号/结果/账本”三层没有完全对齐，这是本轮最值得先修的 bug。');
md.push('4. **统计口径也修了一处 bug**：12/4 没有下一个交易日，原先把当日收盘收益当成 T+1 计入；现在 12/4 只记“当日收盘”，不进入 T+1 胜率，避免高估。');
md.push('5. **全窗口代理样本里，主买与备选差距很大：龙行刺主买 4 笔 T+1 均值约 -1.31%，整体却靠强中强支路拉到 +1.05%；庄主主买 4 笔约 +2.01%，整体被备选拖到 +0.44%。** 以后看胜率必须把“主买”和“备选/强中强”拆开，且优先看第五节的实盘快照日样本。');
md.push('6. **9:25 竞价额/换手已回补，但名单来源仍分两档：** 12/1、12/3 有 09:25 快照；11/30 小冰 603203 是 asOf 12/05 的 S50 日线代理，12/2、12/4 是代理空名单。未匹配买量、板块梯队仍没有，所以全窗口只能叫代理回放，不能叫实盘胜率；下一步若有新回测，必须用当日落盘的 09:25 名单，不能拿事后代理补。');
fs.writeFileSync(path.join(ROOT, '文档/小冰上周四账户复盘_20261130-20261204.md'), md.join('\n'), 'utf8');

console.log(JSON.stringify({ days: days.length, stats, sample: days.map(d => ({ date: d.date, cycle: d.cycle.phase, xb: d.accounts.xiaobing.picks.length, zz: d.accounts.zhuangzhu.picks.length, qn: d.accounts.zqnvwang.picks.length, lx: d.accounts.longxing.picks.length })) }, null, 2));
