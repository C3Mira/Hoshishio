/* course/labs.js —— 演示实验室（window.MLS.labs）
   四个纯 Canvas 演示：切线斜率 / 定积分矩形逼近 / 矩阵线性变换 / 正态分布曲线。
   无外部依赖，不修改页面其它模块；参数与图形、数值实时联动。 */
(function () {
  'use strict';
  var MLS = window.MLS = window.MLS || {};

  var esc = (MLS.util && MLS.util.esc) || function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };

  /* ---------------- 知识点匹配 ---------------- */
  var RULES = [
    { kind: 'tangent', re: /切线|导数|斜率|微分|求导/ },
    { kind: 'integral', re: /定积分|积分|面积|黎曼|曲边/ },
    { kind: 'matrix', re: /矩阵|线性变换|行列式|特征值|向量组/ },
    { kind: 'normal', re: /正态|分布|密度|标准差|期望|方差|中心极限/ }
  ];

  function matchKind(kp) {
    if (!kp) return '';
    var tags = Array.isArray(kp.tags) ? kp.tags.join(' ') : '';
    var text = String(kp.name || '') + '\n' + tags + '\n' + String(kp.summary || '');
    for (var i = 0; i < RULES.length; i++) {
      if (RULES[i].re.test(text)) return RULES[i].kind;
    }
    return '';
  }

  /* ---------------- 通用小工具 ---------------- */
  var uidSeq = 0;
  function nextId(prefix) { return 'mlab-' + prefix + '-' + (++uidSeq); }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function numText(v) {
    if (!isFinite(v)) return '0';
    return String(Math.round(v * 1e6) / 1e6);
  }
  function sig(x, digits) {
    var n = digits || 4;
    if (x == null || !isFinite(x)) return '—';
    if (Math.abs(x) < 1e-12) return '0';
    if (x === 0) return '0';
    var a = Math.abs(x);
    if (a >= 1e6 || a < 1e-4) {
      return x.toExponential(n - 1).replace(/\.0+e/, 'e').replace(/(\.\d*?)0+e/, '$1e');
    }
    return String(Number(x.toPrecision(n)));
  }
  function tickText(v) {
    if (!isFinite(v)) return '';
    if (Math.abs(v) < 1e-9) return '0';
    var a = Math.abs(v);
    if (a >= 10000 || a < 0.001) {
      return String(v.toExponential(1)).replace('.0e', 'e').replace('e+', 'e');
    }
    return String(Number(v.toPrecision(3)));
  }
  function reducedMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }
  function niceTicks(min, max, count) {
    var n = count || 5;
    if (!(max > min)) return [min];
    var raw = (max - min) / n;
    var mag = Math.pow(10, Math.floor(Math.log(raw) / Math.LN10));
    var norm = raw / mag;
    var step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag;
    var start = Math.ceil(min / step - 1e-9) * step;
    var out = [];
    for (var i = 0; i < 60; i++) {
      var v = start + i * step;
      if (v > max + step * 1e-6) break;
      out.push(Math.abs(v) < step * 1e-9 ? 0 : v);
    }
    return out;
  }

  /* ---------------- 主题色与 Canvas ---------------- */
  function readColors(root) {
    var cs = window.getComputedStyle(root);
    function get(name, fallback) {
      var v = (cs.getPropertyValue(name) || '').trim();
      return v || fallback;
    }
    return {
      brand: get('--brand', '#8B5CF6'),
      accent: get('--brand-3', '#3B82F6'),
      sub: get('--sub', '#6f6885'),
      line: get('--line', '#ece7f7'),
      ink: get('--ink', '#241f36'),
      card: get('--card', '#ffffff')
    };
  }
  function rgba(color, alpha) {
    var s = String(color == null ? '' : color).trim();
    var r, g, b;
    if (s.charAt(0) === '#') {
      var hex = s.slice(1);
      if (hex.length === 3) hex = hex.charAt(0) + hex.charAt(0) + hex.charAt(1) + hex.charAt(1) + hex.charAt(2) + hex.charAt(2);
      if (hex.length >= 6) {
        r = parseInt(hex.slice(0, 2), 16);
        g = parseInt(hex.slice(2, 4), 16);
        b = parseInt(hex.slice(4, 6), 16);
      }
    } else {
      var m = s.match(/rgba?\(([^)]+)\)/i);
      if (m) {
        var p = m[1].split(/[,\s/]+/).filter(Boolean).map(parseFloat);
        r = p[0]; g = p[1]; b = p[2];
      }
    }
    if (r == null || g == null || b == null || !isFinite(r) || !isFinite(g) || !isFinite(b)) return s;
    return 'rgba(' + r + ',' + g + ',' + b + ',' + alpha + ')';
  }
  function paintCanvas(canvas) {
    var rect = canvas.getBoundingClientRect();
    var w = Math.max(1, Math.round(rect.width));
    var h = Math.max(1, Math.round(rect.height));
    var dpr = Math.min(3, window.devicePixelRatio || 1);
    var pw = Math.max(1, Math.round(w * dpr));
    var ph = Math.max(1, Math.round(h * dpr));
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    var ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    return { ctx: ctx, w: w, h: h };
  }
  function setFont(ctx, size, weight) {
    ctx.font = (weight || 600) + ' ' + size + 'px "MiSans","PingFang SC","Microsoft YaHei",system-ui,sans-serif';
  }
  function strokeLine(ctx, x1, y1, x2, y2, color, width, dash) {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = width == null ? 1 : width;
    if (dash) ctx.setLineDash(dash);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.restore();
  }
  function clipRect(ctx, r) {
    ctx.beginPath();
    ctx.rect(r.x, r.y, r.w, r.h);
    ctx.clip();
  }
  function drawArrow(ctx, x1, y1, x2, y2, color, width) {
    var dx = x2 - x1, dy = y2 - y1;
    var len = Math.sqrt(dx * dx + dy * dy);
    var w = width || 2;
    if (len < 1) {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x1, y1, Math.max(2.5, w), 0, Math.PI * 2);
      ctx.fill();
      return;
    }
    var ang = Math.atan2(dy, dx);
    var head = Math.min(11, Math.max(6, len * 0.34));
    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = w;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2 - Math.cos(ang) * head * 0.7, y2 - Math.sin(ang) * head * 0.7);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - head * Math.cos(ang - 0.42), y2 - head * Math.sin(ang - 0.42));
    ctx.lineTo(x2 - head * Math.cos(ang + 0.42), y2 - head * Math.sin(ang + 0.42));
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  /* ---------------- 实例生命周期 ---------------- */
  var instances = new Set();
  var sweeper = null;

  function sweepInstances() {
    Array.from(instances).forEach(function (inst) {
      if (!inst.root || !inst.root.isConnected) inst.destroy();
    });
  }
  function ensureSweeper() {
    if (sweeper || !window.MutationObserver) return;
    var view = document.getElementById('view');
    if (!view) return;
    sweeper = new MutationObserver(sweepInstances);
    sweeper.observe(view, { childList: true, subtree: true });
  }
  if (window.addEventListener) {
    window.addEventListener('hashchange', function () {
      setTimeout(sweepInstances, 0);
      setTimeout(sweepInstances, 200);
    });
    window.addEventListener('pagehide', function (e) {
      if (e && e.persisted) return;
      Array.from(instances).forEach(function (inst) { inst.destroy(); });
    });
  }

  function live(root, draw, onDestroy) {
    var disposed = false;
    var wrap = root.querySelector('.lab-canvas-wrap');
    var ro = null;
    var onResize = null;

    if (window.ResizeObserver && wrap) {
      ro = new ResizeObserver(function () {
        if (!disposed && root.isConnected) draw();
      });
      ro.observe(wrap);
    } else {
      onResize = function () {
        if (!disposed && root.isConnected) draw();
      };
      window.addEventListener('resize', onResize);
    }

    var mo = null;
    if (window.MutationObserver) {
      mo = new MutationObserver(function () {
        if (!disposed && root.isConnected) draw();
      });
      mo.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    }

    var inst = {
      root: root,
      destroy: function () {
        if (disposed) return;
        disposed = true;
        if (ro) ro.disconnect();
        if (mo) mo.disconnect();
        if (onResize) window.removeEventListener('resize', onResize);
        try { if (onDestroy) onDestroy(); } catch (e) { /* 忽略销毁异常 */ }
        instances.delete(inst);
      }
    };
    instances.add(inst);
    ensureSweeper();
    requestAnimationFrame(function () {
      if (!disposed && root.isConnected) draw();
    });
    return inst;
  }

  function finishMount(slot, card, draw, onDestroy) {
    while (slot.firstChild) slot.removeChild(slot.firstChild);
    slot.appendChild(card);
    var inst = live(card, draw, onDestroy);
    draw();
    return inst;
  }

  /* ---------------- 通用 DOM 片段 ---------------- */
  function makeShell(id, kind, label, title, blurb, canvasLabel) {
    var card = document.createElement('section');
    card.className = 'lab-card lab-card-' + kind;
    card.setAttribute('aria-labelledby', id + '-title');
    card.innerHTML =
      '<header class="lab-head">' +
        '<div class="lab-head-main">' +
          '<div class="lab-eyebrow">' +
            '<span class="lab-labtag">🧪 演示实验室</span>' +
            '<span class="tag purple">' + esc(label) + '</span>' +
          '</div>' +
          '<h3 class="lab-title" id="' + id + '-title">' + esc(title) + '</h3>' +
          '<p class="lab-blurb">' + esc(blurb) + '</p>' +
          '<p class="lab-hint">拖动参数，图形与数值会实时同步</p>' +
        '</div>' +
        '<button type="button" class="btn sm lab-reset" data-lab-reset title="恢复默认参数">↺ 重置</button>' +
      '</header>' +
      '<div class="lab-canvas-wrap">' +
        '<canvas class="lab-canvas" role="img" aria-label="' + esc(canvasLabel) + '"></canvas>' +
      '</div>' +
      '<div class="lab-canvas-note"></div>' +
      '<div class="lab-controls"></div>' +
      '<div class="lab-meters" role="group" aria-label="数值仪表盘"></div>' +
      '<div class="lab-extra"></div>' +
      '<div class="lab-anim-note mini"></div>';
    return card;
  }

  function paramHtml(id, label, min, max, step, value) {
    return '<div class="lab-param">' +
      '<div class="lab-param-head">' +
        '<label for="' + id + '-r">' + esc(label) + '</label>' +
        '<output class="lab-out" id="' + id + '-out" for="' + id + '-r ' + id + '-n">' + esc(sig(value)) + '</output>' +
      '</div>' +
      '<input type="range" class="lab-range" id="' + id + '-r" min="' + min + '" max="' + max + '" step="' + step + '" value="' + numText(value) + '">' +
      '<input type="number" class="lab-num" id="' + id + '-n" min="' + min + '" max="' + max + '" step="' + step + '" value="' + numText(value) + '" inputmode="decimal" aria-label="' + esc(label) + '（数字输入）">' +
    '</div>';
  }

  function bindParam(card, id, cfg) {
    var range = card.querySelector('#' + id + '-r');
    var num = card.querySelector('#' + id + '-n');
    var out = card.querySelector('#' + id + '-out');
    if (!range || !num || !out) return { sync: function () {} };

    function show(v, rewriteNum) {
      range.value = String(v);
      out.textContent = cfg.format ? cfg.format(v) : sig(v);
      if (rewriteNum) num.value = numText(v);
    }
    function apply(raw, source) {
      var v = typeof raw === 'number' ? raw : parseFloat(raw);
      if (!isFinite(v)) return false;
      v = clamp(v, cfg.min, cfg.max);
      if (cfg.integer) v = Math.round(v);
      cfg.set(v);
      show(v, source !== 'num');
      if (cfg.onChange) cfg.onChange(v);
      return true;
    }

    range.addEventListener('input', function () { apply(range.value, 'range'); });
    num.addEventListener('input', function () {
      var raw = num.value.trim();
      if (!raw || raw === '-' || raw === '.' || raw === '-.') return;
      var v = parseFloat(raw);
      if (!isFinite(v) || v < cfg.min || v > cfg.max) return;
      apply(v, 'num');
    });
    num.addEventListener('change', function () {
      var v = parseFloat(num.value);
      apply(isFinite(v) ? v : cfg.get(), 'change');
    });

    show(cfg.get(), true);
    return {
      sync: function () { show(cfg.get(), true); },
      set: function (v) { apply(v, 'api'); }
    };
  }

  function meterHtml(id, label, value, note, cls) {
    return '<div class="lab-meter' + (cls ? ' ' + cls : '') + '">' +
      '<span class="lab-meter-label">' + esc(label) + '</span>' +
      '<b class="lab-meter-value" id="' + id + '">' + esc(value == null ? '' : value) + '</b>' +
      (note != null ? '<span class="lab-meter-note mini" id="' + id + '-note">' + esc(note) + '</span>' : '') +
    '</div>';
  }

  function setText(root, id, text) {
    var el = root.querySelector('#' + id);
    if (el) el.textContent = text;
  }

  /* ================= 1. 切线斜率 ================= */
  var TANGENT_FNS = {
    quad: { label: 'x²', f: function (x) { return x * x; }, df: function (x) { return 2 * x; }, yr: [-2.5, 11] },
    cube: { label: 'x³', f: function (x) { return x * x * x; }, df: function (x) { return 3 * x * x; }, yr: [-32, 32] },
    sin: { label: 'sin x', f: Math.sin, df: Math.cos, yr: [-1.8, 1.8] }
  };

  var tangentLab = {
    mount: function (slot) {
      var id = nextId('tan');
      var card = makeShell(id, 'tangent', '切线斜率', '切线与导数：割线无限逼近',
        '拖动切点，观察切线斜率随位置变化；再让割线的一端不断靠近切点。',
        '函数曲线、切点、切线与割线');
      var st = { fn: 'quad', x0: 1, h: 0.8, secant: false };
      var controls = card.querySelector('.lab-controls');
      var meters = card.querySelector('.lab-meters');

      controls.innerHTML =
        '<div class="lab-selects">' +
          '<label class="lab-select"><span class="lab-control-label">函数</span>' +
            '<select class="lab-select-input" id="' + id + '-fn">' +
              '<option value="quad">f(x) = x²</option>' +
              '<option value="cube">f(x) = x³</option>' +
              '<option value="sin">f(x) = sin x</option>' +
            '</select>' +
          '</label>' +
        '</div>' +
        paramHtml(id + '-x0', 'x₀（切点横坐标）', -3, 3, 0.01, st.x0) +
        '<div class="lab-actions">' +
          '<button type="button" class="btn sm" id="' + id + '-anim" aria-pressed="false">▶ 割线 → 切线</button>' +
          '<span class="mini">h 从 0.8 缩小到 0.001，观察割线斜率趋近导数</span>' +
        '</div>';

      meters.innerHTML =
        meterHtml(id + '-mx0', '切点 x₀', sig(st.x0), '当前切点横坐标') +
        meterHtml(id + '-mf', 'f(x₀)', sig(1), '切点纵坐标') +
        meterHtml(id + '-md', 'f′(x₀)', sig(2), '切线斜率') +
        meterHtml(id + '-meq', '切线方程', 'y = 1 + 2(x − 1)', '点斜式', 'lab-meter-wide');

      var canvas = card.querySelector('canvas');
      var noteEl = card.querySelector('.lab-canvas-note');
      var animNote = card.querySelector('.lab-anim-note');
      var animBtn = card.querySelector('#' + id + '-anim');
      var fnSel = card.querySelector('#' + id + '-fn');
      var raf = 0;
      var animStart = 0;

      function draw() {
        var F = TANGENT_FNS[st.fn];
        var c = readColors(card);
        var fit = paintCanvas(canvas);
        var ctx = fit.ctx, w = fit.w, h = fit.h;
        var pad = { l: w < 460 ? 38 : 48, r: 16, t: 24, b: 34 };
        var xr = [-3.25, 3.25];
        var yr = F.yr;
        var pw = w - pad.l - pad.r;
        var ph = h - pad.t - pad.b;
        if (pw < 40 || ph < 40) return;
        var mx = function (x) { return pad.l + (x - xr[0]) / (xr[1] - xr[0]) * pw; };
        var my = function (y) { return pad.t + (yr[1] - y) / (yr[1] - yr[0]) * ph; };
        var plot = { x: pad.l, y: pad.t, w: pw, h: ph };

        ctx.fillStyle = c.card;
        ctx.fillRect(0, 0, w, h);

        var yticks = niceTicks(yr[0], yr[1], st.fn === 'quad' ? 5 : 7);
        for (var gx = -3; gx <= 3; gx++) {
          if (gx === 0) continue;
          strokeLine(ctx, mx(gx), pad.t, mx(gx), h - pad.b, c.line, 1);
        }
        for (var yi = 0; yi < yticks.length; yi++) {
          if (Math.abs(yticks[yi]) < 1e-9) continue;
          strokeLine(ctx, pad.l, my(yticks[yi]), w - pad.r, my(yticks[yi]), c.line, 1);
        }

        var ax = mx(0), ay = my(0);
        strokeLine(ctx, pad.l, ay, w - pad.r, ay, rgba(c.ink, 0.42), 1.2);
        strokeLine(ctx, ax, pad.t, ax, h - pad.b, rgba(c.ink, 0.42), 1.2);

        setFont(ctx, 11, 600);
        ctx.fillStyle = c.sub;
        ctx.textBaseline = 'top';
        ctx.textAlign = 'center';
        for (var tx = -3; tx <= 3; tx++) {
          if (tx === 0) continue;
          ctx.fillText(String(tx), mx(tx), h - pad.b + 8);
        }
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        for (var yl = 0; yl < yticks.length; yl++) {
          if (Math.abs(yticks[yl]) < 1e-9) continue;
          ctx.fillText(tickText(yticks[yl]), pad.l - 7, my(yticks[yl]));
        }
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText('y', ax + 6, pad.t + 8);
        ctx.textAlign = 'right';
        ctx.fillText('x', w - pad.r, ay - 10);

        var x0 = st.x0;
        var y0 = F.f(x0);
        var m = F.df(x0);

        ctx.save();
        clipRect(ctx, plot);

        if (st.secant) {
          var hh = st.h;
          var y1 = F.f(x0 + hh);
          var ms = (y1 - y0) / hh;
          var sy1 = y0 + ms * (xr[0] - x0);
          var sy2 = y0 + ms * (xr[1] - x0);
          strokeLine(ctx, mx(xr[0]), my(sy1), mx(xr[1]), my(sy2), rgba(c.sub, 0.82), 1.6, [6, 4]);
          ctx.beginPath();
          ctx.arc(mx(x0 + hh), my(y1), 3.4, 0, Math.PI * 2);
          ctx.fillStyle = c.sub;
          ctx.fill();
          ctx.lineWidth = 1.6;
          ctx.strokeStyle = c.card;
          ctx.stroke();
        }

        var ty1 = y0 + m * (xr[0] - x0);
        var ty2 = y0 + m * (xr[1] - x0);
        strokeLine(ctx, mx(xr[0]), my(ty1), mx(xr[1]), my(ty2), c.accent, 2.1);

        ctx.beginPath();
        var steps = 360;
        for (var i = 0; i <= steps; i++) {
          var xx = xr[0] + (xr[1] - xr[0]) * i / steps;
          var yy = F.f(xx);
          if (i === 0) ctx.moveTo(mx(xx), my(yy));
          else ctx.lineTo(mx(xx), my(yy));
        }
        ctx.strokeStyle = c.brand;
        ctx.lineWidth = 2.4;
        ctx.lineJoin = 'round';
        ctx.stroke();
        ctx.restore();

        var px = mx(x0), py = my(y0);
        ctx.beginPath();
        ctx.arc(px, py, 5.6, 0, Math.PI * 2);
        ctx.fillStyle = c.brand;
        ctx.fill();
        ctx.lineWidth = 2.6;
        ctx.strokeStyle = c.card;
        ctx.stroke();
        setFont(ctx, 11, 800);
        ctx.fillStyle = c.brand;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'bottom';
        ctx.fillText('P', px + 8, py - 5);

        noteEl.textContent = 'f(x) = ' + F.label + ' · 切线斜率 = ' + sig(m);
        canvas.setAttribute('aria-label',
          '函数 f(x) = ' + F.label + ' 在 x₀ = ' + sig(x0) + ' 处的切线，斜率为 ' + sig(m) + '。');
      }

      function updateMeters() {
        var F = TANGENT_FNS[st.fn];
        var y0 = F.f(st.x0);
        var m = F.df(st.x0);
        setText(card, id + '-mx0', sig(st.x0));
        setText(card, id + '-mf', sig(y0));
        setText(card, id + '-md', sig(m));
        setText(card, id + '-meq',
          'y = ' + sig(y0) + (m < 0 ? ' − ' : ' + ') + sig(Math.abs(m)) + '(x − ' + sig(st.x0) + ')');
      }

      function secantSlope() {
        var F = TANGENT_FNS[st.fn];
        return (F.f(st.x0 + st.h) - F.f(st.x0)) / st.h;
      }

      function updateAnimNote() {
        var F = TANGENT_FNS[st.fn];
        if (!st.secant) {
          animNote.textContent = '点「割线 → 切线」：让割线另一端的 h 从 0.8 逐渐缩小到 0.001，割线斜率会趋近 f′(x₀)。';
          animNote.className = 'lab-anim-note mini';
          return;
        }
        var s = secantSlope();
        var d = F.df(st.x0);
        var gap = Math.abs(s - d);
        animNote.textContent = 'h = ' + sig(st.h) + '，割线斜率 = ' + sig(s) + '，f′(x₀) = ' + sig(d) +
          '，差距 = ' + sig(gap) + '。';
        animNote.className = 'lab-anim-note mini' + (gap < 0.01 ? ' is-ok' : '');
      }

      function setAnimBtn(mode) {
        animBtn.classList.toggle('lab-anim-running', mode === 'running');
        if (mode === 'running') {
          animBtn.textContent = '⏹ 停止';
          animBtn.setAttribute('aria-pressed', 'true');
        } else if (mode === 'done') {
          animBtn.textContent = '▶ 再演示一次';
          animBtn.setAttribute('aria-pressed', 'false');
        } else {
          animBtn.textContent = '▶ 割线 → 切线';
          animBtn.setAttribute('aria-pressed', 'false');
        }
      }

      function resetAnim() {
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
        animStart = 0;
        st.h = 0.8;
        st.secant = false;
        setAnimBtn('idle');
      }

      function refresh() {
        draw();
        updateMeters();
        updateAnimNote();
      }

      function stepAnim(ts) {
        if (!animStart) animStart = ts;
        var p = Math.min(1, (ts - animStart) / 2400);
        var ease = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
        st.h = 0.8 * Math.pow(0.001 / 0.8, ease);
        draw();
        updateAnimNote();
        if (p < 1) {
          raf = requestAnimationFrame(stepAnim);
        } else {
          raf = 0;
          st.h = 0.001;
          setAnimBtn('done');
          draw();
          updateAnimNote();
        }
      }

      function startAnim() {
        if (raf) {
          /* 再点一次：停在当前 h，保留割线，便于观察中间状态 */
          cancelAnimationFrame(raf);
          raf = 0;
          setAnimBtn('done');
          refresh();
          return;
        }
        if (reducedMotion()) {
          st.h = 0.001;
          st.secant = true;
          setAnimBtn('done');
          refresh();
          animNote.textContent = '已按系统「减少动态效果」设置，直接跳到 h = 0.001：割线斜率 ≈ f′(x₀)。';
          return;
        }
        st.h = 0.8;
        st.secant = true;
        animStart = 0;
        setAnimBtn('running');
        raf = requestAnimationFrame(stepAnim);
      }

      var x0ctl = bindParam(card, id + '-x0', {
        min: -3, max: 3, step: 0.01,
        get: function () { return st.x0; },
        set: function (v) { st.x0 = v; },
        onChange: function () { resetAnim(); refresh(); }
      });

      fnSel.addEventListener('change', function () {
        st.fn = fnSel.value;
        resetAnim();
        refresh();
      });
      animBtn.addEventListener('click', startAnim);
      card.querySelector('[data-lab-reset]').addEventListener('click', function () {
        st.fn = 'quad';
        st.x0 = 1;
        resetAnim();
        fnSel.value = 'quad';
        x0ctl.sync();
        refresh();
      });

      return finishMount(slot, card, refresh, function () {
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
      });
    }
  };

  /* ================= 2. 定积分矩形逼近 ================= */
  var INTEGRAL_FNS = {
    quad: {
      label: 'x²',
      f: function (x) { return x * x; },
      exact: function (b) { return b * b * b / 3; },
      max: function (b) { return b * b; },
      exactText: function (b) { return b === 1 ? '∫₀¹ x² dx = 1/3' : '∫₀² x² dx = 8/3'; }
    },
    sin: {
      label: 'sin x',
      f: Math.sin,
      exact: function (b) { return 1 - Math.cos(b); },
      max: function (b) { return b > Math.PI / 2 ? 1 : Math.sin(b); },
      exactText: function (b) { return b === 1 ? '∫₀¹ sin x dx = 1 − cos 1' : '∫₀² sin x dx = 1 − cos 2'; }
    }
  };
  var MODE_NAME = { left: '左端点', mid: '中点', right: '右端点' };

  var integralLab = {
    mount: function (slot) {
      var id = nextId('int');
      var card = makeShell(id, 'integral', '定积分', '定积分：用矩形把曲边梯形铺满',
        '把曲线下的面积切成 n 个矩形，比较矩形面积和与精确积分值。',
        '函数曲线、坐标轴与 n 个逼近矩形');
      var st = { fn: 'quad', b: 1, n: 8, mode: 'mid' };
      var controls = card.querySelector('.lab-controls');
      var meters = card.querySelector('.lab-meters');

      controls.innerHTML =
        '<div class="lab-selects">' +
          '<label class="lab-select"><span class="lab-control-label">函数</span>' +
            '<select class="lab-select-input" id="' + id + '-fn">' +
              '<option value="quad">f(x) = x²</option>' +
              '<option value="sin">f(x) = sin x</option>' +
            '</select>' +
          '</label>' +
          '<label class="lab-select"><span class="lab-control-label">积分区间</span>' +
            '<select class="lab-select-input" id="' + id + '-b">' +
              '<option value="1">[0, 1]</option>' +
              '<option value="2">[0, 2]</option>' +
            '</select>' +
          '</label>' +
        '</div>' +
        paramHtml(id + '-n', '矩形个数 n', 4, 200, 1, st.n) +
        '<div class="lab-seg-row">' +
          '<span class="lab-control-label">取点方式</span>' +
          '<div class="seg lab-seg" id="' + id + '-modes" role="group" aria-label="矩形取点方式">' +
            '<button type="button" data-mode="left" aria-pressed="false">左端点</button>' +
            '<button type="button" data-mode="mid" aria-pressed="true">中点</button>' +
            '<button type="button" data-mode="right" aria-pressed="false">右端点</button>' +
          '</div>' +
        '</div>';

      meters.innerHTML =
        meterHtml(id + '-msum', '矩形面积和', '0', 'n = 8 · Δx = 0.125') +
        meterHtml(id + '-mexact', '精确积分值', '0', '解析式') +
        meterHtml(id + '-merr', '误差（和 − 精确）', '0', '正数表示偏大') +
        meterHtml(id + '-mpct', '误差百分比', '0%', '|误差| / 精确值');

      var canvas = card.querySelector('canvas');
      var noteEl = card.querySelector('.lab-canvas-note');
      var fnSel = card.querySelector('#' + id + '-fn');
      var bSel = card.querySelector('#' + id + '-b');
      var modeBox = card.querySelector('#' + id + '-modes');

      function rectSum() {
        var F = INTEGRAL_FNS[st.fn];
        var n = Math.max(1, Math.round(st.n));
        var dx = st.b / n;
        var sum = 0;
        for (var i = 0; i < n; i++) {
          var x = st.mode === 'left' ? i * dx : st.mode === 'right' ? (i + 1) * dx : (i + 0.5) * dx;
          sum += F.f(x) * dx;
        }
        return sum;
      }

      function draw() {
        var F = INTEGRAL_FNS[st.fn];
        var c = readColors(card);
        var fit = paintCanvas(canvas);
        var ctx = fit.ctx, w = fit.w, h = fit.h;
        var pad = { l: w < 460 ? 40 : 50, r: 18, t: 24, b: 34 };
        var pw = w - pad.l - pad.r;
        var ph = h - pad.t - pad.b;
        if (pw < 40 || ph < 40) return;
        var xr = [0, st.b];
        var ymax = Math.max(F.max(st.b), 1e-6) * 1.16;
        var yr = [0, ymax];
        var mx = function (x) { return pad.l + (x - xr[0]) / (xr[1] - xr[0]) * pw; };
        var my = function (y) { return pad.t + (yr[1] - y) / (yr[1] - yr[0]) * ph; };
        var plot = { x: pad.l, y: pad.t, w: pw, h: ph };
        var baseY = my(0);

        ctx.fillStyle = c.card;
        ctx.fillRect(0, 0, w, h);

        var xticks = niceTicks(0, st.b, st.b === 1 ? 5 : 4);
        var yticks = niceTicks(0, yr[1], 4);
        for (var xi = 0; xi < xticks.length; xi++) {
          if (xticks[xi] <= 0) continue;
          strokeLine(ctx, mx(xticks[xi]), pad.t, mx(xticks[xi]), baseY, c.line, 1);
        }
        for (var yi = 0; yi < yticks.length; yi++) {
          if (yticks[yi] <= 0) continue;
          strokeLine(ctx, pad.l, my(yticks[yi]), w - pad.r, my(yticks[yi]), c.line, 1);
        }

        strokeLine(ctx, pad.l, baseY, w - pad.r, baseY, rgba(c.ink, 0.42), 1.2);
        strokeLine(ctx, pad.l, pad.t, pad.l, baseY, rgba(c.ink, 0.42), 1.2);

        setFont(ctx, 11, 600);
        ctx.fillStyle = c.sub;
        ctx.textBaseline = 'top';
        for (var xt = 0; xt < xticks.length; xt++) {
          var align = xt === 0 ? 'left' : xt === xticks.length - 1 ? 'right' : 'center';
          ctx.textAlign = align;
          ctx.fillText(tickText(xticks[xt]), mx(xticks[xt]), baseY + 8);
        }
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        for (var yt = 0; yt < yticks.length; yt++) {
          if (yticks[yt] <= 0) continue;
          ctx.fillText(tickText(yticks[yt]), pad.l - 7, my(yticks[yt]));
        }
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText('y', pad.l + 6, pad.t + 8);
        ctx.textAlign = 'right';
        ctx.fillText('x', w - pad.r - 2, baseY - 10);

        var n = Math.max(1, Math.round(st.n));
        var dx = st.b / n;

        ctx.save();
        clipRect(ctx, plot);
        for (var i = 0; i < n; i++) {
          var xa = i * dx;
          var xb = xa + dx;
          var xs = st.mode === 'left' ? xa : st.mode === 'right' ? xb : (xa + xb) / 2;
          var yv = F.f(xs);
          var left = mx(xa);
          var right = mx(xb);
          var top = my(yv);
          ctx.fillStyle = rgba(c.brand, 0.16);
          ctx.fillRect(left, top, Math.max(0.6, right - left), baseY - top);
          ctx.strokeStyle = rgba(c.brand, 0.34);
          ctx.lineWidth = n > 120 ? 0.5 : 0.8;
          ctx.strokeRect(left + 0.25, top + 0.25, Math.max(0.4, right - left - 0.5), Math.max(0.4, baseY - top - 0.5));
        }

        ctx.beginPath();
        var steps = 300;
        for (var k = 0; k <= steps; k++) {
          var xx = xr[0] + (xr[1] - xr[0]) * k / steps;
          var yy = F.f(xx);
          if (k === 0) ctx.moveTo(mx(xx), my(yy));
          else ctx.lineTo(mx(xx), my(yy));
        }
        ctx.strokeStyle = c.brand;
        ctx.lineWidth = 2.4;
        ctx.lineJoin = 'round';
        ctx.stroke();
        ctx.restore();

        noteEl.textContent = '[' + (st.b === 1 ? '0, 1' : '0, 2') + '] · n = ' + n + ' · Δx = ' +
          sig(dx) + ' · ' + MODE_NAME[st.mode];
        canvas.setAttribute('aria-label',
          '在区间 ' + (st.b === 1 ? '[0,1]' : '[0,2]') + ' 上用 ' + n + ' 个' + MODE_NAME[st.mode] +
          '矩形逼近 ' + F.label + ' 的定积分。');
      }

      function updateMeters() {
        var F = INTEGRAL_FNS[st.fn];
        var n = Math.max(1, Math.round(st.n));
        var sum = rectSum();
        var exact = F.exact(st.b);
        var err = sum - exact;
        var pct = exact ? Math.abs(err / exact) * 100 : 0;
        setText(card, id + '-msum', sig(sum));
        setText(card, id + '-msum-note', 'n = ' + n + ' · Δx = ' + sig(st.b / n));
        setText(card, id + '-mexact', sig(exact));
        setText(card, id + '-mexact-note', F.exactText(st.b));
        setText(card, id + '-merr', (err > 0 ? '+' : '') + sig(err));
        setText(card, id + '-merr-note', err > 0 ? '矩形和偏大' : err < 0 ? '矩形和偏小' : '完全相等');
        setText(card, id + '-mpct', exact ? sig(pct) + '%' : '—');
      }

      function refresh() {
        draw();
        updateMeters();
      }

      function paintMode() {
        var btns = modeBox.querySelectorAll('[data-mode]');
        for (var i = 0; i < btns.length; i++) {
          var on = btns[i].getAttribute('data-mode') === st.mode;
          btns[i].classList.toggle('on', on);
          btns[i].setAttribute('aria-pressed', on ? 'true' : 'false');
        }
      }

      var nctl = bindParam(card, id + '-n', {
        min: 4, max: 200, step: 1, integer: true,
        format: function (v) { return String(Math.round(v)); },
        get: function () { return st.n; },
        set: function (v) { st.n = v; },
        onChange: refresh
      });

      fnSel.addEventListener('change', function () {
        st.fn = fnSel.value;
        refresh();
      });
      bSel.addEventListener('change', function () {
        st.b = parseFloat(bSel.value) === 2 ? 2 : 1;
        refresh();
      });
      modeBox.addEventListener('click', function (e) {
        var btn = e.target && e.target.closest ? e.target.closest('[data-mode]') : null;
        if (!btn) return;
        st.mode = btn.getAttribute('data-mode');
        paintMode();
        refresh();
      });
      card.querySelector('[data-lab-reset]').addEventListener('click', function () {
        st.fn = 'quad';
        st.b = 1;
        st.n = 8;
        st.mode = 'mid';
        fnSel.value = 'quad';
        bSel.value = '1';
        nctl.sync();
        paintMode();
        refresh();
      });

      paintMode();
      return finishMount(slot, card, refresh, null);
    }
  };

  /* ================= 3. 矩阵线性变换 ================= */
  var matrixLab = {
    mount: function (slot) {
      var id = nextId('mat');
      var card = makeShell(id, 'matrix', '矩阵', '矩阵：把平面网格整张变换过去',
        '改变矩阵的四个元素，看网格、单位正方形和基向量如何被拉伸、旋转或翻转。',
        '原始网格、变换后网格、单位正方形与基向量的像');
      var st = { a: 1, b: 1, c: 0, d: 1, t: 1 };
      var controls = card.querySelector('.lab-controls');
      var meters = card.querySelector('.lab-meters');

      controls.innerHTML =
        '<div class="lab-param-grid">' +
          paramHtml(id + '-a', 'a（左上）', -2, 2, 0.1, st.a) +
          paramHtml(id + '-b', 'b（右上）', -2, 2, 0.1, st.b) +
          paramHtml(id + '-c', 'c（左下）', -2, 2, 0.1, st.c) +
          paramHtml(id + '-d', 'd（右下）', -2, 2, 0.1, st.d) +
        '</div>' +
        '<div class="lab-actions">' +
          '<button type="button" class="btn sm" id="' + id + '-anim" aria-pressed="false">▶ 应用单位正方形</button>' +
          '<span class="mini">从单位矩阵平滑插值到当前矩阵 A</span>' +
        '</div>';

      meters.innerHTML =
        meterHtml(id + '-mdet', 'det A = ad − bc', '1', 'det > 0：保持定向', '') +
        meterHtml(id + '-mtrace', 'trace A = a + d', '2', '特征值之和') +
        meterHtml(id + '-marea', '面积倍率 |det A|', '1', '单位正方形面积变为 |det|') +
        '<div class="lab-meter lab-meter-wide lab-meter-matrix">' +
          '<span class="lab-meter-label">矩阵 A</span>' +
          '<div class="lab-matrix-tex" id="' + id + '-tex"></div>' +
          '<span class="lab-meter-note mini">按列看：第一列是 i 的像，第二列是 j 的像。</span>' +
        '</div>';

      var legendAnchor = card.querySelector('.lab-canvas-note');
      legendAnchor.insertAdjacentHTML('afterend',
        '<div class="lab-legend" aria-hidden="true">' +
          '<span><i class="lab-sw-line"></i>原始网格</span>' +
          '<span><i class="lab-sw-brand"></i>变换后网格</span>' +
          '<span><i class="lab-sw-square"></i>单位正方形及其像</span>' +
          '<span><i class="lab-sw-brand"></i>i 的像</span>' +
          '<span><i class="lab-sw-accent"></i>j 的像</span>' +
        '</div>');

      var canvas = card.querySelector('canvas');
      var noteEl = card.querySelector('.lab-canvas-note');
      var animNote = card.querySelector('.lab-anim-note');
      var animBtn = card.querySelector('#' + id + '-anim');
      var texEl = card.querySelector('#' + id + '-tex');
      var raf = 0;
      var animStart = 0;

      function effMatrix(t) {
        return {
          a: 1 + (st.a - 1) * t,
          b: st.b * t,
          c: st.c * t,
          d: 1 + (st.d - 1) * t
        };
      }

      function drawMappedSquare(ctx, mx, my, M, fill, stroke, dash, width) {
        var pts = [[0, 0], [1, 0], [1, 1], [0, 1]];
        ctx.beginPath();
        for (var i = 0; i < pts.length; i++) {
          var x = pts[i][0], y = pts[i][1];
          var X = mx(M.a * x + M.b * y);
          var Y = my(M.c * x + M.d * y);
          if (i === 0) ctx.moveTo(X, Y);
          else ctx.lineTo(X, Y);
        }
        ctx.closePath();
        if (fill) {
          ctx.fillStyle = fill;
          ctx.fill();
        }
        if (stroke) {
          ctx.strokeStyle = stroke;
          ctx.lineWidth = width || 2;
          ctx.setLineDash(dash || []);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }

      function draw() {
        var c = readColors(card);
        var fit = paintCanvas(canvas);
        var ctx = fit.ctx, w = fit.w, h = fit.h;
        var pad = { l: 30, r: 24, t: 26, b: 26 };
        var pw = w - pad.l - pad.r;
        var ph = h - pad.t - pad.b;
        if (pw < 40 || ph < 40) return;
        var R = 4.25;
        var scale = Math.min(pw, ph) / (2 * R);
        var cx = pad.l + pw / 2;
        var cy = pad.t + ph / 2;
        var mx = function (x) { return cx + x * scale; };
        var my = function (y) { return cy - y * scale; };
        var plot = { x: cx - R * scale, y: cy - R * scale, w: 2 * R * scale, h: 2 * R * scale };

        ctx.fillStyle = c.card;
        ctx.fillRect(0, 0, w, h);

        for (var k = -4; k <= 4; k++) {
          strokeLine(ctx, mx(k), my(-R), mx(k), my(R), c.line, 1);
          strokeLine(ctx, mx(-R), my(k), mx(R), my(k), c.line, 1);
        }

        var M = effMatrix(st.t);
        ctx.save();
        clipRect(ctx, plot);
        for (var g = -4; g <= 4; g++) {
          strokeLine(ctx,
            mx(M.a * g + M.b * (-R)), my(M.c * g + M.d * (-R)),
            mx(M.a * g + M.b * R), my(M.c * g + M.d * R),
            rgba(c.brand, 0.34), 1.1);
          strokeLine(ctx,
            mx(M.a * (-R) + M.b * g), my(M.c * (-R) + M.d * g),
            mx(M.a * R + M.b * g), my(M.c * R + M.d * g),
            rgba(c.brand, 0.34), 1.1);
        }
        ctx.restore();

        strokeLine(ctx, plot.x, my(0), plot.x + plot.w, my(0), rgba(c.ink, 0.4), 1.2);
        strokeLine(ctx, mx(0), plot.y, mx(0), plot.y + plot.h, rgba(c.ink, 0.4), 1.2);

        setFont(ctx, 10, 600);
        ctx.fillStyle = c.sub;
        for (var t = -4; t <= 4; t += 2) {
          if (t === 0) continue;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'top';
          ctx.fillText(String(t), mx(t), my(0) + 5);
          ctx.textAlign = 'right';
          ctx.textBaseline = 'middle';
          ctx.fillText(String(t), mx(0) - 5, my(t));
        }
        ctx.textAlign = 'right';
        ctx.textBaseline = 'top';
        ctx.fillText('x', plot.x + plot.w, my(0) + 5);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'bottom';
        ctx.fillText('y', mx(0) + 5, plot.y + 12);

        ctx.save();
        clipRect(ctx, plot);
        drawMappedSquare(ctx, mx, my, { a: 1, b: 0, c: 0, d: 1 }, rgba(c.sub, 0.06), rgba(c.sub, 0.55), [4, 3], 1.2);
        drawMappedSquare(ctx, mx, my, M, rgba(c.brand, 0.15), c.brand, [], 2.1);

        drawArrow(ctx, mx(0), my(0), mx(1), my(0), rgba(c.sub, 0.45), 1.4);
        drawArrow(ctx, mx(0), my(0), mx(0), my(1), rgba(c.sub, 0.45), 1.4);
        drawArrow(ctx, mx(0), my(0), mx(M.a), my(M.c), c.brand, 2.6);
        drawArrow(ctx, mx(0), my(0), mx(M.b), my(M.d), c.accent, 2.6);

        (function (txt, x, y, color) {
          if (Math.abs(x) > R - 0.2 || Math.abs(y) > R - 0.2) return;
          var px = mx(x) + 8;
          var py = my(y) - 8;
          if (px > plot.x + plot.w - 18 || py < plot.y + 10) return;
          setFont(ctx, 11, 800);
          ctx.fillStyle = color;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'bottom';
          ctx.fillText(txt, px, py);
        })('i′', M.a, M.c, c.brand);
        (function (txt, x, y, color) {
          if (Math.abs(x) > R - 0.2 || Math.abs(y) > R - 0.2) return;
          var px = mx(x) + 8;
          var py = my(y) - 8;
          if (px > plot.x + plot.w - 18 || py < plot.y + 10) return;
          setFont(ctx, 11, 800);
          ctx.fillStyle = color;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'bottom';
          ctx.fillText(txt, px, py);
        })('j′', M.b, M.d, c.accent);
        ctx.restore();

        noteEl.textContent = 't = ' + sig(st.t) + (st.t >= 0.999 ? ' · 已应用矩阵 A' : ' · 正在插值');
        canvas.setAttribute('aria-label',
          '矩阵 A 等于 ' + sig(st.a) + ' ' + sig(st.b) + ' ' + sig(st.c) + ' ' + sig(st.d) +
          ' 的线性变换，行列式为 ' + sig(st.a * st.d - st.b * st.c) + '。');
      }

      function renderTex() {
        var a = st.a, b = st.b, c = st.c, d = st.d;
        var src = 'A = \\begin{bmatrix}' + sig(a) + ' & ' + sig(b) + ' \\\\ ' + sig(c) + ' & ' + sig(d) + '\\end{bmatrix}';
        if (MLS.tex && typeof MLS.tex.tex === 'function') {
          texEl.innerHTML = MLS.tex.tex(src, false);
        } else {
          texEl.textContent = 'A = [[' + sig(a) + ', ' + sig(b) + '], [' + sig(c) + ', ' + sig(d) + ']]';
        }
      }

      function updateMeters() {
        var det = st.a * st.d - st.b * st.c;
        var tr = st.a + st.d;
        setText(card, id + '-mdet', sig(det));
        setText(card, id + '-mtrace', sig(tr));
        setText(card, id + '-marea', sig(Math.abs(det)));
        var detNote = card.querySelector('#' + id + '-mdet-note');
        if (detNote) {
          detNote.className = 'lab-meter-note mini' + (Math.abs(det) < 1e-9 || det < 0 ? ' is-warn' : ' is-ok');
          detNote.textContent = Math.abs(det) < 1e-9
            ? 'det = 0：降维，平面被压成一条线或一点'
            : det < 0
              ? 'det < 0：方向翻转（镜像），面积取 |det|'
              : 'det > 0：保持定向，面积 × det';
        }
        renderTex();
      }

      function setAnimBtn(running) {
        animBtn.classList.toggle('lab-anim-running', !!running);
        animBtn.textContent = running ? '⏹ 停止' : '▶ 再演示一次';
        animBtn.setAttribute('aria-pressed', running ? 'true' : 'false');
      }

      function idleBtn() {
        animBtn.classList.remove('lab-anim-running');
        animBtn.textContent = '▶ 应用单位正方形';
        animBtn.setAttribute('aria-pressed', 'false');
      }

      function refresh() {
        draw();
        updateMeters();
      }

      function finishAnim() {
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
        st.t = 1;
        setAnimBtn(false);
        refresh();
        animNote.textContent = 't = 1：已应用矩阵 A。';
        animNote.className = 'lab-anim-note mini is-ok';
      }

      function stepAnim(ts) {
        if (!animStart) animStart = ts;
        var p = Math.min(1, (ts - animStart) / 1800);
        var ease = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
        st.t = ease;
        draw();
        animNote.textContent = 't = ' + sig(st.t) + '：网格、单位正方形和基向量一起从原始位置插值到 A 的像。';
        animNote.className = 'lab-anim-note mini';
        if (p < 1) raf = requestAnimationFrame(stepAnim);
        else finishAnim();
      }

      function startAnim() {
        if (raf) {
          /* 再点一次：停在当前 t，保留中间变换 */
          cancelAnimationFrame(raf);
          raf = 0;
          setAnimBtn(false);
          refresh();
          animNote.textContent = '已停止在 t = ' + sig(st.t) + '，可点「再演示一次」重新播放。';
          animNote.className = 'lab-anim-note mini';
          return;
        }
        if (reducedMotion()) {
          st.t = 1;
          setAnimBtn(false);
          refresh();
          animNote.textContent = '已按系统「减少动态效果」设置，直接应用矩阵 A。';
          animNote.className = 'lab-anim-note mini is-ok';
          return;
        }
        st.t = 0;
        animStart = 0;
        setAnimBtn(true);
        animNote.textContent = 't = 0：从单位矩阵开始。';
        animNote.className = 'lab-anim-note mini';
        raf = requestAnimationFrame(stepAnim);
      }

      function stopSilent() {
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
        animStart = 0;
        st.t = 1;
        idleBtn();
      }

      function changed() {
        stopSilent();
        refresh();
        animNote.textContent = '矩阵已更新：点「应用单位正方形」看从单位矩阵到 A 的插值。';
        animNote.className = 'lab-anim-note mini';
      }

      var ctrls = {
        a: bindParam(card, id + '-a', { min: -2, max: 2, step: 0.1, get: function () { return st.a; }, set: function (v) { st.a = v; }, onChange: changed }),
        b: bindParam(card, id + '-b', { min: -2, max: 2, step: 0.1, get: function () { return st.b; }, set: function (v) { st.b = v; }, onChange: changed }),
        c: bindParam(card, id + '-c', { min: -2, max: 2, step: 0.1, get: function () { return st.c; }, set: function (v) { st.c = v; }, onChange: changed }),
        d: bindParam(card, id + '-d', { min: -2, max: 2, step: 0.1, get: function () { return st.d; }, set: function (v) { st.d = v; }, onChange: changed })
      };

      animBtn.addEventListener('click', startAnim);
      card.querySelector('[data-lab-reset]').addEventListener('click', function () {
        st.a = 1;
        st.b = 1;
        st.c = 0;
        st.d = 1;
        stopSilent();
        ctrls.a.sync();
        ctrls.b.sync();
        ctrls.c.sync();
        ctrls.d.sync();
        refresh();
        animNote.textContent = '已恢复默认矩阵：点「应用单位正方形」看动画。';
        animNote.className = 'lab-anim-note mini';
      });

      animNote.textContent = '点「应用单位正方形」：网格、单位正方形和 i / j 的像会从单位矩阵平滑变到 A。';
      return finishMount(slot, card, refresh, function () {
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
      });
    }
  };

  /* ================= 4. 正态分布曲线 ================= */
  var SQRT_2PI = Math.sqrt(2 * Math.PI);

  function normalPdf(x, mu, sigma) {
    var z = (x - mu) / sigma;
    return Math.exp(-0.5 * z * z) / (sigma * SQRT_2PI);
  }
  /* Abramowitz–Stegun 7.1.26，最大误差约 1.5e-7 */
  function erf(x) {
    var sign = x < 0 ? -1 : 1;
    var ax = Math.abs(x);
    var t = 1 / (1 + 0.3275911 * ax);
    var y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-ax * ax);
    return sign * y;
  }

  var normalLab = {
    mount: function (slot) {
      var id = nextId('norm');
      var card = makeShell(id, 'normal', '正态分布', '正态分布：±kσ 覆盖多少概率',
        '调节均值、标准差和倍数 k，观察钟形曲线与 ±kσ 区间覆盖的概率。',
        '正态分布密度曲线、均值线与 ±kσ 阴影区域');
      var st = { mu: 0, sigma: 1, k: 1 };
      var controls = card.querySelector('.lab-controls');
      var meters = card.querySelector('.lab-meters');
      var extra = card.querySelector('.lab-extra');

      controls.innerHTML =
        '<div class="lab-param-grid">' +
          paramHtml(id + '-mu', '均值 μ', -5, 5, 0.01, st.mu) +
          paramHtml(id + '-sigma', '标准差 σ', 0.2, 3, 0.01, st.sigma) +
          paramHtml(id + '-k', '倍数 k（±kσ）', 0.5, 3, 0.01, st.k) +
        '</div>';

      meters.innerHTML =
        meterHtml(id + '-mpeak', '峰值密度 f(μ)', sig(1 / SQRT_2PI), '= 1/(σ√(2π))') +
        meterHtml(id + '-mprob', 'P(|X − μ| ≤ kσ)', '0.6827', '= erf(k/√2)') +
        meterHtml(id + '-mmu', '均值 μ', '0', '曲线对称中心') +
        meterHtml(id + '-msigma', '标准差 σ', '1', '越大越矮胖');

      extra.innerHTML =
        '<div class="lab-rule">' +
          '<span class="lab-rule-title">68–95–99.7 规则</span>' +
          '<button type="button" class="chip" data-k="1" aria-pressed="false">±1σ · 68.27%</button>' +
          '<button type="button" class="chip" data-k="2" aria-pressed="false">±2σ · 95.45%</button>' +
          '<button type="button" class="chip" data-k="3" aria-pressed="false">±3σ · 99.73%</button>' +
          '<span class="mini">点一下可直接跳到对应倍数</span>' +
        '</div>';

      var canvas = card.querySelector('canvas');
      var noteEl = card.querySelector('.lab-canvas-note');
      var chips = extra.querySelectorAll('[data-k]');

      function draw() {
        var c = readColors(card);
        var fit = paintCanvas(canvas);
        var ctx = fit.ctx, w = fit.w, h = fit.h;
        var pad = { l: w < 460 ? 40 : 50, r: 18, t: 24, b: 48 };
        var pw = w - pad.l - pad.r;
        var ph = h - pad.t - pad.b;
        if (pw < 40 || ph < 40) return;
        var half = Math.abs(st.mu) + 4.2 * st.sigma;
        var xr = [-half, half];
        var peak = 1 / (st.sigma * SQRT_2PI);
        var yr = [0, peak * 1.18];
        var mx = function (x) { return pad.l + (x - xr[0]) / (xr[1] - xr[0]) * pw; };
        var my = function (y) { return pad.t + (yr[1] - y) / (yr[1] - yr[0]) * ph; };
        var plot = { x: pad.l, y: pad.t, w: pw, h: ph };
        var baseY = my(0);

        ctx.fillStyle = c.card;
        ctx.fillRect(0, 0, w, h);

        var yticks = niceTicks(0, yr[1], 5);
        var xticks = niceTicks(xr[0], xr[1], w < 460 ? 6 : 8);
        for (var xi = 0; xi < xticks.length; xi++) {
          if (Math.abs(xticks[xi]) < 1e-9) continue;
          strokeLine(ctx, mx(xticks[xi]), pad.t, mx(xticks[xi]), baseY, c.line, 1);
        }
        for (var yi = 0; yi < yticks.length; yi++) {
          if (yticks[yi] <= 0) continue;
          strokeLine(ctx, pad.l, my(yticks[yi]), w - pad.r, my(yticks[yi]), c.line, 1);
        }

        strokeLine(ctx, pad.l, baseY, w - pad.r, baseY, rgba(c.ink, 0.42), 1.2);
        strokeLine(ctx, pad.l, pad.t, pad.l, baseY, rgba(c.ink, 0.42), 1.2);

        setFont(ctx, 10.5, 600);
        ctx.fillStyle = c.sub;
        ctx.textBaseline = 'top';
        for (var xt = 0; xt < xticks.length; xt++) {
          var xalign = xt === 0 ? 'left' : xt === xticks.length - 1 ? 'right' : 'center';
          ctx.textAlign = xalign;
          ctx.fillText(tickText(xticks[xt]), mx(xticks[xt]), baseY + 23);
        }
        ctx.fillStyle = c.brand;
        ctx.textBaseline = 'top';
        for (var s = -3; s <= 3; s++) {
          var slabel = s === 0 ? 'μ' : s === 1 ? 'σ' : s === -1 ? '−σ' : s > 0 ? s + 'σ' : '−' + (-s) + 'σ';
          var slx = mx(st.mu + s * st.sigma);
          ctx.textAlign = slx > pad.l + pw - 16 ? 'right' : slx < pad.l + 16 ? 'left' : 'center';
          strokeLine(ctx, slx, baseY, slx, baseY + 3, rgba(c.brand, 0.5), 1);
          ctx.fillText(slabel, slx, baseY + 5);
        }
        ctx.fillStyle = c.sub;
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        for (var yt = 0; yt < yticks.length; yt++) {
          if (yticks[yt] <= 0) continue;
          ctx.fillText(tickText(yticks[yt]), pad.l - 7, my(yticks[yt]));
        }
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText('y', pad.l + 6, pad.t + 8);
        ctx.textAlign = 'right';
        ctx.fillText('x', w - pad.r - 2, baseY - 10);

        var left = st.mu - st.k * st.sigma;
        var right = st.mu + st.k * st.sigma;

        ctx.save();
        clipRect(ctx, plot);

        ctx.beginPath();
        var steps = 180;
        for (var i = 0; i <= steps; i++) {
          var x = left + (right - left) * i / steps;
          var y = normalPdf(x, st.mu, st.sigma);
          if (i === 0) ctx.moveTo(mx(x), my(y));
          else ctx.lineTo(mx(x), my(y));
        }
        ctx.lineTo(mx(right), baseY);
        ctx.lineTo(mx(left), baseY);
        ctx.closePath();
        ctx.fillStyle = rgba(c.brand, 0.17);
        ctx.fill();

        for (var q = -3; q <= 3; q++) {
          if (q === 0) continue;
          var qx = st.mu + q * st.sigma;
          strokeLine(ctx, mx(qx), baseY, mx(qx), my(normalPdf(qx, st.mu, st.sigma)), rgba(c.sub, 0.35), 1, [2, 4]);
        }

        strokeLine(ctx, mx(st.mu), baseY, mx(st.mu), my(peak), c.accent, 1.6, [5, 4]);
        strokeLine(ctx, mx(left), baseY, mx(left), my(normalPdf(left, st.mu, st.sigma)), rgba(c.accent, 0.8), 1.5, [4, 3]);
        strokeLine(ctx, mx(right), baseY, mx(right), my(normalPdf(right, st.mu, st.sigma)), rgba(c.accent, 0.8), 1.5, [4, 3]);

        ctx.beginPath();
        for (var k = 0; k <= 280; k++) {
          var xx = xr[0] + (xr[1] - xr[0]) * k / 280;
          var yy = normalPdf(xx, st.mu, st.sigma);
          if (k === 0) ctx.moveTo(mx(xx), my(yy));
          else ctx.lineTo(mx(xx), my(yy));
        }
        ctx.strokeStyle = c.brand;
        ctx.lineWidth = 2.4;
        ctx.lineJoin = 'round';
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(mx(st.mu), my(peak), 4.2, 0, Math.PI * 2);
        ctx.fillStyle = c.accent;
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = c.card;
        ctx.stroke();
        ctx.restore();

        setFont(ctx, 11, 750);
        ctx.fillStyle = c.accent;
        ctx.textBaseline = 'top';
        var muX = mx(st.mu);
        if (muX > w - 110) {
          ctx.textAlign = 'right';
          ctx.fillText('μ = ' + sig(st.mu), muX - 7, pad.t + 4);
        } else {
          ctx.textAlign = 'left';
          ctx.fillText('μ = ' + sig(st.mu), muX + 7, pad.t + 4);
        }

        noteEl.textContent = 'N(' + sig(st.mu) + ', ' + sig(st.sigma) + '²) · ±' + sig(st.k) + 'σ';
        canvas.setAttribute('aria-label',
          '正态分布 N(' + sig(st.mu) + ', ' + sig(st.sigma) + '²)，阴影为 ±' + sig(st.k) +
          'σ 区间，概率约为 ' + sig(erf(st.k / Math.SQRT2) * 100) + '%。');
      }

      function updateMeters() {
        var peak = 1 / (st.sigma * SQRT_2PI);
        var p = erf(st.k / Math.SQRT2);
        setText(card, id + '-mpeak', sig(peak));
        setText(card, id + '-mpeak-note', '= 1/(σ√(2π))');
        setText(card, id + '-mprob', sig(p));
        setText(card, id + '-mprob-note', '= erf(k/√2) ≈ ' + sig(p * 100) + '%');
        setText(card, id + '-mmu', sig(st.mu));
        setText(card, id + '-msigma', sig(st.sigma));
      }

      function paintChips() {
        for (var i = 0; i < chips.length; i++) {
          var on = Math.abs(st.k - parseFloat(chips[i].getAttribute('data-k'))) < 0.005;
          chips[i].classList.toggle('on', on);
          chips[i].setAttribute('aria-pressed', on ? 'true' : 'false');
        }
      }

      function refresh() {
        draw();
        updateMeters();
        paintChips();
      }

      var muCtl = bindParam(card, id + '-mu', {
        min: -5, max: 5, step: 0.01,
        get: function () { return st.mu; },
        set: function (v) { st.mu = v; },
        onChange: refresh
      });
      var sigmaCtl = bindParam(card, id + '-sigma', {
        min: 0.2, max: 3, step: 0.01,
        get: function () { return st.sigma; },
        set: function (v) { st.sigma = v; },
        onChange: refresh
      });
      var kCtl = bindParam(card, id + '-k', {
        min: 0.5, max: 3, step: 0.01,
        get: function () { return st.k; },
        set: function (v) { st.k = v; },
        onChange: refresh
      });

      extra.addEventListener('click', function (e) {
        var btn = e.target && e.target.closest ? e.target.closest('[data-k]') : null;
        if (!btn) return;
        st.k = parseFloat(btn.getAttribute('data-k'));
        kCtl.sync();
        refresh();
      });
      card.querySelector('[data-lab-reset]').addEventListener('click', function () {
        st.mu = 0;
        st.sigma = 1;
        st.k = 1;
        muCtl.sync();
        sigmaCtl.sync();
        kCtl.sync();
        refresh();
      });

      return finishMount(slot, card, refresh, null);
    }
  };

  /* ---------------- 对外 API ---------------- */
  var LAB_DEFS = { tangent: tangentLab, integral: integralLab, matrix: matrixLab, normal: normalLab };

  window.MLS.labs = {
    has: function (kp) { return !!matchKind(kp); },
    mount: function (el, kp) {
      if (!el || !el.appendChild) return null;
      var kind = matchKind(kp);
      if (!kind || !LAB_DEFS[kind]) return null;
      try {
        return LAB_DEFS[kind].mount(el);
      } catch (e) {
        if (window.console && console.warn) console.warn('[labs] 演示初始化失败', e);
        return null;
      }
    }
  };
})();
