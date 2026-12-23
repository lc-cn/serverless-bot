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
| `NEXTAUTH_SECRET` | 从现有站点迁移时**必须与原来相同**，否则旧的登录状态和已加密的 API Key 失效 |
| `CREDENTIALS_ENCRYPTION_KEY` | 平台凭据的加密密钥，用 `openssl rand -hex 32` 生成。**另存一份**，丢失后凭据只能重新填写 |
| `INSTALL_SECRET` | 安装、升级、创建第一个管理员时使用 |
| `CRON_TICK_SECRET`、`FLOW_WORKER_SECRET` | 内部定时任务和队列使用 |
| `TURSO_DATABASE_URL`、`TURSO_AUTH_TOKEN` | 主库 |
| `KV_REST_API_URL`、`KV_REST_API_TOKEN` | Redis REST，用可写令牌 |

其他可选变量见 [ENV_WHITELIST](../ENV_WHITELIST.md)。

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

1. **先更新 Vercel 上的程序到同一版本**，并在 Vercel 设置与 Cloudflare **相同**的 `NEXTAUTH_SECRET` 和 `CREDENTIALS_ENCRYPTION_KEY`。旧版本读不懂加密后的凭据，两边版本或密钥不同时，在一边保存的机器人会让另一边报错。
2. 把 Worker 部署到 `*.workers.dev` 地址，登录后核对机器人、流程和定时任务。
3. 检查「设置 → 认证」的注册开关。以前保存过认证设置的站点会保留原来的值。
4. 确定正式域名后更新 `NEXTAUTH_URL`，第三方登录的回调地址也要加上新域名。Passkey 绑定域名，换域名后需要重新添加。
5. 逐个平台把 Webhook 地址改到新域名，每改一个就发一条消息确认。**这一步才会切换线上流量**，改回旧地址即可退回。
6. 停掉原来调用 Vercel 的外部定时服务。两边同时触发时，同一个定时任务也只会执行一次。
7. 稳定后执行一次加密，把以前的明文凭据变成密文（可重复执行）：

   ```bash
   curl -X POST https://<站点>/api/install/encrypt-credentials -H "x-install-secret: <INSTALL_SECRET>"
   ```

   返回里的 `failed` 应为空；`skipped` 不为 0 时再执行一次。执行后不能再退回到不支持加密的旧版本。

## 更换加密密钥

把旧值放到 `CREDENTIALS_ENCRYPTION_KEY_PREVIOUS`，新值放到 `CREDENTIALS_ENCRYPTION_KEY`，部署后执行上面的加密接口，`failed` 为空后删除旧值。

更换 `NEXTAUTH_SECRET` 会让所有人重新登录。更换前先设置 `CREDENTIALS_ENCRYPTION_KEY` 并执行一次加密接口，否则由它派生密钥加密的内容会读不出来。

## 限制

- 平台必须能在几秒内收到响应；耗时长的流程请在平台参数里打开异步处理，每分钟处理一次。
- `src/proxy.ts` 里不要引入数据库等外部依赖，OpenNext 目前不支持。
- 修改 `migrations/*.sql` 或 `docs/` 后运行 `pnpm embed`，它们会被编译进程序。
