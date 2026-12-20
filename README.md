# Make-A-Ton 9.0 Glimpses

Live photo wall for the hackathon. It shows everything in a shared Google Photos album, plus (optionally) photos sent to a Telegram group.

It runs on one Cloudflare Worker (free tier). Google and Telegram store the images, D1 stores the list. No laptop needs to stay on.

## Google Photos album (main source)
Add photos to the album and they show up on the wall, usually within a minute or two. Remove a photo from the album and it leaves the wall. Videos are skipped.

- Add or remove albums at `https://<your-url>/admin` (link at the bottom of the wall). Paste the share link, short or full. Several albums are merged, newest upload first.
- The admin page needs a password of at least 12 characters. Set it once with `npx wrangler secret put ADMIN_PASSWORD`.
- The wall syncs while someone has it open.
- This uses an unofficial Google call. If Google changes it, the wall keeps the last photos it read and stops updating. Use Telegram then.
- Anyone who can add to the album puts photos on a public page, so limit who can.

## Go live (about 10 minutes)

Shortcut: run `npm install`, then `scripts/go-live.sh`. It deploys the wall. If `.env` has `TELEGRAM_API_TOKEN=...` it also does steps 3 to 5 below. Without it, skip Telegram entirely.

### 1. Create the bot
1. In Telegram, open **@BotFather**, send `/newbot` and follow the prompts. Keep the token private.
2. Send `/setprivacy`, pick your bot, choose **Disable**. Without this the bot cannot see group photos.
3. Add the bot to the organizer group. If it was added before step 2, remove it and add it again.

### 2. Deploy
```bash
npm install
npx wrangler login
npx wrangler d1 create glimpses        # copy the printed database_id into wrangler.toml
npm run db:remote
npm run deploy                         # prints https://makeaton-glimpses.<you>.workers.dev
```

### 3. Set the secrets
Make up a long random webhook secret (letters and digits only), for example with `openssl rand -hex 24`.
```bash
npx wrangler secret put BOT_TOKEN
npx wrangler secret put WEBHOOK_SECRET
```

### 4. Connect Telegram
```bash
scripts/set-webhook.sh https://makeaton-glimpses.<you>.workers.dev
```
It asks for the bot token and the same webhook secret.

### 5. Lock it to your group
Send `/chatid` in the group. The bot replies with a number such as `-1001234567890`. Then:
```bash
npx wrangler secret put ALLOWED_CHAT_ID
```
Send a test photo. It should show on the page.

## For organizers

| Do this | Result |
|---|---|
| Send a photo to the group (caption optional) | Appears on the wall |
| Reply `/hide` to a photo | Removed from the wall |
| Reply `/unhide` to it | Back on the wall |

- Send as a **photo**, not as a file. iPhone HEIC files are rejected.
- Deleting a message in Telegram does **not** remove it from the wall. Use `/hide`.
- The page is public and shows the sender's first name.
- Anyone in the group can post and hide.

## Projector
Open `https://<your-url>/?tv` and click once for fullscreen.

## Troubleshooting
- **No reply to `/chatid`:** check the webhook with `npx wrangler tail` while sending it. `403` means the two webhook secrets differ; run step 4 again.
- **`/chatid` works but photos do not appear:** `ALLOWED_CHAT_ID` is wrong, or privacy mode is still on. A group upgraded to a supergroup gets a new id.

## Local development
```bash
cp test/dev.vars .dev.vars   # fake token, points at the mock
npm run db:local
npm run mock                 # terminal 1
npm run dev                  # terminal 2
npm test                     # terminal 3
```

## Limits
Free tier allows about 100,000 Worker requests a day. Each open page asks for the list every 20 seconds, and each photo a visitor has not seen yet is one request. Heavy traffic can reach the limit; watch the Worker metrics in the Cloudflare dashboard. Album images load straight from Google and do not count. Telegram photos are capped at the newest 500.

## Custom domain (glimpse.makeaton.in)
makeaton.in has its DNS at GoDaddy, so a plain CNAME to `workers.dev` fails with a security error: Cloudflare has no certificate for that name. `proxy/` is a tiny Vercel project that serves the wall under the domain.

1. `cd proxy && npx vercel --prod`
2. In the new Vercel project: Settings → Domains → add `glimpse.makeaton.in`.
3. At GoDaddy, change the `glimpse` CNAME to the value Vercel shows. Add the `_vercel` TXT record too if Vercel asks for one.
