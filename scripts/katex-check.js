// scripts/katex-check.js —— 用仓库自带的 KaTeX 逐条渲染数据里所有 LaTeX 字段，找出渲染失败的公式
// 用法：node scripts/katex-check.js
const fs = require('fs'), path = require('path');
const katex = require(path.join(__dirname, '..', 'site', 'katex', 'katex.js'));

const ROOT = path.join(__dirname, '..', 'data');
const FIELDS = [];
let checked = 0, failed = 0;

function check(file, where, s) {
  if (typeof s !== 'string' || !s.trim()) return;
  checked++;
  try {
    katex.renderToString(s, { displayMode: false, throwOnError: true });
  } catch (e) {
    failed++;
    console.log('❌ ' + file.replace(ROOT, 'data') + '  [' + where + ']');
    console.log('   公式: ' + (s.length > 160 ? s.slice(0, 160) + '…' : s));
    console.log('   错误: ' + String(e.message).split('\n')[0]);
  }
}
// 富文本字段里嵌的 $...$ 也要检查
function checkRich(file, where, s) {
  if (typeof s !== 'string') return;
  const re = /\$\$([^$]+)\$\$|\$([^$\n]+)\$/g; let m;
  while ((m = re.exec(s))) check(file, where + ' (行内)', m[1] || m[2]);
}
// 分步解析（solution）：math 是裸 LaTeX，do/why/read/check/answer 是富文本。
// 变式题的解析里有 {{参数}} 占位，先换成 1 再渲染，否则会把占位符当成公式。
function checkSolution(file, where, sol) {
  if (!sol || !Array.isArray(sol.steps)) return;
  const sub = s => String(s == null ? '' : s).replace(/\{\{\s*[A-Za-z_]\w*\s*\}\}/g, '1');
  checkRich(file, where + '.read', sub(sol.read));
  sol.steps.forEach((st, i) => {
    check(file, where + '.steps[' + i + '].math', sub(st.math));
    checkRich(file, where + '.steps[' + i + '].do', sub(st.do));
    checkRich(file, where + '.steps[' + i + '].why', sub(st.why));
  });
  checkRich(file, where + '.check', sub(sol.check));
  checkRich(file, where + '.answer', sub(sol.answer));
}
function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { walk(p); continue; }
    if (!e.name.endsWith('.json') || e.name === 'books.json') continue;
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));

    if (j.sectionNo) {
      const sec = j;
      // 标准版公式块
      ((sec.layers && sec.layers.standard && sec.layers.standard.definitionBlocks) || []).forEach((d, i) => {
        check(p, 'layers.standard.definitionBlocks[' + i + ']:' + d.name, d.latex);
        (d.symbolExplain || []).forEach((sx, k) => checkRich(p, 'symbolExplain[' + k + ']', sx.example));
      });
      // 例题
      ((sec.examples && sec.examples.list) || []).forEach((ex, i) => {
        check(p, 'examples[' + i + '].statementLatex', ex.statementLatex);
        checkRich(p, 'examples[' + i + '].statement', ex.statement);
        const bd = ex.breakdown || {};
        checkRich(p, 'examples[' + i + '].read', bd.read);
        checkRich(p, 'examples[' + i + '].idea', bd.idea);
        (bd.steps || []).forEach((st, k) => {
          check(p, 'examples[' + i + '].steps[' + k + '].latex', st.latex);
          checkRich(p, 'examples[' + i + '].steps[' + k + '].do', st.do);
          checkRich(p, 'examples[' + i + '].steps[' + k + '].why', st.why);
        });
        checkRich(p, 'examples[' + i + '].check', bd.check);
        (bd.formulaUsed || []).forEach((f, k) => check(p, 'examples[' + i + '].formulaUsed[' + k + ']', f));
      });
      // 其余富文本
      checkRich(p, 'whyLearn.hook', sec.whyLearn && sec.whyLearn.hook);
      checkRich(p, 'whyLearn.body', sec.whyLearn && sec.whyLearn.body);
      ((sec.prereq && sec.prereq.items) || []).forEach((it, i) => {
        checkRich(p, 'prereq[' + i + '].quiz', it.quiz);
        (it.options || []).forEach((o, k) => checkRich(p, 'prereq[' + i + '].options[' + k + ']', o));
        checkRich(p, 'prereq[' + i + '].explain', it.explain);
      });
      ((sec.exercises && sec.exercises.list) || []).forEach((ex, i) => {
        checkRich(p, 'exercises[' + i + '].statement', ex.statement);
        (ex.hints || []).forEach((h, k) => checkRich(p, 'exercises[' + i + '].hints[' + k + ']', h));
        checkSolution(p, 'exercises[' + i + '].solution', ex.solution);
      });
      ((sec.extraPractice && sec.extraPractice.list) || []).forEach((ex, i) => {
        checkRich(p, 'extraPractice[' + i + '].statement', ex.statement);
        checkSolution(p, 'extraPractice[' + i + '].solution', ex.solution);
      });
      ((sec.commonMistakes && sec.commonMistakes.list) || []).forEach((m, i) => {
        checkRich(p, 'commonMistakes[' + i + '].wrong', m.wrong);
        checkRich(p, 'commonMistakes[' + i + '].right', m.right);
        checkRich(p, 'commonMistakes[' + i + '].why', m.why);
      });
      ((sec.summaryCard && sec.summaryCard.threePoints) || []).forEach((t, i) => checkRich(p, 'summaryCard.threePoints[' + i + ']', t));
      checkRich(p, 'summaryCard.mostForgotten', sec.summaryCard && sec.summaryCard.mostForgotten);
      ((sec.symbolDict && sec.symbolDict.entries) || []).forEach((s, i) => checkRich(p, 'symbolDict[' + i + '].example', s.example));
      // variants（参数化变式题）：代入参数组合后逐条渲染，并检查占位符是否残留
      ((sec.exercises && sec.exercises.list) || []).forEach((x, i) => {
        const v = x.variants;
        if (!v || !v.params) return;
        const keys = Object.keys(v.params);
        // 枚举全部参数组合；组合过多时上限 60 组（均匀抽样）
        const ranges = keys.map(k => {
          const r = v.params[k]; const lo = r[0], hi = r[1];
          const a = []; for (let t = lo; t <= hi; t++) a.push(t); return a;
        });
        let combos = [[]];
        ranges.forEach(r => { const nx = []; combos.forEach(c => r.forEach(val => nx.push(c.concat([val])))); combos = nx; });
        if (combos.length > 60) { const step = Math.ceil(combos.length / 60); combos = combos.filter((_, k) => k % step === 0); }
        const subst = (s, c) => String(s == null ? '' : s).replace(/\{\{\s*([A-Za-z_]\w*)\s*\}\}/g, (m, k) => {
          const idx = keys.indexOf(k); return idx < 0 ? m : String(c[idx]);
        });
        combos.forEach((c, ci) => {
          const pair = keys.map((k, ki) => k + '=' + c[ki]).join(',');
          const tag = 'variants[' + i + '] (' + pair + ')';
          [[v.stem, 'stem']].forEach(([s, w]) => checkRich(p, tag + '.' + w, subst(s, c)));
          (v.hints || []).forEach((h, k) => checkRich(p, tag + '.hints[' + k + ']', subst(h, c)));
          if (v.answerTex) checkRich(p, tag + '.answerTex', subst(v.answerTex, c));
          // 占位符残留
          const all = [v.stem, ...(v.hints || []), v.answerTex].map(s => subst(s, c)).join(' ');
          if (/\{\{[A-Za-z_]\w*\}\}/.test(all)) { console.log('❌ ' + p.replace(ROOT, 'data') + '  ' + tag + ' 有未替换的占位符'); failed++; }
          // 数值表达式可算
          if (v.answerExpr) {
            try {
              const got = Function(...keys, 'return (' + v.answerExpr + ');')(...c);
              if (typeof got !== 'number' || Number.isNaN(got)) { console.log('❌ ' + p.replace(ROOT, 'data') + '  ' + tag + ' answerExpr 结果为 NaN'); failed++; }
            } catch (e) { console.log('❌ ' + p.replace(ROOT, 'data') + '  ' + tag + ' answerExpr 语法错误: ' + v.answerExpr); failed++; }
          }
          if (ci === 0) { /* 只报告失败，正常情况保持安静 */ }
        });
      });
      // numericDemo 的表达式语法
      ((sec.layers && sec.layers.standard && sec.layers.standard.definitionBlocks) || []).forEach((d, i) => {
        if (d.numericDemo && d.numericDemo.expr) {
          try { Function('x', 'return (' + d.numericDemo.expr + ');')(1); }
          catch (e) { console.log('❌ ' + p.replace(ROOT, 'data') + '  numericDemo.expr 语法错误: ' + d.numericDemo.expr); failed++; }
        }
      });
    }
  }
}
walk(ROOT);
console.log('\n检查公式 ' + checked + ' 条，失败 ' + failed + ' 条' + (failed ? '' : ' ✅'));
