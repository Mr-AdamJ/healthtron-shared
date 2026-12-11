// eight-sleep — connect an Eight Sleep account and check the connection.
//
// Account plumbing only. Nightly data lives in sync-eight-sleep.
//
//   { action: 'connect', email, password }
//       Password grant against Eight Sleep, then GET /users/me to prove the
//       token works. Stores ONLY the token pair; the password is never
//       persisted or logged. athlete_id holds the Eight Sleep userId (the
//       column's "provider account id" role, as with Strava).
//   { action: 'status' }
//       liveToken() (refresh if near expiry, persist the rotated refresh
//       token), then GET /users/me. A 401 from Eight Sleep on refresh
//       means the connection is dead → reconnect_required.
//
// Disconnect is the browser's own DELETE on user_integrations (table-level
// grant, same as Oura/Strava). Eight Sleep has no known revoke endpoint.

import { createClient } from 'npm:@supabase/supabase-js@2.117.2'
import { corsHeaders } from '../_shared/cors.ts'
import {
  EightAuthError, eightGet, liveToken, passwordGrant, summarizeMe,
  type EightTokens,
} from '../_shared/eightSleep.ts'
import { serviceKey } from '../_shared/keys.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = serviceKey()
const SERVICE = 'eight_sleep'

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

  // Service role: token columns are not readable/writable with a user JWT
  // (column grants, migration 20260926020000).
  const db = createClient(SUPABASE_URL, SERVICE_KEY)

  let body: { action?: unknown; email?: unknown; password?: unknown }
  try { body = await req.json() } catch { return json({ error: 'invalid_json' }, 400) }

  async function store(t: EightTokens, eightUserId?: string) {
    const row: Record<string, unknown> = {
      user_id: userId,
      service: SERVICE,
      access_token: t.accessToken,
      refresh_token: t.refreshToken,
      expires_at: t.expiresAt,
      updated_at: new Date().toISOString(),
    }
    if (eightUserId) row.athlete_id = eightUserId
    const { error } = await db.from('user_integrations').upsert(row, { onConflict: 'user_id,service' })
    if (error) throw new Error(`user_integrations upsert failed: ${error.message}`)
  }

  try {
    if (body.action === 'connect') {
      const { email, password } = body
      if (typeof email !== 'string' || !email.includes('@') || email.length > 320) {
        return json({ error: 'invalid_email' }, 400)
      }
      if (typeof password !== 'string' || password.length === 0 || password.length > 256) {
        return json({ error: 'invalid_password' }, 400)
      }

      let tokens: EightTokens
      try {
        tokens = await passwordGrant(email.trim(), password)
      } catch (e) {
        if (e instanceof EightAuthError && e.code === 'invalid_client') {
          // Eight Sleep refused the app's client id/secret, not the user's
          // password — saying "wrong password" would send them in circles.
          console.error('eight-sleep: password grant refused the client credentials (invalid_client)')
          return json({ error: 'client_rejected', message: "Eight Sleep refused HealthTRON's app credentials. Your password wasn't the problem; the app needs an update." }, 502)
        }
        if (e instanceof EightAuthError && (e.status === 400 || e.status === 401)) {
          return json({ error: 'bad_credentials', message: 'Eight Sleep rejected that email or password.' }, 400)
        }
        throw e
      }

      const me = await eightGet('/users/me', tokens.accessToken)
      const account = me.status === 200 ? summarizeMe(me.data) : null
      if (!account) {
        console.error('eight-sleep: /users/me after login returned', me.status)
        return json({ error: 'verify_failed', message: `Logged in, but Eight Sleep's account lookup failed (${me.status}).` }, 502)
      }

      await store(tokens, account.userId)
      return json({ connected: true, account })
    }

    if (body.action === 'status') {
      const live = await liveToken(db, userId)
      if (live === null) return json({ connected: false })
      if ('dead' in live) return json({ connected: false, error: 'reconnect_required', message: 'Eight Sleep ended the session. Connect again.' })

      const me = await eightGet('/users/me', live.accessToken)
      const account = me.status === 200 ? summarizeMe(me.data) : null
      if (!account) {
        console.error('eight-sleep: status /users/me returned', me.status)
        return json({ connected: true, healthy: false, message: `Eight Sleep account lookup failed (${me.status}).` })
      }
      return json({ connected: true, healthy: true, account })
    }

    return json({ error: 'invalid_action' }, 400)
  } catch (e) {
    console.error('eight-sleep:', e instanceof Error ? e.message : e)
    return json({ error: 'upstream_error', message: 'Eight Sleep request failed. Try again shortly.' }, 502)
  }
})
