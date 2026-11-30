/* core/timetable.js —— 智能课程表与考试倒计时数据层（window.MLS.timetable）
   数据仍保存在 meta 表：timetable / countdowns（不升级 mls3 数据库版本）。
   另附 .ics / .csv 纯本地解析、周次计算，以及主页可用的
   todayList() / nextClass() / upcomingCountdowns(n) 三个只读 API。 */
(function () {
  const MLS = window.MLS = window.MLS || {};
  const store = MLS.store;
  const uid = (MLS.util && MLS.util.uid) ? MLS.util.uid : function (p) { return (p || '') + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); };

  const SCHEDULE_KEY = 'timetable';
  const COUNTDOWN_KEY = 'countdowns';
  const CONFIG_KEY = 'timetableConfig';

  const DAY_NAMES = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];
  const DAY_SHORT = ['', '一', '二', '三', '四', '五', '六', '日'];
  const COLOR_TOKENS = ['math', 'eng', 'err', 'ok', 'note', 'gold'];
  const COLOR_LABELS = {
    math: '数学蓝', eng: '英语橙', err: '错题红',
    ok: '通关绿', note: '伴学靛', gold: '重点金'
  };

  /* 常用节次时间。卡片上可单独填真实时间，这里只用于默认值与 ICS 时间→节次映射。 */
  const DEFAULT_SECTIONS = [
    { n: 1, start: '08:00', end: '08:45' },
    { n: 2, start: '08:55', end: '09:40' },
    { n: 3, start: '10:00', end: '10:45' },
    { n: 4, start: '10:55', end: '11:40' },
    { n: 5, start: '14:00', end: '14:45' },
    { n: 6, start: '14:55', end: '15:40' },
    { n: 7, start: '16:00', end: '16:45' },
    { n: 8, start: '16:55', end: '17:40' },
    { n: 9, start: '19:00', end: '19:45' },
    { n: 10, start: '19:55', end: '20:40' },
    { n: 11, start: '20:50', end: '21:35' },
    { n: 12, start: '21:45', end: '22:30' }
  ];
  const TOTAL_SECTIONS = DEFAULT_SECTIONS.length;
  const DEFAULT_TOTAL_WEEKS = 20;
  const MAX_WEEKS = 30;

  function asArray(v) { return Array.isArray(v) ? v : []; }
  function pad2(n) { return String(n).padStart(2, '0'); }
  function clampInt(v, min, max, def) {
    const n = parseInt(v, 10);
    if (!isFinite(n)) return def;
    return Math.max(min, Math.min(max, n));
  }

  /* ---------- 日期 / 周次 ---------- */
  function dateKey(d) {
    if (!d || isNaN(d.getTime())) return '';
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  function parseDateKey(v) {
    const m = String(v == null ? '' : v).match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (!m) return null;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return isNaN(d.getTime()) ? null : d;
  }
  function startOfDay(d) {
    const x = d ? new Date(d.getTime()) : new Date();
    return new Date(x.getFullYear(), x.getMonth(), x.getDate());
  }
  function addDays(d, n) {
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + (Number(n) || 0));
  }
  function mondayOf(d) {
    const x = startOfDay(d);
    const offset = (x.getDay() + 6) % 7; /* 周一 = 0 */
    return addDays(x, -offset);
  }
  function dayNumber(d) {
    return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000);
  }
  function diffDays(a, b) { return dayNumber(a) - dayNumber(b); }
  function isoDow(d) { return ((d.getDay() + 6) % 7) + 1; }

  /* 没有手动设置开学日时：秋季按 9 月 1 日、春季按 2 月 24 日所在周的周一推算。 */
  function guessSemesterStart(ref) {
    const d = ref || new Date();
    const y = d.getFullYear();
    const m = d.getMonth();
    let anchor;
    if (m >= 7) anchor = new Date(y, 8, 1);          /* 8-12 月：本学期秋季 */
    else if (m === 0) anchor = new Date(y - 1, 8, 1); /* 1 月：仍在上一秋季学期 */
    else anchor = new Date(y, 1, 24);                /* 2-7 月：春季学期 */
    return mondayOf(anchor);
  }
  function semesterStartOf(config, refDate) {
    if (config && config.semesterStart) {
      const d = parseDateKey(config.semesterStart);
      if (d) return mondayOf(d);
    }
    return guessSemesterStart(refDate || new Date());
  }
  function totalWeeksOf(config) {
    return clampInt(config && config.totalWeeks, 1, MAX_WEEKS, DEFAULT_TOTAL_WEEKS);
  }
  function weekNumberFor(date, config) {
    const start = semesterStartOf(config, date);
    return Math.floor(diffDays(date, start) / 7) + 1;
  }
  function weekInfo(date, config) {
    const d = date || new Date();
    const start = semesterStartOf(config, d);
    const week = Math.floor(diffDays(d, start) / 7) + 1;
    const ws = addDays(start, (week - 1) * 7);
    return {
      week: week,
      start: dateKey(ws),
      end: dateKey(addDays(ws, 6)),
      semesterStart: dateKey(start),
      totalWeeks: totalWeeksOf(config)
    };
  }
  function weekRange(week, config) {
    const start = addDays(semesterStartOf(config, new Date()), (Math.max(1, Number(week) || 1) - 1) * 7);
    return { start: dateKey(start), end: dateKey(addDays(start, 6)) };
  }

  /* ---------- 时间 / 节次 ---------- */
  function normTime(v) {
    const m = String(v == null ? '' : v).match(/(\d{1,2})\s*[:：]\s*(\d{2})/);
    if (!m) return '';
    const h = clampInt(m[1], 0, 23, 0);
    const mi = clampInt(m[2], 0, 59, 0);
    return pad2(h) + ':' + pad2(mi);
  }
  function timeToMin(v) {
    const t = normTime(v);
    if (!t) return 0;
    const a = t.split(':');
    return Number(a[0]) * 60 + Number(a[1]);
  }
  function minutesToTime(min) {
    const m = ((Math.round(Number(min) || 0) % 1440) + 1440) % 1440;
    return pad2(Math.floor(m / 60)) + ':' + pad2(m % 60);
  }
  function sectionForTime(t, mode) {
    const m = timeToMin(t);
    if (!t) return 1;
    let best = 1;
    let bestScore = Infinity;
    DEFAULT_SECTIONS.forEach(function (s) {
      const a = timeToMin(s.start);
      const b = timeToMin(s.end);
      if (m >= a && m <= b) { best = s.n; bestScore = -1; return; }
      if (bestScore === -1) return;
      const score = mode === 'end' ? Math.abs(m - b) : Math.abs(m - a);
      if (score < bestScore) { bestScore = score; best = s.n; }
    });
    return best;
  }
  function deriveSections(startTime, endTime) {
    let s = startTime ? sectionForTime(startTime, 'start') : 1;
    let e = endTime ? sectionForTime(endTime, 'end') : s;
    if (e < s) e = s;
    return { startSection: s, endSection: e };
  }
  function defaultTimeForSection(n, mode) {
    const sec = DEFAULT_SECTIONS[clampInt(n, 1, TOTAL_SECTIONS, 1) - 1];
    return mode === 'end' ? sec.end : sec.start;
  }

  /* ---------- 周次数组 / 文本 ---------- */
  function normWeeks(w) {
    const set = {};
    asArray(w).forEach(function (x) {
      const n = parseInt(x, 10);
      if (n >= 1 && n <= MAX_WEEKS) set[n] = 1;
    });
    return Object.keys(set).map(Number).sort(function (a, b) { return a - b; });
  }
  function parseWeeks(text, totalWeeks) {
    const raw = String(text == null ? '' : text).trim();
    if (!raw || /^(全部|所有|每周|每周都|全周|all|every)$/i.test(raw)) return [];
    if (/\d{1,2}\s*[:：]\s*\d{2}/.test(raw)) return [];
    const tw = clampInt(totalWeeks, 1, MAX_WEEKS, DEFAULT_TOTAL_WEEKS);
    const oddOnly = /单周/.test(raw);
    const evenOnly = /双周/.test(raw);
    const clean = raw
      .replace(/[，,、;；]/g, ',')
      .replace(/[~～—–至到]/g, '-')
      .replace(/[()（）\[\]【】]/g, '')
      .replace(/第|周次|周|学期|单|双|全/g, ' ')
      .replace(/\s+/g, '');
    const set = {};
    if (!clean || clean === '-') {
      if (oddOnly || evenOnly) {
        for (let i = 1; i <= tw; i++) {
          if ((oddOnly && i % 2 === 1) || (evenOnly && i % 2 === 0)) set[i] = 1;
        }
      }
      return Object.keys(set).map(Number).sort(function (a, b) { return a - b; });
    }
    clean.split(',').filter(Boolean).forEach(function (seg) {
      const m = seg.match(/^(\d{1,2})(?:-(\d{1,2}))?$/);
      if (!m) return;
      let a = parseInt(m[1], 10);
      let b = m[2] ? parseInt(m[2], 10) : a;
      if (a > b) { const t = a; a = b; b = t; }
      a = Math.max(1, a);
      b = Math.min(MAX_WEEKS, b);
      for (let i = a; i <= b; i++) {
        if (oddOnly && i % 2 === 0) continue;
        if (evenOnly && i % 2 === 1) continue;
        set[i] = 1;
      }
    });
    return Object.keys(set).map(Number).sort(function (a, b) { return a - b; });
  }
  function weeksLabel(weeks) {
    const list = normWeeks(weeks);
    if (!list.length) return '每周';
    if (list.length === 1) return '第' + list[0] + '周';
    let contiguous = true;
    for (let i = 1; i < list.length; i++) {
      if (list[i] !== list[0] + i) { contiguous = false; break; }
    }
    if (contiguous) return '第' + list[0] + '-' + list[list.length - 1] + '周';
    return '第' + list.slice(0, 6).join(',') + (list.length > 6 ? '…' : '') + '周';
  }
  function matchesWeek(item, week) {
    const list = normWeeks(item && item.weeks);
    return !list.length || list.indexOf(Number(week)) >= 0;
  }

  /* ---------- 配置 ---------- */
  async function loadConfig() {
    let raw = {};
    try { raw = await store.getMeta(CONFIG_KEY, {}); } catch (e) { raw = {}; }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) raw = {};
    const sd = raw.semesterStart ? parseDateKey(raw.semesterStart) : null;
    return {
      semesterStart: sd ? dateKey(sd) : '',
      totalWeeks: clampInt(raw.totalWeeks, 1, MAX_WEEKS, DEFAULT_TOTAL_WEEKS)
    };
  }
  async function saveConfig(patch) {
    const cur = await loadConfig();
    const next = Object.assign({}, cur, patch || {});
    const sd = next.semesterStart ? parseDateKey(next.semesterStart) : null;
    const clean = {
      semesterStart: sd ? dateKey(mondayOf(sd)) : '',
      totalWeeks: clampInt(next.totalWeeks, 1, MAX_WEEKS, DEFAULT_TOTAL_WEEKS)
    };
    await store.setMeta(CONFIG_KEY, clean);
    return clean;
  }

  /* ---------- 排课数据 ---------- */
  function normalizeItem(raw) {
    raw = raw || {};
    let startTime = normTime(raw.startTime);
    let endTime = normTime(raw.endTime);
    let startSection = raw.startSection != null ? clampInt(raw.startSection, 1, TOTAL_SECTIONS, 0) : 0;
    let endSection = raw.endSection != null ? clampInt(raw.endSection, 1, TOTAL_SECTIONS, 0) : 0;
    if (!startSection || !endSection) {
      const d = deriveSections(startTime, endTime);
      if (!startSection) startSection = d.startSection;
      if (!endSection) endSection = d.endSection;
    }
    if (endSection < startSection) endSection = startSection;
    if (!startTime) startTime = defaultTimeForSection(startSection, 'start');
    if (!endTime) endTime = defaultTimeForSection(endSection, 'end');
    if (timeToMin(endTime) <= timeToMin(startTime)) {
      endTime = defaultTimeForSection(endSection, 'end');
      if (timeToMin(endTime) <= timeToMin(startTime)) endTime = minutesToTime(timeToMin(startTime) + 45);
    }
    return {
      id: String(raw.id || uid('tt_')),
      courseName: String(raw.courseName == null ? (raw.title || '') : raw.courseName).trim().slice(0, 60),
      teacher: String(raw.teacher || '').trim().slice(0, 40),
      location: String(raw.location || '').trim().slice(0, 60),
      dayOfWeek: clampInt(raw.dayOfWeek, 1, 7, 1),
      startSection: startSection,
      endSection: endSection,
      startTime: startTime,
      endTime: endTime,
      weeks: normWeeks(raw.weeks),
      colorToken: COLOR_TOKENS.indexOf(raw.colorToken) >= 0 ? raw.colorToken : 'note',
      linkedCourseId: String(raw.linkedCourseId || ''),
      note: String(raw.note || '').trim().slice(0, 300)
    };
  }
  async function loadSchedule() {
    let raw = [];
    try { raw = await store.getMeta(SCHEDULE_KEY, []); } catch (e) { raw = []; }
    return asArray(raw).map(normalizeItem).filter(function (x) { return !!x.courseName; });
  }
  async function saveSchedule(list) {
    const clean = asArray(list).map(normalizeItem).filter(function (x) { return !!x.courseName; });
    await store.setMeta(SCHEDULE_KEY, clean);
    return clean;
  }
  function publicCourse(item) {
    return {
      id: item.id,
      courseName: item.courseName,
      teacher: item.teacher,
      location: item.location,
      dayOfWeek: item.dayOfWeek,
      startSection: item.startSection,
      endSection: item.endSection,
      startTime: item.startTime,
      endTime: item.endTime,
      weeks: item.weeks.slice(),
      colorToken: item.colorToken,
      linkedCourseId: item.linkedCourseId,
      note: item.note
    };
  }

  /* ---------- 倒计时数据 ---------- */
  function normalizeTargetDate(v) {
    if (v instanceof Date) return dateKey(v);
    if (typeof v === 'number') return dateKey(new Date(v));
    const s = String(v == null ? '' : v).trim();
    const d = parseDateKey(s);
    if (d) return dateKey(d);
    const alt = new Date(s);
    return isNaN(alt.getTime()) ? '' : dateKey(alt);
  }
  function normalizeCountdown(raw) {
    raw = raw || {};
    return {
      id: String(raw.id || uid('cd_')),
      title: String(raw.title || '').trim().slice(0, 60),
      targetDate: normalizeTargetDate(raw.targetDate),
      linkedCourseId: String(raw.linkedCourseId || ''),
      pinned: !!raw.pinned,
      createdAt: Number(raw.createdAt) || Date.now()
    };
  }
  async function loadCountdowns() {
    let raw = [];
    try { raw = await store.getMeta(COUNTDOWN_KEY, []); } catch (e) { raw = []; }
    return asArray(raw).map(normalizeCountdown).filter(function (x) { return !!x.title && !!x.targetDate; });
  }
  async function saveCountdowns(list) {
    const clean = asArray(list).map(normalizeCountdown).filter(function (x) { return !!x.title && !!x.targetDate; });
    await store.setMeta(COUNTDOWN_KEY, clean);
    return clean;
  }
  function daysLeft(targetDate) {
    const d = parseDateKey(targetDate);
    if (!d) return null;
    return diffDays(d, startOfDay(new Date()));
  }

  /* ---------- 主页只读 API ---------- */
  async function todayList() {
    const pair = await Promise.all([loadSchedule(), loadConfig()]);
    const schedule = pair[0], config = pair[1];
    const now = new Date();
    const week = weekNumberFor(now, config);
    const dow = isoDow(now);
    return schedule
      .filter(function (it) { return it.dayOfWeek === dow && matchesWeek(it, week); })
      .sort(function (a, b) {
        return timeToMin(a.startTime) - timeToMin(b.startTime) ||
          timeToMin(a.endTime) - timeToMin(b.endTime) ||
          String(a.courseName).localeCompare(String(b.courseName), 'zh');
      })
      .map(publicCourse);
  }
  async function nextClass() {
    const list = await todayList();
    const now = new Date();
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const hit = list.find(function (it) { return timeToMin(it.startTime) > nowMin; });
    if (!hit) return null;
    return {
      id: hit.id,
      courseName: hit.courseName,
      location: hit.location,
      startTime: hit.startTime,
      endTime: hit.endTime,
      linkedCourseId: hit.linkedCourseId,
      startSection: hit.startSection,
      endSection: hit.endSection,
      teacher: hit.teacher,
      colorToken: hit.colorToken,
      note: hit.note
    };
  }
  async function upcomingCountdowns(n) {
    const list = await loadCountdowns();
    const today = startOfDay(new Date());
    const limit = n == null ? 3 : Math.max(0, parseInt(n, 10) || 0);
    return list
      .map(function (c) {
        const d = parseDateKey(c.targetDate);
        return Object.assign({}, c, { daysLeft: d ? diffDays(d, today) : null });
      })
      .filter(function (c) { return c.daysLeft != null && c.daysLeft >= 0; })
      .sort(function (a, b) {
        return a.daysLeft - b.daysLeft || (a.createdAt || 0) - (b.createdAt || 0);
      })
      .slice(0, limit)
      .map(function (c) {
        return {
          id: c.id, title: c.title, targetDate: c.targetDate,
          linkedCourseId: c.linkedCourseId, pinned: !!c.pinned,
          createdAt: c.createdAt, daysLeft: c.daysLeft
        };
      });
  }

  /* ---------- 合并去重 ---------- */
  function mergeWeeks(a, b) {
    const x = normWeeks(a), y = normWeeks(b);
    if (!x.length || !y.length) return [];
    const set = {};
    x.concat(y).forEach(function (n) { set[n] = 1; });
    return Object.keys(set).map(Number).sort(function (m, n) { return m - n; });
  }
  function itemKey(it) {
    return [it.courseName, it.dayOfWeek, it.startSection, it.endSection, it.startTime, it.endTime, it.location].join('\u0001');
  }
  function mergeSchedule(base, add) {
    const out = [];
    const map = {};
    asArray(base).concat(asArray(add)).forEach(function (raw) {
      const it = normalizeItem(raw);
      if (!it.courseName) return;
      const key = itemKey(it);
      const cur = map[key];
      if (cur) {
        cur.weeks = mergeWeeks(cur.weeks, it.weeks);
        if (!cur.teacher && it.teacher) cur.teacher = it.teacher;
        if (!cur.note && it.note) cur.note = it.note;
        if (!cur.linkedCourseId && it.linkedCourseId) cur.linkedCourseId = it.linkedCourseId;
        if (cur.colorToken === 'note' && it.colorToken !== 'note') cur.colorToken = it.colorToken;
      } else {
        map[key] = it;
        out.push(it);
      }
    });
    return out;
  }

  /* ---------- 语义色建议 ---------- */
  function toneForName(name) {
    const s = String(name || '');
    if (/英语|英文|English|日语|德语|法语|语文|政治|考研英语/i.test(s)) return 'eng';
    if (/数学|高数|线代|代数|几何|概率|统计|物理|化学|生物|计算机|编程|算法|电路|力学/i.test(s)) return 'math';
    if (/实验|实训|实践|体育|体育课|劳动/i.test(s)) return 'ok';
    if (/考试|测验|测评|期中|期末/i.test(s)) return 'err';
    if (/讲座|班会|自习|选修|通识/i.test(s)) return 'note';
    return 'note';
  }

  /* ---------- iCalendar 解析 ---------- */
  function unfoldICS(text) {
    return String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '');
  }
  function unescapeICS(v) {
    return String(v == null ? '' : v)
      .replace(/\\n/gi, '\n')
      .replace(/\\,/g, ',')
      .replace(/\\;/g, ';')
      .replace(/\\\\/g, '\\');
  }
  function splitProperty(line) {
    const idx = line.indexOf(':');
    if (idx < 0) return null;
    const left = line.slice(0, idx);
    const value = line.slice(idx + 1);
    const parts = left.split(';');
    const name = String(parts.shift() || '').trim().toUpperCase();
    const params = {};
    parts.forEach(function (p) {
      const i = p.indexOf('=');
      if (i > 0) params[p.slice(0, i).trim().toUpperCase()] = p.slice(i + 1).trim();
    });
    return name ? { name: name, params: params, value: value } : null;
  }
  function eventBlocks(text) {
    const lines = unfoldICS(text).split('\n');
    const blocks = [];
    let cur = null;
    lines.forEach(function (line) {
      const t = line.trim();
      if (/^BEGIN:VEVENT$/i.test(t)) { cur = []; return; }
      if (/^END:VEVENT$/i.test(t)) {
        if (cur) blocks.push(cur);
        cur = null;
        return;
      }
      if (cur) cur.push(line);
    });
    return blocks;
  }
  function parseICSDateValue(value) {
    const s = String(value == null ? '' : value).trim();
    let m = s.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/i);
    if (m) {
      if (m[7]) {
        return {
          date: new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] || 0))),
          allDay: false,
          utc: true
        };
      }
      return {
        date: new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] || 0)),
        allDay: false,
        utc: false
      };
    }
    m = s.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (m) {
      return { date: new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])), allDay: true, utc: false };
    }
    return null;
  }
  function parseDuration(value) {
    const m = String(value || '').match(/^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:\d+S)?)?$/i);
    if (!m) return 0;
    const ms = (Number(m[1] || 0) * 7 * 24 * 60 +
      Number(m[2] || 0) * 24 * 60 +
      Number(m[3] || 0) * 60 +
      Number(m[4] || 0)) * 60000;
    return ms > 0 ? ms : 0;
  }
  function parseRRuleValue(value) {
    const out = {};
    String(value || '').split(';').forEach(function (p) {
      const i = p.indexOf('=');
      if (i > 0) out[p.slice(0, i).trim().toUpperCase()] = p.slice(i + 1).trim();
    });
    return out;
  }
  function parseByDays(value) {
    const map = { MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6, SU: 7 };
    const set = {};
    String(value || '').split(',').forEach(function (part) {
      const code = part.trim().toUpperCase().replace(/^[+-]?\d+/, '').slice(-2);
      if (map[code]) set[map[code]] = 1;
    });
    return Object.keys(set).map(Number).sort(function (a, b) { return a - b; });
  }
  function formatClock(d) {
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function weeklyOccurrenceWeeks(dtstart, rrule, config) {
    const map = {};
    const bydays = parseByDays(rrule.BYDAY);
    const days = bydays.length ? bydays : [isoDow(dtstart)];
    const interval = Math.max(1, parseInt(rrule.INTERVAL, 10) || 1);
    const countLimit = rrule.COUNT ? Math.max(1, parseInt(rrule.COUNT, 10) || 1) : 0;
    let untilDay = null;
    if (rrule.UNTIL) {
      const u = parseICSDateValue(rrule.UNTIL);
      if (u) untilDay = startOfDay(u.date);
    }
    const startDay = startOfDay(dtstart);
    const anchorMonday = mondayOf(startDay);
    let occ = 0;
    for (let cycle = 0; cycle < 80 && (!countLimit || occ < countLimit); cycle++) {
      const monday = addDays(anchorMonday, cycle * interval * 7);
      let stop = false;
      for (let i = 0; i < days.length; i++) {
        const dow = days[i];
        const day = addDays(monday, dow - 1);
        if (day < startDay) continue;
        if (untilDay && day > untilDay) { stop = true; break; }
        const week = weekNumberFor(day, config);
        if (week >= 1 && week <= MAX_WEEKS) {
          if (!map[dow]) map[dow] = {};
          map[dow][week] = 1;
        }
        occ++;
        if (countLimit && occ >= countLimit) break;
      }
      if (stop) break;
    }
    return map;
  }
  async function parseICS(text) {
    const config = await loadConfig();
    const blocks = eventBlocks(text);
    const events = [];
    let skipped = 0;

    blocks.forEach(function (lines) {
      const props = {};
      lines.forEach(function (line) {
        const p = splitProperty(line);
        if (p && ['SUMMARY', 'LOCATION', 'DTSTART', 'DTEND', 'RRULE', 'DESCRIPTION', 'DURATION'].indexOf(p.name) >= 0) {
          props[p.name] = p;
        }
      });
      if (!props.SUMMARY || !props.DTSTART) { skipped++; return; }
      const title = unescapeICS(props.SUMMARY.value).trim();
      const start = parseICSDateValue(props.DTSTART.value);
      if (!title || !start || start.allDay) { skipped++; return; }
      let endDate = null;
      if (props.DTEND) {
        const e = parseICSDateValue(props.DTEND.value);
        if (e && !e.allDay) endDate = e.date;
      }
      if (!endDate && props.DURATION) {
        const ms = parseDuration(props.DURATION.value);
        if (ms) endDate = new Date(start.date.getTime() + ms);
      }
      if (!endDate || endDate <= start.date) endDate = new Date(start.date.getTime() + 90 * 60000);
      const desc = props.DESCRIPTION ? unescapeICS(props.DESCRIPTION.value) : '';
      const tm = desc.match(/(?:任课教师|授课教师|教师|老师)\s*[:：]\s*([^\n\r;；,，]{1,30})/);
      events.push({
        title: title.slice(0, 60),
        location: props.LOCATION ? unescapeICS(props.LOCATION.value).trim().slice(0, 60) : '',
        teacher: tm ? tm[1].trim() : '',
        start: start.date,
        end: endDate,
        rrule: props.RRULE ? parseRRuleValue(props.RRULE.value) : null,
        colorToken: toneForName(title)
      });
    });

    if (!events.length) {
      return { items: [], skipped: skipped, total: blocks.length, semesterStartSuggestion: '', usedSuggestedSemesterStart: false };
    }

    let earliest = events[0].start;
    events.forEach(function (ev) { if (ev.start < earliest) earliest = ev.start; });
    const suggestion = dateKey(mondayOf(earliest));
    const parseConfig = config.semesterStart
      ? config
      : { semesterStart: suggestion, totalWeeks: totalWeeksOf(config) };

    const items = [];
    let unmapped = 0;
    events.forEach(function (ev) {
      const startTime = formatClock(ev.start);
      const endTime = formatClock(ev.end);
      const secs = deriveSections(startTime, endTime);
      let weekMap;
      const freq = ev.rrule && ev.rrule.FREQ ? String(ev.rrule.FREQ).toUpperCase() : '';
      if (ev.rrule && freq === 'WEEKLY') {
        weekMap = weeklyOccurrenceWeeks(ev.start, ev.rrule, parseConfig);
      } else {
        weekMap = {};
        const w = weekNumberFor(ev.start, parseConfig);
        if (w >= 1 && w <= MAX_WEEKS) weekMap[isoDow(ev.start)] = {};
        if (weekMap[isoDow(ev.start)]) weekMap[isoDow(ev.start)][w] = 1;
      }
      let made = 0;
      Object.keys(weekMap).forEach(function (dowKey) {
        const dow = Number(dowKey);
        const weeks = Object.keys(weekMap[dowKey]).map(Number).sort(function (a, b) { return a - b; });
        if (!dow || !weeks.length) return;
        items.push(normalizeItem({
          courseName: ev.title,
          teacher: ev.teacher,
          location: ev.location,
          dayOfWeek: dow,
          startSection: secs.startSection,
          endSection: secs.endSection,
          startTime: startTime,
          endTime: endTime,
          weeks: weeks,
          colorToken: ev.colorToken,
          linkedCourseId: '',
          note: ''
        }));
        made++;
      });
      if (!made) unmapped++;
    });

    return {
      items: mergeSchedule([], items),
      skipped: skipped + unmapped,
      total: blocks.length,
      semesterStartSuggestion: suggestion,
      usedSuggestedSemesterStart: !config.semesterStart
    };
  }

  /* ---------- CSV 解析 ---------- */
  const CSV_HEADERS = {
    courseName: ['课程名', '课程名称', '课程', '科目', '名称', 'coursename', 'course', 'subject'],
    dayOfWeek: ['星期', '周几', '星期几', 'dayofweek', 'weekday', 'day'],
    startSection: ['开始节次', '起始节次', '开始节', '起始节', '节次', 'section', 'sections', 'startsection'],
    endSection: ['结束节次', '结束节', '终止节次', '终止节', 'endsection'],
    startTime: ['开始时间', '上课时间', 'starttime', 'start time'],
    endTime: ['结束时间', '下课时间', 'endtime', 'end time'],
    location: ['教室', '地点', '上课地点', 'location', 'room'],
    teacher: ['老师', '教师', '任课教师', 'teacher'],
    weeks: ['周次', '周数', '上课周次', 'weeks', 'week'],
    note: ['备注', 'note', 'remark'],
    colorToken: ['颜色', 'color', 'colortoken']
  };
  function normHeader(s) {
    return String(s == null ? '' : s).toLowerCase()
      .replace(/[（(].*?[)）]/g, '')
      .replace(/[\s_:：\-]/g, '');
  }
  function detectDelimiter(line) {
    const candidates = [
      { ch: ',', score: (line.match(/,/g) || []).length },
      { ch: '\t', score: (line.match(/\t/g) || []).length },
      { ch: ';', score: (line.match(/;/g) || []).length }
    ];
    candidates.sort(function (a, b) { return b.score - a.score; });
    return candidates[0].score > 0 ? candidates[0].ch : ',';
  }
  function splitCsvLine(line, delim) {
    const out = [];
    let cur = '';
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (quoted) {
        if (c === '"') {
          if (line[i + 1] === '"') { cur += '"'; i++; }
          else quoted = false;
        } else cur += c;
      } else if (c === '"') {
        quoted = true;
      } else if (c === delim) {
        out.push(cur); cur = '';
      } else {
        cur += c;
      }
    }
    out.push(cur);
    return out.map(function (x) { return String(x || '').trim(); });
  }
  function pickColumn(headersNorm, aliases) {
    const list = aliases.map(normHeader);
    let idx = headersNorm.findIndex(function (h) { return list.indexOf(h) >= 0; });
    if (idx >= 0) return idx;
    idx = headersNorm.findIndex(function (h) {
      return list.some(function (a) { return a.length >= 2 && h.indexOf(a) >= 0; });
    });
    return idx;
  }
  function parseWeekday(text) {
    const s = String(text == null ? '' : text).trim();
    if (!s) return 0;
    const m = s.match(/(?:周|星期|礼拜)\s*([一二三四五六日天1-7])/);
    if (m) {
      const c = m[1];
      if (/[1-7]/.test(c)) return Number(c);
      return { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '日': 7, '天': 7 }[c] || 0;
    }
    const en = s.match(/^(mon|monday|tue|tues|tuesday|wed|wednesday|thu|thur|thurs|thursday|fri|friday|sat|saturday|sun|sunday)$/i);
    if (en) {
      const e = en[1].toLowerCase();
      if (e.indexOf('mon') === 0) return 1;
      if (e.indexOf('tue') === 0) return 2;
      if (e.indexOf('wed') === 0) return 3;
      if (e.indexOf('thu') === 0) return 4;
      if (e.indexOf('fri') === 0) return 5;
      if (e.indexOf('sat') === 0) return 6;
      if (e.indexOf('sun') === 0) return 7;
    }
    const n = s.match(/^([1-7])$/);
    return n ? Number(n[1]) : 0;
  }
  function parseSectionRange(text) {
    const t = String(text == null ? '' : text).trim();
    if (!t || /\d{1,2}\s*[:：]\s*\d{2}/.test(t) || /周/.test(t)) return null;
    const stripped = t.replace(/^第\s*/, '').replace(/\s*(节次|节|课)\s*$/, '').trim();
    const m = stripped.match(/^(\d{1,2})(?:\s*[-~—–到至,，]\s*(\d{1,2}))?$/);
    if (!m) return null;
    let a = parseInt(m[1], 10);
    let b = m[2] ? parseInt(m[2], 10) : a;
    if (!(a >= 1) || a > TOTAL_SECTIONS || b > TOTAL_SECTIONS) return null;
    if (b < a) { const tmp = a; a = b; b = tmp; }
    a = Math.max(1, a);
    b = Math.max(a, Math.min(TOTAL_SECTIONS, b));
    return { start: a, end: b };
  }
  function parseTimeRange(text) {
    const m = String(text == null ? '' : text).match(/(\d{1,2})\s*[:：]\s*(\d{2})\s*(?:[-~—–至到]|—)\s*(\d{1,2})\s*[:：]\s*(\d{2})/);
    if (!m) return null;
    return { start: normTime(m[1] + ':' + m[2]), end: normTime(m[3] + ':' + m[4]) };
  }
  async function parseCSV(text) {
    const config = await loadConfig();
    const raw = String(text == null ? '' : text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    const lines = raw.split('\n').map(function (x) { return x.trim(); }).filter(Boolean);
    if (!lines.length) return { items: [], skipped: 0, total: 0 };
    const delim = detectDelimiter(lines[0]);
    const rows = lines.map(function (line) { return splitCsvLine(line, delim); });
    const headersNorm = rows[0].map(normHeader);
    const cols = {};
    let headerHits = 0;
    Object.keys(CSV_HEADERS).forEach(function (key) {
      cols[key] = pickColumn(headersNorm, CSV_HEADERS[key]);
      if (cols[key] >= 0) headerHits++;
    });
    const hasHeader = headerHits >= 2;
    if (cols.startSection >= 0 && cols.startSection === cols.endSection) cols.endSection = -1;

    const items = [];
    let skipped = 0;
    let total = 0;
    const startRow = hasHeader ? 1 : 0;
    for (let r = startRow; r < rows.length; r++) {
      const cells = rows[r];
      if (!cells || !cells.length || !cells.some(function (c) { return !!c; })) continue;
      total++;
      const get = function (key) {
        const idx = cols[key];
        return idx >= 0 && idx < cells.length ? String(cells[idx] || '').trim() : '';
      };
      let courseName = get('courseName');
      let dayText = get('dayOfWeek');
      let secText = get('startSection');
      const endSecText = get('endSection');
      let startTime = normTime(get('startTime'));
      let endTime = normTime(get('endTime'));
      let location = get('location');
      let teacher = get('teacher');
      let weeksText = get('weeks');
      let note = get('note');
      const colorText = get('colorToken');

      /* 通用逗号分隔：按“课程名,星期,节次,教室,老师,周次”做容错推断 */
      if (!hasHeader) {
        courseName = cells[0] || '';
        let dayIdx = -1;
        let secIdx = -1;
        let timeIdx = -1;
        for (let i = 1; i < cells.length; i++) {
          if (dayIdx < 0 && parseWeekday(cells[i])) { dayIdx = i; continue; }
          if (secIdx < 0 && parseSectionRange(cells[i])) { secIdx = i; continue; }
          if (timeIdx < 0 && parseTimeRange(cells[i])) { timeIdx = i; continue; }
        }
        if (dayIdx >= 0) dayText = cells[dayIdx];
        if (secIdx >= 0) secText = cells[secIdx];
        if (timeIdx >= 0) {
          const tr = parseTimeRange(cells[timeIdx]);
          startTime = tr.start;
          endTime = tr.end;
        } else {
          const times = [];
          cells.forEach(function (c) {
            if (/^\d{1,2}\s*[:：]\s*\d{2}$/.test(c)) times.push(normTime(c));
          });
          if (times.length >= 2) { startTime = times[0]; endTime = times[1]; }
        }
        const used = {};
        used[0] = 1;
        if (dayIdx >= 0) used[dayIdx] = 1;
        if (secIdx >= 0) used[secIdx] = 1;
        if (timeIdx >= 0) used[timeIdx] = 1;
        const rest = [];
        cells.forEach(function (c, i) {
          if (!used[i] && c && !/^\d{1,2}\s*[:：]\s*\d{2}$/.test(c)) rest.push(c);
        });
        const wi = rest.findIndex(function (c) { return /周|week/i.test(c) || /^\d{1,2}(?:[-~—–,，]\d{1,2})*$/.test(c.replace(/\s/g, '')); });
        if (wi >= 0) weeksText = rest.splice(wi, 1)[0];
        const li = rest.findIndex(function (c) { return /楼|室|馆|教|号|room|building/i.test(c) || /^[A-Za-z]?\d{2,4}/.test(c); });
        if (li >= 0) location = rest.splice(li, 1)[0];
        if (rest.length) teacher = rest.shift();
        if (rest.length && !note) note = rest.join(' ');
      } else {
        if (!courseName) courseName = cells[0] || '';
        if (!dayText) {
          const cand = cells.find(function (c) { return parseWeekday(c); });
          if (cand) dayText = cand;
        }
      }

      if (!courseName) { skipped++; continue; }
      const day = parseWeekday(dayText);
      if (!day) { skipped++; continue; }

      let secs = parseSectionRange(secText);
      if (secs && endSecText) {
        const e2 = parseSectionRange(endSecText);
        if (e2) secs.end = Math.max(secs.start, Math.min(TOTAL_SECTIONS, e2.end));
      }
      if (!secs && endSecText) secs = parseSectionRange(secText + '-' + endSecText);
      if (!secs && startTime) {
        const d = deriveSections(startTime, endTime);
        secs = { start: d.startSection, end: d.endSection };
      }
      if (!secs) { skipped++; continue; }

      const weeks = parseWeeks(weeksText, config.totalWeeks);
      const colorToken = COLOR_TOKENS.indexOf(String(colorText || '').toLowerCase()) >= 0
        ? String(colorText).toLowerCase()
        : toneForName(courseName);
      items.push(normalizeItem({
        courseName: courseName,
        teacher: teacher,
        location: location,
        dayOfWeek: day,
        startSection: secs.start,
        endSection: secs.end,
        startTime: startTime,
        endTime: endTime,
        weeks: weeks,
        colorToken: colorToken,
        linkedCourseId: '',
        note: note
      }));
    }

    return { items: mergeSchedule([], items), skipped: skipped, total: total };
  }

  MLS.timetable = {
    SCHEDULE_KEY: SCHEDULE_KEY,
    COUNTDOWN_KEY: COUNTDOWN_KEY,
    CONFIG_KEY: CONFIG_KEY,
    DAY_NAMES: DAY_NAMES,
    DAY_SHORT: DAY_SHORT,
    COLOR_TOKENS: COLOR_TOKENS,
    COLOR_LABELS: COLOR_LABELS,
    DEFAULT_SECTIONS: DEFAULT_SECTIONS,
    TOTAL_SECTIONS: TOTAL_SECTIONS,
    DEFAULT_TOTAL_WEEKS: DEFAULT_TOTAL_WEEKS,
    MAX_WEEKS: MAX_WEEKS,

    dateKey: dateKey,
    parseDateKey: parseDateKey,
    startOfDay: startOfDay,
    addDays: addDays,
    mondayOf: mondayOf,
    diffDays: diffDays,
    isoDow: isoDow,
    weekNumberFor: weekNumberFor,
    weekInfo: weekInfo,
    weekRange: weekRange,
    semesterStartOf: semesterStartOf,
    guessSemesterStart: guessSemesterStart,
    totalWeeksOf: totalWeeksOf,

    normTime: normTime,
    timeToMin: timeToMin,
    minutesToTime: minutesToTime,
    deriveSections: deriveSections,
    defaultTimeForSection: defaultTimeForSection,

    normWeeks: normWeeks,
    parseWeeks: parseWeeks,
    weeksLabel: weeksLabel,
    matchesWeek: matchesWeek,

    loadConfig: loadConfig,
    saveConfig: saveConfig,
    normalizeItem: normalizeItem,
    loadSchedule: loadSchedule,
    saveSchedule: saveSchedule,
    loadCountdowns: loadCountdowns,
    saveCountdowns: saveCountdowns,
    daysLeft: daysLeft,
    mergeSchedule: mergeSchedule,
    toneForName: toneForName,

    parseICS: parseICS,
    parseCSV: parseCSV,

    todayList: todayList,
    nextClass: nextClass,
    upcomingCountdowns: upcomingCountdowns
  };
})();
