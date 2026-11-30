/* app.js —— 启动、路由、顶栏、底部导航、全局搜索、主题、队列联动
   页面约定：window.Pages[name](id, route) 返回 HTML 字符串；可挂 mounted(id, route)。 */
(function () {
  const MLS = window.MLS = window.MLS || {};
  const { esc, debounce } = MLS.util;
  const ui = MLS.ui, store = MLS.store, ai = MLS.ai, queue = MLS.queue, ingest = MLS.ingest, learn = MLS.learn;

  // PC 顶栏 6 个入口：首页 / 课程表 / 课程 / 错题 / 模拟 / 社区。
  // 学情已并入学园手账，指南在个人页有入口，社区改为一级导航。
  // 平板 / 手机的 5 项 Dock 仍由 TABS 控制，不随 NAV 变化。
  const NAV = [
    { href: '#/', label: '首页', short: '首页', icon: 'home', match: ['home'] },
    { href: '#/timetable', label: '课程表', short: '课表', icon: 'calendar', match: ['timetable'] },
    { href: '#/shelf', label: '课程', short: '课程', icon: 'book-open', match: ['shelf', 'course', 'upload', 'doc', 'english', 'kp', 'practice'] },
    { href: '#/wrongs', label: '错题', short: '错题', icon: 'target', match: ['wrongs', 'review'], badge: 'due' },
    { href: '#/exam', label: '模拟', short: '模拟', icon: 'exam', match: ['exam'] },
    { href: '#/community', label: '社区', short: '社区', icon: 'globe', match: ['community'] }
  ];
  const TABS = [
    { href: '#/', label: '首页', icon: 'home', match: ['home'] },
    { href: '#/timetable', label: '课表', icon: 'calendar', match: ['timetable'] },
    { href: '#/shelf', label: '课程', icon: 'book-open', match: ['shelf', 'course', 'upload', 'doc', 'english', 'kp', 'practice'] },
    { href: '#/wrongs', label: '复习', icon: 'target', match: ['wrongs', 'review'], badge: 'due' },
    { href: '#/profile', label: '手账', icon: 'user', match: ['profile', 'settings'], avatar: true }
  ];
  const TITLES = {
    home: '学园首页', shelf: '我的课程', course: '课程', upload: '上传课件', doc: '课件进度',
    profile: '学园手账', timetable: '课程表',
    kp: '知识点', practice: '练习', review: '今日复习', wrongs: '错题复习', exam: '模拟考',
    stats: '学情', settings: '设置', english: '英语空间', guide: '使用指南',
    community: '课程社区', admin: '管理后台'
  };

  function route() {
    const raw = location.hash.replace(/^#\/?/, '');
    const qi = raw.indexOf('?');
    const path = qi >= 0 ? raw.slice(0, qi) : raw;
    const query = new URLSearchParams(qi >= 0 ? raw.slice(qi + 1) : '');
    const seg = path.split('/').filter(Boolean);
    return {
      name: seg[0] || 'home',
      id: seg[1] ? decodeURIComponent(seg[1]) : null,
      rest: seg.slice(2),
      query: query,
      raw: raw
    };
  }
  // 内部跳转用 replace，避免每点一次导航就多一条浏览器历史；需要回退时用页面内返回按钮。
  const go = h => { if (h && location.hash !== h) location.replace(h); };

  let renderSeq = 0;
  let lastRouteKey = "";
  async function render() {
    const r = route();
    const seq = ++renderSeq;
    const view = document.getElementById('view');
    if (!view) return;
    // 只有真正换页时才清掉页面级浮层；同页队列刷新/主题重绘不打断阅读
    const routeKey = r.name + '/' + (r.id || '');
    if (routeKey !== lastRouteKey) {
      document.querySelectorAll('.formula-zoom-mask, .kp-sheet-mask, .kp-sheet, .drawer-mask, .drawer').forEach(el => el.remove());
      if (MLS.assistant && MLS.assistant.close) { try { MLS.assistant.close(); } catch (e) { } }
      if (MLS.music && MLS.music.close) { try { MLS.music.close(); } catch (e) { } }
      if (MLS.ui && MLS.ui.hideModal) { try { MLS.ui.hideModal(); } catch (e) { } }
      if (MLS.app && MLS.app.closeThemePop) { try { MLS.app.closeThemePop(); } catch (e) { } }
    }
    lastRouteKey = routeKey;
    // 学习页内切换章节时保留专注态，避免先闪回顶栏再由 mounted 恢复；
    // 离开学习页（或其他页面重绘）则强制退出。
    if (r.name !== 'kp') document.body.classList.remove('focus-mode');
    const page = (window.Pages || {})[r.name] || window.Pages.home;
    if (!page) return;
    try {
      const html = await page(r.id, r);
      if (seq !== renderSeq) return;
      view.classList.remove('page-in');
      view.innerHTML = html;
      void view.offsetWidth;
      view.classList.add('page-in');
      const pageTitle = TITLES[r.name] || '学园';
      document.title = pageTitle + ' · 星汐学园';
      document.body.dataset.page = r.name;
      const mt = document.getElementById('mobile-page-title');
      if (mt) mt.textContent = pageTitle;
      if (page.mounted) await page.mounted(r.id, r);
      if (seq !== renderSeq) return;
      MLS.tex.fitFormulas(view);
      requestAnimationFrame(() => MLS.tex.fitFormulas(view));
      setTimeout(() => MLS.tex.fitFormulas(view), 280);
    } catch (e) {
      console.error(e);
      if (seq !== renderSeq) return;
      view.innerHTML = '<div class="card warn"><h3>这个页面出错了</h3><p class="mini">' + esc(e.message || String(e)) + '</p>' +
        '<div class="row" style="margin-top:12px"><a class="btn primary" href="#/">回首页</a>' +
        '<button class="btn" onclick="location.reload()">刷新试试</button></div></div>';
    }
    markNav();
    paintBadges();
    paintProfile();
  }

  function markNav() {
    const name = route().name;
    document.querySelectorAll('#nav a, #tabbar a').forEach(a => {
      const ids = (a.dataset.match || '').split(',');
      const on = ids.indexOf(name) >= 0 || (name === 'home' && a.getAttribute('href') === '#/');
      a.classList.toggle('on', on);
      if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
  }

  async function paintBadges() {
    let n = 0;
    try { n = await learn.dueCount(); } catch (e) { n = 0; }
    document.querySelectorAll('[data-badge="due"]').forEach(a => {
      let b = a.querySelector('.nav-badge');
      if (!b) { b = document.createElement('em'); b.className = 'nav-badge'; a.appendChild(b); }
      b.textContent = n > 99 ? '99+' : String(n);
      b.style.display = n ? '' : 'none';
    });
  }

  /* ---------- 主题：星河手账白 / 羊皮魔法卷轴 / 静谧石墨灰 ---------- */
  const PALETTE_MAP = { sky: 'light', light: 'light', paper: 'sepia', sepia: 'sepia', night: 'dark', dark: 'dark' };
  function paletteOf(s) {
    s = s || {};
    if (PALETTE_MAP[s.palette]) return PALETTE_MAP[s.palette];
    const prefersDark = !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    if (s.theme === 'dark' || (s.theme === 'auto' && prefersDark)) return s.paper ? 'sepia' : 'dark';
    return s.paper ? 'sepia' : 'light';
  }
  function applyTheme(s) {
    const pal = paletteOf(s);
    const dark = pal === 'dark';
    const texture = ['clean', 'grid', 'stars'].indexOf(s.texture) >= 0 ? s.texture : 'dots';
    document.body.dataset.theme = pal;
    document.body.dataset.palette = pal;
    document.body.dataset.texture = texture === 'dots' ? 'dot' : texture;
    document.body.dataset.paper = texture;
    const bg = typeof s.bgImage === 'string' && /^data:image\//.test(s.bgImage) ? s.bgImage : '';
    document.body.classList.toggle('has-custom-bg', !!bg);
    document.documentElement.style.setProperty('--custom-bg', bg ? 'url("' + bg + '")' : 'none');
    const fontFamily = s.fontFamily === 'xiaobiaosong' ? 'fangsong' : (s.fontFamily || 'misans');
    document.body.dataset.font = fontFamily;
    document.body.dataset.latin = s.latinFont || 'sans';
    try {
      localStorage.setItem('mls:theme', pal);
      localStorage.setItem('mls:paper', texture);
      localStorage.setItem('mls:font', fontFamily);
      localStorage.setItem('mls:latin', s.latinFont || 'sans');
    } catch (e) { /* 隐私模式忽略 */ }
    document.body.classList.toggle('dark', dark);
    document.body.classList.toggle('pure-black', !!dark && !!s.pureBlack);
    document.body.classList.toggle('paper', pal === 'sepia');
    // 立绘不再提供“关闭”，只保留首页/手账里的折叠开关。
    const music = s.musicEnabled !== false;
    const orb = s.assistantOrbEnabled !== false;
    document.body.classList.remove('no-mascot');
    document.body.classList.toggle('no-music', !music);
    document.body.classList.toggle('no-assistant-orb', !orb);
    document.body.classList.toggle('liquid-glass', s.liquidGlass === true);
    // 主题变量挂在 body 上，html 拿不到；单独同步画布色，避免深色模式右侧露出浏览器默认纯黑。
    try {
      const canvasColor = getComputedStyle(document.body).getPropertyValue('--bg-canvas').trim();
      if (canvasColor) document.documentElement.style.backgroundColor = canvasColor;
    } catch (e) { /* ignore */ }
    if (!music && MLS.music && MLS.music.disable) { try { MLS.music.disable(); } catch (e) { } }
    const fs = Math.max(16, Math.min(20, Number(s.fontSize) || 16));
    document.documentElement.style.setProperty('--fs', fs + 'px');
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? '#16171A' : pal === 'sepia' ? '#F5F1E8' : '#F7F8FC');
    const btn = document.getElementById('btn-theme');
    if (btn) btn.innerHTML = ui.icon(dark ? 'moon' : pal === 'sepia' ? 'book-open' : 'sun');
  }

  let themePop = null;
  async function openThemePop() {
    const btn = document.getElementById('btn-theme');
    if (!btn) return;
    if (themePop) { closeThemePop(); return; }
    const s = await store.settings();
    const pal = paletteOf(s);
    const texture = ['clean', 'grid', 'stars'].indexOf(s.texture) >= 0 ? s.texture : 'dots';
    const html = '' +
      '<div class="tp-title">基底主题</div>' +
      '<div class="tp-palettes">' +
        [['light', '星河手账白', '清透学院风 · 默认'], ['sepia', '羊皮魔法卷轴', '暖纸护眼 · 长文阅读'], ['dark', '静谧石墨灰', '纯正中灰 · 夜间沉浸']].map(([id, name, desc]) =>
          '<button type="button" class="tp-pal' + (pal === id ? ' on' : '') + '" data-pal="' + id + '">' +
            '<span class="tp-swatch sw-' + id + '"></span><span><b>' + name + '</b><small>' + desc + '</small></span>' +
            (pal === id ? ui.icon('check') : '') + '</button>').join('') +
      '</div>' +
      '<div class="tp-title">纸张纹理</div>' +
      '<div class="tp-textures">' +
        [['dots', '点状手账纸'], ['stars', '星轨手账纸'], ['grid', '方格坐标纸'], ['clean', '纯净素面纸']].map(([id, name]) =>
          '<button type="button" class="chip tp-tex' + (texture === id ? ' on' : '') + '" data-tex="' + id + '">' + name + '</button>').join('') +
      '</div>' +
      '<div class="tp-foot"><a href="#/settings" onclick="MLS.app.closeThemePop()">更多外观与字体设置</a></div>';
    themePop = document.createElement('div');
    themePop.className = 'theme-pop';
    themePop.innerHTML = html;
    document.body.appendChild(themePop);
    const r = btn.getBoundingClientRect();
    themePop.style.top = (r.bottom + 8) + 'px';
    themePop.style.right = Math.max(12, window.innerWidth - r.right) + 'px';
    themePop.querySelectorAll('[data-pal]').forEach(b => {
      b.onclick = async () => {
        const p = b.dataset.pal;
        const next = await store.saveSettings({ palette: p, theme: p === 'dark' ? 'dark' : 'light', paper: p === 'sepia' });
        applyTheme(next);
        closeThemePop();
        ui.toast(p === 'dark' ? '已切换到静谧石墨灰' : p === 'sepia' ? '已切换到羊皮魔法卷轴' : '已切换到星河手账白');
      };
    });
    themePop.querySelectorAll('[data-tex]').forEach(b => {
      b.onclick = async () => {
        const next = await store.saveSettings({ texture: b.dataset.tex });
        applyTheme(next);
        themePop.querySelectorAll('.tp-tex').forEach(x => x.classList.toggle('on', x.dataset.tex === b.dataset.tex));
      };
    });
    setTimeout(() => document.addEventListener('click', outsideThemePop), 0);
  }
  function outsideThemePop(e) {
    if (!themePop) return;
    if (themePop.contains(e.target) || e.target.closest('#btn-theme')) return;
    closeThemePop();
  }
  function closeThemePop() {
    document.removeEventListener('click', outsideThemePop);
    if (themePop) { themePop.remove(); themePop = null; }
  }

  async function toggleTheme() { openThemePop(); }

  /* ---------- 资料 ---------- */
  let profilePaintSeq = 0;
  async function paintProfile() {
    const seq = ++profilePaintSeq;
    const p = await store.profile();
    if (seq !== profilePaintSeq) return;
    const avatar = document.getElementById('avatar-slot');
    const nick = document.getElementById('nickname-slot');
    const inner = p.avatar
      ? '<img alt="" src="' + p.avatar + '">'
      : (p.nickname ? esc(p.nickname.slice(0, 1)) : ui.icon('user'));
    if (avatar) avatar.innerHTML = inner;
    if (nick) nick.textContent = p.nickname || '未设置昵称';
    const tabAvatar = document.getElementById('tab-avatar-slot');
    if (tabAvatar) {
      tabAvatar.innerHTML = p.avatar
        ? '<img alt="" src="' + p.avatar + '">'
        : (p.nickname ? esc(p.nickname.slice(0, 1)) : ui.icon('user'));
    }
  }

  /* ---------- 导航 ---------- */
  function navHtml(list, withLabels) {
    return list.map(n => {
      if (n.avatar) {
        return '<a href="' + n.href + '" data-match="' + n.match.join(',') + '"' + (n.badge ? ' data-badge="' + n.badge + '"' : '') + '>' +
          '<span class="tab-avatar-wrap"><span class="tab-avatar-fallback" id="tab-avatar-slot">' + ui.icon('user') + '</span></span>' +
          '<span>' + n.label + '</span>' +
          '<i class="tab-avatar-dot" id="tab-avatar-dot" aria-hidden="true"></i>' +
        '</a>';
      }
      return '<a href="' + n.href + '" data-match="' + n.match.join(',') + '"' + (n.badge ? ' data-badge="' + n.badge + '"' : '') + '>' +
        ui.icon(n.icon) +
        (withLabels ? '<span>' + n.label + '</span>' : '<span>' + n.short + '</span>') +
      '</a>';
    }).join('');
  }

  function initNav() {
    const nav = document.getElementById('nav');
    const tab = document.getElementById('tabbar');
    if (nav) nav.innerHTML = navHtml(NAV, true);
    if (tab) tab.innerHTML = navHtml(TABS, true);
    // 顶栏/底栏导航不写历史记录；页面内具体课程/知识点链接仍保留正常回退。
    document.addEventListener('click', e => {
      const a = e.target.closest && e.target.closest('#nav a[href^="#/"], #tabbar a[href^="#/"]');
      if (!a || a.target === '_blank' || a.hasAttribute('download')) return;
      e.preventDefault();
      go(a.getAttribute('href'));
    });
  }

  /* ---------- 全局搜索 ---------- */
  const search = { overlay: null, input: null, results: null, items: [], idx: 0, open: false, loadedAt: 0, index: null };

  async function loadSearchIndex() {
    if (search.index && Date.now() - search.loadedAt < 8000) return search.index;
    const [courses, kps] = await Promise.all([store.courses(), store.all('kps')]);
    const courseById = {};
    courses.forEach(c => { courseById[c.id] = c; });
    search.index = {
      courses: courses.slice().sort((a, b) => (a.kind === 'builtin' ? -1 : 1) - (b.kind === 'builtin' ? -1 : 1) || String(a.title).localeCompare(String(b.title), 'zh')),
      kps: kps.map(k => ({ kp: k, course: courseById[k.courseId] || null }))
    };
    search.loadedAt = Date.now();
    return search.index;
  }

  function initSearch() {
    search.overlay = document.getElementById('search-overlay');
    search.input = document.getElementById('search-input');
    search.results = document.getElementById('search-results');
    if (!search.overlay) return;
    document.getElementById('btn-search').onclick = openSearch;
    search.overlay.addEventListener('click', e => { if (e.target === search.overlay) closeSearch(); });
    search.input.addEventListener('input', debounce(() => paintSearch(search.input.value), 70));
    search.input.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); closeSearch(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); moveSearch(1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); moveSearch(-1); }
      else if (e.key === 'Enter') { e.preventDefault(); pickSearch(search.idx); }
    });
  }
  async function openSearch() {
    if (!search.overlay) return;
    search.open = true;
    search.overlay.classList.remove('hidden');
    search.input.value = '';
    search.input.focus();
    await paintSearch('');
  }
  function closeSearch() {
    if (!search.overlay) return;
    search.open = false;
    search.overlay.classList.add('hidden');
  }
  function searchIcon(kind) {
    return ui.icon(kind === 'course' ? 'book' : 'brain');
  }
  async function paintSearch(q) {
    const idx = await loadSearchIndex();
    const needle = String(q || '').trim().toLowerCase();
    const courseHits = needle
      ? idx.courses.filter(c => (c.title + ' ' + (c.author || '') + ' ' + (c.kind === 'builtin' ? '内置' : '我的课件')).toLowerCase().indexOf(needle) >= 0).slice(0, 6)
      : idx.courses.slice(0, 6);
    let kpPool = idx.kps;
    if (needle) kpPool = kpPool.filter(x => (x.kp.name + ' ' + (x.kp.summary || '') + ' ' + (x.kp.tags || []).join(' ')).toLowerCase().indexOf(needle) >= 0);
    const kpHits = kpPool.slice(0, needle ? 14 : 8);
    const items = [];
    let html = '';
    if (courseHits.length) {
      html += '<div class="search-group-title">课程</div>';
      courseHits.forEach(c => {
        items.push('#/course/' + encodeURIComponent(c.id));
        html += '<button type="button" class="search-item" data-href="#/course/' + encodeURIComponent(c.id) + '">' +
          '<span class="si-icon">' + searchIcon('course') + '</span>' +
          '<span class="si-body"><b>' + esc(c.title) + '</b><span>' + (c.kind === 'builtin' ? '内置课程' : '我的课件') + ' · ' + (c.kpCount || 0) + ' 个知识点</span></span>' +
          '<span class="tag sub">课程</span></button>';
      });
    }
    if (kpHits.length) {
      html += '<div class="search-group-title">知识点</div>';
      kpHits.forEach(x => {
        items.push('#/kp/' + encodeURIComponent(x.kp.id));
        html += '<button type="button" class="search-item" data-href="#/kp/' + encodeURIComponent(x.kp.id) + '">' +
          '<span class="si-icon">' + searchIcon('kp') + '</span>' +
          '<span class="si-body"><b>' + esc(x.kp.name) + '</b><span>' + esc(x.kp.summary || (x.course ? x.course.title : '')) + '</span></span>' +
          '<span class="tag sub">' + esc(x.course ? x.course.title.slice(0, 12) : '') + '</span></button>';
      });
    }
    if (!items.length) html = '<div class="search-empty">没有找到「' + esc(q) + '」<br><span class="mini">试试课程名、知识点名或标签</span></div>';
    search.results.innerHTML = html;
    search.items = items;
    search.items.forEach((href, i) => {
      const el = search.results.querySelectorAll('.search-item')[i];
      if (!el) return;
      el.onclick = () => { closeSearch(); go(href); };
      el.onmouseenter = () => setSearchSel(i);
    });
    setSearchSel(0);
  }
  function setSearchSel(i) {
    search.idx = Math.max(0, Math.min(search.items.length - 1, i || 0));
    search.results.querySelectorAll('.search-item').forEach((el, k) => el.classList.toggle('sel', k === search.idx));
  }
  function moveSearch(d) {
    if (!search.items.length) return;
    setSearchSel((search.idx + d + search.items.length) % search.items.length);
    const el = search.results.querySelectorAll('.search-item')[search.idx];
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
  }
  function pickSearch(i) {
    const href = search.items[i];
    if (!href) return;
    closeSearch();
    go(href);
  }

  /* ---------- 引擎状态胶囊 ---------- */
  function paintAi(st) {
    const pill = document.getElementById('ai-pill');
    if (!pill) return;
    pill.classList.remove('on', 'off', 'byok');
    let text = '配置 API Key';
    if (!st.available) { pill.classList.add('off'); text = '后端离线'; }
    else if (st.byok) { pill.classList.add('byok'); text = '密钥已就绪'; }
    else if (st.serverEnabled) { pill.classList.add('on'); text = '密钥已就绪'; }
    else { pill.classList.add('off'); text = '配置 API Key'; }
    const t = pill.querySelector('.ai-pill-text');
    if (t) t.textContent = text;
    pill.setAttribute('aria-label', text);
    pill.title = st.available
      ? (st.byok ? '使用你浏览器里保存的 Key（模型：' + (st.model || '自定义') + '）' : st.serverEnabled ? '使用站长公共 Key（模型：' + (st.model || '') + '）' : '还没配置 API Key：点这里去设置')
      : '本地后端没启动：先运行 node server/index.js';
    const dot = document.getElementById('tab-avatar-dot');
    if (dot) dot.style.display = (!st.available || (!st.byok && !st.serverEnabled)) ? '' : 'none';
  }

  /* ---------- 启动 ---------- */
  async function boot() {
    initNav();
    initSearch();
    const s = await store.settings();
    applyTheme(s);
    await paintProfile();

    ingest.registerHandlers();
    queue.start();
    ai.probe().then(paintAi);
    if (MLS.assistant) MLS.assistant.init();
    if (MLS.music) MLS.music.init({ button: '#btn-music' });

    document.getElementById('btn-profile').onclick = () => go('#/profile');
    document.getElementById('btn-theme').onclick = toggleTheme;
    document.getElementById('ai-pill').onclick = () => go('#/settings?focus=ai');

    window.addEventListener('hashchange', render);
    await render();

    ingest.seedBuiltin().then(r => {
      if (r.seeded) { paintBadges(); if (route().name === 'home' || route().name === 'shelf') render(); }
    }).catch(e => console.warn('[builtin] seed failed', e));

    queue.on('change', () => {
      const r = route();
      const ae = document.activeElement;
      const typing = ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable);
      if (!typing && (r.name === 'course' || r.name === 'doc' || r.name === 'home' || r.name === 'shelf')) {
        clearTimeout(window.__queueTick);
        window.__queueTick = setTimeout(render, 700);
      }
    });

    // 全局键盘：/ 或 Ctrl+K 搜索
    document.addEventListener('keydown', e => {
      const tag = (e.target && e.target.tagName || '').toLowerCase();
      const typing = tag === 'input' || tag === 'textarea' || (e.target && e.target.isContentEditable);
      if ((e.key === '/' && !typing) || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k')) {
        e.preventDefault();
        openSearch();
      }
      if (e.key === 'Escape' && search.open) closeSearch();
    });

    const mq = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)');
    if (mq && mq.addEventListener) mq.addEventListener('change', () => store.settings().then(applyTheme));
  }

  MLS.app = {
    boot, render, refresh: render, go, route, applyTheme, paintProfile, paintBadges, paintAi,
    openSearch, closeSearch, toggleTheme, openThemePop, closeThemePop, paletteOf
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
