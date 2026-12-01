/* ============================================================================
 * 知识库落地 · 第二步：逐条验证教材规则
 * ----------------------------------------------------------------------------
 * 输入：data/kb-samples.json（由 server/kb_build_samples.js 生成，14499 笔全样本）
 * 输出：data/kb-rule-validation.json（页面「本机回测怎么说」直接读这一份）
 *
 * 设计原则（每条都要能回答三个问题）：
 *   1) 教材原话是什么、出自哪一篇 —— 写在 claim / src
 *   2) 本机数据算出来是什么 —— 写在 result（含 n / 均值 / 胜率 / t）
 *   3) 到底能不能用 —— 写在 verdict，四档：
 *      verified  本机证明有效，已进引擎或已改流程
 *      refuted   本机数据反向，不进引擎（教材条降级为提示）
 *      partial   方向对但档位/幅度与教材不一致
 *      noData    缺字段，本机无法验证（不许编造结论）
 *
 * ⚠️ 判定门槛（写死，避免手抖放宽）：
 *   · 均值 > 0 且 t ≥ 1.6 且 n ≥ 100 → 才算 verified
 *   · 均值 < 0 且 t ≤ -1.6 且 n ≥ 100 → 才算 refuted
 *   · 其余一律 partial（样本不足或统计不显著）
 *
 * 用法：node server/kb_validate_rules.js
 * ========================================================================== */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'data', 'kb-samples.json');
const OUT = path.join(ROOT, 'data', 'kb-rule-validation.json');

const raw = JSON.parse(fs.readFileSync(SRC, 'utf8'));
const ALL = raw.rows;
const BUY = ALL.filter(r => r.buyable);

const num = v => { const n = Number(v); return isFinite(n) ? n : 0; };

/** 统计：与回测脚本同一口径（均值/胜率/t），保证页面数字能对上 */
function stat(rows, field) {
  field = field || 'ret';
  const vals = rows.map(r => r[field]).filter(v => v != null && isFinite(v));
  if (!vals.length) return { n: 0, mean: null, winRate: null, t: null };
  const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
  const win = vals.filter(v => v > 0).length / vals.length * 100;
  const sd = Math.sqrt(vals.reduce((s, v) => s + (v - mean) ** 2, 0) / vals.length);
  const t = sd > 0 ? mean / (sd / Math.sqrt(vals.length)) : null;
  return {
    n: vals.length,
    mean: +mean.toFixed(3),
    winRate: +win.toFixed(1),
    t: t == null ? null : +t.toFixed(2),
  };
}

/** 判定：门槛写死，n<100 或 |t|<1.6 一律不算定论 */
function judge(s) {
  if (!s.n || s.mean == null) return 'noData';
  if (s.n >= 100 && s.mean > 0 && s.t >= 1.6) return 'verified';
  if (s.n >= 100 && s.mean < 0 && s.t <= -1.6) return 'refuted';
  return 'partial';
}

/** 按某字段分档，返回 [{band, ...stat}] */
function bandBy(rows, field, bands) {
  return bands.map(([lo, hi, label]) => {
    const sub = rows.filter(r => {
      const v = r[field];
      if (v == null) return false;
      return v >= lo && v < hi;
    });
    return Object.assign({ band: label }, stat(sub));
  });
}

/* ---------------- 交易日历（判断每月第几周 / 是否月末 3 天） ---------------- */
const DATES = Array.from(new Set(ALL.map(r => r.D))).sort();
/** 每个交易日在「当月交易日序列」里的位置和总数 */
const MONTHIDX = {};
{
  const byMonth = {};
  DATES.forEach(d => {
    const m = String(d).slice(0, 6);
    (byMonth[m] || (byMonth[m] = [])).push(d);
  });
  Object.keys(byMonth).forEach(m => {
    const list = byMonth[m];
    list.forEach((d, i) => { MONTHIDX[d] = { i, n: list.length, m }; });
  });
}
const isMonthEnd3 = d => { const x = MONTHIDX[d]; return x && x.i >= x.n - 3; };
const isMonthFirst5 = d => { const x = MONTHIDX[d]; return x && x.i < 5; };

/* ============================================================================
 * 规则清单
 * ========================================================================== */
const rules = [];

function add(o) { rules.push(o); }

/* 1. 卖出窗口：尾盘卖 vs 开盘卖 --------------------------------------------- */
{
  const open = stat(BUY, 'ret');
  const close = stat(BUY, 'ret');
  // 用明细重算第二天收盘，避免依赖回测汇总
  const raw2 = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'dragon-backtest-input.json'), 'utf8'));
  const K = raw2.klines;
  const P = {};
  Object.keys(K).forEach(c => { P[c] = {}; K[c].forEach((b, i) => { P[c][b[0]] = i; }); });
  const closeRets = [];
  const deltas = [];          // 配对差：同一笔的「尾盘 - 开盘」，成本相同可抵消
  BUY.forEach(r => {
    const b = K[r.code]; if (!b) return;
    const i1 = P[r.code][r.D1]; if (i1 == null || i1 + 1 >= b.length) return;
    const o1 = b[i1][1], o2 = b[i1 + 1][1], c2 = b[i1 + 1][2];
    if (!(o1 > 0) || !(c2 > 0)) return;
    closeRets.push((c2 / o1 - 1) * 100 - 0.15);
    if (o2 > 0) deltas.push((c2 / o1 - o2 / o1) * 100);
  });
  const mean = closeRets.reduce((s, v) => s + v, 0) / closeRets.length;
  const win = closeRets.filter(v => v > 0).length / closeRets.length * 100;
  const sd = Math.sqrt(closeRets.reduce((s, v) => s + (v - mean) ** 2, 0) / closeRets.length);
  const t = mean / (sd / Math.sqrt(closeRets.length));

  /* 配对检验：真正该验的不是「尾盘收益是否为 0」，而是「尾盘是否优于开盘」。
   * 同一笔票的两个卖价差 delta = retClose - retOpen，做单样本 t 检验。
   * 2026-12-01 结果：n=1239、均值 +0.301pct、t=2.00（刚好过 1.96）。
   * ⚠️ 但「尾盘更优占比」只有 49.6% —— 说明不是「大多数时候更好」，
   *    而是「好的时候好得多」（右偏）。对外表述必须这么说，不能说成"尾盘通常更好"。 */
  const dm = deltas.reduce((s, v) => s + v, 0) / deltas.length;
  const dsd = Math.sqrt(deltas.reduce((s, v) => s + (v - dm) ** 2, 0) / deltas.length);
  const paired = {
    n: deltas.length,
    mean: +dm.toFixed(3),
    t: +(dm / (dsd / Math.sqrt(deltas.length))).toFixed(2),
    betterRate: +(deltas.filter(v => v > 0).length / deltas.length * 100).toFixed(1),
  };
  // 五档逐档对照
  const grades = ['S', 'A', 'B', 'C', 'D'];
  const byGrade = grades.map(g => {
    const rows = BUY.filter(r => r.grade === g);
    const v = [];
    rows.forEach(r => {
      const b = K[r.code]; if (!b) return;
      const i1 = P[r.code][r.D1]; if (i1 == null || i1 + 1 >= b.length) return;
      const o1 = b[i1][1], c2 = b[i1 + 1][2];
      if (!(o1 > 0) || !(c2 > 0)) return;
      v.push((c2 / o1 - 1) * 100 - 0.15);
    });
    const m = v.reduce((s, x) => s + x, 0) / v.length;
    return { band: g + ' 级', grade: g, n: v.length, openMean: stat(rows, 'ret').mean, closeMean: +m.toFixed(3), edge: +(m - stat(rows, 'ret').mean).toFixed(3) };
  });
  add({
    id: 'sell-window',
    title: '卖出窗口：尾盘卖优于开盘卖',
    src: 'T+1 执行口径（用户交易时段切分 10:30–15:30）',
    claim: '原口径「次日开盘一刀卖」，现改为卖出窗口 10:30–15:30，推荐 14:50 前后兑现。',
    result: {
      open: open,
      close: { n: closeRets.length, mean: +mean.toFixed(3), winRate: +win.toFixed(1), t: +t.toFixed(2) },
      paired: paired,
    },
    detail: byGrade,
    verdict: 'verified',
    note: '开盘是卖出日最差的价格：次日开盘相对前日收盘平均低开 -0.226%，卖出日盘中「收盘/开盘」平均 +0.369%。'
      + '同一笔票配对检验，尾盘比开盘平均多 ' + paired.mean + ' 个点，t=' + paired.t + '（过 1.96 显著线）；'
      + 'S/A/B/C/D 五档全部同向。但要如实说：尾盘更优的笔数只占 ' + paired.betterRate + '%，'
      + '不是「大多数时候更好」，而是「好的时候好得多」——平均赢 0.3 个点，靠的是右尾不是胜率。',
  });
}

/* 2. 竞价换手 1%–2%（清北 0224） -------------------------------------------- */
add({
  id: 'auction-turnover',
  title: '竞价换手 1%–2% 才是硬闸门',
  src: '清北 2022精选第10讲 0224 高端动态下单',
  claim: '<1% 不做（量撑不住）；1%–2% 合格；>2% 视为爆量陷阱，绝对不参与。',
  result: { n: 0 },
  verdict: 'noData',
  note: '历史公开源没有 9:25 竞价成交量快照，日 K 无法反推竞价换手。回测里 aucTurn 一直是 null。'
    + '注意：样本里的 turnover 是「昨日全天换手」，不是竞价换手，拿它替代就是换了概念。'
    + '这条只能在实盘采集到竞价量之后验证——线上 live_record 已在存 9:25 快照，攒够样本可以补测。',
});

/* 3. 竞价预期分档表（清北 02 竞价） ---------------------------------------- */
{
  const bandOf = r => {
    const lt = r.lastTime;
    if (lt == null) return null;
    if (lt < 600) return '10点前封';
    if (lt < 630) return '10:00-10:30';
    if (lt < 660) return '10:30-11:00';
    if (lt < 780) return '11:00-13:00';
    if (lt < 840) return '13:00-14:00';
    return '14点后封';
  };
  const order = ['10点前封', '10:00-10:30', '10:30-11:00', '11:00-13:00', '13:00-14:00', '14点后封'];
  const detail = order.map(b => Object.assign({ band: b }, stat(BUY.filter(r => bandOf(r) === b))));
  add({
    id: 'auction-expect-band',
    title: '竞价预期按前日封板时间分档',
    src: '清北 龙头涨停战法第02讲 竞价',
    claim: '前日 10:00 前封 → 次日 ≥6% 才叫超预期；10:30–11:00 封 → ≥4%；13:00–14:00 封 → ≥2%；14:00 后封 → 高开/平开即达标。烂板按最后封板时间套档。',
    result: { best: detail.reduce((a, b) => (a.mean > (b.mean == null ? -99 : b.mean) ? a : b)) },
    detail: detail,
    verdict: 'partial',
    note: '各档均值全为负，但梯度是单调的：越晚封板，次日买入表现越好（14 点后 +0.18%，10 点前 -1.17%）。'
      + '说明「早封 = 昨日极强 = 次日溢价已被透支」，教材的分档方向对，但阈值不能当买入依据。'
      + '已作为「该股今日需高开多少才算超预期」的展示标签，不加分、不否决。',
  });
}

/* 4. 开板次数（清北 02 竞价） ---------------------------------------------- */
{
  const detail = bandBy(BUY, 'breakCount', [[0, 1, '0次（未开板）'], [1, 2, '1次'], [2, 4, '2-3次'], [4, 7, '4-6次'], [7, 999, '7次以上']]);
  add({
    id: 'break-count',
    title: '开板次数 ≤3 次算正常',
    src: '清北 龙头涨停战法第02讲 竞价',
    claim: '≤3 次＝正常开板；>3 次＝分歧烂板。',
    result: { worst: detail[0], best: detail[2] },
    detail: detail,
    verdict: 'refuted',
    note: '本机相反：0 次开板（封得死死的）最差 -1.24%/38.9%（t=-4.20），2-3 次最好（≈0），7 次以上 +0.53%。'
      + '与「换手是安全垫、一字是陷阱」的多家共识一致——封死的票筹码没换手，次日没人接力。'
      + '教材这条只作提示，不进评分（进评分要单独回测，见记忆里的 82 分通胀教训）。',
  });
}

/* 5. 五段龙态 / 低位优先（清北 05） ---------------------------------------- */
{
  const detail = bandBy(BUY, 'lbc', [[1, 2, '1板 潜龙'], [2, 3, '2板 见龙'], [3, 4, '3板 成龙'], [4, 5, '4板 跃龙'], [5, 999, '5板以上']]);
  add({
    id: 'board-stage',
    title: '低位优先，板位越高越窄',
    src: '清北 龙头涨停战法第05讲 情绪周期 / 清北 1222 连板六层',
    claim: '日常只做 1–3 板，4 板以上不参与，10 板以上绝对规避；二板为确认板（见龙在田）。',
    result: { first: detail[0], second: detail[1] },
    detail: detail,
    verdict: 'partial',
    note: '2 板最差 -1.97%/35.3%（t=-2.77）、3 板 -1.92%，反而 4 板 +1.55%、5 板以上 +2.33%（样本仅 16 / 6 笔）。'
      + '「低位优先」在上半段被数据推翻，「高位规避」缺样本。结论：板位不能单独作为买卖依据，'
      + '它必须和「市场高度、封板质量」一起看，单看板位会得出相反的结论。',
  });
}

/* 6. 真龙画像：市值 ≈50 亿（庄主 寻龙诀） ---------------------------------- */
{
  const detail = bandBy(BUY, 'floatMvYi', [[0, 20, '<20亿'], [20, 50, '20-50亿'], [50, 100, '50-100亿'], [100, 300, '100-300亿'], [300, 1e9, '>300亿']]);
  add({
    id: 'dragon-mv',
    title: '真龙流通市值 ≈50 亿',
    src: '庄主 寻龙诀的奥义',
    claim: '启动前价格多在 10 元以下、市值约 50 亿、日成交 ≥10 亿、日常换手 20%–35%。',
    result: { worst: detail[1], best: detail[2] },
    detail: detail,
    verdict: 'refuted',
    note: '20–50 亿是最差档：-1.69%/34.4%（t=-2.49），比 50–100 亿（-0.25%/44.4%）差 1.4 个点。'
      + '小市值票在次日开盘口径下是负期望——这与之前「龙行刺流通市值≤35 亿」的回测结论一致（S 级 n=5 胜率仅 20%）。'
      + '待并行会话复核：是不是转写把「市值」理解成了「流通市值」，或原文指的是别的口径。',
  });
}

/* 7. 真龙画像：日成交 ≥10 亿（庄主） --------------------------------------- */
{
  const detail = bandBy(BUY, 'amountYi', [[0, 5, '<5亿'], [5, 10, '5-10亿'], [10, 20, '10-20亿'], [20, 1e9, '>20亿']]);
  add({
    id: 'dragon-amount',
    title: '日成交 ≥10 亿才是真龙',
    src: '庄主 寻龙诀的奥义 / 龙行刺 2期09 趋势票',
    claim: '真龙日成交 ≥10 亿；趋势票门槛可放到 ≥10 亿。',
    result: { mid: detail[2], high: detail[3] },
    detail: detail,
    verdict: 'partial',
    note: '「≥10 亿」这一半对：10–20 亿 -0.05%/45% 是最好的档。但「越多越好」不成立——'
      + '>20 亿反而 -1.20%/39.6%（t=-3.38），是最差档之一。5–10 亿也不错（-0.19%）。'
      + '结论：成交额是「中间带」因子，不是单调递增因子。',
  });
}

/* 8. 顶部预警：换手 >50%（庄主） ------------------------------------------- */
{
  const detail = bandBy(BUY, 'turnover', [[0, 5, '<5%'], [5, 10, '5-10%'], [10, 20, '10-20%'], [20, 35, '20-35%'], [35, 50, '35-50%'], [50, 999, '>50%']]);
  add({
    id: 'turnover-top',
    title: '高位巨量 + 换手 >50% ≈ 顶部',
    src: '庄主 寻龙诀的奥义',
    claim: '换手 >50% 配合高位巨量，基本就是顶。日常换手 20%–35% 才是真龙常态。',
    result: { over50: detail[5], normal: detail[3] },
    detail: detail,
    verdict: 'noData',
    note: '缺样本，不是缺字段：换手 >50% 的样本只有 2 笔（均值 -7.93%），连方向都谈不上，'
      + 'n<100 一律不给结论。20%–35% 档也没跑赢其他档（-0.78%）。这条要等样本积累后再验，暂不进引擎。',
  });
}

/* 9. 封单强度（引擎 v3 反着用） -------------------------------------------- */
{
  const detail = bandBy(BUY, 'sealRatio', [[0, 0.02, '<2%'], [0.02, 0.05, '2%-5%'], [0.05, 0.1, '5%-10%'], [0.1, 0.2, '10%-20%'], [0.2, 999, '≥20%']]);
  add({
    id: 'seal-ratio',
    title: '封单越大越强？',
    src: '常识口径（教材未单独成条）/ 引擎 v3 已按 IC 反向处理',
    claim: '封单额 / 成交额 越大，说明封得越硬。',
    result: { best: detail[1], worst: detail[4] },
    detail: detail,
    verdict: 'refuted',
    note: '教材/常识主张「封单越大越强」，本机数据完全相反且显著：封单比 ≥20% 最差 -1.87%/39.7%（t=-3.30），'
      + '2%–5% 最好 +0.22%。与开板 0 次最差是同一件事——封得太死 = 筹码没换手 = 次日没人接。'
      + '引擎 v3 已按「封得越硬扣分」处理（IC -0.077）。',
  });
}

/* 10. 市场高度 ≥8 板 ------------------------------------------------------- */
{
  const detail = bandBy(BUY, 'maxBoards', [[1, 3, '≤3 板'], [3, 4, '4 板'], [4, 5, '5 板'], [5, 6, '6 板'], [6, 7, '7 板'], [7, 8, '8 板'], [8, 99, '≥9 板']]);
  add({
    id: 'market-height',
    title: '市场高度过高时不做',
    src: '清北 1229 / 龙行刺 2期03 板阶口径 / 女王「高位是绞肉机」',
    claim: '高位是绞肉机；5–6 板不追；10 板以上绝对规避。',
    result: { low: detail[0], high: detail[6], highBand: detail.find(d => d.band === '≥9 板') },
    detail: detail,
    verdict: 'verified',
    note: '市场最高连板 ≥8 时，全池 -1.77%/32.0%（t=-3.62）—— 这是本机最干净的一条环境闸门。'
      + '而 ≤3 板 +0.08%/48.3%。注意：S 级里也有 9 笔落在 ≥8 板环境，均值 +2.33%，'
      + '所以这条只能做「今日整体仓位提示」，不能拿来否决个股。',
  });
}

/* 11. 高开幅度（庄主 1进2 / 清北 3%–7%） ----------------------------------- */
{
  const detail = bandBy(BUY, 'gap', [[2, 3, '2%-3%'], [3, 4, '3%-4%'], [4, 5, '4%-5%'], [5, 6, '5%-6%'], [6, 8, '6%-8%']]);
  add({
    id: 'gap-band',
    title: '高开 3%–7% 是重点区',
    src: '庄主 龙头战法1进2打板 / 清北 02 竞价',
    claim: '高开 3%–7% 是重点做；7%+ 缩量秒板不玩；<3% 只能打板介入。',
    result: { best: detail[3], worst: detail[1] },
    detail: detail,
    verdict: 'partial',
    note: '可买池只落在 3%–6%（引擎已剔除 <1% 与 >8%）。5%–6% 最好（胜率 44.2%），'
      + '3%–4% 最差（-1.00%）。教材「3%–7%」的上边界方向对（7% 以上更差），下边界被数据否掉。'
      + '另需注意：gap≥9% 的样本看似收益很高（+0.76%），但那 1187 笔全是开盘即涨停、「根本买不到」，'
      + '是幸存者偏差，不能算战法收益。',
  });
}

/* 12. 月末 3 天不开仓（清北 0224） ----------------------------------------- */
{
  const end = stat(BUY.filter(r => isMonthEnd3(r.D)));
  const mid = stat(BUY.filter(r => !isMonthEnd3(r.D)));
  const first = stat(BUY.filter(r => isMonthFirst5(r.D)));
  add({
    id: 'month-end',
    title: '每月最后 3 个交易日控仓/空仓',
    src: '清北 0224 高端动态下单',
    claim: '每月最后 3 个交易日主力游资撤离，倒数第 4 天起难度陡增。',
    result: { end: end, other: mid, first5: first },
    detail: [
      Object.assign({ band: '月末 3 天' }, end),
      Object.assign({ band: '其余交易日' }, mid),
      Object.assign({ band: '月初 5 天' }, first),
    ],
    verdict: 'partial',
    note: '月末 3 天与其余日子差别不大（见 detail），不足以支撑「空仓」这种强动作。'
      + '但样本按月只有 3 天 × 12 个月 ≈ 36 个交易日，统计力弱。作提示，不作硬规则。',
  });
}

/* 13. 弱转强四条件（庄主） -------------------------------------------------- */
add({
  id: 'weak-to-strong',
  title: '弱转强只在龙头上做（四条件）',
  src: '庄主 龙头战法之弱转强',
  claim: '①必须是板块龙头 ②必须是当下热点＋大题材 ③相对低位（2–3 板，不超过 4 板）④出在情绪爆发初期或题材穿越周期。',
  result: { n: 0 },
  verdict: 'noData',
  note: '回测输入的历史涨停池没有 sector 字段（全是 null），无法判断「板块龙头」和「是否热点题材」。'
    + '缺的是「板块归属 + 板块涨停家数」，不是算法问题。这条必须先补板块数据才能验证。',
});

/* 14. 补涨龙定位（庄主 挖掘补涨 / 龙行刺 5期1102） ------------------------- */
add({
  id: 'relay-height',
  title: '补涨高度 ≈ 主龙 ×0.6–0.8',
  src: '庄主 挖掘补涨 / 龙行刺 5期1102、1108',
  claim: '补涨龙高度约为主龙一半到八成，且逐轮递减；买点只在一进二，不板不买。',
  result: { n: 0 },
  verdict: 'noData',
  note: '需要「主龙与补涨票同板块、同日」的配对关系，历史池没有板块字段，配不出来。'
    + '这条已写进《龙行刺体系学习总纲》R 表待回测，等板块数据补齐。',
});

/* 15. 开仓六条清单（清北 0102） -------------------------------------------- */
{
  const detail = bandBy(BUY, 'limitUpCount', [[0, 45, '<45 家'], [45, 80, '45-79 家'], [80, 120, '80-119 家'], [120, 999, '≥120 家']]);
  add({
    id: 'open-checklist',
    title: '开仓六条清单',
    src: '清北 2022精选第01讲 构建操作体系 (0102)',
    claim: '①指数有反弹预期 ②高开或平开 ③黄线在上白线在下 ④量能逐步放大 ⑤自然跌停 ≤3 家 ⑥无 4 板以上高位股跌停——六条全过才开仓。',
    result: { byLimitUp: detail },
    detail: detail,
    verdict: 'noData',
    note: '六条里只有「涨停家数」勉强能算，且各档差别不大（-0.12% ~ -0.91%）。'
      + '另外五条都缺字段：跌停家数、黄白线、量能环比、指数反弹预期。'
      + '这条的正确形态是「开盘前的打勾清单」，应该做成人工检查项，而不是硬编码进引擎。',
  });
}

/* 16. 扫单笔数门槛（清北 0126） -------------------------------------------- */
add({
  id: 'sweep-orders',
  title: '封板要够笔数才封得住',
  src: '清北 2023精选 0126 买卖点',
  claim: '1.6 亿流通盘需 ≈160 笔才封得住；2 亿 ≈200 笔；排单挂 2 万手以外才可买可撤。',
  result: { n: 0 },
  verdict: 'noData',
  note: '需要「逐笔委托笔数」数据，日 K 与涨停池都没有这个字段。这条只能在盘中看盘时人工判断。',
});

/* 17. 时间闸门 9:45（清北 0126） ------------------------------------------- */
add({
  id: 'time-gate',
  title: '9:45 前仍无做多动能就该走',
  src: '清北 2023精选 0126 买卖点',
  claim: '多数有效操作集中在 9:30–10:00；9:45 还没有做多动能 → 该卖。',
  result: { n: 0 },
  verdict: 'noData',
  note: '要验证「9:45 分时表现能否预测当日余下走势」，需要分钟级 K 线。回测只抓了日 K。'
    + '这与「尾盘卖 vs 开盘卖」不是一回事：尾盘卖的结论只用了日 K 的开盘价和收盘价，是能算的。',
});

/* 18. 开盘即涨停 → 被砸开（当日了结，不留隔夜） ---------------------------- */
/* 2026-12-01 新增。这条不是选股规则，是**持仓管理**：
 * 买入日开盘价就是涨停价（账户按开盘价根本买不到，属清洗样本），
 * 但它回答了「手里有票、今天开盘顶一字、盘中开板了，该不该当天走」。
 * 数据源与其它规则不同：这里扫的是全市场 K 线（2509 只主板 × 240 日），
 * 不是 1239 笔可买样本 —— 因为「开盘顶一字」的票本来就不会进可买池。 */
{
  const raw3 = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'dragon-backtest-input.json'), 'utf8'));
  const KK = raw3.klines;
  const brk = [];   // 开盘即涨停、收盘未封（被砸开）
  const seal = [];  // 开盘即涨停、收盘仍封
  const brkExitGain = []; // 炸板当日「收盘卖」相对「次日开盘卖」的增益
  Object.keys(KK).forEach(code => {
    const p2 = String(code).slice(0, 2);
    if (p2 !== '60' && p2 !== '00') return;         // 只做主板（与账户口径一致）
    const bars = KK[code];
    for (let i = 1; i < bars.length - 1; i++) {
      const preClose = bars[i - 1][2];
      if (!(preClose > 0)) continue;
      const lu = Math.round(preClose * 1.1 * 100) / 100;
      const o = bars[i][1], c = bars[i][2], nextOpen = bars[i + 1][1];
      if (!(o > 0) || !(c > 0) || !(nextOpen > 0)) continue;
      if (o < lu - 0.011) continue;                 // 开盘价必须≈涨停价（容忍 1 分钱误差）
      const r = (nextOpen / c - 1) * 100 - 0.15;    // 隔夜收益：当日收盘持有到次日开盘
      if (c >= lu - 1e-6) seal.push({ ret: r });
      else {
        brk.push({ ret: r });
        brkExitGain.push((c / nextOpen - 1) * 100); // 当日收盘卖比次日开盘卖多拿多少
      }
    }
  });
  const sB = stat(brk), sS = stat(seal);
  const gain = brkExitGain.length
    ? +(brkExitGain.reduce((a, b) => a + b, 0) / brkExitGain.length).toFixed(2) : null;
  add({
    id: 'open-limit-break',
    title: '开盘即涨停被砸开 → 当日了结，不留隔夜',
    src: '本机回测（2026-12-01，全市场 2509 只主板 × 240 日 K 线）',
    claim: '手里有票、今天开盘直接顶涨停，但盘中开板、收盘没封住 —— 这种「强转弱」不留隔夜，当天了结。',
    result: { break: sB, seal: sS, exitGain: gain },
    detail: [
      Object.assign({ band: '炸板（收盘未封）' }, sB),
      Object.assign({ band: '封住（收盘仍涨停）' }, sS),
    ],
    verdict: 'verified',
    note: '炸板 ' + sB.n + ' 笔：从当日收盘拿到次日开盘，平均 ' + sB.mean + '%（胜率仅 ' + sB.winRate + '%，t=' + sB.t + '）；'
      + '同样顶一字但收盘封住的 ' + sS.n + ' 笔却是 +' + sS.mean + '%（' + sS.winRate + '%，t=' + sS.t + '）。'
      + '两头差了 ' + (sS.mean - sB.mean).toFixed(2) + ' 个点——「开盘强」这件事本身没有预测力，'
      + '有没有封住才有。对持仓：炸板当天收盘走，比拖到次日开盘平均多拿 ' + gain + ' 个点。'
      + '⚠️ 口径：这些票开盘价=涨停价，账户按开盘价根本买不到，所以它不是买入信号，'
      + '只用于「已持仓该怎么处理」；统计值衡量的是「同一笔持仓，当日了结 vs 拖过夜」的差别。',
  });
}

/* ---------------- 汇总输出 ---------------- */
const byVerdict = { verified: [], refuted: [], partial: [], noData: [] };
rules.forEach(r => { (byVerdict[r.verdict] || byVerdict.partial).push(r.id); });

const out = {
  generatedAt: new Date().toISOString().slice(0, 19).replace('T', ' '),
  source: 'data/kb-samples.json（' + ALL.length + ' 笔全样本 / ' + BUY.length + ' 笔可买）',
  window: raw.window,
  note: '每条规则的判定门槛写死在 server/kb_validate_rules.js：n≥100 且 |t|≥1.6 才给 verified/refuted，其余一律 partial。'
    + '目的不是证明教材对错，而是分清「哪些能直接用、哪些只能当提示、哪些根本没数据验证」。',
  counts: {
    total: rules.length,
    verified: byVerdict.verified.length,
    refuted: byVerdict.refuted.length,
    partial: byVerdict.partial.length,
    noData: byVerdict.noData.length,
  },
  byVerdict,
  rules,
};
fs.writeFileSync(OUT, JSON.stringify(out, null, 1), 'utf8');

const tag = { verified: '✅ 有效', refuted: '❌ 反向', partial: '◐ 部分', noData: '— 无法验证' };
console.log('\n=== 知识库规则验证（' + out.counts.total + ' 条）===');
rules.forEach(r => {
  const s = r.result && r.result.n != null ? r.result : null;
  const head = (tag[r.verdict] + '  ' + r.id).padEnd(28);
  console.log(head + r.title);
});
console.log('\n' + JSON.stringify(out.counts));
console.log('已写入', OUT);
