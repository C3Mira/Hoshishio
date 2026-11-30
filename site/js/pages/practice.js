/* pages/practice.js —— 随堂练习：选择/填空/简答，三级提示、判分、变式、问汐、错题本
   所有作答统一走 learn.recordAttempt（attempts / mastery / wrongs 自动维护），
   页面不再手写掌握度逻辑。键盘流：1–4 / A–D 选项，Enter 提交或下一题，H 提示，Space 翻页。 */
(function () {
  const MLS = window.MLS;
  const { esc } = MLS.util;
  const ui = MLS.ui, store = MLS.store, tex = MLS.tex, ai = MLS.ai, ingest = MLS.ingest, learn = MLS.learn;

  const TYPE_NAME = { choice: '选择', fill: '填空', open: '简答' };
  const LEVEL_NAME = ['还没练过', '刚起步', '在进步', '比较熟练', '掌握得不错'];
  const KEY_HINT = '键盘：1–4 / A–D 选选项 · Enter 提交或下一题 · H 下一条提示 · Space 下一题';

  // 学习链路页面样式（index.html 未引入，这里按需加载一次）
  (function ensureCss() {
    if (document.querySelector('link[data-mls-page-css="learn"]')) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'css/v9/p-learn.css';
    link.setAttribute('data-mls-page-css', 'learn');
    document.head.appendChild(link);
  })();

  function rnd(r) { const a = Array.isArray(r) ? r : [1, 9]; return a[0] + Math.floor(Math.random() * (a[1] - a[0] + 1)); }
  function subst(s, p) { return String(s == null ? '' : s).replace(/\{\{\s*([A-Za-z_]\w*)\s*\}\}/g, (m, k) => (k in p ? String(p[k]) : m)); }
  // 题库里少数解析/步骤带 {{c}} 这类模板占位符：展示时退化成变量名，避免出现大括号
  function scrub(s) { return String(s == null ? '' : s).replace(/\{\{\s*([A-Za-z_]\w*)\s*\}\}/g, '$1'); }

  function pickParams(variants, prev) {
    const p = {};
    Object.keys(variants.params || {}).forEach(k => {
      let v, guard = 0;
      do { v = rnd(variants.params[k]); guard++; } while (prev && prev[k] === v && guard < 30);
      p[k] = v;
    });
    return p;
  }

  // 变式题：题干 / 提示 / 解析 / 步骤 / 答案一起替换，避免「题干换了、答案没换」的穿帮
  function variantQ(q, p) {
    if (!q || !q.variants || !p) return q;
    const v = q.variants;
    const out = Object.assign({}, q);
    out.stem = subst(v.stem || q.stem, p);
    out.options = (v.options || q.options || []).map(o => subst(o, p));
    out.hints = (v.hints || q.hints || []).map(h => subst(h, p));
    out.explain = subst(q.explain || '', p);
    out.steps = (q.steps || []).map(s => Object.assign({}, s, {
      do: subst(s.do || '', p), math: subst(s.math || '', p), why: subst(s.why || '', p)
    }));
    let answer = q.answer;
    if (q.type === 'fill' && v.answerExpr) {
      const n = ingest.evalCheck(subst(v.answerExpr, p));
      if (isFinite(n)) answer = String(n);
    } else if (v.answerTex) {
      answer = v.answerTex;
    } else if (v.answerExpr) {
      const n = ingest.evalCheck(subst(v.answerExpr, p));
      if (isFinite(n)) answer = String(n);
    }
    out.answer = subst(answer, p);
    return out;
  }

  function fmtClock(totalSec) {
    const s = Math.max(0, Math.floor(totalSec || 0));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
    return (h ? String(h).padStart(2, '0') + ':' : '') + String(m).padStart(2, '0') + ':' + String(ss).padStart(2, '0');
  }

  function renderFormula(s) {
    const str = scrub(s);
    if (!str.trim()) return '';
    if (/\$/.test(str)) return '<div class="def-line">' + tex.rich(str) + '</div>';
    if (tex.katexRatio(str) > 0.18) return '<div class="def-line">' + tex.latexToProse(str) + '</div>';
    return '<div class="katex-block">' + tex.tex(str, true) + '</div>';
  }

  function choiceLetter(q) {
    const raw = String(q && q.answer || '').trim();
    let m = /^([A-Fa-f])(?:\s|[.、,，:：)）]|$)/.exec(raw);
    if (m) return m[1].toUpperCase();
    const opts = (q && q.options) || [];
    const idx = opts.findIndex(o => String(o).trim() === raw);
    if (idx >= 0) return 'ABCDEF'[idx];
    m = /^([A-Fa-f])/.exec(raw);
    return m ? m[1].toUpperCase() : '';
  }

  function prepNumeric(s) {
    let t = String(s == null ? '' : s).trim()
      .replace(/(\d|\))\s*\\frac\{([^{}]+)\}\{([^{}]+)\}/g, '$1*($2)/($3)')
      .replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, '($1)/($2)')
      .replace(/(\d|\))\s*\\sqrt\{([^{}]+)\}/g, '$1*Math.sqrt($2)')
      .replace(/\\sqrt\{([^{}]+)\}/g, 'Math.sqrt($1)')
      .replace(/\\pi/g, 'π').replace(/\\cdot/g, '*').replace(/\\times/g, '*').replace(/\\div/g, '/')
      .replace(/[，,]/g, '')
      .replace(/−/g, '-').replace(/×/g, '*').replace(/÷/g, '/')
      .replace(/[（]/g, '(').replace(/[）]/g, ')');
    t = t.replace(/(\d|\))\s*pi\b/gi, '$1*pi').replace(/\bpi\b/gi, 'Math.PI');
    t = t.replace(/(\d|\))\s*π/g, '$1*π').replace(/π/g, 'Math.PI');
    return t.replace(/[{}$\s]/g, '');
  }

  function judgeFill(q, mine) {
    const wantRaw = String(q.answer || '');
    const a = ingest.evalCheck(prepNumeric(wantRaw));
    const b = ingest.evalCheck(prepNumeric(mine));
    if (isFinite(a) && isFinite(b)) {
      return Math.abs(a - b) <= Math.max(1e-6, Math.abs(a) * 0.01);
    }
    const norm = x => String(x || '').toLowerCase().replace(/[{}$\s]/g, '').replace(/[，,]/g, ',');
    return norm(mine) === norm(wantRaw);
  }

  function answerBlock(q) {
    let h = '<div class="fb-answer"><b>答案：</b>' + tex.richSafe(scrub(q.answer || '见解析')) + '</div>';
    if (q.explain) h += '<div class="fb-answer fb-prose"><b>解析：</b>' + tex.richSafe(scrub(q.explain)) + '</div>';
    if (q.steps && q.steps.length) {
      h += '<ol class="steps">' + q.steps.map(s => '<li><div class="do">' + tex.richSafe(scrub(s.do || '')) + '</div>' +
        (s.math ? renderFormula(s.math) : '') +
        (s.why ? '<div class="why">为什么：' + tex.richSafe(scrub(s.why)) + '</div>' : '') + '</li>').join('') + '</ol>';
    }
    return h;
  }

  function askContext(q) {
    const steps = (q.steps || []).map((s, i) =>
      (i + 1) + '. ' + [scrub(s.do), scrub(s.math), s.why ? '为什么：' + scrub(s.why) : ''].filter(Boolean).join('｜')).join('\n');
    return [
      '题干：' + scrub(q.stem || ''),
      q.answer ? '答案：' + scrub(q.answer) : '',
      q.explain ? '解析：' + scrub(q.explain) : '',
      steps ? '步骤：\n' + steps : ''
    ].filter(Boolean).join('\n').slice(0, 1800);
  }

  function askBtn(kp, q, idx, label) {
    return '<button type="button" class="hs-btn hs-btn-sm hs-btn-soft ask-btn" data-ask="1" data-ask-kp="' + esc(kp.id) + '" data-ask-name="' + esc(kp.name) + '"' +
      ' data-ask-q="' + esc(q.id || '') + '" data-ask-title="' + esc('练习 · 第 ' + (idx + 1) + ' 题') + '"' +
      ' data-ask-context="' + esc(askContext(q)) + '">' + ui.icon('chat') + esc(label || '这题没看懂，问汐') + '</button>';
  }

  async function load(kpId) {
    const kp = await store.get('kps', kpId);
    if (!kp) return { missing: true };
    const qs = await store.questionsOf(kpId);
    const mastery = (await store.masteryOf(kpId)) || { level: 0, attempts: 0, correct: 0 };
    return { kp, qs, mastery };
  }

  window.Pages = window.Pages || {};
  window.Pages.practice = async function (kpId) {
    const d = await load(kpId);
    if (d.missing) return '<div class="practice-page"><div class="card practice-empty">' +
      '<span class="exam-kicker">' + ui.icon('sparkles') + ' 随堂练习</span>' +
      '<h1>找不到这个知识点</h1>' +
      '<p class="sub">它可能已经被删除，或者这个链接来自另一台设备。</p>' +
      '<div class="practice-empty-actions"><a class="hs-btn hs-btn-md hs-btn-secondary" href="#/">' + ui.icon('home') + ' 回学园首页</a></div>' +
      '</div></div>';
    const { kp, qs, mastery } = d;
    const back = '<a class="back" href="#/kp/' + encodeURIComponent(kpId) + '">' + ui.icon('arrow-left') + esc(kp.name) + '</a>';

    if (!qs.length) {
      return '<div class="practice-page">' + back +
        '<section class="card practice-empty">' +
          '<span class="exam-kicker">' + ui.icon('sparkles') + ' 随堂练习</span>' +
          '<h1>这里还没有题目</h1>' +
          '<p class="sub">可以让汐依据「' + esc(kp.name) + '」出 5 道题，出一次就会存下来，之后再练不用重新等。</p>' +
          '<div class="practice-empty-actions"><button class="hs-btn hs-btn-lg hs-btn-primary" id="gen-q"' + (ai.state.enabled ? '' : ' disabled') + '>' +
            ui.icon('sparkles') + ' 出 5 道题</button>' +
          (ai.state.enabled ? '' : '<span class="mini">' + (ai.state.available ? '汐还没接通' : '后端没启动') + '</span>') + '</div>' +
        '</section></div>';
    }

    const cards = qs.map((q, i) => {
      const variant = q.variants && q.variants.params ? q.variants : null;
      const opts = (q.options || []).map((o, k) =>
        '<button type="button" class="opt practice-opt" data-q="' + i + '" data-k="' + k + '"><span class="k">' + 'ABCDEF'[k] + '</span><span>' + tex.richSafe(scrub(o)) + '</span></button>').join('');
      const input = q.type === 'fill'
        ? '<input type="text" class="ans-input practice-fill" data-q="' + i + '" placeholder="填数值或表达式，例如 1/2、2pi" autocomplete="off">'
        : '<textarea class="ans-input practice-open" data-q="' + i + '" rows="4" placeholder="写出你的答案或思路（公式不方便打可以描述）"></textarea>';
      return '<article class="q-card practice-card" data-idx="' + i + '" tabindex="-1">' +
        '<div class="q-meta practice-q-meta"><span class="practice-q-no">第 ' + (i + 1) + ' 题</span>' +
        '<span class="tag sub">' + TYPE_NAME[q.type] + '</span>' +
        '<span class="tag ' + (q.level === '进阶' ? 'purple' : 'sub') + '">' + esc(q.level || '基础') + '</span>' +
        (q.verify && q.verify.checked ? '<span class="tag ' + (q.verify.ok ? 'ok">已验算' : 'warn">未通过验算') + '</span>' : '') +
        (variant ? '<button type="button" class="hs-btn hs-btn-sm hs-btn-secondary" data-reroll="' + i + '">换一组数字</button>' : '') +
        '<span class="spacer"></span>' + askBtn(kp, q, i) +
        '</div>' +
        '<div class="wrong-slot" id="wrong-' + i + '"></div>' +
        '<div class="q-stem practice-stem" id="stem-' + i + '">' + tex.richSafe(scrub(q.stem)) + '</div>' +
        (q.type === 'choice' ? '<div class="opts practice-opts">' + opts + '</div>' : '<div class="ans-wrap practice-ans-wrap">' + input + '</div>') +
        '<div class="hints practice-hints" id="hints-' + i + '"></div>' +
        '<div class="practice-actions">' +
          '<button type="button" class="hs-btn hs-btn-md hs-btn-secondary" data-hint="' + i + '">' + ui.icon('sparkles') + ' 提示 <kbd>H</kbd></button>' +
          '<button type="button" class="hs-btn hs-btn-md hs-btn-primary" data-submit="' + i + '">提交 <kbd>Enter</kbd></button>' +
          '<button type="button" class="hs-btn hs-btn-md hs-btn-secondary" data-next="' + i + '" disabled>下一题 <kbd>Space</kbd></button>' +
          '<button type="button" class="hs-btn hs-btn-md hs-btn-ghost" data-addwrong="' + i + '">' + ui.icon('target') + ' 加入错题本</button>' +
          '<span class="mini practice-status" id="st-' + i + '"></span>' +
        '</div>' +
        '<div class="practice-feedback" id="fb-' + i + '"></div>' +
        '</article>';
    }).join('');

    const lv = mastery.level || 0;
    return '<div class="practice-page">' + back +
      '<header class="practice-hero">' +
        '<div class="practice-hero-main">' +
          '<span class="exam-kicker">' + ui.icon('cards') + ' 随堂练习</span>' +
          '<h1>' + esc(kp.name) + '</h1>' +
          '<p class="sub">共 ' + qs.length + ' 题 · 三级提示随取随用 · 答错自动进错题本</p>' +
          '<p class="mini practice-key-hint">' + KEY_HINT + '</p>' +
        '</div>' +
        '<div class="practice-hero-actions">' +
          '<a class="hs-btn hs-btn-sm hs-btn-secondary" href="#/wrongs">' + ui.icon('target') + ' 错题本</a>' +
          '<a class="hs-btn hs-btn-sm hs-btn-secondary" href="#/exam?course=' + encodeURIComponent(kp.courseId) + '">' + ui.icon('exam') + ' 模拟考</a>' +
          (ai.state.enabled ? '<button type="button" class="hs-btn hs-btn-sm hs-btn-soft" id="more-q">' + ui.icon('sparkles') + ' 再出 5 题</button>' : '') +
        '</div>' +
      '</header>' +
      '<section class="card practice-summary">' +
        '<div class="practice-metrics">' +
          '<div class="pm-cell"><span class="mini">当前掌握度</span><b id="practice-level-name">' + LEVEL_NAME[lv] + '</b></div>' +
          '<div class="pm-cell"><span class="mini">本次已答</span><b id="practice-answered">0 / ' + qs.length + '</b></div>' +
          '<div class="pm-cell"><span class="mini">本次答对</span><b id="practice-correct">0</b></div>' +
          '<div class="pm-cell"><span class="mini">计时</span><b id="practice-clock">00:00</b></div>' +
        '</div>' +
        '<div class="progress-track practice-mastery-track"><div class="progress-fill" id="practice-level-fill" style="width:' + Math.round(lv / 4 * 100) + '%"></div></div>' +
        '<p class="mini practice-summary-note">知识点累计：练过 <b id="practice-kp-attempts">' + (mastery.attempts || 0) + '</b> 题 · 答对 <b id="practice-kp-correct">' + (mastery.correct || 0) + '</b> 题 · 答错会自动进错题本，三连对才「斩杀」。</p>' +
      '</section>' +
      '<div class="practice-list">' + cards + '</div>' +
      '</div>';
  };

  window.Pages.practice.mounted = async function (kpId) {
    const d = await load(kpId);
    if (d.missing) return;
    if (!d.qs.length) {
      const g = document.getElementById('gen-q');
      if (g) g.onclick = async () => {
        if (!ai.state.enabled) return ui.noticeBox('汐还没接通：去「设置 → 伴学引擎」填一个自己的 Key。');
        g.disabled = true; ui.toast('汐正在出题…');
        try {
          const s = await store.settings();
          await ingest.genQuestions(d.kp, 5, false, s.promptProfile);
          ui.toast('出好了', 'ok'); MLS.app.render();
        } catch (e) { g.disabled = false; ui.noticeBox('这次没出出来：' + esc(e.message)); }
      };
      return;
    }

    /* 清理上一次练习页的计时器 / 键盘监听（SPA 重渲染不会自动卸载） */
    if (window.__practiceTimer) { clearInterval(window.__practiceTimer); window.__practiceTimer = null; }
    if (window.__practiceKey) { document.removeEventListener('keydown', window.__practiceKey); window.__practiceKey = null; }

    const kp = d.kp, qs = d.qs;
    const state = qs.map(() => ({
      recorded: false, recording: false, revealed: false, busy: false, correct: null,
      picked: null, hint: 0, params: null, t0: Date.now()
    }));
    const recordsBy = {};        // 本次练习每道题的最新一次得分
    const wrongCache = {};       // qid -> wrong 记录
    let active = 0;

    const cardOf = i => document.querySelector('.practice-card[data-idx="' + i + '"]');
    const inputOf = i => { const c = cardOf(i); return c ? c.querySelector('.ans-input') : null; };
    const qNow = i => variantQ(qs[i], state[i].params);

    const answerOf = i => {
      const q = qs[i], st = state[i];
      if (q.type === 'choice') return st.picked == null ? '' : 'ABCDEF'[st.picked];
      const el = inputOf(i);
      return el ? String(el.value || '').trim() : '';
    };

    const updateStats = () => {
      const answered = Object.keys(recordsBy).length;
      const right = Object.keys(recordsBy).filter(k => recordsBy[k] >= 0.5).length;
      const a = document.getElementById('practice-answered');
      const c = document.getElementById('practice-correct');
      if (a) a.textContent = answered + ' / ' + qs.length;
      if (c) c.textContent = String(right);
    };

    const updateMastery = m => {
      if (!m) return;
      const lv = Math.max(0, Math.min(4, m.level || 0));
      const name = document.getElementById('practice-level-name');
      const fill = document.getElementById('practice-level-fill');
      const at = document.getElementById('practice-kp-attempts');
      const co = document.getElementById('practice-kp-correct');
      if (name) name.textContent = LEVEL_NAME[lv];
      if (fill) fill.style.width = Math.round(lv / 4 * 100) + '%';
      if (at) at.textContent = String(m.attempts || 0);
      if (co) co.textContent = String(m.correct || 0);
    };

    const paintWrong = (i, w) => {
      const box = document.getElementById('wrong-' + i);
      if (!box) return;
      if (!w) { box.innerHTML = ''; return; }
      wrongCache[qs[i].id] = w;
      const n = Math.max(1, w.wrongCount || 1);
      const st = Math.min(3, w.streak || 0);
      const done = w.status === 'mastered';
      box.innerHTML = '<div class="wrong-badge' + (done ? ' done' : '') + '">' + ui.icon('target') +
        ' 错题第 ' + n + ' 次重练 · 三连对 ' + st + '/3' + (done ? ' · 已掌握 ✓' : '') + '</div>';
    };

    const renderFeedback = (i, cls, html) => {
      const fb = document.getElementById('fb-' + i);
      if (!fb) return;
      fb.innerHTML = '<div class="feedback ' + cls + '">' + html + '</div>';
      tex.fitFormulas(fb);
    };

    // 「下一题」默认不可点，本题记录成功后才亮起，避免空跳
    const setNext = (i, on) => {
      const b = document.querySelector('[data-next="' + i + '"]');
      if (!b) return;
      b.disabled = !on;
      b.classList.toggle('is-ready', !!on);
    };

    const persist = async (i, score, answerText) => {
      const st = state[i];
      if (st.recorded || st.recording) return null;
      st.recording = true;
      const q = qs[i];
      let res;
      try {
        res = await learn.recordAttempt({
          q: q, kp: kp, kpId: kp.id, courseId: kp.courseId,
          score: Number(score) || 0,
          answer: answerText == null ? answerOf(i) : answerText,
          source: 'practice',
          durationMs: Math.max(0, Math.min(30 * 60000, Date.now() - st.t0))
        });
      } catch (e) {
        st.recording = false;
        ui.toast('记录失败：' + (e.message || '未知错误'), 'bad');
        return null;
      }
      st.recording = false;
      st.recorded = true; st.answered = true; st.correct = score >= 0.5;
      recordsBy[i] = score;
      setNext(i, true);
      updateStats();
      if (res && res.mastery) updateMastery(res.mastery);
      if (res && res.wrong) paintWrong(i, res.wrong);
      else if (score < 0.5) {
        try { const w = await learn.getWrong(q.id); if (w) paintWrong(i, w); } catch (e) { }
      }
      return res;
    };

    const markChoiceResult = (i, q, mine) => {
      const want = choiceLetter(q);
      const card = cardOf(i);
      if (card) card.querySelectorAll('.opt').forEach(b => {
        const k = +b.dataset.k;
        b.classList.toggle('right', 'ABCDEF'[k] === want);
        b.classList.toggle('wrong', 'ABCDEF'[k] === mine && mine !== want);
        b.classList.remove('on');
      });
    };

    const showHint = i => {
      const q = qNow(i), st = state[i];
      const hints = q.hints || [];
      if (!hints.length) return ui.toast('这道题没有提示，先自己想想～');
      if (st.hint >= hints.length) return ui.toast('提示已经全部展示啦，试着动笔算一算。');
      const box = document.getElementById('hints-' + i);
      if (!box) return;
      const h = hints[st.hint]; st.hint++;
      box.insertAdjacentHTML('beforeend', '<div class="hint"><span class="hint-no">提示 ' + st.hint + '</span>' +
        '<div class="hint-text">' + tex.richSafe(scrub(h)) + '</div></div>');
      tex.fitFormulas(box);
    };

    const scrollTo = i => {
      const card = cardOf(i);
      if (!card) return;
      setActive(i);
      card.scrollIntoView({ behavior: 'smooth', block: 'start' });
      try { card.focus({ preventScroll: true }); } catch (e) { card.focus(); }
    };
    const nextUnanswered = from => {
      for (let step = 1; step <= qs.length; step++) {
        const j = (from + step) % qs.length;
        if (!recordsBy[j] && !state[j].recorded) return j;
      }
      return -1;
    };
    const setActive = i => {
      active = Math.max(0, Math.min(qs.length - 1, i));
      document.querySelectorAll('.practice-card').forEach(c => c.classList.toggle('key-active', +c.dataset.idx === active));
    };

    const pickOption = (i, k) => {
      const q = qs[i], st = state[i];
      if (q.type !== 'choice' || st.recorded || st.busy) return;
      if (k < 0 || k >= (q.options || []).length) return;
      st.picked = k;
      const card = cardOf(i);
      if (card) card.querySelectorAll('.opt').forEach(b => b.classList.toggle('on', +b.dataset.k === k));
      setActive(i);
    };

    const renderOpenPanel = (i, mine) => {
      const st = state[i], q = qNow(i);
      const fb = document.getElementById('fb-' + i);
      if (!fb) return;
      st.revealed = true;
      const card = cardOf(i);
      if (card) { const sub = card.querySelector('[data-submit="' + i + '"]'); if (sub) sub.disabled = true; }
      const input = inputOf(i);
      if (input) input.readOnly = true;
      fb.innerHTML = '<div class="feedback open-eval">' +
        '<div class="fb-head"><span class="fb-ic">' + ui.icon('edit') + '</span><b>对照答案，给自己打分</b>' +
          '<span class="tag sub">0 / 0.5 / 1</span></div>' +
        '<p class="fb-note">诚实打分，错题本和掌握度都靠它。</p>' +
        answerBlock(q) +
        '<div class="practice-self-btns" id="self-btns-' + i + '">' +
          '<button type="button" class="hs-btn hs-btn-md hs-btn-secondary" data-self="1" data-i="' + i + '">答对了 · 满分</button>' +
          '<button type="button" class="hs-btn hs-btn-md hs-btn-secondary" data-self="0.5" data-i="' + i + '">答对一半 · 半分</button>' +
          '<button type="button" class="hs-btn hs-btn-md hs-btn-secondary" data-self="0" data-i="' + i + '">没答对 · 0 分</button>' +
          (ai.state.enabled && mine ? '<button type="button" class="hs-btn hs-btn-md hs-btn-soft" data-aigrade="' + i + '">' + ui.icon('sparkles') + ' 汐 · 伴学笔记点评</button>' : '') +
        '</div>' +
        '<div class="mini practice-self-note" id="self-note-' + i + '">' +
          (!mine ? '这题空着交的，可以先看答案，再按 0 分记录。' : '') + '</div>' +
        '</div>';
      tex.fitFormulas(fb);

      fb.querySelectorAll('[data-self]').forEach(bb => {
        bb.onclick = async () => {
          if (state[i].recorded) return;
          bb.disabled = true;
          const sc = Number(bb.dataset.self) || 0;
          fb.querySelectorAll('[data-self]').forEach(b => {
            b.classList.toggle('hs-btn-primary', b === bb);
            b.classList.toggle('hs-btn-secondary', b !== bb);
          });
          const res = await persist(i, sc, mine);
          if (!res) { bb.disabled = false; return; }
          fb.querySelectorAll('[data-self],[data-aigrade]').forEach(b => { b.disabled = true; });
          const note = document.getElementById('self-note-' + i);
          if (note) note.innerHTML = '已记录自评：<b>' + esc(bb.textContent) + '</b>。' +
            (sc < 0.5 ? '没关系，这道题已进错题本，之后再练。' : '掌握度已更新。');
          const stEl = document.getElementById('st-' + i);
          if (stEl) { stEl.textContent = sc >= 0.5 ? '✓' : '✗'; stEl.dataset.state = sc >= 0.5 ? 'ok' : 'bad'; }
        };
      });

      const ag = fb.querySelector('[data-aigrade]');
      if (ag) ag.onclick = async () => {
        if (state[i].recorded) return;
        ag.disabled = true;
        const note = document.getElementById('self-note-' + i);
        if (note) note.textContent = '汐 · 伴学笔记正在看你的解答…';
        try {
          const r = await ingest.gradeOpen(q, mine);
          const res = await persist(i, r.score, mine);
          if (!res) { ag.disabled = false; return; }
          fb.querySelectorAll('[data-self],[data-aigrade]').forEach(b => { b.disabled = true; });
          const n = document.getElementById('self-note-' + i);
          if (n) n.innerHTML = '<b>思路点评：' + (r.score === 1 ? '答对了' : r.score === 0.5 ? '部分正确' : '需要重做') + '</b>' +
            (r.hit.length ? '<div>答到的点：' + r.hit.map(esc).join('；') + '</div>' : '') +
            (r.miss.length ? '<div>漏掉的点：' + r.miss.map(esc).join('；') + '</div>' : '') +
            (r.feedback ? '<div>' + esc(r.feedback) + '</div>' : '');
          const stEl = document.getElementById('st-' + i);
          if (stEl) { stEl.textContent = r.score >= 0.5 ? '✓' : '✗'; stEl.dataset.state = r.score >= 0.5 ? 'ok' : 'bad'; }
        } catch (e) {
          ag.disabled = false;
          if (note) note.textContent = '点评失败：' + e.message;
        }
      };
    };

    const submit = async i => {
      const st = state[i];
      if (st.recorded || st.busy) return;
      const q = qNow(i);
      if (q.type === 'open') { renderOpenPanel(i, answerOf(i)); return; }
      if (q.type === 'choice' && st.picked == null) return ui.toast('先选一个选项，再提交。');
      if (q.type === 'fill' && !answerOf(i)) return ui.toast('先填一个答案，再提交。');
      st.busy = true;
      const card = cardOf(i);
      const sub = card ? card.querySelector('[data-submit="' + i + '"]') : null;
      if (sub) sub.disabled = true;
      try {
        if (q.type === 'choice') {
          const mine = 'ABCDEF'[st.picked];
          const ok = choiceLetter(q) === mine;
          markChoiceResult(i, q, mine);
          const res = await persist(i, ok ? 1 : 0, mine);
          if (!res) { if (sub) sub.disabled = false; return; }
          renderFeedback(i, ok ? 'ok' : 'bad',
            '<div class="fb-head"><span class="fb-ic">' + ui.icon(ok ? 'check' : 'x') + '</span><b>' + (ok ? '答对啦' : '这次没对，没关系') + '</b>' +
              '<span class="tag ' + (ok ? 'ok' : 'warn') + '">' + (ok ? '答对' : '再看一遍') + '</span></div>' +
            (ok ? '<p class="fb-note">这题掌握得不错，保持这个手感。</p>' :
              '<p class="fb-note">这里刚接触确实容易绕晕，我们拆开一步步看。</p>' +
              '<p class="fb-note">你选的是 <b>' + esc(mine) + '</b>，正确答案是 <b>' + esc(choiceLetter(q) || '见解析') + '</b>。</p>') +
            answerBlock(q));
          const stEl = document.getElementById('st-' + i);
          if (stEl) { stEl.textContent = ok ? '✓' : '✗'; stEl.dataset.state = ok ? 'ok' : 'bad'; }
        } else {
          const mine = answerOf(i);
          const ok = judgeFill(q, mine);
          const res = await persist(i, ok ? 1 : 0, mine);
          if (!res) { if (sub) sub.disabled = false; return; }
          const input = inputOf(i);
          if (input) input.readOnly = true;
          renderFeedback(i, ok ? 'ok' : 'bad',
            '<div class="fb-head"><span class="fb-ic">' + ui.icon(ok ? 'check' : 'x') + '</span><b>' + (ok ? '答对啦' : '这次没对，没关系') + '</b>' +
              '<span class="tag ' + (ok ? 'ok' : 'warn') + '">' + (ok ? '答对' : '再看一遍') + '</span></div>' +
            (ok ? '<p class="fb-note">这题掌握得不错，保持这个手感。</p>' :
              '<p class="fb-note">这里刚接触确实容易绕晕，我们拆开一步步看。</p>' +
              '<p class="fb-note">你的答案：<b>' + esc(mine) + '</b>，参考答案：<b>' + esc(q.answer || '见解析') + '</b>。</p>') +
            answerBlock(q));
          const stEl = document.getElementById('st-' + i);
          if (stEl) { stEl.textContent = ok ? '✓' : '✗'; stEl.dataset.state = ok ? 'ok' : 'bad'; }
        }
      } finally { st.busy = false; }
    };

    /* ---------- 事件：选项 / 提示 / 提交 / 错题 / 变式 ---------- */
    document.querySelectorAll('.practice-card').forEach(card => {
      const i = +card.dataset.idx;
      card.addEventListener('pointerdown', () => setActive(i));
      card.addEventListener('focusin', () => setActive(i));
    });
    setActive(0);

    document.querySelectorAll('.practice-card .opt').forEach(btn => {
      btn.onclick = () => pickOption(+btn.dataset.q, +btn.dataset.k);
    });
    document.querySelectorAll('[data-hint]').forEach(b => {
      b.onclick = () => { setActive(+b.dataset.hint); showHint(+b.dataset.hint); };
    });
    document.querySelectorAll('[data-submit]').forEach(b => {
      b.onclick = () => submit(+b.dataset.submit);
    });
    document.querySelectorAll('[data-next]').forEach(b => {
      b.onclick = () => {
        const n = nextUnanswered(+b.dataset.next);
        if (n >= 0) scrollTo(n);
        else ui.toast('后面没有未答的题啦');
      };
    });
    document.querySelectorAll('.ans-input').forEach(inp => {
      const i = +inp.dataset.q;
      inp.addEventListener('keydown', e => {
        if (e.key !== 'Enter') return;
        if (qs[i].type === 'open' && !(e.ctrlKey || e.metaKey)) return;
        e.preventDefault();
        submit(i);
      });
      inp.addEventListener('focus', () => setActive(i));
    });
    document.querySelectorAll('[data-addwrong]').forEach(b => {
      b.onclick = async () => {
        const i = +b.dataset.addwrong;
        const q = qNow(i);
        try {
          const prev = await learn.getWrong(q.id);
          if (prev) { paintWrong(i, prev); ui.toast('这道题已经在错题本里啦'); return; }
          const w = await learn.upsertWrong(q, kp, answerOf(i));
          paintWrong(i, w);
          ui.toast('已加入错题本，随时可以专门重练', 'ok');
        } catch (e) { ui.toast('加入错题本失败：' + e.message, 'bad'); }
      };
    });
    document.querySelectorAll('[data-reroll]').forEach(b => {
      b.onclick = () => {
        const i = +b.dataset.reroll, q = qs[i], st = state[i];
        if (!q.variants || st.busy || st.recording) return;
        const p = pickParams(q.variants, st.params);
        st.params = p; st.recorded = false; st.revealed = false; st.busy = false;
        st.picked = null; st.hint = 0; st.correct = null; st.t0 = Date.now();
        setNext(i, false);
        const qv = variantQ(q, p);
        const card = cardOf(i);
        if (!card) return;
        const stem = card.querySelector('.q-stem');
        if (stem) stem.innerHTML = tex.richSafe(qv.stem);
        card.querySelectorAll('.opt').forEach((op, k) => {
          op.classList.remove('on', 'right', 'wrong');
          const last = op.querySelector('span:last-child');
          if (last) last.innerHTML = tex.richSafe(qv.options[k] || '');
        });
        const input = inputOf(i);
        if (input) { input.value = ''; input.readOnly = false; }
        const hints = card.querySelector('.hints');
        if (hints) hints.innerHTML = '';
        const sub = card.querySelector('[data-submit="' + i + '"]');
        if (sub) sub.disabled = false;
        const stEl = document.getElementById('st-' + i);
        if (stEl) { stEl.textContent = ''; delete stEl.dataset.state; }
        const ask = card.querySelector('.ask-btn');
        if (ask) ask.dataset.askContext = askContext(qv);
        const fb = document.getElementById('fb-' + i);
        if (fb) fb.innerHTML = '<div class="mini">已换了一组数字，重新作答一次吧。</div>';
        tex.fitFormulas(card);
      };
    });

    const more = document.getElementById('more-q');
    if (more) more.onclick = async () => {
      more.disabled = true; ui.toast('汐正在再出 5 题…');
      try {
        const s = await store.settings();
        await ingest.genQuestions(kp, 5, false, s.promptProfile);
        ui.toast('出好了', 'ok'); MLS.app.render();
      } catch (e) {
        more.disabled = false;
        ui.noticeBox('这次没出出来：' + esc(e.message));
      }
    };

    /* ---------- 计时 / 错题标记 / 键盘流 ---------- */
    const t0 = Date.now();
    const tick = () => {
      const el = document.getElementById('practice-clock');
      if (!el) { clearInterval(window.__practiceTimer); window.__practiceTimer = null; return; }
      el.textContent = fmtClock((Date.now() - t0) / 1000);
    };
    tick();
    window.__practiceTimer = setInterval(tick, 1000);

    qs.forEach((q, i) => {
      learn.getWrong(q.id).then(w => { if (w) paintWrong(i, w); }).catch(() => { });
    });

    const onKey = e => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      const r = MLS.app && MLS.app.route ? MLS.app.route() : null;
      if (!r || r.name !== 'practice' || r.id !== kpId) return;
      if (document.body.classList.contains('as-open')) return;
      const mask = document.getElementById('modal-mask');
      if (mask && !mask.classList.contains('hidden')) return;
      const t = e.target || {};
      const tag = String(t.tagName || '').toLowerCase();
      const typing = tag === 'input' || tag === 'textarea' || tag === 'select' || t.isContentEditable;
      if (typing) return;
      const onControl = tag === 'button' || tag === 'a' || tag === 'summary' || (t.closest && t.closest('button,a,summary'));
      // 按钮/链接上的 Enter、Space 交给浏览器原生点击；选项按钮上的 Enter 直接提交
      if (onControl && e.key === 'Enter') {
        const opt = t.closest && t.closest('.opt');
        if (opt) { e.preventDefault(); submit(active); return; }
        return;
      }
      if (onControl && e.key === ' ') return;

      const q = qNow(active), st = state[active];
      if (e.key === 'Enter') {
        e.preventDefault();
        if (st.recorded) { const n = nextUnanswered(active); if (n >= 0) scrollTo(n); else ui.toast('后面没有未答的题啦'); return; }
        if (st.revealed) { scrollTo(active); return; }
        if (q.type === 'choice' && st.picked == null) { ui.toast('按 1–4 或 A–D 选一个选项，再按 Enter。'); return; }
        submit(active);
        return;
      }
      if (e.key === 'h' || e.key === 'H') { e.preventDefault(); showHint(active); return; }
      if (e.key === ' ') {
        const n = nextUnanswered(active);
        if (st.recorded && n >= 0) { e.preventDefault(); scrollTo(n); }
        return;
      }
      if (q.type !== 'choice') return;
      let k = -1;
      if (/^[1-9]$/.test(e.key)) k = +e.key - 1;
      else if (/^[a-fA-F]$/.test(e.key)) k = e.key.toUpperCase().charCodeAt(0) - 65;
      if (k >= 0) {
        e.preventDefault();
        pickOption(active, k);
      }
    };
    window.__practiceKey = onKey;
    document.addEventListener('keydown', onKey);
  };
})();
