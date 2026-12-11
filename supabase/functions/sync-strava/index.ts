// sync-strava — the PULL path. One function, three callers:
//
//   app on open      user JWT, no body     → trailing APP_SYNC_DAYS
//   backfill         user JWT, { after }   → everything since `after`
//   nightly cron     x-cron-secret         → every user, trailing RECONCILE_DAYS
//
// strava-webhook is the primary path; this one exists because a webhook cannot
// observe its own silence (see _shared/stravaIngest.ts). On a healthy day
// every activity in the window is already stored and the run costs one Strava
// list call per user and no writes. App-open and nightly runs also retry
// webhook deliveries that failed (retryFailedWebhooks), which the window pull
// alone cannot repair.
//
// Backfills are resumable. Each run fetches at most MAX_FETCHES_PER_RUN new
// activities and reports `more: true` if it stopped early (cap, wall clock or
// Strava's rate limit). Stored activities are skipped before any API call, so
// the caller simply calls again with the same `after` until `more` is false.

import {
  StravaAuthRevoked,
  checkPushSubscription,
  countWebhookSilentGap,
  getIntegration,
  listIntegrations,
  logEvent,
  retryFailedWebhooks,
  syncWindow,
  timingSafeEqual,
  type Integration,
  type SyncResult,
} from '../_shared/stravaIngest.ts'
import { APP_SYNC_DAYS, RECONCILE_DAYS, WEBHOOK_LIVENESS_DAYS, toEpochSeconds } from '../_shared/strava.ts'
import { corsHeaders } from '../_shared/cors.ts'
import { serviceKey } from '../_shared/keys.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = serviceKey()

const daysAgoEpoch = (days: number) => Math.floor(Date.now() / 1000) - days * 86400

Deno.serve(async (req: Request) => {
  const CORS = corsHeaders(req)
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })

  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405)

  if (!Deno.env.get('STRAVA_CLIENT_ID') || !Deno.env.get('STRAVA_CLIENT_SECRET')) {
    return json({ error: 'not_configured', message: 'STRAVA_CLIENT_ID/SECRET are not set' }, 500)
  }

  // CRON_SHARED_SECRET rather than the service role key, which Supabase
  // auto-rotates during managed key migrations (that drift silently 401'd the
  // Oura cron in May 2026). Its own header so it can't be mistaken for a JWT.
  const cronSecret = Deno.env.get('CRON_SHARED_SECRET') ?? ''
  const isCron = !!cronSecret && timingSafeEqual(req.headers.get('x-cron-secret') ?? '', cronSecret)

  let userId: string | null = null
  if (!isCron) {
    const authHeader = req.headers.get('Authorization') ?? ''
    if (!authHeader.startsWith('Bearer ')) return json({ error: 'unauthorized' }, 401)
    const userRes = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { apikey: SERVICE_KEY, Authorization: authHeader },
    })
    if (!userRes.ok) return json({ error: 'unauthorized' }, 401)
    userId = (await userRes.json())?.id ?? null
    if (!userId) return json({ error: 'unauthorized' }, 401)
  }

  let body: { after?: unknown } = {}
  try { body = await req.json() } catch { /* no body is the normal case */ }

  let afterEpoch = daysAgoEpoch(isCron ? RECONCILE_DAYS : APP_SYNC_DAYS)
  const isBackfill = !isCron && typeof body.after === 'string'
  if (isBackfill) {
    const e = toEpochSeconds(body.after as string)
    if (e == null) return json({ error: 'invalid_after' }, 400)
    afterEpoch = e
  }

  let integrations: Integration[]
  if (userId) {
    const one = await getIntegration(userId)
    if (!one) return json({ error: 'not_connected', message: 'Connect Strava in Settings.' }, 404)
    integrations = [one]
  } else {
    integrations = await listIntegrations()
  }

  // Nightly only: is the push subscription still registered? See the
  // monitor_subscription_missing log below.
  let subscriptionPresent: boolean | null = null
  let subscriptionIds: unknown = null
  if (isCron && integrations.length > 0) {
    const sub = await checkPushSubscription()
    subscriptionPresent = sub.present
    subscriptionIds = sub.detail
  }

  const results: SyncResult[] = []
  const failures: Array<{ user_id: string; error: string }> = []

  for (const integ of integrations) {
    try {
      const r = await syncWindow(integ, afterEpoch)
      results.push(r)
      const mode = isCron ? 'cron' : isBackfill ? 'backfill' : 'app'
      // Routine app-open syncs that found nothing are not worth a row each.
      const quiet = mode === 'app' && r.inserted + r.adopted + r.updated === 0 && r.errors.length === 0 && !r.rate_limited
      if (!quiet) {
        await logEvent(integ.user_id, r.errors.length > 0 ? 'sync_partial' : 'sync_ok', {
          mode,
          after: new Date(afterEpoch * 1000).toISOString(),
          listed: r.listed, inserted: r.inserted, adopted: r.adopted, updated: r.updated,
          excluded: r.excluded, unchanged: r.unchanged, not_found: r.not_found,
          more: r.more, rate_limited: r.rate_limited, errors: r.errors.slice(0, 10),
        })
      }
      // An insert during a ROUTINE run means push did not deliver something it
      // should have — the phantom-subscription signature. Not logged for a
      // backfill, where inserts are the point.
      if (isCron && r.inserted > 0) {
        await logEvent(integ.user_id, 'reconciler_filled_gap', {
          inserted: r.inserted,
          note: 'nightly pull found activities the webhook never delivered',
        })
      }
      // The window pull above skips every stored activity, so it cannot
      // repair a failed webhook UPDATE (or a failed create dated before the
      // window). Re-ingest those here; each attempt logs webhook_retried.
      // Not on a backfill — the app's backfill loop calls repeatedly and the
      // app-open sync right after it covers this.
      if (!isBackfill) await retryFailedWebhooks(integ)
    } catch (e) {
      const msg = String(e instanceof Error ? e.message : e)
      failures.push({ user_id: integ.user_id, error: msg })
      await logEvent(integ.user_id, e instanceof StravaAuthRevoked ? 'auth_expired' : 'sync_error', { error: msg.slice(0, 300) })
    }
  }

  // Logged per user and AFTER that user's sync event: the Dashboard banner
  // reads the newest event, and integration_events RLS only shows a user
  // their own rows. So the Dashboard says "webhook missing" instead of the
  // reconciler quietly doing the webhook's job forever.
  if (subscriptionPresent === false) {
    for (const integ of integrations) {
      await logEvent(integ.user_id, 'monitor_subscription_missing', { subscription_ids: subscriptionIds })
    }
  }

  // Nightly only: is push silently dead while the pulls keep filling in for
  // it? That is the phantom-subscription signature, and the check above
  // cannot see it — the subscription looked registered all through April.
  // Without this, the app-open sync quietly stores whatever push missed and
  // the outage never surfaces. Runs after this run's sync events are logged,
  // so tonight's inserts count.
  if (isCron) {
    for (const integ of integrations) {
      const pulled = await countWebhookSilentGap(integ.user_id)
      if (pulled > 0) {
        await logEvent(integ.user_id, 'monitor_webhook_silent', {
          activities_pulled: pulled, days: WEBHOOK_LIVENESS_DAYS,
        })
      }
    }
  }

  if (userId) {
    // Single-user callers get their own result flat, which is what the app's
    // backfill loop reads.
    if (failures.length > 0) {
      const f = failures[0].error
      return json({ error: f.startsWith('auth_revoked') ? 'auth_expired' : 'sync_failed', message: f }, 502)
    }
    return json({ ok: true, ...results[0] })
  }
  return json(
    { ok: failures.length === 0, synced: results.length, subscription_present: subscriptionPresent, results, failures },
    failures.length > 0 && results.length === 0 ? 500 : 200,
  )
})
