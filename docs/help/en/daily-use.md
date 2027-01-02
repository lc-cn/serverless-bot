# Daily use

## Take over a chat

“Chats” on the bot page shows the messages from every person and group. Chats that need you are listed under “Waiting”, with the reason: they want a person, they filled in the details you asked for, they wrote outside your hours, the bot couldn’t answer, the reply failed, or nobody has answered yet. Choose “No reply needed” to clear one.

- After you reply, the bot stays quiet in that chat for 1 hour so you don’t both answer. To keep it stopped, choose “I’ll reply” first, then “Hand back” when you’re done.
- You can also choose “I’ll reply” first and take your time.
- When you’re done, choose “Hand back to the bot”. If no answer is needed, choose “No reply needed” and the bot also resumes.
- People who are clearly upset are marked “Upset” and listed first, with the reason. The AI notices this while answering, at no extra cost, and it can be wrong.
- When a notification reaches you in a private chat on Telegram, QQ, Discord or LINE, use the buttons under it instead of opening this site. “Reply”: your next message goes to them (on Discord you fill in a form). “Resume bot”: shown when the bot is stopped for them. “Skip reply”: they no longer count as waiting.
- You can also send “reply: your message”, or quote the notification on Telegram. If it isn’t clear who it’s for, you’re asked first, and nothing is sent until you choose.
- Group chats don’t pause by themselves. Choose “I’ll reply” when needed.

Some platforms limit messages a bot sends by itself, so a reply to an old chat may fail. The page shows the reason.

- **WeChat**: a reply goes out right away if your account has access to the customer service message API, this site’s server IP is on its allowlist, and the person contacted you in the last 48 hours. Otherwise your reply is saved and goes out with the next response when they write again within 7 days. The status shows under the message.
- **QQ**: within 60 minutes of the person’s message (5 minutes in channels) it counts as a reply. After that it counts as a message from the bot, with up to 1,000 a day for each person or group, fewer in channels. It isn’t delivered if the person or group owner turned these off.
- **Discord**: the bot needs permission to post in that channel.

Pausing affects only that conversation. Everyone else still gets auto replies.

### Reply faster

- **Saved replies**: keep the things you often say. Choose “Saved replies” or type `/` in the box, then a few letters to find one. The name is replaced with what you call this customer, and anything in 【】 must be filled in before sending.
- **AI draft**: the AI reads the chat and your documents and puts a draft in the box. Check and change it, then send. It never sends anything by itself. If your documents don’t cover the question, it tells you to check carefully.
- Enter sends, Shift + Enter starts a new line. If you switch to another chat, what you were writing is kept.

### Customer details

In private chats, the customer’s details are on the right. On smaller screens, choose “Details”.

- Only you and the people who help you answer see **your name for them**, **tags** and the **note**. You can search chats by name and tag.
- **Call them** is used in saved replies and AI drafts, so the customer does see it. If it’s empty, their name on the platform is used.
- When they leave their phone number or email and none is saved yet, it’s saved for you and shows up under “Customers”. If it’s unclear whose it is, or they mention another one later, you’re asked whether to save it. Numbers you change or remove aren’t picked up again.
- The AI writes the **summary** from the chat only when you ask, and it uses one AI request.
- Deleting the bot deletes these details too.

### Customer list

“Customers” on the left brings the customers of all your bots together: everyone who messaged privately, the phone numbers and other details they left, tags, notes and when they last wrote. Choose someone to open the chat.

- Search by name, phone, tag or note, or show only those who left details, one bot or one tag.
- **Export**: downloads the people you are looking at as a table for Excel or similar. Questions you added yourself, such as a pickup date, get their own column.
- People who only spoke in groups aren’t included.

### Follow-ups

Under “Follow-ups” in the customer’s details, choose “Plan one”, pick a time and write the text:

- **Send to them**: the bot sends it at that time. It isn’t sent if they write first, unless you turn that off. If it can’t be delivered, the chat is listed under “Waiting”.
- **Remind me**: the chat is listed under “Waiting” at that time, and you’re told wherever “Tell me when I’m needed” points. WeChat and website chat bots can’t start a message, so they only have reminders.

Flows that are waiting to go on are listed here too. Choose the cross to drop one. To have the bot do this by itself, for example asking again a day later, see “Continue later” in “Set up auto replies”.

### Answer together with others

In the bot’s “Settings”, find “People who help you answer”, choose “Invite someone” and send them the link. They sign in and choose “Join”. The link works for 7 days.

- They can see all of this bot’s chats, answer customers, edit customer details, and use AI drafts and summaries (counted in your usage). They can’t change the bot, broadcast, export or invite others.
- Whoever answers first, or chooses “I’ll reply”, handles that chat. You can hand it to someone else at the top of the chat, and show only “Mine” in the list. “No reply needed”, “Hand back to the bot” or three days without a reply clear it. If someone else is handling a chat, a note above the box tells you.
- Once others help you, replies written in the chat page show who wrote them. Customers don’t see this. WeChat replies that were saved for later and replies made from a notification in your chat app only show “A person”.
- To stop, choose the cross next to their name in the same place. They lose access right away, any open invitation link stops working, and what they wrote stays.

## Broadcast

Under “Chats”, choose “Broadcast”, write the message, choose who gets it, then check the preview and confirm. Send it now or set a time, for example for a holiday notice. You can cancel until then. You can send to everyone who has messaged the bot privately, or to only some of them. If you’ve tagged customers, you can choose people by tag. Groups are never chosen for you.

- Messages to people end with a line saying they can reply STOP. After that, broadcasts and automatic messages skip them, and normal replies still work. They can reply SUBSCRIBE to get them again.
- Pausing auto replies doesn’t stop a broadcast in progress. Choose “Stop” for that.
- Sending follows each platform’s speed limits. On QQ that is just under 30 a minute. You can close the page and it keeps going, or stop it and send the rest later.
- Choose “See who” under “Recent broadcasts” to see who got it, who didn’t and why. If several in a row fail, sending stops by itself.
- Each bot can send up to 10 broadcasts in 24 hours, one at a time.

On Discord you can only send to channels, because its rules don’t let bots message people who haven’t agreed. WeChat Official Accounts can only reply, so they can’t broadcast.

## Automatic messages

These used to be called “scheduled messages”; the ones you set up are still there. Open a bot, go to “Auto messages” and choose “New automatic message”, then pick when to send:

- **At a set time**: daily, weekly, monthly or just once. For example, remind everyone about the daily report at 9 every morning. Times use your local time zone, and you can change it.
- **A website posts something new**: paste an address and we tell you when a new notice or article appears. You can also paste a public GitHub project to follow its releases. The site needs to have a feed, as most blogs and news sites do; press “Check” to find out. We look about every 30 minutes, or every 5 minutes on the paid plan.
- **GitHub, a form or other software has news**: we give you a receiving address to paste into the other service. For example, hear about a sign-up as soon as the form is filled in. The address works like a key, so keep it private. If it leaks, change it and the old one stops working right away.
  - **GitHub** and **Gitee**: new releases, issues, pull requests and failed builds by default; code pushes only if you tick them. GitHub does not retry by itself: use Redeliver under Settings → Webhooks → Recent Deliveries.
  - **Jinshuju** (Professional plan) and **Feishu Base**: submit one yourself first. Every field we received is listed for you to tick and name. Until you choose and save, nothing is sent.
  - **Other software**: use the receiving address in place of a Feishu, WeCom, DingTalk or Slack bot address. Your own program can send `title`, `text` and `url`. Up to 60 messages a minute, 256 KB each.

If you have several bots, “See all bots” there lists the automatic messages of all of them.

### Who gets it

One message can go to up to 10 groups or people. To reach many people at once, use a broadcast.

“Send to” lists the people and groups that have talked to the bot. If you don’t see yourself, send the bot a message from your own account. You can also send to Feishu, WeCom and DingTalk groups: add a group bot there and paste the address it gives you.

Platforms differ:

- **WeChat Official Accounts and web chat** cannot send first. They can only send to a Feishu, WeCom or DingTalk group.
- **QQ** allows up to 1000 messages a day to each person or group, and none once they turn off messages from the bot. QQ sometimes refuses messages with links. We then send the message again without the link and say which website to visit. A button that opens a page may not appear if its address is not registered with QQ.
- **LINE** counts a message for everyone who gets it, so one message to a group of 100 uses 100 of your monthly allowance. Once you choose the groups, the page shows about how many one message uses and how many are left.
- **Discord** only allows channels.

### Pictures and buttons

A message sent at a set time can carry one picture and a few buttons. A button opens a page, or counts as something the person said so that the bot answers it. Feishu, WeCom and DingTalk groups only take text: the picture is left out and buttons that open a page become links.

### How news is sent

The first item goes out right away. Anything else within the next minute is put into one message, listed item by item. To get only some of it, fill in “Only send items containing”. Phone numbers, email addresses and ID numbers are partly hidden in groups and shown in full in private chats.

What we receive is kept for up to 7 days. You can read all of it on the page of that message, or delete it at once.

### Test messages and failures

Choose “Test” next to a name to see how it looks first.

If a recipient replies STOP, nothing more is sent to them, and the list shows who it is.

If a message can’t be sent, we try a few more times, then tell you who missed it and why. Fix the cause and choose “Send now”. People who already got it won’t get it twice. If the service was down for more than half an hour, a message due at a set time is not sent late, and we tell you. Nothing is sent while the bot is off, and nothing is made up for afterwards.

## Export and delete chats

Look for “Chat history” in the bot’s “Settings”:

- **Export chats** downloads a spreadsheet file for Excel or similar. Each row is one message with the time, the chat, who wrote it and the text.
- **Keep for** is set to keep everything. If you choose a number of days, older chats, activity and AI summaries are deleted automatically and can’t be recovered, so export a copy first if you need one.

The latest 500 messages are kept for each person, and 1,000 for each group.

## Tell me when I’m needed

Look for “Tell me when I’m needed” in the bot’s “Settings”. When someone starts waiting for you, you’re told who it is, why, and what they said. The same person won’t trigger another notice until you’ve answered. Questions people ask the bot in a group that it can’t answer are sent to you too.

If you haven’t chosen anywhere, it goes to the account you linked to “Assistant”. If you linked “Assistant” on another of your bots, that bot tells you, so website chat can reach your phone too. Choose “Nobody” if you don’t want this.

- **Who this bot tells**: pick yourself or a staff group. If you’re not listed, send the bot a message from your own account. WeChat and website chat bots can’t start a message, so use the next option.
- **My personal WeChat**: open [ServerChan](https://sct.ftqq.com/) (Server酱), sign in by scanning with WeChat, and paste the SendKey it gives you. When someone is waiting, its account messages you: the list shows who and why, and opening it shows the full text with a link to answer. The free plan sends 5 a day; anything after that reaches you the next morning. If you are busier than that, get a ServerChan membership or use a group instead.
- **A Feishu, WeCom or DingTalk group**: add a custom bot in the group settings and paste the address it gives you. In DingTalk, choose custom keywords and enter 机器人.
- Choose “Send a test” and check that it arrives, then save.
- **Summary**: at 9 am every Monday or every day, sends how many people wrote, how many messages the bot handled alone, who is still waiting and which questions it couldn’t answer. It’s weekly once you’ve filled in where to send it, and nothing is sent if nobody wrote. Choose “Off” to stop it.
- **I only answer at certain hours**: outside these hours the AI still answers. When you’re needed, your message is sent first, at most once every 6 hours to the same person.

## Failure notices

If a message wasn’t handled in the last 24 hours, “My bots” and the bot page show it, with the reason and what to do. Once the problem is fixed, the notice goes away when the reply that failed works again, or after 24 hours.

If you’ve set up “Tell me when I’m needed”, failures go there too, at most once an hour. If “Email me when replies fail” is on, you also get an email, at most one every 6 hours. This needs an email address on your account and outgoing mail set up on this site.

Common causes:

- **The key was rejected**: check that the model API key is correct and hasn’t expired.
- **Out of credit or too many requests**: check the balance and limits with your model provider.
- **Model not found**: check the model name and API address.

## See how it’s going

A bot opens on its “Overview”: what it is doing and, for today or the last 7 or 30 days, how many people wrote, how much the bot handled alone, how many sets of details it collected and how many messages needed you. Below that is each recent message, whether the bot replied, and which setting it used. Open one to see the whole chat.
