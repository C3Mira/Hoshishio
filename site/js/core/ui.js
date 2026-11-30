/* core/ui.js —— 视觉组件（window.MLS.ui）：图标、弹窗、对话框、轻提示、空状态 */
(function () {
  const MLS = window.MLS = window.MLS || {};
  const { esc, el } = MLS.util;

  function icon(name, tone) {
    return '<svg class="icon' + (tone ? ' ic-' + tone : '') + '" aria-hidden="true"><use href="#i-' + name + '"></use></svg>';
  }

  let dlgDone = null;
  function modal(html, opts) {
    const body = document.getElementById('modal-body');
    body.innerHTML = html;
    document.getElementById('modal-close').style.display = (opts && opts.hideClose) ? 'none' : '';
    document.getElementById('modal-mask').classList.remove('hidden');
    const m = document.getElementById('modal');
    m.classList.remove('pop'); void m.offsetWidth; m.classList.add('pop');
  }
  function hideModal() { document.getElementById('modal-mask').classList.add('hidden'); }

  function dialogOpen(html, buttons) {
    if (dlgDone) dlgDone(null);
    const body = document.getElementById('modal-body');
    body.innerHTML = html + '<div class="dlg-actions">' +
      buttons.map((b, i) => '<button data-i="' + i + '"' + (b.primary ? ' class="primary"' : '') + '>' + esc(b.label) + '</button>').join('') +
      '</div>';
    const close = document.getElementById('modal-close');
    close.style.display = 'none';
    document.getElementById('modal-mask').classList.remove('hidden');
    return new Promise(resolve => {
      const done = v => {
        if (dlgDone !== done) return;
        dlgDone = null; close.style.display = '';
        document.getElementById('modal-mask').classList.add('hidden');
        resolve(v);
      };
      dlgDone = done;
      body.querySelectorAll('.dlg-actions button').forEach((b, i) => { b.onclick = () => done(buttons[i].value); });
      const inp = body.querySelector('input,textarea');
      if (inp) {
        setTimeout(() => inp.focus(), 40);
        inp.onkeydown = e => {
          if (e.key === 'Enter' && !e.shiftKey && inp.tagName === 'INPUT') {
            e.preventDefault();
            const ok = buttons.find(b => b.primary);
            done(ok ? ok.value : true);
          }
        };
      }
    });
  }
  function confirmBox(msg, opts) {
    opts = opts || {};
    return dialogOpen('<p>' + msg + '</p>', [
      { label: opts.cancel || '取消', value: false },
      { label: opts.ok || '确定', value: true, primary: true }
    ]).then(v => v === true);
  }
  function askBox(msg, opts) {
    opts = opts || {};
    const val = opts.value == null ? '' : String(opts.value);
    const long = !!opts.multiline;
    return dialogOpen('<p>' + msg + '</p>' + (long
      ? '<textarea id="dlg-in" rows="3" placeholder="' + esc(opts.placeholder || '') + '">' + esc(val) + '</textarea>'
      : '<input id="dlg-in" type="text" placeholder="' + esc(opts.placeholder || '') + '" value="' + esc(val) + '">'),
      [{ label: '取消', value: null }, { label: opts.ok || '确定', value: '\u0000ok', primary: true }]
    ).then(v => {
      if (v === null) return null;
      const inp = document.getElementById('dlg-in');
      const t = inp ? String(inp.value || '').trim() : '';
      return t || null;
    });
  }
  function noticeBox(msg, opts) {
    opts = opts || {};
    return dialogOpen('<p>' + msg + '</p>', [{ label: opts.ok || '知道了', value: true, primary: true }]).then(() => undefined);
  }

  document.getElementById('modal-close').onclick = hideModal;
  document.getElementById('modal-mask').addEventListener('click', e => {
    if (e.target.id !== 'modal-mask') return;
    if (dlgDone) dlgDone(null); else hideModal();
  });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    const mask = document.getElementById('modal-mask');
    if (!mask || mask.classList.contains('hidden')) return;
    if (dlgDone) dlgDone(null); else hideModal();
  });

  function toast(msg, type) {
    const box = document.getElementById('toasts');
    const t = el('div', 'toast' + (type ? ' ' + type : ''), esc(msg));
    box.appendChild(t);
    setTimeout(() => { t.style.opacity = '0'; t.style.transition = 'opacity .3s'; }, 2200);
    setTimeout(() => t.remove(), 2600);
  }

  function empty(text, iconName) {
    return '<div class="empty">' + icon(iconName || 'sparkles') + '<div style="margin-top:8px">' + text + '</div></div>';
  }
  function bar(pct, cls) {
    return '<div class="progress-track' + (cls ? ' ' + cls : '') + '"><div class="progress-fill" style="width:' + Math.max(0, Math.min(100, pct || 0)) + '%"></div></div>';
  }
  function backLink(href, text) {
    return '<a class="back" href="' + href + '">' + icon('arrow-left') + (text || '返回') + '</a>';
  }

  MLS.ui = { icon, modal, hideModal, dialogOpen, confirmBox, askBox, noticeBox, toast, empty, bar, backLink };
})();
