# Getting started

It takes three steps to go from connecting a bot to automatic replies. The guide opens the first time you sign in. You can reopen it from “Getting started” on the left.

## Step 1: Connect a bot

Choose a platform, then enter the credentials it gave you.

### Telegram

1. Find `@BotFather` in Telegram, send `/newbot` and follow the prompts.
2. Copy the Bot Token it returns, paste it here and save.

The bot connects by itself. You don’t need to enter an address anywhere.

### WeChat Official Account

1. Sign in to the WeChat Official Accounts platform. Get the AppID and AppSecret from Development > Basic configuration.
2. Enter them here with a Token of your choice, and save.
3. Copy the address on the bot page into the URL field of the platform’s server configuration. The Token must match the one you entered here. In compatible or secure mode, enter the EncodingAESKey here too.

WeChat waits up to 5 seconds. AI answers often take longer. Later replies need the customer service message API, so your account must have access to it and this server’s IP on its allowlist.

### QQ

1. Create a bot on the QQ Open Platform and get its AppID and AppSecret.
2. Enter them here and save.
3. Copy the address on the bot page into the callback address in the platform’s development settings.
4. Under event subscriptions, select private messages (C2C_MESSAGE_CREATE) and group mentions (GROUP_AT_MESSAGE_CREATE). Without them the bot receives nothing.

### Discord

1. Create an application in the Discord Developer Portal. Get the Public Key and Bot Token.
2. Enter them here and save.
3. Copy the address on the bot page into the application’s Interactions Endpoint URL.

Discord only sends slash commands to the bot. Create a command on the Discord commands page first, then add an auto reply for it.

## Step 2: Choose how to reply

- **Fixed text**: the same message every time. Good for opening hours, addresses and prices.
- **AI answer**: written by a language model. You need your own model API key, and the provider bills you directly. If the site offers built-in AI, you can choose a built-in model and skip the key.

With a keyword, the bot replies only to messages that contain it. Without one, it replies to every message.

## Step 3: Try it

Send a message in the guide to see the reply. Nothing is sent to the chat platform. When you’re happy with it, try once in a real chat.

Next, see [Set up auto replies](/docs/help/replies).
