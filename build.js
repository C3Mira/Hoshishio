// build.js —— 把 data/ 下所有 JSON 打包成 site/builtin.js（内置课程的知识点模型）
// 加 --legacy 时额外输出旧的 site/data.js（仅旧脚本/旧界面需要）
// 用法：node build.js   （新增教材/内容后重新运行一次即可，不改网站代码）
const fs = require('fs');
const path = require('path');

const root = __dirname;
const dataDir = path.join(root, 'data');
const out = path.join(root, 'site', 'data.js');

const books = JSON.parse(fs.readFileSync(path.join(dataDir, 'books.json'), 'utf8')).books;
const lectures = {};
const sections = {};
let placement = null;
let mockRules = null;
let termsEn = null;
let figuresMap = null;
const skipped = [];
// 默认严格：任何 JSON 解析失败都直接抛错。
// 加 --skip-broken 时跳过坏文件并大声告警（仅在多个写入方并行工作时临时用，正式打包不要加）。
const SKIP_BROKEN = process.argv.includes('--skip-broken');

function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); }
  catch (e) {
    if (!SKIP_BROKEN) throw new Error('JSON 解析失败：' + p + '\n  ' + e.message);
    skipped.push(p.replace(/\\/g, '/').replace(/.*\/data\//, 'data/'));
    return null;
  }
}

function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith('.json') && e.name !== 'books.json') {
      const j = readJson(p);
      if (!j) continue;
      if (j.sections) lectures[j.id] = j;          // 讲级结构文件
      else if (j.sectionNo) sections[j.id] = j;    // 小节文件
      else if (j.items && j.title && j.scoring) placement = j;  // 入学测评题库
      else if (j.papers && j.papers.length) mockRules = j;      // 模拟卷组卷规则
      else if (j.groups && j.groups.length) termsEn = j;        // 中英术语对照
      else if (j.id === 'figures-map' && j.map) figuresMap = j; // 小节 → 示意图
    }
  }
}
walk(dataDir);

// 按注册顺序重排讲级结构，并在同一本书内按 lectureNo 升序排列
// （否则 appendix 之类的目录会因文件系统字母序而排到 lecture01 前面，打乱学习顺序）
const orderedLectures = {};
for (const b of books) {
  const mine = Object.values(lectures)
    .filter(lec => lec.bookId === b.id)
    .sort((a, z) => (a.lectureNo || 0) - (z.lectureNo || 0));
  for (const lec of mine) orderedLectures[lec.id] = lec;
}

const bundle = { generatedAt: new Date().toISOString(), books, lectures: orderedLectures, sections };
if (placement) bundle.placement = placement;
if (mockRules) bundle.mockRules = mockRules;
if (termsEn) bundle.termsEn = termsEn;
if (figuresMap) bundle.figuresMap = figuresMap;
if (process.argv.indexOf('--legacy') >= 0) fs.writeFileSync(out, 'window.__DATA__=' + JSON.stringify(bundle) + ';');
const nSec = Object.keys(sections).length;
if (skipped.length) {
  console.log('\n⚠️  跳过了 ' + skipped.length + ' 个无法解析的文件（--skip-broken 模式，仅供临时预览）：');
  skipped.forEach(s => console.log('   ' + s));
  console.log('   正式打包请去掉 --skip-broken，并先修好这些文件。\n');
}
if (process.argv.indexOf('--legacy') >= 0) console.log(`OK site/data.js  书:${books.length}  讲:${Object.keys(orderedLectures).length}  小节:${nSec}` + (placement ? `  测评题:${placement.items.length}` : '  测评题:无') + (mockRules ? `  模拟卷规格:${mockRules.papers.length}` : '  模拟卷规格:无'));

/* ---------- 额外输出：给新前端用的知识点模型 site/builtin.js ---------- */
// 旧脚本继续用 site/data.js；新前端读 window.__BUILTIN__。
const BuiltinCourse = require(path.join(root, 'site', 'js', 'course', 'builtin.js'));
const builtinKps = BuiltinCourse.toKps(bundle);
const builtinCourses = BuiltinCourse.courses(bundle);
const builtinBundle = {
  generatedAt: bundle.generatedAt,
  courses: builtinCourses,
  kps: builtinKps,
  // 组卷规则 / 入学测评 / 中英术语：给模拟考和英语空间直接用，避免重复打包
  mockRules: bundle.mockRules || null,
  placement: bundle.placement || null,
  termsEn: bundle.termsEn || null
};
fs.writeFileSync(path.join(root, 'site', 'builtin.js'),
  'window.__BUILTIN__ = ' + JSON.stringify(builtinBundle) + ';\n');
console.log(`OK site/builtin.js 课程:${builtinCourses.length} 知识点:${builtinKps.length}`);
