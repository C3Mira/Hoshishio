/* core/queue.js —— 后台任务队列（window.MLS.queue）
   用途：PDF 扫描后的"抽知识点 / 讲解 / 出题 / OCR"都排进队列，串行或小并发跑；
   进度写 IndexedDB（jobs 表），刷新页面自动续跑；失败可单条重试。

   任务结构：
     { id, kind:'extract'|'explain'|'questions'|'ocr', docId, courseId, payload,
       status:'queued'|'running'|'done'|'failed', attempts, error, createdAt, startedAt, endedAt }
   用法：
     MLS.queue.register('extract', async (job, ctx) => { ... });   // ctx.progress(msg)
     await MLS.queue.enqueue({ kind:'extract', docId, courseId, payload:{pages:[1,12], text:'…'} });
     MLS.queue.on('change', () => render());
     MLS.queue.start(); / MLS.queue.pause(); / MLS.queue.retry(jobId);
*/
(function () {
  const MLS = window.MLS = window.MLS || {};
  const store = MLS.store;

  const handlers = {};
  const listeners = {};
  let running = 0;
  let paused = false;
  let started = false;
  const MAX_CONCURRENCY = 2, MAX_ATTEMPTS = 3;
  const inflight = new Set();

  function on(evt, cb) { (listeners[evt] = listeners[evt] || []).push(cb); }
  function emit(evt, data) { (listeners[evt] || []).forEach(cb => { try { cb(data); } catch (e) { console.error(e); } }); }
  function register(kind, fn) { handlers[kind] = fn; }

  async function enqueue(job) {
    const j = Object.assign({
      id: 'j' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      status: 'queued', attempts: 0, error: '', createdAt: Date.now()
    }, job);
    await store.put('jobs', j);
    emit('change', j);
    if (!paused) pump();
    return j;
  }

  async function list(filter) {
    const all = await store.all('jobs');
    let out = all.slice().sort((a, b) => a.createdAt - b.createdAt);
    if (filter && filter.docId) out = out.filter(j => j.docId === filter.docId);
    if (filter && filter.status) out = out.filter(j => j.status === filter.status);
    if (filter && filter.courseId) out = out.filter(j => j.courseId === filter.courseId);
    return out;
  }
  async function summary(docId) {
    const list0 = await list(docId ? { docId } : null);
    const s = { queued: 0, running: 0, done: 0, failed: 0, total: list0.length };
    list0.forEach(j => { s[j.status] = (s[j.status] || 0) + 1; });
    return s;
  }

  // 已"认领"但还没写库的任务：避免 pump 在同一轮里反复取到同一条，
  // 形成不进 await 的忙循环（会把渲染线程占满、页面直接卡死）。
  const claiming = new Set();

  async function pump() {
    if (paused) return;
    let guard = 0;
    while (running < MAX_CONCURRENCY && guard++ < 20) {
      const pending = (await list()).filter(j =>
        j.status === 'queued' && !inflight.has(j.id) && !claiming.has(j.id));
      const job = pending[0];
      if (!job) break;
      claiming.add(job.id);
      run(job).finally(() => claiming.delete(job.id));   // 不 await：并发跑满
    }
  }

  async function run(job) {
    if (inflight.has(job.id)) return;
    const fn = handlers[job.kind];
    if (!fn) {
      await store.put('jobs', Object.assign({}, job, { status: 'failed', error: '没有注册处理器：' + job.kind }));
      emit('change', job);
      inflight.delete(job.id);
      return;
    }
    inflight.add(job.id);
    running++;
    const started = Object.assign({}, job, { status: 'running', startedAt: Date.now(), attempts: (job.attempts || 0) + 1 });
    await store.put('jobs', started);
    emit('change', started);
    try {
      const ctx = { progress: msg => emit('progress', Object.assign({}, started, { message: msg })) };
      await fn(started, ctx);
      await store.put('jobs', Object.assign({}, started, { status: 'done', endedAt: Date.now(), error: '' }));
      emit('change', started);
    } catch (e) {
      const attempts = started.attempts || 1;
      const fatal = attempts >= MAX_ATTEMPTS;
      await store.put('jobs', Object.assign({}, started, {
        status: fatal ? 'failed' : 'queued',
        error: String(e && e.message || e).slice(0, 300),
        endedAt: Date.now()
      }));
      emit('change', started);
      if (!fatal) setTimeout(() => { if (!paused) pump(); }, 1200 * attempts);
    } finally {
      inflight.delete(job.id);
      running = Math.max(0, running - 1);
      setTimeout(() => { if (!paused) pump(); }, 60);
    }
  }

  async function retry(jobId) {
    const j = await store.get('jobs', jobId);
    if (!j) return;
    await store.put('jobs', Object.assign({}, j, { status: 'queued', error: '', attempts: 0 }));
    emit('change', j);
    pump();
  }
  async function retryFailed(docId) {
    const js = (await list(docId ? { docId } : null)).filter(j => j.status === 'failed');
    for (const j of js) await retry(j.id);
    return js.length;
  }
  async function clearDone(docId) {
    const js = (await list(docId ? { docId } : null)).filter(j => j.status === 'done');
    await store.delMany('jobs', js.map(j => j.id));
  }
  async function cancelDoc(docId) {
    const js = (await list({ docId })).filter(j => j.status === 'queued');
    await store.delMany('jobs', js.map(j => j.id));
    emit('change', { docId });
  }

  function pause() { paused = true; emit('state', { paused }); }
  function resume() { paused = false; emit('state', { paused }); pump(); }
  function isPaused() { return paused; }

  function start() {
    if (started) return; started = true;
    // 上次没跑完的 running 任务，重启后重新排队
    store.all('jobs').then(async js => {
      for (const j of js) if (j.status === 'running') await store.put('jobs', Object.assign({}, j, { status: 'queued' }));
      pump();
    });
  }

  MLS.queue = { register, enqueue, list, summary, retry, retryFailed, clearDone, cancelDoc, pause, resume, isPaused, start, on, pump };
})();
