// hevy — connect a Hevy account and check the connection.
//
// Account plumbing only. Workouts, routines and measurements arrive through
// sync-hevy.
//
//   { action: 'connect', api_key }
//       GET /v1/user/info with the key to prove it works (Hevy's API needs a
//       Pro account; the key comes from hevy.com/settings?developer), then
//       store it as user_integrations.access_token. athlete_id holds the
//       Hevy user id (the column's "provider account id" role, as with
//       Strava and Eight Sleep). The key is never returned or logged.
//   { action: 'status' }
//       Re-check the stored key, plus what's been mirrored so far.
//
// Disconnect is the browser's own DELETE on user_integrations (table-level
// grant, same as Oura/Strava/Eight Sleep). The mirrored data stays.

import { corsHeaders } from '../_shared/cors.ts'
import { HevyAuthError, getHevyIntegration, hevyUserInfo } from '../_shared/hevyIngest.ts'
import { rest } from '../_shared/stravaIngest.ts'
import { keyHeaders, serviceKey } from '../_shared/keys.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = serviceKey()
const KEY_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

Deno.serve(async (req: Request) => {
  const CORS = corsHeaders(req)
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })

  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405)

  const authHeader = req.headers.get('Authorization') ?? ''
  if (!authHeader.startsWith('Bearer ')) return json({ error: 'unauthorized' }, 401)
  const userRes = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: SERVICE_KEY, Authorization: authHeader },
  })
  if (!userRes.ok) return json({ error: 'unauthorized' }, 401)
  const userId: string | undefined = (await userRes.json())?.id
  if (!userId) return json({ error: 'unauthorized' }, 401)

  let body: { action?: unknown; api_key?: unknown }
  try { body = await req.json() } catch { return json({ error: 'invalid_json' }, 400) }

  try {
    if (body.action === 'connect') {
      const key = typeof body.api_key === 'string' ? body.api_key.trim() : ''
      if (!KEY_RE.test(key)) {
        return json({ error: 'invalid_key', message: 'That doesn’t look like a Hevy API key (it’s a long code with dashes).' }, 400)
      }
      let account
      try {
        account = await hevyUserInfo(key)
      } catch (e) {
        if (e instanceof HevyAuthError) {
          return json({ error: 'bad_key', message: 'Hevy rejected that key. Check it, and that the account has Hevy Pro.' }, 400)
        }
        throw e
      }
      if (!account) return json({ error: 'verify_failed', message: 'Hevy accepted the key but the account lookup failed. Try again shortly.' }, 502)

      const res = await rest('user_integrations?on_conflict=user_id,service', 'POST', {
        user_id: userId,
        service: 'hevy',
        access_token: key,
        refresh_token: null,
        expires_at: null,
        athlete_id: account.id,
        updated_at: new Date().toISOString(),
      }, { Prefer: 'resolution=merge-duplicates,return=minimal' })
      if (res.status < 200 || res.status >= 300) throw new Error(`user_integrations upsert ${res.status}`)
      return json({ connected: true, account })
    }

    if (body.action === 'status') {
      const integ = await getHevyIntegration(userId)
      if (!integ) return json({ connected: false })

      // Row counts come back in Content-Range on a HEAD with count=exact,
      // which `rest` doesn't expose, so these three use fetch directly.
      const count = async (q: string): Promise<number | null> => {
        const r = await fetch(`${SUPABASE_URL}/rest/v1/${q}&user_id=eq.${userId}&select=user_id`, {
          method: 'HEAD',
          headers: { ...keyHeaders(SERVICE_KEY), Prefer: 'count=exact' },
        })
        const n = Number((r.headers.get('content-range') ?? '').split('/')[1])
        return Number.isFinite(n) ? n : null
      }
      const [workouts, routines, measurements, lastEvent] = await Promise.all([
        count('hevy_workouts?deleted_at=is.null'),
        count('hevy_routines?deleted_at=is.null'),
        count('hevy_body_measurements?date=not.is.null'),
        rest(`integration_events?select=kind,created_at,payload&provider=eq.hevy&user_id=eq.${userId}&order=created_at.desc&limit=1`, 'GET'),
      ])
      const last = Array.isArray(lastEvent.data) ? (lastEvent.data as unknown[])[0] ?? null : null

      let account = null
      try {
        account = await hevyUserInfo(integ.access_token!)
      } catch (e) {
        if (e instanceof HevyAuthError) {
          return json({ connected: true, healthy: false, error: 'bad_key', message: 'Hevy no longer accepts the saved key. Connect again with a new one.', counts: { workouts, routines, measurements }, last_sync: last })
        }
        throw e
      }
      return json({
        connected: true,
        healthy: !!account,
        account,
        counts: { workouts, routines, measurements },
        last_sync: last,
      })
    }

    return json({ error: 'invalid_action' }, 400)
  } catch (e) {
    console.error('hevy:', e instanceof Error ? e.message : e)
    return json({ error: 'upstream_error', message: 'Hevy request failed. Try again shortly.' }, 502)
  }
})
