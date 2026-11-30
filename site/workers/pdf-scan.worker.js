// 逐页文本抽取 worker（module worker）
// 协议见 site/js/course/pdf.js 顶部注释。
import * as pdfjsLib from '../vendor/pdfjs/pdf.min.mjs';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  '../vendor/pdfjs/pdf.worker.min.mjs',
  import.meta.url
).href;

/** @type {any} 当前 PDFDocumentProxy */
let pdfDoc = null;
let paused = false;
let cancelled = false;
/** 自增的会话号：open 新文件时让旧循环自行退出 */
let session = 0;
let running = false;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const yieldToLoop = () => new Promise((r) => setTimeout(r, 0));

function post(msg) {
  self.postMessage(msg);
}

function errorMessage(e) {
  if (!e) return '未知错误';
  if (typeof e === 'string') return e;
  return e.message || String(e);
}

/* ---------------- 文本拼接 ---------------- */

/**
 * 把 page.getTextContent() 的 items 拼成按行排列的纯文本。
 * 排序：transform[5]（y）降序、transform[4]（x）升序；同一行内按 x 升序。
 * 行内相邻 item 间距明显（> 1.5 倍字高）或 hasEOL 时补空格/换行。
 */
function itemsToText(items) {
  if (!items || items.length === 0) return '';

  const list = items
    .filter((it) => it && typeof it.str === 'string' && it.transform)
    .map((it) => {
      const tr = it.transform;
      const h = Math.abs(tr[3]) || it.height || 0;
      return {
        str: it.str,
        x: tr[4],
        y: tr[5],
        w: typeof it.width === 'number' ? it.width : 0,
        h,
        hasEOL: !!it.hasEOL
      };
    });

  if (list.length === 0) return '';

  // 先按 y 降序、y 相近时按 x 升序。行分组用容差，避免同一行因基线微差被拆开。
  list.sort((a, b) => (Math.abs(a.y - b.y) > 0.1 ? b.y - a.y : a.x - b.x));

  const lines = [];
  let line = null; // {y, items:[]}

  for (const it of list) {
    const refH = Math.max(1, it.h, line ? line.items[0].h : 0);
    const sameLine = line && Math.abs(line.y - it.y) <= Math.max(2, refH * 0.5);
    if (!sameLine) {
      line = { y: it.y, items: [it] };
      lines.push(line);
    } else {
      line.items.push(it);
    }
  }

  let out = '';
  for (const ln of lines) {
    ln.items.sort((a, b) => a.x - b.x);
    let prev = null;
    let lineText = '';
    for (const it of ln.items) {
      if (prev) {
        // 估算字高：取相邻两 item 的较大者，至少 1
        const fontSize = Math.max(1, prev.h, it.h);
        const gap = it.x - (prev.x + prev.w);
        if (gap > fontSize * 1.5) lineText += ' ';
        else if (gap > fontSize * 0.2 && !/\s$/.test(lineText) && !/^\s/.test(it.str)) lineText += ' ';
      }
      lineText += it.str;
      prev = it;
      if (it.hasEOL) {
        lineText = lineText.replace(/[ \t]+$/, '');
        out += lineText + '\n';
        lineText = '';
        prev = null;
      }
    }
    lineText = lineText.replace(/[ \t]+$/, '');
    if (lineText) out += lineText + '\n';
  }

  // 折叠过多空行，去掉首尾空白
  return out.replace(/\n{3,}/g, '\n\n').replace(/[ \t]+\n/g, '\n').trim();
}

/* ---------------- 扫描主流程 ---------------- */

async function processDocument(doc, mySession) {
  const total = doc.numPages;
  for (let pageNo = 1; pageNo <= total; pageNo++) {
    if (cancelled || mySession !== session) return;

    // pause：每页之间让出事件循环，暂停在这里等待
    while (paused && !cancelled && mySession === session) await sleep(50);
    if (cancelled || mySession !== session) return;

    let text = '';
    let chars = 0;
    let pageError = null;

    try {
      const page = await doc.getPage(pageNo);
      if (cancelled || mySession !== session) {
        try { page.cleanup(); } catch (_) {}
        return;
      }
      const content = await page.getTextContent();
      text = itemsToText(content && content.items);
      chars = text.length;
      try { page.cleanup(); } catch (_) {}
    } catch (e) {
      pageError = errorMessage(e);
      text = '';
      chars = 0;
    }

    if (cancelled || mySession !== session) return;

    const msg = { type: 'page', page: pageNo, text, chars };
    if (pageError) msg.error = pageError;
    post(msg);
    post({ type: 'progress', done: pageNo, total });

    // 给主线程处理 pause/resume/cancel 的机会
    await yieldToLoop();
  }

  if (!cancelled && mySession === session) post({ type: 'done' });
}

self.onmessage = async (ev) => {
  const data = ev.data || {};
  const type = data.type;

  if (type === 'open') {
    // 新任务：让旧循环退出并销毁旧文档
    session++;
    const mySession = session;
    cancelled = false;
    paused = false;

    if (pdfDoc) {
      const old = pdfDoc;
      pdfDoc = null;
      try { old.destroy(); } catch (_) {}
    }

    if (!data.buf) {
      post({ type: 'error', message: '缺少 PDF 数据（buf）' });
      return;
    }

    let doc;
    try {
      doc = await pdfjsLib.getDocument({ data: data.buf }).promise;
    } catch (e) {
      if (mySession === session) post({ type: 'error', message: errorMessage(e) });
      return;
    }

    if (mySession !== session) {
      try { doc.destroy(); } catch (_) {}
      return;
    }

    pdfDoc = doc;
    post({ type: 'meta', pageCount: doc.numPages });
    running = true;
    try {
      await processDocument(doc, mySession);
    } catch (e) {
      if (mySession === session) post({ type: 'error', message: errorMessage(e) });
    } finally {
      if (mySession === session) {
        running = false;
        const d = pdfDoc;
        pdfDoc = null;
        try { d && d.destroy(); } catch (_) {}
      }
    }
    return;
  }

  if (type === 'pause') {
    paused = true;
    return;
  }

  if (type === 'resume') {
    paused = false;
    return;
  }

  if (type === 'cancel') {
    cancelled = true;
    paused = false;
    session++;
    running = false;
    const d = pdfDoc;
    pdfDoc = null;
    if (d) { try { d.destroy(); } catch (_) {} }
    return;
  }
};

self.addEventListener('unhandledrejection', (ev) => {
  post({ type: 'error', message: 'worker 未捕获异常: ' + errorMessage(ev.reason) });
});
