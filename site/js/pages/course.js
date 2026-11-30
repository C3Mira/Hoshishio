/* pages/course.js —— 课程页：智能书封课程头 + 扫描进度 + 知识点列表
   知识点搜索实时过滤，并用 history.replaceState 把查询写回 hash rest（不打断输入焦点）；
   筛选（全部/未掌握/到期复习/已掌握）同样即时生效，并写入 ?filter=。 */
(function () {
  const MLS = window.MLS;
  const { esc, debounce } = MLS.util;
  const ui = MLS.ui, store = MLS.store, queue = MLS.queue, tex = MLS.tex;

  const LEVEL_NAME = ['未练', '刚起步', '在进步', '熟练', '稳定掌握'];
  const FILTERS = [
    { key: 'all', label: '全部' },
    { key: 'unmastered', label: '未掌握' },
    { key: 'due', label: '到期复习' },
    { key: 'mastered', label: '已掌握' }
  ];

  let last = null;
  let batch = { courseId: '', on: false, selected: new Set() };
  function resetBatch(courseId) {
    if (batch.courseId !== courseId) batch = { courseId: courseId, on: false, selected: new Set() };
  }

  /* 整书重建模块：按需动态加载（index.html 不新增 script 标签） */
  let outlinePromise = null;
  function loadOutline() {
    if (!outlinePromise) {
      outlinePromise = import('../course/outline.js').then(() => {
        if (!MLS.outline || typeof MLS.outline.generate !== 'function') {
          throw new Error('目录模块没有正确挂载 window.MLS.outline');
        }
        return MLS.outline;
      }).catch(e => {
        outlinePromise = null;
        throw new Error('目录模块加载失败：' + (e && e.message || e));
      });
    }
    return outlinePromise;
  }

  const asArray = v => (Array.isArray(v) ? v : []);

  function decodePart(s) {
    try { return decodeURIComponent(String(s || '')); }
    catch (e) { return String(s || ''); }
  }

  function coverInfo(course) {
    if (MLS.cover && MLS.cover.info) {
      try { return MLS.cover.info(course); } catch (e) { /* fallthrough */ }
    }
    return { subject: 'major', label: '课程', author: '', theme: 'note', tags: [] };
  }

  function coverHtml(course) {
    if (MLS.cover && MLS.cover.forCourse) {
      try { return MLS.cover.forCourse(course); } catch (e) { /* fallthrough */ }
    }
    return '<div class="bk-cover bk-theme-note"><span class="bk-title-fallback">' + esc(course.title || '') + '</span></div>';
  }

  function isEnglishCourse(course) {
    if (!course) return false;
    if (course.subject === 'english') return true;
    return /(english|英语|雅思|托福|四六级|考研英语)/i.test(String(course.title || ''));
  }

  function isDue(m) {
    return !!(m && (Number(m.attempts) || 0) > 0 && m.dueAt && m.dueAt <= Date.now() && (m.level || 0) < 4);
  }

  function kpMatch(k, m, ql, filter) {
    if (ql) {
      const hay = (k.name + ' ' + (k.summary || '') + ' ' + asArray(k.tags).join(' ')).toLowerCase();
      if (hay.indexOf(ql) < 0) return false;
    }
    const level = (m && m.level) || 0;
    if (filter === 'unmastered') return level < 3;
    if (filter === 'mastered') return level >= 3;
    if (filter === 'due') return isDue(m);
    return true;
  }

  function pageText(k) {
    const pages = asArray(k.pages);
    if (!pages.length) return '';
    const a = pages[0], b = pages[1];
    return (b && b !== a) ? 'p' + a + '–' + b : 'p' + a;
  }

  /* ---------------- 数据 ---------------- */

  async function build(courseId, q, filter) {
    const course = await store.get('courses', courseId);
    if (!course) return { missing: true };
    const isUpload = course.kind !== 'builtin';

    const [kpsRaw, masteryAll, pinnedRaw] = await Promise.all([
      store.kpsOf(courseId),
      store.allMastery(),
      store.getMeta('pinnedCourses', [])
    ]);
    const [docs, jobs] = await Promise.all([
      isUpload ? store.docsOf(courseId) : Promise.resolve([]),
      queue.list({ courseId: courseId })
    ]);

    const kps = asArray(kpsRaw).slice().sort((a, b) => (a.order || 0) - (b.order || 0));
    const mastery = {};
    asArray(masteryAll).forEach(m => { if (m.courseId === courseId) mastery[m.kpId] = m; });

    const ql = String(q || '').toLowerCase();
    const prepared = kps.map(k => {
      const m = mastery[k.id] || { level: 0, attempts: 0 };
      const level = Math.max(0, Math.min(4, Number(m.level) || 0));
      return {
        k: k, m: m, level: level, due: isDue(m),
        matches: kpMatch(k, m, ql, filter)
      };
    });

    const groups = {};
    prepared.forEach(row => {
      const tag = asArray(row.k.tags).find(t => /讲|章|附录/.test(t)) || '知识点';
      (groups[tag] = groups[tag] || []).push(row);
    });

    const counts = { all: kps.length, unmastered: 0, due: 0, mastered: 0 };
    prepared.forEach(row => {
      if (row.level < 3) counts.unmastered++;
      if (row.level >= 3) counts.mastered++;
      if (row.due) counts.due++;
    });

    const jsum = { queued: 0, running: 0, failed: 0, done: 0 };
    asArray(jobs).forEach(j => { jsum[j.status] = (jsum[j.status] || 0) + 1; });
    const jobsByDoc = {};
    asArray(jobs).forEach(j => { (jobsByDoc[j.docId] = jobsByDoc[j.docId] || []).push(j); });

    /* 整书目录与重建任务：目录存 meta['outline:<courseId>']，计划存 meta['rebuild:<courseId>'] */
    let outline = null, outlineMatched = null, plan = null;
    try {
      const mod = await loadOutline();
      outline = await mod.load(courseId);
      plan = await mod.planOf(courseId);
      if (outline) outlineMatched = mod.match(outline, kps);
    } catch (e) {
      console.warn('[course] outline module', e);
    }
    const explainAll = asArray(jobs).filter(j => j.kind === 'explain');
    const planAt = plan && plan.at ? plan.at : 0;
    const rebuildJobs = explainAll.filter(j =>
      j.payload && j.payload.plan === 'outline' && (!planAt || j.payload.planAt === planAt));

    return {
      course, isUpload, kps, prepared, groups, mastery,
      docs: asArray(docs), jobs: asArray(jobs), jobsByDoc, jsum, counts,
      explainJobs: explainAll.filter(j => !(j.payload && j.payload.plan === 'outline')),
      outline: outline, outlineMatched: outlineMatched, plan: plan, rebuildJobs: rebuildJobs,
      mastered: counts.mastered,
      firstUnmastered: prepared.find(r => r.level < 3) || prepared[0] || null,
      learning: prepared.some(r => (Number(r.m.attempts) || 0) > 0),
      pinned: asArray(pinnedRaw),
      filter: filter, q: q,
      info: coverInfo(course)
    };
  }

  /* ---------------- 头部 ---------------- */

  function headerHtml(d) {
    const c = d.course;
    const info = d.info;
    const total = d.kps.length;
    const pct = total ? Math.min(100, Math.round(d.mastered / total * 100)) : 0;
    const pinned = d.pinned.indexOf(c.id) >= 0;
    const subjectLabel = info.subject === 'major' ? '专业课' : info.label;
    const subjectCls = info.subject === 'english' ? 'tone-en' : (info.subject === 'math' ? 'blue' : 'sub');
    const subjectIcon = info.subject === 'math' ? 'brain' : (info.subject === 'english' ? 'globe' : 'folder');
    const extraTags = asArray(c.tags).slice(0, 3)
      .map(t => '<span class="tag sub">' + esc(t) + '</span>').join('');

    let startBtn;
    if (d.firstUnmastered) {
      let label = d.learning ? '继续学习' : '开始学习';
      if (total && d.mastered >= total) label = '从头复习';
      startBtn = '<a class="hs-btn hs-btn-lg hs-btn-primary" href="#/kp/' + encodeURIComponent(d.firstUnmastered.k.id) + '">' +
        ui.icon('play') + label + '</a>';
    } else {
      startBtn = '<button type="button" class="hs-btn hs-btn-lg hs-btn-secondary" disabled>等待知识点</button>';
    }

    /* 课程管理菜单（⋮）：收纳次要操作，元素与事件绑定保持不变 */
    const menu = [];
    menu.push('<a class="ch-menu-item" href="#/wrongs?course=' + encodeURIComponent(c.id) + '">' + ui.icon('target') + '错题本</a>');
    if (d.isUpload) {
      menu.push('<a class="ch-menu-item" href="#/upload?course=' + encodeURIComponent(c.id) + '">' + ui.icon('plus') + '追加课件</a>');
    }
    menu.push('<button type="button" class="ch-menu-item" id="course-rebuild">' + ui.icon('list') + '整书重建</button>');
    menu.push('<button type="button" class="ch-menu-item" id="course-note">' + ui.icon('edit') + '笔记</button>');
    menu.push('<button type="button" class="ch-menu-item" id="course-share">' + ui.icon('upload') + '分享课程</button>');
    if (total) {
      menu.push('<button type="button" class="ch-menu-item' + (batch.on ? ' on' : '') + '" id="batch-toggle">' +
        ui.icon('list') + (batch.on ? '退出批量' : '批量管理') + '</button>');
    }
    if (isEnglishCourse(c)) {
      menu.push('<a class="ch-menu-item" href="#/english/' + encodeURIComponent(c.id) + '">' + ui.icon('globe') + '英语空间</a>');
    }
    menu.push('<button type="button" class="ch-menu-item" id="course-more">' + ui.icon('settings') + '编辑或删除课程</button>');

    const metaBits = [];
    if (info.author) metaBits.push(esc(info.author));
    metaBits.push(total + ' 个知识点');
    metaBits.push('已掌握 ' + d.mastered);

    return '<section class="course-head" id="course-page">' +
      '<div class="ch-corner">' +
        '<button type="button" class="ch-pin' + (pinned ? ' on' : '') + '" id="course-pin"' +
          ' aria-label="' + (pinned ? '取消置顶' : '置顶课程') + '" title="' + (pinned ? '取消置顶' : '置顶课程') + '">' +
          ui.icon('pin') +
        '</button>' +
        '<button type="button" class="ch-kebab" id="course-kebab" aria-label="课程管理" title="课程管理"><i></i><i></i><i></i></button>' +
      '</div>' +
      /* 菜单项的原始节点（带 id 与事件绑定），由 ⋮ 弹窗通过代理按钮触发 */
      '<div class="ch-menu-src" hidden>' + menu.join('') + '</div>' +
      '<div class="ch-cover" data-cover-for="' + esc(c.id) + '">' + coverHtml(c) + '</div>' +
      '<div class="ch-body">' +
        '<div class="ch-tags">' +
          '<span class="tag ' + (d.isUpload ? 'purple' : 'sub') + '">' + (d.isUpload ? '我的课件' : '内置课程') + '</span>' +
          '<span class="tag ' + subjectCls + '">' + ui.icon(subjectIcon) + esc(subjectLabel) + '</span>' +
          extraTags +
        '</div>' +
        '<h1>' + esc(c.title || '未命名课程') + '</h1>' +
        '<div class="ch-meta">' + metaBits.join(' · ') + '</div>' +
        (c.desc ? '<div class="ch-desc">' + esc(c.desc) + '</div>' : '') +
        '<div class="ch-mastery">' + ui.bar(pct) + '<span class="mini">掌握度 ' + pct + '%</span></div>' +
        '<div class="ch-actions">' +
          startBtn +
          '<a class="hs-btn hs-btn-md hs-btn-secondary" href="#/exam?course=' + encodeURIComponent(c.id) + '">' + ui.icon('exam') + '模拟考</a>' +
        '</div>' +
      '</div>' +
    '</section>';
  }

  /* ---------------- 扫描区（保留原有逻辑） ---------------- */

  function scanHtml(d) {
    if (!d.isUpload) return '';
    const docs = d.docs;
    const docHtml = docs.length
      ? docs.map(doc => {
          const cur = Number(doc.cursor) || 0;
          const total = Number(doc.pageCount) || 0;
          const pct = total ? Math.min(100, Math.round(cur / total * 100)) : 0;
          const scanning = !doc.scanDone && (total === 0 || cur < total);
          const list = d.jobsByDoc[doc.id] || [];
          const js = { queued: 0, running: 0, failed: 0, done: 0 };
          list.forEach(j => { js[j.status] = (js[j.status] || 0) + 1; });
          const kpCount = d.kps.filter(k => k.docId === doc.id).length || (Number(doc.kpCount) || 0);

          let status = '已扫描', tone = 'sub';
          if (doc.needsOCR) { status = '疑似扫描件'; tone = 'warn'; }
          else if (scanning) { status = '扫描中'; tone = 'warn'; }
          else if (js.queued || js.running) { status = '抽取中'; tone = ''; }
          else if (js.failed) { status = '有失败'; tone = 'warn'; }
          else if (js.done) { status = '已完成'; tone = 'ok'; }

          const line = '已解析 ' + cur + ' / ' + (total || '?') + ' 页' +
            (total ? '（' + pct + '%）' : '') +
            ' · 抽到 ' + kpCount + ' 个知识点' +
            (doc.needsOCR ? ' · 没有文本层，暂不支持 OCR' : '');

          return '<div class="scan-doc">' +
            '<div class="scan-doc-head">' +
              '<b title="' + esc(doc.name) + '">' + esc(doc.name) + '</b>' +
              '<span class="tag ' + tone + '">' + status + '</span>' +
            '</div>' +
            ui.bar(pct) +
            '<div class="scan-doc-line">' + line + '</div>' +
            '<div class="scan-doc-acts">' +
              '<a class="btn sm" href="#/doc/' + encodeURIComponent(doc.id) + '">查看明细</a>' +
              (js.failed ? '<span class="mini">失败 ' + js.failed + ' 段</span>' : '') +
            '</div>' +
          '</div>';
        }).join('')
      : '<div class="mini">还没有课件。</div>';

    const queueLine = docs.length
      ? '<div class="scan-summary">' +
          '<span class="tag sub">队列</span>' +
          '<span>待跑 ' + (d.jsum.queued || 0) + ' · 进行中 ' + (d.jsum.running || 0) +
            ' · 完成 ' + (d.jsum.done || 0) + (d.jsum.failed ? ' · 失败 ' + d.jsum.failed : '') + '</span>' +
          '<span class="spacer"></span>' +
          (d.jsum.failed ? '<button type="button" class="btn sm" id="retry-failed">重试失败</button>' : '') +
        '</div>'
      : '';

    return '<section class="card scan-card" id="course-scan">' +
      '<div class="row scan-card-head">' +
        '<span class="tag">课件扫描</span>' +
        '<span class="spacer"></span>' +
        '<a class="btn sm" href="#/upload">' + ui.icon('plus') + '再传一份</a>' +
      '</div>' +
      '<div class="scan-docs">' + docHtml + '</div>' +
      queueLine +
      (docs.length ? '<div class="mini scan-note">扫描与抽取都在后台继续，可以先学已经抽出来的部分。</div>' : '') +
    '</section>';
  }

  /* ---------------- 知识点列表 ---------------- */

  function toolsHtml(d) {
    if (!d.kps.length) return '';
    const chips = FILTERS.map(f =>
      '<button type="button" class="chip' + (d.filter === f.key ? ' on' : '') + '" data-kp-filter="' + f.key + '">' +
        f.label + '<span class="chip-num">' + (d.counts[f.key] || 0) + '</span>' +
      '</button>'
    ).join('');
    return '<div class="course-tools">' +
      '<div class="c-search">' + ui.icon('search') +
        '<input id="kp-q" type="search" autocomplete="off" placeholder="搜索知识点" value="' +
          esc(d.q) + '" aria-label="搜索知识点">' +
      '</div>' +
      '<div class="kp-filter-chips">' + chips + '</div>' +
    '</div>';
  }

  function rowHtml(row) {
    const k = row.k;
    const level = row.level;
    const lvName = LEVEL_NAME[level];
    const page = pageText(k);
    const summary = k.summary ? tex.richSafe(k.summary) : '';
    const askCtx = tex.plainText(k.summary || '');
    const search = (k.name + ' ' + (k.summary || '') + ' ' + asArray(k.tags).join(' ')).toLowerCase();

    return '<div class="kp-item' + (row.matches ? '' : ' kp-gone') + (batch.on ? ' batch-row' : '') + '"' +
      ' data-search="' + esc(search) + '"' +
      ' data-due="' + (row.due ? '1' : '0') + '"' +
      ' data-mastered="' + (level >= 3 ? '1' : '0') + '">' +
      (batch.on ? '<label class="kp-check" title="选中这一节"><input type="checkbox" data-kp-check="' + esc(k.id) + '"' +
        (batch.selected.has(k.id) ? ' checked' : '') + '></label>' : '') +
      '<span class="idx">' + esc(k.order || '') + '</span>' +
      '<a class="kp-body" href="#/kp/' + encodeURIComponent(k.id) + '">' +
        '<span class="kp-title-line">' +
          '<b title="' + esc(k.name) + '">' + esc(k.name) + '</b>' +
          (page ? '<span class="tag sub page-tag">' + esc(page) + '</span>' : '') +
          '<span class="lv-tag lv-' + level + '"><i class="dot m' + level + '"></i>' + lvName + '</span>' +
          (row.due ? '<span class="tag warn due-tag">到期</span>' : '') +
        '</span>' +
        (summary ? '<span class="mini kp-summary">' + summary + '</span>' : '') +
      '</a>' +
      '<span class="kp-acts">' +
        '<a class="kp-act" href="#/practice/' + encodeURIComponent(k.id) + '">练</a>' +
        '<button type="button" class="ask-btn" title="问汐" aria-label="问汐" data-ask="1" data-ask-kp="' + esc(k.id) + '"' +
          ' data-ask-name="' + esc(k.name) + '" data-ask-context="' + esc(askCtx) + '">' +
          ui.icon('chat') + '问</button>' +
      '</span>' +
    '</div>';
  }

  function listHtml(d) {
    if (!d.kps.length) {
      const text = d.isUpload
        ? '知识点还在抽取中，出现后会按页序排在这里。'
        : '这门课还没有知识点。';
      return '<div class="card course-empty">' + ui.empty(text, 'brain') + '</div>';
    }

    const keys = Object.keys(d.groups).sort((a, b) => {
      const aa = a.indexOf('附录') >= 0 ? 1 : 0;
      const bb = b.indexOf('附录') >= 0 ? 1 : 0;
      return aa - bb;
    });
    const groupsHtml = keys.map(key => {
      const rows = d.groups[key];
      const any = rows.some(r => r.matches);
      const mastered = rows.filter(r => Number(r.level) >= 3).length;
      const pct = rows.length ? Math.round(mastered / rows.length * 100) : 0;
      return '<details class="kp-group' + (any ? '' : ' kp-gone') + '" data-kp-group open>' +
        '<summary class="kp-group-head">' +
          '<span class="kg-chevron" aria-hidden="true"></span>' +
          '<h3>' + esc(key) + '</h3>' +
          '<span class="mini">' + rows.length + ' 节</span>' +
          '<span class="kg-progress"><i style="--p:' + pct + '%"></i><em>已掌握 ' + mastered + '/' + rows.length + '</em></span>' +
        '</summary>' +
        '<div class="kp-items">' + rows.map(rowHtml).join('') + '</div>' +
      '</details>';
    }).join('');

    const anyVisible = d.prepared.some(r => r.matches);
    const batchBar = batch.on
      ? '<div class="batch-bar" id="batch-bar">' +
          '<div class="batch-count"><b id="batch-count">' + batch.selected.size + '</b> 节已选</div>' +
          '<button type="button" class="btn sm" id="batch-all">全选可见</button>' +
          '<button type="button" class="btn sm" id="batch-clear">清空</button>' +
          '<span class="spacer"></span>' +
          '<button type="button" class="btn sm" id="batch-cancel">取消</button>' +
          '<button type="button" class="btn primary" id="batch-run">' + ui.icon('refresh') + '重新生成选中章节</button>' +
        '</div>'
      : '';
    return toolsHtml(d) + groupsHtml + batchBar +
      '<div class="empty kp-filter-empty' + (anyVisible ? ' hidden' : '') + '" id="kp-filter-empty">' +
        ui.icon('search') +
        '<div>没有符合条件的小节</div>' +
        '<div class="mini">换一个关键词，或切回「全部」</div>' +
      '</div>';
  }

  /* ---------------- 批量重讲进度 ---------------- */

  function batchProgressHtml(d) {
    const js = asArray(d.explainJobs);
    const active = js.filter(j => j.status === 'queued' || j.status === 'running');
    const failed = js.filter(j => j.status === 'failed');
    if (!active.length && !failed.length) return '';
    const done = js.filter(j => j.status === 'done').length;
    const total = js.length;
    const pct = total ? Math.round(done / total * 100) : 0;
    return '<div class="card batch-progress">' +
      '<div class="row" style="justify-content:space-between"><b>' + ui.icon('refresh') + ' 批量重讲进行中</b>' +
      '<span class="mini">已完成 ' + done + ' / ' + total + ' 节</span></div>' +
      ui.bar(pct) +
      '<div class="mini" style="margin-top:6px">' + (active.length ? '还有 ' + active.length + ' 节在排队/生成，完成后会自动刷新。' : '') +
      (failed.length ? ' ' + failed.length + ' 节失败，可重试。' : '') + '</div>' +
      (failed.length ? '<div class="row" style="margin-top:8px"><button class="btn sm" id="batch-retry">重试失败</button></div>' : '') +
      '</div>';
  }

  /* ---------------- 整书目录 / 整书重建 ---------------- */

  function timeText(ts) {
    try { return new Date(ts).toLocaleString('zh-CN', { hour12: false }); }
    catch (e) { return ''; }
  }

  function outlineHtml(d) {
    const outline = d.outline, matched = d.outlineMatched;
    if (!outline || !matched) return '';
    const totalSections = matched.total || 0;
    const missing = asArray(matched.missing);
    const matchedCount = matched.matchedCount || 0;
    const missLabel = d.isUpload ? '需先追加课件' : '缺少知识点';
    const chapters = matched.chapters.map((ch, ci) => {
      const secs = ch.sections.map(sec => {
        if (sec.kpId) {
          return '<span class="co-sec ok" title="' + esc(sec.title + ' → ' + sec.kpName) + '">' +
            '<i class="co-dot ok"></i><span class="co-sec-name">' + esc(sec.title) + '</span>' +
            '<a class="co-kp" href="#/kp/' + encodeURIComponent(sec.kpId) + '">' + esc(sec.kpName) + '</a>' +
            '</span>';
        }
        return '<span class="co-sec miss">' +
          '<i class="co-dot warn"></i><span class="co-sec-name">' + esc(sec.title) + '</span>' +
          '<span class="tag warn co-miss-tag">' + missLabel + '</span></span>';
      }).join('');
      const n = ch.sections.filter(s => s.kpId).length;
      return '<div class="co-chapter">' +
        '<div class="co-ch-title"><b>' + (ci + 1) + '. ' + esc(ch.title) + '</b>' +
          '<span class="mini">' + n + '/' + ch.sections.length + ' 节已匹配</span></div>' +
        '<div class="co-secs">' + secs + '</div></div>';
    }).join('');
    return '<section class="card course-outline" id="course-outline">' +
      '<div class="row co-head">' +
        '<span class="tag purple">' + ui.icon('list') + ' 整书目录</span>' +
        '<span class="mini">' + outline.chapters.length + ' 章 · ' + totalSections + ' 节 · 已匹配 ' + matchedCount + ' 节' +
          (missing.length ? ' · 待补 ' + missing.length + ' 节' : '') + '</span>' +
        '<span class="spacer"></span>' +
        '<button type="button" class="btn sm" id="outline-regen">' + ui.icon('refresh') + '重新生成目录</button>' +
        '<button type="button" class="btn sm primary" id="outline-run">' + ui.icon('play') + '按目录重建</button>' +
      '</div>' +
      '<details class="co-wrap">' +
        '<summary class="co-summary">目录预览<span class="mini">（点击展开 / 收起；只有已匹配的节会重讲）</span></summary>' +
        '<div class="co-chapters">' + chapters + '</div>' +
      '</details>' +
      (missing.length
        ? '<div class="mini co-note">有 ' + missing.length + ' 节还没有对应知识点，本次不会凭空生成；' +
          (d.isUpload ? '先点「追加课件」补齐，再回来按目录重建。' : '这些节会先跳过。') + '</div>'
        : '') +
      (outline.at ? '<div class="mini co-note">目录生成于 ' + esc(timeText(outline.at)) + ' · 只保存在本机 meta</div>' : '') +
      '</section>';
  }

  function rebuildProgressHtml(d) {
    const jobs = asArray(d.rebuildJobs);
    if (!jobs.length) return '';
    const counts = { queued: 0, running: 0, done: 0, failed: 0 };
    jobs.forEach(j => { counts[j.status] = (counts[j.status] || 0) + 1; });
    const finished = counts.done + counts.failed;
    const total = jobs.length;
    const pct = total ? Math.round(finished / total * 100) : 0;
    const active = counts.queued + counts.running;
    const tone = counts.failed ? 'warn' : active ? 'purple' : 'ok';
    const label = active ? '重建中' : counts.failed ? '部分失败' : '已完成';
    const missing = d.plan && Array.isArray(d.plan.missing) ? d.plan.missing.length : 0;
    return '<section class="card rebuild-progress" id="rebuild-progress">' +
      '<div class="row rb-head">' +
        '<span class="tag ' + tone + '">' + ui.icon('list') + ' 整书重建</span>' +
        '<span class="mini">' + label + ' · 完成 ' + counts.done + ' / ' + total + ' 节' +
          (counts.failed ? ' · 失败 ' + counts.failed : '') + '</span>' +
        '<span class="spacer"></span>' +
        (counts.failed ? '<button type="button" class="btn sm" id="rebuild-retry">重试失败</button>' : '') +
      '</div>' +
      ui.bar(pct) +
      '<div class="mini rb-note">' +
        (active ? '按现有队列顺序生成，离开页面也会继续；完成后自动刷新。' : '旧讲解已保留在历史版本，可在知识点页回退。') +
        (missing ? ' 上次有 ' + missing + ' 节因缺少知识点未生成，' + (d.isUpload ? '先追加课件再重建。' : '这些节会先跳过。') : '') +
      '</div>' +
      '</section>';
  }

  function rebuildPreviewHtml(d, outline, matched) {
    const missing = asArray(matched.missing);
    const missLabel = d.isUpload ? '需先追加课件' : '缺少知识点';
    const rows = matched.chapters.map(ch => {
      const secs = ch.sections.map(sec => {
        const ok = !!sec.kpId;
        return '<div class="rb-sec' + (ok ? '' : ' miss') + '">' +
          '<i class="co-dot ' + (ok ? 'ok' : 'warn') + '"></i>' +
          '<span class="rb-sec-title">' + esc(sec.title) + '</span>' +
          (ok
            ? '<span class="mini rb-sec-kp">→ ' + esc(sec.kpName) + (sec.hasContent ? ' · 已有讲解' : '') + '</span>'
            : '<span class="tag warn">' + missLabel + '</span>') +
          '</div>';
      }).join('');
      return '<div class="rb-chapter">' +
        '<div class="rb-ch-title"><b>' + esc(ch.title) + '</b>' +
          '<span class="mini">' + ch.sections.filter(s => s.kpId).length + ' / ' + ch.sections.length + ' 节</span></div>' +
        secs + '</div>';
    }).join('');
    return '<div class="course-rebuild">' +
      '<h3>整书重建预览</h3>' +
      '<p class="mini">目录已保存到本机（meta）。下面只把匹配到现有知识点的节排入讲解队列；没有对应知识点的节会列出来，<b>不会凭空生成内容</b>。</p>' +
      '<div class="rb-sum">' +
        '<span class="rb-sum-item"><b>' + matched.matchedCount + '</b><span>可重建</span></span>' +
        '<span class="rb-sum-item"><b>' + missing.length + '</b><span>待补知识点</span></span>' +
        '<span class="rb-sum-item"><b>' + outline.chapters.length + '</b><span>章</span></span>' +
        '<span class="rb-sum-item"><b>' + matched.total + '</b><span>节</span></span>' +
      '</div>' +
      '<div class="rb-list">' + rows + '</div>' +
      (missing.length
        ? '<div class="rb-missing"><b>这些节还没有对应知识点：</b>' + esc(missing.slice(0, 8).map(x => x.chapter + ' · ' + x.section).join('；')) +
          (missing.length > 8 ? '…' : '') + '<br><span class="mini">' +
          (d.isUpload ? '先点课程页「追加课件」补齐对应课件，再回来重建。' : '内置课程暂时无法追加，这些节本次会跳过。') +
          '</span></div>'
        : '') +
      '<label class="rb-instr-label" for="rb-instr">本次重讲补充要求（可留空）</label>' +
      '<textarea id="rb-instr" rows="3" maxlength="500" placeholder="例如：按考研题型重新组织，多补例题；或按课堂节奏压缩背景。"></textarea>' +
      '<div class="ce-actions">' +
        '<button type="button" class="btn" id="rb-regen">' + ui.icon('refresh') + '重新生成目录</button>' +
        '<button type="button" class="btn" id="rb-close">关闭</button>' +
        '<button type="button" class="btn primary" id="rb-run"' + (matched.matchedCount ? '' : ' disabled') +
          '>按目录重建 ' + matched.matchedCount + ' 节</button>' +
      '</div>' +
      '</div>';
  }

  function aiReadyOrNotice() {
    const st = MLS.ai && MLS.ai.state;
    if (!st || !st.enabled) {
      ui.noticeBox('<b>伴学引擎还没配置。</b>整书重建需要让汐按目录生成讲解；目录会先保存在本机，配好 Key 后可以再重建。<br>' +
        '<a href="#/settings?focus=ai" onclick="MLS.ui.hideModal()">去设置填 Key</a>');
      return false;
    }
    if (!st.available) {
      ui.noticeBox('<b>伴学引擎暂时不可用。</b>请先在项目根目录运行 node server/index.js，或到「设置 → 伴学引擎」检查 Key 与网络。目录已经保存的可以先预览。<br>' +
        '<a href="#/settings?focus=ai" onclick="MLS.ui.hideModal()">去设置检查</a>');
      return false;
    }
    return true;
  }

  function rebuildLoadingHtml() {
    return '<div class="course-rebuild">' +
      '<h3>整书重建</h3>' +
      '<p class="mini">正在让汐按课程标题、学科和现有知识点整理章节目录…</p>' +
      '<div class="progress-track"><div class="progress-fill rb-loading-fill"></div></div>' +
      '<div class="mini" style="margin-top:8px">只生成章 / 节标题，不会写讲解、不会编造课件没有的内容。目录会存到本机 meta。</div>' +
      '</div>';
  }

  async function openRebuildModal(d, opts) {
    const o = opts || {};
    // 只有需要新生成目录时才强制要求 AI；已有目录可以先预览，点重建时再检查
    if ((o.force || !d.outline) && !aiReadyOrNotice()) return;

    let mod;
    try { mod = await loadOutline(); }
    catch (e) { ui.noticeBox('整书重建模块加载失败：' + esc(e && e.message || e)); return; }

    let outline = (!o.force && d.outline) ? d.outline : null;
    if (!outline) {
      if (!aiReadyOrNotice()) return;
      ui.modal(rebuildLoadingHtml(), { hideClose: true });
      try {
        outline = await mod.generate(d.course, d.kps, { source: 'ai' });
      } catch (e) {
        ui.modal('<div class="course-rebuild"><h3>目录生成失败</h3>' +
          '<p class="mini">' + esc(e && e.message || e) + '</p>' +
          '<div class="mini">可以重试；如果模型不支持 JSON，请换一个模型或稍后再试。已有知识点和讲解不受影响。</div>' +
          '<div class="ce-actions"><button type="button" class="btn" id="rb-err-close">关闭</button>' +
          '<button type="button" class="btn primary" id="rb-err-retry">重试</button></div></div>', { hideClose: true });
        const retry = document.getElementById('rb-err-retry');
        if (retry) retry.onclick = () => { ui.hideModal(); openRebuildModal(d, { force: true }); };
        const close = document.getElementById('rb-err-close');
        if (close) close.onclick = () => ui.hideModal();
        return;
      }
      d.outline = outline;
      d.outlineMatched = mod.match(outline, d.kps);
      // 目录已保存：先把背景课程页的目录卡片刷新出来，弹窗预览继续显示
      try { await MLS.app.render(); } catch (_) { /* 渲染失败不影响预览 */ }
    }

    const matched = mod.match(outline, d.kps);
    d.outlineMatched = matched;
    ui.modal(rebuildPreviewHtml(d, outline, matched), { hideClose: true });

    const close = document.getElementById('rb-close');
    if (close) close.onclick = () => ui.hideModal();
    const regen = document.getElementById('rb-regen');
    if (regen) regen.onclick = () => { ui.hideModal(); openRebuildModal(d, { force: true }); };
    const run = document.getElementById('rb-run');
    if (run) run.onclick = async function () {
      if (!matched.matchedCount) return ui.toast(d.isUpload ? '还没有可重建的节，先追加课件' : '还没有可重建的节');
      if (!aiReadyOrNotice()) return;
      run.disabled = true;
      const ta = document.getElementById('rb-instr');
      const instruction = ta ? String(ta.value || '').trim().slice(0, 500) : '';
      try {
        const st = await store.settings();
        const r = await mod.enqueue(d.course.id, matched, { profile: st.promptProfile, instruction: instruction, outline: outline });
        ui.hideModal();
        ui.toast('已排队 ' + r.added + ' 节，旧讲解会保留历史版本', 'ok');
        MLS.app.render();
      } catch (e) {
        run.disabled = false;
        ui.noticeBox('排队失败：' + esc(e && e.message || e) + '<br><span class="mini">目录已经保存，可以稍后重试。</span>');
      }
    };
  }

  window.Pages = window.Pages || {};

  window.Pages.course = async function (courseId, r) {
    resetBatch(courseId);
    const q = (r && r.rest && r.rest[0]) ? decodePart(r.rest[0]) : '';
    const rawFilter = (r && r.query && r.query.get('filter')) || 'all';
    const filter = FILTERS.some(f => f.key === rawFilter) ? rawFilter : 'all';
    const d = await build(courseId, q, filter);
    if (d.missing) {
      last = null;
      return '<div class="card warn"><h3>课程不存在</h3><div class="mini">可能已经被删除了。</div>' +
        '<p><a href="#/shelf">回我的课程</a></p></div>';
    }
    last = d;
    return '<a class="back" href="#/shelf">' + ui.icon('arrow-left') + '我的课程</a>' +
      headerHtml(d) + scanHtml(d) + outlineHtml(d) + rebuildProgressHtml(d) + batchProgressHtml(d) + listHtml(d);
  };

  function openMore(d) {
    const c = d.course;
    const pinned = d.pinned.indexOf(c.id) >= 0;
    ui.modal('<div class="course-more">' +
      '<h3>课程管理</h3>' +
      '<p class="mini">可以编辑课程名称、简介、学科标签和封面；删除课程会同时清掉它的知识点、题目、练习记录和错题，无法恢复。</p>' +
      '<label class="set-check" style="margin:8px 0"><input type="checkbox" id="course-del-note"> 同时删除这门课的笔记</label>' +
      '<div class="ce-actions ce-course-actions">' +
        '<button type="button" class="btn" id="course-edit">编辑课程信息</button>' +
        '<button type="button" class="btn course-danger" id="course-del">删除这门课程</button>' +
        '<button type="button" class="btn" id="course-more-close">关闭</button>' +
      '</div>' +
    '</div>', { hideClose: true });
    const moreClose = document.getElementById('course-more-close');
    if (moreClose) moreClose.onclick = () => ui.hideModal();
    const edit = document.getElementById('course-edit');
    if (edit) {
      edit.onclick = function () {
        ui.hideModal();
        if (MLS.courseAdmin && MLS.courseAdmin.edit) {
          MLS.courseAdmin.edit(c, {
            pinned: pinned,
            onSaved: function () { MLS.app.render(); }
          });
        } else {
          ui.toast('课程编辑器未加载', 'bad');
        }
      };
    }
    const btn = document.getElementById('course-del');
    if (!btn) return;
    btn.onclick = async function () {
      const delNote = !!(document.getElementById('course-del-note') && document.getElementById('course-del-note').checked);
      ui.hideModal();
      const ok = await ui.confirmBox('确定删除「' + esc(c.title || '这门课程') + '」吗？', { ok: '删除', cancel: '保留' });
      if (!ok) return;
      try {
        await store.deleteCourse(c.id);
        // 目录与重建计划存在 meta 里，课程删除时一起清掉
        try { await store.del('meta', 'outline:' + c.id); } catch (_) {}
        try { await store.del('meta', 'rebuild:' + c.id); } catch (_) {}
        if (delNote) await store.del('meta', 'note:' + c.id);
        const pinsRaw = await store.getMeta('pinnedCourses', []);
        if (Array.isArray(pinsRaw) && pinsRaw.indexOf(c.id) >= 0) {
          await store.setMeta('pinnedCourses', pinsRaw.filter(x => x !== c.id));
        }
        const orderRaw = await store.getMeta('courseOrder', []);
        if (Array.isArray(orderRaw) && orderRaw.indexOf(c.id) >= 0) {
          await store.setMeta('courseOrder', orderRaw.filter(x => x !== c.id));
        }
        const cont = await store.getMeta('continue', null);
        if (cont && cont.courseId === c.id) await store.setMeta('continue', null);
        ui.toast('课程已删除', 'ok');
        MLS.app.go('#/shelf');
      } catch (e) {
        ui.toast('删除失败：' + (e && e.message || e), 'bad');
      }
    };
  }

  window.Pages.course.mounted = function (courseId) {
    const d = last;
    if (!d || !d.course || d.course.id !== courseId) return;

    /* 置顶 */
    const pin = document.getElementById('course-pin');
    if (pin) {
      pin.onclick = async function () {
        try {
          const raw = await store.getMeta('pinnedCourses', []);
          const pins = Array.isArray(raw) ? raw.slice() : [];
          const has = pins.indexOf(courseId) >= 0;
          const next = has ? pins.filter(x => x !== courseId) : pins.concat([courseId]);
          await store.setMeta('pinnedCourses', next);
          d.pinned = next;
          pin.classList.toggle('on', !has);
          pin.title = has ? '置顶课程' : '取消置顶';
          pin.setAttribute('aria-label', pin.title);
          ui.toast(has ? '已取消置顶' : '已置顶', 'ok');
        } catch (e) {
          ui.toast('置顶保存失败', 'bad');
        }
      };
    }

    /* 课程管理菜单（⋮）：弹窗展示隐藏源节点的副本，点击后转发给源节点，沿用原有绑定 */
    const kebab = document.getElementById('course-kebab');
    const menuSrc = document.querySelector('#course-page .ch-menu-src');
    if (kebab && menuSrc) {
      kebab.onclick = function () {
        const items = Array.prototype.map.call(menuSrc.children, function (el) {
          const copy = el.cloneNode(true);
          const srcId = copy.id;
          copy.removeAttribute('id');
          if (srcId) copy.setAttribute('data-fwd', srcId);
          return copy.outerHTML;
        }).join('');
        ui.modal('<div class="course-more ch-menu-modal"><h3>课程管理</h3>' +
          '<div class="ch-menu">' + items + '</div></div>');
        const box = document.querySelector('#modal-body .ch-menu');
        if (!box) return;
        box.onclick = function (e) {
          const item = e.target.closest && e.target.closest('.ch-menu-item');
          if (!item || !box.contains(item)) return;
          ui.hideModal();
          const fwd = item.getAttribute('data-fwd');
          if (fwd) {
            e.preventDefault();
            const src = document.getElementById(fwd);
            if (src) src.click();
          }
        };
      };
    }

    /* 分享课程：课程 + 全部知识点 + 习题，不含个人练习/错题 */
    const share = document.getElementById('course-share');
    if (share) share.onclick = async function () {
      share.disabled = true;
      ui.toast('正在打包课程与习题…');
      try {
        const allQ = await store.all('questions');
        const kpSet = new Set(d.kps.map(k => k.id));
        const questions = asArray(allQ).filter(q => kpSet.has(q.kpId));
        const pack = {
          format: 'mls3-course-pack', version: 3, app: '星汐学园', at: Date.now(),
          profile: { nickname: '', avatar: '', createdAt: null },
          settings: { promptProfile: 'zero', promptCustom: '' },
          promptProfiles: [],
          meta: { courseOrder: [], pinnedCourses: [], timetable: [], countdowns: [], timetableConfig: {}, continue: null },
          schema: { version: 3, questionTypes: Array.from(new Set(questions.map(q => String((q && q.type) || 'unknown')))), tables: { courses: 1, docs: d.docs.length, kps: d.kps.length, questions: questions.length, attempts: 0, mastery: 0, wrongs: 0, cards: 0, exams: 0 } },
          english: { fontSize: 17, positions: {} },
          courses: [d.course], docs: d.docs, kps: d.kps, questions,
          attempts: [], mastery: [], wrongs: [], cards: [], exams: [], assets: []
        };
        const title = String(d.course.title || '课程').replace(/[\\/:*?"<>|]/g, '-').slice(0, 40);
        MLS.util.download(new Blob([JSON.stringify(pack)], { type: 'application/json' }), '星汐学园-课程-' + title + '.study');
        ui.toast('已导出课程包（含 ' + questions.length + ' 道习题）', 'ok');
      } catch (e) {
        ui.toast('分享包生成失败：' + (e.message || e), 'bad');
      } finally {
        share.disabled = false;
      }
    };

    /* 课程笔记：本地自动保存，可插图，删除课程时可选择保留 */
    const noteBtn = document.getElementById('course-note');
    if (noteBtn) noteBtn.onclick = async function () {
      const key = 'note:' + courseId;
      const old = String(await store.getMeta(key, ''));
      const noteHtml = s => {
        let h = esc(String(s || ''));
        h = h.replace(/!\[([^\]]*)\]\((data:image\/(?:png|jpe?g|webp);base64,[a-z0-9+/=]+)\)/gi,
          (m, alt, url) => '<img class="note-img" alt="' + alt + '" src="' + url + '">');
        return h.replace(/\n/g, '<br>') || '<span class="mini">还没有笔记，写点什么吧。</span>';
      };
      ui.modal('<div class="course-note">' +
        '<h3>课程笔记</h3>' +
        '<p class="mini">自动保存在本机；可以插入图片，删除课程时默认保留笔记。' + esc(d.course.title || '') + '</p>' +
        '<div class="note-toolbar">' +
          '<label class="btn sm" for="note-img-input">' + ui.icon('upload') + ' 插入图片</label>' +
          '<input type="file" id="note-img-input" accept="image/*" class="hidden">' +
          '<button type="button" class="btn sm" id="note-preview-btn">预览</button>' +
          '<span class="mini" id="note-status"></span>' +
        '</div>' +
        '<textarea id="note-input" class="note-input" rows="13" placeholder="记录这一章的思路、易错点、老师补充……"></textarea>' +
        '<div id="note-preview" class="note-preview" hidden></div>' +
        '<div class="ce-actions"><button type="button" class="btn primary" id="note-close">完成</button></div>' +
      '</div>', { hideClose: true });
      const ta = document.getElementById('note-input');
      const status = document.getElementById('note-status');
      const preview = document.getElementById('note-preview');
      const imgInput = document.getElementById('note-img-input');
      ta.value = old;
      let timer = null;
      const save = async () => {
        try {
          await store.setMeta(key, ta.value);
          if (status) status.textContent = '已保存 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false });
        } catch (e) {
          if (status) status.textContent = '保存失败：' + (e.message || e);
        }
      };
      ta.oninput = () => {
        if (status) status.textContent = '保存中…';
        clearTimeout(timer); timer = setTimeout(save, 500);
      };
      if (imgInput) imgInput.onchange = async e => {
        const f = e.target.files && e.target.files[0];
        if (!f) return;
        try {
          const dataUrl = await MLS.util.compressImage(f, 1400);
          const pos = ta.selectionStart == null ? ta.value.length : ta.selectionStart;
          const token = '\n![图片](' + dataUrl + ')\n';
          ta.value = ta.value.slice(0, pos) + token + ta.value.slice(ta.selectionEnd == null ? pos : ta.selectionEnd);
          await save();
        } catch (err) { if (status) status.textContent = '图片处理失败：' + (err.message || err); }
        e.target.value = '';
      };
      const prev = document.getElementById('note-preview-btn');
      if (prev) prev.onclick = () => {
        if (preview.hidden) { preview.innerHTML = noteHtml(ta.value); preview.hidden = false; ta.hidden = true; prev.textContent = '编辑'; }
        else { preview.hidden = true; ta.hidden = false; prev.textContent = '预览'; }
      };
      const close = document.getElementById('note-close');
      if (close) close.onclick = async () => { clearTimeout(timer); await save(); ui.hideModal(); };
    };

    /* 更多 → 编辑 / 删除课程 */
    const more = document.getElementById('course-more');
    if (more) more.onclick = function () { openMore(d); };

    /* 整书重建：生成目录 → 预览确认 → 按匹配到的知识点排队重讲 */
    const rebuildBtn = document.getElementById('course-rebuild');
    if (rebuildBtn) rebuildBtn.onclick = function () { openRebuildModal(d, {}); };
    const outlineRun = document.getElementById('outline-run');
    if (outlineRun) outlineRun.onclick = function () { openRebuildModal(d, {}); };
    const outlineRegen = document.getElementById('outline-regen');
    if (outlineRegen) outlineRegen.onclick = function () { openRebuildModal(d, { force: true }); };
    const rebuildRetry = document.getElementById('rebuild-retry');
    if (rebuildRetry) rebuildRetry.onclick = async function () {
      let n = 0;
      for (const j of asArray(d.rebuildJobs)) {
        if (j.status === 'failed') { await queue.retry(j.id); n++; }
      }
      if (n) { ui.toast('已重新排队 ' + n + ' 节', 'ok'); MLS.app.render(); }
      else ui.toast('没有失败的重建任务');
    };

    /* 批量管理 / 批量重新生成 */
    const batchToggle = document.getElementById('batch-toggle');
    if (batchToggle) {
      batchToggle.onclick = function () {
        batch.on = !batch.on;
        if (!batch.on) batch.selected.clear();
        MLS.app.render();
      };
    }
    if (batch.on) {
      const updateCount = function () {
        const el = document.getElementById('batch-count');
        if (el) el.textContent = String(batch.selected.size);
      };
      document.querySelectorAll('[data-kp-check]').forEach(function (cb) {
        cb.onchange = function () {
          const id = cb.getAttribute('data-kp-check');
          if (cb.checked) batch.selected.add(id); else batch.selected.delete(id);
          updateCount();
        };
      });
      const all = document.getElementById('batch-all');
      if (all) all.onclick = function () {
        document.querySelectorAll('.kp-item:not(.kp-gone) [data-kp-check]').forEach(function (cb) {
          cb.checked = true;
          batch.selected.add(cb.getAttribute('data-kp-check'));
        });
        updateCount();
      };
      const clear = document.getElementById('batch-clear');
      if (clear) clear.onclick = function () {
        batch.selected.clear();
        document.querySelectorAll('[data-kp-check]').forEach(function (cb) { cb.checked = false; });
        updateCount();
      };
      const cancel = document.getElementById('batch-cancel');
      if (cancel) cancel.onclick = function () {
        batch.on = false; batch.selected.clear(); MLS.app.render();
      };
      const run = document.getElementById('batch-run');
      if (run) run.onclick = async function () {
        if (!batch.selected.size) return ui.toast('先勾选要重讲的章节');
        if (!(MLS.ai && MLS.ai.state && MLS.ai.state.enabled)) {
          return ui.noticeBox('伴学引擎还没配置：去「设置 →伴学引擎」填一个自己的 Key，或让站长配置公共 Key。');
        }
        const picked = d.kps.filter(function (k) { return batch.selected.has(k.id); });
        const tip = '<h3>批量重新生成</h3>' +
          '<p class="mini">将重新生成 <b>' + picked.length + '</b> 节的讲解，每节调用一次模型，旧版本会保留在历史版本里。可附加本次重讲的补充要求（可留空）。</p>' +
          '<textarea id="batch-instr" rows="4" placeholder="例如：把中间推导补全，多举两个生活例子；或结合考研真题重新梳理"></textarea>';
        const v = await ui.dialogOpen(tip, [
          { label: '取消', value: null },
          { label: '开始生成', value: 'go', primary: true }
        ]);
        if (v !== 'go') return;
        const ta = document.getElementById('batch-instr');
        const instruction = ta ? String(ta.value || '').trim() : '';
        const st = await store.settings();
        let n = 0;
        for (const k of picked) {
          await queue.enqueue({
            kind: 'explain', courseId: courseId, docId: k.docId || '',
            payload: { kpId: k.id, force: true, profile: st.promptProfile, instruction: instruction }
          });
          n++;
        }
        batch.on = false; batch.selected.clear();
        ui.toast('已排队 ' + n + ' 节，正在后台重讲', 'ok');
        MLS.app.render();
      };
    }
    const batchRetry = document.getElementById('batch-retry');
    if (batchRetry) batchRetry.onclick = async function () {
      let n = 0;
      for (const j of d.explainJobs) {
        if (j.status === 'failed') { await queue.retry(j.id); n++; }
      }
      if (n) { ui.toast('已重新排队 ' + n + ' 节', 'ok'); MLS.app.render(); }
    };

    /* 失败任务重试 */
    const retry = document.getElementById('retry-failed');
    if (retry) {
      retry.onclick = async function () {
        retry.disabled = true;
        let n = 0;
        try {
          for (let i = 0; i < d.docs.length; i++) n += await queue.retryFailed(d.docs[i].id);
        } catch (e) { /* 忽略单条失败 */ }
        retry.disabled = false;
        if (n) {
          ui.toast('已重新排队 ' + n + ' 个失败任务', 'ok');
          MLS.app.render();
        } else {
          ui.toast('没有可重试的失败任务');
        }
      };
    }

    /* 搜索与筛选：只更新 DOM，不整页重绘，保持输入焦点 */
    const qInput = document.getElementById('kp-q');
    const chips = document.querySelectorAll('[data-kp-filter]');
    const filterEmpty = document.getElementById('kp-filter-empty');
    let activeFilter = d.filter;

    function syncHash() {
      const qv = qInput ? qInput.value.trim() : '';
      let h = '#/course/' + encodeURIComponent(courseId);
      if (qv) h += '/' + encodeURIComponent(qv);
      if (activeFilter !== 'all') h += '?filter=' + encodeURIComponent(activeFilter);
      if (location.hash === h) return;
      try { history.replaceState(null, '', h); } catch (e) { /* file:// 等环境忽略 */ }
    }

    function apply() {
      const ql = qInput ? qInput.value.trim().toLowerCase() : '';
      let visible = 0;
      document.querySelectorAll('#view .kp-item').forEach(el => {
        const matchQ = !ql || (el.getAttribute('data-search') || '').indexOf(ql) >= 0;
        let matchF = true;
        if (activeFilter === 'due') matchF = el.getAttribute('data-due') === '1';
        else if (activeFilter === 'unmastered') matchF = el.getAttribute('data-mastered') !== '1';
        else if (activeFilter === 'mastered') matchF = el.getAttribute('data-mastered') === '1';
        const show = matchQ && matchF;
        el.classList.toggle('kp-gone', !show);
        if (show) visible++;
      });
      document.querySelectorAll('[data-kp-group]').forEach(g => {
        const any = g.querySelector('.kp-item:not(.kp-gone)');
        g.classList.toggle('kp-gone', !any);
      });
      if (filterEmpty) filterEmpty.classList.toggle('hidden', visible > 0);
      syncHash();
      if (MLS.tex && MLS.tex.fitFormulas) {
        try { MLS.tex.fitFormulas(document.getElementById('view')); } catch (e) { /* 忽略 */ }
      }
    }

    if (qInput) {
      const commit = debounce(apply, 260);
      qInput.oninput = commit;
      qInput.onkeydown = function (e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          apply();
        }
      };
      chips.forEach(function (chip) {
        chip.onclick = function () {
          activeFilter = chip.getAttribute('data-kp-filter') || 'all';
          chips.forEach(function (c) { c.classList.toggle('on', c === chip); });
          apply();
        };
      });
      apply();
    }

    /* 上传课程异步补书封 */
    if (d.isUpload && !d.course.cover && MLS.cover && MLS.cover.ensureUploadCover) {
      const doc = d.docs[0];
      setTimeout(function () {
        try { MLS.cover.ensureUploadCover(d.course, doc && doc.id); } catch (e) { /* 静默 */ }
      }, 80);
    }
  };
})();
