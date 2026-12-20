#!/usr/bin/env bash
# Deploy the wall and connect the bot. Run it yourself in a terminal: it asks questions.
# The Google Photos album is set in wrangler.toml. Telegram is an optional extra,
# set up when .env has TELEGRAM_API_TOKEN. Safe to run again.
set -euo pipefail
cd "$(dirname "$0")/.."

# Read the one value needed; do not execute .env as a script.
BOT_TOKEN=$(sed -nE 's/^[[:space:]]*(export[[:space:]]+)?TELEGRAM_API_TOKEN[[:space:]]*=[[:space:]]*//p' .env 2>/dev/null | tail -1 | tr -d "\"' \r" || true)
if [ -n "$BOT_TOKEN" ]; then
echo '== Checking the bot'
me=$(printf 'url = "https://api.telegram.org/bot%s/getMe"\n' "$BOT_TOKEN" | curl -sS -K -)
case "$me" in *'"ok":true'*) ;; *) echo "Telegram rejected the token: $me"; exit 1 ;; esac
echo "Bot: @$(sed -nE 's/.*"username":"([^"]+)".*/\1/p' <<<"$me")"
case "$me" in
  *'"can_read_all_group_messages":true'*) ;;
  *) echo 'Privacy mode is ON. In @BotFather: /setprivacy, pick the bot, Disable. Then remove and re-add it to the group.'
     read -rp 'Press Enter when done. ' ;;
esac
fi

echo '== Cloudflare login'
npx wrangler whoami >/dev/null 2>&1 || npx wrangler login

echo '== Database'
if grep -q '00000000-0000-0000-0000-000000000000' wrangler.toml; then
  # Keep our own config: wrangler may offer to add a second binding.
  cp wrangler.toml wrangler.toml.bak
  npx wrangler d1 info glimpses >/dev/null 2>&1 || npx wrangler d1 create glimpses
  mv wrangler.toml.bak wrangler.toml
  id=$(npx wrangler d1 info glimpses --json | grep -oE '[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}' | head -1)
  [ -n "$id" ] || { echo 'Could not read the database id. Put it in wrangler.toml and run again.'; exit 1; }
  sed -i "s/00000000-0000-0000-0000-000000000000/$id/" wrangler.toml
fi
npx wrangler d1 execute glimpses --remote --file=schema.sql

echo '== Deploy'
npx wrangler deploy
read -rp 'Paste the https://....workers.dev address printed above: ' url
url=${url%/}

if [ -n "$BOT_TOKEN" ]; then
echo '== Secrets and webhook'
WEBHOOK_SECRET=$(openssl rand -hex 24)
printf '%s' "$BOT_TOKEN" | npx wrangler secret put BOT_TOKEN
printf '%s' "$WEBHOOK_SECRET" | npx wrangler secret put WEBHOOK_SECRET
BOT_TOKEN="$BOT_TOKEN" WEBHOOK_SECRET="$WEBHOOK_SECRET" scripts/set-webhook.sh "$url"

echo '== Lock to your group'
echo 'Add the bot to the organizer group, then send /chatid there.'
read -rp 'Paste the number the bot replied with (Enter to skip): ' chat
if [ -n "$chat" ]; then printf '%s' "$chat" | npx wrangler secret put ALLOWED_CHAT_ID; fi
fi

echo "Done. Open $url  (projector: $url/?tv)"
