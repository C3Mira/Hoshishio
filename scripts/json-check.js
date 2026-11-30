// scripts/json-check.js —— 全库 JSON 可解析性检查，并定位常见的"单反斜杠"错误
// 用法：node scripts/json-check.js
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..', 'data');

let ok = 0; const bad = [];
function walk(d) {
  for (const e of fs.readdirSync(d)) {
    const p = path.join(d, e);
    if (fs.statSync(p).isDirectory()) { walk(p); continue; }
    if (!e.endsWith('.json') || e === 'books.json') continue;
    const txt = fs.readFileSync(p, 'utf8');
    try { JSON.parse(txt); ok++; }
    catch (err) {
      // 把出错位置附近的原文抠出来，并指出疑似非法转义
      const m = /position (\d+)/.exec(err.message);
      const pos = m ? +m[1] : 0;
      const near = txt.slice(Math.max(0, pos - 60), pos + 40).replace(/\n/g, '⏎');
      const esc = /Bad escaped character/.exec(err.message);
      let hint = '';
      if (esc) {
        const bad2 = /"([^"\\]|\\.)*/.exec(txt.slice(Math.max(0, pos - 40), pos + 5));
        hint = '  ← 疑似单反斜杠（如 $\\alpha$ 应写成 $\\\\alpha$）';
      }
      bad.push({ file: p.replace(/\\/g, '/').replace(/.*\/data\//, 'data/'), msg: err.message.slice(0, 70), near, hint });
    }
  }
}
walk(ROOT);
if (bad.length) {
  console.log('❌ 有 ' + bad.length + ' 个文件解析失败：\n');
  bad.forEach(b => {
    console.log('  ' + b.file);
    console.log('    ' + b.msg + b.hint);
    console.log('    …' + b.near + '…\n');
  });
} else {
  console.log('✅ 全部 ' + ok + ' 个 JSON 文件可正常解析');
}
