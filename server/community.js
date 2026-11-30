/* server/community.js —— 课程社区（零依赖）
   - 上传 .study 课程包（JSON envelope，base64 文件体，单包解码后 ≤ 20MB）
   - 所有上传默认 pending；管理员通过后才公开
   - 列表 / 学科筛选 / 关键词搜索 / 下载 / 举报
   - 文件只写入 server/data/community/，文件名由服务端生成，用户文件名仅作展示
*/
'use strict';

const fs = require('fs');
const crypto = require('crypto');
const store = require('./store');
const admin = require('./admin');

const PACK_FORMAT = 'mls3-course-pack';
const MAX_UPLOAD_BODY = 30 * 1024 * 1024; // base64 膨胀后的请求体上限，解码后另查 20MB
const MAX_PENDING = 300;
const DEFAULT_PAGE_SIZE = 12;
const MAX_PAGE_SIZE = 50;

const SUBJECT_CODES = {
  math: '数学', maths: '数学', mathematics: '数学',
  english: '英语', major: '专业课', physics: '物理', chemistry: '化学',
  biology: '生物', chinese: '语文', history: '历史', geography: '地理',
  politics: '政治', computer: '计算机', cs: '计算机', other: '其他'
};
const REPORT_REASONS = ['垃圾广告', '侵权内容', '内容错误', '不适龄内容', '其他'];

/* ---------- 限流 ---------- */
const rateMap = new Map();
function rateLimit(ip, action, max, windowMs) {
  const key = action + '|' + String(ip || 'unknown');
  const now = Date.now();
  let rec = rateMap.get(key);
  if (!rec || now >= rec.resetAt) {
    rec = { n: 0, resetAt: now + windowMs };
    rateMap.set(key, rec);
  }
  if (rateMap.size > 3000) {
    for (const [k, v] of rateMap) if (now >= v.resetAt) rateMap.delete(k);
  }
  rec.n += 1;
  if (rec.n > max) {
    return { ok: false, retryAfter: Math.max(1, Math.ceil((rec.resetAt - now) / 1000)) };
  }
  return { ok: true };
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

function parsePack(buffer) {
  if (!buffer || !buffer.length) throw httpError(400, 'PACK_EMPTY', '课程包是空文件');
  if (buffer.length > store.MAX_PACKAGE_BYTES) {
    throw httpError(413, 'PACK_TOO_LARGE', '课程包超过 20MB 上限');
  }
  let text;
  try { text = buffer.toString('utf8').replace(/^\uFEFF/, ''); }
  catch (e) { throw httpError(400, 'PACK_INVALID', '课程包不是合法文本'); }
  if (!text.trim()) throw httpError(400, 'PACK_EMPTY', '课程包是空文件');

  let pack;
  try { pack = JSON.parse(text); }
  catch (e) { throw httpError(400, 'PACK_INVALID', '课程包不是合法 JSON：' + String(e.message || e).slice(0, 120)); }
  if (!pack || typeof pack !== 'object' || Array.isArray(pack)) {
    throw httpError(400, 'PACK_INVALID', '课程包内容格式不对');
  }
  if (pack.format !== PACK_FORMAT) {
    throw httpError(400, 'PACK_FORMAT', '这不是星汐学园的 .study 课程包（format 应为 ' + PACK_FORMAT + '）');
  }

  const take = key => (Array.isArray(pack[key]) ? pack[key].filter(x => x && typeof x === 'object') : []);
  const courses = take('courses');
  const docs = take('docs');
  const kps = take('kps');
  const questions = take('questions');
  if (courses.length > 200 || kps.length > 20000 || questions.length > 50000 || docs.length > 5000) {
    throw httpError(400, 'PACK_TOO_MANY', '课程包内容条目过多，无法收录');
  }
  if (!kps.length && !questions.length && !courses.length) {
    throw httpError(400, 'PACK_EMPTY', '课程包里没有课程、知识点或习题');
  }

  const courseTitles = courses
    .map(c => store.cleanText(c.title, 80))
    .filter(Boolean)
    .slice(0, 30);
  const first = courses[0] || {};
  return {
    format: PACK_FORMAT,
    version: Number(pack.version) || 1,
    courses: courses.length,
    docs: docs.length,
    kps: kps.length,
    questions: questions.length,
    courseTitles: courseTitles,
    titleHint: courseTitles[0] || '',
    descHint: store.cleanMultiline(first.desc || first.summary, 400),
    subjectHint: normalizeSubject(first.subject)
  };
}

function normalizeSubject(input) {
  const s = store.cleanText(input, 24);
  if (!s) return '其他';
  const mapped = SUBJECT_CODES[s.toLowerCase()];
  return mapped || s;
}

function displayFilename(name, title) {
  let base = String(name || '')
    .replace(/\.(study|json)$/i, '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  if (!base) base = store.cleanText(title, 40) || '课程包';
  return base + '.study';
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
    return ctx.json(res, 404, { ok: false, error: '课程包文件不存在', code: 'FILE_MISSING' }, ctx.cors);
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

function filterList(data, query) {
  const status = String(query.get('status') || 'approved');
  const kind = String(query.get('kind') || '');
  const subject = String(query.get('subject') || '');
  const q = String(query.get('q') || '').trim().toLowerCase();
  const sort = String(query.get('sort') || 'newest');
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
  if (sort === 'downloads') list.sort((a, b) => (b.stats && b.stats.downloads || 0) - (a.stats && a.stats.downloads || 0));
  else if (sort === 'oldest') list.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  else list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  return list;
}

function subjectCounts(data) {
  const map = {};
  for (const it of data.items) {
    if (it.status !== 'approved') continue;
    const s = it.subject || '其他';
    map[s] = (map[s] || 0) + 1;
  }
  return Object.keys(map)
    .map(name => ({ name: name, count: map[name] }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh'));
}

/* ---------- 路由 ---------- */
async function handle(req, res, urlPath, ctx) {
  const cors = ctx.cors;
  try {
    if (urlPath === '/api/community/settings') {
      if (req.method !== 'GET') return ctx.json(res, 405, { ok: false, error: '只接受 GET', code: 'METHOD' }, cors);
      const s = store.read().settings;
      return ctx.json(res, 200, {
        ok: true,
        settings: {
          uploadEnabled: !!s.uploadEnabled,
          uploadNotice: s.uploadNotice || '',
          requireReview: true,
          maxUploadBytes: store.MAX_PACKAGE_BYTES,
          maxUploadMB: Math.round(store.MAX_PACKAGE_BYTES / 1024 / 1024)
        }
      }, cors);
    }

    if (urlPath === '/api/community/subjects') {
      if (req.method !== 'GET') return ctx.json(res, 405, { ok: false, error: '只接受 GET', code: 'METHOD' }, cors);
      return ctx.json(res, 200, { ok: true, subjects: subjectCounts(store.read()) }, cors);
    }

    if (urlPath === '/api/community/stats') {
      if (req.method !== 'GET') return ctx.json(res, 405, { ok: false, error: '只接受 GET', code: 'METHOD' }, cors);
      const data = store.read();
      const approved = data.items.filter(it => it.status === 'approved');
      const downloads = approved.reduce((n, it) => n + (Number(it.stats && it.stats.downloads) || 0), 0);
      return ctx.json(res, 200, {
        ok: true,
        stats: {
          approved: approved.length,
          downloads: downloads,
          subjects: subjectCounts(data).length,
          uploads: Number(data.counters.uploads) || 0
        }
      }, cors);
    }

    if (urlPath === '/api/community/list') {
      if (req.method !== 'GET') return ctx.json(res, 405, { ok: false, error: '只接受 GET', code: 'METHOD' }, cors);
      const url = new URL('http://local' + req.url);
      const status = String(url.searchParams.get('status') || 'approved');
      const isAdmin = !!admin.verifyRequest(req);
      if (status !== 'approved' && !isAdmin) {
        return ctx.json(res, 401, { ok: false, error: '只有管理员可以查看待审 / 已拒绝 / 已下架列表', code: 'UNAUTHORIZED' }, cors);
      }
      const list = filterList(store.read(), url.searchParams);
      const page = store.clampInt(url.searchParams.get('page'), 1, 100000, 1);
      const pageSize = store.clampInt(url.searchParams.get('pageSize'), 1, MAX_PAGE_SIZE, DEFAULT_PAGE_SIZE);
      const start = (page - 1) * pageSize;
      return ctx.json(res, 200, {
        ok: true,
        items: list.slice(start, start + pageSize).map(isAdmin ? store.adminItem : store.publicItem),
        total: list.length,
        page: page,
        pageSize: pageSize,
        uploadEnabled: !!store.read().settings.uploadEnabled
      }, cors);
    }

    let m = /^\/api\/community\/item\/([^/]+)$/.exec(urlPath);
    if (m) {
      if (req.method !== 'GET') return ctx.json(res, 405, { ok: false, error: '只接受 GET', code: 'METHOD' }, cors);
      const id = safeDecode(m[1]);
      const it = store.read().items.find(x => x && x.id === id);
      const isAdmin = !!admin.verifyRequest(req);
      if (!it || (it.status !== 'approved' && !isAdmin)) {
        return ctx.json(res, 404, { ok: false, error: '找不到这个课程包', code: 'NOT_FOUND' }, cors);
      }
      return ctx.json(res, 200, { ok: true, item: isAdmin ? store.adminItem(it) : store.publicItem(it) }, cors);
    }

    m = /^\/api\/community\/download\/([^/]+)$/.exec(urlPath);
    if (m) {
      if (req.method !== 'GET') return ctx.json(res, 405, { ok: false, error: '只接受 GET', code: 'METHOD' }, cors);
      const id = safeDecode(m[1]);
      const data = store.read();
      const it = data.items.find(x => x && x.id === id);
      const isAdmin = !!admin.verifyRequest(req);
      if (!it || (it.status !== 'approved' && !isAdmin)) {
        return ctx.json(res, 404, { ok: false, error: '找不到这个课程包', code: 'NOT_FOUND' }, cors);
      }
      const filePath = store.packagePath(id);
      if (!filePath) return ctx.json(res, 400, { ok: false, error: '非法课程包 ID', code: 'BAD_ID' }, cors);
      try {
        if (!isAdmin) {
          await store.update(draft => {
            const target = draft.items.find(x => x && x.id === id);
            if (!target || target.status !== 'approved') throw httpError(404, 'NOT_FOUND', '找不到这个课程包');
            target.stats = target.stats || { downloads: 0 };
            target.stats.downloads = (Number(target.stats.downloads) || 0) + 1;
            draft.counters.downloads = (Number(draft.counters.downloads) || 0) + 1;
            return true;
          });
        }
      } catch (e) { /* 计数失败不影响下载 */ }
      const name = String(it.title || '课程包').replace(/[\\/:*?"<>|\r\n]+/g, '-').slice(0, 50) + '.study';
      return sendFile(req, res, ctx, filePath, name);
    }

    if (urlPath === '/api/community/upload') {
      if (req.method === 'POST') {
        if (!store.read().settings.uploadEnabled) {
          return ctx.json(res, 403, {
            ok: false,
            error: store.read().settings.uploadNotice || '社区上传暂时关闭，请稍后再来。',
            code: 'UPLOAD_DISABLED'
          }, cors);
        }
        const ip = ctx.clientIp(req);
        const limited = rateLimit(ip, 'upload', 10, 60 * 60 * 1000);
        if (!limited.ok) {
          return ctx.json(res, 429, { ok: false, error: '上传太频繁了，请稍后再试。', code: 'RATE_LIMITED', retryAfter: limited.retryAfter },
            Object.assign({ 'Retry-After': String(limited.retryAfter) }, cors));
        }
        const len = Number(req.headers['content-length'] || 0);
        if (Number.isFinite(len) && len > MAX_UPLOAD_BODY) {
          return ctx.json(res, 413, { ok: false, error: '请求体太大：单个课程包上限 20MB', code: 'TOO_LARGE' }, cors);
        }
        const pending = store.read().items.filter(x => x.status === 'pending').length;
        if (pending >= MAX_PENDING) {
          return ctx.json(res, 429, { ok: false, error: '待审核队列已满，请稍后再上传。', code: 'QUEUE_FULL' }, cors);
        }
        let body;
        try { body = await ctx.readBody(req, MAX_UPLOAD_BODY); }
        catch (e) {
          const status = e.code === 'TOO_LARGE' ? 413 : 400;
          return ctx.json(res, status, { ok: false, error: status === 413 ? '请求体太大：单个课程包上限 20MB' : e.message, code: e.code || 'BAD_BODY' }, cors);
        }
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          return ctx.json(res, 400, { ok: false, error: '请求体要是 JSON 对象', code: 'BAD_BODY' }, cors);
        }
        if (typeof body.data !== 'string' || !body.data) {
          return ctx.json(res, 400, { ok: false, error: '缺少课程包内容（data 为 base64 字符串）', code: 'DATA_REQUIRED' }, cors);
        }
        if (body.data.length > Math.ceil(store.MAX_PACKAGE_BYTES * 4 / 3) + 8192) {
          return ctx.json(res, 413, { ok: false, error: '课程包超过 20MB 上限', code: 'PACK_TOO_LARGE' }, cors);
        }
        let buffer;
        try { buffer = Buffer.from(body.data, 'base64'); }
        catch (e) { throw httpError(400, 'PACK_INVALID', '课程包内容不是合法 base64'); }

        const info = parsePack(buffer);

        const kind = body.kind === 'quiz' ? 'quiz' : 'course';
        const title = store.cleanText(body.title, 80) || info.titleHint ||
          (kind === 'quiz' ? '未命名习题包' : '未命名课程包');
        const subject = normalizeSubject(body.subject || info.subjectHint);
        const description = store.cleanMultiline(body.description || info.descHint, 500);
        const author = store.cleanText(body.author, 30) || '匿名同学';
        const tags = store.cleanTags(body.tags);
        const filename = displayFilename(body.filename, title);
        const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');

        const dup = store.read().items.find(it => it.file && it.file.sha256 === sha256 && (it.status === 'pending' || it.status === 'approved'));
        if (dup) {
          return ctx.json(res, 409, { ok: false, error: '这个课程包已经有人上传过了', code: 'DUPLICATE', id: dup.id }, cors);
        }

        const id = store.newId('c_', 10);
        const file = await store.savePackage(id, buffer);
        let item;
        try {
          item = await store.update(draft => {
            if (!draft.settings.uploadEnabled) throw httpError(403, 'UPLOAD_DISABLED', '社区上传暂时关闭');
            if (draft.items.filter(x => x.status === 'pending').length >= MAX_PENDING) {
              throw httpError(429, 'QUEUE_FULL', '待审核队列已满，请稍后再上传');
            }
            const raceDup = draft.items.find(it => it.file && it.file.sha256 === sha256 && (it.status === 'pending' || it.status === 'approved'));
            if (raceDup) throw httpError(409, 'DUPLICATE', '这个课程包已经有人上传过了');
            const now = Date.now();
            const created = {
              id: id,
              kind: kind,
              title: title,
              subject: subject,
              description: description,
              author: author,
              tags: tags,
              status: 'pending',
              rejectReason: '',
              removeReason: '',
              createdAt: now,
              updatedAt: now,
              reviewedAt: null,
              reviewedBy: '',
              file: { name: file.name, size: file.size, sha256: file.sha256, originalName: filename },
              meta: {
                format: info.format,
                version: info.version,
                courses: info.courses,
                docs: info.docs,
                kps: info.kps,
                questions: info.questions,
                courseTitles: info.courseTitles
              },
              stats: { downloads: 0 },
              reports: [],
              history: [{ at: now, action: 'upload', by: 'user', note: '' }]
            };
            draft.items.unshift(created);
            draft.counters.uploads = (Number(draft.counters.uploads) || 0) + 1;
            store.addEvent(draft, 'upload', created, '来自社区上传');
            return created;
          });
        } catch (e) {
          await store.deletePackage(id).catch(() => undefined);
          throw e;
        }
        return ctx.json(res, 201, {
          ok: true,
          pending: true,
          item: store.publicItem(item),
          message: '上传成功，已进入待审核队列'
        }, cors);
      }
      if (req.method === 'GET') {
        return ctx.json(res, 405, { ok: false, error: '上传请使用 POST', code: 'METHOD' }, cors);
      }
      return ctx.json(res, 405, { ok: false, error: '只接受 POST', code: 'METHOD' }, cors);
    }

    if (urlPath === '/api/community/report') {
      if (req.method !== 'POST') return ctx.json(res, 405, { ok: false, error: '只接受 POST', code: 'METHOD' }, cors);
      const ip = ctx.clientIp(req);
      const limited = rateLimit(ip, 'report', 20, 60 * 60 * 1000);
      if (!limited.ok) {
        return ctx.json(res, 429, { ok: false, error: '提交太频繁了，请稍后再试。', code: 'RATE_LIMITED', retryAfter: limited.retryAfter },
          Object.assign({ 'Retry-After': String(limited.retryAfter) }, cors));
      }
      let body;
      try { body = await ctx.readBody(req, 16 * 1024); }
      catch (e) { return ctx.json(res, e.code === 'TOO_LARGE' ? 413 : 400, { ok: false, error: e.message, code: e.code || 'BAD_BODY' }, cors); }
      if (!body || typeof body !== 'object') return ctx.json(res, 400, { ok: false, error: '请求体要是 JSON 对象', code: 'BAD_BODY' }, cors);
      const id = store.cleanText(body.id, 60);
      let reason = store.cleanText(body.reason, 20);
      if (REPORT_REASONS.indexOf(reason) < 0) reason = '其他';
      const detail = store.cleanMultiline(body.detail, 300);
      const result = await store.update(draft => {
        const it = draft.items.find(x => x && x.id === id && x.status === 'approved');
        if (!it) throw httpError(404, 'NOT_FOUND', '找不到这个课程包');
        if ((it.reports || []).filter(r => (r.status || 'open') === 'open').length >= 50) {
          throw httpError(429, 'REPORT_LIMIT', '这个课程包的举报已经够多了，管理员会尽快处理');
        }
        const now = Date.now();
        const report = {
          id: store.newId('r_', 8),
          reason: reason,
          detail: detail,
          at: now,
          status: 'open',
          resolvedAt: null
        };
        it.reports = it.reports || [];
        it.reports.push(report);
        draft.counters.reports = (Number(draft.counters.reports) || 0) + 1;
        store.addEvent(draft, 'report', it, reason);
        return { reportId: report.id };
      });
      return ctx.json(res, 200, { ok: true, message: '举报已提交，感谢反馈', reportId: result.reportId }, cors);
    }

    return ctx.json(res, 404, { ok: false, error: '未知社区接口：' + urlPath, code: 'NOT_FOUND' }, cors);
  } catch (e) {
    const status = e && e.status ? e.status : 500;
    if (status >= 500) console.error('[community]', e && e.message || e);
    return ctx.json(res, status, {
      ok: false,
      error: status >= 500 ? '社区接口出错了，请稍后重试' : String(e && e.message || e),
      code: e && e.code || 'ERROR'
    }, cors);
  }
}

function uploadEnabled() {
  return !!store.read().settings.uploadEnabled;
}

module.exports = {
  handle,
  uploadEnabled,
  parsePack,
  REPORT_REASONS,
  MAX_UPLOAD_BODY
};
