# 如何给「内置课程」加内容

网站代码不认识任何具体教材，只读 `data/` 里的数据文件。**加内容不需要改网站代码。**
（上传课件是另一条路：直接在网页里传 PDF / Word / PPT / Markdown / TXT，不碰 `data/`。）

## 步骤

1. **建数据目录**：`data/教材id/lectureXX/`（教材 id 用拼音缩写，如 `gaoshu`、`xiandai`、`gailv`）。

2. **放两个 JSON 文件**（格式见 `data/SCHEMA.md`，可复制 `data/gaoshu/lecture01/` 当模板）：
   - `01-structure.json` —— 讲级结构：小节目录、页码、例题索引、待核对清单
   - `s01.json`、`s02.json`…… —— 每个小节一个文件：一句话、为什么学、先修检查、三层讲解、
     符号词典、例题拆解、练习梯度（含分步解析）、常见错误、小结卡片

3. **注册这本书**：在 `data/books.json` 的 `books` 数组里加一个对象（照抄现有条目改字段即可）。

4. **重新打包**：

   ```
   node build.js
   ```

   输出 `OK site/builtin.js 课程:N 知识点:M`。刷新网页即可，首页会多出这门课，
   学习 / 练习 / 掌握度都复用同一套页面。

## 校验

```bash
node scripts/json-check.js     # 所有 JSON 可解析
node scripts/test-builtin.js   # 结构与 KaTeX 抽样渲染
node scripts/katex-check.js    # 全库公式体检
```

## 注意

- 小节 JSON 里 `id` 必须全站唯一，建议 `书id-l讲号-s节号`（如 `gs-l01-s01`）。
- `status: "done"` 的小节才会进入打包；`pending` 不出现。
- 数学一律写 LaTeX；JSON 里的反斜杠要**双写**（`\\frac`），否则会被当成转义字符吃掉。
- 变式题的 `{{参数}}` 不要紧贴数字（写 `2\\times{{a}}`，别写 `2{{a}}`）。
- 线上页面读的是 `site/builtin.js`（`window.__BUILTIN__`）；
  旧的 `site/data.js` 只在 `node build.js --legacy` 时生成，新界面不用它。
