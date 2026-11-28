# Telegramx starter deployment

## GitHub
Upload the CONTENTS of this folder to the root of your `telegramx` repository. The root should contain `package.json`, `index.html`, `vite.config.js`, `src/`, and `server/`.

## Render
Create a Web Service connected to this repository.
- Runtime: Node
- Build command: `npm install && npm run build`
- Start command: `npm start`
- Environment variable: `JWT_SECRET` = a long random secret (keep private)
- Optional persistent disk: mount at `/var/data` and set `DB_PATH=/var/data/data.json`

This is an early MVP: registration/login, basic one-to-one messages, and user-submitted movie links. It is not Telegram, does not have end-to-end encryption, calls, groups, channels, stories, bots, or media uploads. Do not use it for sensitive conversations. Persistent storage is required to retain data across service restarts/redeploys.
