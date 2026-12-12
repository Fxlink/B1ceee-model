/**
 * 持仓分析与操作建议引擎 v1
 * ------------------------------------------------------------------
 * 职责：
 *   1. 盈亏计算：市值 / 盈亏 / 盈亏比例 / 持仓占比
 *   2. 操作建议：卖出 / 继续持有 / 减仓 / 加仓 / 止损 / 止盈
 *   3. 建议依据：基于 ENGINE 六维评分、TACTICS 已验证战法结论、
 *      个股行情（涨跌/换手/量比/振幅）、持仓集中度与盈亏状态
 *   4. 标注更新时间与风险提示；不承诺收益
 *
 * 建议为规则化计算结果，不构成投资建议。
 */

const PORTFOLIO_VERSION = '1.0.0';
const HOLDINGS_KEY = 'stock_workbench_holdings_v1';

/** 默认持仓：用户真实持仓（仅浏览器 localStorage 为空时生效；已有持仓请在界面录入/编辑） */
const DEFAULT_HOLDINGS = [
  { code: '601086', name: '国芳集团', quantity: 1900, cost: 11.202, stop: 10.81, note: 'S 级 11-26 买入（真实持仓），成本 11.202 × 1900 股；T+1 于 11-27 可卖，止损参考 10.81（次日开盘执行线）', addedAt: '2026-11-26' },
  { code: '600227', name: '赤天化', quantity: 9300, cost: 3.416, stop: 3.296, note: 'A 级 11-26 买入（真实持仓），成本 3.416 × 9300 股；T+1 于 11-27 可卖，止损参考 3.296（次日开盘执行线）', addedAt: '2026-11-26' }
];

function num(v, fb = null) {
  return (v == null || v === '' || isNaN(v) || !isFinite(v)) ? fb : Number(v);
}
function round(v, n = 2) { return v == null || !isFinite(v) ? null : +Number(v).toFixed(n); }
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
/** 本地日期 YYYY-MM-DD（不能用 toISOString，那是 UTC，北京时间早上会差一天） */
function ymdLocal(d) {
  const t = d || new Date();
  const p = n => String(n).padStart(2, '0');
  return t.getFullYear() + '-' + p(t.getMonth() + 1) + '-' + p(t.getDate());
}
/** 评级归一化：'S'/'s'/'S 级' → 'S'；无法识别 → null */
function normGrade(g) {
  const x = String(g == null ? '' : g).trim().toUpperCase().charAt(0);
  return (x === 'S' || x === 'A' || x === 'B' || x === 'C') ? x : null;
}

function loadHoldings() {
  try {
    const raw = localStorage.getItem(HOLDINGS_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) return arr;
    }
  } catch (e) { /* 回退默认 */ }
  return JSON.parse(JSON.stringify(DEFAULT_HOLDINGS));
}

/** 只写本地缓存，不回传服务端（用于「服务端账本覆盖本地」时） */
function saveHoldingsLocal(arr) {
  try { localStorage.setItem(HOLDINGS_KEY, JSON.stringify(arr)); } catch (e) { /* 忽略 */ }
}

/**
 * 从服务端拉真实持仓账本。返回数组；服务端还没初始化过（updatedAt 为空）返回 null。
 * 放在服务端的原因：持仓是「每天操作完报给助手、由助手更新」的账本，
 * 只存浏览器 localStorage 的话助手根本改不到，换台机器也丢。
 */
async function loadHoldingsRemote() {
  try {
    const r = await fetch('api/holdings?t=' + Date.now(), { cache: 'no-store' });
    const j = await r.json();
    if (!j.ok || !j.data) return null;
    if (!j.data.updatedAt) return null;              // 服务端还没账本 → 交给本地初始化
    const arr = Array.isArray(j.data.holdings) ? j.data.holdings : [];
    return arr;
  } catch (e) { return null; }
}

/** 把本地持仓推给服务端（首次初始化用） */
function pushHoldings(arr) {
  try {
    return fetch('api/holdings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ holdings: arr })
    }).catch(() => null);
  } catch (e) { return null; }
}

/** 保存：本地缓存 + 服务端账本双写（服务端失败不影响本地流程） */
function saveHoldings(arr) {
  saveHoldingsLocal(arr);
  pushHoldings(arr);
}

/**
 * 对单条持仓生成分析 + 建议
 * @param h 持仓 {code,name,quantity,cost,note}
 * @param ctx { quote, analysis, tacticsEval, snapshotMeta, quoteTime, totalCost }
 */
/**
 * 今日复盘：回顾「今天这笔买入」的操作质量（买点/评级/仓位/当日结果），
 * 并点出「明天怎么做」的核心矛盾，衔接下方的次日执行单。
 * 教材依据：庄主竞价体系（9:25 窗口/高开4-7%/一字不买）+ 周期女王（九死处理/多表象）。
 * 输入 h=holding，ctx={ quote, snapshotStock }；纯函数，不臆造行情。
 */
function buildTodayReview(h, ctx) {
  const q = ctx.quote || {};
  const cost = num(h.cost, null);
  const qty = num(h.quantity, null);
  const price = num(q.price, null);
  const chg = num(q.changePct, null);   // 无行情必须是 null，不能兜底成 0（否则「没数据」被说成「今天没涨没跌」）
  const gap = num(q.gap, num(q.openChangePct, null));   // 今日高开幅度（若行情有提供）
  const isLimitUp = chg != null && chg >= 9.5;
  const note = h.note || '';
  const addedAt = h.addedAt || '';

  const checks = [];   // { ok:boolean, text:string }
  // 评级：优先用结构化字段 h.grade，其次从 note 文本兼容老数据。
  // 之前只从 note 正则抠，用户点一次「编辑」把备注清空，评级就丢了，于是出现「null 级」。
  const grade = normGrade(h.grade) || (/S 级|S级/.test(note) ? 'S' : /A 级|A级/.test(note) ? 'A' : null);

  // 1) 评级是否达标（2026-12-07 起只有 S 级允许下单，A 级只观察）
  if (grade === 'S') checks.push({ ok: true, text: `评级 S 级，符合「只做 S 级」纪律` });
  else if (grade === 'A') checks.push({ ok: false, text: `评级 A 级，按新纪律只观察不下单（T+1 回测开盘卖 -0.20%），属降标准买入` });
  else if (grade) checks.push({ ok: false, text: `评级 ${grade} 级，低于 S 级门槛，属降标准买入` });
  else checks.push({ ok: null, text: '未标注评级（导入的实盘持仓），按成交价与当日走势复盘' });

  // 2) 高开幅度是否在甜点区（4%~7%）
  if (gap != null) {
    if (gap >= 4 && gap <= 7) checks.push({ ok: true, text: `竞价高开 +${gap}%，落在 4%~7% 甜点区` });
    else if (gap > 7) checks.push({ ok: false, text: `竞价高开 +${gap}%，超出 7% 上沿，属追高（次日易吃溢价）` });
    else if (gap < 4) checks.push({ ok: false, text: `竞价高开 +${gap}%，低于 4%，承接力度偏弱` });
  }

  // 3) 仓位是否合规（S 级 20%）—— A 级不给仓位口径，未评级也不套上限
  const pct = num(h.positionPct, null);
  if (pct != null && grade === 'S') {
    const cap = 20;
    if (pct <= cap + 1e-6) checks.push({ ok: true, text: `仓位 ${round(pct, 1)}%，未超 S 级 ${cap}% 上限` });
    else checks.push({ ok: false, text: `仓位 ${round(pct, 1)}%，超出 S 级 ${cap}% 上限，集中度过高` });
  } else if (pct != null && grade === 'A') {
    checks.push({ ok: false, text: `仓位 ${round(pct, 1)}%，A 级按新纪律应为 0（只观察）` });
  } else if (pct != null) {
    checks.push({ ok: null, text: `仓位 ${round(pct, 1)}%，未标注评级，不套用 S 级仓位上限（可在「编辑」里补上评级）` });
  }

  // 4) 当日结果（封板 / 逼近涨停 / 走弱）—— 没有行情就直接说明，不猜
  if (price == null || chg == null) {
    checks.push({ ok: null, text: '今日行情没取到（现价为 —），没法复盘当日走势；先确认「启动工作台.bat」在跑，再点右上「立即刷新」' });
  } else if (isLimitUp) {
    checks.push({ ok: true, text: `今日 ${price} 元 +${round(chg, 2)}% 封死涨停，资金认可` });
  } else if (chg >= 5) {
    checks.push({ ok: true, text: `今日 +${round(chg, 2)}% 走强（收 ${price} 元），但未封板，次日需防溢价兑现` });
  } else if (chg < 0) {
    checks.push({ ok: false, text: `今日 ${round(chg, 2)}%（收 ${price}），买入即亏，需复盘选票/买点` });
  } else {
    checks.push({ ok: null, text: `今日 +${round(chg, 2)}%（收 ${price}），走势平淡` });
  }

  // 5) 明日核心矛盾
  let tomorrow = '';
  if (price == null || chg == null) {
    tomorrow = '先补上今日行情再做明日计划：没有现价，止损线、减仓档位都算不准，别凭记忆下单。';
  } else if (isLimitUp) tomorrow = '明日核心矛盾是「能否连板」：竞价高开续强则持有，10:30 前不能封住涨停即预期落空，果断减仓。';
  else if (chg >= 5) tomorrow = '今日未封板，明日重点看「强者恒强能否延续」：高开续强持有，低开/走弱则警惕溢价兑现，跌破止损无条件离场。';
  else tomorrow = '今日走弱，明日按止损纪律执行：跌破止损次日开盘离场，不恋战、不摊薄。';

  // 汇总：有没有硬伤
  const bad = checks.filter(c => c.ok === false);
  const good = checks.filter(c => c.ok === true);
  const verdict = bad.length
    ? { level: 'warn', text: '这笔操作有 ' + bad.length + ' 处偏离纪律，需重点复盘' }
    : (good.length >= 3 ? { level: 'good', text: '操作基本符合小冰第一步纪律' } : { level: 'neutral', text: '操作待进一步确认' });

  return {
    verdict,
    grade,
    checks,
    tomorrow,
    addedAt,
    cost, qty
  };
}

/**
 * 实时操作指令：结合「当前时间」+「实时行情」，套用教材盘中时间硬规则，
 * 实时给出「现在这一刻该做什么」（清仓/减仓/持有/竞价准备）。
 * 这是把 buildNextDayPlan 的"次日静态计划"升级为"当前实时指令"的核心。
 *
 * 时间硬规则（教材）：
 *   - 9:15–9:25 竞价：不挂单、只看；9:24:40–9:25 强转弱只记为信号，9:30 开盘后按开盘价减仓
 *   - 9:30–10:00 开盘半小时：冲高未封板则分批减仓
 *   - 10:30 时间硬阈值：仍未封涨停（次日连板预期落空）→ 无条件降/清仓
 *   - 13:00–14:30 午后：跌破均价/成本30分钟不收回、炸板不回封 → 清仓
 *   - 14:30–15:00 尾盘：未达预期 → 清仓，不留隔夜不确定性
 * 输入：h=holding，ctx={ quote, now(Date), isTodayT1(是否今日买入不可卖) }。
 */
function buildRealtimeAction(h, ctx) {
  const q = ctx.quote || {};
  const price = num(q.price, null);
  const cost = num(h.cost, null);
  const chg = num(q.changePct, null);
  const preClose = num(q.preClose, null);
  const isLimitUp = chg != null && chg >= 9.5;
  const now = ctx.now || new Date();
  const isTodayT1 = !!ctx.isTodayT1;   // 今日买入 → T+1 不可卖，只能"持有观察"或"明日计划"

  // 关键价位
  const up = preClose != null ? round(preClose * 1.10) : (price != null ? round(price * 1.10) : null); // 涨停价
  const stop = num(h.stop, null);
  const breakEven = cost != null ? round(cost * 1.0015) : null;

  const hm = now.getHours() * 100 + now.getMinutes();
  const isTradingDay = ![0, 6].includes(now.getDay());

  // 非交易日 / 盘前盘后
  if (!isTradingDay) return { now, phase: 'closed', phaseLabel: '周末休市', action: '休市', level: 'neutral', lines: ['非交易日，无需盘中操作，可提前看次日执行单。'] };
  if (hm < 915) return { now, phase: 'pre', phaseLabel: '盘前（<9:15）', action: '盘前准备', level: 'neutral', lines: ['盘前：核对持仓成本、止损线，等待竞价。', '9:15 起看竞价红绿柱，不急于操作。'] };
  if (hm >= 1500) return { now, phase: 'closed', phaseLabel: '已收盘（≥15:00）', action: '已收盘', level: 'neutral', lines: ['收盘后：复盘今日走势，次日按执行单纪律操作。'] };

  // ---- 盘中各阶段 ----
  const phase = hm < 925 ? { key: 'auction', label: '竞价 9:15–9:25' }
    : hm < 1000 ? { key: 'open', label: '开盘半小时 9:30–10:00' }
    : hm < 1030 ? { key: 'early', label: '早盘 10:00–10:30' }
    : hm < 1430 ? { key: 'afternoon', label: '午后 10:30–14:30' }
    : { key: 'tail', label: '尾盘 14:30–15:00' };

  const lines = [];
  let action = '持有观察', level = 'neutral';

  // 盘中没有现价：不要拿 0% 冒充「走势平淡」，直接说明取不到行情
  if (price == null || chg == null) {
    return { now, phase: phase.key, phaseLabel: phase.label, action: '行情未取到', level: 'warn', isTodayT1,
      lines: ['这只票此刻没有现价（行情接口没返回），先点右上「立即刷新」。',
        '拿到真实价格之前不做任何买卖判断——没有价就没有止损位、没有减仓档。'] };
  }

  // T+1：今日买入不可卖，统一先提示
  if (isTodayT1 && phase.key !== 'auction') {
    lines.push('今日买入，T+1 规则下当日不能卖出，只能持有观察，明日再执行卖出纪律。');
  }

  // 竞价阶段
  if (phase.key === 'auction') {
    if (isTodayT1) {
      action = '竞价观察（今日买入不可卖）';
      lines.push('今日买入的票 T+1 不可卖，竞价只看不动。');
      lines.push('若竞价强转弱（红柱缩短绿柱增长），明日开盘优先处理。');
    } else {
      action = '竞价判断';
      lines.push('9:15–9:20 可撤单区：主力常诱多/诱空，只看不挂单。');
      lines.push('9:20–9:25 真实竞价：看红绿柱增减判断强转弱/弱转强。');
      lines.push('9:24:40–9:25 若明显强转弱（高开不足或断崖撤单），记为信号；9:30 开盘后按开盘价减仓（做不到 9:24 挂单/9:25 撮合）。');
      if (stop != null) lines.push(`跌破止损参考 ${stop} 元则次日开盘执行离场。`);
    }
    return { now, phase: phase.key, phaseLabel: phase.label, action, level, lines };
  }

  // ---- 实时行情判断（开盘后）----
  // 0) 开盘即涨停 → 盘中炸板：本机硬证据，当天了结，不留隔夜（优先级最高）
  //    回测（全市场 2509 只主板 × 240 日 K 线，2026-12-01）：
  //      开盘顶一字但**收盘没封住** 469 笔 → 从当日收盘拿到次日开盘 −3.11%、胜率 17.1%、t=−17.61
  //      同样顶一字但**收盘封住**  1628 笔 → +4.78%、胜率 75.2%、t=35.62
  //    → 当日收盘卖比拖到次日开盘平均多拿 3.22 个点。「开盘强」本身没有预测力，封没封住才有。
  //    ⚠️ 只用于「已持仓怎么处理」：开盘价=涨停价的票按开盘价根本买不到，
  //       所以它不是买入信号（与 server/kb_validate_rules.js 第 18 条 open-limit-break 同源）。
  const openPx = num(q.open, null);
  const openAtLimit = openPx != null && up != null && openPx >= up - 0.011;
  const brokenToday = openAtLimit && !isLimitUp && price != null && price < up - 0.011;
  if (brokenToday) {
    lines.push(`今天开盘就顶在涨停价 ${up} 元，现在 ${price} 元已经砸开——这是「强转弱」。`);
    if (isTodayT1) {
      action = '开盘炸板（今日不可卖，明日果断处理）'; level = 'danger';
      lines.push('今日买入受 T+1 约束不可卖，明日开盘不留恋，按纪律直接离场。');
    } else {
      action = '炸板了结（不留隔夜）'; level = 'danger';
      lines.push('本机 469 笔同类样本：炸板后拿到次日开盘平均 −3.11%，只有 17.1% 能高开；同样顶一字但收盘封住的 1628 笔是 +4.78%。');
      lines.push('不要等 14:50 尾盘窗口——那条是给「开盘没顶一字」的票用的。现价直接了结，不留隔夜。');
    }
  }
  // 1) 封板：持有
  else if (isLimitUp) {
    if (isTodayT1) { action = '封板持有（今日不可卖）'; level = 'good'; }
    else { action = '封板持有'; level = 'good'; }
    lines.push(`现价 ${price != null ? price + ' 元' : ''} +${round(chg, 2)}% 封死涨停，资金认可，继续持有。`);
    lines.push('盯封单量：封单持续放大、不开板则安全；反复开板则警惕炸板回落。');
  }
  // 2) 跌破止损：立即执行
  else if (stop != null && price != null && price <= stop) {
    if (isTodayT1) { action = '跌破止损（今日不可卖，明日开盘执行）'; level = 'danger'; }
    else { action = '清仓（跌破止损）'; level = 'danger'; }
    lines.push(`现价 ${price} 元已跌破止损线 ${stop} 元，${isTodayT1 ? '今日 T+1 不可卖，明日开盘无条件离场' : '立即无条件离场'}。`);
    lines.push('不补仓、不摊薄、不做T，等待不是理由。');
  }
  // 3) 时间硬阈值：10:30 后仍未封涨停
  else if (hm >= 1030 && !isLimitUp) {
    if (isTodayT1) { action = '10:30 未封板（今日不可卖，明日优先处理）'; level = 'warn'; }
    else { action = '减仓/清仓（10:30 未封板）'; level = 'warn'; }
    lines.push(`已过 10:30，仍未封住涨停${up != null ? ' ' + up + ' 元' : ''}，连板预期落空。`);
    lines.push(isTodayT1 ? '今日 T+1 不可卖，明日开盘优先降仓/清仓。' : '按教材"次日冲高即卖"+佛山首板 10:30 硬阈值，降仓至轻仓或清仓。');
  }
  // 4) 冲高未封板（早盘）
  else if (phase.key === 'open' || phase.key === 'early') {
    if (chg >= 3) { action = '冲高未封板，择机减仓'; level = 'warn'; lines.push(`现价 +${round(chg, 2)}% 冲高但未封板，按纪律分批减仓锁利。`); }
    else if (chg < 0) { action = '走弱，警惕'; level = 'warn'; lines.push(`现价 ${round(chg, 2)}% 走弱，观察能否收回，跌破止损即执行。`); }
    else { action = '持有观察'; lines.push(`现价 ${round(chg, 2)}%，走势平淡，等待方向。`); }
    if (isTodayT1) lines.push('今日 T+1 不可卖，以上动作明日执行。');
  }
  // 5) 午后/尾盘
  else {
    if (chg < 0 && breakEven != null && price != null && price < breakEven) {
      action = '午后走弱，清仓'; level = 'danger';
      lines.push(`现价 ${price} 元已跌破保本价 ${breakEven} 元，午后 30 分钟不收回则清仓。`);
    } else if (phase.key === 'tail') {
      action = '尾盘处理'; level = 'warn';
      lines.push('已到尾盘，全天未达预期则处理完毕，不留隔夜不确定性。');
    } else {
      action = '持有观察'; level = 'neutral';
      lines.push(`午后 ${round(chg, 2)}%，未触发减仓/止损，继续持有。`);
    }
    if (isTodayT1) lines.push('今日 T+1 不可卖，明日开盘执行。');
  }

  return { now, phase: phase.key, phaseLabel: phase.label, action, level, lines, price, stop, up, isLimitUp, isTodayT1 };
}

function analyzeHolding(h, ctx) {
  const q = ctx.quote || {};
  const price = num(q.price, null);
  const cost = num(h.cost, null);
  const qty = num(h.quantity, null);

  const marketValue = (price != null && qty != null) ? price * qty : null;
  const costValue = (cost != null && qty != null) ? cost * qty : null;
  const profit = (marketValue != null && costValue != null) ? marketValue - costValue : null;
  const profitPct = (price != null && cost != null && cost > 0) ? (price / cost - 1) * 100 : null;

  // 仓位占比 = 该票市值 / 总资金。总资金优先用「本金」（用户可在页面设置），
  // 拿不到本金才退回「全部持仓市值之和」。
  // ⚠ 旧版在 holdingCount===1 时直接假定 100% 仓位，只要只有一只持仓就会算出
  //   「持仓占比 100% → 过度集中 → 减仓」的假信号；本金 10 万买 1705 元其实只占 1.7%。
  const capital = num(ctx.totalCapital, null);
  const baseValue = (capital != null && capital > 0) ? capital
    : (num(ctx.totalValue, 0) > 0 ? num(ctx.totalValue, 0) : null);
  const positionPct = (marketValue != null && baseValue != null && baseValue > 0)
    ? marketValue / baseValue * 100 : null;

  // 没有现价时 changePct 必须是 null，不能兜底成 0——否则页面会显示
  // 「今日 0%，走势平淡」，把「没取到行情」伪装成「今天没涨没跌」。
  const chg = num(q.changePct, null);
  const turnover = num(q.turnoverRate, null);
  const volRatio = num(q.volumeRatio, null);
  const amplitude = num(q.amplitude, null);
  const isLimitUp = chg != null && chg >= 9.5;
  const isLimitDown = chg != null && chg <= -9.5;

  // 止损价：优先 holding.stop 字段，否则从 note 文本解析「止损参考 X」/「止损 X」
  let stopPrice = num(h.stop, null);
  if (stopPrice == null) {
    const m = /止损(?:参考|价)?\s*[:：]?\s*(\d+(?:\.\d+)?)/.exec(h.note || '');
    if (m) stopPrice = Number(m[1]);
  }

  // T+1：是否今日买入（今日不可卖）。addedAt 等于今日 → 今日买入。
  // ⚠ 用 UTC 的 toISOString 会在北京时间 0:00-8:00 判成前一天，这里改成本地日期。
  const isTodayT1 = !!h.addedAt && String(h.addedAt).slice(0, 10) === ymdLocal(new Date());

  const ind = ctx.analysis || {};
  const score = num(ind.score, null);
  const riskLevel = num(ind.riskLevel, 2);
  const dimensions = ind.dimensions || {};
  const trendScore = num(dimensions.trend && dimensions.trend.score, null);
  const techScore = num(dimensions.tech && dimensions.tech.score, null);

  const tactics = ctx.tacticsEval || {};
  const effectiveHits = (tactics.hits || []).filter(x => x.hit && !x.isRisk);
  const validHits = effectiveHits.filter(x => !(tactics.ineffectiveHits || []).some(y => y.id === x.id));
  const hasRiskSignal = (tactics.hits || []).some(x => x.hit && x.isRisk);
  const hasValidTactic = validHits.length > 0;

  // ---------- 建议规则（优先级从高到低）----------
  let action, level, reasons = [], riskNotes = [];

  // 1) 止损：跌破止损线（优先用 holding.stop＝买入价×0.965，即 -3.5% 战法口径）
  // ⚠ 旧版只认 profitPct <= -7%，等于把 -3.5% 的止损纪律放宽一倍，
  //   出现「已跌破止损线却提示继续持有」的严重错误。
  const STOP_LOSS_PCT = -7;   // 没录止损价时的兜底阈值
  const stopBroken = (stopPrice != null && price != null && price <= stopPrice);
  const deepLoss = (profitPct != null && profitPct <= STOP_LOSS_PCT);
  if (stopBroken || deepLoss || isLimitDown) {
    action = '止损';
    level = 'danger';
    if (stopBroken) {
      reasons.push(`现价 ${price} 元已跌破止损线 ${stopPrice} 元（买入价 ×0.965），按纪律无条件离场`);
    } else if (deepLoss) {
      reasons.push(`浮亏 ${profitPct != null ? round(profitPct, 2) + '%' : 'N/A'}，已触及 ${STOP_LOSS_PCT}% 兜底止损线${isLimitDown ? '，且今日跌停' : ''}`);
    } else {
      reasons.push('今日跌停，按纪律离场');
    }
    reasons.push('战法风控纪律：跌破预设止损位无条件离场，避免小亏拖成大亏');
  }
  // 2) 止盈：盈利超过阈值 或 高位滞涨
  else if (profitPct != null && profitPct >= 20) {
    action = '止盈';
    level = 'warn';
    reasons.push(`浮盈 ${round(profitPct, 2)}%，已达到 20% 分批止盈参考线`);
    if (hasRiskSignal) reasons.push('触发「物极必反」风险信号，一致见顶概率上升，宜减仓锁定利润');
  }
  // 3) 卖出：涨停/高位 + 无有效战法支撑 + 风险信号
  else if ((isLimitUp || hasRiskSignal) && !hasValidTactic) {
    action = '卖出';
    level = 'danger';
    if (isLimitUp) reasons.push(`今日涨停 +${round(chg, 2)}%，但无有效战法支撑，追高/持有风险收益比不佳`);
    if (hasRiskSignal) reasons.push('触发「物极必反」风险：大涨但缩量，一致见顶概率上升');
    if (turnover > 20) reasons.push(`换手率 ${round(turnover, 1)}% 偏高，筹码剧烈换手，波动风险大`);
  }
  // 4) 减仓：持仓过度集中 或 风险等级高 或 涨停封板不牢
  else if ((positionPct != null && positionPct >= 80) || riskLevel >= 4 || (isLimitUp && turnover > 15)) {
    action = '减仓';
    level = 'warn';
    if (positionPct != null && positionPct >= 80) reasons.push(`持仓占比 ${round(positionPct, 1)}%，单一标的过度集中，组合风险高`);
    if (riskLevel >= 4) reasons.push(`综合风险等级 ${riskLevel}/4（高），${round(amplitude, 1)}% 振幅下波动剧烈`);
    if (isLimitUp && turnover > 15) reasons.push(`涨停但换手率高达 ${round(turnover, 1)}%，封板不牢、分歧大，需防炸板回落`);
    if (hasValidTactic) reasons.push(`虽有有效战法支撑（${validHits.map(x => x.name).join('、')}），但仓位管理优先，建议降低集中度`);
  }
  // 5) 加仓：盈利 + 有效战法 + 风险可控 + 仓位不重
  else if (profitPct != null && profitPct > 0 && profitPct < 15 && hasValidTactic && riskLevel <= 2 &&
           (positionPct == null || positionPct < 40)) {
    action = '加仓';
    level = 'good';
    reasons.push(`浮盈 ${round(profitPct, 2)}%，趋势健康，命中有效战法（${validHits.map(x => x.name).join('、')}）`);
    reasons.push(`风险等级 ${riskLevel}/4 可控，持仓占比 ${positionPct != null ? round(positionPct, 1) + '%' : '较低'}，可适度加仓`);
  }
  // 6) 默认继续持有
  else {
    action = '继续持有';
    level = 'neutral';
    if (profitPct != null) {
      reasons.push(`浮动盈亏 ${(profitPct >= 0 ? '+' : '') + round(profitPct, 2)}%，未触发止损/止盈/减仓条件`);
    } else if (price == null) {
      reasons.push('现价还没取到，暂按「持有 + 盯止损」处理；行情一到这里自动重算');
    } else {
      reasons.push('未录入持股数量，浮动盈亏金额无法计算');
    }
    if (score != null) reasons.push(`综合评分 ${score}，趋势分 ${trendScore != null ? trendScore : '—'}、技术分 ${techScore != null ? techScore : '—'}`);
    if (hasValidTactic) reasons.push(`命中有效战法：${validHits.map(x => x.name).join('、')}`);
    if (!hasValidTactic) reasons.push('暂无有效战法信号，保持观察，不盲目加仓');
  }

  // ---------- 风险提示 ----------
  if (positionPct != null && positionPct >= 80) riskNotes.push('⚠ 全仓/重仓单一标的：任何个股利空都会直接冲击整体资金，缺乏缓冲');
  if (isLimitUp && turnover > 15) riskNotes.push('⚠ 涨停伴随高换手：分歧巨大，次日若不能延续强势易出现回落');
  if (hasRiskSignal) riskNotes.push('⚠ 物极必反信号：一致缩量上涨后往往反转，避免在高位加仓');
  if (turnover > 20) riskNotes.push(`⚠ 换手率 ${round(turnover, 1)}%（>20%）：短期筹码不稳定，属高风险博弈`);
  if (volRatio != null && volRatio < 0.8 && chg > 5) riskNotes.push(`⚠ 大涨但量比仅 ${round(volRatio, 2)}：缩量上涨，动能存疑`);
  if (amplitude > 8) riskNotes.push(`⚠ 日内振幅 ${round(amplitude, 1)}%：波动剧烈，需严格设置席位止损`);
  if (qty == null) riskNotes.push('⚠ 未录入持股数量：市值/盈亏金额无法计算，请点击「编辑」补充真实股数');
  if (score != null && score < 45) riskNotes.push(`⚠ 综合评分 ${score} 偏低：技术面支撑不足`);

  // 失效战法警示
  const ineff = (tactics.ineffectiveHits || []);
  if (ineff.length) riskNotes.push(`⚠ 命中的 ${ineff.map(x => x.name).join('、')} 经历史回测单独使用失效，不作为持有/加仓依据`);

  // ---- T+1 口径修正 ----
  // 当日买入的票今天根本卖不出去，给「卖出/止损/止盈」等于让人做办不到的动作。
  // 改成「明日执行」的动作名，今天的任务只剩盯盘 + 记住明日价位。
  let actionToday = action;
  if (isTodayT1 && /^(卖出|止损|止盈)$/.test(action)) {
    actionToday = '明日' + action;
    reasons.unshift(`T+1：今天买入的今天不能卖，上面这条是「明日开盘」的执行预案，今天不动手`);
  }

  return {
    code: h.code,
    name: h.name || (ctx.snapshotStock && ctx.snapshotStock.name) || h.code,
    note: h.note || '',
    quantity: qty,
    cost,
    price: round(price),
    changePct: round(chg),
    marketValue: round(marketValue),
    costValue: round(costValue),
    profit: round(profit),
    profitPct: round(profitPct),
    positionPct: round(positionPct, 1),
    turnover: round(turnover, 1),
    score,
    riskLevel,
    isLimitUp,
    hasValidTactic,
    isTodayT1,
    validTactics: validHits.map(x => x.name),
    todayReview: buildTodayReview(Object.assign({}, h, { positionPct }), ctx),
    realtimeAction: buildRealtimeAction(Object.assign({}, h, { stop: stopPrice }), {
      quote: q, now: new Date(), isTodayT1
    }),
    recommendation: {
      action: actionToday,
      level,
      reasons,
      riskNotes,
      updatedAt: ctx.quoteTime || new Date().toISOString(),
      disclaimer: '规则化计算结果，不构成投资建议、不承诺收益；请结合自己的风险承受能力独立决策。'
    },
    executionPlan: buildNextDayPlan({
      action, level, price, cost, qty, positionPct, profitPct,
      chg, turnover, isLimitUp, isLimitDown, riskLevel, hasValidTactic,
      quoteTime: ctx.quoteTime || new Date().toISOString()
    })
  };
}

/**
 * 次日(T+1)执行单生成器
 * ------------------------------------------------------------------
 * 把"减仓/持有/止损"翻译成四件可执行的事：
 *   1. 具体价位（涨停/跌停/成本/保本/两档减仓/止损/破位/竞价分界）
 *   2. 明确时间（9:15-9:20、9:20-9:25、9:24:40、10:30、14:30 等硬阈值）
 *   3. 触发条件 + 对应动作（含"什么情况下不减仓"）
 *   4. 具体股数（按 100 股整手向下取整）
 * 规则化生成，任意持仓通用；价位仅由今收价/成本按固定比例推算，不臆造未来行情。
 * 教材依据：集合竞价(9:20分水岭/9:24:40-55竞价定案/强转弱；用户按9:30开盘价成交)、佛山低位首板(10:30前后/次日冲高卖)、
 *           物极必反、龙虎榜(量化席位与一日游席位次日早盘砸盘)。
 */
function buildNextDayPlan(o) {
  const P = num(o.price, null);
  if (P == null || P <= 0) return null;

  const C = num(o.cost, P);
  const Q = num(o.qty, null);
  const chg = num(o.chg, 0);
  const isLimitUp = !!o.isLimitUp;
  const action = o.action || '继续持有';
  const quoteTime = o.quoteTime || new Date().toISOString();

  const lot = v => (v == null ? null : Math.max(0, Math.floor(v / 100) * 100));
  const allShares = Q;
  const halfShares = Q != null ? lot(Q * 0.5) : null;
  const restShares = (Q != null && halfShares != null) ? Q - halfShares : null;
  const sh = v => v == null ? '按实际持仓' : `${Number(v).toLocaleString('zh-CN')} 股`;
  const pr3 = v => Number(v).toFixed(3);   // 成本价保留 3 位（如 4.615）
  const pr2 = v => Number(v).toFixed(2);   // 交易价保留 2 位（如 4.40）

  // ---------- 关键价位（主板 ±10%；除权除息日以交易所公布为准）----------
  // 统一格式化为字符串，保证 4.40 / 4.615 这类精度不会在显示时丢失
  const up = pr2(round(P * 1.10));
  const down = pr2(round(P * 0.90));
  const preClose = pr2(chg !== 0 ? round(P / (1 + chg / 100)) : round(P));
  const costTxt = pr3(C);                              // 成本保留 3 位（如 4.615）
  const breakEven = pr2(round(C * 1.0015));            // 含双边费用约 0.15% 的保本价
  const trim1Lo = pr2(round(P * 1.03)), trim1Hi = pr2(round(P * 1.05));  // 第一减仓区 +3%~+5%
  const trim2Lo = pr2(round(P * 1.07)), trim2Hi = up;                     // 第二减仓区 +7%~涨停
  const stop = pr2(round(Math.min(P * 0.985, Math.max(C * 0.96, P * 0.97)))); // 止损，恒低于现价
  const breakdown = pr2(round(P * 0.955));             // 破位清仓线
  const gapStrong = pr2(round(P * 1.02));              // 竞价强势分界 +2%
  const gapWeak = pr2(round(P * 0.985));               // 竞价弱势分界 -1.5%
  const flatLo = pr2(round(P * 0.99));                 // 平开下沿

  const prices = [
    { label: '明日涨停', value: up, note: '封住且封单稳才可留仓', tone: 'danger' },
    { label: '明日跌停', value: down, note: '触及即转风险控制', tone: 'danger' },
    { label: '持仓成本', value: costTxt, note: '你的实际买入价', tone: 'neutral' },
    { label: '保本价', value: breakEven, note: '含约0.15%费用，低于此即实亏', tone: 'warn' },
    { label: '减仓一区', value: `${trim1Lo} ~ ${trim1Hi}`, note: '冲高 +3%~+5% 未封板', tone: 'warn' },
    { label: '减仓二区', value: `${trim2Lo} ~ ${trim2Hi}`, note: '逼近涨停但不封', tone: 'warn' },
    { label: '止损价', value: stop, note: '跌破无条件离场', tone: 'danger' },
    { label: '破位清仓', value: breakdown, note: '跌破不再等反弹', tone: 'danger' },
    { label: '竞价强/弱分界', value: `${gapStrong} / ${gapWeak}`, note: '高开>+2% 强，低开<-1.5% 弱', tone: 'neutral' }
  ];

  // ---------- 分时时间轴（用户要的"多少点前没涨停要走"）----------
  const timeline = [
    {
      time: '09:15–09:20', phase: '竞价可撤单区', level: 'neutral',
      condition: '可撤单，主力常在此做诱多/诱空，红绿柱不代表真实意图',
      action: '只看不挂单；不因高开挂单、不追'
    },
    {
      time: '09:20–09:25', phase: '真实竞价', level: 'neutral',
      condition: '9:20 后不可撤单，量价形态为主力真实看法；看红柱/绿柱增减与量比',
      action: `判定强转弱/弱转强：红柱缩短绿柱增长=强转弱；绿柱缩短红柱增长=弱转强`
    },
    {
      time: '09:24:40–09:25', phase: '竞价定案（观察）', level: 'danger',
      condition: `竞价定为强转弱（高开 < +2% 或低于 ${gapWeak} 元、红柱断崖式撤单）`,
      action: `记为待执行，9:30 开盘后按开盘价减仓 ${sh(halfShares)}；教材：断崖式撤单是主力诱多，竞价砸胜率高`
    },
    {
      time: '09:25', phase: '竞价定档', level: 'warn',
      condition: `高开 ≥ ${gapStrong} 元(+2%) / 平开 ${flatLo}~${gapStrong} 元 / 低开 < ${gapWeak} 元`,
      action: `高开可等冲高；平开观察 10:00 前能否上攻；低开或强转弱则开盘即减 ${sh(halfShares)}`
    },
    {
      time: '09:30–10:00', phase: '开盘半小时', level: 'warn',
      condition: `冲高至 ${trim1Lo}~${trim2Hi} 元但未能封住涨停 ${up} 元；或封板后反复开板`,
      action: `分批减仓：第一档 ${trim1Lo}~${trim1Hi} 减 ${sh(halfShares)}；触 ${trim2Lo}~${up} 未封再减剩余`
    },
    {
      time: '10:30', phase: '时间硬阈值 ■', level: 'danger',
      condition: `截至 10:30 仍未封住涨停 ${up} 元（今日涨停后的次日连板预期落空）`,
      action: `无条件降至轻仓/清仓：卖出 ${sh(restShares)}。依据：教材"次日冲高即卖"与佛山首板 10:30 前后观察窗口，本战法把 10:30 定为早盘冲高窗口结束的规则化硬阈值；量化/一日游席位多在早盘兑现`
    },
    {
      time: '13:00–14:30', phase: '午后', level: 'danger',
      condition: `跌破分时均价或跌破成本 ${costTxt} 元且 30 分钟不收回；或炸板后不回封；或换手继续 >15% 放量滞涨`,
      action: `不再等待，清掉剩余 ${sh(restShares)}；物极必反——分歧转一致失败即离场`
    },
    {
      time: '14:30–15:00', phase: '尾盘', level: 'warn',
      condition: '全天未达止盈目标、且未形成强势封板',
      action: `尾盘前处理完毕，不留隔夜不确定性；本战法不做无纪律的隔夜博弈`
    }
  ];

  // ---------- 情景分支：明确"什么情况下不减仓"----------
  const branches = [
    {
      scenario: '可继续持有（不减）', level: 'good',
      condition: `开盘快速封住 ${up} 元涨停，封单持续放大、不开板；成交缩量；板块延续强势；换手 <15%`,
      action: `可暂留 ${sh(restShares)} 观察，但全仓/重仓(${round(o.positionPct, 1)}%)仍建议至少减出 ${sh(halfShares)} 降集中度`
    },
    {
      scenario: '减仓（不追加）', level: 'warn',
      condition: `高开冲高 ${trim1Lo}~${trim2Hi} 未封板；或高换手 >15% 放量滞涨；或量比异常放大`,
      action: `第一档 ${trim1Lo}~${trim1Hi} 减 ${sh(halfShares)}；第二档 ${trim2Lo}~${trim2Hi} 减 ${sh(restShares)}，两档合计清仓 ${sh(allShares)}；禁止因浮盈加仓`
    },
    {
      scenario: '立即清仓', level: 'danger',
      condition: `跌破 ${stop} 元止损；或跌破 ${breakdown} 元破位；或 10:30 前未涨停且已走弱；或龙虎榜出现一日游/量化席位净卖`,
      action: `全部卖出 ${sh(allShares)}，不补仓、不摊薄、不做 T`
    }
  ];
  if (action === '止损' || action === '卖出') {
    branches.unshift({
      scenario: '本单优先执行：尽快离场', level: 'danger',
      condition: '当前建议已是止损/卖出，次日不再等待反弹确认',
      action: `9:30 开盘后按开盘价卖出 ${sh(allShares)}（做不到 9:24 挂单/9:25 撮合）；反弹至保本价 ${breakEven} 附近是减亏机会而非持有理由`
    });
  }

  // ---------- 可照抄的条件单 ----------
  const orders = [
    { id: 'A', trigger: `09:24:40–09:25 竞价强转弱，或开盘价 < ${gapStrong} 元(高开不足+2%)、尤其低于 ${gapWeak} 元(低开>1.5%)`, price: '9:30 开盘价附近', shares: sh(halfShares), note: '第一批' },
    { id: 'B', trigger: `价格进入 ${trim1Lo}~${trim1Hi} 且未封涨停`, price: `${trim1Lo}~${trim1Hi}`, shares: sh(halfShares), note: '冲高分批' },
    { id: 'C', trigger: `10:30 仍未封住 ${up} 元`, price: '市价', shares: sh(restShares), note: '时间硬阈值' },
    { id: 'D', trigger: `价格跌破 ${stop} 元`, price: `${stop} 以下`, shares: sh(allShares), note: '止损全清' },
    { id: 'E', trigger: `14:30 仍未达预期`, price: '市价', shares: sh(restShares), note: '尾盘清理' }
  ];

  const checklist = [
    `行情基准：今收 ${P} 元 / 昨收 ${preClose} 元，数据时间 ${quoteTime}；明日涨跌停价若遇除权除息以交易所公布为准`,
    '竞价红绿柱、封单量、分时均价、龙虎榜席位需在通达信人工复核，本系统无盘口数据',
    isLimitUp ? '今日为涨停板：次日核心矛盾是"能否连板"，10:30 未封板即视为预期落空' : '今日非涨停：按趋势与止损位管理，10:30 未走强同样降仓',
    '单日账户回撤达 2% 停止开新仓；连续两笔止损次日休战',
    '所有价位为规则化推算，成交价以实际盘面为准；滑点与涨跌停不可成交未计入'
  ];

  return {
    meta: {
      title: '次日(T+1)操作执行单',
      action,
      basedOn: `今收 ${pr2(P)} 元 / 成本 ${costTxt} 元 / 持股 ${Q != null ? sh(Q) : '未录入'}`,
      quoteTime,
      limitUp: up,
      limitDown: down,
      isLimitUp
    },
    prices, timeline, branches, orders, checklist,
    disclaimer: '以上为规则化推演的价位与时间纪律，不构成投资建议、不承诺收益；请结合实际盘面与自身风险承受能力独立决策。'
  };
}

/**
 * 主入口：分析全部持仓
 */
function analyzePortfolio(holdings, snapshot, realtimeQuotes, tacticsLib, analyses, opts) {
  const o = opts || {};
  const stockMap = {};
  (snapshot.stocks || []).forEach(s => { stockMap[s.code] = s; });
  const analysisMap = {};
  (analyses || []).forEach(a => { analysisMap[a.code] = a; });

  // 现价优先用实时行情
  const quoteOf = code => {
    const rt = realtimeQuotes && realtimeQuotes[code];
    const snap = stockMap[code];
    if (rt && rt.price != null) return { ...(snap ? snap.quote : {}), ...rt, _source: '实时' };
    if (snap && snap.quote && snap.quote.price != null) return { ...snap.quote, _source: '快照' };
    return { _source: '无数据' };
  };

  // 总市值（只用于「本金未知」时兜底算仓位分母）
  let totalValue = 0;
  holdings.forEach(h => {
    const p = num(quoteOf(h.code).price, 0);
    const q = num(h.quantity, 0);
    totalValue += p * q;
  });

  const rows = holdings.map(h => {
    const q = quoteOf(h.code);
    const snap = stockMap[h.code];
    let tacticsEval = null;
    if (snap && tacticsLib && window.TACTICS) {
      try {
        const market = snapshot.market || {};
        const regime = analysisMap[h.code] ? '结构性行情' : '震荡整理';
        tacticsEval = TACTICS.evaluateStock(snap, {
          regime, hotSectors: market.hotSectors || [], avgRet20: null
        }, snapshot.meta || {}, tacticsLib);
      } catch (e) { tacticsEval = null; }
    }
    return analyzeHolding(h, {
      quote: q,
      analysis: analysisMap[h.code],
      tacticsEval,
      snapshotStock: snap,
      snapshotMeta: snapshot.meta || {},
      quoteTime: q._source === '无数据'
        ? '无行情（待刷新）'
        : q._source === '实时'
          ? new Date().toLocaleString('zh-CN', { hour12: false })
          : ((snapshot.meta || {}).tradeDate || '未知') + '（快照）',
      totalValue,
      totalCapital: num(o.totalCapital, null),
      holdingCount: holdings.length
    });
  });

  // ---- 汇总：只在「所有持仓都拿到了现价」时才给金额，否则宁缺毋滥 ----
  // 旧版用 `r.profit || 0` 累加，没行情的票按 0 算，于是出现
  // 「持仓市值 ¥0.00 / 累计盈亏 ¥0.00 / 盈亏比例 +0%」这种看着像真的假数据。
  const priced = rows.filter(r => r.price != null && r.marketValue != null);
  const allPriced = rows.length > 0 && priced.length === rows.length;
  const totalCost = rows.reduce((a, r) => a + (r.costValue || 0), 0);
  const totalMV = allPriced ? rows.reduce((a, r) => a + (r.marketValue || 0), 0) : null;
  const totalProfit = allPriced ? rows.reduce((a, r) => a + (r.profit || 0), 0) : null;
  const pctList = rows.map(r => r.positionPct).filter(v => v != null);

  return {
    meta: {
      version: '1.0.1',
      updatedAt: new Date().toLocaleString('zh-CN', { hour12: false }),
      dataDate: (snapshot.meta || {}).tradeDate || '未知',
      quoteSource: priced.length ? (rows[0] && rows[0].recommendation.updatedAt) : '无数据',
      holdingCount: holdings.length,
      pricedCount: priced.length,
      missingCodes: rows.filter(r => r.price == null).map(r => r.code),
      totalCapital: num(o.totalCapital, null),
      disclaimer: '本结果为规则化计算结果，不构成投资建议、不承诺收益。'
    },
    summary: {
      totalCost: round(totalCost),
      totalMarketValue: totalMV == null ? null : round(totalMV),
      totalProfit: totalProfit == null ? null : round(totalProfit),
      totalProfitPct: (allPriced && totalCost) ? round(totalProfit / totalCost * 100) : null,
      maxPositionPct: pctList.length ? Math.max(...pctList) : null,
      holdingCount: rows.length,
      pricedCount: priced.length,
      actionCounts: rows.reduce((a, r) => {
        a[r.recommendation.action] = (a[r.recommendation.action] || 0) + 1; return a;
      }, {})
    },
    rows
  };
}

window.PORTFOLIO = {
  PORTFOLIO_VERSION, HOLDINGS_KEY, DEFAULT_HOLDINGS,
  loadHoldings, saveHoldings, saveHoldingsLocal, loadHoldingsRemote, pushHoldings,
  analyzeHolding, analyzePortfolio, buildNextDayPlan,
  buildTodayReview, buildRealtimeAction
};
