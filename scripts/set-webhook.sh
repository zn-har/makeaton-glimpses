#!/usr/bin/env bash
# Point the Telegram bot at the deployed Worker.
# Usage: scripts/set-webhook.sh https://makeaton-glimpses.<subdomain>.workers.dev
set -euo pipefail
url="${1:?Usage: $0 <worker-url>}"
if [ -z "${BOT_TOKEN:-}" ]; then read -rsp 'Bot token: ' BOT_TOKEN; echo; fi
if [ -z "${WEBHOOK_SECRET:-}" ]; then read -rsp 'Webhook secret: ' WEBHOOK_SECRET; echo; fi

# -K - reads the request URL from stdin so the token stays out of the process list.
printf 'url = "https://api.telegram.org/bot%s/setWebhook"\n' "$BOT_TOKEN" |
  curl -sS -K - \
    --data-urlencode "url=${url%/}/telegram" \
    --data-urlencode "secret_token=${WEBHOOK_SECRET}" \
    --data-urlencode 'allowed_updates=["message"]'
echo
