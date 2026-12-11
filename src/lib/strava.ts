import { supabase, getUserId, ensureFreshSession } from './supabase'
import { safeSetItem, safeGetJSON } from './storage'
import { getMaxHR } from './hrZones'
import type { WhoopSummary } from './whoop'
import { TEAL, BLUE, AMBER } from '../theme'

export interface StravaActivity {
  // Strava activity id (external_ids->>'strava') as its exact digits — a
  // string, since Strava ids may pass 2^53 from 2027-06-01. '' for a row no
  // Strava activity backs (Hevy, Whoop, or the retired Apple / Google Health);
  // negative ('-1') on preview mocks. Caches written before this was a string
  // hold numbers, so read it through hasStravaId / isPreviewActivity. Nothing
  // routes on it; use `uid`.
  id: string
  // Canonical activities.id (uuid). The stable, provider-agnostic key used to
  // route to Activity Detail and to anchor per-activity tags. Optional only so
  // preview mocks (which don't touch the DB) can omit it.
  uid?: string
  name: string
  sport_type: string
  start_date: string
  distance_m: number
  moving_time_s: number
  // Optional: included by selects that surface this in summary cards (e.g.
  // OnDeck data block, Recent Workouts list). Other selects may omit them.
  start_date_local?: string
  kilojoules?: number | null
  // Energy burned (kcal) as the provider reported it. Preferred over
  // kilojoules for display — see buildActivitySummary.
  calories?: number | null
  // Canonical, provider-agnostic activity type ('run', 'strength_training',
  // 'cardio', 'other', …). The correct key for choosing an icon — see
  // activityTypeIdToIconType. Optional so preview mocks / stale caches (which
  // predate this field) still type-check; call sites fall back to sport_type.
  activity_type_id?: string | null
}

/** Backed by a Strava activity (preview mocks count, as they always have). */
export function hasStravaId(a: Pick<StravaActivity, 'id'>): boolean {
  const id = String(a.id ?? '')
  return id !== '' && id !== '0'
}

/** A preview mock (negative id): toggles local state, never writes. */
export function isPreviewActivity(a: Pick<StravaActivity, 'id'>): boolean {
  return String(a.id ?? '').startsWith('-')
}

export interface StravaActivityDetail extends StravaActivity {
  start_date_local: string
  elapsed_time_s: number
  total_elevation_gain_m: number
  average_heartrate: number | null
  max_heartrate: number | null
  calories: number | null
  has_heartrate: boolean
  average_speed_ms: number | null
  average_cadence: number | null
  hr_zones: { zone: number; min: number; max: number; seconds: number }[] | null
  hr_zones_max_hr: number | null
  streams: {
    time?: { data: number[] }
    heartrate?: { data: number[] }
    [key: string]: unknown
  } | null
  /** Strava's raw per-km splits and laps (activities.summary); shaped for
   *  display by lib/splits. Absent on preview mocks. */
  splits?: unknown
  laps?: unknown
  /** The linked workouts row — its workout_sets (logged in the app or
   *  imported from Hevy) show on Activity Detail. */
  workout_id?: string | null
  /** Whoop's numbers for this session (activities.metadata.whoop): a
   *  Whoop-only workout, or another device's recording Whoop also caught. */
  whoop?: WhoopSummary | null
}

// _v2: the recent list is no longer Strava-only (see getRecentStravaActivities).
// A stale v1 cache would pin the dashboard's "Recent Workouts" summary to the
// last Strava workout, so bump the key to drop it.
const RECENT_CACHE_KEY = 'healthtron_strava_recent_v2'

/** Read cached recent activities (synchronous, instant). */
export function getCachedRecentActivities(): StravaActivity[] | null {
  return safeGetJSON<StravaActivity[]>(RECENT_CACHE_KEY)
}

/** An `activities` row (the recent-list columns) in the legacy
 *  StravaActivity shape the call sites use. */
function toRecentActivity(row: Record<string, unknown>): StravaActivity {
  const ext = (row.external_ids ?? {}) as { strava?: string }
  return {
    id: ext.strava ?? '',
    uid: row.id as string,
    name: (row.name as string | null) ?? '',
    sport_type: (row.sport_type_raw as string | null) ?? '',
    start_date: (row.started_at as string | null) ?? '',
    // v2 doesn't store the offset-stamped local timestamp the legacy column
    // carried; surface started_at (UTC) — browser Date formatting handles
    // wall-clock conversion using its locale, matching the user's tz.
    start_date_local: (row.started_at as string | null) ?? '',
    distance_m: (row.distance_m as number | null) ?? 0,
    moving_time_s: (row.duration_s as number | null) ?? 0,
    kilojoules: (row.kilojoules as number | null) ?? null,
    calories: (row.calories as number | null) ?? null,
    activity_type_id: (row.activity_type_id as string | null) ?? null,
  }
}

/** `preread`: the app-open bootstrap's rows (lib/bootstrap); when it
 *  resolves undefined, this reads them itself. */
export async function getRecentStravaActivities(preread?: Promise<Record<string, unknown>[] | undefined>): Promise<StravaActivity[]> {
  let rows = await preread
  if (!rows) {
    const userId = await getUserId()
    if (!userId) return []

    // Reads from v2 `activities` (Phase B cutover). No provider filter — the
    // dashboard "Recent Workouts" summary (WeeklyPulse) shows the single latest
    // workout from any source (Strava, plus the Apple Health / Google Health
    // rows from Jul–Sep 2026 that the Strava backfill didn't adopt).
    // Returns the legacy StravaActivity shape so call sites don't change.
    const { data } = await supabase
      .from('activities')
      .select('id, external_ids, name, sport_type_raw, activity_type_id, started_at, distance_m, duration_s, kilojoules, calories')
      .eq('user_id', userId)
      .is('deleted_at', null)
      .order('started_at', { ascending: false })
      .limit(2)
    rows = (data ?? []) as Record<string, unknown>[]
  }

  const activities = rows.map(toRecentActivity)
  safeSetItem(RECENT_CACHE_KEY, JSON.stringify(activities))
  return activities
}

/**
 * Returns the set of dates (YYYY-MM-DD) within [startDate, endDate]
 * that have at least one strength training activity. Keyed on the canonical
 * `activity_type_id = 'strength_training'` rather than a provider's raw
 * sport_type vocabulary, and NOT filtered by provider — so the Jul–Sep 2026
 * Apple Health / Google Health strength sessions still count.
 *
 * Throws on a failed read (so does getStravaHRZoneMinutes): an empty result
 * must mean "no workouts", never "couldn't read" — a week's goals snapshot
 * built from it is permanent.
 */
export async function getStravaStrengthDays(
  startDate: string,
  endDate: string,
): Promise<Set<string>> {
  const userId = await getUserId()
  if (!userId) return new Set()

  const { data, error } = await supabase
    .from('activities')
    .select('local_date')
    .eq('user_id', userId)
    .eq('activity_type_id', 'strength_training')
    .gte('local_date', startDate)
    .lte('local_date', endDate)
    .is('deleted_at', null)
  if (error) throw new Error(`Strength days read failed: ${error.message}`)
  return strengthDaysFrom(data ?? [])
}

/** The dates of a week's strength-training rows. */
export function strengthDaysFrom(rows: { local_date?: unknown }[]): Set<string> {
  const days = new Set<string>()
  for (const row of rows) {
    if (row.local_date) days.add(row.local_date as string)
  }
  return days
}

/**
 * Aggregate HR zone time (in minutes) across all activities in a date range.
 * Returns { highZoneMinutes (zones 4+5), lowZoneMinutes (zones 1+2+3) }.
 *
 * No provider filter: every provider's zones come from the same
 * _shared/hrZones boundaries, so Strava rows and the Jul–Sep 2026 Apple Health
 * rows are comparable.
 */
export async function getStravaHRZoneMinutes(
  startDate: string,
  endDate: string,
): Promise<{ highZoneMinutes: number; lowZoneMinutes: number }> {
  const userId = await getUserId()
  if (!userId) return { highZoneMinutes: 0, lowZoneMinutes: 0 }

  const { data, error } = await supabase
    .from('activities')
    .select('hr_zones')
    .eq('user_id', userId)
    .not('hr_zones', 'is', null)
    .gte('local_date', startDate)
    .lte('local_date', endDate)
    .is('deleted_at', null)
  if (error) throw new Error(`HR zone read failed: ${error.message}`)
  return hrZoneMinutesFrom(data ?? [])
}

/** Zone 4–5 and zone 1–3 minutes summed over a week's `hr_zones` rows. */
export function hrZoneMinutesFrom(rows: { hr_zones?: unknown }[]): { highZoneMinutes: number; lowZoneMinutes: number } {
  let highSeconds = 0
  let lowSeconds = 0
  for (const row of rows) {
    const zones = row.hr_zones as { zone: number; seconds: number }[] | null
    if (!zones) continue
    for (const z of zones) {
      if (z.zone >= 4) highSeconds += z.seconds
      else lowSeconds += z.seconds
    }
  }
  return {
    highZoneMinutes: Math.round(highSeconds / 60),
    lowZoneMinutes: Math.round(lowSeconds / 60),
  }
}

const ACTIVITY_DETAIL_COLUMNS = `
  id, workout_id, external_ids, name, sport_type_raw, activity_type_id, started_at,
  distance_m, duration_s, elapsed_s, elevation_gain_m,
  avg_hr, max_hr, calories, kilojoules, has_heartrate,
  avg_speed_ms, avg_cadence,
  hr_zones, hr_zones_max_hr_snapshot,
  splits:summary->splits_metric, laps:summary->laps,
  whoop:metadata->whoop
`

/** The stream channels any screen reads: StravaActivityCards' HR-zone
 *  fallback (computeZoneDurations over time + heartrate). */
const HR_STREAM_CHANNELS = ['time', 'heartrate']

/** Does showing this activity need its HR streams? Only when
 *  StravaActivityCards can't use the stored zones — none were stored, or they
 *  were computed at a different max HR than the user's current one — and
 *  there is heart-rate data to recompute from. Loading every channel (the GPS
 *  track included) on every detail view made the Activity Detail screen and
 *  the On Deck card wait on data nothing drew. */
export function needsHrStreams(
  row: { has_heartrate?: unknown; hr_zones?: unknown; hr_zones_max_hr_snapshot?: unknown; whoop?: unknown },
  maxHR: number,
): boolean {
  if (row.has_heartrate === false) return false
  const hasZones = Array.isArray(row.hr_zones) && row.hr_zones.length > 0
  // Whoop's own zones (no max-HR snapshot) are shown as they are, and a
  // Whoop-only workout has no streams to recompute from.
  if (hasZones && row.whoop && row.hr_zones_max_hr_snapshot == null) return false
  const storedUsable = hasZones && row.hr_zones_max_hr_snapshot === maxHR
  return !storedUsable
}

// Map an activities row (+ its streams) into the legacy StravaActivityDetail
// shape the Activity Detail screen + StravaActivityCards expect. Provider-
// agnostic: `uid` carries the canonical activities.id; `id` is the Strava
// numeric id when present (0 for un-adopted Apple Health / Google Health rows).
async function rowToActivityDetail(
  // deno/PostgREST row — untyped bag of the selected columns.
  activity: Record<string, unknown>,
  userId: string,
): Promise<StravaActivityDetail> {
  // Streams live in the sibling activity_streams table (one row per channel).
  // Reassemble into the { channel: {data: [...], ...} } object the legacy
  // shape expects so StravaActivityCards.computeZoneDurations stays unchanged.
  // Only the two channels that fallback reads, and only when it will run
  // (see needsHrStreams). Rows from the retired providers have no streams.
  const streams: Record<string, unknown> = {}
  if (needsHrStreams(activity, getMaxHR())) {
    const { data: streamRows } = await supabase
      .from('activity_streams')
      .select('channel, data')
      .eq('activity_id', activity.id as string)
      .eq('user_id', userId)
      .in('channel', HR_STREAM_CHANNELS)
    for (const row of streamRows ?? []) {
      if (row.channel) streams[row.channel as string] = row.data
    }
  }
  const hasStreams = Object.keys(streams).length > 0

  const ext = (activity.external_ids ?? {}) as { strava?: string }

  return {
    id: ext.strava ?? '',
    uid: activity.id as string,
    name: (activity.name as string | null) ?? '',
    sport_type: (activity.sport_type_raw as string | null) ?? '',
    activity_type_id: (activity.activity_type_id as string | null) ?? null,
    start_date: (activity.started_at as string | null) ?? '',
    start_date_local: (activity.started_at as string | null) ?? '',
    distance_m: (activity.distance_m as number | null) ?? 0,
    moving_time_s: (activity.duration_s as number | null) ?? 0,
    kilojoules: activity.kilojoules as number | null,
    elapsed_time_s: (activity.elapsed_s as number | null) ?? 0,
    total_elevation_gain_m: (activity.elevation_gain_m as number | null) ?? 0,
    average_heartrate: activity.avg_hr as number | null,
    max_heartrate: activity.max_hr as number | null,
    calories: activity.calories as number | null,
    has_heartrate: (activity.has_heartrate as boolean | null) ?? false,
    average_speed_ms: activity.avg_speed_ms as number | null,
    average_cadence: activity.avg_cadence as number | null,
    hr_zones: activity.hr_zones as StravaActivityDetail['hr_zones'],
    hr_zones_max_hr: activity.hr_zones_max_hr_snapshot as number | null,
    streams: hasStreams ? (streams as StravaActivityDetail['streams']) : null,
    splits: activity.splits ?? null,
    laps: activity.laps ?? null,
    workout_id: (activity.workout_id as string | null) ?? null,
    whoop: (activity.whoop as WhoopSummary | null) ?? null,
  }
}

/** Provider-agnostic detail lookup by the canonical activities.id (uuid).
 *  Used by the Activity Detail screen for every provider. */
export async function getActivityDetailByUuid(activityUuid: string): Promise<StravaActivityDetail | null> {
  const userId = await getUserId()
  if (!userId) return null

  const { data: activity } = await supabase
    .from('activities')
    .select(ACTIVITY_DETAIL_COLUMNS)
    .eq('user_id', userId)
    .eq('id', activityUuid)
    .is('deleted_at', null)
    .maybeSingle()

  if (!activity) return null
  return rowToActivityDetail(activity as Record<string, unknown>, userId)
}

/** The day's first activity of a canonical type (`activity_type_id`, e.g.
 *  'cycling'), or null. OnDeckCard shows it against the on-deck workout of
 *  that type so the user can review it before marking the workout complete.
 *  Same day + type key as the server-side link (_shared/workoutLink.ts
 *  findOrCreateWorkout), so it finds the activity that ingest recorded for
 *  this workout. */
export async function getActivityDetailForDay(
  localDate: string,
  activityTypeId: string,
): Promise<StravaActivityDetail | null> {
  const userId = await getUserId()
  if (!userId) return null

  const { data: activity } = await supabase
    .from('activities')
    .select(ACTIVITY_DETAIL_COLUMNS)
    .eq('user_id', userId)
    .eq('local_date', localDate)
    .eq('activity_type_id', activityTypeId)
    .is('deleted_at', null)
    .order('started_at', { ascending: true })
    .limit(1)
    .maybeSingle()

  if (!activity) return null
  return rowToActivityDetail(activity as Record<string, unknown>, userId)
}

// ── Live integration ────────────────────────────────────────────────────────
// Strava's API needs a paid Strava subscription. Server side: strava-webhook
// (push), sync-strava (pull: app-open / nightly / backfill),
// exchange-strava-code (OAuth). See _shared/stravaIngest.ts.

export interface StravaSyncResult {
  listed: number
  inserted: number
  adopted: number
  updated: number
  excluded: number
  unchanged: number
  more: boolean
  rate_limited: boolean
  through: string | null
  errors: string[]
}

/** True when a sync stored something the UI should re-read. */
export function syncChangedData(r: StravaSyncResult | null): boolean {
  return !!r && r.inserted + r.adopted + r.updated > 0
}

async function invokeSync(body: Record<string, unknown>): Promise<StravaSyncResult> {
  await ensureFreshSession()
  const { data, error } = await supabase.functions.invoke('sync-strava', { body })
  if (error) {
    // FunctionsHttpError hides the JSON body; surface its `error` code so
    // callers can tell not_connected / auth_expired from a real failure.
    let code = error.message
    try {
      const ctx = (error as { context?: Response }).context
      const j = ctx ? await ctx.json() : null
      if (j?.error) code = j.error
    } catch { /* keep the generic message */ }
    throw new Error(code)
  }
  return data as StravaSyncResult
}

// One sync at a time, and not more than once a minute: the dashboard and the
// app-level sync both ask on open, and each run costs a Strava API call
// against a 100-per-15-minutes budget the backfill also needs.
let _syncInflight: Promise<StravaSyncResult | null> | null = null
let _lastSyncAt = 0
const SYNC_MIN_INTERVAL_MS = 60_000

/** Pull the last few days from Strava. The webhook normally delivers first;
 *  this closes the gap when it didn't. Resolves null when Strava isn't
 *  connected or the call was throttled — never throws. */
export function syncStravaActivities(): Promise<StravaSyncResult | null> {
  if (_syncInflight) return _syncInflight
  if (Date.now() - _lastSyncAt < SYNC_MIN_INTERVAL_MS) return Promise.resolve(null)
  _lastSyncAt = Date.now()
  _syncInflight = invokeSync({})
    .catch(err => {
      if (err instanceof Error && err.message !== 'not_connected') {
        console.warn('[strava] sync failed:', err.message)
      }
      return null
    })
    .finally(() => { _syncInflight = null })
  return _syncInflight
}

/**
 * Import everything since `afterIso`, looping over sync-strava's resumable
 * runs until it reports no more. Stops early (without throwing) on Strava's
 * rate limit, returning the running totals with `rate_limited: true` — calling
 * again later with the same `afterIso` picks up where it stopped.
 */
export async function backfillStrava(
  afterIso: string,
  onProgress?: (totals: StravaSyncResult) => void,
): Promise<StravaSyncResult> {
  const totals: StravaSyncResult = {
    listed: 0, inserted: 0, adopted: 0, updated: 0, excluded: 0, unchanged: 0,
    more: false, rate_limited: false, through: null, errors: [],
  }
  // Bounded: each run makes progress or reports rate_limited, so this only
  // guards against a server bug looping forever.
  for (let run = 0; run < 25; run++) {
    const r = await invokeSync({ after: afterIso })
    totals.inserted += r.inserted
    totals.adopted += r.adopted
    totals.updated += r.updated
    totals.excluded = Math.max(totals.excluded, r.excluded)
    totals.listed = Math.max(totals.listed, r.listed)
    totals.errors.push(...r.errors)
    totals.through = r.through ?? totals.through
    totals.more = r.more
    totals.rate_limited = r.rate_limited
    onProgress?.({ ...totals })
    if (!r.more || r.rate_limited) break
  }
  return totals
}

/** Start date of the newest stored Strava activity, or null. The connect
 *  screen backfills from here or a 120-day floor, whichever is earlier. */
export async function getLatestStravaActivityStart(): Promise<string | null> {
  const userId = await getUserId()
  if (!userId) return null
  const { data } = await supabase
    .from('activities')
    .select('started_at')
    .eq('user_id', userId)
    .eq('provider', 'strava')
    .is('deleted_at', null)
    .order('started_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  return (data?.started_at as string | undefined) ?? null
}

// ── OAuth ────────────────────────────────────────────────────────────────────

const OAUTH_STATE_KEY = 'strava_oauth_state'
const STRAVA_SCOPE = 'read,activity:read_all'

export function isStravaConfigured(): boolean {
  return !!import.meta.env.VITE_STRAVA_CLIENT_ID
}

/** Is Strava connected for this user? Returns the athlete id, or null. */
export async function getStravaConnection(): Promise<string | null> {
  const userId = await getUserId()
  if (!userId) return null
  const { data } = await supabase
    .from('user_integrations')
    .select('athlete_id')
    .eq('user_id', userId)
    .eq('service', 'strava')
    .maybeSingle()
  return (data?.athlete_id as string | null | undefined) ?? null
}

/** Send the user to Strava's consent screen. The state is stored twice:
 *  sessionStorage (so App can recognise the redirect as ours) and
 *  strava_oauth_states (so exchange-strava-code can verify it server-side). */
export async function startStravaAuthorization(): Promise<void> {
  const clientId = import.meta.env.VITE_STRAVA_CLIENT_ID
  if (!clientId) throw new Error('VITE_STRAVA_CLIENT_ID is not configured.')
  const userId = await getUserId()
  if (!userId) throw new Error('Not signed in — please sign in and try again.')

  const state = crypto.randomUUID()
  const { error } = await supabase
    .from('strava_oauth_states')
    .upsert({ user_id: userId, state, created_at: new Date().toISOString() }, { onConflict: 'user_id' })
  if (error) throw new Error('Could not start the Strava connection. Please try again.')
  // Strava and Whoop both return to the app's origin; only one flow may be
  // pending, so a stale Whoop state can't claim this return (lib/whoop).
  sessionStorage.removeItem('whoop_oauth_state')
  sessionStorage.setItem(OAUTH_STATE_KEY, state)

  const url = new URL('https://www.strava.com/oauth/authorize')
  url.searchParams.set('client_id', String(clientId))
  url.searchParams.set('redirect_uri', window.location.origin)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('approval_prompt', 'auto')
  url.searchParams.set('scope', STRAVA_SCOPE)
  url.searchParams.set('state', state)
  window.location.href = url.toString()
}

/** Handle the `?code=&scope=&state=` (or `?error=`) Strava appends on the
 *  way back. Returns null when the URL isn't a Strava return we started, so
 *  App can call it unconditionally on mount. */
let _completion: Promise<{ ok: boolean; error?: string } | null> | null = null

export function completeStravaAuthorization(): Promise<{ ok: boolean; error?: string } | null> {
  // Memoized: the first call consumes the URL and sessionStorage, so a second
  // call (React StrictMode re-running the effect) must get the same answer.
  _completion ??= _completeStravaAuthorization()
  return _completion
}

async function _completeStravaAuthorization(): Promise<{ ok: boolean; error?: string } | null> {
  const params = new URLSearchParams(window.location.search)
  const code = params.get('code')
  const error = params.get('error')
  if (!code && !error) return null
  const expected = sessionStorage.getItem(OAUTH_STATE_KEY)
  if (!expected) return null

  sessionStorage.removeItem(OAUTH_STATE_KEY)
  window.history.replaceState({}, '', window.location.pathname)

  // Strava reports a declined consent as ?error=access_denied, with no state.
  if (error) return { ok: false, error: error === 'access_denied' ? 'Strava access was declined.' : error }
  if (params.get('state') !== expected) return { ok: false, error: 'OAuth state mismatch — please connect again.' }

  try {
    await ensureFreshSession()
    const { data, error: fnErr } = await supabase.functions.invoke('exchange-strava-code', {
      body: { code, state: expected, scope: params.get('scope') ?? '' },
    })
    if (fnErr) {
      let msg = fnErr.message
      try {
        const ctx = (fnErr as { context?: Response }).context
        const j = ctx ? await ctx.json() : null
        if (j?.message || j?.error) msg = j.message ?? j.error
      } catch { /* keep the generic message */ }
      return { ok: false, error: msg }
    }
    if (data?.error) return { ok: false, error: data.message ?? data.error }
    return { ok: true }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'exchange_failed' }
  }
}

// ── Dashboard health banner ──────────────────────────────────────────────────

export interface StravaEventRow {
  kind: string
  created_at: string
}

/** Kinds that settle the CONNECTION question; the newest one wins. */
const CONNECTION_KINDS = ['sync_ok', 'sync_partial', 'webhook_processed', 'sync_error', 'auth_expired', 'deauthorized']
/** Kinds that prove Strava is POSTing to us (see _shared/strava.ts
 *  WEBHOOK_DELIVERY_KINDS — keep the two lists in sync). */
const DELIVERY_KINDS = ['webhook_processed', 'webhook_skipped', 'webhook_error', 'webhook_invalid']
/** Raised by the nightly run while the webhook looks broken. */
const MONITOR_KINDS = ['monitor_subscription_missing', 'monitor_webhook_silent']

/** Every kind stravaAlertFrom reads — the Dashboard selects exactly these. */
export const STRAVA_ALERT_EVENT_KINDS = [...new Set([...CONNECTION_KINDS, ...DELIVERY_KINDS, ...MONITOR_KINDS])]

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * The Strava banner message, or null. `events` are this user's Strava
 * integration_events, NEWEST FIRST.
 *
 * Two independent questions, connection first because it needs action:
 *   1. Connection — the newest CONNECTION_KINDS event, if under 7 days old.
 *   2. Webhook — shown while the most recent nightly run (hence < 26h) raised
 *      a monitor event and no delivery has arrived since. The nightly run
 *      re-raises it every night the problem persists, so the banner clears on
 *      its own the first night it doesn't. It must NOT be cleared by a sync:
 *      a pull filling in for a dead webhook is the symptom, not the cure —
 *      letting it clear the banner would hide the outage.
 */
export function stravaAlertFrom(events: StravaEventRow[], now = Date.now()): string | null {
  const age = (e: StravaEventRow) => now - new Date(e.created_at).getTime()

  const conn = events.find(e => CONNECTION_KINDS.includes(e.kind))
  if (conn && age(conn) <= 7 * DAY_MS) {
    if (conn.kind === 'auth_expired') {
      return 'Strava needs reconnecting — its authorization is no longer valid. Nothing is lost; reconnecting imports what was missed.'
    }
    if (conn.kind === 'deauthorized') {
      return 'Strava access was revoked on strava.com, so workouts have stopped syncing. Reconnect in Settings → Strava.'
    }
    if (conn.kind === 'sync_error') return 'The last Strava sync failed. Workouts may be missing.'
  }

  const hook = events.find(e => MONITOR_KINDS.includes(e.kind) || DELIVERY_KINDS.includes(e.kind))
  if (hook && MONITOR_KINDS.includes(hook.kind) && age(hook) <= 26 * 60 * 60 * 1000) {
    if (hook.kind === 'monitor_subscription_missing') {
      return 'Strava\'s webhook is not registered — workouts will arrive up to a day late. Re-run scripts/register-strava-webhook.sh.'
    }
    return 'Strava\'s webhook has gone quiet — this week\'s workouts only arrived through the backup sync, so they can lag. Re-run scripts/register-strava-webhook.sh.'
  }
  return null
}

/** Revoke the connection. Deliberately does NOT delete activities: they are
 *  the canonical training history (HR zones, Training Load, plan backfills),
 *  and reconnecting resumes syncing into the same rows. */
export async function disconnectStrava(): Promise<void> {
  const userId = await getUserId()
  if (!userId) return
  const { error } = await supabase
    .from('user_integrations')
    .delete()
    .eq('user_id', userId)
    .eq('service', 'strava')
  if (error) throw new Error('Could not disconnect. Please try again.')
}

export function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  if (h > 0) return `${h}h ${m}m`
  return `${m}m`
}

export function formatDistance(meters: number, sport: string): string {
  if (!meters) return ''
  const s = sport?.toLowerCase() ?? ''
  if (s.includes('swim')) return `${Math.round(meters)}m`
  const km = meters / 1000
  return `${km.toFixed(1)} km`
}

export function sportLabel(sport: string): string {
  const map: Record<string, string> = {
    Run: 'Run', VirtualRun: 'Run', TrailRun: 'Trail Run',
    Ride: 'Ride', VirtualRide: 'Ride', MountainBikeRide: 'MTB', GravelRide: 'Gravel',
    Swim: 'Swim', OpenWaterSwim: 'Open Water',
    Walk: 'Walk', Hike: 'Hike',
    WeightTraining: 'Strength Training', Workout: 'Workout',
    Yoga: 'Yoga', Pilates: 'Pilates',
    Ski: 'Ski', BackcountrySki: 'Ski', NordicSki: 'Nordic Ski',
    Kayaking: 'Kayak', Rowing: 'Row', Crossfit: 'CrossFit',
  }
  return map[sport] ?? sport ?? 'Activity'
}

/** Pill colors used by Recent Workouts and the OnDeck Strava data block. */
export function getSportStyle(sportType: string): { label: string; color: string; bg: string } {
  const type = sportType?.toLowerCase() ?? ''
  if (type.includes('run')) return { label: 'Run', color: BLUE, bg: 'rgba(133,183,235,0.12)' }
  if (type.includes('ride') || type.includes('cycling')) return { label: 'Ride', color: TEAL, bg: 'rgba(93,202,165,0.12)' }
  if (type.includes('weight') || type.includes('crossfit')) return { label: 'Strength Training', color: AMBER, bg: 'rgba(239,159,39,0.12)' }
  if (type.includes('swim')) return { label: 'Swim', color: BLUE, bg: 'rgba(133,183,235,0.12)' }
  if (type.includes('walk') || type.includes('hike')) return { label: 'Walk', color: TEAL, bg: 'rgba(93,202,165,0.12)' }
  return { label: sportLabel(sportType), color: BLUE, bg: 'rgba(133,183,235,0.12)' }
}

/** Maps a Strava `sport_type` to the scheduled-activity vocabulary used
 *  throughout the app (workout plan, journal, activity tag scoping). Used
 *  by useTodayWorkout for matching, by DashboardScreen for stale-link
 *  guards, and by activityTags for catalog filtering by sport. */
// sport_type_raw → the app's activity vocabulary. Despite the name this is no
// longer Strava-only: it drives workout icons (iconTypes), tag filtering
// (activityTags) and card labels for EVERY provider.
//
// The Health Auto Export entries are Apple Health's display names ("Outdoor
// Run", "Traditional Strength Training"). Nothing sends them today, but rows
// stored when something did still render through them, so they stay.
export const STRAVA_MAP: Record<string, string> = {
  // ── Strava vocabulary ──
  WeightTraining: 'Strength Training', Crossfit: 'Strength Training', Workout: 'Strength Training',
  Run: 'Run', TrailRun: 'Run', VirtualRun: 'Run',
  Ride: 'Cycling', VirtualRide: 'Cycling', MountainBikeRide: 'Cycling', GravelRide: 'Cycling', EBikeRide: 'Cycling',
  EMountainBikeRide: 'Cycling',
  Swim: 'Swimming', OpenWaterSwim: 'Swimming',
  Yoga: 'Yoga / Mobility', Pilates: 'Yoga / Mobility',
  Walk: 'Cardio', Hike: 'Cardio', Elliptical: 'Cardio', StairStepper: 'Cardio', Rowing: 'Cardio',
  VirtualRow: 'Cardio', HighIntensityIntervalTraining: 'Cardio',
  Soccer: 'Sport', Tennis: 'Sport', Basketball: 'Sport', Pickleball: 'Sport', Golf: 'Sport',
  Ski: 'Sport', BackcountrySki: 'Sport', NordicSki: 'Sport', Snowboard: 'Sport',
  Surfing: 'Sport', Kayaking: 'Sport', Canoeing: 'Sport', StandUpPaddling: 'Sport',

  // ── Health Auto Export display names (retired; older rows only) ──
  'Traditional Strength Training': 'Strength Training',
  'Functional Strength Training': 'Strength Training',
  'Core Training': 'Strength Training',
  'Cross Training': 'Strength Training',
  'Strength Training': 'Strength Training',
  'Outdoor Run': 'Run', 'Indoor Run': 'Run', 'Treadmill Run': 'Run', 'Trail Run': 'Run',
  'Outdoor Cycle': 'Cycling', 'Indoor Cycle': 'Cycling',
  'Outdoor Cycling': 'Cycling', 'Indoor Cycling': 'Cycling',
  'Pool Swim': 'Swimming', 'Open Water Swim': 'Swimming',
  Flexibility: 'Yoga / Mobility', Cooldown: 'Yoga / Mobility', Stretching: 'Yoga / Mobility',
  'Mind and Body': 'Yoga / Mobility',
  Hiking: 'Cardio', 'Mixed Cardio': 'Cardio', 'Jump Rope': 'Cardio',
  'Stair Climbing': 'Cardio', 'High Intensity Interval Training': 'Cardio',
  'Rock Climbing': 'Sport', 'Martial Arts': 'Sport', Boxing: 'Sport', Kickboxing: 'Sport',
}

/** Pace formatter. Cycling/MTB get km/h; everything else gets min/mile. */
export function formatPace(speedMs: number, sport: string): string {
  if (!speedMs || speedMs <= 0) return ''
  const s = sport?.toLowerCase() ?? ''
  if (s.includes('ride') || s.includes('bike') || s.includes('cycling')) {
    const kph = speedMs * 3.6
    return `${kph.toFixed(1)} km/h`
  }
  // Round the TOTAL first: rounding only the seconds part turned 7:59.7 into
  // "7:60 /mi" instead of "8:00 /mi".
  const secPerMile = Math.round(1609.34 / speedMs)
  const min = Math.floor(secPerMile / 60)
  const sec = secPerMile % 60
  return `${min}:${String(sec).padStart(2, '0')} /mi`
}

/** Standard summary line: duration · distance · calories.
 *  Used by Recent Workouts and the OnDeck Strava data block. */
export function buildActivitySummary(activity: StravaActivity): string {
  const parts: string[] = []
  parts.push(formatDuration(activity.moving_time_s))
  if (activity.distance_m > 0) parts.push(formatDistance(activity.distance_m, activity.sport_type))
  const kcal = activityCalories(activity)
  if (kcal) parts.push(`${kcal} cal`)
  return parts.join(' · ')
}

/** kcal to display. The provider's `calories` when present (every stored
 *  activity has it). Otherwise kilojoules of mechanical WORK taken 1:1 as
 *  kcal burned — Strava's own convention: ~24% muscle efficiency cancels the
 *  4.184 kJ/kcal factor. The old `kJ × 0.239` converted units but ignored
 *  efficiency, understating a ride's burn ~4×. */
export function activityCalories(a: Pick<StravaActivity, 'calories' | 'kilojoules'>): number | null {
  if (a.calories && a.calories > 0) return Math.round(a.calories)
  if (a.kilojoules && a.kilojoules > 0) return Math.round(a.kilojoules)
  return null
}
