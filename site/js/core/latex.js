/* core/latex.js —— LaTeX 三层清洗管道（window.MLS.latex）
   第 1 层在提示词里约束 AI 只用标准 LaTeX（见 ingest / assistant）；
   这里是第 2 层：渲染前的正则 + 结构修复；
   第 3 层是 tex.js 里的降级展示与「让汐修正」按钮。
   目标：把 AI 常见的 \frac12、裸中文、未闭合花括号、Unicode 数学符号、
   超长等式，全部整理成 KaTeX 能吃、且一屏能铺开的形式。 */
(function () {
  const MLS = window.MLS = window.MLS || {};

  /* ---------- 1. Unicode 数学符号 → LaTeX ---------- */
  const UNI = [
    ['−', '-'], ['–', '-'], ['—', '-'], ['×', '\\times '], ['÷', '\\div '],
    ['±', '\\pm '], ['∓', '\\mp '], ['≤', '\\le '], ['≥', '\\ge '],
    ['≠', '\\ne '], ['≈', '\\approx '], ['≡', '\\equiv '], ['∼', '\\sim '],
    ['∞', '\\infty '], ['→', '\\to '], ['←', '\\leftarrow '], ['↔', '\\leftrightarrow '],
    ['⇒', '\\Rightarrow '], ['⇐', '\\Leftarrow '], ['⇔', '\\Leftrightarrow '],
    ['∈', '\\in '], ['∉', '\\notin '], ['∋', '\\ni '], ['⊂', '\\subset '],
    ['⊆', '\\subseteq '], ['⊃', '\\supset '], ['⊇', '\\supseteq '],
    ['∪', '\\cup '], ['∩', '\\cap '], ['∅', '\\varnothing '], ['∀', '\\forall '],
    ['∃', '\\exists '], ['∂', '\\partial '], ['∇', '\\nabla '], ['∫', '\\int '],
    ['∬', '\\iint '], ['∭', '\\iiint '], ['∮', '\\oint '], ['∑', '\\sum '],
    ['∏', '\\prod '], ['√', '\\sqrt '], ['∝', '\\propto '], ['∠', '\\angle '],
    ['⊥', '\\perp '], ['∥', '\\parallel '], ['·', '\\cdot '], ['⋯', '\\cdots '],
    ['…', '\\ldots '], ['°', '^{\\circ}'], ['′', "'"], ['″', "''"],
    ['α', '\\alpha '], ['β', '\\beta '], ['γ', '\\gamma '], ['δ', '\\delta '],
    ['ε', '\\varepsilon '], ['ζ', '\\zeta '], ['η', '\\eta '], ['θ', '\\theta '],
    ['ι', '\\iota '], ['κ', '\\kappa '], ['λ', '\\lambda '], ['μ', '\\mu '],
    ['ν', '\\nu '], ['ξ', '\\xi '], ['π', '\\pi '], ['ρ', '\\rho '],
    ['σ', '\\sigma '], ['τ', '\\tau '], ['υ', '\\upsilon '], ['φ', '\\varphi '],
    ['χ', '\\chi '], ['ψ', '\\psi '], ['ω', '\\omega '],
    ['Γ', '\\Gamma '], ['Δ', '\\Delta '], ['Θ', '\\Theta '], ['Λ', '\\Lambda '],
    ['Ξ', '\\Xi '], ['Π', '\\Pi '], ['Σ', '\\Sigma '], ['Φ', '\\Phi '],
    ['Ψ', '\\Psi '], ['Ω', '\\Omega '], ['ħ', '\\hbar '], ['ℓ', '\\ell ']
  ];
  const UNI_MAP = new Map(UNI);
  const UNI_RE = new RegExp('[' + UNI.map(x => x[0].replace(/[\\\]^-]/g, '\\$&')).join('') + ']', 'g');

  function unicodeToTex(s) {
    return String(s || '').replace(UNI_RE, ch => UNI_MAP.get(ch) || ch);
  }

  /* ---------- 2. 参数补齐 ---------- */
  // 从 pos 读一个 LaTeX 参数；返回 {text, end}
  function readArg(s, pos) {
    let i = pos;
    while (i < s.length && /\s/.test(s[i])) i++;
    if (i >= s.length) return { text: '', end: i };
    if (s[i] === '{') {
      let depth = 0;
      for (let j = i; j < s.length; j++) {
        if (s[j] === '\\') { j++; continue; }
        if (s[j] === '{') depth++;
        else if (s[j] === '}') { depth--; if (!depth) return { text: s.slice(i, j + 1), end: j + 1 }; }
      }
      return { text: s.slice(i), end: s.length };       // 未闭合，交给 balance
    }
    if (s[i] === '\\') {
      let j = i + 1;
      if (!/[A-Za-z]/.test(s[j] || '')) return { text: s.slice(i, i + 2), end: i + 2 };
      while (j < s.length && /[A-Za-z]/.test(s[j])) j++;
      return { text: s.slice(i, j), end: j };
    }
    // 单个字符 / 连续数字（\frac12 → 1 和 2 两个参数）
    if (/\d/.test(s[i])) return { text: '{' + s[i] + '}', end: i + 1 };
    return { text: '{' + s[i] + '}', end: i + 1 };
  }

  function fixCommandArgs(s) {
    let out = '', i = 0;
    while (i < s.length) {
      const m = /^\\(frac|dfrac|tfrac|cfrac|binom|sqrt|overline|underline|vec|hat|bar|tilde|dot|ddot|mathrm|mathbf|mathit|mathsf|mathtt|text|textrm|textbf|operatorname|boxed|cancel|color)\b/.exec(s.slice(i));
      if (!m) { out += s[i++]; continue; }
      const cmd = m[1];
      out += s.slice(i, i + m[0].length);
      let j = i + m[0].length;
      if (cmd === 'sqrt' && s[j] === '[') {              // \sqrt[3]{x} 的可选参数
        const close = s.indexOf(']', j);
        if (close > 0) { out += s.slice(j, close + 1); j = close + 1; }
      }
      const need = (cmd === 'frac' || cmd === 'dfrac' || cmd === 'tfrac' || cmd === 'cfrac' || cmd === 'binom') ? 2 : 1;
      for (let k = 0; k < need; k++) {
        const a = readArg(s, j);
        out += a.text; j = a.end;
      }
      i = j;
    }
    // x^ab → x^{ab}；x_12 → x_{12}（只处理多字符裸参数，单字符本来就合法）
    out = out.replace(/\^([A-Za-z0-9]{2,})/g, (m, a) => '^{' + a + '}');
    out = out.replace(/_([A-Za-z0-9]{2,})/g, (m, a) => '_{' + a + '}');
    return out;
  }

  /* ---------- 3. 环境与结构修复 ---------- */
  function fixEnvironments(s) {
    return s
      .replace(/\\begin\{(?:equation|equation\*|displaymath)\}/g, '\\begin{aligned}')
      .replace(/\\end\{(?:equation|equation\*|displaymath)\}/g, '\\end{aligned}')
      .replace(/\\begin\{align\*?\}/g, '\\begin{aligned}')
      .replace(/\\end\{align\*?\}/g, '\\end{aligned}')
      .replace(/\\label\{[^}]*\}/g, '')
      .replace(/\\tag\{[^}]*\}/g, '')
      .replace(/\\nonumber/g, '')
      .replace(/\\displaystyle/g, '');
  }

  // 花括号配平：多出来的 } 丢掉，缺的补上；\left 多于 \right 时补 \right.
  function balanceBraces(s0) {
    let out = '', depth = 0;
    for (let i = 0; i < s0.length; i++) {
      const ch = s0[i];
      if (ch === '\\') { out += ch + (s0[i + 1] || ''); i++; continue; }
      if (ch === '{') { depth++; out += ch; continue; }
      if (ch === '}') {
        if (depth > 0) { depth--; out += ch; }
        continue;
      }
      out += ch;
    }
    while (depth-- > 0) out += '}';
    const left = (out.match(/\\left\b/g) || []).length;
    const right = (out.match(/\\right\b/g) || []).length;
    if (left > right) out += '\\right.'.repeat(left - right);
    return out;
  }

  /* ---------- 4. 顶层切分（忽略花括号内） ---------- */
  function topLevelPositions(s, re) {
    const pos = [];
    let depth = 0;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '\\') { i++; continue; }
      if (ch === '{') { depth++; continue; }
      if (ch === '}') { depth = Math.max(0, depth - 1); continue; }
      if (depth !== 0) continue;
      re.lastIndex = i;
      const m = re.exec(s);
      if (m && m.index === i) pos.push({ at: i, len: m[0].length, text: m[0] });
    }
    return pos;
  }

  // 长等式在顶层 = 处折行；没有 = 的超长式子退而在 + / - 处折行
  function autoAlign(s, maxLen) {
    const limit = maxLen || 132;
    const str = String(s || '');
    if (str.length <= limit) return str;
    if (/\\begin\{(?:array|matrix|pmatrix|bmatrix|vmatrix|cases|aligned|gathered|split)\}/.test(str)) return str;

    const eqs = topLevelPositions(str, /=(?!=)/g);
    if (eqs.length >= 1) {
      const parts = [];
      let last = 0;
      eqs.forEach(e => {
        parts.push(str.slice(last, e.at));
        last = e.at + 1;
      });
      parts.push(str.slice(last));
      if (parts.length >= 2 && parts.every(p => p.trim())) {
        // 第一行保留第一个等号，其余行以 & 对齐到等号
        const lines = [parts[0].trim() + ' &= ' + parts[1].trim()];
        for (let i = 2; i < parts.length; i++) lines.push('&= ' + parts[i].trim());
        const body = lines.join(' \\\\\n');
        if (body.length < str.length + 40 || parts.length >= 3) {
          return '\\begin{aligned}\n' + body + '\n\\end{aligned}';
        }
      }
    }

    // 无等号：只对带空格的三元以上加减式折行（保守，避免破坏语义）
    const ops = topLevelPositions(str, /\s[+\-−]\s/g);
    if (ops.length >= 3 && str.length > limit * 1.5) {
      const lines = [];
      let last = 0;
      ops.forEach((o, i) => {
        const seg = str.slice(last, o.at).trim();
        if (i === 0) lines.push(seg);
        else lines.push(o.text.trim() + ' ' + seg);
        last = o.at + o.len;
      });
      const tail = str.slice(last).trim();
      if (tail) lines.push(tail);
      if (lines.length >= 3) {
        return '\\begin{aligned}\n' + lines.map((l, i) => (i === 0 ? l : '&\\quad ' + l)).join(' \\\\\n') + '\n\\end{aligned}';
      }
    }
    return str;
  }

  // 裸写的 lim / sin / ln 在数学模式里会变成斜体字母，补上反斜杠更规范
  function fixFunctions(s) {
    return String(s || '').replace(/(?<![\\A-Za-z])(arcsin|arccos|arctan|lim|sin|cos|tan|cot|sec|csc|ln|log|exp)(?![A-Za-z])/g, '\\$1 ');
  }

  /* ---------- 5. 总入口 ---------- */
  function clean(s0) {
    let s = String(s0 == null ? '' : s0).trim();
    if (!s) return '';
    s = s.replace(/^```(?:latex|tex|math)?\s*/i, '').replace(/```\s*$/i, '').trim();
    s = s.replace(/^\\\[/, '').replace(/\\\]$/, '').replace(/^\$\$?/, '').replace(/\$\$?$/, '');
    s = unicodeToTex(s);
    s = fixEnvironments(s);
    s = fixCommandArgs(s);
    s = fixFunctions(s);
    s = balanceBraces(s);
    return s.trim();
  }

  function cleanInline(s0) {
    let s = String(s0 == null ? '' : s0).trim();
    if (!s) return '';
    s = unicodeToTex(s);
    s = fixCommandArgs(s);
    s = fixFunctions(s);
    s = balanceBraces(s);
    return s;
  }

  MLS.latex = { clean, cleanInline, autoAlign, unicodeToTex, balanceBraces, fixCommandArgs, fixEnvironments, fixFunctions, topLevelPositions };
})();
