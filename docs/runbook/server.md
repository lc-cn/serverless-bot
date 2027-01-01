# 部署到自己的服务器

一个 Docker 容器运行整个程序，前面用 Nginx 提供 HTTPS。定时任务和异步队列由程序自己每分钟触发，不需要另配 crontab。数据库和 Redis 可以继续用 Turso 和 Upstash，这样以后换到 Cloudflare 也不用搬数据。

## 前提

- x86-64 的 Linux、Docker、Nginx，以及一个解析到这台服务器的域名。
- 大约 250 MB 可用内存。平时占用约 125 MB，压测时最高约 233 MB；容器上限默认 320 MB。
- **不要在小内存服务器上构建**：合并到 `main` 后，GitHub Actions 会构建镜像并推送到 `ghcr.io/<所有者>/<仓库>:<提交 SHA>`。不要推送在本机构建的镜像，目录里没被 `.dockerignore` 排除的文件会一起进去。

## 准备密钥

在自己的电脑上、仓库目录里运行。所需变量见 [cloudflare.md 的「密钥」](./cloudflare.md#密钥)，两种部署方式相同。

1. 在仓库目录之外准备一个文件，写入 `TURSO_DATABASE_URL`、`TURSO_AUTH_TOKEN`、`KV_REST_API_URL`、`KV_REST_API_TOKEN`，从 Turso 和 Upstash 控制台复制。Turso 令牌要在数据库自己的页面点 Create Token 生成，不要用账号设置里的 API Tokens。从旧站迁移时，再写入旧的 `NEXTAUTH_SECRET`；旧站设置过 `AGENTS_ENCRYPTION_KEY` 时也写上。
2. 生成服务器用的密钥文件：

   ```bash
   pnpm secrets ../serverless-bot-old.env https://bot.example.com ../serverless-bot-app.env
   ```

   旧的 `NEXTAUTH_SECRET` 找不到或是全新部署时，在末尾加 `--without-old-secret`；以前保存的模型 API Key 需要重新填写。
3. 传到服务器，只有 root 能读：

   ```bash
   ssh <服务器> 'sudo install -d -m 700 /opt/serverless-bot && sudo install -m 600 /dev/stdin /opt/serverless-bot/app.env' < ../serverless-bot-app.env
   ```

4. 把 `CREDENTIALS_ENCRYPTION_KEY` 和 `INSTALL_SECRET` 存进密码管理器，再删除电脑上的两个文件。里面是明文密钥，不要发给别人。

## 部署和更新

把 `deploy/deploy.sh` 放到服务器的 `/opt/serverless-bot/`，然后：

```bash
sudo /opt/serverless-bot/deploy.sh ghcr.io/<所有者>/<仓库>:<提交 SHA>
```

脚本先拉镜像，再停旧版、启动新版，更新时会中断几秒。新版 90 秒左右仍不能响应或查不了数据库时，自动退回上一版。

```bash
sudo /opt/serverless-bot/deploy.sh --rollback   # 手动退回上一版
sudo docker logs --tail 100 serverless-bot      # 看日志
```

退回只换程序，不会退回数据库。更新带有新的数据库迁移时，页面会跳到 `/upgrade`，用 `INSTALL_SECRET` 执行。

修改 `app.env` 后要用同一个镜像重新运行 `deploy.sh` 才会生效。

## Nginx

以 `deploy/nginx.conf.example` 为模板新建一个独立的配置文件，不要改动其他站点。

```bash
sudo nginx -t && sudo systemctl reload nginx
```

- 容器只监听 `127.0.0.1:3100`，不要把这个端口对外开放，也不要把其他容器接到 `serverless-bot` 网络：它们能绕过 Nginx。
- 登录限流靠 Nginx 写入的 `X-Real-IP` 区分来源。前面还有一层 CDN 时，先用 `real_ip` 模块还原真实 IP，否则所有人共用一份限额。
- `/api/hook/` 是自动消息的接收地址，地址里带着钥匙。这一段要关掉访问日志和错误日志，模板里已经写好；改之前的配置要补上这一段，再开放自动消息。前面有 CDN 的，那里的日志也要关。

## 网页聊天的自定义域名

可选。商家在机器人的“窗口”页填自己的域名，加一条 CNAME 指到这里，服务器自动办证书。需要装好 certbot，并且已经用它办过证书（有 Let's Encrypt 账号，自带的续期任务在运行，续期后会重新加载 Nginx）。

1. 加一条泛解析，例如 `*.c.example.com`，指向这台服务器。不要开 CDN 代理。
2. 把 `deploy/web-chat-domains.sh` 放到 `/opt/serverless-bot/`，每分钟运行一次：

   ```bash
   echo '* * * * * root /opt/serverless-bot/web-chat-domains.sh 2>&1 | logger -t web-chat-domains' | sudo tee /etc/cron.d/web-chat-domains
   ```

3. 在 `app.env` 里写上 `WEB_CHAT_CNAME_BASE=c.example.com`，用同一个镜像重新运行 `deploy.sh`。

脚本只写 `/etc/nginx/conf.d/web-chat-domains.conf` 和名字以 `web-chat-` 开头的证书，不动其他站点；`nginx -t` 不通过就放回原来的配置。自定义域名上只能打开聊天页，打不开控制台。办不成的隔 15 分钟再试，原因用 `sudo journalctl -t web-chat-domains` 看。

`app.env` 里去掉或改错 `WEB_CHAT_CNAME_BASE`，一分钟内所有自定义域名都会停用；改回来就恢复。

不想用了：从 `app.env` 去掉这个变量并重新运行 `deploy.sh`，删掉 `/etc/cron.d/web-chat-domains` 和上面那个 Nginx 配置文件，重新加载 Nginx，再用 `sudo certbot delete` 删掉名字以 `web-chat-` 开头的证书。

## 首次上线

- 全新数据库：打开 `/install`，填 `INSTALL_SECRET` 开始安装，再用同一个密钥创建管理员。安装完成前，日志里每分钟会有一次定时任务报错，不用处理。
- 从旧站迁移：先停掉旧站，再按 [cloudflare.md 的「从 Vercel 迁移」](./cloudflare.md#从-vercel-迁移)第 4 步起操作。删除旧密钥时改 `app.env`，再重新运行 `deploy.sh`；停着的 `serverless-bot-previous` 容器还保留着旧的环境变量，确认新版正常后用 `sudo docker rm serverless-bot-previous` 删除。

## 换到 Cloudflare

用同一个数据库、Redis 和密钥按 [cloudflare.md](./cloudflare.md) 部署，再把域名指过去，Webhook 地址不用改。`CREDENTIALS_ENCRYPTION_KEY` 必须沿用原来的值。确认正常后停掉服务器上的容器；两边短时间同时运行时，同一次定时任务只会执行一次。
