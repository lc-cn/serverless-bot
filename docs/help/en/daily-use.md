# Daily use

## Take over a chat

“Chats” on the bot page shows the messages from every person and group.

- When you reply in a private chat, auto replies pause there for 1 hour, so you and the bot don’t talk at the same time.
- You can also pause auto replies until you resume them.
- Group chats don’t pause by themselves. Pause them by hand when needed.

Some platforms limit messages a bot sends by itself, so a reply to an old chat may fail. The page shows the reason.

- **WeChat**: your account needs access to the customer service message API, and the person must have contacted you in the last 48 hours.
- **QQ**: you can reply a few times within 60 minutes of the person’s message (5 minutes in channels). After that it counts as a message from the bot, which the platform limits.
- **Discord**: the bot needs permission to post in that channel.

Pausing affects only that conversation. Everyone else still gets auto replies.

## Scheduled messages

Under “Scheduled messages”, choose “New scheduled message”, then pick the bot, who to send to, the message and the time. For example, remind a group every morning at 9.

“Send to” lists the people and groups that have talked to the bot. For anyone else, enter their ID from the platform. Times use your computer’s time zone, and you can change it.

WeChat only delivers to people who contacted you in the last 48 hours. QQ limits how often a bot can message first, and messages over the limit aren’t delivered.

## Failure notices

If a message wasn’t handled in the last 24 hours, the bot page shows the reason and what to do. Once the problem is fixed, the notice goes away when the reply that failed works again, or after 24 hours.

If “Email me when replies fail” is on, you also get an email, at most one every 6 hours. This needs an email address on your account and outgoing mail set up on this site.

Common causes:

- **The key was rejected**: check that the model API key is correct and hasn’t expired.
- **Out of credit or too many requests**: check the balance and limits with your model provider.
- **Model not found**: check the model name and API address.

## See how it’s going

“Activity” on the bot page shows messages, people, auto replies and failures over the last 7 or 30 days. Below that is each recent message and whether the bot replied.
