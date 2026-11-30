/* ============================================================================
 * 做T 与短线时间止损引擎（TOB = Trading-On-Board）
 * ----------------------------------------------------------------------------
 * 规则全部来自本机教材《做t》课程转录，逐条标注出处：
 *   【03 乖离4%分时做T法】
 *     · "两条线很重要：一个是分时线，一个是均价线（黄色）"
 *     · "分时线跟均价线的距离有 4 个点左右，证明量没跟上 → 出现反抽无力时做T卖出"
 *     · "冲高不涨停卖"
 *     · "做T是概率的东西，不要有完美主义思维"
 *   【04 涨停不封板分时卖股法】
 *     · "尾盘涨停不封板 → 先把底仓卖掉，成本啪一下就降下来"
 *     · "卖完之后就算明天跳空低开，你都有机会出来"
 *     · "拉尾盘 / 反抽二波无力 / 均价线破位" 三类卖点
 *     · "回踩不破（均价线/5天线）可以加仓做T"
 *   【01 上升趋势如何做T / 06 下降趋势做T】
 *     · 选股优先于技巧："做T只是锦上添花，关键是你有没有选对股"
 *
 * 说明：真正精确的做T点位需要**分时数据**（分时线、均价线实时值）。盘后只能给出
 *      以「当日成交均价 + 关键均线 + 次日开盘」为基准的价位表，用于次日盘中对照执行。
 *      本模块不预测涨跌，只把纪律变成可执行的价位。
 * ========================================================================== */

const TOB_VERSION = '1.0.0';

function n(v, d) { const x = Number(v); return isFinite(x) ? x : (d == null ? 0 : d); }
function r2(v) { return Math.round(n(v) * 100) / 100; }
function pct(a, b) { return (b > 0) ? (a / b - 1) * 100 : null; }

/* ---------- K 线归一化 ----------
 * 快照里 K 线是对象 {date,open,close,high,low,volume,amount}；
 * 回测输入里是数组 [date,o,c,h,l,vol,amt]。统一成数组，避免两处格式打架。 */
function normKline(k) {
  if (!Array.isArray(k)) return [];
  return k.map(b => {
    if (Array.isArray(b)) return b;
    return [b.date, n(b.open), n(b.close), n(b.high), n(b.low), n(b.volume), n(b.amount)];
  });
}

/* ---------- 当日均价（均价线的收盘终值） ----------
 * 成交量单位有两种：快照里是"手"，回测里是"股"。用 均价/收盘价 的比值自动判定。 */
function dayVwap(bar) {
  if (!bar) return null;
  const vol = n(bar[5]), amt = n(bar[6]), close = n(bar[2]);
  if (vol > 0 && amt > 0) {
    let vwap = amt / vol;
    if (close > 0 && vwap > close * 3) vwap = amt / (vol * 100);   // 成交量以"手"计
    return vwap;
  }
  const h = n(bar[3]), l = n(bar[4]), c = n(bar[2]);
  return (h + l + c) / 3;
}

/* ---------- 关键均线 ---------- */
function maOf(kline, nPeriod) {
  if (!kline || kline.length < nPeriod) return null;
  const arr = kline.slice(-nPeriod);
  return arr.reduce((s, b) => s + n(b[2]), 0) / nPeriod;
}

/* ---------- HHV / LLV ---------- */
function hhv(kline, k, field) {
  const arr = (kline || []).slice(-k);
  if (!arr.length) return null;
  return Math.max.apply(null, arr.map(b => n(b[field])));
}
function llv(kline, k, field) {
  const arr = (kline || []).slice(-k);
  if (!arr.length) return null;
  return Math.min.apply(null, arr.map(b => n(b[field])));
}

/**
 * 生成次日做T价位表。
 * @param {object} o {price, cost, qty, kline, limitUp, isLimitUp, lhb}
 */
function buildTPlan(o) {
  const k = normKline((o && o.kline) || []);
  if (k.length < 6) return null;
  const bar = k[k.length - 1];
  const prev = k[k.length - 2];
  const price = n(o.price) || n(bar[2]);
  const preClose = n(prev[2]);
  const vwap = dayVwap(bar);
  const ma5 = maOf(k, 5);
  const ma10 = maOf(k, 10);
  const low5 = llv(k, 5, 4);
  const high10 = hhv(k, 10, 3);
  const limitUp = n(o.limitUp) || r2(price * 1.1);
  const dev = (vwap > 0) ? (price / vwap - 1) * 100 : null;

  /* --- 卖出档 ---
   * 明日「均价线」要盘中才有，盘后无法预知，所以这里只给基于今日收盘价的价格档；
   * 乖离 4% 单独作为「今日诊断 + 明日动态规则」，不硬凑一个假价格。 */
  const sells = [];
  sells.push({
    id: 'S1', tag: '冲高+3%不封',
    price: r2(price * 1.03),
    cond: `冲高至 ${r2(price * 1.03)} 元（+3%）后滞涨、未封涨停`,
    action: '先卖做T的一半，等回踩均价线再买回',
    cite: '03："反抽的时候冲高不涨停卖"',
  });
  sells.push({
    id: 'S2', tag: '冲高+5%不封',
    price: r2(price * 1.05),
    cond: `冲高至 ${r2(price * 1.05)} 元（+5%）仍不封板`,
    action: '卖出做T仓位；若是全仓，先减一半降低集中度',
    cite: '03/04："反抽二波上不去 → 冲高不涨停卖"',
  });
  // ③ 尾盘涨停不封板 → 卖底仓（今日若已涨停，此条最关键）
  sells.push({
    id: 'S3', tag: '涨停不封板',
    price: limitUp,
    cond: `盘中触及涨停 ${limitUp} 元但尾盘未能封住（开板后不回封）`,
    action: '先卖底仓锁利，把成本降下来；次日即便跳空低开也有退路',
    cite: '04 涨停不封板分时卖股法："尾盘涨停不封板，先把底仓卖掉，成本啪一下就降下来"',
  });
  // ④ 均价线破位 → 卖
  sells.push({
    id: 'S4', tag: '均价线破位',
    price: vwap ? r2(vwap) : null,
    cond: vwap ? `跌破当日均价线 ${r2(vwap)} 元且 30 分钟不收回` : null,
    action: '卖出做T仓位，不在破位后等反弹',
    cite: '04："反抽二波无力、均价线破位" 均属卖点',
  });

  /* --- 买回档：教材「回踩不破可加仓做T」；只保留低于现价的档位 --- */
  const buys = [];
  const pushBuy = (id, tag, lv, cond, action, cite) => {
    if (lv == null || !(lv > 0)) return;
    if (lv >= price * 0.998) return;      // 高于现价的价位不能当买点
    buys.push({ id, tag, price: r2(lv), cond, action, cite });
  };
  pushBuy('B1', '回踩均价线', vwap,
    vwap ? `回踩 ${r2(vwap)} 元附近缩量不破（不创新低）` : null,
    '买回刚卖出的做T仓位，完成一次 T',
    '04："回踩不破的情况下可以加仓做T"');
  pushBuy('B2', '回踩5日线', ma5,
    ma5 ? `回踩 5 日线 ${r2(ma5)} 元不破` : null,
    '趋势未破可买回', '01/04："回踩均价线、5天线不破可以加"');
  pushBuy('B3', '诱空低点', low5,
    low5 ? `回踩至近 5 日低点 ${r2(low5)} 元附近放量止跌` : null,
    '只在放量止跌时买，缩量阴线不接', '03："缩量阴线低吸"');
  const ma5Above = ma5 != null && ma5 >= price * 0.998;

  /* --- 日内振幅是否够做T --- */
  const amp = (preClose > 0) ? (n(bar[3]) - n(bar[4])) / preClose * 100 : null;

  return {
    version: TOB_VERSION,
    price: r2(price), preClose: r2(preClose),
    vwap: vwap ? r2(vwap) : null,
    deviation: dev == null ? null : +dev.toFixed(2),
    ma5: ma5 ? r2(ma5) : null, ma10: ma10 ? r2(ma10) : null,
    low5: low5 ? r2(low5) : null, high10: high10 ? r2(high10) : null,
    limitUp, amplitude: amp == null ? null : +amp.toFixed(2),
    sells, buys, ma5Above,
    /** 今日收盘相对当日均价线的乖离：>4% 按教材已属"该做T卖"的状态 */
    deviationNote: dev == null ? null
      : dev >= 4 ? `今日收盘已高于当日均价 ${dev.toFixed(1)}%，按教材乖离规则今日就属减仓区；明日若开盘继续高于当日均价 4% 以上，同样先卖后买`
        : dev <= -4 ? `今日收盘低于当日均价 ${Math.abs(dev).toFixed(1)}%，属弱势收盘，次日反抽均价线是减仓机会`
          : `今日收盘相对均价乖离 ${dev.toFixed(1)}%，未到 4% 阈值，做T以分时波动为主`,
    /** 该股是否"股性够活"（教材：股性活才T得出利润） */
    tradable: amp != null && amp >= 4,
    tradableNote: amp == null ? '振幅数据缺失'
      : amp >= 8 ? `当日振幅 ${amp.toFixed(1)}%，股性活跃，适合做T`
        : amp >= 4 ? `当日振幅 ${amp.toFixed(1)}%，勉强够做T（教材：4个点左右才有T的空间）`
          : `当日振幅仅 ${amp.toFixed(1)}%，做T空间不足，强行T易亏手续费`,
    disclaimer: '价位由当日收盘数据推算，不含对未来的预测；分时级精确点位需盘中看分时线与均价线，不构成投资建议。',
  };
}

/**
 * 短线画像：2~3 天不大涨就卖。
 * 用持有天数 + 当前涨幅 + 是否有效战法决定是否触发时间止损。
 */
function timeStopCheck(row) {
  const h = (row && row.holding) || {};
  const days = h.daysHeld;
  const profit = n(row && row.profitPct, null);
  if (days == null || profit == null) {
    return { active: false, level: 'neutral', text: '需录入持仓日期与成本才能计算时间止损' };
  }
  // 你的画像：2~3 天不大涨就想卖
  const strong = n(row.validCount) > 0;   // 有有效战法支撑
  if (days >= 3) {
    if (profit < 5) {
      return {
        active: true, level: 'danger', days, profit,
        text: `已持有 ${days} 天，累计 ${profit.toFixed(2)}%，未达 +5%：按你「2~3 天不大涨就走」的纪律，应当了结或降至底仓`,
        rule: '时间止损（3 日 < +5%）',
      };
    }
    return {
      active: false, level: 'good', days, profit,
      text: `已持有 ${days} 天且累计 ${profit.toFixed(2)}%，达到「大涨」标准，可继续持有并用做T降成本`,
      rule: '时间止损未触发',
    };
  }
  if (days >= 2) {
    if (profit < 3) {
      return {
        active: true, level: 'warn', days, profit,
        text: `已持有 ${days} 天，累计 ${profit.toFixed(2)}%，未达 +3%：进入时间止损观察区，明日若仍不放大涨幅则离场`,
        rule: '时间止损观察（2 日 < +3%）',
      };
    }
    return { active: false, level: 'good', days, profit, text: `已持有 ${days} 天，累计 ${profit.toFixed(2)}%，涨幅达标`, rule: '时间止损未触发' };
  }
  return {
    active: false, level: 'neutral', days, profit,
    text: `持有第 ${days} 天，处于短线上涨窗口内${strong ? '（有有效战法支撑）' : ''}`,
    rule: '时间止损未触发',
  };
}

/** 龙虎榜结构 → 一句话结论（配合 server 的教材五条检查） */
function lhbSummary(lhb) {
  if (!lhb) return null;
  if (!lhb.listed) return { tone: 'neutral', text: '当日未上龙虎榜，无席位信息可参考' };
  const parts = [];
  parts.push(`净买入 ${lhb.net} 亿（占成交 ${lhb.netRatio}%）`);
  if (lhb.retailSellAmt > 0) parts.push(`卖榜家人们 ${lhb.retailSellAmt} 亿（散户离场）`);
  if (lhb.retailBuyAmt > 0) parts.push(`买榜家人们 ${lhb.retailBuyAmt} 亿（散户接盘，扣分）`);
  if (lhb.quantCount > 0) parts.push(`量化席位 ${lhb.quantCount} 席（教材：次日易早盘出货）`);
  return {
    tone: lhb.tone, text: lhb.verdict, detail: parts.join('；'),
    passed: lhb.passed, total: 5,
  };
}

window.TOB = {
  TOB_VERSION, buildTPlan, timeStopCheck, lhbSummary,
  dayVwap, maOf, hhv, llv,
};
