/* core/tex.js —— KaTeX 封装（window.MLS.tex）
   - tex(s, display)：清洗 → 长公式折行 → 渲染
   - rich(s)：把 $…$ / $$…$$ / \(…\) / \[…\] 转成 HTML（其余文本原样，允许调用方带标签）
   - richSafe(s)：同上，但其余文本做 HTML 转义（内容字段用这个）
   - fitFormulas(root)：兜底缩放，缩不动才允许横向滑动
   - latexToProse(s)：把"整段中文写进数学模式"的内容还原成段落
   渲染失败时不出现刺眼红字，而是优雅降级 + 「让汐修正」按钮。 */
(function () {
  const MLS = window.MLS = window.MLS || {};
  const esc = MLS.util.esc;
  const L = () => MLS.latex;

  // 公式里裸写中文会让 KaTeX 报警（而且排版难看）：把 \text{} 之外的中文连续段包起来
  function protectCjk(src) {
    const s0 = String(src);
    if (!/[　-鿿＀-￯]/.test(s0)) return s0;
    let out = '', i = 0;
    while (i < s0.length) {
      const m = /^\\text\{/.exec(s0.slice(i));
      if (m) {
        let depth = 0, j = i + m[0].length - 1;
        for (; j < s0.length; j++) {
          if (s0[j] === '{') depth++;
          else if (s0[j] === '}') { depth--; if (!depth) break; }
        }
        out += s0.slice(i, j + 1); i = j + 1; continue;
      }
      if (/[　-鿿＀-￯]/.test(s0[i])) {
        let run = '';
        while (i < s0.length && /[　-鿿＀-￯]/.test(s0[i])) run += s0[i++];
        out += '\\text{' + run + '}';
        continue;
      }
      out += s0[i++];
    }
    return out;
  }

  function badHtml(raw, msg) {
    const safe = esc(String(raw == null ? '' : raw));
    return '<span class="tex-bad" data-tex="' + esc(String(raw || '')) + '" title="' + esc(msg || '公式解析失败') + '">' +
      '<code>' + safe + '</code>' +
      '<button type="button" class="tex-fix" data-tex="' + esc(String(raw || '')) + '">✨ 让汐修正</button></span>';
  }

  function tex(s, display, opts) {
    const Lx = L();
    let src = String(s == null ? '' : s);
    if (!src.trim()) return '';
    try {
      src = Lx ? Lx.clean(src) : src;
      if (display && Lx && !(opts && opts.noAlign)) src = Lx.autoAlign(src);
      src = protectCjk(src);
      const html = katex.renderToString(src, {
        displayMode: !!display,
        throwOnError: false,
        strict: 'ignore',
        trust: false,
        maxSize: 30,
        errorColor: 'inherit'
      });
      if (/katex-error/.test(html)) return badHtml(String(s), '公式里有 KaTeX 不认识的写法');
      return html;
    } catch (e) {
      return badHtml(String(s), e.message || '公式解析失败');
    }
  }

  // 正文里没包 $ 的数学片段兜底（e^{rt}、u_{n+1}/u_n、\sum…、lim f(x)=0）
  const AM_ATOM = String.raw`(?:\\[A-Za-z]+(?:\{(?:[^{}]|\{[^{}]*\})*\})*|\\[ ,;:!{}|]|[A-Za-z0-9′'∞π]|[()\[\]|+\-−*/=.,!≤≥≠≈⇒⇔]|[\^_]\{(?:[^{}]|\{[^{}]*\})*\}|[\^_][A-Za-z0-9]|[²³⁺⁻→])`;
  const AM_RE = new RegExp('(?:' + AM_ATOM + '\\s?)+', 'g');
  const AM_NEED = /[\^_]\{|\\[A-Za-z]{2,}|[A-Za-z0-9)}]\^[A-Za-z0-9]|[A-Za-z]_[A-Za-z0-9]|\b(?:lim|sin|cos|tan|cot|ln|log|exp|arcsin|arccos|arctan)\s*[A-Za-z(0-9]|(?=[\s\S]*[A-Za-z])[A-Za-z0-9)(+\-]*\/[A-Za-z0-9)(+\-]/;
  const AM_FN = /(?<![\\A-Za-z_^])(arcsin|arccos|arctan|sin|cos|tan|cot|ln|log|lim|exp)(?![A-Za-z])/g;
  function amNormalize(core) {
    return core
      .replace(/−/g, '-').replace(/′/g, "'").replace(/→/g, '\\to ').replace(/∞/g, '\\infty ').replace(/π/g, '\\pi ')
      .replace(/²/g, '^{2}').replace(/³/g, '^{3}').replace(/⁺/g, '^{+}').replace(/⁻/g, '^{-}')
      .replace(/≤/g, '\\le ').replace(/≥/g, '\\ge ').replace(/≠/g, '\\ne ').replace(/≈/g, '\\approx ')
      .replace(/⇒/g, '\\Rightarrow ').replace(/⇔/g, '\\iff ')
      .replace(/(?<![\\A-Za-z])(max|min)(?![A-Za-z])/g, (m, f, off, s) => (/[_^]$/.test(s.slice(0, off)) ? '\\mathrm{' + f + '}' : '\\' + f + ' '))
      .replace(AM_FN, '\\$1 ');
  }
  function autoMathText(seg, outEsc) {
    let out = '', last = 0, m;
    AM_RE.lastIndex = 0;
    while ((m = AM_RE.exec(seg))) {
      const raw = m[0];
      if (!AM_NEED.test(raw)) continue;
      const core = raw.replace(/^[\s,.!]+|[\s,.!]+$/g, '');
      if (!core || /[\u3000-\u9fff\uff00-\uffef]/.test(core.replace(/\\text\{[^}]*\}/g, ''))) continue;
      const start = m.index + raw.indexOf(core);
      out += outEsc(seg.slice(last, start)) + tex(amNormalize(core), false);
      last = start + core.length;
    }
    return out + outEsc(seg.slice(last));
  }
  function autoMath(seg, outEsc, off) {
    if (!seg) return '';
    if (off || !AM_NEED.test(seg)) return outEsc(seg);
    return seg.split(/(<[^<>]*>)/).map((p, i) => (i % 2 ? outEsc(p) : autoMathText(p, outEsc))).join('');
  }
  function mathSplit(str, outEsc) {
    const off = str.indexOf('class="katex') >= 0;
    const re = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\((.+?)\\\)|\$([^$\n]+)\$/g;
    let out = '', i = 0, m;
    while ((m = re.exec(str))) {
      out += autoMath(str.slice(i, m.index), outEsc, off);
      const body = m[1] != null ? m[1] : m[2] != null ? m[2] : m[3] != null ? m[3] : m[4];
      out += tex(body, m[1] != null || m[2] != null);
      i = m.index + m[0].length;
    }
    return out + autoMath(str.slice(i), outEsc, off);
  }
  /* rich() 允许课程内容带少量排版标签（粗体、段落、列表等），但这些内容
     可能来自 AI / 上传课件 / 同学分享的备份，不能把任意 HTML 直接塞进页面。
     这里用白名单净化非公式片段，公式本身仍由 KaTeX 安全渲染。 */
  const RICH_ALLOW = new Set(['A', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'SMALL', 'MARK',
    'BR', 'P', 'DIV', 'SPAN', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'HR', 'CODE', 'PRE',
    'SUP', 'SUB', 'DEL', 'INS', 'DETAILS', 'SUMMARY', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TH', 'TD']);
  const RICH_DROP = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'LINK', 'META',
    'SVG', 'MATH', 'IMG', 'VIDEO', 'AUDIO', 'SOURCE', 'FORM', 'INPUT', 'BUTTON', 'TEXTAREA', 'SELECT', 'OPTION']);
  function sanitizeRichHtml(src) {
    if (typeof document === 'undefined' || !document.createElement) return esc(String(src == null ? '' : src));
    const tpl = document.createElement('template');
    tpl.innerHTML = String(src == null ? '' : src);
    const allowedHref = v => /^(https?:|mailto:|#|\/(?!\/))/i.test(String(v || '').trim());
    const clean = parent => {
      for (const node of Array.from(parent.childNodes)) {
        if (node.nodeType === 8) { node.remove(); continue; }
        if (node.nodeType !== 1) continue;
        const tag = node.tagName.toUpperCase();
        if (RICH_DROP.has(tag)) { node.remove(); continue; }
        if (!RICH_ALLOW.has(tag)) {
          const kids = Array.from(node.childNodes);
          node.replaceWith(...kids);
          clean(parent);
          return;
        }
        for (const attr of Array.from(node.attributes)) {
          const name = attr.name.toLowerCase();
          if (name === 'class') continue;
          if (tag === 'A' && name === 'href' && allowedHref(attr.value)) continue;
          if (tag === 'A' && name === 'target' && String(attr.value).toLowerCase() === '_blank') continue;
          node.removeAttribute(attr.name);
        }
        if (tag === 'A' && node.getAttribute('target') === '_blank') {
          node.setAttribute('rel', 'noopener noreferrer');
        }
        clean(node);
      }
    };
    clean(tpl.content);
    return tpl.innerHTML;
  }
  const rich = s => (s == null || s === '' ? '' : mathSplit(sanitizeRichHtml(String(s)), x => x));
  const richSafe = s => (s == null ? '' : mathSplit(String(s), esc));

  const TEX_PLAIN = {
    '\\lambda': 'λ', '\\mu': 'μ', '\\sigma': 'σ', '\\Phi': 'Φ', '\\varphi': 'φ', '\\pi': 'π',
    '\\theta': 'θ', '\\alpha': 'α', '\\beta': 'β', '\\gamma': 'γ', '\\eta': 'η', '\\xi': 'ξ',
    '\\varepsilon': 'ε', '\\delta': 'δ', '\\rho': 'ρ', '\\tau': 'τ', '\\omega': 'ω', '\\Delta': 'Δ',
    '\\le': '≤', '\\ge': '≥', '\\ne': '≠', '\\approx': '≈', '\\to': '→', '\\infty': '∞',
    '\\cdot': '·', '\\times': '×', '\\pm': '±', '\\sum': 'Σ', '\\prod': 'Π', '\\int': '∫',
    '\\sqrt': '√', '\\in': '∈', '\\cup': '∪', '\\cap': '∩', '\\sim': '~', '\\ln': 'ln', '\\sin': 'sin', '\\cos': 'cos', '\\lim': 'lim'
  };
  function plainText(s) {
    return String(s == null ? '' : s)
      .replace(/\$\$?/g, '')
      .replace(/\\frac\{([^{}]*)\}\{([^{}]*)\}/g, '$1/$2')
      .replace(/\\([a-zA-Z]+)/g, (m, n) => (TEX_PLAIN['\\' + n] !== undefined ? TEX_PLAIN['\\' + n] : ''))
      .replace(/[{}]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /* 中文占比高的"公式"其实是段落：换成正文 + 行内公式 */
  const isCjk = ch => /[\u3000-\u9fff\uff00-\uffef]/.test(ch);
  function katexRatio(s) {
    const bare = String(s || '').replace(/\\text\{[^}]*\}/g, '');
    return (bare.match(/[\u4e00-\u9fff]/g) || []).length / Math.max(1, String(s || '').length);
  }
  function latexToProse(s0) {
    const out = []; let buf = '', i = 0;
    const flush = () => {
      const t = buf; buf = '';
      const core = t.trim();
      if (!core) { if (t) out.push({ t: 'text', v: t }); return; }
      const lead = t.match(/^\s*/)[0], trail = t.match(/\s*$/)[0];
      const isMath = /[A-Za-z\\^_{}=<>+\-*/|!]/.test(core);
      if (lead) out.push({ t: 'text', v: lead });
      out.push(isMath ? { t: 'math', v: core } : { t: 'text', v: core });
      if (trail) out.push({ t: 'text', v: trail });
    };
    while (i < s0.length) {
      const m = /^\\(?:text|mathrm|operatorname)\{/.exec(s0.slice(i));
      if (m) {
        let depth = 0, j = i + m[0].length - 1;
        for (; j < s0.length; j++) {
          if (s0[j] === '{') depth++;
          else if (s0[j] === '}') { depth--; if (!depth) break; }
        }
        buf += s0.slice(i + m[0].length, j); i = j + 1; continue;
      }
      if (isCjk(s0[i])) {
        flush();
        let run = '';
        while (i < s0.length && isCjk(s0[i])) run += s0[i++];
        out.push({ t: 'text', v: run });
        continue;
      }
      buf += s0[i++];
    }
    flush();
    return out.map(seg => seg.t === 'text' ? esc(seg.v) : tex(seg.v, false)).join('');
  }

  /* 长公式适配：先缩到放得下（桌面 0.72、手机 0.62），缩到底才允许横向滑动 */
  function fitFormulas(root, minScale) {
    const scope = root || document.getElementById('view');
    if (!scope) return;
    scope.querySelectorAll('.katex-block').forEach(box => {
      if (!box.clientWidth || !box.offsetParent) return;
      box.style.fontSize = '';
      const base = parseFloat(getComputedStyle(box).fontSize) || 16;
      let size = base;
      const pageFloor = parseFloat(scope.dataset && scope.dataset.fitFloor);
      const floor = minScale || pageFloor || (window.innerWidth < 700 ? 0.62 : 0.72);
      for (let i = 0; i < 4 && box.scrollWidth > box.clientWidth + 1 && size > base * floor; i++) {
        size = Math.max(base * floor, size * (box.clientWidth / box.scrollWidth) * 0.98);
        box.style.fontSize = size + 'px';
      }
      const wide = box.scrollWidth > box.clientWidth + 2;
      box.classList.toggle('kx-wide', wide);
      const next = box.nextElementSibling;
      const hasNote = next && next.classList && next.classList.contains('kx-note');
      if (wide && !hasNote) {
        const note = document.createElement('div');
        note.className = 'kx-note mini';
        note.textContent = '← 这条公式比较长，可以左右滑动 →';
        box.parentNode.insertBefore(note, box.nextSibling);
      } else if (!wide && hasNote) { next.remove(); }
    });
  }

  /* 公式修正按钮的点击由 app.js / assistant.js 统一委派处理 */
  MLS.tex = { tex, rich, richSafe, plainText, fitFormulas, latexToProse, katexRatio, protectCjk, badHtml };
})();
