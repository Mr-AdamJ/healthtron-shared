// Eight Sleep client — UNOFFICIAL API.
//
// Eight Sleep publishes no developer API. These are the endpoints its own
// mobile app uses, as documented by the community (lukas-clarke/eight_sleep,
// the maintained Home Assistant integration, and its pyEight library). They
// can change without notice; everything here fails loudly rather than guessing.
//
// Auth, as seen live:
//   - POST auth-api /v1/tokens, grant_type=password → access_token (20h),
//     refresh_token, userId.
//   - grant_type=refresh_token WORKS, so the password is used exactly once, at
//     connect, and never stored. The refresh token ROTATES on every refresh,
//     and the previous one stayed valid in testing — so two overlapping
//     refreshes are harmless, but always persist the newest one.
//
// The client id/secret are the app's own, public in both repos above — not a
// HealthTRON credential. Overridable by secret in case Eight Sleep rotates them.

import { addDays, authErrorCode, refreshRefusalIsDead } from './eightSleepRules.ts'

export { addDays }

export const EIGHT_AUTH_URL = 'https://auth-api.8slp.net/v1/tokens'
export const EIGHT_CLIENT_API = 'https://client-api.8slp.net/v1'

const CLIENT_ID = Deno.env.get('EIGHT_SLEEP_CLIENT_ID') ?? '0894c7f33bb94800a03f1f4df13a4f38'
const CLIENT_SECRET = Deno.env.get('EIGHT_SLEEP_CLIENT_SECRET') ??
  'f0954a3ed5763ba3d06834c73731a32f15f168f47d4f164751275def86db0c76'

/** Refresh when the access token has less than this left. */
const EXPIRY_BUFFER_MS = 5 * 60 * 1000

export interface EightTokens {
  accessToken: string
  refreshToken: string
  expiresAt: string // ISO
  /** Present on the password grant only. */
  userId?: string
}

export class EightAuthError extends Error {
  /** Eight Sleep's OAuth error code (invalid_grant, invalid_client…) when it sent one. */
  constructor(public status: number, message: string, public code: string | null = null) { super(message) }
}

async function tokenRequest(body: Record<string, string>): Promise<EightTokens> {
  const res = await fetch(EIGHT_AUTH_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, ...body }),
  })
  // Never log the response body: on success it is the token pair. A refusal's
  // body is only an error code, and authErrorCode keeps just that.
  if (!res.ok) {
    let code: string | null = null
    try { code = authErrorCode(await res.json()) } catch { /* no JSON body */ }
    throw new EightAuthError(res.status, `Eight Sleep auth failed (${res.status}${code ? ` ${code}` : ''})`, code)
  }
  const t = await res.json()
  if (
    typeof t?.access_token !== 'string' ||
    typeof t?.refresh_token !== 'string' ||
    typeof t?.expires_in !== 'number'
  ) {
    throw new EightAuthError(502, 'Eight Sleep auth returned an unexpected payload')
  }
  return {
    accessToken: t.access_token,
    refreshToken: t.refresh_token,
    expiresAt: new Date(Date.now() + t.expires_in * 1000).toISOString(),
    userId: typeof t.userId === 'string' ? t.userId : undefined,
  }
}

export function passwordGrant(email: string, password: string): Promise<EightTokens> {
  return tokenRequest({ grant_type: 'password', username: email, password })
}

export function refreshGrant(refreshToken: string): Promise<EightTokens> {
  return tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken })
}

export function needsRefresh(expiresAt: string | null): boolean {
  return !expiresAt || new Date(expiresAt).getTime() - Date.now() < EXPIRY_BUFFER_MS
}

export async function eightGet(path: string, accessToken: string): Promise<{ status: number; data: unknown }> {
  const res = await fetch(`${EIGHT_CLIENT_API}${path}`, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
  })
  let data: unknown = null
  try { data = await res.json() } catch { /* non-JSON error body */ }
  return { status: res.status, data }
}

/** The non-sensitive slice of GET /users/me shown on the connect screen. */
export interface EightAccount {
  userId: string
  firstName: string | null
  side: string | null
  timeZone: string | null
  deviceCount: number
  sleepTrackingSince: string | null
  createdAt: string | null
}

export function summarizeMe(data: unknown): EightAccount | null {
  const u = (data as { user?: Record<string, unknown> } | null)?.user
  if (!u || typeof u.userId !== 'string') return null
  const dev = u.currentDevice as { side?: unknown; timeZone?: unknown } | undefined
  const tracking = u.sleepTracking as { enabledSince?: unknown } | undefined
  return {
    userId: u.userId,
    firstName: typeof u.firstName === 'string' ? u.firstName : null,
    side: typeof dev?.side === 'string' ? dev.side : null,
    timeZone: typeof dev?.timeZone === 'string' ? dev.timeZone : null,
    deviceCount: Array.isArray(u.devices) ? u.devices.length : 0,
    sleepTrackingSince: typeof tracking?.enabledSince === 'string' ? tracking.enabledSince : null,
    createdAt: typeof u.createdAt === 'string' ? u.createdAt : null,
  }
}

// ── Live token ───────────────────────────────────────────────────────────────

// Callers pass their own supabase-js service client. Untyped for now;
// rateLimit.ts shows the real-type alternative (import type SupabaseClient).
// deno-lint-ignore no-explicit-any
type Db = any // eslint-disable-line @typescript-eslint/no-explicit-any

export type LiveToken = { accessToken: string; eightUserId: string | null }
/** Eight Sleep refused the refresh token; `reason` is its error code
 *  (invalid_grant) or `http_<status>` when it sent none. */
export type DeadToken = { dead: true; reason: string }

/**
 * Load a user's Eight Sleep token, refreshing (and persisting the rotated
 * refresh token) when near expiry. null → not connected; DeadToken → Eight
 * Sleep rejected the refresh token and the user must reconnect. A refusal of
 * the app's own client credentials throws instead: reconnecting can't fix
 * that (refreshRefusalIsDead).
 */
export async function liveToken(db: Db, userId: string): Promise<LiveToken | null | DeadToken> {
  const { data: row, error } = await db
    .from('user_integrations')
    .select('access_token, refresh_token, expires_at, athlete_id')
    .eq('user_id', userId)
    .eq('service', 'eight_sleep')
    .maybeSingle()
  if (error) throw new Error(`user_integrations read failed: ${error.message}`)
  if (!row?.refresh_token) return null
  let accessToken: string = row.access_token
  if (needsRefresh(row.expires_at) || !accessToken) {
    let t: EightTokens
    try {
      t = await refreshGrant(row.refresh_token)
    } catch (e) {
      if (e instanceof EightAuthError && refreshRefusalIsDead(e.status, e.code)) {
        return { dead: true, reason: e.code ?? `http_${e.status}` }
      }
      throw e
    }
    const { error: upErr } = await db.from('user_integrations').update({
      access_token: t.accessToken,
      refresh_token: t.refreshToken,
      expires_at: t.expiresAt,
      updated_at: new Date().toISOString(),
    }).eq('user_id', userId).eq('service', 'eight_sleep')
    if (upErr) throw new Error(`user_integrations token update failed: ${upErr.message}`)
    accessToken = t.accessToken
  }
  return { accessToken, eightUserId: row.athlete_id }
}

// ── Trends ───────────────────────────────────────────────────────────────────
// GET /users/{id}/trends?tz&from&to&include-main=false&include-all-sessions=true
// returns { days: [...] }, one entry per night keyed by `day` (the local date
// the night ends on). Field semantics: sleepQualityScore.<metric>.current is the night's value,
// .average is the user's rolling baseline.

export const TRENDS_CHUNK_DAYS = 30

type Night = Record<string, unknown>

export async function fetchTrends(accessToken: string, eightUserId: string, tz: string, from: string, to: string): Promise<Night[]> {
  const qs = new URLSearchParams({ tz, from, to, 'include-main': 'false', 'include-all-sessions': 'true' })
  const r = await eightGet(`/users/${encodeURIComponent(eightUserId)}/trends?${qs}`, accessToken)
  if (r.status !== 200) throw new Error(`Eight Sleep trends ${from}..${to} returned ${r.status}`)
  const list = (r.data as { days?: unknown })?.days
  return Array.isArray(list) ? list as Night[] : []
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const int = (v: unknown): number | null => { const n = num(v); return n === null ? null : Math.round(n) }
const ts = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)

/** Map one trends `day` object to an eight_sleep_nights row. */
export function nightRow(userId: string, tz: string, d: Night) {
  const q = (d.sleepQualityScore ?? {}) as Record<string, { current?: unknown; average?: unknown; total?: unknown } | undefined>
  const routine = d.sleepRoutineScore as { total?: unknown } | undefined
  return {
    user_id: userId,
    day: d.day as string,
    tz,
    score: int(d.score),
    quality_score: int((q as Record<string, unknown>).total),
    routine_score: int(routine?.total),
    hr: num(q.heartRate?.current),
    hr_baseline: num(q.heartRate?.average),
    hrv: num(q.hrv?.current),
    hrv_baseline: num(q.hrv?.average),
    respiratory_rate: num(q.respiratoryRate?.current),
    sleep_duration_s: int(d.sleepDuration),
    presence_duration_s: int(d.presenceDuration),
    deep_s: int(d.deepDuration),
    rem_s: int(d.remDuration),
    light_s: int(d.lightDuration),
    presence_start: ts(d.presenceStart),
    presence_end: ts(d.presenceEnd),
    sleep_start: ts(d.sleepStart),
    sleep_end: ts(d.sleepEnd),
    incomplete: typeof d.incomplete === 'boolean' ? d.incomplete : null,
    raw: d,
    synced_at: new Date().toISOString(),
  }
}

/** Today's date in the given IANA zone. */
export function todayIn(tz: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
}
