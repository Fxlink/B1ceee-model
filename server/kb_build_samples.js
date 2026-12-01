/* ============================================================================
 * 知识库落地 · 第一步：导出逐笔样本
 * ----------------------------------------------------------------------------
 * 目的：把 240 个交易日的竞价样本连同「昨日身份 + 封板时间 + 市场情绪」
 *       一次性落盘，后续所有规则验证都读这一份，保证口径统一、可复算。
 *
 * 与 backtest_auction_t1.js 的关系：
 *   - 沙箱加载顺序完全相同（textbook → textbook_lxs → board → auction → cycle）
 *   - 打分用线上 AUCTION.scoreItem，结算用线上 LIVE.settleTrade
 *   - 唯一差别：这里不写统计汇总，只吐明细，并额外记录 firstTime / lastTime
 *
 * 用法：node server/kb_build_samples.js
 * 输出：data/kb-samples.json
 * ========================================================================== */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const INPUT = path.join(ROOT, 'data', 'dragon-backtest-input.json');
const OUT = path.join(ROOT, 'data', 'kb-samples.json');
const COST = 0.0015;

function loadAuction() {
  const sb = {
    console, Math, JSON, Number, String, Array, Object, Date,
    isFinite, isNaN, parseFloat, parseInt,
  };
  sb.window = sb; sb.self = sb;
  vm.createContext(sb);
  ['textbook.js', 'textbook_lxs.js', 'board.js', 'auction.js', 'cycle.js'].forEach(f => {
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', f), 'utf8'), sb, { filename: f });
  });
  return sb.AUCTION;
}
const AUCTION = loadAuction();
const LIVE = require(path.join(ROOT, 'js', 'live.js'));

const raw = JSON.parse(fs.readFileSync(INPUT, 'utf8'));
const { signalDates, nextDate, klines } = raw;

const KDATA = Object.create(null);
for (const code of Object.keys(klines)) {
  const bars = klines[code];
  const pos = Object.create(null);
  for (let i = 0; i < bars.length; i++) pos[bars[i][0]] = i;
  KDATA[code] = { bars, pos };
}
const IDXBARS = raw.index || [];
const IDXPOS = Object.create(null);
IDXBARS.forEach((b, i) => { IDXPOS[b[0]] = i; });

const num = v => { const n = Number(v); return isFinite(n) ? n : 0; };
const r2 = v => Math.round(num(v) * 100) / 100;

function limitPct(code, name) {
  if (/ST/i.test(name || '')) return 0.05;
  const p = String(code).slice(0, 2);
  if (p === '30' || p === '68') return 0.20;
  return 0.10;
}
function isMainBoard(code) {
  const p = String(code).slice(0, 2);
  return p === '60' || p === '00';
}
const isST = name => /ST/i.test(name || '');

function regimeOf(D) {
  const i = IDXPOS[D];
  if (i == null || i < 20) return null;
  return IDXBARS[i][2] / IDXBARS[i - 20][2] - 1;
}

/** "10:26:45" → 626（自 0 点起的分钟数）；非法返回 null */
function toMin(t) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(t || ''));
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

const rows = [];
const skip = {};
let dayCount = 0;

for (const D of signalDates) {
  const D1 = nextDate[D];
  if (!D1) continue;
  const recs = raw.pools[D] || [];
  if (!recs.length) continue;
  dayCount++;

  const limitUpCount = recs.length;
  const maxBoards = recs.reduce((m, x) => Math.max(m, num(x.lbc)), 0);
  const regime = regimeOf(D);

  // 市场层：所有涨停票（含非主板）的连板分布，用于「高位是否批量杀」
  const lbcDist = {};
  recs.forEach(x => { const k = num(x.lbc); lbcDist[k] = (lbcDist[k] || 0) + 1; });
  const highBoard = recs.filter(x => num(x.lbc) >= 4);

  for (const x of recs) {
    const code = String(x.code);
    const kd = KDATA[code];
    if (!kd) { skip.noKline = (skip.noKline || 0) + 1; continue; }
    const i0 = kd.pos[D], i1 = kd.pos[D1];
    if (i0 == null || i1 == null) { skip.noBar = (skip.noBar || 0) + 1; continue; }

    const s0 = kd.bars[i0], n1 = kd.bars[i1];
    const preClose = s0[2];
    if (!(preClose > 0)) { skip.badPrice = (skip.badPrice || 0) + 1; continue; }

    const lp = limitPct(code, x.name);
    const lu = r2(preClose * (1 + lp));
    const open = n1[1];
    if (!(open > 0)) { skip.badOpen = (skip.badOpen || 0) + 1; continue; }
    const gap = (open / preClose - 1) * 100;

    const it = {
      code, name: x.name,
      aucPrice: open, preClose, gap,
      limitUp: lu,
      amRatio: null, aucTurn: null, bidRatio: null,
      floatMv: num(x.floatMv),
      ystatus: 'limit_up',
      lbc: num(x.lbc),
      sealFund: num(x.sealFund),
      amount: num(x.amountEst) || num(x.amount),
      breakCount: num(x.breakCount),
      firstTime: x.firstTime,
      sector: null, sectorCount: 0,
    };

    const sc = AUCTION.scoreItem(it, { mode: 'replay' });
    // 注意：这里**不**因 !buyable 而 continue —— 被引擎剔除的样本也要落盘，
    // 否则无法反过来检验「引擎的过滤规则本身对不对」。
    let buyable = !!sc.buyable, skipWhy = null;
    if (!buyable) {
      skipWhy = sc.gap >= 8 ? 'gapTooHigh' : (sc.gap < 1 ? 'gapTooLow' : 'unbuyable');
      skip[skipWhy] = (skip[skipWhy] || 0) + 1;
    }

    const stop = (preClose * 1.001 < open * 0.995)
      ? Math.max(r2(preClose * 1.001), r2(open * 0.965))
      : r2(open * 0.965);
    if (stop >= open) {
      skip.stopAboveBuy = (skip.stopAboveBuy || 0) + 1;
      buyable = false; skipWhy = 'stopAboveBuy';
    }

    const d1 = kd.bars[i1];
    const d2 = kd.bars[i1 + 1];
    const t1 = LIVE.settleTrade(
      { buy: open, stop, lu },
      { open: d1[1], high: d1[3], low: d1[4], close: d1[2] },
      d2 && d2[1] > 0 ? { open: d2[1], close: d2[2] } : null
    );
    if (t1.ret == null) { skip.noSettle = (skip.noSettle || 0) + 1; continue; }

    // 昨日盘中特征：振幅 / 是否放量（用当日 K 线）
    const high0 = s0[3], low0 = s0[4], open0 = s0[1];
    const ampPct = preClose > 0 ? (high0 - low0) / preClose * 100 : null;

    rows.push({
      D, D1, code, name: x.name,
      main: isMainBoard(code), st: isST(x.name),
      score: sc.score, grade: sc.grade,
      buyable, skipWhy,
      gap: +gap.toFixed(2),
      lbc: num(x.lbc),
      sealRatio: it.amount > 0 ? +(it.sealFund / it.amount).toFixed(4) : null,
      breakCount: num(x.breakCount),
      turnover: num(x.turnover),
      floatMvYi: +(num(x.floatMv) / 1e8).toFixed(1),
      amountYi: +(it.amount / 1e8).toFixed(2),
      firstTime: toMin(x.firstTime),
      lastTime: toMin(x.lastTime),
      ampPct: ampPct == null ? null : +ampPct.toFixed(2),
      // 市场层
      limitUpCount, maxBoards,
      highBoardN: highBoard.length,
      maxBoards2: (() => { let m = 0; highBoard.forEach(y => { m = Math.max(m, num(y.lbc)); }); return m; })(),
      lbcDist,
      regime: regime == null ? null : +(regime * 100).toFixed(2),
      // 执行结果（已扣 0.15% 双边成本）
      ret: +t1.ret.toFixed(3),
      exitType: t1.exitType,
      stopDist: +((stop / open - 1) * 100).toFixed(2),
    });
  }
}

const mainAll = rows.filter(r => r.main && !r.st);
const out = {
  generatedAt: new Date().toISOString().slice(0, 19).replace('T', ' '),
  window: { from: signalDates[0], to: signalDates[signalDates.length - 1], days: dayCount },
  note: '逐笔样本，打分用线上 AUCTION.scoreItem，结算用线上 LIVE.settleTrade（T+1、扣 0.15%）。lastTime/firstTime 单位为自 0 点起的分钟数。',
  universe: { all: rows.length, mainNonST: mainAll.length, skip },
  rows,
};
fs.writeFileSync(OUT, JSON.stringify(out), 'utf8');
console.log(`样本 ${rows.length} 笔（主板非ST ${mainAll.length}），已写入 ${OUT}`);
console.log('跳过：', JSON.stringify(skip));
