/* core/examgen.js —— AI 出卷（window.MLS.examgen）
   职责边界：
   - 拼「按课程知识点出题」的提示词，调 MLS.ai.json 拿严格 JSON；
   - 严格校验 / 归一化每道题（题型、选项、答案、解析、steps、kpId），
     坏题丢弃并计数，绝不把残缺题塞进试卷；
   - 把题目组装成 exams 表记录（kind:'ai'、sourcePrompt、difficulty、status:'new'）；
   - 提供 AI 试卷的筛选 / 删除（删除前核对 kind，避免误删普通模拟考）。
   不碰 DOM：预览、按钮、重试等交互都在 pages/exam.js。 */
(function () {
  const MLS = window.MLS = window.MLS || {};
  const { uid, clamp } = MLS.util;
  const ai = MLS.ai, store = MLS.store;

  const TYPES = ['choice', 'fill', 'open'];
  const TYPE_FULL = { choice: '选择题', fill: '填空题', open: '解答题' };
  const STD_SCORE = { choice: 5, fill: 5, open: 10 };
  const DIFFICULTIES = ['基础', '进阶', '挑战', '自定义'];
  const DIFF_GUIDE = {
    '基础': '直接考查定义、公式或单步计算；计算量小，不设陷阱，零基础学生能独立完成。',
    '进阶': '需要两步以上推理或常见变形，可以有少量跨知识点综合；对标考研基础题到中等题。',
    '挑战': '综合 2–3 个知识点，需要自己选择方法，允许有思维量和易错点；对标考研中上难度。'
  };

  const Q_SCHEMA = '{"title":"卷名（中文，≤24字）","questions":[{"type":"choice|fill|open","level":"基础|进阶|挑战","kpId":"知识点 id，可空字符串","stem":"题干","options":["选项A正文","选项B正文","选项C正文","选项D正文"],"answer":"选择题填 A/B/C/D；填空填最终结果；解答填完整参考答案","explain":"思路解析（2–4 句）","steps":[{"do":"这一步做什么","math":"LaTeX 演算，可为空","why":"为什么这样变"}],"hints":["可选提示"]}]}';

  const SYSTEM = [
    '你是星汐学园的命题老师「汐」，只负责按给定课程和知识点出一套模拟卷。',
    '你必须保证每道题数学上正确、答案唯一且可核对；不要出有争议或需要额外假设的题。',
    '硬性要求：',
    '- 只输出一个 JSON 对象，不要 Markdown 代码块、不要前后解释文字；',
    '- 题目必须落在给定课程/知识点范围内，不超纲；',
    '- 选择题 options 恰好 4 个、互不相同，answer 只写正确项字母 A/B/C/D；',
    '- 填空题 answer 给最终数值或最简表达式（不要带“答案：”前缀）；',
    '- 解答题 answer 给完整参考答案或关键结论；',
    '- 每题 explain 用 2–4 句说明思路；steps 2–5 步，每步 do（做什么）/ math（LaTeX 演算，可为空）/ why（为什么这样变）；',
    '- 数学一律标准 LaTeX：行内 $...$，独立成行 $$...$$；禁止输出 Unicode 数学符号；',
    '- 严禁出现「显然」「易得」「同理可证」「留作练习」「略」；',
    '- kpId 只能从提供的知识点 id 里选；拿不准就填空字符串；',
    '- 题目之间不要重复，难度必须符合要求。'
  ].join('\n');

  function cleanText(v, max) {
    return String(v == null ? '' : v).replace(/\r\n/g, '\n').trim().slice(0, max || 2000);
  }

  function asList(v) {
    if (Array.isArray(v)) return v;
    if (v == null || v === '') return [];
    return [v];
  }

  function stripOptionPrefix(s) {
    return String(s == null ? '' : s).trim().replace(/^[A-Fa-f]\s*[.．、,，:：)）]\s*/, '');
  }

  function normOptions(raw) {
    let list = [];
    if (Array.isArray(raw)) list = raw;
    else if (raw && typeof raw === 'object') {
      list = Object.keys(raw)
        .filter(k => /^[A-Fa-f]$/.test(k) || /^\d+$/.test(k))
        .sort((a, b) => String(a).localeCompare(String(b), 'en', { numeric: true }))
        .map(k => raw[k]);
    }
    return list
      .map(o => stripOptionPrefix(cleanText(o, 500)))
      .filter(Boolean)
      .slice(0, 6);
  }

  function answerLetter(raw, options) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return '';
    if (typeof raw === 'number' && raw >= 1 && raw <= options.length) return 'ABCDEF'[raw - 1];
    let m = /^([A-Fa-f])(?:\s|[.．、,，:：)）]|$)/.exec(s);
    if (m) {
      const letter = m[1].toUpperCase();
      if ('ABCDEF'.indexOf(letter) < options.length) return letter;
    }
    const idx = options.findIndex(o => String(o).trim() === s);
    if (idx >= 0) return 'ABCDEF'[idx];
    m = /^([A-Fa-f])/.exec(s);
    if (m) {
      const letter = m[1].toUpperCase();
      if ('ABCDEF'.indexOf(letter) < options.length) return letter;
    }
    return '';
  }

  function normSteps(raw) {
    let list = [];
    if (Array.isArray(raw)) list = raw;
    else if (typeof raw === 'string') {
      list = raw.replace(/\r/g, '').split(/\n+/).filter(x => x.trim()).map(line => ({ do: line }));
    } else if (raw && typeof raw === 'object') list = [raw];
    return list.slice(0, 8).map(s => {
      if (typeof s === 'string') return { do: cleanText(s, 300), math: '', why: '' };
      const o = s || {};
      return {
        do: cleanText(o.do != null ? o.do : (o.step || o.title), 300),
        math: cleanText(o.math != null ? o.math : (o.latex || o.formula), 800),
        why: cleanText(o.why != null ? o.why : (o.reason || o.note), 400)
      };
    }).filter(s => s.do || s.math || s.why);
  }

  function normHints(raw) {
    return asList(raw)
      .map(h => cleanText(typeof h === 'string' ? h : (h && (h.text || h.hint)) || '', 400))
      .filter(Boolean)
      .slice(0, 3);
  }

  function kpMaps(kps) {
    const byId = {}, byName = {};
    (kps || []).forEach(k => {
      if (!k || !k.id) return;
      byId[String(k.id)] = k;
      if (k.name) byName[String(k.name).trim()] = k;
    });
    return { byId: byId, byName: byName };
  }

  // 返回 { q, reason }：reason 非空表示这题不可用
  function normalizeQuestion(raw, ctx) {
    if (!raw || typeof raw !== 'object') return { q: null, reason: '题目不是对象' };
    const stem = cleanText(raw.stem != null ? raw.stem : raw.question, 2000);
    if (!stem) return { q: null, reason: '缺少题干' };

    let type = String(raw.type || '').trim().toLowerCase();
    if (type === 'single' || type === 'single_choice' || type === 'multiple_choice') type = 'choice';
    if (type === 'blank' || type === 'short_answer') type = type === 'blank' ? 'fill' : 'open';
    if (TYPES.indexOf(type) < 0) type = Array.isArray(raw.options) && raw.options.length >= 2 ? 'choice' : 'open';

    let options = [];
    let answer = cleanText(raw.answer != null ? raw.answer : raw.correct_answer, 2000);
    if (type === 'choice') {
      options = normOptions(raw.options);
      if (options.length < 2) return { q: null, reason: '选择题选项少于 2 个' };
      const letter = answerLetter(raw.answer != null ? raw.answer : raw.correct_answer, options);
      if (!letter) return { q: null, reason: '选择题答案对不上选项' };
      answer = letter;
    } else {
      options = [];
      if (!answer) return { q: null, reason: '缺少答案' };
    }

    const kpIdRaw = raw.kpId != null ? String(raw.kpId).trim() : '';
    let kp = kpIdRaw && ctx.kpById[kpIdRaw] ? ctx.kpById[kpIdRaw] : null;
    if (!kp && raw.kpName) kp = ctx.kpByName[String(raw.kpName).trim()] || null;
    const kpId = kp ? String(kp.id) : '';
    const kpName = kp ? String(kp.name || '') : cleanText(raw.kpName, 60);

    let level = cleanText(raw.level, 20);
    if (!level) level = ctx.levelFallback;
    // 自定义难度时，模型给的 level 更细，可以保留；但统一不超长
    level = level.slice(0, 20);

    const steps = normSteps(raw.steps != null ? raw.steps : raw.solution_steps);
    let explain = cleanText(raw.explain != null ? raw.explain : (raw.analysis || raw.solution), 3000);
    if (!explain && steps.length) explain = steps.map(s => s.do).filter(Boolean).join('；').slice(0, 3000);

    return {
      q: {
        qid: '',
        kpId: kpId,
        kpName: kpName,
        courseId: ctx.courseId,
        type: type,
        level: level,
        stem: stem,
        options: options,
        answer: answer,
        explain: explain,
        steps: steps,
        hints: normHints(raw.hints != null ? raw.hints : raw.hint),
        score: STD_SCORE[type] || 5,
        origin: 'ai',
        createdAt: ctx.now
      },
      reason: ''
    };
  }

  function buildPrompt(opts, count) {
    const diff = String(opts.difficulty || '基础');
    let guide = DIFF_GUIDE[diff] || DIFF_GUIDE['基础'];
    if (diff === '自定义') {
      const note = cleanText(opts.difficultyNote, 80);
      guide = note ? ('按下面这句自定义要求控制难度：' + note) : '由命题人自行把握难度，整体贴近考研基础到中等题。';
    }
    const kps = Array.isArray(opts.kps) ? opts.kps.slice(0, 60) : [];
    const kpLines = kps.map((k, i) => (i + 1) + '. ' + String(k.id || '') + '｜' + String(k.name || '') + '｜' + cleanText(k.summary, 60));
    const promptHint = cleanText(opts.prompt, 500);
    const courseTitle = cleanText(opts.courseTitle || '未命名课程', 80);
    const bank = Math.max(0, Number(opts.bankCount) || 0);
    const mix = count <= 1
      ? '只出 1 道题，题型优先选择题；'
      : count <= 3
        ? '题量较少，题型可以混合，保证覆盖至少 2 个知识点；'
        : '题型以选择、填空为主，解答题不超过 ' + Math.max(1, Math.ceil(count / 4)) + ' 道；';
    const coverage = kps.length
      ? '尽量覆盖 ' + Math.min(kps.length, Math.max(2, Math.ceil(count / 2))) + ' 个不同知识点，同一个知识点最多 2 道题；'
      : '这门课暂时没有知识点清单，请按课程名出该课程最核心的基础题；';

    return {
      system: SYSTEM,
      schemaHint: Q_SCHEMA,
      temperature: 0.35,
      maxTokens: count > 20 ? 16000 : count > 10 ? 14000 : 9000,
      user: [
        '课程：' + courseTitle,
        kpLines.length ? '课程知识点（id｜名称｜一句话）：\n' + kpLines.join('\n') : '课程知识点：暂无，按课程名和常识出题。',
        '难度：' + diff + ' —— ' + guide,
        '题量：' + count + ' 道',
        bank ? '该课程题库现有 ' + bank + ' 道题（不要照抄，可参考覆盖范围）。' : '',
        promptHint ? '用户附加提示词（优先满足，但不能破坏题型/答案/JSON 结构要求）：' + promptHint : '用户附加提示词：无',
        '出题要求：',
        '- 正好出 ' + count + ' 道题，放进 questions 数组；',
        '- ' + mix,
        '- ' + coverage,
        '- 每道题必须有 stem、answer、explain、steps；选择题必须有 4 个 options，answer 写字母；',
        '- title 用中文概括本卷重点（不超过 24 字）。'
      ].filter(Boolean).join('\n')
    };
  }

  async function generate(opts) {
    opts = opts || {};
    const count = clamp(Math.round(Number(opts.count) || 0), 1, 30);
    if (!count) throw new Error('题量不对：请选择 1–30 道题');
    if (!opts.courseId) throw new Error('先选一门课程');

    const data = await ai.json(buildPrompt(opts, count), { role: 'exam' });
    const rawList = Array.isArray(data) ? data
      : (data && (Array.isArray(data.questions) ? data.questions : data.items)) || [];
    if (!rawList.length) {
      throw new Error('汐这次没有返回题目（返回内容里没有 questions 数组）。可以重试，或把提示词写得更具体。');
    }

    const now = Date.now();
    const kpList = Array.isArray(opts.kps) ? opts.kps : [];
    const maps = kpMaps(kpList);
    const ctx = {
      courseId: opts.courseId,
      kpById: maps.byId,
      kpByName: maps.byName,
      levelFallback: opts.difficulty === '自定义' ? '自定义' : String(opts.difficulty || '基础'),
      now: now
    };

    const questions = [];
    const seen = {};
    const reasons = {};
    let invalid = 0;
    rawList.forEach(raw => {
      const r = normalizeQuestion(raw, ctx);
      if (!r.q) {
        invalid++;
        reasons[r.reason] = (reasons[r.reason] || 0) + 1;
        return;
      }
      const key = r.q.stem.replace(/\s+/g, ' ').trim();
      if (seen[key]) {
        invalid++;
        reasons['题干重复'] = (reasons['题干重复'] || 0) + 1;
        return;
      }
      seen[key] = 1;
      if (questions.length < count) questions.push(r.q);
    });

    if (!questions.length) {
      throw new Error('汐返回了 ' + rawList.length + ' 道题，但没有一道通过校验（选项或答案缺失）。请重试一次。');
    }

    // qid 必须唯一：aiq:时间戳:序号。时间戳用毫秒 + 随机后缀，避免同一毫秒连出两套卷。
    const stamp = now.toString(36) + Math.random().toString(36).slice(2, 5);
    questions.forEach((q, i) => { q.qid = 'aiq:' + stamp + ':' + i; });

    const warnings = [];
    if (invalid) {
      const detail = Object.keys(reasons).map(k => k + ' ' + reasons[k] + ' 道').join('；');
      warnings.push('有 ' + invalid + ' 道题没通过校验已丢弃（' + detail + '）');
    }
    if (questions.length < count) {
      warnings.push('实际可用 ' + questions.length + ' 道，少于要求的 ' + count + ' 道，可以重试补足');
    }

    let title = cleanText(data && data.title, 60).replace(/\s+/g, ' ');
    if (!title) {
      title = 'AI 出卷 · ' + cleanText(opts.courseTitle || '课程', 30) + ' · ' + questions.length + ' 题';
    }

    return {
      title: title,
      questions: questions,
      requested: count,
      warnings: warnings,
      dropped: invalid,
      stamp: stamp,
      generatedAt: now
    };
  }

  function buildExam(opts) {
    const o = opts || {};
    const questions = Array.isArray(o.questions) ? o.questions : [];
    if (!questions.length) throw new Error('没有可保存的题目');
    const now = Number(o.createdAt) || Date.now();
    const duration = clamp(Math.round(Number(o.duration) || 60), 1, 300);
    const count = { choice: 0, fill: 0, open: 0 };
    let total = 0;
    questions.forEach(q => {
      if (count[q.type] != null) count[q.type]++;
      total += Number(q.score) || 0;
    });
    const difficulty = String(o.difficulty || '基础');
    return {
      id: 'exam:' + uid(),
      title: cleanText(o.title, 60) || ('AI 出卷 · ' + questions.length + ' 题'),
      courseIds: o.courseId ? [o.courseId] : [],
      kind: 'ai',
      sourcePrompt: cleanText(o.prompt, 500),
      difficulty: difficulty,
      difficultyNote: cleanText(o.difficultyNote, 80),
      aiMeta: {
        courseId: o.courseId || '',
        courseTitle: cleanText(o.courseTitle, 80),
        requested: Number(o.requested) || questions.length,
        dropped: Number(o.dropped) || 0
      },
      config: {
        choice: count.choice,
        fill: count.fill,
        open: count.open,
        duration: duration,
        total: total,
        fallback: false,
        ai: true
      },
      questions: questions,
      answers: {},
      flags: {},
      draft: '',
      grades: {},
      startedAt: null,
      deadlineAt: null,
      durationMin: duration,
      status: 'new',
      score: 0,
      totalScore: total,
      percent: 0,
      submittedAt: null,
      createdAt: now,
      recorded: false,
      recordedQids: []
    };
  }

  async function saveExam(exam) {
    if (!exam || !exam.id) throw new Error('试卷数据不完整');
    await store.put('exams', exam);
    return exam;
  }

  const isAiExam = e => !!(e && e.kind === 'ai');

  function aiExamsOf(exams) {
    return (Array.isArray(exams) ? exams : [])
      .filter(isAiExam)
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }

  // 删除前逐份回库核对 kind:'ai'，调用方传错 id 也不会误删普通模拟考
  async function deleteAiExams(ids) {
    const list = Array.isArray(ids) ? ids.filter(Boolean) : [];
    const can = [];
    for (const id of list) {
      let e = null;
      try { e = await store.get('exams', id); } catch (err) { e = null; }
      if (isAiExam(e)) can.push(id);
    }
    if (can.length) await store.delMany('exams', can);
    return { deleted: can.length, skipped: list.length - can.length };
  }

  MLS.examgen = {
    TYPES, TYPE_FULL, STD_SCORE, DIFFICULTIES, DIFF_GUIDE,
    generate, buildExam, saveExam, isAiExam, aiExamsOf, deleteAiExams,
    normalizeQuestion
  };
})();
