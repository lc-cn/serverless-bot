# Set up auto replies

On the bot page, “Replies” has two parts: how it usually answers, and special replies.

## Special replies

When certain words come up, the bot replies differently from usual. For example, when someone mentions “address” or “where”, send the shop address.

1. Choose “Add” and enter the words, separated by commas. Any one of them counts.
2. Choose where it applies: everywhere, private chats or groups.
3. Write the reply, or choose “AI answer” and say how to answer in this case.

If several match, the first one in the list is used. If none match, the bot answers as usual. You can turn each one off separately.

## Let the AI answer from your content

With “AI answers” selected, “What the AI refers to” appears below. Add product details, prices and FAQs. The AI looks there before answering, and says it isn’t sure when the content doesn’t cover a question.

- Paste text, import a PDF, Word (docx), txt, md or csv file, or read a public web page. Text in scans and images can’t be read.
- Questions the AI couldn’t answer are listed here. Choose “Add answer” to turn one into a document, or “Ignore” to hide it.
- Leave an empty line between questions or topics.
- When the content is longer than 6,000 characters, the AI first thinks of similar wording before it looks things up (for example, “cost” also finds “price”). This uses a little more of your model quota for each answer. WeChat needs a reply within 5 seconds, so only the original words are used there. Include the different words your customers use.
- Each bot holds up to 100 documents and 200,000 characters in total.

Changes apply right away. Check them in “Try it”.

## Tell the AI how to answer

You can describe its role, its tone and what it must not answer. For example:

> You are the support agent of a small shop. Answer in at most three sentences. For refunds, ask for the order number and say a person will follow up.

## Other settings

In “Settings”:

- **Welcome message**: sent when someone first opens the Telegram chat or follows the WeChat account.
- **Reply when something fails**: sent when the AI fails, so people don’t think they are being ignored.
- **AI questions per person per day**: stops one person from running up your model bill.
- **In groups, respond only when mentioned or replied to**: for Telegram groups. Other platforms only send messages that mention the bot.

## More complex needs

To branch on conditions, call an API or set up several bots at once, turn on “Developer mode” at the bottom left. Triggers, step pipelines and event routing then appear in the sidebar. Flows you build there are also listed under the bot’s “Replies”. By default they don’t stop the replies after them, so both may reply.
