# Managing groups

Your bot can help look after QQ groups, Telegram groups and Discord servers. Choose “Manage groups” when you connect a bot, or turn it on in the bot’s Settings, and a “Groups” tab appears on its page.

WeChat Official Accounts and web chat have no groups, and LINE isn’t supported yet.

## Getting started

1. Add the bot to a group and say something there (on QQ, mention it). The group then shows up under Groups.
2. Turn on a card. The first time, you choose where to be notified and send a test message. It’s set once you confirm the test arrived.
3. The card tells you which permissions the bot still needs in each group and where to grant them. Check again when you’re done.

All groups share one set of settings. To treat one group differently, pick it at the top of the page before you change anything. You can go back to the shared settings at any time.

## Cleanup

Once it is on, the bot deletes these messages and posts the reason in the group (at most once a minute, but every time someone is muted):

- **Ad links**: every link except to the sites you allow.
- **Banned words**: the words you enter.
- **Flooding**: 8 messages within 10 seconds, or the same text over and over within a minute.
- **Links or pictures from newcomers**: not allowed in someone’s first 24 hours in the group. This one is off by default.

Owners, admins and the people you trust aren’t checked.

### Trial run first

At first the bot only keeps a log and deletes nothing. It tells you after it has noted 3 messages, or after a day. Check the cleanup log for mistakes, then choose “Start for real”. You can go back to the trial run at any time.

### Repeated trouble

By default, the 1st time the message is deleted with a reminder, the 2nd time means a 10-minute mute, and from the 3rd time on it’s a 1-day mute and you’re told. You can change this under “More”. After 30 days without trouble the count starts over. The bot never removes anyone by itself. You decide that in the cleanup log.

If the bot got something wrong, choose “Mistake” in the log. That takes back the strike and lifts the mute, but the deleted message can’t be restored.

Cleanup keeps working when auto reply is off for the bot.

## Welcoming new members

### Welcome message

When someone joins, the bot mentions them and posts your message. You can put the group rules in it. To place the name yourself, write `{name}` where it should go.

- If several people join within a minute, only one message is sent.
- If there are more than 20 joins within ten minutes, they are probably spam accounts. The bot stops welcoming people for an hour and tells you.
- People whose name looks like an ad (a link, a banned word, a phone number and so on) are just called “new member”.
- When auto reply is off for the bot, no welcome message is sent. Join requests are still handled.
- On Discord the message goes to the system messages channel, which you pick in Server Settings › Overview.
- “Send it to a group” really posts the message, and everyone in the group sees it.

### Join requests

Write a question and the correct answers. Giving any one of them is enough to be let in. Several guesses at once, denials like “not Alex”, links and contact details don’t count. Discord has no join requests, so the option isn’t shown there.

- **Telegram**: make the bot an admin that can invite users, and turn on “Request Admin Approval” for the group’s invite link. The bot messages each applicant. After 3 wrong answers it stops asking and hands the request to you.
- **QQ**: make the bot a group admin, set a question in the group’s join settings, and enter the same question and its answers in the card. Wrong answers are declined with a note that they can apply again. After 3 wrong answers from the same person, the request is left for you. People invited by a member can’t answer, so they are left for you too.

Approve or decline the requests left for you in the group itself.

### If you built your own flow

If you already have a flow that welcomes people or handles join requests, that flow does the job and the card doesn’t do it again.

## Chat summary

Every day at the time you choose, AI turns the group’s conversation into a short text: what was discussed, open questions and important plans, without naming anyone. It works on Telegram and Discord. The bot needs an AI reply first, and writing summaries uses your AI quota.

- The bot first posts a notice in the group. Only messages after that are summarized. On Discord, choose the channels first.
- Summaries can go only to you (where your alerts go) or back to the group. If other people can see the place your alerts go to, you’re asked to confirm first.
- Quiet days are skipped.
- Anyone in the group can say “don’t summarize me” and the bot skips what they say. “You can summarize me” turns it back on.
- In groups with summaries on, messages are kept for up to 30 days. Older ones are deleted from Chats for good. Summaries are kept for 7 days.
- One bot summarizes up to 30 groups or channels, earliest joined first.

Summaries are written by AI and may contain mistakes.

## Using the same rules on another bot

On the other bot’s page, copy from this bot and select “Groups”. The rules shared by all groups are copied. Groups, channels and trusted people are not, and the cards stay off until you turn them on there.

## Deleting a group’s data

In the list of groups the bot is in, use the delete button next to a group to delete one person’s records or the whole group’s. When the bot leaves a group, that group’s data is deleted within 24 hours.
