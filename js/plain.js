/**
 * 大白话翻译层
 * ------------------------------------------------------------------
 * 解决的问题：竞价页/自选页原来写的是「竞价额占昨日成交 8.2%」「未匹配买量 31%」
 * 「MA20 空头排列」——这些是给已经会的人看的。用户要的是：
 *
 *   「明天开盘能买吗？挂多少钱？买多少？亏多少走？」
 *
 * 本模块只做翻译，不做判断：所有结论都来自 AUCTION / ENGINE 已经算好的字段，
 * 这里把它们换成钱、手、几点几分、什么情况撤单。
 *
 * 三条原则：
 * 1. 说钱不说百分比：10 万本金买 2 万 = 16 手，亏 700 块，而不是「仓位 20%、止损 -3.5%」
 * 2. 说动作不说指标：先说「9:30 开盘后买」，再解释「为什么是它」
 * 3. 买不到就说买不到：一字板、高开超 8% 一律不进能买清单，不给假买点
 */

const PLAIN_VERSION = '1.0.0';
const PLAIN_CAP_KEY = 'stock_workbench_capital_v1';
const PLAIN_CAP_DEFAULT = 100000;

/* ---------- 教材原文依据：所有「可以买 / 可以低吸」判断必须可追溯 ----------
 * 用户规则（2026-11-26）：买点必须挂教材原文，不能凭技术评分凭空说能买。
 * 低吸在教材里是「盘中动作、参考素材」，与本账户「9:25选股、9:30开盘后按开盘价买入」
 * 的执行口径不同，页面只能标「教材参考」，不能写成「明天可以低吸/可以买」。
 */
const TEACH = {
  low: {
    quote: '核心：退潮期不做低吸，其他周期都可低吸。强势股低吸适用于很多阶段，但退潮初期不能参与（任何模式都失效），退潮期最好的方式是空仓。买点（B点）=支撑位=筹码集中位置=主力持仓成本；逆向确认：均线支撑、平台支撑、阳线底支撑。选股要求：近期必须有过涨停，以板块龙头和前排为主，题材/板块指数明显企稳或上涨。',
    source: '庄主《龙头低吸战法》',
    file: 'data/教材提取/视频转写/庄主_龙头低吸战法.md',
    limit: '低吸是盘中动作，与「9:25选股、9:30开盘后按开盘价买入」的账户口径不同，属参考素材，不进竞价主干。'
  },
  retreat: {
    quote: '退潮初期不能参与（任何模式都失效），退潮期最好的方式是空仓。',
    source: '庄主《龙头低吸战法》',
    file: 'data/教材提取/视频转写/庄主_龙头低吸战法.md',
    limit: '与周期女王「退潮期空仓 / 余温补跌最昂贵」互相印证。'
  },
  attack: {
    quote: '确认攻击 = 容错度，春耕夏长阶段撒网打鱼不会太差；个股自强 = 日日新高；试错3成，单只个股7成是极限，弱势取势止于三分、强势取势止于七分；10cm 10日涨幅榜前10个中，前交易日涨停时间最早的那一个是领涨。',
    source: '周期女王《确认攻击的识别与把握》',
    file: 'data/教材提取/视频转写/周期女王_确认攻击的识别与把握.md',
    limit: '具体竞价阈值（高开4~7%、昨成交额≥3亿）来自本项目 T+1 回测，不是教材原文；教材只给「仓位与市场状态」原则。'
  }
};
if (typeof window !== 'undefined') window.TEACH = TEACH;

function pBasisText(b) {
  return b ? b.quote + ' —— ' + b.source + '（' + b.file + '）' : '';
}

function pN(v, fb) {
  const n = typeof v === 'number' ? v : parseFloat(v);
  return isFinite(n) ? n : (fb === undefined ? null : fb);
}
function pRound(v, d) {
  if (v == null || !isFinite(v)) return null;
  const k = Math.pow(10, d == null ? 2 : d);
  return Math.round(v * k) / k;
}

/* ---------- 本金 ---------- */

function pGetCap() {
  try {
    const v = pN(localStorage.getItem(PLAIN_CAP_KEY), 0);
    if (v && v >= 5000 && v <= 100000000) return v;
  } catch (e) { /* 隐私模式忽略 */ }
  return PLAIN_CAP_DEFAULT;
}
function pSetCap(n) {
  const v = pN(n, 0);
  if (!v || v < 5000) return false;
  try { localStorage.setItem(PLAIN_CAP_KEY, String(Math.round(v))); } catch (e) { return false; }
  return true;
}

/* ---------- 钱的读法 ---------- */

/** 100000 → 10万；2350 → 2350块；1280000 → 128万 */
function pMoney(n) {
  const v = pN(n, 0);
  if (Math.abs(v) >= 10000) {
    const w = v / 10000;
    return (Math.abs(w) >= 100 ? w.toFixed(0) : w.toFixed(1).replace(/\.0$/, '')) + '万';
  }
  return Math.round(v) + '块';
}

/** 1600 股 → 16手 */
function pHands(shares) {
  const s = Math.max(0, Math.round(pN(shares, 0)));
  if (s % 100 === 0) return (s / 100) + '手';
  return s + '股';
}

/** 从 "≤20%" / "≤10%（高位板轻仓）" 里取 20 */
function pPctOf(txt, fb) {
  const m = String(txt == null ? '' : txt).match(/(\d+(?:\.\d+)?)\s*%/);
  return m ? parseFloat(m[1]) : (fb === undefined ? null : fb);
}

/** 从 "12.30 ~ 12.45 元" / "7.99 元（涨停排队）" 里取出价格区间 */
function pZone(txt) {
  const s = String(txt == null ? '' : txt);
  const m = s.match(/(\d+(?:\.\d+)?)\s*(?:~\s*(\d+(?:\.\d+)?))?/);
  if (!m) return null;
  const a = parseFloat(m[1]);
  const b = m[2] ? parseFloat(m[2]) : a;
  return { low: Math.min(a, b), high: Math.max(a, b), mid: pRound((a + b) / 2) };
}

/** 一手要多少钱（A股 100 股一手；科创板 688 是 200 股起） */
function pLotSize(code) {
  return String(code || '').startsWith('688') ? 200 : 100;
}

/**
 * 按本金算出「买多少手、花多少钱、最多亏多少、到目标赚多少」
 * @returns {{budget, lots, shares, cost, loss, gain, low, high, ok, note}}
 */
function pSizing(zone, stop, target, pct, cap, code) {
  const lot = pLotSize(code);
  const c = pN(cap, pGetCap());
  const budget = c * (pct == null ? 10 : pct) / 100;
  const low = pN(zone && zone.low, 0);
  const high = pN(zone && zone.high, low);
  const mid = pN(zone && zone.mid, low);
  const out = { budget: Math.round(budget), lots: 0, shares: 0, cost: 0, loss: 0, gain: 0, low, high, ok: false, note: '' };
  if (!low) { out.note = '没有可成交价格'; return out; }

  let lots = Math.floor(budget / (high * lot));
  if (lots < 1) {
    // 钱不够一手：告诉他一手要多少，别让他下错单
    out.note = '一手要 ' + pMoney(high * lot) + '，本金不够，跳过这只';
    out.shares = 0;
    return out;
  }
  out.lots = lots;
  out.shares = lots * lot;
  out.cost = Math.round(mid * out.shares);
  if (stop && stop < mid) out.loss = Math.round((mid - stop) * out.shares);
  if (target && target > mid) out.gain = Math.round((target - mid) * out.shares);
  out.ok = true;
  return out;
}

/* ---------- 术语 → 大白话 ---------- */

/** 竞价成交额占昨日成交额，换成「盘前抢单的钱有多少」 */
function pAmRatioText(ar) {
  const v = pN(ar, null);
  if (v == null) return '';
  if (v >= 8) return '开盘前就有大钱在抢，抢单金额顶得上昨天全天的 ' + v.toFixed(0) + '%';
  if (v >= 4) return '开盘前的抢单金额相当于昨天全天的 ' + v.toFixed(1) + '%，有资金在动';
  if (v >= 2) return '开盘前抢单金额是昨天全天的 ' + v.toFixed(1) + '%，量一般';
  if (v >= 1) return '开盘前没什么人抢（只有昨天成交的 ' + v.toFixed(1) + '%）';
  return '开盘前基本没人买（不到昨天成交的 1%）';
}

/** 未匹配买量：想买但买不到的人排了多少 */
function pBidText(br) {
  const v = pN(br, null);
  if (v == null) return '';
  if (v >= 20) return '还有一大堆人挂单买不到（相当于昨天成交的 ' + v.toFixed(0) + '%），说明抢得凶，但你也未必买得进';
  if (v >= 5) return '有人排着队想买，排队量是昨天成交的 ' + v.toFixed(0) + '%';
  return '';
}

/** 昨日身份 */
function pIdText(p) {
  if (p.ystatus === 'limit_up') {
    const lbc = pN(p.lbc, 0);
    if (lbc >= 4) return '昨天已经是第 ' + lbc + ' 个涨停（位置很高，一断就是大跌）';
    if (lbc >= 2) return '昨天是第 ' + lbc + ' 个涨停（连板中）';
    return '昨天刚涨停（首板）';
  }
  if (p.ystatus === 'broken') return '昨天涨停没封住被砸开了（今天如果反而高开，是资金回头的信号）';
  return '昨天没涨停';
}

/** 封单厚度 */
function pSealText(p) {
  const f = pN(p.sealFund, null);
  const amt = pN(p.aucAmt, null);
  if (p.ystatus !== 'limit_up') return '';
  if (f == null) return '';
  if (f >= 3) return '昨天封板的钱有 ' + f.toFixed(1) + ' 亿，封得很死';
  if (f >= 1) return '昨天封板花了 ' + f.toFixed(1) + ' 亿，封得住';
  return '昨天封板只花了 ' + f.toFixed(2) + ' 亿，封得不实，容易被砸开';
}

/** 昨日开板次数：v2 起这是加分项（回测：开板越多，次日越好做） */
function pBreakText(p) {
  if (p.ystatus !== 'limit_up') return '';
  const bc = pN(p.breakCount, null);
  if (bc == null) return '';
  if (bc >= 3) return '昨天涨停被砸开 ' + bc + ' 次又封回去，筹码换手很充分 —— 回测里这一档最好做';
  if (bc === 2) return '昨天涨停开板 2 次又封回，分歧换手过一轮';
  if (bc === 1) return '昨天涨停开板 1 次，不算硬封';
  return '昨天一次没开板，封得太死 —— 次日溢价通常已经被榨干，回测里这一档最差';
}

/** 昨日成交额：v2 新增的核心门槛 */
function pAmountText(p) {
  const v = pN(p.amountYi, null);
  if (v == null || v <= 0) return '';
  if (v >= 20) return '昨天成交 ' + v.toFixed(0) + ' 亿，量很足（偏大，弹性会差一点）';
  if (v >= 10) return '昨天成交 ' + v.toFixed(0) + ' 亿，资金很活跃';
  if (v >= 5) return '昨天成交 ' + v.toFixed(1) + ' 亿，正落在回测最好的量能区间';
  if (v >= 3) return '昨天成交 ' + v.toFixed(1) + ' 亿，量偏小，只能小仓';
  return '昨天只成交 ' + v.toFixed(1) + ' 亿，关注度太低，涨起来也没人接';
}

/** 高开幅度说人话 */
function pGapText(gap, pre) {
  const g = pN(gap, 0);
  const p = pN(pre, 0);
  if (g >= 9.8) return '一开盘就涨停（一字板）';
  if (g > 0.2) {
    const up = p ? '贵了 ' + (p * g / 100).toFixed(2) + ' 块' : '';
    return '比昨天收盘高开 ' + g.toFixed(2) + '%' + (up ? '，' + up : '');
  }
  if (g < -0.2) return '比昨天收盘低开 ' + Math.abs(g).toFixed(2) + '%';
  return '和昨天收盘差不多（平开）';
}

/* ---------- 单只票：能不能买 + 怎么买 ---------- */

/**
 * @param {object} p  AUCTION.scoreItem 的产物
 * @param {number} cap 本金
 * @returns {object} { can, canText, head, steps, sizing, why, jargon, warn }
 *   can: 'buy' 能买 | 'wait' 等确认 | 'chase' 买不到/追高 | 'no' 别碰
 */
function plainItem(p, cap) {
  cap = pN(cap, pGetCap());
  const plan = p.plan || {};
  const px = pN(p.aucPrice, 0);
  const pre = pN(p.preClose, 0);
  const lu = pN(p.limitUp, 0);
  const gap = pN(p.gap, 0);
  const grade = p.grade || 'C';
  const oneWord = lu > 0 && px >= lu - 0.005;

  const zone = pZone(plan.buyZone) || { low: px, high: px, mid: px };
  const stop = pN((String(plan.stopLoss || '').match(/(\d+(?:\.\d+)?)/) || [])[1], null);
  const target = pN((String(plan.target || '').match(/(\d+(?:\.\d+)?)/) || [])[1], null);
  const isTop = grade === 'S';       // 2026-12-07 闸门：只有 S 算可执行，A 只观察
  const pct = pPctOf(plan.position, isTop ? 20 : 8);
  const sz = pSizing(zone, stop, target, pct, cap, p.code);

  const why = [];
  const jargon = [];
  (p.reasons || []).forEach(t => jargon.push(t));
  (p.risks || []).forEach(t => jargon.push('风险：' + t));

  // 大白话理由：只挑最重要的两三条
  why.push(pIdText(p));
  why.push(pGapText(gap, pre));
  const amtTxt = pAmountText(p);
  if (amtTxt) why.push(amtTxt);
  const brkTxt = pBreakText(p);
  if (brkTxt) why.push(brkTxt);
  const amTxt = pAmRatioText(p.amRatio);
  if (amTxt) why.push(amTxt);
  const sealTxt = pSealText(p);
  if (sealTxt) why.push(sealTxt);
  const bidTxt = pBidText(p.bidRatio);
  if (bidTxt) why.push(bidTxt);
  if (pN(p.sectorCount, 0) >= 3) why.push('同板块昨天有 ' + p.sectorCount + ' 只涨停，是当时最热的方向');

  let can, canText, head, warn = '';
  const stopTxt = stop ? stop.toFixed(2) : '—';
  const tgtTxt = target ? target.toFixed(2) : '—';
  // 能不能买以引擎判定为准（auction.js v2 已按回测收紧到 高开4~7% + 昨成交额≥3亿）
  const canBuy = p.buyable === true || (p.buyable == null && gap >= 4 && gap <= 7);
  const amtYi = pN(p.amountYi, 0);

  if (oneWord || gap > 7) {
    can = 'chase';
    canText = '买不到';
    head = oneWord
      ? '一开盘就涨停，你挂单也排在几万人后面，基本买不进。别追，也别去涨停板上排队。'
      : '高开 ' + gap.toFixed(1) + '% 超过了 7%，再往上接就是给别人抬轿。回测里高开 6-8% 是亏的，等它回落再说。';
    warn = '这种票进「不追」清单，只在复盘时记一笔它是怎么走的，别下单。';
  } else if (!canBuy) {
    can = 'no';
    canText = '别碰';
    if (gap < 4) {
      head = '只高开 ' + gap.toFixed(2) + '%，不够强。回测里高开 1-3% 这一档胜率只有 20%～30%，做了是白送手续费，今天不动。';
      warn = '高开 4% 以上才有正期望，低开区不要再"抄底"——这不是抄底的位置。';
    } else if (amtYi > 0 && amtYi < 3) {
      head = '昨天只成交 ' + amtYi.toFixed(1) + ' 亿，资金根本没进来。这种票拉起来也没人接，今天不动。';
    } else {
      head = '竞价给的量能不够（盘前抢单太少），不满足开仓条件，今天不动。';
    }
  } else if (grade === 'S') {
    can = 'buy';
    canText = '优先买';
    head = '今天最该买的就是它（' + pN(p.lbc, 0) + ' 板 + 竞价评分 ' + pN(p.score, 0) + ' 分）。教材依据见下方「教材原文」（周期女王《确认攻击的识别与把握》）。' + (sz.ok
      ? '9:30 开盘后按 ' + zone.low.toFixed(2) + ' 到 ' + zone.high.toFixed(2) + ' 买，' + pMoney(cap) + '本金买 ' + pMoney(sz.cost) + '（' + pHands(sz.shares) + '）。'
      : head);
    warn = '昨天已经 ' + pN(p.lbc, 0) + ' 板，位置偏高，仓位别加满（S 级基准 20%）。T+1 回测：S 级 64 笔，开盘卖 +0.68%、胜率 54.7%（尾盘卖 +1.23%），是唯一正期望档位——但一半的交易还是亏的，别当成稳赚。';
  } else if (grade === 'A') {
    can = 'watch';
    canText = '只看不做';
    head = '今天不下单。它是 A 级（高分首板），但 T+1 回测里 A 级开盘卖 -0.20%、胜率 41.5%，扣掉成本不是正期望。'
      + '规则只有一条：只有 S 级（≥82 分且昨日 ≥2 板）才买，A 级再漂亮也只看。';
    warn = '今天它若封住涨停，明天就是 ' + (pN(p.lbc, 0) + 1) + ' 板，才够格进「可挂单」。今天不给挂单价、不给仓位——这是纪律，不是保守。';
  } else {
    can = 'wait';
    canText = '等确认';
    head = '开盘买入一笔。教材依据见下方「教材原文」。' + (sz.ok
      ? '9:30 开盘后在 ' + zone.low.toFixed(2) + '~' + zone.high.toFixed(2) + ' 买 ' + pHands(sz.shares) + '（' + pMoney(sz.cost) + '），买完不追加。'
      : '');
  }
  if (sz.note && can !== 'chase') warn = warn ? (warn + ' ' + sz.note) : sz.note;

  // 操作步骤
  const steps = [];
  if (can === 'buy' || can === 'wait') {
    steps.push({ k: '几点买', v: '9:30 开盘后按开盘价买；买得比开盘价稍高一点也正常（有滑点），但别追太高' });
    steps.push({ k: '买多少钱', v: zone.low === zone.high
      ? zone.low.toFixed(2) + ' 元（涨停价，只能排队）'
      : zone.low.toFixed(2) + ' ～ ' + zone.high.toFixed(2) + ' 元（开盘价 -0.5%~+1%，别追高）' });
    steps.push({ k: '买多少', v: sz.ok
      ? pHands(sz.shares) + '（约 ' + pMoney(sz.cost) + '，占本金 ' + Math.round(pct) + '%）'
      : (sz.note || '本次不买') });
    if (can === 'wait') steps.push({ k: '先别急', v: '开盘后 5 分钟，价格站在 ' + px.toFixed(2) + ' 上方、分时线没跌破均价线，再补齐剩下的；跌下去了就只留底仓' });
    steps.push({ k: '什么情况撤', v: '开盘 1 分钟内直接砸到 ' + stopTxt + ' 下方，撤单不接；冲高后 5 分钟回落超过 3%，也别补' });
    steps.push({ k: '亏多少走', v: stop
      ? '跌破 ' + stopTxt + ' 元是次日开盘的执行线（今天买的当天卖不了）' + (sz.loss ? '，这一笔最多亏 ' + pMoney(sz.loss) : '')
      : '按 -3.5% 作为次日开盘执行线，今天不能卖' });
    steps.push({ k: '涨了怎么卖', v: target
      ? '冲到 ' + tgtTxt + '（涨停）封住就留到次日开盘；封不住今天也卖不了，别在盘中去赌回封'
      : '封住涨停留到次日开盘，封不住同样等次日，今天不能卖' });
    steps.push({ k: '拿几天', v: '账户 T+1，买入当天不能卖。T+1 回测 240 天：S 级 64 笔 +0.68%（尾盘卖 +1.23%、样本外 +0.58%），A 级 -0.20%、B 级以下为负——所以只做 S 级' });
    steps.push({ k: '教材原文', v: pBasisText(TEACH.attack) });
    steps.push({ k: '依据边界', v: TEACH.attack.limit + ' 退潮 / 余温期按教材直接空仓，本条结论作废。' });
  } else if (can === 'chase') {
    steps.push({ k: '今天动作', v: '不下单。只在自选里加个标记，收盘看它到底怎么走' });
    steps.push({ k: '什么时候能碰', v: '等它回落、第二天不再一字，或者放量砸开后能快速收回，再重新评估' });
  } else if (can === 'watch') {
    steps.push({ k: '今天动作', v: '不挂单、不买。A 级只进「只看不做」区，仓位 0' });
    steps.push({ k: '什么时候能碰', v: '今天封住涨停 → 明天就是 ' + (pN(p.lbc, 0) + 1) + ' 板，明天若仍是 S 级（评分 ≥82）才进「可挂单」' });
    steps.push({ k: '盯什么', v: '只看它能不能封住、封单有多厚；封不住就当没看见，别去接' });
  } else {
    steps.push({ k: '今天动作', v: '不买。如果手上有，反弹到均线附近减掉' });
  }

  return {
    code: p.code, name: p.name, grade, score: p.score,
    can, canText, head, steps, sizing: sz, why, jargon, warn,
    px, pre, gap, stop, target, zone, pct,
    priceTxt: px.toFixed(2),
    gapTxt: (gap >= 0 ? '+' : '') + gap.toFixed(2) + '%',
  };
}

/* ---------- 自选股：明天开盘这一只怎么办 ---------- */

/**
 * @param {object} a state.analyses 里的单只分析结果
 * @returns {object} { can, canText, head, steps, why, sizing }
 */
function plainWatch(a, cap) {
  cap = pN(cap, pGetCap());
  const s = (a && a.indicators && a.indicators.summary) || {};
  const px = pN(a && a.price, 0);
  const ma20 = pN(s.ma20, null);
  const ma60 = pN(s.ma60, null);
  const sup = pN(s.support, null);
  const res = pN(s.resistance, null);
  const atrPct = pN(s.atrPct, null);
  const buyN = (a.signals || []).filter(x => x.type === 'buy').length;
  const sellN = (a.signals || []).filter(x => x.type === 'sell').length;
  const maOk = !!s.shortAboveLong;
  const belowMa20 = !!(ma20 && px < ma20);

  const why = [];
  const steps = [];
  let can, canText, head, basis = null;

  if (!s.ma20) {
    return {
      can: 'none', canText: '数据不足',
      head: '这只票的日K不够（停牌、次新或者代码有问题），算不出趋势，别凭感觉买。',
      steps: [{ k: '怎么办', v: '先去行情软件看它是不是停牌了；正常交易的话，等它有 60 根以上日K再接进来' }],
      why: [], sizing: null,
    };
  }

  // 趋势方向说人话
  if (maOk) why.push('短期均线在长期均线上方，属于上升趋势（涨的时候多、跌的时候少）');
  else why.push('短期均线在长期均线下方，属于下跌趋势（反弹容易被压回去）');
  if (ma20 && ma60) why.push('20 日线在 ' + ma20.toFixed(2) + '，60 日线在 ' + ma60.toFixed(2) + '，现价 ' + px.toFixed(2));

  if (!maOk && (sellN > 0 || belowMa20)) {
    can = 'no';
    canText = '现在别买';
    head = belowMa20
      ? '趋势是往下的，现价还在 20 日线（' + ma20.toFixed(2) + '）下面。现在买等于接往下掉的刀，等它先站回 20 日线上方再说。'
      : '均线还是空头，虽然价格暂时缠在 20 日线上方，但方向没转，别急着进。';
    steps.push({ k: '想买的话等什么', v: '等它连续 2-3 天站稳 ' + ma20.toFixed(2) + ' 上方，并且 5 日线拐头向上，那才是趋势转多的第一个证据' });
    steps.push({ k: '手上有怎么办', v: '反弹到 ' + (res ? res.toFixed(2) : ma20.toFixed(2)) + ' 附近就减，别指望它一口气翻身' });
    steps.push({ k: '什么情况彻底放弃', v: '跌破 ' + (sup ? sup.toFixed(2) : (px * 0.95).toFixed(2)) + ' 且不收回，直接清掉换票' });
  } else if (!maOk) {
    can = 'wait';
    canText = '等均线转多';
    head = '均线还是空头排列，只是价格暂时站在 20 日线上方。这种位置最容易骗人：涨两天又被打回去，等均线自己拐头才算数。';
    steps.push({ k: '等什么', v: '等 5 日线上穿 20 日线，并且 20 日线由向下变成走平或向上 —— 那才是真的转向' });
    steps.push({ k: '现在做', v: '不买。放进盯盘列表，每天收盘看一眼均线有没有拐头' });
    steps.push({ k: '手上有怎么办', v: '反弹到 ' + (res ? res.toFixed(2) : (ma20 ? ma20.toFixed(2) : '前期高点')) + ' 附近先减，别贪' });
  } else if (sellN >= 2) {
    can = 'no';
    canText = '该减不该买';
    head = '趋势还是向上的，但已经出现 ' + sellN + ' 个卖出信号（涨太多、指标到顶）。这种票是拿来卖的，不是拿来买的。';
    steps.push({ k: '手上有的', v: '先卖掉一半锁利润，剩下的用 ' + (ma20 ? ma20.toFixed(2) : '20 日线') + ' 做防守，跌破全清' });
    steps.push({ k: '空手的', v: '不追。等它回调到 20 日线附近、缩量止跌了再重新看' });
  } else if (maOk && buyN >= 2) {
    // 教材不认「信号多=能买」。这里只给教材参考位，并强制附原文与前提核对清单。
    can = 'buy';
    canText = '教材参考';
    head = '技术面有 ' + buyN + ' 个转强信号。教材的四条前提已改由系统在下方逐条核对（周期 / 涨停 / 板块 / 盘中承接），'
      + '未通过或待确认的不会买；低吸是盘中动作，属参考，不进竞价主干。';
    const zone = ma20
      ? { low: pRound(ma20 * 0.99), high: pRound(Math.min(px, ma20 * 1.02)), mid: pRound(ma20) }
      : { low: pRound(px * 0.98), high: px, mid: px };
    const stop = pRound((sup || zone.low * 0.96));
    const sz = pSizing(zone, stop, pRound(zone.mid * 1.08), 10, cap, a.code);
    steps.push({ k: '教材原文', v: pBasisText(TEACH.low) });
    steps.push({ k: '系统核对前提', v: '周期 / 涨停 / 板块 / 盘中承接四条由系统逐条核对，结果见详情页「教材四前提 · 系统实时核对」；未通过或待确认就不买，空仓正常。' });
    steps.push({ k: '账户口径', v: TEACH.low.limit + ' 本账户只在 9:25 选股、9:30 开盘后按开盘价买入，10:30 后不开新仓；T+1 当天不能卖。' });
    steps.push({ k: '教材参考位', v: '20 日线附近 ' + zone.low.toFixed(2) + ' ～ ' + zone.high.toFixed(2) + '（现价 ' + px.toFixed(2) + '）。这是原文里「均线支撑」的落点，不是买入指令。' });
    steps.push({ k: '亏多少走', v: '跌破 ' + stop.toFixed(2) + ' 走' + (sz.loss ? '，这一笔最多亏 ' + pMoney(sz.loss) : '') });
    return { can, canText, head, steps, why, sizing: sz, ma20, px, zone, stop, basis: TEACH.low };
  } else if (maOk && buyN === 1) {
    can = 'wait';
    canText = '教材参考：试错';
    basis = TEACH.attack;
    head = '趋势向上但只有 1 个转强信号。教材只给「试错3成、单只7成是极限」的仓位原则，没有「信号少也能买」这条规则；这里只作参考，不是买入指令。';
    steps.push({ k: '教材原文', v: pBasisText(TEACH.attack) });
    steps.push({ k: '依据边界', v: TEACH.attack.limit + ' 退潮 / 余温期按教材空仓，本条作废。' });
    steps.push({ k: '教材参考位', v: '等回踩 ' + (ma20 ? ma20.toFixed(2) : '20 日线') + ' 附近，或者放量突破 ' + (res ? res.toFixed(2) : '前高') + ' 之后再核对，不是到价就买' });
    steps.push({ k: '仓位原则', v: '教材试错3成、单只7成是极限；本账户按 5% 试仓更保守，走对了也不加到 10% 以上' });
    steps.push({ k: '亏多少走', v: '跌破 ' + (sup ? sup.toFixed(2) : (ma20 ? (ma20 * 0.97).toFixed(2) : '支撑位')) + ' 就走' });
  } else {
    can = 'wait';
    canText = '先看着';
    head = '趋势偏多但没给出明确买点，属于"能拿不能追"。有仓位就拿着，空仓别为了买而买。';
    steps.push({ k: '等什么', v: '等它放量突破 ' + (res ? res.toFixed(2) : '近期高点') + '，或者回踩 ' + (ma20 ? ma20.toFixed(2) : '20 日线') + ' 不破再考虑' });
    steps.push({ k: '现在做', v: '什么都不做，加进盯盘列表，每天看一眼就行' });
  }

  // 超买：涨太多的时候，再好的趋势也不是买点
  const tv = pN(s.trendValue, null);
  if (tv != null && tv >= 90) {
    why.push('趋势线 ' + tv.toFixed(0) + ' 已经进了超买区（≥90 就是涨太多）');
    if (can === 'buy') {
      can = 'wait';
      canText = '涨过头了，别追';
      head = '趋势没问题，但它已经涨了一大段（趋势线 ' + tv.toFixed(0) + ' 在超买区）。这个位置买最容易买在最高点，等回调到 20 日线附近再看。';
      steps.length = 0;
      steps.push({ k: '现在做', v: '不追。涨了这么多，风险已经大于机会' });
      steps.push({ k: '等什么', v: '等回调到 ' + (ma20 ? ma20.toFixed(2) : '20 日线') + ' 附近，缩量不再跌了再说' });
      steps.push({ k: '手上有怎么办', v: '这是减仓位置不是加仓位置，冲高先卖一半' });
    } else if (can !== 'no') {
      head = '它已经涨到超买区（趋势线 ' + tv.toFixed(0) + '），这个位置只适合减仓，不适合买。' + head;
    }
  }

  if (atrPct != null) {
    why.push('它每天正常波动大约 ' + atrPct.toFixed(1) + '%，所以止损别设得比这个还窄，否则一震荡就被扫出去');
  }
  if (sellN && can === 'buy') why.push('注意还有 ' + sellN + ' 个偏弱的信号，别重仓');

  return { can, canText, head, steps, why, sizing: null, ma20, px, basis };
}

/* ---------- 教材四前提：系统实时核对，不把核对工作推给用户 ----------
 * 结果三态：ok=满足 / no=不满足 / unknown=盘中待确认。
 * unknown 绝不冒充 ok——数据不够就说不知道，这是数据真实性铁律。
 */
function plainPrereq(a, ctx) {
  ctx = ctx || {};
  const s = (a && a.indicators && a.indicators.summary) || {};
  const code = a && a.code;
  const items = [];
  const mk = (key, label, state, detail) => items.push({ key, label, state, detail });

  // ① 周期：退潮 / 余温 / 切割 / 冰点，教材不做低吸
  const cyc = ctx.cycle || null;
  if (!cyc) {
    mk('cycle', '① 今天不是退潮 / 余温期', 'unknown', '系统还没取到当日周期判定，不替你假设安全；先到「9:25 竞价」页取周期数据');
  } else {
    const phase = String(cyc.phase || cyc.key || '');
    const name = String(cyc.name || phase || '未知周期');
    const blocked = /^(retreat|yuwin|cut|ice)$/.test(phase) || /退潮|余温|切割|冰点/.test(name);
    mk('cycle', '① 今天不是退潮 / 余温期', blocked ? 'no' : 'ok',
      blocked
        ? '当前周期「' + name + '」：庄主《龙头低吸战法》要求退潮期空仓，周期女王要求余温阶段全部舍弃，本条不满足'
        : '当前周期「' + name + '」，在教材允许参与低吸的周期范围内');
  }

  // ② 近期涨停：用十日榜的日 K / 涨停次数自动核对
  const row = ctx.rankRow || null;
  if (!row) {
    mk('limitup', '② 近期有过涨停', 'unknown', '这只票不在十日榜里，系统没有它的涨停记录，不替你判定');
  } else {
    const lu = pN(row.limitups, 0);
    const cl = Array.isArray(row.closes) ? row.closes : [];
    const computed = cl.some((c, i) => i > 0 && pN(c, 0) / pN(cl[i - 1], 1) - 1 >= 0.098);
    const hit = lu > 0 || computed;
    mk('limitup', '② 近期有过涨停', hit ? 'ok' : 'no',
      hit
        ? '近 10 个交易日有 ' + (lu > 0 ? lu : '≥1') + ' 次涨停（十日榜真实日 K 核对），符合教材「一个涨停都没有谈不上强势」'
        : '近 10 个交易日没有涨停，教材直接排除');
  }

  // ③ 板块龙头或前排：按周期女王「10 日涨幅榜前 10 识别领涨」近似
  const all = Array.isArray(ctx.rankAll) ? ctx.rankAll : [];
  const rowCode = row ? String(row.code || code) : String(code);
  const idx = row ? all.findIndex(x => String(x.code) === rowCode) : -1;
  const rank = idx >= 0 ? idx + 1 : null;
  const same = row ? all.filter(x => x.sector && x.sector === row.sector) : [];
  const sidx = same.findIndex(x => String(x.code) === rowCode);
  const srank = sidx >= 0 ? sidx + 1 : null;
  if (rank != null && rank <= 10) {
    mk('leader', '③ 板块龙头或前排', 'ok', '全市场 10 日涨幅榜第 ' + rank + ' 名；进入教材「前 10 里识别领涨」的候选池');
  } else if (srank === 1 && same.length > 1) {
    mk('leader', '③ 板块龙头或前排', 'ok', '板块「' + row.sector + '」内 10 日涨幅第 1（榜单样本内），属前排');
  } else {
    mk('leader', '③ 板块龙头或前排', 'unknown',
      '全市场第 ' + (rank == null ? '—' : rank) + ' 名、板块内第 ' + (srank == null ? '—' : srank)
      + ' 名；教材要的是龙头或前排，系统只能按 10 日涨幅榜近似，是否领涨还要看涨停时间，暂不替你确认');
  }

  // ④ 支撑位盘中承接：实时开高低 + 现价近似（非分钟逐笔）
  const q = (ctx.quotes || {})[code] || {};
  const lo = pN(q.low, null), px = pN(q.price, null);
  const zone = ctx.zone || null;
  const zlo = zone && zone.low != null ? zone.low : (s.ma20 ? pRound(s.ma20 * 0.99) : null);
  const zhi = zone && zone.high != null ? zone.high : (s.ma20 ? pRound(s.ma20 * 1.02) : null);
  if (lo == null || px == null || zlo == null) {
    mk('support', '④ 支撑位盘中跌不破、碰到就拉起', 'unknown', '没有实时盘中行情（最低价 / 现价）或算不出支撑位，系统不替你确认承接');
  } else if (px < zlo) {
    mk('support', '④ 支撑位盘中跌不破、碰到就拉起', 'no',
      '现价 ' + px.toFixed(2) + ' 已跌破支撑下沿 ' + zlo.toFixed(2) + '；教材：全天无明显放量且破了支撑位，无条件执行纪律');
  } else if (lo <= zhi && lo >= zlo * 0.99 && px > lo) {
    mk('support', '④ 支撑位盘中跌不破、碰到就拉起', 'ok',
      '盘中最低 ' + lo.toFixed(2) + ' 触及支撑区 ' + zlo.toFixed(2) + '~' + zhi.toFixed(2) + ' 后拉回 ' + px.toFixed(2) + '，符合「碰到就拉起」');
  } else {
    mk('support', '④ 支撑位盘中跌不破、碰到就拉起', 'unknown',
      '盘中最低 ' + lo.toFixed(2) + ' 还没回踩到支撑区 ' + zlo.toFixed(2) + '~' + zhi.toFixed(2) + '，暂无承接证据，不能当满足');
  }

  const no = items.filter(x => x.state === 'no').length;
  const unknown = items.filter(x => x.state === 'unknown').length;
  const verdict = no ? 'no' : (unknown ? 'wait' : 'ok');
  const verdictText = no
    ? '教材前提不满足 ' + no + ' 条：系统判定不买，空仓正常'
    : (unknown
      ? '还有 ' + unknown + ' 条要等盘中数据确认，系统不替你假设满足；确认前不买'
      : '四条前提系统已全部核对通过，属教材允许的盘中参考标的（本账户仍只做 9:25 选股、9:30 开盘后买入）');

  return {
    verdict, verdictText, items, basis: TEACH.low,
    note: '第④条用当日开高低 + 现价近似，不是分钟级逐笔；盘中随实时行情自动重算。'
  };
}

/* ---------- 全局：今天到底能买什么 ---------- */

/**
 * @param {object} r   state.auctionResult
 * @param {object} cyc state.cycleResult
 * @param {number} cap 本金
 */
function plainDay(r, cyc, cap) {
  cap = pN(cap, pGetCap());
  if (!r || !r.meta) {
    return { can: false, title: '还没拿到今天的竞价数据', sub: '交易日 9:15 之后点「取当日竞价数据」，9:25 出结果后就告诉你今天能买什么。', items: [], blocked: [], cap };
  }
  const verdict = r.verdict || {};
  const picks = (r.picks || []).map(p => plainItem(p, cap));
  const buyable = picks.filter(x => x.can === 'buy' || x.can === 'wait');
  const blocked = picks.filter(x => x.can === 'chase' || x.can === 'no');
  const posPct = cyc ? pN(cyc.positionPct, 0) : null;

  let can = false, title = '', sub = '';

  if (posPct != null && posPct <= 5) {
    title = '今天不买，空仓看戏';
    sub = '周期处在「' + String(cyc.name || '').replace(/（.*?）/g, '') + '」，这个阶段教材要求仓位归零。'
      + (picks.length ? '盘面里 ' + picks.slice(0, 2).map(x => x.name).join('、') + ' 比较强，但只是记一笔，不下单。' : '今天没有值得记的票。');
    can = false;
  } else if (!buyable.length) {
    title = '今天没有能买的票';
    sub = blocked.length
      ? '竞价看起来强的 ' + blocked.slice(0, 3).map(x => x.name).join('、') + ' 要么一字板排不进去、要么高开太多，买不到就不追。空仓等明天。'
      : '今天没有 S 级（≥82 分且昨日 ≥2 板）。A 级只观察、不下单——空仓不是错过，是把子弹留给下一天。';
  } else {
    can = true;
    const first = buyable[0];
    const sz = first.sizing || {};
    title = buyable.length === 1 ? '今天只有 1 只能买：' + first.name : '今天有 ' + buyable.length + ' 只能买，先看 ' + first.name;
    sub = '按 ' + pMoney(cap) + ' 本金，' + first.name + ' 用 ' + pMoney(sz.cost || 0) + '（' + pHands(sz.shares || 0) + '）就够，'
      + '剩下的钱留着，不要一只票押满。';
  }

  return {
    can, title, sub, cap,
    items: buyable.concat(blocked),
    buyable, blocked,
    verdictTitle: verdict.title || '',
    posPct,
  };
}

/* ---------- 股票名打码（群消息防检测） ---------- */

/**
 * 常用字首字母表：只收股票名里高频出现的字。
 * 查不到的字用「码位取模」兜底，保证每次生成同一个字母（稳定、可读、不是原名）。
 */
const PY_INIT = {
  a: '阿埃艾爱安鞍岸昂奥澳氨',
  b: '八巴白百柏邦帮包宝保堡报北贝备奔本比毕碧边变标表别宾滨冰兵并波玻博薄补不布步部板半办伴榜棒胞饱暴爆杯背倍苯泵逼鼻彼笔币必闭陛弊蔽壁避臂编扁便遍辨辩鳖丙柄病拨剥播伯驳泊勃铂脖渤搏箔卜捕',
  c: '材财彩菜灿仓沧曹草测层长常厂场畅超朝潮车成城程池赤充崇出川船创春纯磁慈次从促翠村存',
  d: '达大代带丹单当导岛到道德灯登等低迪地帝第电店甸雕调东动都斗独杜度短段堆队盾多',
  e: '鄂恩尔二',
  f: '发法帆凡繁方防房飞非肥分丰风封峰冯凤佛夫服福抚府付附复富阜',
  g: '改甘赣钢港高告歌革格根工公功供宫共沟古骨固故关观管光广归贵桂国果',
  h: '哈海含汉航好合河荷核和黑恒红宏洪虹后湖互沪华化淮欢环皇黄徽汇惠活火',
  j: '机基吉集济计记纪技加佳家嘉甲价尖检建健江疆交蕉胶焦角脚教接街节杰洁解金津进近京经精井景警净竟九久酒旧居局菊巨具聚卷决军均俊',
  k: '卡开凯康科可克客垦空孔控口库快矿昆',
  l: '拉来兰蓝览缆劳老乐雷冷离黎礼李里理力立丽利连联廉练炼良梁粮辽料林临玲灵领流柳六龙隆垄楼鲁陆铝绿略轮论罗洛络旅律',
  m: '马麦满茂贸煤美门蒙锰梦弥米密绵面苗民敏明鸣模摩磨莫墨母木牧',
  n: '内南能尼年宁农女诺纳',
  o: '欧',
  p: '盘培佩配鹏皮片品平评屏坡莆浦普谱',
  q: '七期齐奇骑旗企启汽千前钱强桥秦青轻清庆琼秋曲区全泉群',
  r: '燃染热人仁日荣容融如乳软瑞润',
  s: '三色森沙山商上尚少绍设社深神沈升生声胜圣师石时实食士世市事试视适收手守首寿售蔬输属数双水顺说硕丝思斯四松苏素塑酸随穗孙索',
  t: '塔台太泰谈碳汤唐陶特腾提体天田铁通同铜统头投透图土团推退拓',
  w: '挖外湾完万王网旺望威微为维伟卫位温文稳无五武物',
  x: '西希息稀土细厦先纤显现线相香祥响向象消销小效协欣新信兴星行形幸性雄休修秀需徐许续蓄宣玄选学雪勋迅',
  y: '压亚烟延严研盐颜眼演验阳洋养样药要耀业一医仪宜移已亿义艺议异益谊印应英婴营影硬永用优邮油有又右于余鱼渔宇羽雨语玉育预元员园源远院约月岳云运',
  z: '杂再在暂则增展占战张章招昭找照折浙针珍真诊振镇整正证政支知直职植止只纸指制质治致智中忠终钟种众重舟周洲轴珠主住注专转装状追准卓咨资子紫字自总纵走租足组钻最左作',
};

function pInitial(ch) {
  if (!ch) return '';
  const c = ch.charCodeAt(0);
  if (c < 128) return ch.toLowerCase();               // 字母/数字原样小写
  for (const k in PY_INIT) { if (PY_INIT[k].indexOf(ch) !== -1) return k; }
  return String.fromCharCode(97 + (c % 26));          // 兜底：稳定的小写字母
}

/**
 * 股票名打码：龙江交通 → 龙j交通，克来机电 → 克l机电，联创电子 → 联c电子
 * 规则：保留首字和后面所有字，只把第 2 个字换成小写首字母。
 * ST / XD / N 这类前缀先剥掉再打码，避免把前缀当名字。
 */
function pMaskName(name) {
  let s = String(name == null ? '' : name).trim();
  if (!s) return '';
  const m = s.match(/^(\*?ST|XD|XR|DR|N|C)/i);
  let prefix = '';
  if (m && s.length > m[1].length + 1) { prefix = m[1]; s = s.slice(m[1].length); }
  if (s.length <= 1) return prefix + s;
  const letter = pInitial(s[1]);
  if (s.length === 2) return prefix + s[0] + letter;
  return prefix + s[0] + letter + s.slice(2);
}

window.PLAIN = {
  VERSION: PLAIN_VERSION,
  CAP_DEFAULT: PLAIN_CAP_DEFAULT,
  getCap: pGetCap,
  setCap: pSetCap,
  money: pMoney,
  hands: pHands,
  item: plainItem,
  watch: plainWatch,
  day: plainDay,
  prereq: plainPrereq,
  BASIS: TEACH,
  basisText: pBasisText,
  mask: pMaskName,
  _u: { pZone, pSizing, pGapText, pAmRatioText, pLotSize, pPctOf, pInitial },
};
