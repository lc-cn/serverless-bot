# ProfileHub 登录与管理员

所有人都用 ProfileHub 登录。名称、头像、邮箱、密码、Passkey 和角色都在 ProfileHub 里管理，本站不再维护。

本站只保留一个例外：安装时用安装密钥创建的第一个管理员可以用密码登录，叫**应急管理员**。ProfileHub 打不开或设置填错时，从登录页的「网站管理员入口」进来。

## 接入

1. 在 ProfileHub 创建应用和机密客户端：
   - 回调地址：`https://你的域名/api/auth/callback/profilehub`
   - 用户事件 Webhook 地址：`https://你的域名/api/webhooks/oneid`
   - Webhook Secret：自己定一串随机字符，例如用 `openssl rand -hex 32` 生成
   - 权限范围：`openid`、`profile`、`email`；要用角色决定管理员时，再加 `offline_access` 和 `permissions`
2. 在本站 **设置 → 认证** 填写 ProfileHub 地址、Client ID、Client Secret 和用户事件通知密钥（与 Webhook Secret 相同），启用后保存。
3. 回到 ProfileHub（现名 OneID）的接入配置页，点 Webhook 的测试按钮，返回 200 就是通了。

账号在 OneID 停用、恢复、删除、修改密码或选择“退出所有应用”后，OneID 会发来通知，本站让他已有的登录全部失效，要重新登录。通知密钥没填时本站不处理通知，OneID 会重试，最长 72 小时。

「允许新用户进来」关闭时，只有已经登录过本站的 ProfileHub 账号能登录。

## 由 ProfileHub 决定谁是管理员

1. 先确认客户端已允许 `offline_access` 和 `permissions`。没有允许就填角色，所有人都无法用 ProfileHub 登录，只能应急登录后改回来。
2. 在 ProfileHub 的这个应用里建一个角色，记下它的编码（例如 `admin`），分配给要当管理员的人。
3. 在本站 **设置 → 认证** 的「管理员的角色编码」填入这个编码。本站必须已有应急管理员才能保存。

- 新授予的角色，对方重新登录后生效。
- 收回的角色，几分钟内失效。
- ProfileHub 暂时连不上时，已确认过的管理员最多继续用一小时。
- 没有这个角色的人都是普通用户，只能管理自己的机器人和被邀请加入的机器人。
- ProfileHub 的刷新令牌到期后（默认 30 天），管理员要重新登录一次。
- 这一项留空时，沿用本站原来保存的超级管理员。

## 从旧版升级

旧版的本站注册、Passkey 和 GitHub / Google / GitLab 登录已经去掉。

- **升级前**请每个人登录一次，在「个人设置」关联 ProfileHub。没关联的账号升级后登录不了；为了安全，不会按邮箱自动合并。
- 唯一的管理员没有密码时，升级后打开 `/sign-up`，用安装密钥创建一个应急管理员。
- 除超级管理员外，旧版的其他角色（管理员、操作员、查看者和自定义角色）都变成普通用户。
