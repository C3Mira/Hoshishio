/* pages/upload.js —— 上传课件（PDF / DOCX / PPTX / MD / TXT）
   两条流程：
   1) PDF：PdfScanner（Web Worker）逐页扫描 → 每 5 页或 1.5 秒落库 → 攒够约 3200 字入队抽取
   2) DOCX / PPTX / MD / TXT：动态 import('../course/parsers.js') → 浏览器本地解包解析
      → 整份文本一次落库 → ingest.chunkPages 切块 → 逐块入队抽取
   共同点：解析全在本地；抽知识点走后台队列（可离开、可重试）；上传页只做进度与审核。
   学习模式（内置 PROFILES + meta 'promptProfiles' 自定义模板）在上传前选择，随抽取任务一起入队。
   扫描件：PDF 几乎没有文本层时（doc.needsOCR），可「一键转写扫描件」——逐页渲染成单页图片交给
   ai.vision 转写文字与 LaTeX 公式，原 PDF 不上传；已转写的页落库，失败页可继续重试。 */
(function () {
  const MLS = window.MLS;
  const { esc, uid, bytes: fmtBytes, timeAgo } = MLS.util;
  const ui = MLS.ui, store = MLS.store, queue = MLS.queue, ingest = MLS.ingest, ai = MLS.ai;

  const MAX_PDF = 400 * 1024 * 1024;
  const MAX_OTHER = 200 * 1024 * 1024;
  const MAX_TEMPLATES = 20;
  const PROMPT_LIMIT = 2000;
  const REVIEW_LIMIT = 80;

  const KIND = {
    pdf: { label: 'PDF', icon: 'pdf' },
    docx: { label: 'Word', icon: 'doc' },
    pptx: { label: 'PPT', icon: 'ppt' },
    md: { label: 'Markdown', icon: 'md' },
    txt: { label: 'TXT', icon: 'file' }
  };
  const JOB_KIND = { extract: '抽取知识点', explain: '生成讲解', questions: '生成题目', ocr: '扫描件转写' };
  const JOB_STATUS = {
    queued: { label: '排队中', tone: 'sub' },
    running: { label: '进行中', tone: 'purple' },
    done: { label: '完成', tone: 'ok' },
    failed: { label: '失败', tone: 'warn' }
  };
  const PHASE_LABEL = { read: '读取文件', unzip: '解压文档', parse: '解析页面', scan: '扫描 PDF' };
  const MODE_ICON = { zero: 'brain', exam: 'target', engineering: 'settings', custom: 'edit' };

  /* 本次页面会话：刷新浏览器就清空，但课程 / 知识点 / 任务都在 IndexedDB 里 */
  const session = { items: [], selectedId: null, running: false, seq: 0 };
  let activeScan = null;          // { item, scanner, settle, wait }
  let parserPromise = null;
  let pdfModulePromise = null;
  let templateCache = [];
  let paintSeq = 0;
  let paintTimer = null;
  let promptTimer = null;
  let queueBound = false;
  const uiState = { selected: 'zero', customText: '' };
  /* 追加课件模式：课程页点「追加课件」跳到 #/upload?course=xxx 时生效。
     只把新课件作为该课程的新 doc 写入；找不到 / 内置课程时给出明确提示，不偷偷新建课程。 */
  let appendCourse = null;
  let appendIssue = null;         // { id, reason }

  /* ---------------- 小工具 ---------------- */

  function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }

  function extOf(name) {
    const m = String(name || '').toLowerCase().match(/\.([a-z0-9]+)$/);
    return m ? m[1] : '';
  }

  function kindOf(name) {
    const ext = extOf(name);
    if (ext === 'markdown') return 'md';
    return KIND[ext] ? ext : '';
  }

  function stripExt(name) {
    return String(name || '未命名课件').replace(/\.[a-z0-9]+$/i, '').trim() || '未命名课件';
  }

  function kindMeta(kind) { return KIND[kind] || KIND.txt; }

  function textChars(pages) {
    return (pages || []).reduce((sum, p) => sum + String(p && p.text || '').replace(/\s/g, '').length, 0);
  }

  /* ---------------- 追加课件：目标课程 ---------------- */

  async function loadAppendCourse(requested) {
    appendCourse = null;
    appendIssue = null;
    const id = String(requested || '').trim();
    if (!id) return;
    try {
      const c = await store.get('courses', id);
      if (!c) { appendIssue = { id: id, reason: 'missing' }; return; }
      if (c.kind === 'builtin') { appendIssue = { id: id, reason: 'builtin' }; return; }
      appendCourse = c;
    } catch (e) {
      appendIssue = { id: id, reason: 'error' };
      console.warn('[upload] append course', e);
    }
  }

  // 处理文件前再确认一次，避免课程在处理途中被删除
  async function resolveAppendCourse(item) {
    if (!item || !item.appendCourseId) return null;
    const c = await store.get('courses', item.appendCourseId);
    if (!c) throw new Error('要追加的课程已经被删除了，请回课程页重新点「追加课件」。');
    if (c.kind === 'builtin') throw new Error('内置课程不支持追加课件，请换一门自己的课程。');
    return c;
  }

  function appendIssueHtml() {
    if (!appendIssue) return '';
    const id = encodeURIComponent(appendIssue.id || '');
    let why = '找不到要追加的课程，可能已经被删除。';
    if (appendIssue.reason === 'builtin') why = '内置课程暂不支持追加课件；追加只用于你自己上传的课程。';
    else if (appendIssue.reason === 'error') why = '读取目标课程失败，稍后重试或回课程页重新进入。';
    return '<div class="up-alert bad up-append-issue">' + ui.icon('x') +
      '<span><b>没有进入追加模式：</b>' + esc(why) + '<br>' +
      '<span class="mini">这里不会自动新建课程；需要普通上传时点 <a href="#/upload">普通上传</a>，或 <a href="#/course/' + id + '">回课程页</a> 重新进入。</span></span></div>';
  }

  function appendBannerHtml(docCount, kpCount) {
    if (!appendCourse) return '';
    const id = encodeURIComponent(appendCourse.id);
    const kpN = Number(kpCount) || 0;
    return '<div class="up-target" id="up-target">' +
      '<span class="up-target-icon">' + ui.icon('plus') + '</span>' +
      '<span class="up-target-main"><b>追加课件到「' + esc(appendCourse.title || '未命名课程') + '」</b>' +
        '<span class="mini">新文件会作为这门课的第 ' + ((docCount || 0) + 1) + ' 份课件写入；已有知识点、题目和讲解都保留，新知识点排在课程末尾。</span></span>' +
      '<span class="up-target-acts">' +
        '<a class="hs-btn hs-btn-sm hs-btn-secondary" href="#/course/' + id + '">查看课程' + (kpN ? '（' + kpN + ' 个知识点）' : '') + '</a>' +
        '<a class="hs-btn hs-btn-sm hs-btn-ghost" href="#/upload">改为新建课程</a>' +
      '</span>' +
      '</div>';
  }

  function errText(e) {
    const raw = String(e && e.message || e || '未知错误').trim();
    if (/quota|storage.*(full|exceed)|exceeded the quota/i.test(raw)) {
      return '本地存储空间不足：课件太大或浏览器配额用完了。先删掉一些旧课件，或清理浏览器数据后再试。';
    }
    if (/out of memory|allocation failed|array buffer allocation/i.test(raw)) {
      return '浏览器内存不足：文件太大。建议拆成几份，或先压缩图片再上传。';
    }
    return raw || '未知错误';
  }

  function short(s, n) {
    const t = String(s || '');
    return t.length > n ? t.slice(0, n) + '…' : t;
  }

  function profileNameOf(doc) {
    if (!doc) return '';
    if (doc.profileName) return doc.profileName;
    if (doc.profileId) return ingest.resolveProfile(doc.profileId).name;
    return '';
  }

  function isEditingLive() {
    const el = document.activeElement;
    if (!el || !el.closest || !el.closest('#upload-live')) return false;
    const tag = (el.tagName || '').toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA';
  }

  function loadParsers() {
    if (!parserPromise) {
      parserPromise = import('../course/parsers.js').then(() => {
        if (!MLS.parsers || typeof MLS.parsers.parseFile !== 'function') {
          throw new Error('解析模块没有正确挂载 window.MLS.parsers');
        }
        return MLS.parsers;
      }).catch(e => {
        parserPromise = null;
        throw new Error('解析模块加载失败：' + (e && e.message || e));
      });
    }
    return parserPromise;
  }

  function loadPdfModule() {
    if (!pdfModulePromise) {
      pdfModulePromise = import('../course/pdf.js').then(m => {
        if (!m || typeof m.PdfScanner !== 'function') throw new Error('pdf.js 没有导出 PdfScanner');
        return m;
      }).catch(e => {
        pdfModulePromise = null;
        throw new Error('PDF 模块加载失败：' + (e && e.message || e));
      });
    }
    return pdfModulePromise;
  }

  /* ---------------- 扫描件：一键逐页转写（ai.vision） ----------------
     隐私：原 PDF 只留在本机 assets 表；每次只把一页渲染成的 JPEG 图片发给伴学引擎。
     稳定性：每次只转 1 页；每页成功即写回 docs.textPages 与 ocrPages，失败可保留已转写页继续重试。 */
  const OCR_MAX_WIDTH = 1400;
  const OCR_JPEG_QUALITY = 0.82;
  const ocrRuns = Object.create(null);   // docId -> run（本次会话进度，刷新后以 docs.ocrPages 为准）

  function ocrPrompt(pageNo, pageCount) {
    return [
      '请逐字转写这一页（第 ' + pageNo + ' / ' + pageCount + ' 页）的全部文字。',
      '数学公式用标准 LaTeX：行内公式写成 $...$，独立公式写成 $$...$$。',
      '保留标题层级、表格结构与例题编号；公式里的符号、上下标一个都不要省略。',
      '不要总结、不要改写、不要补充原文没有的内容，只输出转写文本。'
    ].join('\n');
  }

  /* canvas → JPEG dataURL：统一铺白底（PDF 画布是透明的，直接转 JPEG 会变黑），
     宽度超过 1400px 时用 2D canvas 等比缩小，减少视觉模型请求体积。 */
  function canvasToJpeg(canvas) {
    const w = Number(canvas && canvas.width) || 0;
    const h = Number(canvas && canvas.height) || 0;
    if (!w || !h) throw new Error('这一页没有渲染出画面');
    const scale = w > OCR_MAX_WIDTH ? OCR_MAX_WIDTH / w : 1;
    const tw = Math.max(1, Math.round(w * scale));
    const th = Math.max(1, Math.round(h * scale));
    const out = document.createElement('canvas');
    out.width = tw;
    out.height = th;
    const ctx = out.getContext('2d');
    if (!ctx) throw new Error('浏览器暂时无法创建图像画布');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, tw, th);
    ctx.drawImage(canvas, 0, 0, tw, th);
    const url = out.toDataURL('image/jpeg', OCR_JPEG_QUALITY);
    out.width = 0;
    out.height = 0;
    return url;
  }

  function ocrRunOf(docId) { return ocrRuns[docId] || null; }

  /* 视觉模型偶尔会给整段套 Markdown 代码围栏；去掉围栏，正文原样保留。 */
  function cleanOcrText(raw) {
    let t = String(raw || '').trim();
    t = t.replace(/^```(?:markdown|md|latex|tex)?\s*\r?\n?/i, '').replace(/\r?\n?```\s*$/, '');
    return t.trim();
  }

  function ocrBoxHtml(docId) {
    const run = ocrRuns[docId];
    if (!run) return '';
    const donePages = (run.baseDone || 0) + (run.ok || 0);
    const overall = run.overall || run.total || 0;
    const pct = overall ? clamp(Math.round(donePages / overall * 100), 0, 100) : 0;
    const tone = run.running ? 'purple' : (run.failed ? 'warn' : 'ok');
    const label = run.running ? '转写中' : (run.failed ? '部分完成' : '已完成');
    const phase = run.running
      ? '正在转写第 ' + (run.page || '—') + ' 页 · 本次待转 ' + run.total + ' 页'
      : (run.failed ? (run.error || '中途停止，已转写的页已保留') : '全部扫描页已转写');
    let acts = '';
    if (!run.running) {
      const left = Math.max(0, overall - donePages);
      if (left > 0) {
        acts += '<button type="button" class="hs-btn hs-btn-sm hs-btn-primary" data-ocr-doc="' + esc(docId) + '">' +
          ui.icon('refresh') + ' 继续转写剩下的 ' + left + ' 页</button>';
      } else if (run.failed) {
        acts += '<button type="button" class="hs-btn hs-btn-sm hs-btn-primary" data-ocr-doc="' + esc(docId) + '">' +
          ui.icon('refresh') + ' 重试收尾</button>';
      } else if (run.enqueued) {
        acts += '<span class="mini">已按现有流程排入 ' + run.enqueued + ' 段知识点抽取任务</span>';
      } else {
        acts += '<button type="button" class="hs-btn hs-btn-sm hs-btn-secondary" data-ocr-extract="' + esc(docId) + '">' +
          ui.icon('sparkles') + ' 抽取知识点</button>';
      }
    }
    return '<div class="up-ocr" data-ocr-box="' + esc(docId) + '">' +
      '<div class="up-ocr-head"><b>扫描件逐页转写</b><span class="tag ' + tone + '">' + esc(label) + '</span></div>' +
      '<div class="progress-track"><div class="progress-fill up-ocr-fill" style="width:' + pct + '%"></div></div>' +
      '<div class="up-ocr-meta"><span data-ocr-phase>' + esc(phase) + '</span><span class="spacer"></span>' +
        '<b data-ocr-count>成功 ' + donePages + ' / ' + overall + ' 页</b></div>' +
      '<div class="mini up-ocr-note">只把单页图片发给伴学引擎，原始 PDF 不会上传；每页单独请求，避免超时。</div>' +
      (acts ? '<div class="row up-ocr-acts">' + acts + '</div>' : '') +
      '</div>';
  }

  function refreshOcrBox(docId) {
    const html = ocrBoxHtml(docId);
    document.querySelectorAll('[data-ocr-slot="' + esc(docId) + '"]').forEach(el => {
      el.innerHTML = html;
    });
  }

  async function readAssetBuffer(docId) {
    let asset = null;
    try { asset = await store.get('assets', 'pdf:' + docId); } catch (_) { asset = null; }
    if (!asset || !asset.buf) return { asset: null, buf: null };
    let buf = asset.buf;
    if (buf instanceof ArrayBuffer) return { asset, buf };
    if (ArrayBuffer.isView(buf)) return { asset, buf: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) };
    if (buf && typeof buf.arrayBuffer === 'function') {
      try { buf = await buf.arrayBuffer(); } catch (_) { buf = null; }
    }
    return { asset, buf: buf instanceof ArrayBuffer ? buf : null };
  }

  /* 把逐页转写结果合并进 docs：同页替换、其余保留；finalize 时才清掉 needsOCR。 */
  async function mergeOcrPages(docId, pages, finalize, pageCount) {
    const doc = await store.get('docs', docId);
    if (!doc) return null;
    const map = new Map();
    (doc.textPages || []).forEach(p => {
      if (!p || p.n == null) return;
      map.set(Number(p.n), Object.assign({}, p, { n: Number(p.n), text: String(p.text || '') }));
    });
    (pages || []).forEach(p => {
      const n = Number(p.n);
      if (!n) return;
      map.set(n, Object.assign({}, map.get(n) || {}, { n, text: String(p.text || '') }));
    });
    doc.textPages = Array.from(map.values()).sort((a, b) => a.n - b.n);
    const done = new Set((doc.ocrPages || []).map(Number));
    (pages || []).forEach(p => { if (Number(p.n)) done.add(Number(p.n)); });
    doc.ocrPages = Array.from(done).sort((a, b) => a - b);
    doc.ocrAt = Date.now();
    if (finalize) {
      doc.needsOCR = false;
      doc.scanDone = true;
      doc.scanCancelled = false;
      doc.scanError = '';
      doc.ocrDone = true;
      doc.ocrTotal = pageCount || doc.pageCount || doc.ocrPages.length;
      doc.cursor = doc.ocrTotal;
      doc.extractedTo = 0;
    }
    await store.put('docs', doc);
    return doc;
  }

  /* 按现有上传流程，把整份转写文本切成块重新入队抽取（autoExtract 与手动按钮共用）。 */
  async function enqueueOcrExtract(docId) {
    const doc = await store.get('docs', docId);
    if (!doc) throw new Error('找不到这份课件的文档记录');
    const pages = (doc.textPages || []).filter(p => p && String(p.text || '').trim());
    if (!pages.length) throw new Error('还没有可抽取的文字');
    const chunks = ingest.chunkPages(pages);
    if (!chunks.length) return 0;
    const docName = doc.title || doc.name || '未命名课件';
    const profile = { id: doc.profileId || 'zero', name: doc.profileName || '' };
    let added = 0;
    for (const ch of chunks) {
      await queue.enqueue({
        kind: 'extract', docId: doc.id, courseId: doc.courseId,
        payload: { from: ch.from, to: ch.to, text: ch.text, docName: docName, profile: profile }
      });
      added++;
    }
    return added;
  }

  function ocrNeedsKeyNotice() {
    if (!ai.state.available) {
      ui.noticeBox(
        '<b>还没连上本地伴学后端。</b>转写需要通过后端调用视觉模型。<br>' +
        '<span class="mini">在项目根目录运行 node server/index.js；仍不行的话，再到「设置 → 伴学引擎」检查自己的 Key。</span>' +
        '<br><a href="#/settings?focus=ai" onclick="MLS.ui.hideModal()">去设置填 Key</a>'
      );
      return;
    }
    ui.noticeBox(
      '<b>转写需要汐的视觉能力。</b>请先在「设置 → 伴学引擎」填入自己的 API Key。' +
      '<br><a href="#/settings?focus=ai" onclick="MLS.ui.hideModal()">去设置填 Key</a>'
    );
  }

  async function startOcr(docId) {
    if (!docId) return;
    const run0 = ocrRuns[docId];
    if (run0 && run0.running) { ui.toast('正在转写，稍等这一页完成'); return; }

    const doc = await store.get('docs', docId);
    if (!doc) {
      ui.noticeBox('找不到这份课件的文档记录，可能已经在课程页被删除。可以重新上传一份 PDF 后再转写。');
      return;
    }
    if (doc.kind && doc.kind !== 'pdf') {
      ui.noticeBox('只有 PDF 扫描件支持逐页转写；其它格式的图片内容暂时无法识别。');
      return;
    }

    if (!ai.state.enabled || !ai.state.available || !ai.state.checkedAt) {
      try { await ai.probe(); } catch (_) { /* state 已记录错误 */ }
    }
    if (!ai.state.enabled || !ai.state.available || typeof ai.vision !== 'function') { ocrNeedsKeyNotice(); return; }

    const { asset, buf } = await readAssetBuffer(docId);
    if (!asset || !buf) {
      ui.noticeBox('这份 PDF 的原件不在本机浏览器里（可能是旧数据，或上传时空间不足没存下）。<br>' +
        '<span class="mini">转写需要重新读取原件页面，请重新上传这份 PDF 后再点「一键转写扫描件」；已经抽到的知识点不会丢失。</span>');
      return;
    }

    const pageCount = Number(doc.pageCount) || Number(asset.pageCount) || 0;
    if (!pageCount) {
      ui.noticeBox('还没读到这份 PDF 的页数，暂时不能逐页转写。可以重新上传一次，或先打开课程看看已解析的页。');
      return;
    }

    const doneSet = new Set((doc.ocrPages || []).map(Number));
    const pending = [];
    for (let n = 1; n <= pageCount; n++) if (!doneSet.has(n)) pending.push(n);
    if (!pending.length) {
      if (!doc.needsOCR) { ui.toast('这份课件已经全部转写过了'); return; }
      // 所有页都转写过但标记没落库（例如上次收尾时刷新了页面）：只补收尾，不重复识别。
      if (doneSet.size >= pageCount) {
        const fixed = await mergeOcrPages(docId, [], true, pageCount);
        if (fixed) {
          ui.toast('扫描件转写标记已补全', 'ok');
          if (document.getElementById('upload-live')) await paint();
          else await refreshPage();
          return;
        }
      }
      pending.push.apply(pending, Array.from({ length: pageCount }, (_, i) => i + 1));
    }

    const ok = await ui.confirmBox(
      '把「' + esc(doc.title || doc.name || '这份扫描件') + '」逐页渲染成单页图片，交给汐转写文字与公式？<br>' +
      '<span class="mini">本次待转 ' + pending.length + ' 页；每页单独请求，中途失败会保留已转写页并允许重试。原 PDF 不会上传，只有单页图片发给伴学引擎。</span>',
      { ok: '开始转写', cancel: '先不转' }
    );
    if (!ok) return;

    const run = {
      docId: docId, total: pending.length, overall: pageCount, baseDone: doneSet.size || 0,
      page: pending[0], done: 0, ok: 0, failed: 0,
      running: true, error: '', enqueued: 0, startedAt: Date.now()
    };
    ocrRuns[docId] = run;
    refreshOcrBox(docId);
    await paint();

    let mod;
    try {
      mod = await import('../course/pdf.js');
      if (!mod || typeof mod.renderPdfPage !== 'function') throw new Error('PDF 渲染模块不可用');
    } catch (e) {
      run.running = false;
      run.failed = 1;
      run.error = 'PDF 渲染模块加载失败：' + errText(e);
      refreshOcrBox(docId);
      await paint();
      ui.noticeBox('转写没能启动：' + esc(run.error));
      return;
    }

    for (let i = 0; i < pending.length; i++) {
      const pageNo = pending[i];
      run.page = pageNo;
      refreshOcrBox(docId);
      let canvas = null;
      try {
        canvas = document.createElement('canvas');
        await mod.renderPdfPage(buf, pageNo, canvas, { scale: 1.4 });
        const dataUrl = canvasToJpeg(canvas);
        const text = cleanOcrText(await ai.vision({
          images: [dataUrl],
          user: ocrPrompt(pageNo, pageCount),
          maxTokens: 2500
        }, { role: 'scan' }));
        if (!text) throw new Error('这一页没有转出任何文字');
        await mergeOcrPages(docId, [{ n: pageNo, text: text }], false, pageCount);
        run.ok++;
        run.done = run.ok;
        run.error = '';
      } catch (e) {
        run.failed++;
        run.error = '第 ' + pageNo + ' 页没转成：' + errText(e);
        run.done = run.ok;
        console.warn('[upload] ocr page', pageNo, e);
        break;
      } finally {
        if (canvas) { try { canvas.width = 0; canvas.height = 0; } catch (_) {} }
      }
      refreshOcrBox(docId);
    }

    run.running = false;
    let finishedDoc = null;
    if (!run.failed) {
      try {
        finishedDoc = await mergeOcrPages(docId, [], true, pageCount);
      } catch (e) {
        run.failed++;
        run.error = '文字已转写，但写回本地课件失败：' + errText(e);
      }
    }
    refreshOcrBox(docId);
    if (document.getElementById('upload-live')) await paint();
    else await refreshPage();
    refreshOcrBox(docId);

    if (run.failed) {
      ui.noticeBox(
        '<b>已转写 ' + run.ok + ' 页，中途停下了。</b><br>' + esc(run.error) +
        '<br><span class="mini">成功的页已经保存在本机，点「继续转写」只会补没完成的页。</span>'
      );
      return;
    }

    let added = 0;
    let auto = true;
    try { auto = (await store.settings()).autoExtract !== false; } catch (_) { auto = true; }
    if (auto) {
      try {
        added = await enqueueOcrExtract(docId);
        run.enqueued = added;
      } catch (e) {
        console.warn('[upload] ocr enqueue', e);
        ui.noticeBox('扫描件已转写完成，但排队抽取失败：' + esc(errText(e)) +
          '<br><span class="mini">文字已经保存在本机，也可以在课程里稍后重新抽取。</span>');
        return;
      }
      ui.toast('扫描件已转写完成' + (added ? '，已排入 ' + added + ' 段抽取任务' : ''), 'ok');
    } else {
      ui.noticeBox('扫描件已转写完成（共 ' + pageCount + ' 页）。<br>' +
        '<span class="mini">「扫描完成后自动抽取」是关闭状态；可以点下方【抽取知识点】手动排队，或在设置里开启自动抽取。</span>' +
        '<br><a href="#/course/' + encodeURIComponent((finishedDoc && finishedDoc.courseId) || doc.courseId) + '" onclick="MLS.ui.hideModal()">打开课程</a>');
    }
    if (document.getElementById('upload-live')) await paint();
    else await refreshPage();
    refreshOcrBox(docId);
  }

  async function manualExtractDoc(docId) {
    try {
      const added = await enqueueOcrExtract(docId);
      const run = ocrRuns[docId];
      if (run) run.enqueued = added;
      ui.toast(added ? '已排入 ' + added + ' 段知识点抽取任务' : '没有可抽取的正文', added ? 'ok' : '');
      refreshOcrBox(docId);
    } catch (e) {
      ui.noticeBox('排队抽取失败：' + esc(errText(e)));
    }
  }

  /* OCR 按钮用事件委托：详情卡重渲染后不需要逐次绑定。 */
  document.addEventListener('click', e => {
    const start = e.target.closest && e.target.closest('[data-ocr-doc]');
    if (start) {
      e.preventDefault();
      startOcr(start.dataset.ocrDoc).catch(err => {
        console.warn('[upload] ocr', err);
        ui.noticeBox('转写没能启动：' + esc(errText(err)));
      });
      return;
    }
    const extract = e.target.closest && e.target.closest('[data-ocr-extract]');
    if (extract) {
      e.preventDefault();
      manualExtractDoc(extract.dataset.ocrExtract).catch(err => {
        ui.noticeBox('排队抽取失败：' + esc(errText(err)));
      });
    }
  });

  /* ---------------- 学习模式 / 我的模板 ---------------- */

  async function loadTemplates() {
    let raw = [];
    try { raw = await store.getMeta('promptProfiles', []); } catch (_) { raw = []; }
    const arr = Array.isArray(raw) ? raw : [];
    const seen = Object.create(null);
    const out = [];
    arr.forEach(t => {
      if (!t || typeof t !== 'object') return;
      const name = String(t.name || '').trim().slice(0, 30);
      const text = String(t.text || '').trim().slice(0, PROMPT_LIMIT);
      let id = String(t.id || '').trim();
      if (!name || !text) return;
      if (!/^[\w:.-]{1,80}$/.test(id) || builtinProfile(id)) id = 'tpl:' + uid('');
      if (seen[id]) return;
      seen[id] = 1;
      out.push({ id, name, text });
    });
    templateCache = out.slice(0, MAX_TEMPLATES);
    return templateCache;
  }

  async function saveTemplates() {
    await store.setMeta('promptProfiles', templateCache.map(t => ({ id: t.id, name: t.name, text: t.text })));
  }

  function templateById(id) {
    for (let i = 0; i < templateCache.length; i++) if (templateCache[i].id === id) return templateCache[i];
    return null;
  }

  function builtinProfile(id) {
    return Object.prototype.hasOwnProperty.call(ingest.PROFILES, id) ? ingest.PROFILES[id] : null;
  }

  function validSelection(id) {
    if (!id) return false;
    if (builtinProfile(id)) return true;
    return !!templateById(id);
  }

  function resolveSelection() {
    const id = uiState.selected;
    if (id === 'custom') return { id: 'custom', name: '自定义提示词', text: uiState.customText.trim() };
    const tpl = templateById(id);
    if (tpl) return { id: tpl.id, name: tpl.name, text: (uiState.customText.trim() || tpl.text) };
    const p = builtinProfile(id) || ingest.PROFILES.zero;
    return { id: builtinProfile(id) ? id : 'zero', name: p.name, text: p.prompt };
  }

  function initProfileState(settings) {
    const wanted = settings && settings.promptProfile;
    const savedText = String(settings && settings.promptCustom || '').slice(0, PROMPT_LIMIT);
    if (validSelection(wanted)) {
      uiState.selected = wanted;
    } else if (wanted && typeof wanted === 'object') {
      // 兼容旧设置里 {id,name,text} 形式的模板
      const hit = templateById(wanted.id);
      if (hit) {
        uiState.selected = hit.id;
        uiState.customText = hit.text;
        return;
      }
      const t = String(wanted.text || '').slice(0, PROMPT_LIMIT);
      if (t) {
        uiState.selected = 'custom';
        uiState.customText = (savedText || t).slice(0, PROMPT_LIMIT);
        store.saveSettings({ promptProfile: 'custom', promptCustom: uiState.customText }).catch(() => {});
        return;
      }
      uiState.selected = 'zero';
      if (wanted) store.saveSettings({ promptProfile: 'zero' }).catch(() => {});
      uiState.customText = savedText;
      return;
    } else if (typeof wanted === 'string' && wanted.trim().length >= 8 && wanted.indexOf('tpl:') !== 0) {
      // 兼容旧版把自定义提示词直接存进 promptProfile 的情况
      uiState.selected = 'custom';
      uiState.customText = (savedText || wanted).slice(0, PROMPT_LIMIT);
      store.saveSettings({ promptProfile: 'custom', promptCustom: uiState.customText }).catch(() => {});
      return;
    } else {
      uiState.selected = 'zero';
      if (wanted) store.saveSettings({ promptProfile: 'zero' }).catch(() => {});
    }
    const tpl = templateById(uiState.selected);
    uiState.customText = tpl ? tpl.text : savedText;
  }

  function modeCardsHtml() {
    const builtin = ['zero', 'exam', 'engineering', 'custom'];
    let html = builtin.map(id => {
      const p = ingest.PROFILES[id];
      const brief = id === 'custom' ? '写一段自己的指令，或选用下面「我的模板」里保存的模板。' : p.brief;
      return '<button type="button" class="up-mode' + (uiState.selected === id ? ' on' : '') + '" data-mode="' + esc(id) + '">' +
        '<span class="up-mode-top">' + ui.icon(MODE_ICON[id] || 'sparkles') + '<b>' + esc(p.name) + '</b></span>' +
        '<span class="up-mode-desc">' + esc(brief) + '</span>' +
        '</button>';
    }).join('');
    templateCache.forEach(t => {
      html += '<button type="button" class="up-mode up-mode-tpl' + (uiState.selected === t.id ? ' on' : '') + '" data-mode="' + esc(t.id) + '">' +
        '<span class="up-mode-top">' + ui.icon('star') + '<b>' + esc(t.name) + '</b><span class="up-mode-badge">我的</span></span>' +
        '<span class="up-mode-desc">' + esc(short(t.text, 72)) + '</span>' +
        '</button>';
    });
    return html;
  }

  function promptEditorHtml() {
    const tpl = templateById(uiState.selected);
    if (uiState.selected !== 'custom' && !tpl) return '';
    const text = uiState.customText || '';
    return '<div class="up-prompt" id="prompt-box">' +
      '<div class="up-prompt-head"><b>' + (tpl ? '模板内容' : '自定义指令') + '</b>' +
        '<span class="mini">' + (tpl ? '可以改，点【保存修改】才会覆盖这个模板。' : '写清背景、目标和讲解偏好；保存后会进入「我的模板」，下次直接选。') + '</span></div>' +
      '<textarea id="prompt-text" maxlength="' + PROMPT_LIMIT + '" placeholder="例如：我是大三准备考研，数学基础一般。请把定义拆成小步骤，公式先解释符号怎么读、代表什么，多举生活中的例子。">' + esc(text) + '</textarea>' +
      '<div class="row up-prompt-foot">' +
        '<span class="mini" id="prompt-count">' + text.length + ' / ' + PROMPT_LIMIT + '</span><span class="spacer"></span>' +
        '<button type="button" class="hs-btn hs-btn-sm hs-btn-secondary" id="prompt-save">' + (tpl ? '保存修改' : '保存为我的模板') + '</button>' +
        (tpl ? '<button type="button" class="hs-btn hs-btn-sm hs-btn-secondary" id="prompt-saveas">另存为新模板</button>' : '') +
      '</div>' +
      '</div>';
  }

  function manageHtml() {
    const rows = templateCache.length
      ? '<div class="up-tpl-list">' + templateCache.map(t =>
          '<div class="up-tpl-row">' +
            '<span class="up-tpl-main"><b>' + esc(t.name) + '</b>' +
              '<span class="mini">' + esc(short(t.text, 110)) + '</span></span>' +
            '<span class="up-tpl-acts">' +
              '<button type="button" class="hs-btn hs-btn-sm hs-btn-secondary" data-tpl-use="' + esc(t.id) + '">编辑</button>' +
              '<button type="button" class="hs-btn hs-btn-sm hs-btn-secondary" data-tpl-rename="' + esc(t.id) + '">改名</button>' +
              '<button type="button" class="hs-btn hs-btn-sm hs-btn-secondary" data-tpl-del="' + esc(t.id) + '">删除</button>' +
            '</span>' +
          '</div>').join('') + '</div>'
      : '<div class="mini up-manage-empty">还没有保存的模板。选「自定义提示词」写一段指令，点【保存为我的模板】就会出现在这里。</div>';
    return '<summary class="up-manage-summary"><span><b>我的提示词模板</b>' +
      '<span class="mini">' + templateCache.length + ' 个 · 只存在本机浏览器</span></span>' +
      '<span class="tag sub">管理</span></summary>' + rows +
      '<div class="mini up-manage-note">模板保存在 IndexedDB 的 meta 里，清空浏览器数据会一起消失。</div>';
  }

  function broadcastModeUi() {
    document.querySelectorAll('#mode-cards .up-mode').forEach(b => {
      b.classList.toggle('on', b.dataset.mode === uiState.selected);
    });
    const now = document.getElementById('mode-now');
    if (now) now.textContent = resolveSelection().name;
  }

  function selectMode(id) {
    if (!validSelection(id)) return;
    const ta = document.getElementById('prompt-text');
    if (ta) uiState.customText = ta.value;
    uiState.selected = id;
    const tpl = templateById(id);
    if (tpl) uiState.customText = tpl.text;
    broadcastModeUi();
    const slot = document.getElementById('prompt-slot');
    if (slot) slot.innerHTML = promptEditorHtml();
    bindPromptEditor();
    store.saveSettings({ promptProfile: id, promptCustom: uiState.customText }).catch(() => {});
  }

  function saveDraftSoon() {
    clearTimeout(promptTimer);
    promptTimer = setTimeout(() => {
      store.saveSettings({ promptCustom: uiState.customText }).catch(() => {});
    }, 500);
  }

  function bindPromptEditor() {
    const ta = document.getElementById('prompt-text');
    if (ta) {
      ta.oninput = () => {
        uiState.customText = ta.value;
        const c = document.getElementById('prompt-count');
        if (c) c.textContent = ta.value.length + ' / ' + PROMPT_LIMIT;
        saveDraftSoon();
      };
    }
    const save = document.getElementById('prompt-save');
    if (save) save.onclick = () => saveTemplateFromEditor(false);
    const saveAs = document.getElementById('prompt-saveas');
    if (saveAs) saveAs.onclick = () => saveTemplateFromEditor(true);
  }

  async function refreshPage() {
    if (MLS.app && typeof MLS.app.render === 'function') {
      try { await MLS.app.render(); } catch (e) { console.warn('[upload] refresh', e); }
    }
  }

  async function saveTemplateFromEditor(asNew) {
    const ta = document.getElementById('prompt-text');
    if (ta) uiState.customText = ta.value;
    const text = uiState.customText.trim().slice(0, PROMPT_LIMIT);
    if (!text) { ui.toast('先写一点指令内容再保存', 'bad'); return; }

    const cur = templateById(uiState.selected);
    try {
      if (cur && !asNew) {
        cur.text = text;
        await saveTemplates();
        await store.saveSettings({ promptProfile: cur.id, promptCustom: text });
        ui.toast('模板已更新', 'ok');
        await refreshPage();
        return;
      }

      if (templateCache.length >= MAX_TEMPLATES) {
        ui.noticeBox('最多保存 ' + MAX_TEMPLATES + ' 个模板，先删掉不用的吧。');
        return;
      }
      const suggested = cur ? short(cur.name + ' 副本', 30) : '我的学习模板 ' + (templateCache.length + 1);
      const name = await ui.askBox('给这个模板起个名字，下次上传可以直接选。', {
        value: suggested, placeholder: '例如：考研数学 · 概念优先', ok: '保存'
      });
      if (!name) return;
      const id = 'tpl:' + uid('');
      templateCache.push({ id, name: name.slice(0, 30), text });
      await saveTemplates();
      uiState.selected = id;
      await store.saveSettings({ promptProfile: id, promptCustom: text });
      ui.toast('已保存为我的模板', 'ok');
      await refreshPage();
    } catch (e) {
      ui.noticeBox('模板保存失败：' + esc(errText(e)));
    }
  }

  async function renameTemplate(id) {
    const tpl = templateById(id);
    if (!tpl) return;
    const name = await ui.askBox('给模板改个名字：', { value: tpl.name, ok: '保存' });
    if (!name || name === tpl.name) return;
    tpl.name = name.slice(0, 30);
    try {
      await saveTemplates();
      ui.toast('已改名', 'ok');
      await refreshPage();
    } catch (e) { ui.noticeBox('改名失败：' + esc(errText(e))); }
  }

  async function deleteTemplate(id) {
    const tpl = templateById(id);
    if (!tpl) return;
    if (!await ui.confirmBox('删除模板「' + esc(tpl.name) + '」？删除后不可恢复。', { ok: '删除', cancel: '保留' })) return;
    templateCache = templateCache.filter(t => t.id !== id);
    try {
      await saveTemplates();
      if (uiState.selected === id) {
        uiState.selected = 'zero';
        uiState.customText = '';
        await store.saveSettings({ promptProfile: 'zero', promptCustom: '' });
      }
      ui.toast('模板已删除');
      await refreshPage();
    } catch (e) { ui.noticeBox('删除失败：' + esc(errText(e))); }
  }

  /* ---------------- 文件入队 ---------------- */

  function bindQueue() {
    if (queueBound) return;
    queueBound = true;
    queue.on('change', () => {
      if (!session.items.length || !document.getElementById('upload-live')) return;
      if (isEditingLive()) return;
      clearTimeout(paintTimer);
      paintTimer = setTimeout(() => { paint(); }, 600);
    });
  }
  bindQueue();

  function addFiles(fileList) {
    const files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;

    if (appendIssue) {
      ui.noticeBox('这次上传没有追加目标：' + esc(appendIssue.reason === 'builtin'
        ? '内置课程暂不支持追加课件。'
        : '要追加的课程可能已经被删除。') +
        '<br><span class="mini">如果只是想普通上传，<a href="#/upload">点这里回到普通上传</a>；或者回课程页重新点「追加课件」。</span>');
      return;
    }

    const profile = resolveSelection();
    if (!profile.text && (uiState.selected === 'custom' || templateById(uiState.selected))) {
      ui.noticeBox('你选了自定义模式，但指令还是空的。先写几句希望汐怎么拆知识点，或换一个内置模式再上传。');
      return;
    }

    const errors = [];
    let firstAdded = null;
    files.forEach(f => {
      const kind = kindOf(f.name);
      if (!kind) {
        const ext = extOf(f.name);
        let why = '格式不支持。支持 PDF / DOCX / PPTX / MD / TXT。';
        if (ext === 'doc' || ext === 'ppt' || ext === 'xls') {
          why = '是旧版 Office 格式，请在 Office 里另存为 .' + (ext === 'doc' ? 'docx' : ext === 'ppt' ? 'pptx' : 'xlsx') + ' 后再上传。';
        } else if (ext === 'zip') {
          why = '是压缩包，请先解压，再单独上传里面的课件。';
        } else if (ext === 'wps' || ext === 'et' || ext === 'dps') {
          why = '是 WPS 专用格式，请另存为 .docx / .pptx / .pdf 后再上传。';
        }
        errors.push('「' + esc(f.name) + '」' + why);
        return;
      }
      const limit = kind === 'pdf' ? MAX_PDF : MAX_OTHER;
      if (f.size > limit) {
        errors.push('「' + esc(f.name) + '」超过 ' + (kind === 'pdf' ? '400MB' : '200MB') + '，请先压缩或拆分。');
        return;
      }
      if (!f.size) {
        errors.push('「' + esc(f.name) + '」是空文件。');
        return;
      }
      const item = {
        key: 'u' + (++session.seq),
        id: 'u:' + uid(''),
        file: f, name: f.name, kind, size: f.size,
        status: 'queued', progress: null,
        profile: { id: profile.id, name: profile.name, text: profile.text },
        docId: null, courseId: appendCourse ? appendCourse.id : null,
        appendCourseId: appendCourse ? appendCourse.id : '',
        error: '', pages: 0, chunkTotal: 0,
        addedAt: Date.now()
      };
      session.items.push(item);
      if (!firstAdded) firstAdded = item;
    });

    if (firstAdded) {
      session.selectedId = firstAdded.id;
      paint();
      runQueue();
    }
    if (errors.length) {
      ui.noticeBox(errors.slice(0, 6).join('<br>') + (errors.length > 6 ? '<br>…还有 ' + (errors.length - 6) + ' 个文件没有加入' : ''));
    }
  }

  async function runQueue() {
    if (session.running) return;
    session.running = true;
    try {
      while (true) {
        const item = session.items.find(i => i.status === 'queued');
        if (!item) break;
        session.selectedId = item.id;
        await processItem(item);
      }
    } finally {
      session.running = false;
      paint();
    }
  }

  async function processItem(item) {
    try {
      if (item.kind === 'pdf') await processPdf(item);
      else await processParsed(item);
    } catch (e) {
      item.status = 'failed';
      item.error = errText(e);
      session.selectedId = item.id;
      paint();
      ui.toast('「' + short(item.name, 18) + '」处理失败：' + short(item.error, 70), 'bad');
      console.warn('[upload]', item.name, e);
    }
  }

  async function enqueueChunks(item, doc, pages) {
    const chunks = ingest.chunkPages(pages);
    item.chunkTotal = chunks.length;
    const existing = await queue.list({ docId: doc.id });
    const have = Object.create(null);
    existing.forEach(j => {
      // 失败任务由队列的【重试】处理，这里不再为新任务重复同一范围
      if (j.payload && j.payload.from != null) have[j.payload.from + '|' + j.payload.to] = 1;
    });
    let added = 0;
    const docName = doc.title || stripExt(item.name);
    for (const ch of chunks) {
      const key = ch.from + '|' + ch.to;
      if (have[key]) continue;
      await queue.enqueue({
        kind: 'extract', docId: doc.id, courseId: doc.courseId,
        payload: { from: ch.from, to: ch.to, text: ch.text, docName, profile: item.profile }
      });
      have[key] = 1;
      added++;
    }
    return added;
  }

  /* ---------------- PDF：逐页扫描 ---------------- */

  async function processPdf(item) {
    item.status = 'reading';
    item.progress = { phase: 'read', done: 0, total: 1 };
    paint();

    let buf;
    try { buf = await MLS.util.readAsArrayBuffer(item.file); }
    catch (e) { throw new Error('读取文件失败：' + errText(e)); }
    item.progress = { phase: 'read', done: 1, total: 1 };

    // 先确认扫描器模块可用，避免建了课程却解析不了
    const mod = await loadPdfModule();
    const append = await resolveAppendCourse(item);

    const courseId = append ? append.id : 'c:' + uid('');
    const docId = 'd:' + uid('');
    const title = stripExt(item.name);
    const now = Date.now();
    const course = {
      id: courseId, title: title.slice(0, 120), kind: 'upload', sourceKind: 'pdf',
      createdAt: now, updatedAt: now, kpCount: 0
    };
    const doc = {
      id: docId, courseId: courseId, name: item.name, title: title.slice(0, 120),
      kind: 'pdf', pageCount: 0, sizeBytes: item.size,
      cursor: 0, textPages: [], needsOCR: false, kpCount: 0, extractedTo: 0,
      createdAt: now, scanDone: false, parseDone: false, assetSaved: true,
      profileId: item.profile.id, profileName: item.profile.name
    };
    if (append) {
      // 追加模式：只更新原课程的更新时间，不新建课程、不覆盖任何已有内容
      append.updatedAt = now;
      await store.put('courses', append);
    } else {
      await store.put('courses', course);
    }
    try { await store.put('docs', doc); }
    catch (e) {
      if (!append) { try { await store.deleteCourse(courseId); } catch (_) {} }
      throw new Error('写入本地课件失败：' + errText(e));
    }

    item.docId = docId;
    item.courseId = courseId;
    item.status = 'scanning';
    item.pages = 0;
    item.progress = { phase: 'scan', done: 0, total: 0 };
    session.selectedId = item.id;
    paint();

    let assetWarn = '';
    try {
      await store.put('assets', {
        id: 'pdf:' + docId, buf: buf, name: item.name,
        type: item.file.type || 'application/pdf', pageCount: 0,
        sizeBytes: item.size, kind: 'pdf'
      });
    } catch (e) {
      assetWarn = '原 PDF 存不进本地浏览器（可能空间不够）。不影响扫描和抽取，但知识点页的「看原文」不可用。';
      console.warn('[upload] pdf asset', e);
      try {
        const d = await store.get('docs', docId);
        if (d) { d.assetWarn = assetWarn; d.assetSaved = false; await store.put('docs', d); }
      } catch (_) {}
    }

    let pendingPages = [];
    const tail = { from: null, to: null, text: '', lastFlush: Date.now() };
    let pageChain = Promise.resolve();
    let finished = false;
    let settleScan = null;
    const scanDonePromise = new Promise(resolve => { settleScan = resolve; });

    const finish = () => {
      if (finished) return;
      finished = true;
      if (activeScan && activeScan.item.id === item.id) activeScan = null;
      settleScan();
    };

    const flushPages = async () => {
      if (!pendingPages.length) return;
      const d = await store.get('docs', docId);
      if (!d) return;
      d.textPages = (d.textPages || []).concat(pendingPages);
      const last = pendingPages[pendingPages.length - 1];
      d.cursor = Math.max(d.cursor || 0, last && last.n || 0);
      pendingPages = [];
      await store.put('docs', d);
    };

    const pushChunk = async () => {
      if (!tail.text.trim()) return;
      const chunk = {
        from: tail.from || 1, to: tail.to || tail.from || 1,
        text: tail.text, docName: title, profile: item.profile
      };
      tail.text = ''; tail.from = null; tail.to = null;
      await queue.enqueue({ kind: 'extract', docId: docId, courseId: courseId, payload: chunk });
    };

    let scanner;
    try {
      scanner = new mod.PdfScanner(buf);
    } catch (e) {
      const msg = 'PDF 扫描器初始化失败：' + errText(e);
      try {
        const d = await store.get('docs', docId);
        if (d) { d.scanDone = true; d.scanError = msg; await store.put('docs', d); }
      } catch (_) {}
      throw new Error(msg);
    }
    activeScan = {
      item, scanner,
      settle: finish,
      wait: () => pageChain,
      flush: flushPages
    };

    scanner.onMeta = ({ pageCount }) => {
      item.pages = Number(pageCount) || 0;
      item.progress = { phase: 'scan', done: 0, total: item.pages };
      paintProgress(item);
      pageChain = pageChain.then(async () => {
        const d = await store.get('docs', docId);
        if (d) { d.pageCount = item.pages; await store.put('docs', d); }
        const a = await store.get('assets', 'pdf:' + docId);
        if (a) { a.pageCount = item.pages; await store.put('assets', a); }
        paint();
      }).catch(e => console.warn('[upload] meta', e));
    };

    scanner.onPage = ({ page, text }) => {
      pageChain = pageChain.then(async () => {
        pendingPages.push({ n: page, text: text || '' });
        const chars = String(text || '').replace(/\s/g, '').length;
        if (chars) {
          if (tail.from == null) tail.from = page;
          tail.to = page;
          tail.text += '[[p' + page + ']]\n' + text + '\n';
          if (tail.text.length >= 3200) await pushChunk();
        }
        if (page % 5 === 0 || Date.now() - tail.lastFlush > 1500) {
          tail.lastFlush = Date.now();
          await flushPages();
          paint();
        }
        item.progress = { phase: 'scan', done: page, total: item.pages || 0 };
        paintProgress(item);
      }).catch(e => {
        console.warn('[upload] page', e);
        item.error = '保存页文本失败：' + errText(e);
      });
    };

    scanner.onProgress = ({ done, total }) => {
      if (total) item.pages = total;
      item.progress = { phase: 'scan', done: done || 0, total: total || item.pages || 0 };
      paintProgress(item);
    };

    scanner.onDone = () => {
      pageChain = pageChain.then(async () => {
        await flushPages();
        const d = await store.get('docs', docId);
        if (d) {
          const chars = textChars(d.textPages);
          d.needsOCR = chars < 200;
          d.scanDone = true;
          d.parseDone = true;
          d.scanFinishedAt = Date.now();
          d.cursor = d.pageCount || d.cursor || 0;
          if (assetWarn) d.assetWarn = assetWarn;
          await store.put('docs', d);
          item.pages = d.pageCount || item.pages;
          if (d.needsOCR) {
            ui.noticeBox('「' + esc(item.name) + '」几乎没有文本层，多半是扫描件。<br>' +
              '<span class="mini">可以在下方详情卡点【一键转写扫描件】：汐会逐页识别文字与公式，原 PDF 不会上传；已转写的页会保存，失败可继续重试。</span>');
          } else {
            ui.toast('已扫描完「' + short(item.name, 20) + '」，知识点会陆续出现', 'ok');
          }
        }
        await pushChunk();
        item.status = 'extracting';
        item.progress = { phase: 'scan', done: item.pages, total: item.pages };
        paint();
      }).catch(e => {
        item.status = 'failed';
        item.error = '扫描收尾失败：' + errText(e);
        paint();
      }).finally(finish);
    };

    scanner.onError = (err) => {
      const raw = String(err && err.message || err || '未知错误');
      let msg = raw;
      if (/password/i.test(raw)) msg = '这份 PDF 有密码，浏览器本地无法打开。请先取消密码再上传。';
      else if (/invalid|corrupt|structure|format/i.test(raw)) msg = 'PDF 文件损坏或结构不受支持：' + raw;
      item.status = 'failed';
      item.error = '扫描失败：' + msg;
      paint();
      pageChain = pageChain.then(async () => {
        // 错误发生时还没落库的几页也保存下来，别让已经解析的内容白跑
        try { await flushPages(); } catch (_) {}
        const d = await store.get('docs', docId);
        if (d) { d.scanDone = true; d.scanError = item.error; await store.put('docs', d); }
      }).catch(() => {}).finally(finish);
    };

    try {
      await scanner.start();
    } catch (e) {
      if (!item.cancelled && item.status !== 'failed') {
        item.status = 'failed';
        item.error = '扫描失败：' + errText(e);
        paint();
        try {
          const d = await store.get('docs', docId);
          if (d) { d.scanDone = true; d.scanError = item.error; await store.put('docs', d); }
        } catch (_) {}
      }
      finish();
    }

    await scanDonePromise;
  }

  function togglePause() {
    if (!activeScan) return;
    const sc = activeScan.scanner;
    if (sc.paused) { sc.resume(); ui.toast('继续扫描'); }
    else { sc.pause(); ui.toast('已暂停；整理队列不受影响'); }
    paint();
  }

  async function cancelScan() {
    if (!activeScan) return;
    const item = activeScan.item;
    const sc = activeScan.scanner;
    const wait = activeScan.wait;
    const flush = activeScan.flush;
    if (!await ui.confirmBox('停止扫描「' + esc(item.name) + '」？已解析的页和抽到的知识点都会保留。', { ok: '停止', cancel: '继续扫' })) return;
    // 确认框打开期间扫描可能已经自然结束
    if (!activeScan || activeScan.item.id !== item.id) { ui.toast('这份 PDF 已经处理完了'); return; }
    item.cancelled = true;
    try { sc.cancel(); } catch (_) {}
    try { await wait(); } catch (_) {}
    try { await flush(); } catch (_) {}
    try {
      const d = await store.get('docs', item.docId);
      if (d) { d.scanDone = true; d.scanCancelled = true; await store.put('docs', d); }
    } catch (_) {}
    item.status = 'cancelled';
    item.error = '';
    paint();
    ui.toast('已停止扫描，已解析的页面保留');
    if (activeScan && activeScan.item.id === item.id) activeScan.settle();
  }

  /* ---------------- DOCX / PPTX / MD / TXT：本地解析 ---------------- */

  async function processParsed(item) {
    item.status = 'reading';
    item.progress = { phase: 'read', done: 0, total: 1 };
    paint();

    let buf;
    try { buf = await MLS.util.readAsArrayBuffer(item.file); }
    catch (e) { throw new Error('读取文件失败：' + errText(e)); }

    item.status = 'parsing';
    item.progress = { phase: 'unzip', done: 0, total: 1 };
    paint();

    const parsers = await loadParsers();
    // 已经读过一次，交给解析器一个 Blob 形状的包装，避免再读一遍磁盘
    const src = {
      name: item.file.name, size: item.file.size, type: item.file.type || '',
      arrayBuffer: () => Promise.resolve(buf)
    };
    let parsed;
    try {
      parsed = await parsers.parseFile(src, p => {
        if (p && typeof p === 'object') {
          item.progress = {
            phase: p.phase || 'parse',
            done: Number(p.done) || 0,
            total: Number(p.total) || 0
          };
        }
        paintProgress(item);
      });
    } catch (e) {
      throw new Error(errText(e));
    }

    if (!parsed || parsed.kind === 'pdf') throw new Error('解析器返回了错误的结果（PDF 应该走扫描流程）。');
    const rawPages = Array.isArray(parsed.pages) ? parsed.pages : [];
    if (!rawPages.length) throw new Error('没有解析出任何页面，文件可能是空的或格式不受支持。');
    const pages = rawPages.map((p, i) => {
      const page = { n: i + 1, text: String(p && p.text || '') };
      if (p && p.title) page.title = String(p.title).slice(0, 120);
      if (p && p.slide != null) page.slide = p.slide;
      return page;
    });
    if (textChars(pages) < 10) throw new Error('解析出的正文太少，可能内容都在图片里。如果是 PDF 扫描件，可以在课件详情里用「一键转写扫描件」。');

    const pageCount = pages.length;
    const title = String(parsed.title || stripExt(item.name)).trim().slice(0, 120) || stripExt(item.name);
    const append = await resolveAppendCourse(item);
    const courseId = append ? append.id : 'c:' + uid('');
    const docId = 'd:' + uid('');
    const now = Date.now();

    if (append) {
      append.updatedAt = now;
      await store.put('courses', append);
    } else {
      await store.put('courses', {
        id: courseId, title, kind: 'upload', sourceKind: parsed.kind,
        createdAt: now, updatedAt: now, kpCount: 0
      });
    }

    const doc = {
      id: docId, courseId: courseId, name: item.name, title: title,
      kind: parsed.kind, pageCount: pageCount, sizeBytes: item.size,
      cursor: pageCount, textPages: pages, needsOCR: false, kpCount: 0, extractedTo: 0,
      createdAt: now, scanDone: true, parseDone: true, assetSaved: true,
      profileId: item.profile.id, profileName: item.profile.name,
      formatMeta: sanitizeMeta(parsed.meta)
    };
    try { await store.put('docs', doc); }
    catch (e) {
      if (!append) { try { await store.deleteCourse(courseId); } catch (_) {} }
      throw new Error('写入本地课件失败：' + errText(e));
    }

    item.docId = docId;
    item.courseId = courseId;
    item.pages = pageCount;
    session.selectedId = item.id;

    let assetWarn = '';
    try {
      await store.put('assets', {
        id: 'src:' + docId, buf: buf, name: item.name,
        type: item.file.type || '', pageCount: pageCount,
        sizeBytes: item.size, kind: parsed.kind
      });
    } catch (e) {
      assetWarn = '原文件存不进本地浏览器（可能空间不够），不影响已解析的文本和知识点。';
      console.warn('[upload] source asset', e);
      doc.assetWarn = assetWarn;
      doc.assetSaved = false;
      try { await store.put('docs', doc); } catch (_) {}
    }

    item.status = 'extracting';
    item.progress = { phase: 'parse', done: 1, total: 1 };
    paint();

    const added = await enqueueChunks(item, doc, pages);
    if (!added && item.chunkTotal === 0) throw new Error('没有可抽取的文本。');
    ui.toast('「' + short(item.name, 20) + '」解析完成，已排入 ' + added + ' 段抽取任务', 'ok');
    paint();
  }

  function sanitizeMeta(meta) {
    const out = {};
    if (!meta || typeof meta !== 'object') return out;
    Object.keys(meta).slice(0, 20).forEach(k => {
      const v = meta[k];
      if (typeof v === 'string') out[k] = v.slice(0, 200);
      else if (typeof v === 'number' || typeof v === 'boolean') out[k] = v;
    });
    return out;
  }

  async function retryItem(item) {
    if (item.docId) {
      const doc = await store.get('docs', item.docId);
      if (doc && doc.kind !== 'pdf' && doc.textPages && doc.textPages.length) {
        item.status = 'extracting';
        item.error = '';
        paint();
        try {
          const added = await enqueueChunks(item, doc, doc.textPages);
          ui.toast(added ? '已补排 ' + added + ' 段任务' : '没有需要补排的任务', added ? 'ok' : '');
        } catch (e) {
          item.status = 'failed';
          item.error = errText(e);
          paint();
        }
        return;
      }
      if (doc && doc.kind === 'pdf') {
        ui.noticeBox('PDF 扫描中断后不能从一半继续扫。已解析的页和知识点都保留在这个课程里；需要完整内容的话，可以重新上传这份 PDF（会新建一个课程），或对这份课件执行「一键转写扫描件」补齐页面。');
        return;
      }
    }
    item.status = 'queued';
    item.error = '';
    item.progress = null;
    paint();
    runQueue();
  }

  /* ---------------- 进度 / 状态 ---------------- */

  function jobCounts(jobs) {
    const sum = { queued: 0, running: 0, done: 0, failed: 0, total: (jobs || []).length };
    (jobs || []).forEach(j => { sum[j.status] = (sum[j.status] || 0) + 1; });
    return sum;
  }

  function pctOfProgress(p) {
    if (!p) return 0;
    if (!p.total) return p.done ? 5 : 0;
    return clamp(Math.round((p.done || 0) / p.total * 100), 0, 100);
  }

  function statusInfo(item) {
    const doc = item._doc;
    const p = item.progress || {};
    const jobs = item._jobs || [];
    let pct = 0, label = '排队等待', tone = 'sub';

    if (item.status === 'queued') {
      label = '排队等待'; tone = 'sub'; pct = 0;
    } else if (item.status === 'reading') {
      pct = pctOfProgress(p); label = '读取文件'; tone = 'blue';
    } else if (item.status === 'parsing') {
      pct = pctOfProgress(p);
      const n = p.total ? ' ' + (p.done || 0) + '/' + p.total : '';
      label = (PHASE_LABEL[p.phase] || '解析中') + n;
      tone = 'purple';
    } else if (item.status === 'scanning') {
      const total = item.pages || (doc && doc.pageCount) || p.total || 0;
      const done = p.done || 0;
      pct = total ? clamp(Math.round(done / total * 100), 0, 100) : 6;
      label = '扫描 PDF' + (total ? ' ' + done + '/' + total : '');
      if (activeScan && activeScan.item.id === item.id && activeScan.scanner.paused) label += '（已暂停）';
      tone = 'purple';
    } else if (item.status === 'extracting') {
      const s = jobCounts(jobs);
      if (jobs.length) {
        const finished = s.done + s.failed;
        pct = clamp(Math.round(finished / jobs.length * 100), 0, 100);
        if (s.queued + s.running > 0) {
          label = '正在整理 ' + finished + '/' + jobs.length;
          tone = 'purple';
        } else if (s.failed) {
          pct = 100;
          label = '抽取完成 · ' + s.failed + ' 段失败';
          tone = 'warn';
        } else {
          pct = 100;
          label = (doc && doc.needsOCR) ? '已完成 · 疑似扫描件' : '已完成';
          tone = (doc && doc.needsOCR) ? 'warn' : 'ok';
        }
      } else if (doc && doc.scanDone && doc.needsOCR) {
        pct = 100; label = '已完成 · 疑似扫描件'; tone = 'warn';
      } else if (doc && doc.ocrDone) {
        pct = 100; label = '已完成 · 扫描件已转写'; tone = 'ok';
      } else {
        label = '准备抽取'; tone = 'purple'; pct = 92;
      }
    } else if (item.status === 'failed') {
      pct = pctOfProgress(p); label = '处理失败'; tone = 'warn';
    } else if (item.status === 'cancelled') {
      pct = pctOfProgress(p); label = '已取消'; tone = 'sub';
    } else if (item.status === 'done') {
      pct = 100; label = '已完成'; tone = 'ok';
    }
    return { pct, label, tone };
  }

  function paintProgress(item) {
    const st = statusInfo(item);
    const row = document.getElementById('up-row-' + item.key);
    if (row) {
      const fill = row.querySelector('.up-row-fill');
      const pct = row.querySelector('.up-pct');
      const tag = row.querySelector('.up-status-tag');
      if (fill) fill.style.width = st.pct + '%';
      if (pct) pct.textContent = st.pct + '%';
      if (tag) { tag.className = 'tag up-status-tag ' + st.tone; tag.textContent = st.label; }
    }
    const det = document.querySelector('.up-detail[data-key="' + item.key + '"]');
    if (det && !isEditingLive()) {
      const fill = det.querySelector('.up-detail-fill');
      const phase = det.querySelector('[data-phase]');
      const pctEl = det.querySelector('[data-pct]');
      const tag = det.querySelector('.up-detail-status');
      if (fill) fill.style.width = st.pct + '%';
      if (phase) phase.textContent = st.label;
      if (pctEl) pctEl.textContent = st.pct + '%';
      if (tag) { tag.className = 'tag up-detail-status ' + st.tone; tag.textContent = st.label; }
    }
  }

  /* ---------------- 上传页视图 ---------------- */

  async function paint() {
    const box = document.getElementById('upload-live');
    if (!box) return;
    if (isEditingLive()) return;

    const seq = ++paintSeq;
    const kpsCache = Object.create(null);

    for (const item of session.items) {
      item._kps = [];
      item._jobs = [];
      item._doc = null;
      if (!item.docId) continue;
      try {
        item._doc = await store.get('docs', item.docId);
        if (item._doc) delete item._doc.textPages;   // 卡片只用元信息，不把整本正文留在内存里
        const cid = (item._doc && item._doc.courseId) || item.courseId;
        if (cid) {
          if (!kpsCache[cid]) kpsCache[cid] = await store.kpsOf(cid);
          item._kps = kpsCache[cid]
            .filter(k => k.docId === item.docId)
            .map(k => ({ id: k.id, name: k.name, summary: k.summary, order: k.order, pages: k.pages }));
        }
        item._jobs = (await store.jobsOfDoc(item.docId))
          .map(j => ({ status: j.status, error: j.error || '' }));
      } catch (e) {
        console.warn('[upload] paint item', e);
      }
    }
    if (seq !== paintSeq) return;

    if (!session.items.length) { box.innerHTML = ''; return; }
    let selected = session.items.find(i => i.id === session.selectedId);
    if (!selected) selected = session.items[session.items.length - 1];
    if (selected) session.selectedId = selected.id;

    box.innerHTML =
      '<div class="section-head up-live-head"><h2>本次上传</h2>' +
        '<span class="mini">' + session.items.length + ' 个文件 · 按顺序处理 · 课程与知识点会自动保存</span>' +
        '<span class="spacer"></span>' +
        '<button type="button" class="hs-btn hs-btn-sm hs-btn-secondary" id="up-clear">清除记录</button>' +
      '</div>' +
      '<div class="card up-session"><div class="up-file-list">' +
        session.items.map(itemRowHtml).join('') +
      '</div></div>' +
      (selected ? detailHtml(selected) : '');

    bindLive(box);
  }

  function itemRowHtml(item) {
    const st = statusInfo(item);
    const m = kindMeta(item.kind);
    const on = item.id === session.selectedId;
    const pageTxt = item._doc && item._doc.pageCount
      ? ' · ' + (item._doc.cursor || 0) + '/' + item._doc.pageCount + ' 页'
      : '';
    return '<button type="button" class="up-file-row' + (on ? ' on' : '') + '" id="up-row-' + item.key + '" data-item="' + esc(item.id) + '">' +
      '<span class="up-file-icon">' + ui.icon(m.icon) + '</span>' +
      '<span class="up-file-main"><b>' + esc(item.name) + '</b>' +
        '<span class="mini">' + m.label + ' · ' + fmtBytes(item.size) + pageTxt + '</span>' +
        '<span class="up-row-bar"><span class="up-row-fill" style="width:' + st.pct + '%"></span></span>' +
      '</span>' +
      '<span class="up-file-side">' +
        '<span class="tag up-status-tag ' + st.tone + '">' + esc(st.label) + '</span>' +
        '<span class="up-pct">' + st.pct + '%</span>' +
      '</span>' +
      '</button>';
  }

  function detailHtml(item) {
    const doc = item._doc;
    const kps = (item._kps || []).slice().sort((a, b) => (a.order || 0) - (b.order || 0));
    const jobs = item._jobs || [];
    const counts = jobCounts(jobs);
    const st = statusInfo(item);
    const m = kindMeta(item.kind);
    const pages = doc ? ((doc.cursor || 0) + ' / ' + (doc.pageCount || '?')) : (item.pages ? '0 / ' + item.pages : '—');
    const modeName = item.profile && item.profile.name || '默认';
    const failedJob = jobs.filter(j => j.status === 'failed')[0];

    const actions = [];
    if (item.courseId) actions.push('<a class="hs-btn hs-btn-sm hs-btn-primary" href="#/course/' + encodeURIComponent(item.courseId) + '">' + ui.icon('book-open') + ' 打开课程</a>');
    if (item.docId) actions.push('<a class="hs-btn hs-btn-sm hs-btn-secondary" href="#/doc/' + encodeURIComponent(item.docId) + '">' + ui.icon('list') + ' 任务明细</a>');
    if (activeScan && activeScan.item.id === item.id && item.status === 'scanning') {
      actions.push('<button type="button" class="hs-btn hs-btn-sm hs-btn-secondary" data-scan-pause>' + (activeScan.scanner.paused ? '继续扫描' : '暂停') + '</button>');
      actions.push('<button type="button" class="hs-btn hs-btn-sm hs-btn-secondary" data-scan-cancel>取消扫描</button>');
    }
    if (doc && doc.needsOCR && (!doc.kind || doc.kind === 'pdf')) {
      actions.push('<button type="button" class="hs-btn hs-btn-sm hs-btn-primary" data-ocr-doc="' + esc(doc.id) + '">' + ui.icon('sparkles') + ' 一键转写扫描件</button>');
    }
    if (counts.failed && item.docId) {
      actions.push('<button type="button" class="hs-btn hs-btn-sm hs-btn-secondary" data-retry-doc="' + esc(item.docId) + '">' + ui.icon('refresh') + ' 重试失败任务（' + counts.failed + '）</button>');
    }
    if (item.status === 'failed' && item.docId && doc && doc.kind !== 'pdf' && doc.textPages && doc.textPages.length) {
      actions.push('<button type="button" class="hs-btn hs-btn-sm hs-btn-secondary" data-retry-item="' + item.key + '">继续抽取</button>');
    }
    if (item.status === 'failed' && !item.docId) {
      actions.push('<button type="button" class="hs-btn hs-btn-sm hs-btn-secondary" data-retry-item="' + item.key + '">重试解析</button>');
    }

    let alerts = '';
    if (item.docId && !doc) {
      alerts += '<div class="up-alert bad">' + ui.icon('x') + '<span>找不到这份课件的文档记录，可能已经在课程页被删除。后台任务不会再更新。</span></div>';
    }
    if (item.error) {
      alerts += '<div class="up-alert bad">' + ui.icon('x') + '<span><b>出错原因：</b>' + esc(item.error) + '</span></div>';
    }
    if (doc && doc.needsOCR) {
      alerts += '<div class="up-alert warn">' + ui.icon('search') + '<span><b>疑似扫描件：</b>这份文件几乎没有文本层，直接抽取知识点会很少。' +
        '点【一键转写扫描件】可让汐逐页识别文字与公式；原 PDF 不会上传，只发送单页图片。</span></div>';
    }
    if (doc && doc.assetWarn) {
      alerts += '<div class="up-alert warn">' + ui.icon('cloud') + '<span>' + esc(doc.assetWarn) + '</span></div>';
    }
    if (item.status === 'cancelled') {
      alerts += '<div class="up-alert">' + ui.icon('pause') + '<span>扫描已停止，已解析的页和抽到的知识点都保留。这份 PDF 不能从一半继续扫，但可以用下方的一键转写补齐扫描页。</span></div>';
    }
    if (item.status === 'failed' && doc && doc.kind === 'pdf') {
      alerts += '<div class="up-alert warn">' + ui.icon('refresh') + '<span>PDF 扫描中断后不能从一半接着扫。已解析的页和知识点都保留在课程里；需要完整内容的话，可以重新上传，或用下方的一键转写补齐扫描页。</span></div>';
    }
    if (failedJob && !item.error) {
      alerts += '<div class="up-alert warn">' + ui.icon('refresh') + '<span><b>有 ' + counts.failed + ' 段任务失败：</b>' +
        esc(short(failedJob.error || '原因未知', 140)) + '。常见原因是 API Key 没配、后端没启动、网络超时或这一大段文本太长。可以点【重试失败任务】。</span></div>';
    }

    return '<div class="card up-detail" data-key="' + item.key + '">' +
      '<div class="up-detail-head">' +
        '<span class="up-file-icon lg">' + ui.icon(m.icon) + '</span>' +
        '<span class="up-detail-title"><b>' + esc(item.name) + '</b>' +
          '<span class="mini">' + m.label + ' · ' + fmtBytes(item.size) + ' · 学习模式：' + esc(modeName) +
          (item.appendCourseId ? ' · 追加到已有课程' : '') +
          (doc && doc.title && doc.title !== stripExt(item.name) ? ' · 课程名：' + esc(doc.title) : '') + '</span>' +
        '</span>' +
        '<span class="tag up-detail-status ' + st.tone + '">' + esc(st.label) + '</span>' +
      '</div>' +
      '<div class="up-detail-progress">' +
        '<div class="progress-track"><div class="progress-fill up-detail-fill" style="width:' + st.pct + '%"></div></div>' +
        '<div class="up-detail-phase"><span data-phase>' + esc(st.label) + '</span><span class="spacer"></span><b data-pct>' + st.pct + '%</b></div>' +
      '</div>' +
      '<div class="up-stats">' +
        '<div><b>' + pages + '</b><span>已解析 / 总页数</span></div>' +
        '<div><b>' + kps.length + '</b><span>知识点</span></div>' +
        '<div><b>' + (counts.queued + counts.running) + '</b><span>队列待跑</span></div>' +
        '<div><b class="' + (counts.failed ? 'bad' : '') + '">' + counts.failed + '</b><span>失败任务</span></div>' +
      '</div>' +
      (actions.length ? '<div class="row up-detail-actions">' + actions.join('') + '</div>' : '') +
      alerts +
      (doc && (doc.needsOCR || doc.ocrDone || ocrRunOf(doc.id)) ? '<div data-ocr-slot="' + esc(doc.id) + '">' + ocrBoxHtml(doc.id) + '</div>' : '') +
      '<div class="up-review-head"><b>知识点审核</b><span class="mini">可以直接改名 / 删除；抽到一个就能先学一个。</span></div>' +
      reviewListHtml(item, kps) +
      '<div class="mini up-detail-foot">' + (item.status === 'scanning'
        ? '扫描在后台继续，切走页面也行；页面刷新会中断当前扫描。'
        : '抽取在后台队列里跑，随时可以离开这里。') + '</div>' +
      '</div>';
  }

  function reviewListHtml(item, kps) {
    if (!kps.length) {
      const waiting = item.status === 'failed' ? '解析失败，暂时没有知识点。'
        : item.status === 'cancelled' ? '扫描已停止，已经抽到的知识点会保留；没有抽到就暂时为空。'
        : (item._doc && item._doc.needsOCR) ? '这份文件几乎没有文本层，暂时抽不出知识点；点上方【一键转写扫描件】识别后就能抽取。'
        : '正在抽取，知识点会按页序陆续出现在这里…';
      return '<div class="mini up-review-empty">' + waiting + '</div>';
    }
    const shown = kps.slice(0, REVIEW_LIMIT);
    return '<div class="review-list">' + shown.map(k => {
      const pageLabel = k.pages && k.pages.length ? 'p' + k.pages[0] + (k.pages[1] && k.pages[1] !== k.pages[0] ? '–' + k.pages[1] : '') : '';
      return '<div class="review-item">' +
        '<span class="mini">' + (k.order || '') + '</span>' +
        '<span class="up-review-body"><input type="text" value="' + esc(k.name) + '" data-rename="' + esc(k.id) + '">' +
          '<span class="mini">' + esc(k.summary || '') + (pageLabel ? ' · ' + pageLabel : '') + '</span></span>' +
        '<span class="acts">' +
          '<button type="button" class="hs-btn hs-btn-sm hs-btn-secondary" data-open="' + esc(k.id) + '">学习</button>' +
          '<button type="button" class="hs-btn hs-btn-sm hs-btn-ghost" data-del="' + esc(k.id) + '">删除</button>' +
        '</span>' +
        '</div>';
    }).join('') + '</div>' +
      (kps.length > REVIEW_LIMIT ? '<div class="mini">只展示前 ' + REVIEW_LIMIT + ' 个，完整列表见课程页。</div>' : '');
  }

  function bindLive(box) {
    const clear = document.getElementById('up-clear');
    if (clear) clear.onclick = async () => {
      if (activeScan) { ui.noticeBox('正在扫描 PDF，等它结束或先取消扫描，再清除上传记录。'); return; }
      if (!await ui.confirmBox('清除本次上传的记录？课程、知识点和后台抽取任务都不会被删除。', { ok: '清除记录', cancel: '保留' })) return;
      session.items = [];
      session.selectedId = null;
      paint();
    };

    box.querySelectorAll('[data-item]').forEach(btn => {
      btn.onclick = () => {
        session.selectedId = btn.dataset.item;
        paint();
      };
    });

    box.querySelectorAll('[data-scan-pause]').forEach(b => { b.onclick = togglePause; });
    box.querySelectorAll('[data-scan-cancel]').forEach(b => { b.onclick = cancelScan; });

    box.querySelectorAll('[data-retry-doc]').forEach(b => {
      b.onclick = async () => {
        const n = await queue.retryFailed(b.dataset.retryDoc);
        ui.toast(n ? '已重新排队 ' + n + ' 条任务' : '没有失败任务', n ? 'ok' : '');
        paint();
      };
    });

    box.querySelectorAll('[data-retry-item]').forEach(b => {
      b.onclick = async () => {
        const item = session.items.find(i => i.key === b.dataset.retryItem);
        if (item) await retryItem(item);
      };
    });

    box.querySelectorAll('[data-rename]').forEach(inp => {
      inp.onchange = async () => {
        const kp = await store.get('kps', inp.dataset.rename);
        if (!kp) return;
        const name = inp.value.trim();
        if (!name) { inp.value = kp.name; return; }
        kp.name = name;
        await store.put('kps', kp);
        ui.toast('已改名', 'ok');
      };
    });

    box.querySelectorAll('[data-open]').forEach(b => {
      b.onclick = () => { location.hash = '#/kp/' + encodeURIComponent(b.dataset.open); };
    });

    box.querySelectorAll('[data-del]').forEach(b => {
      b.onclick = async () => {
        const id = b.dataset.del;
        if (!await ui.confirmBox('删除这个知识点？题目、作答记录和掌握度也会一起删掉。', { ok: '删除', cancel: '保留' })) return;
        const qs = await store.questionsOf(id);
        const ats = await store.attemptsOf(id);
        await store.delMany('questions', qs.map(q => q.id));
        await store.delMany('attempts', ats.map(a => a.id));
        await store.del('mastery', id);
        await store.del('kps', id);
        ui.toast('已删除');
        paint();
      };
    });
  }

  /* ---------------- Pages.upload ---------------- */

  window.Pages = window.Pages || {};
  window.Pages.upload = async function (id, r) {
    const settings = await store.settings();
    await loadTemplates();
    initProfileState(settings);
    if (session.selectedId && !session.items.some(i => i.id === session.selectedId)) session.selectedId = null;

    await loadAppendCourse(r && r.query ? r.query.get('course') : '');
    let appendDocs = [], appendKps = [];
    if (appendCourse) {
      try { appendDocs = await store.docsOf(appendCourse.id); } catch (_) { appendDocs = []; }
      try { appendKps = await store.kpsOf(appendCourse.id); } catch (_) { appendKps = []; }
    }

    const recent = appendCourse ? [] : (await store.courses())
      .filter(c => c.kind !== 'builtin')
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
      .slice(0, 8);

    const recentHtml = recent.length
      ? '<div class="section-head"><h2>最近的课件</h2><span class="mini">点开继续学</span></div>' +
        '<div class="card up-recent"><div class="up-recent-list">' + recent.map(c => {
          const kind = c.sourceKind || 'pdf';
          const m = kindMeta(kind);
          return '<a class="up-recent-row" href="#/course/' + encodeURIComponent(c.id) + '">' +
            '<span class="up-file-icon">' + ui.icon(m.icon) + '</span>' +
            '<span class="up-file-main"><b>' + esc(c.title) + '</b>' +
              '<span class="mini">' + m.label + ' · ' + (c.kpCount || 0) + ' 个知识点' +
              (c.createdAt ? ' · ' + timeAgo(c.createdAt) : '') + '</span></span>' +
            '<span class="up-arrow">' + ui.icon('chevron-right') + '</span>' +
            '</a>';
        }).join('') + '</div></div>'
      : '';

    return '' +
      '<a class="back" href="#/">' + ui.icon('arrow-left') + '全部课程</a>' +
      '<div class="page-head"><div><h1>上传课件</h1>' +
        '<div class="sub">' + (appendCourse
          ? '把这些课件追加到「' + esc(appendCourse.title || '未命名课程') + '」：只新增课件和知识点，已有内容不覆盖。'
          : 'PDF / Word / PPT / Markdown / TXT 都能变成可学的知识点。PDF 逐页扫描，扫描件还能一键转写，其它格式在本地解包解析。') + '</div></div>' +
        '<div class="row"><span class="tag ok">' + ui.icon('shield') + ' 全程本地解析</span></div>' +
      '</div>' +
      appendIssueHtml() +
      appendBannerHtml(appendDocs.length, appendKps.length) +
      '<div class="up-privacy">' + ui.icon('shield') +
        '<span><b>课件不会上传。</b>整份文件只留在你的浏览器里；只有切好的文字片段会发给伴学引擎，由汐 · 伴学笔记抽取知识点和生成讲解。扫描件转写也只发送单页图片，原 PDF 不上传。</span>' +
      '</div>' +
      '<div class="card up-setup">' +
        '<div class="up-setup-head"><div><b>第一步 · 选择学习模式</b>' +
          '<div class="mini">' + (appendCourse
            ? '只影响这次追加的课件；已加入的知识点沿用它们原来的模式。'
            : '决定汐 · 伴学笔记从课件里提炼什么、按什么口径讲。默认用上次选的模式；已加入的课件会沿用加入时的模式。') + '</div></div>' +
          '<span class="tag purple" id="mode-now">' + esc(resolveSelection().name) + '</span></div>' +
        '<div class="up-mode-grid" id="mode-cards">' + modeCardsHtml() + '</div>' +
        '<div id="prompt-slot">' + promptEditorHtml() + '</div>' +
      '</div>' +
      '<details class="card up-manage" id="tpl-manage">' + manageHtml() + '</details>' +
      '<input type="file" id="file-input" class="hidden" multiple ' +
        'accept=".pdf,.docx,.pptx,.md,.markdown,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.presentationml.presentation,text/markdown,text/plain">' +
      '<div class="dropzone up-dz" id="dz">' +
        '<div class="up-dz-main">' +
          '<span class="up-dz-ic">' + ui.icon('upload') + '</span>' +
          '<div class="up-dz-text">' +
            '<div class="up-dz-step">' + (appendCourse ? '第二步 · 选择要追加的课件' : '第二步 · 选择课件') + '</div>' +
            '<div class="up-dz-title">' + (appendCourse ? '把要追加的课件拖进来，或点这里选择' : '把课件拖进来，或点这里选择') + '</div>' +
            '<div class="mini">' + (appendCourse
              ? '可以一次多选，会按顺序逐个追加；新知识点排在课程末尾。'
              : '可以一次多选，会按顺序逐个处理；PDF 支持暂停 / 继续 / 取消。') + '</div>' +
            '<div class="up-kind-chips">' + ['PDF', 'DOCX', 'PPTX', 'MD', 'TXT'].map(x => '<span class="up-kind">' + x + '</span>').join('') + '</div>' +
          '</div>' +
        '</div>' +
        '<div class="up-dz-side">' +
          '<button type="button" class="hs-btn hs-btn-md hs-btn-primary" id="pick">' + ui.icon('upload') + ' 选择文件</button>' +
          '<div class="mini up-limits">单个 PDF ≤ 400MB，其它 ≤ 200MB · 解析全部在浏览器本地完成</div>' +
        '</div>' +
      '</div>' +
      '<div id="upload-live" class="up-live"></div>' +
      recentHtml;
  };

  window.Pages.upload.mounted = function () {
    const inp = document.getElementById('file-input');
    if (inp) {
      inp.onchange = () => {
        const files = Array.prototype.slice.call(inp.files || []);
        inp.value = '';
        if (files.length) addFiles(files);
      };
    }

    const dz = document.getElementById('dz');
    const pick = document.getElementById('pick');
    if (pick) pick.onclick = e => { e.stopPropagation(); if (inp) inp.click(); };
    if (dz) {
      dz.onclick = () => { if (inp) inp.click(); };
      dz.ondragover = e => {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
        dz.classList.add('over');
      };
      dz.ondragleave = () => dz.classList.remove('over');
      dz.ondrop = e => {
        e.preventDefault();
        dz.classList.remove('over');
        const files = Array.prototype.slice.call((e.dataTransfer && e.dataTransfer.files) || []);
        if (files.length) addFiles(files);
      };
    }

    const cards = document.getElementById('mode-cards');
    if (cards) {
      cards.onclick = e => {
        const b = e.target.closest('[data-mode]');
        if (b) selectMode(b.dataset.mode);
      };
    }
    bindPromptEditor();

    const manage = document.getElementById('tpl-manage');
    if (manage) {
      manage.onclick = async e => {
        const use = e.target.closest('[data-tpl-use]');
        if (use) {
          e.preventDefault();
          selectMode(use.dataset.tplUse);
          const box = document.getElementById('prompt-box');
          if (box) box.scrollIntoView({ block: 'center', behavior: 'smooth' });
          const ta = document.getElementById('prompt-text');
          if (ta) setTimeout(() => ta.focus(), 80);
          return;
        }
        const rename = e.target.closest('[data-tpl-rename]');
        if (rename) { e.preventDefault(); await renameTemplate(rename.dataset.tplRename); return; }
        const del = e.target.closest('[data-tpl-del]');
        if (del) { e.preventDefault(); await deleteTemplate(del.dataset.tplDel); }
      };
    }

    paint();
  };

  /* ---------------- 文档进度页 #/doc/:docId ---------------- */

  window.Pages.doc = async function (docId) {
    const doc = await store.get('docs', docId);
    if (!doc) {
      return '<div class="card warn"><h3>找不到这份课件</h3><p class="mini">可能已经被删除，或者浏览器数据被清理过。</p>' +
        '<div class="row" style="margin-top:12px"><a class="hs-btn hs-btn-md hs-btn-primary" href="#/upload">重新上传</a><a class="hs-btn hs-btn-md hs-btn-secondary" href="#/">回首页</a></div></div>';
    }
    const [jobs, kps] = await Promise.all([
      queue.list({ docId: docId }),
      store.kpsOf(doc.courseId)
    ]);
    const mine = kps.filter(k => k.docId === docId).sort((a, b) => (a.order || 0) - (b.order || 0));
    const counts = jobCounts(jobs);
    const kind = doc.kind || 'pdf';
    const m = kindMeta(kind);
    const chars = textChars(doc.textPages);
    const pageDen = doc.pageCount || 0;
    const pagePct = pageDen ? clamp(Math.round((doc.cursor || 0) / pageDen * 100), 0, 100) : 0;
    const profileName = profileNameOf(doc);
    const recent = jobs.slice(-30).reverse();
    const assetLabel = (doc.assetWarn || doc.assetSaved === false) ? '未保存' : '已存本地（仅本机）';
    const parsing = doc.scanDone === false;
    const pendingJobs = counts.queued + counts.running;
    const ocrRun = ocrRunOf(doc.id);
    const docStatus = ocrRun && ocrRun.running ? '转写扫描件 ' + ocrRun.ok + ' / ' + ocrRun.total
      : counts.failed ? counts.failed + ' 段失败'
      : doc.scanCancelled ? '扫描已停止'
      : parsing ? '解析中'
      : pendingJobs ? (doc.needsOCR ? '抽取中 · 疑似扫描件' : '抽取中')
      : doc.needsOCR ? '疑似扫描件' : '已完成';
    const docTone = (ocrRun && ocrRun.running) ? 'purple'
      : (counts.failed || doc.needsOCR) ? 'warn'
      : doc.scanCancelled ? 'sub'
      : (parsing || pendingJobs) ? 'purple' : 'ok';

    const jobRows = recent.map(j => {
      const js = JOB_STATUS[j.status] || JOB_STATUS.queued;
      const kindLabel = JOB_KIND[j.kind] || j.kind;
      const range = j.payload && j.payload.from != null
        ? '第 ' + j.payload.from + '–' + (j.payload.to != null ? j.payload.to : j.payload.from) + ' 页'
        : '';
      const meta = [range, j.payload && j.payload.profile ? '模式：' + ingest.resolveProfile(j.payload.profile).name : '',
        (j.attempts || 0) + ' 次尝试', j.createdAt ? timeAgo(j.createdAt) : ''].filter(Boolean).join(' · ');
      return '<div class="job up-job">' +
        '<span class="st ' + esc(j.status) + '"></span>' +
        '<span class="up-job-main"><b>' + esc(kindLabel) + '</b>' +
          '<span class="mini">' + esc(meta) + '</span>' +
          (j.error ? '<span class="up-job-err">' + esc(j.error) + '</span>' : '') +
        '</span>' +
        '<span class="tag ' + js.tone + '">' + js.label + '</span>' +
        (j.status === 'failed' ? '<button type="button" class="hs-btn hs-btn-sm hs-btn-secondary" data-retry="' + esc(j.id) + '">重试</button>' : '') +
        '</div>';
    }).join('');

    const notices = [];
    if (doc.needsOCR) notices.push('<div class="up-alert warn">' + ui.icon('search') + '<span><b>疑似扫描件：</b>这份文件几乎没有文本层，直接抽取结果会很少。可以一键让汐逐页转写文字与公式，原 PDF 不会上传。</span></div>');
    if (doc.scanError) notices.push('<div class="up-alert bad">' + ui.icon('x') + '<span>' + esc(doc.scanError) + '</span></div>');
    if (doc.assetWarn) notices.push('<div class="up-alert warn">' + ui.icon('cloud') + '<span>' + esc(doc.assetWarn) + '</span></div>');
    if (doc.scanCancelled) notices.push('<div class="up-alert">' + ui.icon('pause') + '<span>扫描被手动停止，已解析的页和知识点都保留；可以用一键转写补齐扫描页。</span></div>');

    return '' +
      '<a class="back" href="#/course/' + encodeURIComponent(doc.courseId) + '">' + ui.icon('arrow-left') + '课程</a>' +
      '<div class="page-head"><div><h1>' + esc(doc.title || doc.name) + '</h1>' +
        '<div class="sub">' + m.label + ' · ' + fmtBytes(doc.sizeBytes || 0) + ' · ' + (doc.pageCount || 0) + ' 页 / 节 · ' +
          chars + ' 字 · ' + mine.length + ' 个知识点</div></div>' +
        '<span class="tag ' + docTone + '">' + esc(docStatus) + '</span>' +
      '</div>' +
      '<div class="card up-doc-card">' +
        '<div class="up-detail-head"><span class="up-file-icon lg">' + ui.icon(m.icon) + '</span>' +
          '<span class="up-detail-title"><b>' + esc(doc.name) + '</b>' +
            '<span class="mini">学习模式：' + esc(profileName || '默认') + ' · 原件：' + esc(assetLabel) + '</span></span>' +
          '<span class="tag sub">' + (doc.scanCancelled ? '扫描已停止' : doc.scanDone === false ? '解析中' : '解析完成') + '</span>' +
        '</div>' +
        '<div class="up-detail-progress"><div class="progress-track"><div class="progress-fill" style="width:' + pagePct + '%"></div></div>' +
          '<div class="up-detail-phase"><span>文档进度 ' + (doc.cursor || 0) + ' / ' + (doc.pageCount || '?') + '</span><span class="spacer"></span><b>' + pagePct + '%</b></div></div>' +
        '<div class="up-stats">' +
          '<div><b>' + (doc.cursor || 0) + '</b><span>已解析页</span></div>' +
          '<div><b>' + (doc.pageCount || '?') + '</b><span>总页数</span></div>' +
          '<div><b>' + mine.length + '</b><span>知识点</span></div>' +
          '<div><b>' + (counts.queued + counts.running) + '</b><span>队列待跑</span></div>' +
          '<div><b class="' + (counts.failed ? 'bad' : '') + '">' + counts.failed + '</b><span>失败任务</span></div>' +
        '</div>' +
        notices.join('') +
        (doc.needsOCR || doc.ocrDone || ocrRun ? '<div data-ocr-slot="' + esc(doc.id) + '">' + ocrBoxHtml(doc.id) + '</div>' : '') +
        '<div class="row up-detail-actions">' +
          '<a class="hs-btn hs-btn-sm hs-btn-primary" href="#/course/' + encodeURIComponent(doc.courseId) + '">' + ui.icon('book-open') + ' 打开课程</a>' +
          (doc.needsOCR && (!doc.kind || doc.kind === 'pdf') ? '<button type="button" class="hs-btn hs-btn-sm hs-btn-soft" data-ocr-doc="' + esc(doc.id) + '">' + ui.icon('sparkles') + ' 一键转写扫描件</button>' : '') +
          (counts.failed ? '<button type="button" class="hs-btn hs-btn-sm hs-btn-secondary" id="retry-all">' + ui.icon('refresh') + ' 重试全部失败（' + counts.failed + '）</button>' : '') +
        '</div>' +
      '</div>' +
      '<div class="card up-doc-card">' +
        '<div class="up-review-head"><b>任务队列</b><span class="mini">最近 30 条 · 共 ' + jobs.length + ' 条</span></div>' +
        (jobRows ? '<div class="up-job-list">' + jobRows + '</div>' : '<div class="mini">暂无任务</div>') +
      '</div>' +
      '<div class="card up-doc-card">' +
        '<div class="up-review-head"><b>已抽知识点</b><span class="mini">按页序排列</span></div>' +
        (mine.length ? '<div class="kp-list">' + mine.map(k =>
          '<a class="kp-row" href="#/kp/' + encodeURIComponent(k.id) + '"><span class="idx">' + (k.order || '') + '</span>' +
          '<span class="body"><b>' + esc(k.name) + '</b><span class="mini">' + esc(k.summary || '') +
            (k.pages && k.pages.length ? ' · p' + k.pages[0] + (k.pages[1] && k.pages[1] !== k.pages[0] ? '–' + k.pages[1] : '') : '') + '</span></span></a>'
        ).join('') + '</div>' : '<div class="mini">还没有抽到知识点。' + (counts.queued + counts.running ? '后台正在抽取。' : '') + '</div>') +
      '</div>';
  };

  window.Pages.doc.mounted = function (docId) {
    document.querySelectorAll('[data-retry]').forEach(b => {
      b.onclick = async () => {
        await queue.retry(b.dataset.retry);
        ui.toast('已重新排队');
        MLS.app.render();
      };
    });
    const all = document.getElementById('retry-all');
    if (all) {
      all.onclick = async () => {
        const n = await queue.retryFailed(docId);
        ui.toast(n ? '已重新排队 ' + n + ' 条' : '没有失败任务', n ? 'ok' : '');
        MLS.app.render();
      };
    }
  };
})();
