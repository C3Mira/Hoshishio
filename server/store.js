/* server/store.js —— 社区课程仓库（零依赖）
   - 元数据：server/data/community.json（单文件 JSON，原子写）
   - 课程包：server/data/community/<服务端生成的 id>.study
   - 并发写：进程内 Promise 串行锁；每次修改在副本上进行，写成功后才替换缓存
   - 安全：文件名永远由服务端生成，拒绝任何用户提供的路径；packagePath() 再做一次前缀校验
*/
'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.join(__dirname, 'data');
const COMMUNITY_DIR = path.join(DATA_DIR, 'community');
const DB_FILE = path.join(DATA_DIR, 'community.json');
const MAX_PACKAGE_BYTES = 20 * 1024 * 1024;   // 单个 .study 包上限 20MB
const MAX_EVENTS = 200;

const STATUS = ['pending', 'approved', 'rejected', 'removed'];

function emptyData() {
  return {
    version: 1,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    settings: { uploadEnabled: true, uploadNotice: '' },
    counters: { uploads: 0, downloads: 0, reports: 0 },
    items: [],
    events: []
  };
}

function ensureDirs() {
  fs.mkdirSync(COMMUNITY_DIR, { recursive: true });
}

let cache = null;
let writeLock = Promise.resolve();

function normalize(raw) {
  const base = emptyData();
  const data = raw && typeof raw === 'object' ? raw : {};
  const out = Object.assign(base, data);
  out.settings = Object.assign({ uploadEnabled: true, uploadNotice: '' }, data.settings || {});
  out.counters = Object.assign({ uploads: 0, downloads: 0, reports: 0 }, data.counters || {});
  out.items = (Array.isArray(data.items) ? data.items : [])
    .filter(it => it && typeof it === 'object' && typeof it.id === 'string')
    .map(it => {
      const x = Object.assign({}, it);
      x.status = STATUS.indexOf(x.status) >= 0 ? x.status : 'pending';
      x.tags = Array.isArray(x.tags) ? x.tags.filter(t => typeof t === 'string').slice(0, 8) : [];
      x.file = Object.assign({ name: x.id + '.study', size: 0, sha256: '' }, x.file || {});
      x.meta = Object.assign({ courses: 0, docs: 0, kps: 0, questions: 0, courseTitles: [] }, x.meta || {});
      x.stats = Object.assign({ downloads: 0 }, x.stats || {});
      x.reports = Array.isArray(x.reports) ? x.reports.filter(r => r && r.id) : [];
      x.history = Array.isArray(x.history) ? x.history.slice(-50) : [];
      return x;
    });
  out.events = (Array.isArray(data.events) ? data.events : []).slice(-MAX_EVENTS);
  return out;
}

function load() {
  if (cache) return cache;
  ensureDirs();
  try {
    const raw = fs.readFileSync(DB_FILE, 'utf8');
    cache = normalize(JSON.parse(raw));
  } catch (e) {
    if (e.code !== 'ENOENT') {
      // 元数据损坏时留一份现场，避免下次直接覆盖掉可人工抢救的内容
      try {
        const bak = DB_FILE + '.corrupt-' + Date.now();
        fs.renameSync(DB_FILE, bak);
        console.warn('[community] 元数据损坏，已备份到 ' + bak);
      } catch (_) { /* ignore */ }
      console.warn('[community] 元数据读取失败，使用空仓库：' + (e && e.message || e));
    }
    cache = emptyData();
  }
  return cache;
}

function read() {
  return load();
}

async function writeAtomic(data) {
  ensureDirs();
  const tmp = DB_FILE + '.tmp-' + process.pid + '-' + crypto.randomBytes(6).toString('hex');
  await fsp.writeFile(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  try {
    await fsp.rename(tmp, DB_FILE);
  } catch (e) {
    try { await fsp.unlink(tmp); } catch (_) { /* ignore */ }
    throw e;
  }
}

/* 所有写操作串行执行；回调拿到的是深拷贝，失败不会污染缓存 */
function update(fn) {
  const run = writeLock.then(async () => {
    const base = load();
    const draft = JSON.parse(JSON.stringify(base));
    const result = await fn(draft);
    draft.updatedAt = Date.now();
    await writeAtomic(draft);
    cache = draft;
    return result;
  });
  writeLock = run.then(() => undefined, () => undefined);
  return run;
}

function newId(prefix, bytes) {
  return String(prefix || '') + crypto.randomBytes(bytes || 8).toString('hex');
}

/* 只接受服务端生成的课程包 ID；禁止任何路径成分 */
function packagePath(id) {
  const safe = String(id || '');
  if (!/^c_[a-f0-9]{12,40}$/.test(safe)) return '';
  const root = path.resolve(COMMUNITY_DIR);
  const full = path.resolve(root, safe + '.study');
  if (path.dirname(full) !== root) return '';
  if (path.basename(full) !== safe + '.study') return '';
  return full;
}

async function savePackage(id, buffer) {
  const filePath = packagePath(id);
  if (!filePath) throw Object.assign(new Error('非法的课程包 ID'), { status: 400, code: 'BAD_ID' });
  ensureDirs();
  await fsp.writeFile(filePath, buffer, { mode: 0o600 });
  return {
    name: id + '.study',
    size: buffer.length,
    sha256: crypto.createHash('sha256').update(buffer).digest('hex')
  };
}

async function deletePackage(id) {
  const filePath = packagePath(id);
  if (!filePath) return false;
  try {
    await fsp.unlink(filePath);
    return true;
  } catch (e) {
    if (e.code === 'ENOENT') return false;
    throw e;
  }
}

/* ---------- 文本 / 数值清洗 ---------- */
function cleanText(v, max) {
  return String(v == null ? '' : v)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max || 200);
}

function cleanMultiline(v, max) {
  return String(v == null ? '' : v)
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim()
    .slice(0, max || 500);
}

function cleanTags(v) {
  const arr = Array.isArray(v) ? v : String(v == null ? '' : v).split(/[,，、]/);
  const out = [];
  arr.slice(0, 8).forEach(t => {
    const s = cleanText(t, 16);
    if (s && out.indexOf(s) < 0) out.push(s);
  });
  return out.slice(0, 6);
}

function clampInt(v, min, max, dflt) {
  const n = parseInt(v, 10);
  if (!Number.isFinite(n)) return dflt;
  return Math.max(min, Math.min(max, n));
}

function addEvent(draft, action, item, note) {
  draft.events.push({
    at: Date.now(),
    action: cleanText(action, 40),
    id: item && item.id ? item.id : '',
    title: item && item.title ? cleanText(item.title, 80) : '',
    note: cleanText(note, 180)
  });
  if (draft.events.length > MAX_EVENTS) draft.events = draft.events.slice(-MAX_EVENTS);
}

/* ---------- 对外视图（不暴露磁盘路径） ---------- */
function publicItem(it) {
  return {
    id: it.id,
    kind: it.kind,
    title: it.title,
    subject: it.subject,
    description: it.description || '',
    author: it.author || '匿名同学',
    tags: it.tags || [],
    status: it.status,
    createdAt: it.createdAt,
    updatedAt: it.updatedAt,
    stats: { downloads: Number(it.stats && it.stats.downloads) || 0 },
    file: { name: it.file && it.file.name || it.id + '.study', size: Number(it.file && it.file.size) || 0 },
    meta: it.meta || {}
  };
}

function adminItem(it) {
  const out = publicItem(it);
  out.rejectReason = it.rejectReason || '';
  out.removeReason = it.removeReason || '';
  out.reviewedAt = it.reviewedAt || null;
  out.reviewedBy = it.reviewedBy || '';
  out.file = {
    name: it.file && it.file.name || it.id + '.study',
    size: Number(it.file && it.file.size) || 0,
    sha256: it.file && it.file.sha256 || ''
  };
  out.reports = (it.reports || []).map(r => ({
    id: r.id, reason: r.reason, detail: r.detail || '', at: r.at,
    status: r.status || 'open', resolvedAt: r.resolvedAt || null
  }));
  out.history = (it.history || []).slice(-20);
  return out;
}

module.exports = {
  DATA_DIR,
  COMMUNITY_DIR,
  DB_FILE,
  MAX_PACKAGE_BYTES,
  STATUS,
  emptyData,
  ensureDirs,
  read,
  update,
  newId,
  packagePath,
  savePackage,
  deletePackage,
  cleanText,
  cleanMultiline,
  cleanTags,
  clampInt,
  addEvent,
  publicItem,
  adminItem
};
