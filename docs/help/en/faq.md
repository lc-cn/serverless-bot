# FAQ

## The bot doesn’t reply

Check in this order:

1. Whether “Running” is shown next to the bot’s name. If it says “Paused”, turn on the switch next to it. If it says “Nothing to do yet”, open “Replies” and choose how it answers.
2. Whether there is a notice at the top of the bot page. If it says messages aren’t being received, choose “Reconnect”. If it says “One step left”, enter the address on the platform’s side.
3. Whether the message is under “Recent messages” on the “Overview” page. If not, the platform may not have sent it, a wrong secret may have caused it to be rejected, or it was a group message that didn’t mention the bot (see step 5). If it says nothing was set up for it, the usual answer is “No reply” and none of your words came up.
4. Whether you have taken over the chat. If so, choose “Hand back to the bot”.
5. In groups, whether “Stay quiet in groups” is on at the bottom of “Replies”. When it is, messages that don’t mention the bot only get a reply when one of your words comes up. By default Telegram bots can’t see ordinary group messages either. Turn off Group Privacy in `@BotFather`, then add the bot to the group again.

## WeChat replies are slow or missing

AI answers work on unverified accounts too. Answers ready within 14 seconds go straight to the person. For slower or very long ones, they are asked to reply “1” to see the answer or the rest. Verified accounts can add this server’s IP to the account’s IP allowlist, and slow answers are then sent automatically. If answers are often slow, use a faster model, or fixed text for common questions.

## The AI got it wrong

Put the correct content in “What the AI refers to”, and tell the AI under “Tell the AI how to answer” what to say when it doesn’t know. AI can still make mistakes, so hand over to a person for money, contracts and other important matters.

## Who pays for the model

AI answers use your own model API key, and the provider bills you directly. If the site offers built-in AI, you can also choose a built-in model. It uses your monthly allowance, shown under “Plan & usage”. You can cap the questions per person per day to control the cost.

## Your data

- Bot tokens and model keys are stored encrypted. The full value isn’t shown again after you save it.
- In the console, only you can see your documents and settings. Your chats and customer details are visible to you and the people you invited to help answer. The operator can reach the database when maintaining the server.
- When the AI answers, the person’s message, recent chat history (if memory is on) and related passages are sent to the model provider you chose.
- Questions the AI couldn’t answer are saved for you to see: the latest 100 per bot, without who asked.
- Deleting a bot also deletes its chats, documents and stats.

## Delete your account

It’s at the bottom of your profile page. This deletes your bots, chats, documents, flows and model keys. It can’t be undone. The operator’s activity records, such as when a bot was created, are kept for security checks.
