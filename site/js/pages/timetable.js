/* pages/timetable.js —— 智能课程表与考试倒计时页面（#/timetable）
   PC：周一至周日手账网格周视图；手机：今日时间轴日视图（按钮 / 左右滑动切换）。
   数据全部走 MLS.timetable（meta: timetable / countdowns / timetableConfig），
   文件导入只在本机解析，不上传服务器。 */
(function () {
  const MLS = window.MLS;
  const { esc } = MLS.util;
  const ui = MLS.ui;
  const store = MLS.store;
  const tt = MLS.timetable;

  const state = {
    weekOffset: 0,
    mobileDay: 0,
    schedule: [],
    countdowns: [],
    config: {},
    courses: [],
    courseById: {},
    continueInfo: null,
    swipedAt: 0
  };

  function asArray(v) { return Array.isArray(v) ? v : []; }
  function wrapDay(n) { return ((Number(n) - 1 + 7) % 7) + 1; }
  function sortByTime(a, b) {
    return tt.timeToMin(a.startTime) - tt.timeToMin(b.startTime) ||
      tt.timeToMin(a.endTime) - tt.timeToMin(b.endTime) ||
      String(a.courseName).localeCompare(String(b.courseName), 'zh');
  }
  function fmtDateKey(key) {
    const d = tt.parseDateKey(key);
    return d ? (d.getMonth() + 1) + '月' + d.getDate() + '日' : String(key || '');
  }
  function fmtRange(startKey, endKey) {
    const a = tt.parseDateKey(startKey);
    const b = tt.parseDateKey(endKey);
    if (!a || !b) return String(startKey || '') + ' - ' + String(endKey || '');
    if (a.getMonth() === b.getMonth()) {
      return (a.getMonth() + 1) + '月' + a.getDate() + '日 - ' + b.getDate() + '日';
    }
    return fmtDateKey(startKey) + ' - ' + fmtDateKey(endKey);
  }
  function courseTitle(id) {
    const c = state.courseById[id];
    return c ? String(c.title || '') : '';
  }
  function linkedHref(item) {
    const id = item && item.linkedCourseId;
    if (!id || !state.courseById[id]) return '';
    const cont = state.continueInfo;
    if (cont && cont.courseId === id && cont.kpId) return '#/kp/' + encodeURIComponent(cont.kpId);
    return '#/course/' + encodeURIComponent(id);
  }
  function weeksToInput(weeks) {
    const list = tt.normWeeks(weeks);
    if (!list.length) return '';
    const parts = [];
    let start = list[0], prev = list[0];
    for (let i = 1; i <= list.length; i++) {
      const n = list[i];
      if (n === prev + 1) { prev = n; continue; }
      parts.push(start === prev ? String(start) : start + '-' + prev);
      start = n; prev = n;
    }
    return parts.join(',');
  }
  function dayOptions(selected) {
    return tt.DAY_NAMES.slice(1).map(function (name, i) {
      const v = i + 1;
      return '<option value="' + v + '"' + (v === Number(selected) ? ' selected' : '') + '>' + name + '</option>';
    }).join('');
  }
  function sectionOptions(selected) {
    return tt.DEFAULT_SECTIONS.map(function (s) {
      return '<option value="' + s.n + '"' + (s.n === Number(selected) ? ' selected' : '') + '>第 ' + s.n + ' 节 · ' + s.start + '</option>';
    }).join('');
  }
  function fieldHtml(label, inner, full) {
    return '<label class="tt-field' + (full ? ' is-full' : '') + '"><span class="tt-field-label">' + label + '</span>' + inner + '</label>';
  }
  function sortCountdowns(list) {
    return asArray(list).slice().sort(function (a, b) {
      if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
      const da = tt.parseDateKey(a.targetDate);
      const db = tt.parseDateKey(b.targetDate);
      return (da ? da.getTime() : Infinity) - (db ? db.getTime() : Infinity) || (a.createdAt || 0) - (b.createdAt || 0);
    });
  }
  function nextToday(list, now) {
    const nowMin = (now || new Date()).getHours() * 60 + (now || new Date()).getMinutes();
    return list.find(function (it) { return tt.timeToMin(it.startTime) > nowMin; }) || null;
  }

  /* ================= 视图 ================= */

  function pageHeadHtml(now, info, viewWeek, range, todayCourses, next, todayDow) {
    const current = viewWeek === info.week;
    const weekText = current ? ('第 ' + viewWeek + ' 周') : ('第 ' + viewWeek + ' 周 · 非本周');
    const summary = todayCourses.length
      ? ('今天 ' + todayCourses.length + ' 节课' + (next ? ' · 下一节 ' + next.startTime + ' ' + next.courseName : ' · 今日课程已全部开始'))
      : '今天没有课';
    return '<div class="tt-head">' +
      '<div class="page-head tt-page-head">' +
        '<div class="tt-head-main">' +
          '<div class="tt-eyebrow">' +
            '<button type="button" class="hs-btn hs-btn-sm hs-btn-soft tt-week-badge" data-act="config">' +
              ui.icon('clock') + weekText + ' · 学期设置' +
            '</button>' +
            '<span class="tt-today-chip">今天 · ' + fmtDateKey(tt.dateKey(now)) + ' ' + tt.DAY_NAMES[todayDow] + '</span>' +
            '<span class="tt-summary">' + esc(summary) + '</span>' +
          '</div>' +
          '<h1>课程表</h1>' +
          '<div class="sub">' + esc(fmtRange(range.start, range.end)) + ' · 点击课程卡片可编辑或打开关联课件；空白格子可排课，手机可左右滑动切换星期。</div>' +
        '</div>' +
        '<div class="tt-actions">' +
          '<div class="seg tt-week-switch" role="group" aria-label="周次切换">' +
            '<button type="button" data-week="-1">上周</button>' +
            '<button type="button" data-week="0"' + (state.weekOffset === 0 && info.week >= 1 ? ' class="on"' : '') + '>今天</button>' +
            '<button type="button" data-week="1">下周</button>' +
          '</div>' +
          '<button type="button" class="hs-btn hs-btn-md hs-btn-secondary" data-act="import">' + ui.icon('upload') + '导入</button>' +
          '<button type="button" class="hs-btn hs-btn-md hs-btn-secondary" data-act="cd-add">' + ui.icon('plus') + '添加倒计时</button>' +
          '<button type="button" class="hs-btn hs-btn-md hs-btn-primary" data-act="course-add">' + ui.icon('plus') + '新增课程</button>' +
        '</div>' +
      '</div>' +
    '</div>';
  }

  function countdownCardHtml(c) {
    const dl = tt.daysLeft(c.targetDate);
    const isWord = dl === 0;
    const big = dl == null ? '—' : dl === 0 ? '今天' : String(Math.abs(dl));
    let unit = '';
    if (dl != null && dl > 0) unit = '天';
    else if (dl != null && dl < 0) unit = '天前';
    const linked = c.linkedCourseId ? courseTitle(c.linkedCourseId) : '';
    return '<div class="tt-cd' + (c.pinned ? ' is-pinned' : '') + (dl != null && dl < 0 ? ' is-past' : '') + '">' +
      '<div class="tt-cd-main" data-cd-edit="' + esc(c.id) + '" role="button" tabindex="0" title="点击编辑倒计时">' +
        '<div class="tt-cd-days' + (isWord ? ' is-word' : '') + '"><b>' + esc(big) + '</b>' + (unit ? '<span>' + unit + '</span>' : '') + '</div>' +
        '<div class="tt-cd-info"><b>' + esc(c.title) + '</b><span>' + esc(fmtDateKey(c.targetDate)) + (linked ? ' · ' + esc(linked) : '') + '</span></div>' +
      '</div>' +
      '<div class="tt-cd-acts">' +
        '<button type="button" class="hs-btn hs-btn-sm hs-btn-ghost tt-mini-btn' + (c.pinned ? ' is-on' : '') + '" data-cd-pin="' + esc(c.id) + '" title="' + (c.pinned ? '取消置顶' : '置顶') + '" aria-label="' + (c.pinned ? '取消置顶' : '置顶') + '">' + ui.icon('pin') + '</button>' +
        '<button type="button" class="hs-btn hs-btn-sm hs-btn-ghost tt-mini-btn" data-cd-del="' + esc(c.id) + '" title="删除倒计时" aria-label="删除倒计时">' + ui.icon('trash') + '</button>' +
      '</div>' +
    '</div>';
  }

  function pinnedHtml() {
    const list = sortCountdowns(state.countdowns.filter(function (c) { return c.pinned; }));
    if (!list.length) return '';
    return '<section class="tt-pinned" aria-label="置顶倒计时">' +
      '<div class="tt-pinned-head">' + ui.icon('pin') + '<b>置顶倒计时</b><span class="mini">同时出现在主页提醒里</span></div>' +
      '<div class="tt-pinned-row">' + list.map(countdownCardHtml).join('') + '</div>' +
    '</section>';
  }

  function emptyScheduleHtml() {
    return '<section class="tt-empty">' +
      '<div class="tt-empty-icon">' + ui.icon('clock') + '</div>' +
      '<h2>还没有课程表</h2>' +
      '<p>把教务系统导出的 <b>.ics</b> 日历、<b>.csv</b> 或 <b>.xlsx</b> 表格导入进来，也可以先手动排一节课。所有解析都在本机完成，文件不会上传。</p>' +
      '<div class="row tt-empty-actions">' +
        '<button type="button" class="hs-btn hs-btn-md hs-btn-primary" data-act="import-ics">' + ui.icon('upload') + '导入 .ics</button>' +
        '<button type="button" class="hs-btn hs-btn-md hs-btn-secondary" data-act="import-xlsx">' + ui.icon('grid') + '导入 Excel</button>' +
        '<button type="button" class="hs-btn hs-btn-md hs-btn-secondary" data-act="import-csv">' + ui.icon('list') + '导入 .csv</button>' +
        '<button type="button" class="hs-btn hs-btn-md hs-btn-soft" data-act="course-add">' + ui.icon('plus') + '手动新增课程</button>' +
        '<button type="button" class="hs-btn hs-btn-md hs-btn-ghost" data-act="ocr">' + ui.icon('sparkles') + '截图识别 · 即将支持</button>' +
      '</div>' +
      '<p class="mini tt-empty-note">小提示：关联「我的课程」后，课程卡片上会出现「打开课件」，主页也能显示下一节课。</p>' +
    '</section>';
  }

  function courseBlockHtml(it, viewWeek) {
    const active = tt.matchesWeek(it, viewWeek);
    const slim = it.endSection === it.startSection;
    const href = linkedHref(it);
    const weekText = tt.weeksLabel(it.weeks);
    const hoverTitle = it.courseName + ' · ' + tt.DAY_NAMES[it.dayOfWeek] +
      ' 第' + it.startSection + (it.endSection !== it.startSection ? '-' + it.endSection : '') + '节 ' +
      it.startTime + '-' + it.endTime + (it.teacher ? ' · ' + it.teacher : '') +
      (it.location ? ' · ' + it.location : '') + ' · ' + weekText +
      (it.note ? ' · ' + it.note : '');
    return '<div class="tt-course tt-tone-' + esc(it.colorToken) + (active ? '' : ' is-dim') + (slim ? ' is-slim' : '') + '"' +
      ' style="grid-row:' + it.startSection + ' / ' + (it.endSection + 1) + '"' +
      ' data-course="' + esc(it.id) + '" role="button" tabindex="0" title="' + esc(hoverTitle) + '">' +
      '<div class="tt-course-name">' + esc(it.courseName) + '</div>' +
      '<div class="tt-course-meta">' + esc(it.startTime) + '–' + esc(it.endTime) + '</div>' +
      (!slim && it.location ? '<div class="tt-course-meta tt-course-loc">' + ui.icon('pin') + '<span>' + esc(it.location) + '</span></div>' : '') +
      (!slim ? '<div class="tt-course-foot"><span>' + esc(weekText) + '</span>' +
        (href ? '<a class="tt-course-open" href="' + esc(href) + '" data-stop-course="1">打开课件</a>' : '') + '</div>' : '') +
      (slim && href ? '<a class="tt-course-open tt-course-open-mini" href="' + esc(href) + '" data-stop-course="1" title="打开课件" aria-label="打开课件">' + ui.icon('book-open') + '</a>' : '') +
    '</div>';
  }

  function weekPanelHtml(viewWeek, currentWeek, todayDow) {
    const range = tt.weekRange(viewWeek, state.config);
    const dates = [];
    for (let d = 1; d <= 7; d++) dates.push(tt.addDays(tt.parseDateKey(range.start), d - 1));
    const isCurrent = viewWeek === currentWeek;
    const activeCount = state.schedule.filter(function (it) { return tt.matchesWeek(it, viewWeek); }).length;
    const header = '<div class="tt-week-head">' +
      '<div class="tt-time-head">节次</div>' +
      tt.DAY_NAMES.slice(1).map(function (name, i) {
        const day = i + 1;
        const date = dates[i];
        const isToday = isCurrent && day === todayDow;
        return '<div class="tt-day-head' + (isToday ? ' is-today' : '') + '">' +
          '<span class="tt-dow">' + name + (isToday ? '<em class="tt-today-mark">今天</em>' : '') + '</span>' +
          '<span class="tt-date">' + (date.getMonth() + 1) + '/' + date.getDate() + '</span>' +
        '</div>';
      }).join('') +
    '</div>';
    const body = '<div class="tt-week-grid">' +
      '<div class="tt-time-col">' + tt.DEFAULT_SECTIONS.map(function (s) {
        return '<div class="tt-time-cell" style="grid-row:' + s.n + '"><b>' + s.n + '</b><span>' + s.start + '</span></div>';
      }).join('') + '</div>' +
      dates.map(function (date, i) {
        const day = i + 1;
        const isToday = isCurrent && day === todayDow;
        const list = state.schedule.filter(function (it) { return it.dayOfWeek === day; }).sort(sortByTime);
        return '<div class="tt-day-col' + (isToday ? ' is-today' : '') + '" data-day="' + day + '">' +
          tt.DEFAULT_SECTIONS.map(function (s) {
            return '<button type="button" class="tt-slot" style="grid-row:' + s.n + '" data-day="' + day + '" data-section="' + s.n + '" aria-label="' + tt.DAY_NAMES[day] + '第' + s.n + '节，添加课程"></button>';
          }).join('') +
          list.map(function (it) { return courseBlockHtml(it, viewWeek); }).join('') +
        '</div>';
      }).join('') +
    '</div>';
    return '<section class="tt-week-panel' + (isCurrent ? ' is-current' : '') + '">' +
      '<div class="tt-week-bar">' +
        '<div class="tt-week-title">' +
          '<b>第 ' + viewWeek + ' 周</b>' +
          '<span>' + esc(fmtRange(range.start, range.end)) + '</span>' +
          (isCurrent ? '<span class="tag gold tt-week-tag">本周</span>' : '<span class="tag sub tt-week-tag">非本周</span>') +
          '<span class="mini">共 ' + activeCount + ' 节安排</span>' +
        '</div>' +
        '<button type="button" class="hs-btn hs-btn-sm hs-btn-ghost" data-act="config">' + ui.icon('settings') + '学期设置</button>' +
      '</div>' +
      (activeCount ? '' : '<div class="tt-week-note">这一周还没有排课。可以切换周次，或点击空白格子添加。</div>') +
      header + body +
      '<div class="tt-week-legend"><span>课程颜色</span>' +
        tt.COLOR_TOKENS.map(function (t) {
          return '<span class="tt-legend-item"><i class="tt-legend-dot tt-tone-' + t + '"></i>' + tt.COLOR_LABELS[t] + '</span>';
        }).join('') +
        '<span class="mini">非本周课程会淡化显示</span>' +
      '</div>' +
    '</section>';
  }

  function timelineItemHtml(it, viewWeek) {
    const active = tt.matchesWeek(it, viewWeek);
    const href = linkedHref(it);
    const weekText = tt.weeksLabel(it.weeks);
    const sectionText = '第' + it.startSection + (it.endSection !== it.startSection ? '-' + it.endSection : '') + '节';
    return '<div class="tt-tl tt-tone-' + esc(it.colorToken) + (active ? '' : ' is-dim') + '" data-course="' + esc(it.id) + '" role="button" tabindex="0">' +
      '<div class="tt-tl-time"><b>' + esc(it.startTime) + '</b><span>' + esc(it.endTime) + '</span></div>' +
      '<div class="tt-tl-body">' +
        '<div class="tt-tl-name">' + esc(it.courseName) + '</div>' +
        '<div class="tt-tl-meta">' + esc(sectionText) +
          (it.location ? ' · ' + esc(it.location) : '') +
          (it.teacher ? ' · ' + esc(it.teacher) : '') +
        '</div>' +
        '<div class="tt-tl-tags"><span class="tt-pill">' + esc(weekText) + '</span>' +
          (href ? '<a class="tt-tl-open" href="' + esc(href) + '" data-stop-course="1">打开课件</a>' : '') +
        '</div>' +
      '</div>' +
      '<span class="tt-tl-arrow">' + ui.icon('chevron-right') + '</span>' +
    '</div>';
  }

  function mobileDayHtml(now, viewWeek, currentWeek, todayDow) {
    const sel = state.mobileDay || todayDow;
    const range = tt.weekRange(viewWeek, state.config);
    const selDate = tt.addDays(tt.parseDateKey(range.start), sel - 1);
    const todayList = state.schedule
      .filter(function (it) { return it.dayOfWeek === todayDow && tt.matchesWeek(it, currentWeek); })
      .sort(sortByTime);
    const next = nextToday(todayList, now);
    const selList = state.schedule
      .filter(function (it) { return it.dayOfWeek === sel; })
      .sort(sortByTime);
    const activeSel = selList.filter(function (it) { return tt.matchesWeek(it, viewWeek); });
    const todayChips = todayList.map(function (it) {
      return '<span class="tt-m-today-item">' + esc(it.startTime) + ' ' + esc(it.courseName) + '</span>';
    }).join('');
    const nextHref = next ? linkedHref(next) : '';
    return '<div class="tt-mobile">' +
      '<section class="tt-m-today">' +
        '<div class="tt-m-today-top">' +
          '<span class="tt-m-kicker">今天 · ' + fmtDateKey(tt.dateKey(now)) + ' ' + tt.DAY_NAMES[todayDow] + '</span>' +
          '<span class="tag ' + (todayList.length ? 'blue' : 'sub') + '">' + todayList.length + ' 节课</span>' +
        '</div>' +
        (todayChips
          ? '<div class="tt-m-today-list">' + todayChips + '</div>'
          : '<p class="tt-m-empty">今天没有课，适合整理错题、背单词或提前预习。</p>') +
        (next
          ? '<div class="tt-m-next">' +
              '<div class="tt-m-next-info"><span class="tt-m-next-label">下一节</span>' +
                '<b>' + esc(next.courseName) + '</b>' +
                '<span>' + esc(next.startTime) + '–' + esc(next.endTime) + (next.location ? ' · ' + esc(next.location) : '') + '</span>' +
              '</div>' +
              (nextHref ? '<a class="hs-btn hs-btn-sm hs-btn-soft" href="' + esc(nextHref) + '">打开课件</a>' : '') +
            '</div>'
          : '<div class="tt-m-next is-empty"><span class="tt-m-next-label">下一节</span><span>今天没有待开始的课程，安心自习吧。</span></div>') +
      '</section>' +
      '<div class="tt-m-daybar">' +
        '<button type="button" class="hs-btn hs-btn-sm hs-btn-ghost tt-m-arrow" data-mday-step="-1" aria-label="前一天">' + ui.icon('chevron-left') + '</button>' +
        '<div class="tt-m-daytabs">' +
          tt.DAY_NAMES.slice(1).map(function (name, i) {
            const day = i + 1;
            const date = tt.addDays(tt.parseDateKey(range.start), i);
            const isToday = viewWeek === currentWeek && day === todayDow;
            return '<button type="button" class="hs-btn hs-btn-sm hs-btn-ghost tt-m-daytab' +
              (sel === day ? ' is-on' : '') + (isToday ? ' is-today' : '') + '" data-mday="' + day + '" aria-label="' + name + '">' +
              '<b>' + tt.DAY_SHORT[day] + '</b><span>' + date.getDate() + '</span></button>';
          }).join('') +
        '</div>' +
        '<button type="button" class="hs-btn hs-btn-sm hs-btn-ghost tt-m-arrow" data-mday-step="1" aria-label="后一天">' + ui.icon('chevron-right') + '</button>' +
      '</div>' +
      '<section class="tt-m-dayview">' +
        '<div class="tt-m-day-head">' +
          '<b>' + tt.DAY_NAMES[sel] + '</b>' +
          '<span>' + fmtDateKey(tt.dateKey(selDate)) + '</span>' +
          '<span class="mini">' + activeSel.length + ' 节课</span>' +
        '</div>' +
        ((!activeSel.length && selList.length) ? '<div class="tt-week-note">这些课程不在本周，已淡化显示。</div>' : '') +
        '<div class="tt-timeline" id="tt-m-timeline">' +
          (selList.length
            ? selList.map(function (it) { return timelineItemHtml(it, viewWeek); }).join('')
            : '<div class="tt-tl-empty">' + ui.icon('sparkles') +
                '<p>' + tt.DAY_NAMES[sel] + '还没有课</p>' +
                '<button type="button" class="hs-btn hs-btn-sm hs-btn-soft" data-act="course-add" data-day="' + sel + '" data-section="1">' + ui.icon('plus') + '给' + tt.DAY_NAMES[sel] + '加一节课</button>' +
              '</div>') +
        '</div>' +
        '<div class="tt-m-hint">左右滑动切换星期，点击课程可编辑</div>' +
      '</section>' +
    '</div>';
  }

  function countdownBoardHtml() {
    const list = sortCountdowns(state.countdowns);
    return '<section class="tt-card tt-board">' +
      '<div class="tt-board-head">' +
        '<div><h2>考试与 DDL 倒计时</h2><div class="mini">置顶项会出现在页面顶部；主页可直接读取最近倒计时。</div></div>' +
        '<button type="button" class="hs-btn hs-btn-sm hs-btn-soft" data-act="cd-add">' + ui.icon('plus') + '添加倒计时</button>' +
      '</div>' +
      (list.length
        ? '<div class="tt-cd-board">' + list.map(countdownCardHtml).join('') + '</div>'
        : '<div class="tt-board-empty">' + ui.icon('clock') +
            '<p>还没有倒计时。把期中、期末、四六级或 DDL 加进来，主页会一起提醒。</p>' +
            '<button type="button" class="hs-btn hs-btn-sm hs-btn-soft" data-act="cd-add">' + ui.icon('plus') + '添加第一个倒计时</button>' +
          '</div>') +
    '</section>';
  }

  function renderPage() {
    const now = new Date();
    const info = tt.weekInfo(now, state.config);
    const currentWeek = info.week;
    const viewWeek = Math.max(1, currentWeek + (Number(state.weekOffset) || 0));
    const range = tt.weekRange(viewWeek, state.config);
    const todayDow = tt.isoDow(now);
    const todayCourses = state.schedule
      .filter(function (it) { return it.dayOfWeek === todayDow && tt.matchesWeek(it, currentWeek); })
      .sort(sortByTime);
    const next = nextToday(todayCourses, now);
    return '<div class="tt-page">' +
      pageHeadHtml(now, info, viewWeek, range, todayCourses, next, todayDow) +
      pinnedHtml() +
      '<div class="tt-layout">' +
        '<div class="tt-main">' +
          (state.schedule.length
            ? weekPanelHtml(viewWeek, currentWeek, todayDow) + mobileDayHtml(now, viewWeek, currentWeek, todayDow)
            : emptyScheduleHtml()) +
        '</div>' +
        '<aside class="tt-side">' +
          countdownBoardHtml() +
        '</aside>' +
      '</div>' +
    '</div>';
  }

  /* ================= 刷新 / 导入 ================= */

  async function refreshPage() {
    try {
      if (MLS.app && MLS.app.render) await MLS.app.render();
      else location.reload();
    } catch (e) {
      location.reload();
    }
  }

  function pickFile(accept) {
    return new Promise(function (resolve) {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = accept;
      input.style.position = 'fixed';
      input.style.left = '-9999px';
      input.style.top = '0';
      input.onchange = function () {
        const f = input.files && input.files[0];
        input.remove();
        resolve(f || null);
      };
      document.body.appendChild(input);
      input.click();
    });
  }

  async function readTextSmart(file) {
    const buf = await MLS.util.readAsArrayBuffer(file);
    let text = '';
    try { text = new TextDecoder('utf-8', { fatal: false }).decode(buf); } catch (e) { text = ''; }
    if (!text || text.indexOf('\uFFFD') >= 0) {
      try {
        const alt = new TextDecoder('gb18030').decode(buf);
        if (alt && (text.indexOf('\uFFFD') >= 0 || !text)) text = alt;
      } catch (e) { /* 浏览器不支持 gb18030 时保留 utf-8 结果 */ }
    }
    return String(text || '').replace(/^\uFEFF/, '');
  }

  async function loadXLSX() {
    if (window.XLSX) return window.XLSX;
    await new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'vendor/xlsx.full.min.js';
      s.onload = resolve;
      s.onerror = () => reject(new Error('Excel 解析组件加载失败，请检查 vendor/xlsx.full.min.js'));
      document.body.appendChild(s);
    });
    if (!window.XLSX) throw new Error('Excel 解析组件不可用');
    return window.XLSX;
  }

  async function importFile(kind) {
    const accept = kind === 'ics' ? '.ics,text/calendar'
      : kind === 'xlsx' ? '.xlsx,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel'
      : '.csv,.txt,text/csv';
    const file = await pickFile(accept);
    if (!file) return;
    try {
      let result;
      if (kind === 'xlsx') {
        const XLSX = await loadXLSX();
        const buf = await MLS.util.readAsArrayBuffer(file);
        const wb = XLSX.read(buf, { type: 'array', cellDates: false });
        const sheet = wb.Sheets[wb.SheetNames[0]];
        if (!sheet) throw new Error('Excel 里没有工作表');
        const csv = XLSX.utils.sheet_to_csv(sheet, { FS: ',', RS: '\n', blankrows: false });
        result = await tt.parseCSV(csv);
      } else {
        const text = await readTextSmart(file);
        result = kind === 'ics' ? await tt.parseICS(text) : await tt.parseCSV(text);
      }
      showImportPreview(kind, result, file.name);
    } catch (e) {
      ui.noticeBox('读取失败：' + esc(e && e.message || String(e)) + '<br><span class="mini">请确认文件没有损坏，或换一个文件再试。</span>');
    }
  }

  function showImportPreview(kind, result, fileName) {
    const items = asArray(result && result.items);
    const skipped = Number(result && result.skipped) || 0;
    if (!items.length) {
      ui.noticeBox('没有解析到可用的课程。<br><span class="mini">共读取 ' + (Number(result && result.total) || 0) +
        ' 条，跳过 ' + skipped + ' 条。请确认文件包含课程名与星期/时间；也可以试试另一种格式。</span>');
      return;
    }
    const preview = items.slice(0, 8).map(function (it) {
      return '<li><b>' + esc(it.courseName) + '</b><span>' + tt.DAY_NAMES[it.dayOfWeek] +
        ' · 第' + it.startSection + (it.endSection !== it.startSection ? '-' + it.endSection : '') + '节' +
        ' · ' + esc(it.startTime) + '–' + esc(it.endTime) +
        ' · ' + esc(tt.weeksLabel(it.weeks)) +
        (it.location ? ' · ' + esc(it.location) : '') + '</span></li>';
    }).join('');
    const suggestion = result.usedSuggestedSemesterStart && result.semesterStartSuggestion
      ? '<p class="mini">已按最早一节课推算开学周：' + esc(fmtDateKey(result.semesterStartSuggestion)) + '，导入后可在「学期设置」里微调。</p>'
      : '';
    const html = '<div class="tt-form tt-import-wrap">' +
      '<div class="tt-form-head"><h3>导入预览</h3>' +
        '<p class="mini">从 <b>' + esc(fileName || '文件') + '</b> 解析到 <b>' + items.length + '</b> 条排课' +
        (skipped ? '，跳过 <b>' + skipped + '</b> 条无法识别的记录' : '') + '。</p></div>' +
      suggestion +
      '<ul class="tt-import-preview">' + preview + '</ul>' +
      (items.length > 8 ? '<p class="mini">还有 ' + (items.length - 8) + ' 条未展开显示。</p>' : '') +
      '<div class="tt-form-actions">' +
        '<span class="spacer"></span>' +
        '<button type="button" class="hs-btn hs-btn-md hs-btn-secondary" id="ttip-cancel">取消</button>' +
        '<button type="button" class="hs-btn hs-btn-md hs-btn-primary" id="ttip-ok">导入 ' + items.length + ' 条</button>' +
      '</div>' +
    '</div>';
    ui.modal(html, { hideClose: true });
    const cancel = document.getElementById('ttip-cancel');
    if (cancel) cancel.onclick = ui.hideModal;
    const ok = document.getElementById('ttip-ok');
    if (ok) {
      ok.onclick = async function () {
        try {
          const existing = state.schedule.slice();
          const merged = tt.mergeSchedule(existing, items);
          const added = Math.max(0, merged.length - existing.length);
          state.schedule = await tt.saveSchedule(merged);
          if (result.semesterStartSuggestion && !state.config.semesterStart) {
            state.config = await tt.saveConfig({
              semesterStart: result.semesterStartSuggestion,
              totalWeeks: state.config.totalWeeks
            });
          }
          ui.hideModal();
          ui.toast(
            added > 0
              ? '已导入 ' + added + ' 条排课' + (skipped ? '，跳过 ' + skipped + ' 条' : '')
              : '没有新增课程（可能已经在课表里了）',
            added > 0 ? 'ok' : ''
          );
          refreshPage();
        } catch (e) {
          ui.toast('导入失败：' + (e && e.message || e), 'bad');
        }
      };
    }
  }

  function openImportDialog() {
    const html = '<div class="tt-form tt-import-wrap">' +
      '<div class="tt-form-head"><h3>导入课程表</h3>' +
        '<p class="mini">支持教务系统导出的 .ics 日历和 .csv 表格。文件只在本机解析，不会上传。导入下学期课表前，建议先在「学期设置」里调整开学日。</p></div>' +
      '<div class="tt-import-options">' +
        '<button type="button" class="hs-btn hs-btn-lg hs-btn-secondary tt-import-opt" data-import="ics">' +
          ui.icon('file') + '<span class="tt-import-text"><b>导入 .ics 日历</b>' +
          '<small>识别 VEVENT 的课程名、教室、上下课时间与 WEEKLY RRULE（单双周 / COUNT / UNTIL）</small></span>' +
        '</button>' +
        '<button type="button" class="hs-btn hs-btn-lg hs-btn-secondary tt-import-opt" data-import="xlsx">' +
          ui.icon('grid') + '<span class="tt-import-text"><b>导入 Excel（.xlsx / .xls）</b>' +
          '<small>读取第一个工作表，表头与 CSV 相同：课程名 / 星期 / 节次 / 教室 / 老师 / 周次</small></span>' +
        '</button>' +
        '<button type="button" class="hs-btn hs-btn-lg hs-btn-secondary tt-import-opt" data-import="csv">' +
          ui.icon('list') + '<span class="tt-import-text"><b>导入 .csv 表格</b>' +
          '<small>支持「课程名 / 星期 / 节次 / 教室 / 老师 / 周次」表头，也支持普通逗号分隔</small></span>' +
        '</button>' +
        '<button type="button" class="hs-btn hs-btn-lg hs-btn-secondary tt-import-opt is-disabled" data-import="ocr">' +
          ui.icon('sparkles') + '<span class="tt-import-text"><b>截图识别课表 <em class="tag gold">即将支持</em></b>' +
          '<small>先用 .ics / .csv 导入更稳；识图能力就绪后会接在这里</small></span>' +
        '</button>' +
      '</div>' +
      '<div class="tt-form-actions"><span class="spacer"></span>' +
        '<button type="button" class="hs-btn hs-btn-md hs-btn-secondary" id="tti-cancel">取消</button>' +
      '</div>' +
    '</div>';
    ui.modal(html, { hideClose: true });
    const cancel = document.getElementById('tti-cancel');
    if (cancel) cancel.onclick = ui.hideModal;
    Array.prototype.slice.call(document.querySelectorAll('[data-import]')).forEach(function (btn) {
      btn.onclick = function () {
        const kind = btn.dataset.import;
        if (kind === 'ocr') {
          ui.toast('截图识课表即将支持，请先用 .ics / .csv 导入');
          return;
        }
        ui.hideModal();
        importFile(kind);
      };
    });
  }

  /* ================= 课程编辑 ================= */

  function openCourseEditor(id, prefill) {
    const existing = id ? state.schedule.find(function (x) { return x.id === id; }) : null;
    if (id && !existing) {
      ui.toast('课程不存在，可能已被删除', 'bad');
      return;
    }
    const startSection = (prefill && prefill.startSection) || 1;
    const base = existing || tt.normalizeItem({
      courseName: '',
      dayOfWeek: (prefill && prefill.dayOfWeek) || tt.isoDow(new Date()),
      startSection: startSection,
      endSection: startSection,
      startTime: '',
      endTime: '',
      weeks: [],
      colorToken: 'note'
    });
    const totalWeeks = state.config.totalWeeks || tt.DEFAULT_TOTAL_WEEKS;
    const weeksValue = base.weeks.length ? weeksToInput(base.weeks) : '';
    let pickedColor = base.colorToken;
    const courseOptions = state.courses.length
      ? '<option value="">不关联</option>' + state.courses.map(function (c) {
          return '<option value="' + esc(c.id) + '"' + (c.id === base.linkedCourseId ? ' selected' : '') + '>' + esc(c.title || '未命名课程') + '</option>';
        }).join('')
      : '<option value="">还没有课程，可先去导入课件</option>';
    const colorBtns = tt.COLOR_TOKENS.map(function (t) {
      return '<button type="button" class="hs-btn hs-btn-sm ' + (t === base.colorToken ? 'hs-btn-soft is-on' : 'hs-btn-secondary') +
        ' tt-color-btn tt-tone-' + t + '" data-color="' + t + '"><span class="tt-color-dot"></span>' + tt.COLOR_LABELS[t] + '</button>';
    }).join('');
    const html = '<div class="tt-form">' +
      '<div class="tt-form-head"><h3>' + (existing ? '编辑课程' : '新增课程') + '</h3>' +
        '<p class="mini">' + (existing ? '修改后保存即可，点课程卡片可再次打开这里。' : '点空白格子新增会自动带上星期与节次；关联课件后可在卡片上一键打开。') + '</p></div>' +
      '<div class="tt-form-grid">' +
        fieldHtml('课程名 *', '<input id="ttf-name" type="text" maxlength="60" placeholder="例如 高等数学（上）" value="' + esc(base.courseName) + '">', true) +
        fieldHtml('任课老师', '<input id="ttf-teacher" type="text" maxlength="40" placeholder="选填" value="' + esc(base.teacher) + '">') +
        fieldHtml('教室 / 地点', '<input id="ttf-location" type="text" maxlength="60" placeholder="例如 教A-302" value="' + esc(base.location) + '">') +
        fieldHtml('星期', '<select id="ttf-day">' + dayOptions(base.dayOfWeek) + '</select>') +
        fieldHtml('开始节次', '<select id="ttf-sec-start">' + sectionOptions(base.startSection) + '</select>') +
        fieldHtml('结束节次', '<select id="ttf-sec-end">' + sectionOptions(base.endSection) + '</select>') +
        fieldHtml('开始时间', '<input id="ttf-start" type="time" value="' + esc(base.startTime) + '">') +
        fieldHtml('结束时间', '<input id="ttf-end" type="time" value="' + esc(base.endTime) + '">') +
      '</div>' +
      '<div class="tt-field"><span class="tt-field-label">上课周次</span>' +
        '<input id="ttf-weeks" type="text" maxlength="120" placeholder="留空 = 每周；也可写 1-16、1,3,5-12、1-16单周" value="' + esc(weeksValue) + '">' +
        '<div class="tt-week-quick">' +
          '<button type="button" class="hs-btn hs-btn-sm hs-btn-ghost" data-weeks="">每周</button>' +
          '<button type="button" class="hs-btn hs-btn-sm hs-btn-ghost" data-weeks="1-' + totalWeeks + '单周">单周</button>' +
          '<button type="button" class="hs-btn hs-btn-sm hs-btn-ghost" data-weeks="2-' + totalWeeks + '双周">双周</button>' +
          '<button type="button" class="hs-btn hs-btn-sm hs-btn-ghost" data-weeks="1-16">1-16 周</button>' +
        '</div>' +
        '<small class="mini">当前学期共 ' + totalWeeks + ' 周，可在页面「学期设置」里调整。</small>' +
      '</div>' +
      '<div class="tt-field"><span class="tt-field-label">课程颜色</span><div class="tt-color-row">' + colorBtns + '</div></div>' +
      '<div class="tt-form-grid">' +
        fieldHtml('关联我的课程', '<select id="ttf-link">' + courseOptions + '</select>', true) +
      '</div>' +
      '<div class="tt-field"><span class="tt-field-label">备注</span>' +
        '<textarea id="ttf-note" rows="2" maxlength="300" placeholder="选填，例如：带计算器、第 8 周交作业">' + esc(base.note) + '</textarea>' +
      '</div>' +
      '<div class="tt-form-actions">' +
        (existing ? '<button type="button" class="hs-btn hs-btn-md hs-btn-danger" id="ttf-delete">删除</button>' : '') +
        '<span class="spacer"></span>' +
        '<button type="button" class="hs-btn hs-btn-md hs-btn-secondary" id="ttf-cancel">取消</button>' +
        '<button type="button" class="hs-btn hs-btn-md hs-btn-primary" id="ttf-save">' + (existing ? '保存修改' : '保存课程') + '</button>' +
      '</div>' +
    '</div>';
    ui.modal(html, { hideClose: true });

    const nameEl = document.getElementById('ttf-name');
    const teacherEl = document.getElementById('ttf-teacher');
    const locationEl = document.getElementById('ttf-location');
    const dayEl = document.getElementById('ttf-day');
    const secStartEl = document.getElementById('ttf-sec-start');
    const secEndEl = document.getElementById('ttf-sec-end');
    const startTimeEl = document.getElementById('ttf-start');
    const endTimeEl = document.getElementById('ttf-end');
    const weeksEl = document.getElementById('ttf-weeks');
    const linkEl = document.getElementById('ttf-link');
    const noteEl = document.getElementById('ttf-note');

    function syncTimesFromSections() {
      let s = Number(secStartEl.value) || 1;
      let e = Number(secEndEl.value) || s;
      if (e < s) { e = s; secEndEl.value = String(e); }
      const a = tt.DEFAULT_SECTIONS[s - 1];
      const b = tt.DEFAULT_SECTIONS[e - 1];
      if (a) startTimeEl.value = a.start;
      if (b) endTimeEl.value = b.end;
    }
    if (secStartEl) secStartEl.onchange = function () { syncTimesFromSections(); };
    if (secEndEl) secEndEl.onchange = function () { syncTimesFromSections(); };
    function syncSectionsFromTimes() {
      const d = tt.deriveSections(startTimeEl.value, endTimeEl.value);
      secStartEl.value = String(d.startSection);
      secEndEl.value = String(d.endSection);
    }
    if (startTimeEl) startTimeEl.onchange = syncSectionsFromTimes;
    if (endTimeEl) endTimeEl.onchange = syncSectionsFromTimes;

    Array.prototype.slice.call(document.querySelectorAll('[data-weeks]')).forEach(function (btn) {
      btn.onclick = function () { if (weeksEl) weeksEl.value = btn.dataset.weeks || ''; };
    });
    Array.prototype.slice.call(document.querySelectorAll('.tt-color-btn')).forEach(function (btn) {
      btn.onclick = function () {
        pickedColor = btn.dataset.color || 'note';
        Array.prototype.slice.call(document.querySelectorAll('.tt-color-btn')).forEach(function (x) {
          const on = x === btn;
          x.classList.toggle('is-on', on);
          x.classList.toggle('hs-btn-soft', on);
          x.classList.toggle('hs-btn-secondary', !on);
        });
      };
    });

    const cancel = document.getElementById('ttf-cancel');
    if (cancel) cancel.onclick = ui.hideModal;
    const save = document.getElementById('ttf-save');
    if (save) {
      save.onclick = async function () {
        const courseName = String(nameEl && nameEl.value || '').trim();
        if (!courseName) {
          ui.toast('请先填写课程名', 'bad');
          if (nameEl) nameEl.focus();
          return;
        }
        let startSec = Number(secStartEl && secStartEl.value) || 1;
        let endSec = Number(secEndEl && secEndEl.value) || startSec;
        if (endSec < startSec) endSec = startSec;
        const startTime = tt.normTime(startTimeEl && startTimeEl.value);
        const endTime = tt.normTime(endTimeEl && endTimeEl.value);
        if (!startTime || !endTime) {
          ui.toast('请填写开始与结束时间', 'bad');
          return;
        }
        if (tt.timeToMin(endTime) <= tt.timeToMin(startTime)) {
          ui.toast('结束时间需要晚于开始时间', 'bad');
          return;
        }
        const item = tt.normalizeItem({
          id: existing ? existing.id : undefined,
          courseName: courseName,
          teacher: String(teacherEl && teacherEl.value || '').trim(),
          location: String(locationEl && locationEl.value || '').trim(),
          dayOfWeek: Number(dayEl && dayEl.value) || 1,
          startSection: startSec,
          endSection: endSec,
          startTime: startTime,
          endTime: endTime,
          weeks: tt.parseWeeks(weeksEl && weeksEl.value, totalWeeks),
          colorToken: pickedColor,
          linkedCourseId: linkEl ? linkEl.value : '',
          note: String(noteEl && noteEl.value || '').trim()
        });
        const list = state.schedule.slice();
        const idx = list.findIndex(function (x) { return x.id === item.id; });
        if (idx >= 0) list[idx] = item;
        else list.push(item);
        try {
          state.schedule = await tt.saveSchedule(list);
          ui.hideModal();
          ui.toast(existing ? '课程已更新' : '课程已添加', 'ok');
          refreshPage();
        } catch (e) {
          ui.toast('保存失败：' + (e && e.message || e), 'bad');
        }
      };
    }
    const del = document.getElementById('ttf-delete');
    if (del) {
      del.onclick = async function () {
        const ok = await ui.confirmBox(
          '确定删除「' + esc(base.courseName) + '」这节课吗？<br><span class="mini">只删除这条排课，不会删除关联课件或知识点。</span>',
          { ok: '删除', cancel: '保留' }
        );
        if (!ok) return;
        try {
          state.schedule = await tt.saveSchedule(state.schedule.filter(function (x) { return x.id !== base.id; }));
          ui.hideModal();
          ui.toast('课程已删除');
          refreshPage();
        } catch (e) {
          ui.toast('删除失败：' + (e && e.message || e), 'bad');
        }
      };
    }
  }

  /* ================= 倒计时编辑 ================= */

  function openCountdownEditor(id) {
    const existing = id ? state.countdowns.find(function (x) { return x.id === id; }) : null;
    if (id && !existing) {
      ui.toast('倒计时不存在，可能已被删除', 'bad');
      return;
    }
    const target = existing ? existing.targetDate : tt.dateKey(tt.addDays(new Date(), 30));
    const linked = existing ? existing.linkedCourseId : '';
    const courseOptions = state.courses.length
      ? '<option value="">不关联</option>' + state.courses.map(function (c) {
          return '<option value="' + esc(c.id) + '"' + (c.id === linked ? ' selected' : '') + '>' + esc(c.title || '未命名课程') + '</option>';
        }).join('')
      : '<option value="">还没有课程</option>';
    const html = '<div class="tt-form tt-cd-form">' +
      '<div class="tt-form-head"><h3>' + (existing ? '编辑倒计时' : '添加倒计时') + '</h3>' +
        '<p class="mini">显示剩余天数；置顶后会出现在课程表页面顶部，主页也可以读取最近倒计时。</p></div>' +
      fieldHtml('标题 *', '<input id="ttc-title" type="text" maxlength="60" placeholder="例如 高等数学期中考试" value="' + esc(existing ? existing.title : '') + '">', true) +
      '<div class="tt-form-grid">' +
        fieldHtml('目标日期 *', '<input id="ttc-date" type="date" value="' + esc(target) + '">') +
        fieldHtml('关联我的课程', '<select id="ttc-link">' + courseOptions + '</select>') +
      '</div>' +
      '<label class="tt-check"><input type="checkbox" id="ttc-pin"' + (existing && existing.pinned ? ' checked' : '') + '> 置顶显示在页面顶部</label>' +
      '<div class="tt-form-actions">' +
        (existing ? '<button type="button" class="hs-btn hs-btn-md hs-btn-danger" id="ttc-delete">删除</button>' : '') +
        '<span class="spacer"></span>' +
        '<button type="button" class="hs-btn hs-btn-md hs-btn-secondary" id="ttc-cancel">取消</button>' +
        '<button type="button" class="hs-btn hs-btn-md hs-btn-primary" id="ttc-save">' + (existing ? '保存修改' : '添加倒计时') + '</button>' +
      '</div>' +
    '</div>';
    ui.modal(html, { hideClose: true });

    const titleEl = document.getElementById('ttc-title');
    const dateEl = document.getElementById('ttc-date');
    const linkEl = document.getElementById('ttc-link');
    const pinEl = document.getElementById('ttc-pin');
    const cancel = document.getElementById('ttc-cancel');
    if (cancel) cancel.onclick = ui.hideModal;
    const save = document.getElementById('ttc-save');
    if (save) {
      save.onclick = async function () {
        const title = String(titleEl && titleEl.value || '').trim();
        const targetDate = String(dateEl && dateEl.value || '').trim();
        if (!title) { ui.toast('请先填写倒计时标题', 'bad'); if (titleEl) titleEl.focus(); return; }
        if (!tt.parseDateKey(targetDate)) { ui.toast('请选择目标日期', 'bad'); return; }
        const item = {
          id: existing ? existing.id : undefined,
          title: title,
          targetDate: targetDate,
          linkedCourseId: linkEl ? linkEl.value : '',
          pinned: !!(pinEl && pinEl.checked),
          createdAt: existing ? existing.createdAt : Date.now()
        };
        const list = state.countdowns.slice();
        const idx = existing ? list.findIndex(function (x) { return x.id === existing.id; }) : -1;
        if (idx >= 0) list[idx] = item;
        else list.push(item);
        try {
          state.countdowns = await tt.saveCountdowns(list);
          ui.hideModal();
          ui.toast(existing ? '倒计时已更新' : '倒计时已添加', 'ok');
          refreshPage();
        } catch (e) {
          ui.toast('保存失败：' + (e && e.message || e), 'bad');
        }
      };
    }
    const del = document.getElementById('ttc-delete');
    if (del) {
      del.onclick = async function () {
        const ok = await ui.confirmBox('确定删除倒计时「' + esc(existing.title) + '」吗？', { ok: '删除', cancel: '保留' });
        if (!ok) return;
        try {
          state.countdowns = await tt.saveCountdowns(state.countdowns.filter(function (x) { return x.id !== existing.id; }));
          ui.hideModal();
          ui.toast('倒计时已删除');
          refreshPage();
        } catch (e) {
          ui.toast('删除失败：' + (e && e.message || e), 'bad');
        }
      };
    }
  }

  async function togglePin(id) {
    const list = state.countdowns.map(function (c) {
      return c.id === id ? Object.assign({}, c, { pinned: !c.pinned }) : c;
    });
    try {
      state.countdowns = await tt.saveCountdowns(list);
      const hit = state.countdowns.find(function (c) { return c.id === id; });
      ui.toast(hit && hit.pinned ? '已置顶倒计时' : '已取消置顶');
      refreshPage();
    } catch (e) {
      ui.toast('置顶保存失败：' + (e && e.message || e), 'bad');
    }
  }

  async function deleteCountdown(id) {
    const hit = state.countdowns.find(function (c) { return c.id === id; });
    if (!hit) return;
    const ok = await ui.confirmBox('确定删除倒计时「' + esc(hit.title) + '」吗？', { ok: '删除', cancel: '保留' });
    if (!ok) return;
    try {
      state.countdowns = await tt.saveCountdowns(state.countdowns.filter(function (c) { return c.id !== id; }));
      ui.toast('倒计时已删除');
      refreshPage();
    } catch (e) {
      ui.toast('删除失败：' + (e && e.message || e), 'bad');
    }
  }

  /* ================= 学期设置 ================= */

  async function openConfigDialog() {
    const info = tt.weekInfo(new Date(), state.config);
    const startValue = state.config.semesterStart || info.semesterStart;
    const html = '<div class="tt-form">' +
      '<div class="tt-form-head"><h3>学期设置</h3>' +
        '<p class="mini">开学日用于判断当前第几周、过滤「今天」的课程，以及上周 / 下周的定位。</p></div>' +
      '<div class="tt-form-grid">' +
        fieldHtml('开学第一周周一', '<input id="ttcfg-start" type="date" value="' + esc(startValue) + '">') +
        fieldHtml('学期总周数', '<input id="ttcfg-weeks" type="number" min="1" max="' + tt.MAX_WEEKS + '" value="' + esc(state.config.totalWeeks || tt.DEFAULT_TOTAL_WEEKS) + '">') +
      '</div>' +
      '<p class="mini">当前推算：第 ' + info.week + ' 周（' + esc(fmtRange(info.start, info.end)) + '）。留空或恢复默认则按秋季 9 月 / 春季 2 月自动推算。</p>' +
      '<div class="tt-form-actions">' +
        '<button type="button" class="hs-btn hs-btn-md hs-btn-ghost" id="ttcfg-reset">恢复默认推算</button>' +
        '<span class="spacer"></span>' +
        '<button type="button" class="hs-btn hs-btn-md hs-btn-secondary" id="ttcfg-cancel">取消</button>' +
        '<button type="button" class="hs-btn hs-btn-md hs-btn-primary" id="ttcfg-save">保存</button>' +
      '</div>' +
    '</div>';
    ui.modal(html, { hideClose: true });
    const cancel = document.getElementById('ttcfg-cancel');
    if (cancel) cancel.onclick = ui.hideModal;
    const reset = document.getElementById('ttcfg-reset');
    if (reset) {
      reset.onclick = async function () {
        try {
          state.config = await tt.saveConfig({ semesterStart: '', totalWeeks: state.config.totalWeeks });
          ui.hideModal();
          ui.toast('已恢复自动推算学期周次');
          refreshPage();
        } catch (e) {
          ui.toast('保存失败：' + (e && e.message || e), 'bad');
        }
      };
    }
    const save = document.getElementById('ttcfg-save');
    if (save) {
      save.onclick = async function () {
        const startVal = String(document.getElementById('ttcfg-start').value || '').trim();
        const weeksVal = document.getElementById('ttcfg-weeks').value;
        try {
          state.config = await tt.saveConfig({ semesterStart: startVal, totalWeeks: weeksVal });
          ui.hideModal();
          ui.toast('学期设置已保存', 'ok');
          refreshPage();
        } catch (e) {
          ui.toast('保存失败：' + (e && e.message || e), 'bad');
        }
      };
    }
  }

  /* ================= 事件 ================= */

  async function handlePageClick(e) {
    try {
      if (e.target.closest('[data-stop-course]')) return;

      const act = e.target.closest('[data-act]');
      if (act) {
        e.preventDefault();
        const name = act.dataset.act;
        if (name === 'config') return openConfigDialog();
        if (name === 'import') return openImportDialog();
        if (name === 'import-ics') return importFile('ics');
        if (name === 'import-xlsx') return importFile('xlsx');
        if (name === 'import-csv') return importFile('csv');
        if (name === 'ocr') { ui.toast('截图识课表即将支持，请先用 .ics / .csv 导入'); return; }
        if (name === 'cd-add') return openCountdownEditor(null);
        if (name === 'course-add') {
          return openCourseEditor(null, {
            dayOfWeek: Number(act.dataset.day) || tt.isoDow(new Date()),
            startSection: Number(act.dataset.section) || 1
          });
        }
        return;
      }

      const week = e.target.closest('[data-week]');
      if (week) {
        e.preventDefault();
        const delta = Number(week.dataset.week) || 0;
        const baseWeek = Math.max(1, tt.weekInfo(new Date(), state.config).week);
        const targetWeek = Math.max(1, baseWeek + (delta === 0 ? 0 : state.weekOffset + delta));
        state.weekOffset = targetWeek - baseWeek;
        if (delta === 0) state.mobileDay = tt.isoDow(new Date());
        await refreshPage();
        return;
      }

      const md = e.target.closest('[data-mday]');
      if (md) {
        e.preventDefault();
        state.mobileDay = wrapDay(Number(md.dataset.mday) || 1);
        await refreshPage();
        return;
      }
      const mdStep = e.target.closest('[data-mday-step]');
      if (mdStep) {
        e.preventDefault();
        state.mobileDay = wrapDay((state.mobileDay || tt.isoDow(new Date())) + (Number(mdStep.dataset.mdayStep) || 0));
        await refreshPage();
        return;
      }

      const pin = e.target.closest('[data-cd-pin]');
      if (pin) {
        e.preventDefault();
        return await togglePin(pin.dataset.cdPin);
      }
      const cdDel = e.target.closest('[data-cd-del]');
      if (cdDel) {
        e.preventDefault();
        return await deleteCountdown(cdDel.dataset.cdDel);
      }
      const cdEdit = e.target.closest('[data-cd-edit]');
      if (cdEdit) {
        e.preventDefault();
        return openCountdownEditor(cdEdit.dataset.cdEdit);
      }

      const course = e.target.closest('[data-course]');
      if (course) {
        if (Date.now() - state.swipedAt < 350) return;
        e.preventDefault();
        return openCourseEditor(course.dataset.course);
      }

      const slot = e.target.closest('.tt-slot');
      if (slot) {
        e.preventDefault();
        return openCourseEditor(null, {
          dayOfWeek: Number(slot.dataset.day) || 1,
          startSection: Number(slot.dataset.section) || 1
        });
      }
    } catch (err) {
      ui.toast('操作失败：' + (err && err.message || err), 'bad');
    }
  }

  function handlePageKeydown(e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const course = e.target.closest('[data-course]');
    const cd = e.target.closest('[data-cd-edit]');
    if (!course && !cd) return;
    e.preventDefault();
    if (course) openCourseEditor(course.dataset.course);
    else openCountdownEditor(cd.dataset.cdEdit);
  }

  function bindSwipe() {
    const timeline = document.getElementById('tt-m-timeline');
    if (!timeline) return;
    let sx = 0, sy = 0, tracking = false;
    timeline.addEventListener('touchstart', function (e) {
      const t = e.touches && e.touches[0];
      if (!t) return;
      sx = t.clientX; sy = t.clientY; tracking = true;
    }, { passive: true });
    timeline.addEventListener('touchend', function (e) {
      if (!tracking) return;
      tracking = false;
      const t = e.changedTouches && e.changedTouches[0];
      if (!t) return;
      const dx = t.clientX - sx;
      const dy = t.clientY - sy;
      if (Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(dy) * 1.3) return;
      state.swipedAt = Date.now();
      state.mobileDay = wrapDay((state.mobileDay || tt.isoDow(new Date())) + (dx < 0 ? 1 : -1));
      refreshPage();
    }, { passive: true });
  }

  /* ================= 页面入口 ================= */

  window.Pages = window.Pages || {};

  window.Pages.timetable = async function () {
    const data = await Promise.all([
      tt.loadSchedule(),
      tt.loadCountdowns(),
      tt.loadConfig(),
      store.courses().catch(function () { return []; }),
      store.getMeta('continue', null).catch(function () { return null; })
    ]);
    state.schedule = asArray(data[0]);
    state.countdowns = asArray(data[1]);
    state.config = data[2] || {};
    state.courses = asArray(data[3]).filter(function (c) { return c && c.id; }).sort(function (a, b) {
      return String(a.title || '').localeCompare(String(b.title || ''), 'zh');
    });
    state.courseById = {};
    state.courses.forEach(function (c) { state.courseById[c.id] = c; });
    state.continueInfo = data[4] || null;
    if (!state.mobileDay || state.mobileDay < 1 || state.mobileDay > 7) state.mobileDay = tt.isoDow(new Date());
    const baseWeek = Math.max(1, tt.weekInfo(new Date(), state.config).week);
    const viewWeek = Math.max(1, baseWeek + (Number(state.weekOffset) || 0));
    state.weekOffset = viewWeek - baseWeek;
    return renderPage();
  };

  window.Pages.timetable.mounted = function () {
    const page = document.querySelector('.tt-page');
    if (!page) return;
    page.addEventListener('click', handlePageClick);
    page.addEventListener('keydown', handlePageKeydown);
    bindSwipe();
  };
})();
