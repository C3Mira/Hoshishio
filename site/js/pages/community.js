/* pages/community.js —— 课程社区：列表 / 筛选 / 上传 / 下载 / 导入 / 举报
   只定义 window.Pages.community，不改 app.js；后端接口见 server/community.js。 */
(function () {
  const MLS = window.MLS = window.MLS || {};
  const { esc, debounce, timeAgo, bytes, uid } = MLS.util;
  const ui = MLS.ui, store = MLS.store;

  const SUBJECTS = ['数学', '英语', '专业课', '物理', '化学', '生物', '语文', '历史', '地理', '政治', '计算机', '其他'];
  const SUBJECT_TO_CODE = {
    数学: 'math', 英语: 'english', 专业课: 'major', 物理: 'physics', 化学: 'chemistry',
    生物: 'biology', 语文: 'chinese', 历史: 'history', 地理: 'geography', 政治: 'politics', 计算机: 'computer'
  };
  const REPORT_REASONS = ['垃圾广告', '侵权内容', '内容错误', '不适龄内容', '其他'];

  const state = {
    settings: null,
    stats: null,
    subjects: [],
    items: [],
    page: 1,
    pageSize: 12,
    total: 0,
    q: '',
    subject: '',
    kind: '',
    sort: 'newest',
    loading: false,
    file: null,
    packInfo: null,
    busy: false,
    reloadQueued: false
  };

  function ensureCss() {
    const href = 'css/community.css';
    if (document.querySelector('link[data-mls-page-css="community"]')) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.setAttribute('data-mls-page-css', 'community');
    document.head.appendChild(link);
  }
  ensureCss();

  async function api(path, opts) {
    opts = opts || {};
    const init = {
      method: opts.method || 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {}
    };
    if (opts.body !== undefined) {
      init.method = 'POST';
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }
    let res;
    try { res = await fetch(path, init); }
    catch (e) {
      const err = new Error('连不上后端服务，请先运行 node server/index.js');
      err.code = 'OFFLINE';
      throw err;
    }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (e) { /* 非 JSON 错误页 */ }
    if (!res.ok) {
      const err = new Error((data && data.error) || ('请求失败（HTTP ' + res.status + '）'));
      err.code = data && data.code;
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function richText(text) {
    const s = String(text || '');
    if (!s) return '';
    return MLS.tex && MLS.tex.richSafe ? MLS.tex.richSafe(s) : esc(s);
  }

  function safeFileName(title) {
    return (String(title || '课程包').replace(/[\\/:*?"<>|\r\n]+/g, '-').slice(0, 50) || '课程包') + '.study';
  }

  function subjectOptions(selected) {
    return SUBJECTS.map(s => '<option value="' + esc(s) + '"' + (s === selected ? ' selected' : '') + '>' + esc(s) + '</option>').join('');
  }

  function statValue(v) {
    const n = Number(v) || 0;
    return n > 999 ? (n / 1000).toFixed(1) + 'k' : String(n);
  }

  function heroStatsHtml(stats) {
    const s = stats || {};
    return '' +
      '<div class="cm-hero-stat"><b>' + statValue(s.approved) + '</b><span>已收录课程包</span></div>' +
      '<div class="cm-hero-stat"><b>' + statValue(s.downloads) + '</b><span>累计下载</span></div>' +
      '<div class="cm-hero-stat"><b>' + statValue(s.subjects) + '</b><span>覆盖学科</span></div>';
  }

  function skeletonHtml() {
    return Array.from({ length: 3 }).map(() =>
      '<div class="cm-card cm-skel" aria-hidden="true">' +
        '<span class="sk-line w40"></span><span class="sk-line w80"></span><span class="sk-line w60"></span>' +
        '<span class="sk-line w90"></span><span class="sk-line w30"></span>' +
      '</div>').join('');
  }

  function cardHtml(it) {
    const kindLabel = it.kind === 'quiz' ? '习题包' : '课程包';
    const kindTone = it.kind === 'quiz' ? 'purple' : 'blue';
    const meta = it.meta || {};
    const bits = [];
    if (meta.courses) bits.push(meta.courses + ' 门课程');
    if (meta.kps) bits.push(meta.kps + ' 个知识点');
    if (meta.questions) bits.push(meta.questions + ' 道习题');
    const desc = it.description
      ? '<div class="cm-desc">' + richText(it.description) + '</div>'
      : '<div class="cm-desc cm-muted">作者还没有填写简介。</div>';
    return '<article class="cm-card" data-id="' + esc(it.id) + '">' +
      '<div class="cm-card-head">' +
        '<span class="cm-kind ' + (it.kind === 'quiz' ? 'is-quiz' : '') + '">' + ui.icon(it.kind === 'quiz' ? 'exam' : 'book-open') + '</span>' +
        '<div class="cm-card-title">' +
          '<h3>' + esc(it.title) + '</h3>' +
          '<div class="cm-meta"><span class="tag ' + kindTone + '">' + kindLabel + '</span>' +
            '<span class="tag sub">' + esc(it.subject || '其他') + '</span>' +
            '<span class="cm-byline">' + esc(it.author || '匿名同学') + ' · ' + esc(timeAgo(it.createdAt)) + '</span>' +
          '</div>' +
        '</div>' +
      '</div>' +
      desc +
      '<div class="cm-card-foot">' +
        '<div class="cm-stats">' +
          '<span>' + esc(bits.join(' · ') || '课程包') + '</span>' +
          '<span>下载 ' + statValue(it.stats && it.stats.downloads) + '</span>' +
          '<span>' + esc(bytes(it.file && it.file.size)) + '</span>' +
        '</div>' +
        '<div class="cm-actions">' +
          '<button type="button" class="hs-btn hs-btn-md hs-btn-primary" data-cm-action="import">' + ui.icon('plus') + '导入学习</button>' +
          '<button type="button" class="hs-btn hs-btn-md hs-btn-secondary" data-cm-action="download">' + ui.icon('file') + '下载</button>' +
          '<details class="cm-more">' +
            '<summary class="hs-btn hs-btn-icon hs-btn-ghost" aria-label="更多操作" title="更多操作">⋯</summary>' +
            '<div class="cm-menu">' +
              '<button type="button" class="cm-menu-item" data-cm-action="report">' + ui.icon('shield') + '举报课程包</button>' +
            '</div>' +
          '</details>' +
        '</div>' +
      '</div>' +
    '</article>';
  }

  function errorPage(err) {
    const msg = err && err.message || '未知错误';
    return '<div class="cm-page">' +
      '<div class="page-head"><div><h1>课程社区</h1><div class="sub">同学们分享的课程与习题包</div></div></div>' +
      '<div class="card warn">' +
        '<h3>社区暂时打不开</h3>' +
        '<p class="mini">' + esc(msg) + '</p>' +
        '<div class="row" style="margin-top:12px">' +
          '<button type="button" class="hs-btn hs-btn-md hs-btn-primary" id="cm-retry">' + ui.icon('refresh') + '重试</button>' +
          '<a class="hs-btn hs-btn-md hs-btn-secondary" href="#/shelf">回我的课程</a>' +
        '</div>' +
      '</div>' +
    '</div>';
  }

  function pageHtml(settings, stats) {
    const uploadOn = !!(settings && settings.uploadEnabled);
    const notice = settings && settings.uploadNotice ? String(settings.uploadNotice) : '';
    const maxMB = settings && settings.maxUploadMB ? settings.maxUploadMB : 20;
    return '<div class="cm-page">' +
      '<div class="page-head">' +
        '<div><h1>课程社区</h1><div class="sub">同学分享的课程与习题包，上传经审核后公开。</div></div>' +
        '<div class="row cm-head-actions">' +
          '<a class="hs-btn hs-btn-md hs-btn-secondary" href="#/shelf">' + ui.icon('book-open') + '我的课程</a>' +
          '<button type="button" class="hs-btn hs-btn-md hs-btn-ghost" id="cm-refresh" aria-label="刷新">' + ui.icon('refresh') + '刷新</button>' +
        '</div>' +
      '</div>' +

      '<section class="cm-statbar" aria-label="社区概况">' +
        '<div class="cm-hero-side" id="cm-hero-stats">' + heroStatsHtml(stats) + '</div>' +
        '<button type="button" class="hs-btn hs-btn-md hs-btn-soft cm-upload-entry" id="cm-upload-jump">' + ui.icon('upload') + (uploadOn ? '上传课程包' : '查看上传规则') + '</button>' +
      '</section>' +

      (uploadOn ? '' : '<div class="card cm-banner">' + ui.icon('shield') +
        '<div><b>社区上传暂时关闭</b><p class="mini">' + esc(notice || '管理员关闭了上传入口，你仍然可以浏览和下载已通过的课程包。') + '</p></div></div>') +

      '<section class="card cm-toolbar">' +
        '<div class="cm-filter-row">' +
          '<div class="cm-search">' + ui.icon('search') +
            '<input type="search" id="cm-q" autocomplete="off" placeholder="搜索课程名、作者、标签" value="' + esc(state.q) + '">' +
          '</div>' +
          '<div class="seg" id="cm-kind-seg" role="tablist" aria-label="类型筛选">' +
            '<button type="button" data-kind=""' + (!state.kind ? ' class="on"' : '') + '>全部</button>' +
            '<button type="button" data-kind="course"' + (state.kind === 'course' ? ' class="on"' : '') + '>课程包</button>' +
            '<button type="button" data-kind="quiz"' + (state.kind === 'quiz' ? ' class="on"' : '') + '>习题包</button>' +
          '</div>' +
          '<select id="cm-sort" aria-label="排序">' +
            '<option value="newest"' + (state.sort === 'newest' ? ' selected' : '') + '>最新发布</option>' +
            '<option value="downloads"' + (state.sort === 'downloads' ? ' selected' : '') + '>下载最多</option>' +
            '<option value="oldest"' + (state.sort === 'oldest' ? ' selected' : '') + '>最早发布</option>' +
          '</select>' +
          '<button type="button" class="hs-btn hs-btn-sm hs-btn-ghost" id="cm-reset">重置</button>' +
        '</div>' +
        '<div class="cm-chips" id="cm-subject-chips"><button type="button" class="chip on" data-subject="">全部学科</button></div>' +
      '</section>' +

      '<div class="cm-list-wrap">' +
        '<div id="cm-list" class="cm-grid" aria-live="polite">' + skeletonHtml() + '</div>' +
        '<div class="cm-loadmore">' +
          '<button type="button" class="hs-btn hs-btn-md hs-btn-secondary hidden" id="cm-more">加载更多</button>' +
          '<span class="mini" id="cm-count"></span>' +
        '</div>' +
      '</div>' +

      '<section class="card cm-upload-card" id="cm-upload-card">' +
        '<div class="cm-section-head">' +
          '<div><h2>上传课程包</h2><div class="mini">' +
            (uploadOn ? '支持星汐学园导出的 .study / JSON 课程包，单包不超过 ' + maxMB + 'MB；上传后需要管理员审核。' : '上传入口已关闭，管理员开启后才能提交。') +
          '</div></div>' +
          (uploadOn ? '<button type="button" class="hs-btn hs-btn-sm hs-btn-soft" id="cm-upload-toggle">展开表单</button>' : '') +
        '</div>' +
        (uploadOn ?
          '<div class="cm-upload-body hidden" id="cm-upload-body">' +
            '<div class="cm-drop" id="cm-drop" role="button" tabindex="0" aria-label="选择 .study 课程包">' +
              '<span class="cm-drop-icon">' + ui.icon('upload') + '</span>' +
              '<b>点击选择或把 .study 文件拖到这里</b>' +
              '<span class="mini">仅接受星汐学园课程包，最大 ' + maxMB + 'MB</span>' +
              '<input type="file" id="cm-file" accept=".study,.json,application/json" hidden>' +
            '</div>' +
            '<div class="cm-file-meta" id="cm-file-meta"></div>' +
            '<div class="cm-form-grid">' +
              '<label class="cm-field cm-span-2"><span>课程包名称</span><input type="text" id="cm-title" maxlength="80" placeholder="例如：高数上册期末速通"></label>' +
              '<label class="cm-field"><span>学科</span><select id="cm-subject">' + subjectOptions('数学') + '</select></label>' +
              '<label class="cm-field"><span>类型</span><select id="cm-kind"><option value="course">课程包</option><option value="quiz">习题包</option></select></label>' +
              '<label class="cm-field"><span>作者 / 昵称</span><input type="text" id="cm-author" maxlength="30" placeholder="匿名同学"></label>' +
              '<label class="cm-field"><span>标签（逗号分隔，最多 6 个）</span><input type="text" id="cm-tags" maxlength="120" placeholder="期末复习, 高数"></label>' +
              '<label class="cm-field cm-span-2"><span>简介（可选）</span><textarea id="cm-desc" maxlength="500" rows="3" placeholder="这门课适合谁、覆盖哪些内容…"></textarea></label>' +
            '</div>' +
            '<div class="cm-upload-actions">' +
              '<button type="button" class="hs-btn hs-btn-md hs-btn-primary" id="cm-submit">' + ui.icon('upload') + '提交审核</button>' +
              '<span class="mini" id="cm-upload-status"></span>' +
            '</div>' +
          '</div>' : '') +
      '</section>' +
    '</div>';
  }

  /* ---------- 列表 ---------- */
  function listUrl(page) {
    const p = new URLSearchParams();
    p.set('status', 'approved');
    p.set('page', String(page || 1));
    p.set('pageSize', String(state.pageSize));
    p.set('sort', state.sort);
    if (state.q) p.set('q', state.q);
    if (state.subject) p.set('subject', state.subject);
    if (state.kind) p.set('kind', state.kind);
    return '/api/community/list?' + p.toString();
  }

  function paintSubjectChips() {
    const box = document.getElementById('cm-subject-chips');
    if (!box) return;
    const list = [{ name: '', count: 0 }].concat(state.subjects || []);
    box.innerHTML = list.map(s => {
      const value = s.name || '';
      const on = state.subject === value;
      const label = value || '全部学科';
      return '<button type="button" class="chip' + (on ? ' on' : '') + '" data-subject="' + esc(value) + '">' +
        esc(label) + (s.count ? ' <em>' + s.count + '</em>' : '') + '</button>';
    }).join('');
  }

  function updateCount() {
    const count = document.getElementById('cm-count');
    if (count) count.textContent = state.total ? '共 ' + state.total + ' 个课程包，已显示 ' + state.items.length + ' 个' : '';
    const more = document.getElementById('cm-more');
    if (more) more.classList.toggle('hidden', state.items.length >= state.total);
  }

  async function loadSubjects() {
    try {
      const d = await api('/api/community/subjects');
      state.subjects = d.subjects || [];
      paintSubjectChips();
    } catch (e) { /* 学科筛选失败不影响主列表 */ }
  }

  async function loadStats() {
    try {
      const d = await api('/api/community/stats');
      state.stats = d.stats || null;
      const box = document.getElementById('cm-hero-stats');
      if (box) box.innerHTML = heroStatsHtml(state.stats);
    } catch (e) { /* ignore */ }
  }

  async function loadList(append) {
    if (state.loading) {
      if (!append) state.reloadQueued = true;
      return;
    }
    state.loading = true;
    const list = document.getElementById('cm-list');
    const more = document.getElementById('cm-more');
    if (!append) {
      state.page = 1;
      state.items = [];
      state.total = 0;
      if (list) list.innerHTML = skeletonHtml();
    } else if (more) {
      more.disabled = true;
      more.textContent = '加载中…';
    }
    try {
      const d = await api(listUrl(state.page));
      const incoming = d.items || [];
      state.total = Number(d.total) || 0;
      state.items = append ? state.items.concat(incoming) : incoming;
      if (!list) return;
      if (!state.items.length) {
        list.innerHTML = ui.empty('还没有符合条件的课程包' +
          (state.q || state.subject || state.kind ? '，换个关键词试试。' : '，来分享第一个吧。'), 'book-open');
      } else {
        list.innerHTML = state.items.map(cardHtml).join('');
        if (MLS.tex && MLS.tex.fitFormulas) {
          try { MLS.tex.fitFormulas(list); } catch (e) { /* ignore */ }
        }
      }
      updateCount();
    } catch (e) {
      if (list) {
        list.innerHTML = '<div class="card warn cm-error-card"><h3>列表加载失败</h3>' +
          '<p class="mini">' + esc(e.message || e) + '</p>' +
          '<button type="button" class="hs-btn hs-btn-md hs-btn-primary" data-cm-action="retry">' + ui.icon('refresh') + '重试</button></div>';
      }
    } finally {
      state.loading = false;
      if (more) {
        more.disabled = false;
        more.textContent = '加载更多';
      }
      if (state.reloadQueued) {
        state.reloadQueued = false;
        loadList(false);
      }
    }
  }

  /* ---------- 上传 ---------- */
  function setUploadStatus(msg, tone) {
    const el = document.getElementById('cm-upload-status');
    if (!el) return;
    el.textContent = msg || '';
    el.className = 'mini' + (tone ? ' cm-' + tone : '');
  }

  function paintFileMeta() {
    const box = document.getElementById('cm-file-meta');
    if (!box) return;
    const f = state.file;
    if (!f) { box.innerHTML = ''; return; }
    const info = state.packInfo || {};
    box.innerHTML = '<span class="cm-file-badge">' + ui.icon('file') + '</span>' +
      '<div><b>' + esc(f.name) + '</b><div class="mini">' + esc(bytes(f.size)) +
      (info.courses ? ' · ' + info.courses + ' 门课程' : '') +
      (info.kps ? ' · ' + info.kps + ' 个知识点' : '') +
      (info.questions ? ' · ' + info.questions + ' 道习题' : '') +
      '</div></div>';
  }

  async function prepareFile(file, maxBytes) {
    if (!file) return;
    const max = Number(maxBytes) || 20 * 1024 * 1024;
    if (file.size > max) {
      ui.toast('文件超过 ' + Math.round(max / 1024 / 1024) + 'MB 上限', 'bad');
      return;
    }
    if (!/\.(study|json)$/i.test(file.name || '')) {
      ui.toast('只接受 .study 或 .json 课程包', 'bad');
      return;
    }
    let text;
    try { text = await file.text(); }
    catch (e) { ui.toast('文件读取失败', 'bad'); return; }
    let pack;
    try { pack = JSON.parse(String(text || '').replace(/^\uFEFF/, '')); }
    catch (e) { ui.toast('文件不是合法 JSON', 'bad'); return; }
    if (!pack || pack.format !== 'mls3-course-pack') {
      ui.toast('这不是星汐学园导出的课程包', 'bad');
      return;
    }
    const courses = Array.isArray(pack.courses) ? pack.courses : [];
    const kps = Array.isArray(pack.kps) ? pack.kps : [];
    const questions = Array.isArray(pack.questions) ? pack.questions : [];
    if (!courses.length && !kps.length && !questions.length) {
      ui.toast('课程包里没有内容', 'bad');
      return;
    }
    state.file = file;
    state.packInfo = {
      courses: courses.length,
      kps: kps.length,
      questions: questions.length,
      title: courses[0] && courses[0].title ? String(courses[0].title) : '',
      subject: courses[0] && courses[0].subject ? String(courses[0].subject) : ''
    };
    const title = document.getElementById('cm-title');
    if (title && !title.value.trim() && state.packInfo.title) title.value = state.packInfo.title.slice(0, 80);
    const kind = document.getElementById('cm-kind');
    if (kind && !courses.length && questions.length) kind.value = 'quiz';
    const drop = document.getElementById('cm-drop');
    if (drop) drop.classList.add('has-file');
    paintFileMeta();
    setUploadStatus('文件检查通过，填好信息后提交。', 'ok');
  }

  function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const s = String(reader.result || '');
        const i = s.indexOf(',');
        resolve(i >= 0 ? s.slice(i + 1) : '');
      };
      reader.onerror = () => reject(reader.error || new Error('读取文件失败'));
      reader.readAsDataURL(file);
    });
  }

  async function submitUpload() {
    if (state.busy) return;
    if (!state.file) return ui.toast('先选择一个 .study 课程包');
    const title = (document.getElementById('cm-title').value || '').trim() || (state.packInfo && state.packInfo.title);
    if (!title) return ui.toast('给课程包起个名字吧');
    const subject = document.getElementById('cm-subject').value;
    const kind = document.getElementById('cm-kind').value;
    const author = (document.getElementById('cm-author').value || '').trim();
    const description = (document.getElementById('cm-desc').value || '').trim();
    const tags = (document.getElementById('cm-tags').value || '').trim();
    const btn = document.getElementById('cm-submit');
    state.busy = true;
    if (btn) btn.disabled = true;
    setUploadStatus('正在读取并上传，请稍候…');
    try {
      const data = await fileToBase64(state.file);
      const res = await api('/api/community/upload', {
        method: 'POST',
        body: {
          filename: state.file.name,
          title: title,
          subject: subject,
          kind: kind,
          author: author,
          description: description,
          tags: tags,
          data: data
        }
      });
      ui.toast(res && res.message ? res.message : '已提交审核', 'ok');
      setUploadStatus('提交成功！管理员审核通过后会出现在社区列表里。', 'ok');
      state.file = null;
      state.packInfo = null;
      const fileInput = document.getElementById('cm-file');
      if (fileInput) fileInput.value = '';
      const drop = document.getElementById('cm-drop');
      if (drop) drop.classList.remove('has-file');
      paintFileMeta();
      ['cm-title', 'cm-desc', 'cm-tags'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = '';
      });
      loadStats();
      loadSubjects();
    } catch (e) {
      setUploadStatus(e.message || '上传失败', 'bad');
      ui.toast(e.message || '上传失败', 'bad');
      if (e.code === 'UPLOAD_DISABLED') {
        state.settings = Object.assign({}, state.settings, { uploadEnabled: false });
        setTimeout(() => MLS.app.render(), 900);
      }
    } finally {
      state.busy = false;
      if (btn) btn.disabled = false;
    }
  }

  /* ---------- 下载 / 导入 ---------- */
  async function fetchPack(it) {
    let res;
    try {
      res = await fetch('/api/community/download/' + encodeURIComponent(it.id), { credentials: 'same-origin', cache: 'no-store' });
    } catch (e) {
      throw new Error('连不上后端服务，请先运行 node server/index.js');
    }
    if (!res.ok) {
      let msg = '下载失败（HTTP ' + res.status + '）';
      try { const d = await res.json(); if (d && d.error) msg = d.error; } catch (e) { /* ignore */ }
      throw new Error(msg);
    }
    return res.blob();
  }

  async function downloadItem(it, direct) {
    const blob = await fetchPack(it);
    if (direct) {
      MLS.util.download(blob, safeFileName(it.title));
      ui.toast('已开始下载', 'ok');
    }
    return blob;
  }

  async function importItem(it) {
    const ok = await ui.confirmBox(
      '把「<b>' + esc(it.title) + '</b>」导入到你的本地课程库？<br>' +
      '<span class="mini">只会导入课程、知识点和习题，不会覆盖你已有的同名课程；练习记录与错题也不会受影响。</span>',
      { ok: '导入学习', cancel: '取消' }
    );
    if (!ok) return;
    ui.toast('正在下载课程包…');
    let pack;
    try {
      const blob = await fetchPack(it);
      const text = await blob.text();
      pack = JSON.parse(String(text || '').replace(/^\uFEFF/, ''));
    } catch (e) {
      return ui.noticeBox('导入失败：' + esc(e.message || e));
    }
    if (!pack || pack.format !== 'mls3-course-pack') {
      return ui.noticeBox('导入失败：这不是星汐学园导出的课程包。');
    }
    try {
      const result = await importPack(pack, it);
      ui.toast('已导入 ' + result.courses + ' 门课程 / ' + result.kps + ' 个知识点 / ' + result.questions + ' 道习题', 'ok');
      const go = await ui.confirmBox('导入完成。去「我的课程」看看吗？', { ok: '去查看', cancel: '留在这里' });
      if (go) MLS.app.go('#/shelf');
    } catch (e) {
      ui.noticeBox('导入失败：' + esc(e.message || e));
    }
  }

  async function importPack(pack, item) {
    const coursesIn = (Array.isArray(pack.courses) ? pack.courses : []).filter(x => x && typeof x === 'object');
    const docsIn = (Array.isArray(pack.docs) ? pack.docs : []).filter(x => x && typeof x === 'object');
    const kpsIn = (Array.isArray(pack.kps) ? pack.kps : []).filter(x => x && typeof x === 'object');
    const qsIn = (Array.isArray(pack.questions) ? pack.questions : []).filter(x => x && typeof x === 'object');
    if (!coursesIn.length && !kpsIn.length && !qsIn.length) throw new Error('课程包里没有内容');

    const now = Date.now();
    const existingCourses = await store.courses();
    const courseIds = new Set(existingCourses.map(c => c.id));
    const courseMap = {};

    const newCourses = [];
    for (const c of coursesIn) {
      let nid = String(c.id || '');
      if (!nid || courseIds.has(nid)) nid = uid('cmc_');
      courseIds.add(nid);
      courseMap[String(c.id || '')] = nid;
      newCourses.push(Object.assign({}, c, {
        id: nid,
        kind: 'upload',
        sourceKind: 'community',
        communityId: item.id,
        title: String(c.title || item.title || '社区课程').slice(0, 120),
        author: String(c.author || item.author || '').slice(0, 40),
        subject: c.subject || SUBJECT_TO_CODE[item.subject] || '',
        kpCount: 0,
        createdAt: now,
        updatedAt: now
      }));
    }

    let rootCourseId = '';
    if (!newCourses.length) {
      rootCourseId = uid('cmc_');
      newCourses.push({
        id: rootCourseId,
        title: String(item.title || '社区习题包').slice(0, 120),
        kind: 'upload',
        sourceKind: 'community',
        communityId: item.id,
        desc: String(item.description || '').slice(0, 500),
        subject: SUBJECT_TO_CODE[item.subject] || '',
        kpCount: 0,
        createdAt: now,
        updatedAt: now
      });
    }
    const fallbackCourse = newCourses[0].id;
    const remapCourse = old => courseMap[String(old || '')] || fallbackCourse;

    const docMap = {};
    const newDocs = docsIn.map(d => {
      const nid = uid('cmd_');
      docMap[String(d.id || '')] = nid;
      return Object.assign({}, d, {
        id: nid,
        courseId: remapCourse(d.courseId),
        createdAt: now
      });
    });

    const kpMap = {};
    const newKps = kpsIn.map(k => {
      const nid = uid('cmk_');
      kpMap[String(k.id || '')] = nid;
      const clone = Object.assign({}, k);
      delete clone._questions;
      return Object.assign(clone, {
        id: nid,
        courseId: remapCourse(k.courseId),
        docId: docMap[String(k.docId || '')] || '',
        status: 'ready',
        createdAt: now,
        updatedAt: now
      });
    });

    const newQs = [];
    for (const q of qsIn) {
      const oldKp = String(q.kpId || '');
      if (oldKp && !kpMap[oldKp]) continue; // 找不到对应知识点，跳过孤儿题
      newQs.push(Object.assign({}, q, {
        id: uid('cmq_'),
        kpId: oldKp ? kpMap[oldKp] : '',
        courseId: q.courseId ? remapCourse(q.courseId) : ((newKps.find(k => k.id === kpMap[oldKp]) || {}).courseId || fallbackCourse),
        createdAt: now
      }));
    }

    const counts = {};
    newKps.forEach(k => { counts[k.courseId] = (counts[k.courseId] || 0) + 1; });
    newCourses.forEach(c => { c.kpCount = counts[c.id] || 0; });

    await store.putMany('courses', newCourses);
    for (let i = 0; i < newDocs.length; i += 200) await store.putMany('docs', newDocs.slice(i, i + 200));
    for (let i = 0; i < newKps.length; i += 200) await store.putMany('kps', newKps.slice(i, i + 200));
    for (let i = 0; i < newQs.length; i += 200) await store.putMany('questions', newQs.slice(i, i + 200));

    return { courses: newCourses.length, kps: newKps.length, questions: newQs.length };
  }

  /* ---------- 举报 ---------- */
  function openReport(it) {
    const html = '<div class="cm-report-dialog">' +
      '<h3>举报课程包</h3>' +
      '<p class="mini">「' + esc(it.title) + '」</p>' +
      '<label class="cm-field"><span>举报原因</span><select id="cm-report-reason">' +
        REPORT_REASONS.map(r => '<option value="' + esc(r) + '">' + esc(r) + '</option>').join('') +
      '</select></label>' +
      '<label class="cm-field"><span>补充说明（可选）</span><textarea id="cm-report-detail" rows="3" maxlength="300" placeholder="具体情况…"></textarea></label>' +
      '<div class="row" style="justify-content:flex-end;margin-top:12px">' +
        '<button type="button" class="hs-btn hs-btn-md hs-btn-secondary" id="cm-report-cancel">取消</button>' +
        '<button type="button" class="hs-btn hs-btn-md hs-btn-primary" id="cm-report-submit">提交举报</button>' +
      '</div>' +
    '</div>';
    ui.modal(html, { hideClose: true });
    const cancel = document.getElementById('cm-report-cancel');
    const submit = document.getElementById('cm-report-submit');
    if (cancel) cancel.onclick = () => ui.hideModal();
    if (submit) submit.onclick = async () => {
      submit.disabled = true;
      try {
        await api('/api/community/report', {
          method: 'POST',
          body: {
            id: it.id,
            reason: document.getElementById('cm-report-reason').value,
            detail: document.getElementById('cm-report-detail').value
          }
        });
        ui.hideModal();
        ui.toast('举报已提交，感谢反馈', 'ok');
      } catch (e) {
        ui.toast(e.message || '举报失败', 'bad');
      } finally {
        submit.disabled = false;
      }
    };
  }

  /* ---------- 页面 ---------- */
  window.Pages = window.Pages || {};

  window.Pages.community = async function (id, route) {
    let data;
    let stats = null;
    try {
      const [s, st] = await Promise.all([
        api('/api/community/settings'),
        api('/api/community/stats').catch(() => null)
      ]);
      data = s.settings;
      stats = st && st.stats ? st.stats : null;
    } catch (e) {
      return errorPage(e);
    }
    state.settings = data;
    state.stats = stats;
    return pageHtml(data, stats);
  };

  window.Pages.community.mounted = async function (id, route) {
    document.title = '课程社区 · 星汐学园';
    const mt = document.getElementById('mobile-page-title');
    if (mt) mt.textContent = '课程社区';
    const retry = document.getElementById('cm-retry');
    if (retry) retry.onclick = () => MLS.app.render();

    // 作者默认昵称
    try {
      const p = await store.profile();
      const author = document.getElementById('cm-author');
      if (author && !author.value && p && p.nickname) author.value = p.nickname;
    } catch (e) { /* ignore */ }

    loadSubjects();
    loadList(false);

    const refresh = document.getElementById('cm-refresh');
    if (refresh) refresh.onclick = () => {
      loadSubjects();
      loadStats();
      loadList(false);
    };

    const more = document.getElementById('cm-more');
    if (more) more.onclick = () => {
      if (state.loading) return;
      state.page += 1;
      loadList(true);
    };

    const q = document.getElementById('cm-q');
    if (q) {
      const run = debounce(() => {
        state.q = q.value.trim();
        loadList(false);
      }, 350);
      q.addEventListener('input', run);
      q.addEventListener('keydown', e => {
        if (e.key === 'Enter') { e.preventDefault(); state.q = q.value.trim(); loadList(false); }
      });
    }

    const sort = document.getElementById('cm-sort');
    if (sort) sort.onchange = () => { state.sort = sort.value; loadList(false); };

    const kindSeg = document.getElementById('cm-kind-seg');
    if (kindSeg) kindSeg.onclick = e => {
      const btn = e.target.closest('button[data-kind]');
      if (!btn) return;
      state.kind = btn.dataset.kind || '';
      kindSeg.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === btn));
      loadList(false);
    };

    const chips = document.getElementById('cm-subject-chips');
    if (chips) chips.onclick = e => {
      const btn = e.target.closest('button[data-subject]');
      if (!btn) return;
      state.subject = btn.dataset.subject || '';
      chips.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === btn));
      loadList(false);
    };

    const reset = document.getElementById('cm-reset');
    if (reset) reset.onclick = () => {
      state.q = ''; state.subject = ''; state.kind = ''; state.sort = 'newest';
      const qi = document.getElementById('cm-q'); if (qi) qi.value = '';
      const si = document.getElementById('cm-sort'); if (si) si.value = 'newest';
      if (kindSeg) kindSeg.querySelectorAll('button').forEach(b => b.classList.toggle('on', (b.dataset.kind || '') === ''));
      if (chips) chips.querySelectorAll('button').forEach(b => b.classList.toggle('on', (b.dataset.subject || '') === ''));
      loadList(false);
    };

    const list = document.getElementById('cm-list');
    if (list) list.addEventListener('click', async e => {
      const btn = e.target.closest('[data-cm-action]');
      if (!btn) return;
      const menu = btn.closest('.cm-more');
      if (menu) menu.removeAttribute('open');
      const action = btn.dataset.cmAction;
      if (action === 'retry') { loadList(false); return; }
      const card = btn.closest('.cm-card');
      const itemId = card && card.dataset.id;
      const it = state.items.find(x => x.id === itemId);
      if (!it) return;
      if (action === 'download') {
        btn.disabled = true;
        try { await downloadItem(it, true); }
        catch (err) { ui.toast(err.message || '下载失败', 'bad'); }
        finally { btn.disabled = false; }
      } else if (action === 'import') {
        btn.disabled = true;
        try { await importItem(it); }
        finally { btn.disabled = false; }
      } else if (action === 'report') {
        openReport(it);
      }
    });

    // 上传交互
    const toggle = document.getElementById('cm-upload-toggle');
    const body = document.getElementById('cm-upload-body');
    const openUpload = () => {
      if (!body) return;
      body.classList.remove('hidden');
      if (toggle) toggle.textContent = '收起表单';
      const card = document.getElementById('cm-upload-card');
      if (card && card.scrollIntoView) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    const jump = document.getElementById('cm-upload-jump');
    if (jump) jump.onclick = () => {
      if (!body) {
        const card = document.getElementById('cm-upload-card');
        if (card && card.scrollIntoView) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
      if (body.classList.contains('hidden')) openUpload();
      else body.classList.add('hidden');
      if (body.classList.contains('hidden') && toggle) toggle.textContent = '展开表单';
      else if (toggle) toggle.textContent = '收起表单';
    };
    if (toggle) toggle.onclick = () => {
      if (!body) return;
      body.classList.toggle('hidden');
      toggle.textContent = body.classList.contains('hidden') ? '展开表单' : '收起表单';
    };

    const drop = document.getElementById('cm-drop');
    const fileInput = document.getElementById('cm-file');
    const maxBytes = state.settings && state.settings.maxUploadBytes || 20 * 1024 * 1024;
    if (drop && fileInput) {
      drop.onclick = () => fileInput.click();
      drop.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } };
      fileInput.onchange = () => {
        const f = fileInput.files && fileInput.files[0];
        if (f) prepareFile(f, maxBytes);
      };
      ['dragenter', 'dragover'].forEach(evt => drop.addEventListener(evt, e => {
        e.preventDefault();
        drop.classList.add('drag');
      }));
      ['dragleave', 'drop'].forEach(evt => drop.addEventListener(evt, e => {
        e.preventDefault();
        drop.classList.remove('drag');
        if (evt === 'drop') {
          const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
          if (f) prepareFile(f, maxBytes);
        }
      }));
    }

    const submit = document.getElementById('cm-submit');
    if (submit) submit.onclick = submitUpload;

    if (route && route.query && route.query.get('upload') === '1') openUpload();
  };
})();
