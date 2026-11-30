/* core/music.js —— 学习电台（window.MLS.music）
   - 网易云官方外链播放器（单曲 / 歌单）+ 本地 Web Audio 白噪音
   - init({ button: '#btn-music' }) 绑定顶栏按钮；面板由模块自建
   - open() / close() / toggle() 控制面板；关闭面板不会停止白噪音
   - 白噪音完全本地合成，不依赖任何音频文件
*/
(function () {
  'use strict';
  const MLS = window.MLS = window.MLS || {};

  const esc = (MLS.util && typeof MLS.util.esc === 'function')
    ? MLS.util.esc
    : function (s) {
      return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
      });
    };

  function uiIcon(name) {
    if (MLS.ui && typeof MLS.ui.icon === 'function') return MLS.ui.icon(name);
    return '<svg class="icon" aria-hidden="true"><use href="#i-' + name + '"></use></svg>';
  }

  const KEY_RECENT = 'mls:music:netease';
  const KEY_VOLUME = 'mls:music:volume';
  const MAX_RECENT = 5;
  const DEFAULT_VOLUME = 60;
  const PANEL_ID = 'mls-music-panel';
  const SOUNDS = {
    rain: { label: '雨声', mark: '雨' },
    cafe: { label: '咖啡馆', mark: '咖' },
    fire: { label: '炉火', mark: '火' }
  };

  const state = {
    inited: false,
    open: false,
    mini: false,
    button: null,
    buttonHandler: null,
    kind: 'song',
    recent: [],
    volume: DEFAULT_VOLUME,
    netease: {
      id: '',
      type: 'song',
      loaded: false,
      timer: 0
    },
    audio: {
      supported: !!(window.AudioContext || window.webkitAudioContext),
      broken: false,
      ctx: null,
      master: null,
      layer: null,
      type: '',
      playing: false,
      buffers: {}
    }
  };

  const dom = {};

  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

  function safeGet(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }
  function safeSet(key, val) {
    try { localStorage.setItem(key, val); } catch (e) { /* 隐私模式忽略 */ }
  }
  function toast(msg) {
    if (MLS.ui && typeof MLS.ui.toast === 'function') {
      try { MLS.ui.toast(msg); } catch (e) { /* ignore */ }
    }
  }

  /* ---------- 本地记录：最近 / 收藏（最多 5 个） ---------- */
  function loadRecent() {
    let list = [];
    try {
      const raw = safeGet(KEY_RECENT);
      list = raw ? JSON.parse(raw) : [];
    } catch (e) { list = []; }
    if (!Array.isArray(list)) {
      list = (typeof list === 'string' || typeof list === 'number') ? [list] : [];
    }
    const out = [];
    list.forEach(function (item) {
      let type = 'song';
      let id = '';
      if (typeof item === 'string' || typeof item === 'number') {
        id = String(item);
      } else if (item && typeof item === 'object') {
        id = String(item.id == null ? '' : item.id);
        type = item.type === 'playlist' ? 'playlist' : 'song';
      }
      id = id.trim();
      if (!/^\d{1,20}$/.test(id)) return;
      if (out.some(function (r) { return r.id === id && r.type === type; })) return;
      out.push({ type: type, id: id });
    });
    state.recent = out.slice(0, MAX_RECENT);
  }

  function remember(id, type) {
    state.recent = state.recent.filter(function (r) {
      return !(r.id === id && r.type === type);
    });
    state.recent.unshift({ type: type, id: id });
    state.recent = state.recent.slice(0, MAX_RECENT);
    safeSet(KEY_RECENT, JSON.stringify(state.recent));
    renderRecent();
  }

  function renderRecent() {
    if (!dom.recentList) return;
    if (!state.recent.length) {
      dom.recentList.innerHTML = '<div class="mls-music-recent-empty">暂无记录，载入一次就会出现在这里</div>';
      return;
    }
    dom.recentList.innerHTML = state.recent.map(function (r, i) {
      const label = (r.type === 'playlist' ? '歌单' : '单曲') + ' ' + r.id;
      return '<button type="button" class="hs-btn hs-btn-sm hs-btn-ghost mls-music-recent-item" ' +
        'data-recent="' + i + '" title="' + esc('载入' + label) + '">' +
        uiIcon('star') + '<span>' + esc(label) + '</span></button>';
    }).join('');
  }

  function loadVolume() {
    const n = parseInt(safeGet(KEY_VOLUME), 10);
    state.volume = isFinite(n) ? clamp(n, 0, 100) : DEFAULT_VOLUME;
  }

  /* ---------- 面板骨架（不修改 index.html） ---------- */
  function build() {
    if (dom.panel) return;

    const mask = document.createElement('div');
    mask.className = 'mls-music-mask';
    mask.setAttribute('aria-hidden', 'true');

    const panel = document.createElement('section');
    panel.className = 'mls-music-pop';
    panel.id = PANEL_ID;
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', '学习电台');
    panel.setAttribute('aria-hidden', 'true');

    panel.innerHTML =
      '<div class="mls-music-grab" aria-hidden="true"></div>' +
      '<header class="mls-music-head">' +
        '<div class="mls-music-heading">' +
          '<div class="mls-music-title">' + uiIcon('speaker') + '<b>学习电台</b></div>' +
          '<div class="mls-music-status" id="mls-music-status" aria-live="polite">未播放</div>' +
        '</div>' +
        '<button type="button" class="hs-btn hs-btn-icon hs-btn-ghost mls-music-close" id="mls-music-close" title="关闭电台" aria-label="关闭学习电台">' +
          uiIcon('x') +
        '</button>' +
      '</header>' +
      '<div class="seg mls-music-tabs" role="tablist" aria-label="学习电台内容">' +
        '<button type="button" role="tab" id="mls-music-tab-netease" aria-selected="true" aria-controls="mls-music-panel-netease" class="on" data-tab="netease">网易云</button>' +
        '<button type="button" role="tab" id="mls-music-tab-noise" aria-selected="false" aria-controls="mls-music-panel-noise" data-tab="noise">白噪音</button>' +
      '</div>' +
      '<section class="mls-music-panel" id="mls-music-panel-netease" role="tabpanel" aria-labelledby="mls-music-tab-netease" data-panel="netease">' +
        '<div class="mls-music-kindrow">' +
          '<span class="mls-music-label">链接类型</span>' +
          '<div class="seg mls-music-kind" role="group" aria-label="网易云链接类型">' +
            '<button type="button" class="on" data-kind="song" aria-pressed="true">单曲</button>' +
            '<button type="button" data-kind="playlist" aria-pressed="false">歌单</button>' +
          '</div>' +
        '</div>' +
        '<div class="mls-music-idrow">' +
          '<input class="mls-music-input" id="mls-music-id" type="text" inputmode="numeric" autocomplete="off" ' +
            'placeholder="输入歌曲 ID（纯数字）" aria-label="网易云歌曲或歌单 ID">' +
          '<button type="button" class="hs-btn hs-btn-md hs-btn-primary" id="mls-music-load">载入</button>' +
          '<button type="button" class="hs-btn hs-btn-icon hs-btn-soft" id="mls-music-save" ' +
            'title="收藏当前 ID" aria-label="收藏当前 ID">' + uiIcon('star') + '</button>' +
        '</div>' +
        '<div class="mls-music-error" id="mls-music-error" hidden></div>' +
        '<div class="mls-music-recent">' +
          '<div class="mls-music-recent-head"><span>最近 / 收藏</span><small>最多 5 个</small></div>' +
          '<div class="mls-music-recent-list" id="mls-music-recent-list"></div>' +
        '</div>' +
        '<div class="mls-music-player" id="mls-music-player">' +
          '<div class="mls-music-player-empty">' + uiIcon('speaker') + '<span>输入 ID 载入网易云官方播放器</span></div>' +
        '</div>' +
        '<div class="mls-music-fallback" id="mls-music-fallback" hidden>' +
          '<b>播放器可能被拦截</b>' +
          '<span>浏览器或网络阻止了网易云内嵌播放器，请前往网易云收听。</span>' +
          '<a href="https://music.163.com/" target="_blank" rel="noopener noreferrer" id="mls-music-fallback-link">在网易云打开</a>' +
        '</div>' +
        '<p class="mls-music-note">网易云播放需登录或受版权限制；外链播放器与音频均由网易云提供，本站不存储音频。' +
          '若上方播放器空白，可<a href="https://music.163.com/" target="_blank" rel="noopener noreferrer" id="mls-music-open-link">在网易云打开</a>，' +
          '或先<a href="https://music.163.com/#/login" target="_blank" rel="noopener noreferrer">登录网易云账号</a>后再载入。</p>' +
      '</section>' +
      '<section class="mls-music-panel" id="mls-music-panel-noise" role="tabpanel" aria-labelledby="mls-music-tab-noise" data-panel="noise" hidden>' +
        '<div class="mls-music-sounds" role="group" aria-label="白噪音类型">' +
          Object.keys(SOUNDS).map(function (k) {
            const s = SOUNDS[k];
            return '<button type="button" class="hs-btn hs-btn-md hs-btn-secondary mls-music-sound" ' +
              'data-sound="' + k + '" aria-pressed="false">' +
              '<span class="mls-music-sound-ico" aria-hidden="true">' + s.mark + '</span>' +
              '<span>' + s.label + '</span></button>';
          }).join('') +
        '</div>' +
        '<div class="mls-music-unsupported" id="mls-music-unsupported" hidden></div>' +
        '<div class="mls-music-noise-state" id="mls-music-noise-state">未播放 · 选择一种声音开始</div>' +
        '<div class="mls-music-controls">' +
          '<button type="button" class="hs-btn hs-btn-lg hs-btn-primary mls-music-play" id="mls-music-play">' +
            uiIcon('play') + '<span>播放雨声</span>' +
          '</button>' +
          '<button type="button" class="hs-btn hs-btn-md hs-btn-ghost mls-music-stop" id="mls-music-stop" disabled>' +
            uiIcon('x') + '<span>停止</span>' +
          '</button>' +
        '</div>' +
        '<div class="mls-music-volume">' +
          uiIcon('speaker') +
          '<input class="mls-music-range" id="mls-music-volume" type="range" min="0" max="100" step="1" value="60" aria-label="白噪音音量">' +
          '<span class="mls-music-vol-label" id="mls-music-vol-label">60%</span>' +
        '</div>' +
        '<p class="mls-music-note">雨声、咖啡馆与炉火全部由浏览器本地实时合成，不加载任何音频文件，也不会向服务器上传数据。</p>' +
      '</section>';

    document.body.appendChild(mask);
    document.body.appendChild(panel);

    dom.mask = mask;
    dom.panel = panel;
    dom.status = panel.querySelector('#mls-music-status');
    dom.tabs = Array.prototype.slice.call(panel.querySelectorAll('[data-tab]'));
    dom.panels = Array.prototype.slice.call(panel.querySelectorAll('[data-panel]'));
    dom.kindBtns = Array.prototype.slice.call(panel.querySelectorAll('[data-kind]'));
    dom.input = panel.querySelector('#mls-music-id');
    dom.loadBtn = panel.querySelector('#mls-music-load');
    dom.saveBtn = panel.querySelector('#mls-music-save');
    dom.error = panel.querySelector('#mls-music-error');
    dom.recentList = panel.querySelector('#mls-music-recent-list');
    dom.player = panel.querySelector('#mls-music-player');
    dom.fallback = panel.querySelector('#mls-music-fallback');
    dom.fallbackLink = panel.querySelector('#mls-music-fallback-link');
    dom.openLink = panel.querySelector('#mls-music-open-link');
    dom.noiseState = panel.querySelector('#mls-music-noise-state');
    dom.unsupported = panel.querySelector('#mls-music-unsupported');
    dom.playBtn = panel.querySelector('#mls-music-play');
    dom.stopBtn = panel.querySelector('#mls-music-stop');
    dom.volume = panel.querySelector('#mls-music-volume');
    dom.volLabel = panel.querySelector('#mls-music-vol-label');
    dom.soundBtns = Array.prototype.slice.call(panel.querySelectorAll('[data-sound]'));

    panel.querySelector('#mls-music-close').onclick = function (e) {
      if (state.mini) {
        e.stopPropagation();
        state.mini = false;
        state.netease.loaded = false;
        if (dom.player) dom.player.innerHTML = '';
        closePanel();
        return;
      }
      closePanel();
    };
    mask.onclick = closePanel;
    panel.addEventListener('click', function (e) {
      if (!state.mini) return;
      if (e.target.closest && (e.target.closest('#mls-music-close') || e.target.closest('.mls-music-player'))) return;
      openPanel();
    });

    dom.tabs.forEach(function (b) {
      b.onclick = function () { setTab(b.dataset.tab); };
    });
    dom.kindBtns.forEach(function (b) {
      b.onclick = function () { setKind(b.dataset.kind); };
    });

    dom.loadBtn.onclick = function () {
      loadNetease(dom.input ? dom.input.value : '', state.kind);
    };
    dom.saveBtn.onclick = saveCurrent;
    dom.input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        loadNetease(dom.input.value, state.kind);
      }
    });
    dom.input.addEventListener('input', function () {
      if (dom.error && !dom.error.hidden) setError('');
    });

    dom.recentList.addEventListener('click', function (e) {
      const t = e.target;
      const btn = t && t.closest ? t.closest('[data-recent]') : null;
      if (!btn) return;
      const item = state.recent[parseInt(btn.getAttribute('data-recent'), 10)];
      if (!item) return;
      setKind(item.type);
      if (dom.input) dom.input.value = item.id;
      loadNetease(item.id, item.type);
    });

    dom.soundBtns.forEach(function (b) {
      b.onclick = function () { startSound(b.dataset.sound); };
    });
    dom.playBtn.onclick = togglePlay;
    dom.stopBtn.onclick = stopNoise;
    dom.volume.addEventListener('input', function () {
      setVolume(dom.volume.value);
    });

    window.addEventListener('resize', function () {
      if (state.open) positionPanel();
    });
    document.addEventListener('click', onDocumentClick);
    document.addEventListener('keydown', onDocumentKeydown);
  }

  /* ---------- 标签与类型 ---------- */
  function setTab(name) {
    if (name !== 'noise') name = 'netease';
    dom.tabs.forEach(function (b) {
      const on = b.dataset.tab === name;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
    });
    dom.panels.forEach(function (p) {
      p.hidden = p.dataset.panel !== name;
    });
  }

  function setKind(type) {
    state.kind = type === 'playlist' ? 'playlist' : 'song';
    dom.kindBtns.forEach(function (b) {
      const on = b.dataset.kind === state.kind;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    if (dom.input) {
      dom.input.placeholder = state.kind === 'playlist' ? '输入歌单 ID（纯数字）' : '输入歌曲 ID（纯数字）';
    }
  }

  function setError(msg) {
    if (!dom.error) return;
    dom.error.textContent = msg || '';
    dom.error.hidden = !msg;
  }

  /* ---------- 网易云外链 ---------- */
  function neteaseFrameUrl(type, id) {
    return 'https://music.163.com/outchain/player?type=' + (type === 'playlist' ? '0' : '2') +
      '&id=' + encodeURIComponent(id) + '&auto=0&height=66';
  }
  function neteasePageUrl(type, id) {
    return 'https://music.163.com/#/' + (type === 'playlist' ? 'playlist' : 'song') +
      '?id=' + encodeURIComponent(id);
  }

  function showFallback() {
    if (dom.fallback) dom.fallback.hidden = false;
  }
  function hideFallback() {
    if (dom.fallback) dom.fallback.hidden = true;
  }

  function renderPlayer() {
    if (!dom.player) return;
    if (state.netease.timer) {
      clearTimeout(state.netease.timer);
      state.netease.timer = 0;
    }
    hideFallback();

    const type = state.netease.type;
    const id = state.netease.id;
    const link = neteasePageUrl(type, id);

    dom.player.innerHTML = '';
    const frame = document.createElement('div');
    frame.className = 'mls-music-frame';

    const iframe = document.createElement('iframe');
    iframe.className = 'mls-music-iframe';
    iframe.src = neteaseFrameUrl(type, id);
    iframe.width = '100%';
    iframe.height = '66';
    iframe.frameBorder = '0';
    iframe.loading = 'eager';
    iframe.allow = 'autoplay; encrypted-media';
    iframe.title = '网易云音乐播放器';
    iframe.onload = function () {
      if (state.netease.timer) {
        clearTimeout(state.netease.timer);
        state.netease.timer = 0;
      }
      hideFallback();
    };
    iframe.onerror = showFallback;

    frame.appendChild(iframe);
    dom.player.appendChild(frame);

    if (dom.openLink) dom.openLink.href = link;
    if (dom.fallbackLink) dom.fallbackLink.href = link;

    // 跨域 iframe 无法读取内容；超时未 load 时给出兜底链接。
    state.netease.timer = setTimeout(showFallback, 8000);
  }

  function loadNetease(raw, type) {
    ensureInit();
    if (!dom.panel) return false;
    const id = String(raw == null ? '' : raw).trim();
    if (!/^\d{1,20}$/.test(id)) {
      setError('请输入纯数字的歌曲 ID 或歌单 ID。');
      if (dom.input) {
        try { dom.input.focus(); } catch (e) { /* ignore */ }
      }
      return false;
    }

    setError('');
    const kind = type === 'playlist' ? 'playlist' : 'song';
    state.kind = kind;
    setKind(kind);
    state.netease.id = id;
    state.netease.type = kind;
    state.netease.loaded = true;
    if (dom.input) dom.input.value = id;

    remember(id, kind);
    renderPlayer();
    paintStatus();
    return true;
  }

  function saveCurrent() {
    ensureInit();
    if (!dom.panel) return;
    const id = String((dom.input && dom.input.value) || state.netease.id || '').trim();
    if (!/^\d{1,20}$/.test(id)) {
      setError('请输入纯数字 ID 后再收藏。');
      return;
    }
    remember(id, state.kind);
    setError('');
    toast('已保存到最近 / 收藏');
  }

  /* ---------- 白噪音：Web Audio 本地合成 ---------- */
  function volumeCurve(v) {
    const x = clamp(Number(v) || 0, 0, 100) / 100;
    return Math.pow(x, 1.35) * 0.9;
  }

  function ensureAudio() {
    const a = state.audio;
    if (!a.supported || a.broken) {
      paintStatus();
      return null;
    }
    try {
      if (!a.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) {
          a.supported = false;
          paintStatus();
          return null;
        }
        a.ctx = new AC();
        a.master = a.ctx.createGain();
        a.master.gain.value = volumeCurve(state.volume);
        a.master.connect(a.ctx.destination);
      }
      if (a.ctx.state === 'suspended' && a.ctx.resume) {
        const p = a.ctx.resume();
        if (p && p.catch) p.catch(function () { /* ignore */ });
      }
      return a.ctx;
    } catch (e) {
      console.warn('[music] Web Audio 初始化失败', e);
      a.broken = true;
      paintStatus();
      return null;
    }
  }

  function noiseBuffer(ctx, kind) {
    const a = state.audio;
    if (a.buffers[kind]) return a.buffers[kind];

    const seconds = 3;
    const length = Math.max(1, Math.floor(ctx.sampleRate * seconds));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);

    if (kind === 'brown') {
      let last = 0;
      for (let i = 0; i < length; i++) {
        const white = Math.random() * 2 - 1;
        last = (last + 0.02 * white) / 1.02;
        data[i] = last * 3.2;
      }
    } else {
      for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
    }

    a.buffers[kind] = buffer;
    return buffer;
  }

  function addSource(ctx, nodes, stoppables, buffer) {
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    nodes.push(src);
    stoppables.push(src);
    return src;
  }

  function addFilter(ctx, nodes, type, freq, q) {
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    if (q != null) f.Q.value = q;
    nodes.push(f);
    return f;
  }

  function addGain(ctx, nodes, value) {
    const g = ctx.createGain();
    g.gain.value = value;
    nodes.push(g);
    return g;
  }

  function addLfo(ctx, nodes, stoppables, freq, type, depth, target) {
    const osc = ctx.createOscillator();
    osc.type = type || 'sine';
    osc.frequency.value = freq;
    const gain = ctx.createGain();
    gain.gain.value = depth;
    osc.connect(gain);
    gain.connect(target);
    nodes.push(osc, gain);
    stoppables.push(osc);
    return osc;
  }

  function buildLayer(type) {
    const ctx = state.audio.ctx;
    const out = ctx.createGain();
    out.gain.value = 0;
    out.connect(state.audio.master);

    const nodes = [out];
    const stoppables = [];
    const white = noiseBuffer(ctx, 'white');
    const brown = noiseBuffer(ctx, 'brown');

    try {
      if (type === 'rain') {
        // 雨声：白噪声经高通 + 低通，再叠一层低频棕噪声做雨幕厚度。
        const wet = addSource(ctx, nodes, stoppables, white);
        const hp = addFilter(ctx, nodes, 'highpass', 520, 0.7);
        const lp = addFilter(ctx, nodes, 'lowpass', 8200, 0.8);
        const wetGain = addGain(ctx, nodes, 0.35);
        wet.connect(hp);
        hp.connect(lp);
        lp.connect(wetGain);
        wetGain.connect(out);

        const deep = addSource(ctx, nodes, stoppables, brown);
        const deepLp = addFilter(ctx, nodes, 'lowpass', 260, 0.7);
        const deepGain = addGain(ctx, nodes, 0.18);
        deep.connect(deepLp);
        deepLp.connect(deepGain);
        deepGain.connect(out);
      } else if (type === 'cafe') {
        // 咖啡馆：棕噪声低通 + 极慢的音量波动，模拟室内人声底噪。
        const base = addSource(ctx, nodes, stoppables, brown);
        const lp = addFilter(ctx, nodes, 'lowpass', 1250, 0.6);
        const tone = addGain(ctx, nodes, 1.8);
        base.connect(lp);
        lp.connect(tone);
        tone.connect(out);
        addLfo(ctx, nodes, stoppables, 0.13, 'sine', 0.15, tone.gain);

        const murmur = addSource(ctx, nodes, stoppables, white);
        const bp = addFilter(ctx, nodes, 'bandpass', 620, 0.55);
        const murmurGain = addGain(ctx, nodes, 0.07);
        murmur.connect(bp);
        bp.connect(murmurGain);
        murmurGain.connect(out);
      } else {
        // 炉火：低频棕噪声做炉膛轰鸣，带通白噪声 + 缓慢起伏近似火苗噼啪。
        const base = addSource(ctx, nodes, stoppables, brown);
        const lp = addFilter(ctx, nodes, 'lowpass', 220, 0.8);
        const baseGain = addGain(ctx, nodes, 3.6);
        base.connect(lp);
        lp.connect(baseGain);
        baseGain.connect(out);

        const crackle = addSource(ctx, nodes, stoppables, white);
        const bp = addFilter(ctx, nodes, 'bandpass', 1050, 1.1);
        const flicker = addGain(ctx, nodes, 0.24);
        crackle.connect(bp);
        bp.connect(flicker);
        flicker.connect(out);
        addLfo(ctx, nodes, stoppables, 0.7, 'sine', 0.045, flicker.gain);
        addLfo(ctx, nodes, stoppables, 2.3, 'triangle', 0.028, flicker.gain);
      }
    } catch (e) {
      stoppables.forEach(function (s) { try { s.stop(); } catch (err) { /* ignore */ } });
      nodes.forEach(function (n) { try { n.disconnect(); } catch (err) { /* ignore */ } });
      throw e;
    }

    stoppables.forEach(function (s) { try { s.start(); } catch (e) { /* ignore */ } });

    const now = ctx.currentTime;
    try {
      out.gain.setValueAtTime(0, now);
      out.gain.linearRampToValueAtTime(1, now + 0.35);
    } catch (e) {
      out.gain.value = 1;
    }

    return {
      type: type,
      out: out,
      nodes: nodes,
      stoppables: stoppables,
      cleanup: function () {
        stoppables.forEach(function (s) { try { s.stop(); } catch (e) { /* ignore */ } });
        nodes.forEach(function (n) { try { n.disconnect(); } catch (e) { /* ignore */ } });
      }
    };
  }

  function rampGain(param, target, seconds) {
    const ctx = state.audio.ctx;
    if (!ctx || !param) return;
    const now = ctx.currentTime;
    const to = Math.max(0.0001, target);
    try {
      param.cancelScheduledValues(now);
      param.setValueAtTime(Math.max(0.0001, param.value), now);
      param.linearRampToValueAtTime(to, now + seconds);
    } catch (e) { /* ignore */ }
  }

  function retireLayer(layer, seconds) {
    if (!layer) return;
    rampGain(layer.out.gain, 0.0001, seconds);
    setTimeout(function () {
      try { layer.cleanup(); } catch (e) { /* ignore */ }
    }, Math.round((seconds + 0.08) * 1000));
  }

  function startSound(type) {
    ensureInit();
    if (!SOUNDS[type]) type = 'rain';

    const ctx = ensureAudio();
    if (!ctx) return;

    const a = state.audio;
    const old = a.layer;
    a.type = type;

    if (old && old.type === type) {
      a.playing = true;
      rampGain(old.out.gain, 1, 0.25);
      paintStatus();
      return;
    }

    if (old) {
      a.layer = null;
      retireLayer(old, 0.24);
    }

    let layer = null;
    try {
      layer = buildLayer(type);
    } catch (e) {
      console.warn('[music] 白噪音合成失败', e);
      a.broken = true;
      a.playing = false;
      toast('白噪音启动失败，可能是浏览器限制');
      paintStatus();
      return;
    }

    a.layer = layer;
    a.playing = true;
    paintStatus();
  }

  function pauseSound() {
    const a = state.audio;
    if (!a.playing) return;
    a.playing = false;
    if (a.layer) rampGain(a.layer.out.gain, 0.0001, 0.18);
    paintStatus();
  }

  function stopNoise() {
    const a = state.audio;
    const layer = a.layer;
    a.layer = null;
    a.playing = false;
    if (layer) retireLayer(layer, 0.2);
    paintStatus();
  }

  function togglePlay() {
    ensureInit();
    const a = state.audio;
    if (!a.supported || a.broken) {
      paintStatus();
      return;
    }
    if (a.playing) pauseSound();
    else startSound(a.type || 'rain');
  }

  function setVolume(v) {
    state.volume = clamp(Math.round(Number(v) || 0), 0, 100);
    if (dom.volume) {
      dom.volume.value = String(state.volume);
      dom.volume.setAttribute('aria-valuetext', state.volume + '%');
    }
    if (dom.volLabel) dom.volLabel.textContent = state.volume + '%';
    safeSet(KEY_VOLUME, String(state.volume));

    const a = state.audio;
    if (a.ctx && a.master) {
      const now = a.ctx.currentTime;
      try {
        a.master.gain.cancelScheduledValues(now);
        a.master.gain.setTargetAtTime(volumeCurve(state.volume), now, 0.04);
      } catch (e) {
        a.master.gain.value = volumeCurve(state.volume);
      }
    }
  }

  /* ---------- 统一状态绘制 ---------- */
  function paintStatus() {
    const a = state.audio;
    const sound = a.type && SOUNDS[a.type] ? SOUNDS[a.type].label : '';
    let status = '未播放';
    let live = false;

    if (a.playing) {
      status = '白噪音 · ' + sound;
      live = true;
    } else if (a.layer) {
      status = '白噪音已暂停';
    } else if (state.netease.loaded) {
      status = '网易云 · ' + (state.netease.type === 'playlist' ? '歌单' : '单曲') + '已载入';
    }

    if (dom.status) {
      dom.status.textContent = status;
      dom.status.classList.toggle('is-live', live);
    }

    if (dom.noiseState) {
      let text = '未播放 · 选择一种声音开始';
      if (!a.supported || a.broken) text = '当前浏览器无法播放白噪音';
      else if (a.playing) text = '正在播放 · ' + sound;
      else if (a.layer) text = '已暂停 · ' + sound;
      else if (a.type) text = '已选择 · ' + sound + '，点击播放开始';
      dom.noiseState.textContent = text;
    }

    if (dom.playBtn) {
      const label = a.playing
        ? '暂停' + sound
        : (a.layer ? '继续' : '播放') + (sound || '白噪音');
      dom.playBtn.innerHTML = uiIcon(a.playing ? 'pause' : 'play') +
        '<span>' + esc(label) + '</span>';
      dom.playBtn.classList.toggle('is-playing', a.playing);
      dom.playBtn.disabled = !a.supported || a.broken;
    }

    if (dom.stopBtn) dom.stopBtn.disabled = !a.layer;

    if (dom.soundBtns) {
      dom.soundBtns.forEach(function (b) {
        const on = b.dataset.sound === a.type;
        b.classList.toggle('is-on', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
        b.disabled = !a.supported || a.broken;
      });
    }

    if (dom.unsupported) {
      const bad = !a.supported || a.broken;
      dom.unsupported.hidden = !bad;
      if (bad) {
        dom.unsupported.textContent = a.supported
          ? '白噪音启动失败：当前浏览器限制了 Web Audio，网易云外链仍可正常使用。'
          : '当前浏览器不支持 Web Audio，白噪音暂时无法播放；网易云外链仍可正常使用。';
      }
    }

    if (state.button) {
      state.button.classList.toggle('is-playing', !!a.playing);
      state.button.setAttribute('aria-label', a.playing ? '学习电台（' + sound + '播放中）' : '学习电台');
      state.button.title = a.playing ? '学习电台 · ' + sound + '播放中' : '学习电台';
    }
  }

  /* ---------- 面板开合 ---------- */
  function isMobile() {
    if (window.matchMedia) return window.matchMedia('(max-width: 860px)').matches;
    return window.innerWidth <= 860;
  }

  function positionPanel() {
    if (!dom.panel || !state.button) return;
    if (isMobile()) return;
    const r = state.button.getBoundingClientRect();
    const top = Math.max(8, Math.round(r.bottom + 8));
    const width = Math.min(392, window.innerWidth - 24);
    const wanted = Math.max(12, Math.round(window.innerWidth - r.right));
    const right = Math.min(window.innerWidth - width - 12, wanted);
    dom.panel.style.top = top + 'px';
    dom.panel.style.right = Math.max(12, right) + 'px';
    dom.panel.style.left = 'auto';
    dom.panel.style.maxHeight = Math.max(120, window.innerHeight - top - 12) + 'px';
  }

  function openPanel() {
    ensureInit();
    if (!dom.panel) return;
    state.open = true;
    state.mini = false;
    dom.panel.classList.remove('is-mini');
    positionPanel();
    dom.panel.classList.add('is-open');
    dom.panel.setAttribute('aria-hidden', 'false');
    if (dom.mask) dom.mask.classList.add('is-open');
    if (state.button) state.button.setAttribute('aria-expanded', 'true');
    paintStatus();
  }

  function minimizePanel() {
    if (!dom.panel) return;
    state.open = false;
    state.mini = true;
    dom.panel.classList.remove('is-open');
    dom.panel.classList.add('is-mini');
    dom.panel.setAttribute('aria-hidden', 'false');
    dom.panel.style.inset = 'auto';
    dom.panel.style.maxHeight = '';
    if (dom.mask) dom.mask.classList.remove('is-open');
    if (state.button) state.button.setAttribute('aria-expanded', 'false');
  }

  function closePanel() {
    if (!dom.panel || (!state.open && !state.mini)) return;
    // 已载入网易云播放器时，关闭面板改为右下角悬浮播放器，音频 iframe 不销毁。
    if (state.netease.loaded && !state.mini) { minimizePanel(); return; }
    state.open = false;
    state.mini = false;
    if (dom.panel.contains(document.activeElement) && state.button && state.button.focus) {
      try { state.button.focus(); } catch (e) { /* ignore */ }
    }
    dom.panel.classList.remove('is-open', 'is-mini');
    dom.panel.setAttribute('aria-hidden', 'true');
    if (dom.mask) dom.mask.classList.remove('is-open');
    if (state.button) state.button.setAttribute('aria-expanded', 'false');
  }

  function togglePanel() {
    if (state.open) closePanel();
    else openPanel();
  }

  function onDocumentClick(e) {
    if (!state.open) return;
    const t = e.target;
    if (dom.panel && t && dom.panel.contains(t)) return;
    if (state.button && t && (t === state.button || state.button.contains(t))) return;
    closePanel();
  }

  function onDocumentKeydown(e) {
    if (e.key !== 'Escape' || !state.open) return;
    closePanel();
  }

  /* ---------- 顶栏按钮与初始化 ---------- */
  function bindButton(selector) {
    let btn = null;
    if (typeof selector === 'string') btn = document.querySelector(selector);
    else if (selector && selector.addEventListener) btn = selector;

    if (!btn) {
      console.warn('[music] 未找到学习电台按钮：', selector || '#btn-music');
      return;
    }
    if (state.button === btn) return;

    if (state.button && state.buttonHandler) {
      state.button.removeEventListener('click', state.buttonHandler);
      state.button.classList.remove('mls-music-btn', 'is-playing');
      state.button.removeAttribute('aria-expanded');
      state.button.removeAttribute('aria-controls');
      state.button.removeAttribute('aria-haspopup');
    }

    state.button = btn;
    state.buttonHandler = function (e) {
      if (e) e.preventDefault();
      togglePanel();
    };

    btn.classList.add('mls-music-btn');
    btn.setAttribute('aria-haspopup', 'dialog');
    btn.setAttribute('aria-expanded', state.open ? 'true' : 'false');
    btn.setAttribute('aria-controls', PANEL_ID);
    btn.addEventListener('click', state.buttonHandler);
    paintStatus();
  }

  function init(opts) {
    opts = opts || {};
    if (!document.body) {
      document.addEventListener('DOMContentLoaded', function () { init(opts); }, { once: true });
      return api;
    }

    if (!state.inited) {
      state.inited = true;
      loadVolume();
      state.audio.supported = !!(window.AudioContext || window.webkitAudioContext);
      loadRecent();
      build();
      setTab('netease');
      setKind('song');
      renderRecent();
      setVolume(state.volume);
      paintStatus();
    }

    bindButton(opts.button || '#btn-music');
    return api;
  }

  function ensureInit() {
    if (!state.inited) init({});
  }

  const api = {
    init: init,
    open: openPanel,
    close: closePanel,
    toggle: togglePanel,
    stop: function () { ensureInit(); stopNoise(); },
    disable: function () { closePanel(); try { ensureInit(); stopNoise(); } catch (e) { } }
  };

  MLS.music = api;
})();
