// scripts/test-builtin.js —— 校验 build.js 生成的 site/builtin.js
// 用法：node scripts/test-builtin.js   （先跑 node build.js）
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const katex = require(path.join(__dirname, '..', 'site', 'katex', 'katex.js'));

const FILE = path.join(__dirname, '..', 'site', 'builtin.js');
const SAMPLE_LIMIT = 200;
const problems = [];

function fail(msg) { problems.push(msg); }
function assert(cond, msg) { if (!cond) fail(msg); }
function isText(v) { return typeof v === 'string' && v.trim() !== ''; }

/* ---------- 读取 ---------- */
if (!fs.existsSync(FILE)) {
  console.error('[FAIL] 找不到 ' + FILE + '，请先运行 node build.js');
  process.exit(1);
}
const code = fs.readFileSync(FILE, 'utf8');
const sandbox = { window: {} };
try {
  vm.runInNewContext(code, sandbox, { filename: 'site/builtin.js' });
} catch (e) {
  console.error('[FAIL] site/builtin.js 执行失败：' + e.message);
  process.exit(1);
}
const BUILTIN = sandbox.window.__BUILTIN__;
assert(BUILTIN && typeof BUILTIN === 'object', 'window.__BUILTIN__ 不存在');
if (!BUILTIN) { report(); process.exit(1); }

const courses = Array.isArray(BUILTIN.courses) ? BUILTIN.courses : [];
const kps = Array.isArray(BUILTIN.kps) ? BUILTIN.kps : [];

/* ---------- 基本断言 ---------- */
assert(courses.length === 4, 'courses 应为 4 个，实际 ' + courses.length);
assert(kps.length === 115, 'kps 应为 115 个，实际 ' + kps.length);

const ids = new Set();
const dup = [];
kps.forEach(kp => {
  if (ids.has(kp.id)) dup.push(kp.id);
  ids.add(kp.id);
});
assert(dup.length === 0, 'kp.id 有重复：' + dup.slice(0, 5).join(', '));

const missing = {
  name: 0, summary: 0, oneLine: 0, why: 0, pages: 0,
  intuition: 0, standard: 0, rigor: 0, tips: 0, pitfalls: 0,
  examples: 0, exampleSteps: 0, questions: 0, questionExplain: 0, questionSteps: 0
};
let exampleCount = 0, questionCount = 0;

kps.forEach(kp => {
  if (!isText(kp.name)) missing.name++;
  if (!isText(kp.summary)) missing.summary++;
  const c = kp.content || {};
  if (!isText(c.oneLine)) missing.oneLine++;
  if (!isText(c.why)) missing.why++;
  if (!Array.isArray(kp.pages) || kp.pages.length === 0) missing.pages++;
  if (!Array.isArray(c.intuition) || c.intuition.length === 0) missing.intuition++;
  if (!Array.isArray(c.standard) || c.standard.length === 0) missing.standard++;
  if (!Array.isArray(c.rigor) || c.rigor.length === 0) missing.rigor++;
  if (!Array.isArray(c.tips) || c.tips.length === 0) missing.tips++;
  if (!Array.isArray(c.pitfalls) || c.pitfalls.length === 0) missing.pitfalls++;

  const exs = Array.isArray(c.examples) ? c.examples : [];
  if (!exs.length) missing.examples++;
  exs.forEach(ex => {
    exampleCount++;
    if (!Array.isArray(ex.steps) || ex.steps.length === 0) missing.exampleSteps++;
  });

  const qs = Array.isArray(kp.questions) ? kp.questions : [];
  if (!qs.length) missing.questions++;
  qs.forEach(q => {
    questionCount++;
    if (!isText(q.explain)) missing.questionExplain++;
    if (!Array.isArray(q.steps) || q.steps.length === 0) missing.questionSteps++;
  });
});

assert(missing.name === 0, '有 ' + missing.name + ' 个 kp 缺少 name');
assert(missing.summary === 0, '有 ' + missing.summary + ' 个 kp 缺少 summary');
assert(missing.oneLine === 0, '有 ' + missing.oneLine + ' 个 kp 缺少 content.oneLine');

const stdKps = kps.length - missing.standard;
const exKps = kps.length - missing.examples;
const qKps = kps.length - missing.questions;
assert(stdKps >= 100, '有 standard 块的 kp 应 >= 100，实际 ' + stdKps);
assert(exKps >= 60, '有 examples 的 kp 应 >= 60，实际 ' + exKps);
assert(qKps >= 100, '有 questions 的 kp 应 >= 100，实际 ' + qKps);

/* ---------- 课程统计 ---------- */
const byCourse = {};
kps.forEach(kp => { byCourse[kp.courseId] = (byCourse[kp.courseId] || 0) + 1; });
courses.forEach(c => {
  assert(c.kind === 'builtin', c.id + ' 的 kind 应为 builtin');
  assert(typeof c.kpCount === 'number', c.id + ' 缺少 kpCount');
  assert(c.kpCount === (byCourse[c.id] || 0),
    c.id + ' kpCount=' + c.kpCount + ' 与实际 ' + (byCourse[c.id] || 0) + ' 不一致');
});

/* ---------- KaTeX 渲染检查 ---------- */
// 收集所有可能含 $…$ 的富文本字段（裸 LaTeX 字段单独收集）
const richTexts = [];
const bareLatex = [];
function rich(s) { if (typeof s === 'string' && s.indexOf('$') >= 0) richTexts.push(s); }
function bare(s) { if (typeof s === 'string' && s.trim()) bareLatex.push(s); }

kps.forEach(kp => {
  rich(kp.summary);
  const c = kp.content || {};
  rich(c.oneLine);
  rich(c.why);
  (c.intuition || []).forEach(b => { rich(b.topic); rich(b.text); });
  (c.standard || []).forEach(b => {
    rich(b.name); rich(b.note);
    bare(b.latex);
    (b.symbols || []).forEach(s => { rich(s.sym); rich(s.read); rich(s.mean); });
  });
  (c.rigor || []).forEach(b => { rich(b.topic); rich(b.text); });
  (c.tips || []).forEach(rich);
  (c.pitfalls || []).forEach(p => { rich(p.wrong); rich(p.right); rich(p.why); });
  (c.examples || []).forEach(ex => {
    rich(ex.title); rich(ex.statement); rich(ex.answer); rich(ex.check);
    (ex.steps || []).forEach(st => { rich(st.do); rich(st.why); bare(st.math); });
  });
  (kp.questions || []).forEach(q => {
    rich(q.stem); rich(q.answer); rich(q.explain); rich(q.level);
    (q.options || []).forEach(rich);
    (q.hints || []).forEach(rich);
    (q.steps || []).forEach(st => { rich(st.do); rich(st.why); bare(st.math); });
    if (q.variants) {
      rich(q.variants.stem);
      (q.variants.hints || []).forEach(rich);
      rich(q.variants.answerTex);
      if (q.variants.answerNote) rich(q.variants.answerNote);
    }
  });
});

function subst(s) {
  // 变式题占位符先换成 1，避免把 {{n}} 当公式渲染
  return String(s).replace(/\{\{[^{}]*\}\}/g, '1');
}
function collectInline(texts) {
  const out = [];
  const re = /\$\$([^$]+)\$\$|\$([^$\n]+)\$/g;
  texts.forEach(t => {
    let m;
    while ((m = re.exec(t))) out.push({ src: m[1] != null ? m[1] : m[2], from: t });
  });
  return out;
}
function sample(list, limit) {
  if (list.length <= limit) return list;
  const out = [];
  const step = list.length / limit;
  for (let i = 0; i < limit; i++) out.push(list[Math.floor(i * step)]);
  return out;
}

const inlineAll = collectInline(richTexts);
const inlinePick = sample(inlineAll, SAMPLE_LIMIT);
const barePick = sample(bareLatex, SAMPLE_LIMIT);
let katexFailed = 0;
let katexWarnings = 0;
const katexErrors = [];

// KaTeX 对数学模式里的中文标点/圈号会走 console.warn（只是警告），这里静音并计数，
// 避免刷屏；真正的语法错误由 throwOnError 抛出并计入 katexFailed。
const origWarn = console.warn;
console.warn = function () { katexWarnings++; };
function render(tex, where) {
  try {
    katex.renderToString(subst(tex), { displayMode: false, throwOnError: true });
  } catch (e) {
    katexFailed++;
    if (katexErrors.length < 10) {
      katexErrors.push(where + '  ' + String(tex).slice(0, 120) + '\n      ' + String(e.message).split('\n')[0]);
    }
  }
}
inlinePick.forEach(f => render(f.src, '行内 $…$'));
barePick.forEach(tex => render(tex, '裸 LaTeX'));
console.warn = origWarn;

assert(katexFailed === 0, 'KaTeX 渲染失败 ' + katexFailed + ' 条');

/* ---------- 报告 ---------- */
function report() {
  console.log('=== builtin.js 自测 ===');
  console.log('文件：' + FILE + '（' + (fs.statSync(FILE).size / 1024).toFixed(1) + ' KB）');
  console.log('课程：' + courses.length + '，知识点：' + kps.length + '，唯一 id：' + ids.size);
  console.log('每个课程的知识点数量：');
  courses.forEach(c => {
    console.log('  ' + c.id + '  ' + c.title + '  kpCount=' + c.kpCount +
      '  实际=' + (byCourse[c.id] || 0));
  });
  console.log('覆盖：standard ' + stdKps + '/' + kps.length +
    '，examples ' + exKps + '/' + kps.length +
    '，questions ' + qKps + '/' + kps.length);
  console.log('条目：例题 ' + exampleCount + ' 道，题目 ' + questionCount + ' 道');
  console.log('字段缺失：');
  console.log('  name ' + missing.name + '，summary ' + missing.summary + '，content.oneLine ' + missing.oneLine +
    '，content.why ' + missing.why + '，pages ' + missing.pages);
  console.log('  intuition ' + missing.intuition + '，standard ' + missing.standard +
    '，rigor ' + missing.rigor + '，tips ' + missing.tips + '，pitfalls ' + missing.pitfalls);
  console.log('  examples ' + missing.examples + '（其中无 steps ' + missing.exampleSteps + ' 道）' +
    '，questions ' + missing.questions +
    '（explain 为空 ' + missing.questionExplain + ' 道，无 steps ' + missing.questionSteps + ' 道）');
  console.log('KaTeX：行内片段共 ' + inlineAll.length + ' 条，抽查 ' + inlinePick.length +
    ' 条；裸 LaTeX 共 ' + bareLatex.length + ' 条，抽查 ' + barePick.length +
    ' 条；失败 ' + katexFailed + ' 条（渲染警告 ' + katexWarnings + ' 条，不影响通过）');
  katexErrors.forEach(e => console.log('  [FAIL] ' + e));
  if (problems.length) {
    console.log('\n[FAIL] 共 ' + problems.length + ' 项未通过：');
    problems.forEach(p => console.log('  - ' + p));
  } else {
    console.log('\n[OK] 全部断言通过');
  }
}

report();
process.exit(problems.length ? 1 : 0);
