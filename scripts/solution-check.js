// scripts/solution-check.js —— 分步解析（solution）覆盖率与质量检查
//
// 用法：
//   node scripts/solution-check.js            看覆盖率 + 结构问题（缺解析只算"待办"）
//   node scripts/solution-check.js --strict   只要有题没分步解析就返回非 0（交付前用）
//   node scripts/solution-check.js --list     列出还没写的题号，按小节分组
//
// 检查项：
//   1. 结构：steps ≥ 3，每一步都有 do 和 why
//   2. 质量：why 太短（< 8 字）、do 是"算一下/看情况"这类空话、整题没有任何算式
//   3. 红线：禁词（易得 / 显然 / 同理可证 / 显而易见 / 不难看出）、ASCII 双引号
//   4. 公式：solution 里出现的 LaTeX 能被 KaTeX 渲染
const fs = require('fs');
const path = require('path');
const katex = require(path.join(__dirname, '..', 'site', 'katex', 'katex.js'));

const ROOT = path.join(__dirname, '..', 'data');
const STRICT = process.argv.includes('--strict');
const LIST = process.argv.includes('--list');
const BAN = ['易得', '显然', '同理可证', '显而易见', '不难看出'];
const VAGUE = /^(算一下|看情况|按公式|代入|化简|整理|计算|求解|继续|同理)$/;

let total = 0, covered = 0, varTotal = 0, varCovered = 0;
const missing = {};   // secId → [exId]
const errs = [];

function hasBan(s) { return BAN.find(w => String(s || '').indexOf(w) >= 0); }
function checkTex(where, s) {
  if (!s || typeof s !== 'string') return;
  // 允许 {{参数}} 占位：先替换成 1 再渲染
  const t = s.replace(/\{\{\s*[A-Za-z_]\w*\s*\}\}/g, '1');
  try { katex.renderToString(t, { displayMode: true, throwOnError: true }); }
  catch (e) { errs.push(where + ' 公式渲染失败：' + String(e.message).split('\n')[0]); }
}
function checkRich(where, s) {
  if (!s) return;
  const re = /\$\$([^$]+)\$\$|\$([^$\n]+)\$/g; let m;
  while ((m = re.exec(String(s)))) checkTex(where + ' 行内公式', m[1] || m[2]);
}

function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { walk(p); continue; }
    if (!e.name.endsWith('.json') || e.name === 'books.json' || e.name.indexOf('mock-rules') >= 0) continue;
    let j; try { j = JSON.parse(fs.readFileSync(p, 'utf8')); } catch (err) { continue; }
    if (!j.sectionNo) continue;
    const rel = p.replace(ROOT, 'data');
    const lists = [
      { key: 'exercises', list: (j.exercises && j.exercises.list) || [] },
      { key: 'extraPractice', list: (j.extraPractice && j.extraPractice.list) || [] }
    ];
    lists.forEach(L => L.list.forEach(ex => {
      total++;
      const isVar = !!(ex.variants && ex.variants.answerExpr);
      if (isVar) varTotal++;
      const sol = ex.solution;
      if (!sol || !Array.isArray(sol.steps) || !sol.steps.length) {
        (missing[j.id] = missing[j.id] || []).push(ex.id);
        return;
      }
      covered++; if (isVar) varCovered++;
      const where0 = rel + ' :: ' + j.id + '/' + ex.id;
      if (sol.steps.length < 3) errs.push(where0 + ' 只有 ' + sol.steps.length + ' 步（要求 ≥3）');
      let anyMath = false;
      sol.steps.forEach((st, i) => {
        const w = where0 + ' 第' + (i + 1) + '步';
        if (!st.do || !String(st.do).trim()) errs.push(w + ' 缺少 do');
        if (!st.why || String(st.why).trim().length < 8) errs.push(w + ' 的 why 缺失或太短');
        if (st.do && VAGUE.test(String(st.do).trim())) errs.push(w + ' 的 do 太空泛："' + st.do + '"');
        if (st.math) { anyMath = true; checkTex(w, st.math); }
        [st.do, st.why].forEach(t => {
          const b = hasBan(t); if (b) errs.push(w + ' 出现禁词「' + b + '」');
          if (/"/.test(String(t || ''))) errs.push(w + ' 出现 ASCII 双引号（请用中文引号）');
          checkRich(w, t);
        });
      });
      if (!anyMath) errs.push(where0 + ' 整道题没有一个算式（math 全空）');
      if (sol.read) {
        const b = hasBan(sol.read); if (b) errs.push(where0 + ' read 出现禁词「' + b + '」');
        checkRich(where0 + ' read', sol.read);
      }
      if (sol.check) checkRich(where0 + ' check', sol.check);
      if (sol.answer) checkRich(where0 + ' answer', sol.answer);
    }));
  }
}
walk(ROOT);

const secIds = Object.keys(missing);
const missingN = secIds.reduce((s, k) => s + missing[k].length, 0);
const pct = n => total ? (n / total * 100).toFixed(1) + '%' : '0%';

console.log('题目总数 ' + total + '（含额外练习）｜已有分步解析 ' + covered + '（' + pct(covered) + '）｜待写 ' + missingN);
console.log('其中变式题 ' + varTotal + ' 道，已有解析 ' + varCovered + ' 道');
if (LIST && missingN) {
  console.log('\n还没写的小节（' + secIds.length + ' 个）：');
  secIds.sort().forEach(id => console.log('  ' + id + '  ' + missing[id].join(' ')));
}
console.log('\n结构/质量问题 ' + errs.length + ' 条');
errs.slice(0, 80).forEach(e => console.log('  ❌ ' + e));
if (errs.length > 80) console.log('  …还有 ' + (errs.length - 80) + ' 条');

if (errs.length) process.exitCode = 1;
else if (STRICT && missingN) { console.log('\n--strict：还有 ' + missingN + ' 道题没写分步解析。'); process.exitCode = 2; }
else if (!missingN) console.log('\n✅ 全库所有题目都有分步解析。');
