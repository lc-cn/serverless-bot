# 环境变量白名单

目标：**业务可调参数由超级管理员在控制台（数据库 `platform_settings` / `auth_settings`）配置**；环境变量仅保留「连库、密钥、部署边界」等不宜或无法放进业务库的配置。

## 允许使用的环境变量（白名单）

### 运行与框架

| 变量 | 说明 |
|------|------|
| `NODE_ENV` | Node / Next 标准 |
| `NEXT_RUNTIME` | Next 内部 |
| `NEXT_PHASE` | Next 构建阶段 |
| `NEXTAUTH_URL` / `AUTH_URL` | 应用对外 URL（OAuth 回调、WebAuthn origin） |
| `NEXTAUTH_SECRET` | 会话签名（生产必填） |

### 主数据库

| 变量 | 说明 |
|------|------|
| `DATABASE_ENGINE` | `libsql` / `nodejs-sqlite` / `mysql` |
| `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN` | **首选**（Vercel Turso 集成）；可与下右混用 Token |
| `LIBSQL_URL` / `LIBSQL_AUTH_TOKEN` | 次选 / 本地兼容；解析优先级低于 `TURSO_*` |
| `SQLITE_PATH` | 本地 SQLite 文件路径 |
| `MYSQL_HOST` / `MYSQL_PORT` / `MYSQL_USER` / `MYSQL_PASSWORD` / `MYSQL_DATABASE` / `MYSQL_POOL_SIZE` | MySQL |

### KV（Redis REST / 内存）

| 变量 | 说明 |
|------|------|
| `KV_REST_API_URL` / `KV_REST_API_TOKEN` | **首选**（Vercel KV；写 Token） |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | 次选（Upstash 控制台命名） |
| `KV_REST_API_READ_ONLY_TOKEN` | Vercel 注入的只读 Token；**应用不使用**（请用 `KV_REST_API_TOKEN`） |
| `KV_BACKEND` | 强制 `memory` 等 |
| `UPSTASH_DISABLE_TELEMETRY` | 可选 |

### 安装与内部 API（机机密钥，不进入业务设置表）

| 变量 | 说明 |
|------|------|
| `INSTALL_SECRET` | 生产安装变更 API |
| `FLOW_WORKER_SECRET` | 异步 Flow Worker 请求头 |
| `CRON_TICK_SECRET` | 定时任务 tick 请求头 |
| `DEV_DANGEROUS_API_SECRET` | 开发危险 API（可选） |

### 加密根密钥

| 变量 | 说明 |
|------|------|
| `CREDENTIALS_ENCRYPTION_KEY` | 机器人、适配器、LLM、MCP、第三方登录与 SMTP 凭据的加密密钥；32 字节 hex 或 base64，生产建议设置 |
| `CREDENTIALS_ENCRYPTION_KEY_PREVIOUS` | 更换密钥期间保留的旧值，只用于解密 |
| `NEXTAUTH_SECRET_PREVIOUS` | 更换 `NEXTAUTH_SECRET` 期间保留的旧值，只用于解密旧数据 |
| `AGENTS_ENCRYPTION_KEY` | 旧名，只用于 LLM API Key；未设上面的密钥时继续使用，最后回落 `NEXTAUTH_SECRET` |

### 平台范围

| 变量 | 说明 |
|------|------|
| `ENABLE_BRIDGE_ADAPTERS` | 设为 `true` 时启用 OneBot 11、Satori、Milky 桥接协议；默认只启用走平台官方接口的适配器 |

### 出站网络（基础设施）

| 变量 | 说明 |
|------|------|
| `HTTP_PROXY` / `HTTPS_PROXY` | 适配器出站代理（如 Telegram） |
| `ALLOW_PRIVATE_NETWORK` | 可选；设为 `true` 才允许流程、MCP、LLM 和 OneBot / Milky / Satori 访问内网或本机地址。多人共用的服务不要开启 |

### 自建部署

| 变量 | 说明 |
|------|------|
| `TRUSTED_CLIENT_IP_HEADER` | 可选；反向代理写入来源 IP 的请求头，如 `x-real-ip`，用于登录和网页聊天的限流；开了网页聊天要设置，否则一个人就能占满机器人的名额。代理必须覆盖客户端自带的同名请求头，否则可以伪造 |
| `WEB_CHAT_CNAME_BASE` | 可选；网页聊天自定义域名的解析目标，如 `c.example.com`。要先设好泛解析和签发证书的脚本，步骤见 [server.md](./runbook/server.md#网页聊天的自定义域名)；不设时页面上没有这一项 |

### 前端公示（可选）

| 变量 | 说明 |
|------|------|
| `NEXT_PUBLIC_SPONSOR_URL` | 赞助主链接（GitHub Sponsors、Ko-fi 等）；未设则不展示赞助入口 |
| `NEXT_PUBLIC_SPONSOR_LINKS_JSON` | 可选；JSON 数组 `{ "label", "url" }[]`，与主链合并展示 |

### 已迁移到数据库（勿再依赖 ENV 作为唯一来源）

以下项由 **`platform_settings`**（控制台 **设置 → 平台参数**）或 **`auth_settings`** 管理；新部署以控制台为准（**GitHub OAuth Client ID/Secret 仅保存在 `auth_settings`，不再读取 `GITHUB_CLIENT_*` 环境变量**）：

- Flow / Webhook 预算、队列、去重、异步开关、`call_api` 默认超时等 → `platform_settings`
- 会话刷新间隔、混合聊天 SQL 策略 → `platform_settings`
- LLM Agent 工具轮次上限（全局默认）→ `platform_settings`
- 注册 / GitHub / Passkey / 邮件等 → `auth_settings`

详见 `.env.example` 与 [runbook/deployment.md](./runbook/deployment.md)。
