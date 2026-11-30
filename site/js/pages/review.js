/* pages/review.js —— 今日 10 分钟抗遗忘复习流（#/review）
   把到期错题 / 到期知识点 / 到期单词卡混成一条连续队列，像刷短视频一样一张接一张。
   每张处理完立即写库，中途退出不会丢；刷新后重新计算 due 即可。
   支持：
   - #/review?kp=<kpId>    指定一个知识点插到最前（未到期也复习）
   - #/review?wrong=<qid>  指定一道错题插到最前（错题本【重做这题】用）
   - 空格 翻卡 / 看答案 / 下一张，1 2 3 选择，← 跳过
   - 移动端左右滑动：左滑=忘记/全忘了/不会，右滑=认识/秒懂/做对了 */
(function () {
  const MLS = window.MLS;
  const { esc } = MLS.util;
  const ui = MLS.ui, store = MLS.store, tex = MLS.tex, learn = MLS.learn;

  const TYPE_NAME = { choice: '选择', fill: '填空', open: '简答' };
  const CARD_SECONDS = 35;

  // 学习链路页面样式（index.html 未引入，这里按需加载一次）
  (function ensureCss() {
    if (document.querySelector('link[data-mls-page-css="learn"]')) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'css/v9/p-learn.css';
    link.setAttribute('data-mls-page-css', 'learn');
    document.head.appendChild(link);
  })();

  let activeCleanup = null;
  let mountSeq = 0;

  function choiceLetter(ans) {
    const m = String(ans == null ? '' : ans).trim().match(/^[A-Fa-f]/);
    return m ? m[0].toUpperCase() : '';
  }
  function classify(score) {
    return score >= 0.9 ? 'good' : score >= 0.45 ? 'fuzzy' : 'forgot';
  }
  function freshStats() {
    return { good: 0, fuzzy: 0, forgot: 0, killed: 0, skipped: 0 };
  }
  function gradeBtn(grade, label, sub, tone, num) {
    return '<button type="button" class="hs-btn rv-grade ' + tone + '" data-act="grade" data-grade="' + grade + '">' +
      '<span class="rv-num">' + num + '</span><b>' + esc(label) + '</b><small>' + esc(sub) + '</small></button>';
  }
  function feedbackSlot() {
    return '<div class="rv-feedback" id="rv-feedback" hidden aria-live="polite"></div>';
  }
  function renderFormula(s) {
    const str = String(s == null ? '' : s);
    if (!str.trim()) return '';
    if (/\$/.test(str)) return '<div class="rv-formula">' + tex.richSafe(str) + '</div>';
    if (tex.katexRatio(str) > 0.18) return '<div class="rv-formula">' + tex.latexToProse(str) + '</div>';
    return '<div class="katex-block">' + tex.tex(str, true) + '</div>';
  }
  function renderSteps(steps) {
    const arr = Array.isArray(steps) ? steps : [];
    if (!arr.length) return '';
    return '<ol class="rv-steps">' + arr.map(s => {
      if (typeof s === 'string') return '<li>' + tex.richSafe(s) + '</li>';
      return '<li>' +
        (s && s.do ? '<div class="rv-step-do">' + tex.richSafe(s.do) + '</div>' : '') +
        (s && s.math ? '<div class="rv-step-math">' + renderFormula(s.math) + '</div>' : '') +
        (s && s.why ? '<div class="rv-step-why">为什么：' + tex.richSafe(s.why) + '</div>' : '') +
        '</li>';
    }).join('') + '</ol>';
  }
  function askBtn(kp, context, label, qid) {
    const ctx = String(context == null ? '' : context).replace(/\s+/g, ' ').slice(0, 1400);
    return '<button type="button" class="ask-btn" data-ask="1" data-ask-kp="' + esc(kp && kp.id || '') + '"' +
      ' data-ask-name="' + esc(kp && kp.name || '') + '" data-ask-context="' + esc(ctx) + '"' +
      ' data-ask-q="' + esc(qid || '') + '" data-ask-title="今日复习">' + ui.icon('chat') + esc(label || '汐') + '</button>';
  }
  function dots(n) {
    let h = '<span class="rv-dots" aria-hidden="true">';
    for (let i = 0; i < 3; i++) h += '<span class="rv-dot' + (i < n ? ' on' : '') + '"></span>';
    return h + '</span>';
  }
  function answerText(snap) {
    const opts = Array.isArray(snap && snap.options) ? snap.options : [];
    const letter = choiceLetter(snap && snap.answer);
    if (letter && opts.length) {
      const i = 'ABCDEF'.indexOf(letter);
      if (i >= 0 && opts[i]) return '<span class="tag ok">' + letter + '</span> ' + tex.richSafe(opts[i]);
    }
    const a = String((snap && snap.answer) == null ? '' : snap.answer);
    return a ? tex.richSafe(a) : '<span class="mini">见解析</span>';
  }

  window.Pages = window.Pages || {};
  window.Pages.review = async function () {
    return '<div class="rv-page" id="rv-page">' +
      '<a class="back" href="#/">' + ui.icon('arrow-left') + '回首页</a>' +
      '<header class="rv-hero">' +
        '<div class="rv-hero-main">' +
          '<span class="rv-kicker">' + ui.icon('clock') + ' 抗遗忘复习</span>' +
          '<h1>今日复习</h1>' +
          '<div class="sub" id="rv-hero-sub">正在整理今天该复习的内容…</div>' +
        '</div>' +
        '<div class="rv-hero-stats">' +
          '<div class="rv-stat"><b id="rv-streak">—</b><span>连续打卡</span></div>' +
          '<div class="rv-stat"><b id="rv-today">—</b><span>今日目标</span></div>' +
          '<div class="rv-stat rv-stat-strong"><b id="rv-total">—</b><span>本次待复习</span></div>' +
        '</div>' +
      '</header>' +
      '<section class="rp-card rv-progress-card" aria-label="复习进度">' +
        '<div class="rv-progress-top">' +
          '<b id="rv-count">正在准备…</b>' +
          '<span class="mini" id="rv-remain"></span>' +
        '</div>' +
        '<div class="progress-track rv-progress" role="progressbar" aria-label="本次复习进度">' +
          '<div class="progress-fill" id="rv-progress-fill" style="width:0%"></div></div>' +
        '<div class="rv-goal-line"><span class="rv-goal-label">今日目标</span>' +
          '<div class="progress-track thin rv-goal-track"><div class="progress-fill" id="rv-goal-fill" style="width:0%"></div></div>' +
          '<span class="rv-goal-pct" id="rv-goal-pct">0%</span></div>' +
        '<div class="rv-key-hint" id="rv-key-hint">空格 翻卡 / 看答案 · 1 2 3 选择 · ← 跳过</div>' +
      '</section>' +
      '<div id="rv-stage" class="rv-stage" aria-live="polite">' +
        '<div class="rp-card rv-loading"><span class="dot-pulse"></span> 正在整理今天的复习…</div>' +
      '</div>' +
      '<div class="rv-foot mini">每张约 ' + CARD_SECONDS + ' 秒 · 随时退出都不会丢记录</div>' +
    '</div>';
  };

  window.Pages.review.mounted = async function (id, r) {
    if (activeCleanup) { try { activeCleanup(); } catch (e) { } activeCleanup = null; }
    const mySeq = ++mountSeq;
    const root = document.getElementById('rv-page');
    const stage = document.getElementById('rv-stage');
    if (!root || !stage) return;
    const query = (r && r.query) || new URLSearchParams();
    const forcedIds = {
      wrong: query.get('wrong') || '',
      kp: query.get('kp') || ''
    };

    let disposed = false;
    let advanceTimer = 0;
    const disposers = [];
    function alive() {
      return !disposed && mySeq === mountSeq && document.getElementById('rv-page') === root;
    }
    function dispose() {
      if (disposed) return;
      disposed = true;
      clearTimeout(advanceTimer);
      disposers.forEach(fn => { try { fn(); } catch (e) { } });
      if (activeCleanup === dispose) activeCleanup = null;
    }
    activeCleanup = dispose;
    const onHash = () => { if (MLS.app.route().name !== 'review') dispose(); };
    window.addEventListener('hashchange', onHash);
    disposers.push(() => window.removeEventListener('hashchange', onHash));

    let data = null;
    const session = {
      queue: [], index: 0, stats: freshStats(), answered: 0,
      todayCount: 0, goal: 10, streakDays: 0, todayActive: false,
      busy: false, awaiting: false, loading: false, free: false, forced: forcedIds
    };

    function currentItem() { return session.queue[session.index] || null; }

    async function fetchData() {
      const [due, today, streak, courses, kps, mastery, attempts] = await Promise.all([
        learn.dueReviews({ kpLimit: 30, wrongLimit: 20, cardLimit: 20 }),
        learn.todayStats(),
        learn.streakInfo(),
        store.courses(),
        store.all('kps'),
        store.allMastery(),
        store.allAttempts()
      ]);
      const courseById = {}, kpById = {}, masteryById = {};
      (courses || []).forEach(c => { courseById[c.id] = c; });
      (kps || []).forEach(k => { kpById[k.id] = k; });
      (mastery || []).forEach(m => { masteryById[m.kpId] = m; });
      const recentKpIds = [];
      const seen = {};
      (attempts || []).slice().sort((a, b) => (b.at || 0) - (a.at || 0)).forEach(a => {
        if (a && a.kpId && !seen[a.kpId] && kpById[a.kpId]) { seen[a.kpId] = 1; recentKpIds.push(a.kpId); }
      });
      return { due, today, streak, courses: courses || [], courseById, kps: kps || [], kpById, masteryById, attempts: attempts || [], recentKpIds };
    }

    function makeKpItem(kp, mastery, isFree, forced) {
      return {
        type: 'kp', key: 'kp:' + kp.id, kp: kp, mastery: mastery || null,
        free: !!isFree, forced: !!forced, done: false, shownAt: 0
      };
    }
    function makeWrongItem(w, kpById) {
      const kp = kpById[w.kpId] || { id: w.kpId, courseId: w.courseId, name: w.kpName || '错题' };
      return {
        type: 'wrong', key: 'wrong:' + w.id, wrong: w, kp: kp,
        revealed: false, picked: null, userAnswer: w.userAnswer || '', done: false, shownAt: 0
      };
    }
    function makeCardItem(c) {
      return { type: 'card', key: 'card:' + c.id, card: c, flipped: false, done: false, shownAt: 0 };
    }

    async function buildQueue(d, ids) {
      const forced = [];
      const forcedWrong = {}, forcedKp = {};
      if (ids.wrong) {
        const w = await learn.getWrong(ids.wrong);
        if (w) { forced.push(makeWrongItem(w, d.kpById)); forcedWrong[w.id] = 1; }
        else ui.toast('这道错题已经不在错题本里了，按到期内容开始复习', 'bad');
      }
      if (ids.kp) {
        const kp = d.kpById[ids.kp] || await store.get('kps', ids.kp);
        if (kp) {
          d.kpById[kp.id] = kp;
          forced.push(makeKpItem(kp, d.masteryById[kp.id], false, true));
          forcedKp[kp.id] = 1;
        } else {
          ui.toast('这个知识点不存在，按到期内容开始复习', 'bad');
        }
      }
      const buckets = [
        (d.due.wrongs || []).filter(w => !forcedWrong[w.id]).map(w => makeWrongItem(w, d.kpById)),
        (d.due.kps || []).filter(x => !forcedKp[x.kp.id]).map(x => makeKpItem(x.kp, x.mastery, false, false)),
        (d.due.cards || []).map(c => makeCardItem(c))
      ];
      const out = [];
      let turn = 0;
      while (buckets[0].length || buckets[1].length || buckets[2].length) {
        const b = buckets[turn % 3];
        turn++;
        if (b.length) out.push(b.shift());
      }
      return forced.concat(out);
    }

    function setText(id, text) {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    }
    function setWidth(id, pct) {
      const el = document.getElementById(id);
      if (el) el.style.width = Math.max(0, Math.min(100, pct || 0)) + '%';
    }
    function paintHeader() {
      if (!alive()) return;
      const total = session.queue.length;
      const idx = total ? Math.min(session.index + 1, total) : 0;
      const left = Math.max(0, total - session.index);
      setText('rv-streak', String(session.streakDays || 0));
      setText('rv-today', session.todayCount + '/' + session.goal);
      setText('rv-total', String(total));
      setText('rv-count', total ? '第 ' + idx + ' / ' + total + ' 张' : '第 0 / 0 张');
      setText('rv-remain', '剩余约 ' + Math.ceil(left * CARD_SECONDS / 60) + ' 分钟');
      setWidth('rv-progress-fill', total ? session.index / total * 100 : 0);
      const goalPct = session.goal ? Math.min(100, Math.round(session.todayCount / session.goal * 100)) : 0;
      setWidth('rv-goal-fill', goalPct);
      setText('rv-goal-pct', goalPct + '%');
      const sub = document.getElementById('rv-hero-sub');
      if (sub) {
        sub.textContent = total
          ? (session.free
            ? '自由复习：从最近练过的知识点里挑了 ' + total + ' 个。'
            : '这一轮有 ' + total + ' 张，错题、知识点和单词卡混着来。')
          : '今天没有必须复习的内容。';
      }
    }
    function setHint(text) { setText('rv-key-hint', text); }
    function fitSoon() {
      const run = () => { if (alive()) { try { tex.fitFormulas(stage); } catch (e) { } } };
      requestAnimationFrame(run);
      setTimeout(run, 120);
    }
    function scrollStage() {
      try {
        const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        const y = stage.getBoundingClientRect().top + window.scrollY - 76;
        window.scrollTo({ top: Math.max(0, y), behavior: reduce ? 'auto' : 'smooth' });
      } catch (e) { }
    }
    function setLoading(text) {
      stage.innerHTML = '<div class="rp-card rv-loading"><span class="dot-pulse"></span> ' + esc(text) + '</div>';
    }

    function renderKp(item) {
      const kp = item.kp;
      const m = item.mastery || { level: 0, attempts: 0 };
      const lv = Math.max(0, Math.min(4, m.level || 0));
      const course = data.courseById[kp.courseId];
      const one = (kp.content && kp.content.oneLine) || kp.summary || '';
      const page = kp.pages
        ? '原文 p' + kp.pages[0] + (kp.pages[1] != null && kp.pages[1] !== kp.pages[0] ? '–' + kp.pages[1] : '')
        : '';
      const ctx = [kp.name, one, String(kp.sourceText || '').slice(0, 1100)].filter(Boolean).join('\n');
      const typeTag = item.free
        ? '<span class="tag sub">自由复习</span>'
        : item.forced
          ? '<span class="tag blue">指定复习</span>'
          : '<span class="tag gold">' + ui.icon('clock') + ' 到期复习</span>';
      return '<article class="rp-card rv-card rv-card-kp">' +
        '<div class="rv-card-head"><div class="rv-meta">' +
          '<span class="tag purple">' + ui.icon('brain') + ' 知识点</span>' + typeTag +
          (course ? '<span class="tag sub">' + esc(course.title) + '</span>' : '') +
          (page ? '<span class="tag sub">' + esc(page) + '</span>' : '') +
        '</div></div>' +
        '<h2 class="rv-title">' + esc(kp.name) + '</h2>' +
        '<div class="rv-summary">' + (one ? tex.richSafe(one) : '<span class="mini">这个知识点还没有一句话总结，可以先看完整讲解。</span>') + '</div>' +
        '<div class="rv-mastery">' +
          '<span class="tag ' + (lv >= 3 ? 'ok' : lv >= 1 ? 'blue' : 'sub') + '">掌握度 · ' + esc(learn.masteryLevelName(lv)) + '</span>' +
          '<div class="progress-track thin rv-mastery-track"><div class="progress-fill" style="width:' + (lv / 4 * 100) + '%"></div></div>' +
          '<span class="rv-meta-note">练过 ' + (m.attempts || 0) + ' 次</span>' +
        '</div>' +
        '<div class="rv-card-tools">' +
          '<a class="hs-btn hs-btn-sm hs-btn-secondary" href="#/kp/' + encodeURIComponent(kp.id) + '">' + ui.icon('book-open') + ' 先看讲解</a>' +
          askBtn(kp, ctx, '问汐') +
        '</div>' +
        '<div class="rv-ask-line">这张卡记得怎么样？凭第一反应选一个就好。</div>' +
        '<div class="rv-actions">' +
          gradeBtn(1, '秒懂', '记得很牢', 'easy', 1) +
          gradeBtn(0.7, '有点犹豫', '想了一会儿', 'fuzzy', 2) +
          gradeBtn(0, '全忘了', '像第一次见', 'forgot', 3) +
        '</div>' +
        '<div class="rv-skiprow"><button type="button" class="hs-btn hs-btn-sm hs-btn-ghost" data-act="skip">跳过这张 <span class="rv-key">←</span></button>' +
          '<span class="rv-kbd-hint">数字键 1 / 2 / 3</span></div>' +
        feedbackSlot() +
      '</article>';
    }

    function wrongOptionsHtml(item) {
      const snap = item.wrong.snapshot || {};
      const opts = Array.isArray(snap.options) ? snap.options : [];
      if (!opts.length) {
        if (snap.type === 'fill') {
          return '<div class="rv-input-wrap"><input type="text" class="rv-input" data-act="answer" value="' +
            esc(item.userAnswer || '') + '" placeholder="写下你的答案（心里算完也可以直接看答案）"></div>';
        }
        return '<div class="rv-input-wrap"><textarea rows="3" class="rv-input" data-act="answer" placeholder="写下思路或答案，方便对照">' +
          esc(item.userAnswer || '') + '</textarea></div>';
      }
      const letter = choiceLetter(snap.answer);
      return '<div class="rv-opts">' + opts.map((o, k) => {
        const L = 'ABCDEF'[k] || String(k + 1);
        const isRight = item.revealed && letter && L === letter;
        const isMine = item.revealed && !isRight && (item.picked === k || String(item.userAnswer || '').toUpperCase() === L);
        const cls = item.revealed ? (isRight ? ' correct' : isMine ? ' wrong' : '') : (item.picked === k ? ' on' : '');
        return '<button type="button" class="rv-opt' + cls + '" data-act="pick" data-k="' + k + '"' + (item.revealed ? ' disabled' : '') + '>' +
          '<span class="k">' + L + '</span><span class="rv-opt-text">' + tex.richSafe(o) + '</span></button>';
      }).join('') + '</div>';
    }

    function wrongAnswerHtml(item) {
      const snap = item.wrong.snapshot || {};
      const kp = item.kp;
      let h = '<div class="rv-compare">' +
        '<div class="rv-compare-box is-mine"><b>我的作答</b>' +
          '<div class="rv-my-answer">' + (item.userAnswer ? esc(item.userAnswer) : '<span class="mini">没有填写，心里做过也算</span>') + '</div></div>' +
        '<div class="rv-compare-box is-right"><b>正确答案</b>' +
          '<div class="rv-answer-main">' + answerText(snap) + '</div></div>' +
        '</div>';
      if (snap.explain) h += '<div class="rv-answer-label">解析</div><div class="rv-explain">' + tex.richSafe(snap.explain) + '</div>';
      if (snap.steps && snap.steps.length) h += renderSteps(snap.steps);
      const ctx = ['题目：' + (snap.stem || ''), '我的答案：' + (item.userAnswer || '（未填）'), '正确答案：' + (snap.answer || ''), '解析：' + (snap.explain || '')].join('\n');
      h += '<div class="rv-answer-tools">' + askBtn(kp, ctx, '问汐', snap.id) +
        (kp && kp.id ? '<a class="hs-btn hs-btn-sm hs-btn-secondary" href="#/kp/' + encodeURIComponent(kp.id) + '">回知识点</a>' : '') + '</div>';
      return h;
    }

    function renderWrong(item) {
      const w = item.wrong;
      const snap = w.snapshot || {};
      const kp = item.kp || {};
      const mastered = (w.status || 'open') === 'mastered';
      const streak = Math.max(0, Math.min(3, w.streak || 0));
      const type = TYPE_NAME[snap.type] || '题目';
      const reason = String(w.reason || '').trim();
      let h = '<article class="rp-card rv-card rv-card-wrong' + (mastered ? ' is-mastered' : '') + '">';
      h += '<div class="rv-card-head"><div class="rv-meta">' +
        '<span class="tag warn">' + ui.icon('target') + ' 错题</span>' +
        '<span class="tag sub">' + type + '</span>' +
        (reason ? '<span class="tag purple">错因 · ' + esc(reason) + '</span>' : '') +
        '<span class="tag sub">错过 ' + Math.max(1, w.wrongCount || 1) + ' 次</span>' +
        (kp && kp.name ? '<a class="tag sub rv-kp-tag" href="#/kp/' + encodeURIComponent(kp.id) + '">' + esc(kp.name) + '</a>' : '') +
        '</div></div>';
      if (mastered) {
        h += '<div class="rv-killed">' + ui.icon('sparkles') +
          '<div><b>已斩杀</b><span>这道题连续答对 3 次，今天只是再确认一下。</span></div></div>';
      }
      if (!snap.stem) {
        h += '<div class="rv-summary mini">这道错题缺少原题快照（可能来自旧数据），可以直接标记为已掌握，或者跳过。</div>' +
          '<div class="rv-actions rv-actions-2">' +
            '<button type="button" class="hs-btn hs-btn-lg hs-btn-primary" data-act="killwrong">直接标记已掌握</button>' +
            '<button type="button" class="hs-btn hs-btn-lg hs-btn-secondary" data-act="skip">跳过这张</button>' +
          '</div>' + feedbackSlot() + '</article>';
        return h;
      }
      h += '<div class="rv-q-stem">' + tex.richSafe(snap.stem) + '</div>';
      h += wrongOptionsHtml(item);
      h += '<div class="rv-reveal-row"' + (item.revealed ? ' hidden' : '') + '>' +
        '<button type="button" class="hs-btn hs-btn-lg hs-btn-primary" data-act="reveal">' + ui.icon('check') + ' 看答案</button>' +
        '<span class="rv-reveal-note">先在心里做一遍，再对答案</span></div>';
      h += '<div class="rv-answer"' + (item.revealed ? '' : ' hidden') + '>' + wrongAnswerHtml(item) + '</div>';
      h += '<div class="rv-actions"' + (item.revealed ? '' : ' hidden') + '>' +
        gradeBtn(1, '这次做对了', '+1 连击', 'easy', 1) +
        gradeBtn(0, '还是不会', '留在错题本', 'forgot', 2) +
        '<button type="button" class="hs-btn rv-grade skip" data-act="skip"><span class="rv-num">3</span><b>下次再说</b><small>不记分</small></button>' +
        '</div>';
      h += '<div class="rv-skiprow">' +
        '<span class="rv-streak">' + dots(streak) + '<span class="rv-streak-text">三连对 ' + streak + '/3 · 每次间隔至少 1 天</span></span>' +
        '<span class="rv-kbd-hint">' + (item.revealed ? '1 做对 · 2 不会 · 3 下次' : '空格 看答案') + '</span></div>';
      h += feedbackSlot() + '</article>';
      return h;
    }

    function renderWord(item) {
      const c = item.card;
      const course = data.courseById[c.courseId];
      const kp = c.kpId ? data.kpById[c.kpId] : null;
      const flipped = !!item.flipped;
      const front = '<div class="rv-word-front">' +
        '<div class="rv-word">' + esc(c.word) + '</div>' +
        (c.phonetic ? '<div class="rv-phonetic">' + esc(c.phonetic) + '</div>' : '') +
        '<button type="button" class="hs-btn hs-btn-sm hs-btn-secondary rv-speak" data-act="speak">' + ui.icon('speaker') + ' 发音</button>' +
        '<div class="rv-flip-tip">先在心里回想意思，点击卡片或按空格翻面</div>' +
        '</div>';
      const back = '<div class="rv-word-back">' +
        '<div class="rv-word rv-word-sm">' + esc(c.word) + '</div>' +
        (c.pos ? '<div><span class="tag sub">' + esc(c.pos) + '</span></div>' : '') +
        '<div class="rv-word-meaning">' + (c.meaning ? tex.richSafe(c.meaning) : '<span class="mini">这张卡还没有释义。</span>') + '</div>' +
        (c.example ? '<div class="rv-word-example"><div>' + tex.richSafe(c.example) + '</div>' +
          (c.exampleZh ? '<div class="rv-word-example-zh">' + tex.richSafe(c.exampleZh) + '</div>' : '') + '</div>' : '') +
        (c.mnemonic ? '<div class="rv-word-mnemonic"><span class="tag gold">助记</span> ' + tex.richSafe(c.mnemonic) + '</div>' : '') +
        (kp ? '<div class="rv-word-source">来自知识点：<a href="#/kp/' + encodeURIComponent(kp.id) + '">' + esc(kp.name) + '</a></div>' : '') +
        '</div>';
      return '<article class="rp-card rv-card rv-card-word">' +
        '<div class="rv-card-head"><div class="rv-meta">' +
          '<span class="tag tone-en">' + ui.icon('cards') + ' 单词卡</span>' +
          (course ? '<span class="tag sub">' + esc(course.title) + '</span>' : '') +
          (c.reps ? '<span class="tag sub">复习过 ' + c.reps + ' 次</span>' : '<span class="tag sub">第一次见</span>') +
        '</div></div>' +
        '<div class="rv-flip-surface' + (flipped ? ' back' : '') + '" data-act="flip" role="button" tabindex="0" aria-label="' + (flipped ? '翻回正面' : '翻到背面') + '">' +
          (flipped ? back : front) + '</div>' +
        '<div class="rv-actions">' +
          gradeBtn(0, '忘记', '再见一面', 'forgot', 1) +
          gradeBtn(1, '模糊', '有点印象', 'fuzzy', 2) +
          gradeBtn(2, '认识', '记得清楚', 'easy', 3) +
        '</div>' +
        '<div class="rv-skiprow"><button type="button" class="hs-btn hs-btn-sm hs-btn-ghost" data-act="skip">跳过这张 <span class="rv-key">←</span></button>' +
          '<span class="rv-kbd-hint">空格 翻卡 · 数字键选择</span></div>' +
        feedbackSlot() +
      '</article>';
    }

    function paintCard() {
      if (!alive()) return;
      const item = currentItem();
      if (!item) { paintEnd(); return; }
      if (!item.shownAt) item.shownAt = Date.now();
      session.busy = false;
      session.awaiting = false;
      let html = '';
      if (item.type === 'kp') html = renderKp(item);
      else if (item.type === 'wrong') html = renderWrong(item);
      else html = renderWord(item);
      stage.innerHTML = html;
      if (item.type === 'kp') setHint('1 秒懂 · 2 有点犹豫 · 3 全忘了 · ← 跳过');
      else if (item.type === 'wrong') setHint(item.revealed ? '1 做对 · 2 不会 · 3 下次 · ← 跳过' : '空格 看答案 · ← 跳过');
      else setHint('空格 翻卡 · 1 忘记 · 2 模糊 · 3 认识 · ← 跳过');
      fitSoon();
    }

    function paintZero() {
      if (!alive()) return;
      session.busy = false;
      session.awaiting = false;
      setHint('今天可以休息一下');
      stage.innerHTML = '<div class="rp-card rv-zero">' +
        '<div class="rv-zero-icon">' + ui.icon('moon') + '</div>' +
        '<h1>今天没有必须复习的内容</h1>' +
        '<p class="rv-zero-copy">想多学一点也可以——从最近练过的知识点里挑 5 个，轻轻过一遍，不记分也不会有压力。</p>' +
        '<div class="row rv-zero-actions">' +
          '<button type="button" class="hs-btn hs-btn-lg hs-btn-primary" data-act="free">' + ui.icon('refresh') + ' 自由复习</button>' +
          '<a class="hs-btn hs-btn-lg hs-btn-secondary" href="#/shelf">' + ui.icon('book-open') + ' 去我的课程</a>' +
        '</div>' +
        '<div class="rv-zero-note">复习计划会按 1 / 3 / 7 / 14 天自动安排。今天休息也完全没问题。</div>' +
        '</div>';
      fitSoon();
    }

    function encourage() {
      const s = session.stats;
      if (!session.answered) return '这次一张都没记录，也没关系。复习不是任务，想开始的时候再来就好。';
      if (s.killed > 0) return '今天不仅复习了，还斩杀了错题。稳扎稳打，比一次学很多更管用。';
      if (s.forgot > s.good) return '忘记的地方，正是下次会变强的地方。今天已经把它们翻出来了，明天再见一面就好。';
      if (s.good >= Math.max(3, session.answered * 0.7)) return '今天记得很牢。给自己一点休息，保持这个节奏就很好。';
      return '今天这一轮很稳。不用追求一次全记住，隔天再见一面才是关键。';
    }

    function paintEnd() {
      if (!alive()) return;
      const s = session.stats;
      setHint('本轮完成 · 可以再来一轮');
      const cell = (n, label) => '<div class="rv-end-stat"><b>' + n + '</b><span>' + label + '</span></div>';
      stage.innerHTML = '<div class="rp-card rv-end">' +
        '<div class="rv-end-icon">' + ui.icon('sparkles') + '</div>' +
        '<h1>这一轮复习完成啦</h1>' +
        '<div class="rv-end-sub">' + (session.answered ? '慢一点也没关系，你已经在路上了。' : '先停在这里也可以，状态好时再来。') + '</div>' +
        '<div class="rv-end-stats">' +
          cell(session.answered, '本次复习') +
          cell(s.good, '正确') +
          cell(s.fuzzy, '模糊') +
          cell(s.forgot, '忘记') +
          cell(s.killed, '斩杀错题') +
        '</div>' +
        '<div class="rv-encourage">' + esc(encourage()) + '</div>' +
        (s.skipped ? '<div class="rv-end-note">另有 ' + s.skipped + ' 张按了跳过，它们还会排进下次复习。</div>' : '') +
        '<div class="row rv-end-actions">' +
          '<button type="button" class="hs-btn hs-btn-lg hs-btn-primary" data-act="again">' + ui.icon('refresh') + ' 再来一轮</button>' +
          '<a class="hs-btn hs-btn-lg hs-btn-secondary" href="#/">' + ui.icon('home') + ' 回首页</a>' +
          '<a class="hs-btn hs-btn-lg hs-btn-secondary" href="#/wrongs">' + ui.icon('target') + ' 去错题本</a>' +
        '</div>' +
        '</div>';
      setWidth('rv-progress-fill', 100);
      fitSoon();
    }

    function showFeedback(html, tone) {
      const fb = stage.querySelector('#rv-feedback');
      if (!fb) return;
      fb.hidden = false;
      fb.className = 'rv-feedback' + (tone ? ' ' + tone : '');
      fb.innerHTML = '<span class="rv-feedback-text">' + html + '</span>' +
        '<span class="rv-feedback-next">空格 下一张</span>';
    }
    function killFlash() {
      const card = stage.querySelector('.rv-card');
      if (!card) return;
      const d = document.createElement('div');
      d.className = 'rv-kill-flash';
      d.innerHTML = '<div class="rv-kill-inner"><span class="rv-kill-icon">' + ui.icon('sparkles') + '</span>' +
        '<b>斩杀成功</b><span>连续答对 3 次，这道题毕业了。</span></div>';
      card.appendChild(d);
      setTimeout(() => { if (d.isConnected) d.remove(); }, 1900);
    }
    function laterAdvance(ms) {
      clearTimeout(advanceTimer);
      advanceTimer = setTimeout(() => { if (alive()) advance(); }, ms);
    }
    function advance() {
      if (!alive()) return;
      clearTimeout(advanceTimer);
      session.awaiting = false;
      session.busy = false;
      session.index++;
      if (session.index >= session.queue.length) {
        paintHeader();
        paintEnd();
        scrollStage();
        return;
      }
      paintHeader();
      paintCard();
      scrollStage();
    }
    function skip() {
      const item = currentItem();
      if (!item || session.busy || session.awaiting || item.done) return;
      session.stats.skipped++;
      session.awaiting = false;
      clearTimeout(advanceTimer);
      ui.toast('已跳过，这张下次还会出现');
      session.index++;
      if (session.index >= session.queue.length) { paintHeader(); paintEnd(); scrollStage(); return; }
      paintHeader();
      paintCard();
      scrollStage();
    }
    function revealWrong(item) {
      if (!item || item.type !== 'wrong' || item.revealed) return;
      item.revealed = true;
      paintCard();
      const ans = stage.querySelector('.rv-answer');
      if (ans && ans.scrollIntoView) {
        try { ans.scrollIntoView({ block: 'nearest' }); } catch (e) { }
      }
    }
    function flipWord(item) {
      if (!item || item.type !== 'card') return;
      item.flipped = !item.flipped;
      paintCard();
    }
    function speakWord() {
      const item = currentItem();
      if (!item || item.type !== 'card') return;
      const Synth = window.SpeechSynthesisUtterance;
      if (!window.speechSynthesis || !Synth) { ui.toast('这个浏览器不支持朗读'); return; }
      try {
        window.speechSynthesis.cancel();
        const u = new Synth(String(item.card.word || ''));
        u.lang = 'en-US';
        u.rate = 0.88;
        window.speechSynthesis.speak(u);
      } catch (e) { ui.toast('朗读失败'); }
    }

    async function gradeItem(item, grade) {
      if (!item || session.busy || item.done || session.awaiting) return;
      session.busy = true;
      const cardEl = stage.querySelector('.rv-card');
      if (cardEl) cardEl.classList.add('is-grading');
      const durationMs = Math.max(0, Date.now() - (item.shownAt || Date.now()));
      let res = null, killedNow = false;
      let oldStreak = 0;
      let wasMastered = false;
      try {
        if (item.type === 'kp') {
          res = await learn.recordAttempt({ kp: item.kp, score: grade, source: 'review', durationMs: durationMs });
        } else if (item.type === 'wrong') {
          oldStreak = item.wrong.streak || 0;
          wasMastered = (item.wrong.status || 'open') === 'mastered';
          const snap = item.wrong.snapshot;
          if (snap && snap.id) {
            res = await learn.recordAttempt({
              q: snap, kp: item.kp, kpId: item.kp.id,
              score: grade >= 0.9 ? 1 : 0, source: 'review',
              answer: item.userAnswer || '', durationMs: durationMs
            });
            if (res && res.wrong) item.wrong = res.wrong;
            if (!wasMastered && item.wrong.status === 'mastered' && grade > 0) killedNow = true;
          } else if (grade > 0) {
            await learn.killWrong(item.wrong.id);
            item.wrong.status = 'mastered';
            item.wrong.masteredAt = Date.now();
            killedNow = true;
          } else if (item.kp && item.kp.id) {
            res = await learn.recordAttempt({ kp: item.kp, score: 0, source: 'review', durationMs: durationMs });
          }
        } else {
          res = await learn.reviewCard(item.card, grade);
        }
      } catch (e) {
        if (alive()) {
          session.busy = false;
          ui.toast('记录失败：' + (e.message || '未知错误'), 'bad');
          paintCard();
        }
        return;
      }
      if (!alive()) return;

      const score = item.type === 'wrong'
        ? (grade >= 0.9 ? 1 : 0)
        : item.type === 'card'
          ? (grade === 2 ? 1 : grade === 1 ? 0.7 : 0)
          : grade;
      session.stats[classify(score)]++;
      session.answered++;
      // 每日目标是「题」，单词卡不计入 attempts，也不假装计入目标/打卡
      if (item.type !== 'card') {
        session.todayCount++;
        if (!session.todayActive) {
          session.todayActive = true;
          session.streakDays = (session.streakDays || 0) + 1;
        }
      }
      if (killedNow) session.stats.killed++;
      item.done = true;
      session.busy = false;
      paintHeader();

      let text = '';
      let tone = 'ok';
      if (item.type === 'kp') {
        const lv = res && res.mastery ? res.mastery.level : 0;
        if (grade >= 0.9) text = '<b>记下了：秒懂。</b>下一次复习会隔得更久一点。';
        else if (grade >= 0.45) text = '<b>记下了：有点犹豫。</b>明天或后天会再见到它。';
        else text = '<b>记下了：全忘了。</b>明天就再来一次，不着急。';
        text += ' <span class="mini">掌握度 · ' + esc(learn.masteryLevelName(lv)) + '</span>';
        tone = grade >= 0.9 ? 'ok' : grade >= 0.45 ? 'fuzzy' : 'bad';
      } else if (item.type === 'wrong') {
        if (grade > 0) {
          if (killedNow) text = '<b>斩杀成功。</b>这道题连续答对 3 次，已经从错题本毕业。';
          else if ((item.wrong.streak || 0) > oldStreak) text = '<b>三连对 +1（' + (item.wrong.streak || 0) + '/3）。</b>保持住，下次再来一次就毕业。';
          else text = '<b>这次做对了。</b>三连对需要间隔至少 1 天，明天再来一次就能 +1。';
          tone = 'ok';
        } else {
          text = '<b>没关系。</b>这道题会继续留在错题本里，明天再见一面。';
          tone = 'bad';
        }
      } else {
        if (grade === 0) text = '<b>忘记了就再见一面。</b>这张卡 10 分钟后会再出现。';
        else if (grade === 1) text = '<b>有点模糊也没关系。</b>明天再复习一次。';
        else text = '<b>认识。</b>间隔会拉长一些。';
        tone = grade === 0 ? 'bad' : grade === 1 ? 'fuzzy' : 'ok';
      }
      if (killedNow) killFlash();
      showFeedback(text, tone);
      session.awaiting = true;
      laterAdvance(killedNow ? 1800 : 1100);
    }

    function startFreeList(d) {
      const ids = (d.recentKpIds || []).slice(0, 5);
      return ids.map(id => makeKpItem(d.kpById[id], d.masteryById[id], true, false)).filter(x => x.kp);
    }

    async function startFree() {
      if (session.busy) return;
      session.busy = true;
      let items = data ? startFreeList(data) : [];
      if (!items.length) {
        const meta = await store.getMeta('continue', null);
        if (meta && meta.kpId && data && data.kpById[meta.kpId]) {
          items = [makeKpItem(data.kpById[meta.kpId], data.masteryById[meta.kpId], true, false)];
        }
      }
      if (!items.length) {
        session.busy = false;
        ui.noticeBox('还没有练习记录。先去做几道题，回来再自由复习。');
        return;
      }
      session.free = true;
      session.forced = {};
      session.queue = items;
      session.index = 0;
      session.stats = freshStats();
      session.answered = 0;
      session.awaiting = false;
      session.busy = false;
      clearTimeout(advanceTimer);
      paintHeader();
      paintCard();
      scrollStage();
      ui.toast('自由复习开始：从最近练过的知识点里挑了 ' + items.length + ' 个');
    }

    async function again() {
      if (session.loading) return;
      session.loading = true;
      session.busy = true;
      setLoading('正在重新整理…');
      try {
        const d = await fetchData();
        if (!alive()) return;
        data = d;
        session.todayCount = d.today.attempts || 0;
        session.goal = d.today.goal || 10;
        session.streakDays = d.streak.days || 0;
        session.todayActive = !!(d.streak && d.streak.activeToday);
        if (session.free) {
          session.queue = startFreeList(d);
        } else {
          session.queue = await buildQueue(d, session.forced || {});
        }
        session.index = 0;
        session.stats = freshStats();
        session.answered = 0;
        session.awaiting = false;
        session.busy = false;
        paintHeader();
        if (session.queue.length) paintCard(); else paintZero();
        scrollStage();
      } catch (e) {
        session.busy = false;
        if (alive()) {
          if (session.queue.length && session.index < session.queue.length) paintCard();
          else if (session.answered) paintEnd();
          else paintZero();
          ui.toast('重新整理失败：' + (e.message || '未知错误'), 'bad');
        }
      } finally {
        session.loading = false;
      }
    }

    /* ---------- 点击 / 输入 / 键盘 / 滑动 ---------- */
    function pickOption(k) {
      const item = currentItem();
      if (!item || item.type !== 'wrong' || item.revealed) return;
      item.picked = k;
      item.userAnswer = 'ABCD'[k] || String(k + 1);
      stage.querySelectorAll('.rv-opt').forEach((el, i) => el.classList.toggle('on', i === k));
    }

    function onClick(e) {
      if (!alive() || session.loading) return;
      const target = e.target && e.target.closest ? e.target.closest('[data-act]') : null;
      if (!target) return;
      const act = target.getAttribute('data-act');
      if (act === 'speak') { e.preventDefault(); e.stopPropagation(); speakWord(); return; }
      // 结束页 / 空状态没有当前卡片，也要能「再来一轮」「自由复习」
      if (act === 'again') { e.preventDefault(); again(); return; }
      if (act === 'free') { e.preventDefault(); startFree(); return; }
      const item = currentItem();
      if (!item) return;
      if (act === 'flip') {
        if (e.target.closest('[data-act="speak"]')) return;
        flipWord(item);
      } else if (act === 'reveal') {
        e.preventDefault();
        revealWrong(item);
      } else if (act === 'pick') {
        e.preventDefault();
        pickOption(+target.getAttribute('data-k'));
      } else if (act === 'grade') {
        e.preventDefault();
        gradeItem(item, parseFloat(target.getAttribute('data-grade')));
      } else if (act === 'skip') {
        e.preventDefault();
        skip();
      } else if (act === 'killwrong') {
        e.preventDefault();
        if (session.busy) return;
        session.busy = true;
        learn.killWrong(item.wrong.id).then(() => {
          if (!alive()) return;
          item.wrong.status = 'mastered';
          session.stats.killed++;
          session.answered++;
          item.done = true;
          session.busy = false;
          paintHeader();
          killFlash();
          showFeedback('<b>已标记为掌握。</b>这道题不会再出现在复习流里。', 'ok');
          session.awaiting = true;
          laterAdvance(1800);
        }).catch(err => {
          session.busy = false;
          if (alive()) ui.toast('操作失败：' + (err.message || '未知错误'), 'bad');
        });
      }
    }

    function onInput(e) {
      const el = e.target && e.target.closest ? e.target.closest('[data-act="answer"]') : null;
      if (!el) return;
      const item = currentItem();
      if (item && item.type === 'wrong') item.userAnswer = el.value;
    }

    function gradeForKey(item, n) {
      if (item.type === 'kp') return [1, 0.7, 0][n - 1];
      if (item.type === 'wrong') return [1, 0, 'skip'][n - 1];
      return [0, 1, 2][n - 1];
    }

    function overlayOpen() {
      try {
        if (document.body && document.body.classList && document.body.classList.contains('as-open')) return true;
        const modal = document.getElementById('modal-mask');
        if (modal && !modal.classList.contains('hidden')) return true;
        const search = document.getElementById('search-overlay');
        if (search && !search.classList.contains('hidden')) return true;
      } catch (e) { }
      return false;
    }

    function onKey(e) {
      if (!alive() || e.repeat || session.loading || overlayOpen()) return;
      const tag = (e.target && e.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || (e.target && e.target.isContentEditable)) return;
      const item = currentItem();
      if (!item) return;
      const target = e.target;
      const isFlip = !!(target && target.matches && target.matches('[data-act="flip"]'));
      if (e.key === ' ' || e.code === 'Space') {
        if (session.awaiting) { e.preventDefault(); clearTimeout(advanceTimer); advance(); return; }
        const interactive = tag === 'button' || tag === 'a' ||
          !!(target && target.getAttribute && target.getAttribute('role') === 'button');
        if (interactive && !isFlip) return;   // 让按钮/链接自己响应空格，避免双重触发
        if (item.type === 'card') { e.preventDefault(); flipWord(item); }
        else if (item.type === 'wrong' && !item.revealed) { e.preventDefault(); revealWrong(item); }
        return;
      }
      if (e.key === 'ArrowLeft') { e.preventDefault(); skip(); return; }
      if (e.key === '1' || e.key === '2' || e.key === '3') {
        if (session.busy) return;
        if (item.type === 'wrong' && !item.revealed) {
          e.preventDefault();
          revealWrong(item);
          ui.toast('答案已展开，再按一次数字自评');
          return;
        }
        e.preventDefault();
        const g = gradeForKey(item, +e.key);
        if (g === 'skip') skip(); else gradeItem(item, g);
      }
    }

    function onStageKey(e) {
      if (e.key !== 'Enter') return;
      const t = e.target;
      if (!t || !t.matches || !t.matches('[data-act="flip"]')) return;
      e.preventDefault();
      const item = currentItem();
      if (item && item.type === 'card') flipWord(item);
    }

    let touchStart = null;
    function onTouchStart(e) {
      if (e.touches.length !== 1) { touchStart = null; return; }
      const t = e.touches[0];
      touchStart = { x: t.clientX, y: t.clientY, el: e.target };
    }
    function onTouchEnd(e) {
      if (!touchStart || session.loading) return;
      const start = touchStart;
      touchStart = null;
      const t = e.changedTouches && e.changedTouches[0];
      if (!t) return;
      const dx = t.clientX - start.x;
      const dy = t.clientY - start.y;
      if (Math.abs(dx) < 40 || Math.abs(dx) <= Math.abs(dy) * 1.2) return;
      // 在长公式上横向滑动是查看公式，不当作评分
      if (start.el && start.el.closest && start.el.closest('.katex-block')) return;
      const item = currentItem();
      if (!item || session.busy || session.awaiting || item.done) return;
      if (item.type === 'wrong' && !item.revealed) { revealWrong(item); return; }
      const right = dx > 0;
      if (item.type === 'kp') gradeItem(item, right ? 1 : 0);
      else if (item.type === 'wrong') gradeItem(item, right ? 1 : 0);
      else gradeItem(item, right ? 2 : 0);
    }

    stage.addEventListener('click', onClick);
    stage.addEventListener('input', onInput);
    stage.addEventListener('keydown', onStageKey);
    stage.addEventListener('touchstart', onTouchStart, { passive: true });
    stage.addEventListener('touchend', onTouchEnd, { passive: true });
    document.addEventListener('keydown', onKey);
    disposers.push(() => document.removeEventListener('keydown', onKey));

    /* ---------- 启动 ---------- */
    try {
      const d = await fetchData();
      if (!alive()) return;
      data = d;
      session.todayCount = d.today.attempts || 0;
      session.goal = d.today.goal || 10;
      session.streakDays = d.streak.days || 0;
      session.todayActive = !!(d.streak && d.streak.activeToday);
      session.queue = await buildQueue(d, forcedIds);
      if (!alive()) return;
      session.index = 0;
      paintHeader();
      if (session.queue.length) paintCard(); else paintZero();
    } catch (e) {
      if (!alive()) return;
      setLoading('复习内容加载失败：' + (e.message || '未知错误'));
      ui.toast('复习内容加载失败', 'bad');
    }
  };
})();
