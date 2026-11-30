/* course/outline.js —— 整书重建（window.MLS.outline）
   职责：
   1) 用 AI 按课程标题 / 学科 / 现有知识点生成章节目录 JSON，存 meta['outline:<courseId>']
   2) 把目录里的每一节与现有 kp 做模糊匹配：优先复用已有 kp，匹配不到就标为“需先追加课件”
   3) 只给匹配到的 kp 排 explain 任务（force=true，旧讲解由队列处理器写入 history）
   进度不新增表：任务进现有 jobs，计划快照存 meta['rebuild:<courseId>']。
   本文件不在 index.html 里静态加载，由 pages/course.js 动态 import。 */
(function () {
  const MLS = window.MLS = window.MLS || {};
  const store = MLS.store, ai = MLS.ai, queue = MLS.queue, ingest = MLS.ingest;

  const VERSION = 1;
  const MAX_CHAPTERS = 12;
  const MAX_SECTIONS = 40;
  const MATCH_THRESHOLD = 0.5;
  const OUTLINE_SCHEMA = '{"chapters":[{"title":"章标题","sections":["节标题1","节标题2"]}]}';

  function outlineKey(courseId) { return 'outline:' + courseId; }
  function planKey(courseId) { return 'rebuild:' + courseId; }

  function clean(s, n) {
    return String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n || 60);
  }

  function normalizeSections(raw) {
    const out = [];
    const arr = Array.isArray(raw) ? raw : (raw ? [raw] : []);
    arr.forEach(x => {
      const title = clean(typeof x === 'string' ? x : (x && (x.title || x.name || x.heading)), 60);
      if (title && out.indexOf(title) < 0) out.push(title);
    });
    return out;
  }

  /* AI 偶尔多包一层或改字段名；这里统一成 {chapters:[{title, sections:[string]}]} */
  function normalize(raw, courseId) {
    const src = raw || {};
    let chaptersRaw = Array.isArray(raw)
      ? raw
      : (src.chapters || src.outline || src.catalog || src.toc || []);
    if (!Array.isArray(chaptersRaw) && chaptersRaw && Array.isArray(chaptersRaw.chapters)) chaptersRaw = chaptersRaw.chapters;
    const chapters = [];
    let sectionTotal = 0;
    (Array.isArray(chaptersRaw) ? chaptersRaw : []).forEach(ch => {
      if (chapters.length >= MAX_CHAPTERS || sectionTotal >= MAX_SECTIONS) return;
      const title = clean(typeof ch === 'string' ? ch : (ch && (ch.title || ch.name || ch.chapter)), 60);
      if (!title) return;
      let sections = normalizeSections(ch && (ch.sections || ch.items || ch.units));
      if (!sections.length) sections = [title];
      const room = Math.max(0, MAX_SECTIONS - sectionTotal);
      sections = sections.slice(0, room);
      if (!sections.length) return;
      chapters.push({ title: title, sections: sections });
      sectionTotal += sections.length;
    });
    return {
      version: VERSION,
      courseId: courseId || '',
      chapters: chapters,
      sectionCount: sectionTotal,
      at: Date.now(),
      source: 'ai'
    };
  }

  async function load(courseId) {
    if (!courseId) return null;
    try {
      const raw = await store.getMeta(outlineKey(courseId), null);
      if (!raw || !Array.isArray(raw.chapters) || !raw.chapters.length) return null;
      return raw;
    } catch (e) { return null; }
  }

  async function save(courseId, outline) {
    if (!courseId) throw new Error('缺少课程 ID');
    const cleanOutline = normalize(outline, courseId);
    if (!cleanOutline.chapters.length) throw new Error('目录是空的，无法保存');
    await store.setMeta(outlineKey(courseId), cleanOutline);
    return cleanOutline;
  }

  async function remove(courseId) {
    try { await store.del('meta', outlineKey(courseId)); } catch (e) { /* 忽略 */ }
  }

  /* 生成目录：只给章 / 节标题，不生成任何讲解内容 */
  async function generate(course, kps, opts) {
    ai.guard();
    const subject = ingest.subjectOf(course);
    const list = (kps || []).slice().sort((a, b) => (a.order || 0) - (b.order || 0)).slice(0, 120);
    const kpLines = list.map((k, i) => (i + 1) + '. ' + clean(k.name, 40) + (k.summary ? ' —— ' + clean(k.summary, 80) : '')).join('\n');
    const data = await ai.json({
      system: '你是教研目录编辑：只根据课程名称、学科和已有知识点整理整书目录，不写讲解、不编造课件没有的细节。只输出 JSON。',
      schemaHint: OUTLINE_SCHEMA,
      maxTokens: 3000,
      user: [
        '课程标题：' + clean(course && course.title, 120),
        '学科：' + subject.name,
        '学科目录侧重：' + subject.outline,
        '现有知识点（按课程顺序，可能只覆盖一部分内容）：',
        kpLines || '（还没有知识点，请按课程标题和学科常规章节组织）',
        '要求：',
        '- 生成 6–' + MAX_CHAPTERS + ' 章，每章 2–6 节，总节数不超过 ' + MAX_SECTIONS,
        '- 章 / 节标题要具体、可学，能对应到上面的知识点或本学科常规内容',
        '- 如果现有知识点不足以覆盖某章，仍可给出章节标题，但不要补充讲解内容',
        '- 不要输出页码、不要输出 JSON 以外的文字',
        '只输出：{"chapters":[{"title":"章标题","sections":["节标题","节标题"]}]}'
      ].join('\n')
    });
    const outline = normalize(data, course && course.id);
    if (!outline.chapters.length) throw new Error('模型没有返回可用的目录结构，可以重试一次或检查模型是否支持 JSON 输出。');
    outline.subject = subject.id;
    outline.courseTitle = clean(course && course.title, 120);
    outline.source = (opts && opts.source) || 'ai';
    await save(course.id, outline);
    return outline;
  }

  /* ---------------- 目录 ↔ 知识点 匹配 ---------------- */

  function normTitle(s) {
    return String(s || '')
      .toLowerCase()
      .replace(/第[一二三四五六七八九十百零\d]+[章节讲单元篇部]/g, '')
      .replace(/(本章|本节|本讲|小结|复习|习题|练习|附录|引言|概述|简介|导论)/g, '')
      .replace(/(以及|及其|与|和|及|的|之|等)/g, '')
      .replace(/[\s\d.,，。、：:；;！!？?（）()《》〈〉【】\[\]“”"'’·\-—_/\\|]+/g, '');
  }

  function bigrams(s) {
    const out = [];
    if (s.length < 2) return s ? [s] : out;
    for (let i = 0; i < s.length - 1; i++) out.push(s.slice(i, i + 2));
    return out;
  }

  function dice(a, b) {
    if (!a || !b) return 0;
    if (a === b) return 1;
    const A = bigrams(a), B = bigrams(b);
    if (!A.length || !B.length) return 0;
    const used = new Array(B.length).fill(false);
    let hit = 0;
    A.forEach(x => {
      for (let i = 0; i < B.length; i++) {
        if (!used[i] && B[i] === x) { used[i] = true; hit++; break; }
      }
    });
    return (2 * hit) / (A.length + B.length);
  }

  function scoreTitle(sectionTitle, kpName) {
    const a = normTitle(sectionTitle), b = normTitle(kpName);
    if (!a || !b) return 0;
    if (a === b) return 1;
    if (a.length >= 2 && b.length >= 2 && (a.indexOf(b) >= 0 || b.indexOf(a) >= 0)) return 0.92;
    return dice(a, b) * 0.85;
  }

  /* 每节挑一个得分最高的 kp；每个 kp 只用一次。优先级：名称匹配分数 → 已有讲解 → 课程顺序 */
  function match(outline, kps) {
    const list = (kps || []).slice();
    const used = Object.create(null);
    const chapters = [];
    let matchedCount = 0;
    const missing = [];

    (outline && outline.chapters || []).forEach(ch => {
      const sections = [];
      (ch.sections || []).forEach(secTitle => {
        let best = null, bestScore = 0;
        list.forEach(k => {
          if (used[k.id]) return;
          const score = scoreTitle(secTitle, k.name);
          if (score > bestScore + 1e-9 ||
            (Math.abs(score - bestScore) < 1e-9 && best && score > 0 &&
              ((k.content ? 1 : 0) > ((best.content ? 1 : 0)) ||
                ((k.order || 0) < (best.order || 0))))) {
            best = k; bestScore = score;
          }
        });
        if (best && bestScore >= MATCH_THRESHOLD) {
          used[best.id] = 1;
          matchedCount++;
          sections.push({
            title: secTitle, kpId: best.id, kpName: best.name,
            score: Math.round(bestScore * 100) / 100,
            hasContent: !!best.content
          });
        } else {
          sections.push({ title: secTitle, kpId: '', kpName: '', score: Math.round(bestScore * 100) / 100, hasContent: false });
          missing.push({ chapter: ch.title, section: secTitle });
        }
      });
      chapters.push({ title: ch.title, sections: sections });
    });

    return {
      chapters: chapters,
      matchedCount: matchedCount,
      missing: missing,
      total: chapters.reduce((n, ch) => n + ch.sections.length, 0)
    };
  }

  /* 把匹配到的节排进 explain 队列；匹配不到的节只返回，不伪造内容 */
  async function enqueue(courseId, matched, opts) {
    const o = opts || {};
    const seen = Object.create(null);
    const jobs = [];
    const planAt = Date.now();
    (matched && matched.chapters || []).forEach(ch => {
      (ch.sections || []).forEach(sec => {
        if (!sec.kpId || seen[sec.kpId]) return;
        seen[sec.kpId] = 1;
        jobs.push({ kpId: sec.kpId, chapter: ch.title, section: sec.title });
      });
    });

    let added = 0;
    for (const item of jobs) {
      await queue.enqueue({
        kind: 'explain',
        courseId: courseId,
        docId: '',
        payload: {
          kpId: item.kpId,
          force: true,
          profile: o.profile,
          instruction: o.instruction || '',
          plan: 'outline',
          planAt: planAt,
          chapter: clean(item.chapter, 60),
          section: clean(item.section, 60)
        }
      });
      added++;
    }

    const record = {
      version: VERSION,
      courseId: courseId,
      at: planAt,
      outlineAt: (o.outline && o.outline.at) || null,
      total: jobs.length,
      missing: (matched && matched.missing || []).slice(0, 60),
      kpIds: jobs.map(j => j.kpId),
      status: 'queued'
    };
    try { await store.setMeta(planKey(courseId), record); } catch (e) { /* 忽略 */ }
    return { added: added, plan: record };
  }

  async function planOf(courseId) {
    try { return await store.getMeta(planKey(courseId), null); } catch (e) { return null; }
  }

  async function jobsOf(courseId) {
    const all = await queue.list({ courseId: courseId });
    return (all || []).filter(j => j.kind === 'explain' && j.payload && j.payload.plan === 'outline');
  }

  async function retryFailed(courseId) {
    const list = await jobsOf(courseId);
    let n = 0;
    for (const j of list) {
      if (j.status === 'failed') { await queue.retry(j.id); n++; }
    }
    return n;
  }

  async function clearPlan(courseId) {
    try { await store.del('meta', planKey(courseId)); } catch (e) { /* 忽略 */ }
  }

  MLS.outline = {
    VERSION, MAX_CHAPTERS, MAX_SECTIONS, MATCH_THRESHOLD,
    keyOf: outlineKey, planKeyOf: planKey,
    load, save, remove, generate, normalize, match, enqueue, planOf, jobsOf, retryFailed, clearPlan,
    scoreTitle, normTitle
  };
})();
