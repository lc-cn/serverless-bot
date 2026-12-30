# 部署到 Cloudflare Workers

用 [OpenNext](https://opennext.js.org/cloudflare) 把 Next.js 构建成一个 Worker。数据库仍用 Turso，缓存和队列仍用 Upstash，所以从 Vercel 迁过来**不需要搬数据**，两边连同一个库即可。

## 前提

- **Workers 付费版**：免费版每个请求只有 10 毫秒 CPU，页面渲染和密码校验都会超出。
- 已有 Turso 和 Upstash（或 Vercel KV）的地址与令牌。
- Node 22.5 以上、pnpm。

## 密钥

以下名称写在 `wrangler.jsonc` 的 `secrets.required` 里，缺一个就不能部署。值只通过 `wrangler secret put` 写入，不进仓库。

| 名称 | 说明 |
|------|------|
| `NEXTAUTH_URL` | 站点公网地址，不带末尾斜杠 |
| `NEXTAUTH_SECRET` | 会话签名，用 `openssl rand -hex 32` 生成新的值。旧值的处理见「从 Vercel 迁移」 |
| `CREDENTIALS_ENCRYPTION_KEY` | 平台凭据的加密密钥，用 `openssl rand -hex 32` 生成。**另存一份**，丢失后凭据只能重新填写 |
| `INSTALL_SECRET` | 安装、升级、创建第一个管理员时使用。必须用 `openssl rand -hex 32` 生成，不要用自己想的口令 |
| `CRON_TICK_SECRET`、`FLOW_WORKER_SECRET` | 内部定时任务和队列使用 |
| `TURSO_DATABASE_URL`、`TURSO_AUTH_TOKEN` | 主库。令牌在数据库自己的页面点 Create Token 生成，不要用账号设置里的 API Tokens |
| `KV_REST_API_URL`、`KV_REST_API_TOKEN` | Redis REST，用可写令牌 |

其他可选变量见 [ENV_WHITELIST](../ENV_WHITELIST.md)。

构建目录里不能有 `.env*` 文件（`.env.example` 除外），否则内容会被写进构建产物；`pnpm cf:build` 会检查。

本地预览时把同样的名称写进 `.dev.vars`（已忽略），然后运行 `pnpm cf:preview`。

## 首次部署

```bash
pnpm install
npx wrangler login
pnpm cf:build
npx wrangler deploy --secrets-file <密钥文件>   # 首次部署连同密钥一起提交，完成后删除该文件
```

之后更新运行 `pnpm cf:deploy`；单独改某个密钥用 `npx wrangler secret put <名称>`。

- 全新数据库：打开 `/install`，用 `INSTALL_SECRET` 建表，再到 `/sign-up` 用同一个密钥创建管理员。
- 已有数据库：直接用原账号登录。

定时任务和异步队列由 `wrangler.jsonc` 里每分钟一次的 Cron 触发，不需要外部定时服务。

## 从 Vercel 迁移

两边连同一个数据库，旧版本读不懂加密后的凭据，所以**先暂停 Vercel 项目，之后也不要恢复旧版本**。

1. 在 Vercel 暂停项目，停掉调用它的外部定时服务。
2. 准备密钥文件。导出的文件和输出的文件都放在仓库目录之外：

   ```bash
   npx vercel link
   npx vercel env pull ../serverless-bot-vercel.env --environment=production
   pnpm secrets ../serverless-bot-vercel.env https://serverless-bot.<子域>.workers.dev ../serverless-bot-secrets.json
   ```

   脚本沿用数据库和 Redis 的地址，其余密钥重新生成，只显示变量名。Secret 和 Sensitive 类型的变量导不出来，文件里只有空值或 `[SENSITIVE]`，脚本会列出这些名称，到 Turso 或 Upstash 控制台查到后补进导出的文件。`AGENTS_ENCRYPTION_KEY` 出现在列表里时也要补上原来的值，否则模型 API Key 读不出来。旧的 `NEXTAUTH_SECRET` 找不到时，在命令末尾加 `--without-old-secret`，部署后重新填写模型 API Key。导出的文件里是明文密钥，不要发给别人。

   文件里还有 `NEXTAUTH_SECRET_PREVIOUS`，值是 Vercel 上原来的 `NEXTAUTH_SECRET`，用来读取旧版本加密的模型 API Key。旧站设置过 `AGENTS_ENCRYPTION_KEY` 时也要带上。
3. 按「首次部署」用这个密钥文件部署到 `*.workers.dev` 地址，然后删除两个文件。用原账号重新登录，核对机器人、流程和定时任务。
4. 检查「设置 → 认证」的注册开关。以前保存过认证设置的站点会保留原来的值；正式开放前先保持关闭。
5. 加密以前的明文凭据（可重复执行）：

   ```bash
   curl -X POST https://<站点>/api/install/encrypt-credentials -H "x-install-secret: <INSTALL_SECRET>"
   ```

   `failed` 应为空，不为空的行会原样保留；`skipped` 不为 0 时再执行一次。
6. `failed` 为空后删除 `NEXTAUTH_SECRET_PREVIOUS` 和 `AGENTS_ENCRYPTION_KEY`。
7. 确定正式域名后更新 `NEXTAUTH_URL`，ProfileHub 客户端的回调地址和用户事件 Webhook 地址也要换成新域名。
8. 逐个平台重置机器人的 token，填到新站，再把 Webhook 地址改到新域名，每改一个就发一条消息确认。**这一步才会切换线上流量。**

## 更换加密密钥

把旧值放到 `CREDENTIALS_ENCRYPTION_KEY_PREVIOUS`，新值放到 `CREDENTIALS_ENCRYPTION_KEY`，部署后执行上面的加密接口，`failed` 为空后删除旧值。

更换 `NEXTAUTH_SECRET` 会让所有人重新登录。还没有执行过加密接口时，把旧值放到 `NEXTAUTH_SECRET_PREVIOUS`，执行后再删除。

## 认证设置页打不开

库里保存的认证设置格式不对时，设置页会报错，程序不会用默认值覆盖它；应急管理员的密码登录不受影响。先在数据库里把坏掉的一行改名留底，再到设置页重新填写 ProfileHub 和邮件设置：

```sql
UPDATE auth_settings SET id = 'broken-backup' WHERE id = 'default';
```

之后使用默认设置，注册是关闭的。重新填好后删除 `broken-backup` 这一行：里面可能有明文密钥，加密接口也会一直把它列在 `failed` 里。

## 限制

- 流程里的正则用 RE2 引擎执行，避免个别写法耗尽 CPU。不支持先行断言 `(?=…)` 和反向引用 `\1`：用了它们的触发器不会命中，提取步骤会报错，需要改写。被匹配的文本最长 10 万字符，展开后过大的正则或过多次的全局匹配会报错。
- 登录限流依赖 Redis，出错时放行。同一账号从同一 IP 每 15 分钟最多尝试 10 次。
- 平台必须能在几秒内收到响应；耗时长的流程请在平台参数里打开异步处理，每分钟处理一次。
- `src/proxy.ts` 里不要引入数据库等外部依赖，OpenNext 目前不支持。
- 修改 `migrations/*.sql` 或 `docs/` 后运行 `pnpm embed`，它们会被编译进程序。
