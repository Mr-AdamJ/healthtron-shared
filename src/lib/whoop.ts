import { supabase, ensureFreshSession } from './supabase'

// Whoop — heart-rate band, worn for lifting and swimming (the Apple Watch →
// Strava covers rides). Tokens are handled only by the `whoop` edge function
// (stored server-side, never readable from the browser); workouts arrive
// through whoop-webhook (push) and `sync-whoop` (pull). How a Whoop workout
// lands on activities — its own row, or riding along on the Strava / Hevy
// row of the same session — is in supabase/functions/_shared/whoopIngest.ts.

export interface WhoopStatus {
  connected: boolean
  healthy?: boolean
  profile?: { first_name: string | null } | null
  counts?: { workouts: number | null }
  last_sync?: { kind: string; created_at: string; payload: Record<string, unknown> | null } | null
  error?: string
  message?: string
}

export interface WhoopSyncResult {
  since: string
  listed: number
  inserted: number
  adopted: number
  attached: number
  updated: number
  unchanged: number
  pending: number
  excluded: number
  skipped: number
  deleted: number
  more: boolean
  errors: string[]
}

async function invoke<T>(fn: string, body: Record<string, unknown>): Promise<T> {
  await ensureFreshSession()
  const { data, error } = await supabase.functions.invoke(fn, { body })
  if (error) {
    // Non-2xx: surface the function's own message / code, not supabase-js's.
    let msg = error.message
    try {
      const ctx = (error as { context?: Response }).context
      const j = ctx ? await ctx.json() : null
      if (j?.message || j?.error) msg = j.message ?? j.error
    } catch { /* keep the generic message */ }
    throw new Error(msg)
  }
  return data as T
}

export function getWhoopStatus(): Promise<WhoopStatus> {
  return invoke<WhoopStatus>('whoop', { action: 'status' })
}

export async function disconnectWhoop(): Promise<void> {
  await invoke('whoop', { action: 'disconnect' })
}

// ── OAuth ────────────────────────────────────────────────────────────────────
// Whoop sends the browser back to the app's origin with ?code=&state= — the
// same place Strava returns to. Each flow recognises its own return by the
// state it left in sessionStorage, and starting one clears the other's, so a
// stale Strava attempt can never claim a Whoop return (or the reverse).

export const WHOOP_OAUTH_STATE_KEY = 'whoop_oauth_state'
const STRAVA_OAUTH_STATE_KEY = 'strava_oauth_state'

/** Send the user to Whoop's consent screen. The server issues the state (and
 *  checks it on the way back); the copy here only marks the return as ours. */
export async function startWhoopAuthorization(): Promise<void> {
  const { url, state } = await invoke<{ url: string; state: string }>('whoop', {
    action: 'authorize', redirect_uri: window.location.origin,
  })
  try {
    sessionStorage.removeItem(STRAVA_OAUTH_STATE_KEY)
    sessionStorage.setItem(WHOOP_OAUTH_STATE_KEY, state)
  } catch { /* private mode: the server-side state check still applies */ }
  window.location.href = url
}

let _completion: Promise<{ ok: boolean; error?: string } | null> | null = null

/** Handle Whoop's `?code=&state=` (or `?error=`) on the way back. Null when
 *  the URL isn't a Whoop return this tab started, so App can call it on
 *  every mount. Memoized: the first call consumes the URL. */
export function completeWhoopAuthorization(): Promise<{ ok: boolean; error?: string } | null> {
  _completion ??= _completeWhoopAuthorization()
  return _completion
}

async function _completeWhoopAuthorization(): Promise<{ ok: boolean; error?: string } | null> {
  const params = new URLSearchParams(window.location.search)
  const code = params.get('code')
  const error = params.get('error')
  if (!code && !error) return null
  let expected: string | null = null
  try { expected = sessionStorage.getItem(WHOOP_OAUTH_STATE_KEY) } catch { /* private mode */ }
  if (!expected) return null

  try { sessionStorage.removeItem(WHOOP_OAUTH_STATE_KEY) } catch { /* private mode */ }
  window.history.replaceState({}, '', window.location.pathname)

  if (error) {
    return { ok: false, error: error === 'access_denied' ? 'Whoop access was declined.' : (params.get('error_description') ?? error) }
  }
  if (params.get('state') !== expected) return { ok: false, error: 'The Whoop sign-in didn’t match — connect again.' }

  try {
    await invoke('whoop', { action: 'exchange', code, state: expected })
    return { ok: true }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'exchange_failed' }
  }
}

// ── Sync ─────────────────────────────────────────────────────────────────────

/** True when a sync stored something the workout views should re-read. */
export function whoopChangedData(r: WhoopSyncResult | null): boolean {
  return !!r && r.inserted + r.adopted + r.attached + r.updated + r.deleted > 0
}

// One sync at a time and at most once a minute, like syncHevy: the app-level
// sync and the Whoop screen can both ask.
let _inflight: Promise<WhoopSyncResult | null> | null = null
let _lastAt = 0
const MIN_INTERVAL_MS = 60_000

/** Pull recent Whoop workouts. `days` (the screen's import / Sync now) reads
 *  further back and throws on failure so the screen can show it; the plain
 *  app-open call resolves null when throttled, not connected or failing. */
export function syncWhoop(opts: { days?: number } = {}): Promise<WhoopSyncResult | null> {
  const explicit = opts.days != null
  if (_inflight && !explicit) return _inflight
  if (_inflight) return _inflight.then(() => syncWhoop(opts))
  if (!explicit && Date.now() - _lastAt < MIN_INTERVAL_MS) return Promise.resolve(null)
  _lastAt = Date.now()
  const run = invoke<WhoopSyncResult>('sync-whoop', explicit ? { days: opts.days } : {})
  _inflight = (explicit ? run : run.catch(err => {
    if (err instanceof Error && err.message !== 'not_connected') console.warn('[whoop] sync failed:', err.message)
    return null
  })).finally(() => { _inflight = null })
  return _inflight
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** "Synced: 2 new workouts, 1 added to a workout from another device." */
export function describeWhoopSync(r: WhoopSyncResult): string {
  const parts = [
    r.inserted > 0 ? plural(r.inserted, 'new workout') : null,
    r.attached > 0 ? `${r.attached} added to ${r.attached === 1 ? 'a workout' : 'workouts'} from another device` : null,
    r.adopted > 0 ? `${r.adopted} matched to Hevy ${r.adopted === 1 ? 'log' : 'logs'}` : null,
    r.updated > 0 ? `${r.updated} updated` : null,
    r.deleted > 0 ? `${r.deleted} removed` : null,
  ].filter(Boolean)
  let note = parts.length ? `Synced: ${parts.join(', ')}.` : 'Up to date.'
  if (r.pending > 0) note += ` ${plural(r.pending, 'workout')} still being scored by Whoop.`
  if (r.more) note += ' More to import — tap Sync now again.'
  return note
}

// ── Activity Detail ──────────────────────────────────────────────────────────

/** activities.metadata.whoop, as Activity Detail reads it. */
export interface WhoopSummary {
  workout_id?: string
  strain?: number | null
  calories?: number | null
  avg_hr?: number | null
  max_hr?: number | null
}

/** Whoop's strain, one decimal like the Whoop app ("14.7"), or null. */
export function formatStrain(strain: number | null | undefined): string | null {
  return typeof strain === 'number' && Number.isFinite(strain) ? strain.toFixed(1) : null
}

/** Stored zones that are Whoop's own (a Whoop-only workout): the app's zones
 *  always carry the max HR they were computed at; Whoop's carry none and no
 *  bpm bounds. See _shared/whoop.ts whoopZones. */
export function zonesAreWhoops(a: { whoop?: WhoopSummary | null; hr_zones?: unknown; hr_zones_max_hr?: number | null }): boolean {
  return !!a.whoop && Array.isArray(a.hr_zones) && a.hr_zones.length > 0 && a.hr_zones_max_hr == null
}
