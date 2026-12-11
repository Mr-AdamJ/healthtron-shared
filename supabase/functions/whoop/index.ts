// whoop — connect a Whoop account, check it, disconnect it.
//
// Account plumbing only; workouts arrive through whoop-webhook (push) and
// sync-whoop (app open, nightly, Sync now). See _shared/whoopIngest.ts.
//
//   { action: 'authorize', redirect_uri }
//       Issue an OAuth state (whoop_oauth_states: single use, 10 minutes,
//       remembers the redirect URI) and return Whoop's consent URL. Built
//       here so the client id stays a server secret like the rest.
//   { action: 'exchange', code, state }
//       Check the state, trade the code for tokens (the client secret never
//       reaches the browser), look up the Whoop user id webhooks will name,
//       and store it all as user_integrations (service 'whoop').
//   { action: 'status' }
//       Is the grant still good, plus what's been mirrored and the last sync.
//   { action: 'disconnect' }
//       Revoke the grant on Whoop's side (best effort) and drop the tokens.
//       Imported workouts stay, as with every other source.

import { corsHeaders } from '../_shared/cors.ts'
import { WHOOP_AUTH_URL, WHOOP_SCOPES, isAllowedRedirect, parseTokenResponse } from '../_shared/whoop.ts'
import {
  WhoopAuthError, deleteWhoopIntegration, getWhoopIntegration, logWhoopEvent,
  whoopGet, whoopProfile, whoopTokenRequest,
} from '../_shared/whoopIngest.ts'
import { rest, timingSafeEqual } from '../_shared/stravaIngest.ts'
import { keyHeaders, serviceKey } from '../_shared/keys.ts'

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

  let body: { action?: unknown; redirect_uri?: unknown; code?: unknown; state?: unknown }
  try { body = await req.json() } catch { return json({ error: 'invalid_json' }, 400) }

  const clientId = Deno.env.get('WHOOP_CLIENT_ID') ?? ''
  const notConfigured = () => json({
    error: 'not_configured',
    message: 'Whoop isn’t set up on the server yet (WHOOP_CLIENT_ID / WHOOP_CLIENT_SECRET).',
  }, 503)

  try {
    if (body.action === 'authorize') {
      if (!clientId || !Deno.env.get('WHOOP_CLIENT_SECRET')) return notConfigured()
      const redirectUri = body.redirect_uri
      if (!isAllowedRedirect(redirectUri)) return json({ error: 'invalid_redirect' }, 400)
      // Whoop wants at least 8 characters of state.
      const state = crypto.randomUUID().replace(/-/g, '')
      const up = await rest('whoop_oauth_states?on_conflict=user_id', 'POST', {
        user_id: userId, state, redirect_uri: redirectUri, created_at: new Date().toISOString(),
      }, { Prefer: 'resolution=merge-duplicates,return=minimal' })
      if (up.status < 200 || up.status >= 300) throw new Error(`whoop_oauth_states upsert ${up.status}`)
      const url = new URL(WHOOP_AUTH_URL)
      url.searchParams.set('client_id', clientId)
      url.searchParams.set('redirect_uri', redirectUri)
      url.searchParams.set('response_type', 'code')
      url.searchParams.set('scope', WHOOP_SCOPES)
      url.searchParams.set('state', state)
      return json({ url: url.toString(), state })
    }

    if (body.action === 'exchange') {
      if (!clientId) return notConfigured()
      const { code, state } = body
      if (typeof code !== 'string' || !code || code.length > 2048) return json({ error: 'invalid_code' }, 400)
      if (typeof state !== 'string' || !state || state.length > 200) return json({ error: 'invalid_state' }, 400)

      const stored = await rest(`whoop_oauth_states?select=state,redirect_uri,created_at&user_id=eq.${userId}&limit=1`, 'GET')
      const row = Array.isArray(stored.data)
        ? (stored.data as Array<{ state: string; redirect_uri: string; created_at: string }>)[0]
        : undefined
      const stateOk = !!row && timingSafeEqual(row.state, state) &&
        Date.now() - Date.parse(row.created_at) <= STATE_TTL_MS
      // Single use either way, so a replayed code + state is refused.
      await rest(`whoop_oauth_states?user_id=eq.${userId}`, 'DELETE', undefined, { Prefer: 'return=minimal' })
      if (!stateOk || !row) {
        return json({ error: 'invalid_state', message: 'The Whoop sign-in expired or didn’t match. Connect again.' }, 400)
      }

      const tokenRes = await whoopTokenRequest({ grant_type: 'authorization_code', code, redirect_uri: row.redirect_uri })
      const raw = await tokenRes.json().catch(() => null) as Record<string, unknown> | null
      if (!tokenRes.ok) {
        console.error('whoop token exchange failed, status:', tokenRes.status)
        return json({ error: 'exchange_failed', message: `Whoop refused the sign-in (${tokenRes.status}). Connect again.` }, 502)
      }
      const tokens = parseTokenResponse(raw, Date.now())
      if (!tokens) return json({ error: 'exchange_failed', message: 'Whoop sent back something unexpected. Connect again.' }, 502)
      const granted = typeof raw?.scope === 'string' ? raw.scope.split(/\s+/) : null
      if (!tokens.refresh_token || (granted && !granted.includes('read:workout'))) {
        return json({
          error: 'insufficient_scope',
          message: 'Whoop was connected without access to workouts (or without staying signed in). Connect again and allow everything it asks for.',
        }, 400)
      }

      const profile = await whoopProfile(tokens.access_token)
      if (!profile) return json({ error: 'verify_failed', message: 'Whoop signed in but the account lookup failed. Try again shortly.' }, 502)

      const up = await rest('user_integrations?on_conflict=user_id,service', 'POST', {
        user_id: userId,
        service: 'whoop',
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
        expires_at: tokens.expires_at,
        athlete_id: String(profile.user_id),
        updated_at: new Date().toISOString(),
      }, { Prefer: 'resolution=merge-duplicates,return=minimal' })
      if (up.status < 200 || up.status >= 300) {
        console.error('user_integrations upsert failed:', up.status)
        return json({ error: 'store_failed' }, 500)
      }
      await logWhoopEvent(userId, 'connected', { whoop_user_id: profile.user_id, scope: granted })
      return json({ connected: true, profile: { first_name: profile.first_name } })
    }

    if (body.action === 'status') {
      const integ = await getWhoopIntegration(userId)
      if (!integ) return json({ connected: false })

      // Row count from Content-Range on a HEAD (rest doesn't expose headers).
      const countRes = await fetch(
        `${SUPABASE_URL}/rest/v1/whoop_workouts?select=id&user_id=eq.${userId}&deleted_at=is.null`,
        { method: 'HEAD', headers: { ...keyHeaders(SERVICE_KEY), Prefer: 'count=exact' } },
      )
      const n = Number((countRes.headers.get('content-range') ?? '').split('/')[1])
      const workouts = Number.isFinite(n) ? n : null
      const lastEvent = await rest(
        `integration_events?select=kind,created_at,payload&provider=eq.whoop&user_id=eq.${userId}` +
        `&kind=in.(sync_ok,sync_partial,sync_error,sync_auth_expired,webhook_processed,webhook_error,auth_expired)` +
        `&order=created_at.desc&limit=1`, 'GET')
      const last = Array.isArray(lastEvent.data) ? (lastEvent.data as unknown[])[0] ?? null : null

      try {
        const res = await whoopGet(integ, '/v2/user/profile/basic')
        const d = res.data as Record<string, unknown> | null
        return json({
          connected: true,
          healthy: res.status >= 200 && res.status < 300,
          profile: { first_name: typeof d?.first_name === 'string' ? d.first_name : null },
          counts: { workouts },
          last_sync: last,
        })
      } catch (e) {
        if (e instanceof WhoopAuthError) {
          return json({
            connected: true, healthy: false, error: 'auth_expired',
            message: 'Whoop no longer accepts HealthTRON’s sign-in. Connect again.',
            counts: { workouts }, last_sync: last,
          })
        }
        throw e
      }
    }

    if (body.action === 'disconnect') {
      const integ = await getWhoopIntegration(userId)
      if (integ) {
        try {
          const token = integ.access_token
          if (token) {
            const r = await fetch('https://api.prod.whoop.com/developer/v2/user/access', {
              method: 'DELETE', headers: { Authorization: `Bearer ${token}` },
            })
            await r.body?.cancel()
          }
        } catch { /* revoking is a courtesy; the tokens are dropped regardless */ }
        await deleteWhoopIntegration(userId)
        await logWhoopEvent(userId, 'disconnected', {})
      }
      return json({ connected: false })
    }

    return json({ error: 'invalid_action' }, 400)
  } catch (e) {
    console.error('whoop:', e instanceof Error ? e.message : e)
    return json({ error: 'upstream_error', message: 'Whoop request failed. Try again shortly.' }, 502)
  }
})
