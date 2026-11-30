/* core/store.js —— IndexedDB（window.MLS.store）
   所有用户数据只存在浏览器里：课程、文档、知识点、题目、作答、掌握度、任务、PDF 原件、伴学缓存，
   以及 v2 新增的错题、单词卡、模拟考记录。
   设计要点：
   - 单一数据库 mls3；v2 起补建 wrongs / cards / exams，旧数据原地保留
   - 提供 get/put/del/all/query 与常用查询，业务代码不用写事务 */
(function () {
  const MLS = window.MLS = window.MLS || {};
  const DB_NAME = 'mls3', DB_VER = 2;
  let dbPromise = null;

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VER);
      req.onupgradeneeded = () => {
        const db = req.result;
        // 注意：升级事务进行中不能再开 db.transaction()，否则会直接 abort。
        // 已存在的 store 直接跳过即可。
        const mk = (name, opts) => (db.objectStoreNames.contains(name) ? null : db.createObjectStore(name, opts));
        mk('meta', { keyPath: 'k' });
        if (!db.objectStoreNames.contains('courses')) db.createObjectStore('courses', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('docs')) {
          const s = db.createObjectStore('docs', { keyPath: 'id' }); s.createIndex('courseId', 'courseId');
        }
        if (!db.objectStoreNames.contains('kps')) {
          const s = db.createObjectStore('kps', { keyPath: 'id' });
          s.createIndex('courseId', 'courseId');
          s.createIndex('course_order', ['courseId', 'order']);
        }
        if (!db.objectStoreNames.contains('questions')) {
          const s = db.createObjectStore('questions', { keyPath: 'id' }); s.createIndex('kpId', 'kpId');
        }
        if (!db.objectStoreNames.contains('attempts')) {
          const s = db.createObjectStore('attempts', { keyPath: 'id' });
          s.createIndex('kpId', 'kpId'); s.createIndex('at', 'at');
        }
        if (!db.objectStoreNames.contains('mastery')) db.createObjectStore('mastery', { keyPath: 'kpId' });
        if (!db.objectStoreNames.contains('jobs')) {
          const s = db.createObjectStore('jobs', { keyPath: 'id' });
          s.createIndex('docId', 'docId'); s.createIndex('status', 'status');
        }
        if (!db.objectStoreNames.contains('assets')) db.createObjectStore('assets', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('aikeys')) db.createObjectStore('aikeys', { keyPath: 'key' });

        // v2：错题斩杀 / 艾宾浩斯单词卡 / 全真模拟考
        if (!db.objectStoreNames.contains('wrongs')) {
          const s = db.createObjectStore('wrongs', { keyPath: 'id' });
          s.createIndex('qid', 'qid');
          s.createIndex('kpId', 'kpId');
          s.createIndex('courseId', 'courseId');
          s.createIndex('status', 'status');
          s.createIndex('dueAt', 'dueAt');
        }
        if (!db.objectStoreNames.contains('cards')) {
          const s = db.createObjectStore('cards', { keyPath: 'id' });
          s.createIndex('courseId', 'courseId');
          s.createIndex('dueAt', 'dueAt');
          s.createIndex('word', 'word');
        }
        if (!db.objectStoreNames.contains('exams')) {
          const s = db.createObjectStore('exams', { keyPath: 'id' });
          s.createIndex('status', 'status');
          s.createIndex('createdAt', 'createdAt');
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('打不开本地数据库'));
      req.onblocked = () => reject(new Error('数据库被其它标签页占用，请关掉其它页面再试'));
    });
    return dbPromise;
  }

  async function tx(store, mode, fn) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(store, mode);
      const s = t.objectStore(store);
      let out;
      try { out = fn(s); } catch (e) { reject(e); return; }
      t.oncomplete = () => resolve(out && out.__req ? out.__req.result : out);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('写入被中断'));
    });
  }
  const wrap = req => ({ __req: req });

  async function get(store, key) { return tx(store, 'readonly', s => wrap(s.get(key))); }
  async function put(store, val) { return tx(store, 'readwrite', s => wrap(s.put(val))); }
  async function del(store, key) { return tx(store, 'readwrite', s => wrap(s.delete(key))); }
  async function all(store) { return tx(store, 'readonly', s => wrap(s.getAll())); }
  async function count(store) { return tx(store, 'readonly', s => wrap(s.count())); }
  async function query(store, index, value) { return tx(store, 'readonly', s => wrap(s.index(index).getAll(value))); }
  async function putMany(store, arr) {
    if (!arr || !arr.length) return;
    await tx(store, 'readwrite', s => { arr.forEach(v => s.put(v)); return arr.length; });
  }
  async function delMany(store, keys) {
    if (!keys || !keys.length) return;
    await tx(store, 'readwrite', s => { keys.forEach(k => s.delete(k)); return keys.length; });
  }

  /* meta：设置、资料、上次学习位置 */
  async function getMeta(k, d) {
    const r = await get('meta', k);
    return r ? r.v : d;
  }
  async function setMeta(k, v) { return put('meta', { k, v }); }

  /* 偏好设置 */
  const DEFAULT_SETTINGS = {
    theme: 'light', fontSize: 16, pureBlack: false, paper: false,
    palette: 'light', texture: 'dots',
    fontFamily: 'misans', latinFont: 'sans', bgImage: '',
    mascotEnabled: true, musicEnabled: true, assistantOrbEnabled: true, liquidGlass: false,
    autoExtract: true, chunkSize: 3200, lastCourse: '', lastKp: '',
    shelfView: 'grid', shelfPageSize: 12, promptProfile: 'zero', dailyGoal: 10
  };
  async function settings() {
    const s = await getMeta('settings', {});
    return Object.assign({}, DEFAULT_SETTINGS, s || {});
  }
  async function saveSettings(patch) {
    const s = Object.assign(await settings(), patch || {});
    await setMeta('settings', s);
    return s;
  }
  async function profile() {
    return (await getMeta('profile', null)) || { nickname: '', avatar: '', createdAt: Date.now() };
  }
  async function saveProfile(patch) {
    const p = Object.assign(await profile(), patch || {});
    await setMeta('profile', p);
    return p;
  }

  /* 常用业务查询 */
  const courses = () => all('courses');
  const kpsOf = courseId => query('kps', 'courseId', courseId);
  const questionsOf = kpId => query('questions', 'kpId', kpId);
  const masteryOf = kpId => get('mastery', kpId);
  const allMastery = () => all('mastery');
  const attemptsOf = kpId => query('attempts', 'kpId', kpId);
  const allAttempts = () => all('attempts');
  const jobsOfDoc = docId => query('jobs', 'docId', docId);
  const docsOf = courseId => query('docs', 'courseId', courseId);
  const wrongsOf = courseId => query('wrongs', 'courseId', courseId);
  const cardsOf = courseId => query('cards', 'courseId', courseId);

  async function deleteCourse(courseId) {
    const kps = await kpsOf(courseId);
    const docs = await docsOf(courseId);
    let qn = 0;
    for (const k of kps) {
      const qs = await questionsOf(k.id);
      await delMany('questions', qs.map(q => q.id));
      const at = await attemptsOf(k.id);
      await delMany('attempts', at.map(a => a.id));
      await del('mastery', k.id);
      qn += qs.length;
    }
    await delMany('kps', kps.map(k => k.id));
    await delMany('docs', docs.map(d => d.id));
    await delMany('assets', docs.map(d => 'pdf:' + d.id));
    await delMany('assets', docs.map(d => 'src:' + d.id));
    for (const d of docs) await delMany('jobs', (await jobsOfDoc(d.id)).map(j => j.id));
    const ws = await wrongsOf(courseId);
    await delMany('wrongs', ws.map(w => w.id));
    const cs = await cardsOf(courseId);
    await delMany('cards', cs.map(c => c.id));
    await del('courses', courseId);
    return { kps: kps.length, questions: qn, docs: docs.length, wrongs: ws.length, cards: cs.length };
  }

  async function stats() {
    const [c, k, q, a, m, w, cd, e] = await Promise.all([
      count('courses'), count('kps'), count('questions'), count('attempts'),
      count('mastery'), count('wrongs'), count('cards'), count('exams')
    ]);
    return { courses: c, kps: k, questions: q, attempts: a, mastery: m, wrongs: w, cards: cd, exams: e };
  }

  MLS.store = {
    open, get, put, del, all, count, query, putMany, delMany,
    getMeta, setMeta, settings, saveSettings, profile, saveProfile,
    courses, kpsOf, questionsOf, masteryOf, allMastery, attemptsOf, allAttempts, jobsOfDoc, docsOf,
    wrongsOf, cardsOf, deleteCourse, stats, DEFAULT_SETTINGS
  };
})();
