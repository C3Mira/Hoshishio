/* pages/profile.js —— 「我的」个人中心：伴学手账、学习数据、成就与快捷入口
   设置与偏好已拆分到独立的 #/settings 页面。 */
(function () {
  const MLS = window.MLS;
  const { esc } = MLS.util;
  const ui = MLS.ui, store = MLS.store, ai = MLS.ai;
  const statsKit = MLS.statsKit;
  let lastData = null;
  let chartCleanup = null;

  const LEVEL = ['还没练过', '刚起步', '在进步', '比较熟练', '掌握得不错'];

  function greeting() {
    const h = new Date().getHours();
    if (h >= 5 && h < 11) return '早上好';
    if (h >= 11 && h < 13) return '中午好';
    if (h >= 13 && h < 18) return '下午好';
    if (h >= 18 && h < 23) return '晚上好';
    return '夜深了';
  }

  function avatarHtml(profile) {
    const a = profile && profile.avatar;
    if (a) return '<img alt="" src="' + esc(a) + '">';
    const n = String((profile && profile.nickname) || '').trim();
    return n ? esc(n.slice(0, 1)) : ui.icon('user');
  }

  async function load() {
    const [statsData, cont, settings] = await Promise.all([
      statsKit && statsKit.gather ? statsKit.gather() : Promise.resolve(null),
      store.getMeta('continue', null),
      store.settings()
    ]);
    const st = statsData || {};
    const profile = st.profile || {};
    const kps = st.kps || [];
    const courses = st.courses || [];
    const attempts = st.attempts || [];
    const mastery = st.mastery || [];
    const masteryBy = {};
    mastery.forEach(m => { if (m && m.kpId) masteryBy[m.kpId] = m; });
    const totalKp = kps.length;
    const mastered = Number(st.masteredCount) || 0;
    const todayCount = Number(st.todayCount) || 0;
    const today = {
      attempts: todayCount,
      minutes: Number(st.todayMinutes) || 0,
      due: Number(st.dueTotal) || 0,
      goal: Number(settings && settings.dailyGoal) || 10
    };
    today.goalPct = Math.min(100, Math.round(today.attempts / today.goal * 100));
    const streak = {
      days: Number(st.streak) || 0,
      activeToday: todayCount > 0,
      todayCount: todayCount,
      totalDays: Number(st.totalDays) || 0
    };
    /* 学情统一最近 7 天口径：热力、KPI、趋势、诊断都从这里取数 */
    const days7 = st.days7 || (st.days14 || []).slice(-7);
    const weekAttempts = st.weekAttempts != null ? Number(st.weekAttempts) || 0 : days7.reduce((s, x) => s + (Number(x.n) || 0), 0);
    const weekCorrect = st.weekCorrect != null ? Number(st.weekCorrect) || 0 : days7.reduce((s, x) => s + (Number(x.c) || 0), 0);
    const recentAcc = st.weekAccuracy != null ? Number(st.weekAccuracy) : (weekAttempts ? weekCorrect / weekAttempts : null);
    const week = {
      attempts: weekAttempts,
      correct: weekCorrect,
      acc: recentAcc,
      studyDays: st.weekStudyDays != null ? Number(st.weekStudyDays) || 0 : days7.filter(x => (Number(x.n) || 0) > 0).length,
      kpCount: Number(st.weekKpCount) || 0
    };
    const heat = days7.map(x => ({ d: x.d, n: Number(x.n) || 0 }));
    const openWrongs = Number(st.openWrongs) || 0;
    const due = today.due;

    let contKp = cont && cont.kpId ? kps.find(k => k.id === cont.kpId) : null;
    let contCourse = contKp ? (courses || []).find(c => c.id === contKp.courseId) : null;
    if (!contKp) {
      const ordered = (courses || []).slice().sort((a, b) => (a.kind === 'builtin' ? -1 : 1) - (b.kind === 'builtin' ? -1 : 1));
      for (const c of ordered) {
        const list = (kps || []).filter(k => k.courseId === c.id).sort((a, b) => (a.order || 0) - (b.order || 0));
        const k = list.find(k => ((masteryBy[k.id] || {}).level || 0) < 3);
        if (k) { contKp = k; contCourse = c; break; }
      }
    }
    let contPct = 0;
    if (contCourse) {
      const list = (kps || []).filter(k => k.courseId === contCourse.id);
      const done = list.filter(k => ((masteryBy[k.id] || {}).level || 0) >= 3).length;
      contPct = list.length ? Math.round(done / list.length * 100) : 0;
    }

    let nextClass = null, countdowns = [];
    if (MLS.timetable) {
      try {
        const [nc, cds] = await Promise.all([MLS.timetable.nextClass(), MLS.timetable.upcomingCountdowns(2)]);
        nextClass = nc || null;
        countdowns = cds || [];
      } catch (e) { nextClass = null; countdowns = []; }
    }
    const keyReady = !!(ai.state && ai.state.available && (ai.state.byok || ai.state.serverEnabled));
    return {
      profile: profile, streak: streak, today: today,
      totalKp, mastered, attempts: attempts.length, recentAcc, recentN: weekAttempts, week,
      due, openWrongs, badges: st.badges || { list: [], achieved: 0, total: 0 },
      heat, contKp, contCourse, contPct, settings, keyReady, nextClass, countdowns,
      stats: st
    };
  }

  function heatHtml(heat) {
    const max = Math.max(1, ...heat.map(d => Number(d.n) || 0));
    return '<div class="profile-heat" aria-label="近 7 天练习量">' +
      heat.map(d => {
        const n = Number(d.n) || 0;
        const h = n ? Math.max(8, Math.round(n / max * 100)) : 3;
        const label = d.d.slice(5).replace('-', '/');
        return '<span class="ph-col" title="' + esc(d.d + ' · ' + n + ' 题') + '">' +
          '<i style="height:' + h + '%"></i><em>' + esc(label) + '</em></span>';
      }).join('') +
    '</div>';
  }

  function badgeHtml(badges) {
    const list = (badges && badges.list) || [];
    return '<div class="profile-achievements-grid">' +
      list.map(b => '<div class="pa-badge' + (b.ok ? ' on' : '') + '" title="' + esc(b.desc) + '">' +
        '<span class="pa-ico">' + ui.icon(b.icon) + '</span>' +
        '<b>' + esc(b.name) + '</b>' +
        '<span class="pa-cond">' + esc(b.desc) + '</span>' +
        '<em>' + (b.ok ? '已点亮' : '未点亮') + '</em>' +
      '</div>').join('') +
    '</div>';
  }

  function contHtml(d) {
    if (!d.contKp || !d.contCourse) {
      return '<div class="profile-empty"><span class="tag">还没有学习记录</span>' +
        '<p>去「课程库」挑一门课开始吧。</p>' +
        '<a class="hs-btn hs-btn-md hs-btn-primary" href="#/shelf">去课程库</a></div>';
    }
    const cover = (MLS.cover && MLS.cover.forCourse) ? MLS.cover.forCourse(d.contCourse, { compact: true }) : '';
    return '<a class="profile-continue" href="#/kp/' + encodeURIComponent(d.contKp.id) + '">' +
      '<span class="pc-cover">' + cover + '</span>' +
      '<span class="pc-body">' +
        '<span class="pc-kicker">继续上次进度</span>' +
        '<b>' + esc(d.contKp.name || '未命名小节') + '</b>' +
        '<span class="pc-meta">' + esc(d.contCourse.title || '') + ' · 第 ' + (d.contKp.order || 1) + ' 节</span>' +
        '<span class="pc-progress"><span class="progress-track"><span class="progress-fill" style="width:' + d.contPct + '%"></span></span><em>' + d.contPct + '%</em></span>' +
      '</span>' +
      '<span class="hs-btn hs-btn-md hs-btn-soft">继续学习 →</span>' +
    '</a>';
  }

  function kpiTile(value, label, extra, icon, tone) {
    return '<div class="pf-kpi">' +
      '<span class="pf-kpi-ico ' + tone + '">' + ui.icon(icon) + '</span>' +
      '<span class="pf-kpi-body">' +
        '<b>' + value + '</b>' +
        '<span>' + label + '</span>' +
        '<em>' + esc(extra) + '</em>' +
      '</span>' +
    '</div>';
  }

  function kpiSection(d) {
    const days = Number(d.streak.days) || 0;
    const w = d.week || { attempts: 0, acc: null, studyDays: 0, kpCount: 0 };
    const acc = w.acc == null ? '—' : Math.round(w.acc * 100) + '%';
    const st = d.stats || {};
    const note = w.attempts
      ? '近 7 天 · ' + w.attempts + ' 题 · ' + w.studyDays + ' 天有练习'
      : '最近 7 天还没有练习';
    return '<section class="profile-card pf-kpi-card">' +
      '<div class="profile-card-head"><h2>学习轨迹</h2>' +
        '<span class="mini">' + note + '</span></div>' +
      '<div class="pf-kpis">' +
        kpiTile(w.attempts, '近 7 天练习', '今日 ' + (d.today.attempts || 0) + ' 题', 'target', 'tone-note') +
        kpiTile(acc, '近 7 天正确率', w.attempts ? '7 天 · ' + w.attempts + ' 题' : '暂无练习记录', 'chart', 'tone-gold') +
        kpiTile(w.studyDays, '近 7 天学习', '连续 ' + days + ' 天', 'calendar', 'tone-eng') +
        kpiTile(w.kpCount, '近 7 天知识点', '共练 ' + w.attempts + ' 题', 'brain', 'tone-math') +
      '</div>' +
      '<div class="pf-kpi-meta">' +
        '<span>累计掌握 <b>' + d.mastered + '</b> / ' + d.totalKp + '</span>' +
        '<span>错题斩杀 <b>' + (Number(st.killedWrongs) || 0) + '</b></span>' +
        '<span>单词卡 <b>' + ((st.cards || []).length) + '</b></span>' +
        '<span>累计 <b>' + (d.streak.totalDays || 0) + '</b> 天有练习</span>' +
      '</div>' +
    '</section>';
  }

  function taskTile(title, extra, href, icon, tone, action) {
    return '<a class="pf-task" href="' + href + '">' +
      '<span class="pf-task-ico ' + tone + '">' + ui.icon(icon) + '</span>' +
      '<span class="pf-task-body"><b>' + title + '</b><em>' + esc(extra) + '</em></span>' +
      '<span class="pf-task-go">' + action + ' →</span>' +
    '</a>';
  }

  function todayPanel(d) {
    const notes = [];
    if (d.nextClass) {
      notes.push('<a class="pf-day-note" href="#/timetable">' +
        '<span class="pf-note-ico">' + ui.icon('calendar') + '</span>' +
        '<span class="pf-note-body"><b>' + esc(d.nextClass.courseName || '下一节课') + '</b>' +
          '<em>' + esc((d.nextClass.startTime || '') + (d.nextClass.location ? ' · ' + d.nextClass.location : '')) + '</em></span>' +
        '<span class="pf-note-go">课表 →</span></a>');
    }
    const cd = d.countdowns && d.countdowns[0];
    if (cd) {
      notes.push('<a class="pf-day-note" href="#/timetable">' +
        '<span class="pf-note-ico is-gold">' + ui.icon('clock') + '</span>' +
        '<span class="pf-note-body"><b>距离「' + esc(cd.title) + '」还有 ' + (Number(cd.daysLeft) || 0) + ' 天</b>' +
          '<em>按自己的节奏推进，不用一次赶完</em></span>' +
        '<span class="pf-note-go">看课表 →</span></a>');
    }
    return '<section class="profile-card profile-today" aria-labelledby="pf-today-title">' +
      '<div class="pf-today-head">' +
        '<div class="pf-section-title">' +
          '<span class="pf-kicker">' + ui.icon('calendar') + '今日手账</span>' +
          '<h2 id="pf-today-title">今天的三件小事</h2>' +
        '</div>' +
        '<div class="pf-today-goal">' +
          '<span class="progress-track"><span class="progress-fill" style="width:' + d.today.goalPct + '%"></span></span>' +
          '<em>今日 <b>' + d.today.attempts + '</b> / ' + d.today.goal + ' 题</em>' +
        '</div>' +
      '</div>' +
      '<div class="pf-tasks">' +
        taskTile('抗遗忘复习', '到期 ' + d.due + ' 个知识点', '#/review', 'refresh', 'tone-note', '开启') +
        taskTile('错题斩杀', '待斩杀 ' + d.openWrongs + ' 道', '#/wrongs', 'target', 'tone-err', '查看') +
        taskTile('全真模拟', '组一套卷子保持手感', '#/exam', 'exam', 'tone-gold', '去考试') +
      '</div>' +
      (notes.length ? '<div class="pf-day-notes">' + notes.join('') + '</div>' : '') +
      '<div class="profile-quick pf-quick">' +
        '<a href="#/upload">' + ui.icon('upload') + '<span>导入课件</span></a>' +
        '<a href="#/shelf">' + ui.icon('book-open') + '<span>课程库</span></a>' +
        '<a href="#/profile?to=stats" data-pf-jump="stats">' + ui.icon('chart') + '<span>学情总览</span></a>' +
        '<a href="#/guide">' + ui.icon('book') + '<span>使用指南</span></a>' +
        '<a href="#/community">' + ui.icon('globe') + '<span>课程社区</span></a>' +
        '<a href="#/settings">' + ui.icon('settings') + '<span>设置与偏好</span></a>' +
      '</div>' +
    '</section>';
  }

  function studySection(d) {
    const st = d.stats || {};
    let charts = '';
    if (!st.empty && statsKit) {
      charts = (statsKit.radarCard(st) || '') + (statsKit.trendCard(st) || '');
    } else {
      charts = '<div class="profile-card pf-study-empty">' +
        '<span class="pf-empty-ico">' + ui.icon('sparkles') + '</span>' +
        '<div><b>还没有练习记录</b>' +
          '<p class="mini">完成第一组 5 道题后，这里会出现掌握雷达、7 天趋势与薄弱知识点。</p></div>' +
        '<a class="hs-btn hs-btn-md hs-btn-primary" href="#/shelf">' + ui.icon('play') + ' 去做第一组练习</a>' +
      '</div>';
    }
    return '<section class="profile-study st-page" id="profile-stats" aria-labelledby="pf-study-title">' +
      '<div class="pf-section-head">' +
        '<div class="pf-section-title">' +
          '<span class="pf-kicker">' + ui.icon('chart') + '学情</span>' +
          '<h2 id="pf-study-title">学习数据</h2>' +
          '<p class="mini">掌握度、正确率与最该补的地方，都汇总在手账里。</p>' +
        '</div>' +
        '<button type="button" class="hs-btn hs-btn-md hs-btn-secondary" id="export-report">' + ui.icon('file') + '导出学情报告</button>' +
      '</div>' +
      kpiSection(d) +
      charts +
    '</section>';
  }

  function weakSection(d) {
    const st = d.stats || {};
    if (!statsKit || st.empty) return '';
    return statsKit.weakCard(st, { limit: 5 }) || '';
  }

  function recentSection(d) {
    return '<section class="profile-card pf-recent">' +
      '<div class="profile-card-head"><h2>最近学习</h2><a href="#/shelf">全部课程</a></div>' +
      '<div class="pf-recent-grid">' +
        '<div class="pf-recent-continue">' + contHtml(d) + '</div>' +
        '<div class="pf-recent-heat">' +
          '<div class="profile-subhead"><b>近 7 天节奏</b><span>7 天 · 每天一点点</span></div>' +
          heatHtml(d.heat) +
        '</div>' +
      '</div>' +
    '</section>';
  }

  function tipSection() {
    return '<section class="profile-card profile-note-card pf-tip-wide">' +
      '<div class="profile-card-head"><h2>今日小贴士</h2></div>' +
      '<p class="profile-tip">' + esc(tipOfDay()) + '</p>' +
      '<a class="hs-btn hs-btn-md hs-btn-secondary profile-settings-link" href="#/settings">' + ui.icon('settings') + '打开设置与偏好<span class="mini">伴学引擎 / 主题 / 字体 / 备份</span></a>' +
    '</section>';
  }

  function pageHtml(d) {
    const p = d.profile || {};
    const nick = String(p.nickname || '').trim() || '同学';
    const days = Number(d.streak.days) || 0;
    const minutes = Number(d.today.minutes) || 0;
    const say = days >= 2
      ? '已连续学习 ' + days + ' 天。今天也一起把该做的事做完吧。'
      : (d.today.attempts ? '今天已经开了一个好头，保持节奏。' : '今天还没开始，先来 10 分钟吧。');
    const keyTag = d.keyReady
      ? '<span class="tag ok">密钥已就绪</span>'
      : '<span class="tag gold">待配置 API Key</span>';
    const diag = (statsKit && d.stats) ? statsKit.diagCard(d.stats) : '';

    return '<div class="profile-page">' +
      '<div class="page-head profile-head">' +
        '<div><h1>学园手账</h1><div class="sub">今日任务、学情数据与个人空间，都在这本手账里</div></div>' +
        '<div class="row">' +
          '<a class="hs-btn hs-btn-md hs-btn-secondary" href="#/settings">' + ui.icon('settings') + '设置与偏好</a>' +
          '<button type="button" class="hs-btn hs-btn-md hs-btn-primary" id="pf-edit">' + ui.icon('edit') + '编辑资料</button>' +
        '</div>' +
      '</div>' +

      '<section class="profile-hero">' +
        '<img class="profile-hero-art" src="img/shio-reading.webp" alt="汐·书页中的立绘">' +
        '<div class="profile-id">' +
          '<span class="profile-avatar" id="pf-avatar">' + avatarHtml(p) + '</span>' +
          '<div class="profile-id-body">' +
            '<span class="profile-kicker">' + ui.icon('sparkles') + '汐 · 伴学手账</span>' +
            '<h2 class="profile-name">' + esc(nick) + '</h2>' +
            '<div class="profile-badges">' +
              '<span class="tag gold">' + ui.icon('flame') + '连续 ' + days + ' 天</span>' +
              '<span class="tag blue">' + ui.icon('clock') + '今日 ' + minutes + ' 分钟</span>' +
              keyTag +
              '<a class="tag sub profile-jump" href="#/profile?to=stats" data-pf-jump="stats">' + ui.icon('chart') + '学情总览 ↓</a>' +
            '</div>' +
            '<p class="profile-say">' + esc(say) + '</p>' +
          '</div>' +
        '</div>' +
      '</section>' +

      todayPanel(d) +

      '<div class="profile-layout">' +
        '<div class="profile-main">' +
          studySection(d) +
        '</div>' +
        '<aside class="profile-side st-page">' +
          diag +
          '<section class="profile-card profile-achievements">' +
            '<div class="profile-card-head"><h2>成就图鉴</h2><span class="mini">' + (d.badges.achieved || 0) + ' / ' + (d.badges.total || 0) + '</span></div>' +
            badgeHtml(d.badges) +
          '</section>' +
        '</aside>' +
      '</div>' +
      '<div class="profile-wide st-page">' +
        weakSection(d) +
        recentSection(d) +
        tipSection() +
      '</div>' +
    '</div>';
  }

  const TIPS = [
    '先学 10 分钟，再决定要不要继续；开始比完美更重要。',
    '合上书，用自己的话讲一遍，讲得通才算真的懂。',
    '错题不必一次清空，先挑 3 道讲给自己听。',
    '卡住 3 分钟就先看提示，先推进，再复盘。',
    '每天 10 分钟，比周末突击 3 小时更稳。'
  ];
  function tipOfDay() { return TIPS[Math.floor(Date.now() / 86400000) % TIPS.length]; }

  function editModal(d) {
    const p = d.profile || {};
    const html = '<div class="profile-edit">' +
      '<h3>编辑资料</h3>' +
      '<div class="pe-top">' +
        '<span class="profile-avatar pe-avatar" id="pe-avatar">' + avatarHtml(p) + '</span>' +
        '<div class="pe-actions">' +
          '<input type="file" id="pe-file" accept="image/*" class="hidden">' +
          '<label for="pe-file" class="hs-btn hs-btn-sm hs-btn-secondary">' + ui.icon('user') + '更换头像</label>' +
          '<button type="button" class="hs-btn hs-btn-sm hs-btn-ghost" id="pe-clear">清除头像</button>' +
          '<div class="mini">头像会压缩到 240px 后保存在本机浏览器。</div>' +
        '</div>' +
      '</div>' +
      '<label class="ce-label" for="pe-nick">昵称</label>' +
      '<input id="pe-nick" type="text" maxlength="24" placeholder="怎么称呼你？" value="' + esc(p.nickname || '') + '">' +
      '<div class="ce-actions">' +
        '<button type="button" class="hs-btn hs-btn-secondary" id="pe-cancel">取消</button>' +
        '<button type="button" class="hs-btn hs-btn-primary" id="pe-save">保存</button>' +
      '</div>' +
    '</div>';
    ui.modal(html, { hideClose: true });
    const avatar = document.getElementById('pe-avatar');
    const refresh = prof => { if (avatar) avatar.innerHTML = avatarHtml(prof); };
    const save = async () => {
      const nickEl = document.getElementById('pe-nick');
      const profile = await store.saveProfile({ nickname: String(nickEl && nickEl.value || '').trim().slice(0, 24) });
      refresh(profile);
      MLS.app.paintProfile();
      ui.hideModal();
      ui.toast('资料已保存', 'ok');
      MLS.app.render();
    };
    const saveBtn = document.getElementById('pe-save');
    if (saveBtn) saveBtn.onclick = save;
    const cancel = document.getElementById('pe-cancel');
    if (cancel) cancel.onclick = () => ui.hideModal();
    const file = document.getElementById('pe-file');
    if (file) file.onchange = async e => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      try {
        const dataUrl = await MLS.util.compressImage(f, 240);
        const profile = await store.saveProfile({ avatar: dataUrl });
        refresh(profile);
        MLS.app.paintProfile();
        ui.toast('头像已更新', 'ok');
      } catch (err) {
        ui.noticeBox('头像处理失败：' + esc(err.message || String(err)));
      }
      e.target.value = '';
    };
    const clear = document.getElementById('pe-clear');
    if (clear) clear.onclick = async () => {
      const profile = await store.saveProfile({ avatar: '' });
      refresh(profile);
      MLS.app.paintProfile();
      ui.toast('已清除头像');
    };
    const nick = document.getElementById('pe-nick');
    if (nick) nick.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
  }

  function scrollToStudy(flash, instant) {
    const el = document.getElementById('profile-stats');
    if (!el) return;
    el.scrollIntoView({ behavior: instant ? 'auto' : 'smooth', block: 'start' });
    if (flash) {
      el.classList.remove('pf-flash');
      void el.offsetWidth;
      el.classList.add('pf-flash');
      setTimeout(() => el.classList.remove('pf-flash'), 1500);
    }
  }

  window.Pages = window.Pages || {};
  window.Pages.profile = async function () {
    const d = await load();
    lastData = d;
    return pageHtml(d);
  };
  window.Pages.profile.mounted = async function (id, r) {
    const d = lastData || await load();
    lastData = d;
    const edit = document.getElementById('pf-edit');
    if (edit) edit.onclick = () => editModal(d);
    const av = document.getElementById('pf-avatar');
    if (av) {
      av.style.cursor = 'pointer';
      av.title = '点击编辑资料';
      av.onclick = () => editModal(d);
    }

    /* 手账内跳转到学情区：不重新加载页面，只滚动定位 */
    document.querySelectorAll('[data-pf-jump="stats"]').forEach(a => {
      a.addEventListener('click', e => {
        if (!document.getElementById('profile-stats')) return;
        e.preventDefault();
        if (location.hash !== '#/profile') {
          try { history.replaceState(null, '', '#/profile'); } catch (err) { /* ignore */ }
        }
        scrollToStudy(true);
      });
    });

    if (chartCleanup) {
      try { chartCleanup(); } catch (e) { /* ignore */ }
      chartCleanup = null;
    }
    if (d.stats && statsKit && statsKit.mount) {
      chartCleanup = statsKit.mount(d.stats, { page: 'profile' });
    }

    const wantStats = !!(r && r.query && r.query.get && r.query.get('to') === 'stats');
    if (wantStats) {
      setTimeout(() => {
        try { history.replaceState(null, '', '#/profile'); } catch (err) { /* ignore */ }
        requestAnimationFrame(() => scrollToStudy(true, true));
      }, 160);
    }
  };
})();
