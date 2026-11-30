/* core/ai.js —— 调本地后端（window.MLS.ai）
   BYOK：用户在设置里填的 Key 只存本机 IndexedDB，请求时通过 HTTPS 请求头透传，
   后端即用即弃；没填时用 server/.env 的站长兜底 Key。
   所有请求都带超时；失败抛 Error（message 直接可展示）。 */
(function () {
  const MLS = window.MLS = window.MLS || {};
  const BASE = '';

  const PRESETS = [
    { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', hint: '性价比高，数学推理稳' },
    { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', hint: '通用稳定' },
    { id: 'qwen', name: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus', hint: '国内直连，中文好' },
    { id: 'moonshot', name: 'Moonshot / Kimi', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k', hint: '长文本友好' },
    { id: 'siliconflow', name: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1', model: 'deepseek-ai/DeepSeek-V3', hint: '多模型聚合' },
    { id: 'zhipu', name: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash', hint: '有免费额度' },
    { id: 'custom', name: '自定义', baseUrl: '', model: '', hint: '任何 OpenAI 兼容端点' }
  ];

  /* 任务角色：每个角色可单独覆盖 Base URL / Key / 模型；未启用时沿用 aiConfig 与公共 Key。
     配置只存本机 IndexedDB 的 meta.aiRoles，不写备份、不写日志。 */
  const ROLES = [
    { id: 'scan', name: '扫描 / OCR', brief: '扫描件、图片转文字' },
    { id: 'course', name: '课件抽取', brief: '课件知识点抽取与讲解' },
    { id: 'ask', name: '问汐', brief: '聊天答疑、英语阅读与公式修复' },
    { id: 'exam', name: '模拟卷', brief: 'AI 出卷、批改与点评' }
  ];
  const ROLE_IDS = ROLES.map(r => r.id);

  const state = {
    available: false, enabled: false, serverEnabled: false, byok: false,
    model: '', mode: 'none', checkedAt: 0, error: '', publicDailyLimit: 0, limits: null
  };

  let localCfg = null;
  let cfgLoaded = false;

  async function getConfig() {
    if (!cfgLoaded) {
      localCfg = (await MLS.store.getMeta('aiConfig', null)) || {};
      cfgLoaded = true;
    }
    return Object.assign({}, localCfg || {});
  }
  async function setConfig(cfg) {
    localCfg = Object.assign({}, cfg || {});
    cfgLoaded = true;
    await MLS.store.setMeta('aiConfig', localCfg);
    refreshState();
    return localCfg;
  }
  async function clearConfig() {
    localCfg = {}; cfgLoaded = true;
    await MLS.store.setMeta('aiConfig', {});
    refreshState();
  }

  /* ---------- 任务角色配置（meta.aiRoles） ---------- */
  let rolesCache = null;

  function normRole(v) {
    v = v || {};
    return {
      enabled: !!v.enabled,
      baseUrl: typeof v.baseUrl === 'string' ? v.baseUrl.trim() : '',
      apiKey: typeof v.apiKey === 'string' ? v.apiKey : '',
      model: typeof v.model === 'string' ? v.model.trim().slice(0, 160) : ''
    };
  }
  function normRoles(raw) {
    const out = {};
    ROLE_IDS.forEach(id => { out[id] = normRole(raw && raw[id]); });
    return out;
  }
  async function getRoles() {
    if (!rolesCache) {
      let raw = null;
      try { raw = await MLS.store.getMeta('aiRoles', {}); } catch (e) { raw = {}; }
      rolesCache = normRoles(raw);
    }
    return normRoles(rolesCache);
  }
  async function saveRoles(all) {
    rolesCache = normRoles(all);
    await MLS.store.setMeta('aiRoles', rolesCache);
    return normRoles(rolesCache);
  }
  async function setRoleConfig(role, cfg) {
    if (ROLE_IDS.indexOf(String(role)) < 0) throw new Error('未知任务角色：' + role);
    const all = await getRoles();
    all[role] = normRole(cfg);
    await saveRoles(all);
    return normRole(all[role]);
  }

  /* 角色实际生效的配置：启用时用角色自己的字段（留空=后端默认/公共额度），
     未启用时完全沿用 aiConfig。不传 role 时与旧 getConfig 等价。 */
  async function roleConfig(role) {
    const base = await getConfig();
    if (!role) return Object.assign({}, base);
    const all = await getRoles();
    const rc = all[role];
    if (!rc || !rc.enabled) return Object.assign({}, base);
    return { baseUrl: rc.baseUrl, apiKey: rc.apiKey, model: rc.model };
  }
  async function roleHeaders(role) {
    return byokHeaders(await roleConfig(role));
  }

  function byokHeaders(cfg) {
    const h = {};
    if (cfg && cfg.apiKey) {
      h['X-User-Api-Key'] = cfg.apiKey;
      if (cfg.baseUrl) h['X-User-Base-Url'] = cfg.baseUrl;
      if (cfg.model) h['X-User-Model'] = cfg.model;
    }
    return h;
  }

  function refreshState() {
    const c = localCfg || {};
    state.byok = !!c.apiKey;
    state.enabled = state.byok || state.serverEnabled;
    state.mode = state.byok ? 'byok' : state.serverEnabled ? 'server' : 'none';
    state.model = state.byok ? (c.model || '自定义模型') : state.model;
  }

  async function req(path, body, timeoutMs, cfg, role) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs || 130000);
    try {
      const useCfg = cfg || await roleConfig(role);
      const r = await fetch(BASE + path, {
        method: 'POST',
        headers: Object.assign({ 'Content-Type': 'application/json' }, byokHeaders(useCfg)),
        body: JSON.stringify(body),
        signal: ac.signal
      });
      const text = await r.text();
      let data = null;
      try { data = JSON.parse(text); } catch (e) { data = null; }
      if (!r.ok) {
        const msg = (data && data.error) || ('HTTP ' + r.status + ' ' + text.slice(0, 160));
        const err = new Error(msg);
        err.status = r.status;
        throw err;
      }
      return data || {};
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('模型请求超时');
      if (e instanceof TypeError) throw new Error('连不上本地后端：先运行 node server/index.js');
      throw e;
    } finally { clearTimeout(timer); }
  }

  async function probe() {
    await getConfig();
    try {
      const r = await fetch(BASE + '/api/health', { cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      state.available = true;
      state.serverEnabled = !!(j.ai && j.ai.enabled);
      state.model = (j.ai && j.ai.model) || '';
      state.publicDailyLimit = (j.ai && j.ai.publicDailyLimit) || 0;
      state.limits = (j.ai && j.ai.limits) || null;
      state.checkedAt = Date.now();
      state.error = '';
      refreshState();
      return state;
    } catch (e) {
      state.available = false;
      state.serverEnabled = false;
      state.checkedAt = Date.now();
      state.error = e.message;
      refreshState();
      return state;
    }
  }

  async function test(cfg, role) {
    const r = await req('/api/ai/test', { message: '只回复：连接成功' }, 45000, cfg, role);
    return r;
  }

  /* 兼容旧写法：第二个参数可以是旧的 cfg，也可以是 { role, cfg }。
     传 { role:'ask' } 时按角色配置生成请求头；不传 role 时行为与旧版完全一致。 */
  function optsOf(opts) {
    if (opts && typeof opts === 'object' && opts.role) {
      const cfg = opts.cfg || (opts.apiKey || opts.baseUrl || opts.model
        ? { apiKey: opts.apiKey || '', baseUrl: opts.baseUrl || '', model: opts.model || '' }
        : null);
      return { cfg: cfg, role: opts.role };
    }
    return { cfg: opts || null, role: '' };
  }

  const text = (payload, opts) => {
    const o = optsOf(opts);
    return req('/api/ai/text', payload, 130000, o.cfg, o.role).then(r => r.text || '');
  };
  const json = (payload, opts) => {
    const o = optsOf(opts);
    return req('/api/ai/json', payload, 140000, o.cfg, o.role).then(r => r.data);
  };
  const vision = (payload, opts) => {
    const o = optsOf(opts);
    return req('/api/ai/vision', payload, 180000, o.cfg, o.role).then(r => r.text || '');
  };
  const models = (payload, opts) => {
    const o = optsOf(opts);
    return req('/api/ai/models', payload || {}, 25000, o.cfg, o.role);
  };
  const chat = (messages, opts) => {
    const o = Object.assign({}, opts || {});
    const cfg = o.cfg;
    const role = o.role;
    const timeout = o.timeoutMs;
    delete o.cfg; delete o.timeoutMs; delete o.role;
    return req('/api/ai/chat', Object.assign({ messages }, o), timeout || 130000, cfg, role)
      .then(r => ({ text: r.text || '', model: r.model || '' }));
  };

  /* 带缓存的生成：同 key 只调一次，结果写 IndexedDB（换机器/清缓存才会重生成） */
  async function cached(key, producer) {
    const hit = await MLS.store.get('aikeys', key);
    if (hit && hit.payload) return hit.payload;
    const payload = await producer();
    await MLS.store.put('aikeys', { key, payload, at: Date.now() });
    return payload;
  }
  async function dropCache(key) { await MLS.store.del('aikeys', key); }

  function guard() {
    if (!state.available) throw new Error('后端没启动：在项目根目录运行 node server/index.js');
    if (!state.enabled) throw new Error('伴学引擎还没配置：在「设置 →伴学引擎」填入自己的 Key，或在 server/.env 配置公共 Key');
  }

  MLS.ai = {
    state, PRESETS, ROLES, getConfig, setConfig, clearConfig, refreshState,
    getRoles, setRoleConfig, roleConfig, roleHeaders,
    probe, test, text, json, vision, models, chat, cached, dropCache, guard, byokHeaders
  };
})();
