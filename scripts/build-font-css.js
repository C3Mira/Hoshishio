// scripts/build-font-css.js —— 从 fonts/misans/*.woff2 生成带 unicode-range 的 @font-face
//
// 背景：MiSans 的 Web 包把一套字体按字符范围切成了 98 个 woff2，但没有附带 CSS。
// 如果只写一个 @font-face 指向其中一个文件，其余字符会退回系统字体，前后字形不一致。
// 这里直接解析每个 woff2 的 cmap 表，读出它覆盖的码位，生成一条条 unicode-range。
//
// 用法：node scripts/build-font-css.js
// 产物：site/fonts/misans/*.woff2（复制）+ site/css/misans.css
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'fonts', 'misans');
const OUT_DIR = path.join(ROOT, 'site', 'fonts', 'misans');
const OUT_CSS = path.join(ROOT, 'site', 'css', 'misans.css');

// WOFF2 规范里的表标签索引
const TAGS = ['cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post', 'cvt ', 'fpgm',
  'glyf', 'loca', 'prep', 'CFF ', 'VORG', 'EBDT', 'EBLC', 'gasp', 'hdmx', 'kern', 'LTSH',
  'PCLT', 'VDMX', 'vhea', 'vmtx', 'BASE', 'GDEF', 'GPOS', 'GSUB', 'EBSC', 'JSTF', 'MATH',
  'CBDT', 'CBLC', 'COLR', 'CPAL', 'SVG ', 'sbix', 'acnt', 'avar', 'bdat', 'bloc', 'bsln',
  'cvar', 'fdsc', 'feat', 'fmtx', 'fvar', 'gvar', 'hsty', 'just', 'lcar', 'mort', 'morx',
  'opbd', 'prop', 'trak', 'Zapf', 'Silf', 'Glat', 'Gloc', 'Feat', 'Sill'];

function readBase128(buf, o) {
  let v = 0;
  for (let i = 0; i < 5; i++) {
    const b = buf[o.i++];
    v = (v << 7) | (b & 0x7f);
    if (!(b & 0x80)) return v;
  }
  throw new Error('bad base128');
}

// 解析 woff2：返回解压后的各表 { tag: Buffer }
function readWoff2(file) {
  const buf = fs.readFileSync(file);
  if (buf.toString('ascii', 0, 4) !== 'wOF2') throw new Error('不是 woff2');
  const numTables = buf.readUInt16BE(12);
  const totalCompressedSize = buf.readUInt32BE(20);
  let o = { i: 48 };
  const tables = [];
  for (let i = 0; i < numTables; i++) {
    const flags = buf[o.i++];
    const tagIdx = flags & 0x3f;
    let tag;
    if (tagIdx === 0x3f) { tag = buf.toString('ascii', o.i, o.i + 4); o.i += 4; }
    else tag = TAGS[tagIdx] || ('t' + i);
    const origLength = readBase128(buf, o);
    const transform = (flags >> 6) & 0x03;
    let length = origLength;
    if (tag === 'glyf' || tag === 'loca') { if (transform !== 3) length = readBase128(buf, o); }
    else if (transform !== 0) length = readBase128(buf, o);
    tables.push({ tag, origLength, length });
  }
  const comp = buf.slice(o.i, o.i + totalCompressedSize);
  const data = zlib.brotliDecompressSync(comp);
  // 解压后的数据按目录顺序**紧密拼接**（实测这套 MiSans 没有做 4 字节对齐填充；
  // 之前按填充算会让 cmap 之后的表整体错位，读出来的全是垃圾）
  let off = 0;
  const out = {};
  for (const t of tables) {
    out[t.tag] = data.slice(off, off + t.length);
    off += t.length;
  }
  return out;
}

// 从 cmap 表读码位范围（优先 format 12，退而 format 4）
function cmapRanges(cmap) {
  const num = cmap.readUInt16BE(2);
  let best12 = null, best4 = null;
  for (let i = 0; i < num; i++) {
    const p = 4 + i * 8;
    const platform = cmap.readUInt16BE(p);
    const encoding = cmap.readUInt16BE(p + 2);
    const offset = cmap.readUInt32BE(p + 4);
    const format = cmap.readUInt16BE(offset);
    if (format === 12 && (platform === 3 || platform === 0)) best12 = offset;
    if (format === 4 && (platform === 3 || platform === 0)) best4 = offset;
  }
  const ranges = [];
  if (best12 != null) {
    const n = cmap.readUInt32BE(best12 + 12);
    for (let i = 0; i < n; i++) {
      const p = best12 + 16 + i * 12;
      const s = cmap.readUInt32BE(p), e = cmap.readUInt32BE(p + 4);
      if (e >= s && s !== 0xFFFF) ranges.push([s, Math.min(e, 0x10FFFF)]);
    }
    return ranges;
  }
  if (best4 != null) {
    const segX2 = cmap.readUInt16BE(best4 + 6);
    const seg = segX2 / 2;
    const endP = best4 + 14;
    const startP = endP + segX2 + 2;
    for (let i = 0; i < seg; i++) {
      const e = cmap.readUInt16BE(endP + i * 2);
      const s = cmap.readUInt16BE(startP + i * 2);
      if (s !== 0xFFFF && e >= s && s !== 0) ranges.push([s, e]);
    }
  }
  return ranges;
}

function hex(n) { return n.toString(16).toUpperCase(); }
function mergeRanges(ranges) {
  if (!ranges.length) return [];
  const a = ranges.slice().sort((x, y) => x[0] - y[0]);
  const out = [a[0].slice()];
  for (let i = 1; i < a.length; i++) {
    const last = out[out.length - 1];
    if (a[i][0] <= last[1] + 1) last[1] = Math.max(last[1], a[i][1]);
    else out.push(a[i].slice());
  }
  return out;
}

if (!fs.existsSync(SRC)) { console.error('找不到 fonts/misans'); process.exit(1); }
fs.mkdirSync(OUT_DIR, { recursive: true });
const files = fs.readdirSync(SRC).filter(f => f.endsWith('.woff2'))
  .sort((a, b) => (+a.match(/(\d+)/)[1]) - (+b.match(/(\d+)/)[1]));

let rules = [], covered = 0, failed = 0;
for (const f of files) {
  try {
    const tables = readWoff2(path.join(SRC, f));
    if (!tables.cmap) { failed++; continue; }
    const ranges = mergeRanges(cmapRanges(tables.cmap));
    if (!ranges.length) { failed++; continue; }
    covered += ranges.reduce((s, r) => s + (r[1] - r[0] + 1), 0);
    fs.copyFileSync(path.join(SRC, f), path.join(OUT_DIR, f));
    const ur = ranges.map(r => 'U+' + hex(r[0]) + '-' + hex(r[1])).join(', ');
    rules.push('@font-face{font-family:"MiSans";font-style:normal;font-weight:100 900;' +
      'font-display:swap;src:url("../fonts/misans/' + f + '") format("woff2");unicode-range:' + ur + ';}');
  } catch (e) {
    failed++;
    console.log('跳过 ' + f + '：' + e.message);
  }
}
fs.writeFileSync(OUT_CSS, '/* 由 scripts/build-font-css.js 自动生成，不要手改。\n' +
  '   MiSans 的 98 个按字符范围切分的子集，每条 unicode-range 来自该 woff2 的 cmap。 */\n' +
  rules.join('\n') + '\n');
console.log('生成 ' + OUT_CSS);
console.log('@font-face ' + rules.length + ' 条 · 复制字体 ' + rules.length + ' 个 · 覆盖码位约 ' + covered + ' · 失败 ' + failed);
