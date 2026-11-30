/* site/js/course/builtin.js —— 内置教材 → 知识点（KP）适配器
 *
 * 输入：build.js 汇总出来的 bundle（最终写成 site/builtin.js 的 window.__BUILTIN__）
 * 输出：展平的 KP 数组 / 课程列表，供新前端使用。
 *
 * 纯函数：不依赖 DOM、不依赖 KaTeX、不读写存储。
 * 文本一律原样保留（含 $…$ 行内公式与 {{参数}} 占位），不做 Markdown 转换。
 * 同时支持浏览器（root.BuiltinCourse）与 Node（module.exports）。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BuiltinCourse = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  function str(v) { return typeof v === 'string' ? v : (v == null ? '' : String(v)); }
  function arr(v) { return Array.isArray(v) ? v : []; }
  function nonEmpty(s) { return typeof s === 'string' && s.trim() !== ''; }

  /* 把一棵「讲/小节」按学习顺序展开：books 顺序 → lectureNo → 讲内 sections 顺序。
     讲级结构里的 sections[].no 与小节文件的 sectionNo 一致，用它配对。
     找不到结构信息的小节兜底排在所属教材末尾，保证一节都不丢。 */
  function orderedSections(data) {
    const books = arr(data && data.books);
    const sections = (data && data.sections) || {};
    const lectures = (data && data.lectures) || {};
    const lecList = Object.keys(lectures).map(k => lectures[k]).filter(Boolean);

    const byKey = new Map();
    Object.keys(sections).forEach(id => {
      const s = sections[id];
      if (!s) return;
      byKey.set(str(s.bookId) + '|' + s.lectureNo + '|' + str(s.sectionNo), s);
    });

    const used = new Set();
    const out = [];
    const bookOrder = {};
    books.forEach((b, i) => { bookOrder[b.id] = i; });

    books.forEach(book => {
      const mine = lecList
        .filter(l => l.bookId === book.id)
        .sort((a, z) => (a.lectureNo || 0) - (z.lectureNo || 0));
      mine.forEach(lec => {
        arr(lec.sections).forEach(meta => {
          const sec = byKey.get(str(book.id) + '|' + lec.lectureNo + '|' + str(meta.no));
          if (sec && !used.has(sec.id)) {
            used.add(sec.id);
            out.push({ book: book, lec: lec, sec: sec });
          }
        });
      });
    });

    // 兜底：数据里有、但讲级结构没列到的小节
    const rest = Object.keys(sections)
      .map(id => sections[id])
      .filter(s => s && !used.has(s.id));
    rest.sort((a, b) => {
      const ba = bookOrder[a.bookId] == null ? 999 : bookOrder[a.bookId];
      const bb = bookOrder[b.bookId] == null ? 999 : bookOrder[b.bookId];
      if (ba !== bb) return ba - bb;
      if ((a.lectureNo || 0) !== (b.lectureNo || 0)) return (a.lectureNo || 0) - (b.lectureNo || 0);
      return str(a.sectionNo).localeCompare(str(b.sectionNo), 'zh');
    });
    rest.forEach(sec => {
      const book = books.find(b => b.id === sec.bookId) || { id: sec.bookId, title: sec.bookId };
      const lec = lecList.find(l => l.bookId === sec.bookId && l.lectureNo === sec.lectureNo) ||
        { lectureNo: sec.lectureNo, title: '' };
      out.push({ book: book, lec: lec, sec: sec });
    });

    return out;
  }

  function mapRichBlocks(blocks) {
    return arr(blocks).map(b => ({ topic: str(b && b.topic), text: str(b && b.text) }));
  }

  function mapSymbols(list) {
    return arr(list).map(s => ({
      sym: str(s && s.sym),
      read: str(s && s.read),
      mean: str(s && s.mean)
    }));
  }

  function mapStandard(standard) {
    return arr(standard && standard.definitionBlocks).map(d => {
      const demo = d && d.numericDemo;
      const note = str((d && d.sourceNote) || (demo && demo.label));
      return {
        name: str(d && d.name),
        latex: str(d && d.latex),
        symbols: mapSymbols(d && (d.symbolExplain || d.symbols)),
        note: note
      };
    });
  }

  /* examples.breakdown.steps → steps；没有 steps 时用 breakdown 的其他字段拼 1~2 步 */
  function mapExampleSteps(ex) {
    const bd = (ex && ex.breakdown) || {};
    const steps = arr(bd.steps).map(st => ({
      do: str(st && st.do),
      math: str(st && (st.latex != null ? st.latex : st.text)),
      why: str(st && st.why)
    }));
    if (steps.length) return steps;

    const step1 = [str(bd.read), str(bd.idea)].filter(nonEmpty).join(' ');
    const step2 = [str(bd.check), str(bd.method)].filter(nonEmpty).join(' ');
    const built = [];
    if (step1) built.push({ do: '读题与思路', math: '', why: step1 });
    if (step2) built.push({ do: '检验与方法总结', math: '', why: step2 });
    return built;
  }

  function mapExamples(examples) {
    return arr(examples && examples.list).map((ex, i) => {
      const bd = (ex && ex.breakdown) || {};
      return {
        title: str((ex && ex.no) || ('例' + (i + 1))),
        statement: str(ex && ex.statement),
        steps: mapExampleSteps(ex),
        answer: str(ex && ex.answer),
        check: str(bd.check)
      };
    });
  }

  /* 解析文字：把 solution.steps 拼成一段可读文字；math 是裸 LaTeX，补上 $ 以便行内渲染。
     占位符 {{x}} 原样保留，交给前端参数化。 */
  function stepsToText(steps) {
    return steps.map((s, i) => {
      const math = s.math
        ? (s.math.charAt(0) === '$' ? s.math : '$' + s.math + '$')
        : '';
      return (i + 1) + '. ' + [s.do, math, s.why].filter(nonEmpty).join(' ');
    }).join('\n');
  }

  function mapQuestions(exercises) {
    return arr(exercises && exercises.list).map(ex => {
      const options = arr(ex && ex.options).slice();
      const hints = arr(ex && ex.hints).map(str);
      const sol = ex && ex.solution;
      const q = {
        id: str(ex && ex.id),
        type: options.length ? 'choice' : 'open',
        level: str(ex && ex.level),
        stem: str(ex && ex.statement),
        options: options,
        answer: str(ex && ex.answer),
        explain: '',
        steps: [],
        hints: hints,
        origin: 'builtin'
      };

      if (sol && arr(sol.steps).length) {
        q.steps = arr(sol.steps).map(st => ({
          do: str(st && st.do),
          math: str(st && st.math),
          why: str(st && st.why)
        }));
        const parts = [];
        if (nonEmpty(sol.read)) parts.push(str(sol.read));
        parts.push(stepsToText(q.steps));
        if (nonEmpty(sol.check)) parts.push('检验：' + str(sol.check));
        if (nonEmpty(sol.answer) || nonEmpty(q.answer)) parts.push('答案：' + str(sol.answer || q.answer));
        q.explain = parts.filter(nonEmpty).join('\n');
      } else {
        const parts = [];
        if (hints.length) parts.push(hints.join('\n'));
        if (nonEmpty(q.answer)) parts.push('答案：' + q.answer);
        q.explain = parts.join('\n');
      }

      // 参数化变式题：原样照抄（含 {{参数}} 占位），由前端代入。
      if (ex && ex.variants) q.variants = ex.variants;
      return q;
    });
  }

  function mapTips(section) {
    const tips = [];
    const ts = section && section.typeSummary;
    arr(ts && ts.types).forEach(t => {
      const detail = nonEmpty(t && t.pattern) ? str(t.pattern)
        : (Array.isArray(t && t.steps) ? t.steps.map(str).join('；') : '');
      tips.push(str(t && t.name) + '：' + detail);
    });
    arr(section && section.summaryCard && section.summaryCard.threePoints).forEach(p => {
      if (nonEmpty(p)) tips.push(str(p));
    });
    return tips;
  }

  function mapPitfalls(section) {
    return arr(section && section.commonMistakes && section.commonMistakes.list).map(m => ({
      wrong: str(m && m.wrong),
      right: str(m && m.right),
      why: str(m && m.why)
    }));
  }

  function lectureTags(lec) {
    const tags = [];
    const label = nonEmpty(lec && lec.label) ? str(lec.label) : ('第 ' + str(lec && lec.lectureNo) + ' 讲');
    tags.push(label);
    const title = str(lec && lec.title);
    if (title && title !== label) tags.push(title);
    return tags;
  }

  function toKp(section, lec, order) {
    const pages = section && section.source && Array.isArray(section.source.bookPages)
      ? section.source.bookPages.slice()
      : null;
    const why = [str(section && section.whyLearn && section.whyLearn.hook),
      str(section && section.whyLearn && section.whyLearn.body)]
      .filter(nonEmpty).join('\n\n');

    return {
      id: 'b:' + str(section && section.id),
      courseId: 'builtin:' + str(section && section.bookId),
      docId: null,
      order: order,
      name: str(section && section.title),
      summary: str(section && section.oneLiner),
      pages: pages,
      tags: lectureTags(lec),
      content: {
        oneLine: str(section && section.oneLiner),
        why: why,
        intuition: mapRichBlocks(section && section.layers && section.layers.intuition && section.layers.intuition.blocks),
        standard: mapStandard(section && section.layers && section.layers.standard),
        rigor: mapRichBlocks(section && section.layers && section.layers.rigorous && section.layers.rigorous.blocks),
        tips: mapTips(section),
        pitfalls: mapPitfalls(section),
        examples: mapExamples(section && section.examples)
      },
      questions: mapQuestions(section && section.exercises)
    };
  }

  function toKps(data) {
    const ordered = orderedSections(data);
    const orderByCourse = {};
    return ordered.map(item => {
      const courseId = 'builtin:' + str(item.sec && item.sec.bookId);
      orderByCourse[courseId] = (orderByCourse[courseId] || 0) + 1;
      return toKp(item.sec, item.lec, orderByCourse[courseId]);
    });
  }

  function courses(data) {
    const books = arr(data && data.books);
    const kps = toKps(data);
    const count = {};
    kps.forEach(k => { count[k.courseId] = (count[k.courseId] || 0) + 1; });
    return books.map(b => ({
      id: 'builtin:' + str(b.id),
      title: str(b.title),
      kind: 'builtin',
      bookId: str(b.id),
      kpCount: count['builtin:' + str(b.id)] || 0
    }));
  }

  return { toKps: toKps, courses: courses };
});
