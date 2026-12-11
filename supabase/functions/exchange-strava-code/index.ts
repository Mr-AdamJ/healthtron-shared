// exchange-strava-code — completes the Strava OAuth flow.
//
// The browser only ever holds the authorization CODE; the code→token exchange
// runs here so STRAVA_CLIENT_SECRET never ships to the client.
//
// The OAuth `state` is verified SERVER-side against strava_oauth_states
// (single-use, 10-minute TTL), not just against the browser's sessionStorage.
// Without it, a user tricked into opening a crafted callback URL could link
// their account to an attacker's Strava.

import { corsHeaders } from '../_shared/cors.ts'
import { STRAVA_TOKEN_URL, parseStravaJson, stravaIdOf } from '../_shared/strava.ts'
import { rest, timingSafeEqual } from '../_shared/stravaIngest.ts'
import { serviceKey } from '../_shared/keys.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = serviceKey()
const STATE_TTL_MS = 10 * 60 * 1000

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

  let body: { code?: unknown; state?: unknown; scope?: unknown }
  try { body = await req.json() } catch { return json({ error: 'invalid_json' }, 400) }
  const { code, state, scope } = body
  if (typeof code !== 'string' || code.length === 0 || code.length > 200) return json({ error: 'invalid_code' }, 400)
  if (typeof state !== 'string' || state.length === 0 || state.length > 200) return json({ error: 'invalid_state' }, 400)

  // The athlete can untick scopes on Strava's consent screen. Without
  // activity:read_all, private activities (and anything "only me") 404 later
  // with no explanation — refuse now with one instead.
  if (typeof scope !== 'string' || !scope.split(',').includes('activity:read_all')) {
    return json({
      error: 'insufficient_scope',
      message: 'Strava was connected without "View data about your private activities". Connect again and leave every box ticked.',
    }, 400)
  }

  const stored = await rest(`strava_oauth_states?select=state,created_at&user_id=eq.${userId}&limit=1`, 'GET')
  const row = Array.isArray(stored.data) ? (stored.data as Array<{ state: string; created_at: string }>)[0] : undefined
  const stateOk = !!row &&
    timingSafeEqual(row.state, state) &&
    Date.now() - new Date(row.created_at).getTime() <= STATE_TTL_MS
  // Single-use either way, so a replayed code+state is rejected.
  await rest(`strava_oauth_states?user_id=eq.${userId}`, 'DELETE', undefined, { Prefer: 'return=minimal' })
  if (!stateOk) {
    return json({ error: 'invalid_state', message: 'OAuth state check failed. Please start the Strava connection again.' }, 400)
  }

  const tokenRes = await fetch(STRAVA_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id:     Deno.env.get('STRAVA_CLIENT_ID'),
      client_secret: Deno.env.get('STRAVA_CLIENT_SECRET'),
      code,
      grant_type:    'authorization_code',
    }),
  })
  if (!tokenRes.ok) {
    console.error('Strava token exchange failed, status:', tokenRes.status)
    return json({ error: 'exchange_failed', message: `Strava rejected the authorization (${tokenRes.status}).` }, 502)
  }

  // parseStravaJson + stravaIdOf: athlete ids may pass 2^53 from 2027-06-01.
  const t = parseStravaJson(await tokenRes.text()) as {
    access_token?: unknown
    refresh_token?: unknown
    expires_at?: unknown
    athlete?: { id?: unknown; id_str?: unknown; firstname?: string | null; lastname?: string | null }
  } | null
  const athleteId = stravaIdOf(t?.athlete)
  if (
    typeof t?.access_token !== 'string' ||
    typeof t?.refresh_token !== 'string' ||
    typeof t?.expires_at !== 'number' ||
    !athleteId
  ) {
    console.error('Strava returned unexpected payload shape')
    return json({ error: 'exchange_failed' }, 502)
  }

  const up = await rest('user_integrations?on_conflict=user_id,service', 'POST', {
    user_id:       userId,
    service:       'strava',
    access_token:  t.access_token,
    refresh_token: t.refresh_token,
    expires_at:    new Date(t.expires_at * 1000).toISOString(),
    athlete_id:    athleteId,
    updated_at:    new Date().toISOString(),
  }, { Prefer: 'resolution=merge-duplicates,return=minimal' })
  if (up.status < 200 || up.status >= 300) {
    console.error('user_integrations upsert failed:', up.status, JSON.stringify(up.data))
    return json({ error: 'store_failed' }, 500)
  }

  return json({ athlete: { id: athleteId, firstname: t.athlete?.firstname ?? null, lastname: t.athlete?.lastname ?? null } })
})
