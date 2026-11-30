/* pages/exam.js —— 全真模拟考：预设卷 / 自定义组卷 / 历史记录 / 限时答题 / 交卷判分 / 解答题自评 / 四段式精讲
   数据全部在本机 IndexedDB 的 exams 表；题目快照随卷保存，题库变化不会影响历史记录。
   交卷后对每道题调用 learn.recordAttempt（source:'exam'），错题与掌握度自动维护。 */
(function () {
  const MLS = window.MLS;
  const { esc, uid, clamp } = MLS.util;
  const ui = MLS.ui, store = MLS.store, tex = MLS.tex, ai = MLS.ai, ingest = MLS.ingest, learn = MLS.learn;

  const TYPE_NAME = { choice: '选择', fill: '填空', open: '解答' };
  const TYPE_FULL = { choice: '选择题', fill: '填空题', open: '解答题' };
  const STD_SCORE = { choice: 5, fill: 5, open: 10 };
  const DURATIONS = [30, 60, 90, 120, 180];
  const DEFAULT_COUNTS = { choice: 5, fill: 3, open: 2 };
  const GENERIC_PITFALLS = [
    '代回原式验算一遍，符号、括号和不等号方向最容易在最后一步翻车。',
    '写答案前再看一眼定义域、取值范围或题目要求的单位。',
    '中间步骤别跳，跳步既容易算错，也不容易拿到过程分。'
  ];
  const AI_DIFFS = ['基础', '进阶', '挑战', '自定义'];
  const AI_COUNTS = [5, 10, 15, 20];
  const AI_DURATIONS = [30, 60, 90, 120];
  let aiMountSeq = 0;

  /* examgen.js 可以按 index.html 的常规顺序静态引入；万一还没加 script，
     首次「AI 出卷」时按需加载，避免整个模拟考页不可用。 */
  let examgenPromise = null;
  function ensureExamgen() {
    if (MLS.examgen) return Promise.resolve(MLS.examgen);
    if (!examgenPromise) {
      examgenPromise = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = 'js/core/examgen.js';
        s.async = true;
        s.onload = () => {
          if (MLS.examgen) resolve(MLS.examgen);
          else { examgenPromise = null; reject(new Error('出卷模块加载了，但没有初始化成功')); }
        };
        s.onerror = () => { examgenPromise = null; reject(new Error('出卷模块加载失败：检查 js/core/examgen.js 是否存在，刷新后重试')); };
        document.head.appendChild(s);
      });
    }
    return examgenPromise;
  }

  /* ---------------- 小工具 ---------------- */
  function fmtScore(n) {
    if (!isFinite(Number(n))) return '0';
    const v = Math.round(Number(n) * 10) / 10;
    return String(v);
  }
  function fmtClock(sec) {
    const t = Math.max(0, Math.floor(sec || 0));
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
    return (h ? String(h).padStart(2, '0') + ':' : '') + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  }
  function fmtDuration(ms) {
    const min = Math.round(Math.max(0, Number(ms) || 0) / 60000);
    if (min < 1) return '不到 1 分钟';
    if (min < 60) return min + ' 分钟';
    const h = Math.floor(min / 60), r = min % 60;
    return h + ' 小时' + (r ? ' ' + r + ' 分钟' : '');
  }
  function fmtDate(ts) {
    if (!ts) return '';
    try {
      return new Date(ts).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    } catch (e) { return new Date(ts).toLocaleString(); }
  }
  function hashStr(s) {
    let h = 5381;
    const t = String(s || '');
    for (let i = 0; i < t.length; i++) h = ((h << 5) + h + t.charCodeAt(i)) | 0;
    return Math.abs(h).toString(36);
  }
  function shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    }
    return arr;
  }
  function isAnswered(v) { return String(v == null ? '' : v).trim() !== ''; }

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
      .replace(/（/g, '(').replace(/）/g, ')');
    t = t.replace(/(\d|\))\s*pi\b/gi, '$1*pi').replace(/\bpi\b/gi, 'Math.PI');
    t = t.replace(/(\d|\))\s*π/g, '$1*π').replace(/π/g, 'Math.PI');
    return t.replace(/[{}$\s]/g, '');
  }
  function judgeFill(q, mine) {
    const want = String(q.answer || '');
    const a = ingest.evalCheck(prepNumeric(want));
    const b = ingest.evalCheck(prepNumeric(mine));
    if (isFinite(a) && isFinite(b)) return Math.abs(a - b) <= Math.max(1e-6, Math.abs(a) * 0.01);
    const norm = x => String(x || '').toLowerCase().replace(/[{}$\s]/g, '').replace(/[，,]/g, ',');
    return norm(mine) === norm(want);
  }
  function renderFormula(s) {
    const str = String(s == null ? '' : s);
    if (!str.trim()) return '';
    if (/\$/.test(str)) return '<div class="def-line">' + tex.rich(str) + '</div>';
    if (tex.katexRatio(str) > 0.18) return '<div class="def-line">' + tex.latexToProse(str) + '</div>';
    return '<div class="katex-block">' + tex.tex(str, true) + '</div>';
  }
  function splitSentences(text) {
    const s = String(text || '').replace(/\r/g, '').replace(/\n+/g, '。');
    const out = [];
    let buf = '';
    for (let i = 0; i < s.length; i++) {
      buf += s[i];
      if ('。；!?！？'.indexOf(s[i]) >= 0) {
        if (buf.trim()) out.push(buf.trim());
        buf = '';
      }
    }
    if (buf.trim()) out.push(buf.trim());
    return out;
  }
  function firstSentence(text) {
    const arr = splitSentences(text);
    return arr.length ? arr[0] : String(text || '').trim();
  }

  /* ---------------- 组卷 ---------------- */
  function paperTotal(p) {
    return (p && p.parts || []).reduce((sum, part) => {
      if (Array.isArray(part.scores) && part.scores.length) {
        return sum + part.scores.slice(0, Number(part.count) || part.scores.length)
          .reduce((s, x) => s + (Number(x) || 0), 0);
      }
      return sum + (Number(part.count) || 0) * (Number(part.score) || 0);
    }, 0);
  }
  function partText(part) {
    const count = Number(part.count) || 0;
    const name = TYPE_FULL[part.type] || part.type;
    if (Array.isArray(part.scores) && part.scores.length) {
      const total = part.scores.slice(0, count).reduce((s, x) => s + (Number(x) || 0), 0);
      return name + ' ' + count + ' 题 · ' + fmtScore(total) + ' 分';
    }
    return name + ' ' + count + ' × ' + fmtScore(part.score || 0) + ' 分';
  }
  function allocate(ids, weights, total) {
    const out = {};
    if (!ids.length || total <= 0) return out;
    let sum = 0;
    ids.forEach(id => { sum += Math.max(0, Number(weights[id]) || 1); });
    if (!sum) sum = ids.length;
    let used = 0;
    const rems = [];
    ids.forEach(id => {
      const exact = total * (Math.max(0, Number(weights[id]) || 1) / sum);
      const base = Math.floor(exact);
      out[id] = base; used += base;
      rems.push({ id: id, frac: exact - base });
    });
    rems.sort((a, b) => b.frac - a.frac);
    for (let i = 0; used < total; i++, used++) out[rems[i % rems.length].id]++;
    return out;
  }

  // 从一个题型池里抽 count 道：按课程权重分配名额，同知识点 ≤2 题；不够就循环补（改 qid 后缀）
  function samplePart(opts) {
    const allQ = opts.allQ || [];
    const courseIds = (opts.courseIds || []).filter(Boolean);
    const type = opts.type;
    const count = Math.max(0, Number(opts.count) || 0);
    const levels = Array.isArray(opts.levels) ? opts.levels : [];
    const weights = opts.weights || {};
    const usedQ = opts.usedQ || {};        // 跨题型共享：同一道题不重复
    const kpCount = opts.kpCount || {};    // 跨题型共享：同一知识点全场 ≤2 题
    if (!count || !courseIds.length) return { items: [], shortage: count > 0 };

    const usable = q => !!String(q.stem || '').trim() &&
      (q.type !== 'choice' || (Array.isArray(q.options) && q.options.length >= 2)) &&
      (q.type === 'open' || !!String(q.answer || '').trim());
    const base = allQ.filter(q => courseIds.indexOf(q.courseId) >= 0 && q.type === type && usable(q));
    let pool = base.filter(q => String(q.answer || '').trim());
    let fallback = false;
    if (!pool.length) pool = base;
    if (!pool.length) {
      // 这个题型在题库里没有（例如内置题库全是解答题）：先用其他题型补足，卷面按实际题型作答
      pool = allQ.filter(q => courseIds.indexOf(q.courseId) >= 0 && usable(q));
      fallback = true;
    }
    if (!pool.length) return { items: [], shortage: true, fallback: false };

    const rank = q => (levels.length && levels.indexOf(q.level) >= 0) ? 0 : 1;
    const byCourse = {};
    courseIds.forEach(cid => { byCourse[cid] = []; });
    pool.forEach(q => { if (byCourse[q.courseId]) byCourse[q.courseId].push(q); });
    Object.keys(byCourse).forEach(cid => {
      shuffle(byCourse[cid]);
      byCourse[cid].sort((a, b) => rank(a) - rank(b));
    });

    const quotas = allocate(courseIds, weights, count);
    const picked = [];
    const tryPush = q => {
      if (!q) return false;
      const qid = String(q.id || ('q:' + uid()));
      if (usedQ[qid]) return false;
      if (q.kpId && (kpCount[q.kpId] || 0) >= 2) return false;
      usedQ[qid] = 1;
      if (q.kpId) kpCount[q.kpId] = (kpCount[q.kpId] || 0) + 1;
      picked.push(q);
      return true;
    };

    courseIds.slice().sort((a, b) => (quotas[b] || 0) - (quotas[a] || 0)).forEach(cid => {
      const target = quotas[cid] || 0;
      let n = 0;
      (byCourse[cid] || []).forEach(q => {
        if (picked.length >= count || n >= target) return;
        if (tryPush(q)) n++;
      });
    });

    if (picked.length < count) {
      const rest = [];
      courseIds.forEach(cid => (byCourse[cid] || []).forEach(q => {
        const qid = String(q.id || '');
        if (!usedQ[qid]) rest.push(q);
      }));
      shuffle(rest);
      rest.sort((a, b) => rank(a) - rank(b));
      rest.forEach(q => { if (picked.length < count) tryPush(q); });
    }

    // 本题型凑不满：从其他题型里借（仅当一开始没走整池兜底时）
    if (picked.length < count && !fallback) {
      const others = allQ.filter(q => courseIds.indexOf(q.courseId) >= 0 && q.type !== type && usable(q));
      const withAns = others.filter(q => String(q.answer || '').trim());
      const list = withAns.length ? withAns : others;
      shuffle(list);
      list.sort((a, b) => rank(a) - rank(b));
      list.forEach(q => { if (picked.length < count) { if (tryPush(q)) fallback = true; } });
    }

    let shortage = false;
    if (picked.length < count) shortage = true;
    if (picked.length < count && pool.length) {
      shortage = true;
      let k = 0;
      while (picked.length < count) {
        const q = pool[k % pool.length];
        k++;
        const baseId = String(q.id || ('q:' + uid()));
        let newId = baseId + '#r' + k;
        while (usedQ[newId]) newId += 'x';
        usedQ[newId] = 1;
        picked.push(Object.assign({}, q, { id: newId, __dup: true }));
        if (k > count * pool.length + 20) break;
      }
    }
    return { items: picked.slice(0, count), shortage: shortage || picked.length < count, fallback: fallback };
  }

  function substVars(s, p) {
    return String(s == null ? '' : s).replace(/\{\{\s*([A-Za-z_]\w*)\s*\}\}/g, (m, k) => (k in p ? String(p[k]) : m));
  }
  function scrubPlaceholders(s) {
    return String(s == null ? '' : s).replace(/\{\{\s*([A-Za-z_]\w*)\s*\}\}/g, '$1');
  }
  // 内置题库里很多题的解析/步骤带 {{c}} 之类的变式占位符：
  // 组卷时按 variants 现场生成一组数字，再把占位符全部替换掉，保证题干、答案、解析、步骤数值一致。
  function materializeQuestion(q) {
    if (!q || !q.variants || !q.variants.params) return q;
    const v = q.variants;
    const p = {};
    Object.keys(v.params || {}).forEach(k => {
      const r = v.params[k];
      const a = Array.isArray(r) ? r : [1, 9];
      const lo = Number(a[0]) || 0;
      const hi = a.length > 1 ? Number(a[1]) : lo;
      p[k] = lo + Math.floor(Math.random() * (Math.max(lo, hi) - lo + 1));
    });
    const out = Object.assign({}, q);
    out.stem = substVars(v.stem || q.stem, p);
    out.options = (v.options || q.options || []).map(o => substVars(o, p));
    out.hints = (v.hints || q.hints || []).map(h => substVars(h, p));
    out.explain = substVars(q.explain || '', p);
    out.steps = (q.steps || []).map(s => Object.assign({}, s, {
      do: substVars(s.do || '', p), math: substVars(s.math || '', p), why: substVars(s.why || '', p)
    }));
    let answer = q.answer;
    if (q.type === 'fill' && v.answerExpr) {
      const n = ingest.evalCheck(substVars(v.answerExpr, p));
      if (isFinite(n)) answer = String(n);
    } else if (v.answerTex) {
      answer = v.answerTex;
    } else if (v.answerExpr) {
      const n = ingest.evalCheck(substVars(v.answerExpr, p));
      if (isFinite(n)) answer = String(n);
    }
    out.answer = substVars(answer, p);
    return out;
  }

  function snapshotOf(q0, score, kpName) {
    const q = materializeQuestion(q0);
    const clean = s => scrubPlaceholders(s);
    return {
      qid: String(q.id || ('q:' + uid())),
      kpId: q.kpId || '',
      kpName: kpName || '',
      courseId: q.courseId || '',
      type: q.type || 'open',
      level: q.level || '基础',
      stem: clean(q.stem),
      options: Array.isArray(q.options) ? q.options.map(o => clean(o)) : [],
      answer: clean(q.answer),
      explain: clean(q.explain),
      steps: Array.isArray(q.steps) ? q.steps.map(s => ({
        do: clean(s.do), math: clean(s.math), why: clean(s.why)
      })) : [],
      hints: Array.isArray(q.hints) ? q.hints.map(h => clean(h)) : [],
      score: Number(score) || 0
    };
  }

  async function composeExam(opts) {
    const allQ = await store.all('questions');
    const allKps = await store.all('kps');
    const kpName = {};
    allKps.forEach(k => { kpName[k.id] = k.name; });
    const questions = [];
    const usedQ = {}, kpCount = {};
    let shortage = false, fallback = false;
    (opts.parts || []).forEach(part => {
      const r = samplePart({
        allQ: allQ, courseIds: opts.courseIds, type: part.type,
        count: part.count, levels: part.levels, weights: opts.weights,
        usedQ: usedQ, kpCount: kpCount
      });
      shortage = shortage || r.shortage;
      fallback = fallback || !!r.fallback;
      r.items.forEach((q, i) => {
        const score = part.scores && part.scores[i] != null ? part.scores[i] :
          (part.score != null ? part.score : STD_SCORE[part.type] || 5);
        questions.push(snapshotOf(q, score, kpName[q.kpId] || ''));
      });
    });
    const total = questions.reduce((s, q) => s + (Number(q.score) || 0), 0);
    const now = Date.now();
    const duration = Math.max(1, Number(opts.duration) || 120);
    const exam = {
      id: 'exam:' + uid(),
      title: opts.title || '模拟考',
      courseIds: (opts.courseIds || []).slice(),
      config: {
        choice: questions.filter(q => q.type === 'choice').length,
        fill: questions.filter(q => q.type === 'fill').length,
        open: questions.filter(q => q.type === 'open').length,
        duration: duration,
        total: total,
        fallback: fallback
      },
      questions: questions,
      answers: {},
      flags: {},
      draft: '',
      startedAt: now,
      deadlineAt: now + duration * 60000,
      durationMin: duration,
      status: 'doing',
      score: 0,
      totalScore: total,
      percent: 0,
      submittedAt: null,
      createdAt: now,
      grades: {},
      recorded: false
    };
    return { exam: exam, shortage: shortage, fallback: fallback };
  }

  async function saveAndGo(res) {
    if (!res || !res.exam || !res.exam.questions.length) {
      ui.noticeBox('题库里还没有可用的题目。先在内置课程或上传课件里让汐出几道题，再回来组卷。');
      return false;
    }
    await store.put('exams', res.exam);
    const warns = [];
    if (res.fallback) warns.push('当前题库缺少部分题型，已用其他题型补足');
    if (res.shortage) warns.push('题量不足，已循环复用部分题目补齐');
    if (warns.length) ui.toast(warns.join('；') + '。', 'bad');
    else ui.toast('组卷完成，开始答题吧', 'ok');
    MLS.app.go('#/exam/' + encodeURIComponent(res.exam.id));
    return true;
  }

  async function startPaper(p) {
    const courseIds = (p.books || []).map(b => 'builtin:' + b);
    const weights = {};
    Object.keys(p.weights || {}).forEach(b => { weights['builtin:' + b] = Number(p.weights[b]) || 0; });
    const parts = (p.parts || []).map(part => ({
      type: part.type, count: Number(part.count) || 0,
      score: part.score, scores: part.scores, levels: part.levels
    }));
    const res = await composeExam({
      title: p.title || '模拟考', courseIds: courseIds, parts: parts,
      duration: Number(p.duration) || 120, weights: weights
    });
    return saveAndGo(res);
  }

  function customScorePlan(counts, mode) {
    const types = ['choice', 'fill', 'open'];
    const n = types.reduce((s, t) => s + (Number(counts[t]) || 0), 0);
    const out = { choice: [], fill: [], open: [] };
    if (!n) return out;
    if (mode === 'even') {
      const base = Math.floor(100 / n);
      let rem = 100 - base * n;
      types.forEach(t => {
        for (let i = 0; i < (Number(counts[t]) || 0); i++) {
          out[t].push(base + (rem > 0 ? 1 : 0));
          if (rem > 0) rem--;
        }
      });
    } else {
      types.forEach(t => {
        for (let i = 0; i < (Number(counts[t]) || 0); i++) out[t].push(STD_SCORE[t] || 5);
      });
    }
    return out;
  }

  function readCustomForm() {
    const ids = Array.prototype.map.call(document.querySelectorAll('[data-course].on'), b => b.dataset.course);
    const counts = {};
    ['choice', 'fill', 'open'].forEach(t => {
      const inp = document.getElementById('exam-c-' + t);
      counts[t] = clamp(Math.round(Number(inp && inp.value) || 0), 0, 20);
      if (inp) inp.value = String(counts[t]);
    });
    const durEl = document.querySelector('[data-duration].on');
    const duration = durEl ? Number(durEl.dataset.duration) : 120;
    const modeEl = document.querySelector('[data-smode].on');
    const mode = modeEl ? modeEl.dataset.smode : 'standard';
    return { ids: ids, counts: counts, duration: duration, mode: mode, total: counts.choice + counts.fill + counts.open };
  }

  function customPreview() {
    const f = readCustomForm();
    const plan = customScorePlan(f.counts, f.mode);
    const total = f.mode === 'even' ? (f.total ? 100 : 0) :
      ['choice', 'fill', 'open'].reduce((s, t) => s + plan[t].reduce((a, b) => a + b, 0), 0);
    const el = document.getElementById('exam-custom-total');
    if (el) {
      el.innerHTML = '<b>' + f.total + '</b> 题 · 满分 <b>' + fmtScore(total) + '</b> 分 · 预计 <b>' + f.duration + '</b> 分钟' +
        '<span class="mini">' + (f.mode === 'even' ? '按题量均分 100 分' : '选择/填空 5 分、解答 10 分') + '</span>';
    }
  }

  async function startCustom() {
    const f = readCustomForm();
    if (!f.ids.length) { ui.toast('至少选一门课程', 'bad'); return false; }
    if (!f.total) { ui.toast('题量至少要选一道题', 'bad'); return false; }
    const plan = customScorePlan(f.counts, f.mode);
    const parts = ['choice', 'fill', 'open'].map(t => ({
      type: t, count: f.counts[t], scores: plan[t], levels: []
    })).filter(p => p.count > 0);
    const title = '自定义模拟考 · ' + new Date().toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' }) +
      ' · ' + f.total + ' 题';
    const res = await composeExam({
      title: title, courseIds: f.ids, parts: parts,
      duration: f.duration, weights: null
    });
    return saveAndGo(res);
  }

  /* ---------------- AI 出卷：首页卡片 / 预览 / AI 卷列表 ---------------- */
  function aiCourseChipsHtml(sorted, kpCount, qCount, selectedId) {
    return sorted.map(c => {
      const k = Number(kpCount[c.id]) || 0;
      const n = Number(qCount[c.id]) || 0;
      return '<button type="button" class="chip exam-course-chip exam-ai-course' + (c.id === selectedId ? ' on' : '') + '"' +
        ' data-ai-course="' + esc(c.id) + '" data-course-title="' + esc(c.title) + '"' +
        ' data-course-kps="' + k + '" data-course-bank="' + n + '">' +
        '<span class="ec-dot ' + (c.kind === 'builtin' ? 'builtin' : 'upload') + '"></span>' +
        '<span class="ec-name">' + esc(c.title) + '</span><span class="ec-count">' + k + ' 知</span></button>';
    }).join('') || '<div class="mini">还没有课程。先去我的课程导入或上传课件。</div>';
  }

  function aiCardHtml(sorted, kpCount, qCount, selectedId) {
    const diffChips = AI_DIFFS.map(d =>
      '<button type="button" class="chip' + (d === '基础' ? ' on' : '') + '" data-ai-diff="' + esc(d) + '">' + esc(d) + '</button>').join('');
    const countChips = AI_COUNTS.map(n =>
      '<button type="button" class="chip' + (n === 10 ? ' on' : '') + '" data-ai-count="' + n + '">' + n + ' 题</button>').join('');
    const durationChips = AI_DURATIONS.map(n =>
      '<button type="button" class="chip' + (n === 60 ? ' on' : '') + '" data-ai-duration="' + n + '">' + n + ' 分钟</button>').join('');
    return '<div class="card exam-setup-card exam-ai-card" id="exam-ai-card">' +
      '<div class="exam-ai-head">' +
        '<div class="exam-ai-head-main"><span class="exam-kicker">' + ui.icon('sparkles') + ' 汐 · 伴学笔记</span>' +
          '<h3>按课程知识点出一套新卷</h3>' +
          '<p class="mini">选课程、难度和题量，汐会按知识点现场命题，返回严格 JSON。生成后先预览，确认再保存，不会直接开考。</p></div>' +
        '<span class="exam-ai-engine" id="exam-ai-engine"><span class="tag sub">检测伴学引擎…</span></span>' +
      '</div>' +
      '<div class="exam-field"><div class="exam-field-head"><b>课程</b><span class="mini">单选；按这门课的知识点出题</span></div>' +
        '<div class="exam-course-list" id="exam-ai-course-list">' + aiCourseChipsHtml(sorted, kpCount, qCount, selectedId) + '</div>' +
        '<div class="mini exam-ai-course-note" id="exam-ai-course-note"></div></div>' +
      '<div class="exam-field"><div class="exam-field-head"><b>难度</b><span class="mini">自定义时可以写一句难度要求</span></div>' +
        '<div class="exam-duration-row exam-ai-diff-row" id="exam-ai-diff-row">' + diffChips + '</div>' +
        '<div class="exam-ai-custom hidden" id="exam-ai-diff-custom-wrap">' +
          '<input type="text" id="exam-ai-diff-custom" maxlength="60" placeholder="例如：比基础稍难，但不出证明题" autocomplete="off">' +
        '</div></div>' +
      '<div class="exam-field"><div class="exam-field-head"><b>题量</b><span class="mini">点快捷题量，或直接输入 1–30</span></div>' +
        '<div class="exam-ai-count-line">' +
          '<div class="exam-duration-row" id="exam-ai-count-chips">' + countChips + '</div>' +
          '<div class="exam-stepper exam-ai-stepper"><input type="number" id="exam-ai-count" min="1" max="30" step="1" inputmode="numeric" value="10" aria-label="AI 出卷题量"></div>' +
        '</div></div>' +
      '<div class="exam-field"><div class="exam-field-head"><b>考试时长</b><span class="mini">生成后到点自动交卷</span></div>' +
        '<div class="exam-duration-row" id="exam-ai-duration-row">' + durationChips + '</div></div>' +
      '<div class="exam-field"><div class="exam-field-head"><b>提示词</b><span class="mini">可留空 · <span id="exam-ai-prompt-count">0</span>/500</span></div>' +
        '<textarea id="exam-ai-prompt" rows="3" maxlength="500" placeholder="例如：只考概率基础，多出选择题；不要出证明题"></textarea>' +
        '<div class="mini exam-ai-prompt-tip">提示词只影响命题范围与题型偏好，不会改变「每题必须有答案和解析」。</div></div>' +
      '<div class="exam-ai-foot"><button type="button" class="hs-btn hs-btn-lg hs-btn-primary" id="exam-ai-gen">' + ui.icon('sparkles') + ' 生成预览</button>' +
        '<span class="mini exam-ai-status" id="exam-ai-status" role="status" aria-live="polite"></span></div>' +
      '<div class="exam-ai-error hidden" id="exam-ai-error"></div>' +
      '<div class="exam-rules exam-ai-rules"><b>AI 出卷怎么走</b><ul>' +
        '<li>汐会读取所选课程的知识点清单，按难度和题量出一套 strict JSON 试卷；</li>' +
        '<li>生成后先预览题目、答案和解析，确认后才写入试卷库；</li>' +
        '<li>可选「保存并开始」或「仅保存稍后再做」，两种都会出现在下方 AI 出卷记录里；</li>' +
        '<li>题目 id 使用 aiq:时间戳:序号，和题库原有题目互不冲突，交卷后照常写错题本。</li>' +
      '</ul></div>' +
      '</div>';
  }

  function aiDifficultyText(e) {
    const d = String(e && e.difficulty || '基础');
    const note = String(e && e.difficultyNote || '').trim();
    return note ? d + ' · ' + note : d;
  }

  function aiStatusOf(e) {
    const doing = e.status === 'doing';
    const pending = e.status === 'done' && !e.recorded && !!e.pendingOpen;
    const needsWrite = e.status === 'done' && !e.recorded;
    const hasOpen = (e.questions || []).some(q => q.type === 'open');
    const tag = e.status === 'new' ? '<span class="tag gold">未开始</span>' :
      doing ? '<span class="tag gold">进行中</span>' :
        pending ? '<span class="tag warn">待自评</span>' :
          needsWrite ? '<span class="tag warn">待写入</span>' : '<span class="tag ok">已完成</span>';
    const label = e.status === 'new' ? '开始答题' : doing ? '继续答题' : pending ? '去自评' : needsWrite ? (hasOpen ? '完成评分' : '去写入') : '查看结果';
    return { tag: tag, label: label };
  }

  function aiHistoryHtml(list) {
    if (!list.length) {
      return '<div class="card exam-ai-empty">' + ui.empty('还没有 AI 出过的卷。用上面的「AI 出卷」生成一套试试。', 'sparkles') + '</div>';
    }
    const rows = list.map(e => {
      const st = aiStatusOf(e);
      const total = Number(e.totalScore) || 0;
      const score = Number(e.score) || 0;
      const pct = Number(e.percent) || 0;
      const done = e.status === 'done';
      const prompt = String(e.sourcePrompt || '').trim();
      return '<div class="exam-ai-row">' +
        '<label class="exam-ai-check" title="勾选后可批量删除">' +
          '<input type="checkbox" class="exam-ai-pick" data-ai-id="' + esc(e.id) + '" aria-label="选择 ' + esc(e.title || 'AI 试卷') + '">' +
        '</label>' +
        '<div class="exam-ai-row-main">' +
          '<div class="exam-hist-title"><b>' + esc(e.title || 'AI 模拟卷') + '</b><span class="tag purple">AI 卷</span>' + st.tag + '</div>' +
          '<div class="mini">' + fmtDate(e.createdAt) + ' · ' + esc(aiDifficultyText(e)) + ' · ' + (e.questions || []).length + ' 题 · ' + (e.durationMin || (e.config && e.config.duration) || 0) + ' 分钟' +
            (prompt ? ' · 提示词：' + esc(prompt.slice(0, 80)) + (prompt.length > 80 ? '…' : '') : ' · 无提示词') + '</div>' +
        '</div>' +
        '<div class="exam-hist-score">' +
          (!done ? '<b>—</b><span>' + (e.status === 'new' ? '未开考' : '未交卷') + '</span>' :
            '<b>' + fmtScore(score) + '<i>/' + fmtScore(total) + '</i></b><span>' + fmtScore(pct) + '%</span>') +
        '</div>' +
        '<div class="exam-hist-actions">' +
          '<a class="hs-btn hs-btn-sm hs-btn-secondary" href="#/exam/' + encodeURIComponent(e.id) + '">' + st.label + '</a>' +
          '<button type="button" class="hs-btn hs-btn-sm hs-btn-ghost exam-ai-del" data-ai-del="' + esc(e.id) + '" title="删除这份 AI 试卷" aria-label="删除这份 AI 试卷">' + ui.icon('trash') + '</button>' +
        '</div>' +
        '</div>';
    }).join('');
    return '<div class="card exam-ai-history" id="exam-ai-history">' +
      '<div class="exam-ai-batch">' +
        '<label class="exam-ai-check exam-ai-all"><input type="checkbox" id="exam-ai-select-all"> 全选</label>' +
        '<span class="mini" id="exam-ai-sel-count">已选 0 份</span>' +
        '<button type="button" class="hs-btn hs-btn-sm hs-btn-danger" id="exam-ai-del-selected" disabled>' + ui.icon('trash') + ' 删除选中</button>' +
      '</div>' + rows + '</div>';
  }

  function aiPreviewQuestionHtml(q, i) {
    const opts = q.type === 'choice' && (q.options || []).length
      ? '<div class="exam-ai-preview-opts">' + q.options.map((o, k) =>
        '<div class="exam-ai-preview-opt"><span class="k">' + 'ABCDEF'[k] + '</span><span>' + tex.richSafe(o) + '</span></div>').join('') + '</div>'
      : '';
    const steps = (q.steps || []).length
      ? '<ol class="steps exam-ai-preview-steps">' + q.steps.map(s =>
        '<li><div class="do">' + tex.richSafe(s.do || '') + '</div>' +
        (s.math ? renderFormula(s.math) : '') +
        (s.why ? '<div class="why">为什么：' + tex.richSafe(s.why) + '</div>' : '') + '</li>').join('') + '</ol>'
      : '';
    return '<article class="exam-ai-preview-q">' +
      '<div class="exam-q-meta exam-ai-preview-meta"><span class="exam-q-no">第 ' + (i + 1) + ' 题</span>' +
        '<span class="tag sub">' + (TYPE_NAME[q.type] || esc(q.type)) + '</span>' +
        '<span class="tag gold">' + fmtScore(q.score) + ' 分</span>' +
        (q.level ? '<span class="tag sub">' + esc(q.level) + '</span>' : '') +
        (q.kpName ? '<span class="tag blue">' + esc(q.kpName) + '</span>' : '') + '</div>' +
      '<div class="q-stem exam-stem">' + tex.richSafe(q.stem) + '</div>' + opts +
      '<details class="exam-ai-preview-key"><summary>看答案与解析</summary>' +
        '<div class="exam-ai-key-row"><b>答案：</b>' + tex.richSafe(q.type === 'choice' ? q.answer : (q.answer || '未提供')) + '</div>' +
        '<div class="exam-ai-key-explain">' + (q.explain ? tex.richSafe(q.explain) : '<span class="mini">没有解析</span>') + '</div>' +
        steps +
      '</details>' +
      '</article>';
  }

  function aiPreviewHtml(exam, result) {
    const warns = (result && result.warnings || []).length
      ? '<div class="exam-ai-preview-warn">' + result.warnings.map(w =>
        '<div>' + ui.icon('shield') + '<span>' + esc(w) + '</span></div>').join('') + '</div>'
      : '';
    return '<div class="exam-ai-preview">' +
      '<div class="exam-ai-preview-head"><span class="exam-kicker">' + ui.icon('sparkles') + ' 汐 · 出卷预览</span>' +
        '<h2>' + esc(exam.title) + '</h2>' +
        '<div class="exam-hero-tags"><span class="tag purple">AI 卷</span>' +
          '<span class="tag sub">' + esc(aiDifficultyText(exam)) + '</span>' +
          '<span class="tag sub">' + exam.questions.length + ' 题</span>' +
          '<span class="tag gold">' + fmtScore(exam.totalScore) + ' 分</span>' +
          '<span class="tag sub">' + exam.durationMin + ' 分钟</span></div>' +
        '<p class="mini">先检查题干、选项、答案和解析；确认后才会写入试卷库。现在不会开始计时，点「保存并开始」才开始倒计时。</p>' +
        warns + '</div>' +
      '<div class="exam-ai-preview-list">' + exam.questions.map((q, i) => aiPreviewQuestionHtml(q, i)).join('') + '</div>' +
      '<div class="exam-ai-preview-actions">' +
        '<button type="button" class="hs-btn hs-btn-lg hs-btn-primary" id="exam-ai-save-start">保存并开始' + ui.icon('arrow-right') + '</button>' +
        '<button type="button" class="hs-btn hs-btn-md hs-btn-secondary" id="exam-ai-save-only">仅保存，稍后再做</button>' +
        '<button type="button" class="hs-btn hs-btn-md hs-btn-ghost" id="exam-ai-regen">重新生成</button>' +
        '<button type="button" class="hs-btn hs-btn-md hs-btn-ghost" id="exam-ai-cancel">取消，不保存</button>' +
        '<span class="mini exam-ai-preview-msg" id="exam-ai-preview-msg"></span>' +
      '</div>' +
      '</div>';
  }

  function readAiForm() {
    const courseChip = document.querySelector('[data-ai-course].on');
    const diffBtn = document.querySelector('[data-ai-diff].on');
    const customEl = document.getElementById('exam-ai-diff-custom');
    const countEl = document.getElementById('exam-ai-count');
    const durBtn = document.querySelector('[data-ai-duration].on');
    const promptEl = document.getElementById('exam-ai-prompt');
    const count = clamp(Math.round(Number(countEl && countEl.value) || 0), 1, 30);
    if (countEl) countEl.value = String(count);
    return {
      courseId: courseChip ? courseChip.dataset.aiCourse : '',
      courseTitle: courseChip ? (courseChip.dataset.courseTitle || '') : '',
      bankCount: courseChip ? Number(courseChip.dataset.courseBank) || 0 : 0,
      difficulty: diffBtn ? diffBtn.dataset.aiDiff : '基础',
      difficultyNote: String(customEl && customEl.value || '').trim().slice(0, 80),
      count: count,
      duration: durBtn ? Number(durBtn.dataset.aiDuration) || 60 : 60,
      prompt: String(promptEl && promptEl.value || '').trim().slice(0, 500)
    };
  }

  /* ---------------- 页面：组卷设置 + 历史 ---------------- */
  window.Pages = window.Pages || {};
  window.Pages.exam = async function (id, route) {
    if (!id) return renderSetup(route);
    return renderDetail(id);
  };

  async function renderSetup(route) {
    const [courses, allQ, exams, allKps] = await Promise.all([
      store.courses(), store.all('questions'), store.all('exams'), store.all('kps')
    ]);
    const rules = (window.__BUILTIN__ && window.__BUILTIN__.mockRules) || {};
    const papers = Array.isArray(rules.papers) ? rules.papers : [];
    const qCount = {};
    allQ.forEach(q => {
      if (!String(q.stem || '').trim()) return;
      qCount[q.courseId] = (qCount[q.courseId] || 0) + 1;
    });
    const kpCount = {};
    allKps.forEach(k => {
      if (!k || !k.courseId) return;
      kpCount[k.courseId] = (kpCount[k.courseId] || 0) + 1;
    });
    const courseById = {};
    courses.forEach(c => { courseById[c.id] = c; });
    const sorted = courses.slice().sort((a, b) =>
      (a.kind === 'builtin' ? 0 : 1) - (b.kind === 'builtin' ? 0 : 1) ||
      String(a.title).localeCompare(String(b.title), 'zh'));

    const queryCourse = route && route.query ? String(route.query.get('course') || '') : '';
    const wanted = queryCourse.split(',').map(s => s.trim()).filter(Boolean);
    const selected = {};
    wanted.forEach(cid => { if (courseById[cid]) selected[cid] = true; });
    if (!Object.keys(selected).length) {
      sorted.filter(c => c.kind === 'builtin').forEach(c => { selected[c.id] = true; });
      if (!Object.keys(selected).length) {
        sorted.filter(c => qCount[c.id]).slice(0, 3).forEach(c => { selected[c.id] = true; });
      }
    }
    // AI 出卷默认选：URL 指定的课 → 有知识点的课 → 第一门课
    const aiWanted = wanted.find(cid => courseById[cid]);
    const aiFallback = sorted.find(c => kpCount[c.id]) || sorted[0] || null;
    const aiSelectedId = aiWanted || (aiFallback ? aiFallback.id : '');

    const paperCards = papers.map(p => {
      const total = paperTotal(p);
      const books = (p.books || []).map(b => {
        const c = courseById['builtin:' + b];
        return c ? c.title : b;
      });
      return '<article class="card exam-paper-card">' +
        '<div class="exam-paper-top"><span class="tag gold">' + ui.icon('exam') + ' 预设卷</span>' +
        '<span class="exam-paper-meta"><span class="tag sub">' + esc(p.duration || 0) + ' 分钟</span>' +
        '<span class="tag sub">' + fmtScore(total) + ' 分</span></span></div>' +
        '<h3>' + esc(p.title || '模拟卷') + '</h3>' +
        '<p class="mini exam-paper-desc">' + esc(p.desc || '') + '</p>' +
        '<div class="exam-part-chips">' + (p.parts || []).map(part => '<span class="tag sub">' + esc(partText(part)) + '</span>').join('') + '</div>' +
        '<div class="exam-paper-foot"><span class="mini exam-paper-books">' + esc(books.join(' · ')) + '</span>' +
        '<button type="button" class="hs-btn hs-btn-md hs-btn-secondary exam-paper-start" data-paper="' + esc(p.id) + '">开始这套' +
        ui.icon('arrow-right') + '</button></div>' +
        '</article>';
    }).join('');

    const courseChips = sorted.map(c => {
      const n = qCount[c.id] || 0;
      return '<button type="button" class="chip exam-course-chip' + (selected[c.id] ? ' on' : '') + '" data-course="' + esc(c.id) + '"' +
        (n ? '' : ' title="这门课还没有题目"') + '>' +
        '<span class="ec-dot ' + (c.kind === 'builtin' ? 'builtin' : 'upload') + '"></span>' +
        '<span class="ec-name">' + esc(c.title) + '</span><span class="ec-count">' + n + ' 题</span></button>';
    }).join('') || '<div class="mini">还没有课程。先去我的课程导入或上传课件。</div>';

    const countRow = (type, label, def) =>
      '<div class="exam-count-row"><div class="exam-count-label"><b>' + label + '</b><span class="mini">0–20 道</span></div>' +
      '<div class="exam-stepper"><button type="button" class="hs-btn hs-btn-sm hs-btn-secondary exam-step-btn" data-step="-1" data-target="exam-c-' + type + '" aria-label="减少' + label + '数量">−</button>' +
      '<input type="number" id="exam-c-' + type + '" min="0" max="20" step="1" inputmode="numeric" value="' + def + '">' +
      '<button type="button" class="hs-btn hs-btn-sm hs-btn-secondary exam-step-btn" data-step="1" data-target="exam-c-' + type + '" aria-label="增加' + label + '数量">+</button></div></div>';

    const durationChips = DURATIONS.map(d =>
      '<button type="button" class="chip' + (d === 120 ? ' on' : '') + '" data-duration="' + d + '">' + d + ' 分钟</button>').join('');

    const hist = exams.slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const aiList = hist.filter(e => e.kind === 'ai');
    const normalHist = hist.filter(e => e.kind !== 'ai');
    const histRows = normalHist.map(e => {
      const total = Number(e.totalScore) || 0;
      const score = Number(e.score) || 0;
      const pct = Number(e.percent) || 0;
      const doing = e.status === 'doing';
      const hasOpen = (e.questions || []).some(q => q.type === 'open');
      const needsEval = e.status === 'done' && !e.recorded && (e.pendingOpen || (e.questions || []).some(q => q.type === 'open' && !(e.grades && e.grades[q.qid] && e.grades[q.qid].score != null)));
      const needsWrite = e.status === 'done' && !e.recorded;
      const statusTag = doing ? '<span class="tag gold">进行中</span>' :
        needsEval ? '<span class="tag warn">待自评</span>' :
          needsWrite ? '<span class="tag warn">待写入</span>' : '<span class="tag ok">已完成</span>';
      const label = doing ? '继续答题' : needsEval ? '去自评' : needsWrite ? (hasOpen ? '完成评分' : '写入记录') : '查看结果';
      return '<div class="exam-hist-row">' +
        '<div class="exam-hist-main"><div class="exam-hist-title"><b>' + esc(e.title || '模拟考') + '</b>' + statusTag + '</div>' +
        '<div class="mini">' + fmtDate(e.createdAt) + ' · ' + (e.questions || []).length + ' 题 · ' +
        (doing ? '倒计时 ' + esc(e.durationMin || (e.config && e.config.duration) || 0) + ' 分钟' : '用时 ' + fmtDuration(e.usedMs)) + '</div></div>' +
        '<div class="exam-hist-score">' +
        (doing ? '<b>—</b><span>未交卷</span>' : '<b>' + fmtScore(score) + '<i>/' + fmtScore(total) + '</i></b><span>' + fmtScore(pct) + '%</span>') +
        '</div>' +
        '<div class="exam-hist-actions"><a class="hs-btn hs-btn-sm hs-btn-secondary" href="#/exam/' + encodeURIComponent(e.id) + '">' + label + '</a>' +
        '<button type="button" class="hs-btn hs-btn-sm hs-btn-ghost exam-hist-del" data-del-exam="' + esc(e.id) + '" title="删除这条记录" aria-label="删除这条记录">' + ui.icon('trash') + '</button></div>' +
        '</div>';
    }).join('');

    const totalQ = allQ.filter(q => String(q.stem || '').trim() && String(q.answer || '').trim()).length;
    const typeCount = { choice: 0, fill: 0, open: 0 };
    allQ.forEach(q => { if (typeCount[q.type] != null && String(q.stem || '').trim()) typeCount[q.type]++; });
    const missingTypes = ['choice', 'fill', 'open'].filter(t => !typeCount[t]).map(t => TYPE_FULL[t]);
    const bankNote = missingTypes.length
      ? '<div class="exam-bank-note">' + ui.icon('sparkles') + '<span>当前题库里暂无' + missingTypes.join('、') +
        '，预设卷与自定义卷会自动用其他题型补足；实际题型以每道题的标签为准。</span></div>'
      : '';
    const warning = totalQ ? '' :
      '<div class="card exam-callout warn"><b>题库还在准备中</b><div class="mini">内置课程第一次打开需要几秒灌库；也可以先上传课件，让汐出几道题。稍等片刻刷新一下。</div></div>';

    return '<div class="exam-page">' +
      '<a class="back" href="#/">' + ui.icon('arrow-left') + '学园首页</a>' +
      '<header class="exam-hero">' +
        '<div class="exam-hero-main">' +
          '<span class="exam-kicker">' + ui.icon('exam') + ' 沉浸考场</span>' +
          '<h1>全真模拟考</h1>' +
          '<p class="sub">按真实卷面组卷，限时作答。交卷后客观题自动判分、解答题自评，错题直接进错题本。</p>' +
        '</div>' +
        '<div class="exam-hero-tags"><span class="tag sub">题库 ' + (allQ.length || 0) + ' 题</span>' +
          '<span class="tag sub">历史 ' + hist.length + ' 次</span></div>' +
      '</header>' +
      warning +
      '<div class="section-head"><h2>选一套开始</h2><span class="mini">预设卷的题型、分值和时长来自站点的模拟卷规则</span></div>' +
      bankNote +
      '<div class="exam-paper-grid">' + paperCards + '</div>' +
      (papers.length ? '' : '<div class="card exam-callout warn"><b>没有找到预设卷规则</b><div class="mini">可以直接用下面的 AI 出卷或自定义组卷。</div></div>') +
      '<div class="section-head"><h2>AI 出卷</h2><span class="mini">汐按课程知识点现场命题 · 先预览再保存</span></div>' +
      aiCardHtml(sorted, kpCount, qCount, aiSelectedId) +
      '<div class="section-head"><h2>自定义组卷</h2><span class="mini">只抽所选课程、所选题型的题目</span></div>' +
      '<div class="card exam-setup-card">' +
        '<div class="exam-field"><div class="exam-field-head"><b>选择课程</b><span class="mini">可多选；右侧是现有题量</span></div>' +
          '<div class="exam-course-list" id="exam-course-list">' + courseChips + '</div></div>' +
        '<div class="exam-field"><div class="exam-field-head"><b>每科题量</b><span class="mini">0 表示不出这种题型</span></div>' +
          '<div class="exam-count-grid">' +
            countRow('choice', '选择题', DEFAULT_COUNTS.choice) +
            countRow('fill', '填空题', DEFAULT_COUNTS.fill) +
            countRow('open', '解答题', DEFAULT_COUNTS.open) +
          '</div></div>' +
        '<div class="exam-field"><div class="exam-field-head"><b>考试时长</b><span class="mini">到点自动交卷</span></div>' +
          '<div class="exam-duration-row">' + durationChips + '</div></div>' +
        '<div class="exam-field"><div class="exam-field-head"><b>计分方式</b><span class="mini">解答题交卷后自评</span></div>' +
          '<div class="seg exam-score-mode" id="exam-score-mode">' +
            '<button type="button" data-smode="standard" class="on">标准分 5 / 5 / 10</button>' +
            '<button type="button" data-smode="even">按题量均分 100</button>' +
          '</div></div>' +
        '<div class="exam-custom-total" id="exam-custom-total"></div>' +
        '<div class="exam-start-row"><button type="button" class="hs-btn hs-btn-lg hs-btn-primary" id="exam-start-custom">开始自定义模拟考' + ui.icon('arrow-right') + '</button>' +
          '<span class="mini">组好卷后立即开始计时</span></div>' +
        '<div class="exam-rules"><b>抽题规则</b><ul>' +
          '<li>从所选课程题库按题型随机抽题，优先选有标准答案的题；</li>' +
          '<li>同一个知识点最多 2 道题，避免一张卷反复考同一处；</li>' +
          '<li>某题型题库不够时，会循环复用现有题目补齐，并在开始后提示；</li>' +
          '<li>客观题自动判分，解答题按参考答案自评（可选思路点评）。</li>' +
        '</ul></div>' +
      '</div>' +
      '<div class="section-head"><h2>AI 出卷记录</h2><span class="mini">可勾选多份批量删除，只管理 AI 卷</span></div>' +
      aiHistoryHtml(aiList) +
      '<div class="section-head"><h2>历史记录</h2><span class="mini">普通模拟考与自定义组卷，按创建时间倒序，刷新或退出都能继续</span></div>' +
      '<div class="card exam-history">' + (histRows || ui.empty('还没有普通模拟考记录。预设卷、自定义组卷的结果会出现在这里；AI 卷在上方单独管理。', 'exam')) + '</div>' +
      '</div>';
  }

  /* ---------------- 答题卡 / 题目卡 ---------------- */
  function courseNamesOf(ex, courses) {
    const map = {};
    (courses || []).forEach(c => { map[c.id] = c.title; });
    return (ex.courseIds || []).map(id => map[id] || id).join('、');
  }

  function answerCardHtml(ex) {
    const answered = ex.questions.filter(q => isAnswered(ex.answers[q.qid])).length;
    const flagged = ex.questions.filter(q => ex.flags && ex.flags[q.qid]).length;
    const buttons = ex.questions.map((q, i) =>
      '<button type="button" class="exam-grid-btn' + (isAnswered(ex.answers[q.qid]) ? ' answered' : '') +
      ((ex.flags && ex.flags[q.qid]) ? ' flagged' : '') + '" data-jump="' + i + '" title="第 ' + (i + 1) + ' 题">' + (i + 1) + '</button>').join('');
    return '<div class="exam-side-inner">' +
      '<div class="exam-side-head"><b>答题卡</b><button type="button" class="hs-btn hs-btn-sm hs-btn-ghost exam-side-close" id="exam-side-close" title="收起">' + ui.icon('x') + '<span class="exam-side-close-text">收起</span></button></div>' +
      '<div class="exam-side-stats">' +
        '<span>已答 <b id="exam-card-answered">' + answered + '</b></span>' +
        '<span>未答 <b id="exam-card-left">' + (ex.questions.length - answered) + '</b></span>' +
        '<span>存疑 <b id="exam-card-flagged">' + flagged + '</b></span>' +
      '</div>' +
      '<div class="exam-grid" id="exam-grid">' + buttons + '</div>' +
      '<div class="exam-legend"><span><i class="lg done"></i>已答</span><span><i class="lg todo"></i>未答</span><span><i class="lg flag"></i>存疑</span></div>' +
      '<div class="mini exam-side-tip">点题号可以跳转；拿不准的先「标记存疑」，交卷前再回来检查。</div>' +
      '<button type="button" class="hs-btn hs-btn-lg hs-btn-primary exam-side-submit" id="exam-submit-side">' + ui.icon('check') + ' 交卷</button>' +
      '</div>';
  }

  function questionCardHtml(ex, q, i) {
    const val = ex.answers[q.qid] == null ? '' : ex.answers[q.qid];
    let body = '';
    if (q.type === 'choice') {
      body = '<div class="opts exam-opts">' + (q.options || []).map((o, k) => {
        const letter = 'ABCDEF'[k];
        const on = String(val).toUpperCase() === letter;
        return '<button type="button" class="opt exam-opt' + (on ? ' on' : '') + '" data-opt-idx="' + i + '" data-letter="' + letter + '">' +
          '<span class="k">' + letter + '</span><span>' + tex.richSafe(o) + '</span></button>';
      }).join('') + '</div>';
    } else if (q.type === 'fill') {
      body = '<input type="text" class="ans-input exam-fill" data-ans-idx="' + i + '" value="' + esc(val) + '"' +
        ' placeholder="填数值或表达式，例如 1/2、2pi" autocomplete="off">';
    } else {
      body = '<textarea class="ans-input exam-open" data-ans-idx="' + i + '" rows="6" placeholder="写出完整过程。交卷后按参考答案自评。">' + esc(val) + '</textarea>';
    }
    const flag = !!(ex.flags && ex.flags[q.qid]);
    return '<div class="q-card exam-q" id="exam-q-' + i + '" data-idx="' + i + '" tabindex="-1">' +
      '<div class="q-meta exam-q-meta"><span class="exam-q-no">第 ' + (i + 1) + ' 题</span>' +
        '<span class="tag sub">' + (TYPE_NAME[q.type] || q.type) + '</span>' +
        '<span class="tag gold">' + fmtScore(q.score) + ' 分</span>' +
        (q.level ? '<span class="tag sub">' + esc(q.level) + '</span>' : '') +
        '<span class="spacer"></span>' +
        '<button type="button" class="hs-btn hs-btn-sm hs-btn-ghost exam-flag' + (flag ? ' on' : '') + '" data-flag-idx="' + i + '">' + ui.icon('pin') + (flag ? ' 已标记存疑' : ' 标记存疑') + '</button>' +
      '</div>' +
      '<div class="q-stem exam-stem">' + tex.richSafe(q.stem) + '</div>' + body +
      '<div class="mini exam-q-note">' + ui.icon('cloud') + ' 答案实时保存；倒计时结束会自动交卷。</div>' +
      '</div>';
  }

  function introHtml(ex, courses) {
    const rules = (window.__BUILTIN__ && window.__BUILTIN__.mockRules) || {};
    const hints = rules.partHints || {};
    const types = ['choice', 'fill', 'open'].filter(t => ex.questions.some(q => q.type === t));
    const hasObjective = ex.questions.some(q => q.type !== 'open');
    const fallback = !!(ex.config && ex.config.fallback);
    return '<section class="card exam-intro">' +
      '<div class="exam-intro-top"><div class="exam-intro-title"><span class="exam-kicker">' + ui.icon('shield') + ' 考试须知</span>' +
        '<b>' + ex.questions.length + ' 题 · 满分 ' + fmtScore(ex.totalScore) + ' 分 · ' + (ex.durationMin || 0) + ' 分钟</b></div>' +
        '<span class="tag sub">' + (hasObjective ? '客观题自动判分' : '解答题自评') + '</span></div>' +
      '<div class="mini exam-intro-course">' + esc(courseNamesOf(ex, courses) || '综合') + '</div>' +
      (types.length ? '<div class="exam-intro-hints">' + types.map(t =>
        '<div><b>' + TYPE_FULL[t] + '</b>' + esc(hints[t] || '按题目要求作答。') + '</div>').join('') + '</div>' : '') +
      (fallback ? '<div class="exam-fallback-note">' + ui.icon('sparkles') + ' 当前题库缺少部分题型，本卷已用现有题型补足；实际题型以每道题左上角的标签为准。</div>' : '') +
      '<div class="mini exam-intro-foot">答案会实时保存。刷新、切走再回来，可以从「历史记录」继续；时间一到会自动交卷。</div>' +
      '</section>';
  }

  function renderDoing(ex, courses) {
    const questions = ex.questions.map((q, i) => questionCardHtml(ex, q, i)).join('');
    const left = Math.max(0, (ex.deadlineAt || 0) - Date.now());
    return '<div class="exam-page exam-page-doing">' +
      '<a class="back" href="#/exam">' + ui.icon('arrow-left') + '模拟考列表</a>' +
      '<div class="exam-bar" id="exam-bar">' +
        '<div class="exam-bar-title"><b title="' + esc(ex.title) + '">' + esc(ex.title) + '</b>' +
          '<span class="mini">' + ex.questions.length + ' 题 · 满分 ' + fmtScore(ex.totalScore) + ' 分</span></div>' +
        '<div class="exam-clock" id="exam-clock"><span>剩余</span><b>' + fmtClock(left / 1000) + '</b></div>' +
        '<div class="exam-bar-end">' +
          '<div class="exam-prog"><span>已答</span><b id="exam-prog">0 / ' + ex.questions.length + '</b></div>' +
          '<div class="exam-bar-actions">' +
            '<button type="button" class="hs-btn hs-btn-md hs-btn-secondary" id="exam-card-toggle" title="答题卡">' + ui.icon('list') + ' 答题卡</button>' +
            '<button type="button" class="hs-btn hs-btn-md hs-btn-secondary" id="exam-draft-btn" title="草稿纸">' + ui.icon('edit') + ' 草稿纸</button>' +
            '<button type="button" class="hs-btn hs-btn-lg hs-btn-primary" id="exam-submit-top">交卷</button>' +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div class="exam-layout" id="exam-layout">' +
        '<div class="exam-main">' + introHtml(ex, courses) + questions + '</div>' +
        '<aside class="exam-side" id="exam-side">' + answerCardHtml(ex) + '</aside>' +
      '</div>' +
      '<div class="exam-side-mask" id="exam-side-mask"></div>' +
      '<div class="exam-dock" id="exam-dock">' +
        '<button type="button" class="hs-btn hs-btn-md hs-btn-secondary" id="exam-dock-card">' + ui.icon('list') + ' 答题卡 <b class="exam-dock-count" id="exam-dock-count">0/' + ex.questions.length + '</b></button>' +
        '<button type="button" class="hs-btn hs-btn-md hs-btn-secondary" id="exam-dock-draft">' + ui.icon('edit') + ' 草稿纸</button>' +
        '<button type="button" class="hs-btn hs-btn-lg hs-btn-primary" id="exam-dock-submit">交卷</button>' +
      '</div>' +
      '</div>';
  }

  /* ---------------- 交卷 / 判分 / 写回 ---------------- */
  function gradeObjective(ex) {
    ex.grades = ex.grades || {};
    ex.questions.forEach(q => {
      if (q.type === 'open') return;
      const mine = String(ex.answers[q.qid] || '');
      const ok = q.type === 'choice'
        ? (!!mine && choiceLetter(q) === mine.trim().toUpperCase().slice(0, 1))
        : judgeFill(q, mine);
      ex.grades[q.qid] = { score: ok ? 1 : 0, correct: ok, auto: true };
    });
  }
  // 旧记录 / 缺字段兜底：只补客观题，不覆盖已有的解答题自评
  function ensureObjectiveGrades(ex) {
    ex.grades = ex.grades || {};
    ex.questions.forEach(q => {
      if (q.type === 'open') return;
      if (ex.grades[q.qid] && ex.grades[q.qid].score != null) return;
      const mine = String(ex.answers[q.qid] || '');
      const ok = q.type === 'choice'
        ? (!!mine && choiceLetter(q) === mine.trim().toUpperCase().slice(0, 1))
        : judgeFill(q, mine);
      ex.grades[q.qid] = { score: ok ? 1 : 0, correct: ok, auto: true };
    });
  }

  function recomputeTotals(ex) {
    let score = 0, total = 0, correct = 0, answered = 0, pending = 0;
    ex.questions.forEach(q => {
      const pts = Number(q.score) || 0;
      total += pts;
      const g = ex.grades && ex.grades[q.qid];
      const s = g && g.score != null ? Number(g.score) : null;
      if (s != null) {
        score += s * pts;
        if (s >= 0.5) correct++;
      } else if (q.type === 'open') pending++;
      if (isAnswered(ex.answers[q.qid])) answered++;
    });
    ex.totalScore = Math.round(total * 100) / 100;
    ex.score = Math.round(score * 100) / 100;
    ex.percent = total ? Math.round(score / total * 1000) / 10 : 0;
    ex.correctCount = correct;
    ex.answeredCount = answered;
    ex.pendingOpen = ex.status === 'done' && pending > 0;
    return ex;
  }

  async function finalizeExam(ex) {
    if (ex.recorded) return ex;
    let failed = 0;
    const done = new Set(Array.isArray(ex.recordedQids) ? ex.recordedQids.map(String) : []);
    const per = ex.questions.length ? Math.max(1000, Math.round((ex.usedMs || 0) / ex.questions.length)) : 0;
    for (const q of ex.questions) {
      if (done.has(String(q.qid))) continue;
      const g = ex.grades && ex.grades[q.qid];
      // 解答题还没自评时先不写回，客观题交卷即可立即进错题本/掌握度。
      if (q.type === 'open' && !(g && g.score != null)) continue;
      const score = g && g.score != null ? Number(g.score) : 0;
      let kp = null;
      try { kp = await store.get('kps', q.kpId); } catch (e) { kp = null; }
      if (!kp) kp = { id: q.kpId || ('examkp:' + q.qid), courseId: q.courseId || '', name: q.kpName || '模拟考' };
      const snap = {
        id: q.qid, type: q.type, level: q.level, stem: q.stem, options: q.options || [],
        answer: q.answer, explain: q.explain, steps: q.steps || [], hints: q.hints || []
      };
      try {
        await learn.recordAttempt({
          q: snap, kp: kp, kpId: kp.id, courseId: q.courseId || kp.courseId,
          score: score, answer: String(ex.answers[q.qid] || ''),
          source: 'exam', durationMs: per
        });
        done.add(String(q.qid));
      } catch (e) {
        failed++;
      }
    }
    ex.recordedQids = Array.from(done);
    const pendingOpen = ex.questions.some(q => {
      const g = ex.grades && ex.grades[q.qid];
      return q.type === 'open' && !(g && g.score != null);
    });
    ex.pendingOpen = pendingOpen;
    ex.recorded = !pendingOpen;
    if (ex.recorded) ex.recordedAt = Date.now();
    ex.recordedErrors = failed;
    recomputeTotals(ex);
    await store.put('exams', JSON.parse(JSON.stringify(ex)));
    return ex;
  }

  /* ---------------- 四段式解析 ---------------- */
  function breakthroughHtml(q) {
    const stem = String(q.stem || '');
    const words = ['求', '证明', '计算', '判断', '讨论', '化简', '极限', '导数', '微分', '积分', '概率',
      '分布', '矩阵', '行列式', '特征值', '特征向量', '收敛', '连续', '可导', '单调', '极值', '最值',
      '不等式', '方程', '函数', '递推', '级数'];
    const hits = [];
    words.forEach(w => { if (stem.indexOf(w) >= 0 && hits.indexOf(w) < 0) hits.push(w); });
    const firstDo = q.steps && q.steps[0] && q.steps[0].do ? q.steps[0].do : '';
    const tip = firstDo || firstSentence(q.explain) || '先把题干里的条件逐条翻译成数学式子，再想它属于哪一类题型。';
    return '<div class="exfour-key">' + (hits.length
      ? '题干关键词：' + hits.slice(0, 5).map(w => '<span class="tag sub">' + esc(w) + '</span>').join('')
      : '先把已知条件和所求目标分开列出来。') + '</div>' +
      '<div class="exfour-prose">' + tex.richSafe(tip) + '</div>';
  }

  function toolsHtml(q) {
    const text = [q.explain || '', (q.steps || []).map(s => (s.do || '') + ' ' + (s.math || '') + ' ' + (s.why || '')).join(' ')].join(' ');
    const re = /(洛必达|等价无穷小|泰勒|麦克劳林|拉格朗日|柯西|罗尔|分部积分|换元|凑微分|隐函数|全概率|贝叶斯|条件概率|分布函数|概率密度|特征值|特征向量|行列式|初等变换|极大无关组|施密特|二次型|正定|全微分|链式法则|夹逼|单调有界|比值判别法|根值判别法|比较判别法|导数定义|定积分定义|积分中值)/g;
    const tools = [];
    let m;
    while ((m = re.exec(text))) if (tools.indexOf(m[1]) < 0) tools.push(m[1]);
    const formulas = [];
    (q.steps || []).forEach(s => {
      const f = String(s.math || '').trim();
      if (f && formulas.indexOf(f) < 0) formulas.push(f);
    });
    let h = '';
    if (tools.length) h += '<div class="exfour-tools">' + tools.slice(0, 6).map(t => '<span class="tag purple">' + esc(t) + '</span>').join('') + '</div>';
    if (formulas.length) {
      h += '<div class="exfour-formulas">' + formulas.slice(0, 4).map(f => renderFormula(f)).join('') + '</div>';
    }
    if (!h) h = '<div class="exfour-prose">' + tex.richSafe(firstSentence(q.explain) || '把题目涉及的定义、公式先写在草稿纸上，再开始变形。') + '</div>';
    return h;
  }

  function stepsHtml(q) {
    if (q.steps && q.steps.length) {
      return '<ol class="steps exfour-steps">' + q.steps.map(s =>
        '<li><div class="do">' + tex.richSafe(s.do || '') + '</div>' +
        (s.math ? renderFormula(s.math) : '') +
        (s.why ? '<div class="why">为什么：' + tex.richSafe(s.why) + '</div>' : '') +
        '</li>').join('') + '</ol>';
    }
    const lines = String(q.explain || '').replace(/\r/g, '').split(/\n+/).filter(x => x.trim());
    if (!lines.length) return '<div class="mini">这道题没有提供步骤解析，可以先看正确答案倒推每一步。</div>';
    return '<div class="exfour-prose">' + lines.map(line => '<div>' + tex.richSafe(line) + '</div>').join('') + '</div>';
  }

  function pitfallsHtml(q) {
    const arr = splitSentences(q.explain || '').filter(s => /(注意|易错|小心|勿|不要|不能|别把|陷阱|坑|谨防)/.test(s)).slice(0, 4);
    const list = arr.length ? arr : GENERIC_PITFALLS;
    return '<ul class="exfour-pitfalls">' + list.map(s => '<li>' + tex.richSafe(s) + '</li>').join('') + '</ul>';
  }

  function fourSections(q) {
    return '<section class="exfour-sec exfour-analyze"><h4><span class="exfour-badge">' + ui.icon('search') + '审题</span><span>第一步 · 找突破口</span></h4>' + breakthroughHtml(q) + '</section>' +
      '<section class="exfour-sec exfour-tools"><h4><span class="exfour-badge">' + ui.icon('book-open') + '公式</span><span>第二步 · 准备工具箱</span></h4>' + toolsHtml(q) + '</section>' +
      '<section class="exfour-sec exfour-calc"><h4><span class="exfour-badge">' + ui.icon('edit') + '演算</span><span>第三步 · 一步一步算</span></h4>' + stepsHtml(q) + '</section>' +
      '<section class="exfour-sec exfour-trap"><h4><span class="exfour-badge">' + ui.icon('shield') + '易错</span><span>第四步 · 汐的避坑提醒</span></h4>' + pitfallsHtml(q) + '</section>';
  }

  function fourSectionsAI(d) {
    d = d || {};
    const tools = Array.isArray(d.tools) ? d.tools.map(String).filter(Boolean) : [];
    const steps = Array.isArray(d.steps) ? d.steps : [];
    const pitfalls = Array.isArray(d.pitfalls) ? d.pitfalls.map(String).filter(Boolean) : [];
    return '<section class="exfour-sec exfour-analyze"><h4><span class="exfour-badge">' + ui.icon('search') + '审题</span><span>第一步 · 找突破口</span></h4>' +
        '<div class="exfour-prose">' + tex.richSafe(d.breakthrough || '先圈出题干的条件和问题，再判断它考的是哪一类模型。') + '</div></section>' +
      '<section class="exfour-sec exfour-tools"><h4><span class="exfour-badge">' + ui.icon('book-open') + '公式</span><span>第二步 · 准备工具箱</span></h4>' +
        (tools.length ? '<div class="exfour-tools">' + tools.map(t => '<span class="tag purple">' + tex.richSafe(t) + '</span>').join('') + '</div>' :
          '<div class="exfour-prose">' + tex.richSafe('把这道题会用到的定义、公式先写出来。') + '</div>') + '</section>' +
      '<section class="exfour-sec exfour-calc"><h4><span class="exfour-badge">' + ui.icon('edit') + '演算</span><span>第三步 · 一步一步算</span></h4>' +
        (steps.length ? '<ol class="steps exfour-steps">' + steps.map(s =>
          '<li><div class="do">' + tex.richSafe(s.do || '') + '</div>' +
          (s.math ? renderFormula(s.math) : '') +
          (s.why ? '<div class="why">为什么：' + tex.richSafe(s.why) + '</div>' : '') + '</li>').join('') + '</ol>' :
          '<div class="exfour-prose">' + tex.richSafe('这一步没有拿到更细的拆解，先按原解析一步步对照。') + '</div>') + '</section>' +
      '<section class="exfour-sec exfour-trap"><h4><span class="exfour-badge">' + ui.icon('shield') + '易错</span><span>第四步 · 汐的避坑提醒</span></h4>' +
        '<ul class="exfour-pitfalls">' + (pitfalls.length ? pitfalls.map(s => '<li>' + tex.richSafe(s) + '</li>').join('') :
          GENERIC_PITFALLS.map(s => '<li>' + esc(s) + '</li>').join('')) + '</ul></section>';
  }

  /* ---------------- 结果页 ---------------- */
  function answerDisplay(q, val) {
    const v = String(val == null ? '' : val).trim();
    if (!v) return '<span class="exam-blank">未作答</span>';
    if (q.type === 'choice') {
      const letter = v.toUpperCase().slice(0, 1);
      const idx = 'ABCDEF'.indexOf(letter);
      const opt = idx >= 0 ? (q.options && q.options[idx]) || '' : '';
      return '<b class="exam-choice-letter">' + esc(letter) + '</b>' + (opt ? '<span class="exam-opt-text">' + tex.richSafe(opt) + '</span>' : '');
    }
    return '<div class="exam-ans-text">' + tex.richSafe(v) + '</div>';
  }

  function verdictOf(ex, q) {
    const g = ex.grades && ex.grades[q.qid];
    const s = g && g.score != null ? Number(g.score) : null;
    if (s == null) return { cls: 'pending', label: '待自评' };
    if (!isAnswered(ex.answers[q.qid])) return { cls: 'bad', label: '未作答' };
    if (s >= 1) return { cls: 'ok', label: '答对' };
    if (s > 0) return { cls: 'partial', label: '部分正确' };
    return { cls: 'bad', label: '答错' };
  }

  function resultAskBtn(q, i, mine) {
    const ctx = [
      '题型：' + (TYPE_FULL[q.type] || q.type),
      '题干：' + q.stem,
      '我的答案：' + (mine ? String(mine) : '未作答'),
      '正确答案：' + q.answer,
      '解析：' + (q.explain || ''),
      (q.steps || []).length ? '原步骤：\n' + q.steps.map((s, k) => (k + 1) + '. ' + [s.do, s.math, s.why ? '为什么：' + s.why : ''].filter(Boolean).join('｜')).join('\n') : ''
    ].filter(Boolean).join('\n').slice(0, 2400);
    return '<button type="button" class="hs-btn hs-btn-sm hs-btn-soft ask-btn" data-ask="1" data-ask-kp="' + esc(q.kpId || '') + '" data-ask-name="' + esc(q.kpName || '') + '"' +
      ' data-ask-q="' + esc(q.qid) + '" data-ask-title="' + esc('模拟考第 ' + (i + 1) + ' 题') + '"' +
      ' data-ask-context="' + esc(ctx) + '">' + ui.icon('chat') + ' 这题解析没看懂，问汐</button>';
  }

  function resultCardHtml(ex, q, i) {
    const g = ex.grades && ex.grades[q.qid];
    const score = g && g.score != null ? Number(g.score) : null;
    const pts = score == null ? '待自评' : fmtScore(score * (Number(q.score) || 0));
    const v = verdictOf(ex, q);
    const mine = ex.answers[q.qid];
    const open = v.cls !== 'ok';
    const mineCls = v.cls === 'ok' ? ' is-good' : v.cls === 'partial' ? ' is-half' : '';
    return '<div class="q-card exam-result-q" data-idx="' + i + '">' +
      '<div class="q-meta exam-q-meta"><span class="exam-q-no">第 ' + (i + 1) + ' 题</span>' +
        '<span class="tag sub">' + (TYPE_NAME[q.type] || q.type) + '</span>' +
        '<span class="tag gold">' + fmtScore(q.score) + ' 分</span>' +
        '<span class="tag ' + (v.cls === 'ok' ? 'ok' : v.cls === 'partial' ? 'gold' : 'warn') + '">' + v.label + '</span>' +
        '<span class="spacer"></span><span class="mini exam-result-pts">本题得分 <b>' + pts + '</b> / ' + fmtScore(q.score) + '</span></div>' +
      '<div class="q-stem exam-stem">' + tex.richSafe(q.stem) + '</div>' +
      '<div class="exam-answer-grid">' +
        '<div class="exam-answer-cell is-mine' + mineCls + '"><span class="exam-cell-label">你的答案</span>' + answerDisplay(q, mine) + '</div>' +
        '<div class="exam-answer-cell is-key"><span class="exam-cell-label">正确答案</span>' + answerDisplay(q, q.type === 'choice' ? choiceLetter(q) : q.answer) + '</div>' +
      '</div>' +
      '<details class="exam-four-wrap"' + (open ? ' open' : '') + '>' +
        '<summary><span class="exfour-sum-dots" aria-hidden="true"><i class="d1"></i><i class="d2"></i><i class="d3"></i><i class="d4"></i></span>' +
        '<span>四段式精讲 · 审题 / 公式 / 演算 / 易错</span></summary>' +
        '<div class="exam-four" data-idx="' + i + '">' + fourSections(q) + '</div>' +
      '</details>' +
      '<div class="exam-result-actions">' +
        (ai.state.enabled ? '<button type="button" class="hs-btn hs-btn-sm hs-btn-soft" data-ai-explain="' + i + '">' + ui.icon('sparkles') + ' 汐 · 伴学笔记重写精讲</button>' : '') +
        resultAskBtn(q, i, mine) +
      '</div>' +
      '</div>';
  }

  function typeStats(ex) {
    const out = {};
    ['choice', 'fill', 'open'].forEach(t => { out[t] = { n: 0, got: 0, total: 0, correct: 0, pending: 0 }; });
    ex.questions.forEach(q => {
      const row = out[q.type];
      if (!row) return;
      row.n++;
      row.total += Number(q.score) || 0;
      const g = ex.grades && ex.grades[q.qid];
      if (g && g.score != null) {
        row.got += Number(g.score) * (Number(q.score) || 0);
        if (Number(g.score) >= 0.5) row.correct++;
      } else if (q.type === 'open') row.pending++;
    });
    return out;
  }

  function selfEvalHtml(ex) {
    const opens = ex.questions.map((q, i) => ({ q: q, i: i })).filter(x => x.q.type === 'open');
    if (!opens.length) return '';
    return '<div class="card exam-selfeval" id="exam-selfeval">' +
      '<div class="exam-selfeval-head"><div class="exam-selfeval-main">' +
        '<span class="exam-kicker">' + ui.icon('edit') + ' 解答题自评</span>' +
        '<h2>对照参考答案，给自己打分</h2>' +
        '<p class="mini">按 0 / 0.5 / 1 三档打分。全部评完后点「完成评分」，才会统一写入掌握度和错题本。</p></div>' +
        '<span class="tag warn" id="exam-eval-progress">已评 0 / ' + opens.length + '</span></div>' +
      opens.map(x => {
        const q = x.q, i = x.i;
        const g = ex.grades && ex.grades[q.qid];
        const val = g && g.score != null ? Number(g.score) : null;
        const mine = ex.answers[q.qid];
        return '<div class="exam-eval-block" data-eval-idx="' + i + '">' +
          '<div class="q-meta exam-q-meta"><span class="exam-q-no">第 ' + (i + 1) + ' 题</span><span class="tag gold">' + fmtScore(q.score) + ' 分</span></div>' +
          '<div class="q-stem exam-stem">' + tex.richSafe(q.stem) + '</div>' +
          '<div class="exam-answer-grid">' +
            '<div class="exam-answer-cell is-mine"><span class="exam-cell-label">你的解答</span>' + answerDisplay(q, mine) + '</div>' +
            '<div class="exam-answer-cell is-key"><span class="exam-cell-label">参考答案</span>' + answerDisplay(q, q.answer) + '</div>' +
          '</div>' +
          '<div class="exam-eval-btns">' +
            [1, 0.5, 0].map(sc => '<button type="button" class="hs-btn hs-btn-md hs-btn-secondary exam-eval-btn" data-eval-score="' + sc + '" data-idx="' + i + '">' +
              (sc === 1 ? '答对了 · 满分' : sc === 0.5 ? '答对一半 · 半分' : '没答对 · 0 分') + '</button>').join('') +
            '<span class="mini exam-eval-pts" id="eval-pts-' + i + '">' + (val == null ? '待自评' : '本题 ' + fmtScore(val * (Number(q.score) || 0)) + ' / ' + fmtScore(q.score) + ' 分') + '</span>' +
          '</div>' +
          '<div class="exam-eval-panel">' +
            '<div class="mini exam-eval-ai" id="eval-ai-' + i + '"></div>' +
            (ai.state.enabled && isAnswered(mine) ? '<button type="button" class="hs-btn hs-btn-sm hs-btn-soft" data-ai-grade="' + i + '">' + ui.icon('sparkles') + ' 汐 · 伴学笔记点评思路</button>' : '') +
          '</div>' +
          '</div>';
      }).join('') +
      '<div class="exam-eval-foot"><span class="mini">小提醒：自评宽松只会骗过自己，错题本要多练几遍才真的有用。</span>' +
        '<button type="button" class="hs-btn hs-btn-lg hs-btn-primary" id="exam-finish-eval" disabled>完成评分并写入记录</button></div>' +
      '</div>';
  }

  function renderResults(ex, courses) {
    ensureObjectiveGrades(ex);
    recomputeTotals(ex);
    const pending = !ex.recorded && !!ex.pendingOpen;
    const hasOpen = ex.questions.some(q => q.type === 'open');
    const stats = typeStats(ex);
    const typeOrder = ['choice', 'fill', 'open'].filter(t => stats[t].n > 0);
    const answered = ex.answeredCount || 0;
    const total = ex.totalScore || 0;
    const correctRate = ex.questions.length ? Math.round((ex.correctCount || 0) / ex.questions.length * 100) : 0;
    const statusLabel = pending ? '待自评' : ex.recorded ? '已完成' : '待写入';
    const statusCls = pending ? 'warn' : ex.recorded ? 'ok' : 'gold';
    const notice = ex.recorded
      ? '<div class="exam-notice ok">' + ui.icon('check') + ' 作答记录已写入：答错的题已自动加入错题本，掌握度也已更新。' +
        (ex.recordedErrors ? '<span class="mini">（有 ' + ex.recordedErrors + ' 题的知识点已被删除，掌握度未能写入）</span>' : '') + '</div>'
      : pending
        ? '<div class="exam-notice warn">' + ui.icon('sparkles') + ' 还有解答题等你自评，评完并点「完成评分」后，错题和掌握度才会写入。</div>'
        : hasOpen
          ? '<div class="exam-notice warn">' + ui.icon('sparkles') + ' 自评已完成，点「完成评分并写入记录」后，错题和掌握度才会写入。</div>'
          : '<div class="exam-notice warn">' + ui.icon('sparkles') + ' 这份卷子的记录还没写入，点「重试写入记录」补上错题和掌握度。</div>';

    const breakdown = '<div class="card exam-breakdown"><div class="exam-break-head"><h3>分段得分</h3>' +
      '<span class="mini">已答 ' + answered + ' / ' + ex.questions.length + ' 题</span></div><div class="exam-break-grid">' +
      typeOrder.map(t => {
        const s = stats[t];
        const pct = s.total ? Math.round(s.got / s.total * 100) : 0;
        return '<div class="exam-break is-' + t + '"><div class="exam-break-top"><span class="tag ' +
          (t === 'choice' ? 'blue' : t === 'fill' ? 'purple' : 'gold') + '">' + TYPE_FULL[t] + '</span>' +
          '<span class="mini">' + s.n + ' 题 · 得 ' + fmtScore(s.got) + ' / ' + fmtScore(s.total) + ' 分</span></div>' +
          ui.bar(pct) +
          '<div class="mini">答对 ' + s.correct + ' 题' + (s.pending ? ' · ' + s.pending + ' 题待自评' : '') + '</div></div>';
      }).join('') + '</div></div>';

    return '<div class="exam-page">' +
      '<a class="back" href="#/exam">' + ui.icon('arrow-left') + '模拟考列表</a>' +
      '<div class="card exam-result-hero">' +
        '<div class="exam-hero-top"><div class="exam-hero-main">' +
          '<span class="exam-kicker">' + ui.icon('award') + ' 成绩单</span>' +
          '<h1 class="exam-hero-title">' + esc(ex.title) + '</h1>' +
          '<div class="exam-big-score"><b id="exam-hero-score">' + fmtScore(ex.score) + '</b><span>/ ' + fmtScore(total) + ' 分</span></div></div>' +
          '<div class="exam-hero-side"><div class="exam-metric"><b id="exam-hero-pct">' + fmtScore(ex.percent) + '</b><span>% 得分率</span></div>' +
          '<div class="mini">用时 ' + fmtDuration(ex.usedMs) + ' · 正确率 <b id="exam-hero-acc">' + correctRate + '%</b></div>' +
          '<div class="mini">答对 ' + (ex.correctCount || 0) + ' / ' + ex.questions.length + ' 题</div></div></div>' +
        '<div class="progress-track exam-score-track"><div class="progress-fill" id="exam-hero-fill" style="width:' + Math.max(0, Math.min(100, ex.percent || 0)) + '%"></div></div>' +
        '<div class="exam-hero-tags"><span class="tag ' + statusCls + '">' + statusLabel + '</span>' +
          '<span class="tag sub">' + ex.questions.length + ' 题</span><span class="tag sub">' + (ex.durationMin || 0) + ' 分钟卷</span>' +
          (ex.config && ex.config.fallback ? '<span class="tag gold">题型已补足</span>' : '') +
          '<span class="tag sub">' + fmtDate(ex.submittedAt || ex.createdAt) + '</span></div>' +
        notice +
        '<div class="exam-hero-actions">' +
          '<button type="button" class="hs-btn hs-btn-md hs-btn-primary" id="exam-retry">' + ui.icon('refresh') + ' 再考一次</button>' +
          '<a class="hs-btn hs-btn-md hs-btn-secondary" href="#/wrongs">' + ui.icon('target') + ' 去错题本</a>' +
          '<a class="hs-btn hs-btn-md hs-btn-ghost" href="#/">' + ui.icon('home') + ' 回首页</a>' +
          (!ex.recorded && !hasOpen ? '<button type="button" class="hs-btn hs-btn-md hs-btn-secondary" id="exam-retry-record">' + ui.icon('check') + ' 重试写入记录</button>' : '') +
          '<span class="mini exam-hero-note">错题三连对（间隔至少 1 天）才会从错题本「斩杀」。</span>' +
        '</div>' +
      '</div>' +
      (ex.recorded ? '' : selfEvalHtml(ex)) +
      breakdown +
      '<div class="section-head"><h2>逐题精讲</h2><span class="mini">先看错题，再看做对的；每道题都能问汐</span></div>' +
      ex.questions.map((q, i) => resultCardHtml(ex, q, i)).join('') +
      '</div>';
  }

  // 仅保存、尚未开考的卷（当前主要是 AI 卷）：先给预览和「开始答题」，不提前计时
  function renderReady(ex, courses) {
    const qs = ex.questions || [];
    const preview = qs.map((q, i) => {
      const opts = q.type === 'choice' && (q.options || []).length
        ? '<div class="exam-ready-opts">' + q.options.map((o, k) =>
          '<div class="exam-ready-opt"><span class="k">' + 'ABCDEF'[k] + '</span><span>' + tex.richSafe(o) + '</span></div>').join('') + '</div>'
        : '';
      return '<div class="q-card exam-ready-q">' +
        '<div class="q-meta exam-q-meta"><span class="exam-q-no">第 ' + (i + 1) + ' 题</span>' +
          '<span class="tag sub">' + (TYPE_NAME[q.type] || esc(q.type)) + '</span>' +
          '<span class="tag gold">' + fmtScore(q.score) + ' 分</span>' +
          (q.level ? '<span class="tag sub">' + esc(q.level) + '</span>' : '') + '</div>' +
        '<div class="q-stem exam-stem">' + tex.richSafe(q.stem) + '</div>' + opts +
        '</div>';
    }).join('');
    const prompt = String(ex.sourcePrompt || '').trim();
    return '<div class="exam-page">' +
      '<a class="back" href="#/exam">' + ui.icon('arrow-left') + '模拟考列表</a>' +
      '<div class="card exam-result-hero exam-ready-hero">' +
        '<div class="exam-hero-top"><div class="exam-hero-main">' +
          '<span class="exam-kicker">' + ui.icon(ex.kind === 'ai' ? 'sparkles' : 'exam') + ' ' + (ex.kind === 'ai' ? 'AI 卷已保存' : '试卷已保存') + '</span>' +
          '<h1 class="exam-hero-title">' + esc(ex.title || '模拟卷') + '</h1></div>' +
          '<div class="exam-hero-side"><div class="exam-metric"><b>' + qs.length + '</b><span>道题</span></div>' +
          '<div class="mini">满分 ' + fmtScore(ex.totalScore) + ' 分 · ' + (ex.durationMin || 0) + ' 分钟</div></div></div>' +
        '<div class="exam-hero-tags"><span class="tag gold">未开始</span>' +
          (ex.kind === 'ai' ? '<span class="tag purple">AI 卷</span>' : '') +
          '<span class="tag sub">' + esc(aiDifficultyText(ex)) + '</span>' +
          '<span class="tag sub">' + esc(courseNamesOf(ex, courses) || '综合') + '</span>' +
          '<span class="tag sub">' + fmtDate(ex.createdAt) + '</span></div>' +
        (prompt ? '<div class="exam-ready-prompt"><b>出卷提示词</b><div class="mini">' + esc(prompt) + '</div></div>' : '') +
        '<div class="exam-notice">' + ui.icon('clock') + ' 这份卷还没开考。点「开始答题」后才开始倒计时；现在可以先检查题目和题型。</div>' +
        '<div class="exam-hero-actions">' +
          '<button type="button" class="hs-btn hs-btn-lg hs-btn-primary" id="exam-start-saved">' + ui.icon('play') + ' 开始答题</button>' +
          '<a class="hs-btn hs-btn-md hs-btn-secondary" href="#/exam">' + ui.icon('arrow-left') + ' 回列表</a>' +
          '<span class="mini exam-hero-note">开始后答案实时保存，倒计时结束自动交卷。</span>' +
        '</div>' +
      '</div>' +
      '<div class="section-head"><h2>试卷预览</h2><span class="mini">只显示题干和选项；答案与解析在交卷后给出</span></div>' +
      preview +
      '</div>';
  }

  async function renderDetail(id) {
    const ex = await store.get('exams', id);
    if (!ex) return '<div class="exam-page"><div class="card exam-callout warn"><b>找不到这份模拟卷</b><div class="mini">可能已经被删除，或者这个链接来自另一台设备。</div>' +
      '<p><a class="hs-btn hs-btn-md hs-btn-secondary" href="#/exam">' + ui.icon('arrow-left') + ' 回模拟考列表</a></p></div></div>';
    const courses = await store.courses();
    if (ex.status === 'new') return renderReady(ex, courses);
    if (ex.status === 'doing') {
      ex.answers = ex.answers || {}; ex.flags = ex.flags || {};
      return renderDoing(ex, courses);
    }
    ex.answers = ex.answers || {};
    ensureObjectiveGrades(ex);
    return renderResults(ex, courses);
  }

  /* ---------------- mounted：组卷页 ---------------- */
  window.Pages.exam.mounted = async function (id, route) {
    if (id) return mountDetail(id);
    return mountSetup(route);
  };

  async function mountSetup(route) {
    document.body.classList.remove('exam-side-open');
    window.scrollTo(0, 0);
    customPreview();
    const rules = (window.__BUILTIN__ && window.__BUILTIN__.mockRules) || {};
    const papers = Array.isArray(rules.papers) ? rules.papers : [];
    let starting = false;

    document.querySelectorAll('[data-paper]').forEach(btn => {
      btn.onclick = async () => {
        if (starting) return;
        const paper = papers.find(p => p.id === btn.dataset.paper);
        if (!paper) return;
        starting = true; btn.disabled = true;
        try { await startPaper(paper); }
        catch (e) { ui.noticeBox('组卷失败：' + esc(e.message)); }
        finally { starting = false; btn.disabled = false; }
      };
    });

    document.querySelectorAll('[data-course]').forEach(chip => {
      chip.onclick = () => { chip.classList.toggle('on'); customPreview(); };
    });
    document.querySelectorAll('[data-step]').forEach(btn => {
      btn.onclick = () => {
        const inp = document.getElementById(btn.dataset.target);
        if (!inp) return;
        const next = clamp((Number(inp.value) || 0) + Number(btn.dataset.step || 0), 0, 20);
        inp.value = String(next);
        customPreview();
      };
    });
    ['choice', 'fill', 'open'].forEach(t => {
      const inp = document.getElementById('exam-c-' + t);
      if (inp) inp.addEventListener('input', () => {
        inp.value = String(clamp(Math.round(Number(inp.value) || 0), 0, 20));
        customPreview();
      });
    });
    document.querySelectorAll('[data-duration]').forEach(btn => {
      btn.onclick = () => {
        document.querySelectorAll('[data-duration]').forEach(b => b.classList.toggle('on', b === btn));
        customPreview();
      };
    });
    document.querySelectorAll('[data-smode]').forEach(btn => {
      btn.onclick = () => {
        document.querySelectorAll('[data-smode]').forEach(b => b.classList.toggle('on', b === btn));
        customPreview();
      };
    });
    const start = document.getElementById('exam-start-custom');
    if (start) start.onclick = async () => {
      if (starting) return;
      starting = true; start.disabled = true;
      try { await startCustom(); }
      catch (e) { ui.noticeBox('组卷失败：' + esc(e.message)); }
      finally { starting = false; start.disabled = false; }
    };
    document.querySelectorAll('[data-del-exam]').forEach(btn => {
      btn.onclick = async () => {
        const ok = await ui.confirmBox('删除这条模拟考记录？<br><span class="mini">答题记录和成绩会一起删除，不能恢复。</span>', { ok: '删除', cancel: '留着' });
        if (!ok) return;
        await store.del('exams', btn.dataset.delExam);
        ui.toast('已删除');
        MLS.app.render();
      };
    });
    customPreview();
    mountAiCard();
    mountAiList();
  }

  /* ---------------- mounted：AI 出卷卡片 / AI 卷列表 ---------------- */
  function mountAiCard() {
    const card = document.getElementById('exam-ai-card');
    if (!card) return;
    const genBtn = document.getElementById('exam-ai-gen');
    const statusEl = document.getElementById('exam-ai-status');
    const errorEl = document.getElementById('exam-ai-error');
    const promptEl = document.getElementById('exam-ai-prompt');
    const promptCount = document.getElementById('exam-ai-prompt-count');
    const countEl = document.getElementById('exam-ai-count');
    const mountSeq = ++aiMountSeq;
    let busy = false, lastForm = null, runToken = 0;

    function paintEngine() {
      const box = document.getElementById('exam-ai-engine');
      if (!box) return;
      const st = ai.state || {};
      if (!st.checkedAt) { box.innerHTML = '<span class="tag sub">检测伴学引擎…</span>'; return; }
      if (!st.available) {
        box.innerHTML = '<span class="tag warn">后端未连接</span><span class="mini">先运行 node server/index.js</span>';
        return;
      }
      if (!st.enabled) {
        box.innerHTML = '<span class="tag warn">未配置 Key</span><a class="mini exam-ai-settings-link" href="#/settings">去设置</a>';
        return;
      }
      box.innerHTML = '<span class="tag ok">汐已接通</span><span class="mini">' + esc(st.byok ? (st.model || '自带 Key') : '公共额度') + '</span>';
    }

    function updateCourseNote() {
      const note = document.getElementById('exam-ai-course-note');
      if (!note) return;
      const chip = document.querySelector('[data-ai-course].on');
      if (!chip) { note.textContent = '先选一门课程，汐才知道按哪门课的知识点出题。'; return; }
      const kps = Number(chip.dataset.courseKps) || 0;
      const bank = Number(chip.dataset.courseBank) || 0;
      note.innerHTML = '已选 <b>' + esc(chip.dataset.courseTitle || '') + '</b>：' +
        kps + ' 个知识点 · 题库 ' + bank + ' 道' +
        (kps ? '' : '（这门课还没有知识点清单，汐会按课程名出通用题）');
    }

    function syncCountChips() {
      const v = Number(countEl && countEl.value) || 0;
      document.querySelectorAll('[data-ai-count]').forEach(b => b.classList.toggle('on', Number(b.dataset.aiCount) === v));
    }

    const courseChips = Array.from(document.querySelectorAll('[data-ai-course]'));
    courseChips.forEach(chip => {
      chip.onclick = () => {
        courseChips.forEach(c => c.classList.toggle('on', c === chip));
        updateCourseNote();
      };
    });
    updateCourseNote();

    const diffBtns = Array.from(document.querySelectorAll('[data-ai-diff]'));
    diffBtns.forEach(btn => {
      btn.onclick = () => {
        diffBtns.forEach(b => b.classList.toggle('on', b === btn));
        const wrap = document.getElementById('exam-ai-diff-custom-wrap');
        const on = btn.dataset.aiDiff === '自定义';
        if (wrap) wrap.classList.toggle('hidden', !on);
        if (on) {
          const inp = document.getElementById('exam-ai-diff-custom');
          if (inp) setTimeout(() => inp.focus(), 30);
        }
      };
    });

    const countBtns = Array.from(document.querySelectorAll('[data-ai-count]'));
    countBtns.forEach(btn => {
      btn.onclick = () => {
        if (countEl) countEl.value = btn.dataset.aiCount;
        syncCountChips();
      };
    });
    if (countEl) {
      countEl.addEventListener('input', syncCountChips);
      countEl.addEventListener('blur', () => {
        countEl.value = String(clamp(Math.round(Number(countEl.value) || 0), 1, 30));
        syncCountChips();
      });
    }

    const durBtns = Array.from(document.querySelectorAll('[data-ai-duration]'));
    durBtns.forEach(btn => {
      btn.onclick = () => durBtns.forEach(b => b.classList.toggle('on', b === btn));
    });

    const syncPromptCount = () => {
      if (promptCount) promptCount.textContent = String(promptEl ? promptEl.value.length : 0);
    };
    if (promptEl) promptEl.addEventListener('input', syncPromptCount);
    syncPromptCount();

    function setBusy(on) {
      busy = on;
      if (genBtn) {
        genBtn.disabled = on;
        genBtn.innerHTML = ui.icon('sparkles') + (on ? ' 汐正在出卷…' : ' 生成预览');
      }
      card.classList.toggle('busy', on);
    }
    function setStatus(msg, bad) {
      if (!statusEl) return;
      statusEl.textContent = msg || '';
      statusEl.classList.toggle('is-bad', !!bad);
    }
    function clearError() {
      if (!errorEl) return;
      errorEl.classList.add('hidden');
      errorEl.innerHTML = '';
    }
    function showError(msg, needSettings, allowRetry) {
      const text = String(msg || '未知错误');
      if (!errorEl) { ui.noticeBox(esc(text)); return; }
      errorEl.classList.remove('hidden');
      errorEl.innerHTML = '<div class="exam-ai-error-head">' + ui.icon('shield') + '<b>出卷失败</b></div>' +
        '<div class="mini">' + esc(text) + '</div>' +
        '<div class="exam-ai-error-actions">' +
          (needSettings ? '<a class="hs-btn hs-btn-sm hs-btn-secondary" href="#/settings">去设置 Key</a>' : '') +
          (allowRetry === false ? '' : '<button type="button" class="hs-btn hs-btn-sm hs-btn-primary" id="exam-ai-retry">' + ui.icon('refresh') + ' 重试</button>') +
        '</div>';
      const retry = document.getElementById('exam-ai-retry');
      if (retry) retry.onclick = () => { if (lastForm) runGenerate(lastForm); };
    }

    function openPreview(eg, exam, result, form) {
      ui.modal(aiPreviewHtml(exam, result));
      const modalEl = document.getElementById('modal');
      const mask = document.getElementById('modal-mask');
      if (modalEl) modalEl.classList.add('exam-ai-wide');
      let obs = null;
      if (mask && typeof MutationObserver !== 'undefined') {
        obs = new MutationObserver(() => {
          if (mask.classList.contains('hidden')) {
            if (modalEl) modalEl.classList.remove('exam-ai-wide');
            obs.disconnect();
          }
        });
        obs.observe(mask, { attributes: true, attributeFilter: ['class'] });
      }
      const body = document.getElementById('modal-body');
      if (body) {
        requestAnimationFrame(() => { try { tex.fitFormulas(body); } catch (e) { } });
        setTimeout(() => { try { tex.fitFormulas(body); } catch (e) { } }, 240);
      }
      const msgEl = document.getElementById('exam-ai-preview-msg');
      const saveStart = document.getElementById('exam-ai-save-start');
      const saveOnly = document.getElementById('exam-ai-save-only');
      const regen = document.getElementById('exam-ai-regen');
      const cancel = document.getElementById('exam-ai-cancel');
      const cleanupModal = () => {
        if (obs) obs.disconnect();
        if (modalEl) modalEl.classList.remove('exam-ai-wide');
      };
      const doSave = async start => {
        if (saveStart) saveStart.disabled = true;
        if (saveOnly) saveOnly.disabled = true;
        if (msgEl) { msgEl.textContent = '正在保存…'; msgEl.classList.remove('is-bad'); }
        try {
          // 用副本落盘：保存失败时预览里的 exam 仍是 status:'new'，
          // 用户改点「仅保存」也不会带着已开始的计时写进去。
          const payload = JSON.parse(JSON.stringify(exam));
          if (start) {
            const now = Date.now();
            payload.status = 'doing';
            payload.startedAt = now;
            payload.deadlineAt = now + Math.max(1, Number(payload.durationMin) || 60) * 60000;
          }
          await eg.saveExam(payload);
          cleanupModal();
          ui.hideModal();
          if (start) {
            ui.toast('AI 试卷已保存，开始计时', 'ok');
            MLS.app.go('#/exam/' + encodeURIComponent(exam.id));
          } else {
            ui.toast('AI 试卷已保存，可在下方「AI 出卷记录」里开始', 'ok');
            MLS.app.render();
          }
        } catch (e) {
          if (saveStart) saveStart.disabled = false;
          if (saveOnly) saveOnly.disabled = false;
          const m = '保存失败：' + (e && e.message ? e.message : '未知错误');
          if (msgEl) { msgEl.textContent = m; msgEl.classList.add('is-bad'); }
          else ui.noticeBox(esc(m));
        }
      };
      if (saveStart) saveStart.onclick = () => doSave(true);
      if (saveOnly) saveOnly.onclick = () => doSave(false);
      if (regen) regen.onclick = () => { cleanupModal(); ui.hideModal(); runGenerate(form); };
      if (cancel) cancel.onclick = () => { cleanupModal(); ui.hideModal(); setStatus('已取消，未保存。'); };
    }

    async function runGenerate(form) {
      if (busy) return;
      lastForm = form;
      const my = ++runToken;
      clearError();
      setBusy(true);
      setStatus('正在检查伴学引擎…');
      try {
        const eg = await ensureExamgen();
        const st = await ai.probe();
        if (my !== runToken || mountSeq !== aiMountSeq) return;
        if (!st.available) throw new Error('连不上本地后端：先在项目根目录运行 node server/index.js，再回来重试。');
        if (!st.enabled) {
          const err = new Error('伴学引擎还没配置：去「设置 → 伴学引擎」填一个自己的 Key，或让站长在 server/.env 配置公共 Key。');
          err.needSettings = true;
          throw err;
        }
        if (!form.courseId) throw new Error('先选一门课程');
        if (form.difficulty === '自定义' && !form.difficultyNote) throw new Error('选择了「自定义」难度，请先写一句难度要求');
        setStatus('汐正在按课程知识点出卷…通常 20–60 秒，请不要离开本页。');
        const kps = await store.kpsOf(form.courseId);
        if (my !== runToken || mountSeq !== aiMountSeq) return;
        const kpList = kps.slice()
          .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0))
          .slice(0, 60)
          .map(k => ({ id: k.id, name: k.name || '', summary: k.summary || '' }));
        const result = await eg.generate({
          courseId: form.courseId,
          courseTitle: form.courseTitle,
          bankCount: form.bankCount,
          kps: kpList,
          count: form.count,
          difficulty: form.difficulty,
          difficultyNote: form.difficultyNote,
          prompt: form.prompt
        });
        if (my !== runToken || mountSeq !== aiMountSeq || !document.getElementById('exam-ai-card')) return;
        const exam = eg.buildExam({
          title: result.title,
          questions: result.questions,
          courseId: form.courseId,
          courseTitle: form.courseTitle,
          difficulty: form.difficulty,
          difficultyNote: form.difficultyNote,
          prompt: form.prompt,
          duration: form.duration,
          requested: form.count,
          dropped: result.dropped
        });
        setBusy(false);
        setStatus('已生成 ' + result.questions.length + ' 道题，请在预览里确认。');
        openPreview(eg, exam, result, form);
      } catch (e) {
        if (my !== runToken || mountSeq !== aiMountSeq) return;
        setBusy(false);
        const msg = e && e.message ? e.message : '未知错误';
        setStatus('这次没生成成功，可以重试。', true);
        const needSettings = !!(e && (e.needSettings || e.status === 501)) || /伴学引擎还没配置|AI_NOT_CONFIGURED/.test(msg);
        showError(msg, needSettings);
      }
    }

    if (genBtn) {
      genBtn.onclick = () => {
        const form = readAiForm();
        lastForm = form;
        if (!form.courseId) {
          setStatus('先选一门课程。', true);
          showError('先选一门课程，汐才知道按哪门课出题。', false, false);
          return;
        }
        if (form.difficulty === '自定义' && !form.difficultyNote) {
          setStatus('自定义难度还差一句说明。', true);
          showError('选择了「自定义」难度，请先写一句难度要求（例如：比基础稍难，但不出证明题）。', false, false);
          return;
        }
        runGenerate(form);
      };
    }

    paintEngine();
    if (!ai.state.checkedAt) ai.probe().then(paintEngine).catch(() => paintEngine());
  }

  function mountAiList() {
    const picks = Array.from(document.querySelectorAll('.exam-ai-pick'));
    if (!picks.length && !document.getElementById('exam-ai-history')) return;
    const all = document.getElementById('exam-ai-select-all');
    const countEl = document.getElementById('exam-ai-sel-count');
    const delBtn = document.getElementById('exam-ai-del-selected');
    const sync = () => {
      const checked = picks.filter(p => p.checked);
      if (countEl) countEl.textContent = '已选 ' + checked.length + ' 份';
      if (delBtn) delBtn.disabled = checked.length === 0;
      if (all) {
        all.checked = picks.length > 0 && checked.length === picks.length;
        all.indeterminate = checked.length > 0 && checked.length < picks.length;
      }
    };
    picks.forEach(p => p.addEventListener('change', sync));
    if (all) all.onchange = () => { picks.forEach(p => { p.checked = all.checked; }); sync(); };
    if (delBtn) delBtn.onclick = async () => {
      const ids = picks.filter(p => p.checked).map(p => p.dataset.aiId).filter(Boolean);
      if (!ids.length) return ui.toast('先勾选要删除的 AI 卷', 'bad');
      const ok = await ui.confirmBox('删除选中的 <b>' + ids.length + '</b> 份 AI 试卷？<br><span class="mini">试卷和作答记录会一起删除，不能恢复；普通模拟考记录不受影响。</span>', { ok: '删除', cancel: '再想想' });
      if (!ok) return;
      delBtn.disabled = true;
      try {
        const eg = await ensureExamgen();
        const r = await eg.deleteAiExams(ids);
        if (!r.deleted) {
          delBtn.disabled = false; sync();
          ui.toast('没有删除：选中的都不是 AI 试卷', 'bad');
          return;
        }
        ui.toast('已删除 ' + r.deleted + ' 份 AI 试卷' + (r.skipped ? '，' + r.skipped + ' 份非 AI 卷已跳过' : ''), 'ok');
        MLS.app.render();
      } catch (e) {
        delBtn.disabled = false;
        ui.noticeBox('删除失败：' + esc(e.message || '未知错误'));
      }
    };
    document.querySelectorAll('[data-ai-del]').forEach(btn => {
      btn.onclick = async () => {
        const ok = await ui.confirmBox('删除这份 AI 试卷？<br><span class="mini">试卷和作答记录会一起删除，不能恢复；其他模拟考记录不受影响。</span>', { ok: '删除', cancel: '留着' });
        if (!ok) return;
        btn.disabled = true;
        try {
          const eg = await ensureExamgen();
          const r = await eg.deleteAiExams([btn.dataset.aiDel]);
          if (!r.deleted) {
            btn.disabled = false;
            ui.toast('没有删除：这不是 AI 试卷', 'bad');
            return;
          }
          ui.toast('已删除这份 AI 试卷');
          MLS.app.render();
        } catch (e) {
          btn.disabled = false;
          ui.noticeBox('删除失败：' + esc(e.message || '未知错误'));
        }
      };
    });
    sync();
  }

  /* ---------------- mounted：答题 / 结果 ---------------- */
  async function mountDetail(id) {
    if (window.__examTimer) { clearInterval(window.__examTimer); window.__examTimer = null; }
    document.body.classList.remove('exam-side-open');
    window.scrollTo(0, 0);
    const ex = await store.get('exams', id);
    if (!ex) return;
    if (ex.status === 'new') return mountReady(ex);
    if (ex.status === 'doing') return mountDoing(ex);
    ex.answers = ex.answers || {};
    ensureObjectiveGrades(ex);
    return mountResults(ex);
  }

  function mountReady(ex) {
    const btn = document.getElementById('exam-start-saved');
    if (!btn) return;
    btn.onclick = async () => {
      if (btn.disabled) return;
      btn.disabled = true;
      const now = Date.now();
      const duration = Math.max(1, Number(ex.durationMin) || (ex.config && ex.config.duration) || 60);
      ex.status = 'doing';
      ex.startedAt = now;
      ex.deadlineAt = now + duration * 60000;
      ex.submittedAt = null;
      ex.answers = ex.answers || {};
      ex.flags = ex.flags || {};
      ex.grades = {};
      try {
        await store.put('exams', JSON.parse(JSON.stringify(ex)));
        ui.toast('开始计时，加油', 'ok');
        MLS.app.render();
      } catch (e) {
        btn.disabled = false;
        ui.noticeBox('开始失败：' + esc(e.message || '未知错误') + '<br><span class="mini">试卷还在，稍后重试即可。</span>');
      }
    };
  }

  function mountDoing(ex) {
    ex.answers = ex.answers || {};
    ex.flags = ex.flags || {};
    ex.grades = ex.grades || {};
    let submitting = false;
    let saveTimer = null;
    let saveChain = Promise.resolve();

    const persistNow = () => {
      if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
      const snap = JSON.parse(JSON.stringify(ex));
      saveChain = saveChain.then(() => store.put('exams', snap)).catch(e => console.warn('[exam] save', e));
      return saveChain;
    };
    const scheduleSave = () => {
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => { saveTimer = null; persistNow(); }, 300);
    };
    const updateProgress = () => {
      const answered = ex.questions.filter(q => isAnswered(ex.answers[q.qid])).length;
      const flagged = ex.questions.filter(q => ex.flags && ex.flags[q.qid]).length;
      const prog = document.getElementById('exam-prog');
      if (prog) prog.textContent = answered + ' / ' + ex.questions.length;
      const dockCount = document.getElementById('exam-dock-count');
      if (dockCount) dockCount.textContent = answered + '/' + ex.questions.length;
      const a = document.getElementById('exam-card-answered');
      if (a) a.textContent = String(answered);
      const l = document.getElementById('exam-card-left');
      if (l) l.textContent = String(ex.questions.length - answered);
      const f = document.getElementById('exam-card-flagged');
      if (f) f.textContent = String(flagged);
      ex.questions.forEach((q, i) => {
        const btn = document.querySelector('[data-jump="' + i + '"]');
        if (!btn) return;
        const on = isAnswered(ex.answers[q.qid]);
        const flag = !!(ex.flags && ex.flags[q.qid]);
        btn.classList.toggle('answered', on);
        btn.classList.toggle('flagged', flag);
        btn.title = '第 ' + (i + 1) + ' 题 · ' + (on ? '已答' : '未答') + (flag ? ' · 存疑' : '');
      });
    };

    document.querySelectorAll('[data-opt-idx]').forEach(btn => {
      btn.onclick = () => {
        if (ex.status !== 'doing') return;
        const i = +btn.dataset.optIdx, q = ex.questions[i];
        ex.answers[q.qid] = btn.dataset.letter;
        document.querySelectorAll('[data-opt-idx="' + i + '"]').forEach(b => b.classList.toggle('on', b === btn));
        updateProgress(); scheduleSave();
      };
    });
    document.querySelectorAll('.exam-fill,.exam-open').forEach(inp => {
      inp.addEventListener('input', () => {
        if (ex.status !== 'doing') return;
        const q = ex.questions[+inp.dataset.ansIdx];
        ex.answers[q.qid] = inp.value;
        updateProgress(); scheduleSave();
      });
      inp.addEventListener('focus', () => { const card = inp.closest('.exam-q'); if (card) card.classList.add('focus'); });
      inp.addEventListener('blur', () => { const card = inp.closest('.exam-q'); if (card) card.classList.remove('focus'); });
    });
    document.querySelectorAll('[data-flag-idx]').forEach(btn => {
      btn.onclick = () => {
        const i = +btn.dataset.flagIdx, q = ex.questions[i];
        if (ex.flags[q.qid]) delete ex.flags[q.qid];
        else ex.flags[q.qid] = true;
        const on = !!ex.flags[q.qid];
        btn.classList.toggle('on', on);
        btn.innerHTML = ui.icon('pin') + (on ? ' 已标记存疑' : ' 标记存疑');
        updateProgress(); scheduleSave();
        ui.toast(on ? '已标记存疑，交卷前记得回来看' : '已取消存疑');
      };
    });

    const side = document.getElementById('exam-side');
    const mask = document.getElementById('exam-side-mask');
    const layout = document.getElementById('exam-layout');
    const closeSide = () => {
      if (side) side.classList.remove('open');
      if (mask) mask.classList.remove('on');
      document.body.classList.remove('exam-side-open');
    };
    const toggleSide = () => {
      if (window.innerWidth > 1024) {
        layout.classList.toggle('no-side');
        return;
      }
      const open = side && !side.classList.contains('open');
      if (side) side.classList.toggle('open', !!open);
      if (mask) mask.classList.toggle('on', !!open);
      document.body.classList.toggle('exam-side-open', !!open);
    };
    const toggle = document.getElementById('exam-card-toggle');
    if (toggle) toggle.onclick = toggleSide;
    const dockCard = document.getElementById('exam-dock-card');
    if (dockCard) dockCard.onclick = toggleSide;
    const sideClose = document.getElementById('exam-side-close');
    if (sideClose) sideClose.onclick = closeSide;
    if (mask) mask.onclick = closeSide;
    document.querySelectorAll('[data-jump]').forEach(btn => {
      btn.onclick = () => {
        const i = +btn.dataset.jump;
        const card = document.getElementById('exam-q-' + i);
        if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
        closeSide();
      };
    });

    const openDraft = () => {
      ui.modal('<div class="exam-draft-head"><span class="exam-kicker">' + ui.icon('edit') + ' 草稿纸</span>' +
        '<b>随便写，自动保存</b><p class="mini">可以写思路、列式、标记先做哪几题；关闭窗口也会保存。</p></div>' +
        '<textarea id="exam-draft-input" rows="12" class="exam-draft-input" placeholder="在这里演算…">' + esc(ex.draft || '') + '</textarea>');
      const ta = document.getElementById('exam-draft-input');
      if (ta) {
        const saveDraft = () => { ex.draft = ta.value; scheduleSave(); };
        ta.addEventListener('input', () => { clearTimeout(ta.__draftT); ta.__draftT = setTimeout(saveDraft, 400); });
        ta.addEventListener('blur', saveDraft);
        ta.focus();
      }
    };
    const draftBtn = document.getElementById('exam-draft-btn');
    if (draftBtn) draftBtn.onclick = openDraft;
    const dockDraft = document.getElementById('exam-dock-draft');
    if (dockDraft) dockDraft.onclick = openDraft;

    const askSubmit = async auto => {
      if (submitting || ex.status !== 'doing') return;
      if (!auto) {
        const answered = ex.questions.filter(q => isAnswered(ex.answers[q.qid])).length;
        const un = ex.questions.length - answered;
        const opens = ex.questions.filter(q => q.type === 'open').length;
        const msg = '本卷共 ' + ex.questions.length + ' 题，已答 <b>' + answered + '</b> 题' +
          (un ? '，还有 <b class="exam-warn-text">' + un + '</b> 题没答（按 0 分计）' : '') + '。' +
          (opens ? '<br><span class="mini">交卷后 ' + opens + ' 道解答题需要你自评，评完才会写入记录。</span>' : '') +
          '<br><span class="mini">交卷后不能修改答案，确定吗？</span>';
        const ok = await ui.confirmBox(msg, { ok: '确认交卷', cancel: '再检查一下' });
        if (!ok) return;
      }
      submitting = true;
      if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
      try { await saveChain; } catch (e) { }
      const now = Date.now();
      ex.usedMs = Math.max(0, now - (ex.startedAt || now));
      gradeObjective(ex);
      ex.status = 'done';
      ex.submittedAt = now;
      recomputeTotals(ex);
      try {
        // 先把「已交卷」状态落盘，后面写 attempts 时即使中途失败也不会丢卷
        await store.put('exams', JSON.parse(JSON.stringify(ex)));
      } catch (e) {
        ui.noticeBox('交卷时写入失败：' + esc(e.message) + '<br><span class="mini">答案还在，刷新后重试一下。</span>');
        submitting = false;
        return;
      }
      try { await finalizeExam(ex); }
      catch (e) {
        console.warn('[exam] finalize failed', e);
        ui.toast('成绩已保存，但错题记录写入失败，可在结果页重试', 'bad');
      }
      submitting = false;
      if (window.__examTimer) { clearInterval(window.__examTimer); window.__examTimer = null; }
      if (MLS.ui && MLS.ui.hideModal) MLS.ui.hideModal();
      ui.toast(auto ? '时间到，已自动交卷' : '交卷成功，来看看结果吧', auto ? 'bad' : 'ok');
      MLS.app.render();
    };
    const submitTop = document.getElementById('exam-submit-top');
    if (submitTop) submitTop.onclick = () => askSubmit(false);
    const submitSide = document.getElementById('exam-submit-side');
    if (submitSide) submitSide.onclick = () => askSubmit(false);
    const dockSubmit = document.getElementById('exam-dock-submit');
    if (dockSubmit) dockSubmit.onclick = () => askSubmit(false);

    /* 倒计时 */
    let timer = 0;
    const tick = () => {
      const clock = document.getElementById('exam-clock');
      if (!clock || ex.status !== 'doing') {
        if (timer) clearInterval(timer);
        return;
      }
      const left = Math.max(0, (ex.deadlineAt || 0) - Date.now());
      const b = clock.querySelector('b');
      if (b) b.textContent = fmtClock(left / 1000);
      clock.classList.toggle('urgent', left > 0 && left <= 5 * 60000);
      if (left <= 0 && !submitting) {
        if (timer) clearInterval(timer);
        askSubmit(true);
      }
    };
    tick();
    if (ex.status === 'doing') {
      timer = setInterval(tick, 1000);
      window.__examTimer = timer;
    }
    updateProgress();
  }

  function mountResults(ex) {
    if (window.__examTimer) { clearInterval(window.__examTimer); window.__examTimer = null; }
    ex.grades = ex.grades || {};
    ex.answers = ex.answers || {};
    const persist = () => store.put('exams', JSON.parse(JSON.stringify(ex)));

    const openQuestions = ex.questions.map((q, i) => ({ q: q, i: i })).filter(x => x.q.type === 'open');
    const updateEval = () => {
      let done = 0;
      openQuestions.forEach(x => {
        const g = ex.grades[x.q.qid];
        const val = g && g.score != null ? Number(g.score) : null;
        if (val != null) done++;
        document.querySelectorAll('[data-eval-score][data-idx="' + x.i + '"]').forEach(b => {
          const on = val != null && Number(b.dataset.evalScore) === val;
          b.classList.toggle('hs-btn-primary', on);
          b.classList.toggle('hs-btn-secondary', !on);
        });
        const pts = document.getElementById('eval-pts-' + x.i);
        if (pts) pts.textContent = val == null ? '待自评' : '本题 ' + fmtScore(val * (Number(x.q.score) || 0)) + ' / ' + fmtScore(x.q.score) + ' 分';
      });
      const prog = document.getElementById('exam-eval-progress');
      if (prog) prog.textContent = '已评 ' + done + ' / ' + openQuestions.length;
      const fin = document.getElementById('exam-finish-eval');
      if (fin) fin.disabled = done < openQuestions.length || ex.recorded;
      recomputeTotals(ex);
      const hs = document.getElementById('exam-hero-score');
      if (hs) hs.textContent = fmtScore(ex.score);
      const hp = document.getElementById('exam-hero-pct');
      if (hp) hp.textContent = fmtScore(ex.percent);
      const ha = document.getElementById('exam-hero-acc');
      if (ha) ha.textContent = (ex.questions.length ? Math.round((ex.correctCount || 0) / ex.questions.length * 100) : 0) + '%';
      const hf = document.getElementById('exam-hero-fill');
      if (hf) hf.style.width = Math.max(0, Math.min(100, ex.percent || 0)) + '%';
    };

    document.querySelectorAll('[data-eval-score]').forEach(btn => {
      btn.onclick = async () => {
        if (ex.recorded) return;
        const i = +btn.dataset.idx;
        const q = ex.questions[i];
        const sc = Number(btn.dataset.evalScore);
        ex.grades[q.qid] = { score: sc, correct: sc >= 0.5, self: true };
        recomputeTotals(ex);
        await persist();
        updateEval();
        ui.toast(sc >= 1 ? '已记为满分' : sc > 0 ? '已记为半分' : '已记为 0 分');
      };
    });
    document.querySelectorAll('[data-ai-grade]').forEach(btn => {
      btn.onclick = async () => {
        if (ex.recorded) return;
        if (!ai.state.enabled) return ui.noticeBox('汐还没接通：去「设置 → 伴学引擎」填一个自己的 Key。');
        const i = +btn.dataset.aiGrade;
        const q = ex.questions[i];
        const mine = String(ex.answers[q.qid] || '');
        btn.disabled = true;
        const box = document.getElementById('eval-ai-' + i);
        if (box) box.textContent = '汐 · 伴学笔记正在看你的解答…';
        try {
          const gradeQ = Object.assign({}, q, { id: q.qid });
          const r = await ingest.gradeOpen(gradeQ, mine);
          if (ex.recorded) return;
          ex.grades[q.qid] = { score: r.score, correct: r.score >= 0.5, ai: true };
          recomputeTotals(ex);
          await persist();
          updateEval();
          if (box) box.innerHTML = '<b>思路点评：' + (r.score === 1 ? '答对了' : r.score === 0.5 ? '部分正确' : '需要重做') + '</b>' +
            (r.hit.length ? '<div>答到的点：' + r.hit.map(esc).join('；') + '</div>' : '') +
            (r.miss.length ? '<div>漏掉的点：' + r.miss.map(esc).join('；') + '</div>' : '') +
            (r.feedback ? '<div>' + esc(r.feedback) + '</div>' : '');
        } catch (e) {
          if (box) box.textContent = '点评失败：' + e.message;
        } finally { btn.disabled = false; }
      };
    });
    const fin = document.getElementById('exam-finish-eval');
    if (fin) fin.onclick = async () => {
      if (ex.recorded) return;
      const notDone = openQuestions.filter(x => !(ex.grades[x.q.qid] && ex.grades[x.q.qid].score != null));
      if (notDone.length) return ui.toast('还有 ' + notDone.length + ' 道解答题没评', 'bad');
      fin.disabled = true;
      ex.pendingOpen = false;
      recomputeTotals(ex);
      try {
        await finalizeExam(ex);
        ui.toast('评分完成，错题和掌握度已写入', 'ok');
        MLS.app.render();
      } catch (e) {
        fin.disabled = false;
        ui.noticeBox('写入失败：' + esc(e.message) + '<br><span class="mini">评分还留着，点「完成评分」再试一次。</span>');
      }
    };
    updateEval();

    const retryRecord = document.getElementById('exam-retry-record');
    if (retryRecord) retryRecord.onclick = async () => {
      retryRecord.disabled = true;
      try {
        ex.recorded = false;
        ex.pendingOpen = false;
        recomputeTotals(ex);
        await finalizeExam(ex);
        ui.toast('记录已写入', 'ok');
        MLS.app.render();
      } catch (e) {
        retryRecord.disabled = false;
        ui.noticeBox('写入失败：' + esc(e.message));
      }
    };

    document.querySelectorAll('[data-ai-explain]').forEach(btn => {
      btn.onclick = async () => {
        if (!ai.state.enabled) return ui.noticeBox('汐还没接通：去「设置 → 伴学引擎」填一个自己的 Key。');
        const i = +btn.dataset.aiExplain;
        const q = ex.questions[i];
        const old = btn.innerHTML;
        btn.disabled = true;
        btn.innerHTML = ui.icon('sparkles') + ' 汐正在整理…';
        try {
          const key = 'exam-explain:' + q.qid + ':' + hashStr(q.stem + '|' + q.answer);
          const data = await ai.cached(key, () => ai.json({
            system: '你是星汐学园的「汐 · 伴学笔记」，口吻自然、专业、耐心，给零基础学生讲题。严禁出现「显然」「易得」「同理可证」「略」。每一步拆到四则运算级别，并说明为什么这样变。数学一律标准 LaTeX：行内 $...$，独立成行 $$...$$，禁止 Unicode 数学符号。只输出 JSON。',
            schemaHint: '{"breakthrough":"审题突破口（题干关键词→思路方向）","tools":["本题要用的公式/定理/方法"],"steps":[{"do":"这一步做什么","math":"LaTeX 演算","why":"为什么这样变"}],"pitfalls":["易错点/避坑提醒"]}',
            user: [
              '题目：' + q.stem,
              '题型：' + (TYPE_FULL[q.type] || q.type),
              '正确答案：' + q.answer,
              '原解析：' + (q.explain || ''),
              '现有步骤：' + (q.steps || []).map((s, k) => (k + 1) + '. ' + [s.do, s.math, s.why].filter(Boolean).join('｜')).join('\n'),
              '要求：breakthrough 从题干关键词提炼；tools 列出公式/定理；steps 绝不跳步，每一步 do/math/why；pitfalls 给 2–4 条避坑提醒。'
            ].join('\n'),
            maxTokens: 5000
          }));
          const box = document.querySelector('.exam-four[data-idx="' + i + '"]');
          if (box) { box.innerHTML = fourSectionsAI(data); tex.fitFormulas(box); }
          btn.innerHTML = ui.icon('check') + ' 已换成汐的精讲';
        } catch (e) {
          btn.disabled = false;
          btn.innerHTML = old;
          ui.toast('汐暂时没整理出来：' + (e.message || '未知错误'), 'bad');
        }
      };
    });

    const retry = document.getElementById('exam-retry');
    if (retry) retry.onclick = async () => {
      retry.disabled = true;
      try {
        const now = Date.now();
        const copy = {
          id: 'exam:' + uid(),
          title: ex.title,
          courseIds: (ex.courseIds || []).slice(),
          config: Object.assign({}, ex.config || {}),
          questions: ex.questions.map(q => Object.assign({}, q, { options: (q.options || []).slice(), steps: (q.steps || []).slice(), hints: (q.hints || []).slice() })),
          answers: {}, flags: {}, draft: '', grades: {},
          startedAt: now,
          deadlineAt: now + (Number(ex.durationMin) || (ex.config && ex.config.duration) || 120) * 60000,
          durationMin: Number(ex.durationMin) || (ex.config && ex.config.duration) || 120,
          status: 'doing', score: 0, totalScore: ex.totalScore || 0, percent: 0,
          submittedAt: null, createdAt: now, recorded: false
        };
        await store.put('exams', copy);
        ui.toast('新的模拟考已经准备好', 'ok');
        MLS.app.go('#/exam/' + encodeURIComponent(copy.id));
      } catch (e) {
        retry.disabled = false;
        ui.noticeBox('再考一次失败：' + esc(e.message));
      }
    };
  }

  // 从模拟考页切走时，兜底清掉移动端答题卡抽屉的滚动锁 / 草稿弹窗
  window.addEventListener('hashchange', () => {
    document.body.classList.remove('exam-side-open');
    if (document.getElementById('exam-draft-input') && MLS.ui && MLS.ui.hideModal) MLS.ui.hideModal();
  });
})();
