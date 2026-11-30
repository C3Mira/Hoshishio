# Hoishishio · 星汐学园

> 全科沉浸式 AI 伴学工作台：把课件变成「可讲、可练、可追踪」的知识点。

**Version 1.0.1** · 2026-12-01

星汐学园（Hoshishio Studio）是一个本地优先的数学学习网站。上传 PDF / Word / PPT / Markdown / TXT，浏览器本地解析后由 AI 按节深度讲解，并配套练习、错题、抗遗忘复习、模拟考与学情分析。学习数据保存在本机浏览器，服务端只做静态托管与 AI 请求代理。

## 功能

- **内置课程**：高中数学速补（零基础衔接）、高等数学、线性代数、概率论与数理统计
- **本地解析**：PDF / DOCX / PPTX / MD / TXT，支持扫描件识别提示与多文件队列
- **AI 精讲**：按知识点分节讲解，语义卡片区分定义、直觉、技巧、易错、例题与伴学笔记
- **练习与错题**：随堂练习、错题斩杀、按遗忘曲线安排复习
- **模拟考试**：内置组卷规则，支持全真模拟与成绩分析
- **学情与手账**：连续打卡、掌握进度、14 天学习节奏、成就图鉴、课程表与 DDL 倒计时
- **社区与管理后台**：可选的课程社区与本地管理后台（需配置 `ADMIN_KEY`）
- **三种配色 + 四种纸张纹理**，支持 MiSans / 楷体 / 仿宋与自定义背景
- **BYOK**：既可使用站长公共 Key，也可在网页里填写自己的 Key；服务端不落盘

## 快速开始

需要 **Node.js 22+**（零 npm 依赖，无需 `npm install`）。

```bash
# Windows：双击「启动后端.bat」
node server/index.js
```

浏览器打开 <http://127.0.0.1:3000>。

不配置任何 Key 也能启动：页面与内置课程可用，可在网页设置里填写自己的 API Key。

### 配置 AI（可选）

```bash
cp server/.env.example server/.env
```

编辑 `server/.env`：

```ini
AI_BASE_URL=https://api.deepseek.com/v1   # 任意 OpenAI 兼容端点
AI_API_KEY=                               # 公共 Key，可留空
AI_MODEL=deepseek-chat
PUBLIC_DAILY_LIMIT=15                     # 每 IP 每日公共额度，0 = 不限
ADMIN_KEY=                                # 设置后启用管理后台
```

完整配置项见 [`server/README.md`](server/README.md) 与 [`docs/部署指南.md`](docs/部署指南.md)。

## 重新打包内置课程

修改 `data/` 下的 JSON 后执行：

```bash
node build.js
```

输出 `site/builtin.js`（内置课程知识库）。新增教材的格式见 [`docs/README-添加新教材.md`](docs/README-添加新教材.md)。

## Docker 部署

```bash
cp server/.env.example server/.env   # 填写配置
docker compose up -d
```

默认仅绑定 `127.0.0.1:3000`，公网部署请在前面加 Nginx / Caddy 做 HTTPS 反向代理。详见 [`docs/部署指南.md`](docs/部署指南.md)。

## 目录结构

```text
Hoishishio/
├─ site/                 # 前端静态站点（index.html、js、css、字体、内置资源）
├─ server/               # 零依赖 Node 后端：静态托管 + AI 代理 + 社区/管理接口
├─ data/                 # 内置课程 JSON 源数据（教材 / 讲 / 节 / 题库）
├─ scripts/              # 数据校验与字体 CSS 生成脚本
├─ fonts/                # 字体源文件（MiSans 分片、字体许可）
├─ docs/                 # 使用说明、部署指南、功能说明、添加教材
├─ build.js              # data/ → site/builtin.js
├─ Dockerfile
├─ docker-compose.yml
└─ 启动后端.bat
```

## 文档

- [使用说明](docs/README-使用说明.md)
- [部署指南](docs/部署指南.md)
- [功能实现说明](docs/功能实现说明.md)
- [添加新教材](docs/README-添加新教材.md)
- [服务端说明](server/README.md)

## 隐私

- 课件原件不上传服务器，只在浏览器本地解析
- 学习进度、笔记、错题保存在浏览器 IndexedDB
- 用户自带 Key 仅随请求转发，不写入磁盘与日志
- `server/.env` 与 `server/data/` 已在 `.gitignore` 中排除，请勿提交

## 字体许可

MiSans 字体许可见 [`fonts/LICENSE-MiSans-VF-package.txt`](fonts/LICENSE-MiSans-VF-package.txt)。楷体、仿宋等字体请确认自身使用与分发授权。

---

v1.0.1 · 2026-12-01
