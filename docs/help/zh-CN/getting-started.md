# 开始使用

第一次登录会直接打开添加机器人的页面。之后在“我的机器人”里点“添加机器人”。

## 接入机器人

选平台，把平台给你的内容粘贴进来，点“接入”。

### Telegram

1. 在 Telegram 里找到 `@BotFather`，发送 `/newbot`，按提示起名字。
2. 复制它返回的 Bot Token，粘贴进来，点“接入”。

机器人的名称会自动填好，也不用再填别的地址。

### 微信公众号

1. 登录微信公众平台，在“开发”里的“基本配置”找到 AppID 和 AppSecret，粘贴进来，点“接入”。
2. 机器人页面会给出一个地址和一个 Token，把它们填到公众平台“服务器配置”的 URL 和 Token。加解密方式选“明文模式”最省事；选另外两种时，还要把 EncodingAESKey 填到机器人的“设置”里。

没有认证的公众号也能用 AI 回答。14 秒内的回答会直接发给对方；更慢或太长时，会请对方回复“1”查看答案或后面的部分。已认证的公众号可以把本站服务器的 IP 加入公众平台的 IP 白名单，慢的回答就会自动发出。

### QQ

1. 在 QQ 开放平台创建机器人，把 AppID 和 AppSecret 粘贴进来，点“接入”。
2. 把机器人页面给出的地址填到开放平台“开发设置”里的回调地址。
3. 在“事件订阅”里勾选单聊消息（C2C_MESSAGE_CREATE）和群聊 @ 消息（GROUP_AT_MESSAGE_CREATE），否则机器人收不到消息。

### LINE

1. 在 LINE Official Account Manager 创建官方账号（个人就能开），在“设置”→“Messaging API”里启用。
2. 到 LINE Developers Console 打开这个 Channel，复制 Basic settings 页的 Channel secret，和 Messaging API 页最下面的 Channel access token，粘贴进来，点“接入”。
3. 接收地址会自动填好。在 Messaging API 页打开“Use webhook”，再到 LINE Official Account Manager 关掉自动回应，免得同一句话回两次。

想让机器人进群，还要打开“Allow bot to join group chats”。对方说话后 1 分钟内的第一次回复不收费；更晚的回复、定时消息和群发会占用 LINE 套餐每月的免费条数。

### Discord

1. 在 Discord Developer Portal 创建应用，把 Bot Token 和 Public Key 粘贴进来，点“接入”。
2. 把机器人页面给出的地址填到应用的“Interactions Endpoint URL”。

Discord 只会把斜杠命令发给机器人，需要先创建命令。机器人的“回复”页有入口。

## 设置怎么回答

接入后会打开机器人页面，在“平时怎么回答”里选一种：

- **AI 回答**：由大模型生成回答。需要你自己的模型密钥，费用由模型厂商向你收取。平台启用内置 AI 时，可以直接选内置模型，不用填密钥。
- **固定内容**：每次都回你写好的话。写几句的话，每次随机发一句。
- **不回复**：平时不说话，只在说到某些词时回复。

旁边的“试一试”可以马上看效果，不会发到聊天平台。

保存后马上生效，不用再点开始。到真实的聊天里发一条消息看看。想让它先别说话时，关掉右上角的开关，随时可以再打开。

接下来可以看[设置自动回复](/docs/help/replies)。
