// sync-hevy — pull Hevy workouts, routines and body measurements.
//
//   daily cron   x-cron-secret, {}            → every connected user: workouts,
//                                              routines and measurements
//   app          user JWT, {}                 → the caller: workouts + routines
//                user JWT, { full: true }     → the caller: everything (the
//                                              Hevy screen's Sync now)
//                user JWT, { catalog: true }  → the caller: Hevy's whole
//                                              exercise library only
//
// Full runs (cron, Sync now) also refresh the exercise library when it's
// missing or a week old (catalogDue).
//
// Workouts come from Hevy's change feed since what's already stored (see
// _shared/hevy eventsSince), so the first run imports the whole history and
// every later run reads one page when nothing changed. Re-running is always
// harmless. A run that hits the time budget returns more: true; the next one
// continues.

import { corsHeaders } from '../_shared/cors.ts'
import {
  HevyAuthError, catalogDue, getHevyIntegration, listHevyIntegrations, logHevyEvent,
  syncBodyMeasurements, syncCatalog, syncRoutines, syncWorkouts,
  type HevyIntegration, type HevySyncResult,
} from '../_shared/hevyIngest.ts'
import { timingSafeEqual } from '../_shared/stravaIngest.ts'
import { serviceKey } from '../_shared/keys.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = serviceKey()
const WALL_BUDGET_MS = 100_000

type UserResult =
  | (HevySyncResult & { status: 'ok' })
  | { user_id: string; status: 'not_connected' | 'bad_key' | 'error'; error?: string }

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

  let body: { full?: unknown; catalog?: unknown } = {}
  try { body = await req.json() } catch { /* empty body */ }
  const full = isCron || body.full === true
  const catalogOnly = !isCron && body.catalog === true

  let integrations: HevyIntegration[]
  if (callerId) {
    const integ = await getHevyIntegration(callerId)
    if (!integ) return json({ error: 'not_connected' }, 404)
    integrations = [integ]
  } else {
    integrations = await listHevyIntegrations()
  }

  async function syncUser(integ: HevyIntegration): Promise<UserResult> {
    const deadline = started + WALL_BUDGET_MS
    const r = await syncWorkouts(integ, deadline)
    // Routines and measurements are mirrors only; a failure there is noted
    // but doesn't undo the workouts already stored.
    if (Date.now() < deadline) {
      try { r.routines = await syncRoutines(integ) } catch (e) {
        if (e instanceof HevyAuthError) throw e
        r.errors.push(`routines: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
    if (full && Date.now() < deadline) {
      try { r.measurements = await syncBodyMeasurements(integ) } catch (e) {
        if (e instanceof HevyAuthError) throw e
        r.errors.push(`measurements: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
    if (full && Date.now() < deadline) {
      try {
        if (await catalogDue(integ.user_id)) r.catalog = await syncCatalog(integ)
      } catch (e) {
        if (e instanceof HevyAuthError) throw e
        r.errors.push(`catalog: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
    return { ...r, status: 'ok' }
  }

  // { catalog: true }: the exercise library alone, answered directly.
  if (catalogOnly) {
    const integ = integrations[0]
    try {
      const catalog = await syncCatalog(integ)
      await logHevyEvent(integ.user_id, 'sync_ok', { mode: 'catalog', catalog })
      return json({ catalog })
    } catch (e) {
      if (e instanceof HevyAuthError) {
        await logHevyEvent(integ.user_id, 'sync_bad_key', { mode: 'catalog' })
        return json({ error: 'bad_key' }, 409)
      }
      const msg = e instanceof Error ? e.message : String(e)
      console.error('sync-hevy catalog:', integ.user_id, msg)
      await logHevyEvent(integ.user_id, 'sync_error', { mode: 'catalog', error: msg })
      return json({ error: 'sync_failed', message: msg }, 502)
    }
  }

  const results: UserResult[] = []
  for (const integ of integrations) {
    let r: UserResult
    try {
      r = await syncUser(integ)
    } catch (e) {
      if (e instanceof HevyAuthError) {
        r = { user_id: integ.user_id, status: 'bad_key' }
      } else {
        const msg = e instanceof Error ? e.message : String(e)
        console.error('sync-hevy:', integ.user_id, msg)
        r = { user_id: integ.user_id, status: 'error', error: msg }
      }
    }
    results.push(r)

    // One integration_events row per user per run — the durable record of
    // what each sync did (free-tier function logs keep almost nothing).
    const { user_id: _uid, status, ...detail } = r as UserResult & Record<string, unknown>
    void _uid
    const kind = status === 'ok'
      ? ((r as HevySyncResult).errors.length ? 'sync_partial' : 'sync_ok')
      : status === 'bad_key' ? 'sync_bad_key' : 'sync_error'
    await logHevyEvent(integ.user_id, kind, { ...detail, mode: isCron ? 'cron' : full ? 'app_full' : 'app' })
  }

  if (callerId) {
    const r = results[0]
    if (r.status === 'bad_key') return json({ error: 'bad_key' }, 409)
    if (r.status !== 'ok') return json({ error: 'sync_failed', message: r.error }, 502)
    const { user_id: _u, ...rest } = r
    void _u
    return json(rest)
  }
  return json({ users: results.length, results })
})
