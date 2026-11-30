// PDF 扫描器主线程控制器 + 单页渲染
//
// 用法：
//   const scanner = new PdfScanner(fileOrArrayBuffer);      // workerUrl 默认自动解析
//   scanner.onMeta = ({ pageCount }) => {};
//   scanner.onPage = ({ page, text, chars }) => {};
//   scanner.onProgress = ({ done, total }) => {};
//   scanner.onDone = () => {};
//   scanner.onError = (err) => {};
//   await scanner.start();   // 打开文档（收到 meta 后 resolve）
//   scanner.pause(); scanner.resume(); scanner.cancel();
//
// Worker 消息协议：
//   主线程 → worker: {type:'open', buf} | {type:'pause'} | {type:'resume'} | {type:'cancel'}
//   worker → 主线程: {type:'meta', pageCount} | {type:'page', page, text, chars}
//                    | {type:'progress', done, total} | {type:'done'} | {type:'error', message}

const DEFAULT_WORKER = new URL('../../workers/pdf-scan.worker.js', import.meta.url).href;

let pdfjsPromise = null;

/** 只 import 一次 pdf.min.mjs，并设置好 workerSrc */
function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import('../../vendor/pdfjs/pdf.min.mjs').then((lib) => {
      lib.GlobalWorkerOptions.workerSrc = new URL(
        '../../vendor/pdfjs/pdf.worker.min.mjs',
        import.meta.url
      ).href;
      return lib;
    });
  }
  return pdfjsPromise;
}

function toError(e) {
  if (e instanceof Error) return e;
  return new Error(typeof e === 'string' ? e : (e && e.message) || '未知错误');
}

function normalizeWorkerUrl(url) {
  if (!url) return DEFAULT_WORKER;
  if (/^(blob:|https?:|data:)/i.test(url)) return url;
  // 相对于当前页面解析；页面没有 baseURI 时回退到模块位置
  const base = (typeof document !== 'undefined' && document.baseURI) || import.meta.url;
  return new URL(url, base).href;
}

export class PdfScanner {
  /**
   * @param {File|Blob|ArrayBuffer} source
   * @param {{workerUrl?: string}} [options]
   */
  constructor(source, options = {}) {
    this.source = source;
    this.workerUrl = normalizeWorkerUrl(options.workerUrl);

    this.onMeta = null;
    this.onPage = null;
    this.onProgress = null;
    this.onDone = null;
    this.onError = null;

    this.pageCount = 0;
    this.worker = null;
    this.started = false;
    this.finished = false;
    this.cancelled = false;
    this.paused = false;
    this._pendingStart = null;
    this._settle = null;
  }

  async _readSource() {
    const src = this.source;
    if (src instanceof ArrayBuffer) return src.slice(0);
    if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView(src)) {
      return src.buffer.slice(src.byteOffset, src.byteOffset + src.byteLength);
    }
    if (src && typeof src.arrayBuffer === 'function') {
      const buf = await src.arrayBuffer();
      return buf.slice(0);
    }
    throw new TypeError('PdfScanner: source 必须是 File/Blob/ArrayBuffer');
  }

  /**
   * 打开文件并开始扫描。收到 meta 后 resolve；打开失败则 reject 并触发 onError。
   * @returns {Promise<{pageCount:number}>}
   */
  start() {
    if (this.started) throw new Error('PdfScanner 已经启动');
    this.started = true;
    this._pendingStart = this._start();
    return this._pendingStart;
  }

  async _start() {
    const buf = await this._readSource();

    const worker = new Worker(this.workerUrl, { type: 'module' });
    this.worker = worker;

    return new Promise((resolve, reject) => {
      let settled = false;
      this._settle = (err) => {
        if (settled) return;
        settled = true;
        this._settle = null;
        if (err) reject(err); else resolve({ pageCount: this.pageCount });
      };

      worker.onmessage = (ev) => {
        const msg = ev.data || {};
        if (this.cancelled) return;

        switch (msg.type) {
          case 'meta':
            this.pageCount = msg.pageCount || 0;
            if (typeof this.onMeta === 'function') this.onMeta({ pageCount: this.pageCount });
            this._settle && this._settle(null);
            break;
          case 'page':
            if (typeof this.onPage === 'function') {
              this.onPage({ page: msg.page, text: msg.text || '', chars: msg.chars || 0, error: msg.error });
            }
            break;
          case 'progress':
            if (typeof this.onProgress === 'function') {
              this.onProgress({ done: msg.done, total: msg.total });
            }
            break;
          case 'done':
            this.finished = true;
            this._cleanupWorker();
            if (typeof this.onDone === 'function') this.onDone();
            break;
          case 'error': {
            const err = new Error(msg.message || 'PDF 处理失败');
            this._settle && this._settle(err);
            this._cleanupWorker();
            if (typeof this.onError === 'function') this.onError(err);
            break;
          }
          default:
            break;
        }
      };

      worker.onerror = (ev) => {
        const err = new Error(ev.message || 'PDF worker 加载失败');
        this._settle && this._settle(err);
        this._cleanupWorker();
        if (typeof this.onError === 'function') this.onError(err);
      };

      worker.onmessageerror = () => {
        const err = new Error('PDF worker 消息无法解析');
        this._settle && this._settle(err);
        this._cleanupWorker();
        if (typeof this.onError === 'function') this.onError(err);
      };

      try {
        worker.postMessage({ type: 'open', buf }, [buf]);
      } catch (e) {
        const err = toError(e);
        this._settle && this._settle(err);
        this._cleanupWorker();
        if (typeof this.onError === 'function') this.onError(err);
      }
    });
  }

  pause() {
    if (!this.worker || this.finished || this.cancelled) return;
    this.paused = true;
    this.worker.postMessage({ type: 'pause' });
  }

  resume() {
    if (!this.worker || this.finished || this.cancelled) return;
    this.paused = false;
    this.worker.postMessage({ type: 'resume' });
  }

  cancel() {
    if (this.cancelled) return;
    this.cancelled = true;
    this.finished = true;
    // 若还没收到 meta，让 start() 的 Promise 结束，避免永久挂起
    this._settle && this._settle(new Error('已取消'));
    const w = this.worker;
    if (w) {
      try { w.postMessage({ type: 'cancel' }); } catch (_) {}
      // 立即终止，确保不再有 page 消息；残留内存由浏览器回收
      try { w.terminate(); } catch (_) {}
    }
    this._cleanupWorker();
  }

  _cleanupWorker() {
    if (this.worker) {
      try { this.worker.onmessage = null; this.worker.onerror = null; this.worker.onmessageerror = null; } catch (_) {}
      try { this.worker.terminate(); } catch (_) {}
      this.worker = null;
    }
  }
}

/**
 * 用同一个 pdf.min.mjs 把指定页渲染到 canvas（1-based 页码）。
 * @param {ArrayBuffer} arrayBuffer PDF 原始数据
 * @param {number} pageNo 页码，从 1 开始
 * @param {HTMLCanvasElement} canvas 目标 canvas
 * @param {{scale?: number}} [options]
 * @returns {Promise<{width:number, height:number}>} CSS 像素尺寸
 */
export async function renderPdfPage(arrayBuffer, pageNo, canvas, options = {}) {
  if (!(arrayBuffer instanceof ArrayBuffer)) {
    throw new TypeError('renderPdfPage: arrayBuffer 必须是 ArrayBuffer');
  }
  if (!canvas || typeof canvas.getContext !== 'function') {
    throw new TypeError('renderPdfPage: 需要传入 canvas');
  }
  const scale = Number(options.scale) > 0 ? Number(options.scale) : 1.5;
  const pdfjsLib = await loadPdfjs();

  // pdf.js 可能把数据转移给内部 worker，这里用副本，避免影响调用方
  const doc = await pdfjsLib.getDocument({ data: arrayBuffer.slice(0) }).promise;
  try {
    const page = await doc.getPage(pageNo);
    const viewport = page.getViewport({ scale });
    const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;

    canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
    canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
    canvas.style.width = viewport.width + 'px';
    canvas.style.height = viewport.height + 'px';

    const ctx = canvas.getContext('2d');
    const renderTask = page.render({
      canvasContext: ctx,
      viewport,
      transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null
    });
    await renderTask.promise;
    try { page.cleanup(); } catch (_) {}
    return { width: Math.round(viewport.width), height: Math.round(viewport.height) };
  } finally {
    try { await doc.destroy(); } catch (_) {}
  }
}
