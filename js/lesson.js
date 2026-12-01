/* ============================================================================
 * 战法学习 · 场景案例库（前端渲染）
 * ----------------------------------------------------------------------------
 * 数据来源：data/lesson-cases.json
 *   由 server/gen_lesson_cases.js 用 240 个交易日的真实历史行情生成，
 *   打分复用线上引擎（js/auction.js），结算复用 js/live.js 的 T+1 口径。
 *
 * 设计原则（与项目铁律一致）：
 *   1. 案例必须是**真实发生过的行情**，不是编的故事；
 *   2. 每个场景尽量给「一个赚的 + 一个亏的」，只给赚的是骗人；
 *   3. 没有历史数据的场景（周期判定等）**明确写"无案例"并说明为什么**，不硬凑；
 *   4. 教材与回测冲突的地方，直接写出来（例如 5 板否决其实是放弃收益换安全）。
 * ========================================================================== */
(function (global) {
  'use strict';

  var state = { data: null, rules: null, loading: false, error: null, group: 'all', mode: 'cases' };

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  /** 教材原文里带 markdown 粗体标记，先转义再把 **x** 换成 <b>x</b>，避免直接显示星号 */
  function fmt(s) {
    return esc(s).replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
  }

  /** 引擎 reasons 里偶尔带 null 字样（历史池 sector 为 null 导致），渲染前清掉 */
  function cleanList(arr) {
    return (arr || []).filter(function (t) {
      return t && !/null/i.test(t) && !/「null」/.test(t);
    });
  }

  var EXIT_TEXT = {
    t1_open: '次日开盘卖出',
    t1_close: '次日收盘卖出',
    wait_next: '待次日数据结算',
  };

  /* ---------- 本机回测验证（第二步：把教材规则逐条拿数据验） ----------
   * 数据来源 data/kb-rule-validation.json，由 server/kb_validate_rules.js 生成。
   * 四档判定是写死的门槛（n≥100 且 |t|≥1.6），不是拍脑袋：
   *   样本不够或统计不显著的一律「部分成立」，绝不硬说有效。 */
  var VERDICT = {
    verified: { cls: 'lb-ok', txt: '✅ 本机有效' },
    refuted: { cls: 'lb-bad', txt: '❌ 本机反向' },
    partial: { cls: 'lb-part', txt: '◐ 部分成立' },
    noData: { cls: 'lb-nodata', txt: '— 无法验证' },
  };

  function pctCls(v) { return v == null ? '' : (v > 0 ? 'ls-up' : (v < 0 ? 'ls-down' : '')); }
  function pctTxt(v) { return v == null ? '—' : ((v > 0 ? '+' : '') + v + '%'); }

  /** 把 detail 数组渲染成小表；卖出口径那张是「开盘 vs 尾盘」两列对照 */
  function renderDetail(rule) {
    var rows = rule.detail || [];
    if (!rows.length) return '';
    var isCompare = rows[0] && rows[0].openMean !== undefined &&
      rows[0].closeMean !== undefined && rows[0].mean === undefined;

    var head, body;
    if (isCompare) {
      head = '<tr><th>档位</th><th>笔数</th><th>开盘卖</th><th>尾盘卖</th><th>差</th></tr>';
      body = rows.map(function (r) {
        return '<tr><td>' + esc(r.band || r.grade) + '</td>' +
          '<td>' + (r.n == null ? '—' : r.n) + '</td>' +
          '<td class="' + pctCls(r.openMean) + '">' + pctTxt(r.openMean) + '</td>' +
          '<td class="' + pctCls(r.closeMean) + '">' + pctTxt(r.closeMean) + '</td>' +
          '<td class="' + pctCls(r.edge) + '">' + (r.edge == null ? '—' : (r.edge > 0 ? '+' : '') + r.edge + 'pct') + '</td></tr>';
      }).join('');
    } else {
      head = '<tr><th>分档</th><th>笔数</th><th>均值</th><th>胜率</th><th>t 值</th></tr>';
      body = rows.map(function (r) {
        return '<tr><td>' + esc(r.band) + '</td>' +
          '<td>' + (r.n == null || r.n === 0 ? '—' : r.n) + '</td>' +
          '<td class="' + pctCls(r.mean) + '">' + pctTxt(r.mean) + '</td>' +
          '<td>' + (r.winRate == null ? '—' : r.winRate + '%') + '</td>' +
          '<td>' + (r.t == null ? '—' : r.t) + '</td></tr>';
      }).join('');
    }
    return '<div class="ls-tblwrap"><table class="ls-tbl">' + head + body + '</table></div>';
  }

  function renderRule(r) {
    var v = VERDICT[r.verdict] || VERDICT.partial;
    return '' +
      '<div class="ls-card ls-rule">' +
        '<div class="ls-card-head">' +
          '<div class="ls-title">' + esc(r.title) + '<span class="ls-badge ' + v.cls + '">' + v.txt + '</span></div>' +
        '</div>' +
        '<div class="ls-meta">' +
          '<div class="ls-meta-item"><i>教材主张</i>' + fmt(r.claim) +
            (r.src ? '<br><span class="ls-src">出处：' + esc(r.src) + '</span>' : '') + '</div>' +
        '</div>' +
        renderDetail(r) +
        (r.note ? '<div class="ls-statnote">📐 ' + fmt(r.note) + '</div>' : '') +
      '</div>';
  }

  function renderRules() {
    var d = state.rules;
    if (!d) return '<div class="ls-loading">正在读取验证结果…</div>';
    var c = d.counts;
    var sum = '' +
      '<div class="ls-summary">' +
        '<div class="ls-sum-item"><b>' + c.total + '</b><span>已验规则</span></div>' +
        '<div class="ls-sum-item ls-ok"><b>' + c.verified + '</b><span>本机有效</span></div>' +
        '<div class="ls-sum-item ls-bad"><b>' + c.refuted + '</b><span>本机反向</span></div>' +
        '<div class="ls-sum-item"><b>' + c.partial + '</b><span>部分成立</span></div>' +
        '<div class="ls-sum-item ls-mute"><b>' + c.noData + '</b><span>无数据可验</span></div>' +
        '<div class="ls-sum-note">' + esc(d.note) + '</div>' +
      '</div>';
    var body = (d.rules || []).map(renderRule).join('');
    return sum + body +
      '<div class="ls-foot">' +
        '判定门槛写死在脚本里：n≥100 且 |t|≥1.6 才给「有效 / 反向」，其余一律「部分成立」。<br>' +
        '「无法验证」不是否定教材，是本机缺字段（板块归属、竞价换手、分钟 K、逐笔笔数）——' +
        '这七条要等数据补齐，不猜结论。' +
      '</div>';
  }

  /* ---------- 单个案例 ---------- */
  function renderCase(c, idx) {
    var win = c.ret != null && c.ret > 0;
    var retCls = c.ret == null ? '' : (win ? 'ls-up' : 'ls-down');
    var tagTxt = c.ret == null ? '示例' : (win ? '盈利样本' : '亏损样本');
    var tagCls = c.ret == null ? 'ls-tag-mute' : (win ? 'ls-tag-up' : 'ls-tag-down');

    /* 背景 */
    var bk = [];
    bk.push('<b>' + esc(c.date) + '</b> · ' + esc(c.name) + ' <span class="ls-code">' + esc(c.code) + '</span>');
    if (c.sector && c.sector !== '未分类') bk.push('板块：' + esc(c.sector));
    bk.push('昨日 <b>' + c.lbc + ' 板</b>' +
      (c.breakCount ? '，盘中开板 <b>' + c.breakCount + '</b> 次' : '，一字未开板') +
      (c.firstTime ? '，首封 ' + esc(c.firstTime) : ''));
    bk.push('昨日成交额 <b>' + c.amountYi + ' 亿</b>，流通市值 <b>' + c.floatMvYi + ' 亿</b>');
    bk.push('今日竞价 ' + (c.gap >= 0 ? '<span class="ls-up">高开 ' + c.gap + '%</span>'
      : '<span class="ls-down">低开 ' + Math.abs(c.gap) + '%</span>') +
      '（' + c.preClose + ' → <b>' + c.open + '</b>）');
    bk.push('引擎评分 <b>' + c.score + '</b> 分 / ' + esc(c.grade) + ' 级');

    /* 交易过程 */
    var steps = [];
    steps.push('09:30 按开盘价 <b>' + c.open + '</b> 买入（账户只能按开盘价成交）');
    if (c.sealLu) {
      steps.push('当日盘中冲板 <b>' + c.lu + '</b> 并封住 → 按规则封板当日不卖（T+1 也卖不了）');
    } else if (c.touchLu) {
      steps.push('当日触到涨停 <b>' + c.lu + '</b> 但没封住 → 触板未封，一半在涨停价走、一半留收盘');
    } else if (c.hitStop) {
      steps.push('当日最低跌破止损 <b>' + c.stop + '</b> → 当日不能卖，只能等次日开盘执行');
    } else {
      steps.push('当日未触板、未破止损（止损位 <b>' + c.stop + '</b>），走正常 T+1 结算');
    }
    if (c.next2Open && c.next2Open > 0) {
      steps.push('次日 <b>' + esc(c.nextDay) + '</b> 开盘 <b>' + c.next2Open + '</b> 全部卖出（' +
        (EXIT_TEXT[c.exitType] || esc(c.exitType)) + '）');
    } else {
      steps.push('次日数据缺失，无法结算');
    }

    /* 风险 / 依据：引擎常把同一句同时 push 进 reasons 和 risks，这里去重 */
    var rs = cleanList(c.risks);
    var rea = cleanList(c.reasons).filter(function (t) {
      return !rs.some(function (x) { return x === t || x.indexOf(t.slice(0, 16)) === 0; });
    });

    return '' +
      '<div class="ls-case ' + (win ? 'lc-win' : (c.ret == null ? 'lc-plain' : 'lc-loss')) + '">' +
        '<div class="ls-case-head">' +
          '<span class="ls-tag ' + tagCls + '">' + tagTxt + (idx === 0 ? '' : ' ②') + '</span>' +
          '<span class="ls-case-title">' + esc(c.date) + ' ' + esc(c.name) + ' ' + esc(c.code) + '</span>' +
          '<span class="ls-ret ' + retCls + '">' +
            (c.ret == null ? '收益不适用' : (win ? '+' : '') + c.ret + '%') +
          '</span>' +
        '</div>' +
        '<div class="ls-case-body">' +
          '<div class="ls-row"><span class="ls-k">案例背景</span><span class="ls-v">' + bk.join('；') + '</span></div>' +
          '<div class="ls-row"><span class="ls-k">交易过程</span><span class="ls-v">' +
            steps.map(function (s, i) { return (i + 1) + '. ' + s; }).join('<br>') + '</span></div>' +
          '<div class="ls-row"><span class="ls-k">结果复盘</span><span class="ls-v">' +
            (c.ret == null
              ? '本场景只做规则演示，不统计收益。'
              : '按 T+1 口径结算 <b class="' + retCls + '">' + (win ? '+' : '') + c.ret + '%</b>' +
                '（已扣双边 0.15% 成本）。' +
                (win
                  ? '这一笔走对了，但单笔赚钱不代表方法有效，要看同场景的期望值。'
                  : '这一笔按规则止损/正常走，亏损在计划内 —— 亏损本身不是执行错误，破位不走才是。')) +
          '</span></div>' +
          (rea.length
            ? '<div class="ls-row"><span class="ls-k">引擎判断</span><span class="ls-v ls-muted">' +
              rea.map(function (t) { return '· ' + esc(t); }).join('<br>') + '</span></div>'
            : '') +
          (rs.length
            ? '<div class="ls-row"><span class="ls-k">风险提示</span><span class="ls-v ls-warn">' +
              rs.map(function (t) { return '· ' + esc(t); }).join('<br>') + '</span></div>'
            : '') +
        '</div>' +
      '</div>';
  }

  /* ---------- 单个场景卡 ---------- */
  function renderScene(s) {
    var badge, statHtml = '';

    if (!s.dataBacked) {
      badge = '<span class="ls-badge lb-nodata">仅规则 · 无历史案例</span>';
    } else if (s.caseCount > 0) {
      badge = '<span class="ls-badge lb-ok">真实案例 ×' + s.caseCount + '</span>';
    } else {
      badge = '<span class="ls-badge lb-nodata">无可用样本</span>';
    }

    if (s.stat) {
      var wr = s.stat.winRate;
      var mw = s.stat.mean;
      statHtml = '<span class="ls-stat">同场景 ' + s.stat.n + ' 笔 · 胜率 <b>' + wr + '%</b> · 均值 <b class="' +
        (mw > 0 ? 'ls-up' : 'ls-down') + '">' + (mw > 0 ? '+' : '') + mw + '%</b></span>';
    }

    var casesHtml = '';
    if (s.cases && s.cases.length) {
      casesHtml = '<div class="ls-cases">' +
        s.cases.map(function (c, i) { return renderCase(c, i); }).join('') + '</div>';
    } else if (s.noDataWhy) {
      casesHtml = '<div class="ls-nocase">⚠️ ' + fmt(s.noDataWhy) + '</div>';
    }

    return '' +
      '<div class="ls-card" data-scene="' + esc(s.id) + '">' +
        '<div class="ls-card-head">' +
          '<div class="ls-title">' + esc(s.title) + badge + '</div>' +
          statHtml +
        '</div>' +
        '<div class="ls-meta">' +
          '<div class="ls-meta-item"><i>教材依据</i>' + fmt(s.book) + '</div>' +
          '<div class="ls-meta-item"><i>判定条件</i>' + fmt(s.check) + '</div>' +
          '<div class="ls-meta-item"><i>执行动作</i>' + fmt(s.exec) + '</div>' +
        '</div>' +
        (s.statNote ? '<div class="ls-statnote">📐 ' + fmt(s.statNote) + '</div>' : '') +
        casesHtml +
        '<div class="ls-risk"><b>风险提示：</b>' + fmt(s.risk) + '</div>' +
      '</div>';
  }

  /* ---------- 主渲染 ---------- */
  function render() {
    var box = document.getElementById('lessonBody');
    if (!box) return;

    if (state.loading) {
      box.innerHTML = '<div class="ls-loading">正在读取案例库…</div>';
      return;
    }
    if (state.error) {
      box.innerHTML = '<div class="ls-loading">案例库加载失败：' + esc(state.error) +
        '<br><small>请确认 data/lesson-cases.json 存在（可用 node server/gen_lesson_cases.js 重新生成）</small></div>';
      return;
    }
    var d = state.data;
    if (!d) { box.innerHTML = '<div class="ls-loading">暂无数据</div>'; return; }

    /* 分组标签 */
    var groups = [];
    d.scenes.forEach(function (s) { if (groups.indexOf(s.group) < 0) groups.push(s.group); });

    var withCase = d.scenes.filter(function (s) { return s.dataBacked && s.caseCount > 0; }).length;
    var noData = d.scenes.filter(function (s) { return !s.dataBacked; }).length;

    var sum = '' +
      '<div class="ls-summary">' +
        '<div class="ls-sum-item"><b>' + d.scenes.length + '</b><span>交易场景</span></div>' +
        '<div class="ls-sum-item"><b>' + withCase + '</b><span>有真实案例</span></div>' +
        '<div class="ls-sum-item"><b>' + noData + '</b><span>仅规则（无数据）</span></div>' +
        '<div class="ls-sum-item"><b>' + d.window.days + '</b><span>回测交易日</span></div>' +
        '<div class="ls-sum-note">' +
          '数据窗口 ' + esc(d.window.from) + ' ~ ' + esc(d.window.to) +
          '｜可买样本 ' + d.universe.buyable + ' 笔' +
          '<br>' + esc(d.note) +
        '</div>' +
      '</div>';

    var tabs = '<div class="ls-tabs">' +
      '<span class="ls-tab' + (state.group === 'all' ? ' on' : '') + '" data-lg="all">全部</span>' +
      groups.map(function (g) {
        return '<span class="ls-tab' + (state.group === g ? ' on' : '') + '" data-lg="' + esc(g) + '">' + esc(g) + '</span>';
      }).join('') +
    '</div>';

    var body = d.scenes.filter(function (s) {
      return state.group === 'all' || s.group === state.group;
    }).map(function (s) {
      // 有分组的场景，在组内第一张前面插组标题
      return renderScene(s);
    }).join('');

    /* 按组渲染，组标题在切换「全部」时才显示 */
    if (state.group === 'all') {
      body = groups.map(function (g) {
        var inG = d.scenes.filter(function (s) { return s.group === g; });
        return '<div class="ls-group-head">' + esc(g) + '<em>' + inG.length + ' 个场景</em></div>' +
          inG.map(renderScene).join('');
      }).join('');
    }

    var modeBar = '<div class="ls-mode">' +
      '<span class="ls-mode-item' + (state.mode === 'cases' ? ' on' : '') + '" data-lm="cases">📚 场景案例</span>' +
      '<span class="ls-mode-item' + (state.mode === 'rules' ? ' on' : '') + '" data-lm="rules">🔬 本机回测验证</span>' +
    '</div>';

    if (state.mode === 'rules') {
      box.innerHTML = modeBar + renderRules();
      var meta0 = document.getElementById('lessonMeta');
      if (meta0 && state.rules) meta0.textContent = '验证于 ' + state.rules.generatedAt;
      return;
    }

    box.innerHTML = modeBar + sum + tabs + body + '' +
      '<div class="ls-foot">' +
        '案例全部来自真实历史行情，按线上引擎打分后复现 T+1 执行，不是模拟编造，也不是某个人的实际成交单。' +
        '收益已扣双边 0.15% 成本。<br>' +
        '教材给边界，回测给最优档 —— 两者冲突时以回测为准，冲突项已在卡片里逐条标明。' +
        '想看每条教材规则在本机数据上到底成立不成立，切到「本机回测验证」。' +
      '</div>';

    var meta = document.getElementById('lessonMeta');
    if (meta) meta.textContent = '生成于 ' + d.generatedAt;
  }

  /* ---------- 加载 ---------- */
  function getJson(url) {
    return fetch(url + '?t=' + Date.now()).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  }

  function load(force) {
    if (state.data && !force) return Promise.resolve(state.data);
    state.loading = true;
    state.error = null;
    render();
    // 两份数据并行拉：场景案例是主内容，规则验证是附件——附件失败不影响主内容。
    return Promise.all([
      getJson('data/lesson-cases.json'),
      getJson('data/kb-rule-validation.json').catch(function () { return null; }),
    ])
      .then(function (arr) {
        state.data = arr[0];
        state.rules = arr[1];
        state.loading = false;
        render();
        return arr[0];
      })
      .catch(function (e) {
        state.loading = false;
        state.error = e.message;
        render();
      });
  }

  /* ---------- 事件 ---------- */
  function bind() {
    var box = document.getElementById('lessonBody');
    if (!box || box.dataset.bound === '1') return;
    box.dataset.bound = '1';
    box.addEventListener('click', function (e) {
      var m = e.target.closest('[data-lm]');
      if (m) {
        state.mode = m.dataset.lm;
        render();
        return;
      }
      var t = e.target.closest('[data-lg]');
      if (!t) return;
      state.group = t.dataset.lg;
      render();
    });
  }

  function init() {
    bind();
    load();
  }

  global.LESSON = { init: init, load: load, render: render, state: state };
})(typeof window !== 'undefined' ? window : this);
