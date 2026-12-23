/**
 * mode_select.js —— 小冰同学「取长补短」模式择优层
 * ------------------------------------------------------------------
 * 背景：小冰同学集庄主 / 周期女王 / 龙行刺三家买点，各自周期体系不同。
 * 本层按「三家各自买入时的阶段」分别统计各模式的胜率与期望溢价，
 * 在当前周期内把历史表现更好的模式排前面、给足仓位；样本不足时
 * 保持教材默认顺序，只记录不择优（避免小样本过拟合）。
 *
 * 口径（2026-12-18 用户定稿）：
 *  - 指标：综合胜率 + 平均溢价，小样本用贝叶斯收缩到全局基准；
 *  - 分档：三家各自阶段分别统计（strategy × phase × mode）；
 *  - 门槛：每格 ≥10 笔才允许数据覆盖教材默认排序；
 *  - 动作：最优模式排前、仓位倾斜，其余模式保留观察，不直接踢出。
 *
 * 数据纪律：只认真实结算盈亏（pnlPct），缺样本不给伪精度。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MODE_SELECT = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MIN_SAMPLE = 10;          // 每格达到该笔数才据此择优
  const SHRINK_K = 10;            // 贝叶斯收缩强度（等效先验样本数）
  const MEAN_SCALE = 10;          // 平均溢价归一化尺度（%）

  function num(v, fb) {
    return (v == null || v === '' || isNaN(v) || !Number.isFinite(Number(v))) ? fb : Number(v);
  }
  function mean(a) { return a.length ? a.reduce((s, v) => s + v, 0) / a.length : null; }
  function median(a) {
    if (!a.length) return null;
    const s = a.slice().sort((x, y) => x - y);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }
  function clip(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

  /** 模式归一化标签（与教材买点一一对应） */
  const MODES = {
    zz_auction: { teacher: 'zhuangzhu', label: '庄主·竞价弱转强', desc: '高开 3–5% 开盘买，博 10:30 前涨停' },
    zz_refill:  { teacher: 'zhuangzhu', label: '庄主·回封弱转强', desc: '开板后再次封回涨停买入' },
    zq_pullback:{ teacher: 'zqnvwang', label: '女王·领涨回踩低吸', desc: '领冲高走后回落进区间，示弱即走' },
    lxs_buy1:   { teacher: 'lxs', label: '龙行刺·买一竞价', desc: '竞价弱转强开盘买，固定 4% 止损' },
    lxs_refill: { teacher: 'lxs', label: '龙行刺·买三回封', desc: '首封不买，回封确认再上' },
    xb_open:    { teacher: 'xiaobing', label: '小冰·开盘一笔', desc: '9:30 开盘价一笔，D2 收盘卖' }
  };

  /**
   * 由一条候选 / 账本记录归一化出模式标签。
   * c: { strategy, teach, buyMode/mode, openBreak, lxsMode, planNote }
   */
  function classifyMode(c) {
    c = c || {};
    const kind = c.teach || c.strategy || '';
    const openBreak = !!c.openBreak;
    const lxsMode = c.lxsMode || (c.planNote && /买三|回封/.test(c.planNote) ? 'refill' : '');

    if (kind === 'zhuangzhu') return openBreak ? 'zz_refill' : 'zz_auction';
    if (kind === 'zqnvwang') return 'zq_pullback';
    if (kind === 'lxs') return (openBreak || lxsMode === 'refill') ? 'lxs_refill' : 'lxs_buy1';
    return 'xb_open';
  }

  /** 取记录买入时三家阶段（缺失记 null，不编造） */
  function phasesOf(c) {
    c = c || {};
    const pa = c.phaseAtBuy || {};
    return {
      zhuangzhu: pa.zhuangzhu || c.zzPhase || null,
      zqnvwang: pa.zqnvwang || c.qnPhase || null,
      lxs: pa.lxs || c.lxsPhase || null
    };
  }

  /**
   * 从已结算记录聚合统计。
   * records: 账本记录数组（含 status=closed、pnlPct、strategy、teach、mode、phaseAtBuy）
   * 返回 { cells, baseline, updatedAt }
   */
  function buildStats(records) {
    const list = (records || []).filter(r => r && r.status === 'closed' && num(r.pnlPct, null) != null);
    const cells = {};
    const allPnl = [];
    const allWin = [];

    list.forEach(r => {
      const mode = r.mode || classifyMode(r);
      const ph = phasesOf(r);
      const teacher = MODES[mode] ? MODES[mode].teacher : (r.teach || r.strategy || 'xiaobing');
      const phase = ph[teacher] || null;
      const key = teacher + ':' + (phase || 'unknown') + ':' + mode;
      const pnl = num(r.pnlPct, 0);
      allPnl.push(pnl);
      allWin.push(pnl > 0 ? 1 : 0);
      if (!cells[key]) cells[key] = { teacher, phase, mode, n: 0, wins: 0, pnlSum: 0, pnls: [] };
      const cell = cells[key];
      cell.n += 1;
      cell.wins += pnl > 0 ? 1 : 0;
      cell.pnlSum += pnl;
      cell.pnls.push(pnl);
    });

    const baseline = {
      n: allPnl.length,
      winRate: allWin.length ? allWin.reduce((s, v) => s + v, 0) / allWin.length : null,
      meanPnl: mean(allPnl)
    };

    Object.keys(cells).forEach(k => {
      const c = cells[k];
      const wins = c.pnls.filter(x => x > 0);
      const losses = c.pnls.filter(x => x <= 0);
      c.winRate = c.n ? c.wins / c.n : null;
      c.meanPnl = c.n ? c.pnlSum / c.n : null;
      c.medianPnl = median(c.pnls);
      c.avgWin = wins.length ? mean(wins) : null;
      c.avgLoss = losses.length ? mean(losses) : null;
      c.profitFactor = (c.avgLoss && c.avgLoss < 0) ? Math.abs((c.avgWin || 0) / c.avgLoss) : null;
      delete c.pnls;
      delete c.pnlSum;
    });

    return { version: '1.0.0', updatedAt: new Date().toISOString(), cells: cells, baseline: baseline };
  }

  /** 单格收缩后期望分（0~1，越高越优）；样本不足 enough=false */
  function scoreCell(cell, baseline) {
    if (!cell || !cell.n) return { score: 0, enough: false, n: 0, shrunkWin: null, shrunkMean: null };
    const w0 = baseline.winRate == null ? 0.5 : baseline.winRate;
    const m0 = baseline.meanPnl == null ? 0 : baseline.meanPnl;
    const shrunkWin = (cell.wins + SHRINK_K * w0) / (cell.n + SHRINK_K);
    const shrunkMean = (cell.meanPnl * cell.n + SHRINK_K * m0) / (cell.n + SHRINK_K);
    const meanNorm = clip(shrunkMean / MEAN_SCALE, -1, 1);
    const score = 0.5 * shrunkWin + 0.5 * (0.5 + 0.5 * meanNorm);
    return { score: +score.toFixed(4), enough: cell.n >= MIN_SAMPLE, n: cell.n, shrunkWin: +shrunkWin.toFixed(4), shrunkMean: +shrunkMean.toFixed(3) };
  }

  /**
   * 给今日候选择优排序并标注。
   * @param {Array} cands 候选（strategy/teach/mode/...）
   * @param {Object} stats buildStats 的返回
   * @returns {Array} 候选副本，附 mode/n/enough/favored/score/rankReason，优选在前
   */
  function rank(cands, stats) {
    stats = stats || { cells: {}, baseline: {} };
    const out = (cands || []).map(c => {
      const mode = c.mode || classifyMode(c);
      const ph = phasesOf(c);
      const teacher = MODES[mode] ? MODES[mode].teacher : (c.teach || c.strategy || 'xiaobing');
      const phase = ph[teacher] || null;
      const key = teacher + ':' + (phase || 'unknown') + ':' + mode;
      const cell = stats.cells[key] || null;
      const sc = scoreCell(cell, stats.baseline);
      const meta = MODES[mode] || {};
      return Object.assign({}, c, {
        mode: mode,
        modeLabel: meta.label || mode,
        modeDesc: meta.desc || '',
        phaseAtBuy: ph,
        sampleN: sc.n,
        enough: sc.enough,
        score: sc.score,
        shrunkWin: sc.shrunkWin,
        shrunkMean: sc.shrunkMean,
        favored: false,
        rankReason: sc.enough
          ? ('该模式在' + (phase || '未知阶段') + '样本 ' + sc.n + ' 笔，收缩后胜率 ' +
             (sc.shrunkWin * 100).toFixed(1) + '%、均盈 ' + sc.shrunkMean.toFixed(2) + '%')
          : ('样本 ' + sc.n + ' 笔 < ' + MIN_SAMPLE + '，暂按教材默认顺序，不择优')
      });
    });

    // 同一(teacher, phase)内：仅在样本够的模式里挑最优标 favored；样本不够不抬高任何一只
    const groups = {};
    out.forEach(r => {
      const g = r.teacher || (MODES[r.mode] && MODES[r.mode].teacher) || 'xiaobing';
      const k = g + ':' + (r.phaseAtBuy[g] || 'unknown');
      (groups[k] = groups[k] || []).push(r);
    });
    Object.keys(groups).forEach(k => {
      const list = groups[k].filter(r => r.enough);
      if (!list.length) return;
      list.sort((a, b) => b.score - a.score);
      const top = list[0];
      const baseMean = (stats.baseline && stats.baseline.meanPnl != null) ? stats.baseline.meanPnl : 0;
      // 只有收缩后期望不低于全局基准，才把该模式抬高为优选；全负期望时不强行择优
      top.favored = top.shrunkMean >= baseMean;
    });

    out.sort((a, b) => {
      if (a.favored !== b.favored) return a.favored ? -1 : 1;
      return b.score - a.score;
    });
    return out;
  }

  return { MODES, MIN_SAMPLE, classifyMode, phasesOf, buildStats, scoreCell, rank };
});
