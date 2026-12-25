# Getting started

The first time you sign in, the page for adding a bot opens right away. Later, choose “Add a bot” under “My bots”.

## Connect a bot

Choose a platform, paste what it gave you, and choose “Connect”.

### Telegram

1. Find `@BotFather` in Telegram, send `/newbot` and follow the prompts.
2. Copy the Bot Token it returns, paste it here and choose “Connect”.

The bot’s name is filled in for you, and you don’t need to enter an address anywhere.

#### Let the bot answer from your own account

If customers message you personally, connect the bot to your account. Telegram Premium isn’t needed:

1. In `@BotFather`, pick the bot and turn on “Business Mode” in its settings (it may be called “Secretary Mode”).
2. In your own Telegram settings, find “Chat Automation” or “Chatbots” and enter the bot’s username.
3. Choose which chats it can see. We suggest leaving out your contacts. Then allow it to reply to messages.
4. Go back to the bot’s “Settings”, refresh the page and choose “Allow”. If someone else connects your bot to their account, they show up here too. The bot does nothing for them unless you allow it.

Once connected, the bot’s “Settings” show whose account it is on, and those chats appear under “Chats”. When you answer someone yourself, the bot stays quiet in that chat for an hour. It answers the same person at most 40 times an hour. It can’t message people who have been silent for 24 hours, and broadcasts skip them.

### WeChat Official Account

1. Sign in to the WeChat Official Accounts platform. Copy the AppID and AppSecret from Development > Basic configuration, paste them here and choose “Connect”.
2. The bot page gives you an address and a token. Enter them as the URL and Token in the platform’s server configuration. Plaintext mode is the simplest encryption option. For the other two, also enter the EncodingAESKey in the bot’s “Settings”.

AI answers work on unverified accounts too. Answers ready within 14 seconds go straight to the person. For slower or very long ones, they are asked to reply “1” to see the answer or the rest. Verified accounts can add this server’s IP to the account’s IP allowlist, and slow answers are then sent automatically.

### QQ

1. Create a bot on the QQ Open Platform. Paste its AppID and AppSecret here and choose “Connect”.
2. Copy the address on the bot page into the callback address in the platform’s development settings.
3. Under event subscriptions, select private messages (C2C_MESSAGE_CREATE) and group mentions (GROUP_AT_MESSAGE_CREATE). Without them the bot receives nothing.

### LINE

1. Create an official account in LINE Official Account Manager (individuals can), then enable the Messaging API under Settings.
2. Open the channel in the LINE Developers Console. Copy the Channel secret from Basic settings and the Channel access token from the bottom of the Messaging API tab, paste them here and choose “Connect”.
3. The address is filled in for you. Turn on “Use webhook” on the Messaging API tab, then turn off auto-response in LINE Official Account Manager so people don’t get two replies.

To use the bot in groups, also turn on “Allow bot to join group chats”. The first reply within 1 minute of a message is free. Later replies, scheduled messages and broadcasts use the monthly allowance of your LINE plan.

### Discord

1. Create an application in the Discord Developer Portal. Paste its Bot Token and Public Key here and choose “Connect”.
2. Copy the address on the bot page into the application’s Interactions Endpoint URL.

Discord only sends slash commands to bots, so create a command first. The bot’s “Replies” tab links to that page.

## Choose how it answers

After connecting, the bot page opens. Under “How it usually answers”, choose one:

- **AI answers**: written by a language model. You need your own model API key, and the provider bills you directly. If the site offers built-in AI, you can choose a built-in model and skip the key.
- **Fixed text**: replies with what you wrote. If you write several, it sends one at random.
- **No reply**: stays quiet unless certain words come up.

“Try it” next to it shows the result right away. Nothing is sent to the chat platform.

It works as soon as you save. Send a message in a real chat to check. To keep the bot quiet for a while, turn off the switch at the top right. You can turn it back on at any time.

Next, see [Set up auto replies](/docs/help/replies).
