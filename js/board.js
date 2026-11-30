/**
 * 板别判定 —— 账户限制的唯一出处（「我只能买主板」这件事只在这里定义一次）
 *
 * 为什么单独一个文件：今日买点、尾盘扫板、量化选股都要判板别，
 * 各写一份迟早会漏（今天的 20 只里就有 5 只创业板/科创板混进了推荐）。
 *
 * 口径：
 *   沪市主板 600/601/603/605  ·  深市主板 000/001/002/003（002/003 是原中小板，已并入主板）
 *   创业板   300/301            ·  科创板 688/689
 *   北交所   920/83x/87x/88x/43x/4xx
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BOARD = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  var MAIN = ['600', '601', '603', '605', '000', '001', '002', '003'];
  var GEM = ['300', '301'];
  var STAR = ['688', '689'];

  function norm(code) {
    var s = String(code == null ? '' : code).replace(/[^0-9]/g, '');
    while (s.length < 6) s = '0' + s;
    return s.slice(0, 6);
  }

  /** 'main' | 'gem' | 'star' | 'bj' | 'other' */
  function boardOf(code) {
    var s = norm(code);
    if (s.length !== 6) return 'other';
    var p = s.slice(0, 3);
    if (MAIN.indexOf(p) >= 0) return 'main';
    if (GEM.indexOf(p) >= 0) return 'gem';
    if (STAR.indexOf(p) >= 0) return 'star';
    if (p === '920' || s.charAt(0) === '8' || s.charAt(0) === '4') return 'bj';
    return 'other';
  }

  function isMain(code) { return boardOf(code) === 'main'; }

  function boardName(code) {
    return ({ main: '主板', gem: '创业板', star: '科创板', bj: '北交所', other: '其他' })[boardOf(code)];
  }

  /** 涨跌停幅度：主板 10%，创业板/科创板 20%，北交所 30% */
  function limitPct(code) {
    var b = boardOf(code);
    return (b === 'gem' || b === 'star') ? 20 : (b === 'bj' ? 30 : 10);
  }

  return { boardOf: boardOf, isMain: isMain, boardName: boardName, limitPct: limitPct, norm: norm };
});
