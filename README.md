# Telegramx Android deployment package

## Deploy
- Build command: `npm install && npm run build`
- Start command: `npm start`
- Runtime: Node

## Required Render environment variables
- `JWT_SECRET`: a long, random private secret (32+ random characters).
- `TELEGRAM_BOT_TOKEN`: the token from @BotFather. Keep it secret; never put it in frontend code or share it publicly.

## Telegram movie-link collector
The collector uses Telegram Bot API long polling. Add the bot to groups you control; with privacy mode disabled it can receive ordinary group messages. For channels you control, add the bot as an administrator so it can receive channel posts. It saves HTTP/HTTPS links found in message text or captions, removes duplicate URLs, and the Movies page refreshes every 10 seconds.

Important Telegram limitation: a bot cannot read arbitrary public channels just because they are public. For a public channel you do not control, its admin must add your bot with the necessary access. Do not attempt to access private chats or channels without permission. Telegramx stores links only; it does not download or host movie files. Use links to content you are authorized to share.

The app currently uses a JSON file for storage. On a free ephemeral host, data can be lost on redeploy/restart. Configure persistent storage or a database before relying on it for real users.
