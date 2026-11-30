/* core/assistant.js —— 「没看懂 / 问汐」随身助教（window.MLS.assistant）
   - 任意页面 via MLS.assistant.open({kpId,kpName,context,quote,qid,title})
   - 全局 FAB、划词悬浮按钮、data-ask 按钮统一接入
   - 快捷追问胶囊 + 多轮对话；后端不可用时给出配置指引
   - 公式渲染失败时可调用 fixFormula(el) 让汐修复 LaTeX */
(function () {
  const MLS = window.MLS = window.MLS || {};
  const { esc } = MLS.util;
  const ui = MLS.ui, ai = MLS.ai, tex = MLS.tex;

  const QUICK = [
    { icon: '🍼', label: '零基础重讲', text: '把我当完全零基础的新手，用大白话和生活比喻重讲一遍' },
    { icon: '🔍', label: '补全跳过步骤', text: '这一步到下一步是怎么算出来的？请把跳过的计算全写出来' },
    { icon: '🔤', label: '符号怎么读', text: '这里面每个字母符号怎么读？分别代表什么意思？' },
    { icon: '💡', label: '举个数字例子', text: '给我举一个带具体数字的最简单例子，带我算一遍' }
  ];

  const SYS = [
    '你是「汐 · 伴学笔记」，星汐学园的伴学伙伴。语气自然、温和、专业，像一位耐心的私人家教。',
    '不要进行角色扮演，不使用「学姐 / 学弟 / 学妹」等称呼；直接称「你」或「同学」，保持清爽、克制、以信息为主。',
    '',
    '【铁律，必须遵守】',
    '1. 严禁出现「显然」「易得」「同理可证」「留作练习」「略」这类高冷词。',
    '2. 任何希腊字母或数学符号第一次出现，必须用括号标注中文谐音读法和通俗含义，例如：ξ（读作“克西”，表示随机变量）、∫（读作“积分号”，表示把很多小份加起来）。',
    '3. 推导必须拆到小学四则运算级别；每一步单独成行，并说明「这一步为什么要这么变」。',
    '4. 用户说看不懂时，先安抚一句（例如“没关系，这里刚接触确实容易绕晕”），再换更简单的讲法，绝不指责用户。',
    '5. 所有数学内容必须用标准 LaTeX：行内 $...$，独立成行 $$...$$。禁止使用 Unicode 数学符号（² ∫ → × ≤ 等），改用 ^2、\\int、\\to、\\times、\\le。',
    '6. 只依据给定的课件上下文回答；超出上下文时明确说「这部分课件里没有讲，我补充说明一下」，不要假装是原文。',
    '7. 回答用简体中文，结构清晰；能用生活比喻就用生活比喻。'
  ].join('\n');

  let ctx = {};
  let open = false;
  let history = [];
  const HKEY = 'mls:assistant:history';
  function saveHistory() {
    try { sessionStorage.setItem(HKEY, JSON.stringify(history.slice(-30))); } catch (e) { }
  }
  function loadHistory() {
    try {
      const raw = sessionStorage.getItem(HKEY);
      const list = raw ? JSON.parse(raw) : [];
      if (Array.isArray(list)) history = list.filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string').slice(-30);
    } catch (e) { history = []; }
  }
  let busy = false;
  let root = null, drawer = null, mask = null, msgBox = null, input = null, sendBtn = null, ctxBox = null, quickBox = null;
  let fab = null;
  let selectionBtn = null;

  function el(tag, cls, html) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html != null) e.innerHTML = html;
    return e;
  }

  function ensure() {
    if (root) return;
    root = el('div', 'as-root');
    root.innerHTML =
      '<button type="button" class="assistant-fab" id="as-fab" title="问汐（随时提问）">' +
        '<img src="img/shio-q-256.png" alt=""><span>问汐</span></button>' +
      '<div class="as-mask" id="as-mask"></div>' +
      '<aside class="as-drawer" id="as-drawer" aria-label="汐 · 伴学笔记">' +
        '<header class="as-head">' +
          '<img class="as-avatar" src="img/shio-q-256.png" alt="">' +
          '<div class="as-who"><b>汐 · 伴学笔记</b><span><i class="as-online-dot"></i>在线 · 没看懂就问我</span></div>' +
          '<button type="button" class="as-close icon-btn" id="as-close" title="关闭">' + ui.icon('x') + '</button>' +
        '</header>' +
        '<div class="as-context" id="as-context"></div>' +
        '<div class="as-quick" id="as-quick"></div>' +
        '<div class="as-msgs" id="as-msgs"></div>' +
        '<form class="as-form" id="as-form">' +
          '<textarea id="as-input" rows="1" placeholder="把没看懂的地方告诉我…"></textarea>' +
          '<button type="submit" class="as-send" id="as-send" title="发送">' + ui.icon('send') + '</button>' +
        '</form>' +
        '<div class="as-foot"><span>公式用 $…$ · 仅供学习参考</span><button type="button" class="as-clear" id="as-clear">清空对话</button></div>' +
      '</aside>';
    document.body.appendChild(root);
    mask = root.querySelector('#as-mask');
    drawer = root.querySelector('#as-drawer');
    msgBox = root.querySelector('#as-msgs');
    input = root.querySelector('#as-input');
    sendBtn = root.querySelector('#as-send');
    ctxBox = root.querySelector('#as-context');
    quickBox = root.querySelector('#as-quick');
    fab = root.querySelector('#as-fab');

    fab.onclick = () => openPanel(ctx);
    root.querySelector('#as-close').onclick = closePanel;
    mask.onclick = closePanel;
    root.querySelector('#as-form').onsubmit = e => { e.preventDefault(); send(input.value); };
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(input.value); }
    });
    input.addEventListener('input', () => {
      input.style.height = 'auto';
      input.style.height = Math.min(120, input.scrollHeight) + 'px';
    });
    root.querySelector('#as-clear').onclick = () => {
      history = [];
      saveHistory();
      renderMessages();
      toast('对话已清空');
    };
    quickBox.innerHTML = QUICK.map((q, i) =>
      '<button type="button" class="as-quick-btn" data-qi="' + i + '" title="' + esc(q.text) + '">' +
        '<span class="as-q-ico">' + q.icon + '</span><b>' + esc(q.label) + '</b></button>').join('');
    quickBox.querySelectorAll('[data-qi]').forEach(b => {
      b.onclick = () => send(QUICK[+b.dataset.qi].text);
    });

    document.addEventListener('mouseup', onSelectEnd);
    document.addEventListener('touchend', () => setTimeout(onSelectEnd, 30), { passive: true });
    document.addEventListener('scroll', hideSelection, true);
    document.addEventListener('click', onClickDelegated);
  }

  function onClickDelegated(e) {
    const fix = e.target.closest && e.target.closest('.tex-fix');
    if (fix) { e.preventDefault(); fixFormula(fix); return; }
    const ask = e.target.closest && e.target.closest('[data-ask]');
    if (ask) {
      e.preventDefault();
      const d = ask.dataset;
      openPanel({
        kpId: d.askKp || '', kpName: d.askName || '', qid: d.askQ || '',
        context: d.askContext || '', quote: d.askQuote || '',
        title: d.askTitle || ''
      });
      return;
    }
    const kill = e.target.closest && e.target.closest('[data-ask-quote]');
    if (kill) { /* 保留扩展位 */ }
  }

  function toast(msg) { if (MLS.ui && MLS.ui.toast) MLS.ui.toast(msg); }

  function contextLabel() {
    const bits = [];
    if (ctx.title) bits.push(ctx.title);
    if (ctx.kpName) bits.push(ctx.kpName);
    if (!bits.length && ctx.quote) bits.push('选中内容');
    return bits.join(' · ') || '自由提问';
  }

  function paintContext() {
    const has = !!(ctx.kpName || ctx.context || ctx.quote || ctx.title);
    ctxBox.style.display = has ? '' : 'none';
    if (!has) return;
    const quote = ctx.quote || (ctx.context ? '' : '');
    ctxBox.innerHTML =
      '<div class="as-ctx-line"><span class="as-ctx-tag">当前</span><b>' + esc(contextLabel()) + '</b>' +
      (ctx.qid ? '<span class="tag sub mini">题目</span>' : '') + '</div>' +
      (quote ? '<blockquote>' + esc(String(quote).slice(0, 220)) + (String(quote).length > 220 ? '…' : '') + '</blockquote>' : '') +
      (ctx.context && !quote ? '<div class="as-ctx-preview">' + esc(String(ctx.context).replace(/\s+/g, ' ').slice(0, 180)) + '…</div>' : '');
  }

  function renderMessages() {
    if (!history.length) {
      const ready = ai.state.enabled;
      msgBox.innerHTML =
        '<div class="as-welcome">' +
          '<div>' +
          '<b>你好，我是汐</b>' +
          '<p>哪一步没看懂，直接问我。</p>' +
          (ready ? '<p class="mini">点上面的快捷问题，或者自己写。</p>'
            : '<div class="as-setup"><b>伴学引擎还没接上</b><span>去设置里填一个自己的 Key，或在 server/.env 配置公共 Key。</span>' +
              '<a class="btn sm primary" href="#/settings?focus=ai" onclick="MLS.assistant.close()">去配置</a></div>') +
          '</div></div>';
      return;
    }
    msgBox.innerHTML = history.map(m => {
      if (m.role === 'user') {
        return '<div class="as-msg user"><div class="as-bubble">' + esc(m.content) + '</div></div>';
      }
      return '<div class="as-msg ai"><div class="as-bubble">' + mdLite(m.content) + '</div></div>';
    }).join('');
    msgBox.scrollTop = msgBox.scrollHeight;
    try { tex.fitFormulas(msgBox); } catch (e) { }
  }

  function renderLoading() {
    const b = el('div', 'as-msg ai loading');
    b.innerHTML = '<div class="as-bubble"><span class="star-loader"><span></span><span></span><span></span></span> 汐正在想…</div>';
    msgBox.appendChild(b);
    msgBox.scrollTop = msgBox.scrollHeight;
    return b;
  }

  function buildSystem() {
    const bits = [SYS];
    if (ctx.kpName) bits.push('\n当前知识点：' + ctx.kpName);
    if (ctx.title) bits.push('当前页面：' + ctx.title);
    if (ctx.context) bits.push('\n【课件/题目上下文】\n' + String(ctx.context).slice(0, 6000));
    if (ctx.quote) bits.push('\n【用户选中的原文】\n' + String(ctx.quote).slice(0, 1200));
    return bits.join('\n');
  }

  async function send(text0) {
    const text = String(text0 || '').trim();
    if (!text || busy) return;
    if (!ai.state.enabled) {
      toast('还没配置伴学引擎：去「设置 →伴学引擎」填 Key');
      return;
    }
    busy = true; sendBtn.disabled = true;
    if (input) { input.value = ''; input.style.height = 'auto'; }
    history.push({ role: 'user', content: text });
    renderMessages();
    const loading = renderLoading();
    try {
      const messages = [{ role: 'system', content: buildSystem() }]
        .concat(history.slice(-12).map(m => ({ role: m.role, content: m.content })));
      const r = await ai.chat(messages, { temperature: 0.5, maxTokens: 4000, role: 'ask' });
      loading.remove();
      history.push({ role: 'assistant', content: r.text || '（这次没有返回内容，再问一次试试）' });
      saveHistory();
      renderMessages();
    } catch (e) {
      loading.remove();
      const err = '<div class="as-bubble as-error"><b>这次没连上</b><br>' + esc(e.message || '未知错误') +
        '<br><span class="mini">点「清空对话」后重试，或去设置检查 Key / 后端。</span></div>';
      const d = el('div', 'as-msg ai');
      d.innerHTML = err;
      msgBox.appendChild(d);
      msgBox.scrollTop = msgBox.scrollHeight;
    } finally {
      busy = false; sendBtn.disabled = false;
      if (input) input.focus();
    }
  }

  function openPanel(c) {
    ensure();
    const next = Object.assign({}, c || {});
    ctx = next;
    open = true;
    root.classList.add('on');
    document.body.classList.add('as-open');
    paintContext();
    renderMessages();
    setTimeout(() => { if (input && ai.state.enabled) input.focus(); }, 180);
    hideSelection();
  }
  function closePanel() {
    open = false;
    if (root) root.classList.remove('on');
    document.body.classList.remove('as-open');
  }

  /* ---------------- 划词提问 ---------------- */
  function hideSelection() {
    if (selectionBtn) { selectionBtn.remove(); selectionBtn = null; }
  }
  function onSelectEnd(e) {
    if (e && e.target && (e.target.closest('.as-drawer') || e.target.closest('.assistant-fab'))) return;
    setTimeout(() => {
      let sel;
      try { sel = window.getSelection(); } catch (err) { return; }
      if (!sel || sel.isCollapsed) { hideSelection(); return; }
      const text = String(sel.toString() || '').replace(/\s+/g, ' ').trim();
      if (text.length < 2 || text.length > 600) { hideSelection(); return; }
      const node = sel.anchorNode;
      const host = node && (node.nodeType === 1 ? node : node.parentElement);
      if (!host || !host.closest('#view')) { hideSelection(); return; }
      const range = sel.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      if (!rect || !rect.width) return;
      hideSelection();
      selectionBtn = el('button', 'as-select-btn', ui.icon('sparkles') + '<span>问汐</span>');
      selectionBtn.style.left = Math.max(8, Math.min(window.innerWidth - 140, rect.left + rect.width / 2 - 60)) + 'px';
      selectionBtn.style.top = Math.max(8, rect.top + window.scrollY - 44) + 'px';
      selectionBtn.onclick = ev => {
        ev.preventDefault(); ev.stopPropagation();
        const block = host.closest('p,li,.block,.q-card,.kp-body,article,section,div') || host;
        openPanel({ quote: text, context: String(block.innerText || '').slice(0, 1400), title: document.title.replace(/ · 星汐学园$/, '') });
        try { sel.removeAllRanges(); } catch (err) { }
        hideSelection();
      };
      document.body.appendChild(selectionBtn);
    }, 10);
  }

  /* ---------------- 公式修复 ---------------- */
  async function fixFormula(btn) {
    const raw = btn && btn.dataset ? btn.dataset.tex : '';
    if (!raw) return;
    if (!ai.state.enabled) { ui.noticeBox('伴学引擎还没配置，暂时不能自动修复公式。可以在设置里填一个自己的 Key。'); return; }
    const isDisplay = !!(btn.closest && btn.closest('.katex-block'));
    btn.disabled = true; btn.textContent = '修正中…';
    try {
      const txt = await ai.text({
        system: '你是 LaTeX 修复器。用户给一段可能损坏的 LaTeX，你只输出修复后的公式本体，不要 Markdown 代码块、不要解释、不要 $ 符号。保留原意，使用 KaTeX 支持的命令。',
        user: String(raw).slice(0, 3000)
      }, { role: 'ask' });
      let fixed = String(txt || '').trim().replace(/^```(?:latex|tex)?\s*/i, '').replace(/```$/i, '').replace(/^\$\$?|\$\$?$/g, '').trim();
      if (!fixed) throw new Error('这次没有返回公式');
      const span = btn.closest('.tex-bad');
      const block = btn.closest('.katex-block');
      if (block) {
        block.innerHTML = tex.tex(fixed, true);
        tex.fitFormulas(document.getElementById('view'));
        toast('公式已修正', 'ok');
      } else if (span) {
        span.outerHTML = tex.tex(fixed, false);
        toast('公式已修正', 'ok');
      }
    } catch (e) {
      btn.disabled = false; btn.textContent = '✨ 让汐修正';
      toast('修复失败：' + e.message, 'bad');
    }
  }

  /* 轻量 Markdown：标题/列表/加粗/行内代码 + LaTeX */
  function mdLite(src) {
    const lines = String(src || '').replace(/\r/g, '').split('\n');
    let out = '', list = '';
    const inline = s => {
      let h = tex.richSafe(s);
      h = h.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
      h = h.replace(/`([^`]+)`/g, '<code>$1</code>');
      return h;
    };
    const flush = () => { if (list) { out += '<ul>' + list + '</ul>'; list = ''; } };
    lines.forEach(line => {
      const t = line.trim();
      if (!t) { flush(); out += '<div class="as-gap"></div>'; return; }
      let m;
      if ((m = /^(#{1,4})\s+(.*)$/.exec(t))) { flush(); out += '<h4>' + inline(m[2]) + '</h4>'; return; }
      if ((m = /^[-*]\s+(.*)$/.exec(t))) { list += '<li>' + inline(m[1]) + '</li>'; return; }
      if ((m = /^\d+[.)]\s+(.*)$/.exec(t))) { list += '<li>' + inline(m[1]) + '</li>'; return; }
      if (/^\|.*\|$/.test(t)) { flush(); out += '<div class="as-table">' + inline(t) + '</div>'; return; }
      flush();
      out += '<p>' + inline(t) + '</p>';
    });
    flush();
    return out;
  }

  function init() {
    ensure();
    loadHistory();
    renderMessages();
    ai.probe().then(() => renderMessages());
  }

  MLS.assistant = { init, open: openPanel, close: closePanel, send, fixFormula, QUICK };
})();
