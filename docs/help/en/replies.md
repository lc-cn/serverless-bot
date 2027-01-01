# Set up auto replies

On the bot page, “Replies” has two parts: how it usually answers, and what to do in special cases. The welcome message, chat menu and similar are at the bottom.

## When certain words come up, send a reply

For example, when someone mentions “address” or “where”, send the shop address instead of the usual answer.

1. Under “Special cases”, choose “Add” and pick the first option. Enter the words, separated by commas. Any one of them counts.
2. Choose where it applies: everywhere, private chats or groups.
3. Write the reply, or choose “AI answer” and say how to answer in this case.

If several match, the first one in the list is used. If none match, the bot answers as usual. You can turn each one off separately. To use a different one first, choose “Change order” and move it up with the arrows.

## Add pictures and buttons to a reply

For fixed replies, choose “Add picture” to include one picture, such as a menu or price list, and “Add button” for up to 6 buttons below the message. The welcome message and the “Reply” step on the canvas can have them too.

For each button, choose what a click does:

- **The bot answers it**: the bot answers as if the person had said the words on the button. A button that says “Opening hours” uses your reply for “opening hours”, or the usual answer if there is none.
- **Open a web page**: opens the address you enter.

Platforms show them differently:

| | Picture | Buttons |
| --- | --- | --- |
| Website chat, Telegram, LINE, Discord | Shown directly | Real buttons |
| WeChat | Shown directly on its own or with a sentence or two, otherwise as a “查看图片” (view picture) link | Blue text people can tap. With a picture, a sentence or two and a single web page button, tapping the card opens the page |
| QQ | Shown directly | Real buttons in private and group chats, showing up to 10 characters. In channels, written as “可以回复：「…」” (“You can reply: …”) |

In QQ groups, a tap fills in the message and the person sends it. Buttons that open a web page need the address registered on the QQ Open Platform; otherwise only the other buttons may appear.

Pictures are made smaller automatically, so photos from a phone are fine. Chat platforms have to fetch the picture, so anyone with its address can open it. Don’t use private pictures. Each bot holds up to 30, and unused ones are cleared first when it is full.

## Hand over to you when someone wants a person

When someone says “person” or “refund”, the bot can send one reply, then call you in.

1. Under “Special cases”, choose “Add”, then “Hand over to me”.
2. Adjust the words to look for and the reply sent first.
3. On Telegram, LINE and Discord you can also choose who gets their message. If you don’t see yourself, send the bot a message from your account and you’ll appear in the list.
4. Choose what the bot does after that. “Stops for me” suits refunds and complaints. “Keeps replying” forwards the message to you and marks the chat “Needs you” while the bot keeps answering, which suits sign-ups and bookings.

If it stops, the chat is marked “Needs you” under “My bots” and “Chats”. If you chose who to notify, what the person says next is forwarded too. The bot starts again when you choose to hand it back, or after a day. In groups the chat is only marked, because other people are still talking.

## Ask customers for their details

When someone mentions signing up or booking, the bot can ask for their name, phone number and party size first.

1. Under “Special cases”, choose “Add”, then “Take sign-ups and bookings”.
2. Choose what to ask. You can reword every question. Choose “Something else” to add your own, such as party size or date.
3. Write the reply for when it’s done. On Telegram, LINE and Discord you can also choose who gets the answers.

The bot asks one question at a time and saves each answer to that customer’s details, on the right of the chat.

- It only asks in private chats, never in groups.
- It doesn’t ask again for a name, phone, email, address or birthday it already knows. Questions you added are asked every time. It never changes details you filled in yourself.
- If the customer asks something else halfway, the bot answers, then carries on asking. If it has no answer, it says someone will reply later and marks the chat for you. Once you reply yourself, it stops asking. Your “hand over to you” words still work.
- Customers can reply “skip” to leave one out, or “cancel” to stop. After two hours without an answer, the bot stops waiting.
- Phone numbers and emails are checked for a valid format, and the bot asks again if one looks wrong.
- Once everything is answered, the chat is listed under “Waiting” with the reason “Details in”.
- If someone wants to cancel or move a booking, the bot doesn’t start asking from the top. It calls you instead.

## Let the AI answer from your content

With “AI answers” selected, “What the AI refers to” appears below. Add product details, prices and FAQs. The AI looks there before answering, and says it isn’t sure when the content doesn’t cover a question.

- Paste text, import a PDF, Word (docx), txt, md or csv file, or read a public web page. Text in scans and images can’t be read.
- Questions the AI couldn’t answer are listed here. Choose “Add answer” to turn one into a document, or “Ignore” to hide it.
- You can teach the bot right in “Chats”: click “Correct” under an AI answer that is wrong, or “Teach the bot” under a reply of your own. Both go into a document called “Added answers”, which wins when other documents disagree. Correcting the same question again replaces the earlier answer.
- Leave an empty line between questions or topics.
- When the content is longer than 6,000 characters, the AI first thinks of similar wording before it looks things up (for example, “cost” also finds “price”). This uses a little more of your model quota for each answer. WeChat allows little time, so only the original words are used there. Include the different words your customers use.
- Each bot holds up to 100 documents and 200,000 characters in total.

Changes apply right away. Check them in “Try it”.

## When customers send pictures

With “AI answers” selected, pictures sent on your website chat, Telegram, QQ, LINE, WeChat and Discord go to the model too. There is nothing to set up. In private chats, a question asked within a few minutes of the picture is answered with that picture in view.

- Use a model that can read images. Other models ask the person to describe the picture in words.
- Up to 3 pictures and 4 MB per answer. Pictures use more of your model quota.
- In groups, only pictures in the message that calls the bot are used. On Telegram, replying to a picture with a question works too.

## What Telegram bots do on their own

There is nothing to set up:

- While the AI is thinking, people see “typing”.
- In groups, answers quote the question. In groups with topics, they stay in the same topic.
- When someone quotes a message and asks “how much is this?”, the AI knows which one they mean.
- Locations, contacts and polls reach the AI as text. When someone shares their own contact card, it counts as their phone number.
- `**bold**`, `# headings` and `[text](url)` in replies show with proper formatting.

## Tell the AI how to answer

You can describe its role, its tone and what it must not answer. For example:

> You are the support agent of a small shop. Answer in at most three sentences. For refunds, ask for the order number and say a person will follow up.

## Other settings

At the bottom of “Replies”:

- **Welcome message**: sent when someone first opens the Telegram chat, adds the bot on QQ or LINE, follows the WeChat account, or adds the Discord bot to their own account. A few buttons show people what they can ask. Write {name} to insert their name. This also works in fixed replies and broadcasts.
- **Reply when something fails**: sent when the AI fails, so people don’t think they are being ignored.
- **AI questions per person per day**: stops one person from running up your model bill.
- **Stay quiet in groups**: for Telegram and LINE groups, QQ groups that let the bot receive all messages, and Discord bots that listen to channel messages. On by default. Messages that don’t mention or reply to the bot only get an answer when one of your words comes up. Otherwise platforms only send messages that mention the bot.

## Set up your second bot without starting over

When one shop is on several platforms, set up one bot and reuse it. Open the new bot, choose “Copy from another bot” (also under “Settings” later), pick the source and tick what to bring over: usual answer, special cases, saved replies, other settings.

- Documents are shared, so you only edit them in one place. You can also turn this on or off under the AI’s documents.
- Everything else is a separate copy. Later changes on one bot don’t affect the other.
- What you already have isn’t added twice, and anything that would replace existing content is only replaced if you tick it.
- Who gets notified differs per bot, so choose that again. Flows with steps this platform can’t do stay off, and are listed when the copy finishes.

## The menu at the bottom of the chat

WeChat accounts can show a menu at the bottom of the chat. Edit it under “Chat menu” at the bottom of “Replies”, then choose “Publish”. Each item can have the bot answer, open a web page, open a mini program, or show sub-items. With “The bot answers”, a tap works as if the person had said the line you wrote, and your usual replies apply.

Telegram bots have one too, next to the message box, with up to 10 items. A tap is the same as saying the item’s name, and it can’t open web pages. In the chat it shows up as something like `/menu1`, but the bot reads the name. Commands you added in BotFather stay as they are.

QQ bots have one too. Private chats show it as a menu at the bottom, and groups show the same items in the bot’s command panel, so you fill it in once. On QQ, a tap fills in the message and the person sends it.

WeChat only lets verified accounts change the menu from here. If yours isn’t verified, set it under 自定义菜单 (Custom menu) on the WeChat platform. “What this account can do” lists what works for your account and why the rest doesn’t.

## When it takes several steps

When one reply isn’t enough, connect several steps: check what someone said, then let the AI answer, call you or look something up in your own system.

1. Under “Special cases”, choose “Add” and pick the closest example. It opens as a connected diagram.
2. Select any step to edit it right below. Steps that still need something are highlighted. Use a plus to add a step in between, or drag one in from the left. Drag from the dot on the right of a step to connect it to another one. Select a line to remove it.
3. Choose “Try it” and send a message. The steps it goes through light up. Nothing goes to the chat platform.
4. Choose “Save and turn on”. Later changes also apply only after you save.

On a phone, the same steps appear as a list from top to bottom.

First choose when it starts. Platforms tell the bot about different things, and options that don’t work on yours are not shown:

| Starts when | Telegram | LINE | Discord | QQ | WeChat |
| --- | --- | --- | --- | --- | --- |
| A message arrives, someone’s first visit, someone unfollows | Yes | Yes | Yes | Yes | Yes |
| At a set time | Yes | Yes | Yes | Yes | |
| Someone joins or leaves a group | Yes | Yes | Yes | Yes | |
| The bot is added to a group | Yes | Yes | Yes | Yes | |
| Someone asks to join | Yes | | | Yes | |
| A menu item is tapped | | | | | Yes |

On Telegram, the bot only receives requests to join if it is a group admin that can invite users. On QQ, tick the matching events under event subscriptions on the QQ Open Platform. On Discord, first turn on “Listen to channel messages” in “Settings” to know who joins or leaves. The flow speaks in the server’s system messages channel and doesn’t start if there isn’t one. Web chat only starts from messages.

Then add steps one after another. Besides replying, AI answers, asking for details and calling you, you can:

- **Choose a path**: by what they said, whether it’s a picture, the time, who they are, whether they’re a group admin, a tag, or something noted earlier.
- **Pick something out**: an order number or phone, for example. Give it a name and write `{name}` in later steps to use it.
- **Continue later**: do the next steps after some minutes, hours or days. For example, ask “Do you still need this?” if they go quiet for a day after hearing the price.
- **Tag the customer**: saved with the customer. Broadcasts can pick people by tag.
- **Look after a group**: accept or decline requests, delete ads, mute or remove people, forward messages to you. What works depends on the platform, and the bot has to be a group admin.

“Continue later” works in private chats only. WeChat and website chat bots can’t start a message, so it isn’t offered there.

- If they write in the meantime, the rest is skipped. For things that should go out anyway, such as a deposit reminder, choose “Go on anyway”.
- If nothing was said before this step, the bot first answers the usual way, so nobody is left waiting.
- With hours or days, anything due between 10 pm and 9 am waits until 9 am.
- It’s skipped if at that time you’re answering the chat yourself, the bot is paused, or they opted out.
- If no reply comes before this step (as in “Ask again if they go quiet”), people who just filled in the details you asked for, or who are still listed under “Waiting”, aren’t asked.
- The examples “Ask again if they go quiet” and “Remind them about the deposit” are ready to use.

If a side of “Choose a path” has no next step, the message is handled as usual. If the bot has already replied by then, it ends there.

In “Try it”, you can pretend that it’s night, that they’re an admin or that they have a tag, without waiting for the real thing.

Flows with starting words run before the simple word replies. Flows without words handle every message: they run after the word replies and replace the usual answer, unless they reach a side with no next step.

### Ask my system

The bot sends the message to your URL with POST, then replies with the text it returns.

```json
{ "text": "order 1024", "name": "Sam", "userId": "123", "groupId": "" }
```

When a Telegram customer messages your personal account, `userId` is the customer’s ID, then `@` and your ID, such as `123@456`.

Whatever text you return is sent as the reply. Return nothing to stay silent. The URL must be reachable from the internet and answer within 15 seconds.

Set “How to call it” to “Set it up myself” to use GET and other methods, add headers, write the body, and use only some parts of the answer, such as `data.status`. Set “Result” to “Note it for later steps” to choose a path by it or write it in a later reply. If the call fails, the flow stops there and alerts you. You can also choose “Go on without a result”.


## More complex needs

To set up several bots at once or use more kinds of triggers, turn on “Developer mode” in your profile. Triggers, step pipelines and event routing then appear in the sidebar. Flows you build there are also listed under the bot’s “Replies”. By default they don’t stop the replies after them, so both may reply.
