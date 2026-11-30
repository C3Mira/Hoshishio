/* course/parsers.js —— 浏览器本地多格式课件解析（window.MLS.parsers）
   支持：DOCX / PPTX / MD / TXT（PDF 仍走 course/pdf.js 的 PdfScanner 逐页扫描）
   特点：
   - 零外部依赖：ZIP 用浏览器原生 DecompressionStream('deflate-raw')，XML 用 DOMParser
   - 全部在本地完成，不上传服务器
   - 解析失败给出具体原因（加密 / 损坏 / 格式不符 / 不支持）
   导出方式：只挂 window.MLS.parsers，不写 export，保证既能被经典 <script> 引入，
   也能被 upload.js 用动态 import('../course/parsers.js') 触发执行后读取 window.MLS.parsers。

   返回结构：
     parseFile(file, onProgress) -> { kind, pageCount, pages:[{n,text,title?}], title, meta }
     onProgress({ phase:'read'|'unzip'|'parse'|'done', done, total })
*/
(function () {
  'use strict';

  const MLS = window.MLS = window.MLS || {};
  const PAGE_CHARS = 2500;                 // 文本类课件每页约 2500 字
  const MAX_UNZIP_ENTRY = 96 * 1024 * 1024; // 单个解压项上限，防止压缩炸弹
  const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const A_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main';
  const SUPPORTED = ['pdf', 'docx', 'pptx', 'md', 'txt'];

  /* ---------------- 基础工具 ---------------- */

  function fail(msg, code) {
    const e = new Error(msg);
    if (code) e.code = code;
    return e;
  }

  function extOf(name) {
    const m = String(name || '').toLowerCase().match(/\.([a-z0-9]+)$/);
    return m ? m[1] : '';
  }

  function stripExt(name) {
    return String(name || '未命名课件').replace(/\.[a-z0-9]+$/i, '').trim() || '未命名课件';
  }

  function isSupported(name) {
    const ext = extOf(name);
    return ext === 'markdown' ? true : SUPPORTED.indexOf(ext) >= 0;
  }

  function countChars(pages) {
    return (pages || []).reduce((sum, p) => sum + String(p.text || '').replace(/\s/g, '').length, 0);
  }

  function progressFn(cb) {
    return function (p) {
      if (typeof cb !== 'function') return;
      try { cb(p); } catch (_) { /* 进度回调出错不影响解析 */ }
    };
  }

  async function readArrayBuffer(file) {
    if (!file) throw fail('没有拿到文件');
    if (typeof file.arrayBuffer === 'function') return await file.arrayBuffer();
    return await new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = () => reject(r.error || fail('读取文件失败'));
      r.readAsArrayBuffer(file);
    });
  }

  function asBytes(buf) {
    if (buf instanceof Uint8Array) return buf;
    if (buf instanceof ArrayBuffer) return new Uint8Array(buf);
    if (buf && ArrayBuffer.isView(buf)) return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    throw fail('内部错误：需要 ArrayBuffer 或 Uint8Array');
  }

  /* ---------------- 文本解码 ---------------- */

  function looksBinary(bytes) {
    const n = Math.min(bytes.length, 4096);
    if (!n) return false;
    let nul = 0, ctrl = 0;
    for (let i = 0; i < n; i++) {
      const b = bytes[i];
      if (b === 0) nul++;
      else if (b < 7 || (b > 13 && b < 32)) ctrl++;
    }
    return nul > n * 0.02 || ctrl > n * 0.1;
  }

  function textFileGuard(bytes) {
    // UTF-16 文本天然带 NUL，不能按二进制拦
    if (bytes.length >= 2 && ((bytes[0] === 0xFF && bytes[1] === 0xFE) || (bytes[0] === 0xFE && bytes[1] === 0xFF))) return '';
    if (bytes.length >= 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) {
      return '这份文件其实是 PDF。请直接上传原 PDF，或先转成文字再上传。';
    }
    if (bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4B) {
      return '这份文件是 Word / PPT / 压缩包，不是纯文本。请按原扩展名上传，或先导出为 .txt / .md。';
    }
    if (looksBinary(bytes)) return '这不是纯文本文件（内容像二进制）。请检查扩展名，或先转成 UTF-8 文本。';
    return '';
  }

  function decodeText(buf) {
    const bytes = asBytes(buf);
    if (!bytes.length) return '';

    // UTF-16 BOM
    if (bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) {
      try { return new TextDecoder('utf-16le').decode(bytes.subarray(2)); } catch (_) {}
    }
    if (bytes.length >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) {
      try { return new TextDecoder('utf-16be').decode(bytes.subarray(2)); } catch (_) {}
    }

    let start = 0;
    if (bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) start = 3;

    let text = '';
    try { text = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(start)); } catch (_) { text = ''; }

    // 旧版中文 TXT 常见 GBK：UTF-8 解出大量替换符时再试一次
    const bad = (text.match(/\uFFFD/g) || []).length;
    if (bad && bad >= Math.max(2, Math.floor(text.length * 0.004))) {
      try {
        const gbk = new TextDecoder('gbk', { fatal: false }).decode(bytes);
        const bad2 = (gbk.match(/\uFFFD/g) || []).length;
        if (gbk && bad2 < bad) text = gbk;
      } catch (_) {}
    }
    return text.replace(/^\uFEFF/, '');
  }

  /* ---------------- ZIP（docx / pptx） ---------------- */

  function isOle(buf) {
    const b = asBytes(buf);
    return b.length >= 8 && b[0] === 0xD0 && b[1] === 0xCF && b[2] === 0x11 && b[3] === 0xE0;
  }

  function guardZip(buf, label) {
    if (isOle(buf)) {
      throw fail('这份 ' + label.toUpperCase() + ' 被密码保护，或是旧版二进制格式。浏览器本地无法解密，请在 Office 里取消密码 / 另存为 .' + label + ' 后再上传。', 'encrypted');
    }
    const b = asBytes(buf);
    if (b.length < 22 || b[0] !== 0x50 || b[1] !== 0x4B) {
      throw fail('不是有效的 .' + label + ' 文件（缺少 ZIP 文件头）。文件可能没下载完整，或只是把扩展名改成了 .' + label + '。', 'invalid');
    }
  }

  function decodeZipName(bytes, utf8) {
    if (utf8) return decodeText(bytes);
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch (_) {}
    try {
      return new TextDecoder('gbk', { fatal: false }).decode(bytes);
    } catch (_) {
      return decodeText(bytes);
    }
  }

  async function inflateRaw(bytes) {
    if (typeof DecompressionStream === 'undefined') {
      throw fail('当前浏览器不支持本地解压（DecompressionStream）。请换最新版 Chrome / Edge / Safari 再试。', 'browser');
    }
    let ds;
    try { ds = new DecompressionStream('deflate-raw'); }
    catch (_) { throw fail('当前浏览器不支持 deflate-raw 解压，请升级浏览器后再试。', 'browser'); }
    const stream = new Blob([bytes]).stream().pipeThrough(ds);
    const ab = await new Response(stream).arrayBuffer();
    return new Uint8Array(ab);
  }

  /**
   * 读取 ZIP。返回 Map<name, Uint8Array>
   * @param {ArrayBuffer|Uint8Array} buf
   * @param {{filter?: (name:string)=>boolean, onProgress?: (p:{done:number,total:number})=>void}} [opts]
   */
  async function unzip(buf, opts) {
    opts = opts || {};
    const bytes = asBytes(buf);
    const len = bytes.byteLength;
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    if (!len || bytes[0] !== 0x50 || bytes[1] !== 0x4B) {
      if (isOle(bytes)) throw fail('文件被密码保护或为旧版二进制格式，无法在浏览器里本地解析。', 'encrypted');
      throw fail('不是有效的 ZIP / Office 文档。', 'invalid');
    }

    // 1) 从尾部找 EOCD（0x06054b50），注释最多 65535 字节
    let eocd = -1;
    const stop = Math.max(0, len - 22 - 0xFFFF);
    for (let i = len - 22; i >= stop; i--) {
      if (dv.getUint32(i, true) !== 0x06054b50) continue;
      const commentLen = dv.getUint16(i + 20, true);
      if (i + 22 + commentLen <= len) { eocd = i; break; }
    }
    if (eocd < 0) {
      throw fail('ZIP 目录缺失，文件可能没下载完整或已经损坏。', 'corrupt');
    }

    const diskNo = dv.getUint16(eocd + 4, true);
    const cdDisk = dv.getUint16(eocd + 6, true);
    const entriesDisk = dv.getUint16(eocd + 8, true);
    const entries = dv.getUint16(eocd + 10, true);
    const cdSize = dv.getUint32(eocd + 12, true);
    const cdOffset = dv.getUint32(eocd + 16, true);

    if (diskNo !== 0 || cdDisk !== 0 || entriesDisk !== entries) {
      throw fail('不支持分卷压缩的 Office 文档，请另存为单个文件后再上传。', 'zip');
    }
    if (entries === 0xFFFF || cdSize === 0xFFFFFFFF || cdOffset === 0xFFFFFFFF) {
      throw fail('这份文件使用了 ZIP64 格式（通常是超大文件），当前版本暂不支持。请先在 Office 里另存为普通 .docx / .pptx 再上传。', 'zip64');
    }
    if (!entries) throw fail('这个 Office 文档里没有任何内容。', 'empty');
    if (cdOffset + 4 > len) throw fail('ZIP 目录位置越界，文件可能已损坏。', 'corrupt');

    // 2) 遍历中央目录，记录条目
    const items = [];
    let p = cdOffset;
    for (let i = 0; i < entries; i++) {
      if (p + 46 > len || dv.getUint32(p, true) !== 0x02014b50) {
        throw fail('ZIP 目录损坏（第 ' + (i + 1) + ' 项读不出来）。', 'corrupt');
      }
      const flags = dv.getUint16(p + 8, true);
      const method = dv.getUint16(p + 10, true);
      const compSize = dv.getUint32(p + 20, true);
      const uncompSize = dv.getUint32(p + 24, true);
      const nameLen = dv.getUint16(p + 28, true);
      const extraLen = dv.getUint16(p + 30, true);
      const commentLen = dv.getUint16(p + 32, true);
      const localOffset = dv.getUint32(p + 42, true);
      if (p + 46 + nameLen > len) throw fail('ZIP 目录损坏（文件名越界）。', 'corrupt');
      // OPC 规定用 /，但个别 Windows 打包工具会写 \，统一一下
      const name = decodeZipName(bytes.subarray(p + 46, p + 46 + nameLen), !!(flags & 0x0800)).replace(/\\/g, '/');
      p += 46 + nameLen + extraLen + commentLen;

      if (flags & 0x0001) {
        throw fail('这个 Office 文档被密码保护（ZIP 加密），浏览器本地无法读取。请取消密码后再上传。', 'encrypted');
      }
      if (method !== 0 && method !== 8) {
        throw fail('ZIP 使用了不支持的压缩方式（method ' + method + '），无法本地解析。', 'zip');
      }
      if (compSize === 0xFFFFFFFF || uncompSize === 0xFFFFFFFF || localOffset === 0xFFFFFFFF) {
        throw fail('这份文件使用了 ZIP64 条目，当前版本暂不支持。请另存为标准格式后再上传。', 'zip64');
      }
      items.push({ name, method, compSize, uncompSize, localOffset });
    }

    // 3) 按需解压（只要 XML / 属性文件，图片等大块直接跳过）
    const filter = typeof opts.filter === 'function' ? opts.filter : null;
    const report = typeof opts.onProgress === 'function' ? opts.onProgress : null;
    const out = new Map();
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (!filter || filter(it.name)) {
        const off = it.localOffset;
        if (off + 30 > len || dv.getUint32(off, true) !== 0x04034b50) {
          throw fail('ZIP 本地文件头损坏：' + it.name, 'corrupt');
        }
        const lNameLen = dv.getUint16(off + 26, true);
        const lExtraLen = dv.getUint16(off + 28, true);
        const dataStart = off + 30 + lNameLen + lExtraLen;
        if (dataStart + it.compSize > len) {
          throw fail('ZIP 数据越界，文件可能没下载完整：' + it.name, 'corrupt');
        }
        if (it.uncompSize > MAX_UNZIP_ENTRY) {
          throw fail('文档内 ' + it.name + ' 解压后超过 96MB，浏览器里处理会不稳定。请精简后再上传。', 'too-large');
        }
        const raw = bytes.subarray(dataStart, dataStart + it.compSize);
        let data;
        if (it.method === 0) data = bytes.slice(dataStart, dataStart + it.compSize);
        else data = await inflateRaw(raw);
        if (it.uncompSize && data.byteLength !== it.uncompSize) {
          throw fail('解压后大小不符（' + it.name + '），文件可能已损坏。', 'corrupt');
        }
        out.set(it.name, data);
      }
      if (report) report({ done: i + 1, total: items.length });
      // 每个条目让出一次事件循环，大文档也不至于把界面卡死
      if (i % 8 === 7) await new Promise(r => setTimeout(r, 0));
    }
    return out;
  }

  /* ---------------- XML ---------------- */

  function parseXml(text, label) {
    if (typeof DOMParser === 'undefined') {
      throw fail('当前环境没有 DOMParser，无法解析 Office XML。', 'browser');
    }
    let doc;
    try { doc = new DOMParser().parseFromString(String(text || ''), 'application/xml'); }
    catch (_) { throw fail((label || 'XML') + ' 解析失败：文件可能已损坏。', 'xml'); }
    const errs = doc ? byNSAll(doc, 'parsererror', null) : [];
    if (errs.length || (doc && doc.documentElement && doc.documentElement.localName === 'parsererror')) {
      throw fail((label || 'XML') + ' 解析失败：内容不是合法 XML，文件可能已损坏。', 'xml');
    }
    return doc;
  }

  function byNSAll(root, local, ns) {
    if (!root) return [];
    let arr = null;
    if (ns && root.getElementsByTagNameNS) {
      try { arr = root.getElementsByTagNameNS(ns, local); } catch (_) { arr = null; }
    }
    if (arr && arr.length) return Array.prototype.slice.call(arr);
    const all = root.getElementsByTagName ? root.getElementsByTagName('*') : [];
    const out = [];
    for (let i = 0; i < all.length; i++) {
      if (all[i].localName === local) out.push(all[i]);
    }
    return out;
  }

  function byNS(root, local, ns) {
    return byNSAll(root, local, ns)[0] || null;
  }

  function attrW(el, name) {
    if (!el || !el.getAttribute) return '';
    return el.getAttributeNS(W_NS, name) || el.getAttribute('w:' + name) || el.getAttribute(name) || '';
  }

  function firstTextByLocal(root, local) {
    if (!root) return '';
    const list = byNSAll(root, local, null);
    for (let i = 0; i < list.length; i++) {
      const t = String(list[i].textContent || '').trim();
      if (t) return t;
    }
    return '';
  }

  /* ---------------- 分页 / 分节 ---------------- */

  function findCut(s, limit) {
    const min = Math.floor(limit * 0.6);
    for (let i = limit - 1; i >= min; i--) {
      if (/[。！？；.!?;\n]/.test(s[i])) return i + 1;
    }
    for (let i = limit - 1; i >= min; i--) {
      if (/\s/.test(s[i])) return i + 1;
    }
    return limit;
  }

  function splitBySize(text, size) {
    const limit = Math.max(300, Number(size) || PAGE_CHARS);
    const norm = String(text || '').replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    if (!norm) return [];
    if (norm.length <= limit) return [norm];

    const out = [];
    let buf = '';
    const flush = () => { if (buf.trim()) out.push(buf.trim()); buf = ''; };
    const paras = norm.split(/\n{2,}/);

    paras.forEach(para => {
      const t = para.replace(/\s+$/, '');
      if (!t.trim()) return;
      if (t.length > limit) {
        // 把已经攒下的小段（常见是章节标题）并进这一大段一起切，
        // 否则标题会单独占一页，既浪费页码也浪费一次抽取。
        let rest = (buf ? buf + '\n\n' : '') + t;
        buf = '';
        while (rest.length > limit) {
          const cut = findCut(rest, limit);
          const head = rest.slice(0, cut).trim();
          if (head) out.push(head);
          rest = rest.slice(cut).replace(/^\s+/, '');
        }
        buf = rest;
        return;
      }
      if (buf && buf.length + 2 + t.length > limit) flush();
      buf += (buf ? '\n\n' : '') + t;
    });
    flush();
    return out.length ? out : [norm];
  }

  // blocks: {type:'p'|'row', text, level?}
  function sectionsFromBlocks(blocks) {
    const sections = [];
    let cur = { title: '', lines: [] };

    const close = () => {
      if (cur.lines.some(l => String(l || '').trim())) sections.push(cur);
      cur = { title: '', lines: [] };
    };

    (blocks || []).forEach(b => {
      const text = String(b.text == null ? '' : b.text);
      if (b.type === 'p' && b.level > 0 && text.trim()) {
        close();
        cur = { title: text.trim(), lines: [text] };
        return;
      }
      if (b.type === 'p') {
        const last = cur.lines.length ? cur.lines[cur.lines.length - 1] : '';
        if (text.trim() || (last && String(last).trim())) cur.lines.push(text);
        return;
      }
      cur.lines.push(text);
    });
    close();
    return sections;
  }

  // 只有标题、几乎没有正文的小节（常见于 H1 文档标题接 H2 章节）并到下一节，
  // 避免出现只有几个字的页，白花一次 AI 抽取。
  function compactSections(sections) {
    const out = [];
    let pending = [];
    (sections || []).forEach(sec => {
      const body = sec.lines.slice(sec.title ? 1 : 0).join('').replace(/\s/g, '');
      if (sec.title && body.length === 0) {
        pending = pending.concat(sec.lines);
        return;
      }
      if (pending.length) {
        sec.lines = pending.concat(sec.lines);
        pending = [];
      }
      out.push(sec);
    });
    if (pending.length) {
      if (out.length) out[out.length - 1].lines = out[out.length - 1].lines.concat(pending);
      else out.push({ title: '', lines: pending });
    }
    return out;
  }

  function pagesFromSections(sections, size) {
    const pages = [];
    (compactSections(sections) || []).forEach(sec => {
      const text = sec.lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
      if (!text) return;
      const parts = splitBySize(text, size);
      parts.forEach((part, i) => {
        const page = { n: pages.length + 1, text: part };
        if (sec.title) {
          page.title = sec.title;
          if (parts.length > 1) { page.part = i + 1; page.parts = parts.length; }
        }
        pages.push(page);
      });
    });
    return pages;
  }

  const GENERIC_TITLE = /^(microsoft\s*word\s*(文档|document)?|word\s*文档|powerpoint\s*(演示文稿|presentation)?|演示文稿\s*\d*|幻灯片\s*\d*|文档\s*\d*|无标题|未命名|untitled|presentation\s*\d*|document\s*\d*)$/i;

  function cleanTitle(raw, fileName) {
    const base = stripExt(fileName || '课件');
    const t = String(raw || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!t || GENERIC_TITLE.test(t)) return base;
    return t;
  }

  function coreInfo(files) {
    const info = {};
    const xml = files.get('docProps/core.xml');
    if (!xml) return info;
    try {
      const doc = parseXml(decodeText(xml), '文档属性');
      info.title = firstTextByLocal(doc, 'title');
      info.author = firstTextByLocal(doc, 'creator');
      info.modifiedBy = firstTextByLocal(doc, 'lastModifiedBy');
      info.created = firstTextByLocal(doc, 'created');
      info.modified = firstTextByLocal(doc, 'modified');
    } catch (_) { /* 属性文件坏了不影响正文解析 */ }
    return info;
  }

  /* ---------------- DOCX ---------------- */

  function docxParagraphText(p) {
    let out = '';
    const walk = node => {
      const kids = node.childNodes;
      for (let i = 0; i < kids.length; i++) {
        const c = kids[i];
        if (!c || c.nodeType !== 1) continue;
        const ln = c.localName;
        if (ln === 'del' || ln === 'delText') continue;   // 修订里删掉的内容不要
        if (ln === 'instrText' || ln === 'fldChar') continue; // 域代码（页码、超链接指令）不是正文
        if (ln === 't') { out += c.textContent || ''; continue; }
        if (ln === 'tab') { out += '\t'; continue; }
        if (ln === 'br' || ln === 'cr') { out += '\n'; continue; }
        if (ln === 'noBreakHyphen') { out += '-'; continue; }
        if (ln === 'softHyphen') continue;
        if (ln === 'pPr' || ln === 'rPr') continue;
        walk(c);
      }
    };
    walk(p);
    return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');
  }

  function docxStyleMap(files) {
    const map = Object.create(null);
    const xml = files.get('word/styles.xml');
    if (!xml) return map;
    let doc;
    try { doc = parseXml(decodeText(xml), 'Word 样式表'); } catch (_) { return map; }
    const styles = byNSAll(doc, 'style', W_NS);
    styles.forEach(style => {
      const id = attrW(style, 'styleId');
      if (!id) return;
      let level = 0;
      const nameEl = byNS(style, 'name', W_NS);
      const nameVal = attrW(nameEl, 'val');
      let m = /^heading\s*([1-3])$/i.exec(nameVal) || /^标题\s*([1-3])$/.exec(nameVal);
      if (m) level = Number(m[1]);
      if (!level) {
        const ol = byNS(style, 'outlineLvl', W_NS);
        if (ol) {
          const v = Number(attrW(ol, 'val'));
          if (isFinite(v) && v >= 0 && v <= 2) level = v + 1;
        }
      }
      if (level) map[id] = level;
    });
    return map;
  }

  function docxParagraphInfo(p, styleMap) {
    let level = 0;
    const pPr = byNS(p, 'pPr', W_NS);
    if (pPr) {
      const ol = byNS(pPr, 'outlineLvl', W_NS);
      if (ol) {
        const v = Number(attrW(ol, 'val'));
        if (isFinite(v) && v >= 0 && v <= 2) level = v + 1;
      }
      const ps = byNS(pPr, 'pStyle', W_NS);
      if (ps) {
        const id = attrW(ps, 'val');
        if (id && styleMap[id]) level = styleMap[id];
        if (!level) {
          const m = /^(?:heading|标题)\s*([1-3])$/i.exec(id);
          if (m) level = Number(m[1]);
        }
      }
    }
    return { type: 'p', text: docxParagraphText(p), level };
  }

  function nearestTable(el) {
    let p = el && el.parentNode;
    while (p && p.nodeType === 1) {
      if (p.localName === 'tbl') return p;
      p = p.parentNode;
    }
    return null;
  }

  function docxTableRows(tbl) {
    const rows = [];
    byNSAll(tbl, 'tr', W_NS).forEach(tr => {
      if (nearestTable(tr) !== tbl) return;
      const cells = [];
      byNSAll(tr, 'tc', W_NS).forEach(tc => {
        if (nearestTable(tc) !== tbl) return;
        const parts = byNSAll(tc, 'p', W_NS)
          .filter(p => nearestTable(p) === tbl)   // 嵌套表格的文字由它自己的表格处理
          .map(p => docxParagraphText(p).trim()).filter(Boolean);
        cells.push(parts.join(' '));
      });
      const line = cells.join(' | ').replace(/\s+/g, ' ').trim();
      if (line && line.replace(/[\s|]/g, '')) rows.push(line);
    });
    return rows;
  }

  function docxBlocks(body, styleMap) {
    const blocks = [];
    const walk = node => {
      const kids = node.children || [];
      for (let i = 0; i < kids.length; i++) {
        const c = kids[i];
        const ln = c.localName;
        if (ln === 'p') blocks.push(docxParagraphInfo(c, styleMap));
        else if (ln === 'tbl') {
          docxTableRows(c).forEach(line => blocks.push({ type: 'row', text: line }));
        } else if (ln === 'sdt') {
          const content = byNS(c, 'sdtContent', W_NS);
          if (content) walk(content);
        } else if (ln === 'customXml' || ln === 'ins') {
          walk(c);
        }
      }
    };
    walk(body);
    return blocks;
  }

  async function parseDocx(buf, fileName, progress) {
    guardZip(buf, 'docx');
    progress({ phase: 'unzip', done: 0, total: 1 });
    const files = await unzip(buf, {
      filter: n => n === 'word/document.xml' || n === 'word/styles.xml' ||
        n === 'docProps/core.xml' || n === '[Content_Types].xml',
      onProgress: p => progress({ phase: 'unzip', done: p.done, total: p.total })
    });

    const docXml = files.get('word/document.xml');
    if (!docXml) {
      const ct = files.has('[Content_Types].xml') ? decodeText(files.get('[Content_Types].xml')) : '';
      if (/spreadsheetml/i.test(ct)) throw fail('这份文件其实是 Excel 表格（.xlsx），不是 Word 文档。', 'format');
      if (/presentationml/i.test(ct)) throw fail('这份文件其实是 PowerPoint 演示文稿（.pptx），请直接上传 .pptx。', 'format');
      throw fail('不是有效的 Word 文档：缺少 word/document.xml。旧版 .doc 请先在 Word 里另存为 .docx。', 'format');
    }

    progress({ phase: 'parse', done: 0, total: 1 });
    const doc = parseXml(decodeText(docXml), 'Word 正文');
    const styleMap = docxStyleMap(files);
    const body = byNS(doc, 'body', W_NS) || doc.documentElement;
    const blocks = docxBlocks(body, styleMap);
    const headingCount = blocks.filter(b => b.type === 'p' && b.level > 0 && String(b.text || '').trim()).length;
    const sections = sectionsFromBlocks(blocks);
    const pages = pagesFromSections(sections, PAGE_CHARS);
    const chars = countChars(pages);
    progress({ phase: 'parse', done: 1, total: 1 });

    if (!pages.length || chars < 30) {
      throw fail('这份 Word 里几乎没有可读文字。如果内容都在图片或扫描页里，需要先做 OCR；这一版还不支持 OCR。', 'empty');
    }

    const info = coreInfo(files);
    return {
      kind: 'docx',
      pageCount: pages.length,
      pages,
      title: cleanTitle(info.title, fileName),
      meta: {
        format: 'docx', chars, headings: headingCount,
        author: info.author || '', created: info.created || '', modified: info.modified || '',
        fileName
      }
    };
  }

  /* ---------------- PPTX ---------------- */

  function pptxText(xmlText, label) {
    const doc = parseXml(xmlText, label);
    const paras = byNSAll(doc, 'p', A_NS);
    const lines = [];
    paras.forEach(p => {
      let line = '';
      const walk = node => {
        const kids = node.children || [];
        for (let i = 0; i < kids.length; i++) {
          const c = kids[i];
          const ln = c.localName;
          if (ln === 't') line += c.textContent || '';
          else if (ln === 'br') line += '\n';
          else if (ln === 'tab') line += '\t';
          else if (ln === 'fld') {
            const ty = c.getAttribute('type') || '';
            if (/slidenum/i.test(ty)) continue;   // 页码字段没有知识价值
            walk(c);
          } else walk(c);
        }
      };
      walk(p);
      const t = line.replace(/[ \t]+\n/g, '\n').trim();
      if (t) lines.push(t);
    });
    return lines.join('\n').replace(/\n{3,}/g, '\n\n');
  }

  async function parsePptx(buf, fileName, progress) {
    guardZip(buf, 'pptx');
    progress({ phase: 'unzip', done: 0, total: 1 });
    const files = await unzip(buf, {
      filter: n => /^ppt\/slides\/slide\d+\.xml$/.test(n) ||
        /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(n) ||
        n === 'docProps/core.xml' || n === '[Content_Types].xml',
      onProgress: p => progress({ phase: 'unzip', done: p.done, total: p.total })
    });

    const slides = [];
    const notes = Object.create(null);
    files.forEach((_, name) => {
      let m = /^ppt\/slides\/slide(\d+)\.xml$/.exec(name);
      if (m) { slides.push({ num: Number(m[1]), name }); return; }
      m = /^ppt\/notesSlides\/notesSlide(\d+)\.xml$/.exec(name);
      if (m) notes[Number(m[1])] = name;
    });
    slides.sort((a, b) => a.num - b.num);

    if (!slides.length) {
      const ct = files.has('[Content_Types].xml') ? decodeText(files.get('[Content_Types].xml')) : '';
      if (/wordprocessingml/i.test(ct)) throw fail('这份文件其实是 Word 文档（.docx），请直接上传 .docx。', 'format');
      if (/spreadsheetml/i.test(ct)) throw fail('这份文件其实是 Excel 表格（.xlsx），不是 PowerPoint。', 'format');
      throw fail('没有在 PPT 里找到幻灯片（ppt/slides/slideN.xml）。文件可能已损坏，或是旧版 .ppt 改的扩展名。', 'format');
    }

    const pages = [];
    let chars = 0;
    let hasNotes = false;
    for (let i = 0; i < slides.length; i++) {
      const s = slides[i];
      const slideText = pptxText(decodeText(files.get(s.name)), '第 ' + s.num + ' 张幻灯片');
      let text = slideText;
      const noteName = notes[s.num];
      if (noteName) {
        const noteText = pptxText(decodeText(files.get(noteName)), '第 ' + s.num + ' 张备注');
        if (noteText) {
          text += (text ? '\n\n' : '') + '【演讲者备注】\n' + noteText;
          hasNotes = true;
        }
      }
      const firstLine = slideText.split('\n').map(x => x.trim()).filter(Boolean)[0] || '';
      const page = { n: pages.length + 1, text, slide: s.num };
      if (firstLine) page.title = firstLine.slice(0, 80);
      pages.push(page);
      chars += text.replace(/\s/g, '').length;
      progress({ phase: 'parse', done: i + 1, total: slides.length });
      if (i % 6 === 5) await new Promise(r => setTimeout(r, 0));
    }

    if (!pages.length || chars < 20) {
      throw fail('这份 PPT 里几乎没有可读文字（可能每页都是图片）。这一版还不能对图片做 OCR，建议换一份带文字的课件。', 'empty');
    }

    const info = coreInfo(files);
    return {
      kind: 'pptx',
      pageCount: pages.length,
      pages,
      title: cleanTitle(info.title, fileName),
      meta: {
        format: 'pptx', chars, slides: slides.length, hasNotes,
        author: info.author || '', created: info.created || '',
        fileName
      }
    };
  }

  /* ---------------- Markdown ---------------- */

  async function parseMd(buf, fileName, progress) {
    progress({ phase: 'parse', done: 0, total: 1 });
    const bytes = asBytes(buf);
    const bad = textFileGuard(bytes);
    if (bad) throw fail(bad, 'format');
    const raw = decodeText(bytes).replace(/\r\n?/g, '\n');
    if (!raw.trim()) throw fail('这份 Markdown 是空的。', 'empty');

    const lines = raw.split('\n');
    const sections = [];
    let cur = { title: '', level: 0, lines: [] };
    let inFence = false;
    let firstH1 = '';

    const close = () => {
      if (cur.lines.some(l => String(l || '').trim())) sections.push(cur);
    };

    lines.forEach(line => {
      if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; cur.lines.push(line); return; }
      const m = !inFence && /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
      if (m) {
        close();
        const title = m[2].trim();
        if (!firstH1 && m[1].length === 1) firstH1 = title;
        cur = { title, level: m[1].length, lines: [line] };
        return;
      }
      cur.lines.push(line);
    });
    close();

    const headingCount = sections.filter(s => s.title).length;
    const pages = pagesFromSections(sections, PAGE_CHARS);
    const chars = countChars(pages);
    progress({ phase: 'parse', done: 1, total: 1 });

    if (!pages.length || chars < 10) throw fail('这份 Markdown 里没有可读正文。', 'empty');
    return {
      kind: 'md',
      pageCount: pages.length,
      pages,
      title: cleanTitle(firstH1, fileName),
      meta: { format: 'md', chars, headings: headingCount, fileName }
    };
  }

  /* ---------------- TXT ---------------- */

  async function parseTxt(buf, fileName, progress) {
    progress({ phase: 'parse', done: 0, total: 1 });
    const bytes = asBytes(buf);
    const bad = textFileGuard(bytes);
    if (bad) throw fail(bad, 'format');
    const text = decodeText(bytes).replace(/\r\n?/g, '\n').trim();
    if (!text) throw fail('这个文本文件是空的。', 'empty');
    const parts = splitBySize(text, PAGE_CHARS);
    const pages = parts.map((t, i) => ({ n: i + 1, text: t }));
    progress({ phase: 'parse', done: 1, total: 1 });
    return {
      kind: 'txt',
      pageCount: pages.length,
      pages,
      title: stripExt(fileName),
      meta: { format: 'txt', chars: countChars(pages), fileName }
    };
  }

  /* ---------------- 对外入口 ---------------- */

  function unsupportedMessage(ext) {
    if (ext === 'doc' || ext === 'ppt' || ext === 'xls') {
      return '旧版 .' + ext + ' 格式无法在浏览器本地解析，请在 Office 里另存为 .' +
        (ext === 'doc' ? 'docx' : ext === 'ppt' ? 'pptx' : 'xlsx') + ' 后再上传。';
    }
    if (ext === 'zip') return '请先解压，再单独上传里面的 DOCX / PPTX / MD / TXT 文件。';
    return '不支持的文件格式' + (ext ? '「.' + ext + '」' : '') + '。目前支持：PDF、Word（.docx）、PowerPoint（.pptx）、Markdown（.md）、纯文本（.txt）。';
  }

  /**
   * 解析单个课件文件
   * @param {File|Blob} file
   * @param {(p:{phase:string,done:number,total:number})=>void} [onProgress]
   */
  async function parseFile(file, onProgress) {
    const progress = progressFn(onProgress);
    if (!file) throw fail('没有拿到文件。');
    const name = file.name || '未命名课件';
    const ext0 = extOf(name);
    const ext = ext0 === 'markdown' ? 'md' : ext0;

    progress({ phase: 'read', done: 0, total: 1 });
    if (ext === 'pdf') {
      progress({ phase: 'read', done: 1, total: 1 });
      return {
        kind: 'pdf',
        pageCount: 0,
        pages: [],
        title: stripExt(name),
        meta: { format: 'pdf', delegated: true, fileName: name, size: file.size || 0 }
      };
    }
    if (SUPPORTED.indexOf(ext) < 0) throw fail(unsupportedMessage(ext0), 'unsupported');

    const buf = await readArrayBuffer(file);
    progress({ phase: 'read', done: 1, total: 1 });

    let result;
    if (ext === 'docx') result = await parseDocx(buf, name, progress);
    else if (ext === 'pptx') result = await parsePptx(buf, name, progress);
    else if (ext === 'md') result = await parseMd(buf, name, progress);
    else result = await parseTxt(buf, name, progress);

    progress({ phase: 'done', done: 1, total: 1 });
    return result;
  }

  MLS.parsers = {
    version: 1,
    SUPPORTED,
    PAGE_CHARS,
    extOf,
    isSupported,
    parseFile,
    unzip,
    // 供调试 / 其他模块复用；不影响主流程
    _internal: { splitBySize, decodeText, sectionsFromBlocks, pagesFromSections }
  };
})();
