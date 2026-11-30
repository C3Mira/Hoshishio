/* course/ingest.js —— 内容管线（window.MLS.ingest）
   1) 分块：把逐页文本按字数/章节标题切成块
   2) 抽知识点：一块文本 → AI → 若干 KP（带页码），去重后入库
   3) 讲解 / 出题 / 批改：按知识点生成并缓存
   4) 内置课程：把 window.__BUILTIN__ 灌进 IndexedDB（幂等、分批）
   所有 AI 结果都写 aikeys 缓存，避免重复花钱。 */
(function () {
  const MLS = window.MLS = window.MLS || {};
  const store = MLS.store, ai = MLS.ai, queue = MLS.queue, util = MLS.util;

  /* ---------------- 1. 分块 ---------------- */
  // 按页累积，超过 size 字或遇到明显的"章/节/第 x 讲"标题就断开
  function chunkPages(pages, size) {
    const limit = size || 3200;
    const out = [];
    let buf = '', from = null, to = null;
    const isHeading = line => /^\s*(第[一二三四五六七八九十百\d]+[章节讲]|[一二三四五六七八九十]+、|\d+(\.\d+){0,2}\s+\S|Chapter\s+\d+)/.test(line);
    (pages || []).forEach(p => {
      const text = String(p.text || '').trim();
      if (!text) return;
      if (from == null) from = p.n;
      to = p.n;
      buf += (buf ? '\n\n' : '') + '[[p' + p.n + ']]\n' + text;
      const nearLimit = buf.length >= limit;
      const headingSoon = isHeading((text.split('\n')[0] || '')) && buf.length > limit * 0.4;
      if (nearLimit || headingSoon) {
        out.push({ from: from, to: to, text: buf });
        buf = ''; from = null; to = null;
      }
    });
    if (buf) out.push({ from: from, to: to, text: buf });
    return out;
  }

  /* ---------------- 1.5 学习提示词模板 ---------------- */
  const PROFILES = {
    zero: {
      name: '零基础详细精讲',
      brief: '按章节把每个概念的来龙去脉、公式含义和推导细节彻底讲清楚。',
      prompt: '假设我完全零基础，请按章节把每个概念的来龙去脉、公式含义和推导细节彻底讲清楚，不要跳过任何步骤；遇到公式先解释每个符号怎么读、代表什么。'
    },
    exam: {
      name: '考前高频突击',
      brief: '过滤背景废话，聚焦核心考点、必背结论、典型例题与避坑指南。',
      prompt: '按考前突击处理：过滤背景铺垫，聚焦核心考点、必背结论、典型例题和可直接套用的答题模板；明确标注哪些必须背，哪些容易踩坑。'
    },
    engineering: {
      name: '工程与实战应用',
      brief: '重点拆解底层实现逻辑、代码案例与实际应用场景。',
      prompt: '按工程实战处理：重点拆解底层实现逻辑、代码案例、适用场景与参数变化带来的影响，并给出常见错误和踩坑点。'
    },
    custom: {
      name: '自定义指令库',
      brief: '用你自己保存的常用提示词拆解课件。',
      prompt: ''
    }
  };
  function resolveProfile(profile) {
    if (!profile) return { id: 'zero', name: PROFILES.zero.name, text: PROFILES.zero.prompt };
    if (typeof profile === 'string') {
      if (PROFILES[profile]) return { id: profile, name: PROFILES[profile].name, text: PROFILES[profile].prompt };
      return { id: 'custom', name: '自定义', text: profile };
    }
    if (profile.text) return { id: profile.id || 'custom', name: profile.name || '自定义', text: String(profile.text) };
    if (profile.id && PROFILES[profile.id]) return { id: profile.id, name: PROFILES[profile.id].name, text: PROFILES[profile.id].prompt };
    return { id: 'zero', name: PROFILES.zero.name, text: PROFILES.zero.prompt };
  }
  function profileHash(profile) {
    const p = resolveProfile(profile);
    let h = 5381;
    const s = p.id + '|' + p.text;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return Math.abs(h).toString(36);
  }

  /* ---------------- 1.6 学科识别与差异化侧重 ----------------
     根据课程 subject / 标题识别学科，给抽取与讲解追加“学科侧重”说明；
     用户选了自定义提示词（custom / tpl:）时，该说明只作补充，明确让位于用户指令。 */
  const SUBJECT_PACKS = {
    english: {
      id: 'english', name: '英语',
      extract: '英语课件按“语言点”拆分：词汇与固定搭配、语法结构、句型、篇章语境、写作表达分开成点；每点写清使用场景，不要只抄单词表。',
      explain: '英语重语境与用法：先给真实例句和常见搭配，再讲结构；词汇讲词性、搭配、近义辨析和中式英语错误；阅读/写作讲篇章逻辑与可迁移句式。没有公式时 formulas 留空。',
      outline: '按话题、语法模块或听说读写技能组织目录，章节标题要能看出语言功能或语法点。'
    },
    geography: {
      id: 'geography', name: '地理',
      extract: '地理课件按“空间 + 过程”拆分：位置与分布、地理过程与成因、图表判读、人地关系与区域差异分开成点；点明涉及的地图/示意图。',
      explain: '地理重图表与空间：先读图（经纬度、等值线、剖面、统计图），再讲分布规律与成因过程；用“位置—要素—过程—影响”的链条讲清，配区域实例，避免只背结论。',
      outline: '按区域或主题（自然地理/人文地理/区域地理）组织目录，章节能对应到地图或图表判读任务。'
    },
    biology: {
      id: 'biology', name: '生物',
      extract: '生物课件按“概念链 + 过程”拆分：结构、功能、过程（如光合/呼吸/遗传信息流）、实验与调节分开成点；保留概念之间的因果与先后关系。',
      explain: '生物重过程与概念链：按“结构—功能—过程—调节”的顺序讲，画出物质/能量/信息的流向；把容易混淆的概念成对比较，实验题讲清变量与对照。',
      outline: '按生命系统的层次或过程组织目录（分子—细胞—个体—生态），章节标题体现过程或调节机制。'
    },
    liberal: {
      id: 'liberal', name: '文科',
      extract: '文科课件按“论点 + 论据 + 背景”拆分：核心概念、时代/制度背景、论证结构、史料或案例、评价与影响分开成点；保留原文的关键表述。',
      explain: '文科重论证与背景：先交代时代/制度/文本背景，再拆作者的论点、论据和论证方式；给出可迁移的答题框架（是什么—为什么—影响/评价），引用原文关键句，避免空泛抒情。',
      outline: '按时间、主题或论证单元组织目录，章节标题要能对应到考点或论述任务。'
    },
    science: {
      id: 'science', name: '理科',
      extract: '理科课件按“定义—定理—推导—应用”拆分：概念定义、公式与适用条件、推导步骤、典型模型与例题分开成点；公式要保留符号与条件。',
      explain: '理科重公式与推导：先讲定义域/适用条件，再逐步推导并解释每一步为什么成立；公式标明符号读法与单位，配典型模型和易错边界，计算拆到四则运算级别。',
      outline: '按定义—定理—方法—应用组织目录，章节标题具体到概念或方法，避免只写“综合应用”。'
    },
    general: {
      id: 'general', name: '通用',
      extract: '按“概念—方法—应用”拆分知识点，保留课件里的术语与例子，不补充原文没有的内容。',
      explain: '按这一节自身的知识推进顺序讲清楚：先交代要解决的问题，再拆概念、方法与例子；根据内容类型选择推导、案例或论证，不硬套固定模板。',
      outline: '按课件自身的章节逻辑组织目录，章节标题具体、可学。'
    }
  };

  const SUBJECT_RULES = [
    { id: 'english', re: /(英语|英文|english|雅思|托福|四六级|考研英语|grammar|vocabulary|reading|writing)/i },
    { id: 'geography', re: /(地理|地图|气候|洋流|地貌|geography|gis)/i },
    { id: 'biology', re: /(生物|细胞|遗传|生态|生理|基因|biology|dna)/i },
    { id: 'liberal', re: /(语文|历史|史|政治|哲学|文学|法学|法律|经济|管理|社会学|心理|教育|马克思|毛概|思修|history|politics|philosophy|literature|law|economics)/i },
    { id: 'science', re: /(数学|高数|微积分|线性代数|概率|统计|物理|化学|工程|计算机|编程|算法|电路|力学|math|calculus|algebra|physics|chemistry|engineering|programming|computer)/i }
  ];

  function subjectKeyOf(course) {
    const c = course || {};
    const title = String(c.title || '');
    const subj = String(c.subject || '').toLowerCase();
    if (subj === 'english') return 'english';
    // subject 只区分 math / english / major：major 仍看标题关键词
    if (subj !== 'math') {
      for (let i = 0; i < SUBJECT_RULES.length; i++) {
        if (SUBJECT_RULES[i].re.test(title)) return SUBJECT_RULES[i].id;
      }
    }
    if (subj === 'math') return 'science';
    return 'general';
  }

  function subjectOf(course) {
    return SUBJECT_PACKS[subjectKeyOf(course)] || SUBJECT_PACKS.general;
  }

  function isCustomProfile(prof) {
    if (!prof) return false;
    const id = String(prof.id || '');
    return id === 'custom' || id === 'extra' || id.indexOf('tpl:') === 0;
  }

  // 每次从 IndexedDB 取最新课程，避免改名 / 改学科后仍用旧模板
  async function courseOf(courseId) {
    if (!courseId) return null;
    try { return await store.get('courses', courseId) || null; }
    catch (_) { return null; }
  }

  // 自定义模板 id（tpl:xxx）需要到 meta.promptProfiles 里取正文；
  // 其余情况走同步的 resolveProfile。
  async function resolveProfileFull(profile) {
    const raw = typeof profile === 'string' ? profile : (profile && profile.id);
    if (raw && String(raw).startsWith('tpl:')) {
      try {
        const list = await store.getMeta('promptProfiles', []);
        const hit = (list || []).find(x => x && x.id === raw);
        if (hit) return { id: hit.id, name: hit.name || '自定义', text: String(hit.text || '') };
      } catch (e) { /* 读不到就退回默认 */ }
    }
    return resolveProfile(profile);
  }

  /* ---------------- 2. 抽知识点 ---------------- */
  const EXTRACT_SCHEMA = '{"kps":[{"name":"知识点名（≤20字）","summary":"一句话（≤60字）","pages":[起始页,结束页],"tags":["标签"],"prereq_names":["前置知识点名"]}]}';

  async function extractFromChunk(opts) {
    const { courseId, docId, docName, chunk } = opts;
    const profile = await resolveProfileFull(opts.profile);
    const course = await courseOf(courseId);
    const subject = subjectOf(course);
    const custom = isCustomProfile(profile);
    ai.guard();
    const data = await ai.json({
      system: '你是严谨的教研助理，只根据用户给的课件原文提取知识点，不补充原文没有的内容。只输出 JSON。',
      schemaHint: EXTRACT_SCHEMA,
      user: [
        '课件名：' + (docName || '未命名'),
        '课程：' + ((course && course.title) || docName || '未命名') + '（学科：' + subject.name + '）',
        '页码范围：第 ' + chunk.from + '–' + chunk.to + ' 页',
        '本次学习模式：' + profile.name + ' —— ' + profile.text,
        '学科抽取侧重：' + subject.extract,
        custom ? '（用户自定义学习模式优先：上面的学科侧重只作补充，冲突时以学习模式为准。）' : '',
        '要求：把这段文本里"值得单独学一遍"的知识点提炼出来，通常 4–8 个；',
        '- name 用课件里的术语，不要自造（≤20 字）',
        '- summary 一句话说清它解决什么问题（≤60 字）',
        '- pages 必须落在这段范围内',
        '- 只做知识点划分，不要写讲解、不要出题',
        '原文（[[pN]] 是页码标记）：',
        chunk.text.slice(0, 12000)
      ].join('\n')
    }, { role: 'course' });
    const list = Array.isArray(data && data.kps) ? data.kps : (data && data.items) || [];
    const kps = [];
    for (const raw of list.slice(0, 12)) {
      const name = String(raw && raw.name || '').trim().slice(0, 40);
      if (!name) continue;
      const pages = Array.isArray(raw.pages) ? [Number(raw.pages[0]) || chunk.from, Number(raw.pages[1]) || Number(raw.pages[0]) || chunk.to] : [chunk.from, chunk.to];
      const kp = {
        id: 'u:' + (docId || 'doc') + ':' + util.uid('k'),
        courseId: courseId, docId: docId,
        order: 0,                       // 入库后按页码重排
        name: name,
        summary: String(raw.summary || '').trim().slice(0, 200),
        pages: [Math.max(chunk.from, Math.min(pages[0], pages[1])), Math.min(chunk.to, Math.max(pages[0], pages[1]))],
        tags: Array.isArray(raw.tags) ? raw.tags.slice(0, 4).map(t => String(t).slice(0, 20)) : [],
        prereqNames: Array.isArray(raw.prereq_names) ? raw.prereq_names.slice(0, 6).map(String) : [],
        status: 'draft',
        profile: profile.id,
        profileText: profile.text,
        sourceText: chunk.text.slice(0, 20000),
        content: null
      };
      kps.push(kp);
    }
    // 去重：同文档内名字相同或页码高度重叠（>60%）的不重复入库
    const existing = await store.kpsOf(courseId);
    const kept = [];
    for (const kp of kps) {
      const dup = existing.some(e => e.docId === docId && (
        e.name === kp.name || overlapRatio(e.pages, kp.pages) > 0.6
      ));
      if (!dup) kept.push(kp);
    }
    await store.putMany('kps', kept);
    return kept;
  }

  function overlapRatio(a, b) {
    if (!a || !b) return 0;
    const inter = Math.max(0, Math.min(a[1], b[1]) - Math.max(a[0], b[0]) + 1);
    const span = Math.max(1, Math.max(a[1], b[1]) - Math.min(a[0], b[0]) + 1);
    return inter / span;
  }

  // 入库后按“文档加入顺序 → 页码”重新编号：
  // 追加课件时新文档的 createdAt 更晚，知识点自然排到课程末尾，不覆盖已有顺序。
  async function reorder(courseId) {
    const [kps, docs] = await Promise.all([
      store.kpsOf(courseId),
      store.docsOf(courseId).catch(() => [])
    ]);
    const rank = new Map();
    (docs || []).slice()
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0) || String(a.id).localeCompare(String(b.id)))
      .forEach((d, i) => rank.set(d.id, i));
    const rankOf = k => (k.docId != null && rank.has(k.docId)) ? rank.get(k.docId) : 0;
    kps.sort((a, b) => rankOf(a) - rankOf(b) ||
      ((a.pages && a.pages[0]) || 0) - ((b.pages && b.pages[0]) || 0) ||
      String(a.name).localeCompare(String(b.name)));
    let i = 0;
    for (const k of kps) { k.order = ++i; }
    await store.putMany('kps', kps);
    return kps;
  }

  /* ---------------- 3. 讲解 ---------------- */
  const EXPLAIN_SCHEMA = '{"oneLine":"一句话","deep":{"intro":"这一节要解决什么问题（2–4 句自然开场）","sections":[{"heading":"具体内容标题（不要用固定模板词）","body":"2–4 段自然长文，可含 $…$","formulas":[{"latex":"LaTeX 公式","note":"这个公式在说什么"}],"example":{"q":"例题题干","steps":[{"do":"做什么","math":"LaTeX","why":"为什么"}],"answer":"答案"}}],"keyPoints":["必须记住的结论"],"summary":"收束总结"},"tips":["技巧/口诀"],"pitfalls":[{"wrong":"错误做法","right":"正确做法","why":"为什么"}],"examples":[{"q":"例题题干","a":"答案","steps":[{"do":"做什么","math":"LaTeX","why":"为什么"}]}],"citations":[{"claim":"结论","page":0}],"beyondSource":false,"intuition":[{"topic":"","text":"可含 $…$"}],"standard":[{"name":"定义名","latex":"LaTeX 公式","symbols":[{"sym":"符号","read":"中文谐音读法","mean":"含义"}],"note":""}]}';

  function kpHash(kp) {
    // 内容指纹：原文片段变了才重新生成
    const src = (kp.sourceText || '') + '|' + (kp.summary || '') + '|' + JSON.stringify(kp.pages || []);
    let h = 5381;
    for (let i = 0; i < src.length; i++) h = ((h << 5) + h + src.charCodeAt(i)) | 0;
    return Math.abs(h).toString(36);
  }

  const TUTOR_SYSTEM = [
    '你是「汐 · 伴学笔记」，星汐学园的伴学伙伴，面向基础薄弱的学生。语气自然、温和、专业，不进行角色扮演，不使用「学姐/学弟/学妹」等称呼。',
    '你的任务不是套模板，而是像一位真正懂教学的老师，按这一节的知识推进顺序，用自然长文把来龙去脉、关键概念、公式推导、实际应用和易错细节一次性讲透。',
    '只依据给定课件片段讲解；课件没提到的补充要在 beyondSource 里标 true。',
    '铁律：',
    '- 严禁出现「显然」「易得」「同理可证」「留作练习」等高冷词；',
    '- 希腊字母或数学符号第一次出现，必须标注中文谐音读法与通俗含义（如 ξ 读作“克西”）；',
    '- 推导拆到小学四则运算级别，每一步都说明为什么这样变；',
    '- 公式一律标准 LaTeX（行内 $…$，独立成行 $$…$$），禁止输出 ² ∫ → × ≤ 等 Unicode 数学符号。',
    '只输出 JSON。'
  ].join('\n');

  async function explain(kp, force, profile, instruction) {
    ai.guard();
    const prof = await resolveProfileFull(profile || kp.profile || 'zero');
    const course = await courseOf(kp.courseId);
    const subject = subjectOf(course);
    const custom = isCustomProfile(prof);
    const extra = String(instruction || '').trim();
    const key = 'explain:v2:' + kp.id + ':' + kpHash(kp) + ':' + profileHash(prof) + ':s:' + subject.id + (extra ? ':' + profileHash({ id: 'extra', text: extra }) : '');
    if (force) await ai.dropCache(key);
    return ai.cached(key, async () => {
      const data = await ai.json({
        system: TUTOR_SYSTEM,
        schemaHint: EXPLAIN_SCHEMA,
        maxTokens: 12000,
        user: [
          '课程：' + ((course && course.title) || '未命名课程') + '（学科：' + subject.name + '）',
          '知识点：' + kp.name,
          '一句话：' + (kp.summary || ''),
          '学习模式：' + prof.name + ' —— ' + prof.text,
          '学科侧重（' + subject.name + '）：' + subject.explain,
          custom ? '（用户自定义学习模式优先：上面的学科侧重只作补充，冲突时以学习模式的要求为准。）' : '',
          extra ? '本次重讲补充要求：' + extra : '',
          '课件原文片段（[[pN]] 是页码）：',
          (kp.sourceText || '（没有原文，请只讲这个知识点的通用内容，并把 beyondSource 设为 true）').slice(0, 9000),
          '要求：',
          '- deep 是主体：按这一节的知识推进顺序自然展开 3–6 个小节，每节 2–4 段话；标题要具体（如“为什么要先看定义域”“从割线到切线”），不要用“直觉版/标准版/严谨版”这类固定模板词。',
          '- 讲解按上面的学科侧重展开；不同学科不要互相套模板，没有公式的科目 formulas 保持空数组。',
          '- deep.sections[].formulas 放这一节的关键公式；正文里的短公式可以用 $…$，长公式请放 formulas.latex。',
          '- deep.sections[].example 可选：给一个紧跟本节内容的小例子，steps 每步 do/math/why。',
          '- deep.keyPoints 列 3–5 条必须记住的结论；deep.summary 用 2–3 句收束。',
          '- oneLine：一句人话，说清这东西是什么、有什么用。',
          '- tips：2–4 条解题技巧或口诀；pitfalls：2–3 个常见错误（wrong/right/why）。',
          '- examples：1–2 道完整例题，steps 每步含 do/math/why。',
          '- intuition/standard 可选：只有在确实需要补充直觉或严格定义时才填，不要为了凑字段重复 deep 的内容。',
          '- citations：把关键结论对应到页码（没有原文就给空数组）；不要编造页码。'
        ].filter(Boolean).join('\n')
      }, { role: 'course' });
      return normalizeExplain(data, kp, prof);
    });
  }

  function normalizeExplain(d, kp, prof) {
    d = d || {};
    const arr = x => (Array.isArray(x) ? x : (x ? [x] : []));
    const deepRaw = d.deep || d.deepDive || null;
    const deep = deepRaw ? {
      intro: String(deepRaw.intro || '').slice(0, 1600),
      sections: arr(deepRaw.sections).map(s => ({
        heading: String(s.heading || s.title || '').slice(0, 80),
        body: String(s.body || s.text || '').slice(0, 5000),
        formulas: arr(s.formulas).map(f => ({
          latex: String(f.latex || f.formula || '').slice(0, 1600),
          note: String(f.note || f.meaning || '').slice(0, 600)
        })).slice(0, 6),
        example: s.example ? {
          q: String(s.example.q || s.example.question || '').slice(0, 1500),
          answer: String(s.example.answer || s.example.a || '').slice(0, 1500),
          steps: arr(s.example.steps).map(st => ({ do: String(st.do || '').slice(0, 220), math: String(st.math || '').slice(0, 1200), why: String(st.why || '').slice(0, 600) })).slice(0, 10)
        } : null
      })).slice(0, 8),
      keyPoints: arr(deepRaw.keyPoints).map(x => String(x).slice(0, 400)).slice(0, 8),
      summary: String(deepRaw.summary || '').slice(0, 2400)
    } : null;
    return {
      deep,
      oneLine: String(d.oneLine || d.one_liner || kp.summary || '').slice(0, 400),
      intuition: arr(d.intuition).map(x => ({ topic: String(x.topic || '直觉').slice(0, 40), text: String(x.text || x).slice(0, 2000) })).slice(0, 3),
      standard: arr(d.standard).map(x => ({
        name: String(x.name || '定义').slice(0, 60),
        latex: String(x.latex || '').slice(0, 1500),
        symbols: arr(x.symbols).map(s => ({ sym: String(s.sym || '').slice(0, 60), read: String(s.read || '').slice(0, 60), mean: String(s.mean || '').slice(0, 200) })).slice(0, 10),
        note: String(x.note || '').slice(0, 800)
      })).slice(0, 3),
      tips: arr(d.tips).map(t => String(t).slice(0, 300)).slice(0, 6),
      pitfalls: arr(d.pitfalls).map(p => ({ wrong: String(p.wrong || '').slice(0, 300), right: String(p.right || '').slice(0, 300), why: String(p.why || '').slice(0, 500) })).slice(0, 4),
      examples: arr(d.examples).map(e => ({
        q: String(e.q || e.question || '').slice(0, 1500),
        a: String(e.a || e.answer || '').slice(0, 1500),
        steps: arr(e.steps).map(s => ({ do: String(s.do || '').slice(0, 200), math: String(s.math || '').slice(0, 1200), why: String(s.why || '').slice(0, 600) })).slice(0, 8)
      })).slice(0, 3),
      citations: arr(d.citations).map(c => ({ claim: String(c.claim || '').slice(0, 200), page: Number(c.page) || null })).slice(0, 8),
      beyondSource: !!d.beyondSource,
      profile: prof ? prof.id : 'zero',
      generatedAt: Date.now(),
      model: ai.state.model || ''
    };
  }

  /* ---------------- 4. 出题 ---------------- */
  const Q_SCHEMA = '{"questions":[{"type":"choice|fill|open","level":"基础|进阶","stem":"题干（可含 $…$）","options":["A","B","C","D"],"answer":"答案（choice 填 A/B/C/D；fill 填数值或表达式；open 给完整答案）","answer_check":"只有数值题才给：一个不含字母的数值表达式，用 + - * / ** 和 Math 函数","explain":"解析","steps":[{"do":"","math":"","why":""}],"hints":["提示1","提示2","提示3"]}]}';

  async function genQuestions(kp, n, force, profile) {
    ai.guard();
    const prof = await resolveProfileFull(profile || kp.profile || 'zero');
    const count = Math.max(1, Math.min(8, n || 5));
    const key = 'questions:' + kp.id + ':' + kpHash(kp) + ':' + count + ':' + profileHash(prof);
    if (force) await ai.dropCache(key);
    const data = await ai.cached(key, () => ai.json({
      system: '你是考研数学命题老师，严格依据给定知识点与课件原文出题。答案必须正确、可自洽推导；数值题的 answer_check 必须是能直接求值的数。数学一律标准 LaTeX，禁止 Unicode 数学符号。只输出 JSON。',
      schemaHint: Q_SCHEMA,
      user: [
        '知识点：' + kp.name,
        '说明：' + (kp.summary || ''),
        '学习模式：' + prof.name + ' —— ' + prof.text,
        '课件片段：',
        (kp.sourceText || '（无原文）').slice(0, 6000),
        '出 ' + count + ' 道题：至少 2 道选择（4 个选项）、1 道填空、其余简答/计算；难度从基础到进阶。',
        '要求：',
        '- choice 的 answer 只写 A/B/C/D 之一，options 必须 4 个',
        '- fill 的 answer_check 给纯数值表达式（如 "2*(3+4)"），不要带字母变量',
        '- open 的 answer 写完整结论，explain 写思路',
        '- steps 每步 do/math/why，数学用 LaTeX；解析要拆到不跳步',
        '- hints 三级：第一级指方向，第二级给关键一步，第三级接近完整',
        '- 不要出课件范围之外的偏题',
        '- 输出紧凑 JSON（不要缩进换行），steps 最多 3 步，避免被长度上限截断'
      ].join('\n'),
      maxTokens: 8000
    }, { role: 'course' })).catch(async (e) => {
      // 输出被截断时退一步：清缓存，少要一道题、温度更低再试一次
      if (!/JSON|截断|不完整/.test(e.message || '')) throw e;
      await ai.dropCache(key);
      return ai.json({
        system: '你是考研数学命题老师，严格依据知识点出题。答案必须正确。只输出紧凑 JSON，不要任何多余文字。',
        schemaHint: Q_SCHEMA,
        user: ['知识点：' + kp.name, '说明：' + (kp.summary || ''), '出 ' + Math.max(1, count - 1) + ' 道题（1 选择 + 1 填空即可），题干简短。'].join('\n'),
        maxTokens: 8000,
        temperature: 0.1
      }, { role: 'course' });
    });
    const list = Array.isArray(data && data.questions) ? data.questions : (data && data.items) || [];
    const out = [];
    for (const q of list.slice(0, count)) {
      const type = ['choice', 'fill', 'open'].indexOf(q.type) >= 0 ? q.type : 'open';
      const item = {
        id: 'q:' + kp.id + ':' + util.uid(''),
        kpId: kp.id, courseId: kp.courseId,
        type: type,
        level: String(q.level || '基础').slice(0, 20),
        stem: String(q.stem || q.question || '').slice(0, 2000),
        options: Array.isArray(q.options) ? q.options.slice(0, 6).map(o => String(o).slice(0, 500)) : [],
        answer: String(q.answer || '').slice(0, 2000),
        explain: String(q.explain || '').slice(0, 3000),
        steps: Array.isArray(q.steps) ? q.steps.slice(0, 8).map(s => ({ do: String(s.do || '').slice(0, 200), math: String(s.math || '').slice(0, 800), why: String(s.why || '').slice(0, 400) })) : [],
        hints: Array.isArray(q.hints) ? q.hints.slice(0, 3).map(h => String(h).slice(0, 400)) : [],
        origin: 'ai', createdAt: Date.now()
      };
      item.verify = verifyNumeric(item, q.answer_check);
      out.push(item);
    }
    await store.putMany('questions', out);
    return out;
  }

  // 数值自检：answer_check 能算出来、且与 answer 里第一个数字接近，就算通过
  const SAFE = /^[\d\s+\-*/().^%,]|Math\./;
  function evalCheck(expr) {
    const s = String(expr || '').trim().replace(/\^/g, '**');
    if (!s) return NaN;
    if (/[A-Za-z]/.test(s.replace(/Math\.[a-zA-Z]+/g, ''))) return NaN;
    if (!SAFE.test(s) && !/^[\d\s+\-*/().^%,]/.test(s)) return NaN;
    try {
      const v = Function('"use strict";return (' + s + ');')();
      return typeof v === 'number' && isFinite(v) ? v : NaN;
    } catch (e) { return NaN; }
  }
  function verifyNumeric(q, check) {
    if (!check) return { checked: false, ok: false, reason: '非数值题' };
    const got = evalCheck(check);
    if (!isFinite(got)) return { checked: false, ok: false, reason: 'answer_check 算不出数' };
    const m = String(q.answer).replace(/,/g, '').match(/-?\d+(\.\d+)?/);
    if (!m) return { checked: false, ok: false, reason: '答案里没有数字' };
    const want = parseFloat(m[0]);
    const ok = Math.abs(got - want) <= Math.max(1e-6, Math.abs(want) * 0.01);
    return { checked: true, ok: ok, got: got, want: want, reason: ok ? '数值一致' : '数值不一致' };
  }

  /* ---------------- 5. 批改（主观题） ---------------- */
  const GRADE_SCHEMA = '{"score":1,"hit":["答对的要点"],"miss":["漏掉的要点"],"feedback":"一句话点评"}';
  async function gradeOpen(q, userAnswer) {
    ai.guard();
    const key = 'grade:' + q.id + ':' + (function (s) { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return Math.abs(h).toString(36); })(String(userAnswer || ''));
    return ai.cached(key, () => ai.json({
      system: '你是阅卷老师，按要点给分：全对 1，部分对 0.5，错误 0。只输出 JSON。',
      schemaHint: GRADE_SCHEMA,
      user: ['题目：' + q.stem, '标准答案：' + q.answer, '解析：' + (q.explain || '') , '学生作答：' + String(userAnswer || '（空白）').slice(0, 2000)].join('\n')
    }, { role: 'course' })).then(d => ({
      score: [0, 0.5, 1].indexOf(Number(d && d.score)) >= 0 ? Number(d.score) : (Number(d && d.score) >= 0.75 ? 1 : Number(d && d.score) >= 0.25 ? 0.5 : 0),
      hit: Array.isArray(d && d.hit) ? d.hit.slice(0, 6).map(String) : [],
      miss: Array.isArray(d && d.miss) ? d.miss.slice(0, 6).map(String) : [],
      feedback: String((d && d.feedback) || '').slice(0, 500)
    }));
  }

  /* ---------------- 6. 队列处理器 ---------------- */
  function registerHandlers() {
    queue.register('extract', async (job, ctx) => {
      ctx.progress('正在抽取第 ' + job.payload.from + '–' + job.payload.to + ' 页');
      const kps = await extractFromChunk({
        courseId: job.courseId, docId: job.docId,
        docName: job.payload.docName, chunk: job.payload, profile: job.payload.profile
      });
      const ordered = await reorder(job.courseId);
      const doc = await store.get('docs', job.docId);
      if (doc) {
        doc.extractedTo = Math.max(doc.extractedTo || 0, job.payload.to);
        doc.kpCount = ordered.filter(k => k.docId === job.docId).length;
        await store.put('docs', doc);
      }
      // 追加课件后课程总知识点数要跟着更新（不新增表，不动 schema）
      try {
        const course = await store.get('courses', job.courseId);
        if (course) {
          course.kpCount = ordered.length;
          course.updatedAt = Date.now();
          await store.put('courses', course);
        }
      } catch (e) { /* 课程被删除时静默 */ }
      ctx.progress('第 ' + job.payload.from + '–' + job.payload.to + ' 页：+' + kps.length + ' 个知识点');
      return kps.length;
    });

    queue.register('explain', async (job, ctx) => {
      const kp = await store.get('kps', job.payload.kpId);
      if (!kp) throw new Error('知识点不存在');
      ctx.progress('正在生成讲解：' + kp.name);
      const old = kp.content || null;
      const content = await explain(kp, !!job.payload.force, job.payload.profile, job.payload.instruction);
      if (old) {
        kp.history = [{ content: old, at: Date.now(), profile: old.profile || '', instruction: job.payload.instruction || '' }]
          .concat(kp.history || []).slice(0, 3);
      }
      kp.content = content; kp.status = 'ready';
      await store.put('kps', kp);
      return content.oneLine;
    });

    queue.register('questions', async (job, ctx) => {
      const kp = await store.get('kps', job.payload.kpId);
      if (!kp) throw new Error('知识点不存在');
      ctx.progress('正在出题：' + kp.name);
      const qs = await genQuestions(kp, job.payload.count || 5, !!job.payload.force, job.payload.profile);
      return qs.length;
    });
  }

  /* ---------------- 7. 内置课程灌库 ---------------- */
  const BUILTIN_VERSION = 3;
  async function seedBuiltin(force) {
    const b = window.__BUILTIN__;
    if (!b || !b.kps || !b.kps.length) return { seeded: false, reason: '没有内置数据' };
    const doneVer = await store.getMeta('builtinVersion', 0);
    if (!force && doneVer === BUILTIN_VERSION) return { seeded: false, reason: '已是最新' };

    // 内置课程允许用户改名/简介/换封面；重灌时保留这些自定义字段
    const existing = await store.courses();
    const oldById = {};
    existing.forEach(c => { oldById[c.id] = c; });
    const courses = (b.courses || []).map(c => {
      const prev = oldById[c.id] || {};
      return {
        id: c.id,
        title: prev.title || c.title,
        kind: 'builtin', bookId: c.bookId || '', kpCount: c.kpCount || 0,
        desc: prev.desc || '', subject: prev.subject || '',
        cover: prev.cover || '', coverTried: prev.coverTried || false,
        createdAt: prev.createdAt || Date.now(), updatedAt: Date.now()
      };
    });
    await store.putMany('courses', courses);

    // 分批写，避免一次事务过大卡住首屏
    const all = b.kps;
    for (let i = 0; i < all.length; i += 20) {
      const batch = all.slice(i, i + 20).map(k => {
        const questions = (k.questions || []).map(q => Object.assign({}, q, {
          id: 'bq:' + k.id + ':' + q.id, kpId: k.id, courseId: k.courseId, origin: 'builtin',
          createdAt: Date.now(),
          verify: { checked: false, ok: false, reason: '原题，人工核对过' }
        }));
        return Object.assign({}, k, { status: 'ready', seededAt: Date.now(), _questions: questions });
      });
      await store.putMany('kps', batch.map(k => { const c = Object.assign({}, k); delete c._questions; return c; }));
      const qs = [];
      batch.forEach(k => qs.push.apply(qs, k._questions));
      await store.putMany('questions', qs);
      if (i % 100 === 0) await new Promise(r => setTimeout(r, 0));
    }
    await store.setMeta('builtinVersion', BUILTIN_VERSION);
    return { seeded: true, kps: all.length, courses: courses.length };
  }

  MLS.ingest = { chunkPages, extractFromChunk, reorder, explain, genQuestions, gradeOpen, verifyNumeric, evalCheck, registerHandlers, seedBuiltin, overlapRatio, kpHash, PROFILES, resolveProfile, resolveProfileFull, profileHash, subjectOf, subjectKeyOf, SUBJECT_PACKS, isCustomProfile };
})();
