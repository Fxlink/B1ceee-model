/**
 * 内容合规体检（金融内容公开发布）
 *
 * 背景：无证券投资咨询资质，公开发布「荐股」内容存在合规风险。
 * 依据：《证券法》关于未经核准不得从事证券投资咨询业务的规定，
 *       《证券投资顾问业务暂行规定》关于不得对涨跌作出确定性判断、不得承诺收益的要求。
 *
 * 本模块只做两件事：
 *   1. 扫描文本里的高风险措辞，指出问题类型与建议替换
 *   2. 一键把确定性/承诺性表述改成条件式观察表述
 *
 * 它不能替代法务审核，只能挡住最常见的坑。
 */
const COMPLIANCE_VERSION = '1.0.0';

/** level: high=确定性预测/承诺收益/操纵内幕（必删）, mid=投资建议/诱导用语（建议改）, low=绝对化操作（可留） */
const RISK_RULES = [
  { type: '确定性预测', level: 'high', fix: '需观察能否延续',
    words: ['必涨', '必封板', '涨停必到', '必到涨停', '一定涨', '肯定涨', '铁定涨', '必涨停', '稳涨停'] },
  { type: '承诺收益', level: 'high', fix: '存在不确定性',
    words: ['稳赚不赔', '只赚不赔', '稳赚不亏', '稳赚', '包赚', '保证收益', '确保收益', '无风险', '零风险', '稳赢', '躺赚', '保本保收益', '翻倍收益', '暴富'] },
  { type: '操纵/内幕', level: 'high', fix: '公开信息',
    words: ['内幕', '庄家', '坐庄', '拉抬', '操纵股价', '老鼠仓', '主力拉升'] },
  { type: '诱导交易', level: 'high', fix: '交流',
    words: ['带单', '喊单', '跟单', '收徒', '进群领牛股', '加微信送股', '代客理财', '代操盘'] },
  { type: '投资建议表述', level: 'mid', fix: '观察',
    words: ['推荐买入', '建议买入', '买入评级', '建议卖出', '清仓换股', '目标价'] },
  { type: '诱导性用语', level: 'mid', fix: '个股',
    words: ['牛股', '黑马股', '金股', '翻倍黑马', '最牛', '第一牛股', '妖股推荐'] },
  { type: '过度诱导', level: 'mid', fix: '控制仓位',
    words: ['满仓干', '梭哈', '全仓买入', '一把梭', 'all in', 'ALL IN', 'All in'] },
  { type: '绝对化操作', level: 'low', fix: '逢低关注',
    words: ['抄底', '逃顶', '必买', '闭眼买'] }
];

/** 金融内容公开发布的固定风险提示 */
const RISK_NOTICE_SHORT = '个人复盘记录，不构成投资建议';
const RISK_NOTICE_LONG = [
  '【风险提示】',
  '本文为个人交易复盘记录，仅用于整理自己的观察与纪律，不构成任何投资建议或买卖依据。',
  '文中提及的个股均为当日盘面案例，仅作方法说明，不代表推荐。',
  '本人不具备证券投资咨询业务资格，不代客理财、不推荐个股、不承诺收益。',
  '股市有风险，交易需谨慎，据此操作风险自担。'
].join('\n');

/**
 * 扫描文本
 * @returns {{ok:boolean, level:'none'|'low'|'mid'|'high', hits:Array, total:number}}
 */
/* 否定语境：词前面出现这些字，说明是在说「不做」，不算违规 */
const NEGATORS = ['不', '未', '无', '禁', '别', '杜绝', '避免', '切勿', '不得', '严禁'];

function isNegated(src, idx) {
  // 只在本分句内判断：遇到标点就截断，避免「稳赚不赔，庄家进场」里"庄家"被误判为否定
  const pre = src.slice(Math.max(0, idx - 5), idx);
  const cut = pre.search(/[，。；！？、,.!?;:\n]/);
  const seg = cut >= 0 ? pre.slice(cut + 1) : pre;
  return NEGATORS.some(n => seg.indexOf(n) !== -1);
}

function checkCompliance(text) {
  const src = String(text == null ? '' : text);
  const hits = [];
  let total = 0;
  let level = 'none';

  RISK_RULES.forEach(rule => {
    rule.words.forEach(w => {
      let idx = src.indexOf(w);
      let count = 0;
      while (idx !== -1) {
        if (!isNegated(src, idx)) count++;      // 「不代客理财」这类否定表述不计
        idx = src.indexOf(w, idx + w.length);
      }
      if (count > 0) {
        total += count;
        hits.push({ word: w, type: rule.type, level: rule.level, fix: rule.fix, count });
        if (rule.level === 'high') level = 'high';
        else if (rule.level === 'mid' && level !== 'high') level = 'mid';
        else if (rule.level === 'low' && level === 'none') level = 'low';
      }
    });
  });

  hits.sort((a, b) => {
    const rank = { high: 0, mid: 1, low: 2 };
    return rank[a.level] - rank[b.level] || b.count - a.count;
  });

  return { ok: total === 0, level, hits, total };
}

/** 一键净化：把高风险表述换成观察式表述（否定句原样保留） */
function sanitizeCompliance(text) {
  let out = String(text == null ? '' : text);
  RISK_RULES.forEach(rule => {
    rule.words.slice().sort((a, b) => b.length - a.length).forEach(w => {
      if (out.indexOf(w) === -1) return;
      const re = new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g');
      out = out.replace(re, (m, offset) => (isNegated(out, offset) ? m : rule.fix));
    });
  });
  return out;
}

/** 合规状态条的一行摘要 */
function complianceSummary(res) {
  if (!res || res.total === 0) return '未发现高风险表述';
  const high = res.hits.filter(h => h.level === 'high');
  if (high.length) return `发现 ${res.total} 处高风险表述（${high.map(h => h.word).join('、')}），建议先净化再发`;
  return `发现 ${res.total} 处需注意的表述（${res.hits.map(h => h.word).slice(0, 4).join('、')}）`;
}

window.COMPLIANCE = {
  VERSION: COMPLIANCE_VERSION,
  RULES: RISK_RULES,
  NOTICE_SHORT: RISK_NOTICE_SHORT,
  NOTICE_LONG: RISK_NOTICE_LONG,
  check: checkCompliance,
  sanitize: sanitizeCompliance,
  summary: complianceSummary
};
