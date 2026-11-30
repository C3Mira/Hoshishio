/* server/admin.js —— 课程社区管理后台（零依赖）
   - ADMIN_KEY 不存在时整个后台禁用（503）
   - 登录：POST /api/admin/login {key} → 短期 HMAC token（默认 2 小时）
   - 所有 /api/admin/*（除 login）都要 Authorization: Bearer <token>
   - token 不落库；密钥、token 都不写日志
*/
'use strict';

const fs = require('fs');
const crypto = require('crypto');
const store = require('./store');

const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_MAX_FAILS = 8;
const API_BODY_LIMIT = 64 * 1024;

function adminKey() {
  return String(process.env.ADMIN_KEY || '').trim();
}
function enabled() {
  return adminKey().length > 0;
}

function httpError(status, code, message) {
  const e = new Error(message);
  e.status = status;
  e.code = code;
  return e;
}

function safeDecode(v) {
  try { return decodeURIComponent(String(v || '')); } catch (e) { return ''; }
}

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}
function unb64url(str) {
  return Buffer.from(String(str).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

let secretCache = { key: '', value: null };
function tokenSecret() {
  const key = adminKey();
  if (secretCache.key !== key) {
    secretCache = { key: key, value: crypto.createHmac('sha256', key).update('mls-admin-token-v1').digest() };
  }
  return secretCache.value;
}

function signPayload(payloadPart) {
  return b64url(crypto.createHmac('sha256', tokenSecret()).update('v1.' + payloadPart).digest());
}

function timingSafeStr(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function tokenTtlMs() {
  const mins = store.clampInt(process.env.ADMIN_TOKEN_TTL_MIN, 5, 1440, 120);
  return mins * 60 * 1000;
}

function createToken() {
  const now = Date.now();
  const ttl = tokenTtlMs();
  const payload = {
    role: 'admin',
    iat: now,
    exp: now + ttl,
    jti: crypto.randomBytes(8).toString('hex')
  };
  const part = b64url(Buffer.from(JSON.stringify(payload)));
  return { token: part + '.' + signPayload(part), expiresAt: payload.exp, ttlMs: ttl };
}

function verifyToken(token) {
  if (!enabled() || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const part = parts[0];
  const sig = parts[1];
  if (!/^[A-Za-z0-9_-]{1,4096}$/.test(part) || !/^[A-Za-z0-9_-]{1,128}$/.test(sig)) return null;
  if (!timingSafeStr(signPayload(part), sig)) return null;
  let payload;
  try { payload = JSON.parse(unb64url(part).toString('utf8')); } catch (e) { return null; }
  if (!payload || payload.role !== 'admin') return null;
  if (!Number.isFinite(Number(payload.exp)) || Number(payload.exp) <= Date.now()) return null;
  return payload;
}

function tokenFromRequest(req) {
  const h = req.headers.authorization;
  if (h && /^Bearer\s+/i.test(String(h))) return String(h).replace(/^Bearer\s+/i, '').trim();
  const x = req.headers['x-admin-token'];
  if (x) return String(Array.isArray(x) ? x[0] : x).trim();
  return '';
}

function verifyRequest(req) {
  return verifyToken(tokenFromRequest(req));
}

/* ---------- 登录失败限流 ---------- */
const loginHits = new Map();
function loginGate(ip) {
  const now = Date.now();
  let rec = loginHits.get(ip);
  if (!rec || now >= rec.resetAt) {
    rec = { fails: 0, resetAt: now + LOGIN_WINDOW_MS };
    loginHits.set(ip, rec);
  }
  if (loginHits.size > 2000) {
    for (const [k, v] of loginHits) if (now >= v.resetAt) loginHits.delete(k);
  }
  return {
    limited() { return rec.fails >= LOGIN_MAX_FAILS; },
    retryAfter() { return Math.max(1, Math.ceil((rec.resetAt - Date.now()) / 1000)); },
    fail() { rec.fails += 1; },
    reset() { rec.fails = 0; }
  };
}

/* ---------- 统计 ---------- */
function buildStats(data) {
  const counts = { pending: 0, approved: 0, rejected: 0, removed: 0, all: data.items.length };
  let downloads = 0;
  let storageBytes = 0;
  let openReports = 0;
  let resolvedReports = 0;
  const subjectMap = {};
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  let uploadsToday = 0;
  for (const it of data.items) {
    counts[it.status] = (counts[it.status] || 0) + 1;
    downloads += Number(it.stats && it.stats.downloads) || 0;
    storageBytes += Number(it.file && it.file.size) || 0;
    const s = it.subject || '其他';
    subjectMap[s] = (subjectMap[s] || 0) + 1;
    if ((Number(it.createdAt) || 0) >= today.getTime()) uploadsToday += 1;
    for (const r of (it.reports || [])) {
      if ((r.status || 'open') === 'open') openReports += 1;
      else resolvedReports += 1;
    }
  }
  const subjects = Object.keys(subjectMap)
    .map(name => ({ name: name, count: subjectMap[name] }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh'));
  return {
    counts,
    downloads,
    storageBytes,
    reports: { open: openReports, resolved: resolvedReports, all: openReports + resolvedReports },
    uploads: Number(data.counters && data.counters.uploads) || 0,
    uploadsToday,
    subjects,
    uploadEnabled: !!data.settings.uploadEnabled,
    items: counts.all,
    events: (data.events || []).slice(-30).reverse()
  };
}

/* ---------- 列表 ---------- */
function filterItems(data, query) {
  const status = String(query.get('status') || 'all');
  const kind = String(query.get('kind') || '');
  const subject = String(query.get('subject') || '');
  const q = String(query.get('q') || '').trim().toLowerCase();
  let list = data.items.slice();
  if (status && status !== 'all') list = list.filter(it => it.status === status);
  if (kind === 'course' || kind === 'quiz') list = list.filter(it => it.kind === kind);
  if (subject) list = list.filter(it => it.subject === subject);
  if (q) {
    list = list.filter(it => {
      const hay = [
        it.title, it.description, it.author, it.subject,
        (it.tags || []).join(' '),
        (it.meta && it.meta.courseTitles || []).join(' ')
      ].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });
  }
  const sort = String(query.get('sort') || 'newest');
  if (sort === 'oldest') list.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  else if (sort === 'downloads') list.sort((a, b) => (b.stats && b.stats.downloads || 0) - (a.stats && a.stats.downloads || 0));
  else list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  return list;
}

function findItem(draft, id) {
  return (draft.items || []).find(it => it && it.id === id) || null;
}

function reasonFromBody(body, code) {
  const reason = store.cleanMultiline(body && body.reason, 300);
  if (!reason) throw httpError(400, code || 'REASON_REQUIRED', '请填写原因（最多 300 字）');
  return reason;
}

function pushHistory(item, action, note) {
  item.history = Array.isArray(item.history) ? item.history : [];
  item.history.push({ at: Date.now(), action: action, by: 'admin', note: store.cleanText(note || '', 200) });
  if (item.history.length > 50) item.history = item.history.slice(-50);
}

function settingsView(data) {
  return {
    uploadEnabled: !!data.settings.uploadEnabled,
    uploadNotice: data.settings.uploadNotice || '',
    maxUploadBytes: store.MAX_PACKAGE_BYTES
  };
}

function contentDisposition(name) {
  const fallback = String(name || 'course.study').replace(/[^\w.\-]+/g, '_').slice(0, 80) || 'course.study';
  const encoded = encodeURIComponent(String(name || fallback));
  return 'attachment; filename="' + fallback + '"; filename*=UTF-8\'\'' + encoded;
}

function sendFile(req, res, ctx, filePath, name) {
  let stat;
  try { stat = fs.statSync(filePath); } catch (e) { stat = null; }
  if (!stat || !stat.isFile()) {
    ctx.json(res, 404, { ok: false, error: '课程包文件不存在', code: 'FILE_MISSING' }, ctx.cors);
    return;
  }
  res.writeHead(200, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': stat.size,
    'Content-Disposition': contentDisposition(name),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin'
  }, ctx.cors));
  fs.createReadStream(filePath).pipe(res);
}

/* ---------- 路由 ---------- */
async function handle(req, res, urlPath, ctx) {
  const cors = ctx.cors;
  try {
    if (!enabled()) {
      return ctx.json(res, 503, {
        ok: false,
        error: '管理后台未启用：请先在服务端设置 ADMIN_KEY 环境变量并重启。',
        code: 'ADMIN_DISABLED'
      }, cors);
    }

    if (urlPath === '/api/admin/login') {
      if (req.method !== 'POST') return ctx.json(res, 405, { ok: false, error: '只接受 POST', code: 'METHOD' }, cors);
      const gate = loginGate(ctx.clientIp(req));
      if (gate.limited()) {
        return ctx.json(res, 429, {
          ok: false,
          error: '登录尝试太频繁，请稍后再试。',
          code: 'RATE_LIMITED',
          retryAfter: gate.retryAfter()
        }, Object.assign({ 'Retry-After': String(gate.retryAfter()) }, cors));
      }
      let body;
      try { body = await ctx.readBody(req, API_BODY_LIMIT); }
      catch (e) { return ctx.json(res, e.code === 'TOO_LARGE' ? 413 : 400, { ok: false, error: e.message, code: e.code || 'BAD_BODY' }, cors); }
      const key = store.cleanText(body && body.key, 500);
      if (!key) return ctx.json(res, 400, { ok: false, error: '请输入管理密钥', code: 'KEY_REQUIRED' }, cors);
      if (!timingSafeStr(key, adminKey())) {
        gate.fail();
        return ctx.json(res, 401, { ok: false, error: '管理密钥不正确', code: 'BAD_KEY' }, cors);
      }
      gate.reset();
      const t = createToken();
      return ctx.json(res, 200, { ok: true, token: t.token, expiresAt: t.expiresAt, ttlMs: t.ttlMs }, cors);
    }

    const auth = verifyRequest(req);
    if (!auth) {
      return ctx.json(res, 401, { ok: false, error: '管理登录已失效，请重新登录', code: 'UNAUTHORIZED' }, cors);
    }

    if (urlPath === '/api/admin/session') {
      if (req.method !== 'GET') return ctx.json(res, 405, { ok: false, error: '只接受 GET', code: 'METHOD' }, cors);
      return ctx.json(res, 200, { ok: true, expiresAt: auth.exp, role: 'admin' }, cors);
    }

    if (urlPath === '/api/admin/stats' && req.method === 'GET') {
      const data = store.read();
      return ctx.json(res, 200, {
        ok: true,
        stats: buildStats(data),
        settings: settingsView(data),
        server: { time: Date.now() }
      }, cors);
    }

    if (urlPath === '/api/admin/settings') {
      const data = store.read();
      if (req.method === 'GET') {
        return ctx.json(res, 200, { ok: true, settings: settingsView(data) }, cors);
      }
      if (req.method !== 'POST') return ctx.json(res, 405, { ok: false, error: '只接受 GET / POST', code: 'METHOD' }, cors);
      let body;
      try { body = await ctx.readBody(req, API_BODY_LIMIT); }
      catch (e) { return ctx.json(res, e.code === 'TOO_LARGE' ? 413 : 400, { ok: false, error: e.message, code: e.code || 'BAD_BODY' }, cors); }
      if (!body || typeof body !== 'object') return ctx.json(res, 400, { ok: false, error: '请求体要是 JSON 对象', code: 'BAD_BODY' }, cors);
      const next = await store.update(draft => {
        if (typeof body.uploadEnabled === 'boolean') draft.settings.uploadEnabled = body.uploadEnabled;
        if (body.uploadNotice !== undefined) draft.settings.uploadNotice = store.cleanMultiline(body.uploadNotice, 300);
        store.addEvent(draft, 'settings', null, '上传开关：' + (draft.settings.uploadEnabled ? '开启' : '关闭'));
        return settingsView(draft);
      });
      return ctx.json(res, 200, { ok: true, settings: next }, cors);
    }

    if (urlPath === '/api/admin/items' && req.method === 'GET') {
      const url = new URL('http://local' + req.url);
      const list = filterItems(store.read(), url.searchParams);
      const page = store.clampInt(url.searchParams.get('page'), 1, 100000, 1);
      const pageSize = store.clampInt(url.searchParams.get('pageSize'), 1, 100, 20);
      const start = (page - 1) * pageSize;
      return ctx.json(res, 200, {
        ok: true,
        items: list.slice(start, start + pageSize).map(store.adminItem),
        total: list.length,
        page: page,
        pageSize: pageSize
      }, cors);
    }

    if (urlPath === '/api/admin/reports' && req.method === 'GET') {
      const url = new URL('http://local' + req.url);
      const status = String(url.searchParams.get('status') || 'open');
      const reports = [];
      for (const it of store.read().items) {
        for (const r of (it.reports || [])) {
          const st = r.status || 'open';
          if (status !== 'all' && st !== status) continue;
          reports.push({
            id: r.id,
            reason: r.reason,
            detail: r.detail || '',
            at: r.at,
            status: st,
            resolvedAt: r.resolvedAt || null,
            item: { id: it.id, title: it.title, status: it.status, subject: it.subject || '其他' }
          });
        }
      }
      reports.sort((a, b) => (b.at || 0) - (a.at || 0));
      return ctx.json(res, 200, { ok: true, reports: reports.slice(0, 500), total: reports.length }, cors);
    }

    let m = /^\/api\/admin\/reports\/([^/]+)\/(resolve|dismiss)$/.exec(urlPath);
    if (m) {
      if (req.method !== 'POST') return ctx.json(res, 405, { ok: false, error: '只接受 POST', code: 'METHOD' }, cors);
      const reportId = safeDecode(m[1]);
      const action = m[2] === 'resolve' ? 'resolved' : 'dismissed';
      let body = null;
      try { body = await ctx.readBody(req, API_BODY_LIMIT); } catch (e) { body = null; }
      const result = await store.update(draft => {
        for (const it of draft.items) {
          const report = (it.reports || []).find(r => r && r.id === reportId);
          if (!report) continue;
          report.status = action;
          report.resolvedAt = Date.now();
          report.resolvedBy = 'admin';
          if (body && body.note) report.resolveNote = store.cleanText(body.note, 200);
          store.addEvent(draft, 'report-' + action, it, report.reason);
          return { reportId: reportId, status: action, itemId: it.id };
        }
        return null;
      });
      if (!result) return ctx.json(res, 404, { ok: false, error: '举报不存在', code: 'NOT_FOUND' }, cors);
      return ctx.json(res, 200, Object.assign({ ok: true }, result), cors);
    }

    m = /^\/api\/admin\/items\/([^/]+)\/(approve|reject|remove|restore|delete|download)$/.exec(urlPath);
    if (!m) {
      return ctx.json(res, 404, { ok: false, error: '未知管理接口：' + urlPath, code: 'NOT_FOUND' }, cors);
    }
    const id = safeDecode(m[1]);
    const action = m[2];
    const current = store.read().items.find(it => it && it.id === id);
    if (!current) return ctx.json(res, 404, { ok: false, error: '课程包不存在', code: 'NOT_FOUND' }, cors);

    if (action === 'download') {
      if (req.method !== 'GET') return ctx.json(res, 405, { ok: false, error: '只接受 GET', code: 'METHOD' }, cors);
      const filePath = store.packagePath(id);
      if (!filePath) return ctx.json(res, 400, { ok: false, error: '非法课程包 ID', code: 'BAD_ID' }, cors);
      const name = String(current.title || '课程包').replace(/[\\/:*?"<>|\r\n]+/g, '-').slice(0, 50) + '.study';
      return sendFile(req, res, ctx, filePath, name);
    }

    if (req.method !== 'POST') return ctx.json(res, 405, { ok: false, error: '只接受 POST', code: 'METHOD' }, cors);

    let body = null;
    try { body = await ctx.readBody(req, API_BODY_LIMIT); } catch (e) {
      if (e.code === 'TOO_LARGE') return ctx.json(res, 413, { ok: false, error: e.message, code: 'TOO_LARGE' }, cors);
      body = null;
    }

    if (action === 'delete') {
      if (!body || body.confirm !== true) {
        return ctx.json(res, 400, { ok: false, error: '删除操作需要 { confirm: true }', code: 'CONFIRM_REQUIRED' }, cors);
      }
      await store.update(draft => {
        const idx = draft.items.findIndex(it => it && it.id === id);
        if (idx < 0) throw httpError(404, 'NOT_FOUND', '课程包不存在');
        const it = draft.items[idx];
        draft.items.splice(idx, 1);
        if (draft.counters && draft.counters.downloads && it.stats) draft.counters.downloads -= Number(it.stats.downloads) || 0;
        store.addEvent(draft, 'delete', it, '彻底删除课程包与文件');
        return true;
      });
      await store.deletePackage(id).catch(() => undefined);
      return ctx.json(res, 200, { ok: true, deleted: true, id: id }, cors);
    }

    const note = body && body.note ? store.cleanText(body.note, 200) : '';
    const item = await store.update(draft => {
      const it = findItem(draft, id);
      if (!it) throw httpError(404, 'NOT_FOUND', '课程包不存在');
      const now = Date.now();
      if (action === 'approve') {
        it.status = 'approved';
        it.rejectReason = '';
        it.removeReason = '';
        it.reviewedAt = now;
        it.reviewedBy = 'admin';
        pushHistory(it, 'approve', note);
        store.addEvent(draft, 'approve', it, note);
      } else if (action === 'reject') {
        const reason = reasonFromBody(body, 'REASON_REQUIRED');
        it.status = 'rejected';
        it.rejectReason = reason;
        it.reviewedAt = now;
        it.reviewedBy = 'admin';
        pushHistory(it, 'reject', reason);
        store.addEvent(draft, 'reject', it, reason);
      } else if (action === 'remove') {
        const reason = reasonFromBody(body, 'REASON_REQUIRED');
        it.status = 'removed';
        it.removeReason = reason;
        it.reviewedAt = now;
        it.reviewedBy = 'admin';
        pushHistory(it, 'remove', reason);
        store.addEvent(draft, 'remove', it, reason);
      } else if (action === 'restore') {
        it.status = 'approved';
        it.rejectReason = '';
        it.removeReason = '';
        it.reviewedAt = now;
        it.reviewedBy = 'admin';
        pushHistory(it, 'restore', note);
        store.addEvent(draft, 'restore', it, note);
      }
      it.updatedAt = now;
      return store.adminItem(it);
    });
    return ctx.json(res, 200, { ok: true, item: item }, cors);

  } catch (e) {
    const status = e && e.status ? e.status : 500;
    if (status >= 500) console.error('[admin]', e && e.message || e);
    return ctx.json(res, status, {
      ok: false,
      error: status >= 500 ? '管理接口出错了，请稍后重试' : String(e && e.message || e),
      code: e && e.code || 'ERROR'
    }, cors);
  }
}

module.exports = {
  handle,
  enabled,
  verifyRequest,
  verifyToken,
  createToken,
  loginGate
};
