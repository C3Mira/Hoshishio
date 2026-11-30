/* pages/kp.js —— 知识点学习页：分层讲解 / 技巧 / 易错 / 例题 + 随身助教 + 演示实验室 */
(function () {
  const MLS = window.MLS;
  const { esc } = MLS.util;
  const ui = MLS.ui, store = MLS.store, tex = MLS.tex, ai = MLS.ai, ingest = MLS.ingest;

  // 学习链路页面样式（index.html 未引入，这里按需加载一次）
  (function ensureCss() {
    if (document.querySelector('link[data-mls-page-css="learn"]')) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'css/v9/p-learn.css';
    link.setAttribute('data-mls-page-css', 'learn');
    document.head.appendChild(link);
  })();

  const LEVEL_NAME = ['还没练过', '刚起步', '在进步', '比较熟练', '掌握得不错'];

  async function load(kpId) {
    const kp = await store.get('kps', kpId);
    if (!kp) return { missing: true };
    const [mastery, questions, course] = await Promise.all([
      store.masteryOf(kpId), store.questionsOf(kpId), store.get('courses', kp.courseId)
    ]);
    const siblings = (await store.kpsOf(kp.courseId)).sort((a, b) => (a.order || 0) - (b.order || 0));
    const i = siblings.findIndex(k => k.id === kpId);
    return {
      kp, mastery: mastery || { level: 0, attempts: 0, correct: 0 }, questions, course,
      siblings, prev: siblings[i - 1] || null, next: siblings[i + 1] || null
    };
  }

  // AI/课件给的「公式」字段可能混着文字与 $…$：按内容选渲染方式，避免 KaTeX 报错
  function renderFormula(s) {
    const str = String(s == null ? '' : s);
    if (!str.trim()) return '';
    if (/\$/.test(str)) return '<div class="def-line">' + tex.rich(str) + '</div>';
    if (tex.katexRatio(str) > 0.18) return '<div class="def-line">' + tex.latexToProse(str) + '</div>';
    return '<div class="katex-block">' + tex.tex(str, true) + '</div>';
  }

  function askBtn(kp, context, label) {
    const ctx = String(context == null ? '' : context).replace(/\s+/g, ' ').slice(0, 1400);
    return '<button type="button" class="ask-btn" data-ask="1" data-ask-kp="' + esc(kp.id) + '" data-ask-name="' + esc(kp.name) + '"' +
      ' data-ask-context="' + esc(ctx) + '">' + ui.icon('chat') + esc(label || '这步没看懂') + '</button>';
  }

  function plainSteps(e) {
    const arr = Array.isArray(e && e.steps) ? e.steps : [];
    return arr.map((s, i) => (i + 1) + '. ' + [s.do, s.math, s.why].filter(Boolean).join('｜')).join('\n');
  }

  function paraHtml(text) {
    return String(text || '').split(/\n+/).map(x => x.trim()).filter(Boolean)
      .map(x => '<p>' + tex.rich(x) + '</p>').join('');
  }

  function renderSteps(steps) {
    const arr = Array.isArray(steps) ? steps : [];
    if (!arr.length) return '';
    return '<ol class="steps">' + arr.map(s =>
      '<li><div class="do">' + tex.rich(s.do || '') + '</div>' +
      (s.math ? renderFormula(s.math) : '') +
      (s.why ? '<div class="why">为什么：' + tex.rich(s.why) + '</div>' : '') + '</li>').join('') + '</ol>';
  }

  // 新版「按节深度展开」：自然长文 + 关键公式 + 例子，不再套固定模板
  function renderDeep(d, kp) {
    if (!d || !Array.isArray(d.sections) || !d.sections.length) return '';
    let h = '';
    if (d.intro) h += '<div class="deep-intro sem-card sem-blue">' + paraHtml(d.intro) + '</div>';
    d.sections.forEach((s, i) => {
      const ctx = [s.heading, s.body, (s.formulas || []).map(f => f.latex).join('\n')].filter(Boolean).join('\n');
      h += '<section class="deep-section">' +
        '<h2 class="deep-h"><span class="deep-num">' + (i + 1) + '</span><span>' + tex.richSafe(s.heading || ('第 ' + (i + 1) + ' 部分')) + '</span>' +
        askBtn(kp, ctx, '这段没懂') + '</h2>' +
        '<div class="deep-body">' + paraHtml(s.body) + '</div>' +
        (s.formulas || []).map(f =>
          '<div class="deep-formula">' +
          '<div class="df-top"><span class="mini">公式推导</span>' + askBtn(kp, String(f.latex || ''), '这步没看懂') + '</div>' +
          '<div class="katex-block">' + tex.tex(f.latex, true) + '</div>' +
          (f.note ? '<div class="kx-note">' + tex.rich(f.note) + '</div>' : '') + '</div>').join('') +
        (s.example ? '<details class="example sem-example deep-example"><summary>跟着算一遍</summary>' +
          '<div class="def-line" style="margin:8px 0">' + tex.rich(s.example.q || '') + '</div>' +
          renderSteps(s.example.steps) +
          (s.example.answer ? '<div class="feedback ok"><b>答：</b>' + tex.rich(s.example.answer) + '</div>' : '') +
          askBtn(kp, '例子：' + (s.example.q || '') + '\n' + (s.example.answer || ''), '这个例子没懂') +
          '</details>' : '') +
        '</section>';
    });
    if ((d.keyPoints || []).length) {
      h += '<div class="keypoints sem-card sem-amber"><div class="keypoints-title">这节必须记住</div><ul>' +
        d.keyPoints.map(x => '<li>' + tex.rich(x) + '</li>').join('') + '</ul></div>';
    }
    if (d.summary) h += '<div class="deep-summary sem-ai">' + paraHtml(d.summary) + '</div>';
    return h;
  }

  function renderExplain(c, kp) {
    if (!c) return '';
    const arr = x => (Array.isArray(x) ? x : []);
    let h = '';
    if (c.why) {
      h += '<div class="sem-card sem-purple deep-why"><b>为什么学这一节</b><div class="def-line" style="margin-top:6px">' + tex.rich(c.why) + '</div></div>';
    }
    const hasDeep = c.deep && Array.isArray(c.deep.sections) && c.deep.sections.length;
    if (hasDeep) {
      h += renderDeep(c.deep, kp);
    } else {
    if (c.oneLine) {
      h += '<div class="card soft one-line-card sem-one" style="margin:0 0 16px">' +
        '<div class="row" style="justify-content:space-between;align-items:flex-start;gap:12px"><b class="one-line-text"><span class="sec-ico">💡</span> ' + tex.richSafe(c.oneLine) + '</b>' +
        askBtn(kp, c.oneLine, '这句话没懂') + '</div></div>';
    }
    if (arr(c.intuition).length) {
      h += '<div class="block sem-block sem-blue-block"><h3><span class="sec-ico">🧭</span>直觉版 <span class="mini">先用人话理解</span>' + askBtn(kp, arr(c.intuition).map(x => x.topic + '：' + x.text).join('\n'), '直觉版没懂') + '</h3>' +
        arr(c.intuition).map(b =>
          '<div class="intuition-card sem-card sem-intuition" style="margin:10px 0"><div class="row" style="justify-content:space-between"><b>' + tex.richSafe(b.topic || '直觉') + '</b>' +
          askBtn(kp, (b.topic || '') + '：' + b.text, '这里没懂') + '</div>' +
          '<div class="def-line">' + tex.rich(b.text) + '</div></div>').join('') + '</div>';
    }
    if (arr(c.standard).length) {
      h += '<div class="block sem-block sem-gray-block"><h3><span class="sec-ico">📐</span>标准版 <span class="mini">严格定义与公式</span>' +
        askBtn(kp, arr(c.standard).map(x => x.name + '：' + x.latex).join('\n'), '公式没懂') + '</h3>' +
        arr(c.standard).map(b => {
          const body = renderFormula(b.latex);
          const symText = arr(b.symbols).map(s => (s.sym || '') + '（' + (s.read || '') + '）：' + (s.mean || '')).join('；');
          return '<div class="standard-card sem-card sem-standard" style="margin:14px 0"><div class="row" style="justify-content:space-between"><b>' + tex.richSafe(b.name || '定义') + '</b>' +
            askBtn(kp, (b.name || '') + ' ' + (b.latex || '') + ' ' + symText, '这个定义没懂') + '</div>' + body +
            (arr(b.symbols).length ? '<div class="sym-list" style="margin-top:8px">' + arr(b.symbols).map(s =>
              '<div class="sym-row"><span class="sym">' + tex.richSafe(s.sym) + '</span>' +
              '<span class="sym-main">' + (s.read ? '<span class="sym-read">读作「' + tex.richSafe(s.read) + '」</span>' : '') +
              '<span>' + tex.richSafe(s.mean || '') + '</span></span></div>').join('') + '</div>' : '') +
            (b.note ? '<div class="mini" style="margin-top:4px">' + tex.richSafe(b.note) + '</div>' : '') + '</div>';
        }).join('') + '</div>';
    }
    if (arr(c.rigor).length) {
      h += '<details class="example sem-example"><summary>严谨版（可跳过）</summary>' + arr(c.rigor).map(b =>
        '<div style="margin:8px 0"><b>' + tex.richSafe(b.topic || '') + '</b><div>' + tex.rich(b.text) + '</div></div>').join('') + '</details>';
    }
    }
    if (arr(c.tips).length) {
      h += '<div class="block sem-block sem-amber-block"><h3><span class="sec-ico">💡</span>技巧与口诀' + askBtn(kp, arr(c.tips).join('\n'), '技巧没懂') + '</h3>' +
        '<div class="tips-box sem-tips"><ul class="tips">' + arr(c.tips).map(t => '<li>' + tex.rich(t) + '</li>').join('') + '</ul></div></div>';
    }
    if (arr(c.pitfalls).length) {
      h += '<div class="block sem-block sem-red-block"><h3><span class="sec-ico">⚠️</span>容易错的地方' + askBtn(kp, arr(c.pitfalls).map(p => '错误：' + p.wrong + '；正确：' + p.right + '；原因：' + p.why).join('\n'), '易错点没懂') + '</h3>' +
        arr(c.pitfalls).map(p =>
          '<div class="pitfall sem-pitfall"><div class="w">✗ ' + tex.rich(p.wrong || '') + '</div>' +
          '<div class="r">✓ ' + tex.rich(p.right || '') + '</div>' +
          '<div class="mini">为什么：' + tex.rich(p.why || '') + '</div>' +
          '<div style="margin-top:6px">' + askBtn(kp, '错误做法：' + (p.wrong || '') + '\n正确做法：' + (p.right || '') + '\n原因：' + (p.why || ''), '为什么我会错？') + '</div></div>').join('') + '</div>';
    }
    if (arr(c.examples).length) {
      h += '<div class="block sem-block sem-green-block"><h3><span class="sec-ico">✅</span>例题' + askBtn(kp, arr(c.examples).map(e => (e.title || '') + ' ' + (e.statement || e.q || '')).join('\n'), '例题没懂') + '</h3>' +
        arr(c.examples).map((e, i) =>
          '<details class="example sem-example"' + (i === 0 ? ' open' : '') + '><summary>' + tex.richSafe(e.title || ('例 ' + (i + 1))) + '</summary>' +
          '<div class="def-line" style="margin:8px 0">' + tex.rich(e.statement || e.q || '') + '</div>' +
          (arr(e.steps).length ? '<ol class="steps">' + arr(e.steps).map(s =>
            '<li><div class="do">' + tex.rich(s.do || '') + '</div>' +
            (s.math ? renderFormula(s.math) : '') +
            (s.why ? '<div class="why">为什么：' + tex.rich(s.why) + '</div>' : '') + '</li>').join('') + '</ol>' : '') +
          (e.answer || e.a ? '<div class="feedback ok"><b>答：</b>' + tex.rich(e.answer || e.a) + '</div>' : '') +
          '<div class="row" style="margin-top:8px">' + askBtn(kp, '例题：' + (e.statement || e.q || '') + '\n解答步骤：' + plainSteps(e) + '\n答案：' + (e.answer || e.a || ''), '这道例题没看懂') + '</div>' +
          '</details>').join('') + '</div>';
    }
    if (c.beyondSource) {
      h += '<div class="mini sem-ai" style="margin-top:12px">✦ 注：部分内容为课件之外的补充说明，已用紫色虚线卡片标出。</div>';
    }
    return h;
  }

  /* ---------------- 左栏课程目录 ---------------- */

  function tocGroups(d) {
    const groups = [];
    const byKey = {};
    (d.siblings || []).forEach(k => {
      const tag = (Array.isArray(k.tags) ? k.tags : []).find(t => /讲|章|附录/.test(t)) || '课程目录';
      if (!byKey[tag]) { byKey[tag] = { title: tag, items: [] }; groups.push(byKey[tag]); }
      byKey[tag].items.push(k);
    });
    return groups;
  }

  function tocGroupHtml(g, currentId) {
    const open = g.items.some(k => k.id === currentId);
    return '<details class="toc-group"' + (open ? ' open' : '') + '>' +
      '<summary class="toc-group-title"><span>' + esc(g.title) + '</span><em>' + g.items.length + ' 节</em></summary>' +
      g.items.map(k => '<a class="toc-item' + (k.id === currentId ? ' on' : '') + '" href="#/kp/' + encodeURIComponent(k.id) + '">' +
        '<span class="toc-idx">' + esc(k.order || '') + '</span>' +
        '<span>' + esc(k.name || '未命名小节') + '</span>' +
      '</a>').join('') +
    '</details>';
  }
  function tocItemsHtml(d) {
    const groups = tocGroups(d);
    const LIMIT = 6;
    const first = groups.slice(0, LIMIT);
    const rest = groups.slice(LIMIT);
    return first.map(g => tocGroupHtml(g, d.kp.id)).join('') +
      (rest.length
        ? '<div class="toc-extra" data-toc-extra hidden>' + rest.map(g => tocGroupHtml(g, d.kp.id)).join('') + '</div>' +
          '<button type="button" class="toc-more-btn" data-toc-more data-label="显示更多章节（+' + rest.length + '）">显示更多章节（+' + rest.length + '）</button>'
        : '');
  }

  function tocHtml(d) {
    const { kp, mastery, questions, course } = d;
    const wholeCtx = [kp.name, kp.summary || '', (kp.sourceText || '').slice(0, 4500)].filter(Boolean).join('\n\n');
    return '<aside class="kp-toc no-print" aria-label="课程目录">' +
      '<div class="toc-card">' +
        '<div class="toc-head"><b>课程目录</b>' +
          (course ? '<a href="#/course/' + encodeURIComponent(course.id) + '">全部</a>' : '') +
        '</div>' +
        tocItemsHtml(d) +
      '</div>' +
      '<div class="kp-side-card">' +
        '<div class="row" style="justify-content:space-between"><span class="mini">本节掌握度</span><b>' + LEVEL_NAME[mastery.level || 0] + '</b></div>' +
        ui.bar(((mastery.level || 0) / 4) * 100) +
        '<div class="aside-kpi"><span class="mini">练过</span><b>' + (mastery.attempts || 0) + ' 题</b></div>' +
        '<div class="aside-kpi"><span class="mini">答对</span><b>' + (mastery.correct || 0) + ' 题</b></div>' +
        '<div class="aside-kpi"><span class="mini">题库</span><b>' + questions.length + ' 题</b></div>' +
        '<button type="button" class="hs-btn hs-btn-md hs-btn-soft" style="width:100%;margin-top:12px" data-ask="1" data-ask-kp="' + esc(kp.id) + '" data-ask-name="' + esc(kp.name) + '" data-ask-context="' + esc(wholeCtx) + '">' +
          ui.icon('chat') + ' 这节没看懂？问汐</button>' +
      '</div>' +
    '</aside>';
  }

  window.Pages = window.Pages || {};
  window.Pages.kp = async function (kpId) {
    const d = await load(kpId);
    if (d.missing) return '<div class="card warn"><h3>知识点不存在</h3><p><a href="#/">回首页</a></p></div>';
    const { kp, mastery, questions, course, prev, next } = d;
    const pdfAsset = kp.docId ? await store.get('assets', 'pdf:' + kp.docId) : null;
    let hasSource = !!pdfAsset;
    if (!hasSource && kp.docId) {
      const doc = await store.get('docs', kp.docId);
      hasSource = !!(doc && Array.isArray(doc.textPages) && doc.textPages.length);
    }
    const content = kp.content ? renderExplain(kp.content, kp) : '';
    const needAI = !kp.content;
    const canLab = !!(MLS.labs && MLS.labs.has && MLS.labs.has(kp));
    const wholeCtx = [kp.name, kp.summary || '', (kp.sourceText || '').slice(0, 4500)].filter(Boolean).join('\n\n');
    const due = mastery.dueAt && mastery.dueAt <= Date.now();
    const history = Array.isArray(kp.history) ? kp.history : [];
    const historyHtml = history.length
      ? '<details class="history-box no-print"><summary>历史版本（' + history.length + '）</summary>' +
        '<div class="mini" style="margin:6px 0">重新生成前的旧讲解会保留在这里，可随时恢复。</div>' +
        history.map((v, i) => '<div class="history-row"><span class="mini">' +
          new Date(v.at || Date.now()).toLocaleString('zh-CN') + (v.instruction ? ' · ' + esc(v.instruction.slice(0, 40)) : '') +
          '</span><button type="button" class="btn sm" data-history="' + i + '">恢复这版</button></div>').join('') +
        '</details>'
      : '';

    return '' +
      '<a class="back" href="#/course/' + encodeURIComponent(kp.courseId) + '">' + ui.icon('arrow-left') + (course ? esc(course.title) : '课程') + '</a>' +
      '<div class="kp-layout">' +
        tocHtml(d) +
        '<article class="kp-body">' +
          '<button type="button" class="kp-toc-btn no-print" id="kp-toc-btn" aria-label="打开课程目录">' + ui.icon('list') + '目录</button>' +
          '<div class="kp-title-row">' +
            '<div><h1>' + esc(kp.name) + '</h1>' +
              '<div class="row" style="margin-bottom:8px">' +
                (kp.pages ? '<span class="tag sub">原文 p' + kp.pages[0] + '–' + kp.pages[1] + '</span>' : '') +
                (kp.tags || []).slice(0, 4).map(t => '<span class="tag">' + esc(t) + '</span>').join('') +
                (due ? '<span class="tag gold">' + ui.icon('clock') + ' 到复习时间</span>' : '') +
              '</div></div>' +
            '<div class="kp-title-actions no-print">' +
              '<button type="button" class="btn sm" id="focus-toggle" title="隐藏侧栏与顶栏，沉浸阅读">' + ui.icon('book-open') + '专注模式</button>' +
              (content ? '<button type="button" class="btn" id="regen-explain">' + ui.icon('refresh') + '重新生成本节</button>' : '') +
              '<button type="button" class="btn sm" data-ask="1" data-ask-kp="' + esc(kp.id) + '" data-ask-name="' + esc(kp.name) + '" data-ask-context="' + esc(wholeCtx) + '">' +
                ui.icon('chat') + '问汐</button>' +
            '</div>' +
          '</div>' +
          '<button type="button" class="focus-exit no-print" id="focus-exit">' + ui.icon('x') + '退出专注</button>' +
          '<div class="kp-regen-status hidden no-print" id="kp-regen-status" role="status" aria-live="polite">' +
            '<div class="krs-top"><b id="krs-title">正在整理本节精讲…</b><span id="krs-pct">准备中</span></div>' +
            '<div class="krs-bar"><span id="krs-fill"></span></div>' +
            '<div class="krs-note" id="krs-note">整理完成后会自动刷新，旧版本会保留在历史版本里。</div>' +
          '</div>' +
          (content || (needAI
            ? '<div class="card ai-card"><b>这个知识点还没有讲解</b><div class="mini">让汐依据课件原文生成一版（生成一次会存起来，下次直接看）。</div>' +
              '<div class="row" style="margin-top:10px"><button class="primary" id="gen-explain"' + (ai.state.enabled ? '' : ' disabled') + '>' + ui.icon('sparkles') + ' 生成讲解</button>' +
              (ai.state.enabled ? '' : '<span class="mini">' + (ai.state.available ? '伴学引擎还没配置：去设置填 Key' : '后端没启动：node server/index.js') + '</span>') +
              '</div></div>'
            : '')) +
          historyHtml +
          (canLab ? '<div class="lab-slot" id="lab-slot"></div>' : '') +
          '<div class="kp-cta-row no-print">' +
            '<a class="btn primary lg" href="#/practice/' + encodeURIComponent(kp.id) + '">' + ui.icon('play') + ' 开始练习（' + questions.length + ' 题）</a>' +
            '<a class="btn" href="#/review?kp=' + encodeURIComponent(kp.id) + '">' + ui.icon('refresh') + ' 快速复习</a>' +
            (hasSource ? '<button class="btn" id="open-pdf">' + ui.icon('file') + ' 看原文</button>' : '') +
          '</div>' +
          '<div class="kp-nav-row no-print">' +
            (prev ? '<a class="btn sm" href="#/kp/' + encodeURIComponent(prev.id) + '">← ' + esc(prev.name) + '</a>' : '<span></span>') +
            (next ? '<a class="btn sm" href="#/kp/' + encodeURIComponent(next.id) + '">' + esc(next.name) + ' →</a>' : '') +
          '</div>' +
        '</article>' +
      '</div>' +
      '<div class="kp-mobile-bar no-print" role="toolbar" aria-label="学习工具">' +
        '<button type="button" id="kp-toc-open">' + ui.icon('list') + '目录</button>' +
        '<button type="button" class="kmb-ask" data-ask="1" data-ask-kp="' + esc(kp.id) + '" data-ask-name="' + esc(kp.name) + '" data-ask-context="' + esc(wholeCtx) + '">' +
          ui.icon('chat') + '这步没看懂' +
        '</button>' +
        (next
          ? '<a href="#/kp/' + encodeURIComponent(next.id) + '">下一节' + ui.icon('arrow-right') + '</a>'
          : '<button type="button" disabled>最后一节</button>') +
      '</div>';
  };

  window.Pages.kp.mounted = async function (kpId) {
    const kp = await store.get('kps', kpId);
    if (!kp) return;

    if (!window.__kpTocMoreBound) {
      window.__kpTocMoreBound = true;
      document.addEventListener('click', function (e) {
        const btn = e.target.closest && e.target.closest('[data-toc-more]');
        if (!btn) return;
        const extra = btn.parentElement && btn.parentElement.querySelector('[data-toc-extra]');
        if (!extra) return;
        extra.hidden = !extra.hidden;
        btn.textContent = extra.hidden ? (btn.dataset.label || '显示更多章节') : '收起章节';
      });
    }

    // 记录继续学习位置（含滚动位置，回来时恢复现场）
    const prevMeta = await store.getMeta('continue', null);
    await store.setMeta('continue', { kpId: kpId, courseId: kp.courseId, at: Date.now(), scroll: 0 });
    if (prevMeta && prevMeta.kpId === kpId && prevMeta.scroll > 0) {
      setTimeout(() => window.scrollTo({ top: prevMeta.scroll, behavior: 'instant' }), 80);
    }
    let saveTimer = null;
    if (window.__kpScrollHandler) window.removeEventListener('scroll', window.__kpScrollHandler);
    const saveScroll = () => {
      if (MLS.app.route().name !== 'kp' || MLS.app.route().id !== kpId) return;
      clearTimeout(saveTimer);
      saveTimer = setTimeout(async () => {
        const meta = await store.getMeta('continue', null);
        if (meta && meta.kpId === kpId) {
          meta.scroll = window.scrollY;
          meta.at = Date.now();
          await store.setMeta('continue', meta);
        }
      }, 500);
    };
    window.__kpScrollHandler = saveScroll;
    window.addEventListener('scroll', saveScroll, { passive: true });

    const gen = async (force, instruction) => {
      if (!ai.state.enabled) { ui.noticeBox(ai.state.available ? '伴学引擎还没配置：去「设置 → 伴学引擎」填一个自己的 Key。' : '后端没启动：在项目根目录运行 node server/index.js。'); return; }
      const statusEl = document.getElementById('kp-regen-status');
      const titleEl = document.getElementById('krs-title');
      const pctEl = document.getElementById('krs-pct');
      const fillEl = document.getElementById('krs-fill');
      const noteEl = document.getElementById('krs-note');
      const btn = document.getElementById('regen-explain');
      const oldBtn = btn ? btn.innerHTML : '';
      let fake = 8;
      let timer = null;
      function paintStatus(title, note, pct, cls) {
        if (!statusEl) return;
        statusEl.classList.remove('hidden', 'is-done', 'is-error', 'is-indeterminate');
        if (cls) statusEl.classList.add(cls);
        if (titleEl) titleEl.textContent = title;
        if (noteEl) noteEl.textContent = note || '';
        if (pctEl) pctEl.textContent = pct == null ? '' : pct + '%';
        if (fillEl) fillEl.style.width = (pct == null ? 0 : pct) + '%';
      }
      function startStatus() {
        if (!statusEl) return;
        statusEl.classList.remove('hidden');
        statusEl.classList.add('is-indeterminate');
        if (titleEl) titleEl.textContent = force ? '正在重新整理本节精讲…' : '正在整理本节精讲…';
        if (noteEl) noteEl.textContent = force ? '正在重新组织讲解，旧版本会保留在历史版本里。' : '整理完成后会自动刷新。';
        if (pctEl) pctEl.textContent = '请稍候';
        if (fillEl) fillEl.style.width = '8%';
        if (btn) { btn.disabled = true; btn.innerHTML = ui.icon('refresh') + '整理中…'; }
        clearInterval(timer);
        timer = setInterval(() => {
          fake = Math.min(86, fake + Math.max(1, Math.round((86 - fake) * 0.12)));
          if (fillEl) fillEl.style.width = fake + '%';
          if (pctEl) pctEl.textContent = fake + '%';
        }, 380);
      }
      startStatus();
      try {
        const st = await store.settings();
        const old = kp.content;
        const c = await ingest.explain(kp, force, st.promptProfile, instruction || '');
        if (old) kp.history = [{ content: old, at: Date.now(), profile: old.profile || '', instruction: instruction || '' }].concat(kp.history || []).slice(0, 3);
        kp.content = c; kp.status = 'ready';
        await store.put('kps', kp);
        clearInterval(timer);
        paintStatus('整理完成，正在刷新…', '新版精讲已保存，旧版本仍可在历史版本里回退。', 100, 'is-done');
        if (btn) { btn.innerHTML = ui.icon('check') + '已更新'; }
        ui.toast('讲解已更新', 'ok');
        setTimeout(() => MLS.app.render(), 650);
      } catch (e) {
        clearInterval(timer);
        paintStatus('整理失败', '没有生成成功：' + (e.message || String(e)) + '。可以再点一次「重新生成本节」重试。', 100, 'is-error');
        if (btn) { btn.disabled = false; btn.innerHTML = oldBtn; }
        ui.toast('生成失败，可重试', 'bad');
      }
    };
    const b1 = document.getElementById('gen-explain');
    if (b1) b1.onclick = () => gen(false);
    const regen = document.getElementById('regen-explain');
    if (regen) {
      regen.onclick = async () => {
        if (!ai.state.enabled) return ui.noticeBox('伴学引擎还没配置：去「设置 → 伴学引擎」填一个自己的 Key。');
        const extra = await ui.askBox('重新生成本节时，有什么特别要求？（可留空）<br><span class="mini">例如：推导再细一点、多加一道基础例题、结合期末重点重讲。</span>', {
          multiline: true, placeholder: '留空则按当前学习模式重新生成'
        });
        if (extra === null) return;
        await gen(true, extra || '');
      };
    }

    const ft = document.getElementById('focus-toggle');
    if (ft) ft.onclick = () => {
      document.body.classList.add('focus-mode');
      try { sessionStorage.setItem('mls:focus', '1'); } catch (e) { }
    };
    const fx = document.getElementById('focus-exit');
    if (fx) fx.onclick = () => {
      document.body.classList.remove('focus-mode');
      try { sessionStorage.removeItem('mls:focus'); } catch (e) { }
    };
    try {
      if (sessionStorage.getItem('mls:focus') === '1') document.body.classList.add('focus-mode');
    } catch (e) { }
    if (window.__focusEsc) document.removeEventListener('keydown', window.__focusEsc);
    window.__focusEsc = e => {
      if (e.key === 'Escape' && document.body.classList.contains('focus-mode')) {
        document.body.classList.remove('focus-mode');
        try { sessionStorage.removeItem('mls:focus'); } catch (err) { }
      }
    };
    document.addEventListener('keydown', window.__focusEsc);

    document.querySelectorAll('[data-history]').forEach(b => {
      b.onclick = async () => {
        const i = +b.dataset.history;
        const hist = (kp.history || [])[i];
        if (!hist) return;
        if (!await ui.confirmBox('用这个历史版本替换当前讲解？当前版本会保留在历史里。', { ok: '恢复这版', cancel: '取消' })) return;
        const cur = kp.content;
        kp.content = hist.content;
        kp.history = [{ content: cur, at: Date.now(), profile: (cur && cur.profile) || '' }]
          .concat((kp.history || []).filter((_, k) => k !== i)).slice(0, 3);
        await store.put('kps', kp);
        ui.toast('已恢复历史版本', 'ok');
        MLS.app.render();
      };
    });

    const openPdf = document.getElementById('open-pdf');
    if (openPdf) openPdf.onclick = () => openDrawer(kp);

    const tocBtn = document.getElementById('kp-toc-open');
    const tocBtnTop = document.getElementById('kp-toc-btn');
    const openToc = async () => {
      const d = await load(kpId);
      if (!d || d.missing) return;
      const mask = document.createElement('div');
      mask.className = 'kp-sheet-mask';
      const sheet = document.createElement('div');
      sheet.className = 'kp-sheet';
      sheet.innerHTML = '<div class="kp-sheet-head"><b>课程目录</b>' +
        '<button type="button" class="icon-btn" id="kp-sheet-close" aria-label="关闭">' + ui.icon('x') + '</button></div>' +
        '<div class="kp-sheet-body">' + tocItemsHtml(d) + '</div>';
      document.body.appendChild(mask);
      document.body.appendChild(sheet);
      const close = () => { mask.remove(); sheet.remove(); };
      mask.onclick = close;
      sheet.querySelector('#kp-sheet-close').onclick = close;
      sheet.querySelectorAll('.toc-item').forEach(a => a.addEventListener('click', close));
    };
    if (tocBtn) tocBtn.onclick = openToc;
    if (tocBtnTop) tocBtnTop.onclick = openToc;

    const labSlot = document.getElementById('lab-slot');
    if (labSlot && MLS.labs && MLS.labs.mount) {
      try { MLS.labs.mount(labSlot, kp); } catch (e) { console.warn('[labs]', e); }
    }

    mountFormulaZoom();
    setTimeout(mountFormulaZoom, 320);
  };

  /* ---------------- 公式全屏查看 ---------------- */

  function openFormulaZoom(html) {
    const mask = document.createElement('div');
    mask.className = 'formula-zoom-mask';
    const box = document.createElement('div');
    box.className = 'formula-zoom-box';
    box.innerHTML = '<button type="button" class="fz-close" aria-label="关闭">' + ui.icon('x') + '</button>' +
      '<div class="katex-block">' + html + '</div>';
    mask.appendChild(box);
    document.body.appendChild(mask);
    box.addEventListener('click', e => e.stopPropagation());
    setTimeout(() => { try { tex.fitFormulas(box); } catch (e) { } }, 40);
    const close = () => {
      mask.remove();
      box.remove();
      document.removeEventListener('keydown', onKey);
    };
    const onKey = e => { if (e.key === 'Escape') close(); };
    mask.onclick = close;
    box.querySelector('.fz-close').onclick = close;
    document.addEventListener('keydown', onKey);
  }

  function mountFormulaZoom() {
    document.querySelectorAll('.kp-body .katex-block').forEach(block => {
      if (block.dataset.fzMounted) return;
      block.dataset.fzMounted = '1';
      // 把公式块单独包一层，⤢ 只贴在公式右下角，不压在旁边的文字上
      if (!block.parentElement) return;
      const wrap = document.createElement('div');
      wrap.className = 'formula-zoom-wrap';
      block.parentNode.insertBefore(wrap, block);
      wrap.appendChild(block);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'fz-btn';
      btn.title = '全屏查看公式';
      btn.setAttribute('aria-label', '全屏查看公式');
      btn.textContent = '⤢';
      btn.onclick = e => {
        e.preventDefault();
        e.stopPropagation();
        openFormulaZoom(block.innerHTML);
      };
      wrap.appendChild(btn);
    });
  }

  async function openDrawer(kp) {
    const asset = kp.docId ? await store.get('assets', 'pdf:' + kp.docId) : null;
    if (!asset || !asset.buf) {
      const doc = kp.docId ? await store.get('docs', kp.docId) : null;
      if (doc && Array.isArray(doc.textPages) && doc.textPages.length) return openTextDrawer(kp, doc);
      ui.noticeBox('找不到原始课件（可能上传时只保留了文字）。');
      return;
    }
    const pageNo = (kp.pages && kp.pages[0]) || 1;
    const mask = document.createElement('div');
    mask.className = 'drawer-mask';
    const drawer = document.createElement('div');
    drawer.className = 'drawer';
    drawer.innerHTML = '<header><b>原文 p' + pageNo + '</b><span class="mini dw-name">' + esc(kp.name) + '</span>' +
      '<span class="spacer"></span><button class="btn sm" id="dw-prev">上一页</button>' +
      '<span id="dw-no" class="mini">' + pageNo + '</span><button class="btn sm" id="dw-next">下一页</button>' +
      '<button class="icon-btn" id="dw-close">' + ui.icon('x') + '</button></header>' +
      '<div class="canvas-wrap"><canvas id="dw-cv"></canvas></div>';
    document.body.appendChild(mask); document.body.appendChild(drawer);
    const close = () => { mask.remove(); drawer.remove(); };
    mask.onclick = close;
    drawer.querySelector('#dw-close').onclick = close;
    const cv = drawer.querySelector('#dw-cv');
    const label = drawer.querySelector('#dw-no');
    let cur = pageNo;
    const mod = await import('../course/pdf.js');
    const draw = async () => {
      label.textContent = cur;
      try { await mod.renderPdfPage(asset.buf, cur, cv, { scale: Math.min(1.6, (drawer.clientWidth - 40) / 600) }); }
      catch (e) { ui.toast('这一页渲染失败：' + e.message, 'bad'); }
    };
    drawer.querySelector('#dw-prev').onclick = () => { if (cur > 1) { cur--; draw(); } };
    drawer.querySelector('#dw-next').onclick = () => { if (cur < (asset.pageCount || 9999)) { cur++; draw(); } };
    draw();
  }

  /* 非 PDF（docx/pptx/md/txt）：直接看解析后的文本页 */
  async function openTextDrawer(kp, doc) {
    const pages = doc.textPages.slice().sort((a, b) => (a.n || 0) - (b.n || 0));
    let idx = Math.max(0, pages.findIndex(p => p.n === (kp.pages && kp.pages[0])));
    if (idx < 0) idx = 0;
    const mask = document.createElement('div');
    mask.className = 'drawer-mask';
    const drawer = document.createElement('div');
    drawer.className = 'drawer';
    drawer.innerHTML = '<header><b>原文</b><span class="mini dw-name">' + esc(kp.name) + '</span>' +
      '<span class="spacer"></span><button class="btn sm" id="dw-prev">上一页</button>' +
      '<span id="dw-no" class="mini">' + (pages[idx] ? pages[idx].n : 1) + '</span><button class="btn sm" id="dw-next">下一页</button>' +
      '<button class="icon-btn" id="dw-close">' + ui.icon('x') + '</button></header>' +
      '<div class="canvas-wrap text-page-wrap"><pre class="page-text" id="dw-text"></pre></div>';
    document.body.appendChild(mask); document.body.appendChild(drawer);
    const close = () => { mask.remove(); drawer.remove(); };
    mask.onclick = close;
    drawer.querySelector('#dw-close').onclick = close;
    const label = drawer.querySelector('#dw-no');
    const pre = drawer.querySelector('#dw-text');
    const paint = () => {
      const p = pages[idx] || { n: 1, text: '' };
      label.textContent = p.n || (idx + 1);
      pre.textContent = p.text || '（这一页没有可显示的文本）';
      pre.scrollTop = 0;
    };
    drawer.querySelector('#dw-prev').onclick = () => { if (idx > 0) { idx--; paint(); } };
    drawer.querySelector('#dw-next').onclick = () => { if (idx < pages.length - 1) { idx++; paint(); } };
    paint();
  }
})();
