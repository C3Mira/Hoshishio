/* pages/stats.js —— 学情（#/stats）
   把 attempts / mastery / wrongs / cards 收口成「学园手账」里的学情区：
   - 学习轨迹 KPI + 本地诊断（统一最近 7 天口径；可选深入诊断，带日期指纹缓存）
   - 课程掌握雷达（Canvas，高 DPI + 悬停/点按；课程进度行可跳转）
   - 最近 7 天练习量 + 正确率（Canvas 叠加图）
   - 薄弱知识点（按正确率升序）
   #/stats 只做一次性跳转；图表卡与挂载逻辑由 statsKit 复用到 #/profile。
   统计只在本机 IndexedDB 上做一次遍历；只有主动点「学习状态诊断」时才发送汇总摘要。 */
(function () {
  const MLS = window.MLS;
  const { esc, dayKey, clamp } = MLS.util;
  const ui = MLS.ui, store = MLS.store, learn = MLS.learn, tex = MLS.tex, ai = MLS.ai;

  const DAY = 86400000;
  const LEVEL_NAME = learn.LEVEL_NAME || ['还没练过', '刚起步', '在进步', '比较熟练', '掌握得不错'];
  const state = { data: null, cleanup: null };
  let renderToken = 0;

  /* ============================================================
     小工具
     ============================================================ */
  function pct(v) {
    if (v == null || !isFinite(v)) return '—';
    return Math.round(v * 100) + '%';
  }
  function fmtInt(n) {
    const v = Number(n) || 0;
    try { return v.toLocaleString('zh-CN'); } catch (e) { return String(v); }
  }
  function fmtDateCn(key) {
    const p = String(key || '').split('-');
    if (p.length < 3) return String(key || '');
    return Number(p[1]) + '月' + Number(p[2]) + '日';
  }
  function fmtMD(key) {
    const p = String(key || '').split('-');
    if (p.length < 3) return String(key || '');
    return Number(p[1]) + '/' + Number(p[2]);
  }
  function shortText(s, n) {
    const chars = Array.from(String(s == null ? '' : s));
    return chars.length > n ? chars.slice(0, n).join('') + '…' : chars.join('');
  }
  function hashStr(s) {
    let h = 2166136261 >>> 0;
    const str = String(s || '');
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
  }
  function toneFor(acc) {
    if (acc == null) return 'mid';
    return acc < 0.5 ? 'low' : acc < 0.75 ? 'mid' : 'high';
  }

  /* 从 body 读设计令牌，主题切换后重绘时自动拿到新颜色 */
  function readColors() {
    const cs = getComputedStyle(document.body);
    const v = n => (cs.getPropertyValue(n) || '').trim();
    return {
      brand: v('--brand-primary') || '#637FF1',
      ice: v('--accent-ice') || '#8BB8F8',
      math: v('--sem-math') || '#3B82F6',
      note: v('--sem-note') || '#637FF1',
      ok: v('--sem-ok') || '#10B981',
      gold: v('--accent-gold') || '#E5A93C',
      err: v('--sem-err') || '#EF4444',
      line: v('--border-subtle') || '#E3E7F2',
      lineStrong: v('--border-strong') || '#CBD3E6',
      sub: v('--text-secondary') || '#5A647E',
      ink: v('--text-primary') || '#1E2433',
      card: v('--bg-surface') || '#FFFFFF',
      cardSoft: v('--bg-surface-hover') || '#F0F3FA'
    };
  }

  /* 高 DPI：按 CSS 像素尺寸 × devicePixelRatio 设置位图，绘制用 CSS 坐标 */
  function fitCanvas(cv) {
    if (!cv || !cv.isConnected) return null;
    const rect = cv.getBoundingClientRect();
    const w = Math.round(rect.width), h = Math.round(rect.height);
    if (w < 24 || h < 24) return null;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const bw = Math.round(w * dpr), bh = Math.round(h * dpr);
    if (cv.width !== bw || cv.height !== bh) { cv.width = bw; cv.height = bh; }
    const ctx = cv.getContext('2d');
    if (!ctx) return null;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    return { ctx, w, h, dpr };
  }

  function roundRect(ctx, x, y, w, h, r) {
    const rr = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }

  function niceScale(v) {
    const n = Math.max(1, Number(v) || 1);
    if (n <= 4) return { max: n, step: 1 };
    const raw = n / 4;
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const norm = raw / mag;
    const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag;
    return { max: Math.ceil(n / step) * step, step: Math.max(1, step) };
  }

  function angleDiff(a, b) {
    let d = a - b;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return Math.abs(d);
  }

  function placeTip(tip, box, html, x, y) {
    if (!tip || !box) return;
    tip.innerHTML = html;
    tip.classList.add('show');
    const bw = box.clientWidth, bh = box.clientHeight;
    const tw = tip.offsetWidth || 160, th = tip.offsetHeight || 40;
    const leftLimit = tw / 2 + 6;
    const rightLimit = bw - tw / 2 - 6;
    let px = rightLimit > leftLimit ? Math.max(leftLimit, Math.min(rightLimit, x)) : bw / 2;
    let py = Math.max(th + 4, Math.min(bh - 2, y));
    tip.style.left = px + 'px';
    tip.style.top = py + 'px';
  }
  function hideTip(tip) { if (tip) tip.classList.remove('show'); }

  /* 监听尺寸变化 + 主题 class 变化（app.js 切主题只改 body.class，不重渲染页面） */
  function watchBox(box, fn) {
    let raf = 0;
    const schedule = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => { raf = 0; fn(); });
    };
    let ro = null;
    if (window.ResizeObserver) {
      ro = new ResizeObserver(schedule);
      ro.observe(box);
    }
    let mo = null;
    if (window.MutationObserver) {
      mo = new MutationObserver(schedule);
      mo.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    }
    window.addEventListener('resize', schedule);
    schedule();
    return () => {
      if (raf) cancelAnimationFrame(raf);
      if (ro) ro.disconnect();
      if (mo) mo.disconnect();
      window.removeEventListener('resize', schedule);
    };
  }

  /* ============================================================
     数据汇总（attempts 只遍历一次）
     ============================================================ */
  async function gather() {
    const [courses, kps, mastery, attempts, wrongs, cards, badges, due, profile] = await Promise.all([
      store.courses(),
      store.all('kps'),
      store.allMastery(),
      store.allAttempts(),
      store.all('wrongs'),
      store.all('cards'),
      learn.badgeState(),
      learn.dueReviews({ kpLimit: 8, wrongLimit: 1, cardLimit: 1 }),
      store.profile()
    ]);

    const now = Date.now();
    const base = new Date();
    base.setHours(0, 0, 0, 0);
    const todayKey = dayKey(base);
    const kpBy = Object.create(null), courseBy = Object.create(null), mBy = Object.create(null);
    courses.forEach(c => { courseBy[c.id] = c; });
    kps.forEach(k => { kpBy[k.id] = k; });
    mastery.forEach(m => { if (kpBy[m.kpId]) mBy[m.kpId] = m; });

    /* ---- 单次遍历 attempts：每日题量、每日正确数、总正确数、今日练习时长、7 天覆盖 ---- */
    const dayCounts = Object.create(null), dayCorrect = Object.create(null);
    const weekCut = base.getTime() - 6 * DAY;
    const weekKpSet = new Set();
    let correctTotal = 0, todayMs = 0;
    for (let i = 0; i < attempts.length; i++) {
      const a = attempts[i];
      if (!a || !isFinite(a.at)) continue;
      const key = dayKey(a.at);
      dayCounts[key] = (dayCounts[key] || 0) + 1;
      if (key === todayKey) todayMs += Number(a.durationMs) || 0;
      if (a.at >= weekCut && a.kpId) weekKpSet.add(a.kpId);
      if (a.correct || Number(a.score) >= 0.5) {
        correctTotal++;
        dayCorrect[key] = (dayCorrect[key] || 0) + 1;
      }
    }

    const days14 = [];
    for (let i = 13; i >= 0; i--) {
      const dt = new Date(base);
      dt.setDate(base.getDate() - i);
      const key = dayKey(dt);
      const n = dayCounts[key] || 0;
      const c = dayCorrect[key] || 0;
      days14.push({ d: key, n: n, c: c, acc: n ? c / n : null });
    }
    const days7 = days14.slice(-7);
    const last7 = days7.reduce((s, x) => s + x.n, 0);
    const weekCorrect = days7.reduce((s, x) => s + x.c, 0);
    const weekAccuracy = last7 ? weekCorrect / last7 : null;
    const weekStudyDays = days7.filter(x => x.n > 0).length;
    const prev7 = days14.slice(0, 7).reduce((s, x) => s + x.n, 0);

    /* 连续打卡：今天还没练不算断签（与 learn.streakInfo 一致） */
    let streak = 0;
    let cursor = new Date(base);
    if (!dayCounts[dayKey(cursor)]) cursor.setDate(cursor.getDate() - 1);
    let guard = 0;
    while (dayCounts[dayKey(cursor)] && guard++ < 4000) {
      streak++;
      cursor.setDate(cursor.getDate() - 1);
    }
    const todayCount = dayCounts[todayKey] || 0;
    const totalDays = Object.keys(dayCounts).length;

    /* ---- 掌握度：练过 / 较熟练 / 到期 ---- */
    let masteredCount = 0, practicedCount = 0, dueKpCount = 0, nextDueAt = 0;
    const dueRows = [];
    Object.keys(kpBy).forEach(id => {
      const m = mBy[id];
      if (!m || !(Number(m.attempts) > 0)) return;
      practicedCount++;
      const lv = Number(m.level) || 0;
      if (lv >= 3) masteredCount++;
      if (lv >= 4) return;
      if (m.dueAt && m.dueAt <= now) {
        dueKpCount++;
        dueRows.push({ kp: kpBy[id], mastery: m, courseTitle: (courseBy[kpBy[id].courseId] || {}).title || '' });
      } else if (m.dueAt && (!nextDueAt || m.dueAt < nextDueAt)) {
        nextDueAt = m.dueAt;
      }
    });
    dueRows.sort((a, b) => (a.mastery.dueAt || 0) - (b.mastery.dueAt || 0));

    /* ---- 错题 / 单词卡（顺带统计错因，让诊断更像“人话”） ---- */
    const openByKp = Object.create(null);
    const reasonCounts = Object.create(null);
    const reasonByKp = Object.create(null);
    let openWrongs = 0, killedWrongs = 0, dueWrongs = 0;
    wrongs.forEach(w => {
      const st = w.status || 'open';
      if (st === 'mastered') { killedWrongs++; return; }
      if (st !== 'open') return;
      openWrongs++;
      if (w.kpId) openByKp[w.kpId] = (openByKp[w.kpId] || 0) + 1;
      if (!w.dueAt || w.dueAt <= now) dueWrongs++;
      const reason = String(w.reason || '').trim();
      if (reason) {
        reasonCounts[reason] = (reasonCounts[reason] || 0) + 1;
        if (w.kpId) {
          if (!reasonByKp[w.kpId]) reasonByKp[w.kpId] = Object.create(null);
          reasonByKp[w.kpId][reason] = (reasonByKp[w.kpId][reason] || 0) + 1;
        }
      }
    });
    let topReason = null;
    Object.keys(reasonCounts).forEach(reason => {
      if (!topReason || reasonCounts[reason] > topReason.n) topReason = { reason: reason, n: reasonCounts[reason] };
    });
    let dueCards = 0;
    cards.forEach(c => { if (!c.dueAt || c.dueAt <= now) dueCards++; });

    /* ---- 按课程汇总 ---- */
    const kpsByCourse = Object.create(null);
    kps.forEach(k => {
      if (!kpsByCourse[k.courseId]) kpsByCourse[k.courseId] = [];
      kpsByCourse[k.courseId].push(k);
    });
    const courseRows = courses.map(c => {
      const list = kpsByCourse[c.id] || [];
      let sumLevel = 0, mastered = 0, att = 0, cor = 0, dueN = 0;
      list.forEach(k => {
        const m = mBy[k.id];
        const lv = m ? (Number(m.level) || 0) : 0;
        sumLevel += lv;
        if (lv >= 3) mastered++;
        if (m && Number(m.attempts) > 0) {
          att += Number(m.attempts) || 0;
          cor += Number(m.correct) || 0;
          if (m.dueAt && m.dueAt <= now && lv < 4) dueN++;
        }
      });
      const total = list.length;
      return {
        c: c,
        id: c.id,
        title: String(c.title || '未命名课程'),
        total: total,
        mastered: mastered,
        att: att,
        cor: cor,
        dueN: dueN,
        avg: total ? sumLevel / total : 0,
        acc: att ? cor / att : null
      };
    }).filter(r => r.total > 0);
    courseRows.sort((a, b) => b.total - a.total || b.att - a.att || a.title.localeCompare(b.title, 'zh'));

    /* ---- 薄弱知识点：正确率升序、练习次数降序 ---- */
    const weakAll = [];
    kps.forEach(k => {
      const m = mBy[k.id];
      if (!m || !(Number(m.attempts) > 0)) return;
      const acc = (Number(m.correct) || 0) / (Number(m.attempts) || 1);
      const lv = Number(m.level) || 0;
      if (lv >= 3 && acc >= 0.8) return;
      weakAll.push({
        k: k, course: courseBy[k.courseId] || null, m: m,
        acc: acc, lv: lv, attempts: Number(m.attempts) || 0, wrong: openByKp[k.id] || 0
      });
    });
    weakAll.sort((a, b) =>
      a.acc - b.acc ||
      b.attempts - a.attempts ||
      b.wrong - a.wrong ||
      String(a.k.name).localeCompare(String(b.k.name), 'zh')
    );
    const weakTop = weakAll.slice(0, 8);

    /* ---- 错题集中度 ---- */
    let topWrong = null;
    Object.keys(openByKp).forEach(id => {
      const kp = kpBy[id];
      if (!kp) return;
      if (!topWrong || openByKp[id] > topWrong.n) topWrong = { kp: kp, n: openByKp[id] };
    });

    /* ---- 课程强弱（至少练过 3 题；只有真的低于自身水平才点名为“最弱”） ---- */
    const globalAcc = attempts.length ? correctTotal / attempts.length : null;
    const attemptedCourses = courseRows.filter(r => r.att >= 3 && r.acc != null);
    const weakestCandidate = attemptedCourses.slice().sort((a, b) => a.acc - b.acc || b.att - a.att)[0] || null;
    const weakestCourse = weakestCandidate &&
      (weakestCandidate.acc < 0.8 || (globalAcc != null && globalAcc - weakestCandidate.acc >= 0.12))
      ? weakestCandidate : null;
    const strongestCourse = attemptedCourses.slice().sort((a, b) => b.acc - a.acc || b.att - a.att)[0] || null;

    const d = {
      courses: courses, kps: kps, attempts: attempts, wrongs: wrongs, cards: cards,
      badges: badges, due: due, profile: profile || {},
      empty: attempts.length === 0,
      totalAttempts: attempts.length,
      correctTotal: correctTotal,
      accuracy: attempts.length ? correctTotal / attempts.length : null,
      dayCounts: dayCounts,
      days14: days14,
      days7: days7,
      last7: last7,
      weekAttempts: last7,
      weekCorrect: weekCorrect,
      weekAccuracy: weekAccuracy,
      weekStudyDays: weekStudyDays,
      weekKpCount: weekKpSet.size,
      prev7: prev7,
      streak: streak,
      todayKey: todayKey,
      todayCount: todayCount,
      todayMinutes: Math.round(todayMs / 60000) || Math.round(todayCount * 1.4),
      dueTotal: dueKpCount + dueWrongs + dueCards,
      mastery: mastery,
      totalDays: totalDays,
      masteredCount: masteredCount,
      practicedCount: practicedCount,
      dueKpCount: dueKpCount,
      dueRows: dueRows,
      dueWrongs: dueWrongs,
      dueCards: dueCards,
      openWrongs: openWrongs,
      killedWrongs: killedWrongs,
      nextDueAt: nextDueAt,
      courseRows: courseRows,
      weakTop: weakTop,
      weakCount: weakAll.length,
      topWrong: topWrong,
      topReason: topReason,
      reasonByKp: reasonByKp,
      weakestCourse: weakestCourse,
      strongestCourse: strongestCourse
    };
    d.diagnosis = buildDiagnosis(d);
    return d;
  }

  /* ============================================================
     本地诊断规则（不联网也能用）
     ============================================================ */
  function buildDiagnosis(d) {
    /* 诊断统一看最近 7 天：正确率、练习量、学习天数都用 7 天窗口 */
    const acc = d.weekAccuracy;
    const nick = String((d.profile && d.profile.nickname) || '').trim();
    const prefix = nick ? nick + '，' : '';
    const tips = [];

    let opening;
    if (!d.totalAttempts) {
      opening = prefix + '还没有练习记录。先做 5 道题，我就能看清你的起点，再给出针对性的建议。';
      return {
        opening: opening,
        tips: [
          '从课程里挑一个感兴趣的知识点，做一组 5 题就够，不用一上来就刷很多。',
          '做完回来点开这一页，我会根据正确率、错题和复习时间给出新的行动建议。'
        ],
        plainTips: [
          '从课程里挑一个感兴趣的知识点，做一组 5 题就够，不用一上来就刷很多。',
          '做完回来点开这一页，我会根据正确率、错题和复习时间给出新的行动建议。'
        ]
      };
    }

    if (!d.last7) {
      opening = prefix + '最近 7 天还没有练习记录。' +
        (d.prev7 > 0
          ? '前一周做了 ' + d.prev7 + ' 题，今天先做 5 道热身，把手感找回来就好。'
          : '先做 5 道小题，我就能根据这 7 天的表现给出建议。');
    } else {
      const word = acc >= 0.85 ? '手感很稳' : acc >= 0.7 ? '基础正在成形' : acc >= 0.5 ? '正在爬坡' : '正处在最值得调整的时候';
      opening = prefix + '最近 7 天做了 ' + fmtInt(d.last7) + ' 题，正确率 ' + pct(acc) + '，' + word + '。';
      if (d.weekStudyDays > 0) opening += '其中 ' + d.weekStudyDays + ' 天有练习。';
    }

    /* 1) 最弱知识点，最具体、最可执行 */
    const weakest = d.weakTop[0];
    if (weakest) {
      const hint = weakest.wrong > 0
        ? '再重做 ' + Math.min(4, weakest.wrong) + ' 道关联错题'
        : '挑 3 道同类题练手';
      const whereKp = weakest.course ? '（《' + weakest.course.title + '》）' : '';
      tips.push('「' + weakest.k.name + '」' + whereKp + '目前正确率 ' + pct(weakest.acc) +
        '，掌握度「' + (LEVEL_NAME[clamp(weakest.lv, 0, 4)] || '') +
        '」，是现在最值得补的一处。今天先花 10 分钟看一遍它的易错点，' + hint + '。');
    }

    /* 2) 最弱课程（与上一条同课程时不重复） */
    if (d.weakestCourse && (!weakest || weakest.k.courseId !== d.weakestCourse.id)) {
      let rel = '';
      if (acc != null) {
        const pp = Math.round((acc - d.weakestCourse.acc) * 100);
        if (pp > 0) rel = '，比你的平均 ' + pct(acc) + ' 低 ' + pp + ' 个百分点';
      }
      tips.push('《' + d.weakestCourse.title + '》当前正确率 ' + pct(d.weakestCourse.acc) +
        '（练了 ' + fmtInt(d.weakestCourse.att) + ' 题，平均掌握度 ' + d.weakestCourse.avg.toFixed(1) + '/4）' + rel +
        '。把它排进明后两天的第一顺位，比继续刷新题更划算。');
    }

    /* 3) 错题集中度 + 错因 */
    if (d.topWrong && d.topWrong.n >= 2 && d.openWrongs > 0) {
      const share = d.topWrong.n / d.openWrongs;
      let reasonBit = '';
      const kpReasons = d.reasonByKp && d.reasonByKp[d.topWrong.kp.id];
      if (kpReasons) {
        let best = null;
        Object.keys(kpReasons).forEach(r => {
          if (!best || kpReasons[r] > best.n) best = { reason: r, n: kpReasons[r] };
        });
        if (best && best.n >= 2) reasonBit = '，其中 ' + best.n + ' 道标的原因是「' + best.reason + '」';
      }
      const where = d.topWrong.n === d.openWrongs ? '全部' : ('其中 ' + d.topWrong.n + ' 道');
      tips.push('待复习错题 ' + d.openWrongs + ' 道，' + where + '落在「' +
        d.topWrong.kp.name + '」' + reasonBit + '——把这一处啃透，相当于清掉 ' + pct(share) + ' 的错题。');
    } else if (d.openWrongs >= 5) {
      tips.push('错题本里还有 ' + d.openWrongs + ' 道待复习。今天先做 5 道，把它们拆小，别等到考前一起翻。');
    } else if (d.topReason && d.topReason.n >= 2) {
      tips.push('错题本里最常见的卡点是「' + d.topReason.reason + '」（' + d.topReason.n +
        ' 道）。先针对这个原因重看一道典型题，比盲目多刷更有效。');
    }

    /* 4) 遗忘率 / 到期复习 */
    if (d.dueKpCount > 12) {
      tips.push('有 ' + d.dueKpCount + ' 个知识点到了复习时间，别一次全铺开：先挑 5 个最久没看的复习，明天再补剩下的。');
    } else if (d.dueKpCount > 0) {
      tips.push('有 ' + d.dueKpCount + ' 个知识点到了复习时间' +
        (d.dueWrongs ? '，另有 ' + d.dueWrongs + ' 道错题待回看' : '') +
        '。今天用 15 分钟过一遍，比拖到明天补一小时省力得多。');
    } else if (d.practicedCount > 0) {
      tips.push('目前没有到期复习，节奏很稳。可以往前推进一小节新内容，同时保持每天 5 题的复习量。');
    }

    /* 5) 练习量趋势 */
    if (d.last7 === 0 && d.prev7 > 0) {
      tips.push('这周还没开始练，先做 5 道小题热热身就好；连续性比一次做很多更重要。');
    } else if (d.last7 === 0 && d.totalAttempts > 0 && d.prev7 === 0) {
      tips.push('已经有一阵子没练了，别急着补进度，今天先做 5 道最简单的题找找手感。');
    } else if (d.prev7 > 0 && d.last7 > d.prev7) {
      tips.push('最近 7 天练了 ' + d.last7 + ' 题，比前一周多 ' +
        pct((d.last7 - d.prev7) / d.prev7) + '，手感正在回来，保持这个节奏。');
    } else if (d.prev7 > 0 && d.last7 < d.prev7) {
      tips.push('最近 7 天 ' + d.last7 + ' 题，比前一周少 ' +
        pct((d.prev7 - d.last7) / d.prev7) + '。用「每天 5 题」的小目标把节奏捡回来就好。');
    } else if (d.prev7 > 0 && d.last7 === d.prev7) {
      tips.push('最近 7 天保持 ' + d.last7 + ' 题，前一周也是同样的量，节奏很稳。可以不打破它，只把其中 5 题换成薄弱章节。');
    }

    /* 6) 信心区：状态不错时给一点正反馈 */
    if (d.strongestCourse && d.strongestCourse.acc >= 0.8 &&
        (!d.weakestCourse || d.strongestCourse.id !== d.weakestCourse.id) && tips.length < 3) {
      tips.push('《' + d.strongestCourse.title + '》当前正确率 ' + pct(d.strongestCourse.acc) +
        '，平均掌握度 ' + d.strongestCourse.avg.toFixed(1) +
        '/4，是你的信心区，复习时可以拿它热手。');
    }

    while (tips.length < 2) {
      tips.push(tips.length === 0
        ? '从课程里挑一个知识点，做一组 5 题；我会根据结果更新诊断。'
        : '每天完成 5–10 道小题，优先复习到期的知识点，连续性比一次做很多更重要。');
    }
    if (tips.length > 4) tips.length = 4;

    return { opening: opening, tips: tips, plainTips: tips.slice() };
  }

  /* ============================================================
     深入诊断（只发统计摘要）
     ============================================================ */
  function buildAiSummary(d) {
    return {
      date: d.todayKey,
      overview: {
        windowDays: 7,
        knowledgePoints: d.kps.length,
        mastered: d.masteredCount,
        attempts: d.weekAttempts,
        accuracy: d.weekAccuracy == null ? null : Math.round(d.weekAccuracy * 100) + '%',
        studyDays: d.weekStudyDays,
        previous7DaysAttempts: d.prev7,
        streakDays: d.streak,
        totalStudyDays: d.totalDays,
        openWrongs: d.openWrongs,
        killedWrongs: d.killedWrongs,
        topWrongReason: d.topReason ? d.topReason.reason + '（' + d.topReason.n + ' 道）' : null,
        cards: d.cards.length
      },
      due: { knowledgePoints: d.dueKpCount, wrongs: d.dueWrongs, cards: d.dueCards },
      recent7Days: d.days7.map(x => ({
        date: x.d,
        attempts: x.n,
        accuracy: x.acc == null ? null : Math.round(x.acc * 100) + '%'
      })),
      courses: d.courseRows.slice(0, 8).map(c => ({
        title: c.title,
        kps: c.total,
        mastered: c.mastered,
        attempts: c.att,
        accuracy: c.acc == null ? null : Math.round(c.acc * 100) + '%',
        avgLevel: Math.round(c.avg * 10) / 10
      })),
      weakPoints: d.weakTop.slice(0, 6).map(w => ({
        name: w.k.name,
        course: w.course ? w.course.title : '',
        accuracy: Math.round(w.acc * 100) + '%',
        attempts: w.attempts,
        level: LEVEL_NAME[clamp(w.lv, 0, 4)] || '',
        openWrongs: w.wrong
      })),
      badges: { achieved: d.badges.achieved, total: d.badges.total }
    };
  }

  function normalizeAi(raw) {
    const data = raw || {};
    const headline = String(data.headline || data.summary || '').slice(0, 300);
    let findings = Array.isArray(data.findings) ? data.findings : [];
    findings = findings.map(f => {
      if (typeof f === 'string') return f;
      if (f && typeof f === 'object') return f.text || f.title || f.detail || f.finding || '';
      return '';
    }).map(s => String(s || '').trim()).filter(Boolean).slice(0, 6);
    let plan = Array.isArray(data.plan) ? data.plan : [];
    plan = plan.map((p, i) => {
      if (typeof p === 'string') return { title: p.slice(0, 80), detail: '', minutes: 0 };
      if (!p || typeof p !== 'object') return null;
      return {
        title: String(p.title || p.name || ('行动 ' + (i + 1))).slice(0, 80),
        detail: String(p.why || p.detail || p.action || p.desc || '').slice(0, 400),
        minutes: Math.max(0, Math.min(180, Number(p.minutes) || 0))
      };
    }).filter(Boolean).slice(0, 3);
    return { headline: headline, findings: findings, plan: plan };
  }

  function renderAiResult(out, result, localTips) {
    const plan = (result.plan || []).slice(0, 3);
    const fill = ['保持节奏', '补最弱的一处', '给错题一个小窗口'];
    while (plan.length < 3) {
      plan.push({
        title: fill[plan.length] || '今天做一小步',
        detail: localTips[plan.length] || '每天完成 5–10 道小题，优先复习到期的知识点。',
        minutes: 0
      });
    }
    let h = '<div class="ai-result">';
    if (result.headline) h += '<div class="ai-headline">' + tex.richSafe(result.headline) + '</div>';
    if (result.findings.length) {
      h += '<div class="ai-findings"><b>关键发现</b><ul>' +
        result.findings.map(f => '<li>' + tex.richSafe(f) + '</li>').join('') + '</ul></div>';
    }
    h += '<div class="ai-plan">' + plan.map((p, i) =>
      '<div class="ai-plan-item"><span class="ai-pn">行动 ' + (i + 1) + '</span>' +
      '<b>' + tex.richSafe(p.title) + '</b>' +
      (p.detail ? '<div class="ai-plan-detail">' + tex.richSafe(p.detail) + '</div>' : '') +
      (p.minutes ? '<span class="ai-min">约 ' + p.minutes + ' 分钟</span>' : '') +
      '</div>').join('') + '</div>';
    h += '<div class="ai-privacy">汐只看到统计摘要，没有看到题目原文与你的作答。</div>';
    h += '</div>';
    out.innerHTML = h;
    if (tex.fitFormulas) {
      try { tex.fitFormulas(out); } catch (e) { /* 公式缩放失败不影响文字 */ }
    }
  }

  /* ============================================================
     卡片：诊断 / 雷达 / 7 天趋势 / 薄弱点（#/profile 学情区复用）
     ============================================================ */
  function diagCard(d) {
    const diag = d.diagnosis;
    let aiAction = '';
    if (!d.empty && ai && ai.state) {
      const knownOff = ai.state.checkedAt && !ai.state.enabled;
      const offText = ai.state.available ? '未配置，先看本地建议' : '后端未连接，先看本地建议';
      aiAction =
        '<button type="button" class="hs-btn hs-btn-sm hs-btn-secondary diag-ai-btn no-print" id="ai-diag" title="' +
          (knownOff ? '伴学引擎暂不可用：点这里查看怎么开启' : '把统计摘要发给汐，补充三条可执行建议') + '">' +
          ui.icon('sparkles') + ' 让汐深入诊断</button>' +
        (knownOff ? '<span class="diag-ai-off">' + ui.icon('sparkles') + ' ' + esc(offText) + '</span>' : '');
    }
    const askCtx = [diag.opening].concat(diag.plainTips || []).join('\n').slice(0, 1400);

    return '<div class="card diag-card">' +
      '<div class="diag-head">' +
        ((d.profile && d.profile.avatar)
          ? '<img class="diag-ava" src="' + esc(d.profile.avatar) + '" alt="我的头像">'
          : '<span class="diag-ava diag-ava-fallback">' + (d.profile && d.profile.nickname ? esc(d.profile.nickname.slice(0, 1)) : ui.icon('user')) + '</span>') +
        '<div class="diag-title"><span class="diag-kicker">行动建议</span><b>你的学习状态诊断</b>' +
          '<span class="diag-note">由汐根据本机练习记录整理 · 不消耗模型额度</span></div>' +
        (aiAction ? '<div class="diag-action">' + aiAction + '</div>' : '') +
      '</div>' +
      '<p class="diag-open">' + tex.richSafe(diag.opening) + '</p>' +
      '<ol class="diag-list">' + diag.tips.map((t, i) =>
        '<li class="diag-item"><span class="diag-num">' + (i + 1) + '</span>' +
        '<span class="diag-text">' + tex.richSafe(t) + '</span></li>').join('') + '</ol>' +
      '<div class="diag-foot">' +
        '<button type="button" class="ask-btn" data-ask="1" data-ask-title="学习状态诊断" data-ask-context="' + esc(askCtx) + '">' +
          ui.icon('chat') + ' 问汐</button>' +
        '<span class="diag-hint">每天看一眼，挑一条先做，就够了。</span>' +
      '</div>' +
      '<div class="ai-diag-out" id="ai-diag-out" aria-live="polite"></div>' +
      '</div>';
  }

  function courseProgHtml(rows) {
    return rows.map(r =>
      '<a class="cp-row" href="#/course/' + encodeURIComponent(r.id) + '" title="打开课程：' + esc(r.title) + '">' +
        '<span class="cp-head">' +
          '<span class="cp-name" title="' + esc(r.title) + '">' + esc(r.title) + '</span>' +
          '<span class="cp-pct">' + (r.total ? Math.round(r.mastered / r.total * 100) : 0) + '%</span>' +
        '</span>' +
        ui.bar(r.total ? r.mastered / r.total * 100 : 0, 'thin') +
        '<span class="cp-meta">' +
          '<span>已掌握 ' + r.mastered + '/' + r.total + '</span>' +
          '<span>平均掌握度 ' + r.avg.toFixed(1) + '/4</span>' +
          '<span class="' + (r.dueN ? 'cp-due' : '') + '">到期 ' + r.dueN + '</span>' +
        '</span>' +
      '</a>').join('');
  }

  function radarCard(d) {
    if (!d.courseRows.length) return '';
    const rows = d.courseRows.slice(0, 6);
    const more = d.courseRows.length > 6
      ? '<div class="mini radar-note">雷达只显示知识点最多的 6 门；右边是全部课程的进度。</div>'
      : '';
    return '<div class="card radar-card">' +
      '<div class="card-top">' +
        '<div class="card-top-text"><span class="tag">知识雷达</span><h3>各课程平均掌握度</h3></div>' +
        '<span class="mini">悬停 / 点按轴看课程明细</span>' +
      '</div>' +
      '<div class="radar-layout">' +
        '<div class="chart-box radar-box" id="radar-box">' +
          '<canvas id="radar-cv" class="stats-canvas" role="img" aria-label="各课程平均掌握度雷达图"></canvas>' +
          '<div class="chart-tip" id="radar-tip"></div>' +
        '</div>' +
        '<div class="course-prog">' + courseProgHtml(d.courseRows) + '</div>' +
      '</div>' + more +
      '</div>';
  }

  function trendCard(d) {
    const total7 = d.days7.reduce((s, x) => s + x.n, 0);
    const correct7 = d.days7.reduce((s, x) => s + x.c, 0);
    const acc7 = total7 ? correct7 / total7 : null;
    return '<div class="card trend-card">' +
      '<div class="card-top">' +
        '<div class="card-top-text"><span class="tag blue">7 天趋势</span><h3>练习量与正确率</h3></div>' +
        '<div class="chart-legend"><span><i class="lg-bar"></i>练习量</span><span><i class="lg-line"></i>正确率</span></div>' +
      '</div>' +
      '<div class="chart-box trend-box" id="trend-box">' +
        '<canvas id="trend-cv" class="stats-canvas" role="img" aria-label="最近 7 天练习量柱状图与正确率折线"></canvas>' +
        '<div class="chart-tip" id="trend-tip"></div>' +
      '</div>' +
      '<div class="mini trend-sum">7 天合计 <b>' + fmtInt(total7) + '</b> 题 · 平均正确率 <b>' + (acc7 == null ? '—' : pct(acc7)) + '</b></div>' +
      '</div>';
  }

  function weakCard(d, opts) {
    const limit = Math.max(1, Math.min(8, Number(opts && opts.limit) || d.weakTop.length));
    const rows = d.weakTop.slice(0, limit);
    let body;
    if (!rows.length) {
      body = '<div class="weak-empty">' +
        '<span class="weak-empty-ico">' + ui.icon('award') + '</span>' +
        '<div><b>暂时没有明显薄弱点</b><div class="mini">已练过的知识点都挺稳。可以去我的课程挑战还没练过的章节，或者把到期的复习过一遍。</div></div>' +
        '</div>';
    } else {
      body = '<div class="weak-list">' + rows.map(w => {
        const tone = toneFor(w.acc);
        const course = w.course ? w.course.title : '';
        return '<div class="weak-row">' +
          '<div class="weak-main">' +
            '<a class="weak-title" href="#/kp/' + encodeURIComponent(w.k.id) + '">' + esc(w.k.name) + '</a>' +
            '<div class="weak-meta">' +
              (course ? '<span>' + esc(course) + '</span>' : '') +
              '<span class="dot m' + clamp(w.lv, 0, 4) + '"></span><span>' + esc(LEVEL_NAME[clamp(w.lv, 0, 4)] || '') + '</span>' +
            '</div>' +
          '</div>' +
          '<div class="weak-nums">' +
            '<span class="weak-acc ' + tone + '">' + pct(w.acc) + '</span>' +
            '<span>练 <b>' + w.attempts + '</b></span>' +
            '<span>错题 <b>' + w.wrong + '</b></span>' +
          '</div>' +
          '<a class="hs-btn hs-btn-sm hs-btn-secondary weak-btn" href="#/review?kp=' + encodeURIComponent(w.k.id) + '">' +
            ui.icon('refresh') + ' 去重做</a>' +
        '</div>';
      }).join('') + '</div>';
    }
    const more = d.weakCount > rows.length
      ? '<div class="mini weak-more">另有 ' + (d.weakCount - rows.length) + ' 个较弱知识点，可在课程页逐一查看。</div>'
      : '';
    return '<div class="card weak-card">' +
      '<div class="card-top">' +
        '<div class="card-top-text"><span class="tag warn">薄弱环节</span><h3>最该补的知识点</h3></div>' +
        '<span class="mini">按正确率升序 · 练习次数降序</span>' +
      '</div>' + body + more + '</div>';
  }

  /* ============================================================
     Canvas：课程掌握雷达
     ============================================================ */
  function mountRadar(box, canvas, tip, rows) {
    let hover = -1, pinned = -1, geo = null, raf = 0;

    const draw = () => {
      raf = 0;
      const fit = fitCanvas(canvas);
      if (!fit) return;
      const { ctx, w, h } = fit;
      const C = readColors();
      const n = rows.length;
      if (!n) return;
      const narrow = w < 480;
      const pad = narrow ? 58 : 54;
      const R = Math.max(30, Math.min(w, h) / 2 - pad);
      const cx = w / 2, cy = h / 2;
      const angle = i => -Math.PI / 2 + (Math.PI * 2 * i) / n;
      geo = { cx: cx, cy: cy, R: R, n: n, angle: angle };

      /* 网格环：3 轴以上画多边形；1–2 门课时退化成同心圆，避免看不出网格 */
      ctx.lineWidth = 1;
      for (let ring = 1; ring <= 4; ring++) {
        const rr = (R * ring) / 4;
        ctx.beginPath();
        if (n >= 3) {
          for (let i = 0; i < n; i++) {
            const a = angle(i);
            const x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr;
            if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
          }
          ctx.closePath();
        } else {
          ctx.arc(cx, cy, rr, 0, Math.PI * 2);
        }
        ctx.strokeStyle = ring === 4 ? C.lineStrong : C.line;
        ctx.stroke();
      }

      const active = pinned >= 0 ? pinned : hover;

      /* 辐条 */
      for (let i = 0; i < n; i++) {
        const a = angle(i);
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R);
        ctx.strokeStyle = i === active ? C.math : C.line;
        ctx.lineWidth = i === active ? 2 : 1;
        ctx.stroke();
      }

      /* 数据多边形 */
      const pts = rows.map((row, i) => {
        const a = angle(i);
        const v = clamp((row.avg || 0) / 4, 0.02, 1);
        return { x: cx + Math.cos(a) * R * v, y: cy + Math.sin(a) * R * v };
      });
      if (n >= 3) {
        ctx.beginPath();
        pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
        ctx.closePath();
        ctx.globalAlpha = 0.14;
        ctx.fillStyle = C.note;
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      ctx.beginPath();
      pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      if (n >= 3) ctx.closePath();
      ctx.strokeStyle = C.note;
      ctx.lineWidth = 2;
      ctx.stroke();
      pts.forEach((p, i) => {
        ctx.beginPath();
        ctx.arc(p.x, p.y, i === active ? 4.6 : 3, 0, Math.PI * 2);
        ctx.fillStyle = i === active ? C.gold : C.note;
        ctx.fill();
        if (i === active) {
          ctx.strokeStyle = C.card;
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
      });

      /* 轴标签 */
      const maxChars = narrow ? (w < 360 ? 4 : 5) : 8;
      rows.forEach((row, i) => {
        const a = angle(i);
        const cos = Math.cos(a);
        let lx = cx + cos * (R + 17);
        const ly = cy + Math.sin(a) * (R + 17);
        let align = 'center';
        if (Math.abs(cos) > 0.35) align = cos > 0 ? 'left' : 'right';
        const label = shortText(row.title, maxChars);
        ctx.textAlign = align;
        ctx.textBaseline = 'middle';
        ctx.font = '700 13px MiSans, "PingFang SC", "Microsoft YaHei", sans-serif';
        /* 两侧标签可能顶到画布边缘：按实测宽度收回，避免被裁掉 */
        const tw = ctx.measureText(label).width;
        if (align === 'left' && lx + tw > w - 2) lx = w - 2 - tw;
        if (align === 'right' && lx - tw < 2) lx = 2 + tw;
        ctx.fillStyle = i === active ? C.brand : C.ink;
        ctx.fillText(label, lx, ly - 8);
        ctx.font = '600 13px MiSans, "PingFang SC", "Microsoft YaHei", sans-serif';
        ctx.fillStyle = C.sub;
        ctx.fillText(row.avg.toFixed(1) + ' / 4', lx, ly + 9);
      });
    };

    const schedule = () => {
      if (raf) return;
      raf = requestAnimationFrame(draw);
    };

    const pick = (clientX, clientY) => {
      if (!geo) return -1;
      const r = canvas.getBoundingClientRect();
      const dx = clientX - r.left - geo.cx;
      const dy = clientY - r.top - geo.cy;
      const dist = Math.hypot(dx, dy);
      if (dist < geo.R * 0.18 || dist > geo.R * 1.55) return -1;
      const a = Math.atan2(dy, dx);
      let best = -1, bestD = Math.PI;
      for (let i = 0; i < geo.n; i++) {
        const diff = angleDiff(a, geo.angle(i));
        if (diff < bestD) { bestD = diff; best = i; }
      }
      return bestD <= Math.PI / Math.max(1, geo.n) ? best : -1;
    };

    const show = (i, clientX, clientY) => {
      const row = rows[i];
      if (!row) return;
      const br = box.getBoundingClientRect();
      placeTip(tip, box,
        '<b>' + esc(row.title) + '</b><span>平均掌握度 ' + row.avg.toFixed(1) + ' / 4 · 已较熟练 ' +
        row.mastered + ' / ' + row.total + '</span>',
        clientX - br.left, clientY - br.top);
    };

    const onMove = e => {
      if (e.pointerType === 'touch') return;
      const i = pick(e.clientX, e.clientY);
      if (i !== hover) { hover = i; schedule(); }
      if (i < 0) {
        if (pinned < 0) hideTip(tip);
        return;
      }
      if (pinned < 0) show(i, e.clientX, e.clientY);
    };
    const onClick = e => {
      const i = pick(e.clientX, e.clientY);
      if (i < 0) {
        pinned = -1; hover = -1; hideTip(tip); schedule();
        return;
      }
      pinned = pinned === i ? -1 : i;
      hover = pinned >= 0 ? i : -1;
      if (pinned >= 0) show(i, e.clientX, e.clientY); else hideTip(tip);
      schedule();
    };
    const onLeave = () => {
      if (pinned < 0) { hover = -1; hideTip(tip); schedule(); }
    };
    const onDocClick = e => {
      if (box.contains(e.target)) return;
      if (pinned >= 0 || hover >= 0) {
        pinned = -1; hover = -1; hideTip(tip); schedule();
      }
    };

    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('click', onClick);
    canvas.addEventListener('pointerleave', onLeave);
    document.addEventListener('click', onDocClick);
    const stop = watchBox(box, schedule);

    return () => {
      if (raf) cancelAnimationFrame(raf);
      stop();
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('click', onClick);
      canvas.removeEventListener('pointerleave', onLeave);
      document.removeEventListener('click', onDocClick);
    };
  }

  /* ============================================================
     Canvas：7 天练习量 + 正确率
     ============================================================ */
  function mountTrend(box, canvas, tip, days) {
    let hover = -1, pinned = -1, layout = null, raf = 0;

    const draw = () => {
      raf = 0;
      const fit = fitCanvas(canvas);
      if (!fit) return;
      const { ctx, w, h } = fit;
      if (w < 80 || h < 80) return;
      const C = readColors();
      const compact = w < 560;
      const padL = compact ? 40 : 46;
      const padR = compact ? 44 : 50;
      const padT = 16;
      const padB = 26;
      const plotW = Math.max(20, w - padL - padR);
      const plotH = Math.max(20, h - padT - padB);
      const baseY = padT + plotH;
      const maxN = Math.max(1, ...days.map(x => x.n));
      const scale = niceScale(maxN);
      const max = scale.max;
      const step = scale.step;
      const gap = plotW / days.length;
      const bw = Math.max(4, Math.min(26, gap * 0.58));
      layout = { padL: padL, padR: padR, padT: padT, plotW: plotW, plotH: plotH, gap: gap, max: max, bw: bw, baseY: baseY };

      ctx.font = '600 13px MiSans, "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.lineWidth = 1;

      /* 横向网格 + 左轴题量 */
      let guard = 0;
      for (let v = 0; v <= max + 1e-9 && guard < 9; v += step, guard++) {
        const y = baseY - plotH * (v / max);
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(padL + plotW, y);
        ctx.strokeStyle = v === 0 ? C.lineStrong : C.line;
        ctx.stroke();
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = C.sub;
        ctx.fillText(String(Math.round(v)), padL - 6, y);
      }
      /* 右轴正确率 */
      ctx.textAlign = 'left';
      [0, 0.5, 1].forEach(f => {
        const y = baseY - plotH * f;
        ctx.fillStyle = C.sub;
        ctx.fillText(Math.round(f * 100) + '%', padL + plotW + 6, y);
      });

      const active = pinned >= 0 ? pinned : hover;

      /* 柱状 */
      days.forEach((day, i) => {
        const x = padL + gap * i + (gap - bw) / 2;
        const bh = day.n ? Math.max(3, plotH * (day.n / max)) : 0;
        if (day.n) {
          const grad = ctx.createLinearGradient(0, baseY - bh, 0, baseY);
          grad.addColorStop(0, C.brand);
          grad.addColorStop(1, C.ice);
          ctx.fillStyle = i === active ? C.note : grad;
          roundRect(ctx, x, baseY - bh, bw, bh, Math.min(5, bw / 2));
          ctx.fill();
        } else {
          ctx.fillStyle = C.line;
          roundRect(ctx, x, baseY - 2, bw, 2, 1);
          ctx.fill();
        }
      });

      /* 悬停竖线 */
      if (active >= 0) {
        const gx = padL + gap * active + gap / 2;
        ctx.save();
        ctx.setLineDash([3, 4]);
        ctx.strokeStyle = C.gold;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(gx, padT);
        ctx.lineTo(gx, baseY);
        ctx.stroke();
        ctx.restore();
      }

      /* 正确率折线 */
      let started = false;
      ctx.beginPath();
      days.forEach((day, i) => {
        if (day.acc == null) { started = false; return; }
        const x = padL + gap * i + gap / 2;
        const y = baseY - plotH * day.acc;
        if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = C.ok;
      ctx.lineWidth = 2;
      ctx.lineJoin = 'round';
      ctx.stroke();
      days.forEach((day, i) => {
        if (day.acc == null) return;
        const x = padL + gap * i + gap / 2;
        const y = baseY - plotH * day.acc;
        ctx.beginPath();
        ctx.arc(x, y, 2.7, 0, Math.PI * 2);
        ctx.fillStyle = C.card;
        ctx.fill();
        ctx.strokeStyle = C.ok;
        ctx.lineWidth = 2;
        ctx.stroke();
      });

      /* 全部为 0 时给一句说明，避免看起来像坏图 */
      if (!days.some(x => x.n)) {
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = C.sub;
        ctx.font = '600 13px MiSans, "PingFang SC", "Microsoft YaHei", sans-serif';
        ctx.fillText('最近 7 天还没有练习记录', padL + plotW / 2, padT + plotH / 2);
      }

      /* 日期刻度：空间不够时隔几个显示，保证 13px 不重叠 */
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = C.sub;
      ctx.font = '600 13px MiSans, "PingFang SC", "Microsoft YaHei", sans-serif';
      const labelStep = Math.max(1, Math.ceil(34 / Math.max(1, gap)));
      const lastIdx = days.length - 1;
      const lastX = padL + gap * lastIdx + gap / 2;
      days.forEach((day, i) => {
        if (i !== lastIdx && (i % labelStep !== 0 || Math.abs(padL + gap * i + gap / 2 - lastX) < 32)) return;
        ctx.fillText(fmtMD(day.d), padL + gap * i + gap / 2, h - 8);
      });
    };

    const schedule = () => {
      if (raf) return;
      raf = requestAnimationFrame(draw);
    };

    const pick = clientX => {
      if (!layout) return -1;
      const r = canvas.getBoundingClientRect();
      const x = clientX - r.left;
      if (x < layout.padL - 4 || x > layout.padL + layout.plotW + 4) return -1;
      return clamp(Math.floor((x - layout.padL) / layout.gap), 0, days.length - 1);
    };

    const show = i => {
      const day = days[i];
      if (!day || !layout) return;
      const x = layout.padL + layout.gap * i + layout.gap / 2;
      const y = layout.padT + layout.plotH * (1 - day.n / layout.max);
      placeTip(tip, box,
        '<b>' + esc(fmtDateCn(day.d)) + '</b><span>' + day.n + ' 题 · 正确率 ' +
        (day.acc == null ? '—' : Math.round(day.acc * 100) + '%') + '</span>', x, y);
    };

    const onMove = e => {
      if (e.pointerType === 'touch') return;
      const i = pick(e.clientX);
      if (i !== hover) { hover = i; schedule(); }
      if (i < 0) {
        if (pinned < 0) hideTip(tip);
        return;
      }
      if (pinned < 0) show(i);
    };
    const onClick = e => {
      const i = pick(e.clientX);
      if (i < 0) {
        pinned = -1; hover = -1; hideTip(tip); schedule();
        return;
      }
      pinned = pinned === i ? -1 : i;
      hover = pinned >= 0 ? i : -1;
      if (pinned >= 0) show(i); else hideTip(tip);
      schedule();
    };
    const onLeave = () => {
      if (pinned < 0) { hover = -1; hideTip(tip); schedule(); }
    };
    const onDocClick = e => {
      if (box.contains(e.target)) return;
      if (pinned >= 0 || hover >= 0) {
        pinned = -1; hover = -1; hideTip(tip); schedule();
      }
    };

    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('click', onClick);
    canvas.addEventListener('pointerleave', onLeave);
    document.addEventListener('click', onDocClick);
    const stop = watchBox(box, schedule);

    return () => {
      if (raf) cancelAnimationFrame(raf);
      stop();
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('click', onClick);
      canvas.removeEventListener('pointerleave', onLeave);
      document.removeEventListener('click', onDocClick);
    };
  }

  /* ============================================================
     交互接线
     ============================================================ */
  function cleanupCharts() {
    if (state.cleanup) {
      try { state.cleanup(); } catch (e) { /* 清理失败不影响新页面 */ }
      state.cleanup = null;
    }
  }

  function wireExport(d) {
    const btn = document.getElementById('export-report');
    if (!btn) return;
    btn.onclick = () => {
      try {
        const report = {
          app: '星汐学园',
          kind: '学情报告',
          date: d.todayKey,
          generatedAt: new Date().toISOString(),
          overview: {
            windowDays: 7,
            knowledgePoints: d.kps.length,
            mastered: d.masteredCount,
            attempts: d.weekAttempts,
            accuracy: d.weekAccuracy == null ? null : Math.round(d.weekAccuracy * 100),
            studyDays: d.weekStudyDays,
            previous7DaysAttempts: d.prev7,
            streakDays: d.streak,
            totalStudyDays: d.totalDays,
            openWrongs: d.openWrongs,
            killedWrongs: d.killedWrongs,
            topWrongReason: d.topReason ? d.topReason.reason + '（' + d.topReason.n + ' 道）' : null,
            cards: d.cards.length
          },
          diagnosis: { opening: d.diagnosis.opening, tips: d.diagnosis.plainTips },
          due: { knowledgePoints: d.dueKpCount, wrongs: d.dueWrongs, cards: d.dueCards },
          courses: d.courseRows.map(c => ({
            title: c.title, kps: c.total, mastered: c.mastered, attempts: c.att,
            accuracy: c.acc == null ? null : Math.round(c.acc * 100),
            avgLevel: Math.round(c.avg * 10) / 10, due: c.dueN
          })),
          weakPoints: d.weakTop.map(w => ({
            name: w.k.name, course: w.course ? w.course.title : '',
            accuracy: Math.round(w.acc * 100), attempts: w.attempts,
            level: LEVEL_NAME[clamp(w.lv, 0, 4)] || '', openWrongs: w.wrong
          })),
          last7Days: d.days7.map(x => ({
            date: x.d, attempts: x.n,
            accuracy: x.acc == null ? null : Math.round(x.acc * 100)
          })),
          badges: {
            achieved: d.badges.achieved,
            total: d.badges.total,
            unlocked: ((d.badges && d.badges.list) || []).filter(b => b.ok).map(b => b.name)
          }
        };
        MLS.util.download(
          new Blob([JSON.stringify(report, null, 2)], { type: 'application/json;charset=utf-8' }),
          '星汐学园-学情报告-' + d.todayKey + '.json'
        );
        ui.toast('学情报告已导出', 'ok');
      } catch (e) {
        ui.toast('导出失败：' + (e.message || e), 'bad');
      }
    };
  }

  function wireAi(d) {
    const btn = document.getElementById('ai-diag');
    const out = document.getElementById('ai-diag-out');
    if (!btn || !out || !ai || !ai.state) return;

    const summary = buildAiSummary(d);
    const cacheKey = 'stats:diag:' + d.todayKey + ':' + hashStr(JSON.stringify(summary));
    const system = '你是星汐学园的 学习状态助教。语气自然、专业、具体、可执行，不打击人，也不说空话。' +
      '不要进行角色扮演，也不要使用亲属式称呼，直接称「你」。' +
      '只根据给定的统计数据诊断，绝不编造不存在的记录。用中文回答。';
    const user = '这是学生本机聚合的学习统计（不含题目原文与作答内容）：\n' +
      JSON.stringify(summary, null, 2) +
      '\n\n请给出：一句话现状、3 条关键发现、3 条今天或明天就能执行的建议。';
    const schemaHint = '{ "headline": "一句话总结现状", "findings": ["发现1", "发现2", "发现3"], ' +
      '"plan": [{ "title": "建议标题", "why": "为什么这样建议", "action": "具体怎么做", "minutes": 15 }] }';

    btn.onclick = async () => {
      if (btn.disabled || btn.dataset.busy === '1') return;
      btn.dataset.busy = '1';
      /* 页面可能比 ai.probe() 先渲染：点按钮时再确认一次，不把可用功能藏起来 */
      if (!ai.state.enabled) {
        try { await ai.probe(); } catch (e) { /* probe 内部已吞掉错误 */ }
        if (!ai.state.enabled) {
          delete btn.dataset.busy;
          ui.noticeBox(ai.state.available
            ? '伴学引擎还没配置：去「设置 →伴学引擎」填入自己的 Key，或在 server/.env 配一个公共 Key。'
            : '后端没启动：在项目根目录运行 node server/index.js，再回来试。');
          return;
        }
      }
      if (!btn.isConnected || !out.isConnected) { delete btn.dataset.busy; return; }
      const offHint = btn.parentNode && btn.parentNode.querySelector('.diag-ai-off');
      if (offHint) offHint.remove();
      btn.title = '把统计摘要发给汐，补充三条行动建议';
      const label = btn.innerHTML;
      btn.disabled = true;
      btn.innerHTML = ui.icon('sparkles') + ' 诊断中…';
      out.innerHTML = '<div class="ai-loading"><span class="dot-pulse"></span><span>汐 · 伴学笔记正在整理你的练习记录…</span></div>';
      try {
        const data = await ai.cached(cacheKey, () => ai.json({ system: system, user: user, schemaHint: schemaHint }));
        const result = normalizeAi(data);
        if (!result.headline && !result.findings.length && !result.plan.length) {
          /* 坏结果不留在缓存里，下一次点击还能重新请求 */
          try { await ai.dropCache(cacheKey); } catch (err) { /* ignore */ }
          throw new Error('这次没有返回可用内容');
        }
        if (!out.isConnected) return;
        renderAiResult(out, result, d.diagnosis.plainTips || []);
        ui.toast('诊断好了，挑一条先做吧', 'ok');
      } catch (e) {
        if (!out.isConnected) return;
        out.innerHTML = '<div class="ai-fail">' + ui.icon('cloud') +
          '<span>汐这次没接通（' + esc(e.message || '网络异常') +
          '）。上面的本地诊断依然有效，可以先按它来。</span></div>';
      } finally {
        delete btn.dataset.busy;
        if (btn.isConnected) {
          btn.disabled = false;
          btn.innerHTML = label;
        }
      }
    };
  }

  function wireBadges(d) {
    const list = (d.badges && d.badges.list) || [];
    document.querySelectorAll('.badge-tile[data-badge-id]').forEach(tile => {
      tile.addEventListener('click', () => {
        const id = tile.getAttribute('data-badge-id');
        const b = list.find(x => x.id === id);
        if (!b) return;
        ui.noticeBox(
          '<span class="badge-pop-ico' + (b.ok ? ' on' : '') + '">' + ui.icon(b.icon || 'award') + '</span>' +
          '<b>' + esc(b.name) + '</b><br>' +
          '<span class="mini">' + esc(b.desc || '') + '</span><br>' +
          '<span class="badge-pop-state' + (b.ok ? ' on' : '') + '">' + (b.ok ? '已解锁' : '还没解锁，继续练习就能点亮') + '</span>'
        );
      });
    });
  }

  /* ============================================================
     图表与交互挂载（#/stats 与 #/profile 共用）
     ============================================================ */
  function mountSections(d, opts) {
    if (!d) return () => {};
    const pageName = (opts && opts.page) || 'stats';
    cleanupCharts();
    wireExport(d);
    wireAi(d);
    wireBadges(d);

    const stops = [];
    const radarBox = document.getElementById('radar-box');
    const radarCv = document.getElementById('radar-cv');
    const radarTip = document.getElementById('radar-tip');
    if (radarBox && radarCv && d.courseRows.length) {
      stops.push(mountRadar(
        radarBox, radarCv, radarTip,
        d.courseRows.slice(0, 6).map(c => ({
          title: c.title, avg: c.avg, mastered: c.mastered, total: c.total
        }))
      ));
    }

    const trendBox = document.getElementById('trend-box');
    const trendCv = document.getElementById('trend-cv');
    const trendTip = document.getElementById('trend-tip');
    if (trendBox && trendCv) {
      stops.push(mountTrend(trendBox, trendCv, trendTip, d.days7));
    }

    /* 离开当前页时及时断开监听，避免 ResizeObserver / document 监听一直挂着重绘 */
    const onHash = () => {
      if (MLS.app && MLS.app.route && MLS.app.route().name !== pageName) cleanupCharts();
    };
    window.addEventListener('hashchange', onHash);

    state.cleanup = () => {
      window.removeEventListener('hashchange', onHash);
      stops.forEach(fn => { try { fn(); } catch (e) { /* ignore */ } });
    };
    return state.cleanup;
  }

  /* 学情数据与卡片给「学园手账」复用；#/stats 不再渲染独立页面。 */
  MLS.statsKit = {
    gather: gather,
    diagCard: diagCard,
    radarCard: radarCard,
    trendCard: trendCard,
    weakCard: weakCard,
    mount: mountSections,
    cleanup: cleanupCharts,
    format: { fmtInt: fmtInt, pct: pct, fmtDateCn: fmtDateCn, levelName: lv => LEVEL_NAME[clamp(lv, 0, 4)] || '' }
  };

  /* ============================================================
     页面入口：#/stats 已合并进「学园手账」的学情区。
     旧地址保留为一次轻量跳转，避免书签/导航出现空白或重复页。
     ============================================================ */
  window.Pages = window.Pages || {};

  window.Pages.stats = async function () {
    cleanupCharts();
    renderToken++;
    return '<div class="st-redirect" role="status" aria-live="polite">' +
      '<span class="st-redirect-ico">' + ui.icon('chart') + '</span>' +
      '<div class="st-redirect-body"><b>学情已并入学园手账</b>' +
        '<p class="mini">正在打开你的学习数据与薄弱点…</p></div>' +
      '<a class="hs-btn hs-btn-md hs-btn-secondary" href="#/profile?to=stats">没跳转？点这里</a>' +
    '</div>';
  };

  window.Pages.stats.mounted = function () {
    const target = '#/profile?to=stats';
    if (location.hash !== target) location.replace(target);
  };
})();
