// server/index.js —— 零依赖后端：静态托管 + AI 代理（公共 Key / BYOK 双轨）
// 启动：node server/index.js      （可选：PORT=3000 node server/index.js）
//
// 取舍：
//   1. 零 npm 依赖，只用 Node 内置模块（fetch / http / fs）
//   2. 只服务 site/ 静态文件 + /api/ai/*；用户数据全在浏览器 IndexedDB，服务端不存账号与进度
//   3. 公共 Key 只在服务端读；用户自带 Key 通过请求头透传，内存即用即弃，不写日志
//   4. 默认只监听 127.0.0.1；公网部署时设 HOST=0.0.0.0，并配置 CORS_ORIGINS / PUBLIC_DAILY_LIMIT
const fs = require('fs');
const path = require('path');
const http = require('http');
const dns = require('dns').promises;
const net = require('net');

/* ---------- 0. 加载 .env（必须在 require('./ai') 之前） ---------- */
(function loadEnv() {
  const candidates = [path.join(__dirname, '.env'), path.join(__dirname, '..', '.env')];
  for (const f of candidates) {
    if (!fs.existsSync(f)) continue;
    fs.readFileSync(f, 'utf8').split(/\r?\n/).forEach(line => {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
      if (!m) return;
      let v = m[2].trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      if (process.env[m[1]] === undefined) process.env[m[1]] = v;
    });
  }
})();

const ai = require('./ai');
const community = require('./community');
const admin = require('./admin');

const PORT = parseInt(process.env.PORT || '3000', 10);
const HOST = process.env.HOST || '127.0.0.1';
const ROOT = path.join(__dirname, '..');
const SITE = path.join(ROOT, 'site');
const MAX_BODY = 24 * 1024 * 1024;   // 24MB：够放 4 张页面截图做 OCR
const rawDailyLimit = parseInt(process.env.PUBLIC_DAILY_LIMIT || '15', 10);
const PUBLIC_DAILY_LIMIT = Number.isFinite(rawDailyLimit) ? Math.max(0, rawDailyLimit) : 15;
const ALLOW_PRIVATE_BASE_URL = process.env.ALLOW_PRIVATE_BASE_URL === '1';
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const CORS_ORIGINS = (process.env.CORS_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.map': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.pdf': 'application/pdf',
  '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8'
};

function json(res, code, obj, extra) {
  const body = JSON.stringify(obj);
  res.writeHead(code, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin'
  }, extra || {}));
  res.end(body);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > (limit || MAX_BODY)) { reject(Object.assign(new Error('请求体太大'), { code: 'TOO_LARGE' })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve(null);
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (e) { reject(Object.assign(new Error('请求体不是合法 JSON'), { code: 'BAD_JSON' })); }
    });
    req.on('error', reject);
  });
}

function corsHeaders(req) {
  const origin = req.headers.origin;
  let allow = '';
  if (origin) {
    if (CORS_ORIGINS.length) {
      allow = CORS_ORIGINS.indexOf(origin) >= 0 ? origin : '';
    } else {
      // 未配置白名单时只允许同源页面；公网部署请显式配置 CORS_ORIGINS。
      try {
        const u = new URL(origin);
        const host = String(req.headers.host || '').toLowerCase();
        if (u.host.toLowerCase() === host && /^https?:$/.test(u.protocol)) allow = origin;
      } catch (e) { /* file:// / null 等来源不授权 */ }
    }
  }
  const h = {
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Admin-Token, X-User-Api-Key, X-User-Base-Url, X-User-Model',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Expose-Headers': 'Content-Disposition, X-RateLimit-Remaining',
    'Access-Control-Max-Age': '600',
    'Vary': 'Origin'
  };
  if (allow) h['Access-Control-Allow-Origin'] = allow;
  return h;
}

/* ---------- BYOK 请求头 ---------- */
function normalizeHost(hostname) {
  let h = String(hostname || '').toLowerCase().trim().replace(/\.$/, '');
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  if (h.startsWith('::ffff:')) {
    const rest = h.slice(7);
    if (net.isIPv4(rest)) return rest;
    const m = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(rest);
    if (m) {
      const a = parseInt(m[1], 16), b = parseInt(m[2], 16);
      return [(a >> 8) & 255, a & 255, (b >> 8) & 255, b & 255].join('.');
    }
  }
  return h;
}

function isPrivateHost(hostname) {
  const h = normalizeHost(hostname);
  if (!h) return true;
  if (h === 'localhost' || h === '::' || h === '::1' || h === '0.0.0.0') return true;
  if (h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.localhost')) return true;
  if (net.isIPv4(h)) {
    const p = h.split('.').map(Number);
    if (p[0] === 0 || p[0] === 10 || p[0] === 127) return true;
    if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true;
    if (p[0] === 169 && p[1] === 254) return true;
    if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;
    if (p[0] === 192 && p[1] === 168) return true;
    if (p[0] === 192 && p[1] === 0 && (p[2] === 0 || p[2] === 2)) return true;
    if (p[0] === 198 && (p[1] === 18 || p[1] === 19)) return true;
    if (p[0] === 198 && p[1] === 51 && p[2] === 100) return true;
    if (p[0] === 203 && p[1] === 0 && p[2] === 113) return true;
    if (p[0] >= 224) return true;
    return false;
  }
  if (net.isIPv6(h)) {
    if (/^f[cd]/.test(h) || /^fe[89ab]/.test(h) || /^ff/.test(h)) return true; // ULA / link-local / multicast
    if (/^2001:db8(:|$)/.test(h)) return true; // documentation
  }
  return false;
}

async function assertPublicBaseUrl(baseUrl) {
  let u;
  try { u = new URL(baseUrl); } catch (e) {
    throw Object.assign(new Error('API 地址不是合法 URL'), { code: 'BAD_BYOK', status: 400 });
  }
  if (!/^https?:$/.test(u.protocol)) {
    throw Object.assign(new Error('API 地址只支持 http/https'), { code: 'BAD_BYOK', status: 400 });
  }
  if (ALLOW_PRIVATE_BASE_URL) return;
  const host = normalizeHost(u.hostname);
  if (isPrivateHost(host)) {
    throw Object.assign(new Error('出于安全考虑，后端拒绝代理到内网地址。用本地模型请设置 ALLOW_PRIVATE_BASE_URL=1 后重启。'), { code: 'BAD_BYOK', status: 400 });
  }
  if (!net.isIP(host)) {
    let addrs = [];
    try { addrs = await dns.lookup(host, { all: true, verbatim: true }); }
    catch (e) {
      throw Object.assign(new Error('API 地址的域名无法解析'), { code: 'BAD_BYOK', status: 400 });
    }
    if (!addrs.length || addrs.some(a => isPrivateHost(a.address))) {
      throw Object.assign(new Error('出于安全考虑，后端拒绝代理到内网地址。'), { code: 'BAD_BYOK', status: 400 });
    }
  }
}

async function byokFrom(req) {
  const rawKey = req.headers['x-user-api-key'];
  if (!rawKey) return null;
  const key = String(Array.isArray(rawKey) ? rawKey[0] : rawKey).trim();
  if (key.length < 6 || key.length > 500) throw Object.assign(new Error('API Key 格式不对（长度应在 6–500 之间）'), { code: 'BAD_BYOK', status: 400 });
  let baseUrl = '';
  const rawBase = req.headers['x-user-base-url'];
  if (rawBase) {
    baseUrl = String(Array.isArray(rawBase) ? rawBase[0] : rawBase).trim();
    await assertPublicBaseUrl(baseUrl);
    baseUrl = baseUrl.replace(/\/+$/, '');
  }
  const rawModel = req.headers['x-user-model'];
  const model = rawModel ? String(Array.isArray(rawModel) ? rawModel[0] : rawModel).trim().slice(0, 160) : '';
  return { apiKey: key, baseUrl: baseUrl, model: model };
}

/* ---------- 公共额度限流（只对使用站长 Key 的请求生效） ---------- */
const rate = new Map();
function clientIp(req) {
  let ip = '';
  if (TRUST_PROXY) {
    const real = req.headers['x-real-ip'];
    if (real) ip = String(Array.isArray(real) ? real[0] : real).trim();
    if (!ip) {
      const xf = req.headers['x-forwarded-for'];
      if (xf) {
        const chain = String(xf).split(',').map(s => s.trim()).filter(Boolean);
        ip = chain.length ? chain[chain.length - 1] : ''; // 最后一跳是可信代理写入的真实地址
      }
    }
  }
  if (!ip) ip = (req.socket && req.socket.remoteAddress) || 'unknown';
  return ip.replace(/^::ffff:/, '');
}
function dayKey() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function checkPublicLimit(req) {
  if (!PUBLIC_DAILY_LIMIT) return { ok: true, remaining: Infinity };
  const ip = clientIp(req);
  const day = dayKey();
  const key = ip + '|' + day;
  const rec = rate.get(key) || { n: 0, day };
  if (rec.n >= PUBLIC_DAILY_LIMIT) {
    return { ok: false, remaining: 0, limit: PUBLIC_DAILY_LIMIT };
  }
  rec.n++;
  rate.set(key, rec);
  // 顺手清掉前一天的记录，避免内存无限增长
  if (rate.size > 5000) {
    for (const [k, v] of rate) if (v.day !== day) rate.delete(k);
  }
  return { ok: true, remaining: Math.max(0, PUBLIC_DAILY_LIMIT - rec.n), limit: PUBLIC_DAILY_LIMIT };
}

function serveStatic(req, res) {
  let rel = decodeURIComponent((req.url || '/').split('?')[0]);
  if (rel === '/') rel = '/index.html';
  let full = path.join(SITE, path.normalize(rel).replace(/^([/\\])+/, ''));
  const siteWithSep = SITE.endsWith(path.sep) ? SITE : SITE + path.sep;
  if (!full.startsWith(siteWithSep) && full !== SITE) { res.writeHead(403); res.end('forbidden'); return; }

  if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    if (!path.extname(full)) full = path.join(SITE, 'index.html');
    else { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('not found'); return; }
  }

  const ext = path.extname(full).toLowerCase();
  const stat = fs.statSync(full);
  const etag = '"' + stat.size.toString(16) + '-' + stat.mtimeMs.toString(16) + '"';
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'ETag': etag,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Frame-Options': 'SAMEORIGIN',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Cache-Control': /\.(woff2|woff|ttf|otf|png|jpg|jpeg|webp|ico|wasm|svg)$/.test(ext)
      ? 'public, max-age=31536000, immutable'
      : 'no-cache'
  };
  if (ext === '.html') {
    headers['Cache-Control'] = 'no-store';
    // 用 HTML 文件自身 mtime 做版本号：同一版本内可复用缓存，改文件后自动换 URL。
    const stamp = hex6(stat.mtimeMs);
    const html = fs.readFileSync(full, 'utf8')
      .replace(/(src|href)="((?!https?:|\/\/|data:|#)[^"?#]+\.(?:js|mjs|css))"/g, '$1="$2?v=' + stamp + '"');
    res.writeHead(200, Object.assign(headers, { 'Content-Length': Buffer.byteLength(html) }));
    res.end(html);
    return;
  }
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); res.end(); return; }
  res.writeHead(200, Object.assign(headers, { 'Content-Length': stat.size }));
  fs.createReadStream(full).pipe(res);
}
function hex6(n) { return Math.floor(n).toString(36).slice(-6); }

/* ---------- API ---------- */
async function handleApi(req, res, urlPath) {
  const cors = corsHeaders(req);
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return; }

  if (urlPath === '/api/health' && req.method === 'GET') {
    const s = ai.summary();
    return json(res, 200, {
      ok: true, version: 4, time: new Date().toISOString(),
      ai: Object.assign({}, s, {
        byok: true,
        publicDailyLimit: PUBLIC_DAILY_LIMIT,
        limits: { daily: PUBLIC_DAILY_LIMIT || null }
      }),
      admin: { enabled: admin.enabled() },
      community: { enabled: true, uploadEnabled: community.uploadEnabled() }
    }, cors);
  }

  // 社区 / 管理后台：各自处理路由、鉴权、请求体大小与错误；不碰下面的 AI 路由与静态托管
  if (urlPath.startsWith('/api/community/')) {
    return community.handle(req, res, urlPath, { json, readBody, cors, clientIp });
  }
  if (urlPath.startsWith('/api/admin/')) {
    return admin.handle(req, res, urlPath, { json, readBody, cors, clientIp });
  }

  const routes = {
    '/api/ai/text': ai.text,
    '/api/ai/json': ai.json,
    '/api/ai/vision': ai.vision,
    '/api/ai/chat': ai.chatReq,
    '/api/ai/test': ai.test,
    '/api/ai/models': ai.models
  };
  const handler = routes[urlPath];
  if (handler) {
    if (req.method !== 'POST') return json(res, 405, { error: '只接受 POST' }, cors);

    let byok = null;
    try { byok = await byokFrom(req); }
    catch (e) { return json(res, e.status || 400, { error: e.message, code: e.code }, cors); }

    let limitInfo = { remaining: Infinity };
    if (!byok && PUBLIC_DAILY_LIMIT) {
      limitInfo = checkPublicLimit(req);
      if (!limitInfo.ok) {
        return json(res, 429, {
          error: '今日公共 AI 体验次数已用完（' + PUBLIC_DAILY_LIMIT + ' 次/天）。到「设置 → AI 引擎」填自己的 Key 即可无限使用，也更安全。',
          code: 'RATE_LIMITED',
          limit: PUBLIC_DAILY_LIMIT
        }, Object.assign({ 'Retry-After': '3600' }, cors));
      }
    }

    let body;
    try { body = await readBody(req); }
    catch (e) { return json(res, e.code === 'TOO_LARGE' ? 413 : 400, { error: e.message }, cors); }
    if (!body || typeof body !== 'object') return json(res, 400, { error: '请求体要是 JSON 对象' }, cors);
    body._byok = byok;

    try {
      const out = await handler(body);
      return json(res, 200, out, Object.assign({}, cors, limitInfo.remaining !== Infinity ? { 'X-RateLimit-Remaining': String(limitInfo.remaining) } : {}));
    } catch (e) {
      if (e.code === 'AI_NOT_CONFIGURED') return json(res, 501, { error: e.message }, cors);
      const msg = String(e.message || 'AI 调用失败');
      const code = /超时/.test(msg) ? 504 : 502;
      return json(res, code, { error: msg }, cors);
    }
  }

  return json(res, 404, { error: '未知接口：' + urlPath }, cors);
}

/* ---------- 启动 ---------- */
const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  if (urlPath.startsWith('/api/')) {
    handleApi(req, res, urlPath).catch(e => {
      try { json(res, 500, { error: String(e && e.message || e) }, corsHeaders(req)); } catch (_) { }
    });
    return;
  }
  try { serveStatic(req, res); }
  catch (e) { res.writeHead(500); res.end('server error'); }
});

server.listen(PORT, HOST, () => {
  const s = ai.summary();
  console.log('');
  console.log('  ✨ 星汐学园 · Hoshishio Studio');
  console.log('  ────────────────────────────────────────');
  console.log('  地址        http://' + HOST + ':' + PORT + '/');
  console.log('  静态目录    ' + SITE);
  console.log('  公共 AI     ' + (s.enabled ? '已启用（' + s.model + '） · 每人每日 ' + (PUBLIC_DAILY_LIMIT || '不限') + ' 次' : '未配置（用户可在网页里填自己的 Key）'));
  console.log('  BYOK        已启用：X-User-Api-Key / X-User-Base-Url / X-User-Model');
  console.log('  管理后台    ' + (admin.enabled() ? '已启用（/api/admin/login，需 ADMIN_KEY）' : '未启用（设置 ADMIN_KEY 后重启）'));
  console.log('  课程社区    ' + (community.uploadEnabled() ? '已开放上传（默认先审后发）' : '上传已关闭（可在后台开启）'));
  console.log('  CORS        ' + (CORS_ORIGINS.length ? CORS_ORIGINS.join(', ') : '未限制（本地开发）'));
  console.log('  ────────────────────────────────────────');
  console.log('  数据存在浏览器里（IndexedDB），服务端不保存你的课件、进度与 Key。');
  console.log('');
});
