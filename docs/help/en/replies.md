# Set up auto replies

Open the bot page. The “Auto replies” tab lists all its replies. You can add, edit, turn off and delete them there.

## Which reply is used

The bot checks the list from top to bottom and uses the first match. Replies with a keyword come first, and “All other messages” comes last. Flows you build under “Events & automation” don’t stop the ones after them by default, so both may reply.

## Let the AI answer from your content

Add product details, prices and FAQs in the “Knowledge” tab. The AI looks there before answering, and says it isn’t sure when the content doesn’t cover a question.

- Paste text, or import a txt, md or csv file.
- Leave an empty line between questions or topics.
- When the content is longer than 6,000 characters, the AI first thinks of similar wording before it looks things up (for example, “cost” also finds “price”). This uses a little more of your model quota for each answer. WeChat needs a reply within 5 seconds, so only the original words are used there. Include the different words your customers use.
- Each bot holds up to 100 documents and 200,000 characters in total.

Changes apply right away. To check them, open “Try it” and choose this bot.

## Tell the AI how to talk

When you edit an AI answer, you can describe its role, its tone and what it must not answer. For example:

> You are the support agent of a small shop. Answer in at most three sentences. For refunds, ask for the order number and say a person will follow up.

## Other settings

In the “Settings” tab:

- **Welcome message**: sent when someone first opens the Telegram chat or follows the WeChat account.
- **Reply when something fails**: sent when the AI fails, so people don’t think they are being ignored.
- **AI questions per person per day**: stops one person from running up your model bill.
- **In groups, respond only when mentioned or replied to**: for Telegram groups. Other platforms only send messages that mention the bot.

## More complex needs

To branch on conditions, call an API or set up several bots at once, use triggers, step pipelines and event routing under “Events & automation”.
