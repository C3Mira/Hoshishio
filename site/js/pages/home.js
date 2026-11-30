/* pages/home.js —— 学园首页（#/）与我的课程（#/shelf）
   首页：Bento 便当盒（左：动态问候 + 继续学习；右：抗遗忘复习流 / 极速导入；
   第二行 4 枚数据磁贴；第三行课程工作台）。
   课程工作台支持：改名 / 简介 / 学科标签、自定义封面、上移下移、置顶。 */
(function () {
  const MLS = window.MLS;
  const { esc, debounce, timeAgo } = MLS.util;
  const ui = MLS.ui, store = MLS.store, learn = MLS.learn;

  const HOME_LIMIT = 3;
  const BOOK_ORDER = { prereq: 0, gaoshu: 1, xiandai: 2, gailv: 3 };
  const SUBJECT_OPTIONS = [['math', '数学'], ['english', '英语'], ['major', '专业课']];
  const SUBJECT_FILTERS = [
    { key: 'all', label: '全部课程', icon: 'grid', tone: '' },
    { key: 'starred', label: '星标置顶', icon: 'star', tone: 'gold' },
    { key: 'math', label: '数学理工', icon: 'brain', tone: 'blue' },
    { key: 'english', label: '英语语言', icon: 'globe', tone: 'eng' },
    { key: 'major', label: '专业课', icon: 'folder', tone: 'purple' }
  ];
  const TIPS = [
    '学完一个知识点后立刻做 2 道题，比反复阅读更有效。',
    '到期复习不是重复劳动，而是把「好像会了」变成「真的会了」。',
    '错题不必一次清空，先挑 3 道讲给自己听。',
    '卡住 3 分钟就先看提示，先推进，再复盘。',
    '每天 10 分钟，比周末突击 3 小时更稳。',
    '合上书，用自己的话讲一遍，讲得通才算真的懂。'
  ];

  const shelfState = { q: '', filter: 'all', view: 'grid', multi: false, selected: new Set(), page: 1, pageSize: 12, categories: [] };
  function pageSizeOf(s) { const n = Number(s && s.shelfPageSize); return n === 0 ? 0 : ([6, 12, 24].indexOf(n) >= 0 ? n : 12); }
  let lastData = null;
  let restoreShelfFocus = false;

  const asArray = v => (Array.isArray(v) ? v : []);

  function coverInfo(course) {
    if (MLS.cover && MLS.cover.info) {
      try { return MLS.cover.info(course); } catch (e) { /* fallthrough */ }
    }
    return { subject: 'major', label: '课程', author: '', theme: 'note', tags: [] };
  }

  function coverHtml(course, opts) {
    if (MLS.cover && MLS.cover.forCourse) {
      try { return MLS.cover.forCourse(course, opts); } catch (e) { /* fallthrough */ }
    }
    return '<div class="bk-cover bk-theme-note"><span class="bk-title-fallback">' + esc(course.title || '') + '</span></div>';
  }

  /* ---------------- 数据 ---------------- */

  function sortRows(rows, orderIds) {
    const rank = {};
    asArray(orderIds).forEach((id, i) => {
      if (typeof id === 'string' && rank[id] == null) rank[id] = i;
    });
    rows.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      const oa = rank[a.c.id], ob = rank[b.c.id];
      if (oa != null && ob != null) return oa - ob;
      if (oa != null) return -1;
      if (ob != null) return 1;
      if (a.c.kind !== b.c.kind) return a.c.kind === 'builtin' ? -1 : 1;
      if (a.c.kind === 'builtin') {
        const x = BOOK_ORDER[a.c.bookId] == null ? 9 : BOOK_ORDER[a.c.bookId];
        const y = BOOK_ORDER[b.c.bookId] == null ? 9 : BOOK_ORDER[b.c.bookId];
        return x - y;
      }
      return (b.c.updatedAt || b.c.createdAt || 0) - (a.c.updatedAt || a.c.createdAt || 0);
    });
    return rows;
  }

  async function loadData() {
    const [courses, kpsAll, masteryAll, attemptsAll, profile, settings, cont, pinnedRaw, orderRaw, streak, today, wrongsAll, categoriesRaw] = await Promise.all([
      store.courses(),
      store.all('kps'),
      store.allMastery(),
      store.all('attempts'),
      store.profile(),
      store.settings(),
      store.getMeta('continue', null),
      store.getMeta('pinnedCourses', []),
      store.getMeta('courseOrder', []),
      learn.streakInfo(),
      learn.todayStats(),
      store.all('wrongs'),
      store.getMeta('courseCategories', [])
    ]);

    shelfState.categories = asArray(categoriesRaw)
      .filter(x => x && x.id && x.name)
      .map(x => ({ id: String(x.id).slice(0, 80), name: String(x.name).slice(0, 20) }))
      .slice(0, 30);
    const coursesList = asArray(courses);
    const docsByCourse = {};
    await Promise.all(coursesList.filter(c => c.kind !== 'builtin').map(async c => {
      try { docsByCourse[c.id] = asArray(await store.docsOf(c.id)); }
      catch (e) { docsByCourse[c.id] = []; }
    }));

    const masteryBy = {}, kpById = {}, courseById = {}, kpByCourse = {};
    asArray(masteryAll).forEach(m => { if (m && m.kpId) masteryBy[m.kpId] = m; });
    coursesList.forEach(c => { courseById[c.id] = c; });
    asArray(kpsAll).forEach(k => {
      if (!k) return;
      kpById[k.id] = k;
      (kpByCourse[k.courseId] = kpByCourse[k.courseId] || []).push(k);
    });

    const pinnedSet = new Set(asArray(pinnedRaw));
    const lastAttemptByCourse = {};
    asArray(attemptsAll).forEach(a => {
      const k = kpById[a && a.kpId];
      if (!k || !k.courseId) return;
      const at = Number(a.at) || 0;
      if (!(lastAttemptByCourse[k.courseId] >= at)) lastAttemptByCourse[k.courseId] = at;
    });
    const rows = coursesList.map(c => {
      const list = (kpByCourse[c.id] || []).slice().sort((a, b) => (a.order || 0) - (b.order || 0));
      const kpCount = list.length || (c.kind === 'builtin' ? (Number(c.kpCount) || 0) : 0);
      let mastered = 0, learning = false;
      list.forEach(k => {
        const m = masteryBy[k.id] || {};
        if ((m.level || 0) >= 3) mastered++;
        if ((m.attempts || 0) > 0) learning = true;
      });
      const nextKp = list.find(k => ((masteryBy[k.id] || {}).level || 0) < 3) || list[0] || null;
      const docs = asArray(docsByCourse[c.id]).slice().sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
      let pages = 0, scanned = 0;
      docs.forEach(d => {
        const total = Number(d.pageCount) || 0;
        const cur = Number(d.cursor) || 0;
        pages += total;
        scanned += Math.min(cur, total || cur);
      });
      const scanning = docs.some(d => {
        const total = Number(d.pageCount) || 0;
        const cur = Number(d.cursor) || 0;
        return !d.scanDone && (total === 0 || cur < total);
      });
      const info = coverInfo(c);
      const desc = String(c.desc || '');
      const wrongCount = asArray(wrongsAll).filter(w => w && w.courseId === c.id && (w.status || 'open') !== 'mastered').length;
      const contKp = cont && cont.courseId === c.id && cont.kpId ? kpById[cont.kpId] : null;
      const continueOrder = contKp && contKp.order ? contKp.order : (nextKp && nextKp.order ? nextKp.order : null);
      const searchText = [
        c.title, desc, info.label, info.author,
        asArray(c.tags).join(' '), asArray(info.tags).join(' ')
      ].join(' ').toLowerCase();
      return {
        c, list, kpCount, mastered, learning, nextKp, goKp: contKp || nextKp,
        fromContinue: !!contKp, docs, pages, scanned, scanning,
        info, desc, subject: info.subject, pinned: pinnedSet.has(c.id), searchText,
        wrongCount, continueOrder,
        lastActive: Math.max(
          Number(c.updatedAt) || 0, Number(c.createdAt) || 0,
          (cont && cont.courseId === c.id ? Number(cont.at) || 0 : 0),
          lastAttemptByCourse[c.id] || 0
        )
      };
    });
    sortRows(rows, orderRaw);

    const attempts = asArray(attemptsAll);
    const totalAttempts = attempts.length;
    const weekCut = Date.now() - 7 * 86400000;
    /* 学情口径统一为最近 7 天，不再回退到“最近记录” */
    const recent = attempts.filter(a => (Number(a.at) || 0) >= weekCut);
    const recentScope = '近 7 天';
    const recentCount = recent.length;
    const recentCorrect = recent.filter(a => a.correct != null ? !!a.correct : (Number(a.score) || 0) >= 0.5).length;
    const recentAcc = recentCount ? recentCorrect / recentCount : null;

    return {
      rows, profile, settings, cont, pinned: pinnedSet,
      streak: streak || {}, today: today || {}, wrongs: asArray(wrongsAll),
      masteryBy, kpById, courseById,
      totalKp: rows.reduce((s, r) => s + r.kpCount, 0),
      totalMastered: rows.reduce((s, r) => s + r.mastered, 0),
      totalAttempts, recentAcc, recentCount, recentScope
    };
  }

  function recentRows(rows) {
    return rows.slice().sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return (Number(b.lastActive) || 0) - (Number(a.lastActive) || 0);
    });
  }

  /* ---------------- 动态问候 ---------------- */

  function greetingHtml(data) {
    const hour = new Date().getHours();
    let period = '夜深了';
    if (hour >= 5 && hour < 11) period = '早上好';
    else if (hour >= 11 && hour < 13) period = '中午好';
    else if (hour >= 13 && hour < 18) period = '下午好';
    else if (hour >= 18 && hour < 23) period = '晚上好';

    const nick = String((data.profile && data.profile.nickname) || '').trim();
    const streak = data.streak || {}, today = data.today || {};
    const days = Number(streak.days) || 0;
    const todayN = Number(today.attempts) || 0;
    const due = Number(today.due) || 0;
    const goal = Number(today.goal) || 10;
    const wrongOpen = data.wrongs.filter(w => (w.status || 'open') !== 'mastered').length;

    const hello = period + (nick ? '，' + nick : '') + '！';
    /* 文案只保留两句，保证桌面气泡两行、手机三行内可读 */
    const say = [];
    if (days >= 2) say.push('已连续学习 ' + days + ' 天。');
    else if (days === 1 && todayN > 0) say.push('今天已经迈出第一步。');
    else say.push('今天计划攻克哪一节？');
    if (todayN > 0) {
      const accText = today.acc != null ? '，正确率 ' + Math.round(today.acc * 100) + '%' : '';
      say.push('今日已练 ' + todayN + ' 题' + accText + '。');
    } else {
      say.push('先完成 ' + goal + ' 道小题热身。');
    }
    if (due > 0) say.push(due + ' 个复习到期，建议先处理。');
    else if (wrongOpen > 0) say.push('错题本还有 ' + wrongOpen + ' 道待回顾。');
    const line = say.slice(0, 2).join(' ');

    const streakChip = days > 0
      ? '<span class="tag blue hg-chip">' + ui.icon('flame') + '连续 ' + days + ' 天</span>'
      : '<span class="tag sub hg-chip">' + ui.icon('flame') + '今日待打卡</span>';
    const dueChip = due > 0
      ? '<span class="tag warn hg-chip">' + ui.icon('refresh') + '待复习 ' + due + '</span>'
      : '';

    /* 天气槽：始终占据固定宽度，异步返回只换文字，不改变卡片高度 */
    const wxText = MLS.weather && MLS.weather.lastText ? String(MLS.weather.lastText) : '';

    let folded = false;
    try { folded = localStorage.getItem('mls:mascotFolded') === '1'; } catch (e) { }

    return '<div class="hello-bar">' +
        '<span class="hello-kicker">' + ui.icon('sparkles') + '汐 · 伴学笔记</span>' +
        '<button type="button" class="hello-fold' + (folded ? ' is-folded' : '') + '" id="hello-fold" aria-label="' + (folded ? '展开立绘' : '收起立绘') + '" title="' + (folded ? '展开立绘' : '收起立绘') + '">' + ui.icon('chevron') + '</button>' +
      '</div>' +
      '<div class="hello-top">' +
        '<span class="hello-art' + (folded ? ' is-folded' : '') + '" role="button" tabindex="0" aria-label="点击换一句问候"><img src="img/shio-book.webp" alt="汐·书页魔法少女立绘" fetchpriority="high"></span>' +
        '<div class="hello-body">' +
          '<h1 class="hello-title">' + esc(hello) + '</h1>' +
          '<p class="hello-say" role="button" tabindex="0" aria-label="点击换一句问候">' + esc(line) + '</p>' +
          '<div class="hello-chips">' + streakChip + dueChip +
            '<span class="tag sub hg-chip weather-chip' + (wxText ? '' : ' is-empty') + '" id="hg-weather" title="本地天气">' + esc(wxText || '天气 —') + '</span>' +
          '</div>' +
        '</div>' +
      '</div>' +
      continueMiniHtml(data);
  }

  /* 继续学习的统一目标：桌面交给继续卡，平板/手机折叠成伴学卡主按钮 */
  function continueTarget(data) {
    const cont = data.cont || {};
    let kp = cont.kpId ? data.kpById[cont.kpId] : null;
    let course = kp ? data.courseById[kp.courseId] : null;
    const fromContinue = !!kp;
    if (!kp) {
      const rec = (data.homeRows || data.rows).find(r => r.nextKp);
      if (rec) { kp = rec.nextKp; course = rec.c; }
    }
    if (kp) {
      const level = (data.masteryBy[kp.id] || {}).level || 0;
      return {
        kp, course, fromContinue,
        pct: Math.max(0, Math.min(100, Math.round(level / 4 * 100))),
        href: '#/kp/' + encodeURIComponent(kp.id)
      };
    }
    if (data.rows.length) {
      const c = data.rows[0].c;
      return { waiting: true, course: c, href: '#/course/' + encodeURIComponent(c.id), pct: null };
    }
    return { empty: true, href: '#/upload', pct: null };
  }

  function continueMiniHtml(data) {
    const t = continueTarget(data);
    const label = t.kp ? (t.fromContinue ? '继续学习' : '开始学习')
      : (t.waiting ? '查看扫描进度' : '导入第一份课件');
    const title = t.kp ? t.kp.name
      : (t.waiting ? ((t.course && t.course.title) || '我的课程') : '导入课件，自动提取知识点');
    return '<a class="hello-go hs-btn hs-btn-lg hs-btn-primary" href="' + t.href + '">' +
      '<span class="hg-go-label">' + label + '</span>' +
      '<b class="hg-go-title">' + esc(title) + '</b>' +
      (t.pct != null ? '<span class="hg-go-pct">' + t.pct + '%</span>' : '') +
      ui.icon('arrow-right') +
    '</a>';
  }

  /* ---------------- Bento 第一屏 ---------------- */

  function continueCardHtml(data) {
    const t = continueTarget(data);
    if (t.kp) {
      const metaBits = [];
      if (t.course && t.course.title) metaBits.push(t.course.title);
      if (t.kp.order) metaBits.push('第 ' + t.kp.order + ' 节');
      if (t.fromContinue && data.cont && data.cont.at) metaBits.push(timeAgo(data.cont.at));
      else metaBits.push(t.fromContinue ? '上次学到这里' : '推荐先学');
      return '<a class="hello-continue" href="' + t.href + '">' +
        '<span class="hc-kicker">' + (t.fromContinue ? '继续上次进度' : '从第一课开始') + '</span>' +
        '<b class="hc-title">' + esc(t.kp.name) + '</b>' +
        '<span class="hc-meta">' + esc(metaBits.join(' · ')) + '</span>' +
        '<span class="hc-progress"><span class="hc-track"><i style="width:' + t.pct + '%"></i></span><b>' + t.pct + '%</b><em>掌握度</em></span>' +
        '<span class="hc-go hs-btn hs-btn-lg hs-btn-primary">' + (t.fromContinue ? '继续学习' : '开始学习') + ui.icon('arrow-right') + '</span>' +
      '</a>';
    }

    if (t.waiting) {
      return '<a class="hello-continue" href="' + t.href + '">' +
        '<span class="hc-kicker">等待知识点</span>' +
        '<b class="hc-title">' + esc((t.course && t.course.title) || '我的课程') + '</b>' +
        '<span class="hc-meta">扫描在后台继续，知识点抽取完成后即可开始</span>' +
        '<span class="hc-progress"><span class="hc-track"><i style="width:0%"></i></span><b>0%</b><em>掌握度</em></span>' +
        '<span class="hc-go hs-btn hs-btn-lg hs-btn-secondary">查看扫描进度' + ui.icon('arrow-right') + '</span>' +
      '</a>';
    }

    return '<a class="hello-continue" href="#/upload">' +
      '<span class="hc-kicker">开始使用</span>' +
      '<b class="hc-title">导入第一份课件</b>' +
      '<span class="hc-meta">PDF / Word / PPT / MD / TXT · 自动提取知识点</span>' +
      '<span class="hc-progress"><span class="hc-track"><i style="width:0%"></i></span><b>0%</b><em>掌握度</em></span>' +
      '<span class="hc-go hs-btn hs-btn-lg hs-btn-primary">去导入' + ui.icon('arrow-right') + '</span>' +
    '</a>';
  }

  function bentoHtml(data) {
    const due = Number(data.today.due) || 0;
    const wrongOpen = data.wrongs.filter(w => (w.status || 'open') !== 'mastered').length;
    const days = Number(data.streak.days) || 0;
    const dueSub = due > 0
      ? due + ' 个复习任务到期 · 约 10 分钟'
      : '暂无到期复习 · 先练几道新题找找手感';

    const tt = data.timetable || {};
    const next = tt.next || null;
    const todayCourses = Array.isArray(tt.today) ? tt.today : [];
    const cd = (Array.isArray(tt.countdowns) ? tt.countdowns : [])[0] || null;
    const nextHref = next && next.linkedCourseId
      ? '#/course/' + encodeURIComponent(next.linkedCourseId)
      : '#/timetable';
    const nextTime = next && next.startTime
      ? esc(next.startTime) + (next.endTime ? '<i class="tc-end">–' + esc(next.endTime) + '</i>' : '')
      : '';
    const classHtml = next
      ? '<a class="today-class" href="' + nextHref + '">' +
          '<span class="tc-time">' + nextTime + '</span>' +
          '<span class="tc-body"><b>' + esc(next.courseName || '下一节课') + '</b>' +
            '<em>' + esc([next.location || '', next.linkedCourseId ? '点此预习' : '下一节课'].filter(Boolean).join(' · ')) + '</em></span>' +
          '<span class="tc-go hs-btn hs-btn-sm hs-btn-soft">' + (next.linkedCourseId ? '预习' : '查看') + '</span>' +
        '</a>'
      : '<a class="today-class is-empty" href="#/timetable">' +
          '<span class="tc-time">今日</span>' +
          '<span class="tc-body"><b>' + (todayCourses.length ? '今天还有 ' + todayCourses.length + ' 节课' : '今天没有课') + '</b>' +
            '<em>' + (todayCourses.length ? '按课表安排学习节奏' : '去课表安排自习') + '</em></span>' +
          '<span class="tc-go">课表 →</span>' +
        '</a>';
    /* 倒计时无数据时降级为「今日课程 N 节」，保留课表入口 */
    const cdHtml = cd
      ? '<a class="today-countdown" href="#/timetable">' +
          '<span class="tc-cd-label">距离「' + esc(cd.title) + '」还有</span>' +
          '<span class="tc-cd-num"><b>' + (Number(cd.daysLeft) || 0) + '</b><i>天</i></span>' +
          '<span class="tc-cd-all">全部课表 →</span>' +
        '</a>'
      : '<a class="today-countdown is-empty" href="#/timetable">' +
          '<span class="tc-cd-label">今日课程</span>' +
          '<span class="tc-cd-num"><b>' + todayCourses.length + '</b><i>节</i></span>' +
          '<span class="tc-cd-all">全部课表 →</span>' +
        '</a>';

    const todayCard = '<section class="hp-card hp-today">' +
        '<div class="hp-today-next">' +
          '<div class="hp-card-head"><span class="hp-kicker">' + ui.icon('calendar') + '今日课表</span></div>' +
          classHtml +
        '</div>' +
        '<div class="hp-today-cd">' + cdHtml + '</div>' +
      '</section>';

    const reviewCard = '<section class="hp-card hp-review">' +
        '<div class="hp-review-head">' +
          '<span class="hp-kicker">' + ui.icon('refresh') + '今日抗遗忘复习</span>' +
          '<a class="hp-review-import" href="#/upload" title="导入新课件">' + ui.icon('upload') + '<span>导入</span></a>' +
        '</div>' +
        '<div class="hp-review-body">' +
          '<span class="today-num">' + (due > 99 ? '99+' : due) + '</span>' +
          '<p class="today-meta">' + esc(dueSub) + '</p>' +
        '</div>' +
        '<div class="today-split">' +
          '<div class="today-cell"><span>待斩杀错题</span><b>' + wrongOpen + ' 道</b></div>' +
          '<div class="today-cell"><span>连续打卡</span><b>' + days + ' 天</b></div>' +
        '</div>' +
        '<a class="hs-btn hs-btn-lg hs-btn-primary hp-review-go" href="#/review">' + ui.icon('play') +
          '<span class="hp-lbl-long">开启 10 分钟复习流</span><span class="hp-lbl-short">开始复习</span></a>' +
      '</section>';

    /* 平铺 4 张卡，由 CSS Grid 精确分配 42% / 58% 与 360px 左列；不再使用重复入场动画 */
    return '<div class="hp-grid">' +
      '<section class="hp-card hp-companion">' + greetingHtml(data) + '</section>' +
      todayCard +
      '<section class="hp-card hp-next">' + continueCardHtml(data) + '</section>' +
      reviewCard +
    '</div>' + statTilesHtml(data);
  }

  function statTilesHtml(data) {
    const todayN = Number(data.today.attempts) || 0;
    const goal = Number(data.today.goal) || 10;
    const goalPct = data.today.goalPct != null
      ? data.today.goalPct
      : Math.min(100, Math.round(todayN / goal * 100));
    const acc = data.recentAcc == null ? '—' : Math.round(data.recentAcc * 100) + '%';
    const accExtra = data.recentAcc == null
      ? '近 7 天 · 暂无练习'
      : '近 7 天 · ' + data.recentCount + ' 题';
    const days = Number(data.streak.days) || 0;
    const streakExtra = data.streak.activeToday ? '今日已打卡' : '今日待打卡';

    function tile(icon, value, label, extra) {
      return '<a class="stat-tile hp-stat" href="#/profile?to=stats">' +
        '<span class="st-ic">' + ui.icon(icon) + '</span>' +
        '<span class="hp-stat-copy">' +
          '<span class="hp-stat-top"><b class="st-value">' + value + '</b><span class="st-label">' + label + '</span></span>' +
          '<span class="st-extra">' + esc(extra) + '</span>' +
        '</span>' +
      '</a>';
    }

    return '<div class="hp-strip" aria-label="学习数据">' +
      tile('award', data.totalMastered, '已掌握', '共 ' + data.totalKp + ' 个知识点') +
      tile('book-open', data.totalAttempts, '累计刷题', '今日 ' + todayN + ' / ' + goal + ' 题 · ' + goalPct + '%') +
      tile('target', acc, '近期正确率', accExtra) +
      tile('flame', days, '连续打卡', streakExtra) +
    '</div>';
  }

  /* ---------------- 课程工作台 ---------------- */

  function typeTag(r) {
    const builtin = r.c.kind === 'builtin';
    return '<span class="tag ' + (builtin ? 'sub' : 'purple') + '">' + (builtin ? '内置' : '我的课件') + '</span>';
  }

  function subjectTag(r) {
    const label = r.info.subject === 'major' ? '专业课' : r.info.label;
    const cls = r.info.subject === 'math' ? 'blue' : (r.info.subject === 'english' ? 'tone-en' : 'sub');
    const icon = r.info.subject === 'math' ? 'brain' : (r.info.subject === 'english' ? 'globe' : 'folder');
    return '<span class="tag ' + cls + '">' + ui.icon(icon) + esc(label) + '</span>';
  }

  function scanTag(r) {
    if (r.c.kind === 'builtin') return '';
    const pct = r.pages ? Math.min(100, Math.round(r.scanned / r.pages * 100)) : 0;
    if (r.scanning) return '<span class="tag warn">解析 ' + pct + '%</span>';
    if (r.docs.some(d => d.needsOCR)) return '<span class="tag warn">扫描件</span>';
    return '';
  }

  function scanLine(r) {
    if (r.c.kind === 'builtin') return '';
    if (r.pages) {
      const pct = Math.min(100, Math.round(r.scanned / r.pages * 100));
      return '<div class="sc-scan">' +
        '<span class="sc-scan-line">已解析 ' + r.scanned + ' / ' + r.pages + ' 页' +
          (r.scanning ? ' · ' + pct + '%' : '') + '</span>' +
        (r.scanning ? ui.bar(pct, 'thin') : '') +
      '</div>';
    }
    if (r.docs.length) return '<div class="sc-scan"><span class="sc-scan-line">等待页数解析…</span></div>';
    return '';
  }

  function startHref(r) {
    const kp = r.goKp || r.nextKp;
    return kp
      ? '#/kp/' + encodeURIComponent(kp.id)
      : '#/course/' + encodeURIComponent(r.c.id);
  }

  function startText(r) {
    if (!r.kpCount) return '查看';
    if (r.mastered >= r.kpCount) return '复习';
    return r.learning ? '继续' : '开始学习';
  }

  function cardHtml(r) {
    const c = r.c;
    const pct = r.kpCount ? Math.min(100, Math.round(r.mastered / r.kpCount * 100)) : 0;
    const href = '#/course/' + encodeURIComponent(c.id);
    const go = startHref(r);
    const goText = startText(r);
    const checked = shelfState.selected.has(c.id);
    const continueLabel = r.continueOrder
      ? ((r.fromContinue || r.learning) ? '继续学习第 ' + r.continueOrder + ' 节' : '开始第 ' + r.continueOrder + ' 节')
      : goText;
    const lastText = (r.fromContinue && r.continueOrder) ? '上次学到第 ' + r.continueOrder + ' 节' : '还没有学习记录';
    return '<article class="course-card' + (checked ? ' is-selected' : '') + '" data-open-course="' + esc(c.id) + '" tabindex="0"' +
      (shelfState.multi ? '' : ' draggable="true"') + '>' +
      (shelfState.multi
        ? '<input type="checkbox" class="cc-check" data-cc-check="' + esc(c.id) + '"' + (checked ? ' checked' : '') + ' aria-label="选中课程">'
        : '') +
      '<div class="course-card-top">' +
        '<div class="course-cover-box" data-cover-for="' + esc(c.id) + '">' + coverHtml(c) + '</div>' +
        '<div class="course-info">' +
          '<div class="course-kicker">' + subjectTag(r) + typeTag(r) + scanTag(r) + '</div>' +
          '<h3 class="course-title" title="' + esc(c.title) + '"><a href="' + href + '">' + esc(c.title) + '</a></h3>' +
          '<div class="course-meta">共 ' + r.kpCount + ' 节 · 已掌握 ' + r.mastered + ' 节 · ' + lastText + '</div>' +
          '<div class="course-progress">' +
            '<div class="progress-track"><div class="progress-fill" style="width:' + pct + '%"></div></div>' +
            '<b>' + pct + '%</b>' +
          '</div>' +
          scanLine(r) +
        '</div>' +
        '<div class="course-top-actions">' +
          '<button type="button" class="cc-icon cc-star' + (r.pinned ? ' on' : '') + '" data-pin-course="' + esc(c.id) + '"' +
            ' aria-label="' + (r.pinned ? '取消星标置顶' : '星标置顶') + '" title="' + (r.pinned ? '取消星标置顶' : '星标置顶') + '">' +
            ui.icon('star') + '</button>' +
          '<button type="button" class="cc-icon cc-more" data-manage-course="' + esc(c.id) + '" aria-label="更多操作" title="更多操作">⋮</button>' +
        '</div>' +
      '</div>' +
      '<div class="course-actions">' +
        '<a class="hs-btn hs-btn-sm hs-btn-soft" href="' + go + '">' + ui.icon('play') + continueLabel + ' →</a>' +
        '<a class="hs-btn hs-btn-sm hs-btn-secondary" href="#/wrongs?course=' + encodeURIComponent(c.id) + '">' + ui.icon('target') + '错题(' + r.wrongCount + ')</a>' +
      '</div>' +
    '</article>';
  }

  function compactCardHtml(r) {
    const c = r.c;
    const pct = r.kpCount ? Math.min(100, Math.round(r.mastered / r.kpCount * 100)) : 0;
    const go = startHref(r);
    const goText = r.continueOrder
      ? ((r.fromContinue || r.learning) ? '继续第 ' + r.continueOrder + ' 节' : '开始第 ' + r.continueOrder + ' 节')
      : startText(r);
    return '<article class="course-card compact-course" data-open-course="' + esc(c.id) + '" tabindex="0">' +
      '<div class="course-card-top">' +
        '<div class="course-cover-box">' + coverHtml(c) + '</div>' +
        '<div class="course-info">' +
          '<div class="course-kicker">' + subjectTag(r) + '</div>' +
          '<h3 class="course-title"><a href="#/course/' + encodeURIComponent(c.id) + '">' + esc(c.title) + '</a></h3>' +
          '<div class="course-meta">' + r.kpCount + ' 节 · ' + pct + '% 掌握</div>' +
          '<div class="course-progress"><div class="progress-track"><div class="progress-fill" style="width:' + pct + '%"></div></div></div>' +
        '</div>' +
      '</div>' +
      '<div class="course-actions"><a class="hs-btn hs-btn-sm hs-btn-soft" href="' + go + '">' + ui.icon('play') + goText + ' →</a></div>' +
    '</article>';
  }

  function rowHtml(r) {
    const c = r.c;
    const pct = r.kpCount ? Math.min(100, Math.round(r.mastered / r.kpCount * 100)) : 0;
    const go = startHref(r);
    const goText = startText(r);
    const checked = shelfState.selected.has(c.id);
    const continueLabel = r.continueOrder
      ? ((r.fromContinue || r.learning) ? '继续学习第 ' + r.continueOrder + ' 节' : '开始第 ' + r.continueOrder + ' 节')
      : goText;
    const lastText = (r.fromContinue && r.continueOrder) ? '上次学到第 ' + r.continueOrder + ' 节' : '还没有学习记录';
    return '<article class="course-row' + (checked ? ' is-selected' : '') + '" data-open-course="' + esc(c.id) + '" tabindex="0">' +
      (shelfState.multi
        ? '<input type="checkbox" class="cc-check" data-cc-check="' + esc(c.id) + '"' + (checked ? ' checked' : '') + ' aria-label="选中课程">'
        : '') +
      '<div class="course-row-cover" data-cover-for="' + esc(c.id) + '">' + coverHtml(c, { compact: true }) + '</div>' +
      '<div class="course-row-body">' +
        '<div class="course-kicker">' + subjectTag(r) + typeTag(r) + scanTag(r) + '</div>' +
        '<h3 class="course-row-title" title="' + esc(c.title) + '"><a href="#/course/' + encodeURIComponent(c.id) + '">' + esc(c.title) + '</a></h3>' +
        '<div class="course-meta">共 ' + r.kpCount + ' 节 · 已掌握 ' + r.mastered + ' 节 · ' + lastText + '</div>' +
        '<div class="course-progress"><div class="progress-track"><div class="progress-fill" style="width:' + pct + '%"></div></div><b>' + pct + '%</b></div>' +
      '</div>' +
      '<div class="course-row-actions">' +
        '<a class="hs-btn hs-btn-sm hs-btn-soft" href="' + go + '">' + ui.icon('play') + continueLabel + ' →</a>' +
        '<a class="hs-btn hs-btn-sm hs-btn-secondary" href="#/wrongs?course=' + encodeURIComponent(c.id) + '">' + ui.icon('target') + '错题(' + r.wrongCount + ')</a>' +
        '<button type="button" class="cc-icon cc-star' + (r.pinned ? ' on' : '') + '" data-pin-course="' + esc(c.id) + '" title="' + (r.pinned ? '取消星标' : '星标置顶') + '">' + ui.icon('star') + '</button>' +
        '<button type="button" class="cc-icon cc-more" data-manage-course="' + esc(c.id) + '" title="更多操作">⋮</button>' +
      '</div>' +
    '</article>';
  }

  function addCardHtml() {
    return '<a class="shelf-add" href="#/upload">' +
      '<span class="sa-ic">' + ui.icon('upload') + '</span>' +
      '<b>导入课件</b>' +
      '<span class="mini">PDF / Word / PPT / MD / TXT</span>' +
    '</a>';
  }

  function addRowHtml() {
    return '<a class="shelf-add-row" href="#/upload">' + ui.icon('plus') +
      '<b>导入课件</b><span class="mini">PDF / Word / PPT / MD / TXT</span></a>';
  }

  function emptyShelfHtml() {
    return '<div class="shelf-empty">' +
      '<span class="se-ic">' + ui.icon('book-open') + '</span>' +
      '<b>课程工作台还空着</b>' +
      '<p>导入第一份课件，知识点会边扫描边出现；内置教材也会在这里。</p>' +
      '<a class="btn primary" href="#/upload">' + ui.icon('upload') + '导入课件</a>' +
    '</div>';
  }

  function filteredEmptyHtml() {
    return '<div class="shelf-empty">' +
      '<span class="se-ic">' + ui.icon('search') + '</span>' +
      '<b>没有找到匹配的课程</b>' +
      '<p>换个关键词，或切回「全部」看看。</p>' +
      '<button type="button" class="btn sm" data-clear-filter>清除筛选</button>' +
    '</div>';
  }

  function filterRows(rows) {
    let list = rows.slice();
    const f = shelfState.filter;
    if (f === 'starred') list = list.filter(r => r.pinned);
    else if (/^cat:/.test(f)) list = list.filter(r => r.c.category === f.slice(4));
    else if (f !== 'all') list = list.filter(r => r.subject === f);
    const q = shelfState.q.trim().toLowerCase();
    if (q) list = list.filter(r => r.searchText.indexOf(q) >= 0);
    list.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return 0;
    });
    return list;
  }

  function shelfViewData(rows, full) {
    const all = filterRows(rows);
    if (!full) return { list: all.slice(0, HOME_LIMIT), total: all.length, page: 1, pageCount: 1, pageSize: 0, all };
    const size = Number(shelfState.pageSize);
    const pageCount = size > 0 ? Math.max(1, Math.ceil(all.length / size)) : 1;
    const page = Math.min(Math.max(1, Number(shelfState.page) || 1), pageCount);
    shelfState.page = page;
    const list = size > 0 ? all.slice((page - 1) * size, page * size) : all;
    return { list, total: all.length, page, pageCount, pageSize: size, all };
  }

  function pagerHtml(v) {
    const opts = [6, 12, 24, 0].map(n => '<option value="' + n + '"' + (v.pageSize === n ? ' selected' : '') + '>' + (n ? n + ' 门' : '全部') + '</option>').join('');
    return '<div class="shelf-pager" id="shelf-pager">' +
      '<span class="shelf-pager-info">共 <b>' + v.total + '</b> 门 · 第 ' + v.page + ' / ' + v.pageCount + ' 页</span>' +
      '<label class="shelf-page-size">每页展示 <select data-page-size>' + opts + '</select></label>' +
      '<div class="shelf-pager-actions">' +
        '<button type="button" class="hs-btn hs-btn-sm hs-btn-secondary" data-page-prev' + (v.page <= 1 ? ' disabled' : '') + '>上一页</button>' +
        '<button type="button" class="hs-btn hs-btn-sm hs-btn-secondary" data-page-next' + (v.page >= v.pageCount ? ' disabled' : '') + '>下一页</button>' +
      '</div>' +
    '</div>';
  }

  function shelfBodyHtml(list, showAdd) {
    if (shelfState.view === 'list') {
      return '<div class="shelf-list">' + list.map(rowHtml).join('') + (showAdd ? addRowHtml() : '') + '</div>';
    }
    return '<div class="shelf-grid course-grid">' + list.map(cardHtml).join('') + (showAdd && !shelfState.multi ? addCardHtml() : '') + '</div>';
  }

  function batchBarHtml() {
    if (!shelfState.multi) return '';
    const n = shelfState.selected.size;
    return '<div class="shelf-batch" id="shelf-batch" role="region" aria-label="课程批量操作">' +
      '<div class="batch-count"><b>' + n + '</b> 门课程已选</div>' +
      '<button type="button" class="hs-btn hs-btn-sm hs-btn-secondary" data-batch-all>全选</button>' +
      '<button type="button" class="hs-btn hs-btn-sm hs-btn-ghost" data-batch-clear>清空</button>' +
      '<span class="spacer"></span>' +
      '<button type="button" class="hs-btn hs-btn-sm hs-btn-secondary" data-batch-tag>批量打标签</button>' +
      '<button type="button" class="hs-btn hs-btn-sm hs-btn-secondary" data-batch-export>导出课程包</button>' +
      '<button type="button" class="hs-btn hs-btn-sm hs-btn-danger" data-batch-delete>删除</button>' +
      '<button type="button" class="hs-btn hs-btn-sm hs-btn-primary" data-batch-cancel>完成</button>' +
    '</div>';
  }

  function shelfSectionHtml(rows, opts) {
    opts = opts || {};
    const full = !!opts.full;
    if (opts.compact) {
      const recent = rows.slice(0, 3);
      if (!recent.length) return '';
      return '<section class="shelf-section shelf-compact" id="shelf-section">' +
        '<div class="shelf-head compact-head"><div><h2>最近学习</h2><div class="mini">只看最近翻开的几本，完整书库去「课程」</div></div>' +
          '<a class="shelf-all" href="#/shelf">全部课程' + ui.icon('chevron-right') + '</a></div>' +
        '<div class="shelf-body" id="shelf-body"><div class="shelf-grid course-grid">' + recent.map(compactCardHtml).join('') + '</div></div>' +
      '</section>';
    }
    const v = shelfViewData(rows, full);
    const showAdd = !shelfState.q.trim() && shelfState.filter === 'all' && (!full || v.page === v.pageCount);
    let body;
    if (!rows.length) body = emptyShelfHtml();
    else if (!v.list.length) body = filteredEmptyHtml();
    else body = shelfBodyHtml(v.list, showAdd);

    const head = opts.heading
      ? '<div class="shelf-head">' +
          '<div><h2>我的课程</h2><div class="mini">' + rows.length + ' 门课程 · ' +
            (Number(opts.totalKp) || 0) + ' 个知识点 · 可改名、换封面、星标置顶与拖拽排序</div></div>' +
          '<a class="shelf-all" href="#/shelf">查看全部' + ui.icon('chevron-right') + '</a>' +
        '</div>'
      : '';

    const tools = rows.length
      ? '<div class="shelf-tools">' +
          '<div class="shelf-chips">' +
            SUBJECT_FILTERS.map(f =>
              '<button type="button" class="chip' + (shelfState.filter === f.key ? ' on' : '') + '" data-sh-filter="' + f.key + '">' +
                ui.icon(f.icon, f.tone) + f.label + '</button>'
            ).join('') +
            shelfState.categories.map(c =>
              '<button type="button" class="chip chip-cat' + (shelfState.filter === 'cat:' + c.id ? ' on' : '') + '" data-sh-filter="cat:' + esc(c.id) + '">' +
                ui.icon('folder', 'purple') + esc(c.name) + '<i class="cat-del" data-del-cat="' + esc(c.id) + '" title="删除分类">×</i></button>'
            ).join('') +
            '<button type="button" class="chip chip-add-cat" data-add-category>' + ui.icon('plus') + '分类</button>' +
          '</div>' +
          '<span class="spacer"></span>' +
          '<div class="shelf-search">' + ui.icon('search') +
            '<input id="shelf-q" type="search" autocomplete="off" placeholder="搜索课程、学科、作者、简介" value="' +
              esc(shelfState.q) + '" aria-label="搜索课程">' +
          '</div>' +
          '<div class="seg shelf-view" role="group" aria-label="视图切换">' +
            '<button type="button" data-sh-view="grid" class="' + (shelfState.view === 'grid' ? 'on' : '') + '" title="封面网格" aria-label="封面网格">' + ui.icon('grid') + '</button>' +
            '<button type="button" data-sh-view="list" class="' + (shelfState.view === 'list' ? 'on' : '') + '" title="宽幅列表" aria-label="宽幅列表">' + ui.icon('list') + '</button>' +
          '</div>' +
          '<button type="button" class="hs-btn hs-btn-md hs-btn-secondary shelf-multi-btn' + (shelfState.multi ? ' is-on' : '') + '" data-shelf-multi>' +
            ui.icon('list') + (shelfState.multi ? '退出多选' : '多选管理') + '</button>' +
          '<a class="hs-btn hs-btn-md hs-btn-primary" href="#/upload">' + ui.icon('plus') + '导入新课件</a>' +
        '</div>'
      : '';

    return '<section class="shelf-section" id="shelf-section">' + head + tools +
      '<div class="shelf-body" id="shelf-body">' + body + '</div>' +
      (full ? pagerHtml(v) : '') +
      batchBarHtml() +
    '</section>';
  }

  /* ---------------- 课程编辑器（工作台 / 课程页共用） ---------------- */

  function subjectOptions(current) {
    const key = SUBJECT_OPTIONS.some(x => x[0] === current) ? current : 'major';
    return SUBJECT_OPTIONS.map(x =>
      '<option value="' + x[0] + '"' + (x[0] === key ? ' selected' : '') + '>' + x[1] + '</option>'
    ).join('');
  }

  async function openCourseEditor(course, opts) {
    opts = opts || {};
    if (!course || !course.id) return;
    let pinned = !!opts.pinned;
    if (opts.pinned == null) {
      try {
        const raw = await store.getMeta('pinnedCourses', []);
        pinned = asArray(raw).indexOf(course.id) >= 0;
      } catch (e) { pinned = false; }
    }
    const info = coverInfo(course);
    const subject = info.subject || 'major';
    const canSort = typeof opts.onMove === 'function';

    const html = '<div class="course-edit">' +
      '<h3>课程管理</h3>' +
      '<div class="ce-top">' +
        '<div class="ce-preview" id="ce-preview">' + coverHtml(course) + '</div>' +
        '<div class="ce-cover-actions">' +
          '<span class="ce-label">封面</span>' +
          '<div class="ce-row">' +
            '<button type="button" class="btn sm" id="ce-cover">上传封面</button>' +
            '<button type="button" class="btn sm" id="ce-cover-reset">恢复自动封面</button>' +
          '</div>' +
          '<div class="mini">图片会压缩到 480px 内，保存在本机浏览器。</div>' +
        '</div>' +
      '</div>' +
      '<label class="ce-label" for="ce-title">课程名称</label>' +
      '<input id="ce-title" type="text" maxlength="80" value="' + esc(course.title || '') + '">' +
      '<label class="ce-label" for="ce-desc">课程简介</label>' +
      '<textarea id="ce-desc" rows="3" maxlength="300" placeholder="一句话说明这门课讲什么">' + esc(course.desc || '') + '</textarea>' +
      '<label class="ce-label" for="ce-subject">学科标签</label>' +
      '<select id="ce-subject">' + subjectOptions(subject) + '</select>' +
      '<label class="ce-label" for="ce-category">自定义分类</label>' +
      '<select id="ce-category"><option value="">不分类</option>' +
        shelfState.categories.map(c => '<option value="' + esc(c.id) + '"' + (course.category === c.id ? ' selected' : '') + '>' + esc(c.name) + '</option>').join('') +
      '</select>' +
      '<label class="ce-label" for="ce-tags">自定义分类标签</label>' +
      '<input id="ce-tags" type="text" maxlength="100" placeholder="用逗号分隔，例如 考研数学，期末突击" value="' +
        esc(asArray(course.tags).join('，')) + '">' +
      (canSort
        ? '<div class="ce-row ce-sort"><span class="ce-label">排序</span>' +
            '<button type="button" class="btn sm" id="ce-up">上移</button>' +
            '<button type="button" class="btn sm" id="ce-down">下移</button>' +
          '</div>'
        : '') +
      '<div class="ce-row ce-pin-row">' +
        '<button type="button" class="btn sm" id="ce-pin">' + (pinned ? '取消置顶' : '置顶这门课') + '</button>' +
      '</div>' +
      '<div class="ce-actions">' +
        '<button type="button" class="hs-btn hs-btn-danger" id="ce-delete">删除课程</button>' +
        '<span class="spacer"></span>' +
        '<button type="button" class="btn" id="ce-cancel">取消</button>' +
        '<button type="button" class="btn primary" id="ce-save">保存</button>' +
      '</div>' +
    '</div>';

    ui.modal(html, { hideClose: true });

    const titleEl = document.getElementById('ce-title');
    const descEl = document.getElementById('ce-desc');
    const subjectEl = document.getElementById('ce-subject');
    const preview = document.getElementById('ce-preview');

    function refreshPreview() {
      if (preview) preview.innerHTML = coverHtml(course);
    }

    async function saveCourseCover(url) {
      const fresh = await store.get('courses', course.id);
      if (!fresh) throw new Error('课程不存在');
      fresh.cover = url;
      fresh.coverChecked = true;
      fresh.updatedAt = Date.now();
      await store.put('courses', fresh);
      course.cover = url;
      course.coverChecked = true;
      course.updatedAt = fresh.updatedAt;
      refreshPreview();
      if (MLS.cover && MLS.cover.paint) {
        try { MLS.cover.paint(course.id, course); } catch (e) { /* 忽略 */ }
      }
    }

    const coverBtn = document.getElementById('ce-cover');
    if (coverBtn) {
      coverBtn.onclick = function () {
        const inp = document.createElement('input');
        inp.type = 'file';
        inp.accept = 'image/*';
        inp.onchange = async function () {
          const file = inp.files && inp.files[0];
          if (!file) return;
          try {
            const url = await MLS.util.compressImage(file, 480);
            await saveCourseCover(url);
            ui.toast('封面已更新', 'ok');
          } catch (e) {
            ui.toast('封面处理失败：' + (e && e.message || e), 'bad');
          }
        };
        inp.click();
      };
    }

    const resetBtn = document.getElementById('ce-cover-reset');
    if (resetBtn) {
      resetBtn.onclick = async function () {
        try {
          await saveCourseCover('');
          ui.toast('已恢复自动封面', 'ok');
        } catch (e) {
          ui.toast('封面恢复失败', 'bad');
        }
      };
    }

    const delBtn = document.getElementById('ce-delete');
    if (delBtn) {
      delBtn.onclick = async function () {
        const ok = await ui.confirmBox('确定删除「' + esc(course.title || '这门课程') + '」吗？<br><span class="mini">它的知识点、题目、练习记录与错题会一并清除，无法恢复。</span>', { ok: '删除', cancel: '保留' });
        if (!ok) return;
        try {
          await store.deleteCourse(course.id);
          const pins = asArray(await store.getMeta('pinnedCourses', [])).filter(x => x !== course.id);
          await store.setMeta('pinnedCourses', pins);
          const order = asArray(await store.getMeta('courseOrder', [])).filter(x => x !== course.id);
          await store.setMeta('courseOrder', order);
          const cont = await store.getMeta('continue', null);
          if (cont && cont.courseId === course.id) await store.setMeta('continue', null);
          ui.hideModal();
          shelfState.selected.delete(course.id);
          ui.toast('课程已删除', 'ok');
          if (MLS.app.route().name === 'course') MLS.app.go('#/shelf');
          else MLS.app.render();
        } catch (e) {
          ui.toast('删除失败：' + (e.message || e), 'bad');
        }
      };
    }

    const cancel = document.getElementById('ce-cancel');
    if (cancel) cancel.onclick = function () { ui.hideModal(); };

    const save = document.getElementById('ce-save');
    if (save) {
      save.onclick = async function () {
        const title = String(titleEl && titleEl.value || '').trim().slice(0, 80);
        if (!title) {
          ui.toast('课程名称不能为空', 'bad');
          if (titleEl) titleEl.focus();
          return;
        }
          const desc = String(descEl && descEl.value || '').trim().slice(0, 300);
          const subjectValue = subjectEl && subjectEl.value || 'major';
          const categoryEl = document.getElementById('ce-category');
          const category = categoryEl ? categoryEl.value : '';
          const tagsEl = document.getElementById('ce-tags');
          const tags = String(tagsEl && tagsEl.value || '')
            .split(/[,，、]/).map(x => x.trim()).filter(Boolean).slice(0, 12);
          try {
            const fresh = await store.get('courses', course.id);
            if (!fresh) { ui.toast('课程不存在', 'bad'); return; }
            fresh.title = title;
            fresh.desc = desc;
            fresh.subject = subjectValue;
            fresh.category = category;
            fresh.tags = tags;
            fresh.updatedAt = Date.now();
            await store.put('courses', fresh);
            course.title = title;
            course.desc = desc;
            course.subject = subjectValue;
            course.category = category;
            course.tags = tags;
          ui.hideModal();
          ui.toast('课程信息已保存', 'ok');
          if (opts.onSaved) opts.onSaved();
          else if (MLS.app) MLS.app.render();
        } catch (e) {
          ui.toast('保存失败：' + (e && e.message || e), 'bad');
        }
      };
    }

    const up = document.getElementById('ce-up');
    if (up) up.onclick = function () { ui.hideModal(); opts.onMove(-1); };
    const down = document.getElementById('ce-down');
    if (down) down.onclick = function () { ui.hideModal(); opts.onMove(1); };

    const pinBtn = document.getElementById('ce-pin');
    if (pinBtn) {
      pinBtn.onclick = async function () {
        try {
          const raw = await store.getMeta('pinnedCourses', []);
          const pins = asArray(raw).slice();
          const has = pins.indexOf(course.id) >= 0;
          const next = has ? pins.filter(x => x !== course.id) : pins.concat([course.id]);
          await store.setMeta('pinnedCourses', next);
          ui.hideModal();
          ui.toast(has ? '已取消置顶' : '已置顶', 'ok');
          if (opts.onSaved) opts.onSaved();
          else if (MLS.app) MLS.app.render();
        } catch (e) {
          ui.toast('置顶保存失败', 'bad');
        }
      };
    }
  }

  MLS.courseAdmin = { edit: openCourseEditor };

  /* ---------------- 挂载 ---------------- */

  function mountShelf(rows, opts) {
    const root = document.getElementById('shelf-section');
    if (!root) return;
    const body = document.getElementById('shelf-body');
    if (!body) return;
    const qInput = document.getElementById('shelf-q');
    const chips = root.querySelectorAll('[data-sh-filter]');
    const views = root.querySelectorAll('[data-sh-view]');
    const full = !!(opts && opts.full);

    function showAddFor(v) {
      return !shelfState.q.trim() && shelfState.filter === 'all' && (!full || v.page === v.pageCount);
    }
    function paintBody() {
      const v = shelfViewData(rows, full);
      if (!rows.length) body.innerHTML = emptyShelfHtml();
      else if (!v.list.length) body.innerHTML = filteredEmptyHtml();
      else body.innerHTML = shelfBodyHtml(v.list, showAddFor(v));
      const pager = document.getElementById('shelf-pager');
      if (pager && full) pager.outerHTML = pagerHtml(v);
    }

    if (qInput) {
      const commit = debounce(function () {
        shelfState.q = qInput.value.trim();
        shelfState.page = 1;
        paintBody();
      }, 220);
      qInput.oninput = function () {
        shelfState.q = qInput.value;
        commit();
      };
      qInput.onkeydown = function (e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          shelfState.q = qInput.value.trim();
          shelfState.page = 1;
          paintBody();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          qInput.value = '';
          shelfState.q = '';
          shelfState.page = 1;
          paintBody();
        }
      };
    }

    chips.forEach(function (chip) {
      chip.onclick = function (e) {
        if (e.target.closest && e.target.closest('[data-del-cat]')) return;
        shelfState.filter = chip.getAttribute('data-sh-filter') || 'all';
        shelfState.page = 1;
        chips.forEach(function (c) { c.classList.toggle('on', c === chip); });
        paintBody();
      };
    });

    async function setView(v) {
      if (v !== 'grid' && v !== 'list') return;
      if (v === shelfState.view) return;
      shelfState.view = v;
      views.forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-sh-view') === v); });
      try { await store.saveSettings({ shelfView: v }); } catch (e) { /* 忽略 */ }
      paintBody();
    }
    views.forEach(function (btn) {
      btn.onclick = function () { setView(btn.getAttribute('data-sh-view')); };
    });

    async function togglePin(id) {
      if (!id) return;
      try {
        const raw = await store.getMeta('pinnedCourses', []);
        const pins = Array.isArray(raw) ? raw.slice() : [];
        const has = pins.indexOf(id) >= 0;
        const next = has ? pins.filter(x => x !== id) : pins.concat([id]);
        await store.setMeta('pinnedCourses', next);
        rows.forEach(function (r) { if (r.c.id === id) r.pinned = !has; });
        ui.toast(has ? '已取消置顶' : '已置顶', 'ok');
        paintBody();
      } catch (e) {
        ui.toast('置顶保存失败', 'bad');
      }
    }

    async function moveCourse(id, dir) {
      try {
        const raw = await store.getMeta('courseOrder', []);
        const list = sortRows(rows.slice(), raw);
        const i = list.findIndex(r => r.c.id === id);
        const j = i + dir;
        if (i < 0 || j < 0 || j >= list.length) {
          ui.toast('已经在边界了');
          return;
        }
        if (list[i].pinned !== list[j].pinned) {
          ui.toast('星标课程固定排在最前');
          return;
        }
        const ids = list.map(r => r.c.id);
        const tmp = ids[i]; ids[i] = ids[j]; ids[j] = tmp;
        await store.setMeta('courseOrder', ids);
        ui.toast('顺序已更新', 'ok');
        MLS.app.render();
      } catch (e) {
        ui.toast('排序保存失败', 'bad');
      }
    }

    function refreshBatchCount() {
      const el = document.querySelector('#shelf-batch .batch-count b');
      if (el) el.textContent = String(shelfState.selected.size);
    }

    function selectedIds() {
      return Array.from(shelfState.selected);
    }

    function downloadJson(obj, filename) {
      const blob = new Blob([JSON.stringify(obj)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    }

    async function exportSelected(ids) {
      if (!ids.length) return ui.toast('先勾选要导出的课程');
      ui.toast('正在打包课程包…');
      try {
        const [allKps, allQ, allDocs] = await Promise.all([
          store.all('kps'), store.all('questions'), store.all('docs')
        ]);
        const courseSet = new Set(ids);
        const courses = rows.filter(r => courseSet.has(r.c.id)).map(r => r.c);
        const kps = asArray(allKps).filter(k => courseSet.has(k.courseId));
        const kpSet = new Set(kps.map(k => k.id));
        const docs = asArray(allDocs).filter(d => courseSet.has(d.courseId));
        const questions = asArray(allQ).filter(q => q.kpId ? kpSet.has(q.kpId) : courseSet.has(q.courseId));
        // 分享包只带课程内容，不带个人练习/错题/置顶状态，避免把隐私带给同学。
        const pack = {
          format: 'mls3-course-pack', version: 3, app: '星汐学园', at: Date.now(),
          profile: { nickname: '', avatar: '', createdAt: null },
          settings: { promptProfile: 'zero', promptCustom: '' },
          promptProfiles: [],
          meta: { courseOrder: [], pinnedCourses: [], timetable: [], countdowns: [], timetableConfig: {}, continue: null },
          schema: { version: 3, questionTypes: Array.from(new Set(questions.map(q => String((q && q.type) || 'unknown')))), tables: { courses: courses.length, docs: docs.length, kps: kps.length, questions: questions.length, attempts: 0, mastery: 0, wrongs: 0, cards: 0, exams: 0 } },
          english: { fontSize: 17, positions: {} },
          courses, docs, kps, questions,
          attempts: [], mastery: [], wrongs: [], cards: [], exams: [], assets: []
        };
        const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
        downloadJson(pack, '星汐学园课程包_' + stamp + '.study');
        ui.toast('已导出 ' + courses.length + ' 门课程（.study）', 'ok');
      } catch (e) {
        ui.toast('导出失败：' + (e.message || e), 'bad');
      }
    }

    async function deleteSelected(ids) {
      if (!ids.length) return ui.toast('先勾选要删除的课程');
      const ok = await ui.confirmBox('确定删除选中的 <b>' + ids.length + '</b> 门课程吗？<br><span class="mini">知识点、题目、练习记录与错题会一并清除，无法恢复。建议先导出课程包备份。</span>', { ok: '删除', cancel: '保留' });
      if (!ok) return;
      try {
        for (const id of ids) await store.deleteCourse(id);
        const pins = asArray(await store.getMeta('pinnedCourses', [])).filter(x => ids.indexOf(x) < 0);
        await store.setMeta('pinnedCourses', pins);
        const order = asArray(await store.getMeta('courseOrder', [])).filter(x => ids.indexOf(x) < 0);
        await store.setMeta('courseOrder', order);
        shelfState.selected.clear();
        ui.toast('已删除 ' + ids.length + ' 门课程', 'ok');
        MLS.app.render();
      } catch (e) {
        ui.toast('删除失败：' + (e.message || e), 'bad');
      }
    }

    async function tagSelected(ids) {
      if (!ids.length) return ui.toast('先勾选要打标签的课程');
      const tag = await ui.askBox('给选中的 ' + ids.length + ' 门课程加一个自定义标签（例如：考研数学、期末突击）', { placeholder: '输入标签' });
      if (!tag) return;
      try {
        for (const id of ids) {
          const c = await store.get('courses', id);
          if (!c) continue;
          const tags = asArray(c.tags).slice();
          if (tags.indexOf(tag) < 0) tags.push(tag);
          c.tags = tags.slice(0, 12);
          c.updatedAt = Date.now();
          await store.put('courses', c);
        }
        ui.toast('已给 ' + ids.length + ' 门课程加上「' + tag + '」', 'ok');
        MLS.app.render();
      } catch (e) {
        ui.toast('打标签失败：' + (e.message || e), 'bad');
      }
    }

    let dragId = '';
    root.addEventListener('dragstart', function (e) {
      if (shelfState.multi) return;
      const card = e.target.closest && e.target.closest('.course-card');
      if (!card) return;
      dragId = card.getAttribute('data-open-course');
      card.classList.add('dragging');
      try {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', dragId);
      } catch (err) { /* 忽略 */ }
    });
    root.addEventListener('dragover', function (e) {
      if (!dragId) return;
      const card = e.target.closest && e.target.closest('.course-card');
      if (!card || card.getAttribute('data-open-course') === dragId) return;
      e.preventDefault();
      root.querySelectorAll('.course-card.drop-target').forEach(x => x.classList.remove('drop-target'));
      card.classList.add('drop-target');
    });
    root.addEventListener('dragleave', function (e) {
      const card = e.target.closest && e.target.closest('.course-card');
      if (card) card.classList.remove('drop-target');
    });
    root.addEventListener('drop', async function (e) {
      if (!dragId) return;
      const card = e.target.closest && e.target.closest('.course-card');
      if (!card) return;
      e.preventDefault();
      const targetId = card.getAttribute('data-open-course');
      if (!targetId || targetId === dragId) return;
      const ids = rows.map(r => r.c.id);
      const from = ids.indexOf(dragId);
      const to = ids.indexOf(targetId);
      if (from < 0 || to < 0) return;
      ids.splice(to, 0, ids.splice(from, 1)[0]);
      dragId = '';
      try {
        // 主页只显示最近 3 门，不能把全局 courseOrder 覆盖成这 3 个 id。
        // 有完整顺序时只替换这些卡片占用的槽位，其余课程保持原位置。
        const cur = await store.getMeta('courseOrder', []);
        const curArr = (Array.isArray(cur) ? cur : []).filter(x => typeof x === 'string');
        const visible = new Set(ids);
        const slots = [];
        curArr.forEach((id, i) => { if (visible.has(id)) slots.push(i); });
        let merged;
        if (slots.length === ids.length) {
          merged = curArr.slice();
          ids.forEach((id, i) => { merged[slots[i]] = id; });
        } else {
          merged = ids.concat(curArr.filter(id => !visible.has(id)));
        }
        await store.setMeta('courseOrder', merged);
        ui.toast('课程顺序已更新', 'ok');
        MLS.app.render();
      } catch (err) {
        ui.toast('排序保存失败', 'bad');
      }
    });
    root.addEventListener('dragend', function () {
      dragId = '';
      root.querySelectorAll('.course-card.dragging, .course-card.drop-target').forEach(x => {
        x.classList.remove('dragging');
        x.classList.remove('drop-target');
      });
    });

    function openManager(id) {
      const row = rows.find(r => r.c.id === id);
      if (!row) return;
      const cid = encodeURIComponent(id);
      const items =
        '<a class="sh-menu-item" href="#/exam?course=' + cid + '">' + ui.icon('exam') + '模拟考</a>' +
        '<a class="sh-menu-item" href="#/wrongs?course=' + cid + '">' + ui.icon('target') + '错题本</a>' +
        '<button type="button" class="sh-menu-item" data-mg-edit>' + ui.icon('edit') + '编辑课程信息</button>' +
        '<button type="button" class="sh-menu-item" data-mg-up>' + ui.icon('chevron-left') + '上移</button>' +
        '<button type="button" class="sh-menu-item" data-mg-down>' + ui.icon('chevron-right') + '下移</button>';
      ui.modal('<div class="sh-menu-modal"><h3>' + esc(row.c.title || '课程') + '</h3>' +
        '<div class="sh-menu">' + items + '</div></div>');
      const box = document.querySelector('#modal-body .sh-menu');
      if (!box) return;
      box.onclick = function (e) {
        const item = e.target.closest && e.target.closest('.sh-menu-item');
        if (!item) return;
        if (item.hasAttribute('data-mg-edit')) {
          ui.hideModal();
          if (!MLS.courseAdmin || !MLS.courseAdmin.edit) { ui.toast('课程编辑器未加载', 'bad'); return; }
          MLS.courseAdmin.edit(row.c, {
            pinned: row.pinned,
            onMove: function (dir) { moveCourse(id, dir); },
            onSaved: function () { MLS.app.render(); }
          });
          return;
        }
        if (item.hasAttribute('data-mg-up')) { ui.hideModal(); moveCourse(id, -1); return; }
        if (item.hasAttribute('data-mg-down')) { ui.hideModal(); moveCourse(id, 1); return; }
        ui.hideModal();
      };
    }

    root.addEventListener('click', async function (e) {
      const delCat = e.target.closest && e.target.closest('[data-del-cat]');
      if (delCat) {
        e.preventDefault(); e.stopPropagation();
        const id = delCat.getAttribute('data-del-cat');
        const cat = shelfState.categories.find(c => c.id === id);
        if (!cat) return;
        if (!await ui.confirmBox('删除分类「' + esc(cat.name) + '」？课程不会被删除，只会从该分类移出。', { ok: '删除分类', cancel: '取消' })) return;
        const next = shelfState.categories.filter(c => c.id !== id);
        await store.setMeta('courseCategories', next);
        const all = await store.courses();
        for (const c of all) if (c.category === id) { c.category = ''; await store.put('courses', c); }
        shelfState.filter = 'all';
        ui.toast('分类已删除', 'ok');
        MLS.app.render();
        return;
      }
      const addCat = e.target.closest && e.target.closest('[data-add-category]');
      if (addCat) {
        e.preventDefault();
        const name = await ui.askBox('新分类名称', { placeholder: '例如：考研数学 / 期末突击 / 英语四级', ok: '创建' });
        if (!name) return;
        if (shelfState.categories.some(c => c.name === name)) { ui.toast('已经有同名分类了'); return; }
        const id = 'cat' + Date.now().toString(36);
        const next = shelfState.categories.concat([{ id, name: name.slice(0, 20) }]);
        await store.setMeta('courseCategories', next);
        shelfState.filter = 'cat:' + id;
        ui.toast('分类已创建', 'ok');
        MLS.app.render();
        return;
      }
      const clear = e.target.closest && e.target.closest('[data-clear-filter]');
      if (clear) {
        e.preventDefault();
        shelfState.q = '';
        shelfState.filter = 'all';
        if (qInput) qInput.value = '';
        chips.forEach(function (c) { c.classList.toggle('on', c.getAttribute('data-sh-filter') === 'all'); });
        paintBody();
        return;
      }
      const prev = e.target.closest && e.target.closest('[data-page-prev]');
      if (prev) {
        e.preventDefault();
        if (shelfState.page > 1) { shelfState.page--; paintBody(); }
        return;
      }
      const next = e.target.closest && e.target.closest('[data-page-next]');
      if (next) {
        e.preventDefault();
        const v = shelfViewData(rows, full);
        if (shelfState.page < v.pageCount) { shelfState.page++; paintBody(); }
        return;
      }
      const multi = e.target.closest && e.target.closest('[data-shelf-multi]');
      if (multi) {
        e.preventDefault();
        shelfState.multi = !shelfState.multi;
        if (!shelfState.multi) shelfState.selected.clear();
        MLS.app.render();
        return;
      }
      const all = e.target.closest && e.target.closest('[data-batch-all]');
      if (all) {
        e.preventDefault();
        filterRows(rows).forEach(r => shelfState.selected.add(r.c.id));
        document.querySelectorAll('[data-cc-check]').forEach(cb => { cb.checked = true; });
        document.querySelectorAll('.course-card[data-open-course]').forEach(card => card.classList.add('is-selected'));
        refreshBatchCount();
        return;
      }
      const clearSel = e.target.closest && e.target.closest('[data-batch-clear]');
      if (clearSel) {
        e.preventDefault();
        shelfState.selected.clear();
        document.querySelectorAll('[data-cc-check]').forEach(cb => { cb.checked = false; });
        document.querySelectorAll('.course-card[data-open-course]').forEach(card => card.classList.remove('is-selected'));
        refreshBatchCount();
        return;
      }
      const cancelSel = e.target.closest && e.target.closest('[data-batch-cancel]');
      if (cancelSel) {
        e.preventDefault();
        shelfState.multi = false;
        shelfState.selected.clear();
        MLS.app.render();
        return;
      }
      const exp = e.target.closest && e.target.closest('[data-batch-export]');
      if (exp) { e.preventDefault(); exportSelected(selectedIds()); return; }
      const del = e.target.closest && e.target.closest('[data-batch-delete]');
      if (del) { e.preventDefault(); deleteSelected(selectedIds()); return; }
      const tag = e.target.closest && e.target.closest('[data-batch-tag]');
      if (tag) { e.preventDefault(); tagSelected(selectedIds()); return; }

      const manage = e.target.closest && e.target.closest('[data-manage-course]');
      if (manage) {
        e.preventDefault();
        e.stopPropagation();
        openManager(manage.getAttribute('data-manage-course'));
        return;
      }
      const pin = e.target.closest && e.target.closest('[data-pin-course]');
      if (pin) {
        e.preventDefault();
        e.stopPropagation();
        togglePin(pin.getAttribute('data-pin-course'));
        return;
      }
      const card = e.target.closest && e.target.closest('[data-open-course]');
      if (card && !e.target.closest('a, button, input, select, textarea')) {
        const id = card.getAttribute('data-open-course');
        if (shelfState.multi) {
          const cb = card.querySelector('[data-cc-check]');
          if (cb) cb.checked = !cb.checked;
          if (shelfState.selected.has(id)) shelfState.selected.delete(id);
          else shelfState.selected.add(id);
          card.classList.toggle('is-selected', shelfState.selected.has(id));
          refreshBatchCount();
          return;
        }
        location.hash = '#/course/' + encodeURIComponent(id);
      }
    });

    root.addEventListener('change', function (e) {
      const sizeSel = e.target.closest && e.target.closest('[data-page-size]');
      if (sizeSel) {
        const n = Number(sizeSel.value);
        shelfState.pageSize = n === 0 ? 0 : ([6, 12, 24].indexOf(n) >= 0 ? n : 12);
        shelfState.page = 1;
        store.saveSettings({ shelfPageSize: shelfState.pageSize }).catch(function () { });
        paintBody();
        return;
      }
      const cb = e.target.closest && e.target.closest('[data-cc-check]');
      if (!cb) return;
      const id = cb.getAttribute('data-cc-check');
      if (cb.checked) shelfState.selected.add(id); else shelfState.selected.delete(id);
      const card = cb.closest('.course-card');
      if (card) card.classList.toggle('is-selected', cb.checked);
      refreshBatchCount();
    });

    root.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const card = e.target.closest && e.target.closest('[data-open-course]');
      if (!card || e.target !== card) return;
      e.preventDefault();
      location.hash = '#/course/' + encodeURIComponent(card.getAttribute('data-open-course'));
    });

    // 上传课程异步补书封：不阻塞渲染，每门课只尝试一次
    setTimeout(function () {
      if (!MLS.cover || !MLS.cover.ensureUploadCover) return;
      rows.forEach(function (r) {
        if (r.c.kind === 'builtin' || r.c.cover) return;
        if (r.c.coverChecked) return;
        const doc = r.docs && r.docs[0];
        try { MLS.cover.ensureUploadCover(r.c, doc && doc.id); } catch (e) { /* 静默 */ }
      });
    }, 120);

    if (restoreShelfFocus && qInput) {
      qInput.focus();
      try {
        const n = qInput.value.length;
        qInput.setSelectionRange(n, n);
      } catch (e) { /* 忽略 */ }
    }
    restoreShelfFocus = false;
  }

  /* ---------------- 页面 ---------------- */

  function tipHtml() {
    const tip = TIPS[Math.floor(Date.now() / 86400000) % TIPS.length];
    return '<aside class="home-tip">' +
      '<span class="tag blue">' + ui.icon('sparkles') + '学习小贴士</span>' +
      '<p>' + esc(tip) + '</p>' +
    '</aside>';
  }

  window.Pages = window.Pages || {};

  window.Pages.home = async function () {
    const wasFocus = !!(document.activeElement && document.activeElement.id === 'shelf-q');
    const data = await loadData();
    if (MLS.timetable) {
      try {
        const [today, next, countdowns] = await Promise.all([
          MLS.timetable.todayList(), MLS.timetable.nextClass(), MLS.timetable.upcomingCountdowns(3)
        ]);
        data.timetable = { today: today || [], next: next || null, countdowns: countdowns || [] };
      } catch (e) { data.timetable = { today: [], next: null, countdowns: [] }; }
    }
    data.homeRows = recentRows(data.rows);
    lastData = data;
    restoreShelfFocus = wasFocus;
    shelfState.view = data.settings.shelfView === 'list' ? 'list' : 'grid';
    shelfState.pageSize = pageSizeOf(data.settings);
    let guide = '';
    try {
      if (localStorage.getItem('mls:guideSeen') !== '1') {
        guide = '<div class="guide-banner" id="guide-banner"><b>第一次来？</b><span>花两分钟看一遍使用指南，知道课怎么导入、怎么问汐、怎么复习。</span><a href="#/guide">查看使用指南 →</a><button type="button" class="gb-dismiss" id="guide-dismiss" aria-label="关闭提示">×</button></div>';
      }
    } catch (e) { /* 隐私模式忽略 */ }
    return guide + bentoHtml(data) +
      shelfSectionHtml(data.homeRows, { compact: true }) +
      tipHtml();
  };

  window.Pages.home.mounted = function () {
    if (!lastData) return;
    const dismiss = document.getElementById('guide-dismiss');
    if (dismiss) dismiss.onclick = function () {
      try { localStorage.setItem('mls:guideSeen', '1'); } catch (e) { }
      const b = document.getElementById('guide-banner');
      if (b) b.remove();
    };
    /* 立绘/问候语：点击换一句；折叠开关本地记忆 */
    const say = document.querySelector('.hello-say');
    const art = document.querySelector('.hello-art');
    if (say) {
      const lines = [say.textContent, '今天想先攻克哪一节？', '累了就做 5 道小题找找手感。', '记得把错题本里的旧账清一清。', '学完一节，回来看看掌握度变化。'];
      let hi = 0;
      const next = () => { hi = (hi + 1) % lines.length; say.textContent = lines[hi]; };
      say.onclick = next;
      if (art) { art.onclick = next; art.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); next(); } }; }
      say.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); next(); } };
    }
    const fold = document.getElementById('hello-fold');
    if (fold && art) {
      fold.onclick = () => {
        const hidden = art.classList.toggle('is-folded');
        const label = hidden ? '展开立绘' : '收起立绘';
        fold.classList.toggle('is-folded', hidden);
        fold.setAttribute('aria-label', label);
        fold.title = label;
        try { localStorage.setItem('mls:mascotFolded', hidden ? '1' : '0'); } catch (e) { }
      };
    }
    mountShelf(lastData.homeRows || lastData.rows, { full: false });
    if (MLS.weather && MLS.weather.get) {
      /* 天气只更新固定宽度槽位里的文字：空状态用 is-empty 隐藏内容但保留宽度，避免首屏跳动 */
      const paintWeather = text => {
        const el = document.getElementById('hg-weather');
        if (!el) return;
        if (!text) { el.classList.add('is-empty'); el.textContent = '天气 —'; return; }
        el.classList.remove('is-empty');
        el.textContent = text;
      };
      if (MLS.weather.lastText) paintWeather(MLS.weather.lastText);
      MLS.weather.get().then(w => {
        if (!w) return;
        paintWeather(w.text);
        const el = document.getElementById('hg-weather');
        if (el) el.title = '根据当前网络 IP 估算 · ' + (w.city || '');
      }).catch(() => { });
    }
  };

  window.Pages.shelf = async function () {
    const wasFocus = !!(document.activeElement && document.activeElement.id === 'shelf-q');
    const data = await loadData();
    lastData = data;
    restoreShelfFocus = wasFocus;
    shelfState.view = data.settings.shelfView === 'list' ? 'list' : 'grid';
    shelfState.pageSize = pageSizeOf(data.settings);
    const days = Number(data.streak.days) || 0;
    return '<div class="page-head shelf-page-head">' +
        '<div><h1>我的课程</h1>' +
          '<div class="sub">管理全部课程的学科、排序与星标置顶。</div></div>' +
        '<div class="shelf-head-import"><a class="hs-btn hs-btn-md hs-btn-primary" href="#/upload">' + ui.icon('plus') + '导入新课件</a></div>' +
      '</div>' +
      '<div class="shelf-stats">' +
        '<div class="shelf-stat"><b>' + data.rows.length + '</b><span>课程</span></div>' +
        '<div class="shelf-stat"><b>' + data.totalKp + '</b><span>知识点</span></div>' +
        '<div class="shelf-stat"><b>' + data.totalMastered + '</b><span>已掌握</span></div>' +
        '<div class="shelf-stat"><b>' + days + '</b><span>连续打卡</span></div>' +
      '</div>' +
      shelfSectionHtml(data.rows, { heading: false, full: true, totalKp: data.totalKp });
  };

  window.Pages.shelf.mounted = function () {
    if (!lastData) return;
    mountShelf(lastData.rows, { full: true });
  };
})();
