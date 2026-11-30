/**
 * 指标计算引擎
 * 依据《通达信指标知识整理》中的公式逻辑转写为 JS 实现。
 * 输入：K线数组 [{date, open, high, low, close, volume, amount}]
 * 输出：指标序列与信号标记
 *
 * 说明：
 * - 通达信 EMA/SMA/STICKLINE 等为逐根递推，这里保持同样口径。
 * - 源码中发现的除零/FILTER/LOG 瑕疵已在本文件修正，见各处注释。
 */

/* ============ 基础函数 ============ */

/** 指数移动平均：EMA(X,N) = 2/(N+1)*X + (N-1)/(N+1)*EMA(prev) */
function EMA(arr, n) {
  const out = [];
  if (!arr.length) return out;
  const k = 2 / (n + 1);
  let prev = arr[0];
  out.push(prev);
  for (let i = 1; i < arr.length; i++) {
    prev = k * arr[i] + (1 - k) * prev;
    out.push(prev);
  }
  return out;
}

/** 通达信 SMA(X,N,M)：Y = (M*X + (N-M)*Y') / N */
function SMA(arr, n, m) {
  const out = [];
  if (!arr.length) return out;
  let prev = arr[0];
  out.push(prev);
  for (let i = 1; i < arr.length; i++) {
    prev = (m * arr[i] + (n - m) * prev) / n;
    out.push(prev);
  }
  return out;
}

/** 简单移动平均 MA */
function MA(arr, n) {
  const out = [];
  for (let i = 0; i < arr.length; i++) {
    if (i < n - 1) { out.push(null); continue; }
    let s = 0;
    for (let j = i - n + 1; j <= i; j++) s += arr[j];
    out.push(s / n);
  }
  return out;
}

/** 标准差 STD（总体标准差，与通达信 STD 一致） */
function STD(arr, n) {
  const out = [];
  for (let i = 0; i < arr.length; i++) {
    if (i < n - 1) { out.push(null); continue; }
    const win = arr.slice(i - n + 1, i + 1);
    const mean = win.reduce((a, b) => a + b, 0) / n;
    const v = win.reduce((a, b) => a + (b - mean) ** 2, 0) / n;
    out.push(Math.sqrt(v));
  }
  return out;
}

/** HHV / LLV */
function HHV(arr, n) {
  const out = [];
  for (let i = 0; i < arr.length; i++) {
    const start = Math.max(0, i - n + 1);
    out.push(Math.max(...arr.slice(start, i + 1)));
  }
  return out;
}
function LLV(arr, n) {
  const out = [];
  for (let i = 0; i < arr.length; i++) {
    const start = Math.max(0, i - n + 1);
    out.push(Math.min(...arr.slice(start, i + 1)));
  }
  return out;
}

/** REF(X,N)：前 N 根的值 */
function REF(arr, n) {
  return arr.map((_, i) => (i - n >= 0 ? arr[i - n] : null));
}

/** CROSS(A,B)：A 上穿 B */
function CROSS(a, b) {
  return a.map((v, i) => {
    if (i === 0 || v == null || b[i] == null || a[i - 1] == null || b[i - 1] == null) return false;
    return a[i - 1] <= b[i - 1] && v > b[i];
  });
}

/** LONGCROSS(A,B,N)：A 在 N 根前一直小于 B，当前上穿；简化为连续N根站上 */
function LONGCROSS(a, b, n) {
  const cross = CROSS(a, b);
  return cross.map((isCross, i) => {
    if (!isCross) return false;
    // 要求前 n 根 A 均 <= B（或近似：无反向穿越）
    let ok = true;
    for (let k = 1; k <= n && i - k >= 0; k++) {
      if (a[i - k] > b[i - k]) { ok = false; break; }
    }
    return ok;
  });
}

/** ATR 真实波幅（14日）—— 用于波动水平与止损幅度 */
function ATR(kline, n = 14) {
  const tr = kline.map((bar, i) => {
    if (i === 0) return bar.high - bar.low;
    const pc = kline[i - 1].close;
    return Math.max(bar.high - bar.low, Math.abs(bar.high - pc), Math.abs(bar.low - pc));
  });
  return SMA(tr, n, 1);
}

/* ============ T2.0 副图2：类MACD资金能量 + 55日趋势线 ============ */

/**
 * 类MACD能量柱（对应副图2的 V2/V3/V4）
 * V1=(C*2+H+L)/4*10; V2=EMA(V1,13)-EMA(V1,34); V3=EMA(V2,5); V4=2*(V2-V3)*5.5
 */
function energyColumn(kline) {
  const v1 = kline.map(b => (b.close * 2 + b.high + b.low) / 4 * 10);
  const e13 = EMA(v1, 13), e34 = EMA(v1, 34);
  const v2 = e13.map((v, i) => v - e34[i]);
  const v3 = EMA(v2, 5);
  // 修复：原公式 2*(V2-V3)*5.5 保留
  const v4 = v2.map((v, i) => 2 * (v - v3[i]) * 5.5);
  return {
    v2, v3, v4,
    mainIn: v4.map(v => (v >= 0 ? v : 0)),   // 主力进
    mainOut: v4.map(v => (v <= 0 ? v : 0))    // 主力撤
  };
}

/**
 * 55日随机趋势线（对应副图2的 V11 / 趋势线 / V12）
 * V11 = 3*SMA(RSV55,5,1) - 2*SMA(SMA(RSV55,5,1),3,1)
 * 趋势线 = EMA(V11,3)；V12 = 趋势线变化率*100
 * 修复：分母为0时置0，避免原公式除零
 */
function trendLine55(kline) {
  const rsv = kline.map((b, i) => {
    const start = Math.max(0, i - 54);
    const hh = Math.max(...kline.slice(start, i + 1).map(x => x.high));
    const ll = Math.min(...kline.slice(start, i + 1).map(x => x.low));
    return hh === ll ? 50 : (b.close - ll) / (hh - ll) * 100;
  });
  const s1 = SMA(rsv, 5, 1);
  const s2 = SMA(s1, 3, 1);
  const v11 = s1.map((v, i) => 3 * v - 2 * s2[i]);
  const line = EMA(v11, 3);
  const v12 = line.map((v, i) => {
    if (i === 0 || line[i - 1] == null || line[i - 1] === 0) return 0;
    return (v - line[i - 1]) / Math.abs(line[i - 1]) * 100;
  });
  return { line, v12, v11 };
}

/* ============ T2.0 分时主图：阻力支撑（日线适配版） ============ */

/**
 * 原公式为分时图设计，用 DYNAINFO(3/5/6)（昨收/最高/最低）。
 * 日线适配：用最近N日振幅构造区间：
 *   阻力 = 区间低点 + 振幅*7/8；支撑 = 区间低点 + 振幅*0.5/8
 */
function resistanceSupport(kline, window = 20) {
  const out = [];
  for (let i = 0; i < kline.length; i++) {
    const start = Math.max(0, i - window + 1);
    const seg = kline.slice(start, i + 1);
    const hh = Math.max(...seg.map(x => x.high));
    const ll = Math.min(...seg.map(x => x.low));
    const p = hh - ll;
    out.push({
      resistance: ll + p * 7 / 8,
      support: ll + p * 0.5 / 8,
      mid: ll + p * (7 / 8 + 0.5 / 8) / 2,
      high: hh,
      low: ll
    });
  }
  return out;
}

/* ============ MOS看盘系统：MACD + 背离结构 + 均线组 ============ */

/** 标准MACD（放大100倍口径，与MOS看盘系统一致） */
function macd(close) {
  const e12 = EMA(close, 12), e26 = EMA(close, 26);
  const diff = e12.map((v, i) => 100 * (v - e26[i]));
  const dea = EMA(diff, 9);
  const hist = diff.map((v, i) => 2 * (v - dea[i]));
  return { diff, dea, hist };
}

/**
 * 简化背离结构识别：
 * 底背离：价格创N日新低，但 MACD.diff 未创新低，且随后 diff 上穿 dea
 * 顶背离：价格创N日新高，但 MACD.diff 未创新高，且随后 diff 下穿 dea
 * 相比原公式去掉了 LOG 数量级归一化（避免 LOG(0) 风险），保留核心逻辑。
 */
function divergence(kline, macdData, lookback = 30) {
  const signals = [];
  const { diff, dea } = macdData;
  const crossUp = CROSS(diff, dea), crossDown = CROSS(dea, diff);
  for (let i = lookback; i < kline.length; i++) {
    const w = kline.slice(i - lookback + 1, i + 1);
    const priceLow = Math.min(...w.map(x => x.low));
    const priceHigh = Math.max(...w.map(x => x.high));
    const diffW = diff.slice(i - lookback + 1, i + 1);
    const diffLow = Math.min(...diffW);
    const diffHigh = Math.max(...diffW);
    if (crossUp[i] && kline[i].low <= priceLow * 1.005 && diff[i] > diffLow * 1.05) {
      signals.push({ index: i, type: 'bottom', label: '底部结构' });
    }
    if (crossDown[i] && kline[i].high >= priceHigh * 0.995 && diff[i] < diffHigh * 0.95) {
      signals.push({ index: i, type: 'top', label: '顶部结构' });
    }
  }
  // 去重：同类信号 lookback/3 根内只留一个
  const filtered = [];
  for (const s of signals) {
    const last = [...filtered].reverse().find(x => x.type === s.type);
    if (!last || s.index - last.index >= Math.floor(lookback / 3)) filtered.push(s);
  }
  return filtered;
}

/** MOS短期/长期均线组：EMA(C,10/45) 后 4 层 EMA(...,3) */
function emaLadder(close, base) {
  const first = EMA(close, base);
  const levels = [first];
  for (let k = 1; k < 5; k++) levels.push(EMA(levels[k - 1], 3));
  return levels;
}

/** 任意数组最近N根的最小/最大值 */
function swing(kline, n) {
  const seg = kline.slice(-n);
  return {
    high: Math.max(...seg.map(x => x.high)),
    low: Math.min(...seg.map(x => x.low))
  };
}

/** 阶段涨幅 */
function periodReturn(close, n) {
  if (close.length <= n) return null;
  const a = close[close.length - 1 - n], b = close[close.length - 1];
  return a ? (b - a) / Math.abs(a) * 100 : null;
}

/* ============ 综合计算入口 ============ */

/**
 * 对单只小冰做全套指标计算
 */
function computeIndicators(kline) {
  if (!kline || kline.length < 30) return null;
  const close = kline.map(b => b.close);
  const vol = kline.map(b => b.volume);

  const macdData = macd(close);
  const energy = energyColumn(kline);
  const trend = trendLine55(kline);
  const rs = resistanceSupport(kline, 20);
  const atr = ATR(kline, 14);
  const shortGroup = emaLadder(close, 10);
  const longGroup = emaLadder(close, 45);
  const ma5 = MA(close, 5), ma10 = MA(close, 10), ma20 = MA(close, 20), ma60 = MA(close, 60);
  const bollMid = MA(close, 20), bollStd = STD(close, 20);
  const divs = divergence(kline, macdData, 30);

  // KDJ(9,3,3)
  const rsv9 = kline.map((b, i) => {
    const s = Math.max(0, i - 8);
    const hh = Math.max(...kline.slice(s, i + 1).map(x => x.high));
    const ll = Math.min(...kline.slice(s, i + 1).map(x => x.low));
    return hh === ll ? 50 : (b.close - ll) / (hh - ll) * 100;
  });
  const k = SMA(rsv9, 3, 1), d = SMA(k, 3, 1), j = k.map((v, i) => 3 * v - 2 * d[i]);

  // RSI(14)
  const gains = close.map((v, i) => (i === 0 ? 0 : Math.max(0, v - close[i - 1])));
  const losses = close.map((v, i) => (i === 0 ? 0 : Math.max(0, close[i - 1] - v)));
  const avgGain = SMA(gains, 14, 1), avgLoss = SMA(losses, 14, 1);
  const rsi = avgGain.map((g, i) => (avgLoss[i] === 0 ? 100 : 100 - 100 / (1 + g / avgLoss[i])));

  const last = close.length - 1;
  return {
    close, volume: vol,
    ma5, ma10, ma20, ma60,
    macd: macdData,
    energy,
    trend,
    resistanceSupport: rs,
    atr,
    shortGroup, longGroup,
    boll: {
      upper: bollMid.map((m, i) => (m == null || bollStd[i] == null ? null : m + 2 * bollStd[i])),
      mid: bollMid,
      lower: bollMid.map((m, i) => (m == null || bollStd[i] == null ? null : m - 2 * bollStd[i]))
    },
    kdj: { k, d, j },
    rsi,
    divergences: divs,
    summary: {
      price: close[last],
      trendValue: trend.line[last],
      trendChange: trend.v12[last],
      energy: energy.v4[last],
      atr: atr[last],
      atrPct: close[last] ? atr[last] / close[last] * 100 : 0,
      rsi: rsi[last],
      k: k[last], d: d[last], j: j[last],
      ret5: periodReturn(close, 5),
      ret20: periodReturn(close, 20),
      ret60: periodReturn(close, 60),
      support: rs[last].support,
      resistance: rs[last].resistance,
      ma20: ma20[last],
      ma60: ma60[last],
      shortAboveLong: shortGroup[4][last] > longGroup[4][last],
      macdGolden: crossUpLast(macdData.diff, macdData.dea),
      macdDeath: crossUpLast(macdData.dea, macdData.diff),
      volRatio5: vol.slice(-5).reduce((a, b) => a + b, 0) / 5 /
                 (vol.slice(-20).reduce((a, b) => a + b, 0) / 20 || 1),
      latestDiv: [...divs].reverse().find(s => s.index >= last - 10) || null
    }
  };
}

function crossUpLast(a, b) {
  const n = a.length;
  if (n < 2 || a[n - 1] == null || b[n - 1] == null || a[n - 2] == null || b[n - 2] == null) return false;
  return a[n - 2] <= b[n - 2] && a[n - 1] > b[n - 1];
}

// 暴露到全局供前端模块使用
window.TDX = {
  EMA, SMA, MA, STD, HHV, LLV, REF, CROSS, LONGCROSS, ATR,
  energyColumn, trendLine55, resistanceSupport, macd, divergence,
  emaLadder, swing, periodReturn, computeIndicators
};
