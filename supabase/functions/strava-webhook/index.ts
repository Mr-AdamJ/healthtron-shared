// strava-webhook — PUSH delivery from Strava.
//
// sync-strava is the nightly
// reconciler behind this; see _shared/stravaIngest.ts for why a webhook is
// never trusted alone.
//
// MUST be deployed with --no-verify-jwt: Strava sends no Supabase JWT.
//
// Auth: Strava does not sign webhook deliveries, so the only way to know a
// POST came from our subscription is a secret in the callback URL. It rides as
// a trailing PATH segment (…/strava-webhook/<secret>) — Strava's subscription
// validation GET mangles query strings on the callback URL, but extra path
// segments survive and Supabase routes /strava-webhook/* here. A ?secret=
// query param is also accepted, for manual testing.
//
// Every exit returns 200: Strava retries non-2xx deliveries, and retrying a
// payload we rejected on purpose (bad secret, unknown athlete) only adds
// noise. Activity work runs after the response — see processActivity.

import {
  StravaAuthRevoked,
  StravaRateLimited,
  deleteIntegration,
  followStravaDelete,
  getIntegrationByAthlete,
  ingestActivity,
  logEvent,
  timingSafeEqual,
  type Integration,
} from '../_shared/stravaIngest.ts'
import { parseStravaJson, stravaIdFrom } from '../_shared/strava.ts'

const UNAUTHORIZED_LOG_INTERVAL_MS = 10 * 60 * 1000
let lastUnauthorizedLogAt = 0
let suppressedUnauthorized = 0

Deno.serve(async (req: Request) => {
  const url = new URL(req.url)

  // Subscription validation handshake (POST /push_subscriptions triggers it).
  if (req.method === 'GET') {
    const mode = url.searchParams.get('hub.mode')
    const token = url.searchParams.get('hub.verify_token') ?? ''
    const challenge = url.searchParams.get('hub.challenge')
    const expected = Deno.env.get('STRAVA_WEBHOOK_VERIFY_TOKEN') ?? ''
    if (mode === 'subscribe' && expected && timingSafeEqual(token, expected)) {
      return new Response(JSON.stringify({ 'hub.challenge': challenge }), {
        headers: { 'Content-Type': 'application/json' },
      })
    }
    return new Response('Forbidden', { status: 403 })
  }

  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 })

  const startedAt = Date.now()
  const log = (kind: string, userId: string | null, extra: Record<string, unknown> = {}) =>
    logEvent(userId, kind, { ...extra, latency_ms: Date.now() - startedAt })

  const expectedSecret = Deno.env.get('STRAVA_WEBHOOK_SECRET') ?? ''
  if (!expectedSecret) {
    // Refuse to run open. An unauthenticated endpoint would let anyone trigger
    // Strava API calls against the user's rate limit.
    await log('webhook_error', null, { reason: 'STRAVA_WEBHOOK_SECRET not set' })
    return new Response('OK', { status: 200 })
  }
  const lastSeg = url.pathname.split('/').filter(Boolean).pop() ?? ''
  const provided = url.searchParams.get('secret') ?? (lastSeg !== 'strava-webhook' ? lastSeg : '')
  if (!timingSafeEqual(provided, expectedSecret)) {
    // Throttled: this endpoint is public, so logging every rejected POST let
    // anyone grow integration_events without bound. One row per interval (per
    // isolate) keeps the signal — a secret mismatch after a rotation shows up
    // as these — and `suppressed` says how many were folded into it.
    const now = Date.now()
    if (now - lastUnauthorizedLogAt >= UNAUTHORIZED_LOG_INTERVAL_MS) {
      lastUnauthorizedLogAt = now
      await log('webhook_unauthorized', null, { suppressed: suppressedUnauthorized })
      suppressedUnauthorized = 0
    } else {
      suppressedUnauthorized++
    }
    return new Response('OK', { status: 200 })
  }

  // Ids stay strings from here on: parseStravaJson keeps one too large for a
  // JS number exact, and every log row records the string form.
  let e: Record<string, unknown>
  try {
    e = parseStravaJson(await req.text()) as Record<string, unknown>
  } catch {
    await log('webhook_invalid', null, { reason: 'malformed_json' })
    return new Response('OK', { status: 200 })
  }
  const objectId = stravaIdFrom(e?.object_id)
  const ownerId = stravaIdFrom(e?.owner_id)
  if (
    !objectId ||
    !ownerId ||
    typeof e?.object_type !== 'string' ||
    typeof e?.aspect_type !== 'string'
  ) {
    await log('webhook_invalid', null, { reason: 'bad_shape' })
    return new Response('OK', { status: 200 })
  }

  const integ = await getIntegrationByAthlete(ownerId)
  if (!integ) {
    await log('webhook_skipped', null, { reason: 'unknown_athlete', owner_id: ownerId, object_id: objectId })
    return new Response('OK', { status: 200 })
  }

  // Deauthorization: the athlete revoked the app on strava.com. The tokens are
  // dead; drop them so nothing keeps trying. Activity history stays — the same
  // non-destructive rule as the in-app Disconnect.
  if (e.object_type === 'athlete') {
    const updates = (e.updates ?? {}) as Record<string, unknown>
    if (String(updates.authorized) === 'false') {
      await deleteIntegration(integ.user_id)
      await log('deauthorized', integ.user_id, { owner_id: ownerId })
    } else {
      await log('webhook_skipped', integ.user_id, { reason: 'athlete_update' })
    }
    return new Response('OK', { status: 200 })
  }

  // A `delete` is followed only where nothing else hangs off the activity —
  // a Strava-side delete must not wipe what HealthTRON treats as canonical
  // (tags, planned-workout links, logged sets). See planStravaDelete.
  if (e.object_type !== 'activity' || !['create', 'update', 'delete'].includes(e.aspect_type as string)) {
    await log('webhook_skipped', integ.user_id, {
      object_type: e.object_type, aspect_type: e.aspect_type, object_id: objectId,
    })
    return new Response('OK', { status: 200 })
  }

  // Acknowledge now, work after. Strava requires a 200 within TWO SECONDS
  // and retries otherwise; a detail + streams fetch plus the writes routinely
  // takes longer, which would turn every activity into a retry storm. The
  // ingest is idempotent, so a retry would do no damage — but it would spend
  // two more API calls per delivery from a 100-per-15-minute budget.
  // EdgeRuntime.waitUntil keeps the worker alive until the promise settles.
  // Failures are logged to integration_events; there is no Strava retry to
  // lean on. The app-open and nightly syncs re-ingest every failed delivery
  // from those rows (retryFailedWebhooks) — their window pull alone would
  // skip a failed update, since the activity is already stored.
  const work = processActivity(integ, objectId, e.aspect_type as string, log)
  const runtime = (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime
  if (runtime?.waitUntil) {
    runtime.waitUntil(work)
  } else {
    await work // local `supabase functions serve` / plain Deno
  }
  return new Response('OK', { status: 200 })
})

async function processActivity(
  integ: Integration,
  objectId: string,
  aspectType: string,
  log: (kind: string, userId: string | null, extra?: Record<string, unknown>) => Promise<void>,
): Promise<void> {
  const errors: string[] = []
  try {
    if (aspectType === 'delete') {
      // No Strava call: the activity is gone. A failure lands as webhook_error
      // and the retry pass follows the delete (its re-fetch gets a 404).
      const r = await followStravaDelete(integ.user_id, objectId)
      await log('webhook_processed', integ.user_id, { object_id: objectId, aspect_type: aspectType, ...r })
      return
    }
    const outcome = await ingestActivity(integ, objectId, { force: aspectType === 'update', errors })
    await log('webhook_processed', integ.user_id, {
      object_id: objectId, aspect_type: aspectType, outcome, errors: errors.slice(0, 5),
    })
  } catch (err) {
    const msg = String(err instanceof Error ? err.message : err)
    if (err instanceof StravaAuthRevoked) {
      await log('auth_expired', integ.user_id, { object_id: objectId, error: msg })
    } else if (err instanceof StravaRateLimited) {
      await log('webhook_error', integ.user_id, { object_id: objectId, reason: 'rate_limited' })
    } else {
      await log('webhook_error', integ.user_id, { object_id: objectId, aspect_type: aspectType, error: msg.slice(0, 300) })
    }
  }
}
