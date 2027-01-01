# Getting started

The first time you sign in, the page for adding a bot opens right away. Later, choose “Add a bot” under “My bots”.

## Connect a bot

Choose a platform, paste what it gave you, and choose “Connect”. Each platform has its own section below, so read only the one you use. Not sure? For your own website, or just a link to send to customers, choose website chat.

Connecting the same bot again doesn’t add a second one. It only updates the key.

### Telegram

If the page shows “Open Telegram”, you don’t need to copy a token:

1. Choose it, or scan the code with your phone, then tap Start in Telegram.
2. Tap “Create a bot”, pick a name and confirm.
3. Enter the 6-digit code you receive on the page. Never share it: anyone who has it can control your bot.

If you already have a bot, choose “I have a token”. If you don’t see “Open Telegram”, connect this way too:

1. Find `@BotFather` in Telegram, send `/newbot` and follow the prompts. For an existing bot, send `/token`.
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

### Website chat

A chat window on your own website. No other account or keys needed.

1. Choose “Website chat”, give it a name and connect.
2. On the “Chat window” page, copy the code and paste it before `</body>` on your page. A chat button appears in the corner.
3. No website? Copy the “Chat link” and send it to customers, or put it in a menu or a QR code.

The same page sets the colour, icon, position and welcome message, and your business details, opening hours and contacts, with a live preview. Links on your page that point to the chat link open the window.

To put the chat link on your own domain, enter a subdomain such as `chat.example.com` under “Use your own domain” on the same page, then add the CNAME record it shows where you bought the domain. Once the check passes, a certificate is set up for you, usually within minutes, and the chat link changes to your domain. The old link keeps working. If you don’t see this option, this site hasn’t turned it on.

Visitors don’t sign in. The same browser shows the earlier conversation on the next visit. Another device, or cleared browser data, counts as a new visitor. Pictures from visitors are kept for 3 days. The bot can’t message or broadcast to visitors who haven’t written.

### QQ

Choose QQ to see a QR code. Scan it with QQ on your phone, choose a bot or create one, and confirm. That’s all: there are no keys to copy and no address to fill in. Scanning the same bot again updates its key and doesn’t add a second one.

If you can’t scan, choose “Enter the AppID instead” and paste the AppID and AppSecret from Development settings on the QQ Open Platform. If the bot already has a callback address for another service there, remove it first, or messages may keep going to that service.

If there is no QR code, follow these steps. If the bot is already added but its page says nothing has arrived from the platform yet, start at step 2:

1. Create a bot on the QQ Open Platform. Paste its AppID and AppSecret here and choose “Connect”.
2. Copy the address on the bot page into the callback address in the platform’s development settings.
3. Under event subscriptions, select the events. If unsure, select them all. Private messages (C2C_MESSAGE_CREATE) and group mentions (GROUP_AT_MESSAGE_CREATE) are required, or the bot receives nothing. The welcome message needs FRIEND_ADD.

In groups the bot only receives messages that mention it. To let it hear everything, select GROUP_MESSAGE_CREATE, then ask the group owner to open the bot in the member list in QQ on a phone and allow it to receive all messages. To accept join requests, delete messages or mute people, the bot has to be a group admin. To remove people, the owner has to turn on “移除群成员” (remove members).

Bots of individual developers can only join groups where the developer is the owner or an admin. Letting anyone add the bot needs a verified business account.

### LINE

1. Create an official account in LINE Official Account Manager (individuals can), then enable the Messaging API under Settings.
2. Open the channel in the LINE Developers Console. Copy the Channel secret from Basic settings and the Channel access token from the bottom of the Messaging API tab, paste them here and choose “Connect”.
3. The address is filled in for you. Turn on “Use webhook” on the Messaging API tab, then turn off auto-response in LINE Official Account Manager so people don’t get two replies.

To use the bot in groups, also turn on “Allow bot to join group chats”. The first reply within 1 minute of a message is free. Later replies, automatic messages and broadcasts use the monthly allowance of your LINE plan.

### Discord

1. Create an application in the Discord Developer Portal. On its Bot page choose “Reset Token”, paste the token here and choose “Connect”. The address and the command for asking questions are set up for you.
2. On the bot page choose “Add to server” and pick your server.

People can talk to it in three ways:

- Type `/ask` and a question, with a picture or a file if they like. With “private” on, only they see the answer.
- Right-click a message and choose “Ask the bot” under Apps.
- Choose “Reply” under one of the bot’s answers to keep going.

Normally Discord only passes commands and buttons to the bot. To let people message it directly, mention it in a channel, or be greeted when they join, turn on “Listen to channel messages” in the bot’s “Settings”. The two permissions it needs are turned on for you. If the page says one is still off, turn it on in the developer portal as described there. The bot receives everything said in the channels it can see and keeps it under “Chats”. To keep it out of a channel, remove its access in Discord.

To add your own commands or right-click actions, open “Discord commands”.

## Choose how it answers

After connecting, the bot page opens. Under “How it usually answers”, choose one:

- **AI answers**: written by a language model. You need your own model API key, and the provider bills you directly. If the site offers built-in AI, you can choose a built-in model and skip the key.
- **Fixed text**: replies with what you wrote. If you write several, it sends one at random.
- **No reply**: stays quiet unless certain words come up.

“Try it” next to it shows the result right away. Nothing is sent to the chat platform.

It works as soon as you save. Send a message in a real chat to check. To keep the bot quiet for a while, turn off the switch next to its name. You can turn it back on at any time.

Next, see [Set up auto replies](/docs/help/replies). If the bot is only for you, see [Your own assistant](/docs/help/assistant).
