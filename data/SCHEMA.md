# 数据文件结构说明（SCHEMA）

网站代码只认这里的格式。新增教材 = 新增数据文件 + 在 `books.json` 注册，不改代码。
改完数据后运行 `node build.js`。

## 目录约定

```
data/
├── books.json                      教材注册表（书名、目录、页码偏移、进度、是否含附录）
├── SCHEMA.md                       本文件
├── placement/placement.json        入学测评题库（可选，build.js 会自动识别并打包）
├── prereq/lectureNN/               高中数学速补专区（结构与 gaoshu 完全一致）
├── gaoshu/lectureNN/               高等数学：每讲一个目录
│   ├── 01-structure.json           讲级结构
│   └── sNN.json                    小节内容
├── gaoshu/appendix/                附录（速查手册），用 label 字段显示为「附录」而非「第19讲」
└── raw/                            过程产物（原书 OCR 文本、校验脚本），网站不读取
```

## 1. 小节文件（sNN.json）

### 必填字段

| 字段 | 说明 |
|---|---|
| `id` | 全站唯一 ID，格式 `书id-l讲号-s节号`（如 `gs-l10-s01`），用于跳转与进度记录 |
| `bookId` / `lectureNo` / `sectionNo` | `sectionNo` 用中文（一/二/三…），**必须与讲级结构里 `sections[].no` 一致**，否则该节无法被目录解析 |
| `title` | 小节标题 |
| `nav` | `{prev, next}` 相邻小节 id。**注意：渲染器不读此字段**，页面的"上一节/下一节"按小节顺序实时计算；但请保持正确以便溯源 |
| `source` | `{book, bookPages:[起,止], pdfPages:[起,止], verification}` |
| `oneLiner` | 一句话大白话（≤30 字，**纯文字**，渲染时不解析公式） |
| `whyLearn` | `{hook, body, lifeExamples:[{concept, example}], aiMarked}` |
| `prereq` | `{description, items:[{id, skill, quiz, options[], answer(下标), explain, ifWrong}]}`，3~4 题 |
| `layers` | 见下 |
| `symbolDict` | `{description, entries:[{sym, read, mean, example}], aiMarked}` |
| `examples` | `{note, list:[…]}`，见下 |
| `exercises` | `{note, list:[{id, level(入门/基础/进阶), topic, statement, answer, hints[3]}], aiMarked}` |
| `commonMistakes` | `{note, list:[{wrong, right, why}], aiMarked}` |
| `summaryCard` | `{threePoints[恰好3], mostForgotten, aiMarked}` |
| `glossary` | `{description, entries:[{term, plain}]}` |
| `aiAnnotation` | 声明哪些内容是 AI 补充、来源如何 |

### 可选 / 派生字段

| 字段 | 说明 |
|---|---|
| `demo` | **互动演示 id**（如 `"derivative-tangent"`）。演示由数据声明，不用改代码。可用的 id 见 `site/js/interactives.js`，全部可在 `#/lab` 演示实验室预览 |
| `figures` | 图表位。目前统一为 `[]`（原书插图为手绘，尚未重绘） |
| `extraPractice` | 额外练习 `{note, list:[{id, type, statement, answer, key}]}`。**用于替代原书习题**：原书习题原文受版权保护，一律不收录，改为 AI 重写的同类题 |
| `exercises.list[].variants` | **参数化变式题**：让同一道题能无限换数字（见下文「3. 变式题」） |
| `typeSummary` | **题型归纳**：本节常见考法 + 识别特征 + 标准套路 + 易错点（见下文「4. 题型归纳」） |
| `sourceMap` | 字段级来源标注，由 `scripts/enrich.js` 依据 `source.verification` 生成。键为中文（`一句话`/`例题`/`分层讲解_标准版`…） |
| `dependencies` | `{unlocks:[], crossBook:[], dependsOn:[小节id]}`；`dependsOn` 由 `scripts/enrich.js` 生成 |
| `exercises.list[].answer` | 由 `scripts/enrich.js` 从 `hints` 末条派生，供练习区的「📖 直接看答案」按钮使用 |
| `exercises.list[].solution` | **分步解析**（零基础的核心）：`{read, steps:[{do, math, why}], check, answer}`。有它就优先按步骤渲染，没有才退回 `answer` / 提示 3。见下文「5. 分步解析」 |
| `extraPractice.list[].solution` | 同上，给「额外练习」用 |

### `solution` 结构（练习的分步解析）

```json
"solution": {
  "read": "读题：要算一个三阶行列式，第 3 列是 0、0、7——这一列最好展开。",
  "steps": [
    { "do": "选展开列：第 3 列（两个 0，只剩一项要算）",
      "math": "\\begin{vmatrix} 2 & 3 & 0 \\\\ 1 & 4 & 0 \\\\ 5 & 6 & 7 \\end{vmatrix}",
      "why": "乘 0 的项直接没了，算一项就够，比按第一行展开少算两次。" },
    { "do": "求 7 的余子式：划掉第 3 行、第 3 列",
      "math": "M_{33}=\\begin{vmatrix} 2 & 3 \\\\ 1 & 4 \\end{vmatrix}=2\\times4-3\\times1=5",
      "why": "余子式就是\"挖掉这个数所在的行和列\"，剩下的部分单独算。" }
  ],
  "check": "换第一行展开再算一遍，得 56-21=35，与上面一致。",
  "answer": "D=35"
}
```

**填写规范（这是本项目最重要的一份写作标准）**

| 要求 | 说明 |
|---|---|
| 步骤数 | 至少 3 步；能拆就拆，一般 3–6 步。一步只做一件事 |
| `do` | 一句话说清这一步**做什么**（动词开头），不写公式推导 |
| `math` | 这一步的**算式**，裸 LaTeX（不加 `$`），可省略 |
| `why` | **必填**。为什么这样做 / 为什么可以这样做 / 这一步用到了什么。禁止"易得、显然、同理可证" |
| `check` | 可选。检验、验算或"另一种算法也能得到同一个数" |
| `answer` | 最终答案，可与 `answer` 字段一致 |
| 变式题 | 文字里用 `{{参数名}}` 占位，程序会代入本次随机数。**中间结果不要写死数字**，只写 `{{a}}` 这样的符号表达式，否则换数字后就不对了 |
| 禁止 | 跳步、只写结论、口语化到不严谨、出现 ASCII 双引号（用中文全角引号） |

改完用 `node scripts/solution-check.js` 检查覆盖率与结构。

### `layers` 结构

```json
"layers": {
  "note": "一行导语（纯文字）",
  "intuition": { "label": "直觉版", "blocks": [ { "topic": "小标题", "text": "用生活比喻讲（纯文字，不写公式）" } ] },
  "standard": {
    "label": "标准版",
    "definitionBlocks": [
      {
        "name": "定义/公式名",
        "latex": "\\int_a^b f(x)\\,dx",
        "symbolExplain": [ { "sym": "符号", "read": "读法", "mean": "含义" } ],
        "numericDemo": {
          "expr": "Math.sin(x)/x", "varName": "x", "outName": "sin x / x",
          "from": 0.02, "to": 3, "step": 0.02, "init": 1,
          "label": "拖动看看：x 越接近 0，这个值越接近 1"
        }
      }
    ],
    "sourceNote": "…"
  },
  "rigorous": { "label": "严谨版", "collapsed": true, "blocks": [ { "topic": "…", "text": "…" } ] }
}
```

- **`latex` 必须是裸 LaTeX**（不要用 `$` 包裹），渲染器直接交给 KaTeX。
- **`numericDemo`** 是公式点读弹窗里的「代入数字试一试」小演示（可选）。
  `expr` 是**以 `x` 为自变量的 JavaScript 表达式**（由本项目作者撰写，不是用户输入）；
  加上后点这条公式就能拖动滑块看数值与曲线。加完请用 `scripts/add-numeric-demos.js` 的方式验算一遍。

### `examples` 结构（例题拆解）

```json
"examples": {
  "note": "【AI 补充典例】…",
  "list": [
    { "no": "例10.1（典例·…）", "bookPage": 265,
      "statement": "题面（可含 $...$ 行内公式）", "answer": "答案",
      "topic": "考什么",
      "breakdown": {
        "read": "读题", "idea": "想思路",
        "steps": [ { "do": "这一步做什么", "latex": "裸 LaTeX（可省）", "why": "为什么这样做" } ],
        "check": "检验", "method": "方法总结" } }
  ]
}
```

每道例题 `steps` **至少 3 步**，每步都要写 `why`。

## 2. 讲级结构文件（01-structure.json）

| 字段 | 说明 |
|---|---|
| `id` / `bookId` / `lectureNo` / `title` | 讲标识 |
| `label` | 可选。显示名，用于附录这类非"第 N 讲"的单元（如 `"附录"`） |
| `source` | `{bookPages, pdfPages}` |
| `examInfo` | `{typicalQuestions, questionTypes[], keyDifficulties[]}` |
| `sections[]` | 小节列表：`{no, title, bookPages, file, status, children[], examples[]}`。**数组顺序 = 学习顺序** |
| `exercisePart` | 原书习题位置与状态（现在只作登记，内容用 `extraPractice` 承载） |
| `crossBookDeps[]` | 跨教材知识图谱边 `{from, to, note}` |
| `checklist` | 待核对清单 `{description, items:[{id, page, issue, impact, action}], resolvedDuringSample}` |

`status`：`done`（完成并核对） / `pending` / `pending-locate`。

## 3. 变式题（exercises.list[].variants）

同一道题反复练会"背答案"。给练习加 `variants` 后，页面上会出现【🔄 换一组数字】按钮，
每次点都换一套参数，题干、三级提示、答案同步变化。**全部在本地生成，不联网、不用 AI。**

```json
"variants": {
  "params": { "k": [2, 6] },
  "stem": "求由曲线 $y=x^2$ 与直线 $y={{k}}x$ 所围成的平面图形的面积 $S$。",
  "hints": [
    "提示1 方向：…",
    "提示2 关键一步：联立 $x^2={{k}}x$ 得 $x=0$ 与 $x={{k}}$…",
    "提示3 完整解答：$S=\\left[\\dfrac{{{k}}}{2}x^2-\\dfrac{x^3}{3}\\right]_0^{{{k}}}=\\dfrac{{{k}}^3}{6}$。"
  ],
  "answerTex": "$S=\\dfrac{{{k}}^3}{6}$",
  "answerExpr": "Math.pow(k,3)/6"
}
```

| 字段 | 说明 |
|---|---|
| `params` | 每个参数的**整数**取值范围 `[min, max]`。建议 3~8 个取值，避免答案太难看 |
| `stem` / `hints` / `answerTex` | 模板字符串，用 `{{参数名}}` 占位。**LaTeX 里也能用**：`\\sqrt{{{b}}}` 会变成 `\\sqrt{4}` |
| `{{val}}` | 在模板里引用"本次算出的答案数值"。等价写法 `{{value}}` / `{{数值}}` / `{{ans}}`。想写"结果约为 {{val}}"时用它 |
| `answerExpr` | 以参数名为变量的 JavaScript 表达式，前端用它算出数值，显示成「数值 ≈ …」 |
| `answerNote` | 可选。答案本身不是数值时（如不定积分是函数族）用它说明「数值 ≈」那个数是什么，例如"核对用（取 C=0、代入提示 3 指明的点）" |

> **踩坑提醒**：模板里除了声明的参数和上面那 4 个内置名，**不要写别的 `{{xxx}}`**——
> 引擎不会替换，页面上会原样显示 `{{xxx}}`。
> 用 `node scripts/check-variant-consistency.js` 可查出这类问题（它同时校验 `answerTex` 与 `answerExpr` 是否自相矛盾）。

**加变式时的硬性要求：**

1. 只给**数值计算题**加。证明题、概念辨析/选择题、纯符号推导、"答案恒为常数"的题**不要加**
   （换数字不改变答案，练了也没用）。
2. 必须保证**参数取原题那个值时，`answerExpr` 的结果与 `answer` 一致**。做不到就说明换了题意，不要加。
3. 必须**至少用两个不同参数值**验算 `answerExpr` 与手推闭式是否一致（误差 < 1e-9）。
4. `hints` 仍为恰好 3 条（方向 / 关键一步 / 完整解答）。

保留原有的 `statement` / `hints` / `answer` 不动，作为"固定版"；`variants` 是可选的增量。

## 4. 题型归纳（typeSummary）

把本节"考什么、怎么认、按什么套路做、哪里容易错"集中成一张表，渲染在**例题之前**，
让学习者做题前先有全局观。每节都应该有。

```json
"typeSummary": {
  "title": "本节常见考法与对应套路",
  "intro": "一句话说明这节在考试里怎么出现。",
  "types": [
    {
      "name": "题型 1：由分布函数求概率",
      "pattern": "题目给的是 $F(x)$（或让先求 $F(x)$），问落在某区间或某点的概率。看到"分布函数求概率"就是这个题型。",
      "steps": [
        "第 1 步：先确认 $F(x)$ 的连续性——连续处直接作差，间断点处取跳跃高度。",
        "第 2 步：$P\\{a<X\\le b\\}=F(b)-F(a)$。",
        "第 3 步：单点概率 $P\\{X=a\\}=F(a)-F(a^-)$，连续型必为 0。"
      ],
      "traps": "把 $P\\{a\\le X\\le b\\}$ 直接写成 $F(b)-F(a)$，忘了左端点的跳跃。",
      "example": "练习 E1、E4"
    }
  ],
  "closing": "连续型看密度积分，离散型看分布律求和——先分清类型再动手。",
  "aiMarked": true
}
```

| 字段 | 要求 |
|---|---|
| `types[]` | **3~6 个题型**。太少说明归纳不到位，太多说明没抓住主干 |
| `name` | 「题型 N：一句话概括」——用考生能一眼对号入座的说法 |
| `pattern` | **识别特征**：题目长什么样就属于这一类（要有可操作的特征，不要写"考查某知识点"这种废话） |
| `steps[]` | **标准套路**：2~5 步，可直接照做。含公式时用 `$...$` |
| `traps` | 这一类题最常见的错法（具体到"把……写成……"，不要泛泛说"注意审题"） |
| `example` | 指向本节练习/例题编号（如 `"练习 E1、E4"`），让学习者能马上对照 |
| `closing` | 一句话总结（可选，但推荐写） |

## 5. 练习数量要求

每节 `exercises.list` **不少于 6 道**：入门 ≥2、基础 ≥2、进阶 ≥2，每题 hints 恰好 3 条。
证明题多的小节（如积分不等式）也至少要给 4 道并说明为何不宜再多。

## 6. 入学测评（placement.json）

```json
{
  "title": "入学测评", "intro": "…", "topics": ["函数", "指数与对数", …],
  "items": [ { "id": "Q1", "topic": "函数", "skill": "求函数值",
               "question": "…", "options": ["…"], "answer": 0,
               "explain": "…", "prereqSectionId": "prereq-l01-s01" } ],
  "scoring": { "note": "…", "bands": [ { "maxScore": 4, "advice": "…", "startBook": "prereq" } ] }
}
```

`build.js` 会把带 `items` + `title` + `scoring` 的 JSON 识别为测评题库，打包进 `data.js` 的 `placement` 字段。

## 7. 写作红线（所有内容必须遵守）

1. **语气**：宁可啰嗦，不要跳步；宁可直白，不要高冷。
2. **禁用词**：易得 / 显然 / 同理可证 / 显而易见 / 不难看出。
3. **诚信**：不确定的公式、题目、图，一律列入 `checklist`，不要猜。
4. **来源区分**：AI 新增内容标【AI 补充】或 `aiMarked: true`；原书内容标 `source`。
5. **版权**：不收录原书原文、原题、原图；只沿用目录结构与知识点，用自己的话重讲。

## 8. LaTeX 与 JSON 约定（最容易踩的坑）

- **JSON 里 LaTeX 的反斜杠必须双写**：`\\frac`、`\\le`、`\\ne`、`\\begin{cases}`……
  写成单反斜杠 `\frac`，JSON 会把 `\f` 当成**换页符**，页面上公式就变成 `rac{x}`。
  同理要小心 `\b`（`\begin`）、`\t`（`\tan`）、`\n`（`\neq`）、`\r`（`\rho`）。
- **JSON 字符串内不要用 ASCII 双引号**，用中文全角引号 “ ”。
- 行内公式用 `$...$`（渲染器支持 `rich()`）；`latex` 字段用裸 LaTeX（渲染器用 `tex()`）。
- 分段函数用 `\begin{cases}…\end{cases}`。
- 改完务必跑 `node scripts/katex-check.js`（应输出 0 失败）。
