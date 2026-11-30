/* core/learn.js —— 学习闭环调度（window.MLS.learn）
   把「答题 → 掌握度 → 错题斩杀 → 复习时间」收口到一处，任何页面（练习/模拟考/复习流）
   只需要调用 learn.recordAttempt(...)，其余自动完成：
   - attempts 明细（含作答、来源、耗时）
   - mastery 掌握度：最近 5 次加权、动态间隔（秒懂 ×2.2 / 犹豫 ×1.3 / 全忘重置 1 天）
   - wrongs 错题本：答错自动收录、同题三连对（间隔 ≥24h）才「斩杀」
   - cards 单词卡：SM-2 简化版
   另外提供连续打卡、热力图、成就徽章、今日概览等统计。 */
(function () {
  const MLS = window.MLS = window.MLS || {};
  const store = MLS.store, util = MLS.util;

  const DAY = 86400000;
  const LEVEL_NAME = ['还没练过', '刚起步', '在进步', '比较熟练', '掌握得不错'];
  const REASONS = ['概念没懂', '公式记混', '计算粗心', '审题失误'];

  /* 所有写操作串行化，避免连续快速答题时 mastery 互相覆盖 */
  let chain = Promise.resolve();
  function lock(fn) {
    const p = chain.then(fn, fn);
    chain = p.catch(() => {});
    return p;
  }

  function levelFromRecent(recent) {
    const arr = (recent || []).slice(-5);
    if (!arr.length) return 0;
    const avg = arr.reduce((s, x) => s + (Number(x) || 0), 0) / arr.length;
    if (avg >= 0.9 && arr.length >= 3) return 4;
    if (avg >= 0.75) return 3;
    if (avg >= 0.5) return 2;
    if (avg > 0) return 1;
    return 0;
  }

  function nextInterval(prev, score, level) {
    const base = Number(prev) > 0 ? Number(prev) : ([0, 1, 3, 7, 14][level] || 1);
    if (score < 0.45) return 1;                        // 全忘了：明天重来
    if (score < 0.9) return Math.min(180, Math.max(1, Math.round(base * 1.3)));  // 有点犹豫
    return Math.min(180, Math.max(1, Math.round(base * 2.2)));                   // 秒懂
  }

  function qSnapshot(q) {
    if (!q) return null;
    return {
      id: q.id, type: q.type, level: q.level, stem: q.stem, options: q.options || [],
      answer: q.answer, explain: q.explain || '',
      steps: q.steps || [], hints: q.hints || [], variants: q.variants || null,
      origin: q.origin || ''
    };
  }

  /* ---------------- 答题主入口 ---------------- */
  async function recordAttempt(opts) {
    const o = opts || {};
    const q = o.q || (o.qid ? await store.get('questions', o.qid) : null);
    const kp = o.kp || (o.kpId ? await store.get('kps', o.kpId) : (q ? await store.get('kps', q.kpId) : null));
    if (!kp) throw new Error('知识点不存在，无法记录作答');
    const kpId = kp.id, courseId = kp.courseId;
    const score = Math.max(0, Math.min(1, Number(o.score) || 0));
    const now = Date.now();
    const attempt = {
      id: 'a' + now.toString(36) + Math.random().toString(36).slice(2, 7),
      kpId, courseId, qid: (q && q.id) || o.qid || '',
      at: now, score, correct: score >= 0.5,
      answer: String(o.answer == null ? '' : o.answer).slice(0, 2000),
      source: o.source || 'practice',
      durationMs: Math.max(0, Number(o.durationMs) || 0)
    };
    await store.put('attempts', attempt);

    return lock(async () => {
      const prev = (await store.masteryOf(kpId)) || {
        kpId, courseId, attempts: 0, correct: 0, recent: [], level: 0,
        interval: 0, ease: 2.5, createdAt: now
      };
      const recent = (prev.recent || []).concat([score]).slice(-5);
      const level = levelFromRecent(recent);
      const interval = nextInterval(prev.interval, score, level);
      const master = Object.assign({}, prev, {
        attempts: (prev.attempts || 0) + 1,
        correct: (prev.correct || 0) + (score >= 0.5 ? 1 : 0),
        recent, level, interval,
        ease: Math.max(1.3, Math.min(3.2, (prev.ease || 2.5) + (score >= 0.9 ? 0.06 : score < 0.45 ? -0.2 : -0.03))),
        lastAt: now, updatedAt: now,
        dueAt: now + interval * DAY
      });
      await store.put('mastery', master);

      let wrong = null;
      if (score < 0.5) {
        wrong = await upsertWrong(q, kp, o.answer, now);
      } else if (score >= 0.9 && q && q.id) {
        // 只有「真正答对」才累计三连对；0.5 的“一半”不算斩杀进度
        wrong = await markWrongCorrect(q.id, now, score);
      }
      return { attempt, mastery: master, wrong };
    });
  }

  /* ---------------- 错题本 ---------------- */
  async function upsertWrong(q, kp, userAnswer, at) {
    if (!q || !q.id) return null;
    const now = at || Date.now();
    const id = 'w:' + q.id;
    const prev = await store.get('wrongs', id);
    const w = prev ? Object.assign({}, prev) : {
      id, qid: q.id, kpId: kp.id, courseId: kp.courseId,
      reason: '', note: '', streak: 0, wrongCount: 0,
      at: now, firstAt: now, history: []
    };
    w.kpName = kp.name;
    w.snapshot = qSnapshot(q) || w.snapshot || null;
    w.status = 'open';
    w.wrongCount = (w.wrongCount || 0) + 1;
    w.streak = 0;
    w.lastAt = now; w.lastWrongAt = now;
    w.userAnswer = String(userAnswer == null ? '' : userAnswer).slice(0, 1000);
    w.dueAt = now + DAY;
    w.interval = 1;
    w.history = (w.history || []).concat([{ at: now, score: 0 }]).slice(-30);
    await store.put('wrongs', w);
    return w;
  }

  async function markWrongCorrect(qid, at, score) {
    const id = 'w:' + qid;
    const w = await store.get('wrongs', id);
    if (!w || w.status !== 'open') return null;
    const now = at || Date.now();
    const prevAt = w.lastCorrectAt || 0;
    w.lastAt = now;
    w.history = (w.history || []).concat([{ at: now, score: score == null ? 1 : score }]).slice(-30);
    if (!prevAt || now - prevAt >= DAY * 0.95) {
      w.streak = (w.streak || 0) + 1;
      w.lastCorrectAt = now;
      if (w.streak >= 3) {
        w.status = 'mastered';
        w.masteredAt = now;
        w.dueAt = 0;
      } else {
        w.dueAt = now + [1, 2, 4][Math.min(w.streak - 1, 2)] * DAY;
        w.interval = [1, 2, 4][Math.min(w.streak - 1, 2)];
      }
    }
    await store.put('wrongs', w);
    return w;
  }

  async function listWrongs(filter) {
    let rows = await store.all('wrongs');
    const f = filter || {};
    if (f.courseId) rows = rows.filter(w => w.courseId === f.courseId);
    if (f.kpId) rows = rows.filter(w => w.kpId === f.kpId);
    if (f.status) rows = rows.filter(w => (w.status || 'open') === f.status);
    if (f.reason) rows = rows.filter(w => w.reason === f.reason);
    if (f.due) rows = rows.filter(w => w.status === 'open' && (!w.dueAt || w.dueAt <= Date.now()));
    return rows.sort((a, b) => {
      if ((a.status || 'open') !== (b.status || 'open')) return (a.status === 'open' ? -1 : 1);
      return (b.lastAt || 0) - (a.lastAt || 0);
    });
  }
  async function getWrong(qid) { return store.get('wrongs', 'w:' + qid); }
  async function setWrongReason(id, reason, note) {
    const w = await store.get('wrongs', id);
    if (!w) return null;
    w.reason = String(reason || '');
    if (note != null) w.note = String(note).slice(0, 500);
    w.updatedAt = Date.now();
    await store.put('wrongs', w);
    return w;
  }
  async function removeWrong(id) { await store.del('wrongs', id); }
  async function killWrong(id) {
    const w = await store.get('wrongs', id);
    if (!w) return;
    w.status = 'mastered'; w.masteredAt = Date.now(); w.dueAt = 0; w.killByUser = true;
    await store.put('wrongs', w);
  }

  /* ---------------- 复习队列 ---------------- */
  async function dueReviews(opts) {
    const o = opts || {};
    const now = Date.now();
    const [kps, mastery, wrongs, cards] = await Promise.all([
      store.all('kps'), store.allMastery(), store.all('wrongs'), store.all('cards')
    ]);
    const kpBy = {}; kps.forEach(k => { kpBy[k.id] = k; });
    const dueKps = mastery
      .filter(m => m.dueAt && m.dueAt <= now && (m.level || 0) < 4 && m.attempts > 0 && kpBy[m.kpId])
      .map(m => ({ kp: kpBy[m.kpId], mastery: m }))
      .sort((a, b) => (a.mastery.dueAt || 0) - (b.mastery.dueAt || 0))
      .slice(0, o.kpLimit || 60);
    const dueWrongs = wrongs
      .filter(w => (w.status || 'open') === 'open' && (!w.dueAt || w.dueAt <= now))
      .sort((a, b) => (a.dueAt || 0) - (b.dueAt || 0))
      .slice(0, o.wrongLimit || 40);
    const dueCardList = cards
      .filter(c => !c.dueAt || c.dueAt <= now)
      .sort((a, b) => (a.dueAt || 0) - (b.dueAt || 0))
      .slice(0, o.cardLimit || 40);
    return { kps: dueKps, wrongs: dueWrongs, cards: dueCardList };
  }

  async function dueCount() {
    const d = await dueReviews();
    return d.kps.length + d.wrongs.length + d.cards.length;
  }

  /* ---------------- 单词卡（SM-2 简化） ---------------- */
  async function addCard(data) {
    const d = data || {};
    const word = String(d.word || '').trim();
    if (!word) return null;
    const rows = await store.all('cards');
    const hit = rows.find(c => c.word.toLowerCase() === word.toLowerCase() && (c.courseId || '') === (d.courseId || ''));
    if (hit) return hit;
    const now = Date.now();
    const card = {
      id: 'card:' + now.toString(36) + Math.random().toString(36).slice(2, 7),
      word,
      phonetic: String(d.phonetic || ''),
      pos: String(d.pos || ''),
      meaning: String(d.meaning || ''),
      example: String(d.example || ''),
      exampleZh: String(d.exampleZh || ''),
      mnemonic: String(d.mnemonic || ''),
      courseId: d.courseId || '', kpId: d.kpId || '',
      at: now, dueAt: now, interval: 0, ease: 2.5, reps: 0, lapses: 0
    };
    await store.put('cards', card);
    return card;
  }
  async function reviewCard(cardOrId, grade) {
    const card = typeof cardOrId === 'string' ? await store.get('cards', cardOrId) : cardOrId;
    if (!card) return null;
    const g = grade === 'again' || grade === 0 ? 0 : grade === 'hard' || grade === 1 ? 1 : 2;
    const now = Date.now();
    let interval = Number(card.interval) || 0;
    if (!card.reps) {
      interval = g === 0 ? 0.007 : g === 1 ? 1 : 2;       // 新卡：10 分钟 / 1 天 / 2 天
    } else if (g === 0) {
      interval = 0.007; card.lapses = (card.lapses || 0) + 1;
    } else if (g === 1) {
      interval = Math.max(1, Math.round(interval * 1.3));
    } else {
      interval = Math.max(2, Math.round(interval * 2.5));
    }
    interval = Math.min(365, interval);
    card.interval = interval;
    card.reps = (card.reps || 0) + 1;
    card.ease = Math.max(1.3, Math.min(3.2, (card.ease || 2.5) + (g === 2 ? 0.08 : g === 0 ? -0.2 : -0.02)));
    card.lastGrade = g;
    card.lastAt = now;
    card.dueAt = now + Math.max(10 * 60000, interval * DAY);
    await store.put('cards', card);
    return card;
  }
  async function dueCards() {
    const now = Date.now();
    return (await store.all('cards')).filter(c => !c.dueAt || c.dueAt <= now).sort((a, b) => (a.dueAt || 0) - (b.dueAt || 0));
  }
  async function removeCard(id) { await store.del('cards', id); }

  /* ---------------- 打卡 / 热力图 / 概览 ---------------- */
  function dayKey(ts) { return util.dayKey(ts); }

  async function streakInfo() {
    const attempts = await store.allAttempts();
    const counts = {};
    attempts.forEach(a => { const k = dayKey(a.at); counts[k] = (counts[k] || 0) + 1; });
    const today = new Date();
    let cursor = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
    let days = 0;
    if (!counts[dayKey(cursor)]) cursor -= DAY;       // 今天还没学，不立刻断签
    while (counts[dayKey(cursor)]) { days++; cursor -= DAY; }
    return { days, todayCount: counts[dayKey(Date.now())] || 0, activeToday: !!counts[dayKey(Date.now())], totalDays: Object.keys(counts).length };
  }

  async function heatmap(n) {
    const attempts = await store.allAttempts();
    const counts = {};
    attempts.forEach(a => { const k = dayKey(a.at); counts[k] = (counts[k] || 0) + 1; });
    const out = [];
    const total = n || 364;
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    for (let i = total - 1; i >= 0; i--) {
      const ts = start.getTime() - i * DAY;
      out.push({ d: dayKey(ts), n: counts[dayKey(ts)] || 0 });
    }
    return out;
  }

  async function todayStats() {
    const [attempts, settings, due] = await Promise.all([store.allAttempts(), store.settings(), dueCount()]);
    const today = dayKey(Date.now());
    const list = attempts.filter(a => dayKey(a.at) === today);
    const correct = list.filter(a => a.correct).length;
    const minutes = Math.round(list.reduce((s, a) => s + (a.durationMs || 0), 0) / 60000) || Math.round(list.length * 1.4);
    return {
      attempts: list.length, correct, acc: list.length ? correct / list.length : null,
      minutes, due, goal: settings.dailyGoal || 10,
      goalPct: Math.min(100, Math.round(list.length / (settings.dailyGoal || 10) * 100))
    };
  }

  function masteryLevelName(level) { return LEVEL_NAME[Math.max(0, Math.min(4, level || 0))]; }

  /* ---------------- 成就徽章 ---------------- */
  async function badgeState() {
    const [attempts, mastery, wrongs, cards, exams, streak] = await Promise.all([
      store.allAttempts(), store.allMastery(), store.all('wrongs'), store.all('cards'), store.all('exams'), streakInfo()
    ]);
    const mastered = mastery.filter(m => (m.level || 0) >= 3).length;
    const killed = wrongs.filter(w => w.status === 'mastered').length;
    const examDone = exams.filter(e => e.status === 'done' || e.submittedAt).length;
    const examGreat = exams.some(e => Number(e.percent) >= 80 || Number(e.score) >= 120);
    const defs = [
      { id: 'first', name: '第一次心动', desc: '完成第 1 次练习', icon: 'sparkles', ok: attempts.length >= 1 },
      { id: 'streak3', name: '三日不辍', desc: '连续打卡 3 天', icon: 'flame', ok: streak.days >= 3 },
      { id: 'streak7', name: '七日星火', desc: '连续打卡 7 天', icon: 'flame', ok: streak.days >= 7 },
      { id: 'streak30', name: '星汐常客', desc: '连续打卡 30 天', icon: 'flame', ok: streak.days >= 30 },
      { id: 'q100', name: '百题斩', desc: '累计练习 100 题', icon: 'target', ok: attempts.length >= 100 },
      { id: 'q500', name: '千锤百炼', desc: '累计练习 500 题', icon: 'target', ok: attempts.length >= 500 },
      { id: 'm10', name: '小有所成', desc: '熟练掌握 10 个知识点', icon: 'brain', ok: mastered >= 10 },
      { id: 'm50', name: '半壁江山', desc: '熟练掌握 50 个知识点', icon: 'brain', ok: mastered >= 50 },
      { id: 'kill10', name: '错题终结者', desc: '斩杀 10 道错题', icon: 'check', ok: killed >= 10 },
      { id: 'exam1', name: '考场初体验', desc: '完成 1 次模拟考', icon: 'exam', ok: examDone >= 1 },
      { id: 'examA', name: '考场之星', desc: '模拟考达到 80% 得分', icon: 'award', ok: examGreat },
      { id: 'words50', name: '词汇收藏家', desc: '复习单词卡 50 次', icon: 'cards', ok: cards.reduce((s, c) => s + (c.reps || 0), 0) >= 50 }
    ];
    return {
      list: defs, achieved: defs.filter(d => d.ok).length, total: defs.length,
      stats: { attempts: attempts.length, mastered, killed, examDone, words: cards.length, streak: streak.days }
    };
  }

  MLS.learn = {
    DAY, LEVEL_NAME, REASONS, lock, levelFromRecent, nextInterval,
    recordAttempt, qSnapshot,
    listWrongs, getWrong, setWrongReason, removeWrong, killWrong, upsertWrong, markWrongCorrect,
    dueReviews, dueCount,
    addCard, reviewCard, dueCards, removeCard,
    streakInfo, heatmap, todayStats, masteryLevelName, badgeState
  };
})();
