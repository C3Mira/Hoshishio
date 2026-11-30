/* pages/wrongs.js —— 错题复习（#/wrongs）
   答错自动收录的错题在这里筛选、归因、重做、生成同考点变式、斩杀。
   - 顶部统计：待斩杀 / 已斩杀 / 连续打卡 / 今日复习
   - 筛选：状态、课程（URL ?course= 可预选）、错因胶囊、题干搜索
   - 卡片详情：完整题干、选项、我的错误作答、正确答案、解析/分步、页码来源
   - 操作：重做这题（#/review?wrong=qid）、同考点变式入库、斩杀、删除、重新打开 */
(function () {
  const MLS = window.MLS;
  const { esc, dayKey, timeAgo, uid } = MLS.util;
  const ui = MLS.ui, store = MLS.store, tex = MLS.tex, ai = MLS.ai, learn = MLS.learn;

  const TYPE_NAME = { choice: '选择', fill: '填空', open: '简答' };
  const TONE = { choice: 'tag blue', fill: 'tag purple', open: 'tag gold' };
  let prepared = null;

  // 学习链路页面样式（index.html 未引入，这里按需加载一次）
  (function ensureCss() {
    if (document.querySelector('link[data-mls-page-css="learn"]')) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'css/v9/p-learn.css';
    link.setAttribute('data-mls-page-css', 'learn');
    document.head.appendChild(link);
  })();

  // 错因文案以 learn.REASONS 为准；兼容旧数据里的「完全没思路」→「审题失误」
  function normReason(r) {
    return r === '完全没思路' ? '审题失误' : (r || '');
  }
  function reasonList() {
    const src = (learn.REASONS || []).map(normReason);
    return src.length ? src : ['概念没懂', '公式记混', '计算粗心', '审题失误'];
  }

  function choiceLetter(ans) {
    const m = String(ans == null ? '' : ans).trim().match(/^[A-Fa-f]/);
    return m ? m[0].toUpperCase() : '';
  }
  function renderFormula(s) {
    const str = String(s == null ? '' : s);
    if (!str.trim()) return '';
    if (/\$/.test(str)) return '<div class="wr-formula">' + tex.richSafe(str) + '</div>';
    if (tex.katexRatio(str) > 0.18) return '<div class="wr-formula">' + tex.latexToProse(str) + '</div>';
    return '<div class="katex-block">' + tex.tex(str, true) + '</div>';
  }
  function renderSteps(steps) {
    const arr = Array.isArray(steps) ? steps : [];
    if (!arr.length) return '';
    return '<ol class="wr-steps">' + arr.map(s => {
      if (typeof s === 'string') return '<li>' + tex.richSafe(s) + '</li>';
      return '<li>' +
        (s && s.do ? '<div class="wr-step-do">' + tex.richSafe(s.do) + '</div>' : '') +
        (s && s.math ? '<div class="wr-step-math">' + renderFormula(s.math) + '</div>' : '') +
        (s && s.why ? '<div class="wr-step-why">为什么：' + tex.richSafe(s.why) + '</div>' : '') +
        '</li>';
    }).join('') + '</ol>';
  }
  function answerText(q) {
    const opts = Array.isArray(q && q.options) ? q.options : [];
    const letter = choiceLetter(q && q.answer);
    if (letter && opts.length) {
      const i = 'ABCDEF'.indexOf(letter);
      if (i >= 0 && opts[i]) return '<span class="tag ok">' + letter + '</span> ' + tex.richSafe(opts[i]);
    }
    const a = String((q && q.answer) == null ? '' : q.answer);
    return a ? tex.richSafe(a) : '<span class="mini">见解析</span>';
  }
  function askBtn(kpName, kpId, context, qid) {
    const ctx = String(context == null ? '' : context).replace(/\s+/g, ' ').slice(0, 1400);
    return '<button type="button" class="ask-btn" data-ask="1" data-ask-kp="' + esc(kpId || '') + '"' +
      ' data-ask-name="' + esc(kpName || '') + '" data-ask-context="' + esc(ctx) + '"' +
      ' data-ask-q="' + esc(qid || '') + '" data-ask-title="错题复习">' + ui.icon('chat') + ' 问汐</button>';
  }
  function dots(n) {
    let h = '<span class="wr-dots" aria-hidden="true">';
    for (let i = 0; i < 3; i++) h += '<span class="wr-dot' + (i < n ? ' on' : '') + '"></span>';
    return h + '</span>';
  }
  function plainStem(w) {
    const s = (w && w.snapshot && w.snapshot.stem) || '';
    return tex.plainText(s).slice(0, 70) || '这道错题';
  }

  window.Pages = window.Pages || {};
  window.Pages.wrongs = async function (id, r) {
    const [wrongs, courses, kps, streak, attempts, cont] = await Promise.all([
      store.all('wrongs'), store.courses(), store.all('kps'), learn.streakInfo(), store.allAttempts(), store.getMeta('continue', null)
    ]);
    const courseById = {}, kpById = {};
    (courses || []).forEach(c => { courseById[c.id] = c; });
    (kps || []).forEach(k => { kpById[k.id] = k; });
    const practiceKpId = (cont && kpById[cont.kpId]) ? cont.kpId : (((kps || [])[0] || {}).id || '');
    const query = (r && r.query) || new URLSearchParams();
    const qCourse = query.get('course') || '';
    const qStatus = query.get('status') || '';
    const initial = {
      status: ['open', 'mastered', 'all'].indexOf(qStatus) >= 0 ? qStatus : 'open',
      courseId: courseById[qCourse] ? qCourse : ''
    };
    const today = dayKey(Date.now());
    const reviewToday = (attempts || []).filter(a => a && a.source === 'review' && dayKey(a.at) === today).length;
    const open = (wrongs || []).filter(w => (w.status || 'open') === 'open').length;
    const mastered = (wrongs || []).filter(w => w.status === 'mastered').length;
    prepared = {
      wrongs: wrongs || [], courses: courses || [], courseById, kpById,
      streak: streak || { days: 0 }, reviewToday, initial,
      open, mastered, practiceKpId
    };

    const sortedCourses = (courses || []).slice().sort((a, b) =>
      ((a.kind === 'builtin' ? 0 : 1) - (b.kind === 'builtin' ? 0 : 1)) ||
      String(a.title || '').localeCompare(String(b.title || ''), 'zh'));
    const courseOptions = '<option value="">全部课程</option>' + sortedCourses.map(c =>
      '<option value="' + esc(c.id) + '"' + (initial.courseId === c.id ? ' selected' : '') + '>' + esc(c.title) + '</option>').join('');

    return '<div class="wr-page" id="wr-page">' +
      '<a class="back" href="#/">' + ui.icon('arrow-left') + '回首页</a>' +
      '<div class="page-head wr-page-head"><div>' +
        '<span class="wr-kicker">' + ui.icon('target') + ' 三连对才算掌握</span>' +
        '<h1>错题复习</h1>' +
        '<div class="sub">答错的题会自动收进来；连续答对 3 次（每次间隔至少 1 天）才会毕业。</div></div>' +
        '<a class="hs-btn hs-btn-md hs-btn-primary" href="#/review">' + ui.icon('refresh') + ' 今天复习</a></div>' +
      '<div class="wr-stats">' +
        '<div class="wr-stat is-err"><b id="wr-open">' + open + '</b><span>待斩杀错题</span></div>' +
        '<div class="wr-stat is-ok"><b id="wr-mastered">' + mastered + '</b><span>已斩杀</span></div>' +
        '<div class="wr-stat is-gold"><b id="wr-streak">' + (streak && streak.days || 0) + '</b><span>连续打卡</span></div>' +
        '<div class="wr-stat is-math"><b id="wr-review-today">' + reviewToday + '</b><span>今日复习</span></div>' +
      '</div>' +
      '<section class="rp-card wr-filter-card" aria-label="错题筛选">' +
        '<div class="wr-filter-head">' +
          '<span class="wr-filter-title">' + ui.icon('filter') + ' 筛选</span>' +
          '<span class="wr-summary" id="wr-summary"></span>' +
        '</div>' +
        '<div class="wr-filter-row wr-filter-top">' +
          '<div class="seg" id="wr-status" role="tablist" aria-label="错题状态">' +
            '<button type="button" data-status="open" class="' + (initial.status === 'open' ? 'on' : '') + '">待斩杀 <span class="wr-seg-n" id="wr-seg-open">' + open + '</span></button>' +
            '<button type="button" data-status="mastered" class="' + (initial.status === 'mastered' ? 'on' : '') + '">已掌握 <span class="wr-seg-n" id="wr-seg-mastered">' + mastered + '</span></button>' +
            '<button type="button" data-status="all" class="' + (initial.status === 'all' ? 'on' : '') + '">全部 <span class="wr-seg-n" id="wr-seg-all">' + (wrongs || []).length + '</span></button>' +
          '</div>' +
          '<span class="spacer"></span>' +
          '<select id="wr-course" aria-label="按课程筛选">' + courseOptions + '</select>' +
        '</div>' +
        '<div class="wr-filter-row">' +
          '<label class="wr-search">' + ui.icon('search') +
            '<input type="search" id="wr-q" placeholder="搜索题干、知识点或错因" aria-label="搜索错题"></label>' +
          '<button type="button" class="hs-btn hs-btn-sm hs-btn-ghost" data-act="reset">清除筛选</button>' +
        '</div>' +
        '<div class="wr-chips" id="wr-reasons" aria-label="按错因筛选">' +
          '<span class="wr-chips-label">错因</span>' +
          '<button type="button" class="chip wr-reason-chip on" data-reason-chip="">全部错因</button>' +
          reasonList().map(reason => '<button type="button" class="chip wr-reason-chip" data-reason-chip="' + esc(reason) + '">' + esc(reason) + '</button>').join('') +
        '</div>' +
      '</section>' +
      '<div class="wr-list" id="wr-list"></div>' +
      '<div class="wr-foot rv-meta-note">错题和复习计划都只存在本机浏览器。三连对间隔不足 24 小时不会重复 +1，这是故意的。</div>' +
    '</div>';
  };

  window.Pages.wrongs.mounted = function (id, r) {
    const root = document.getElementById('wr-page');
    if (!root || !prepared) return;
    const st = {
      status: prepared.initial.status,
      courseId: prepared.initial.courseId,
      reason: '',
      q: '',
      expanded: new Set(),
      rows: []
    };
    const variantMap = {};
    const list = root.querySelector('#wr-list');

    function setText(elId, text) {
      const el = document.getElementById(elId);
      if (el) el.textContent = text;
    }
    function paintStats() {
      const open = prepared.wrongs.filter(w => (w.status || 'open') === 'open').length;
      const mastered = prepared.wrongs.filter(w => w.status === 'mastered').length;
      prepared.open = open;
      prepared.mastered = mastered;
      setText('wr-open', String(open));
      setText('wr-mastered', String(mastered));
      setText('wr-streak', String(prepared.streak && prepared.streak.days || 0));
      setText('wr-review-today', String(prepared.reviewToday || 0));
      setText('wr-seg-open', String(open));
      setText('wr-seg-mastered', String(mastered));
      setText('wr-seg-all', String(prepared.wrongs.length));
    }

    function rowText(w) {
      const kp = prepared.kpById[w.kpId];
      return [
        w.snapshot && w.snapshot.stem,
        w.snapshot && w.snapshot.explain,
        w.userAnswer,
        normReason(w.reason),
        w.reason,
        w.kpName,        kp && kp.name,
        kp && kp.summary
      ].filter(Boolean).join(' ').toLowerCase();
    }
    function filtered() {
      let rows = prepared.wrongs.slice();
      if (st.status !== 'all') rows = rows.filter(w => (w.status || 'open') === st.status);
      if (st.courseId) rows = rows.filter(w => w.courseId === st.courseId);
      if (st.reason) rows = rows.filter(w => normReason(w.reason) === st.reason);
      const needle = st.q.trim().toLowerCase();
      if (needle) rows = rows.filter(w => rowText(w).indexOf(needle) >= 0);
      return rows.sort((a, b) => {
        const am = (a.status || 'open') === 'open' ? 0 : 1;
        const bm = (b.status || 'open') === 'open' ? 0 : 1;
        return am - bm || (b.lastAt || b.lastWrongAt || b.at || 0) - (a.lastAt || a.lastWrongAt || a.at || 0);
      });
    }

    function optionsHtml(w, snap) {
      const opts = Array.isArray(snap.options) ? snap.options : [];
      if (!opts.length) return '';
      const letter = choiceLetter(snap.answer);
      const mine = String(w.userAnswer || '').trim();
      return '<div class="wr-opts">' + opts.map((o, k) => {
        const L = 'ABCDEF'[k] || String(k + 1);
        const isRight = !!letter && L === letter;
        const isMine = !isRight && !!mine && (mine.toUpperCase() === L || mine === String(o).trim());
        return '<div class="wr-opt' + (isRight ? ' correct' : isMine ? ' wrong' : '') + '">' +
          '<span class="k">' + L + '</span><span class="wr-opt-text">' + tex.richSafe(o) + '</span>' +
          (isRight ? '<span class="wr-opt-flag">正确</span>' : isMine ? '<span class="wr-opt-flag">你的选择</span>' : '') +
          '</div>';
      }).join('') + '</div>';
    }

    function sourceLine(w, kp, course) {
      const bits = [];
      if (kp && kp.pages) {
        bits.push('原文 p' + kp.pages[0] + (kp.pages[1] != null && kp.pages[1] !== kp.pages[0] ? '–' + kp.pages[1] : ''));
      }
      if (course) bits.push(course.title);
      if (kp && kp.tags && kp.tags.length) bits.push(kp.tags.slice(0, 2).join(' / '));
      return bits.length ? '<div class="wr-source mini">' + bits.map(esc).join(' · ') + '</div>' : '';
    }

    function variantHtml(q, kpName) {
      const opts = Array.isArray(q.options) ? q.options : [];
      const letter = choiceLetter(q.answer);
      return '<div class="wr-variant-head"><span class="tag purple">' + ui.icon('sparkles') + ' 同考点变式</span>' +
        '<span class="wr-variant-note">' + esc(kpName || '') + ' · 已存入题库</span></div>' +
        '<div class="wr-variant-stem">' + tex.richSafe(q.stem) + '</div>' +
        (opts.length ? '<div class="wr-opts">' + opts.map((o, k) => {
          const L = 'ABCD'[k] || String(k + 1);
          const right = !!letter && L === letter;
          return '<div class="wr-opt' + (right ? ' correct' : '') + '"><span class="k">' + L + '</span>' +
            '<span class="wr-opt-text">' + tex.richSafe(o) + '</span>' +
            (right ? '<span class="wr-opt-flag">答案</span>' : '') + '</div>';
        }).join('') + '</div>' : '') +
        '<details class="wr-variant-ans"><summary>看答案与解析</summary>' +
          '<div class="wr-variant-answer">' +
            '<div class="wr-answer-main">' + answerText(q) + '</div>' +
            (q.explain ? '<div class="wr-explain">' + tex.richSafe(q.explain) + '</div>' : '') +
            renderSteps(q.steps) +
          '</div></details>' +
        '<div class="row wr-variant-links"><a class="hs-btn hs-btn-sm hs-btn-secondary" href="#/practice/' + encodeURIComponent(q.kpId) + '">去练习页</a>' +
          '<span class="wr-variant-note">也会出现在该知识点的题库里</span></div>';
    }

    function detailHtml(w, i, snap, kp, course) {
      const reason = normReason(w.reason);
      const kpName = (kp && kp.name) || w.kpName || '未命名知识点';
      const ctx = [
        '题目：' + (snap.stem || ''),
        '我的错误答案：' + (w.userAnswer || '（未记录）'),
        '正确答案：' + (snap.answer || ''),
        '解析：' + (snap.explain || '')
      ].join('\n');
      const variant = variantMap[w.id];
      return '<div class="wr-question">' + tex.richSafe(snap.stem || '（原题快照缺失，可能来自旧数据）') + '</div>' +
        optionsHtml(w, snap) +
        '<div class="wr-answer-grid">' +
          '<div class="wr-box mine"><b>我的错误作答</b><div>' +
            (w.userAnswer ? esc(w.userAnswer) : '<span class="mini">没有记录作答内容</span>') + '</div></div>' +
          '<div class="wr-box right"><b>正确答案</b><div>' + answerText(snap) + '</div></div>' +
        '</div>' +
        (snap.explain ? '<div class="wr-block"><div class="wr-label">解析</div><div class="wr-explain">' + tex.richSafe(snap.explain) + '</div></div>' : '') +
        (snap.steps && snap.steps.length ? '<div class="wr-block"><div class="wr-label">分步</div>' + renderSteps(snap.steps) + '</div>' : '') +
        sourceLine(w, kp, course) +
        '<div class="wr-block"><div class="wr-label">错因（点一下就记住）</div><div class="wr-reasons">' +
          reasonList().map(r => '<button type="button" class="chip' + (reason === r ? ' on' : '') + '"' +
            ' data-act="reason" data-idx="' + i + '" data-reason="' + esc(r) + '">' + esc(r) + '</button>').join('') +
        '</div><div class="wr-reason-current">' + (reason ? '当前：' + esc(reason) + '。再点一次可以清除。' : '还没标记错因。') + '</div></div>' +
        '<div class="wr-actions">' +
          (w.qid ? '<a class="hs-btn hs-btn-md hs-btn-primary" href="#/review?wrong=' + encodeURIComponent(w.qid) + '">' + ui.icon('play') + ' 重做这题</a>' : '') +
          '<button type="button" class="hs-btn hs-btn-md hs-btn-soft" data-act="variant" data-idx="' + i + '">' + ui.icon('sparkles') + ' 生成同考点变式题</button>' +
        '</div>' +
        '<div class="wr-actions-more">' +
          (w.status === 'mastered'
            ? '<button type="button" class="hs-btn hs-btn-sm hs-btn-secondary" data-act="reopen" data-idx="' + i + '">' + ui.icon('refresh') + ' 重新打开</button>'
            : '<button type="button" class="hs-btn hs-btn-sm hs-btn-secondary" data-act="kill" data-idx="' + i + '">' + ui.icon('check') + ' 斩杀</button>') +
          '<button type="button" class="hs-btn hs-btn-sm hs-btn-danger" data-act="remove" data-idx="' + i + '">' + ui.icon('trash') + ' 删除</button>' +
        '</div>' +
        '<div class="wr-ask-row">' + askBtn(kpName, w.kpId, ctx, w.qid || (snap && snap.id)) + '</div>' +
        '<div class="wr-variant" data-wid="' + esc(w.id) + '"' + (variant ? '' : ' hidden') + '>' +
          (variant ? variantHtml(variant, kpName) : '') + '</div>';
    }

    function cardHtml(w, i) {
      const snap = w.snapshot || {};
      const kp = prepared.kpById[w.kpId] || null;
      const course = prepared.courseById[w.courseId] || null;
      const mastered = (w.status || 'open') === 'mastered';
      const streak = Math.max(0, Math.min(3, w.streak || 0));
      const due = !mastered && (!w.dueAt || w.dueAt <= Date.now());
      const type = TYPE_NAME[snap.type] || '题目';
      const tone = TONE[snap.type] || 'tag sub';
      const last = w.lastAt || w.lastWrongAt || w.at || 0;
      const pages = kp && kp.pages
        ? 'p.' + kp.pages[0] + (kp.pages[1] != null && kp.pages[1] !== kp.pages[0] ? '–' + kp.pages[1] : '')
        : '';
      const isOpen = st.expanded.has(w.id);
      const reasonLabel = normReason(w.reason);
      return '<article class="wr-card' + (mastered ? ' is-mastered' : '') + (isOpen ? ' is-expanded' : '') + '" data-idx="' + i + '">' +
        '<div class="wr-head">' +
          '<div class="wr-main">' +
            '<div class="wr-tags">' +
              '<span class="' + tone + '">' + esc(type) + '</span>' +
              (mastered ? '<span class="tag ok">已斩杀</span>' : '<span class="tag warn">待斩杀</span>') +
              (due ? '<span class="tag gold">' + ui.icon('clock') + ' 今天到期</span>' : '') +
              (reasonLabel ? '<span class="tag purple wr-reason-tag">错因 · ' + esc(reasonLabel) + '</span>' : '<span class="tag sub">未标错因</span>') +
              '<span class="tag sub">错 ' + Math.max(1, w.wrongCount || 1) + ' 次</span>' +
              '<span class="tag sub">' + esc(last ? timeAgo(last) : '—') + '</span>' +
            '</div>' +
            '<div class="wr-stem-preview">' + (snap.stem ? tex.richSafe(snap.stem) : '<span class="mini">原题快照缺失</span>') + '</div>' +
            '<div class="wr-meta">' +
              (kp ? '<a class="wr-kp" href="#/kp/' + encodeURIComponent(kp.id) + '">' + ui.icon('brain') + esc(kp.name) + '</a>'
                : '<span class="wr-kp is-muted">' + esc(w.kpName || '知识点已删除') + '</span>') +
              (course ? '<span class="wr-meta-item">' + esc(course.title) + '</span>' : '') +
              (pages ? '<span class="wr-meta-item">原文 ' + esc(pages) + '</span>' : '') +
              '<span class="wr-streak">' + dots(streak) +
                '<span class="wr-streak-label">斩杀进度</span>' +
                '<b class="wr-streak-count">' + streak + '/3</b></span>' +
            '</div>' +
          '</div>' +
          '<button type="button" class="hs-btn hs-btn-sm hs-btn-secondary wr-toggle" data-act="toggle" data-idx="' + i + '" aria-expanded="' + (isOpen ? 'true' : 'false') + '">' +
            (isOpen ? '收起' : '展开详情') + '</button>' +
        '</div>' +
        '<div class="wr-detail"' + (isOpen ? '' : ' hidden') + '>' + detailHtml(w, i, snap, kp, course) + '</div>' +
      '</article>';
    }

    function renderList() {
      if (!list) return;
      const rows = filtered();
      st.rows = rows;
      const summary = document.getElementById('wr-summary');
      if (summary) summary.textContent = '错题本共 ' + prepared.wrongs.length + ' 道 · 当前显示 ' + rows.length + ' 道';
      if (!prepared.wrongs.length) {
        list.innerHTML = '<div class="rp-card wr-empty">' +
          ui.empty('目前没有错题，去做几道题试试。<br><span class="mini">答错的题会自动收进这里，连续答对 3 次才会毕业。</span>', 'target') +
          '<div class="row wr-empty-actions">' +
          (prepared.practiceKpId
            ? '<a class="hs-btn hs-btn-lg hs-btn-primary" href="#/practice/' + encodeURIComponent(prepared.practiceKpId) + '">' + ui.icon('play') + ' 去练习</a>'
            : '<a class="hs-btn hs-btn-lg hs-btn-primary" href="#/shelf">' + ui.icon('book-open') + ' 去我的课程</a>') +
          '<a class="hs-btn hs-btn-lg hs-btn-secondary" href="#/">' + ui.icon('home') + ' 回首页</a></div></div>';
        return;
      }
      if (!rows.length) {
        list.innerHTML = '<div class="rp-card wr-empty">' +
          ui.empty('没有符合条件的错题。<br><span class="mini">换个筛选条件，或者把筛选清空。</span>', 'filter') +
          '<div class="row wr-empty-actions"><button type="button" class="hs-btn hs-btn-md hs-btn-soft" data-act="reset">清除全部筛选</button></div></div>';
        return;
      }
      list.innerHTML = rows.map((w, i) => cardHtml(w, i)).join('');
      list.querySelectorAll('.wr-detail:not([hidden])').forEach(el => {
        try { tex.fitFormulas(el); } catch (e) { }
      });
    }

    function syncFilters() {
      root.querySelectorAll('#wr-status [data-status]').forEach(b => b.classList.toggle('on', b.dataset.status === st.status));
      root.querySelectorAll('#wr-reasons [data-reason-chip]').forEach(b => b.classList.toggle('on', (b.dataset.reasonChip || '') === st.reason));
      const sel = document.getElementById('wr-course');
      if (sel) sel.value = st.courseId;
      const q = document.getElementById('wr-q');
      if (q) q.value = st.q;
    }

    async function reloadWrongs() {
      prepared.wrongs = await store.all('wrongs');
      paintStats();
      renderList();
    }

    async function makeVariant(row, btn) {
      if (!row) return;
      if (!ai.state.enabled) {
        ui.noticeBox(ai.state.available
          ? '伴学引擎还没配置：去「设置 →伴学引擎」填一个自己的 Key。'
          : '后端没启动：先在项目根目录运行 node server/index.js。');
        return;
      }
      const snap = row.snapshot || {};
      if (!snap.stem) { ui.noticeBox('这道题缺少原题快照，暂时不能生成变式题。'); return; }
      const old = btn.innerHTML;
      btn.disabled = true;
      btn.innerHTML = ui.icon('refresh') + ' 生成中…';
      try {
        const kp = prepared.kpById[row.kpId];
        const kpName = (kp && kp.name) || row.kpName || '这个知识点';
        const data = await ai.json({
          system: '你是数学教研老师。根据原题生成一道同考点、同难度的变式题，只输出 JSON，不要 Markdown 代码块，不要解释。所有数学内容用标准 LaTeX（行内 $…$，独立公式 $$…$$）。',
          schemaHint: '{"stem":"题干","options":["A","B","C","D"],"answer":"答案","explain":"解析","steps":[{"do":"做什么","math":"LaTeX","why":"为什么"}],"hints":["提示1","提示2","提示3"]}',
          user: [
            '知识点：' + kpName,
            '原题：' + String(snap.stem).slice(0, 1200),
            '正确答案：' + String(snap.answer || '').slice(0, 600),
            '原解析：' + String(snap.explain || '').slice(0, 1000),
            '要求：换数字或情境，不要照抄原题；如果是选择题给 4 个选项，answer 只写 A/B/C/D；如果是填空/简答，options 给空数组，answer 写完整答案；steps 每步 do/math/why，不要跳步；只输出 JSON。'
          ].join('\n'),
          maxTokens: 3000,
          temperature: 0.6
        });
        const d = (data && (data.question || (Array.isArray(data.questions) ? data.questions[0] : null) || data)) || {};
        const stem = String(d.stem || '').trim();
        if (!stem) throw new Error('这次没有返回题干');
        const options = Array.isArray(d.options) ? d.options.slice(0, 4).map(o => String(o).slice(0, 500)) : [];
        const steps = Array.isArray(d.steps) ? d.steps.slice(0, 6).map(s => {
          if (typeof s === 'string') return { do: s.slice(0, 300), math: '', why: '' };
          return {
            do: String(s && s.do || '').slice(0, 300),
            math: String(s && s.math || '').slice(0, 800),
            why: String(s && s.why || '').slice(0, 400)
          };
        }) : [];
        const type = options.length ? 'choice' : (d.type === 'fill' ? 'fill' : 'open');
        const q = {
          id: 'q:variant:' + (row.qid || row.id) + ':' + uid(''),
          kpId: row.kpId, courseId: row.courseId,
          type: type, level: '变式',
          stem: stem.slice(0, 2000),
          options: options,
          answer: String(d.answer == null ? '' : d.answer).slice(0, 2000),
          explain: String(d.explain == null ? '' : d.explain).slice(0, 3000),
          steps: steps,
          hints: Array.isArray(d.hints) ? d.hints.slice(0, 3).map(h => String(h).slice(0, 400)) : [],
          origin: 'variant', fromWrong: row.id, createdAt: Date.now()
        };
        await store.put('questions', q);
        variantMap[row.id] = q;
        const slot = Array.prototype.slice.call(root.querySelectorAll('.wr-variant')).find(el => el.dataset.wid === row.id);
        if (slot) {
          slot.hidden = false;
          slot.innerHTML = variantHtml(q, kpName);
          slot.removeAttribute('hidden');
          try { tex.fitFormulas(slot); } catch (e) { }
          try { slot.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (e) { }
        }
        ui.toast('变式题已生成并存入题库', 'ok');
      } catch (e) {
        ui.noticeBox('生成失败：' + esc(e.message || '未知错误'));
      } finally {
        if (btn.isConnected) { btn.disabled = false; btn.innerHTML = old; }
      }
    }

    function getRow(btn) {
      const i = Number(btn.getAttribute('data-idx'));
      return st.rows[i] || null;
    }

    async function onRootClick(e) {
      const btn = e.target && e.target.closest ? e.target.closest('[data-act]') : null;
      if (!btn) return;
      const act = btn.getAttribute('data-act');
      if (act === 'reset') {
        st.status = 'open';
        st.courseId = '';
        st.reason = '';
        st.q = '';
        syncFilters();
        renderList();
        return;
      }
      if (act === 'toggle') {
        const card = btn.closest('.wr-card');
        const detail = card && card.querySelector('.wr-detail');
        const row = getRow(btn);
        if (!detail) return;
        const willOpen = detail.hidden;
        detail.hidden = !willOpen;
        btn.textContent = willOpen ? '收起' : '展开详情';
        btn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
        if (card) card.classList.toggle('is-expanded', willOpen);
        if (row) { if (willOpen) st.expanded.add(row.id); else st.expanded.delete(row.id); }
        if (willOpen) { try { tex.fitFormulas(detail); } catch (err) { } }
        return;
      }
      const row = getRow(btn);
      if (!row) return;
      if (act === 'reason') {
        e.preventDefault();
        const r = btn.getAttribute('data-reason') || '';
        const next = row.reason === r ? '' : r;
        btn.disabled = true;
        try {
          await learn.setWrongReason(row.id, next);
          row.reason = next;
          ui.toast(next ? '错因已记为「' + next + '」' : '已清除错因');
          renderList();
        } catch (err) {
          btn.disabled = false;
          ui.toast('保存失败：' + (err.message || '未知错误'), 'bad');
        }
        return;
      }
      if (act === 'kill') {
        e.preventDefault();
        const ok = await ui.confirmBox('把这道错题标记为已掌握吗？<br><span class="mini">' + esc(plainStem(row)) + '</span>', { ok: '斩杀', cancel: '再想想' });
        if (!ok) return;
        try {
          await learn.killWrong(row.id);
          st.expanded.delete(row.id);
          ui.toast('已斩杀，可在「已掌握」里查看', 'ok');
          await reloadWrongs();
        } catch (err) { ui.toast('操作失败：' + (err.message || '未知错误'), 'bad'); }
        return;
      }
      if (act === 'remove') {
        e.preventDefault();
        const ok = await ui.confirmBox('删除这道错题吗？<br><span class="mini">只从错题本移除，题库里的原题还在。</span>', { ok: '删除', cancel: '取消' });
        if (!ok) return;
        try {
          await learn.removeWrong(row.id);
          st.expanded.delete(row.id);
          ui.toast('已从错题本删除');
          await reloadWrongs();
        } catch (err) { ui.toast('删除失败：' + (err.message || '未知错误'), 'bad'); }
        return;
      }
      if (act === 'reopen') {
        e.preventDefault();
        const ok = await ui.confirmBox('重新打开这道错题吗？<br><span class="mini">它会回到待斩杀，三连对进度清零，从下一次复习重新计算。</span>', { ok: '重新打开', cancel: '取消' });
        if (!ok) return;
        try {
          const fresh = await store.get('wrongs', row.id);
          if (!fresh) return;
          fresh.status = 'open';
          fresh.dueAt = Date.now();
          fresh.masteredAt = 0;
          fresh.streak = 0;
          fresh.lastCorrectAt = 0;
          fresh.killByUser = false;
          fresh.updatedAt = Date.now();
          await store.put('wrongs', fresh);
          ui.toast('已重新打开，回到待斩杀列表', 'ok');
          await reloadWrongs();
        } catch (err) { ui.toast('操作失败：' + (err.message || '未知错误'), 'bad'); }
        return;
      }
      if (act === 'variant') {
        e.preventDefault();
        await makeVariant(row, btn);
      }
    }

    const statusBox = root.querySelector('#wr-status');
    if (statusBox) {
      statusBox.addEventListener('click', e => {
        const b = e.target.closest('[data-status]');
        if (!b) return;
        st.status = b.getAttribute('data-status');
        syncFilters();
        renderList();
      });
    }
    const courseSel = root.querySelector('#wr-course');
    if (courseSel) {
      courseSel.addEventListener('change', () => { st.courseId = courseSel.value || ''; renderList(); });
    }
    const reasonBox = root.querySelector('#wr-reasons');
    if (reasonBox) {
      reasonBox.addEventListener('click', e => {
        const b = e.target.closest('[data-reason-chip]');
        if (!b) return;
        const r = b.getAttribute('data-reason-chip') || '';
        st.reason = (st.reason && st.reason === r) ? '' : r;
        syncFilters();
        renderList();
      });
    }
    const qInput = root.querySelector('#wr-q');
    if (qInput) {
      const onQ = MLS.util.debounce(() => { st.q = qInput.value.trim(); renderList(); }, 220);
      qInput.addEventListener('input', onQ);
    }
    root.addEventListener('click', onRootClick);
    root.addEventListener('toggle', e => {
      const d = e.target;
      if (d && d.tagName === 'DETAILS') {
        try { tex.fitFormulas(d); } catch (err) { }
      }
    }, true);

    paintStats();
    renderList();
  };
})();
