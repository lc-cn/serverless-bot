# FAQ

## The bot doesn’t reply

Check in this order:

1. The connection status on the bot page. If Telegram shows “Not connected”, choose “Reconnect”. For other platforms, make sure the address is entered on the platform’s side.
2. Whether the message is in the “Run log”. If not, the platform never sent it. If it says no flow handled it, no auto reply matched.
3. Whether the auto reply is turned off, or the chat is paused.
4. In groups, whether “respond only when mentioned or replied to” is on. By default Telegram bots can’t see ordinary group messages either. Turn off Group Privacy in `@BotFather`, then add the bot to the group again.

## WeChat replies are slow or missing

WeChat waits only 5 seconds. Later replies need the customer service message API, and accounts without access won’t deliver them. Use a faster model, or fixed text for common questions.

## The AI got it wrong

Put the correct content in “Knowledge”, and tell the AI in its instructions what to say when it doesn’t know. AI can still make mistakes, so hand over to a person for money, contracts and other important matters.

## Who pays for the model

AI answers use your own model API key, and the provider bills you directly. You can cap the questions per person per day to control the cost.

## Your data

- Bot tokens and model keys are stored encrypted. The full value isn’t shown again after you save it.
- In the console, only you can see your chats, documents and settings. The operator can reach the database when maintaining the server.
- When the AI answers, the person’s message, recent chat history (if memory is on) and related passages are sent to the model provider you chose.
- Deleting a bot also deletes its chats, documents and stats.

## Delete your account

It’s at the bottom of your profile page. This deletes your bots, chats, documents, flows and model keys. It can’t be undone.
