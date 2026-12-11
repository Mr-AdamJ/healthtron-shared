#!/bin/bash
# Register (or re-register) the Strava push subscription.
#
# Strava allows ONE subscription per API application. This lists what exists,
# deletes it, and creates a fresh one pointing at strava-webhook. Safe to
# re-run; the nightly sync-strava run logs monitor_subscription_missing if the
# subscription ever disappears.
#
# Prerequisites:
#   1. strava-webhook deployed WITH --no-verify-jwt (scripts/deploy-functions.sh).
#   2. Supabase function secrets set:
#        STRAVA_WEBHOOK_VERIFY_TOKEN  any random string; echoed in the handshake
#        STRAVA_WEBHOOK_SECRET        any random string; the callback URL's
#                                     trailing path segment
#   3. The same values, plus the app's client id/secret, exported here:
#        STRAVA_CLIENT_ID STRAVA_CLIENT_SECRET
#        STRAVA_WEBHOOK_VERIFY_TOKEN STRAVA_WEBHOOK_SECRET
#
# On create, Strava immediately GETs the callback URL with hub.challenge and
# hub.verify_token; the function must answer within 2 seconds or creation fails
# with "GET to callback URL does not return 200".

set -euo pipefail

SUPABASE_REF="$(node -p "require('$(cd "$(dirname "$0")/.." && pwd)/healthtron.config.json').supabaseRef")"
API="https://www.strava.com/api/v3/push_subscriptions"

for v in STRAVA_CLIENT_ID STRAVA_CLIENT_SECRET STRAVA_WEBHOOK_VERIFY_TOKEN STRAVA_WEBHOOK_SECRET; do
  if [[ -z "${!v:-}" ]]; then
    echo "Set $v first (see the header of this script)." >&2
    exit 1
  fi
done

# The secret rides as a PATH segment: Strava's validation GET mangles query
# strings on the callback URL, but extra path segments survive.
CALLBACK="https://${SUPABASE_REF}.supabase.co/functions/v1/strava-webhook/${STRAVA_WEBHOOK_SECRET}"

echo "Existing subscriptions:"
existing=$(curl -sS -G "$API" -d client_id="$STRAVA_CLIENT_ID" -d client_secret="$STRAVA_CLIENT_SECRET")
echo "$existing" | sed -E 's#(strava-webhook/)[^"]+#\1<secret>#g'

for id in $(echo "$existing" | grep -oE '"id":[0-9]+' | cut -d: -f2); do
  echo "Deleting subscription $id"
  curl -sS -X DELETE -G "$API/$id" -d client_id="$STRAVA_CLIENT_ID" -d client_secret="$STRAVA_CLIENT_SECRET"
done

echo "Creating subscription → .../strava-webhook/<secret>"
curl -sS -X POST "$API" \
  -F client_id="$STRAVA_CLIENT_ID" \
  -F client_secret="$STRAVA_CLIENT_SECRET" \
  -F callback_url="$CALLBACK" \
  -F verify_token="$STRAVA_WEBHOOK_VERIFY_TOKEN"
echo
echo "Done. A response like {\"id\":123456} means Strava verified the endpoint."
