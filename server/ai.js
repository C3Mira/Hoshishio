// server/ai.js —— AI 代理（零 npm 依赖，只用 Node 内置 fetch）
// 同时支持两种方式：
//   1) 站长公共 Key（server/.env）
//   2) 用户 BYOK：从请求头 X-User-Api-Key / X-User-Base-Url / X-User-Model 读取，
//      内存中即用即弃，不写日志、不落盘。
// 只做四件事：把统一请求转成 OpenAI 兼容的 /chat/completions；JSON 模式兜底解析；
// 失败重试一次；多轮 chat。

const BASE_CFG = {
  baseUrl: (process.env.AI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, ''),
  apiKey: process.env.AI_API_KEY || '',
  model: process.env.AI_MODEL || 'gpt-4o-mini',
  timeoutMs: Math.max(5000, parseInt(process.env.AI_TIMEOUT_MS || '120000', 10)),
  visionModel: process.env.AI_VISION_MODEL || '',
  maxTokens: parseInt(process.env.AI_MAX_TOKENS || '8000', 10)
};

function enabled() { return !!BASE_CFG.apiKey; }
function summary() {
  return { enabled: enabled(), model: BASE_CFG.model, vision: enabled(), timeoutMs: BASE_CFG.timeoutMs };
}
function notConfigured() {
  const e = new Error('AI 没配置：在 server/.env 填 AI_API_KEY，或在网页「设置 → AI 引擎」填入自己的 Key');
  e.code = 'AI_NOT_CONFIGURED';
  return e;
}

function resolve(req) {
  const b = req && req._byok;
  if (b && b.apiKey) {
    return Object.assign({}, BASE_CFG, {
      apiKey: b.apiKey,
      baseUrl: (b.baseUrl || BASE_CFG.baseUrl).replace(/\/+$/, ''),
      model: b.model || BASE_CFG.model,
      visionModel: b.model || BASE_CFG.visionModel,
      source: 'byok'
    });
  }
  return Object.assign({}, BASE_CFG, { source: 'server' });
}
function endpoint(cfg) {
  const b = String(cfg.baseUrl || '').replace(/\/+$/, '');
  if (/\/chat\/completions$/.test(b)) return b;
  return b + '/chat/completions';
}

// 剥掉 ```json 围栏，并尽量从残缺输出里救回 JSON：
//   1) 直接解析  2) 截到第一个 { / [  3) 去尾随逗号
//   4) 仍然失败（被 max_tokens 截断 / 后面跟着废话）就从后往前找最后一个能闭合的位置，补齐括号
function balanceJson(head) {
  const stack = [];
  let inStr = false, esc = false;
  for (const ch of head) {
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === '{' || ch === '[') stack.push(ch);
    else if (ch === '}' || ch === ']') stack.pop();
  }
  let tail = '';
  if (inStr) tail += '"';
  for (let i = stack.length - 1; i >= 0; i--) tail += stack[i] === '{' ? '}' : ']';
  return head + tail;
}

function parseJsonLoose(text) {
  let s = String(text || '').trim();
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  try { return JSON.parse(s); } catch (e) { /* 继续 */ }

  const first = s.search(/[[{]/);
  if (first < 0) throw new Error('返回里没有 JSON');
  const frag = s.slice(first);
  const noTrail = frag.replace(/,\s*([}\]])/g, '$1');
  for (const t of [frag, noTrail]) { try { return JSON.parse(t); } catch (e) { /* next */ } }

  const cands = [];
  for (let i = frag.length - 1; i > 0 && cands.length < 12; i--) {
    if (frag[i] === '}' || frag[i] === ']') cands.push(i);
  }
  for (const idx of cands) {
    let head = frag.slice(0, idx + 1).replace(/,\s*$/, '');
    try { return JSON.parse(balanceJson(head)); } catch (e) { /* next */ }
  }
  throw new Error('AI 返回的 JSON 不完整（可能被长度上限截断）');
}

// 并发闸门：最多 2 个上游请求同时跑
let running = 0;
const waiters = [];
async function acquire() {
  if (running < 2) { running++; return; }
  await new Promise(res => waiters.push(res));
  running++;
}
function release() {
  running = Math.max(0, running - 1);
  const w = waiters.shift();
  if (w) w();
}

async function chat(messages, opts) {
  opts = opts || {};
  const cfg = opts.cfg || BASE_CFG;
  if (!cfg.apiKey) throw notConfigured();
  const body = {
    model: opts.model || cfg.model,
    messages: messages,
    temperature: opts.temperature == null ? 0.4 : opts.temperature,
    max_tokens: Math.min(Number(opts.maxTokens) || cfg.maxTokens, 16000)
  };
  if (opts.json) body.response_format = { type: 'json_object' };

  const once = async () => {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), opts.timeoutMs || cfg.timeoutMs);
    try {
      const byok = cfg.source === 'byok';
      const r = await fetch(endpoint(cfg), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.apiKey },
        body: JSON.stringify(body),
        signal: ac.signal,
        // 用户自定义地址不允许自动跟随重定向，避免被 302 到内网（SSRF）。
        redirect: byok ? 'manual' : 'follow'
      });
      if (byok && r.status >= 300 && r.status < 400) {
        throw Object.assign(new Error('自定义 API 地址返回了重定向，出于安全考虑已拒绝；请直接填写最终地址。'), { retryable: false });
      }
      const raw = await r.text();
      let data = null;
      try { data = JSON.parse(raw); } catch (e) { data = null; }
      if (!r.ok) {
        const m = (data && data.error && (data.error.message || data.error)) || raw.slice(0, 300) || ('HTTP ' + r.status);
        const err = new Error('上游返回 ' + r.status + '：' + String(m).slice(0, 300));
        err.status = r.status;
        err.retryable = r.status === 429 || r.status >= 500;
        throw err;
      }
      if (!data) throw Object.assign(new Error('上游返回的不是 JSON'), { retryable: true });
      const content = (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '';
      return { text: content, usage: data.usage || null, model: data.model || body.model, source: cfg.source };
    } finally { clearTimeout(timer); }
  };

  await acquire();
  try {
    try { return await once(); }
    catch (e) {
      if (e.name === 'AbortError') {
        throw Object.assign(new Error('AI 超时（' + Math.round((opts.timeoutMs || cfg.timeoutMs) / 1000) + ' 秒）'), { retryable: false });
      }
      if (e.retryable) { await new Promise(r => setTimeout(r, 800)); return await once(); }
      throw e;
    }
  } finally { release(); }
}

async function text(req) {
  const cfg = resolve(req);
  const r = await chat([
    { role: 'system', content: String(req.system || '你是一位严谨、耐心的助教。') },
    { role: 'user', content: String(req.user || '') }
  ], { temperature: req.temperature, maxTokens: req.maxTokens, model: req.model, cfg });
  return { text: r.text, usage: r.usage, model: r.model, source: r.source };
}

async function json(req) {
  const cfg = resolve(req);
  const sys = String(req.system || '你只输出 JSON。') +
    (req.schemaHint ? '\n\n输出必须严格符合这个结构（不要注释、不要 Markdown 代码块）：\n' + String(req.schemaHint) : '');
  const r = await chat([
    { role: 'system', content: sys },
    { role: 'user', content: String(req.user || '') }
  ], { temperature: req.temperature == null ? 0.2 : req.temperature, maxTokens: req.maxTokens, json: true, model: req.model, cfg });
  return { data: parseJsonLoose(r.text), text: r.text, usage: r.usage, model: r.model, source: r.source };
}

async function vision(req) {
  const cfg = resolve(req);
  const imgs = Array.isArray(req.images) ? req.images.slice(0, 4) : [];
  if (!imgs.length) throw new Error('没有图片');
  const content = [{ type: 'text', text: String(req.user || '把图片里的内容转成文字，公式用 LaTeX（$…$）。') }];
  imgs.forEach(u => content.push({ type: 'image_url', image_url: { url: String(u) } }));
  const r = await chat([
    { role: 'system', content: String(req.system || '你擅长把课件页面转写成结构化文字，公式用 LaTeX。') },
    { role: 'user', content: content }
  ], { temperature: 0.1, maxTokens: req.maxTokens, model: cfg.visionModel || req.model, cfg });
  return { text: r.text, usage: r.usage, model: r.model, source: r.source };
}

// 多轮对话（汐学姐随身助教）
async function chatReq(req) {
  const cfg = resolve(req);
  const raw = Array.isArray(req.messages) ? req.messages.slice(-30) : [];
  const messages = raw.map(m => ({
    role: ['system', 'user', 'assistant'].indexOf(m && m.role) >= 0 ? m.role : 'user',
    content: String(m && m.content || '').slice(0, 20000)
  })).filter(m => m.content);
  if (!messages.length) throw new Error('没有对话内容');
  const r = await chat(messages, {
    temperature: req.temperature == null ? 0.5 : req.temperature,
    maxTokens: Math.min(Number(req.maxTokens) || 4000, 8000),
    model: req.model,
    cfg
  });
  return { text: r.text, usage: r.usage, model: r.model, source: r.source };
}

function modelsEndpoint(cfg) {
  const b = String(cfg.baseUrl || '').replace(/\/+$/, '');
  if (/\/chat\/completions$/.test(b)) return b.replace(/\/chat\/completions$/, '/models');
  return b + '/models';
}

async function models(req) {
  const cfg = resolve(req);
  if (!cfg.apiKey) throw notConfigured();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 20000);
  try {
    const byok = cfg.source === 'byok';
    const r = await fetch(modelsEndpoint(cfg), {
      headers: { Authorization: 'Bearer ' + cfg.apiKey, Accept: 'application/json' },
      signal: ac.signal,
      redirect: byok ? 'manual' : 'follow'
    });
    if (byok && r.status >= 300 && r.status < 400) {
      throw new Error('自定义 API 地址返回了重定向，出于安全考虑已拒绝；请直接填写最终地址。');
    }
    const raw = await r.text();
    let data = null;
    try { data = JSON.parse(raw); } catch (e) { data = null; }
    if (!r.ok) {
      const m = (data && data.error && (data.error.message || data.error)) || raw.slice(0, 300) || ('HTTP ' + r.status);
      throw new Error('上游返回 ' + r.status + '：' + String(m).slice(0, 300));
    }
    const list = (data && (data.data || data.models)) || [];
    const ids = list.map(x => x && (x.id || x.name)).filter(Boolean).map(String);
    return { models: Array.from(new Set(ids)).sort(), source: cfg.source, baseUrl: cfg.baseUrl };
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('获取模型列表超时');
    throw e;
  } finally { clearTimeout(timer); }
}

async function test(req) {
  const cfg = resolve(req);
  if (!cfg.apiKey) throw notConfigured();
  const r = await chat([
    { role: 'system', content: '你是一个连通性测试助手。' },
    { role: 'user', content: String(req.message || '只回复：连接成功') }
  ], { temperature: 0, maxTokens: 32, cfg });
  return { ok: true, text: r.text, model: r.model, source: r.source };
}

module.exports = {
  enabled, summary, text, json, vision, chatReq, test, chat, models,
  parseJsonLoose, resolve, endpoint, BASE_CFG
};
