/* pages/english.js —— 英语专项空间（阅读精读 / 单词卡 / 生词本 / 四级词汇 / 每日短文）
   路由：#/english（数学英语术语库） · #/english/:courseId（某门课程的英文原文）
   纯经典脚本 + 全局 IIFE，依赖 window.MLS 的 util / store / learn / ui / ai / tex / assistant。
   - 阅读：段落分页、点句拆解（AI 语法成分）、点词查词（AI 结合上下文）、全文对照、TTS
   - 单词卡：生词本队列 / 术语库闪卡 / 四级词汇卡 / AI 高频词提取，支持键盘与滑动评分
   - 生词本：增删改查、到期复习、连续打卡
   - 四级词汇：内置 120 词（site/js/data/cet4.js），按主题分组，词根/近义词开关持久化
   - 每日短文：内置 5 篇科普与小故事 + 可选 AI 按提示词生成，复用 TTS 与点词查词
   所有动态文本都经过转义；AI 结果按 aikeys 缓存，避免重复计费。 */
(function () {
  'use strict';

  /* 英语空间 v9 排版层：只注入一次 */
  if (typeof document !== 'undefined' && document.head && !document.querySelector('link[href*="p-english.css"]')) {
    const pEnglishCss = document.createElement('link');
    pEnglishCss.rel = 'stylesheet';
    pEnglishCss.href = 'css/v9/p-english.css';
    pEnglishCss.setAttribute('data-mls-page-css', 'english');
    document.head.appendChild(pEnglishCss);
  }

  window.Pages = window.Pages || {};
  const MLS = window.MLS;
  if (!MLS || !MLS.store || !MLS.learn) {
    window.Pages.english = async function () {
      return '<div class="card warn"><h3>英语空间没加载起来</h3><div class="mini">核心脚本缺失，刷新页面再试。</div></div>';
    };
    return;
  }

  const esc = MLS.util.esc;
  const clamp = MLS.util.clamp;
  const ui = MLS.ui;
  const store = MLS.store;
  const learn = MLS.learn;
  const ai = MLS.ai;
  const tex = MLS.tex;

  const DAY = 86400000;
  const PAGE_LIMIT = 20;
  const LONG_SENT_WORDS = 28;
  const MAX_CHARS = 12000;
  const TERMS = (window.__BUILTIN__ && window.__BUILTIN__.termsEn) || null;

  const ROLE_LABELS = { subj: '主语', pred: '谓语', obj: '宾语', attr: '定语', adv: '状语', clause: '从句', other: '其他' };

  /* ---------------- 内置四级词汇数据（site/js/data/cet4.js，纯数据） ---------------- */
  let CET4 = null;
  let CET4_GROUPS = [];
  let CET4_PASSAGES = [];
  let CET4_LIST = [];
  const CET4_MAP = {};
  let cet4Promise = null;

  function initCet4Data() {
    const d = window.MLS_CET4;
    if (!d || !Array.isArray(d.groups)) return false;
    if (CET4 === d) return true;
    CET4 = d;
    CET4_GROUPS = d.groups.filter(function (g) { return g && Array.isArray(g.words) && g.words.length; });
    CET4_PASSAGES = Array.isArray(d.passages) ? d.passages.filter(function (p) {
      return p && Array.isArray(p.paragraphs) && p.paragraphs.length;
    }) : [];
    CET4_LIST = [];
    Object.keys(CET4_MAP).forEach(function (k) { delete CET4_MAP[k]; });
    CET4_GROUPS.forEach(function (g) {
      (g.words || []).forEach(function (w) {
        if (!w || !w.word) return;
        const k = normWord(w.word);
        if (!k) return;
        const entry = {
          word: String(w.word),
          phonetic: String(w.phonetic || ''),
          pos: String(w.pos || ''),
          meaning: String(w.meaning || ''),
          example: String(w.example || ''),
          exampleZh: String(w.exampleZh || ''),
          root: String(w.root || ''),
          similar: String(w.similar || ''),
          group: String(g.name || '')
        };
        if (!CET4_MAP[k]) CET4_MAP[k] = entry;
        CET4_LIST.push(entry);
      });
    });
    return true;
  }

  /* 数据由 index.html 的 <script> 引入最好；这里再兜底动态加载一次，
     这样即使忘记加 script 标签，页面也能在首帧后自动补上数据。 */
  function ensureCet4Data() {
    if (initCet4Data()) return Promise.resolve(CET4);
    if (cet4Promise) return cet4Promise;
    cet4Promise = new Promise(function (resolve) {
      if (typeof document === 'undefined') { resolve(null); return; }
      const s = document.createElement('script');
      s.src = 'js/data/cet4.js';
      s.async = true;
      s.onload = function () { initCet4Data(); resolve(CET4); };
      s.onerror = function () { cet4Promise = null; resolve(null); };
      document.head.appendChild(s);
    });
    return cet4Promise;
  }

  function cet4Lookup(word) {
    const k = normWord(word);
    if (!k || !CET4_MAP[k]) return null;
    return CET4_MAP[k];
  }

  function buildAllCardMap(cards) {
    const map = {};
    (cards || []).forEach(function (c) {
      if (!c || !c.word) return;
      const k = normWord(c.word);
      if (!k) return;
      if (!map[k] || (!c.courseId && map[k].courseId)) map[k] = c;
    });
    return map;
  }

  /* ---------------- 模块状态（单页实例） ---------------- */
  const S = {
    live: false,
    mountToken: 0,
    buildToken: 0,
    cid: '',
    key: '',
    title: '',
    course: null,
    termsMode: false,
    hasArticle: false,
    paras: [],
    translations: {},
    readCount: 0,
    readPos: 0,
    lastSavedPos: 0,
    fontSize: 16,
    mode: 'en',
    tab: 'read',
    initialTab: 'read',
    wordSet: new Set(),
    cardCount: 0,
    flash: null,
    flashToken: 0,
    drawerSeq: 0,
    currentWord: null,
    currentSent: null,
    translating: false,
    extracting: false,
    addingTerms: false,
    onKey: null,
    onScroll: null,
    onTts: null,
    scrollTimer: null,
    touch: null,
    suppressClick: 0,
    allCardMap: {},
    cet4ShowRoot: true,
    cet4ShowSimilar: true,
    hlLong: false,
    cet4Query: '',
    daily: { view: 'list', article: null, mode: 'en', busy: false, prompt: '', generated: [] }
  };

  /* ---------------- 术语库 ---------------- */
  const TERM_MAP = {};
  if (TERMS && Array.isArray(TERMS.groups)) {
    TERMS.groups.forEach(function (g) {
      (g.items || []).forEach(function (it) {
        const k = normWord(it.en);
        if (k && !TERM_MAP[k]) TERM_MAP[k] = String(it.zh || '');
      });
    });
  }

  function allTermItems() {
    const out = [];
    if (!TERMS || !Array.isArray(TERMS.groups)) return out;
    TERMS.groups.forEach(function (g) {
      (g.items || []).forEach(function (it) {
        if (it && it.en) out.push({ en: String(it.en), zh: String(it.zh || ''), group: g.name || '' });
      });
    });
    return out;
  }

  function lookupTerm(word) {
    const k = normWord(word);
    if (!k) return '';
    if (TERM_MAP[k]) return TERM_MAP[k];
    if (k.charAt(k.length - 1) === 's' && TERM_MAP[k.slice(0, -1)]) return TERM_MAP[k.slice(0, -1)];
    return '';
  }

  /* ---------------- 通用小工具 ---------------- */
  function hashText(s) {
    const str = String(s == null ? '' : s);
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36) + '-' + str.length.toString(36);
  }

  function cleanWord(w) {
    return String(w == null ? '' : w)
      .replace(/^[^A-Za-zÀ-ÖØ-öø-ÿ]+/, '')
      .replace(/[^A-Za-zÀ-ÖØ-öø-ÿ]+$/, '')
      .replace(/\s+/g, ' ')
      .trim();
  }
  function normWord(w) { return cleanWord(w).toLowerCase(); }

  function asObj(x) {
    if (x && typeof x === 'object') return x;
    if (typeof x === 'string') {
      try { const v = JSON.parse(x); return v && typeof v === 'object' ? v : null; } catch (e) { return null; }
    }
    return null;
  }

  function requireAI() {
    if (ai.state.enabled) return true;
    const msg = ai.state.available
      ? '伴学引擎还没配置：去「设置 →伴学引擎」填一个自己的 Key，就能用翻译、拆句和查词。'
      : '本地后端没启动：先在项目根目录运行 <code>node server/index.js</code>，再配置伴学引擎。';
    ui.noticeBox(msg + '<br><a href="#/settings?focus=ai" onclick="MLS.ui.hideModal()">去设置看看</a>');
    return false;
  }

  function refreshBadges() {
    try { if (MLS.app && MLS.app.paintBadges) MLS.app.paintBadges(); } catch (e) { /* ignore */ }
  }

  function countWords(text) {
    const m = String(text == null ? '' : text).match(/[A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ'’\-]*/g);
    return m ? m.length : 0;
  }

  function latinRatio(text) {
    const s = String(text == null ? '' : text);
    const letters = (s.match(/[A-Za-zÀ-ÖØ-öø-ÿ]/g) || []).length;
    const visible = s.replace(/\s/g, '').length;
    return visible ? letters / visible : 0;
  }

  function transKey(paragraph) { return 'en:trans:' + hashText(paragraph); }
  function sentKey(sentence, paragraph) { return 'en:sent:' + hashText(String(sentence) + '\n' + String(paragraph || '').slice(0, 800)); }
  function wordKey(word, sentence) { return 'en:word:' + hashText(String(word) + '|' + String(sentence || '')); }
  function extractKey(text) { return 'en:extract:' + hashText(String(text || '').slice(0, 4000)); }

  /* ---------------- TTS（speechSynthesis） ---------------- */
  const TTS = {
    supported: !!(window.speechSynthesis && window.SpeechSynthesisUtterance),
    active: false,
    paused: false,
    queue: [],
    i: 0,
    total: 0,
    label: '',
    utter: null,
    token: 0,
    voice: undefined,

    voicePick: function () {
      if (this.voice !== undefined) return this.voice;
      try {
        const list = window.speechSynthesis.getVoices() || [];
        let hit = null;
        for (let i = 0; i < list.length; i++) {
          if (/^en[-_]US/i.test(list[i].lang) && /natural|google|samantha|aria|jenny/i.test(list[i].name)) { hit = list[i]; break; }
        }
        if (!hit) {
          for (let i = 0; i < list.length; i++) if (/^en[-_]US/i.test(list[i].lang)) { hit = list[i]; break; }
        }
        if (!hit) {
          for (let i = 0; i < list.length; i++) if (/^en[-_]/i.test(list[i].lang)) { hit = list[i]; break; }
        }
        this.voice = hit || null;
      } catch (e) { this.voice = null; }
      return this.voice;
    },

    make: function (text) {
      const u = new SpeechSynthesisUtterance(String(text || ''));
      u.lang = 'en-US';
      u.rate = 0.92;
      u.pitch = 1;
      const v = this.voicePick();
      if (v) u.voice = v;
      return u;
    },

    emit: function () { paintTts(); },

    stop: function () {
      this.token++;
      this.active = false;
      this.paused = false;
      this.queue = [];
      this.i = 0;
      this.total = 0;
      this.label = '';
      this.utter = null;
      if (this.supported) { try { window.speechSynthesis.cancel(); } catch (e) { /* ignore */ } }
      this.emit();
    },

    speak: function (text, label) {
      const t = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
      if (!this.supported || !t) return;
      this.stop();
      const tok = ++this.token;
      this.active = true;
      this.paused = false;
      this.total = 1;
      this.i = 0;
      this.label = label || '朗读';
      const u = this.make(t);
      const self = this;
      u.onend = function () {
        if (tok !== self.token) return;
        self.active = false; self.paused = false; self.utter = null; self.emit();
      };
      u.onerror = function () {
        if (tok !== self.token) return;
        self.active = false; self.paused = false; self.utter = null; self.emit();
      };
      this.utter = u;
      try { window.speechSynthesis.speak(u); } catch (e) { this.active = false; }
      this.emit();
    },

    speakList: function (list, label) {
      const arr = (list || []).map(function (x) { return String(x == null ? '' : x).replace(/\s+/g, ' ').trim(); }).filter(Boolean);
      if (!this.supported || !arr.length) return;
      this.stop();
      const tok = ++this.token;
      const self = this;
      this.queue = arr;
      this.total = arr.length;
      this.i = 0;
      this.active = true;
      this.paused = false;
      this.label = label || '朗读';
      const next = function () {
        if (tok !== self.token) return;
        if (self.i >= self.total) { self.active = false; self.paused = false; self.utter = null; self.emit(); return; }
        const u = self.make(self.queue[self.i]);
        u.onend = function () {
          if (tok !== self.token) return;
          self.i++;
          next();
        };
        u.onerror = function () {
          if (tok !== self.token) return;
          self.i++;
          next();
        };
        self.utter = u;
        try { window.speechSynthesis.speak(u); } catch (e) { self.active = false; self.emit(); }
        self.emit();
      };
      next();
    },

    pause: function () {
      if (!this.active || this.paused) return;
      try { window.speechSynthesis.pause(); } catch (e) { /* ignore */ }
      this.paused = true;
      this.emit();
    },

    resume: function () {
      if (!this.active || !this.paused) return;
      try { window.speechSynthesis.resume(); } catch (e) { /* ignore */ }
      this.paused = false;
      this.emit();
    }
  };

  if (TTS.supported && window.speechSynthesis) {
    try {
      window.speechSynthesis.addEventListener('voiceschanged', function () { TTS.voice = undefined; });
    } catch (e) { /* ignore */ }
  }

  function paintTts() {
    const toggle = document.getElementById('en-tts-toggle');
    if (toggle) {
      const label = document.getElementById('en-tts-label');
      const stop = document.getElementById('en-tts-stop');
      const status = document.getElementById('en-tts-status');
      if (!TTS.supported) {
        toggle.disabled = true;
        if (label) label.textContent = '不支持朗读';
        if (stop) stop.disabled = true;
        if (status) status.textContent = '当前浏览器不支持语音合成';
      } else {
        toggle.disabled = false;
        if (label) label.textContent = TTS.paused ? '继续朗读' : (TTS.active ? '暂停朗读' : '朗读全文');
        if (stop) stop.disabled = !TTS.active;
        if (status) {
          if (!TTS.active) status.textContent = '';
          else if (TTS.paused) status.textContent = '已暂停';
          else status.textContent = TTS.total > 1 ? ('朗读中 ' + Math.min(TTS.i + 1, TTS.total) + ' / ' + TTS.total) : (TTS.label || '朗读中');
        }
      }
    }
    paintDailyTts();
  }

  function paintDailyTts() {
    const toggle = document.getElementById('en-daily-tts-toggle');
    if (!toggle) return;
    const label = document.getElementById('en-daily-tts-label');
    const stop = document.getElementById('en-daily-tts-stop');
    const status = document.getElementById('en-daily-tts-status');
    if (!TTS.supported) {
      toggle.disabled = true;
      if (label) label.textContent = '不支持朗读';
      if (stop) stop.disabled = true;
      if (status) status.textContent = '当前浏览器不支持语音合成';
      return;
    }
    toggle.disabled = false;
    if (label) label.textContent = TTS.paused ? '继续朗读' : (TTS.active ? '暂停朗读' : '朗读短文');
    if (stop) stop.disabled = !TTS.active;
    if (status) {
      if (!TTS.active) status.textContent = '';
      else if (TTS.paused) status.textContent = '已暂停';
      else status.textContent = TTS.total > 1 ? ('朗读中 ' + Math.min(TTS.i + 1, TTS.total) + ' / ' + TTS.total) : (TTS.label || '朗读中');
    }
  }

  /* ---------------- 文章切分 ---------------- */
  function looksFormulaLine(line) {
    const t = String(line || '').trim();
    if (!t) return true;
    const letters = (t.match(/[A-Za-zÀ-ÖØ-öø-ÿ]/g) || []).length;
    if (letters < 2) return true;
    const visible = t.replace(/\s/g, '').length;
    if (visible && letters / visible < 0.25) return true;
    if (/^[\d\s=+\-*/^_{}()\[\].,;:|<>≤≥≈∞π∑∫√\\]+$/.test(t)) return true;
    return false;
  }

  function buildParagraphs(pages) {
    const out = [];
    let total = 0;

    function push(p) {
      const t = String(p || '').replace(/\s+/g, ' ').trim();
      if (!t) return;
      if (t.length < 10 && !/[A-Za-zÀ-ÖØ-öø-ÿ]{3,}/.test(t)) return;
      const remain = MAX_CHARS - total;
      if (remain <= 0) return;
      const val = t.length > remain ? t.slice(0, remain) : t;
      out.push(val);
      total += val.length;
    }

    for (let pi = 0; pi < pages.length; pi++) {
      if (total >= MAX_CHARS) break;
      const raw = String(pages[pi] == null ? '' : pages[pi]).replace(/\r/g, '');
      if (!raw.trim()) continue;
      const lines = raw.split('\n').map(function (l) { return String(l || '').replace(/\s+/g, ' ').trim(); });
      const usable = lines.filter(function (l) { return l && !/^\d{1,4}$/.test(l) && !looksFormulaLine(l); });
      const avg = usable.length
        ? Math.min(120, Math.max(32, usable.reduce(function (s, l) { return s + l.length; }, 0) / usable.length))
        : 70;
      const nextLine = function (from) {
        for (let k = from; k < lines.length; k++) {
          const l = lines[k];
          if (!l || /^\d{1,4}$/.test(l) || looksFormulaLine(l)) continue;
          return l;
        }
        return '';
      };
      let cur = '';
      for (let li = 0; li < lines.length; li++) {
        const line = lines[li];
        if (!line) {
          if (cur) { push(cur); cur = ''; }
          continue;
        }
        if (/^\d{1,4}$/.test(line)) continue;
        if (looksFormulaLine(line)) {
          if (cur) { push(cur); cur = ''; }
          continue;
        }
        const next = nextLine(li + 1);
        const nextUpper = !!next && /^[A-Z0-9"'“‘(]/.test(next);
        const words = line.split(/\s+/).length;
        const heading = /^(chapter|section|part|unit|lesson|appendix|contents|abstract|introduction|conclusion|references|summary|exercises?)\b/i.test(line) ||
          (!/[.!?:;]$/.test(line) && words <= 10 && line.length < avg * 0.8 && next && next.length > line.length * 1.35 && nextUpper);
        if (heading) {
          if (cur) { push(cur); cur = ''; }
          push(line);
          continue;
        }
        if (cur && /-$/.test(cur) && /^[a-z]/.test(line)) {
          cur = cur.slice(0, -1) + line;
        } else {
          cur = cur ? (cur + ' ' + line) : line;
        }
        const ends = /[.!?]["'”’)\]]?$/.test(line);
        const short = line.length < avg * 0.72;
        if ((ends && short && (!next || nextUpper)) || (short && !ends && next && next.length > line.length * 1.35 && nextUpper) || cur.length > 1400) {
          push(cur);
          cur = '';
        }
      }
      if (cur) push(cur);
    }
    return out;
  }

  const ABBR_RE = /(?:^|\s)(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|Mt|vs|etc|Fig|Figs|Eq|Eqs|No|Nos|Vol|Ch|Sec|Dept|Univ|Assoc|Inc|Ltd|approx|al|cf|e\.g|i\.e)\.$/i;

  function splitSentences(text) {
    const s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
    if (!s) return [];
    const out = [];
    let start = 0;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch !== '.' && ch !== '!' && ch !== '?') continue;
      let j = i + 1;
      while (j < s.length && /["'”’)\]]/.test(s[j])) j++;
      if (j < s.length && !/\s/.test(s[j])) continue;
      if (ch === '.') {
        const before = s.slice(Math.max(0, i - 16), i + 1);
        if (ABBR_RE.test(before)) continue;
        if (/(?:^|\s)[A-Z]\.$/.test(before)) continue;
        if (/(?:\b[A-Z]\.){1,}$/.test(before)) continue;
        if (/\d$/.test(s.slice(Math.max(0, i - 1), i)) && /^\s*\d/.test(s.slice(j))) continue;
      }
      const part = s.slice(start, j).trim();
      if (part) out.push(part);
      start = j;
    }
    if (start < s.length) {
      const tail = s.slice(start).trim();
      if (tail) out.push(tail);
    }
    return out;
  }

  function wordSpans(sentence) {
    const s = String(sentence || '');
    let out = '';
    let last = 0;
    let m;
    const re = /[A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ'’\-]*/g;
    while ((m = re.exec(s))) {
      out += esc(s.slice(last, m.index));
      out += '<span class="en-w" data-w="' + esc(m[0]) + '">' + esc(m[0]) + '</span>';
      last = m.index + m[0].length;
    }
    out += esc(s.slice(last));
    return out;
  }

  function paragraphHtml(p, idx, zh) {
    const sents = splitSentences(p);
    const inner = sents.map(function (s, si) {
      return '<span class="en-s" data-p="' + idx + '" data-s="' + si + '">' + wordSpans(s) + '</span>';
    }).join(' ');
    const has = !!zh;
    return '<div class="en-para" data-p="' + idx + '">' +
      '<div class="en-para-head"><span>第 ' + (idx + 1) + ' 段</span><span>' + countWords(p) + ' 词</span></div>' +
      '<p class="en-text">' + inner + '</p>' +
      '<div class="en-zh" data-p="' + idx + '" data-has="' + (has ? '1' : '0') + '"' + (has ? '' : ' hidden') + '>' +
        (has ? '<span class="en-zh-tag">译</span>' + tex.richSafe(zh) : '') +
      '</div>' +
    '</div>';
  }

  /* ---------------- AI 结果归一化 ---------------- */
  function normalizeRole(role) {
    const r = String(role == null ? '' : role).toLowerCase();
    if (/主|subj/.test(r)) return 'subj';
    if (/谓|pred|verb/.test(r)) return 'pred';
    if (/宾|obj/.test(r)) return 'obj';
    if (/定|attr|adj/.test(r)) return 'attr';
    if (/状|adv/.test(r)) return 'adv';
    if (/从句|clause|conj/.test(r)) return 'clause';
    return 'other';
  }

  function normalizeSentence(raw) {
    const d = asObj(raw) || {};
    let rawList = d.structure || d.segments || d.parts;
    if (!Array.isArray(rawList)) rawList = [];    const structure = [];
    rawList.forEach(function (it) {
      const o = asObj(it) || {};
      const text = String(o.text || o.chunk || o.segment || o.part || o.zh || '').trim();
      if (!text) return;
      structure.push({
        text: text,
        role: ROLE_LABELS[normalizeRole(o.role || o.type)] || '其他',
        note: String(o.note || o.explain || o.desc || o.why || '')
      });
    });
    let order = d.order || d.wordOrder || d.word_order || '';
    if (Array.isArray(order)) order = order.join('；');
    let tips = d.tips || d.tip || [];
    if (!Array.isArray(tips)) tips = tips ? [tips] : [];
    tips = tips.map(function (t) {
      if (t && typeof t === 'object') return String(t.tip || t.text || t.note || '');
      return String(t == null ? '' : t);
    }).filter(Boolean);
    return {
      translation: String(d.translation || d.translate || d.zh || ''),
      structure: structure,
      order: String(order || ''),
      tips: tips
    };
  }

  function normalizeWord(raw, fallback) {
    const d = asObj(raw) || {};
    return {
      word: String(d.word || fallback || ''),
      phonetic: String(d.phonetic || d.ipa || ''),
      pos: String(d.pos || d.partOfSpeech || d.part_of_speech || ''),
      meaning: String(d.meaning || d.zh || d.definition || ''),
      example: String(d.example || d.sentence || ''),
      exampleZh: String(d.exampleZh || d.example_zh || ''),
      mnemonic: String(d.mnemonic || d.memory || d.tip || '')
    };
  }

  function normalizeCards(raw) {
    const d = asObj(raw) || {};
    let arr = Array.isArray(raw) ? raw : (d.cards || d.words || d.items);
    if (!Array.isArray(arr)) return [];
    const out = [];
    arr.forEach(function (it) {
      const o = asObj(it) || {};
      const word = cleanWord(o.word || o.term || '');
      const meaning = String(o.meaning || o.zh || o.definition || '').trim();
      if (!word || !meaning) return;
      out.push({
        word: word,
        phonetic: String(o.phonetic || o.ipa || ''),
        pos: String(o.pos || o.partOfSpeech || ''),
        meaning: meaning,
        example: String(o.example || ''),
        exampleZh: String(o.exampleZh || o.example_zh || ''),
        mnemonic: String(o.mnemonic || o.tip || '')
      });
    });
    return out;
  }

  function normalizeTranslations(raw, n) {
    const d = asObj(raw) || {};
    let arr = Array.isArray(raw) ? raw : (d.translations || d.items || d.paragraphs || d.zh);
    if (!Array.isArray(arr)) {
      if (typeof raw === 'string' && raw.trim()) return [raw.trim()];
      return [];
    }
    const out = arr.map(function (x) {
      if (typeof x === 'string') return x;
      const o = asObj(x) || {};
      return String(o.zh || o.translation || o.text || '').trim();
    });
    if (n && out.length > n) out.length = n;
    return out;
  }

  /* ---------------- 术语库渲染 ---------------- */
  function termAdded(en) {
    return S.wordSet.has(normWord(en));
  }

  function refreshTermButtons() {
    const btns = document.querySelectorAll('#en-terms-lib [data-term-add]');
    for (let i = 0; i < btns.length; i++) {
      const added = S.wordSet.has(normWord(btns[i].dataset.termAdd));
      btns[i].disabled = added;
      btns[i].textContent = added ? '已加入' : '加入';
      btns[i].classList.toggle('added', added);
    }
  }

  function renderTermsLibrary() {
    const terms = allTermItems();
    if (!TERMS || !terms.length) {
      return '<div class="card flat">' + ui.empty('术语库还没有内容', 'book-open') + '</div>';
    }
    const groups = TERMS.groups.map(function (g, gi) {
      const items = g.items || [];
      if (!items.length) return '';
      const rows = items.map(function (it) {
        const en = String(it.en || '');
        const zh = String(it.zh || '');
        const added = termAdded(en);
        return '<div class="en-term-row" data-search="' + esc((en + ' ' + zh).toLowerCase()) + '">' +
          '<div class="en-term-main">' +
            '<b class="en-term-en">' + esc(en) + '</b>' +
            '<span class="en-term-zh">' + esc(zh) + '</span>' +
          '</div>' +
          '<div class="en-term-act">' +
            '<button type="button" class="hs-btn hs-btn-icon hs-btn-secondary en-mini-btn" data-say="' + esc(en) + '"' + (TTS.supported ? ' title="朗读 ' + esc(en) + '"' : ' disabled title="当前浏览器不支持语音合成"') + '>' + ui.icon('speaker') + '</button>' +
            '<button type="button" class="en-term-add' + (added ? ' added' : '') + '" data-term-add="' + esc(en) + '" data-term-zh="' + esc(zh) + '"' + (added ? ' disabled' : '') + '>' + (added ? '已加入' : '加入') + '</button>' +
          '</div>' +
        '</div>';
      }).join('');
      return '<details class="en-term-group"' + (gi === 0 ? ' open' : '') + '>' +
        '<summary><span class="en-term-group-name">' + esc(g.name || '术语') + '</span>' +
          '<span class="tag sub en-term-group-count">' + items.length + ' 个</span></summary>' +
        '<div class="en-term-rows">' + rows + '</div>' +
      '</details>';
    }).join('');
    return '<div class="en-terms-lib" id="en-terms-lib">' +
      '<div class="en-term-tools">' +
        '<label class="en-search">' + ui.icon('search') +
          '<input id="en-term-q" type="search" placeholder="搜索中英文术语…" autocomplete="off" aria-label="搜索术语">' +
        '</label>' +
        '<span class="mini" id="en-term-count">' + terms.length + ' 个术语</span>' +
      '</div>' +
      groups +
      '<div class="empty" id="en-term-empty" hidden>没有匹配的术语，换个关键词试试。</div>' +
    '</div>';
  }

  function bindTermSearch() {
    const inp = document.getElementById('en-term-q');
    if (!inp) return;
    const apply = MLS.util.debounce(function () {
      const q = String(inp.value || '').trim().toLowerCase();
      let visible = 0;
      const rows = document.querySelectorAll('#en-terms-lib .en-term-row');
      for (let i = 0; i < rows.length; i++) {
        const hit = !q || String(rows[i].dataset.search || '').indexOf(q) >= 0;
        rows[i].hidden = !hit;
        if (hit) visible++;
      }
      const groups = document.querySelectorAll('#en-terms-lib .en-term-group');
      for (let i = 0; i < groups.length; i++) {
        const n = groups[i].querySelectorAll('.en-term-row:not([hidden])').length;
        groups[i].hidden = !n;
        if (q && n) groups[i].open = true;
        const c = groups[i].querySelector('.en-term-group-count');
        if (c) c.textContent = n + ' 个';
      }
      const cnt = document.getElementById('en-term-count');
      if (cnt) cnt.textContent = visible + ' 个术语';
      const empty = document.getElementById('en-term-empty');
      if (empty) empty.hidden = visible > 0;
    }, 120);
    inp.addEventListener('input', apply);
    apply();
  }

  async function addTermCard(en, zh, btn) {
    const word = cleanWord(en);
    if (!word) return;
    if (termAdded(word)) {
      if (btn) { btn.disabled = true; btn.textContent = '已加入'; btn.classList.add('added'); }
      ui.toast('这个词已经在生词本里了');
      return;
    }
    try {
      await learn.addCard({ word: word, meaning: String(zh || ''), courseId: S.cid });
      S.wordSet.add(normWord(word));
      S.cardCount += 1;
      const stat = document.getElementById('en-stat-cards');
      if (stat) stat.textContent = String(S.cardCount);
      refreshTermButtons();
      invalidateFlash();
      if (btn) { btn.disabled = true; btn.textContent = '已加入'; btn.classList.add('added'); }
      ui.toast('已加入生词本', 'ok');
      refreshBadges();
    } catch (e) {
      ui.toast('加入失败：' + (e.message || '未知错误'), 'bad');
    }
  }

  function bindTermsLibrary() {
    const box = document.getElementById('en-terms-lib');
    if (!box) return;
    bindTermSearch();
    box.addEventListener('click', function (e) {
      const say = e.target.closest('[data-say]');
      if (say) {
        e.preventDefault();
        TTS.speak(say.dataset.say, '朗读术语');
        return;
      }
      const add = e.target.closest('[data-term-add]');
      if (add) {
        e.preventDefault();
        addTermCard(add.dataset.termAdd, add.dataset.termZh, add);
      }
    });
  }

  /* ---------------- 四级词汇 ---------------- */
  function cet4Added(word) {
    return !!S.allCardMap[normWord(word)];
  }

  function cet4Mastered(word) {
    const c = S.allCardMap[normWord(word)];
    return !!(c && (c.reps || 0) >= 3 && (c.interval || 0) >= 7);
  }

  function cet4GroupById(id) {
    for (let i = 0; i < CET4_GROUPS.length; i++) {
      const g = CET4_GROUPS[i];
      if (String(g.id || g.name) === String(id)) return g;
    }
    return null;
  }

  function cet4GroupStats(group) {
    const words = (group && group.words) || [];
    let added = 0;
    let mastered = 0;
    words.forEach(function (w) {
      if (!cet4Added(w.word)) return;
      added++;
      if (cet4Mastered(w.word)) mastered++;
    });
    return { total: words.length, added: added, mastered: mastered };
  }

  function cet4OverallStats() {
    let total = 0;
    let added = 0;
    let mastered = 0;
    CET4_GROUPS.forEach(function (g) {
      const s = cet4GroupStats(g);
      total += s.total;
      added += s.added;
      mastered += s.mastered;
    });
    return { total: total, added: added, mastered: mastered };
  }

  function voiceNoteHtml() {
    return '<div class="en-voice-note">' +
      '<span class="en-block-tag">自定义语音说明</span>' +
      '<div class="mini">当前朗读使用浏览器自带的英文语音合成（TTS），不联网、不上传文字。自定义语音模型上传本阶段暂不开放，后续版本再提供；这里只保留说明。</div>' +
    '</div>';
  }

  function cet4RowHtml(raw) {
    const entry = cet4Lookup(raw && raw.word);
    if (!entry) return '';
    const added = cet4Added(entry.word);
    const mastered = cet4Mastered(entry.word);
    const search = [entry.word, entry.meaning, entry.root, entry.similar, entry.group].join(' ').toLowerCase();
    return '<div class="en-cet4-row' + (added ? ' added' : '') + '" data-cet4-row="' + esc(entry.word) + '" data-search="' + esc(search) + '">' +
      '<div class="en-cet4-main" data-cet4-open="' + esc(entry.word) + '" role="button" tabindex="0" aria-label="查看 ' + esc(entry.word) + ' 的例句、词根和近义词">' +
        '<div class="en-cet4-line">' +
          '<b class="en-cet4-word">' + esc(entry.word) + '</b>' +
          (entry.phonetic ? '<span class="en-cet4-phon">' + esc(entry.phonetic) + '</span>' : '') +
          (entry.pos ? '<span class="tag blue">' + esc(entry.pos) + '</span>' : '') +
          (mastered ? '<span class="tag ok">已掌握</span>' : (added ? '<span class="tag sub">已加入</span>' : '')) +
        '</div>' +
        '<div class="en-cet4-meaning">' + esc(entry.meaning) + '</div>' +
        (entry.root ? '<div class="en-cet4-hint" data-cet4-root><b>词根</b>' + esc(entry.root) + '</div>' : '') +
        (entry.similar ? '<div class="en-cet4-hint" data-cet4-similar><b>近义</b>' + esc(entry.similar) + '</div>' : '') +
      '</div>' +
      '<div class="en-cet4-act">' +
        '<button type="button" class="hs-btn hs-btn-icon hs-btn-secondary en-mini-btn" data-cet4-say="' + esc(entry.word) + '"' + (TTS.supported ? ' title="朗读 ' + esc(entry.word) + '"' : ' disabled title="当前浏览器不支持语音合成"') + '>' + ui.icon('speaker') + '</button>' +
        '<button type="button" class="en-term-add' + (added ? ' added' : '') + '" data-cet4-add="' + esc(entry.word) + '"' + (added ? ' disabled' : '') + '>' + (added ? '已加入' : '加入') + '</button>' +
      '</div>' +
    '</div>';
  }

  function cet4GroupHtml(group, gi) {
    const st = cet4GroupStats(group);
    const gid = String(group.id || group.name || '');
    const pct = st.total ? Math.round(st.added / st.total * 100) : 0;
    return '<details class="en-cet4-group"' + (gi === 0 ? ' open' : '') + ' data-cet4-group="' + esc(gid) + '">' +
      '<summary>' +
        '<span class="en-cet4-group-name">' + esc(group.name || '四级词汇') + '</span>' +
        '<span class="tag sub">' + st.total + ' 词</span>' +
        '<span class="en-cet4-group-progress" data-cet4-group-progress="' + esc(gid) + '">已加入 ' + st.added + '/' + st.total + '</span>' +
      '</summary>' +
      '<div class="en-cet4-group-body">' +
        '<div class="en-cet4-group-bar">' +
          '<span class="mini">' + pct + '% 已加入生词本</span>' +
          '<button type="button" class="en-term-add" data-cet4-group-add="' + esc(gid) + '"' + (st.added >= st.total ? ' disabled' : '') + '>' + (st.added >= st.total ? '本组已收齐' : '加入本组') + '</button>' +
        '</div>' +
        (group.words || []).map(cet4RowHtml).join('') +
      '</div>' +
    '</details>';
  }

  function cet4PanelHtml() {
    if (!CET4 || !CET4_GROUPS.length) {
      return '<div class="card flat en-cet4-empty">' +
        ui.empty('四级词汇数据没有加载出来', 'target') +
        '<div class="mini" style="text-align:center">把 site/js/data/cet4.js 放到项目里，或在 index.html 的 english.js 之前引入它，再刷新页面。</div>' +
        '<div class="row en-empty-actions"><button type="button" class="hs-btn hs-btn-md hs-btn-secondary" data-cet4-retry>' + ui.icon('refresh') + '重新加载</button></div>' +
      '</div>';
    }
    const st = cet4OverallStats();
    const pct = st.total ? Math.round(st.added / st.total * 100) : 0;
    return '<div class="en-cet4' + (S.cet4ShowRoot ? '' : ' no-root') + (S.cet4ShowSimilar ? '' : ' no-similar') + '" id="en-cet4">' +
      '<div class="en-cet4-tools">' +
        '<label class="en-search">' + ui.icon('search') +
          '<input id="en-cet4-q" type="search" placeholder="搜索四级词、释义、词根或近义词…" autocomplete="off" aria-label="搜索四级词汇" value="' + esc(S.cet4Query) + '">' +
        '</label>' +
        '<div class="en-cet4-switches">' +
          '<label class="en-switch"><input type="checkbox" id="en-cet4-root"' + (S.cet4ShowRoot ? ' checked' : '') + '><span class="en-switch-track" aria-hidden="true"></span><span>显示词根</span></label>' +
          '<label class="en-switch"><input type="checkbox" id="en-cet4-similar"' + (S.cet4ShowSimilar ? ' checked' : '') + '><span class="en-switch-track" aria-hidden="true"></span><span>显示近义词</span></label>' +
        '</div>' +
        '<span class="mini en-cet4-count" id="en-cet4-count">' + st.total + ' 个词</span>' +
      '</div>' +
      '<div class="en-cet4-progress">' +
        '<div class="en-cet4-progress-line"><span>生词本进度</span><span><b id="en-cet4-added">' + st.added + '</b> / ' + st.total + ' · 已掌握 <b id="en-cet4-mastered">' + st.mastered + '</b></span></div>' +
        ui.bar(pct) +
        '<div class="mini">点单词看例句、词根和近义词；「加入」会收进通用生词本，可到「单词卡」复习。搜索会跨组查找。</div>' +
      '</div>' +
      CET4_GROUPS.map(cet4GroupHtml).join('') +
      '<div class="empty" id="en-cet4-empty" hidden>没有匹配的四级词，换个关键词试试。</div>' +
      voiceNoteHtml() +
    '</div>';
  }

  function renderCet4() {
    const panel = document.getElementById('en-tab-cet4');
    if (!panel) return;
    panel.innerHTML = cet4PanelHtml();
    applyCet4Filter();
  }

  function applyCet4Filter() {
    const box = document.getElementById('en-cet4');
    if (!box) return;
    const q = String(S.cet4Query || '').trim().toLowerCase();
    let visible = 0;
    const rows = box.querySelectorAll('.en-cet4-row');
    for (let i = 0; i < rows.length; i++) {
      const hit = !q || String(rows[i].dataset.search || '').indexOf(q) >= 0;
      rows[i].hidden = !hit;
      if (hit) visible++;
    }
    const groups = box.querySelectorAll('.en-cet4-group');
    for (let i = 0; i < groups.length; i++) {
      const n = groups[i].querySelectorAll('.en-cet4-row:not([hidden])').length;
      groups[i].hidden = !n;
      if (q && n) groups[i].open = true;
    }
    const cnt = document.getElementById('en-cet4-count');
    if (cnt) cnt.textContent = visible + ' 个词';
    const empty = document.getElementById('en-cet4-empty');
    if (empty) empty.hidden = visible > 0;
  }

  function refreshCet4Marks() {
    const box = document.getElementById('en-cet4');
    if (!box) return;
    const st = cet4OverallStats();
    const addedEl = document.getElementById('en-cet4-added');
    const masteredEl = document.getElementById('en-cet4-mastered');
    if (addedEl) addedEl.textContent = String(st.added);
    if (masteredEl) masteredEl.textContent = String(st.mastered);
    const pct = st.total ? Math.round(st.added / st.total * 100) : 0;
    const fill = box.querySelector('.en-cet4-progress .progress-fill');
    if (fill) fill.style.width = Math.max(0, Math.min(100, pct)) + '%';
    const rows = box.querySelectorAll('[data-cet4-row]');
    for (let i = 0; i < rows.length; i++) {
      const added = cet4Added(rows[i].dataset.cet4Row);
      rows[i].classList.toggle('added', added);
      const btn = rows[i].querySelector('[data-cet4-add]');
      if (btn) {
        btn.disabled = added;
        btn.textContent = added ? '已加入' : '加入';
        btn.classList.toggle('added', added);
      }
    }
    const groups = box.querySelectorAll('[data-cet4-group]');
    for (let i = 0; i < groups.length; i++) {
      const group = cet4GroupById(groups[i].dataset.cet4Group);
      if (!group) continue;
      const gst = cet4GroupStats(group);
      const bar = groups[i].querySelector('[data-cet4-group-progress]');
      if (bar) bar.textContent = '已加入 ' + gst.added + '/' + gst.total;
      const gbtn = groups[i].querySelector('[data-cet4-group-add]');
      if (gbtn) {
        const full = gst.added >= gst.total;
        gbtn.disabled = full;
        gbtn.textContent = full ? '本组已收齐' : '加入本组';
      }
      const info = groups[i].querySelector('.en-cet4-group-bar .mini');
      if (info) info.textContent = (gst.total ? Math.round(gst.added / gst.total * 100) : 0) + '% 已加入生词本';
    }
  }

  async function refreshCet4FromStore() {
    try {
      const cards = await store.all('cards');
      S.allCardMap = buildAllCardMap(cards);
    } catch (e) { /* 读取失败就保留旧数据 */ }
    if (S.tab !== 'cet4' || !S.live) return;
    renderCet4();
  }

  async function addCet4Entry(entry, btn, silent) {
    if (!entry || !entry.word) return false;
    const key = normWord(entry.word);
    if (S.allCardMap[key]) {
      if (btn) { btn.disabled = true; btn.textContent = '已加入'; btn.classList.add('added'); }
      if (!silent) ui.toast('这个词已经在生词本里了');
      return false;
    }
    try {
      const card = await learn.addCard({
        word: entry.word,
        phonetic: entry.phonetic,
        pos: entry.pos,
        meaning: entry.meaning,
        example: entry.example,
        exampleZh: entry.exampleZh,
        mnemonic: entry.root ? '词根：' + entry.root : '',
        courseId: ''
      });
      if (!card) return false;
      card.root = entry.root || card.root || '';
      card.similar = entry.similar || card.similar || '';
      card.cet4 = true;
      card.cet4Group = entry.group || '';
      if (entry.pos) card.pos = entry.pos;
      try { await store.put('cards', card); } catch (e) { /* ignore */ }
      S.allCardMap[key] = card;
      if (S.cid === '') {
        S.wordSet.add(key);
        S.cardCount += 1;
        const stat = document.getElementById('en-stat-cards');
        if (stat) stat.textContent = String(S.cardCount);
      }
      refreshCet4Marks();
      refreshTermButtons();
      if (!silent) {
        ui.toast('已加入生词本', 'ok');
        refreshBadges();
        invalidateFlash();
      }
      return true;
    } catch (e) {
      if (!silent) ui.toast('加入失败：' + (e.message || '未知错误'), 'bad');
      return false;
    }
  }

  async function addCet4Group(groupId) {
    const group = cet4GroupById(groupId);
    if (!group) return;
    const entries = (group.words || []).map(function (w) { return cet4Lookup(w.word); }).filter(Boolean);
    const missing = entries.filter(function (w) { return !cet4Added(w.word); });
    if (!missing.length) {
      ui.toast('本组已经全部加入生词本了');
      refreshCet4Marks();
      return;
    }
    const ok = await ui.confirmBox(
      '把「' + esc(group.name || '本组') + '」中还没有加入的 ' + missing.length + ' 个词收进通用生词本？<br><span class="mini">已加入的词不会重复添加。</span>',
      { ok: '加入本组', cancel: '再想想' }
    );
    if (!ok) return;
    let added = 0;
    for (let i = 0; i < missing.length; i++) {
      if (await addCet4Entry(missing[i], null, true)) added++;
    }
    refreshCet4Marks();
    refreshBadges();
    invalidateFlash();
    if (added) ui.toast('已加入 ' + added + ' 个四级词', 'ok');
    else ui.toast('这些词都已经在生词本里了');
  }

  function openCet4Word(entry) {
    if (!entry) return;
    const added = cet4Added(entry.word);
    S.currentWord = {
      word: entry.word,
      sentence: entry.example || '',
      paragraph: '',
      local: entry.meaning || '',
      data: {
        word: entry.word,
        phonetic: entry.phonetic,
        pos: entry.pos,
        meaning: entry.meaning,
        example: entry.example,
        exampleZh: entry.exampleZh,
        mnemonic: ''
      },
      manual: '',
      added: added,
      general: true,
      cet4: entry,
      group: entry.group || ''
    };
    openDrawer('word');
    renderWordShell({ local: entry.meaning, data: S.currentWord.data, added: added, cet4: entry });
  }

  function rerenderOpenCet4Drawer() {
    const cw = S.currentWord;
    if (!cw || !cw.cet4 || !isDrawerOpen()) return;
    renderWordShell({ local: cw.local, data: cw.data, added: cw.added });
  }

  function bindCet4() {
    const panel = document.getElementById('en-tab-cet4');
    if (!panel) return;
    panel.addEventListener('click', function (e) {
      const say = e.target.closest('[data-cet4-say]');
      if (say) {
        e.preventDefault();
        TTS.speak(say.dataset.cet4Say, '朗读单词');
        return;
      }
      const add = e.target.closest('[data-cet4-add]');
      if (add) {
        e.preventDefault();
        const entry = cet4Lookup(add.dataset.cet4Add);
        if (entry) addCet4Entry(entry, add, false);
        return;
      }
      const groupAdd = e.target.closest('[data-cet4-group-add]');
      if (groupAdd) {
        e.preventDefault();
        addCet4Group(groupAdd.dataset.cet4GroupAdd);
        return;
      }
      const retry = e.target.closest('[data-cet4-retry]');
      if (retry) {
        e.preventDefault();
        cet4Promise = null;
        ensureCet4Data().then(function () {
          if (S.tab === 'cet4') renderCet4();
        });
        return;
      }
      const open = e.target.closest('[data-cet4-open]');
      if (open) {
        e.preventDefault();
        const entry = cet4Lookup(open.dataset.cet4Open);
        if (entry) openCet4Word(entry);
        return;
      }
      if (e.target.closest('input,textarea,select,label,summary,button,a')) return;
      const row = e.target.closest('[data-cet4-row]');
      if (row) {
        const entry = cet4Lookup(row.dataset.cet4Row);
        if (entry) openCet4Word(entry);
      }
    });
    panel.addEventListener('keydown', function (e) {
      const open = e.target.closest && e.target.closest('[data-cet4-open]');
      if (!open) return;
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      const entry = cet4Lookup(open.dataset.cet4Open);
      if (entry) openCet4Word(entry);
    });
    panel.addEventListener('input', function (e) {
      if (!e.target || e.target.id !== 'en-cet4-q') return;
      S.cet4Query = String(e.target.value || '');
      applyCet4Filter();
    });
    panel.addEventListener('change', function (e) {
      const t = e.target;
      if (!t) return;
      if (t.id === 'en-cet4-root') {
        S.cet4ShowRoot = !!t.checked;
        const box = document.getElementById('en-cet4');
        if (box) box.classList.toggle('no-root', !S.cet4ShowRoot);
        store.setMeta('englishCet4Root', S.cet4ShowRoot).catch(function () { /* ignore */ });
        rerenderOpenCet4Drawer();
      } else if (t.id === 'en-cet4-similar') {
        S.cet4ShowSimilar = !!t.checked;
        const box = document.getElementById('en-cet4');
        if (box) box.classList.toggle('no-similar', !S.cet4ShowSimilar);
        store.setMeta('englishCet4Similar', S.cet4ShowSimilar).catch(function () { /* ignore */ });
        rerenderOpenCet4Drawer();
      }
    });
  }

  /* ---------------- 抽屉（单词卡 / 长难句） ---------------- */
  function ensureDrawerRoot() {
    let root = document.getElementById('en-drawer-root');
    if (root) return root;
    root = document.createElement('div');
    root.className = 'en-drawer-root';
    root.id = 'en-drawer-root';
    root.innerHTML =
      '<div class="en-drawer-mask" data-drawer-close="1"></div>' +
      '<aside class="en-drawer" id="en-drawer" role="dialog" aria-modal="true" aria-label="英语学习面板">' +
        '<header class="en-drawer-head">' +
          '<div class="en-drawer-title" id="en-drawer-title">学习面板</div>' +
          '<span class="spacer"></span>' +
          '<button type="button" class="hs-btn hs-btn-icon hs-btn-secondary" id="en-drawer-close" title="关闭">' + ui.icon('x') + '</button>' +
        '</header>' +
        '<div class="en-drawer-body" id="en-drawer-body"></div>' +
      '</aside>';
    document.body.appendChild(root);
    root.querySelector('[data-drawer-close]').onclick = closeDrawer;
    root.querySelector('#en-drawer-close').onclick = closeDrawer;
    root.addEventListener('click', function (e) {
      const t = e.target.closest('[data-act]');
      if (!t) return;
      const act = t.dataset.act;
      if (act === 'speak') {
        e.preventDefault();
        TTS.speak(t.dataset.text || '', '朗读');
      } else if (act === 'sent-ai') {
        e.preventDefault();
        analyzeCurrentSentence();
      } else if (act === 'word-add') {
        e.preventDefault();
        addCurrentWord();
      } else if (act === 'word-manual') {
        e.preventDefault();
        manualWordMeaning();
      }
    });
    return root;
  }

  function drawerBody() { return document.getElementById('en-drawer-body'); }

  function openDrawer(kind) {
    if (TTS.active) TTS.stop();
    const root = ensureDrawerRoot();
    const panel = root.querySelector('#en-drawer');
    if (panel) panel.className = 'en-drawer' + (kind === 'sentence' ? ' wide' : '');
    root.classList.add('on');
    document.body.classList.add('en-drawer-open');
    const body = drawerBody();
    if (body) body.scrollTop = 0;
  }

  function closeDrawer() {
    const root = document.getElementById('en-drawer-root');
    if (root) root.classList.remove('on');
    if (TTS.active) TTS.stop();
    document.body.classList.remove('en-drawer-open');
    S.drawerSeq++;
    S.currentWord = null;
    S.currentSent = null;
  }

  function isDrawerOpen() {
    const root = document.getElementById('en-drawer-root');
    return !!(root && root.classList.contains('on'));
  }

  /* ---------------- 长难句手术刀 ---------------- */
  function openSentencePanel(sentence, paraIdx, paraText) {
    const sent = String(sentence || '').trim();
    if (!sent) return;
    const para = paraText != null ? String(paraText) : (S.paras[paraIdx] || '');
    S.currentSent = { sentence: sent, paragraph: para };
    const seq = ++S.drawerSeq;
    openDrawer('sentence');
    renderSentenceShell(sent, para);
    store.get('aikeys', sentKey(sent, para)).then(function (hit) {
      if (seq !== S.drawerSeq) return;
      if (hit && hit.payload) {
        const data = normalizeSentence(hit.payload);
        if (data.translation || data.structure.length) renderSentenceResult(data);
      }
    }).catch(function () { /* ignore */ });
  }

  function renderSentenceShell(sentence, paragraph) {
    const body = drawerBody();
    if (!body) return;
    const title = document.getElementById('en-drawer-title');
    if (title) title.textContent = '长难句手术刀';
    const askCtx = sentence + '\n\n' + String(paragraph || '').slice(0, 1000);
    body.innerHTML =
      '<div class="en-sent-quote">' + esc(sentence) + '</div>' +
      '<div class="row en-sent-tools">' +
        '<button type="button" class="hs-btn hs-btn-sm hs-btn-secondary" data-act="speak" data-text="' + esc(sentence) + '"' + (TTS.supported ? '' : ' disabled') + '>' + ui.icon('speaker') + '朗读句子</button>' +
        '<button type="button" class="hs-btn hs-btn-sm hs-btn-primary" data-act="sent-ai">' + ui.icon('sparkles') + '拆解这个句子</button>' +
      '</div>' +
      (ai.state.enabled ? '' : '<div class="mini en-drawer-hint">伴学引擎还没配置时仍可朗读、划词提问；拆解需要先在设置里配置伴学引擎。</div>') +
      '<div id="en-sent-result" class="en-sent-result">' +
        '<div class="en-sent-empty mini">点「拆解这个句子」，会按主谓宾定状从标出成分，再给大白话翻译和语序提示。</div>' +
      '</div>' +
      '<div class="en-drawer-foot">' +
        '<button type="button" class="ask-btn" data-ask="1" data-ask-name="' + esc(S.title || '英语句子') + '" data-ask-context="' + esc(askCtx) + '" data-ask-quote="' + esc(sentence) + '">' +
          ui.icon('chat') + '问汐讲这句</button>' +
      '</div>';
  }

  async function analyzeCurrentSentence() {
    const cur = S.currentSent;
    if (!cur) return;
    if (!requireAI()) return;
    const seq = S.drawerSeq;
    const btn = document.querySelector('#en-drawer-body [data-act="sent-ai"]');
    const oldHtml = btn ? btn.innerHTML : '';
    if (btn) { btn.disabled = true; btn.textContent = '正在拆解…'; }
    const result = document.getElementById('en-sent-result');
    if (result) result.innerHTML = '<div class="en-loading"><span class="dot-pulse"></span>汐 · 伴学笔记正在拆句子…</div>';
    try {
      const raw = await ai.cached(sentKey(cur.sentence, cur.paragraph), function () {
        return ai.json({
          system: [
            '你是英语长难句拆解教练，面向中国大学生。',
            '把句子按语法成分切分：structure 里每一项的 text 必须逐字来自原句，保持原顺序，不改写、不翻译；role 只能是 主语/谓语/宾语/定语/状语/从句/其他。',
            'translation 是自然、准确的中文翻译；order 用大白话说明中文语序（例如「先说谁做了什么，再说在哪里」）；tips 给 1-3 条真正有用的理解提示。',
            '只输出 JSON，不要 Markdown。'
          ].join('\n'),
          user: '句子：' + cur.sentence + '\n\n所在段落（仅供理解上下文）：\n' + String(cur.paragraph || '').slice(0, 1400),
          schemaHint: '{"translation":"中文翻译","structure":[{"text":"原句片段","role":"主语|谓语|宾语|定语|状语|从句|其他","note":"说明"}],"order":"大白话语序","tips":["提示1","提示2"]}'
        }, { role: 'ask' });
      });
      if (seq !== S.drawerSeq || !S.currentSent) return;
      const data = normalizeSentence(raw);
      if (!data.translation && !data.structure.length) throw new Error('这次没有返回可用的拆解');
      renderSentenceResult(data);
    } catch (e) {
      if (seq !== S.drawerSeq) return;
      if (result) {
        result.innerHTML = '<div class="en-callout warn"><div><b>这次没拆出来</b><div class="mini">' + esc(e.message || '未知错误') + '</div></div></div>';
      }
      ui.toast('拆解失败：' + (e.message || '未知错误'), 'bad');
    } finally {
      if (btn && seq === S.drawerSeq) { btn.disabled = false; btn.innerHTML = oldHtml || '拆解这个句子'; }
    }
  }

  function highlightSentence(sentence, structure) {
    let cursor = 0;
    let out = '';
    const s = String(sentence || '');
    const lower = s.toLowerCase();
    structure.forEach(function (seg) {
      const text = String(seg.text || '');
      if (!text) return;
      let idx = s.indexOf(text, cursor);
      if (idx < 0) idx = lower.indexOf(text.toLowerCase(), cursor);
      if (idx < 0) return;
      out += esc(s.slice(cursor, idx));
      out += '<mark class="en-role en-r-' + normalizeRole(seg.role) + '">' + esc(s.slice(idx, idx + text.length)) + '</mark>';
      cursor = idx + text.length;
    });
    out += esc(s.slice(cursor));
    return out;
  }

  function renderSentenceResult(data) {
    const box = document.getElementById('en-sent-result');
    if (!box) return;
    const structure = data.structure || [];
    const tips = data.tips || [];
    if (!structure.length && !data.translation) {
      box.innerHTML = '<div class="en-callout warn"><div>这次没返回可用的拆解，可以再点一次，或者直接问汐。</div></div>';
      return;
    }
    const sentence = S.currentSent ? S.currentSent.sentence : '';
    let html = '<div class="en-sent-hl">' + (structure.length ? highlightSentence(sentence, structure) : esc(sentence)) + '</div>';
    if (structure.length) {
      const used = [];
      structure.forEach(function (x) {
        if (used.indexOf(x.role) < 0) used.push(x.role);
      });
      html += '<div class="en-legend">' + used.map(function (r) {
        return '<span class="en-role-tag en-r-' + normalizeRole(r) + '">' + esc(r) + '</span>';
      }).join('') + '</div>';
      html += '<div class="en-role-list">' + structure.map(function (seg) {
        return '<div class="en-role-item en-r-' + normalizeRole(seg.role) + '">' +
          '<span class="en-role-tag">' + esc(seg.role) + '</span>' +
          '<div class="en-role-body"><b>' + esc(seg.text) + '</b>' +
            (seg.note ? '<span>' + tex.richSafe(seg.note) + '</span>' : '') +
          '</div>' +
        '</div>';
      }).join('') + '</div>';
    }
    if (data.translation) {
      html += '<div class="en-trans-block"><span class="en-block-tag">参考翻译</span><div>' + tex.richSafe(data.translation) + '</div></div>';
    }
    if (data.order) {
      html += '<div class="en-order-block"><span class="en-block-tag">大白话语序</span><div>' + tex.richSafe(data.order) + '</div></div>';
    }
    if (tips.length) {
      html += '<div class="en-tips"><span class="en-block-tag">理解提示</span><ul>' + tips.map(function (t) {
        return '<li>' + tex.richSafe(t) + '</li>';
      }).join('') + '</ul></div>';
    }
    box.innerHTML = html;
  }

  /* ---------------- 单词卡抽屉 ---------------- */
  function openWordPanel(word, sentenceEl, paraIdx, opts) {
    const clean = cleanWord(word);
    if (!clean) return;
    const o = opts || {};
    const para = o.paraText != null ? String(o.paraText) : (S.paras[paraIdx] || '');
    const sentence = sentenceEl ? String(sentenceEl.textContent || '').trim() : '';
    const cet4 = cet4Lookup(clean);
    const local = lookupTerm(clean) || (cet4 ? cet4.meaning : '');
    const general = !!o.general;
    const added = general ? cet4Added(clean) : S.wordSet.has(normWord(clean));
    S.currentWord = {
      word: clean,
      sentence: sentence,
      paragraph: para,
      local: local,
      data: null,
      manual: '',
      added: added,
      general: general,
      cet4: cet4,
      group: cet4 ? cet4.group : ''
    };
    const seq = ++S.drawerSeq;
    openDrawer('word');
    renderWordShell({ local: local, added: added, loading: !!ai.state.enabled, cet4: cet4 });
    if (!ai.state.enabled) return;
    ai.cached(wordKey(clean, sentence), function () {
      return ai.json({
        system: [
          '你是英语词汇伙伴，面向中国大学生。',
          '结合给定上下文，解释这个单词在句子里的具体含义；如果上下文没有特殊含义，就给最常用的释义。',
          'phonetic 用 IPA 并带斜杠；pos 用 n./v./adj./adv. 等缩写；meaning 要短，只给结合上下文的中文释义。',
          'example 造一个 8-16 词的英文例句，exampleZh 给中文；mnemonic 可给一条简短助记（没有就空字符串）。',
          '只输出 JSON，不要 Markdown。'
        ].join('\n'),
        user: '单词：' + clean + '\n所在句子：' + (sentence || '（无，独立查词）') + '\n所在段落：' + String(para || '').slice(0, 900),
        schemaHint: '{"word":"单词","phonetic":"/ˈwɜːd/","pos":"n.","meaning":"结合上下文的中文释义","example":"英文例句","exampleZh":"例句中文","mnemonic":"助记"}'
      }, { role: 'ask' });
    }).then(function (raw) {
      if (seq !== S.drawerSeq || !S.currentWord) return;
      const data = normalizeWord(raw, clean);
      S.currentWord.data = data;
      renderWordShell({ local: local, data: data, added: S.currentWord.added });
    }).catch(function (e) {
      if (seq !== S.drawerSeq || !S.currentWord) return;
      renderWordShell({ local: local, added: S.currentWord.added, error: e.message || '未知错误' });
    });
  }

  function renderWordShell(state) {
    const body = drawerBody();
    if (!body || !S.currentWord) return;
    const cw = S.currentWord;
    const d = state.data || {};
    const c4 = state.cet4 || cw.cet4 || null;
    const meaning = d.meaning || cw.manual || state.local || (c4 ? c4.meaning : '') || '';
    const phonetic = d.phonetic || (c4 ? c4.phonetic : '') || '';
    const pos = d.pos || (c4 ? c4.pos : '') || '';
    const example = d.example || (c4 ? c4.example : '') || '';
    const exampleZh = d.exampleZh || (c4 ? c4.exampleZh : '') || '';
    const added = cw.general ? cet4Added(cw.word) : (!!state.added || S.wordSet.has(normWord(cw.word)));
    const title = document.getElementById('en-drawer-title');
    if (title) title.textContent = c4 ? '四级词汇卡片' : '单词卡片';

    let html = '<div class="en-word-head">' +
      '<div class="en-word-main">' +
        '<h2 class="en-word-word">' + esc(cw.word) + '</h2>' +
        '<div class="en-word-phon">' + (phonetic ? esc(phonetic) : '<span class="mini">音标暂缺</span>') + '</div>' +
      '</div>' +
      '<button type="button" class="hs-btn hs-btn-sm hs-btn-secondary" data-act="speak" data-text="' + esc(cw.word) + '"' + (TTS.supported ? '' : ' disabled') + '>' + ui.icon('speaker') + '朗读</button>' +
    '</div>';

    if (c4 || pos) {
      html += '<div class="row en-word-tags">' +
        (c4 ? '<span class="tag tone-en">四级词汇</span>' : '') +
        (c4 && c4.group ? '<span class="tag sub">' + esc(c4.group) + '</span>' : '') +
        (pos ? '<span class="tag blue">' + esc(pos) + '</span>' : '') +
      '</div>';
    }
    if (state.loading && !state.data) {
      html += '<div class="en-loading"><span class="dot-pulse"></span> 汐正在结合上下文查词…</div>';
    }
    if (state.error) {
      html += '<div class="en-callout warn"><div><b>查词没成功</b><div class="mini">' + esc(state.error) + '</div></div></div>';
    }
    html += '<div class="en-word-meaning' + (meaning ? '' : ' is-empty') + '">' +
      (meaning ? tex.richSafe(meaning) : '还没有释义，可以手动补一个再收进生词本。') + '</div>';
    if (state.local && d.meaning && state.local !== d.meaning) {
      html += '<div class="mini en-word-local">' + (c4 ? '内置词表释义：' : '术语库释义：') + esc(state.local) + '</div>';
    }
    if (example) {
      html += '<div class="en-word-section"><span class="en-block-tag">例句</span>' +
        '<div class="en-word-example">' + esc(example) +
          (TTS.supported ? ' <button type="button" class="en-word-say-inline" data-act="speak" data-text="' + esc(example) + '" title="朗读例句">' + ui.icon('speaker') + '</button>' : '') +
        '</div>' +
        (exampleZh ? '<div class="mini">' + esc(exampleZh) + '</div>' : '') +
      '</div>';
    }
    if (c4 && c4.root && S.cet4ShowRoot) {
      html += '<div class="en-word-section"><span class="en-block-tag">词根词缀</span><div class="en-word-root">' + esc(c4.root) + '</div></div>';
    }
    if (c4 && c4.similar && S.cet4ShowSimilar) {
      html += '<div class="en-word-section"><span class="en-block-tag">近义词</span><div class="en-word-similar">' + esc(c4.similar) + '</div></div>';
    }
    if (c4 && (!S.cet4ShowRoot || !S.cet4ShowSimilar)) {
      html += '<div class="mini en-word-toggle-tip">词根 / 近义词提示可在「四级词汇」页用开关显示。</div>';
    }
    if (d.mnemonic) {
      html += '<div class="en-word-section"><span class="en-block-tag">助记</span><div class="en-word-mnemonic">💡 ' + esc(d.mnemonic) + '</div></div>';
    }
    html += '<div class="en-word-actions">' +
      '<button type="button" class="hs-btn hs-btn-md hs-btn-primary" data-act="word-add"' + (added ? ' disabled' : '') + '>' + ui.icon('plus') + (added ? '已在生词本' : '加入生词本') + '</button>' +
      '<button type="button" class="hs-btn hs-btn-md hs-btn-secondary" data-act="word-manual">' + ui.icon('edit') + '手动填写释义</button>' +
    '</div>';
    html += '<div class="mini en-word-source">' + (cw.general
      ? '加入通用生词本（四级词汇）'
      : (S.cid ? '加入《' + esc(S.title) + '》的生词本' : '不挂课程，加入通用生词本')) + '</div>';
    html += '<div class="en-drawer-foot">' +
      '<button type="button" class="ask-btn" data-ask="1" data-ask-name="' + esc(S.title || '英语词汇') + '" data-ask-context="' + esc('单词：' + cw.word + '\n释义：' + (meaning || '（暂无）') + '\n例句：' + (example || '') + '\n所在句子：' + cw.sentence) + '" data-ask-quote="' + esc(cw.word) + '">' +
        ui.icon('chat') + '问汐这个词</button>' +
    '</div>';
    body.innerHTML = html;
  }

  async function addCurrentWord() {
    const cw = S.currentWord;
    if (!cw) return;
    const general = !!cw.general;
    const courseId = general ? '' : S.cid;
    const d = cw.data || {};
    const c4 = cw.cet4 || null;
    const meaning = d.meaning || cw.manual || cw.local || (c4 ? c4.meaning : '') || '';
    if (!meaning) {
      ui.toast('先补一个中文释义，再收进生词本');
      return;
    }
    const already = general ? cet4Added(cw.word) : S.wordSet.has(normWord(cw.word));
    if (already) {
      cw.added = true;
      renderWordShell({ local: cw.local, data: d, added: true });
      ui.toast('这个词已经在生词本里了');
      return;
    }
    try {
      const card = await learn.addCard({
        word: cw.word,
        phonetic: d.phonetic || (c4 ? c4.phonetic : '') || '',
        pos: d.pos || (c4 ? c4.pos : '') || '',
        meaning: meaning,
        example: d.example || (c4 ? c4.example : '') || '',
        exampleZh: d.exampleZh || (c4 ? c4.exampleZh : '') || '',
        mnemonic: d.mnemonic || (c4 && c4.root ? '词根：' + c4.root : ''),
        courseId: courseId
      });
      if (card) {
        if (c4) {
          card.root = c4.root || card.root || '';
          card.similar = c4.similar || card.similar || '';
          card.cet4 = true;
          card.cet4Group = c4.group || '';
        }
        if (d.pos && card.pos !== d.pos) card.pos = d.pos;
        else if (!card.pos && c4 && c4.pos) card.pos = c4.pos;
        try { await store.put('cards', card); } catch (e) { /* ignore */ }
        S.allCardMap[normWord(cw.word)] = card;
      }
      cw.added = true;
      if (courseId === S.cid) {
        S.wordSet.add(normWord(cw.word));
        S.cardCount += 1;
        const stat = document.getElementById('en-stat-cards');
        if (stat) stat.textContent = String(S.cardCount);
      }
      refreshTermButtons();
      refreshCet4Marks();
      invalidateFlash();
      renderWordShell({ local: cw.local, data: d, added: true });
      ui.toast('已加入生词本', 'ok');
      refreshBadges();
    } catch (e) {
      ui.toast('加入失败：' + (e.message || '未知错误'), 'bad');
    }
  }

  async function manualWordMeaning() {
    const cw = S.currentWord;
    if (!cw) return;
    const v = await ui.askBox('给「' + esc(cw.word) + '」填一个中文释义', {
      value: cw.manual || (cw.data && cw.data.meaning) || cw.local || '',
      placeholder: '例如：导数；微商',
      multiline: true,
      ok: '保存释义'
    });
    if (v == null) return;
    cw.manual = v;
    if (cw.data) cw.data.meaning = v;
    else cw.local = v;
    renderWordShell({ local: cw.local, data: cw.data, added: cw.added });
    ui.toast('释义已填好，可以加入生词本了', 'ok');
  }

  /* ---------------- 阅读区 ---------------- */
  function articleSentences() {
    const out = [];
    S.paras.forEach(function (p) {
      splitSentences(p).forEach(function (s) { out.push(s); });
    });
    return out;
  }

  function fillCachedTranslations(from, to) {
    const slice = S.paras.slice(from, to);
    if (!slice.length) return Promise.resolve();
    return Promise.all(slice.map(function (p) { return store.get('aikeys', transKey(p)).catch(function () { return null; }); }))
      .then(function (rows) {
        rows.forEach(function (r, k) {
          if (!r || !r.payload) return;
          const i = from + k;
          S.translations[i] = String(r.payload);
          const el = document.querySelector('#en-read .en-zh[data-p="' + i + '"]');
          if (el) {
            el.dataset.has = '1';
            el.innerHTML = '<span class="en-zh-tag">译</span>' + tex.richSafe(String(r.payload));
            el.hidden = !(S.mode === 'both');
          }
        });
        paintTransMeta();
      }).catch(function () { /* ignore */ });
  }

  function paintTransMeta() {
    const el = document.getElementById('en-trans-meta');
    const total = S.paras.length;
    const done = Object.keys(S.translations).length;
    if (el) el.textContent = total ? ('已译 ' + done + ' / ' + total + ' 段') : '';
    const stat = document.getElementById('en-stat-trans');
    if (stat) stat.textContent = String(done);
  }

  function syncMode(mode) {
    S.mode = mode === 'both' ? 'both' : 'en';
    const seg = document.getElementById('en-mode-seg');
    if (seg) {
      const btns = seg.querySelectorAll('[data-mode]');
      for (let i = 0; i < btns.length; i++) btns[i].classList.toggle('on', btns[i].dataset.mode === S.mode);
    }
    const zhNodes = document.querySelectorAll('#en-read .en-zh');
    for (let i = 0; i < zhNodes.length; i++) {
      zhNodes[i].hidden = !(S.mode === 'both' && zhNodes[i].dataset.has === '1');
    }
    paintTransMeta();
    if (S.mode === 'both' && !Object.keys(S.translations).length) {
      ui.toast('还没有译文：点「生成全文对照」');
    }
  }

  function translateButtonHtml() {
    return ui.icon('sparkles') + '生成全文对照';
  }

  async function translateAll() {
    if (!S.hasArticle || !S.paras.length) return;
    if (!requireAI()) return;
    if (S.translating) return;
    S.translating = true;
    const pageToken = S.buildToken;
    const btn = document.getElementById('en-translate');
    const oldHtml = btn ? btn.innerHTML : translateButtonHtml();
    if (btn) { btn.disabled = true; btn.textContent = '正在检查缓存…'; }

    try {
      const keys = S.paras.map(transKey);
      const rows = await Promise.all(keys.map(function (k) { return store.get('aikeys', k).catch(function () { return null; }); }));
      if (pageToken !== S.buildToken) return;
      const pending = [];
      rows.forEach(function (r, i) {
        if (r && r.payload) S.translations[i] = String(r.payload);
        else pending.push(i);
      });
      paintTransMeta();
      fillVisibleTranslations();

      if (!pending.length) {
        syncMode('both');
        ui.toast('全部段落已经有译文了', 'ok');
        return;
      }

      const batches = [];
      for (let i = 0; i < pending.length; i += 8) batches.push(pending.slice(i, i + 8));
      const ok = await ui.confirmBox(
        '将把 ' + pending.length + ' 个段落分 ' + batches.length + ' 批发给 生成对照译文。<br><span class="mini">结果会按段落缓存，下次不用重新生成。</span>',
        { ok: '开始生成', cancel: '先不生成' }
      );
      if (!ok || pageToken !== S.buildToken) return;

      const meta = document.getElementById('en-trans-meta');
      let done = 0;
      for (let bi = 0; bi < batches.length; bi++) {
        if (!S.live || pageToken !== S.buildToken) return;
        const idxs = batches[bi];
        if (meta) meta.textContent = '正在生成第 ' + (bi + 1) + ' / ' + batches.length + ' 批…';
        const paras = idxs.map(function (i) { return S.paras[i]; });
        const userText = paras.map(function (p, k) { return '【' + (k + 1) + '】' + p; }).join('\n\n');
        const raw = await ai.json({
          system: [
            '你是专业英中翻译，面向中国大学生。',
            '把每一段英文译成准确、通顺的简体中文；数学术语用通行译法；保留段落数量与顺序。',
            '不要解释、不要 Markdown、不要逐句对照，只给整段译文。',
            '只输出 JSON：{"translations":["第一段译文","第二段译文", ...]}，数组长度必须等于输入段落数。'
          ].join('\n'),
          user: '请翻译下面 ' + paras.length + ' 段英文：\n\n' + userText,
          schemaHint: '{"translations":["第一段中文","第二段中文"]}'
        }, { role: 'ask' });
        const outs = normalizeTranslations(raw, idxs.length);
        if (!outs.length) throw new Error('这次没有返回译文');
        if (pageToken !== S.buildToken) return;
        for (let k = 0; k < idxs.length; k++) {
          const zh = String(outs[k] || '').trim();
          if (!zh) continue;
          const i = idxs[k];
          S.translations[i] = zh;
          done++;
          try {
            await store.put('aikeys', { key: transKey(S.paras[i]), payload: zh, at: Date.now() });
          } catch (e) { /* 缓存写失败不影响展示 */ }
        }
        fillVisibleTranslations();
        if (meta) meta.textContent = '已生成 ' + done + ' / ' + pending.length + ' 段';
      }
      syncMode('both');
      ui.toast('全文对照已生成', 'ok');
    } catch (e) {
      ui.toast('生成对照失败：' + (e.message || '未知错误'), 'bad');
      const meta = document.getElementById('en-trans-meta');
      if (meta) meta.textContent = '生成中断：' + (e.message || '未知错误');
    } finally {
      if (pageToken === S.buildToken) {
        S.translating = false;
        if (btn) { btn.disabled = false; btn.innerHTML = oldHtml || translateButtonHtml(); }
      }
    }
  }

  function fillVisibleTranslations() {
    S.paras.slice(0, S.readCount).forEach(function (p, i) {
      const zh = S.translations[i];
      if (!zh) return;
      const el = document.querySelector('#en-read .en-zh[data-p="' + i + '"]');
      if (!el) return;
      if (el.dataset.has !== '1') {
        el.dataset.has = '1';
        el.innerHTML = '<span class="en-zh-tag">译</span>' + tex.richSafe(String(zh));
      }
      el.hidden = !(S.mode === 'both');
    });
  }

  function currentReadIndex() {
    const nodes = document.querySelectorAll('#en-read .en-para');
    let idx = 0;
    for (let i = 0; i < nodes.length; i++) {
      const r = nodes[i].getBoundingClientRect();
      if (r.top <= 190) idx = Number(nodes[i].dataset.p) || 0;
      else break;
    }
    return idx;
  }

  function updateMore() {
    const wrap = document.getElementById('en-more-wrap');
    if (!wrap) return;
    const left = Math.max(0, S.paras.length - S.readCount);
    if (left > 0) {
      wrap.innerHTML = '<button type="button" class="hs-btn hs-btn-md hs-btn-secondary" id="en-more">继续读后面的 ' + Math.min(PAGE_LIMIT, left) + ' 段（还有 ' + left + ' 段）</button>';
      const b = document.getElementById('en-more');
      if (b) b.onclick = function () { expandReadTo(S.readCount + PAGE_LIMIT); };
    } else {
      wrap.innerHTML = '<div class="mini en-read-end">已经读到末尾 · 共 ' + S.paras.length + ' 段</div>';
    }
  }

  function expandReadTo(end) {
    const target = Math.min(S.paras.length, Math.max(S.readCount, end));
    if (target <= S.readCount) return;
    const read = document.getElementById('en-read');
    if (!read) return;
    let html = '';
    for (let i = S.readCount; i < target; i++) html += paragraphHtml(S.paras[i], i, S.translations[i]);
    read.insertAdjacentHTML('beforeend', html);
    const from = S.readCount;
    S.readCount = target;
    updateMore();
    fillVisibleTranslations();
    fillCachedTranslations(from, target);
  }

  function bindRead() {
    if (!S.hasArticle) return;
    const seg = document.getElementById('en-mode-seg');
    if (seg) {
      seg.addEventListener('click', function (e) {
        const b = e.target.closest('[data-mode]');
        if (b) syncMode(b.dataset.mode);
      });
    }
    const fontBtns = document.querySelectorAll('[data-font]');
    for (let i = 0; i < fontBtns.length; i++) {
      fontBtns[i].onclick = function () {
        const d = Number(fontBtns[i].dataset.font) || 0;
        S.fontSize = clamp(S.fontSize + d, 16, 24);
        const read = document.getElementById('en-read');
        if (read) read.style.setProperty('--en-read-fs', S.fontSize + 'px');
        const val = document.getElementById('en-font-val');
        if (val) val.textContent = String(S.fontSize);
        store.setMeta('englishFont', S.fontSize).catch(function () { /* ignore */ });
      };
    }
    const tr = document.getElementById('en-translate');
    if (tr) tr.onclick = translateAll;

    const toggle = document.getElementById('en-tts-toggle');
    if (toggle) toggle.onclick = function () {
      if (!TTS.supported) return;
      if (TTS.paused) TTS.resume();
      else if (TTS.active) TTS.pause();
      else TTS.speakList(articleSentences(), '全文');
    };
    const stop = document.getElementById('en-tts-stop');
    if (stop) stop.onclick = function () { TTS.stop(); };
    paintTts();
    paintTransMeta();

    const more = document.getElementById('en-more');
    if (more) more.onclick = function () { expandReadTo(S.readCount + PAGE_LIMIT); };

    const read = document.getElementById('en-read');
    if (!read) return;
    read.addEventListener('click', function (e) {
      if (Date.now() < S.suppressClick) return;
      try {
        const sel = window.getSelection ? String(window.getSelection().toString() || '').trim() : '';
        if (sel.length > 2 && /\s/.test(sel)) return;
      } catch (err) { /* ignore */ }
      const w = e.target.closest('.en-w');
      if (w) {
        const pNode = w.closest('.en-para');
        const sNode = w.closest('.en-s');
        e.preventDefault();
        e.stopPropagation();
        openWordPanel(w.dataset.w, sNode, Number(pNode && pNode.dataset.p) || 0);
        return;
      }
      const s = e.target.closest('.en-s');
      if (s) {
        const pNode = s.closest('.en-para');
        e.preventDefault();
        openSentencePanel(String(s.textContent || '').trim(), Number(pNode && pNode.dataset.p) || 0);
      }
    });
  }

  /* ---------------- 每日短文 ---------------- */
  function dailyAllArticles() {
    return (S.daily.generated || []).concat(CET4_PASSAGES || []);
  }

  function dailyFindArticle(id) {
    const list = dailyAllArticles();
    for (let i = 0; i < list.length; i++) {
      if (String(list[i].id || '') === String(id)) return list[i];
    }
    return null;
  }

  function dailyArticleWords(art) {
    let n = 0;
    ((art && art.paragraphs) || []).forEach(function (p) { n += countWords(p && p.en); });
    return n;
  }

  function dailySentences(art) {
    const out = [];
    ((art && art.paragraphs) || []).forEach(function (p) {
      splitSentences(p && p.en).forEach(function (s) { out.push(s); });
    });
    return out;
  }

  function dailyCardHtml(art) {
    const first = art.paragraphs && art.paragraphs[0] ? String(art.paragraphs[0].en || '') : '';
    const excerpt = first.length > 150 ? first.slice(0, 150).replace(/\s+\S*$/, '') + '…' : first;
    return '<article class="en-daily-card">' +
      '<div class="en-daily-card-top">' +
        '<span class="tag tone-en">' + esc(art.level || '短文') + '</span>' +
        (art.ai ? '<span class="tag gold">AI 生成</span>' : '<span class="tag sub">内置</span>') +
      '</div>' +
      '<h3 class="en-daily-card-title">' + esc(art.title || '每日短文') + '</h3>' +
      (art.subtitle ? '<div class="mini en-daily-card-sub">' + esc(art.subtitle) + '</div>' : '') +
      '<p class="en-daily-excerpt">' + esc(excerpt) + '</p>' +
      '<div class="mini en-daily-card-meta">' + dailyArticleWords(art) + ' 词 · ' + ((art.paragraphs || []).length) + ' 段' + (art.topic ? ' · ' + esc(art.topic) : '') + '</div>' +
      '<div class="en-daily-card-actions"><button type="button" class="hs-btn hs-btn-sm hs-btn-primary" data-daily-open="' + esc(art.id || '') + '">' + ui.icon('book-open') + '开始阅读</button></div>' +
    '</article>';
  }

  function dailyParagraphHtml(p, idx) {
    const en = String((p && p.en) || '');
    const zh = String((p && p.zh) || '');
    const sents = splitSentences(en);
    const inner = sents.map(function (s, si) {
      return '<span class="en-s" data-p="' + idx + '" data-s="' + si + '">' + wordSpans(s) + '</span>';
    }).join(' ');
    const showZh = !!zh && S.daily.mode === 'both';
    return '<div class="en-para" data-p="' + idx + '">' +
      '<div class="en-para-head"><span>第 ' + (idx + 1) + ' 段</span>' +
        '<span class="en-daily-para-tools"><span>' + countWords(en) + ' 词</span>' +
          (TTS.supported ? '<button type="button" class="en-daily-para-say" data-daily-say-para="' + idx + '" title="朗读本段">' + ui.icon('speaker') + '</button>' : '') +
        '</span>' +
      '</div>' +
      '<p class="en-text">' + inner + '</p>' +
      '<div class="en-zh" data-p="' + idx + '" data-has="' + (zh ? '1' : '0') + '"' + (showZh ? '' : ' hidden') + '>' +
        (zh ? '<span class="en-zh-tag">译</span>' + tex.richSafe(zh) : '') +
      '</div>' +
    '</div>';
  }

  function dailyKeysHtml(art) {
    const keys = Array.isArray(art && art.keyWords) ? art.keyWords : [];
    const seen = {};
    const items = [];
    keys.forEach(function (w) {
      const word = cleanWord(w);
      if (!word) return;
      const key = normWord(word);
      if (!key || seen[key]) return;
      seen[key] = 1;
      const entry = cet4Lookup(word);
      items.push('<button type="button" class="en-daily-chip' + (entry ? ' cet4' : '') + '" data-daily-word="' + esc(word) + '"' + (entry ? ' title="' + esc(entry.meaning) + '"' : '') + '>' +
        esc(word) + (entry ? '<span class="en-daily-chip-tag">四级</span>' : '') +
      '</button>');
    });
    if (!items.length) return '';
    return '<div class="en-daily-keys">' +
      '<span class="en-block-tag">本篇四级词汇</span>' +
      '<div class="en-daily-chips">' + items.join('') + '</div>' +
      '<div class="mini">点词可看释义、词根和近义词。</div>' +
    '</div>';
  }

  function dailyListHtml() {
    const list = dailyAllArticles();
    const aiReady = !!(ai.state && ai.state.enabled);
    let cards = list.map(dailyCardHtml).join('');
    if (!cards) {
      cards = '<div class="card flat en-daily-empty">' + ui.empty('内置短文没有加载出来', 'book') +
        '<div class="mini" style="text-align:center">检查 site/js/data/cet4.js 是否存在，或刷新页面重试。</div></div>';
    }
    return '<div class="en-daily">' +
      '<div class="en-callout">' + ui.icon('book') +
        '<div><b>每日短文</b><div class="mini">内置 ' + (CET4_PASSAGES || []).length + ' 篇科普与小故事，尽量穿插四级词汇。点文章中任意单词可查词、听发音、加入生词本；点句子可拆解长难句。</div></div>' +
      '</div>' +
      '<div class="en-daily-prompt-box">' +
        '<div class="en-daily-prompt-head"><span class="en-block-tag">AI 定制短文</span><span class="mini">' + (aiReady ? '伴学引擎已连接' : '未配置伴学引擎时只能读内置短文') + '</span></div>' +
        '<textarea id="en-daily-prompt" rows="3" maxlength="300" placeholder="例如：写一篇 200 词左右的科普短文，讲讲为什么海水是咸的，尽量用上四级词汇。">' + esc(S.daily.prompt) + '</textarea>' +
        '<div class="row en-daily-prompt-actions">' +
          '<button type="button" class="hs-btn hs-btn-md hs-btn-primary" id="en-daily-gen">' + ui.icon('sparkles') + '生成短文</button>' +
          '<span class="mini" id="en-daily-gen-status">' + (aiReady ? '会按你的提示词生成 3–5 段中英对照短文（Ctrl+Enter 也可）' : '需要先在「设置 → 伴学引擎」配置 Key') + '</span>' +
        '</div>' +
      '</div>' +
      '<div class="en-daily-list">' + cards + '</div>' +
      voiceNoteHtml() +
    '</div>';
  }

  function dailyReaderHtml(art) {
    const paras = (art.paragraphs || []).map(dailyParagraphHtml).join('');
    return '<div class="en-daily en-daily-reader">' +
      '<div class="en-daily-read-head">' +
        '<button type="button" class="hs-btn hs-btn-sm hs-btn-secondary" data-daily-back>' + ui.icon('arrow-left') + '短文列表</button>' +
        '<div class="en-daily-read-title">' +
          '<h2>' + esc(art.title || '每日短文') + '</h2>' +
          '<div class="mini">' + esc(art.subtitle || '') + '</div>' +
        '</div>' +
      '</div>' +
      '<div class="en-toolbar">' +
        '<div class="seg" id="en-daily-mode-seg">' +
          '<button type="button" data-daily-mode="both"' + (S.daily.mode === 'both' ? ' class="on"' : '') + '>中英对照</button>' +
          '<button type="button" data-daily-mode="en"' + (S.daily.mode === 'en' ? ' class="on"' : '') + '>隐藏译文</button>' +
        '</div>' +
        '<div class="row en-tts-row">' +
          '<button type="button" class="hs-btn hs-btn-sm hs-btn-secondary" id="en-daily-tts-toggle">' + ui.icon('speaker') + '<span id="en-daily-tts-label">朗读短文</span></button>' +
          '<button type="button" class="hs-btn hs-btn-sm hs-btn-secondary" id="en-daily-tts-stop" disabled>停止</button>' +
          '<span class="mini" id="en-daily-tts-status"></span>' +
        '</div>' +
        '<span class="spacer"></span>' +
        '<span class="mini">' + dailyArticleWords(art) + ' 词 · ' + ((art.paragraphs || []).length) + ' 段</span>' +
      '</div>' +
      '<article class="en-read en-daily-read" id="en-daily-read">' + paras + '</article>' +
      dailyKeysHtml(art) +
      voiceNoteHtml() +
    '</div>';
  }

  function renderDaily() {
    const box = document.getElementById('en-daily');
    if (!box) return;
    if (S.daily.view === 'read' && S.daily.article) box.innerHTML = dailyReaderHtml(S.daily.article);
    else box.innerHTML = dailyListHtml();
    syncDailyMode();
    paintDailyTts();
  }

  function syncDailyMode() {
    S.daily.mode = S.daily.mode === 'both' ? 'both' : 'en';
    const seg = document.getElementById('en-daily-mode-seg');
    if (seg) {
      const btns = seg.querySelectorAll('[data-daily-mode]');
      for (let i = 0; i < btns.length; i++) btns[i].classList.toggle('on', btns[i].dataset.dailyMode === S.daily.mode);
    }
    const zhNodes = document.querySelectorAll('#en-daily .en-zh');
    for (let i = 0; i < zhNodes.length; i++) {
      zhNodes[i].hidden = !(S.daily.mode === 'both' && zhNodes[i].dataset.has === '1');
    }
  }

  function openDailyArticle(id) {
    const art = dailyFindArticle(id);
    if (!art) return;
    if (TTS.active) TTS.stop();
    S.daily.article = art;
    S.daily.view = 'read';
    S.daily.mode = 'en';
    renderDaily();
    window.scrollTo(0, 0);
  }

  function cet4SampleWords(n) {
    const out = [];
    const total = CET4_LIST.length;
    const want = n || 24;
    if (!total) return out;
    const step = Math.max(1, Math.floor(total / want));
    for (let i = 0; i < total && out.length < want; i += step) out.push(CET4_LIST[i].word);
    return out;
  }

  function normalizeDailyArticle(raw, prompt) {
    const d = asObj(raw) || {};
    let source = Array.isArray(raw) ? raw : (d.paragraphs || d.paras || d.content || (d.article && d.article.paragraphs));
    if (!Array.isArray(source)) return null;
    const paragraphs = [];
    source.forEach(function (x) {
      if (typeof x === 'string') {
        const en = x.trim();
        if (en) paragraphs.push({ en: en, zh: '' });
        return;
      }
      const o = asObj(x) || {};
      const en = String(o.en || o.english || o.text || o.content || '').trim();
      const zh = String(o.zh || o.chinese || o.translation || o.cn || '').trim();
      if (en) paragraphs.push({ en: en, zh: zh });
    });
    if (!paragraphs.length) return null;
    if (paragraphs.length > 8) paragraphs.length = 8;
    const title = String(d.title || d.name || (d.article && d.article.title) || '').trim() || ('AI 短文 · ' + String(prompt || '').slice(0, 24));
    const subtitle = String(d.subtitle || d.note || (d.article && d.article.subtitle) || 'AI 生成 · 按你的提示词').trim();
    const level = String(d.level || '四级 · 定制').trim();
    const topic = String(d.topic || 'AI 定制').trim();
    const keys = Array.isArray(d.keyWords) ? d.keyWords : [];
    const keyWords = keys.map(function (w) {
      if (w && typeof w === 'object') return String(w.word || w.en || w.text || '');
      return String(w == null ? '' : w);
    }).filter(Boolean).slice(0, 12);
    return {
      id: 'ai:' + hashText(title + '\n' + paragraphs[0].en),
      title: title,
      subtitle: subtitle,
      level: level,
      topic: topic,
      keyWords: keyWords,
      paragraphs: paragraphs,
      ai: true
    };
  }

  async function generateDaily() {
    if (S.daily.busy) return;
    if (!requireAI()) return;
    const box = document.getElementById('en-daily-prompt');
    const prompt = String((box ? box.value : S.daily.prompt) || '').trim();
    if (!prompt) {
      ui.toast('先写一句想读的主题');
      if (box) box.focus();
      return;
    }
    S.daily.prompt = prompt;
    S.daily.busy = true;
    const pageToken = S.buildToken;
    const btn = document.getElementById('en-daily-gen');
    const status = document.getElementById('en-daily-gen-status');
    if (btn) { btn.disabled = true; btn.textContent = '汐正在写…'; }
    if (status) status.textContent = '正在生成，通常需要十几秒…';
    try {
      const words = cet4SampleWords(24);
      const key = 'en:daily:' + hashText(prompt);
      const raw = await ai.cached(key, function () {
        return ai.json({
          system: [
            '你是英语学习内容编辑，面向中国大学生（大学英语四级水平）。',
            '根据用户的提示词写一篇 180-260 词的英语短文，分 3-5 段，主题健康、事实可靠、语言自然。',
            '尽量自然地用上给定的四级词汇（至少 8 个，不要生硬堆砌）。',
            '每段给 en 和 zh：en 是地道英文，zh 是准确通顺的简体中文；标题和副标题也用中英对照或简洁英文。',
            '只输出 JSON，不要 Markdown。'
          ].join('\n'),
          user: '提示词：' + prompt + '\n可用的四级词汇：' + words.join(', '),
          schemaHint: '{"title":"English Title","subtitle":"一句中文副标题","level":"四级 · 科普","topic":"科学","paragraphs":[{"en":"English paragraph","zh":"中文翻译"}],"keyWords":["word1","word2"]}'
        }, { role: 'ask' });
      });
      if (pageToken !== S.buildToken) return;
      const art = normalizeDailyArticle(raw, prompt);
      if (!art) throw new Error('这次没有返回可用的短文');
      S.daily.generated.unshift(art);
      if (S.daily.generated.length > 6) S.daily.generated.length = 6;
      S.daily.article = art;
      S.daily.view = 'read';
      S.daily.mode = 'en';
      renderDaily();
      window.scrollTo(0, 0);
      ui.toast('短文生成好了', 'ok');
    } catch (e) {
      if (pageToken === S.buildToken) {
        if (status) status.textContent = '生成失败：' + (e.message || '未知错误');
        ui.toast('生成失败：' + (e.message || '未知错误'), 'bad');
        if (btn) { btn.disabled = false; btn.innerHTML = ui.icon('sparkles') + '生成短文'; }
      }
    } finally {
      if (pageToken === S.buildToken) S.daily.busy = false;
    }
  }

  function bindDaily() {
    const box = document.getElementById('en-daily');
    if (!box) return;
    box.addEventListener('click', function (e) {
      const back = e.target.closest('[data-daily-back]');
      if (back) {
        e.preventDefault();
        if (TTS.active) TTS.stop();
        S.daily.view = 'list';
        S.daily.article = null;
        renderDaily();
        window.scrollTo(0, 0);
        return;
      }
      const open = e.target.closest('[data-daily-open]');
      if (open) {
        e.preventDefault();
        openDailyArticle(open.dataset.dailyOpen);
        return;
      }
      const mode = e.target.closest('[data-daily-mode]');
      if (mode) {
        e.preventDefault();
        S.daily.mode = mode.dataset.dailyMode === 'both' ? 'both' : 'en';
        syncDailyMode();
        return;
      }
      const gen = e.target.closest('#en-daily-gen');
      if (gen) {
        e.preventDefault();
        generateDaily();
        return;
      }
      const ttsToggle = e.target.closest('#en-daily-tts-toggle');
      if (ttsToggle) {
        e.preventDefault();
        if (!TTS.supported || !S.daily.article) return;
        if (TTS.paused) TTS.resume();
        else if (TTS.active) TTS.pause();
        else TTS.speakList(dailySentences(S.daily.article), S.daily.article.title || '短文');
        return;
      }
      const ttsStop = e.target.closest('#en-daily-tts-stop');
      if (ttsStop) {
        e.preventDefault();
        TTS.stop();
        return;
      }
      const sayPara = e.target.closest('[data-daily-say-para]');
      if (sayPara) {
        e.preventDefault();
        if (!S.daily.article) return;
        const p = S.daily.article.paragraphs[Number(sayPara.dataset.dailySayPara)];
        if (p) TTS.speak(p.en, '朗读本段');
        return;
      }
      const chip = e.target.closest('[data-daily-word]');
      if (chip) {
        e.preventDefault();
        const word = cleanWord(chip.dataset.dailyWord);
        if (!word) return;
        const entry = cet4Lookup(word);
        if (entry) openCet4Word(entry);
        else openWordPanel(word, null, 0, { paraText: '', general: true });
        return;
      }
      if (S.daily.view !== 'read' || !S.daily.article) return;
      const w = e.target.closest('.en-w');
      if (w) {
        const pNode = w.closest('.en-para');
        const idx = Number(pNode && pNode.dataset.p) || 0;
        const para = S.daily.article.paragraphs[idx] ? String(S.daily.article.paragraphs[idx].en || '') : '';
        e.preventDefault();
        e.stopPropagation();
        openWordPanel(w.dataset.w, w.closest('.en-s'), idx, { paraText: para, general: true });
        return;
      }
      const s = e.target.closest('.en-s');
      if (s) {
        const pNode = s.closest('.en-para');
        const idx = Number(pNode && pNode.dataset.p) || 0;
        const para = S.daily.article.paragraphs[idx] ? String(S.daily.article.paragraphs[idx].en || '') : '';
        e.preventDefault();
        openSentencePanel(String(s.textContent || '').trim(), idx, para);
      }
    });
    box.addEventListener('input', function (e) {
      if (e.target && e.target.id === 'en-daily-prompt') S.daily.prompt = String(e.target.value || '');
    });
    box.addEventListener('keydown', function (e) {
      if (!e.target || e.target.id !== 'en-daily-prompt') return;
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        generateDaily();
      }
    });
  }

  /* ---------------- 单词卡（Flashcards） ---------------- */
  function newFlashState(deck) {
    return {
      deck: deck || 'vocab',
      items: [],
      i: 0,
      flipped: false,
      loading: false,
      started: false,
      busy: false,
      dueLeft: 0,
      stats: { again: 0, hard: 0, easy: 0 }
    };
  }

  /* 生词本内容变动后让当前队列失效，下次进单词卡重新取（避免旧卡覆盖新释义） */
  function invalidateFlash() {
    if (!S.flash) return;
    S.flashToken++;
    S.flash.started = false;
    S.flash.loading = false;
    S.flash.items = [];
    S.flash.i = 0;
    S.flash.flipped = false;
    S.flash.busy = false;
  }

  async function buildQueue(deck) {
    const results = await Promise.all([store.all('cards'), learn.dueCards()]);
    const all = results[0] || [];
    const dueAll = results[1] || [];
    const dueIds = {};
    dueAll.forEach(function (c) { dueIds[c.id] = 1; });
    let mine = S.cid ? all.filter(function (c) { return c.courseId === S.cid; }) : all.slice();
    if (deck === 'terms') {
      const set = {};
      allTermItems().forEach(function (t) { set[normWord(t.en)] = 1; });
      mine = mine.filter(function (c) { return !!set[normWord(c.word)]; });
    }
    const items = mine.map(function (c) {
      return { card: c, wasDue: !!dueIds[c.id] };
    });
    const due = items.filter(function (x) { return x.wasDue; });
    const rest = items.filter(function (x) { return !x.wasDue; });
    due.sort(function (a, b) { return (a.card.dueAt || 0) - (b.card.dueAt || 0); });
    rest.sort(function (a, b) {
      const aw = String(a.card.word || '').toLowerCase();
      const bw = String(b.card.word || '').toLowerCase();
      return (a.card.dueAt || 0) - (b.card.dueAt || 0) || aw.localeCompare(bw, 'en');
    });
    return due.concat(rest);
  }

  async function startDeck(deck, force) {
    const f = S.flash;
    if (!f) return;
    if (!force && f.started && f.deck === deck && !f.loading) { renderFlash(); syncDeckSeg(); return; }
    const tok = ++S.flashToken;
    f.deck = deck;
    f.loading = true;
    f.started = false;
    f.items = [];
    f.i = 0;
    f.flipped = false;
    f.busy = false;
    f.stats = { again: 0, hard: 0, easy: 0 };
    renderFlash();
    syncDeckSeg();
    let items = [];
    try { items = await buildQueue(deck); } catch (e) { ui.toast('读取生词本失败：' + (e.message || ''), 'bad'); }
    if (tok !== S.flashToken) return;
    f.items = items;
    f.loading = false;
    f.started = true;
    f.i = 0;
    f.flipped = false;
    f.dueLeft = items.filter(function (x) { return x.wasDue; }).length;
    renderFlash();
  }

  async function ensureTermCards() {
    if (!TERMS) { ui.toast('没有术语库数据'); return -1; }
    const terms = allTermItems();
    if (!terms.length) { ui.toast('术语库是空的'); return -1; }
    const courseId = S.cid;
    const cards = await store.all('cards');
    const mine = courseId ? cards.filter(function (c) { return c.courseId === courseId; }) : cards;
    const have = {};
    mine.forEach(function (c) { have[normWord(c.word)] = 1; });
    const missing = terms.filter(function (t) { return !have[normWord(t.en)]; });
    if (!missing.length) return 0;
    const ok = await ui.confirmBox(
      '把 ' + missing.length + ' 个数学术语加入生词本，并开始术语闪卡？<br>' +
      '<span class="mini">已在生词本里的 ' + (terms.length - missing.length) + ' 个不会重复添加。</span>',
      { ok: '加入并开始', cancel: '再想想' }
    );
    if (!ok) return -1;
    let added = 0;
    for (let i = 0; i < missing.length; i++) {
      try {
        await learn.addCard({ word: missing[i].en, meaning: missing[i].zh, courseId: courseId });
        added++;
      } catch (e) { /* 单个失败继续 */ }
    }
    await refreshCardState();
    refreshBadges();
    return added;
  }

  async function startTermsDeck() {
    if (S.addingTerms) return false;
    S.addingTerms = true;
    const pageToken = S.buildToken;
    const btn = document.getElementById('en-term-flash');
    const old = btn ? btn.innerHTML : '';
    if (btn) { btn.disabled = true; btn.textContent = '准备术语卡…'; }
    try {
      const added = await ensureTermCards();
      if (pageToken !== S.buildToken) return false;
      if (added < 0) { syncDeckSeg(); return false; }
      S.flash.deck = 'terms';
      await startDeck('terms', true);
      if (pageToken !== S.buildToken) return false;
      if (added > 0) ui.toast('已加入 ' + added + ' 张术语卡', 'ok');
      return true;
    } catch (e) {
      if (pageToken === S.buildToken) {
        ui.toast('准备术语卡失败：' + (e.message || '未知错误'), 'bad');
        syncDeckSeg();
      }
      return false;
    } finally {
      if (pageToken === S.buildToken) {
        S.addingTerms = false;
        if (btn) { btn.disabled = false; btn.innerHTML = old || '术语闪卡'; }
      }
    }
  }

  function renderFlash() {
    const wrap = document.getElementById('en-flash');
    const f = S.flash;
    if (!wrap || !f) return;

    if (f.loading) {
      wrap.innerHTML = '<div class="en-flash-card en-flash-loading"><span class="dot-pulse"></span><div class="mini">正在整理卡片…</div></div>';
      return;
    }
    if (!f.started) {
      wrap.innerHTML = '<div class="mini en-flash-standby">准备中…</div>';
      return;
    }
    if (!f.items.length) {
      const hasTerms = !!(TERMS && allTermItems().length);
      wrap.innerHTML = '<div class="card flat en-empty-card">' +
        ui.empty('这个卡组还没有卡片', 'cards') +
        '<div class="mini" style="text-align:center">去阅读区点单词加入生词本，或从术语库一键生成术语卡。</div>' +
        '<div class="row en-empty-actions">' +
          (S.hasArticle ? '<button type="button" class="hs-btn hs-btn-md hs-btn-secondary" data-go="read">去阅读区点词</button>' : '') +
          (hasTerms ? '<button type="button" class="hs-btn hs-btn-md hs-btn-primary" data-act="term-deck">' + ui.icon('cards') + ' 生成术语闪卡</button>' : '') +
          (S.hasArticle ? '<button type="button" class="hs-btn hs-btn-md hs-btn-secondary" data-act="extract">' + ui.icon('sparkles') + ' 从本文提取 12 个高频词</button>' : '') +
        '</div>' +
      '</div>';
      return;
    }
    if (f.i >= f.items.length) {
      wrap.innerHTML = '<div class="card en-summary">' +
        '<div class="en-summary-icon">' + ui.icon('award') + '</div>' +
        '<h2>这一轮完成啦</h2>' +
        '<div class="mini" style="text-align:center">共 ' + f.items.length + ' 张 · 忘记 ' + f.stats.again + ' · 模糊 ' + f.stats.hard + ' · 认识 ' + f.stats.easy + '</div>' +
        '<div class="en-summary-grid">' +
          '<div><b>' + f.stats.again + '</b><span>忘记</span></div>' +
          '<div><b>' + f.stats.hard + '</b><span>模糊</span></div>' +
          '<div><b>' + f.stats.easy + '</b><span>认识</span></div>' +
        '</div>' +
        '<div class="row en-empty-actions">' +
          '<button type="button" class="hs-btn hs-btn-md hs-btn-primary" data-act="restart">再来一轮</button>' +
          '<button type="button" class="hs-btn hs-btn-md hs-btn-secondary" data-go="vocab">去看生词本</button>' +
        '</div>' +
      '</div>';
      return;
    }

    const item = f.items[f.i];
    const card = item.card || {};
    const word = String(card.word || '');
    const phonetic = String(card.phonetic || '');
    const meaning = String(card.meaning || '');
    const example = String(card.example || '');
    const exampleZh = String(card.exampleZh || '');
    const mnemonic = String(card.mnemonic || '');
    const pos = String(card.pos || '');
    const pct = Math.round((f.i / f.items.length) * 100);

    const front = '<div class="en-flash-side en-flash-front">' +
      '<button type="button" class="hs-btn hs-btn-icon hs-btn-secondary en-flash-say" data-speak="' + esc(word) + '"' + (TTS.supported ? ' title="朗读 ' + esc(word) + '"' : ' disabled title="当前浏览器不支持语音合成"') + '>' + ui.icon('speaker') + '</button>' +
      '<div class="en-flash-kicker">' + (f.deck === 'terms' ? '术语卡' : '生词卡') + '</div>' +
      '<div class="en-flash-word">' + esc(word) + '</div>' +
      '<div class="en-flash-phon">' + (phonetic ? esc(phonetic) : '<span class="mini">点击喇叭听发音</span>') + '</div>' +
      '<div class="en-flash-reveal-hint">点击卡片 / 按空格看释义</div>' +
    '</div>';
    const back = '<div class="en-flash-side en-flash-back">' +
      '<div class="en-flash-back-word">' + esc(word) + '</div>' +
      (phonetic ? '<div class="en-flash-phon">' + esc(phonetic) + '</div>' : '') +
      (pos ? '<div class="en-flash-pos"><span class="tag blue">' + esc(pos) + '</span></div>' : '') +
      '<div class="en-flash-meaning">' + (meaning ? tex.richSafe(meaning) : '<span class="mini">还没有释义，可以到生词本补全</span>') + '</div>' +
      (example ? '<div class="en-flash-example">' + esc(example) + '</div>' : '') +
      (exampleZh ? '<div class="mini en-flash-example-zh">' + esc(exampleZh) + '</div>' : '') +
      (mnemonic ? '<div class="en-flash-mnemonic">💡 ' + esc(mnemonic) + '</div>' : '') +
    '</div>';
    const face = '<div class="en-flash-inner">' + front + back + '</div>';

    wrap.innerHTML =
      '<div class="en-flash-progress">' +
        '<span>本轮 <b>' + (f.i + 1) + '</b> / ' + f.items.length + '</span>' +
        '<span class="mini">' + (f.dueLeft > 0 ? ('还有 ' + f.dueLeft + ' 张到期') : (f.deck === 'terms' ? '术语卡组' : '生词本卡组')) + '</span>' +
      '</div>' +
      ui.bar(pct) +
      '<div class="en-flash-card' + (f.flipped ? ' flipped' : '') + '" role="button" tabindex="0" aria-label="单词卡">' + face + '</div>' +
      '<div class="en-flash-actions">' +
        '<button type="button" class="en-grade again" data-grade="0"' + (f.flipped ? '' : ' disabled') + '><b>忘记</b><span>1</span></button>' +
        '<button type="button" class="en-grade hard" data-grade="1"' + (f.flipped ? '' : ' disabled') + '><b>模糊</b><span>2</span></button>' +
        '<button type="button" class="en-grade easy" data-grade="2"' + (f.flipped ? '' : ' disabled') + '><b>认识</b><span>3</span></button>' +
      '</div>' +
      '<div class="mini en-flash-hint">键盘 1 / 2 / 3 评分 · 空格翻面 · 手机左右滑动也能评分</div>';
  }

  function flipCard() {
    const f = S.flash;
    if (!f || !f.started || f.i >= f.items.length || f.flipped) return;
    f.flipped = true;
    renderFlash();
  }

  async function gradeCard(g) {
    const f = S.flash;
    if (!f || !f.started || f.i >= f.items.length || !f.flipped || f.busy) return;
    if (g !== 0 && g !== 1 && g !== 2) return;
    f.busy = true;
    const item = f.items[f.i];
    try {
      await learn.reviewCard(item.card, g);
    } catch (e) {
      ui.toast('复习记录没写进去：' + (e.message || '未知错误'), 'bad');
    }
    if (g === 0) f.stats.again++;
    else if (g === 1) f.stats.hard++;
    else f.stats.easy++;
    if (item.wasDue && f.dueLeft > 0) f.dueLeft--;
    f.i++;
    f.flipped = false;
    f.busy = false;
    renderFlash();
    refreshBadges();
  }

  function syncDeckSeg() {
    const seg = document.getElementById('en-deck-seg');
    if (!seg || !S.flash) return;
    const btns = seg.querySelectorAll('[data-deck]');
    for (let i = 0; i < btns.length; i++) btns[i].classList.toggle('on', btns[i].dataset.deck === S.flash.deck);
  }

  async function extractCards(btn) {
    if (!S.hasArticle) { ui.toast('这篇课程没有可提取的英文原文'); return; }
    if (!requireAI()) return;
    if (S.extracting) return;
    S.extracting = true;
    const pageToken = S.buildToken;
    const courseId = S.cid;
    const title = S.title;
    const old = btn ? btn.innerHTML : '';
    if (btn) { btn.disabled = true; btn.textContent = '汐正在提取…'; }
    try {
      const text = S.paras.join('\n').slice(0, 4000);
      const raw = await ai.cached(extractKey(text), function () {
        return ai.json({
          system: [
            '你是英语学习助手。',
            '从给定英文原文中挑出 12 个最值得记的高频学术词或数学常用词，不要重复，不要人名地名。',
            '每个词给：word（原形）、phonetic（IPA，带斜杠）、pos（n./v./adj. 等）、meaning（结合原文的中文释义）、example（原文短句或自造 8-16 词例句）、exampleZh（例句中文）、mnemonic（简短助记，可空）。',
            '只输出 JSON，不要 Markdown。'
          ].join('\n'),
          user: '课程：' + title + '\n原文：\n' + text,
          schemaHint: '{"cards":[{"word":"derivative","phonetic":"/dɪˈrɪvətɪv/","pos":"n.","meaning":"导数","example":"The derivative measures the rate of change.","exampleZh":"导数衡量变化率。","mnemonic":"derive 推导出来 → 导数"}]}'
        }, { role: 'ask' });
      });
      const list = normalizeCards(raw);
      if (!list.length) throw new Error('这次没有返回可用的单词');
      if (pageToken !== S.buildToken) return;
      let added = 0;
      await refreshCardState();
      for (let i = 0; i < list.length; i++) {
        const c = list[i];
        if (S.wordSet.has(normWord(c.word))) continue;
        try {
          const card = await learn.addCard({
            word: c.word,
            phonetic: c.phonetic,
            meaning: c.meaning,
            example: c.example,
            exampleZh: c.exampleZh,
            mnemonic: c.mnemonic,
            courseId: courseId
          });
          if (card && c.pos && card.pos !== c.pos) {
            card.pos = c.pos;
            try { await store.put('cards', card); } catch (err) { /* ignore */ }
          }
          S.wordSet.add(normWord(c.word));
          added++;
        } catch (e) { /* 单张失败跳过 */ }
      }
      if (pageToken !== S.buildToken) return;
      await refreshCardState();
      refreshBadges();
      ui.toast('已加入 ' + added + ' 张单词卡', 'ok');
      invalidateFlash();
      await startDeck('vocab', true);
    } catch (e) {
      if (pageToken === S.buildToken) ui.noticeBox('提取失败：' + esc(e.message || '未知错误'));
    } finally {
      if (pageToken === S.buildToken) {
        S.extracting = false;
        if (btn) { btn.disabled = false; btn.innerHTML = old || '从本文提取 12 个高频词'; }
      }
    }
  }

  function bindCards() {
    const wrap = document.getElementById('en-flash');
    if (!wrap) return;

    wrap.addEventListener('click', function (e) {
      if (Date.now() < S.suppressClick) return;
      const grade = e.target.closest('[data-grade]');
      if (grade) {
        e.preventDefault();
        gradeCard(Number(grade.dataset.grade));
        return;
      }
      const say = e.target.closest('[data-speak]');
      if (say) {
        e.preventDefault();
        e.stopPropagation();
        TTS.speak(say.dataset.speak, '朗读单词');
        return;
      }
      const act = e.target.closest('[data-act]');
      if (act) {
        if (act.dataset.act === 'restart') startDeck(S.flash.deck, true);
        else if (act.dataset.act === 'term-deck') startTermsDeck();
        else if (act.dataset.act === 'extract') extractCards(act);
        return;
      }
      const go = e.target.closest('[data-go]');
      if (go) {
        switchTab(go.dataset.go);
        return;
      }
      const cardEl = e.target.closest('.en-flash-card');
      if (cardEl && S.flash && S.flash.started && !S.flash.flipped) flipCard();
    });

    wrap.addEventListener('touchstart', function (e) {
      const t = e.touches && e.touches[0];
      if (!t) return;
      S.touch = { x: t.clientX, y: t.clientY, t: Date.now() };
    }, { passive: true });

    wrap.addEventListener('touchend', function (e) {
      const start = S.touch;
      const t = e.changedTouches && e.changedTouches[0];
      S.touch = null;
      if (!start || !t) return;
      const dx = t.clientX - start.x;
      const dy = t.clientY - start.y;
      if (Math.abs(dx) < 55 || Math.abs(dx) < Math.abs(dy) * 1.3) return;
      S.suppressClick = Date.now() + 420;
      if (!S.flash.flipped) flipCard();
      else gradeCard(dx < 0 ? 0 : 2);
    }, { passive: true });

    const seg = document.getElementById('en-deck-seg');
    if (seg) {
      seg.addEventListener('click', function (e) {
        const b = e.target.closest('[data-deck]');
        if (!b) return;
        if (b.dataset.deck === 'terms') startTermsDeck();
        else startDeck('vocab', false);
      });
    }
    const ex = document.getElementById('en-extract');
    if (ex) ex.onclick = function () { extractCards(ex); };
    const reset = document.getElementById('en-deck-reset');
    if (reset) reset.onclick = function () { startDeck(S.flash.deck, true); };
  }

  /* ---------------- 生词本 ---------------- */
  function dueLabel(ts) {
    if (!ts) return '现在';
    const diff = Number(ts) - Date.now();
    if (diff <= 0) return '已到期';
    if (diff < 3600000) return Math.max(1, Math.round(diff / 60000)) + ' 分钟后';
    if (diff < DAY) return Math.round(diff / 3600000) + ' 小时后';
    return Math.ceil(diff / DAY) + ' 天后';
  }

  async function renderVocab() {
    const box = document.getElementById('en-vocab');
    if (!box) return;
    box.innerHTML = '<div class="mini en-vocab-loading">正在载入生词本…</div>';
    let cards = [];
    let courses = [];
    let streak = { days: 0 };
    try {
      const results = await Promise.all([store.all('cards'), store.courses(), learn.streakInfo()]);
      cards = results[0] || [];
      courses = results[1] || [];
      streak = results[2] || { days: 0 };
    } catch (e) {
      box.innerHTML = '<div class="en-callout warn"><div>生词本读不出来：' + esc(e.message || '未知错误') + '</div></div>';
      return;
    }
    if (!box.isConnected) return;
    const courseBy = {};
    courses.forEach(function (c) { courseBy[c.id] = c; });
    let mine = S.cid ? cards.filter(function (c) { return c.courseId === S.cid; }) : cards.slice();
    const now = Date.now();
    const due = mine.filter(function (c) { return !c.dueAt || c.dueAt <= now; });
    const mastered = mine.filter(function (c) { return (c.reps || 0) >= 3 && (c.interval || 0) >= 7; });

    mine.sort(function (a, b) {
      const ad = (!a.dueAt || a.dueAt <= now) ? 0 : 1;
      const bd = (!b.dueAt || b.dueAt <= now) ? 0 : 1;
      if (ad !== bd) return ad - bd;
      return (a.dueAt || 0) - (b.dueAt || 0) || String(a.word || '').localeCompare(String(b.word || ''), 'en');
    });

    let html = '<div class="en-vocab-stats">' +
      '<div class="en-stat"><b>' + mine.length + '</b><span>总词数</span></div>' +
      '<div class="en-stat"><b>' + due.length + '</b><span>今天到期</span></div>' +
      '<div class="en-stat"><b>' + mastered.length + '</b><span>已掌握</span></div>' +
      '<div class="en-stat"><b>' + (streak.days || 0) + '</b><span>连续打卡（天）</span></div>' +
    '</div>' +
    '<div class="row en-vocab-actions">' +
      '<button type="button" class="hs-btn hs-btn-md hs-btn-primary" id="en-review-due">' + ui.icon('play') + ' ' + (due.length ? ('复习到期词（' + due.length + '）') : '去单词卡复习') + '</button>' +
      (S.hasArticle ? '<button type="button" class="hs-btn hs-btn-md hs-btn-secondary" data-go="read">回阅读区加词</button>' : '') +
      (TERMS ? '<button type="button" class="hs-btn hs-btn-md hs-btn-secondary" data-act="term-deck">' + ui.icon('cards') + ' 术语闪卡</button>' : '') +
    '</div>';

    if (!mine.length) {
      html += '<div class="card flat en-empty-card">' + ui.empty('生词本还是空的', 'cards') +
        '<div class="mini" style="text-align:center">' + (S.hasArticle ? '去阅读区点任意英文单词，或者从术语库一键加入。' : '从术语库挑几个词加入，或者上传英文讲义后回来。') + '</div>' +
        '<div class="row en-empty-actions">' +
          (S.hasArticle ? '<button type="button" class="hs-btn hs-btn-md hs-btn-secondary" data-go="read">去阅读区</button>' : '') +
          (TERMS ? '<button type="button" class="hs-btn hs-btn-md hs-btn-primary" data-act="term-deck">' + ui.icon('cards') + ' 生成术语卡</button>' : '') +
        '</div>' +
      '</div>';
    } else {
      html += '<div class="en-vocab-list">' + mine.map(function (c) {
        const src = c.courseId ? ((courseBy[c.courseId] && courseBy[c.courseId].title) || '已删除的课程') : '术语库';
        const isMastered = (c.reps || 0) >= 3 && (c.interval || 0) >= 7;
        const isDue = !c.dueAt || c.dueAt <= now;
        return '<div class="en-vocab-row" data-id="' + esc(c.id) + '">' +
          '<div class="en-vocab-main">' +
            '<div class="en-vocab-line">' +
              '<b class="en-vocab-word">' + esc(c.word) + '</b>' +
              (c.phonetic ? '<span class="en-vocab-phon">' + esc(c.phonetic) + '</span>' : '') +
              (c.pos ? '<span class="tag blue">' + esc(c.pos) + '</span>' : '') +
              '<span class="tag sub">' + esc(src) + '</span>' +
              (isMastered ? '<span class="tag ok">已掌握</span>' : '') +
              (isDue ? '<span class="tag gold">到期</span>' : '') +
            '</div>' +
            '<div class="en-vocab-meaning">' + (c.meaning ? tex.richSafe(c.meaning) : '<span class="mini">还没填释义</span>') + '</div>' +
            (c.example ? '<div class="en-vocab-example">' + esc(c.example) + '</div>' : '') +
            (c.exampleZh ? '<div class="mini">' + esc(c.exampleZh) + '</div>' : '') +
            '<div class="mini en-vocab-meta">复习 ' + (c.reps || 0) + ' 次 · 下次：' + dueLabel(c.dueAt) + '</div>' +
          '</div>' +
          '<div class="en-vocab-row-actions">' +
            '<button type="button" class="hs-btn hs-btn-icon hs-btn-secondary" data-vsay="' + esc(c.word) + '"' + (TTS.supported ? ' title="朗读"' : ' disabled title="当前浏览器不支持语音合成"') + '>' + ui.icon('speaker') + '</button>' +
            '<button type="button" class="hs-btn hs-btn-icon hs-btn-secondary" data-vedit="' + esc(c.id) + '" title="编辑释义">' + ui.icon('edit') + '</button>' +
            '<button type="button" class="hs-btn hs-btn-icon hs-btn-secondary" data-vdel="' + esc(c.id) + '" title="删除">' + ui.icon('trash') + '</button>' +
          '</div>' +
        '</div>';
      }).join('') + '</div>';
    }
    box.innerHTML = html;
  }

  function bindVocab() {
    const box = document.getElementById('en-vocab');
    if (!box) return;
    box.addEventListener('click', async function (e) {
      const say = e.target.closest('[data-vsay]');
      if (say) {
        e.preventDefault();
        TTS.speak(say.dataset.vsay, '朗读单词');
        return;
      }
      const edit = e.target.closest('[data-vedit]');
      if (edit) {
        e.preventDefault();
        const card = await store.get('cards', edit.dataset.vedit);
        if (!card) { ui.toast('这张卡已经不在了'); return; }
        const v = await ui.askBox('修改「' + esc(card.word) + '」的释义', {
          value: card.meaning || '',
          multiline: true,
          placeholder: '中文释义，可带词性',
          ok: '保存'
        });
        if (v == null) return;
        card.meaning = v;
        await store.put('cards', card);
        invalidateFlash();
        ui.toast('释义已更新', 'ok');
        renderVocab();
        return;
      }
      const del = e.target.closest('[data-vdel]');
      if (del) {
        e.preventDefault();
        const card = await store.get('cards', del.dataset.vdel);
        if (!card) { renderVocab(); return; }
        const ok = await ui.confirmBox('把「' + esc(card.word) + '」从生词本删除？<br><span class="mini">复习记录也会一起删掉。</span>', { ok: '删除', cancel: '保留' });
        if (!ok) return;
        await learn.removeCard(card.id);
        await refreshCardState();
        invalidateFlash();
        refreshBadges();
        ui.toast('已删除', 'ok');
        renderVocab();
        return;
      }
      const review = e.target.closest('#en-review-due');
      if (review) {
        e.preventDefault();
        switchTab('cards');
        startDeck('vocab', true);
        return;
      }
      const go = e.target.closest('[data-go]');
      if (go) {
        e.preventDefault();
        switchTab(go.dataset.go);
        return;
      }
      const act = e.target.closest('[data-act="term-deck"]');
      if (act) {
        e.preventDefault();
        const ok = await startTermsDeck();
        if (ok) switchTab('cards');
      }
    });
  }

  async function refreshCardState() {
    const cards = await store.all('cards');
    S.allCardMap = buildAllCardMap(cards);
    const mine = S.cid ? cards.filter(function (c) { return c.courseId === S.cid; }) : cards;
    S.cardCount = mine.length;
    S.wordSet = new Set(mine.map(function (c) { return normWord(c.word); }));
    const el = document.getElementById('en-stat-cards');
    if (el) el.textContent = String(S.cardCount);
    refreshTermButtons();
    refreshCet4Marks();
  }

  /* ---------------- 页签 ---------------- */
  function switchTab(tab) {
    if (['read', 'cards', 'vocab', 'cet4', 'daily'].indexOf(tab) < 0) tab = 'read';
    if (S.tab === 'read' && tab !== 'read' && S.hasArticle) {
      S.readPos = currentReadIndex();
      store.setMeta('englishPos:' + S.key, { p: S.readPos, at: Date.now() }).catch(function () { /* ignore */ });
    }
    if (S.tab === 'daily' && tab !== 'daily' && TTS.active) TTS.stop();
    S.tab = tab;
    const btns = document.querySelectorAll('.en-tab-btn');
    for (let i = 0; i < btns.length; i++) btns[i].classList.toggle('on', btns[i].dataset.tab === tab);
    ['read', 'cards', 'vocab', 'cet4', 'daily'].forEach(function (t) {
      const p = document.getElementById('en-tab-' + t);
      if (p) p.hidden = t !== tab;
    });
    if (tab === 'cards') {
      syncDeckSeg();
      if (!S.flash.loading && !S.flash.started) startDeck(S.flash.deck, false);
      else renderFlash();
      window.scrollTo(0, 0);
    } else if (tab === 'vocab') {
      renderVocab();
      window.scrollTo(0, 0);
    } else if (tab === 'cet4') {
      refreshCet4Marks();
      refreshCet4FromStore();
      window.scrollTo(0, 0);
    } else if (tab === 'daily') {
      renderDaily();
      window.scrollTo(0, 0);
    } else if (tab === 'read') {
      if (S.hasArticle && S.readPos > 0) {
        setTimeout(function () {
          const el = document.querySelector('#en-read .en-para[data-p="' + S.readPos + '"]');
          if (el) el.scrollIntoView({ block: 'start' });
          else window.scrollTo(0, 0);
        }, 40);
      } else {
        window.scrollTo(0, 0);
      }
    }
  }

  /* ---------------- 页面构建 ---------------- */
  function statHtml(n, label, id) {
    return '<div class="en-stat"><b' + (id ? ' id="' + id + '"' : '') + '>' + esc(String(n)) + '</b><span>' + esc(label) + '</span></div>';
  }

  function tabsHtml(initial) {
    const list = [
      { id: 'read', label: '阅读精读', icon: 'book-open' },
      { id: 'cards', label: '单词卡', icon: 'cards' },
      { id: 'vocab', label: '生词本', icon: 'list' },
      { id: 'cet4', label: '四级词汇', icon: 'target' },
      { id: 'daily', label: '每日短文', icon: 'book' }
    ];
    return '<div class="en-tabs" role="tablist">' + list.map(function (t) {
      return '<button type="button" class="en-tab-btn' + (initial === t.id ? ' on' : '') + '" data-tab="' + t.id + '" role="tab">' +
        ui.icon(t.icon) + '<span>' + t.label + '</span></button>';
    }).join('') + '</div>';
  }

  function articleToolbarHtml() {
    return '<div class="en-toolbar">' +
      '<div class="en-toolbar-title"><b title="' + esc(S.title) + '">' + esc(S.title) + '</b>' +
        '<span>' + countWords(S.paras.join(' ')) + ' 词 · ' + S.paras.length + ' 段</span></div>' +
      '<div class="seg" id="en-mode-seg">' +
        '<button type="button" data-mode="both">中英对照</button>' +
        '<button type="button" data-mode="en" class="on">仅英文</button>' +
      '</div>' +
      '<div class="en-font" title="正文字号">' +
        '<button type="button" data-font="-1" aria-label="缩小字号">A−</button>' +
        '<span id="en-font-val">' + S.fontSize + '</span>' +
        '<button type="button" data-font="1" aria-label="放大字号">A+</button>' +
      '</div>' +
      '<div class="row en-tts-row">' +
        '<button type="button" class="hs-btn hs-btn-sm hs-btn-secondary" id="en-tts-toggle">' + ui.icon('speaker') + '<span id="en-tts-label">朗读全文</span></button>' +
        '<button type="button" class="hs-btn hs-btn-sm hs-btn-secondary" id="en-tts-stop" disabled>停止</button>' +
        '<span class="mini" id="en-tts-status"></span>' +
      '</div>' +
      '<span class="spacer"></span>' +
      '<button type="button" class="hs-btn hs-btn-sm hs-btn-secondary" id="en-translate">' + translateButtonHtml() + '</button>' +
      '<span class="mini" id="en-trans-meta"></span>' +
    '</div>';
  }

  function cardsPanelHtml() {
    return '<section class="en-panel" id="en-tab-cards"' + (S.initialTab === 'cards' ? '' : ' hidden') + '>' +
      '<div class="en-cards-toolbar">' +
        '<div class="seg" id="en-deck-seg">' +
          '<button type="button" data-deck="vocab" class="' + (S.flash.deck === 'vocab' ? 'on' : '') + '">生词本卡组</button>' +
          '<button type="button" data-deck="terms" class="' + (S.flash.deck === 'terms' ? 'on' : '') + '">术语库卡组</button>' +
        '</div>' +
        '<div class="row">' +
          (S.hasArticle ? '<button type="button" class="hs-btn hs-btn-sm hs-btn-secondary" id="en-extract">' + ui.icon('sparkles') + ' 从本文提取 12 个高频词</button>' : '') +
          '<button type="button" class="hs-btn hs-btn-sm hs-btn-secondary" id="en-deck-reset">' + ui.icon('refresh') + ' 重新开始</button>' +
        '</div>' +
      '</div>' +
      '<div class="mini en-cards-hint">' + (ai.state.enabled ? '伴学引擎已连接：可以提取高频词。' : '伴学引擎还没配置时，仍可复习已有生词和术语卡。') + '</div>' +
      '<div id="en-flash" class="en-flash"></div>' +
    '</section>';
  }

  function readPanelHtml(paragraphs, ratio, rawHasText) {
    let body = '';
    if (S.hasArticle) {
      let paras = '';
      const limit = Math.min(S.readCount, paragraphs.length);
      for (let i = 0; i < limit; i++) paras += paragraphHtml(paragraphs[i], i, S.translations[i]);
      body = articleToolbarHtml() +
        '<article class="en-read" id="en-read" style="--en-read-fs:' + S.fontSize + 'px">' + paras + '</article>' +
        '<div class="en-more-wrap" id="en-more-wrap"></div>' +
        '<div class="mini en-read-foot">滚动会自动记住位置 · 点句子拆长难句 · 点单词查词 · 选中文字还能直接问汐</div>';
    } else {
      let msg;
      let tone = '';
      if (S.termsMode) {
        msg = '<b>数学英语术语库</b><div class="mini">阅读区就是中英术语对照表。点喇叭听发音，点「加入」收进生词本；也可以直接生成术语闪卡。</div>';
        if (TERMS && TERMS.note) msg += '<div class="mini en-term-note">' + esc(TERMS.note) + '</div>';
      } else if (rawHasText && ratio < 0.15) {
        tone = ' warn';
        msg = '<b>这门课看起来不是英语内容</b><div class="mini">检测到拉丁字母占比约 ' + Math.round(ratio * 100) + '%，阅读精读先不展示原文。你仍然可以使用下方的数学英语术语库，或上传英文讲义后再回来。</div>';
      } else {
        msg = '<b>这门课程还没有可用的英文原文</b><div class="mini">可以先用术语库热身；上传英文 PDF 讲义后，阅读精读会自动出现在这里。</div>';
      }
      body = '<div class="en-callout' + tone + '">' + ui.icon(tone ? 'search' : 'globe') + '<div>' + msg + '</div></div>' +
        (TERMS ? renderTermsLibrary() : '<div class="card flat">' + ui.empty('这个页面还没有可读内容', 'book-open') + '</div>');
    }
    return '<section class="en-panel" id="en-tab-read"' + (S.initialTab === 'read' ? '' : ' hidden') + '>' + body + '</section>';
  }

  /* 精读完成篇数：englishPos 书签已到文章最后一段（书签记录的是视口顶部段落）。
     cid 有值时只统计这门课，否则统计所有课程。 */
  async function countFinishedArticles(cid) {
    let rows = [];
    try { rows = await store.all('meta'); } catch (e) { return 0; }
    const marks = [];
    (Array.isArray(rows) ? rows : []).forEach(function (r) {
      const m = /^englishPos:(.+)$/.exec(String((r && r.k) || ''));
      if (!m || !r.v) return;
      if (cid && m[1] !== cid) return;
      const p = Number(r.v.p);
      if (p >= 0) marks.push({ id: m[1], p: p });
    });
    let n = 0;
    for (let i = 0; i < marks.length; i++) {
      try {
        const course = await store.get('courses', marks[i].id);
        if (!course || course.kind === 'builtin') continue;
        const docs = await store.docsOf(marks[i].id);
        const pages = [];
        docs.forEach(function (d) {
          if (Array.isArray(d.textPages)) pages.push.apply(pages, d.textPages);
        });
        if (latinRatio(pages.join('\n')) < 0.15) continue;
        const paras = buildParagraphs(pages);
        if (paras.length && marks[i].p >= paras.length - 1) n++;
      } catch (e) { /* 单门课读取失败就跳过 */ }
    }
    return n;
  }

  function courseSubtitle(course, termsMode, hasArticle, rawHasText, paragraphs, ratio, docsCount) {
    const kind = course && course.kind === 'builtin' ? '内置课程' : '我的课件';
    if (termsMode) {
      const terms = allTermItems();
      return (TERMS && TERMS.title ? esc(TERMS.title) : '数学英语术语库') + ' · ' + terms.length + ' 个术语 · 点英文听发音，点「加入」收进生词本';
    }
    if (!hasArticle) {
      return kind + ' · 英语专项空间 · ' + (rawHasText && ratio < 0.15 ? '检测到不是英文内容，仍可使用术语库' : '暂无英文原文，可先用术语库热身');
    }
    return kind + ' · 英语专项空间 · ' + docsCount + ' 份课件 · ' + countWords(paragraphs.join(' ')) + ' 词 · ' + paragraphs.length + ' 段';
  }

  window.Pages.english = async function (courseId, route) {
    const buildToken = ++S.buildToken;
    await ensureCet4Data();
    if (buildToken !== S.buildToken) return '<div class="en-page"></div>';
    const cid = courseId || '';
    const termsMode = !cid;
    let course = null;
    let paragraphs = [];
    let docs = [];
    let ratio = 0;
    let rawHasText = false;

    if (cid) {
      course = await store.get('courses', cid);
      if (!course) {
        return '<div class="card warn"><h3>课程不存在</h3>' +
          '<div class="mini">可能已经被删除了。</div>' +
          '<p><a href="#/">回首页</a> · <a href="#/english">去看数学英语术语库</a></p></div>';
      }
      docs = course.kind === 'builtin' ? [] : await store.docsOf(cid);
      const pages = [];
      docs.forEach(function (d) {
        if (Array.isArray(d.textPages)) pages.push.apply(pages, d.textPages);
      });
      const sourceText = pages.join('\n');
      rawHasText = !!sourceText.trim();
      ratio = latinRatio(sourceText);
      paragraphs = buildParagraphs(pages);
    }

    const hasArticle = !termsMode && paragraphs.length > 0 && ratio >= 0.15;
    const initialDeck = (termsMode || !hasArticle) ? 'terms' : 'vocab';
    let initialTab = 'read';
    if (route && route.query) {
      const q = String(route.query.get('tab') || '');
      if (q === 'cards' || q === 'vocab' || q === 'read' || q === 'cet4' || q === 'daily') initialTab = q;
    }
    if (buildToken !== S.buildToken) return '<div class="en-page"></div>';

    S.cid = cid;
    S.key = cid || 'terms';
    S.title = termsMode ? ((TERMS && TERMS.title) || '数学英语术语库') : course.title;
    S.course = course;
    S.termsMode = termsMode;
    S.hasArticle = hasArticle;
    S.paras = hasArticle ? paragraphs : [];
    S.translations = {};
    S.readCount = Math.min(PAGE_LIMIT, S.paras.length);
    S.readPos = 0;
    S.lastSavedPos = 0;
    S.mode = 'en';
    S.tab = initialTab;
    S.initialTab = initialTab;
    S.flashToken++;
    S.flash = newFlashState(initialDeck);
    S.currentWord = null;
    S.currentSent = null;
    S.translating = false;
    S.extracting = false;
    S.addingTerms = false;
    S.drawerSeq = 0;
    S.touch = null;
    S.suppressClick = 0;
    S.allCardMap = {};
    S.cet4Query = '';
    S.daily = { view: 'list', article: null, mode: 'en', busy: false, prompt: '', generated: [] };

    const metaVals = await Promise.all([
      store.getMeta('englishFont', 17),
      store.getMeta('englishCet4Root', true),
      store.getMeta('englishCet4Similar', true)
    ]);
    if (buildToken !== S.buildToken) return '<div class="en-page"></div>';
    const fontMeta = Number(metaVals[0]);
    S.fontSize = clamp(isFinite(fontMeta) ? fontMeta : 16, 16, 24);
    S.cet4ShowRoot = metaVals[1] !== false;
    S.cet4ShowSimilar = metaVals[2] !== false;

    const cards = await store.all('cards');
    if (buildToken !== S.buildToken) return '<div class="en-page"></div>';
    S.allCardMap = buildAllCardMap(cards);
    const mineCards = cid ? cards.filter(function (c) { return c.courseId === cid; }) : cards;
    S.cardCount = mineCards.length;
    S.wordSet = new Set(mineCards.map(function (c) { return normWord(c.word); }));

    if (hasArticle && S.paras.length) {
      const rows = await Promise.all(S.paras.map(function (p) {
        return store.get('aikeys', transKey(p)).catch(function () { return null; });
      }));
      rows.forEach(function (r, i) {
        if (r && r.payload) S.translations[i] = String(r.payload);
      });
    }
    if (buildToken !== S.buildToken) return '<div class="en-page"></div>';

    const dueNow = Date.now();
    const dueCount = mineCards.filter(function (c) { return !c.dueAt || c.dueAt <= dueNow; }).length;
    const finishedCount = await countFinishedArticles(cid);
    if (buildToken !== S.buildToken) return '<div class="en-page"></div>';
    const stats = statHtml(S.cardCount, '生词本词汇', 'en-stat-cards') +
      statHtml(dueCount, '今日待复习', 'en-stat-due') +
      statHtml(finishedCount, '精读完成篇数', 'en-stat-finish') +
      '<span id="en-stat-trans" hidden></span>';

    const headerActions = [];
    if (TERMS) headerActions.push('<button type="button" class="hs-btn hs-btn-sm hs-btn-primary" id="en-term-flash">' + ui.icon('cards') + ' 术语闪卡</button>');
    headerActions.push('<a class="hs-btn hs-btn-sm hs-btn-secondary" href="' + (cid ? '#/course/' + encodeURIComponent(cid) : '#/') + '">' + ui.icon(cid ? 'book' : 'home') + (cid ? '回课程' : '回首页') + '</a>');

    return '<div class="en-page">' +
      '<a class="back" href="' + (cid ? '#/course/' + encodeURIComponent(cid) : '#/') + '">' + ui.icon('arrow-left') + (cid ? '返回课程' : '学园首页') + '</a>' +
      '<div class="page-head en-head">' +
        '<div class="en-head-main">' +
          '<h1>' + esc(S.title) + (termsMode ? ' <span class="tag tone-en">英语</span>' : ' <span class="tag tone-en">English</span>') + '</h1>' +
          '<div class="sub">' + courseSubtitle(course, termsMode, hasArticle, rawHasText, paragraphs, ratio, docs.length) + '</div>' +
        '</div>' +
        '<div class="row en-head-actions">' + headerActions.join('') + '</div>' +
      '</div>' +
      '<div class="en-stat-row">' + stats + '</div>' +
      tabsHtml(initialTab) +
      readPanelHtml(paragraphs, ratio, rawHasText) +
      cardsPanelHtml() +
      '<section class="en-panel" id="en-tab-vocab"' + (initialTab === 'vocab' ? '' : ' hidden') + '>' +
        '<div id="en-vocab"><div class="mini en-vocab-loading">正在载入生词本…</div></div>' +
      '</section>' +
      '<section class="en-panel" id="en-tab-cet4"' + (initialTab === 'cet4' ? '' : ' hidden') + '>' +
        cet4PanelHtml() +
      '</section>' +
      '<section class="en-panel" id="en-tab-daily"' + (initialTab === 'daily' ? '' : ' hidden') + '>' +
        '<div id="en-daily"></div>' +
      '</section>' +
    '</div>';
  };

  /* ---------------- 挂载 ---------------- */
  function cleanupListeners() {
    if (S.onKey) { document.removeEventListener('keydown', S.onKey); S.onKey = null; }
    if (S.onScroll) { window.removeEventListener('scroll', S.onScroll); S.onScroll = null; }
    if (S.scrollTimer) { clearTimeout(S.scrollTimer); S.scrollTimer = null; }
  }

  window.Pages.english.mounted = async function (courseId, route) {
    cleanupListeners();
    closeDrawer();
    S.live = true;
    const token = ++S.mountToken;

    /* 页签 */
    const tabBtns = document.querySelectorAll('.en-tab-btn');
    for (let i = 0; i < tabBtns.length; i++) {
      tabBtns[i].onclick = function () { switchTab(tabBtns[i].dataset.tab); };
    }

    /* 术语库 */
    bindTermsLibrary();

    /* 阅读 */
    bindRead();
    if (S.hasArticle) {
      const saved = await store.getMeta('englishPos:' + S.key, null);
      if (token !== S.mountToken) return;
      S.readPos = saved && Number(saved.p) > 0 ? Number(saved.p) : 0;
      S.readPos = Math.min(S.readPos, Math.max(0, S.paras.length - 1));
      S.lastSavedPos = S.readPos;
      if (S.readPos >= S.readCount) expandReadTo(S.readPos + 1);
      updateMore();
      if (S.readPos > 0) {
        setTimeout(function () {
          if (S.tab !== 'read') return;
          const el = document.querySelector('#en-read .en-para[data-p="' + S.readPos + '"]');
          if (el) el.scrollIntoView({ block: 'start' });
        }, 120);
      }
    }

    /* 单词卡 / 生词本 / 四级词汇 / 每日短文 */
    bindCards();
    bindVocab();
    bindCet4();
    bindDaily();
    syncDeckSeg();
    if (S.initialTab === 'daily') renderDaily();

    /* 顶部术语闪卡 */
    const termFlash = document.getElementById('en-term-flash');
    if (termFlash) termFlash.onclick = async function () {
      const ok = await startTermsDeck();
      if (ok) switchTab('cards');
    };

    /* 初始页签 */
    if (S.initialTab === 'cards') { switchTab('cards'); }
    else if (S.initialTab === 'vocab') { switchTab('vocab'); }
    else if (S.initialTab === 'cet4') { switchTab('cet4'); }
    else if (S.initialTab === 'daily') { switchTab('daily'); }
    else {
      syncMode(S.mode);
      paintTransMeta();
    }

    /* 键盘 */
    S.onKey = function (e) {
      if (!S.live) return;
      const tag = (e.target && e.target.tagName || '').toLowerCase();
      const typing = tag === 'input' || tag === 'textarea' || tag === 'select' || (e.target && e.target.isContentEditable);
      if (e.key === 'Escape') {
        if (isDrawerOpen()) { e.preventDefault(); closeDrawer(); return; }
      }
      if (typing) return;
      if (e.target && e.target.closest && e.target.closest('button,a')) return;
      if (S.tab !== 'cards') return;
      const f = S.flash;
      if (!f || !f.started || f.i >= f.items.length) return;
      if (e.key === ' ' || e.code === 'Space') {
        e.preventDefault();
        flipCard();
        return;
      }
      if (e.key === '1' || e.key === '2' || e.key === '3') {
        e.preventDefault();
        gradeCard(Number(e.key) - 1);
      }
    };
    document.addEventListener('keydown', S.onKey);

    /* 滚动记忆 */
    if (S.hasArticle) {
      S.onScroll = function () {
        if (!S.live || S.tab !== 'read' || !S.hasArticle) return;
        if (S.scrollTimer) clearTimeout(S.scrollTimer);
        S.scrollTimer = setTimeout(function () {
          const p = currentReadIndex();
          S.readPos = p;
          if (p === S.lastSavedPos) return;
          S.lastSavedPos = p;
          store.setMeta('englishPos:' + S.key, { p: p, at: Date.now() }).catch(function () { /* ignore */ });
        }, 360);
      };
      window.addEventListener('scroll', S.onScroll, { passive: true });
    }
  };

  /* 离开页面时停止朗读、关掉抽屉（全局只装一次） */
  window.addEventListener('hashchange', function () {
    if (S.live && S.hasArticle && S.tab === 'read') {
      const p = currentReadIndex();
      store.setMeta('englishPos:' + S.key, { p: p, at: Date.now() }).catch(function () { /* ignore */ });
    }
    S.live = false;
    S.buildToken++;
    S.flashToken++;
    cleanupListeners();
    TTS.stop();
    closeDrawer();
  });
  window.addEventListener('beforeunload', function () {
    TTS.stop();
  });
})();
