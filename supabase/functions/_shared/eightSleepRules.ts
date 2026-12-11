// Eight Sleep rules that need no network. Deno-free on purpose (no Deno.env,
// no fetch, no npm imports) so Vitest exercises them directly — the same split
// as strava.ts / stravaIngest.ts. _shared/eightSleep.ts holds the API calls.

/** YYYY-MM-DD arithmetic in UTC (dates only; no time-of-day involved). */
export function addDays(day: string, n: number): string {
  const t = new Date(`${day}T00:00:00Z`).getTime() + n * 86_400_000
  return new Date(t).toISOString().slice(0, 10)
}

/** How far back a routine sync reaches to fill a gap. Same cap as the app's
 *  `days`; anything older takes a cron backfill ({ from }). */
export const GAP_FILL_MAX_DAYS = 60

/**
 * First day a routine sync (cron or app, no explicit range) asks for.
 *
 * Normally the trailing window. When the newest stored night is older than
 * that — the connection was dead for a few days, runs failed, or the Pod saw
 * no nights — reach back to that night, so the first good sync after any
 * outage fills the whole gap by itself instead of only its last few days. The
 * newest stored night is fetched again: Eight Sleep can finish scoring a night
 * late, and the upsert is harmless.
 */
export function routineSyncStart(end: string, trailingDays: number, lastStored: string | null): string {
  const trailingStart = addDays(end, -(trailingDays - 1))
  if (!lastStored || lastStored >= trailingStart) return trailingStart
  const floor = addDays(end, -(GAP_FILL_MAX_DAYS - 1))
  return lastStored > floor ? lastStored : floor
}

/**
 * Eight Sleep's OAuth error code from a refused /v1/tokens call — the body is
 * {"status":400,"code":"BadRequest","error":"invalid_grant"}.
 * Only a short snake_case code comes back, never the body.
 */
export function authErrorCode(body: unknown): string | null {
  const e = (body as { error?: unknown } | null)?.error
  return typeof e === 'string' && /^[a-z_]{1,40}$/.test(e) ? e : null
}

/**
 * Does a refused refresh mean the user's connection is dead (reconnect)?
 * invalid_grant is Eight Sleep ending the session, which it can do long before
 * the refresh token expires. invalid_client is Eight Sleep refusing the APP's
 * client id/secret: a reconnect would fail the same way, so that is a sync
 * error to fix in code, not a prompt for the user. A 400/401 without a code
 * keeps the old reading: dead.
 */
export function refreshRefusalIsDead(status: number, code: string | null): boolean {
  if (code === 'invalid_client') return false
  return code === 'invalid_grant' || status === 400 || status === 401
}
