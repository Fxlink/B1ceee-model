/* ============================================================================
 * 龙行刺板块类规则 · 本机 T+1 敏感度回测（R38 / R44）
 * ----------------------------------------------------------------------------
 * 规则（教材原文见 文档/龙行刺体系学习总纲.md R38 / R44）：
 *   R38 加速两前提：自身带动板块跟风 + 板块有合力；缺一必被砸（3期0816）
 *   R44 板块负反馈否决：同板块核心跌停/大跌当日，不参与该板块任何接力（2期07）
 *
 * 数据口径（全部实际数据，不臆造）：
 *   - 样本：data/dragon-backtest-input.json 的涨停池（同花顺），D 日信号 → D+1 日行情
 *   - 板块归属：data/sector-map.json stocks[code].l2（东财 F10 行业二级，与 sectorZt/sectorDt 同口径）
 *   - 当日板块涨停/跌停家数：data/_srv_senti.json 的 sectorZt / sectorDt（v2.3.61 回填）
 *   - 结果口径：gap＝D+1 开盘相对 D 收盘；dayRet＝D+1 开盘→收盘（接力当日盈亏）；c2c＝D+1 收盘相对 D 收盘
 *   - 脏日期 20261127（涨停 413、连板 135，同花顺缺口日）剔除
 *
 * 用法：node server/backtest_sector_rules.js
 * ========================================================================== */
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');

const INPUT = process.argv[2] || path.join(ROOT, 'data', 'xiaobing-learning-input-480.json');
const raw = JSON.parse(fs.readFileSync(INPUT, 'utf8'));
const smap = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'sector-map.json'), 'utf8')).stocks || {};
const sentiRaw = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', '_srv_senti.json'), 'utf8'));
const senti = Array.isArray(sentiRaw) ? sentiRaw : (sentiRaw.history || []);
const byDate = {};
senti.forEach(x => { if (x && x.date) byDate[x.date] = x; });

const DIRTY = new Set(['20261127', '20261130']);
const K = {};
for (const code of Object.keys(raw.klines)) {
  const bars = raw.klines[code];
  const pos = {};
  for (let i = 0; i < bars.length; i++) pos[bars[i][0]] = i;
  K[code] = { bars, pos };
}

const rows = [];
const skip = {};
let noSector = 0;
for (const D of raw.signalDates) {
  if (DIRTY.has(D)) continue;
  const s = byDate[D];
  if (!s) { skip.noSenti = (skip.noSenti || 0) + 1; continue; }
  const D1 = raw.nextDate[D];
  const zt = s.sectorZt || {};
  const dt = s.sectorDt || {};
  for (const x of (raw.pools[D] || [])) {
    const code = String(x.code);
    const kd = K[code];
    if (!kd) continue;
    const i0 = kd.pos[D], i1 = kd.pos[D1];
    if (i0 == null || i1 == null) continue;
    const s0 = kd.bars[i0], n1 = kd.bars[i1];
    const pre = s0[2], open = n1[1], close = n1[2];
    if (!(pre > 0) || !(open > 0)) continue;
    const map = smap[code];
    const sector = map && map.l2 ? map.l2 : null;
    if (!sector) { noSector++; continue; }
    const nZt = zt[sector] || 0;
    const nDt = dt[sector] || 0;
    rows.push({
      D, code, name: x.name, lbc: Number(x.lbc) || 0, sector,
      nZt, nDt,
      gap: +((open / pre - 1) * 100).toFixed(3),
      dayRet: +((close / open - 1) * 100).toFixed(3),
      c2c: +((close / pre - 1) * 100).toFixed(3),
      // 板块跌停家数（当日）在「昨日涨停池」里的口径：同板块今日（D 日）的跌停数
    });
  }
}

function st(rs, f) {
  const v = rs.map(r => r[f]).filter(x => x != null && isFinite(x));
  if (!v.length) return 'n=0';
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  const sd = Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length);
  const win = v.filter(x => x > 0).length;
  return 'n=' + String(v.length).padStart(4) + ' 均值=' + (mean >= 0 ? '+' : '') + mean.toFixed(2) + '%'
    + ' 胜率=' + (win / v.length * 100).toFixed(1) + '%'
    + ' t=' + (sd > 0 ? (mean / (sd / Math.sqrt(v.length))).toFixed(2) : '-');
}
function line(name, rs) {
  console.log(name.padEnd(26) + ' | gap ' + st(rs, 'gap') + ' | 开盘→收盘 ' + st(rs, 'dayRet'));
}
function cn(k, v) { return st(rows.filter(r => r[k] === v), 'dayRet'); }

console.log('样本：' + rows.length + ' 笔（剔除脏日期后）; 缺板块归属跳过 ' + noSector + ' 笔; 缺情绪记录 ' + JSON.stringify(skip));
console.log('日期数：' + new Set(rows.map(r => r.D)).size);

console.log('\n━━━ R44 板块负反馈：同板块当日有跌停（sectorDt≥1）━━━');
const hit = rows.filter(r => r.nDt >= 1), miss = rows.filter(r => r.nDt === 0);
line('全部·同板块有跌停', hit); line('全部·同板块无跌停', miss);
line('接力(lbc≥2)·有跌停', hit.filter(r => r.lbc >= 2)); line('接力(lbc≥2)·无跌停', miss.filter(r => r.lbc >= 2));
line('高标(lbc≥3)·有跌停', hit.filter(r => r.lbc >= 3)); line('高标(lbc≥3)·无跌停', miss.filter(r => r.lbc >= 3));

console.log('\n━━━ R38 板块合力：同板块当日涨停家数（sectorZt）━━━');
line('nZt=1（孤军）', rows.filter(r => r.nZt <= 1));
line('nZt=2', rows.filter(r => r.nZt === 2));
line('nZt=3~4', rows.filter(r => r.nZt >= 3 && r.nZt <= 4));
line('nZt≥5（合力强）', rows.filter(r => r.nZt >= 5));
line('接力·nZt≥3', rows.filter(r => r.lbc >= 2 && r.nZt >= 3));
line('接力·nZt≤2', rows.filter(r => r.lbc >= 2 && r.nZt <= 2));

console.log('\n━━━ 交叉：接力(lbc≥2) × 板块状态 ━━━');
line('接力·有跌停·nZt≥3', rows.filter(r => r.lbc >= 2 && r.nDt >= 1 && r.nZt >= 3));
line('接力·无跌停·nZt≥3', rows.filter(r => r.lbc >= 2 && r.nDt === 0 && r.nZt >= 3));
line('接力·无跌停·nZt≤2', rows.filter(r => r.lbc >= 2 && r.nDt === 0 && r.nZt <= 2));

const out = { generatedAt: new Date().toISOString(), window: { from: raw.signalDates[0], to: raw.signalDates[raw.signalDates.length - 1] }, rows: rows.length, noSector,
  groups: {
    r44_hit: st(hit, 'dayRet'), r44_no: st(miss, 'dayRet'),
  } };
fs.writeFileSync(path.join(ROOT, 'data', 'sector-rules-backtest-result.json'), JSON.stringify(out, null, 2), 'utf8');
console.log('\n已写 data/sector-rules-backtest-result.json');