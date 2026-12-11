#!/bin/bash
# Deploy all Edge Functions with correct settings.
# Functions that handle their own auth use --no-verify-jwt
# to prevent the Supabase runtime from rejecting expired tokens
# before the function code can refresh them.

set -e

cd "$(dirname "$0")/.."
PROJECT_REF="$(node -p "require('./healthtron.config.json').supabaseRef")"

# Pinned: version 3 of the Supabase tool replaced --project-ref with --remote, so
# an unpinned npx would break this script. Same version as scripts/setup/lib.mjs.
SUPABASE="npx --yes supabase@3.6.0"

echo "Deploying Edge Functions to $PROJECT_REF..."

# All functions that handle their own auth use --no-verify-jwt
# to prevent the Supabase runtime from rejecting valid JWTs
# (runtime JWT verification is stricter/buggier than PostgREST).
# Each function still verifies auth internally via getUser().
# strava-webhook MUST be --no-verify-jwt: Strava sends no JWT, it authenticates
# with the secret path segment on its callback URL. whoop-webhook likewise:
# Whoop signs each delivery (X-WHOOP-Signature) instead of sending a JWT.
for fn in analyze-meal analyze-meal-text sync-oura sync-oura-nightly report-deploy strava-webhook sync-strava exchange-strava-code eight-sleep sync-eight-sleep hevy sync-hevy food-lookup whoop sync-whoop whoop-webhook; do
  echo "  → $fn (no-verify-jwt)"
  $SUPABASE functions deploy "$fn" --no-verify-jwt --use-api --remote="$PROJECT_REF" --yes
done

echo "Done."
