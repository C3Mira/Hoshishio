# 服务端（零 npm 依赖）

只做两件事：**托管 `site/` 静态文件** + **代理 AI 请求**。不存账号、不存课件、不存用户 Key。

## 启动

```bash
node server/index.js          # 或双击项目根目录的 启动后端.bat
```

默认 `http://127.0.0.1:3000`（`HOST` / `PORT` 可在 `.env` 改）。需要 Node 22+。

## 配置（`server/.env`）

```
AI_BASE_URL=https://api.deepseek.com/v1   # 任意 OpenAI 兼容端点
AI_API_KEY=sk-...                         # 站长公共 Key，可留空
AI_MODEL=deepseek-chat
AI_TIMEOUT_MS=120000
AI_MAX_TOKENS=8000
AI_VISION_MODEL=                          # 扫描件 OCR 用，留空则不启用

PUBLIC_DAILY_LIMIT=15                     # 每个 IP 每天公共额度次数；0=不限；BYOK 不计数
ALLOW_PRIVATE_BASE_URL=0                  # 是否允许 BYOK 代理到本地 Ollama/内网
CORS_ORIGINS=                             # 逗号分隔白名单；留空=允许任意来源（仅本地开发）
```

没有 `.env` 也能启动：页面可用、内置课程可读、用户可在网页填自己的 Key。

## 接口

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/api/health` | 健康检查：`{ok, ai:{enabled, model, byok, publicDailyLimit, limits}}` |
| POST | `/api/ai/text` | `{system, user, temperature?, maxTokens?}` → `{text}` |
| POST | `/api/ai/json` | `{system, user, schemaHint?}` → `{data}`（JSON 模式，截断修复） |
| POST | `/api/ai/vision` | `{images:[dataURL], prompt}` → `{text}`（OCR 预留） |
| POST | `/api/ai/chat` | `{messages:[{role,content}], temperature?, maxTokens?}` → `{text}`（多轮助教） |
| POST | `/api/ai/test` | 连通性测试 → `{ok, text, model, source}` |

### BYOK 请求头

```
X-User-Api-Key:   用户自己的 Key
X-User-Base-Url:  用户自己的 OpenAI 兼容地址（可省略，省略则用服务器默认）
X-User-Model:     用户自己的模型名
```

后端只在内存中使用这些头，**不写数据库、不写日志**；公共 Key 不满足时按 IP 限流。

失败语义：
- `400` BYOK 头格式错误 / Base URL 非法
- `413` 请求体太大
- `429` 公共额度用完（`code: RATE_LIMITED`，引导用户填自己的 Key）
- `501` 没配 Key
- `504` 上游超时
- `502` 上游返回错误（截断展示）

保护：请求体上限 24MB、单次超时 120s、上游并发 2、429/5xx 自动重试一次、CORS 同源/白名单、内网地址与 DNS 解析结果拦截、BYOK 禁止自动跟随重定向、基础安全响应头。

## 安全

- 本地开发默认只监听 `127.0.0.1`；公网部署用 `HOST=0.0.0.0` + Nginx/Caddy HTTPS。
- 用户 Key 只存浏览器 IndexedDB；服务端不落盘。
- `server/.env` 不要提交或发给别人。
- 反向代理请设置 `TRUST_PROXY=1`，并保留 `X-Real-IP`（优先）与 `X-Forwarded-For`；后端信任最后一条 XFF，避免客户端伪造首值绕过公共额度。

## 静态托管细节

- 只服务 `site/`，做了前缀穿越校验
- `.mjs/.wasm/.pdf/.webmanifest` 有正确 MIME；字体/图片带长缓存，`js/css/json` 走 ETag
- `index.html` 注入 `?v=<HTML mtime>` 并 `no-store`；CSS/JS 走 ETag 校验，改完刷新即生效，无需重启 Node
- 无扩展名的未知路径回退到 `index.html`（SPA）
- 部署见项目根目录 `部署指南.md`
