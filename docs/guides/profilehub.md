# ProfileHub 登录与管理员

所有人都用 ProfileHub 登录。名称、头像、邮箱、密码、Passkey 和角色都在 ProfileHub 里管理，本站不再维护。

本站只保留一个例外：安装时用安装密钥创建的第一个管理员可以用密码登录，叫**应急管理员**。ProfileHub 打不开或设置填错时，从登录页的「管理员应急登录」进来。

## 接入

1. 在 ProfileHub 创建应用和机密客户端：
   - 回调地址：`https://你的域名/api/auth/callback/profilehub`
   - 停用通知地址（back-channel logout）：`https://你的域名/api/auth/oauth/profilehub/logout`
   - 权限范围：`openid`、`profile`、`email`；要用角色决定管理员时，再加 `offline_access` 和 `permissions`
2. 在本站 **设置 → 认证** 填写 ProfileHub 地址、Client ID 和 Client Secret，启用后保存。

「允许新用户进来」关闭时，只有已经登录过本站的 ProfileHub 账号能登录。

## 由 ProfileHub 决定谁是管理员

1. 先确认客户端已允许 `offline_access` 和 `permissions`。没有允许就填角色，所有人都无法用 ProfileHub 登录，只能应急登录后改回来。
2. 在 ProfileHub 的这个应用里建一个角色，记下它的编码（例如 `admin`），分配给要当管理员的人。
3. 在本站 **设置 → 认证** 的「管理员的角色编码」填入这个编码。本站必须已有应急管理员才能保存。

- 新授予的角色，对方重新登录后生效。
- 收回的角色，几分钟内失效。
- ProfileHub 暂时连不上时，已确认过的管理员最多继续用一小时。
- 没有这个角色的人都是普通用户，只能管理自己的机器人和被邀请加入的机器人。
- 这一项留空时，沿用本站原来保存的管理员。
