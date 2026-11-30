/* pages/admin.js —— 课程社区管理后台：密钥登录 / 审核 / 下架 / 举报 / 上传规则
   只定义 window.Pages.admin；服务端接口见 server/admin.js。 */
(function () {
  const MLS = window.MLS = window.MLS || {};
  const { esc, debounce, timeAgo, bytes } = MLS.util;
  const ui = MLS.ui;

  const TOKEN_KEY = 'mls:adminToken';
  const STATUS_META = {
    pending: { label: '待审核', tone: 'gold' },
    approved: { label: '已通过', tone: 'ok' },
    rejected: { label: '已拒绝', tone: 'warn' },
    removed: { label: '已下架', tone: 'sub' }
  };
  const ACTION_LABEL = {
    upload: '上传', approve: '通过', reject: '拒绝', remove: '下架', restore: '恢复',
    delete: '删除', settings: '规则修改', report: '收到举报',
    'report-resolved': '处理举报', 'report-dismissed': '忽略举报'
  };
  const REPORT_STATUS = {
    open: { label: '待处理', tone: 'gold' },
    resolved: { label: '已处理', tone: 'ok' },
    dismissed: { label: '已忽略', tone: 'sub' }
  };

  const state = {
    token: '',
    expiresAt: 0,
    tab: 'overview',
    stats: null,
    settings: null,
    reportStatus: 'open',
    lists: {
      queue: { items: [], total: 0, page: 1, pageSize: 20, status: 'pending', kind: '', subject: '', q: '', sort: 'oldest', loading: false, pending: false },
      library: { items: [], total: 0, page: 1, pageSize: 20, status: 'all', kind: '', subject: '', q: '', sort: 'newest', loading: false, pending: false }
    }
  };

  function ensureCss() {
    if (document.querySelector('link[data-mls-page-css="admin"]')) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'css/admin.css';
    link.setAttribute('data-mls-page-css', 'admin');
    document.head.appendChild(link);
  }
  ensureCss();

  function readToken() {
    try { return sessionStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; }
  }
  function saveToken(token) {
    try {
      if (token) sessionStorage.setItem(TOKEN_KEY, token);
      else sessionStorage.removeItem(TOKEN_KEY);
    } catch (e) { /* 隐私模式忽略 */ }
  }

  async function api(path, opts) {
    opts = opts || {};
    const init = {
      method: opts.method || 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {}
    };
    if (state.token) init.headers.Authorization = 'Bearer ' + state.token;
    if (opts.body !== undefined) {
      init.method = 'POST';
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }
    let res;
    try { res = await fetch(path, init); }
    catch (e) { throw Object.assign(new Error('连不上后端服务，请先运行 node server/index.js'), { code: 'OFFLINE' }); }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (e) { /* ignore */ }
    if (res.status === 401) {
      saveToken('');
      state.token = '';
      const err = new Error((data && data.error) || '管理登录已失效');
      err.code = 'AUTH';
      err.status = 401;
      throw err;
    }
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

  function statusTag(status) {
    const m = STATUS_META[status] || { label: status || '未知', tone: 'sub' };
    return '<span class="tag ' + m.tone + '">' + esc(m.label) + '</span>';
  }

  function kindTag(kind) {
    return kind === 'quiz'
      ? '<span class="tag purple">习题包</span>'
      : '<span class="tag blue">课程包</span>';
  }

  function safeFileName(title) {
    return (String(title || '课程包').replace(/[\\/:*?"<>|\r\n]+/g, '-').slice(0, 50) || '课程包') + '.study';
  }

  function fmtTime(ts) {
    if (!ts) return '—';
    const d = new Date(ts);
    return d.toLocaleString('zh-CN', { hour12: false });
  }

  function tokenRemain() {
    const ms = Number(state.expiresAt) - Date.now();
    if (!Number.isFinite(ms) || ms <= 0) return '已过期';
    const mins = Math.floor(ms / 60000);
    if (mins >= 60) return Math.floor(mins / 60) + ' 小时 ' + (mins % 60) + ' 分';
    return mins + ' 分钟';
  }

  /* ---------- 登录页 ---------- */
  function loginHtml(message, disabled) {
    return '<div class="adm-login-page">' +
      '<div class="card adm-login-card">' +
        '<span class="adm-login-mark">' + ui.icon('shield') + '</span>' +
        '<h1>管理后台</h1>' +
        '<p class="mini">课程社区审核、上下架、举报与上传规则。' +
          '管理密钥只用于换短期登录凭证，不会保存在浏览器本地存储里。</p>' +
        '<label class="adm-field"><span>管理密钥（ADMIN_KEY）</span>' +
          '<input type="password" id="adm-key" autocomplete="current-password" placeholder="请输入服务端配置的管理密钥"' + (disabled ? ' disabled' : '') + '>' +
        '</label>' +
        '<div class="adm-login-msg' + (message ? ' show' : '') + '" id="adm-login-msg">' + esc(message || '') + '</div>' +
        '<button type="button" class="hs-btn hs-btn-lg hs-btn-primary adm-login-btn" id="adm-login-btn"' + (disabled ? ' disabled' : '') + '>' +
          ui.icon('key') + '进入后台</button>' +
        '<div class="adm-login-foot">' +
          '<span>在 <code>server/.env</code> 或启动环境变量中设置 <code>ADMIN_KEY</code> 后重启服务即可启用。</span>' +
          '<a href="#/community">' + ui.icon('arrow-left') + '回到课程社区</a>' +
        '</div>' +
      '</div>' +
    '</div>';
  }

  /* ---------- 后台框架 ---------- */
  function dashboardHtml() {
    return '<div class="adm-page">' +
      '<div class="page-head adm-head">' +
        '<div>' +
          '<h1>管理后台</h1>' +
          '<div class="sub">课程社区审核 · 下架 · 举报 · 上传规则</div>' +
        '</div>' +
        '<div class="row">' +
          '<span class="adm-session" id="adm-session">已登录 · 有效 ' + esc(tokenRemain()) + '</span>' +
          '<a class="hs-btn hs-btn-md hs-btn-secondary" href="#/community">' + ui.icon('book-open') + '课程社区</a>' +
          '<button type="button" class="hs-btn hs-btn-md hs-btn-ghost" id="adm-refresh">' + ui.icon('refresh') + '刷新</button>' +
          '<button type="button" class="hs-btn hs-btn-md hs-btn-ghost" id="adm-logout">退出</button>' +
        '</div>' +
      '</div>' +
      '<nav class="adm-tabs card" id="adm-tabs" role="tablist" aria-label="后台分区">' +
        '<button type="button" data-adm-tab="overview" class="on" role="tab">' + ui.icon('chart') + '概览</button>' +
        '<button type="button" data-adm-tab="queue" role="tab">' + ui.icon('clock') + '审核队列<em class="adm-badge" id="adm-badge-queue"></em></button>' +
        '<button type="button" data-adm-tab="library" role="tab">' + ui.icon('book') + '课程库</button>' +
        '<button type="button" data-adm-tab="reports" role="tab">' + ui.icon('shield') + '举报<em class="adm-badge" id="adm-badge-reports"></em></button>' +
        '<button type="button" data-adm-tab="settings" role="tab">' + ui.icon('settings') + '上传规则</button>' +
      '</nav>' +
      '<div class="adm-panel" id="adm-panel"></div>' +
    '</div>';
  }

  function paintTabs() {
    const tabs = document.getElementById('adm-tabs');
    if (tabs) tabs.querySelectorAll('[data-adm-tab]').forEach(b => b.classList.toggle('on', b.dataset.admTab === state.tab));
    const q = state.stats && state.stats.counts ? state.stats.counts.pending : 0;
    const r = state.stats && state.stats.reports ? state.stats.reports.open : 0;
    const bq = document.getElementById('adm-badge-queue');
    const br = document.getElementById('adm-badge-reports');
    if (bq) { bq.textContent = q ? String(q) : ''; bq.classList.toggle('show', !!q); }
    if (br) { br.textContent = r ? String(r) : ''; br.classList.toggle('show', !!r); }
    const sess = document.getElementById('adm-session');
    if (sess) sess.textContent = '已登录 · 有效 ' + tokenRemain();
  }

  function overviewHtml() {
    const st = state.stats || {};
    const c = st.counts || {};
    const reports = st.reports || {};
    const cards = [
      { label: '待审核', value: c.pending || 0, tone: 'gold', jump: 'queue', hint: '点击进入审核队列' },
      { label: '已通过', value: c.approved || 0, tone: 'ok', jump: 'library', hint: '已公开的课程包' },
      { label: '已拒绝', value: c.rejected || 0, tone: 'warn', jump: 'library', hint: '审核未通过' },
      { label: '已下架', value: c.removed || 0, tone: 'sub', jump: 'library', hint: '不再公开展示' },
      { label: '累计下载', value: st.downloads || 0, tone: 'blue', jump: 'library', hint: '公开下载次数' },
      { label: '待处理举报', value: reports.open || 0, tone: 'pink', jump: 'reports', hint: '需要管理员处理' },
      { label: '存储占用', value: bytes(st.storageBytes || 0), tone: 'sub', jump: 'library', hint: '社区课程包总大小' },
      { label: '今日上传', value: st.uploadsToday || 0, tone: 'purple', jump: 'queue', hint: '今天提交的课程包' }
    ];
    const events = (st.events || []).slice(0, 12);
    return '<div class="adm-overview">' +
      '<div class="adm-stat-grid">' +
        cards.map(x => '<button type="button" class="adm-stat adm-tone-' + x.tone + '" data-adm-jump="' + x.jump + '">' +
          '<b>' + esc(x.value) + '</b><span>' + esc(x.label) + '</span><em>' + esc(x.hint) + '</em></button>').join('') +
      '</div>' +
      '<div class="adm-overview-cols">' +
        '<section class="card adm-card">' +
          '<div class="adm-card-head"><h3>当前规则</h3><button type="button" class="hs-btn hs-btn-sm hs-btn-soft" data-adm-jump="settings">修改</button></div>' +
          '<div class="adm-rule-row"><span>社区上传</span><b class="' + (st.uploadEnabled ? 'adm-ok' : 'adm-bad') + '">' + (st.uploadEnabled ? '已开启' : '已关闭') + '</b></div>' +
          '<div class="adm-rule-row"><span>审核制度</span><b>先审后发</b></div>' +
          '<div class="adm-rule-row"><span>单包上限</span><b>20 MB</b></div>' +
          '<div class="adm-rule-row"><span>待审队列</span><b>' + (c.pending || 0) + ' / 300</b></div>' +
          (state.settings && state.settings.uploadNotice ? '<p class="mini adm-rule-notice">公告：' + esc(state.settings.uploadNotice) + '</p>' : '') +
        '</section>' +
        '<section class="card adm-card">' +
          '<div class="adm-card-head"><h3>最近动态</h3><button type="button" class="hs-btn hs-btn-sm hs-btn-ghost" data-adm-jump="library">课程库</button></div>' +
          (events.length ? '<div class="adm-events">' + events.map(e =>
            '<div class="adm-event">' +
              '<span class="adm-event-dot"></span>' +
              '<div><b>' + esc(ACTION_LABEL[e.action] || e.action) + (e.title ? ' · ' + esc(e.title) : '') + '</b>' +
              '<span class="mini">' + esc(timeAgo(e.at)) + (e.note ? ' · ' + esc(e.note) : '') + '</span></div>' +
            '</div>').join('') + '</div>' : ui.empty('还没有管理动态', 'clock')) +
        '</section>' +
      '</div>' +
    '</div>';
  }

  function subjectOptions(selected, allLabel) {
    const list = (state.stats && state.stats.subjects) || [];
    let html = '<option value="">' + esc(allLabel || '全部学科') + '</option>';
    html += list.map(s => '<option value="' + esc(s.name) + '"' + (s.name === selected ? ' selected' : '') + '>' +
      esc(s.name) + '（' + s.count + '）</option>').join('');
    return html;
  }

  function toolbarHtml(mode) {
    const q = state.lists[mode];
    return '<section class="card adm-toolbar">' +
      '<div class="adm-filter-row">' +
        (mode === 'library' ?
          '<select id="adm-status" aria-label="状态">' +
            '<option value="all"' + (q.status === 'all' ? ' selected' : '') + '>全部状态</option>' +
            '<option value="pending"' + (q.status === 'pending' ? ' selected' : '') + '>待审核</option>' +
            '<option value="approved"' + (q.status === 'approved' ? ' selected' : '') + '>已通过</option>' +
            '<option value="rejected"' + (q.status === 'rejected' ? ' selected' : '') + '>已拒绝</option>' +
            '<option value="removed"' + (q.status === 'removed' ? ' selected' : '') + '>已下架</option>' +
          '</select>' : '<span class="tag gold">待审核队列</span>') +
        '<select id="adm-kind" aria-label="类型">' +
          '<option value="">全部类型</option>' +
          '<option value="course"' + (q.kind === 'course' ? ' selected' : '') + '>课程包</option>' +
          '<option value="quiz"' + (q.kind === 'quiz' ? ' selected' : '') + '>习题包</option>' +
        '</select>' +
        (mode === 'library' ? '<select id="adm-subject" aria-label="学科">' + subjectOptions(q.subject) + '</select>' : '') +
        '<div class="adm-search">' + ui.icon('search') +
          '<input type="search" id="adm-q" autocomplete="off" placeholder="搜索标题、作者、标签" value="' + esc(q.q) + '">' +
        '</div>' +
        '<select id="adm-sort" aria-label="排序">' +
          '<option value="newest"' + (q.sort === 'newest' ? ' selected' : '') + '>最新优先</option>' +
          '<option value="oldest"' + (q.sort === 'oldest' ? ' selected' : '') + '>最早优先</option>' +
          '<option value="downloads"' + (q.sort === 'downloads' ? ' selected' : '') + '>下载最多</option>' +
        '</select>' +
      '</div>' +
    '</section>' +
    '<div class="adm-list" id="adm-items">' + loadingHtml() + '</div>' +
    '<div class="adm-pager" id="adm-pager"></div>';
  }

  function loadingHtml() {
    return '<div class="adm-loading"><span class="adm-spinner"></span>正在读取…</div>';
  }

  function itemHtml(it) {
    const meta = it.meta || {};
    const bits = [];
    if (meta.courses) bits.push(meta.courses + ' 门课程');
    if (meta.kps) bits.push(meta.kps + ' 个知识点');
    if (meta.questions) bits.push(meta.questions + ' 道习题');
    const id = esc(it.id);
    // 直接按钮：每行最多 2 个主要动作；危险操作收进「更多」，不在首屏默认展开
    const primary = [];
    const menu = ['<button type="button" class="adm-menu-item" data-adm-action="download" data-id="' + id + '">' + ui.icon('file') + '下载课程包</button>'];
    if (it.status === 'pending') {
      primary.push('<button type="button" class="hs-btn hs-btn-md hs-btn-primary" data-adm-action="approve" data-id="' + id + '">' + ui.icon('check') + '通过</button>');
      primary.push('<button type="button" class="hs-btn hs-btn-md hs-btn-secondary" data-adm-action="reject" data-id="' + id + '">' + ui.icon('x') + '拒绝</button>');
    } else if (it.status === 'approved') {
      menu.push('<button type="button" class="adm-menu-item is-danger" data-adm-action="remove" data-id="' + id + '">' + ui.icon('shield') + '下架</button>');
    } else {
      primary.push('<button type="button" class="hs-btn hs-btn-md hs-btn-primary" data-adm-action="approve" data-id="' + id + '">' + ui.icon('check') + '重新上架</button>');
    }
    menu.push('<button type="button" class="adm-menu-item is-danger" data-adm-action="delete" data-id="' + id + '">' + ui.icon('trash') + '删除</button>');
    const actions = primary.concat([
      '<details class="adm-more"><summary class="hs-btn hs-btn-icon hs-btn-ghost" aria-label="更多操作" title="更多操作">⋯</summary>' +
        '<div class="adm-menu">' + menu.join('') + '</div></details>'
    ]);
    const reason = it.status === 'rejected' && it.rejectReason
      ? '<div class="adm-reason">拒绝原因：' + esc(it.rejectReason) + '</div>'
      : (it.status === 'removed' && it.removeReason ? '<div class="adm-reason">下架原因：' + esc(it.removeReason) + '</div>' : '');
    const reportBadge = (it.reports || []).filter(r => r.status === 'open').length;
    return '<article class="adm-item" data-id="' + id + '">' +
      '<div class="adm-item-main">' +
        '<div class="adm-item-title"><h3>' + esc(it.title) + '</h3></div>' +
        '<div class="adm-item-meta">' +
          '<span>作者：' + esc(it.author || '匿名同学') + '</span>' +
          '<span>' + esc(bits.join(' · ') || '—') + '</span>' +
          '<span>' + esc(bytes(it.file && it.file.size)) + '</span>' +
          '<span>下载 ' + (Number(it.stats && it.stats.downloads) || 0) + '</span>' +
          '<span>' + esc(fmtTime(it.createdAt)) + '</span>' +
        '</div>' +
        (it.description ? '<div class="adm-item-desc">' + richText(it.description) + '</div>' : '') +
        reason +
      '</div>' +
      '<div class="adm-item-side">' +
        '<div class="adm-tags">' + statusTag(it.status) + kindTag(it.kind) + '<span class="tag sub">' + esc(it.subject || '其他') + '</span>' +
          (reportBadge ? '<span class="tag warn">' + reportBadge + ' 条未处理举报</span>' : '') + '</div>' +
        '<div class="adm-item-actions">' + actions.join('') + '</div>' +
      '</div>' +
    '</article>';
  }


  function pagerHtml(mode) {
    const q = state.lists[mode];
    const pages = Math.max(1, Math.ceil(q.total / q.pageSize));
    if (!q.total) return '';
    return '<span class="mini">共 ' + q.total + ' 个 · 第 ' + q.page + ' / ' + pages + ' 页</span>' +
      '<button type="button" class="hs-btn hs-btn-sm hs-btn-secondary" data-adm-page="' + (q.page - 1) + '"' + (q.page <= 1 ? ' disabled' : '') + '>上一页</button>' +
      '<button type="button" class="hs-btn hs-btn-sm hs-btn-secondary" data-adm-page="' + (q.page + 1) + '"' + (q.page >= pages ? ' disabled' : '') + '>下一页</button>';
  }

  async function loadItems(mode) {
    const q = state.lists[mode];
    if (q.loading) { q.pending = true; return; }
    q.loading = true;
    const box = document.getElementById('adm-items');
    const pager = document.getElementById('adm-pager');
    if (box) box.innerHTML = loadingHtml();
    if (pager) pager.innerHTML = '';
    const params = new URLSearchParams();
    params.set('status', mode === 'queue' ? 'pending' : q.status);
    params.set('page', String(q.page));
    params.set('pageSize', String(q.pageSize));
    params.set('sort', q.sort);
    if (q.kind) params.set('kind', q.kind);
    if (q.subject) params.set('subject', q.subject);
    if (q.q) params.set('q', q.q);
    try {
      const d = await api('/api/admin/items?' + params.toString());
      q.items = d.items || [];
      q.total = Number(d.total) || 0;
      if (box) {
        if (!q.items.length) {
          box.innerHTML = ui.empty(mode === 'queue' ? '审核队列清空了，辛苦啦。' : '没有符合条件的课程包。', 'award');
        } else {
          box.innerHTML = q.items.map(itemHtml).join('');
          if (MLS.tex && MLS.tex.fitFormulas) {
            try { MLS.tex.fitFormulas(box); } catch (e) { /* ignore */ }
          }
        }
      }
      if (pager) pager.innerHTML = pagerHtml(mode);
    } catch (e) {
      if (e.code === 'AUTH') return;
      if (box) box.innerHTML = '<div class="card warn adm-error"><h3>读取失败</h3><p class="mini">' + esc(e.message || e) + '</p>' +
        '<button type="button" class="hs-btn hs-btn-sm hs-btn-primary" data-adm-retry="' + mode + '">' + ui.icon('refresh') + '重试</button></div>';
    } finally {
      q.loading = false;
      if (q.pending) {
        q.pending = false;
        loadItems(mode);
      }
    }
  }

  /* ---------- 举报 ---------- */
  function reportRowHtml(r) {
    const st = REPORT_STATUS[r.status] || { label: r.status, tone: 'sub' };
    const actions = r.status === 'open'
      ? '<button type="button" class="hs-btn hs-btn-sm hs-btn-primary" data-adm-report="resolve" data-id="' + esc(r.id) + '">' + ui.icon('check') + '标记已处理</button>' +
        '<button type="button" class="hs-btn hs-btn-sm hs-btn-ghost" data-adm-report="dismiss" data-id="' + esc(r.id) + '">忽略</button>'
      : '';
    return '<article class="adm-report">' +
      '<div class="adm-report-main">' +
        '<div class="adm-item-title"><span class="tag ' + st.tone + '">' + esc(st.label) + '</span>' +
          '<span class="tag sub">' + esc(r.reason || '其他') + '</span>' +
          '<h3>' + esc(r.item && r.item.title || '课程包已删除') + '</h3>' +
        '</div>' +
        '<div class="adm-item-meta">' +
          '<span>课程状态：' + esc((STATUS_META[r.item && r.item.status] || {}).label || '未知') + '</span>' +
          '<span>举报时间：' + esc(fmtTime(r.at)) + '</span>' +
          (r.resolvedAt ? '<span>处理时间：' + esc(fmtTime(r.resolvedAt)) + '</span>' : '') +
        '</div>' +
        (r.detail ? '<p class="adm-report-detail">' + esc(r.detail) + '</p>' : '') +
      '</div>' +
      (actions ? '<div class="adm-item-actions">' + actions + '</div>' : '') +
    '</article>';
  }

  async function loadReports() {
    const box = document.getElementById('adm-reports');
    if (box) box.innerHTML = loadingHtml();
    try {
      const d = await api('/api/admin/reports?status=' + encodeURIComponent(state.reportStatus));
      if (!box) return;
      const list = d.reports || [];
      box.innerHTML = list.length
        ? list.map(reportRowHtml).join('')
        : ui.empty(state.reportStatus === 'open' ? '没有待处理的举报，社区很干净。' : '没有符合条件的举报记录。', 'shield');
    } catch (e) {
      if (e.code === 'AUTH') return;
      if (box) box.innerHTML = '<div class="card warn adm-error"><h3>读取失败</h3><p class="mini">' + esc(e.message || e) + '</p>' +
        '<button type="button" class="hs-btn hs-btn-sm hs-btn-primary" data-adm-retry="reports">' + ui.icon('refresh') + '重试</button></div>';
    }
  }

  function reportsPanelHtml() {
    return '<section class="card adm-toolbar">' +
      '<div class="adm-filter-row">' +
        '<select id="adm-report-status" aria-label="举报状态">' +
          '<option value="open"' + (state.reportStatus === 'open' ? ' selected' : '') + '>待处理</option>' +
          '<option value="resolved"' + (state.reportStatus === 'resolved' ? ' selected' : '') + '>已处理</option>' +
          '<option value="dismissed"' + (state.reportStatus === 'dismissed' ? ' selected' : '') + '>已忽略</option>' +
          '<option value="all"' + (state.reportStatus === 'all' ? ' selected' : '') + '>全部记录</option>' +
        '</select>' +
        '<span class="mini">举报由社区页面提交，管理员处理后仍保留记录。</span>' +
      '</div>' +
    '</section>' +
    '<div class="adm-list" id="adm-reports">' + loadingHtml() + '</div>';
  }

  /* ---------- 上传规则 ---------- */
  function settingsPanelHtml() {
    const s = state.settings || {};
    return '<section class="card adm-settings">' +
      '<h3>社区上传规则</h3>' +
      '<p class="mini">关闭后，社区页面的上传表单会隐藏，后端也会拒绝新的上传请求；已上传的课程包不受影响。</p>' +
      '<label class="adm-switch">' +
        '<input type="checkbox" id="adm-upload-enabled"' + (s.uploadEnabled ? ' checked' : '') + '>' +
        '<span class="adm-switch-track" aria-hidden="true"></span>' +
        '<span class="adm-switch-label"><b>允许社区上传</b><em>上传仍然默认进入待审核队列</em></span>' +
      '</label>' +
      '<label class="adm-field"><span>上传公告（可选，显示在社区页）</span>' +
        '<textarea id="adm-upload-notice" rows="3" maxlength="300" placeholder="例如：本周只收录期末复习类课程包。">' + esc(s.uploadNotice || '') + '</textarea>' +
      '</label>' +
      '<div class="adm-settings-foot">' +
        '<button type="button" class="hs-btn hs-btn-md hs-btn-primary" id="adm-save-settings">' + ui.icon('check') + '保存规则</button>' +
        '<span class="mini">单包上限 20MB · 上传默认待审核 · 审核通过后公开</span>' +
      '</div>' +
      '<hr class="adm-hr">' +
      '<div class="adm-rule-row"><span>登录有效期</span><b>' + esc(tokenRemain()) + '</b></div>' +
      '<div class="adm-rule-row"><span>Token 类型</span><b>HMAC 短期凭证（不落库）</b></div>' +
      '<p class="mini">退出登录只会清除本标签页的凭证；修改 ADMIN_KEY 后所有旧凭证立即失效。</p>' +
    '</section>';
  }

  /* ---------- 分区渲染 ---------- */
  function renderTab(tab) {
    state.tab = tab;
    paintTabs();
    const panel = document.getElementById('adm-panel');
    if (!panel) return;
    if (tab === 'overview') {
      panel.innerHTML = overviewHtml();
    } else if (tab === 'queue' || tab === 'library') {
      panel.innerHTML = toolbarHtml(tab);
      loadItems(tab);
    } else if (tab === 'reports') {
      panel.innerHTML = reportsPanelHtml();
      loadReports();
    } else if (tab === 'settings') {
      panel.innerHTML = settingsPanelHtml();
    }
  }

  async function refreshStats() {
    const d = await api('/api/admin/stats');
    state.stats = d.stats;
    state.settings = d.settings;
    paintTabs();
    return d;
  }

  async function refreshAll() {
    try {
      await refreshStats();
      if (state.tab === 'overview') renderTab('overview');
      else if (state.tab === 'queue' || state.tab === 'library') loadItems(state.tab);
      else if (state.tab === 'reports') loadReports();
      else if (state.tab === 'settings') renderTab('settings');
      ui.toast('已刷新', 'ok');
    } catch (e) {
      if (e.code === 'AUTH') return;
      ui.toast(e.message || '刷新失败', 'bad');
    }
  }

  async function afterChange(message) {
    if (message) ui.toast(message, 'ok');
    try { await refreshStats(); } catch (e) { if (e.code === 'AUTH') return; }
    if (state.tab === 'queue' || state.tab === 'library') {
      if (state.tab === 'queue') state.lists.queue.page = 1;
      loadItems(state.tab);
    } else if (state.tab === 'reports') {
      loadReports();
    } else if (state.tab === 'overview') {
      renderTab('overview');
    }
  }

  /* ---------- 操作 ---------- */
  function itemById(id) {
    const mode = state.tab === 'queue' ? 'queue' : 'library';
    return state.lists[mode].items.find(x => x.id === id) || null;
  }

  async function askReason(message, okLabel, placeholder) {
    const html = '<p>' + message + '</p>' +
      '<textarea id="adm-reason-input" rows="3" maxlength="300" placeholder="' + esc(placeholder || '') + '"></textarea>';
    const v = await ui.dialogOpen(html, [
      { label: '取消', value: null },
      { label: okLabel, value: 'ok', primary: true }
    ]);
    if (v !== 'ok') return null;
    const el = document.getElementById('adm-reason-input');
    return el ? String(el.value || '').trim() : '';
  }

  async function downloadItem(id, title) {
    let res;
    try {
      res = await fetch('/api/admin/items/' + encodeURIComponent(id) + '/download', {
        credentials: 'same-origin',
        cache: 'no-store',
        headers: state.token ? { Authorization: 'Bearer ' + state.token } : {}
      });
    } catch (e) {
      throw new Error('连不上后端服务');
    }
    if (res.status === 401) {
      saveToken(''); state.token = '';
      throw Object.assign(new Error('登录已失效'), { code: 'AUTH' });
    }
    if (!res.ok) {
      let msg = '下载失败（HTTP ' + res.status + '）';
      try { const d = await res.json(); if (d && d.error) msg = d.error; } catch (e) { /* ignore */ }
      throw new Error(msg);
    }
    const blob = await res.blob();
    MLS.util.download(blob, safeFileName(title));
    ui.toast('已开始下载', 'ok');
  }

  async function doItemAction(action, id) {
    const it = itemById(id);
    if (!it) return;
    if (action === 'download') {
      try { await downloadItem(id, it.title); }
      catch (e) { if (e.code !== 'AUTH') ui.toast(e.message || '下载失败', 'bad'); }
      return;
    }
    let body = {};
    if (action === 'approve') {
      const ok = await ui.confirmBox('通过审核并公开「<b>' + esc(it.title) + '</b>」？', { ok: '通过', cancel: '取消' });
      if (!ok) return;
    } else if (action === 'reject') {
      const reason = await askReason('填写拒绝原因（会保存，方便后续排查）：', '拒绝', '例如：课程包内容不完整');
      if (reason == null) return;
      if (!reason) return ui.toast('拒绝原因不能为空', 'bad');
      body.reason = reason;
    } else if (action === 'remove') {
      const reason = await askReason('填写下架原因（会保存）：', '下架', '例如：收到侵权举报');
      if (reason == null) return;
      if (!reason) return ui.toast('下架原因不能为空', 'bad');
      body.reason = reason;
    } else if (action === 'restore') {
      const ok = await ui.confirmBox('恢复上架「<b>' + esc(it.title) + '</b>」？', { ok: '恢复', cancel: '取消' });
      if (!ok) return;
    } else if (action === 'delete') {
      const ok = await ui.confirmBox('彻底删除「<b>' + esc(it.title) + '</b>」？<br><span class="mini">课程包文件与记录都会删除，无法恢复。</span>', { ok: '删除', cancel: '保留' });
      if (!ok) return;
      body.confirm = true;
    }
    const res = await api('/api/admin/items/' + encodeURIComponent(id) + '/' + action, { method: 'POST', body: body });
    if (res && res.item) {
      const mode = state.tab === 'queue' ? 'queue' : 'library';
      const i = state.lists[mode].items.findIndex(x => x.id === id);
      if (i >= 0) state.lists[mode].items[i] = res.item;
    }
    const label = { approve: '已通过', reject: '已拒绝', remove: '已下架', restore: '已恢复', delete: '已删除' }[action] || '操作成功';
    await afterChange(label);
  }

  async function doReportAction(action, id) {
    const ok = await ui.confirmBox(action === 'resolve' ? '标记这条举报为已处理？' : '忽略这条举报？', { ok: '确定', cancel: '取消' });
    if (!ok) return;
    await api('/api/admin/reports/' + encodeURIComponent(id) + '/' + action, { method: 'POST', body: {} });
    ui.toast(action === 'resolve' ? '已标记为已处理' : '已忽略', 'ok');
    try { await refreshStats(); } catch (e) { if (e.code === 'AUTH') return; }
    loadReports();
  }

  async function saveSettings() {
    const enabled = !!(document.getElementById('adm-upload-enabled') && document.getElementById('adm-upload-enabled').checked);
    const notice = document.getElementById('adm-upload-notice') ? document.getElementById('adm-upload-notice').value : '';
    const btn = document.getElementById('adm-save-settings');
    if (btn) btn.disabled = true;
    try {
      const d = await api('/api/admin/settings', { method: 'POST', body: { uploadEnabled: enabled, uploadNotice: notice } });
      state.settings = d.settings;
      ui.toast(enabled ? '已开启社区上传' : '已关闭社区上传', 'ok');
      await refreshStats();
      renderTab('settings');
    } catch (e) {
      if (e.code !== 'AUTH') ui.toast(e.message || '保存失败', 'bad');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function doLogin() {
    const input = document.getElementById('adm-key');
    const msg = document.getElementById('adm-login-msg');
    const btn = document.getElementById('adm-login-btn');
    const key = input ? input.value.trim() : '';
    if (!key) {
      if (msg) { msg.textContent = '请输入管理密钥'; msg.classList.add('show'); }
      return;
    }
    if (btn) btn.disabled = true;
    if (msg) { msg.textContent = '正在验证…'; msg.classList.add('show'); }
    try {
      const d = await api('/api/admin/login', { method: 'POST', body: { key: key } });
      saveToken(d.token);
      state.token = d.token;
      state.expiresAt = d.expiresAt;
      ui.toast('已进入管理后台', 'ok');
      MLS.app.render();
    } catch (e) {
      if (input) input.value = '';
      if (msg) { msg.textContent = e.message || '登录失败'; msg.classList.add('show'); }
      if (btn) btn.disabled = false;
    }
  }

  function logout() {
    saveToken('');
    state.token = '';
    state.expiresAt = 0;
    ui.toast('已退出管理后台', 'ok');
    MLS.app.render();
  }

  /* ---------- 事件绑定 ---------- */
  function bindLogin() {
    const btn = document.getElementById('adm-login-btn');
    const input = document.getElementById('adm-key');
    if (btn) btn.onclick = doLogin;
    if (input) input.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); doLogin(); } };
  }

  function bindDashboard() {
    const panel = document.getElementById('adm-panel');
    const tabs = document.getElementById('adm-tabs');
    const refresh = document.getElementById('adm-refresh');
    const logoutBtn = document.getElementById('adm-logout');
    if (refresh) refresh.onclick = refreshAll;
    if (logoutBtn) logoutBtn.onclick = logout;
    if (tabs) tabs.onclick = e => {
      const btn = e.target.closest('[data-adm-tab]');
      if (!btn) return;
      renderTab(btn.dataset.admTab);
    };
    if (!panel) return;

    const search = debounce(() => {
      if (state.tab !== 'queue' && state.tab !== 'library') return;
      const input = document.getElementById('adm-q');
      if (!input) return;
      const q = state.lists[state.tab];
      q.q = input.value.trim();
      q.page = 1;
      loadItems(state.tab);
    }, 350);

    panel.addEventListener('input', e => {
      if (e.target && e.target.id === 'adm-q') search();
    });

    panel.addEventListener('change', e => {
      const id = e.target && e.target.id;
      if (id === 'adm-status') { state.lists.library.status = e.target.value; state.lists.library.page = 1; loadItems('library'); }
      else if (id === 'adm-kind') {
        const mode = state.tab === 'queue' ? 'queue' : 'library';
        state.lists[mode].kind = e.target.value;
        state.lists[mode].page = 1;
        loadItems(mode);
      } else if (id === 'adm-subject') { state.lists.library.subject = e.target.value; state.lists.library.page = 1; loadItems('library'); }
      else if (id === 'adm-sort') {
        const mode = state.tab === 'queue' ? 'queue' : 'library';
        state.lists[mode].sort = e.target.value;
        state.lists[mode].page = 1;
        loadItems(mode);
      } else if (id === 'adm-report-status') {
        state.reportStatus = e.target.value;
        loadReports();
      }
    });

    panel.addEventListener('click', async e => {
      const jump = e.target.closest('[data-adm-jump]');
      if (jump) { renderTab(jump.dataset.admJump); return; }
      const retry = e.target.closest('[data-adm-retry]');
      if (retry) {
        if (retry.dataset.admRetry === 'reports') loadReports();
        else loadItems(retry.dataset.admRetry);
        return;
      }
      const page = e.target.closest('[data-adm-page]');
      if (page) {
        const mode = state.tab === 'queue' ? 'queue' : 'library';
        const n = Number(page.dataset.admPage);
        if (!Number.isFinite(n) || n < 1) return;
        state.lists[mode].page = n;
        loadItems(mode);
        return;
      }
      const save = e.target.closest('#adm-save-settings');
      if (save) { saveSettings(); return; }
      const reportBtn = e.target.closest('[data-adm-report]');
      if (reportBtn) {
        reportBtn.disabled = true;
        try { await doReportAction(reportBtn.dataset.admReport, reportBtn.dataset.id); }
        catch (err) { if (err.code !== 'AUTH') ui.toast(err.message || '操作失败', 'bad'); }
        finally { reportBtn.disabled = false; }
        return;
      }
      const actionBtn = e.target.closest('[data-adm-action]');
      if (actionBtn) {
        const menu = actionBtn.closest('.adm-more');
        if (menu) menu.removeAttribute('open');
        actionBtn.disabled = true;
        try { await doItemAction(actionBtn.dataset.admAction, actionBtn.dataset.id); }
        catch (err) { if (err.code !== 'AUTH') ui.toast(err.message || '操作失败', 'bad'); }
        finally { actionBtn.disabled = false; }
      }
    });
  }

  /* ---------- 页面入口 ---------- */
  window.Pages = window.Pages || {};

  window.Pages.admin = async function (id, route) {
    ensureCss();
    state.token = readToken();
    if (!state.token) {
      // 先探测后台是否配置了 ADMIN_KEY，避免用户白输一次密钥
      try {
        const h = await api('/api/health');
        if (h && h.admin && h.admin.enabled === false) {
          return loginHtml('服务端还没有配置 ADMIN_KEY，管理后台当前是禁用状态。', true);
        }
      } catch (e) {
        return loginHtml(e.message || '后端未启动');
      }
      return loginHtml('');
    }
    try {
      const [sess, d] = await Promise.all([
        api('/api/admin/session'),
        api('/api/admin/stats')
      ]);
      state.expiresAt = sess.expiresAt || 0;
      state.stats = d.stats;
      state.settings = d.settings;
      return dashboardHtml();
    } catch (e) {
      if (e.code === 'ADMIN_DISABLED') return loginHtml(e.message, true);
      if (e.code === 'AUTH') return loginHtml('登录已失效，请重新输入管理密钥。');
      return loginHtml(e.message || '后台加载失败');
    }
  };

  window.Pages.admin.mounted = function (id, route) {
    document.title = '管理后台 · 星汐学园';
    const mt = document.getElementById('mobile-page-title');
    if (mt) mt.textContent = '管理后台';
    if (!state.token || !document.getElementById('adm-panel')) {
      bindLogin();
      return;
    }
    bindDashboard();
    paintTabs();
    renderTab('overview');
  };
})();
