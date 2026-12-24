# Daily use

## Take over a chat

The “Chat” tab on the bot page shows every conversation.

- When you reply in a private chat, auto replies pause there for 1 hour, so you and the bot don’t talk at the same time.
- You can also pause auto replies until you resume them.
- Group chats don’t pause by themselves. Pause them by hand when needed.

Pausing affects only that conversation. Everyone else still gets auto replies.

## Failure notices

If a message wasn’t handled in the last 24 hours, the dashboard and the bot page show the reason and what to do. The notice goes away once a later message is handled normally.

If “Email me when replies fail” is on, you also get an email, at most one every 6 hours.

Common causes:

- **The key was rejected**: check that the model API key is correct and hasn’t expired.
- **Out of credit or too many requests**: check the balance and limits with your model provider.
- **Model not found**: check the model name and API address.

## See how it’s going

- **Stats**: messages, people, auto replies and failures over the last 7 or 30 days.
- **Run log**: each recent message and the auto reply that handled it.

## Send on a schedule

“Scheduled tasks” runs a step pipeline at set times, such as a message to a group at 9 every morning. First create the pipeline with the content and the recipient.
