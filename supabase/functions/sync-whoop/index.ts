// sync-whoop — pull Whoop workouts.
//
//   nightly cron  x-cron-secret, {}         → every connected user, last 14 days
//   app           user JWT, {}              → the caller, last 3 days (on open)
//                 user JWT, { days: n }     → the caller, last n days (the
//                                             Whoop screen's first import and
//                                             Sync now; at most 365)
//
// whoop-webhook normally delivers within minutes of Whoop scoring a workout;
// this is the backstop for a missed delivery. Re-running is always harmless:
// unchanged workouts are skipped before any write. See _shared/whoopIngest.

import { corsHeaders } from '../_shared/cors.ts'
import { APP_SYNC_DAYS, MAX_IMPORT_DAYS, RECONCILE_DAYS } from '../_shared/whoop.ts'
import {
  WhoopAuthError, WhoopRateLimited, getWhoopIntegration, listWhoopIntegrations, logWhoopEvent, syncWhoopWindow,
  type WhoopIntegration, type WhoopSyncResult,
} from '../_shared/whoopIngest.ts'
import { timingSafeEqual } from '../_shared/stravaIngest.ts'
import { serviceKey } from '../_shared/keys.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = serviceKey()
const WALL_BUDGET_MS = 100_000

type UserResult =
  | (WhoopSyncResult & { status: 'ok' })
  | { user_id: string; status: 'auth_expired' | 'rate_limited' | 'error'; error?: string }

Deno.serve(async (req: Request) => {
  const started = Date.now()
  const CORS = corsHeaders(req)
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })

  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405)

  // CRON_SHARED_SECRET, never the service role key, which Supabase can rotate.
  const cronSecret = Deno.env.get('CRON_SHARED_SECRET') ?? ''
  const isCron = !!cronSecret && timingSafeEqual(req.headers.get('x-cron-secret') ?? '', cronSecret)

  let callerId: string | null = null
  if (!isCron) {
    const authHeader = req.headers.get('Authorization') ?? ''
    if (!authHeader.startsWith('Bearer ')) return json({ error: 'unauthorized' }, 401)
    const userRes = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { apikey: SERVICE_KEY, Authorization: authHeader },
    })
    if (!userRes.ok) return json({ error: 'unauthorized' }, 401)
    callerId = (await userRes.json())?.id ?? null
    if (!callerId) return json({ error: 'unauthorized' }, 401)
  }

  let body: { days?: unknown } = {}
  try { body = await req.json() } catch { /* empty body */ }
  const asked = Number(body.days)
  const days = isCron
    ? RECONCILE_DAYS
    : Number.isFinite(asked) && asked > 0 ? Math.min(Math.ceil(asked), MAX_IMPORT_DAYS) : APP_SYNC_DAYS

  let integrations: WhoopIntegration[]
  if (callerId) {
    const integ = await getWhoopIntegration(callerId)
    if (!integ) return json({ error: 'not_connected' }, 404)
    integrations = [integ]
  } else {
    integrations = await listWhoopIntegrations()
  }

  const results: UserResult[] = []
  for (const integ of integrations) {
    let r: UserResult
    try {
      r = { ...await syncWhoopWindow(integ, days, started + WALL_BUDGET_MS), status: 'ok' }
    } catch (e) {
      if (e instanceof WhoopAuthError) r = { user_id: integ.user_id, status: 'auth_expired', error: e.message }
      else if (e instanceof WhoopRateLimited) r = { user_id: integ.user_id, status: 'rate_limited' }
      else {
        const msg = e instanceof Error ? e.message : String(e)
        console.error('sync-whoop:', integ.user_id, msg)
        r = { user_id: integ.user_id, status: 'error', error: msg }
      }
    }
    results.push(r)

    // One integration_events row per user per run.
    const { user_id: _uid, status, ...detail } = r as UserResult & Record<string, unknown>
    void _uid
    const kind = status === 'ok'
      ? ((r as WhoopSyncResult).errors.length ? 'sync_partial' : 'sync_ok')
      : status === 'auth_expired' ? 'sync_auth_expired' : 'sync_error'
    await logWhoopEvent(integ.user_id, kind, { ...detail, status, days, mode: isCron ? 'cron' : 'app' })
  }

  if (callerId) {
    const r = results[0]
    if (r.status === 'auth_expired') return json({ error: 'auth_expired', message: 'Whoop no longer accepts HealthTRON’s sign-in. Connect again.' }, 409)
    if (r.status === 'rate_limited') return json({ error: 'rate_limited', message: 'Whoop’s rate limit — try again in a minute.' }, 429)
    if (r.status !== 'ok') return json({ error: 'sync_failed', message: r.error }, 502)
    const { user_id: _u, status: _s, ...rest } = r
    void _u; void _s
    return json(rest)
  }
  return json({ users: results.length, days, results })
})
