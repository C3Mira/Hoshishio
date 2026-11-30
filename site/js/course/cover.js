/* course/cover.js —— 智能书封（window.MLS.cover）
   不生成图片：内置教材按 bookId 映射主题，上传课件按标题关键词匹配配色与图标；
   若上传课件已有 PDF 首页截图（course.cover dataURL），直接作为书封。
   额外提供 ensureUploadCover(course, docId)：异步渲染 PDF 第一页并回写 courses.cover，
   不阻塞页面渲染，每门课只尝试一次。 */
(function () {
  const MLS = window.MLS = window.MLS || {};
  const esc = (MLS.util && MLS.util.esc) || function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };

  const MATRIX_SVG =
    '<svg class="bk-glyph-svg" viewBox="0 0 48 48" aria-hidden="true" focusable="false">' +
      '<path d="M14 8H8v32h6M34 8h6v32h-6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>' +
      '<g fill="currentColor">' +
        '<circle cx="17" cy="16" r="1.6"/><circle cx="24" cy="16" r="1.6"/><circle cx="31" cy="16" r="1.6"/>' +
        '<circle cx="17" cy="24" r="1.6"/><circle cx="24" cy="24" r="1.6"/><circle cx="31" cy="24" r="1.6"/>' +
        '<circle cx="17" cy="32" r="1.6"/><circle cx="24" cy="32" r="1.6"/><circle cx="31" cy="32" r="1.6"/>' +
      '</g>' +
    '</svg>';

  const CURVE_SVG =
    '<svg class="bk-glyph-svg" viewBox="0 0 48 48" aria-hidden="true" focusable="false">' +
      '<path d="M4.5 37.5c6.5 0 8.3-2.3 11.2-8.4C18.6 23 20.8 9.5 24 9.5s5.4 13.5 8.3 19.6c2.9 6.1 4.7 8.4 11.2 8.4" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>' +
      '<path d="M24 10.5v27" stroke="currentColor" stroke-width="1.3" stroke-dasharray="2 3.5" opacity=".65"/>' +
    '</svg>';

  const BOOK_SVG =
    '<svg class="bk-glyph-svg" viewBox="0 0 48 48" aria-hidden="true" focusable="false">' +
      '<path d="M10 9.5h11l3 3h14V39H10z" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"/>' +
      '<path d="M10 39V9.5" stroke="currentColor" stroke-width="2.2"/>' +
      '<path d="M17 18.5h13M17 23.5h10" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" opacity=".8"/>' +
    '</svg>';

  const MED_SVG =
    '<svg class="bk-glyph-svg" viewBox="0 0 48 48" aria-hidden="true" focusable="false">' +
      '<path d="M20 8h8v12h12v8H28v12h-8V28H8v-8h12z" fill="currentColor" opacity=".9"/>' +
    '</svg>';

  const FLASK_SVG =
    '<svg class="bk-glyph-svg" viewBox="0 0 48 48" aria-hidden="true" focusable="false">' +
      '<path d="M20 7h8M22 7v11L12.5 35.5A4.2 4.2 0 0 0 16.3 42h15.4a4.2 4.2 0 0 0 3.8-6.5L26 18V7" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<path d="M17 31h14" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"/>' +
    '</svg>';

  /* 内置教材：按 bookId 映射主题、图标、作者与标签 */
  const BOOKS = {
    gaoshu: {
      theme: 'gaoshu', subject: 'math', label: '高等数学',
      author: '张宇 · 基础30讲', glyph: '∫', tags: ['高等数学', '考研数学']
    },
    xiandai: {
      theme: 'xiandai', subject: 'math', label: '线性代数',
      author: '张宇 · 基础30讲', glyph: MATRIX_SVG, tags: ['线性代数', '考研数学']
    },
    gailv: {
      theme: 'gailv', subject: 'math', label: '概率统计',
      author: '张宇 · 基础30讲', glyph: CURVE_SVG, tags: ['概率论', '数理统计']
    },
    prereq: {
      theme: 'prereq', subject: 'math', label: '高中数学',
      author: '星汐学园 · 零基础衔接', glyph: '√', tags: ['高中数学', '零基础']
    }
  };

  /* 上传课件：按标题关键词匹配学科主题（顺序敏感：英语先于数学） */
  const KEYWORDS = [
    { theme: 'english', subject: 'english', label: '英语', glyph: 'Aa', tags: ['英语', '语言'],
      re: /(english|英语|雅思|托福|四六级|考研英语|词汇|语法|阅读|写作|翻译)/i },
    { theme: 'code', subject: 'major', label: '编程', glyph: '{ }', tags: ['编程'],
      re: /(编程|代码|程序设计|python|java|c\+\+|javascript|typescript|算法|数据结构|计算机|前端|后端|机器学习|人工智能)/i },
    { theme: 'medical', subject: 'major', label: '医学', glyph: MED_SVG, tags: ['医学'],
      re: /(医学|临床|解剖|生理|病理|药理|护理|内科|外科|诊断)/ },
    { theme: 'physics', subject: 'major', label: '物理', glyph: 'φ', tags: ['物理'],
      re: /(物理|力学|电磁|热学|光学|量子|相对论)/ },
    { theme: 'chemistry', subject: 'major', label: '化学', glyph: FLASK_SVG, tags: ['化学'],
      re: /(化学|有机|无机|分析化学|生化|药剂)/ },
    { theme: 'law', subject: 'major', label: '法学', glyph: '§', tags: ['法学'],
      re: /(法学|法律|民法|刑法|宪法|诉讼法|法考|知识产权)/ },
    { theme: 'math', subject: 'math', label: '数学', glyph: '∫', tags: ['数学'],
      re: /(数学|高数|高等数学|微积分|线代|线性代数|代数|概率|统计|几何|离散|数论|运筹|数学分析|复变)/ }
  ];

  const IMG_RE = /^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/i;
  const isImage = v => typeof v === 'string' && IMG_RE.test(v);

  const SUBJECT_LABELS = { math: '数学', english: '英语', major: '专业课' };

  function withSubject(base, course) {
    const key = course && typeof course.subject === 'string' ? course.subject : '';
    if (!SUBJECT_LABELS[key]) return base;
    if (key === base.subject) {
      if (key === 'major') return Object.assign({}, base, { subject: key, label: '专业课' });
      return Object.assign({}, base, { subject: key });
    }
    const out = Object.assign({}, base, { subject: key, label: SUBJECT_LABELS[key] });
    if (key === 'english') out.theme = 'english';
    else if (key === 'math') out.theme = 'math';
    return out;
  }

  function info(course) {
    const c = course || {};
    if (c.kind === 'builtin') {
      const b = BOOKS[c.bookId];
      if (b) {
        return withSubject({
          theme: b.theme, subject: b.subject, label: b.label,
          author: b.author, glyph: b.glyph, tags: b.tags.slice()
        }, c);
      }
      return withSubject({
        theme: 'math', subject: 'math', label: '内置课程',
        author: '星汐学园', glyph: '∫', tags: ['内置课程']
      }, c);
    }
    const title = String(c.title || '');
    for (let i = 0; i < KEYWORDS.length; i++) {
      const k = KEYWORDS[i];
      if (k.re.test(title)) {
        return withSubject({
          theme: k.theme, subject: k.subject, label: k.label,
          author: c.author ? String(c.author) : '我的课件',
          glyph: k.glyph, tags: k.tags.slice()
        }, c);
      }
    }
    return withSubject({
      theme: 'note', subject: 'major', label: '我的课件',
      author: c.author ? String(c.author) : '我的课件',
      glyph: BOOK_SVG, tags: ['我的课件']
    }, c);
  }

  /* 返回一段 HTML 书封（不是图片）。opts.compact 控制紧凑尺寸。 */
  function forCourse(course, opts) {
    if (!course) return '';
    const compact = !!(opts && opts.compact);
    const meta = info(course);
    const title = String(course.title || '未命名课程');
    const theme = 'bk-theme-' + meta.theme;
    const cls = 'bk-cover ' + theme + (compact ? ' bk-compact' : '');
    const label = esc(title + ' 封面');

    if (isImage(course.cover)) {
      return '<div class="bk-cover bk-img ' + theme + (compact ? ' bk-compact' : '') + '" role="img" aria-label="' + label + '">' +
        '<img class="bk-img-page" src="' + esc(course.cover) + '" alt="" loading="lazy" decoding="async">' +
        (compact ? '' : '<span class="bk-imprint">星汐学园</span>') +
      '</div>';
    }

    return '<div class="' + cls + '" role="img" aria-label="' + label + '">' +
      '<span class="bk-glyph" aria-hidden="true">' + meta.glyph + '</span>' +
      (compact ? '' :
        '<span class="bk-cover-text">' +
          '<i class="bk-kicker">' + esc(meta.label) + '</i>' +
          '<b class="bk-title">' + esc(title) + '</b>' +
          '<i class="bk-author">' + esc(meta.author) + '</i>' +
        '</span>' +
        '<span class="bk-imprint">星汐学园</span>'
      ) +
    '</div>';
  }

  /* 把已经生成好的封面刷新到页面上（不触发整页重绘） */
  function paintCover(courseId, course) {
    try {
      const id = String(courseId).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      const nodes = document.querySelectorAll('[data-cover-for="' + id + '"]');
      for (let i = 0; i < nodes.length; i++) {
        const el = nodes[i];
        const compact = el.getAttribute('data-cover-compact') === '1';
        el.innerHTML = forCourse(course, { compact: compact });
      }
    } catch (e) { /* 静默 */ }
  }

  async function toArrayBuffer(v) {
    if (!v) return null;
    try {
      if (typeof ArrayBuffer !== 'undefined' && v instanceof ArrayBuffer) return v;
      if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView && ArrayBuffer.isView(v)) {
        return v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength);
      }
      if (typeof Blob !== 'undefined' && v instanceof Blob) return await v.arrayBuffer();
    } catch (e) { /* ignore */ }
    return null;
  }

  async function markChecked(course) {
    if (!course || !course.id) return;
    course.coverChecked = true;
    try {
      const fresh = await MLS.store.get('courses', course.id);
      if (fresh) {
        fresh.coverChecked = true;
        await MLS.store.put('courses', fresh);
      }
    } catch (e) { /* 静默 */ }
  }

  const tried = new Set();

  /* 异步用 PDF 第一页生成封面。失败静默；每门课只尝试一次。 */
  async function ensureUploadCover(course, docId) {
    if (!course || !course.id || course.kind === 'builtin') return null;
    if (isImage(course.cover)) return course.cover;
    if (course.coverChecked || tried.has(course.id)) return null;
    if (!MLS.store || !MLS.store.docsOf) return null;
    tried.add(course.id);

    try {
      const docs = await MLS.store.docsOf(course.id);
      if (!docs || !docs.length) { await markChecked(course); return null; }
      docs.sort(function (a, b) {
        if (docId) {
          if (a.id === docId) return -1;
          if (b.id === docId) return 1;
        }
        return (a.createdAt || 0) - (b.createdAt || 0);
      });

      let mod;
      try { mod = await import('./pdf.js'); }
      catch (e) { await markChecked(course); return null; }
      if (!mod || !mod.renderPdfPage) { await markChecked(course); return null; }

      for (let i = 0; i < docs.length; i++) {
        const d = docs[i];
        const asset = await MLS.store.get('assets', 'pdf:' + d.id);
        const buf = asset && await toArrayBuffer(asset.buf);
        if (!buf) continue;
        try {
          const canvas = document.createElement('canvas');
          await mod.renderPdfPage(buf, 1, canvas, { scale: 0.32 });
          const url = canvas.toDataURL('image/jpeg', 0.78);
          if (!url || url.length < 200) continue;
          const fresh = await MLS.store.get('courses', course.id);
          if (!fresh) return null;
          fresh.cover = url;
          fresh.coverChecked = true;
          await MLS.store.put('courses', fresh);
          course.cover = url;
          course.coverChecked = true;
          paintCover(course.id, fresh);
          return url;
        } catch (e) {
          /* 这一份渲染失败就换下一份 */
        }
      }
      await markChecked(course);
      return null;
    } catch (e) {
      await markChecked(course);
      return null;
    }
  }

  MLS.cover = Object.assign(MLS.cover || {}, {
    forCourse: forCourse,
    ensureUploadCover: ensureUploadCover,
    info: info,
    paint: paintCover,
    subjectOf: function (course) { return info(course).subject; }
  });
})();
