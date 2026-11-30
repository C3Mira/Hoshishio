/* pages/settings.js —— 设置中心（v2）
   我的资料 /伴学引擎 BYOK / 外观 / 学习偏好 / 引擎状态详情 / 备份与分享（JSON + WebDAV）/ 危险操作
   约定：页面只在本文件里做 DOM 事件绑定（mounted），数据全部走 MLS.store / MLS.ai。
   Key 只存本机 IndexedDB（meta.aiConfig），调用时由后端透传，不写数据库、不写日志。 */
(function () {
  const MLS = window.MLS;
  const { esc, bytes } = MLS.util;
  const ui = MLS.ui, store = MLS.store, ai = MLS.ai, learn = MLS.learn;
  const PRESETS = ai.PRESETS || [];
  const AI_ROLES = ai.ROLES || [];
  const MAX_TPL_NAME = 40, MAX_TPL_TEXT = 2000, MAX_TEMPLATES = 20;
  const PACK_FORMAT = 'mls3-course-pack';
  const PACK_VERSION = 3;

  /* 外观：三套基底主题 + 三种纸张纹理（新大纲命名） */
  const PALETTES = [
    { id: 'light', name: '星河手账白', brief: '清透学院风 · 默认浅色' },
    { id: 'sepia', name: '羊皮魔法卷轴', brief: '暖纸护眼 · 长时间阅读' },
    { id: 'dark', name: '静谧石墨灰', brief: '纯正中灰 · 夜间不刺眼' }
  ];
  const TEXTURES = [
    { id: 'dots', name: '点状手账纸' },
    { id: 'stars', name: '星轨手账纸' },
    { id: 'grid', name: '方格坐标纸' },
    { id: 'clean', name: '纯净素面纸' }
  ];
  const CN_FONTS = [
    { id: 'misans', name: 'MiSans 黑体', sample: '永' },
    { id: 'kai', name: '楷体', sample: '永' },
    { id: 'fangsong', name: '仿宋', sample: '永' },
    { id: 'system', name: '系统字体', sample: '永' }
  ];
  const LATIN_FONTS = [
    { id: 'times', name: 'Times New Roman', sample: 'Aa' },
    { id: 'sans', name: '无衬线', sample: 'Aa' },
    { id: 'mono', name: '等宽', sample: 'Aa' }
  ];
  const PALETTE_MAP = { sky: 'light', light: 'light', paper: 'sepia', sepia: 'sepia', night: 'dark', dark: 'dark' };
  function paletteOf(s) {
    s = s || {};
    if (MLS.app && typeof MLS.app.paletteOf === 'function') return MLS.app.paletteOf(s);
    if (PALETTE_MAP[s.palette]) return PALETTE_MAP[s.palette];
    const prefersDark = !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    if (s.theme === 'dark' || (s.theme === 'auto' && prefersDark)) return s.paper ? 'sepia' : 'dark';
    return s.paper ? 'sepia' : 'light';
  }
  function textureOf(s) {
    s = s || {};
    if (s.texture === 'clean' || s.texture === 'grid' || s.texture === 'stars') return s.texture;
    return 'dots';
  }
  function legacyForPalette(pal) {
    if (pal === 'dark' || pal === 'night') return { theme: 'dark', paper: false, pureBlack: false };
    if (pal === 'sepia' || pal === 'paper') return { theme: 'light', paper: true, pureBlack: false };
    return { theme: 'light', paper: false, pureBlack: false };
  }

  /* ================= 小工具 ================= */

  function profilesDefs() {
    const p = (MLS.ingest && MLS.ingest.PROFILES) || {};
    if (p.zero) return p;
    return {
      zero: { name: '零基础保姆', brief: '用最通俗的比喻和最详细的步骤拆解每一个知识点。' },
      exam: { name: '考前突击划重点', brief: '只提炼高频考点、必背公式、常考题型与答题模板。' },
      engineering: { name: '工科/代码实战', brief: '重点解析底层逻辑、应用场景与常见踩坑点。' },
      custom: { name: '自定义提示词', brief: '用你自己保存的模板拆解课件。' }
    };
  }

  function safeAvatar(v) {
    if (typeof v !== 'string' || v.length > 2000000) return '';
    return /^data:image\/(?:png|jpe?g|webp|gif);base64,[a-z0-9+/=\s]+$/i.test(v) ? v : '';
  }
  function maskKey(k) {
    const s = String(k || '');
    if (!s) return '';
    if (s.length <= 10) return '••••••';
    return s.slice(0, 4) + '…' + s.slice(-4);
  }
  function ymd(d) {
    const x = d || new Date();
    return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0');
  }
  function fmtClock(ts) {
    try { return new Date(ts).toLocaleString('zh-CN', { hour12: false }); } catch (e) { return '—'; }
  }

  /* ================= WebDAV 自动备份（模块级计时器，切页后仍然工作） ================= */
  const AUTO_GROUPS = [
    { key: 'profile', label: '个人资料' },
    { key: 'settings', label: '外观与偏好' },
    { key: 'prompts', label: '提示词模板' },
    { key: 'courses', label: '课程与文档' },
    { key: 'kps', label: '知识点' },
    { key: 'questions', label: '题目与题型' },
    { key: 'progress', label: '练习与掌握度' },
    { key: 'wrongs', label: '错题与单词卡' },
    { key: 'exams', label: '模拟考记录' },
    { key: 'timetable', label: '课程表与倒计时' },
    { key: 'english', label: '英语阅读偏好' }
  ];
  const AUTO_DEFAULT_GROUPS = AUTO_GROUPS.map(g => g.key);

  function davTargetOf(c) {
    const base = /\/$/.test(c.url) ? c.url : c.url + '/';
    return base + String(c.path || '').replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/');
  }
  function davAuthOf(c) {
    return 'Basic ' + btoa(unescape(encodeURIComponent((c.user || '') + ':' + (c.pass || ''))));
  }

  async function autoBackupPack(groups) {
    const sel = new Set(Array.isArray(groups) && groups.length ? groups : AUTO_DEFAULT_GROUPS);
    const has = k => sel.has(k);
    const [profile, settings, courses, docs, kps, questions, attempts, mastery, wrongs, cards, exams,
      prompts, timetable, countdowns, timetableConfig, continueMeta, metaRows] = await Promise.all([
      store.profile(), store.settings(),
      has('courses') ? store.courses() : [], has('courses') ? store.all('docs') : [],
      has('kps') ? store.all('kps') : [], has('questions') ? store.all('questions') : [],
      has('progress') ? store.allAttempts() : [], has('progress') ? store.allMastery() : [],
      has('wrongs') ? store.all('wrongs') : [], has('wrongs') ? store.all('cards') : [],
      has('exams') ? store.all('exams') : [],
      has('prompts') ? store.getMeta('promptProfiles', []) : [],
      has('timetable') ? store.getMeta('timetable', []) : [],
      has('timetable') ? store.getMeta('countdowns', []) : [],
      has('timetable') ? store.getMeta('timetableConfig', {}) : {},
      has('progress') ? store.getMeta('continue', null) : null,
      store.all('meta')
    ]);
    const englishPos = {};
    if (has('english')) {
      (Array.isArray(metaRows) ? metaRows : []).forEach(r => {
        if (!r || !/^englishPos:[^:]+$/.test(String(r.k || ''))) return;
        const p = r.v && Number(r.v.p);
        if (Number.isFinite(p)) englishPos[String(r.k).slice(0, 160)] = { p: Math.max(0, Math.round(p)), at: Number(r.v.at) || Date.now() };
      });
    }
    const qtypes = Array.from(new Set((questions || []).map(q => String((q && q.type) || 'unknown'))));
    return {
      format: PACK_FORMAT, version: PACK_VERSION, app: '星汐学园', at: Date.now(),
      profile: has('profile') ? { nickname: String(profile.nickname || '').slice(0, 24), avatar: safeAvatar(profile.avatar), createdAt: profile.createdAt || null } : {},
      settings: has('settings') ? {
        palette: paletteOf(settings), texture: textureOf(settings), theme: settings.theme,
        fontSize: settings.fontSize, pureBlack: settings.pureBlack, paper: settings.paper,
        fontFamily: settings.fontFamily, latinFont: settings.latinFont, bgImage: settings.bgImage || '',
        mascotEnabled: settings.mascotEnabled !== false, musicEnabled: settings.musicEnabled !== false,
        assistantOrbEnabled: settings.assistantOrbEnabled !== false, liquidGlass: settings.liquidGlass === true,
        autoExtract: settings.autoExtract, chunkSize: settings.chunkSize, shelfView: settings.shelfView,
        shelfPageSize: settings.shelfPageSize, promptProfile: settings.promptProfile,
        promptCustom: settings.promptCustom || '', dailyGoal: settings.dailyGoal
      } : {},
      promptProfiles: (Array.isArray(prompts) ? prompts : []).slice(0, 20),
      meta: {
        courseOrder: has('courses') ? await store.getMeta('courseOrder', []) : [],
        pinnedCourses: has('courses') ? await store.getMeta('pinnedCourses', []) : [],
        timetable: Array.isArray(timetable) ? timetable : [],
        countdowns: Array.isArray(countdowns) ? countdowns : [],
        timetableConfig: timetableConfig && typeof timetableConfig === 'object' ? timetableConfig : {},
        continue: continueMeta && typeof continueMeta === 'object' ? continueMeta : null
      },
      schema: { version: PACK_VERSION, questionTypes: qtypes, tables: {
        courses: courses.length, docs: docs.length, kps: kps.length, questions: questions.length,
        attempts: attempts.length, mastery: mastery.length, wrongs: wrongs.length, cards: cards.length, exams: exams.length
      } },
      english: has('english') ? { fontSize: Number(await store.getMeta('englishFont', 17)) || 17, positions: englishPos } : { fontSize: 17, positions: {} },
      courses, docs, kps, questions, attempts, mastery, wrongs, cards, exams, assets: []
    };
  }

  let autoTimer = null, autoBusy = false;
  async function runAutoBackup(reason) {
    if (autoBusy) return { skipped: 'busy' };
    autoBusy = true;
    try {
      const cfg = await store.getMeta('webdav', {});
      if (!cfg || (!cfg.auto && reason !== 'manual')) return { skipped: 'off' };
      if (!cfg.url || !cfg.path || !cfg.user) return { skipped: 'config' };
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return { skipped: 'offline' };
      const interval = Math.max(5, Number(cfg.intervalMin) || 180) * 60000;
      const lastAt = Number(cfg.lastAt) || 0;
      const lastTry = Number(cfg.lastTry) || 0;
      if (reason !== 'manual') {
        if (Date.now() - lastAt < interval) return { skipped: 'interval' };
        if (Date.now() - lastTry < 5 * 60000) return { skipped: 'backoff' };
      }
      const pack = await autoBackupPack(cfg.autoGroups);
      const body = JSON.stringify(pack);
      await store.setMeta('webdav', Object.assign({}, cfg, { lastTry: Date.now() }));
      const r = await fetch(davTargetOf(cfg), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: davAuthOf(cfg) },
        body
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      await store.setMeta('webdav', Object.assign({}, cfg, { lastAt: Date.now(), lastTry: Date.now(), lastStatus: 'ok', lastError: '' }));
      return { ok: true, bytes: body.length };
    } catch (e) {
      try {
        const cfg = await store.getMeta('webdav', {});
        await store.setMeta('webdav', Object.assign({}, cfg, { lastTry: Date.now(), lastStatus: 'bad', lastError: String(e.message || e) }));
      } catch (_) { }
      return { error: String(e.message || e) };
    } finally {
      autoBusy = false;
    }
  }
  function startAutoBackup() {
    if (autoTimer) clearInterval(autoTimer);
    autoTimer = setInterval(() => { runAutoBackup('tick'); }, 60000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') runAutoBackup('visible');
    });
    setTimeout(() => { runAutoBackup('boot'); }, 5000);
  }
  MLS.autoBackup = { run: runAutoBackup, start: startAutoBackup, groups: AUTO_GROUPS };
  startAutoBackup();
  // 健康检查兜底超时：静态托管或后端挂住时，不让设置页一直转圈
  function probeSoft(ms) {
    return Promise.race([
      ai.probe().catch(() => ai.state),
      new Promise(resolve => setTimeout(() => resolve(ai.state), ms || 3000))
    ]);
  }
  function publicLimit(st) {
    const n = Number(st && st.publicDailyLimit) || Number(st && st.limits && st.limits.daily) || 0;
    return n > 0 ? n : 0;
  }
  function limitText(st) {
    if (!st || !st.available) return '—';
    const n = publicLimit(st);
    return n > 0 ? n + ' 次/天' : '不限';
  }
  function normUrl(u) { return String(u || '').replace(/\/+$/, '').toLowerCase(); }
  function detectPreset(cfg) {
    cfg = cfg || {};
    if (cfg.baseUrl) {
      const hit = PRESETS.find(p => p.baseUrl && normUrl(p.baseUrl) === normUrl(cfg.baseUrl));
      return hit ? hit.id : 'custom';
    }
    if (cfg.provider && PRESETS.some(p => p.id === cfg.provider)) return cfg.provider;
    return '';
  }
  function normalizeBase(v) {
    let s = String(v || '').trim();
    if (s && !/^https?:\/\//i.test(s)) s = 'https://' + s;
    return s.replace(/\/+$/, '');
  }
  function baseError(v) {
    if (!v) return '';
    let u;
    try { u = new URL(v); } catch (e) { return 'API 地址不是合法 URL，例如 https://api.deepseek.com/v1'; }
    if (!/^https?:$/.test(u.protocol)) return 'API 地址只支持 http / https';
    return '';
  }
  function truncate(s, n) {
    s = String(s || '').replace(/\s+/g, ' ').trim();
    return s.length > n ? s.slice(0, n) + '…' : s;
  }

  /* ================= 提示词模板 ================= */

  function activeProfile(settings, tpls) {
    const pp = settings && settings.promptProfile;
    const P = profilesDefs();
    if (pp && typeof pp === 'object') {
      const hit = tpls.find(t => t.id === pp.id);
      if (hit) return { type: 'tpl', tpl: hit };
      if (pp.text) return { type: 'tpl', tpl: { id: pp.id || '', name: pp.name || '自定义', text: String(pp.text) } };
      if (pp.id && P[pp.id]) return { type: 'builtin', id: pp.id };
      return { type: 'tpl', tpl: { id: pp.id || '', name: pp.name || '自定义', text: '' } };
    }
    if (typeof pp === 'string') {
      if (P[pp]) return { type: 'builtin', id: pp };
      const hit = tpls.find(t => t.id === pp);
      if (hit) return { type: 'tpl', tpl: hit };
      return { type: 'text', text: pp };
    }
    return { type: 'builtin', id: 'zero' };
  }

  function profileLabel(active) {
    const P = profilesDefs();
    if (active.type === 'builtin') return (P[active.id] && P[active.id].name) || active.id;
    if (active.type === 'tpl') return active.tpl.name || '自定义模板';
    return '自定义文本';
  }

  function profileRowsHtml(settings, tpls) {
    const P = profilesDefs();
    const active = activeProfile(settings, tpls);
    return ['zero', 'exam', 'engineering', 'custom'].map(id => {
      const p = P[id] || { name: id, brief: '' };
      let on = false;
      let brief = p.brief || '';
      if (id === 'custom') {
        on = active.type === 'tpl' || active.type === 'text';
        brief = tpls.length
          ? '用下方自己保存的模板（已有 ' + tpls.length + ' 个）；点这里默认选第一个'
          : '还没有自定义模板，点下方「新增模板」开始写';
      } else {
        on = active.type === 'builtin' && active.id === id;
      }
      return '<button type="button" class="set-profile-row' + (on ? ' on' : '') + '" data-profile="' + id + '" aria-pressed="' + (on ? 'true' : 'false') + '">' +
        '<span class="set-radio" aria-hidden="true"></span>' +
        '<span class="set-profile-body"><b>' + esc(p.name) + '</b><span class="mini">' + esc(brief) + '</span></span>' +
        '<span class="tag ' + (id === 'custom' ? 'purple' : 'sub') + '">' + (id === 'custom' ? '自定义' : '内置') + '</span>' +
      '</button>';
    }).join('');
  }

  function tplListHtml(tpls, settings) {
    const active = activeProfile(settings, tpls);
    if (!tpls.length) {
      return '<div class="set-empty mini">还没有自定义模板。例如：「先给生活比喻，再列公式，最后带我做一道例题」。</div>';
    }
    return tpls.map(t => {
      const on = active.type === 'tpl' && active.tpl && active.tpl.id === t.id;
      return '<div class="set-tpl' + (on ? ' on' : '') + '">' +
        '<div class="set-tpl-main"><b>' + esc(t.name) + '</b><span class="mini">' + esc(truncate(t.text, 120)) + '</span></div>' +
        '<div class="set-tpl-actions">' +
          '<button type="button" class="btn sm' + (on ? ' primary' : '') + '" data-tpl-act="use" data-tpl-id="' + esc(t.id) + '">' + (on ? '使用中' : '使用') + '</button>' +
          '<button type="button" class="btn sm" data-tpl-act="edit" data-tpl-id="' + esc(t.id) + '">编辑</button>' +
          '<button type="button" class="btn sm ghost" data-tpl-act="del" data-tpl-id="' + esc(t.id) + '">删除</button>' +
        '</div>' +
      '</div>';
    }).join('');
  }

  /* ================= 引擎状态 ================= */

  function statusCell(label, value, tone, sub) {
    return '<div class="set-stat-cell">' +
      '<span>' + esc(label) + '</span>' +
      '<b' + (tone ? ' class="set-t-' + tone + '"' : '') + '>' + esc(value) + '</b>' +
      (sub ? '<em>' + esc(sub) + '</em>' : '') +
    '</div>';
  }

  function aiHeadTag(st) {
    if (!st.available) return '<span class="tag warn">后端离线</span>';
    if (st.byok) return '<span class="tag ok">自带 Key</span>';
    if (st.serverEnabled) return '<span class="tag blue">公共额度</span>';
    return '<span class="tag warn">未配置</span>';
  }

  function aiStatusHtml(st, cfg) {
    cfg = cfg || {};
    const online = !!st.available;
    const mode = !online ? '未连接' : st.byok ? '自带 Key' : st.serverEnabled ? '公共额度' : '未配置';
    const modeTone = !online ? 'bad' : st.byok ? 'brand' : st.serverEnabled ? 'ok' : 'bad';
    const model = st.byok ? (cfg.model || '后端默认') : (st.model || '—');
    const line = online
      ? (st.byok
        ? '正在使用你保存在本机的 Key，不受公共额度限制。请求经本地后端转发，Key 不落盘。'
        : st.serverEnabled
          ? '当前使用站长公共 Key（' + (publicLimit(st) > 0 ? '每日 ' + publicLimit(st) + ' 次' : '未限制额度') + '）。填自己的 Key 可以避免限流，也更安全。'
          : '后端在线，但没有任何可用 Key：在下方填自己的 Key，或让站长配置 server/.env。')
      : '连不上本地后端' + (st.error ? '（' + st.error + '）' : '') + '：先双击「启动后端.bat」或运行 node server/index.js。';
    return '<div class="set-status-grid">' +
      statusCell('后端', online ? '在线' : '离线', online ? 'ok' : 'bad', online ? '/api/health 正常' : '未响应') +
      statusCell('当前模式', mode, modeTone, st.byok ? 'BYOK' : (online && st.serverEnabled ? '站长兜底' : '')) +
      statusCell('模型', model, '', st.byok ? '你填写的模型' : '服务端 .env 配置') +
      statusCell('公共额度', limitText(st), '', '仅公共 Key 计数') +
    '</div>' +
    '<div class="set-status-line ' + (online ? 'ok' : 'bad') + '">' + ui.icon(online ? 'check' : 'x') + '<span>' + esc(line) + '</span></div>';
  }

  function aiDetailHtml(st, cfg) {
    cfg = cfg || {};
    const origin = (typeof location !== 'undefined' && location.origin && location.origin !== 'null')
      ? location.origin : 'file://（建议通过本地后端打开）';
    const rows = [
      ['后端地址', origin],
      ['健康状态', st.available ? '正常（/api/health 可访问）' : ('离线' + (st.error ? '：' + st.error : ''))],
      ['当前模型', st.model || '—'],
      ['公共额度', st.available ? (publicLimit(st) > 0 ? publicLimit(st) + ' 次/天（按 IP）' : '未限制') : '—'],
      ['BYOK 状态', cfg.apiKey ? '已保存（' + maskKey(cfg.apiKey) + '）' : '未保存，走公共额度'],
      ['最近检测', st.checkedAt ? fmtClock(st.checkedAt) : '—']
    ];
    return rows.map(r => '<div class="set-kv-row"><span>' + esc(r[0]) + '</span><b>' + esc(r[1]) + '</b></div>').join('');
  }

  function localStatsHtml(t) {
    return [
      ['课程', t.courses], ['知识点', t.kps], ['题目', t.questions], ['练习', t.attempts],
      ['错题', t.wrongs], ['单词卡', t.cards], ['模拟考', t.exams]
    ].map(x => '<div class="set-stat-cell"><span>' + esc(x[0]) + '</span><b>' + esc(String(x[1])) + '</b></div>').join('');
  }

  /* ================= 备份 pack（v2） ================= */

  function abToBase64(buf) {
    if (!buf) return '';
    if (typeof buf === 'string') return buf;
    let bytesArr;
    if (buf instanceof ArrayBuffer) bytesArr = new Uint8Array(buf);
    else if (ArrayBuffer.isView(buf)) bytesArr = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    else return '';
    const parts = [];
    const CH = 0x8000;
    for (let i = 0; i < bytesArr.length; i += CH) {
      parts.push(String.fromCharCode.apply(null, bytesArr.subarray(i, i + CH)));
    }
    return btoa(parts.join(''));
  }
  function base64ToAb(s) {
    const bin = atob(String(s || '').replace(/\s+/g, ''));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out.buffer;
  }

  async function snapshot(includePdf) {
    const [profile, settings, courses, docs, kps, questions, attempts, mastery, wrongs, cards, exams, tplsRaw, courseOrder, pinnedCourses, timetable, countdowns, timetableConfig, continueMeta, metaRows] = await Promise.all([
      store.profile(), store.settings(), store.courses(), store.all('docs'), store.all('kps'), store.all('questions'),
      store.allAttempts(), store.allMastery(), store.all('wrongs'), store.all('cards'), store.all('exams'),
      store.getMeta('promptProfiles', []), store.getMeta('courseOrder', []), store.getMeta('pinnedCourses', []),
      store.getMeta('timetable', []), store.getMeta('countdowns', []), store.getMeta('timetableConfig', {}),
      store.getMeta('continue', null), store.all('meta')
    ]);
    const englishPos = {};
    (Array.isArray(metaRows) ? metaRows : []).forEach(r => {
      if (!r || !/^englishPos:[^:]+$/.test(String(r.k || ''))) return;
      const p = r.v && Number(r.v.p);
      if (Number.isFinite(p)) englishPos[String(r.k).slice(0, 160)] = { p: Math.max(0, Math.round(p)), at: Number(r.v.at) || Date.now() };
    });
    const englishFont = Number(await store.getMeta('englishFont', 17));
    const promptProfiles = (Array.isArray(tplsRaw) ? tplsRaw : [])
      .filter(t => t && typeof t === 'object' && t.id && t.name && typeof t.text === 'string')
      .slice(0, MAX_TEMPLATES)
      .map(t => ({ id: String(t.id).slice(0, 80), name: String(t.name).slice(0, MAX_TPL_NAME), text: String(t.text).slice(0, MAX_TPL_TEXT) }));
    const pack = {
      format: PACK_FORMAT,
      version: PACK_VERSION,
      app: '星汐学园',
      at: Date.now(),
      profile: { nickname: String(profile.nickname || '').slice(0, 24), avatar: safeAvatar(profile.avatar), createdAt: profile.createdAt || null },
      settings: {
        palette: paletteOf(settings), texture: textureOf(settings),
        theme: settings.theme, fontSize: settings.fontSize, pureBlack: settings.pureBlack,
        paper: settings.paper, fontFamily: settings.fontFamily, latinFont: settings.latinFont,
        bgImage: settings.bgImage || '',
        mascotEnabled: settings.mascotEnabled !== false,
        musicEnabled: settings.musicEnabled !== false,
        assistantOrbEnabled: settings.assistantOrbEnabled !== false,
        liquidGlass: settings.liquidGlass === true,
        autoExtract: settings.autoExtract, chunkSize: settings.chunkSize,
        shelfView: settings.shelfView, shelfPageSize: settings.shelfPageSize, promptProfile: settings.promptProfile,
        promptCustom: settings.promptCustom || '', dailyGoal: settings.dailyGoal
      },
      promptProfiles: promptProfiles,
      meta: {
        courseOrder: Array.isArray(courseOrder) ? courseOrder.slice(0, 500) : [],
        pinnedCourses: Array.isArray(pinnedCourses) ? pinnedCourses.slice(0, 500) : [],
        timetable: Array.isArray(timetable) ? timetable.slice(0, 500) : [],
        countdowns: Array.isArray(countdowns) ? countdowns.slice(0, 200) : [],
        timetableConfig: timetableConfig && typeof timetableConfig === 'object' ? timetableConfig : {},
        continue: continueMeta && typeof continueMeta === 'object' ? continueMeta : null
      },
      schema: {
        version: PACK_VERSION,
        questionTypes: Array.from(new Set((questions || []).map(q => String((q && q.type) || 'unknown')))),
        tables: {
          courses: (courses || []).length, docs: (docs || []).length, kps: (kps || []).length,
          questions: (questions || []).length, attempts: (attempts || []).length, mastery: (mastery || []).length,
          wrongs: (wrongs || []).length, cards: (cards || []).length, exams: (exams || []).length
        },
        meta: ['profile', 'settings', 'promptProfiles', 'courseOrder', 'pinnedCourses', 'continue', 'timetable', 'countdowns', 'timetableConfig'],
        features: ['avatar', 'knowledge-points', 'question-types', 'timetable', 'countdowns', 'custom-background', 'music', 'mascot']
      },
      english: {
        fontSize: Number.isFinite(englishFont) ? Math.max(12, Math.min(30, englishFont)) : 17,
        positions: englishPos
      },
      courses: courses,
      docs: docs,
      kps: kps,
      questions: questions.map(q => Object.assign({}, q, { verify: q.verify == null ? null : q.verify })),
      attempts: attempts,
      mastery: mastery,
      wrongs: wrongs,
      cards: cards,
      exams: exams,
      assets: []
    };
    if (includePdf) {
      const assets = await store.all('assets');
      pack.assets = assets.map(a => {
        let buf = '';
        try { buf = abToBase64(a && a.buf); } catch (e) { buf = ''; }
        return buf ? { id: a.id, pageCount: Number(a.pageCount) || 0, buf: buf } : null;
      }).filter(Boolean);
    }
    return pack;
  }

  function countPack(pack) {
    const n = v => Array.isArray(v) ? v.length : 0;
    const meta = pack && pack.meta && typeof pack.meta === 'object' ? pack.meta : {};
    const qtypeLabel = x => x === 'choice' ? 'choice' : x === 'fill' ? 'fill' : x === 'short' ? 'short' : x === 'open' ? 'open' : 'other';
    const qtypes = Array.from(new Set((Array.isArray(pack.questions) ? pack.questions : []).map(q => qtypeLabel(String((q && q.type) || 'unknown')))));
    return {
      profile: !!(pack.profile && (pack.profile.nickname || pack.profile.avatar)),
      settings: !!(pack.settings && typeof pack.settings === 'object'),
      prompts: n(pack.promptProfiles),
      courses: n(pack.courses), docs: n(pack.docs), kps: n(pack.kps), questions: n(pack.questions),
      attempts: n(pack.attempts), mastery: n(pack.mastery),
      wrongs: n(pack.wrongs), cards: n(pack.cards), exams: n(pack.exams),
      timetable: n(meta.timetable), countdowns: n(meta.countdowns),
      english: (pack.english && typeof pack.english === 'object') ? 1 + Object.keys(pack.english.positions || {}).length : 0,
      assets: n(pack.assets), questionTypes: qtypes
    };
  }

  const RESTORE_GROUPS = [
    { key: 'profile', label: '个人资料与头像', desc: '昵称、头像、创建时间', count: c => c.profile ? 1 : 0 },
    { key: 'settings', label: '外观与学习偏好', desc: '主题、字体、背景、每日目标与功能开关', count: c => c.settings ? 1 : 0 },
    { key: 'prompts', label: '自定义提示词模板', desc: '个人学习指令库', count: c => c.prompts },
    { key: 'courses', label: '课程与课件文档', desc: '课程、解析文本页、封面与排序', count: c => c.courses + c.docs },
    { key: 'kps', label: '知识点与讲解', desc: '含历史版本、原文片段与公式', count: c => c.kps },
    { key: 'questions', label: '题目与题型', desc: '选择题 / 填空题 / 简答题与答案', count: c => c.questions },
    { key: 'progress', label: '练习记录与掌握度', desc: '作答记录、掌握等级、复习时间', count: c => c.attempts + c.mastery },
    { key: 'wrongs', label: '错题与单词卡', desc: '错因、斩杀进度、艾宾浩斯卡片', count: c => c.wrongs + c.cards },
    { key: 'exams', label: '模拟考记录', desc: '试卷快照、作答与得分', count: c => c.exams },
    { key: 'english', label: '英语阅读偏好', desc: '阅读字号与每篇文章的阅读位置', count: c => c.english },
    { key: 'timetable', label: '课程表与考试倒计时', desc: '排课、学期配置、倒计时目标', count: c => c.timetable + c.countdowns },
    { key: 'assets', label: 'PDF / 原始课件', desc: '体积较大，可选恢复', count: c => c.assets }
  ];

  function restoreDialogHtml(pack, source) {
    const c = countPack(pack);
    const ver = Number(pack.version) || 1;
    const future = ver > PACK_VERSION;
    const date = pack.at ? new Date(Number(pack.at)).toLocaleString('zh-CN') : '未知时间';
    const qtypeNames = { choice: '选择', fill: '填空', short: '简答', open: '解答', other: '其他' };
    const qtypes = (c.questionTypes || []).map(x => qtypeNames[x] || '其他').join(' / ');
    const rows = RESTORE_GROUPS.map(g => {
      const n = g.count(c);
      const extra = g.key === 'questions' && qtypes ? '（' + esc(qtypes) + '）' : '';
      return '<label class="restore-group' + (n ? '' : ' is-empty') + '">' +
        '<input type="checkbox" data-restore-group="' + esc(g.key) + '"' + (n ? ' checked' : ' disabled') + '>' +
        '<span class="rg-body"><b>' + esc(g.label) + '</b><em>' + esc(g.desc) + extra + '</em></span>' +
        '<span class="rg-count">' + (n ? n + ' 项' : '无') + '</span>' +
      '</label>';
    }).join('');
    return '<div class="restore-dialog">' +
      '<h3>恢复备份</h3>' +
      '<div class="mini restore-source">来源：' + esc(source || '本地文件') + ' · v' + ver + ' · ' + esc(date) + '</div>' +
      '<div class="restore-summary">' +
        '<span class="tag blue">' + c.courses + ' 门课程</span>' +
        '<span class="tag">' + c.kps + ' 个知识点</span>' +
        '<span class="tag">' + c.questions + ' 道题</span>' +
        '<span class="tag gold">' + c.timetable + ' 节排课</span>' +
        (c.assets ? '<span class="tag warn">' + c.assets + ' 份原件</span>' : '') +
      '</div>' +
      (future ? '<div class="restore-warn">这份备份来自更新版本 v' + ver + '。将自动使用兼容模式，只恢复本机能识别的字段，未来新增内容会跳过。</div>' : '') +
      '<div class="set-block-head restore-groups-head"><b>选择恢复内容</b>' +
        '<span class="row"><button type="button" class="btn sm" id="restore-all">全选</button><button type="button" class="btn sm ghost" id="restore-none">清空</button></span>' +
      '</div>' +
      '<div class="restore-groups">' + rows + '</div>' +
      '<label class="set-check restore-compat"><input type="checkbox" id="restore-compat"' + (future ? ' checked disabled' : ' checked') + '> 兼容模式：按本版已知字段恢复，未知字段不参与界面渲染</label>' +
      '<div class="restore-mode">' +
        '<b>同 ID 冲突</b>' +
        '<label><input type="radio" name="restore-mode" value="merge" checked> 覆盖本机同 ID</label>' +
        '<label><input type="radio" name="restore-mode" value="keep"> 只补充缺失，保留本机已有</label>' +
      '</div>' +
      '<div class="mini restore-note">API Key、WebDAV 密码不会从备份恢复；恢复后请在设置里重新填写。个人资料与外观会按选中项合并。</div>' +
      '<div class="ce-actions">' +
        '<button type="button" class="btn" id="restore-cancel">取消</button>' +
        '<button type="button" class="btn primary" id="restore-ok">开始恢复</button>' +
      '</div>' +
    '</div>';
  }

  function openRestoreDialog(pack, source) {
    return new Promise(resolve => {
      ui.modal(restoreDialogHtml(pack, source), { hideClose: true });
      const boxes = Array.prototype.slice.call(document.querySelectorAll('[data-restore-group]'));
      const all = document.getElementById('restore-all');
      const none = document.getElementById('restore-none');
      const cancel = document.getElementById('restore-cancel');
      const ok = document.getElementById('restore-ok');
      let done = false;
      const finish = v => { if (done) return; done = true; ui.hideModal(); resolve(v); };
      if (all) all.onclick = () => boxes.forEach(b => { if (!b.disabled) b.checked = true; });
      if (none) none.onclick = () => boxes.forEach(b => { if (!b.disabled) b.checked = false; });
      if (cancel) cancel.onclick = () => finish(null);
      if (ok) ok.onclick = () => {
        const selected = boxes.filter(b => b.checked).map(b => b.getAttribute('data-restore-group'));
        if (!selected.length) { ui.toast('至少选择一项要恢复的内容'); return; }
        const compatEl = document.getElementById('restore-compat');
        const modeEl = document.querySelector('[name="restore-mode"]:checked');
        finish({ selected: selected, compat: !!(compatEl && compatEl.checked), mode: modeEl ? modeEl.value : 'merge' });
      };
    });
  }

  function sanitizeImportedSettings(src) {
    const out = {};
    if (!src || typeof src !== 'object') return out;
    if (['auto', 'light', 'dark'].indexOf(src.theme) >= 0) out.theme = src.theme;
    const fs = Number(src.fontSize);
    if (fs >= 13 && fs <= 22) out.fontSize = fs;
    ['pureBlack', 'paper', 'autoExtract', 'mascotEnabled', 'musicEnabled', 'assistantOrbEnabled', 'liquidGlass'].forEach(k => {
      if (typeof src[k] === 'boolean') out[k] = src[k];
    });
    if (PALETTE_MAP[src.palette]) out.palette = PALETTE_MAP[src.palette];
    if (src.texture === 'dot') out.texture = 'dots';
    else if (['dots', 'clean', 'grid', 'stars'].indexOf(src.texture) >= 0) out.texture = src.texture;
    if (src.fontFamily === 'xiaobiaosong') out.fontFamily = 'fangsong';
    else if (['misans', 'kai', 'fangsong', 'system'].indexOf(src.fontFamily) >= 0) out.fontFamily = src.fontFamily;
    if (['times', 'sans', 'mono'].indexOf(src.latinFont) >= 0) out.latinFont = src.latinFont;
    if (typeof src.bgImage === 'string' && (!src.bgImage || (/^data:image\//.test(src.bgImage) && src.bgImage.length < 4 * 1024 * 1024))) out.bgImage = src.bgImage;
    // 旧备份只有 theme/paper：先推导成新配色，再把旧字段同步成一致值
    if (!out.palette) {
      if (out.paper) out.palette = 'sepia';
      else if (out.theme === 'dark') out.palette = 'dark';
      else if (out.theme === 'light') out.palette = 'light';
    }
    if (out.palette) Object.assign(out, legacyForPalette(out.palette));
    const chunk = Number(src.chunkSize);
    if (chunk >= 500 && chunk <= 20000) out.chunkSize = Math.round(chunk);
    if (['grid', 'list'].indexOf(src.shelfView) >= 0) out.shelfView = src.shelfView;
    const sps = Number(src.shelfPageSize);
    if (sps === 0 || sps === 6 || sps === 12 || sps === 24) out.shelfPageSize = sps;
    const goal = Number(src.dailyGoal);
    if (goal >= 1 && goal <= 500) out.dailyGoal = Math.round(goal);
    const pp = src.promptProfile;
    if (typeof pp === 'string' && pp.length <= 500) {
      out.promptProfile = pp;
    } else if (pp && typeof pp === 'object' && typeof pp.text === 'string' && pp.text.length <= MAX_TPL_TEXT) {
      out.promptProfile = String(pp.id || 'custom').slice(0, 80);
      out.promptCustom = pp.text.slice(0, MAX_TPL_TEXT);
    }
    if (typeof src.promptCustom === 'string' && src.promptCustom.length <= MAX_TPL_TEXT) {
      out.promptCustom = src.promptCustom;
    }
    return out;
  }

  async function restorePack(pack, opts) {
    opts = opts || {};
    if (!pack || pack.format !== PACK_FORMAT) throw new Error('这不是星汐学园导出的课程包');
    const ver = Number(pack.version) || 1;
    const selected = new Set(Array.isArray(opts.selected) ? opts.selected : (opts.selected instanceof Set ? Array.from(opts.selected) : []));
    const has = key => !selected.size || selected.has(key);
    const compat = !!opts.compat || ver > PACK_VERSION;
    if (ver > PACK_VERSION && !opts.compat) throw new Error('这份备份来自更新版本 v' + ver + '，请勾选兼容模式后再恢复。');
    const mode = opts.mode === 'keep' ? 'keep' : 'merge';

    const putTable = async (storeName, list, keyName) => {
      const arr = (Array.isArray(list) ? list : []).filter(x => x && typeof x === 'object' && x[keyName] != null).slice(0, 50000);
      if (!arr.length) return 0;
      if (mode === 'keep') {
        const existing = new Set((await store.all(storeName)).map(x => x && x[keyName]).filter(k => k != null));
        const filtered = arr.filter(x => !existing.has(x[keyName]));
        for (let i = 0; i < filtered.length; i += 400) await store.putMany(storeName, filtered.slice(i, i + 400));
        return filtered.length;
      }
      for (let i = 0; i < arr.length; i += 400) await store.putMany(storeName, arr.slice(i, i + 400));
      return arr.length;
    };
    const putStringArray = async (key, incoming) => {
      const arr = (Array.isArray(incoming) ? incoming : []).filter(x => typeof x === 'string').slice(0, 500);
      const local = await store.getMeta(key, []);
      const base = Array.isArray(local) ? local.filter(x => typeof x === 'string') : [];
      if (mode === 'keep') {
        const merged = base.concat(arr.filter(x => base.indexOf(x) < 0));
        await store.setMeta(key, merged);
        return merged.length;
      }
      const merged = Array.from(new Set(arr.concat(base)));
      await store.setMeta(key, merged);
      return merged.length;
    };
    const putObjects = async (key, incoming, max) => {
      const arr = (Array.isArray(incoming) ? incoming : []).filter(x => x && typeof x === 'object' && x.id).slice(0, max || 500);
      const local = await store.getMeta(key, []);
      const base = Array.isArray(local) ? local : [];
      const map = {};
      base.forEach(x => { if (x && x.id) map[x.id] = x; });
      arr.forEach(x => { if (!map[x.id] || mode === 'merge') map[x.id] = x; });
      const merged = Object.keys(map).map(k => map[k]);
      await store.setMeta(key, merged);
      return merged.length;
    };

    // 个人资料：合并昵称/头像；keep 模式只补缺失字段
    if (has('profile') && pack.profile && typeof pack.profile === 'object') {
      const nick = String(pack.profile.nickname || '').slice(0, 24);
      const avatar = safeAvatar(pack.profile.avatar);
      const local = await store.profile();
      const patch = {};
      if (nick && (mode === 'merge' || !local.nickname)) patch.nickname = nick;
      if (avatar && (mode === 'merge' || !local.avatar)) patch.avatar = avatar;
      const created = Number(pack.profile.createdAt);
      if (Number.isFinite(created) && created > 0 && (mode === 'merge' || !local.createdAt)) patch.createdAt = created;
      if (Object.keys(patch).length) await store.saveProfile(patch);
    }
    const incomingSettings = has('settings') ? sanitizeImportedSettings(pack.settings) : {};
    const localSettings = await store.settings();
    const patch = {};
    Object.keys(incomingSettings).forEach(k => {
      if (mode !== 'keep' || localSettings[k] === undefined) patch[k] = incomingSettings[k];
    });
    if (Object.keys(patch).length) await store.saveSettings(patch);

    // 自定义模板：按 id 合并；keep 模式保留本机同 id
    let promptCount = 0;
    if (has('prompts')) {
      const incomingTpls = (Array.isArray(pack.promptProfiles) ? pack.promptProfiles : [])
        .filter(x => x && typeof x === 'object' && x.id && /^[\w:.-]{1,80}$/.test(String(x.id)) && x.name && typeof x.text === 'string')
        .slice(0, MAX_TEMPLATES)
        .map(x => ({ id: String(x.id).slice(0, 80), name: String(x.name).slice(0, MAX_TPL_NAME), text: String(x.text).slice(0, MAX_TPL_TEXT) }));
      if (incomingTpls.length) {
        const localTpls = await store.getMeta('promptProfiles', []);
        const map = {};
        (Array.isArray(localTpls) ? localTpls : []).forEach(x => { if (x && x.id) map[x.id] = x; });
        incomingTpls.forEach(x => { if (!map[x.id] || mode === 'merge') map[x.id] = x; });
        const merged = Object.keys(map).map(k => map[k]).slice(0, MAX_TEMPLATES);
        await store.setMeta('promptProfiles', merged);
        promptCount = incomingTpls.length;
      }
    }

    const meta = pack.meta && typeof pack.meta === 'object' ? pack.meta : {};
    let coursesOrder = 0, pinned = 0, timetable = 0, countdowns = 0;
    if (has('courses')) {
      coursesOrder = await putStringArray('courseOrder', meta.courseOrder);
      pinned = await putStringArray('pinnedCourses', meta.pinnedCourses);
    }
    if (has('progress') && meta.continue && typeof meta.continue === 'object') {
      const local = await store.getMeta('continue', null);
      if (mode === 'merge' || !local) await store.setMeta('continue', meta.continue);
    }
    if (has('timetable')) {
      timetable = await putObjects('timetable', meta.timetable, 500);
      countdowns = await putObjects('countdowns', meta.countdowns, 200);
      if (meta.timetableConfig && typeof meta.timetableConfig === 'object') {
        const localCfg = await store.getMeta('timetableConfig', null);
        if (mode !== 'keep' || !localCfg) await store.setMeta('timetableConfig', meta.timetableConfig);
      }
    }

    const counts = {};
    counts.courses = has('courses') ? await putTable('courses', pack.courses, 'id') : 0;
    counts.docs = has('courses') ? await putTable('docs', pack.docs, 'id') : 0;
    counts.kps = has('kps') ? await putTable('kps', pack.kps, 'id') : 0;
    counts.questions = has('questions') ? await putTable('questions', pack.questions, 'id') : 0;
    counts.attempts = has('progress') ? await putTable('attempts', pack.attempts, 'id') : 0;
    counts.mastery = has('progress') ? await putTable('mastery', pack.mastery, 'kpId') : 0;
    counts.wrongs = has('wrongs') ? await putTable('wrongs', pack.wrongs, 'id') : 0;
    counts.cards = has('wrongs') ? await putTable('cards', pack.cards, 'id') : 0;
    counts.exams = has('exams') ? await putTable('exams', pack.exams, 'id') : 0;

    let englishCount = 0;
    if (has('english') && pack.english && typeof pack.english === 'object') {
      const fs = Number(pack.english.fontSize);
      if (Number.isFinite(fs) && fs >= 12 && fs <= 30) {
        await store.setMeta('englishFont', Math.round(fs));
        englishCount++;
      }
      const pos = pack.english.positions && typeof pack.english.positions === 'object' ? pack.english.positions : {};
      for (const k of Object.keys(pos).slice(0, 500)) {
        if (!/^englishPos:[^:]{1,120}$/.test(k)) continue;
        const p = Number(pos[k] && pos[k].p);
        if (!Number.isFinite(p) || p < 0) continue;
        if (mode === 'keep' && await store.getMeta(k, null)) continue;
        await store.setMeta(k, { p: Math.round(p), at: Number(pos[k] && pos[k].at) || Date.now() });
        englishCount++;
      }
    }

    let assetCount = 0;
    let assetBytes = 0;
    if (has('assets')) {
      const assets = (Array.isArray(pack.assets) ? pack.assets : []).slice(0, 200);
      for (const a of assets) {
        if (!a || !a.id) continue;
        if (assetCount >= 80) break;
        if (mode === 'keep' && await store.get('assets', String(a.id))) continue;
        let buf = a.buf;
        try {
          if (typeof buf === 'string' && buf) {
            if (buf.length > 96 * 1024 * 1024) continue;
            assetBytes += buf.length;
            if (assetBytes > 320 * 1024 * 1024) break;
            buf = base64ToAb(buf);
          }
          else if (buf instanceof ArrayBuffer) buf = buf;
          else if (ArrayBuffer.isView(buf)) buf = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
          else continue;
          await store.put('assets', { id: String(a.id), pageCount: Number(a.pageCount) || 0, buf: buf });
          assetCount++;
        } catch (e) { /* 单个原件损坏不影响其它数据 */ }
      }
    }

    // 模板选择随包丢失时回退到内置模板
    if (typeof patch.promptProfile === 'string' && patch.promptProfile.indexOf('tpl:') === 0) {
      const exist = await store.getMeta('promptProfiles', []);
      if (!Array.isArray(exist) || !exist.some(x => x && x.id === patch.promptProfile)) {
        await store.saveSettings({ promptProfile: 'zero', promptCustom: '' });
      }
    }

    return Object.assign({
      version: ver, compat: compat, mode: mode,
      profile: has('profile') ? 1 : 0, settings: Object.keys(patch).length ? 1 : 0,
      prompts: promptCount, coursesOrder: coursesOrder, pinned: pinned,
      timetable: timetable, countdowns: countdowns, english: englishCount, assets: assetCount
    }, counts);
  }

  /* ================= 页面 HTML ================= */

  function profileSection(profile, streak, today, st) {
    const avatar = safeAvatar(profile.avatar);
    const initial = profile.nickname ? esc(profile.nickname.slice(0, 1)) : ui.icon('user');
    const keyReady = !!(st && st.available && (st.byok || st.serverEnabled));
    return '<section class="card set-card set-profile-hero" id="set-profile">' +
      '<img class="set-hero-art" src="img/shio-reading.webp" alt="汐·书页中的立绘">' +
      '<div class="set-card-head">' +
        '<div class="set-card-title"><span class="set-ico">' + ui.icon('user') + '</span>' +
          '<div><h2>我的资料</h2><div class="mini">昵称和头像只存在本机，导出备份时随课程包带走。</div></div></div>' +
        '<span class="tag ' + (keyReady ? 'ok' : 'gold') + '">' + (keyReady ? '密钥已就绪' : '配置 API Key') + '</span>' +
        '<span class="tag">本机</span>' +
      '</div>' +
      '<div class="set-profile">' +
        '<div class="avatar-slot set-avatar" id="pf-avatar">' + (avatar ? '<img alt="" src="' + esc(avatar) + '">' : initial) + '</div>' +
        '<div class="set-profile-main">' +
          '<label class="set-label" for="pf-nick">昵称</label>' +
          '<input type="text" id="pf-nick" maxlength="24" autocomplete="nickname" placeholder="比如：小李" value="' + esc(profile.nickname || '') + '">' +
          '<div class="row set-actions">' +
            '<input type="file" id="pf-file" accept="image/*" class="hidden">' +
            '<label for="pf-file" class="btn sm">' + ui.icon('user') + ' 换头像</label>' +
            '<button type="button" class="btn sm primary" id="pf-save">保存昵称</button>' +
            '<button type="button" class="btn sm ghost" id="pf-clear">清除头像</button>' +
          '</div>' +
          '<div class="mini">头像会先压缩到 240px 再存进 IndexedDB，一般只有几 KB。</div>' +
          '<div class="set-profile-badges">' +
            '<span class="tag gold">' + ui.icon('flame') + ' 连续 ' + (Number(streak && streak.days) || 0) + ' 天</span>' +
            '<span class="tag blue">' + ui.icon('clock') + ' 今日 ' + (Number(today && today.minutes) || 0) + ' 分钟</span>' +
          '</div>' +
        '</div>' +
      '</div>' +
    '</section>';
  }

  function roleStatusOf(rc) {
    if (!rc || !rc.enabled) return { dot: 'muted', text: '未启用 · 沿用上方默认配置' };
    if (rc.apiKey) return { dot: 'ok', text: '已启用 · 使用此角色的 Key' };
    return { dot: 'warn', text: '已启用 · 未填 Key，走公共额度' };
  }

  function rolesSummary(roles) {
    roles = roles || {};
    const on = AI_ROLES.filter(r => roles[r.id] && roles[r.id].enabled);
    if (!on.length) return '全部沿用默认（可选）';
    return '已启用 ' + on.length + ' 个：' + on.map(r => r.name).join(' / ');
  }

  function roleCardHtml(role, rc) {
    rc = rc || {};
    const st = roleStatusOf(rc);
    const id = role.id;
    return '<div data-role="' + esc(id) + '" style="display:grid;gap:10px;padding:12px;border:1px solid var(--line);border-radius:14px;background:var(--card)">' +
      '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">' +
        '<span class="set-status-dot ' + st.dot + '" data-role-dot></span>' +
        '<b style="font-size:14px">' + esc(role.name) + '</b>' +
        '<span class="mini" style="margin:0">' + esc(role.brief || '') + '</span>' +
        '<div class="seg" style="margin-left:auto">' +
          '<button type="button" data-role-enabled="1" class="' + (rc.enabled ? 'on' : '') + '" aria-pressed="' + (rc.enabled ? 'true' : 'false') + '">启用</button>' +
          '<button type="button" data-role-enabled="0" class="' + (rc.enabled ? '' : 'on') + '" aria-pressed="' + (rc.enabled ? 'false' : 'true') + '">沿用默认</button>' +
        '</div>' +
      '</div>' +
      '<div class="mini" data-role-mode style="margin:0">' + esc(st.text) + '</div>' +
      '<div class="set-field">' +
        '<label class="set-label" for="set-role-' + esc(id) + '-base">Base URL</label>' +
        '<input type="url" id="set-role-' + esc(id) + '-base" data-role-field="baseUrl" spellcheck="false" autocomplete="off" placeholder="https://api.deepseek.com/v1（留空用后端默认）" value="' + esc(rc.baseUrl || '') + '">' +
      '</div>' +
      '<div class="set-field">' +
        '<label class="set-label" for="set-role-' + esc(id) + '-key">API Key</label>' +
        '<div class="set-keyrow">' +
          '<input type="password" id="set-role-' + esc(id) + '-key" data-role-field="apiKey" spellcheck="false" autocomplete="new-password" placeholder="sk-…（留空走公共额度）" value="' + esc(rc.apiKey || '') + '">' +
          '<button type="button" class="btn sm" data-role-eye aria-label="显示或隐藏此角色的 API Key">显示</button>' +
        '</div>' +
      '</div>' +
      '<div class="set-field">' +
        '<label class="set-label" for="set-role-' + esc(id) + '-model">模型名</label>' +
        '<input type="text" id="set-role-' + esc(id) + '-model" data-role-field="model" spellcheck="false" autocomplete="off" placeholder="deepseek-chat（留空用后端默认）" value="' + esc(rc.model || '') + '">' +
      '</div>' +
      '<div class="row set-actions" style="margin-top:0">' +
        '<button type="button" class="btn sm primary" data-role-act="save">保存</button>' +
        '<button type="button" class="btn sm" data-role-act="test">测试此角色</button>' +
        '<button type="button" class="btn sm ghost" data-role-act="clear">清除 Key</button>' +
      '</div>' +
      '<div class="set-result" data-role-result role="status" aria-live="polite"></div>' +
    '</div>';
  }

  function roleSectionHtml(roles) {
    roles = roles || {};
    const on = AI_ROLES.filter(r => roles[r.id] && roles[r.id].enabled);
    return '<details class="set-fold" id="set-ai-roles" style="margin-top:14px">' +
      '<summary>' +
        '<span class="set-status-dot ' + (on.length ? 'ok' : 'muted') + '" id="set-ai-roles-dot"></span>' +
        '<b>任务模型</b>' +
        '<em id="set-ai-roles-summary">' + esc(rolesSummary(roles)) + '</em>' +
        '<span class="set-fold-action">展开</span>' +
      '</summary>' +
      '<div class="set-form">' +
        '<div class="mini">可选：让扫描、课件抽取、问汐、模拟卷分别使用不同模型或 Key。未启用的任务沿用上方 API 配置；这里的 Key 同样只存本机 IndexedDB，不写入备份。</div>' +
        '<div style="display:grid;gap:10px">' + AI_ROLES.map(r => roleCardHtml(r, roles[r.id])).join('') + '</div>' +
      '</div>' +
    '</details>';
  }

  function aiSection(st, cfg, roles) {
    const presetActive = detectPreset(cfg);
    return '<section class="card set-card set-ai-card" id="set-ai" tabindex="-1">' +
      '<div class="set-card-head">' +
        '<div class="set-card-title"><span class="set-ico ai">' + ui.icon('sparkles') + '</span>' +
          '<div><h2>伴学引擎（BYOK）</h2><div class="mini">汐 · 伴学笔记负责抽知识点、讲解、出题与批改；用自己的 Key 或公共额度。</div></div></div>' +
        '<span id="set-ai-headtag">' + aiHeadTag(st) + '</span>' +
      '</div>' +
      '<div id="set-ai-status">' + aiStatusHtml(st, cfg) + '</div>' +

      '<div class="set-onboard" id="set-onboard"' + (st.enabled ? ' style="display:none"' : '') + '>' +
        '<b>四步接入自己的模型（推荐，不限公共额度）</b>' +
        '<ol class="set-steps">' +
          '<li><span>1</span><div>选一个厂商：点下方厂商胶囊，自动填好 API 地址与模型名</div></li>' +
          '<li><span>2</span><div>粘贴该厂商控制台里的 API Key（Key 不会被厂商胶囊覆盖）</div></li>' +
          '<li><span>3</span><div>点【测试连接】，看到「连接成功」再保存</div></li>' +
          '<li><span>4</span><div>点【保存并启用】，顶栏胶囊会变成「密钥已就绪」</div></li>' +
        '</ol>' +
        '<div class="mini">没有 Key？也可以先用公共额度体验，但每天次数有限。</div>' +
      '</div>' +

      '<details class="set-fold" id="set-ai-fields"' + (cfg.apiKey ? '' : ' open') + '>' +
        '<summary>' +
          '<span class="set-status-dot ' + (cfg.apiKey ? 'ok' : 'muted') + '"></span>' +
          '<b>' + (cfg.apiKey ? 'API 配置已保存' : '填写 API 地址与 Key') + '</b>' +
          '<em>' + esc(cfg.apiKey ? ((cfg.baseUrl || '后端默认地址') + ' · ' + (cfg.model || '后端默认模型')) : '保存后自动折叠，点这里修改') + '</em>' +
          '<span class="set-fold-action">' + (cfg.apiKey ? '修改' : '展开') + '</span>' +
        '</summary>' +
      '<div class="set-form">' +
        '<div class="set-presets-head"><b>选择厂商</b><span class="mini">点一下填入地址与模型；已填的 Key 保持不变</span></div>' +
        '<div class="set-chips" id="set-ai-presets">' +
          PRESETS.map(p => '<button type="button" class="chip' + (presetActive === p.id ? ' on' : '') + '" data-preset="' + esc(p.id) + '" title="' + esc(p.hint || '') + '">' + esc(p.name) + '</button>').join('') +
        '</div>' +
        '<div class="mini set-preset-hint" id="set-ai-preset-hint">' +
          (presetActive ? '已选择：' + esc(((PRESETS.find(p => p.id === presetActive) || {}).name || '自定义')) + '。也可以继续手动修改地址与模型。' : '提示：任何 OpenAI 兼容端点都可以。') +
        '</div>' +

        '<div class="set-field">' +
          '<label class="set-label" for="set-ai-base">API 地址（Base URL）</label>' +
          '<input type="url" id="set-ai-base" spellcheck="false" autocomplete="off" placeholder="https://api.deepseek.com/v1" value="' + esc(cfg.baseUrl || '') + '">' +
          '<div class="mini">填到 /v1 为止（如果地址已经包含 /chat/completions 也支持）；留空则用后端默认地址。</div>' +
        '</div>' +
        '<div class="set-field">' +
          '<label class="set-label" for="set-ai-key">API Key</label>' +
          '<div class="set-keyrow">' +
            '<input type="password" id="set-ai-key" spellcheck="false" autocomplete="new-password" placeholder="sk-…" value="' + esc(cfg.apiKey || '') + '">' +
            '<button type="button" class="btn sm" id="set-ai-eye" aria-label="显示或隐藏 API Key">显示</button>' +
          '</div>' +
          '<div class="mini">只保存在本机浏览器；请求时经本地后端透传，用后即弃。</div>' +
        '</div>' +
        '<div class="set-field">' +
          '<label class="set-label" for="set-ai-model">模型名</label>' +
          '<div class="set-model-row">' +
            '<input type="text" id="set-ai-model" list="set-ai-model-list" spellcheck="false" autocomplete="off" placeholder="deepseek-chat" value="' + esc(cfg.model || '') + '">' +
            '<button type="button" class="btn sm" id="set-ai-models">' + ui.icon('refresh') + ' 获取列表</button>' +
          '</div>' +
          '<datalist id="set-ai-model-list"></datalist>' +
          '<div class="mini">可以直接手动输入模型名，或点「获取列表」从当前接口读取可用模型；留空则用后端默认模型。</div>' +
        '</div>' +
      '</div>' +
      '</details>' +

      '<div class="row set-actions">' +
        '<button type="button" class="btn primary" id="set-ai-save">保存并启用</button>' +
        '<button type="button" class="btn" id="set-ai-test">测试连接</button>' +
        '<button type="button" class="btn ghost" id="set-ai-clear">清除我的 Key（改用公共额度）</button>' +
      '</div>' +
      '<div class="set-result" id="set-ai-result" role="status" aria-live="polite"></div>' +

      roleSectionHtml(roles) +

      '<div class="set-note">' +
        '<span class="set-note-ico">' + ui.icon('shield') + '</span>' +
        '<div><b>安全说明</b>' +
          '<div class="mini">Key 只保存在本机浏览器的 IndexedDB 里；调用伴学引擎时通过 HTTPS 请求头（X-User-Api-Key）透传给本地后端，后端只在内存里即用即弃，不写数据库、不写日志。公共 Key 每人每日有额度限制。如果把本站部署到公网，请务必使用 HTTPS。</div>' +
        '</div>' +
      '</div>' +
    '</section>';
  }

  function appearanceSection(s) {
    const pal = paletteOf(s), tex = textureOf(s);
    return '<section class="card set-card" id="set-appearance">' +
      '<div class="set-card-head">' +
        '<div class="set-card-title"><span class="set-ico">' + ui.icon('sun') + '</span>' +
          '<div><h2>外观与阅读</h2><div class="mini">星河手账白 / 羊皮魔法卷轴 / 静谧石墨灰 + 三种手账纸张与字体，保存后立即应用到全站。</div></div></div>' +
        '<span class="tag">显示</span>' +
      '</div>' +

      '<div class="set-block">' +
        '<div class="set-block-head"><b>全局配色</b><span class="mini">顶栏、卡片、图表与按钮会一起换色</span></div>' +
        '<div class="set-palettes" id="set-palettes">' +
          PALETTES.map(p => {
            const on = pal === p.id;
            return '<button type="button" class="set-palette-card' + (on ? ' on' : '') + '" data-palette="' + p.id + '" aria-pressed="' + (on ? 'true' : 'false') + '">' +
              '<span class="set-pal-swatch" aria-hidden="true"></span>' +
              '<span class="set-pal-body"><b>' + esc(p.name) + '</b><span class="mini">' + esc(p.brief) + '</span></span>' +
              '<span class="set-pal-check" aria-hidden="true">' + ui.icon('check') + '</span>' +
            '</button>';
          }).join('') +
        '</div>' +
      '</div>' +

      '<div class="set-block">' +
        '<div class="set-block-head"><b>纸张纹理</b><span class="mini">只改变页面底纹，不影响文字对比度</span></div>' +
        '<div class="set-chips" id="set-textures">' +
          TEXTURES.map(t => {
            const on = tex === t.id;
            return '<button type="button" class="chip set-tex-chip' + (on ? ' on' : '') + '" data-texture="' + t.id + '" aria-pressed="' + (on ? 'true' : 'false') + '">' +
              '<span class="set-tex-preview ' + t.id + '" aria-hidden="true"></span>' + esc(t.name) +
            '</button>';
          }).join('') +
        '</div>' +
      '</div>' +

      '<div class="set-block">' +
        '<div class="set-block-head"><b>中文字体</b><span class="mini">全文与阅读画布同步切换，公式仍使用 KaTeX 高精度字体</span></div>' +
        '<div class="hs-font-grid" id="set-cn-fonts">' +
          CN_FONTS.map(f => '<button type="button" class="hs-font-chip' + ((s.fontFamily || 'misans') === f.id ? ' on' : '') + '" data-font="' + f.id + '">' +
            '<span class="fx">' + f.sample + '</span>' + esc(f.name) + '</button>').join('') +
        '</div>' +
      '</div>' +

      '<div class="set-block">' +
        '<div class="set-block-head"><b>英文与公式字体</b><span class="mini">英文文献、数学变量字母与数字的字形</span></div>' +
        '<div class="hs-font-grid" id="set-latin-fonts">' +
          LATIN_FONTS.map(f => '<button type="button" class="hs-font-chip' + ((s.latinFont || 'sans') === f.id ? ' on' : '') + '" data-latin="' + f.id + '">' +
            '<span class="fx">' + f.sample + '</span>' + esc(f.name) + '</button>').join('') +
        '</div>' +
      '</div>' +

      '<div class="set-block">' +
        '<div class="set-block-head"><b>自定义背景</b><span class="mini">上传一张图片作为页面底纹，自动降低透明度，不影响阅读</span></div>' +
        '<div class="set-bg-row">' +
          '<input type="file" id="set-bg-file" accept="image/*" class="hidden">' +
          '<label for="set-bg-file" class="hs-btn hs-btn-sm hs-btn-secondary">' + ui.icon('upload') + ' 上传背景图</label>' +
          '<button type="button" class="hs-btn hs-btn-sm hs-btn-ghost" id="set-bg-clear">恢复默认</button>' +
          '<span class="mini" id="set-bg-name">' + (s.bgImage ? '已设置自定义背景' : '未设置') + '</span>' +
        '</div>' +
      '</div>' +

      '<div class="set-block">' +
        '<div class="set-block-head"><b>功能开关</b><span class="mini">按需关闭，随时可以重新打开</span></div>' +
        '<label class="set-feature"><input type="checkbox" data-feature="musicEnabled"' + (s.musicEnabled !== false ? ' checked' : '') + '><span><b>学习电台</b><em>顶栏耳机入口、网易云外链与白噪音；关闭后会立即停止白噪音</em></span></label>' +
        '<label class="set-feature"><input type="checkbox" data-feature="assistantOrbEnabled"' + (s.assistantOrbEnabled !== false ? ' checked' : '') + '><span><b>问汐悬浮球</b><em>右下角头像入口；关闭后页面内「问汐 / 这步没看懂」仍然可用</em></span></label>' +
        '<label class="set-feature"><input type="checkbox" data-feature="liquidGlass"' + (s.liquidGlass === true ? ' checked' : '') + '><span><b>液态模糊玻璃</b><em>顶栏、底栏与浮层使用半透明毛玻璃；低性能设备可关闭</em></span></label>' +
      '</div>' +

      '<div class="set-field-row">' +
        '<div class="set-field-name">正文字号</div>' +
        '<div class="seg" id="set-font-seg">' +
          [[16, '标准 16'], [18, '偏大 18'], [20, '超大 20']].map(v => '<button type="button" data-fs="' + v[0] + '" class="' + (Math.max(16, Math.min(20, Number(s.fontSize) || 16)) === v[0] ? 'on' : '') + '">' + v[1] + '</button>').join('') +
        '</div>' +
        '<div class="mini">手机端阅读字号同样保持 16px 起，不缩小。选择后立即保存并应用。</div>' +
      '</div>' +
    '</section>';
  }

  function learningSection(s, tpls) {
    const goal = Number(s.dailyGoal) || 10;
    const goalPreset = [5, 10, 20, 30].indexOf(goal) >= 0;
    return '<section class="card set-card" id="set-learning">' +
      '<div class="set-card-head">' +
        '<div class="set-card-title"><span class="set-ico">' + ui.icon('brain') + '</span>' +
          '<div><h2>学习偏好</h2><div class="mini">每日目标与伴学讲解时默认使用的提示词模板。</div></div></div>' +
        '<span class="tag purple">个性化</span>' +
      '</div>' +

      '<div class="set-block">' +
        '<div class="set-block-head"><b>每日目标题数</b><span class="mini">只影响首页/学情里的今日进度，不做强制。</span></div>' +
        '<div class="set-chips" id="set-goal-chips">' +
          [5, 10, 20, 30].map(n => '<button type="button" class="chip' + (goal === n ? ' on' : '') + '" data-goal="' + n + '">' + n + ' 题</button>').join('') +
        '</div>' +
        '<div class="row set-goal-custom-row">' +
          '<label class="mini" for="set-goal-custom">自定义</label>' +
          '<input type="number" id="set-goal-custom" min="1" max="500" step="1" value="' + goal + '" class="set-goal-input' + (goalPreset ? '' : ' on') + '">' +
          '<span class="mini">题 / 天（1–500）</span>' +
        '</div>' +
      '</div>' +

      '<div class="set-block">' +
        '<div class="set-block-head"><b>默认学习提示词模板</b><span class="mini" id="set-profile-current">当前：' + esc(profileLabel(activeProfile(s, tpls))) + '</span></div>' +
        '<div class="set-profiles" id="set-profiles">' + profileRowsHtml(s, tpls) + '</div>' +
        '<div class="set-block-head set-block-head-sub"><b>我的自定义模板</b>' +
          '<button type="button" class="btn sm" id="set-tpl-add">' + ui.icon('plus') + ' 新增模板</button>' +
        '</div>' +
        '<div class="set-tpl-list" id="set-tpl-list">' + tplListHtml(tpls, s) + '</div>' +
        '<div class="mini">模板会拼进伴学引擎的抽取与讲解提示词，只影响生成内容，不改变课件原文。</div>' +
      '</div>' +

      '<details class="set-adv">' +
        '<summary>高级：自动抽取与切块</summary>' +
        '<div class="set-adv-body">' +
          '<label class="set-check"><input type="checkbox" id="set-auto"' + (s.autoExtract ? ' checked' : '') + '> 扫描完成后自动排队抽取知识点</label>' +
          '<div class="set-field">' +
            '<label class="set-label" for="set-chunk">切块字数</label>' +
            '<input type="number" id="set-chunk" min="800" max="12000" step="100" value="' + (Number(s.chunkSize) || 3200) + '">' +
            '<div class="mini">越大越省 模型调用，但知识点粒度更粗；默认 3200 字。</div>' +
          '</div>' +
        '</div>' +
      '</details>' +
    '</section>';
  }

  function aiDetailSection(st, cfg) {
    return '<section class="card set-card" id="set-ai-detail">' +
      '<div class="set-card-head">' +
        '<div class="set-card-title"><span class="set-ico">' + ui.icon('list') + '</span>' +
          '<div><h2>引擎状态详情</h2><div class="mini">后端、模型、公共额度与 BYOK 的原始状态。</div></div></div>' +
        '<button type="button" class="btn sm" id="set-recheck">' + ui.icon('refresh') + ' 重新检测</button>' +
      '</div>' +
      '<div class="set-kv" id="set-detail-body">' + aiDetailHtml(st, cfg) + '</div>' +
      '<div class="mini" id="set-recheck-msg"></div>' +
    '</section>';
  }

  function backupSection(t, dav) {
    const davReady = !!(dav.url && dav.user && dav.pass);
    return '<section class="card set-card" id="set-backup">' +
      '<div class="set-card-head">' +
        '<div class="set-card-title"><span class="set-ico">' + ui.icon('cloud') + '</span>' +
          '<div><h2>备份与分享</h2><div class="mini">导出 / 导入 JSON 课程包，或存到自己的 WebDAV 网盘。</div></div></div>' +
        '<span class="tag blue">v3 格式</span>' +
      '</div>' +

      '<div class="set-block">' +
        '<div class="set-block-head"><b>本机数据</b><span class="mini">全部在浏览器 IndexedDB，服务端不保存。</span></div>' +
        '<div class="set-stats" id="set-local-stats">' + localStatsHtml(t) + '</div>' +
        '<div class="bk-tags">' +
          '<span class="tag">头像 / 昵称</span><span class="tag">外观与背景</span><span class="tag">提示词模板</span>' +
          '<span class="tag">课程与文档</span><span class="tag">知识点 / 讲解</span><span class="tag">题目 / 题型</span>' +
          '<span class="tag">练习 / 掌握度</span><span class="tag">错题 / 单词卡</span><span class="tag">模拟考</span>' +
          '<span class="tag">课程表 / 倒计时</span><span class="tag gold">PDF（可选）</span>' +
        '</div>' +
        '<div class="mini bk-note">API Key 与 WebDAV 密码不会写入备份；恢复时可以逐项选择要恢复的内容。</div>' +
      '</div>' +

      '<hr class="divider">' +
      '<div class="set-block">' +
        '<div class="set-block-head"><b>导出备份 JSON</b><span class="mini">文件名自动带日期</span></div>' +
        '<label class="set-check"><input type="checkbox" id="bk-pdf"> 包含 PDF / 原始课件（体积较大，打包需要几秒）</label>' +
        '<div class="row set-actions">' +
          '<button type="button" class="btn primary" id="bk-export">' + ui.icon('file') + ' 导出备份文件</button>' +
          '<button type="button" class="btn" id="bk-share">' + ui.icon('share') + ' 导出 .study 课程包</button>' +
          '<input type="file" id="bk-import" accept=".json,.study,application/json" class="hidden">' +
          '<label for="bk-import" class="btn">' + ui.icon('upload') + ' 导入备份</label>' +
        '</div>' +
        '<div class="mini">全量备份包含头像昵称、外观背景、提示词模板、课程与解析文档、知识点与历史讲解、题目与题型、练习与掌握度、错题与单词卡、模拟考、课程表与倒计时；可选 PDF 原件。恢复时可逐项勾选，并支持兼容模式与「仅补充缺失」。</div>' +
      '</div>' +

      '<hr class="divider">' +
      '<div class="set-block">' +
        '<div class="set-block-head"><b>WebDAV 网盘</b><span class="mini">坚果云 / Nextcloud / 群晖都可以</span></div>' +
        '<details class="set-fold" id="dav-fields"' + (davReady ? '' : ' open') + '>' +
          '<summary>' +
            '<span class="set-status-dot ' + (davReady ? 'ok' : 'muted') + '"></span>' +
            '<b>' + (davReady ? '网盘已配置' : '填写 WebDAV 链接') + '</b>' +
            '<em>' + esc(davReady ? ((dav.url || '') + (dav.path ? ' · ' + dav.path : '')) : '填好后自动折叠；密码只存本机') + '</em>' +
            '<span class="set-fold-action">' + (davReady ? '修改' : '展开') + '</span>' +
          '</summary>' +
        '<div class="set-dav-grid">' +
          '<input type="url" id="dav-url" placeholder="服务器地址，例如 https://dav.jianguoyun.com/dav/" value="' + esc(dav.url || '') + '">' +
          '<input type="text" id="dav-path" placeholder="备份文件路径，例如 我的坚果云/星汐学园备份.json" value="' + esc(dav.path || '') + '">' +
          '<input type="text" id="dav-user" placeholder="用户名（坚果云填邮箱）" value="' + esc(dav.user || '') + '">' +
          '<input type="password" id="dav-pass" placeholder="密码 / 应用专用密码" autocomplete="new-password" value="' + esc(dav.pass || '') + '">' +
        '</div>' +
        '<div class="row set-actions">' +
          '<button type="button" class="btn sm primary" id="dav-up">' + ui.icon('upload') + ' 上传到网盘</button>' +
          '<button type="button" class="btn sm" id="dav-down">' + ui.icon('refresh') + ' 从网盘恢复</button>' +
          '<button type="button" class="btn sm ghost" id="dav-clear">清除账号</button>' +
        '</div>' +
        '<div class="mini set-dav-msg" id="dav-msg">密码只存在本机浏览器；WebDAV 上传同样使用全量备份，恢复时可逐项选择。个别网盘禁止浏览器跨域时会报错，那就改用导出文件。</div>' +
        '</details>' +
      '</div>' +
      '<hr class="divider">' +
      '<div class="set-block" id="dav-auto-block">' +
        '<div class="set-block-head"><b>自动备份</b><span class="mini">页面打开时按间隔自动上传，可随时关闭</span></div>' +
        '<label class="set-check"><input type="checkbox" id="dav-auto"' + (dav.auto ? ' checked' : '') + '> 开启 WebDAV 自动备份</label>' +
        '<div class="set-field-row">' +
          '<div class="set-field-name">备份间隔</div>' +
          '<div class="seg set-auto-interval" id="dav-auto-interval" role="group" aria-label="自动备份间隔">' +
            [[60, '1 小时'], [180, '3 小时'], [720, '12 小时'], [1440, '每天'], [10080, '每周']].map(v => {
              const cur = [60, 180, 720, 1440, 10080].indexOf(Number(dav.intervalMin)) >= 0 ? Number(dav.intervalMin) : 180;
              return '<button type="button" data-auto-min="' + v[0] + '" class="' + (cur === v[0] ? 'on' : '') + '">' + v[1] + '</button>';
            }).join('') +
          '</div>' +
        '</div>' +
        '<div class="set-auto-groups">' + AUTO_GROUPS.map(g => {
          const on = !Array.isArray(dav.autoGroups) || dav.autoGroups.indexOf(g.key) >= 0;
          return '<label><input type="checkbox" data-auto-group="' + g.key + '"' + (on ? ' checked' : '') + '> ' + g.label + '</label>';
        }).join('') + '</div>' +
        '<div class="row set-actions">' +
          '<button type="button" class="btn sm primary" id="dav-auto-now">' + ui.icon('cloud') + ' 立即自动备份一次</button>' +
          '<span class="mini" id="dav-auto-status">' + (dav.lastAt ? '上次成功：' + fmtClock(dav.lastAt) : '还没有自动备份记录') + '</span>' +
        '</div>' +
      '</div>' +
    '</section>';
  }

  function dangerSection() {
    return '<section class="card warn set-card" id="set-danger">' +
      '<div class="set-card-head">' +
        '<div class="set-card-title"><span class="set-ico danger">' + ui.icon('trash') + '</span>' +
          '<div><h2>危险操作</h2><div class="mini">清空后无法恢复，建议先导出一份备份。</div></div></div>' +
        '<span class="tag warn">不可恢复</span>' +
      '</div>' +
      '<div class="set-danger-row">' +
        '<div><b>恢复内置课程</b>' +
          '<div class="mini">把误删的内置课程和题库重新放回书架；你自己上传的课程、笔记和练习进度不会动。已存在且改过名的内置课程会保留你的名字。</div>' +
        '</div>' +
        '<button type="button" class="btn sm" id="restore-builtin">恢复内置课程</button>' +
      '</div>' +
      '<hr class="divider">' +
      '<div class="set-danger-row">' +
        '<div><b>课程社区管理</b>' +
          '<div class="mini">审核社区课程、处理举报、关闭上传。需要服务端配置 ADMIN_KEY 才能登录。</div>' +
        '</div>' +
        '<a class="btn sm" href="#/admin">打开管理后台</a>' +
      '</div>' +
      '<hr class="divider">' +
      '<div class="set-danger-row">' +
        '<div><b>清空全部本机数据</b>' +
          '<div class="mini">删除：课程、文档、知识点、题目、练习记录、掌握度、错题、单词卡、模拟考、伴学缓存、PDF 原件。' +
          '保留：昵称头像、外观与学习偏好、API Key、WebDAV 设置。清空后会自动重建内置课程。</div>' +
        '</div>' +
        '<button type="button" class="btn sm" id="wipe">清空…</button>' +
      '</div>' +
    '</section>';
  }

  /* ================= 页面入口 ================= */

  window.Pages = window.Pages || {};

  window.Pages.settings = async function () {
    const [profile, settings, dav, t, tplsRaw, cfg, streak, today, roles] = await Promise.all([
      store.profile(), store.settings(), store.getMeta('webdav', {}),
      store.stats(), store.getMeta('promptProfiles', []), ai.getConfig(),
      learn.streakInfo(), learn.todayStats(), ai.getRoles()
    ]);
    // 状态卡需要尽量新；30 秒内不重复探测，避免每次切外观都多一次请求
    if (!ai.state.checkedAt || Date.now() - ai.state.checkedAt > 30000) {
      await probeSoft(2600);
      if (MLS.app && MLS.app.paintAi) MLS.app.paintAi(ai.state);
    }
    const st = ai.state;
    const tpls = Array.isArray(tplsRaw)
      ? tplsRaw.filter(x => x && typeof x === 'object' && x.id && x.name && typeof x.text === 'string').slice(0, MAX_TEMPLATES)
      : [];

    return '<div class="set-page">' +
      ui.backLink('#/profile', '返回学园手账') +
      '<div class="page-head">' +
        '<div><h1>设置与偏好</h1><div class="sub">伴学引擎、外观、学习偏好与数据备份</div></div>' +
      '</div>' +
      '<div class="set-layout">' +
        '<nav class="row set-quicknav" aria-label="设置目录">' +
          '<button type="button" class="chip" data-jump="set-ai">' + ui.icon('sparkles') + '伴学引擎</button>' +
          '<button type="button" class="chip" data-jump="set-appearance">' + ui.icon('sun') + ' 外观</button>' +
          '<button type="button" class="chip" data-jump="set-learning">' + ui.icon('brain') + ' 学习偏好</button>' +
          '<button type="button" class="chip" data-jump="set-ai-detail">' + ui.icon('list') + ' 引擎状态</button>' +
          '<button type="button" class="chip" data-jump="set-backup">' + ui.icon('cloud') + ' 备份</button>' +
          '<button type="button" class="chip" data-jump="set-danger">' + ui.icon('trash') + ' 危险操作</button>' +
        '</nav>' +
        '<div class="set-main">' +
          '<div class="set-columns">' +
            '<div class="set-col">' +
              aiSection(st, cfg, roles) +
            '</div>' +
            '<div class="set-col">' +
              appearanceSection(settings) +
              learningSection(settings, tpls) +
              aiDetailSection(st, cfg) +
            '</div>' +
          '</div>' +
          backupSection(t, dav) +
          dangerSection() +
        '</div>' +
      '</div>' +
    '</div>';
  };

  /* ================= 事件绑定 ================= */

  window.Pages.settings.mounted = async function (id, route) {
    const $ = sel => document.querySelector(sel);
    const $$ = sel => Array.prototype.slice.call(document.querySelectorAll(sel));

    let curSettings = await store.settings();
    let tpls = await store.getMeta('promptProfiles', []);
    if (!Array.isArray(tpls)) tpls = [];
    tpls = tpls.filter(x => x && typeof x === 'object' && x.id && x.name && typeof x.text === 'string').slice(0, MAX_TEMPLATES);

    const saveTpls = async () => { await store.setMeta('promptProfiles', tpls); };

    /* ---------- 页面内锚点 ---------- */
    $$('[data-jump]').forEach(btn => {
      btn.onclick = () => {
        const el = document.getElementById(btn.dataset.jump);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      };
    });

    /* ---------- 资料 ---------- */
    const nick = $('#pf-nick');
    const avatarSlot = $('#pf-avatar');
    const paintAvatarSlot = (profile) => {
      if (!avatarSlot) return;
      const a = safeAvatar(profile.avatar);
      avatarSlot.innerHTML = a ? '<img alt="" src="' + esc(a) + '">' : (profile.nickname ? esc(profile.nickname.slice(0, 1)) : ui.icon('user'));
    };
    const saveNick = async () => {
      const profile = await store.saveProfile({ nickname: String(nick.value || '').trim().slice(0, 24) });
      paintAvatarSlot(profile);
      MLS.app.paintProfile();
      ui.toast('昵称已保存', 'ok');
    };
    const pfSave = $('#pf-save');
    if (pfSave) pfSave.onclick = saveNick;
    if (nick) nick.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); saveNick(); } });

    const pfFile = $('#pf-file');
    if (pfFile) pfFile.onchange = async e => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      try {
        const dataUrl = await MLS.util.compressImage(f, 240);
        const profile = await store.saveProfile({ avatar: dataUrl });
        paintAvatarSlot(profile);
        MLS.app.paintProfile();
        ui.toast('头像已更新', 'ok');
      } catch (err) {
        ui.noticeBox('头像处理失败：' + esc(err.message || String(err)));
      }
      e.target.value = '';
    };
    const pfClear = $('#pf-clear');
    if (pfClear) pfClear.onclick = async () => {
      const profile = await store.saveProfile({ avatar: '' });
      paintAvatarSlot(profile);
      MLS.app.paintProfile();
      ui.toast('已清除头像');
    };

    /* ---------- 外观（三套配色 + 三种纹理） ---------- */
    // 重新渲染会重建表单；先记住用户还没保存的 AI / 网盘输入，渲染后还原
    function captureUiDraft() {
      const val = sel => { const el = $(sel); return el ? el.value : ''; };
      const key = $('#set-ai-key');
      const active = document.activeElement;
      const roleVals = {};
      AI_ROLES.forEach(r => {
        const card = document.querySelector('[data-role="' + r.id + '"]');
        if (!card) return;
        const rv = f => {
          const el = card.querySelector('[data-role-field="' + f + '"]');
          return el ? el.value : '';
        };
        const rk = card.querySelector('[data-role-field="apiKey"]');
        roleVals[r.id] = { baseUrl: rv('baseUrl'), apiKey: rv('apiKey'), model: rv('model'), keyType: rk ? rk.type : 'password' };
      });
      return {
        scrollY: window.scrollY || window.pageYOffset || 0,
        focusId: active && active.id ? active.id : '',
        nick: val('#pf-nick'), goal: val('#set-goal-custom'), chunk: val('#set-chunk'),
        ai: { base: val('#set-ai-base'), key: val('#set-ai-key'), model: val('#set-ai-model'), type: key ? key.type : 'password' },
        roles: roleVals,
        dav: { url: val('#dav-url'), path: val('#dav-path'), user: val('#dav-user'), pass: val('#dav-pass') },
        pdf: !!(document.getElementById('bk-pdf') && document.getElementById('bk-pdf').checked),
        /* 折叠项状态：主题/外观切换会整页重渲染，已展开的继续展开、已折叠的保持折叠 */
        folds: Array.prototype.map.call(document.querySelectorAll('.set-page details'), d => !!d.open)
      };
    }
    function restoreUiDraft(d) {
      if (!d) return;
      const setv = (sel, v) => { const el = $(sel); if (el && v != null) el.value = v; };
      setv('#pf-nick', d.nick);
      setv('#set-goal-custom', d.goal);
      setv('#set-chunk', d.chunk);
      setv('#set-ai-base', d.ai.base);
      setv('#set-ai-key', d.ai.key);
      setv('#set-ai-model', d.ai.model);
      const key = $('#set-ai-key');
      if (key) key.type = d.ai.type || 'password';
      const eye = $('#set-ai-eye');
      if (eye) eye.textContent = key && key.type === 'text' ? '隐藏' : '显示';
      Object.keys(d.roles || {}).forEach(rid => {
        const card = document.querySelector('[data-role="' + rid + '"]');
        if (!card) return;
        const rd = d.roles[rid] || {};
        const rset = (f, v) => {
          const el = card.querySelector('[data-role-field="' + f + '"]');
          if (el && v != null) el.value = v;
        };
        rset('baseUrl', rd.baseUrl);
        rset('apiKey', rd.apiKey);
        rset('model', rd.model);
        const rk = card.querySelector('[data-role-field="apiKey"]');
        if (rk) rk.type = rd.keyType || 'password';
        const reye = card.querySelector('[data-role-eye]');
        if (reye && rk) reye.textContent = rk.type === 'text' ? '隐藏' : '显示';
      });
      setv('#dav-url', d.dav.url);
      setv('#dav-path', d.dav.path);
      setv('#dav-user', d.dav.user);
      setv('#dav-pass', d.dav.pass);
      const pdf = document.getElementById('bk-pdf');
      if (pdf) pdf.checked = !!d.pdf;
      if (Array.isArray(d.folds)) {
        Array.prototype.forEach.call(document.querySelectorAll('.set-page details'), (el, i) => {
          if (i < d.folds.length) el.open = !!d.folds[i];
        });
      }
      const scrollTo = () => {
        try { window.scrollTo({ top: d.scrollY, behavior: 'auto' }); }
        catch (e) { try { window.scrollTo(0, d.scrollY); } catch (_) { } }
      };
      scrollTo();
      if (window.requestAnimationFrame) requestAnimationFrame(scrollTo);
      if (d.focusId) {
        const f = document.getElementById(d.focusId);
        if (f && f.focus) {
          try { f.focus({ preventScroll: true }); }
          catch (e) { try { f.focus(); } catch (_) { } }
        }
      }
    }
    function paintAppearance(s) {
      const pal = paletteOf(s), tex = textureOf(s);
      $$('#set-palettes [data-palette]').forEach(b => {
        const on = b.dataset.palette === pal;
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      $$('#set-textures [data-texture]').forEach(b => {
        const on = b.dataset.texture === tex;
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      $$('[data-fs]').forEach(b => b.classList.toggle('on', Number(b.dataset.fs) === Number(s.fontSize)));
      const curFont = s.fontFamily === 'xiaobiaosong' ? 'fangsong' : (s.fontFamily || 'misans');
      $$('#set-cn-fonts [data-font]').forEach(b => b.classList.toggle('on', curFont === b.dataset.font));
      $$('#set-latin-fonts [data-latin]').forEach(b => b.classList.toggle('on', (s.latinFont || 'sans') === b.dataset.latin));
      $$('[data-feature]').forEach(b => { b.checked = s[b.dataset.feature] !== false; });
    }
    async function commitAppearance(patch) {
      const draft = captureUiDraft();
      curSettings = await store.saveSettings(patch);
      MLS.app.applyTheme(curSettings);
      paintAppearance(curSettings);
      try { await MLS.app.render(); }
      catch (e) { console.warn('[settings] render after theme', e); }
      restoreUiDraft(draft);
    }
    paintAppearance(curSettings);

    const paletteBox = $('#set-palettes');
    if (paletteBox) {
      paletteBox.addEventListener('click', e => {
        const btn = e.target.closest && e.target.closest('[data-palette]');
        if (!btn) return;
        const pal = btn.dataset.palette;
        const patch = Object.assign({ palette: pal }, legacyForPalette(pal));
        commitAppearance(patch).then(() => {
          const name = (PALETTES.find(p => p.id === pal) || {}).name || pal;
          ui.toast('已切换为「' + name + '」', 'ok');
        }).catch(err => ui.toast('切换失败：' + (err.message || err), 'bad'));
      });
    }
    const bgFile = $('#set-bg-file');
    if (bgFile) bgFile.onchange = async e => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      try {
        const dataUrl = await MLS.util.compressImage(f, 1600);
        await commitAppearance({ bgImage: dataUrl });
        const name = $('#set-bg-name');
        if (name) name.textContent = '已设置自定义背景';
        ui.toast('自定义背景已应用', 'ok');
      } catch (err) { ui.toast('背景图处理失败：' + (err.message || err), 'bad'); }
      e.target.value = '';
    };
    const bgClear = $('#set-bg-clear');
    if (bgClear) bgClear.onclick = async () => {
      await commitAppearance({ bgImage: '' });
      const name = $('#set-bg-name');
      if (name) name.textContent = '未设置';
      ui.toast('已恢复默认背景', 'ok');
    };
    const textureBox = $('#set-textures');
    if (textureBox) {
      textureBox.addEventListener('click', e => {
        const btn = e.target.closest && e.target.closest('[data-texture]');
        if (!btn) return;
        commitAppearance({ texture: btn.dataset.texture })
          .then(() => ui.toast('纸张纹理已更新', 'ok'))
          .catch(err => ui.toast('切换失败：' + (err.message || err), 'bad'));
      });
    }
    $$('[data-fs]').forEach(btn => {
      btn.onclick = () => {
        commitAppearance({ fontSize: Number(btn.dataset.fs) })
          .catch(err => ui.toast('保存失败：' + (err.message || err), 'bad'));
      };
    });
    $$('[data-feature]').forEach(cb => {
      cb.onchange = () => {
        const key = cb.dataset.feature;
        const patch = {};
        patch[key] = !!cb.checked;
        commitAppearance(patch).then(() => {
          ui.toast(cb.checked ? '已开启' : '已关闭', 'ok');
        }).catch(err => ui.toast('保存失败：' + (err.message || err), 'bad'));
      };
    });
    const cnFontBox = $('#set-cn-fonts');
    if (cnFontBox) {
      cnFontBox.addEventListener('click', e => {
        const btn = e.target.closest && e.target.closest('[data-font]');
        if (!btn) return;
        const id = btn.dataset.font;
        // 先乐观应用，避免等 IndexedDB 写完才看到变化
        document.body.dataset.font = id;
        $$('#set-cn-fonts [data-font]').forEach(b => b.classList.toggle('on', b.dataset.font === id));
        commitAppearance({ fontFamily: id })
          .then(() => ui.toast('中文字体已切换', 'ok'))
          .catch(err => {
            MLS.app.applyTheme(curSettings);
            paintAppearance(curSettings);
            ui.toast('切换失败：' + (err.message || err), 'bad');
          });
      });
    }
    const latinFontBox = $('#set-latin-fonts');
    if (latinFontBox) {
      latinFontBox.addEventListener('click', e => {
        const btn = e.target.closest && e.target.closest('[data-latin]');
        if (!btn) return;
        const id = btn.dataset.latin;
        document.body.dataset.latin = id;
        $$('#set-latin-fonts [data-latin]').forEach(b => b.classList.toggle('on', b.dataset.latin === id));
        commitAppearance({ latinFont: id })
          .then(() => ui.toast('英文与公式字体已切换', 'ok'))
          .catch(err => {
            MLS.app.applyTheme(curSettings);
            paintAppearance(curSettings);
            ui.toast('切换失败：' + (err.message || err), 'bad');
          });
      });
    }

    /* ---------- 每日目标 ---------- */
    function paintGoal(s) {
      const goal = Number(s.dailyGoal) || 10;
      $$('[data-goal]').forEach(b => b.classList.toggle('on', Number(b.dataset.goal) === goal));
      const inp = $('#set-goal-custom');
      if (inp) {
        if (document.activeElement !== inp) inp.value = goal;
        inp.classList.toggle('on', [5, 10, 20, 30].indexOf(goal) < 0);
      }
    }
    $$('[data-goal]').forEach(btn => {
      btn.onclick = async () => {
        curSettings = await store.saveSettings({ dailyGoal: Number(btn.dataset.goal) });
        paintGoal(curSettings);
        ui.toast('每日目标：' + curSettings.dailyGoal + ' 题', 'ok');
      };
    });
    const goalInput = $('#set-goal-custom');
    if (goalInput) {
      goalInput.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); goalInput.blur(); } });
      goalInput.addEventListener('change', async () => {
        let n = Math.round(Number(goalInput.value));
        if (!isFinite(n) || n < 1) n = 10;
        if (n > 500) n = 500;
        goalInput.value = n;
        curSettings = await store.saveSettings({ dailyGoal: n });
        paintGoal(curSettings);
        ui.toast('每日目标：' + n + ' 题', 'ok');
      });
    }

    /* ---------- 学习模板 ---------- */
    function paintPromptSection(s) {
      const profilesBox = $('#set-profiles');
      if (profilesBox) profilesBox.innerHTML = profileRowsHtml(s, tpls);
      const listBox = $('#set-tpl-list');
      if (listBox) listBox.innerHTML = tplListHtml(tpls, s);
      const cur = $('#set-profile-current');
      if (cur) cur.textContent = '当前：' + profileLabel(activeProfile(s, tpls));
    }

    async function selectBuiltin(pid) {
      if (pid === 'custom') {
        if (!tpls.length) {
          if (await ui.confirmBox('还没有自定义模板，现在新增一个？', { ok: '新增模板', cancel: '取消' })) await addTemplate();
          return;
        }
        await selectTemplate(tpls[0]);
        ui.toast('已选中模板「' + tpls[0].name + '」', 'ok');
        return;
      }
      curSettings = await store.saveSettings({ promptProfile: pid });
      paintPromptSection(curSettings);
      ui.toast('默认学习模板已切换为「' + profileLabel(activeProfile(curSettings, tpls)) + '」', 'ok');
    }

    async function selectTemplate(tpl) {
      // 与上传页保持一致：promptProfile 存模板 id，promptCustom 存当前模板正文
      curSettings = await store.saveSettings({ promptProfile: tpl.id, promptCustom: tpl.text });
      paintPromptSection(curSettings);
    }

    async function addTemplate() {
      if (tpls.length >= MAX_TEMPLATES) {
        ui.noticeBox('最多保存 ' + MAX_TEMPLATES + ' 个自定义模板，先删掉不用的吧。');
        return false;
      }
      const name = await ui.askBox('给这个模板起个名字（比如：考研冲刺 / 基础薄弱）', { placeholder: '模板名称', ok: '下一步' });
      if (!name) return false;
      const text = await ui.askBox('写下你希望汐用什么方式讲解。这段文字会拼进学习提示词。', {
        multiline: true, placeholder: '例如：先用生活比喻讲直觉，再列严格定义与公式，最后带我算一道例题。', ok: '保存模板'
      });
      if (!text) return false;
      const tpl = {
        id: 'tpl:' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
        name: String(name).slice(0, MAX_TPL_NAME),
        text: String(text).slice(0, MAX_TPL_TEXT)
      };
      tpls.push(tpl);
      await saveTpls();
      curSettings = await store.saveSettings({ promptProfile: tpl.id, promptCustom: tpl.text });
      paintPromptSection(curSettings);
      ui.toast('模板已保存并设为当前模板', 'ok');
      return true;
    }

    const profilesBox = $('#set-profiles');
    if (profilesBox) {
      profilesBox.addEventListener('click', e => {
        const btn = e.target.closest && e.target.closest('[data-profile]');
        if (!btn) return;
        selectBuiltin(btn.dataset.profile).catch(err => ui.toast('切换失败：' + err.message, 'bad'));
      });
    }

    const tplList = $('#set-tpl-list');
    if (tplList) {
      tplList.addEventListener('click', async e => {
        const btn = e.target.closest && e.target.closest('[data-tpl-act]');
        if (!btn) return;
        const act = btn.dataset.tplAct;
        const tid = btn.dataset.tplId;
        const idx = tpls.findIndex(t => t.id === tid);
        if (idx < 0) return;
        const tpl = tpls[idx];
        if (act === 'use') {
          await selectTemplate(tpl);
          ui.toast('已使用模板「' + tpl.name + '」', 'ok');
          return;
        }
        if (act === 'edit') {
          const name = await ui.askBox('修改模板名称', { value: tpl.name, ok: '下一步' });
          if (!name) return;
          const text = await ui.askBox('修改模板内容', { value: tpl.text, multiline: true, ok: '保存修改' });
          if (!text) return;
          tpl.name = String(name).slice(0, MAX_TPL_NAME);
          tpl.text = String(text).slice(0, MAX_TPL_TEXT);
          tpls[idx] = tpl;
          await saveTpls();
          const active = activeProfile(curSettings, tpls);
          if (active.type === 'tpl' && active.tpl && active.tpl.id === tpl.id) {
            curSettings = await store.saveSettings({ promptProfile: tpl.id, promptCustom: tpl.text });
          }
          paintPromptSection(curSettings);
          ui.toast('模板已更新', 'ok');
          return;
        }
        if (act === 'del') {
          if (!await ui.confirmBox('删除模板「' + esc(tpl.name) + '」？如果它正在使用，会回到「零基础保姆」。', { ok: '删除', cancel: '取消' })) return;
          tpls.splice(idx, 1);
          await saveTpls();
          const active = activeProfile(curSettings, tpls);
          if ((active.type === 'tpl' && active.tpl && active.tpl.id === tid) || curSettings.promptProfile === tid) {
            curSettings = await store.saveSettings({ promptProfile: 'zero', promptCustom: '' });
          }
          paintPromptSection(curSettings);
          ui.toast('模板已删除');
        }
      });
    }
    $('#set-tpl-add').onclick = () => { addTemplate().catch(err => ui.toast('新增失败：' + err.message, 'bad')); };

    /* ---------- 高级：自动抽取 / 切块 ---------- */
    const auto = $('#set-auto');
    if (auto) {
      auto.addEventListener('change', async () => {
        curSettings = await store.saveSettings({ autoExtract: !!auto.checked });
        ui.toast(curSettings.autoExtract ? '已开启自动抽取' : '已关闭自动抽取');
      });
    }
    const chunk = $('#set-chunk');
    if (chunk) {
      chunk.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); chunk.blur(); } });
      chunk.addEventListener('change', async () => {
        let n = Math.round(Number(chunk.value));
        if (!isFinite(n)) n = 3200;
        n = Math.max(800, Math.min(12000, n));
        chunk.value = n;
        curSettings = await store.saveSettings({ chunkSize: n });
        ui.toast('切块字数已设为 ' + n, 'ok');
      });
    }

    /* ---------- API 表单 ---------- */
    const baseInput = $('#set-ai-base');
    const keyInput = $('#set-ai-key');
    const modelInput = $('#set-ai-model');
    const presetBox = $('#set-ai-presets');
    const presetHint = $('#set-ai-preset-hint');

    function currentPreset() {
      const on = presetBox ? presetBox.querySelector('.chip.on') : null;
      return on ? on.dataset.preset : '';
    }
    function paintPresetChips(pid) {
      if (!presetBox) return;
      presetBox.querySelectorAll('.chip').forEach(b => b.classList.toggle('on', b.dataset.preset === pid));
    }
    function readAiForm() {
      return {
        provider: currentPreset(),
        baseUrl: baseInput ? normalizeBase(baseInput.value) : '',
        apiKey: keyInput ? String(keyInput.value || '').trim() : '',
        model: modelInput ? String(modelInput.value || '').trim().slice(0, 160) : ''
      };
    }
    function aiResult(kind, title, detail) {
      const el = $('#set-ai-result');
      if (!el) return;
      el.className = 'set-result' + (kind ? ' ' + kind : '');
      el.innerHTML = '<b>' + esc(title || '') + '</b>' + (detail ? '<span>' + esc(detail) + '</span>' : '');
    }
    function paintAiStatus(st, cfg) {
      const box = $('#set-ai-status');
      if (box) box.innerHTML = aiStatusHtml(st, cfg);
      const head = $('#set-ai-headtag');
      if (head) head.innerHTML = aiHeadTag(st);
      const onboard = $('#set-onboard');
      if (onboard) onboard.style.display = st.enabled ? 'none' : '';
      const detail = $('#set-detail-body');
      if (detail) detail.innerHTML = aiDetailHtml(st, cfg);
      if (MLS.app.paintAi) MLS.app.paintAi(st);
    }

    if (presetBox) {
      presetBox.addEventListener('click', e => {
        const btn = e.target.closest && e.target.closest('[data-preset]');
        if (!btn) return;
        const p = PRESETS.find(x => x.id === btn.dataset.preset);
        paintPresetChips(btn.dataset.preset);
        if (!p) return;
        if (p.id !== 'custom') {
          if (baseInput) baseInput.value = p.baseUrl || '';
          if (modelInput) modelInput.value = p.model || '';
          if (presetHint) presetHint.textContent = p.name + '：' + (p.hint || '') + '。Key 不会被覆盖。';
        } else {
          if (presetHint) presetHint.textContent = '自定义：填任何 OpenAI 兼容端点，通常以 /v1 结尾。Key 不会被覆盖。';
          if (baseInput) baseInput.focus();
        }
      });
    }
    if (baseInput) {
      baseInput.addEventListener('change', () => {
        paintPresetChips(detectPreset({ baseUrl: normalizeBase(baseInput.value) }) || 'custom');
      });
    }
    if (keyInput) {
      $('#set-ai-eye').onclick = () => {
        const show = keyInput.type === 'password';
        keyInput.type = show ? 'text' : 'password';
        $('#set-ai-eye').textContent = show ? '隐藏' : '显示';
        $('#set-ai-eye').setAttribute('aria-label', show ? '隐藏 API Key' : '显示 API Key');
      };
    }

    $('#set-ai-test').onclick = async () => {
      const btn = $('#set-ai-test');
      const c = readAiForm();
      const err = baseError(c.baseUrl);
      if (err) { aiResult('bad', '地址格式不对', err); return; }
      if (c.apiKey && (c.apiKey.length < 6 || c.apiKey.length > 500)) {
        aiResult('bad', 'Key 长度不对', 'API Key 长度应在 6–500 之间，请检查是否粘贴完整。');
        return;
      }
      if (baseInput) baseInput.value = c.baseUrl || '';
      btn.disabled = true;
      btn.textContent = '连接中…';
      aiResult('', '正在测试连接…', (c.apiKey ? '使用你填写的 Key 与地址' : '没有填 Key，会用公共额度测试') + '，最多等 45 秒。');
      try {
        const r = await ai.test(c);
        const text = String((r && r.text) || '').replace(/\s+/g, ' ').trim().slice(0, 160);
        aiResult('ok', '连接成功',
          '模型：' + ((r && r.model) || c.model || '后端默认') +
          ' · 返回：' + (text || '（空）') +
          ' · ' + ((r && r.source) === 'byok' ? '使用你的 Key' : '使用公共额度'));
      } catch (e) {
        aiResult('bad', '连接失败', (e && e.message) || '未知错误');
      } finally {
        btn.disabled = false;
        btn.textContent = '测试连接';
      }
    };

    const modelsBtn = $('#set-ai-models');
    if (modelsBtn) modelsBtn.onclick = async () => {
      const baseEl = $('#set-ai-base');
      const keyEl = $('#set-ai-key');
      const modelEl = $('#set-ai-model');
      const listEl = $('#set-ai-model-list');
      modelsBtn.disabled = true;
      const old = modelsBtn.innerHTML;
      modelsBtn.textContent = '获取中…';
      try {
        const r = await ai.models({}, { apiKey: keyEl ? keyEl.value.trim() : '', baseUrl: baseEl ? baseEl.value.trim() : '', model: modelEl ? modelEl.value.trim() : '' });
        const list = (Array.isArray(r.models) ? r.models : []).slice(0, 300);
        if (listEl) listEl.innerHTML = list.map(m => '<option value="' + esc(m) + '"></option>').join('');
        ui.toast(list.length ? '找到 ' + list.length + ' 个可用模型' : '接口没有返回模型列表，可手动输入', list.length ? 'ok' : 'bad');
      } catch (e) {
        ui.toast('获取模型失败：' + (e.message || e), 'bad');
      } finally {
        modelsBtn.disabled = false;
        modelsBtn.innerHTML = old;
      }
    };
    $('#set-ai-save').onclick = async () => {
      const btn = $('#set-ai-save');
      const c = readAiForm();
      if (!c.apiKey) {
        aiResult('bad', '还差 API Key', '请先填入自己的 Key；如果只想用公共额度，不需要保存。');
        if (keyInput) keyInput.focus();
        return;
      }
      if (c.apiKey.length < 6 || c.apiKey.length > 500) {
        aiResult('bad', 'Key 长度不对', 'API Key 长度应在 6–500 之间，请检查是否粘贴完整。');
        return;
      }
      const err = baseError(c.baseUrl);
      if (err) { aiResult('bad', '地址格式不对', err); return; }
      if (baseInput) baseInput.value = c.baseUrl || '';
      btn.disabled = true;
      btn.textContent = '保存中…';
      try {
        await ai.setConfig(c);
        const st = await probeSoft(6000);
        paintAiStatus(st, await ai.getConfig());
        if (st.available && st.byok) {
          aiResult('ok', '已保存并启用', '顶栏胶囊已切换为「自带 Key」；模型：' + (c.model || '跟随后端默认') + '。');
          ui.toast('已保存并启用你的 Key', 'ok');
        } else if (!st.available) {
          aiResult('bad', '已保存，但后端离线', 'Key 已存到本机；先启动本地后端（node server/index.js），再点「重新检测」。');
        } else {
          aiResult('', '已保存', '当前后端状态：' + (st.enabled ? '可用' : '没有任何可用 Key') + '。');
        }
      } catch (e) {
        aiResult('bad', '保存失败', (e && e.message) || '未知错误');
      } finally {
        btn.disabled = false;
        btn.textContent = '保存并启用';
      }
    };

    $('#set-ai-clear').onclick = async () => {
      const btn = $('#set-ai-clear');
      const cfg = await ai.getConfig();
      if (!cfg.apiKey) {
        aiResult('', '本机没有保存 Key', '当前没有可清除的 BYOK Key。');
        return;
      }
      if (!await ui.confirmBox('清除本机保存的 API Key？之后会改用公共额度（每日有限）。', { ok: '清除 Key', cancel: '取消' })) return;
      btn.disabled = true;
      try {
        await ai.clearConfig();
        const st = await probeSoft(6000);
        if (keyInput) keyInput.value = '';
        paintAiStatus(st, {});
        aiResult('', '已清除', st.serverEnabled
          ? '现在使用公共额度（' + (publicLimit(st) > 0 ? '每日 ' + publicLimit(st) + ' 次' : '未限制额度') + '）。'
          : '后端也没有公共 Key，伴学引擎现在不可用。');
        ui.toast('已清除，本机不再保存你的 Key');
      } catch (e) {
        aiResult('bad', '清除失败', (e && e.message) || '未知错误');
      } finally {
        btn.disabled = false;
      }
    };

    /* ---------- 任务模型（按角色覆盖 Base URL / Key / 模型） ---------- */
    let roleState = await ai.getRoles();

    function roleMetaOf(rid) {
      return AI_ROLES.find(r => r.id === rid) || { id: rid, name: rid, brief: '' };
    }
    function roleFormOf(card) {
      const read = f => {
        const el = card.querySelector('[data-role-field="' + f + '"]');
        return el ? String(el.value || '') : '';
      };
      const onBtn = card.querySelector('[data-role-enabled="1"]');
      return {
        enabled: !!(onBtn && onBtn.classList.contains('on')),
        baseUrl: normalizeBase(read('baseUrl')),
        apiKey: read('apiKey').trim(),
        model: read('model').trim().slice(0, 160)
      };
    }
    function roleResultOf(card, kind, title, detail) {
      const el = card.querySelector('[data-role-result]');
      if (!el) return;
      el.className = 'set-result' + (kind ? ' ' + kind : '');
      el.innerHTML = (title ? '<b>' + esc(title) + '</b>' : '') + (detail ? '<span>' + esc(detail) + '</span>' : '');
    }
    function paintRoleCard(card, rc) {
      if (!card) return;
      rc = rc || { enabled: false, baseUrl: '', apiKey: '', model: '' };
      const st = roleStatusOf(rc);
      const dot = card.querySelector('[data-role-dot]');
      if (dot) dot.className = 'set-status-dot ' + st.dot;
      const mode = card.querySelector('[data-role-mode]');
      if (mode) mode.textContent = st.text;
      card.querySelectorAll('[data-role-enabled]').forEach(b => {
        const on = (b.dataset.roleEnabled === '1') === !!rc.enabled;
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      const put = (f, v) => {
        const el = card.querySelector('[data-role-field="' + f + '"]');
        if (el && v != null) el.value = v;
      };
      put('baseUrl', rc.baseUrl || '');
      put('apiKey', rc.apiKey || '');
      put('model', rc.model || '');
    }
    function paintRolesSummary() {
      const on = AI_ROLES.filter(r => roleState[r.id] && roleState[r.id].enabled);
      const sum = $('#set-ai-roles-summary');
      if (sum) sum.textContent = rolesSummary(roleState);
      const dot = $('#set-ai-roles-dot');
      if (dot) dot.className = 'set-status-dot ' + (on.length ? 'ok' : 'muted');
    }
    async function saveRoleCard(card, quiet) {
      const rid = card.dataset.role;
      const c = roleFormOf(card);
      const err = baseError(c.baseUrl);
      if (err) { roleResultOf(card, 'bad', '地址格式不对', err); return false; }
      if (c.apiKey && (c.apiKey.length < 6 || c.apiKey.length > 500)) {
        roleResultOf(card, 'bad', 'Key 长度不对', 'API Key 长度应在 6–500 之间，请检查是否粘贴完整。');
        return false;
      }
      try {
        roleState[rid] = await ai.setRoleConfig(rid, c);
        paintRoleCard(card, roleState[rid]);
        paintRolesSummary();
        if (!quiet) {
          const meta = roleMetaOf(rid);
          const how = c.enabled
            ? (c.apiKey ? '使用此角色自己的 Key' : '使用公共额度')
            : '沿用上方默认配置';
          roleResultOf(card, 'ok', '已保存', meta.name + '：' + how + '。');
        }
        return true;
      } catch (e) {
        roleResultOf(card, 'bad', '保存失败', (e && e.message) || '未知错误');
        return false;
      }
    }

    $$('[data-role]').forEach(card => {
      const rid = card.dataset.role;
      const meta = roleMetaOf(rid);
      card.querySelectorAll('[data-role-enabled]').forEach(btn => {
        btn.onclick = async () => {
          const enabled = btn.dataset.roleEnabled === '1';
          card.querySelectorAll('[data-role-enabled]').forEach(b => {
            const on = b === btn;
            b.classList.toggle('on', on);
            b.setAttribute('aria-pressed', on ? 'true' : 'false');
          });
          const ok = await saveRoleCard(card, true);
          if (!ok) {
            paintRoleCard(card, roleState[rid] || { enabled: false });
            return;
          }
          roleResultOf(card, '', enabled ? '已启用 ' + meta.name : '已改为沿用默认',
            enabled
              ? '之后的该任务调用会使用下面的地址 / Key / 模型；留空则用后端默认或公共额度。'
              : '之后的该任务调用回到上方默认配置（没有默认 Key 时走公共额度）。');
        };
      });

      const keyInput = card.querySelector('[data-role-field="apiKey"]');
      const eye = card.querySelector('[data-role-eye]');
      if (eye && keyInput) {
        eye.onclick = () => {
          const show = keyInput.type === 'password';
          keyInput.type = show ? 'text' : 'password';
          eye.textContent = show ? '隐藏' : '显示';
          eye.setAttribute('aria-label', show ? '隐藏此角色的 API Key' : '显示此角色的 API Key');
        };
      }

      card.addEventListener('click', async e => {
        const btn = e.target.closest && e.target.closest('[data-role-act]');
        if (!btn) return;
        const act = btn.dataset.roleAct;

        if (act === 'save') {
          btn.disabled = true;
          try { await saveRoleCard(card, false); }
          finally { btn.disabled = false; }
          return;
        }

        if (act === 'clear') {
          if (!keyInput) return;
          if (!await ui.confirmBox('清除「' + meta.name + '」这个任务保存的 API Key？启用状态下之后会走公共额度。', { ok: '清除 Key', cancel: '取消' })) return;
          const c = roleFormOf(card);
          c.apiKey = '';
          try {
            roleState[rid] = await ai.setRoleConfig(rid, c);
            keyInput.value = '';
            paintRoleCard(card, roleState[rid]);
            paintRolesSummary();
            roleResultOf(card, '', '已清除此角色的 Key', '其它字段（地址与模型）保留。');
          } catch (err) {
            roleResultOf(card, 'bad', '清除失败', (err && err.message) || '未知错误');
          }
          return;
        }

        if (act === 'test') {
          const c = roleFormOf(card);
          const err = baseError(c.baseUrl);
          if (err) { roleResultOf(card, 'bad', '地址格式不对', err); return; }
          if (c.apiKey && (c.apiKey.length < 6 || c.apiKey.length > 500)) {
            roleResultOf(card, 'bad', 'Key 长度不对', 'API Key 长度应在 6–500 之间，请检查是否粘贴完整。');
            return;
          }
          const old = btn.textContent;
          btn.disabled = true;
          btn.textContent = '测试中…';
          roleResultOf(card, '', '正在测试此角色…',
            (c.enabled ? '使用下面填写的地址与 Key' : '当前沿用默认，将测试上方默认配置') + '，最多等 45 秒。');
          try {
            const r = c.enabled
              ? await ai.test({ provider: '', baseUrl: c.baseUrl, apiKey: c.apiKey, model: c.model }, rid)
              : await ai.test(null, rid);
            const text = String((r && r.text) || '').replace(/\s+/g, ' ').trim().slice(0, 160);
            roleResultOf(card, 'ok', '此角色连接成功',
              '模型：' + ((r && r.model) || c.model || '后端默认') +
              ' · 返回：' + (text || '（空）') +
              ' · ' + ((r && r.source) === 'byok' ? '使用填写的 Key' : '使用公共额度'));
            if (c.enabled) {
              roleState[rid] = await ai.setRoleConfig(rid, c);
              paintRoleCard(card, roleState[rid]);
              paintRolesSummary();
            }
          } catch (err2) {
            roleResultOf(card, 'bad', '此角色连接失败', (err2 && err2.message) || '未知错误');
          } finally {
            btn.disabled = false;
            btn.textContent = old;
          }
        }
      });
    });

    /* ---------- AI 重新检测 ---------- */
    $('#set-recheck').onclick = async () => {
      const btn = $('#set-recheck');
      const msg = $('#set-recheck-msg');
      btn.disabled = true;
      const old = btn.innerHTML;
      btn.textContent = '检测中…';
      if (msg) { msg.textContent = '正在请求 /api/health…'; msg.style.color = 'var(--sub)'; }
      try {
        const st = await probeSoft(6000);
        const cfg = await ai.getConfig();
        paintAiStatus(st, cfg);
        const text = !st.available ? '后端未连接：' + (st.error || '') : st.enabled ? '伴学引擎可用 · ' + (st.byok ? (cfg.model || '自带 Key') : st.model || '公共额度') : '后端在线，但没有可用 Key';
        if (msg) { msg.textContent = text; msg.style.color = st.available && st.enabled ? 'var(--ok)' : 'var(--warn)'; }
        ui.toast(st.available ? '后端正常' : '后端没连上', st.available ? 'ok' : 'bad');
      } catch (e) {
        if (msg) { msg.textContent = '检测失败：' + (e.message || e); msg.style.color = 'var(--warn)'; }
      } finally {
        btn.disabled = false;
        btn.innerHTML = old;
      }
    };

    /* ---------- 备份导出 / 导入 ---------- */
    const localStats = $('#set-local-stats');
    async function paintLocalStats() {
      if (!localStats) return;
      try { localStats.innerHTML = localStatsHtml(await store.stats()); } catch (e) { /* ignore */ }
    }

    $('#bk-export').onclick = async () => {
      const btn = $('#bk-export');
      const withPdf = !!(document.getElementById('bk-pdf') && document.getElementById('bk-pdf').checked);
      btn.disabled = true;
      ui.toast(withPdf ? '正在打包（含 PDF，可能要几秒）…' : '正在打包…');
      try {
        const pack = await snapshot(withPdf);
        const blob = new Blob([JSON.stringify(pack)], { type: 'application/json' });
        MLS.util.download(blob, '星汐学园备份-' + ymd() + '.json');
        ui.toast('已导出 ' + bytes(blob.size) + (withPdf ? '（含 PDF）' : ''), 'ok');
      } catch (e) {
        ui.noticeBox('导出失败：' + esc(e.message || String(e)));
      } finally {
        btn.disabled = false;
      }
    };

    $('#bk-share').onclick = async () => {
      const btn = $('#bk-share');
      btn.disabled = true;
      ui.toast('正在打包轻量课程包…');
      try {
        const pack = await snapshot(false);
        pack.share = true;
        pack.profile = { nickname: '', avatar: '' };
        pack.settings = { promptProfile: pack.settings.promptProfile, promptCustom: pack.settings.promptCustom || '' };
        pack.attempts = []; pack.mastery = []; pack.wrongs = []; pack.cards = []; pack.exams = [];
        pack.english = { fontSize: 17, positions: {} };
        if (pack.meta) { pack.meta.timetable = []; pack.meta.countdowns = []; pack.meta.timetableConfig = {}; pack.meta.continue = null; pack.meta.pinnedCourses = []; pack.meta.courseOrder = []; }
        const blob = new Blob([JSON.stringify(pack)], { type: 'application/json' });
        MLS.util.download(blob, '星汐学园课程包-' + ymd() + '.study');
        ui.toast('已导出 ' + bytes(blob.size) + '，同学导入即可学习', 'ok');
      } catch (e) {
        ui.noticeBox('导出失败：' + esc(e.message || String(e)));
      } finally {
        btn.disabled = false;
      }
    };

    const importInput = $('#bk-import');
    importInput.onchange = async e => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      try {
        ui.toast('正在读取备份…');
        let pack;
        try { pack = JSON.parse(String(await f.text()).replace(/^\uFEFF/, '')); }
        catch (err) { ui.noticeBox('文件不是合法 JSON'); return; }
        if (!pack || pack.format !== PACK_FORMAT) { ui.noticeBox('这不是星汐学园导出的备份文件。'); return; }
        const opts = await openRestoreDialog(pack, f.name || '本地文件');
        if (!opts) return;
        const r = await restorePack(pack, opts);
        ui.toast('已恢复：' + r.courses + ' 门课 / ' + r.kps + ' 个知识点 / ' + r.questions + ' 道题 / ' + r.wrongs + ' 道错题 / ' + r.timetable + ' 节排课' + (r.assets ? ' / 原件 ' + r.assets + ' 份' : ''), 'ok');
        const s = await store.settings();
        MLS.app.applyTheme(s);
        MLS.app.paintProfile();
        await paintLocalStats();
        await MLS.app.render();
      } catch (err) {
        ui.noticeBox('导入失败：' + esc(err.message || String(err)));
      } finally {
        e.target.value = '';
      }
    };

    /* ---------- WebDAV ---------- */
    function davCfg() {
      return {
        url: ($('#dav-url').value || '').trim(),
        path: ($('#dav-path').value || '').trim(),
        user: ($('#dav-user').value || '').trim(),
        pass: $('#dav-pass').value || ''
      };
    }
    function davTarget(c) {
      const base = /\/$/.test(c.url) ? c.url : c.url + '/';
      return base + String(c.path || '').replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/');
    }
    function authHeader(c) {
      return 'Basic ' + btoa(unescape(encodeURIComponent((c.user || '') + ':' + (c.pass || ''))));
    }
    function davMsg(msg, ok) {
      const el = $('#dav-msg');
      if (!el) return;
      el.textContent = msg;
      el.style.color = ok === true ? 'var(--ok)' : ok === 'bad' ? 'var(--warn)' : 'var(--sub)';
    }
    async function saveDav(patch) {
      const prev = await store.getMeta('webdav', {});
      const next = Object.assign({}, prev || {}, patch || {});
      await store.setMeta('webdav', next);
      return next;
    }

    $('#dav-up').onclick = async () => {
      const btn = $('#dav-up');
      const c = davCfg();
      if (!c.url || !c.path || !c.user) { davMsg('地址、路径、用户名都要填。', 'bad'); return; }
      await saveDav(c);
      btn.disabled = true;
      const withPdf = !!(document.getElementById('bk-pdf') && document.getElementById('bk-pdf').checked);
      davMsg(withPdf ? '正在打包（含 PDF）并上传…' : '正在打包并上传…');
      try {
        const pack = await snapshot(withPdf);
        const body = JSON.stringify(pack);
        const r = await fetch(davTarget(c), {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Authorization: authHeader(c) },
          body: body
        });
        if (r.ok || r.status === 201 || r.status === 204) {
          davMsg('已上传（' + Math.round(body.length / 1024) + ' KB）：' + c.path, true);
          const fields = document.getElementById('dav-fields');
          if (fields) fields.open = false;
          ui.toast('已上传到网盘', 'ok');
          setTimeout(() => { MLS.app.render(); }, 350);
        } else {
          const why = r.status === 401 ? '（用户名或应用密码不对）'
            : r.status === 403 ? '（没有写权限）'
            : r.status === 404 ? '（路径不存在，先建好文件夹）'
            : r.status === 507 ? '（网盘空间不足）' : '';
          davMsg('上传失败：HTTP ' + r.status + why, 'bad');
        }
      } catch (e) {
        const why = e && e.name === 'TypeError'
          ? '连不上：地址写错，或网盘不允许浏览器跨域。可改用【导出备份文件】。'
          : ('上传失败：' + ((e && e.message) || '未知错误'));
        davMsg(why, 'bad');
      } finally {
        btn.disabled = false;
      }
    };

    $('#dav-down').onclick = async () => {
      const btn = $('#dav-down');
      const c = davCfg();
      if (!c.url || !c.path || !c.user) { davMsg('地址、路径、用户名都要填。', 'bad'); return; }
      await saveDav(c);
      btn.disabled = true;
      davMsg('正在读取网盘备份…');
      try {
        const r = await fetch(davTarget(c), { method: 'GET', headers: { Authorization: authHeader(c) } });
        if (!r.ok) {
          davMsg('读取失败：HTTP ' + r.status + (r.status === 404 ? '（网盘上还没有备份）' : r.status === 401 ? '（用户名或应用密码不对）' : ''), 'bad');
          return;
        }
        const pack = JSON.parse(String(await r.text()).replace(/^\uFEFF/, ''));
        if (!pack || pack.format !== PACK_FORMAT) { davMsg('这份文件不是星汐学园的备份。', 'bad'); return; }
        const opts = await openRestoreDialog(pack, 'WebDAV · ' + (c.path || '云端备份'));
        if (!opts) { davMsg('已取消恢复。'); return; }
        const x = await restorePack(pack, opts);
        davMsg('已恢复：' + x.courses + ' 门课 / ' + x.kps + ' 个知识点 / ' + x.questions + ' 道题 / ' + x.wrongs + ' 道错题 / ' + x.timetable + ' 节排课' + (x.assets ? ' / 原件 ' + x.assets + ' 份' : ''), true);
        const s = await store.settings();
        MLS.app.applyTheme(s);
        MLS.app.paintProfile();
        ui.toast('已从网盘恢复', 'ok');
        await MLS.app.render();
      } catch (e) {
        const why = e && e.name === 'SyntaxError'
          ? '文件不是合法 JSON。'
          : (e && e.message ? e.message : '文件不是本应用的备份，或网盘不允许浏览器跨域。');
        davMsg('恢复失败：' + why, 'bad');
      } finally {
        btn.disabled = false;
      }
    };

    $('#dav-clear').onclick = async () => {
      await store.setMeta('webdav', {});
      ['dav-url', 'dav-path', 'dav-user', 'dav-pass'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = '';
      });
      const auto = $('#dav-auto'); if (auto) auto.checked = false;
      davMsg('已清除本机保存的网盘账号（云端文件不会删除）。', true);
      ui.toast('已清除网盘设置');
    };

    /* ---------- WebDAV 自动备份 ---------- */
    function autoGroups() {
      return Array.prototype.slice.call(document.querySelectorAll('[data-auto-group]'))
        .filter(x => x.checked).map(x => x.getAttribute('data-auto-group'));
    }
    function autoStatus(msg, bad) {
      const el = $('#dav-auto-status');
      if (el) { el.textContent = msg; el.style.color = bad ? 'var(--warn)' : 'var(--sub)'; }
    }
    function autoMinutes() {
      const b = document.querySelector('#dav-auto-interval [data-auto-min].on');
      return Number(b && b.dataset.autoMin) || 180;
    }
    function intervalText(min) {
      const n = Number(min) || 180;
      if (n >= 10080) return '每周';
      if (n >= 1440) return '每天';
      if (n >= 720) return '每 12 小时';
      if (n >= 180) return '每 3 小时';
      return '每 1 小时';
    }
    async function saveAutoConfig() {
      const c = davCfg();
      const auto = !!($('#dav-auto') && $('#dav-auto').checked);
      return saveDav(Object.assign({}, c, { auto, intervalMin: autoMinutes(), autoGroups: autoGroups() }));
    }
    const autoToggle = $('#dav-auto');
    if (autoToggle) autoToggle.onchange = async () => {
      if (autoToggle.checked) {
        const c = davCfg();
        if (!c.url || !c.path || !c.user || !c.pass) {
          autoToggle.checked = false;
          davMsg('开启自动备份前，请先填完整地址、路径、用户名和密码。', 'bad');
          return;
        }
      }
      await saveAutoConfig();
      autoStatus(autoToggle.checked ? '自动备份已开启，页面打开时' + intervalText(autoMinutes()) + '检查一次。' : '自动备份已关闭。');
    };
    document.querySelectorAll('#dav-auto-interval [data-auto-min]').forEach(btn => {
      btn.onclick = async () => {
        document.querySelectorAll('#dav-auto-interval [data-auto-min]').forEach(b => b.classList.toggle('on', b === btn));
        await saveAutoConfig();
        autoStatus('备份间隔已更新为' + intervalText(btn.dataset.autoMin) + '。');
      };
    });
    document.querySelectorAll('[data-auto-group]').forEach(cb => {
      cb.onchange = async () => {
        await saveAutoConfig();
        autoStatus('已更新自动备份内容：' + autoGroups().length + ' 类。');
      };
    });
    const autoNow = $('#dav-auto-now');
    if (autoNow) autoNow.onclick = async () => {
      autoNow.disabled = true;
      autoStatus('正在打包并上传…');
      try {
        await saveAutoConfig();
        const r = await MLS.autoBackup.run('manual');
        if (r && r.ok) autoStatus('自动备份成功：' + Math.round(r.bytes / 1024) + ' KB');
        else autoStatus('未执行：' + ((r && (r.error || r.skipped)) || '请检查网盘配置'), true);
      } catch (e) {
        autoStatus('自动备份失败：' + (e.message || e), true);
      } finally {
        autoNow.disabled = false;
      }
    };

    /* ---------- 恢复内置课程 ---------- */
    const restoreBuiltin = $('#restore-builtin');
    if (restoreBuiltin) restoreBuiltin.onclick = async () => {
      if (!await ui.confirmBox('恢复内置课程会重新写入内置知识点和题库，不会删除你的上传课程。继续吗？', { ok: '恢复', cancel: '取消' })) return;
      restoreBuiltin.disabled = true;
      try {
        if (!MLS.ingest || !MLS.ingest.seedBuiltin) throw new Error('内置课程模块未加载');
        const r = await MLS.ingest.seedBuiltin(true);
        ui.toast(r && r.seeded ? '内置课程已恢复' : '内置课程已是最新', 'ok');
        await MLS.app.render();
      } catch (e) {
        ui.toast('恢复失败：' + (e.message || e), 'bad');
      } finally {
        restoreBuiltin.disabled = false;
      }
    };

    /* ---------- 危险操作 ---------- */
    $('#wipe').onclick = async () => {
      if (!await ui.confirmBox('确定清空全部本机数据？课程、题目、练习记录、错题、单词卡、模拟考都会删除，无法恢复。', { ok: '确定清空', cancel: '取消' })) return;
      if (!await ui.confirmBox('再确认一次：真的要清空吗？建议先导出备份。', { ok: '清空', cancel: '算了' })) return;
      const btn = $('#wipe');
      btn.disabled = true;
      btn.textContent = '清空中…';
      const dbs = ['courses', 'docs', 'kps', 'questions', 'attempts', 'mastery', 'jobs', 'assets', 'aikeys', 'wrongs', 'cards', 'exams'];
      for (const s of dbs) {
        try {
          const rows = await store.all(s);
          const keyName = s === 'mastery' ? 'kpId' : 'id';
          const keys = rows.map(r => (r && (r[keyName] != null ? r[keyName] : r.k))).filter(k => k != null);
          await store.delMany(s, keys);
        } catch (e) { console.warn('[wipe] ' + s, e); }
      }
      await store.setMeta('builtinVersion', 0);
      await store.setMeta('continue', null);
      await store.saveSettings({ lastCourse: '', lastKp: '' });
      location.hash = '#/';
      location.reload();
    };

    /* ---------- focus=ai 定位高亮 ---------- */
    let focus = '';
    try {
      if (route && route.query && route.query.get) focus = route.query.get('focus') || '';
    } catch (e) { focus = ''; }
    if (focus === 'ai') {
      setTimeout(() => {
        const el = document.getElementById('set-ai');
        if (!el) return;
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        el.classList.add('set-flash');
        setTimeout(() => el.classList.remove('set-flash'), 1900);
      }, 120);
    }
  };

})();
