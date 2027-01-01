# Managing groups

Your bot can help look after QQ groups, Telegram groups and Discord servers. Choose “Manage groups” when you connect a bot, or turn it on in the bot’s Settings, and a “Groups” tab appears on its page.

WeChat Official Accounts and web chat have no groups, and LINE isn’t supported yet.

## Getting started

1. Add the bot to a group and say something there (on QQ, mention it). The group then shows up under Groups.
2. Turn on a card. The first time, you choose where to be notified and send a test message. It’s set once you confirm the test arrived.
3. The card tells you which permissions the bot still needs in each group and where to grant them. Check again when you’re done.

All groups share one set of settings. To treat one group differently, pick it at the top of the page before you change anything. You can go back to the shared settings at any time.

## Welcoming new members

### Welcome message

When someone joins, the bot mentions them and posts your message. You can put the group rules in it. To place the name yourself, write `{name}` where it should go.

- If several people join within a minute, only one message is sent.
- If there are more than 20 joins within ten minutes, they are probably spam accounts. The bot stops welcoming people for an hour and tells you.
- People whose name contains a link or a banned word are just called “new member”.
- When auto reply is off for the bot, no welcome message is sent. Join requests are still handled.
- On Discord the message goes to the system messages channel, which you pick in Server Settings › Overview.
- “Send it to a group” really posts the message, and everyone in the group sees it.

### Join requests

Write a question and the correct answers. Mentioning any one of them is enough to be let in. Discord has no join requests, so the option isn’t shown there.

- **Telegram**: make the bot an admin that can invite users, and turn on “Request Admin Approval” for the group’s invite link. The bot messages each applicant. After 3 wrong answers it stops asking and hands the request to you.
- **QQ**: make the bot a group admin, set a question in the group’s join settings, and enter the same question and its answers in the card. Wrong answers are declined with a note that they can apply again. After 3 wrong answers from the same person, the request is left for you. People invited by a member can’t answer, so they are left for you too.

Approve or decline the requests left for you in the group itself.

### If you built your own flow

If you already have a flow that welcomes people or handles join requests, that flow does the job and the card doesn’t do it again.

## Using the same rules on another bot

On the other bot’s page, copy from this bot and select “Groups”. The rules shared by all groups are copied. Groups, channels and trusted people are not, and the cards stay off until you turn them on there.

## Deleting a group’s data

In the list of groups the bot is in, use the delete button next to a group to delete one person’s records or the whole group’s. When the bot leaves a group, that group’s data is deleted within 24 hours.
