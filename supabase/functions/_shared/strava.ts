// Strava mapping — the pure half of the integration.
//
// Strava's API answers only for paying Strava subscribers. Rows with provider
// apple_health or google_health come from older versions of the app, which used
// those as stand-ins; nothing creates them now.
//
// Deno-free on purpose (no Deno.env, no fetch, no npm imports) so the Vitest
// suite can exercise it directly — see src/lib/strava.test.ts. Everything that
// talks to Strava or PostgREST lives in ./stravaIngest.ts.
//
// Deliberate choices:
//   - HR zones come from _shared/hrZones.ts, the one zone implementation for
//     every provider.
//   - Workout linking goes through _shared/workoutLink.ts, which ranks the
//     sets-bearing / planned workout first. Picking the oldest candidate could
//     orphan a workout holding sets.
//   - Walks are dropped at the door: auto-detected Apple Watch walks sync to
//     Strava too, and would pad Recent Workouts and Training Load.

import { computeZonesFromSamples, type HRSample, type HRZone, type ZoneBoundary } from './hrZones.ts'
import { MIN_OVERLAP, overlapRatio } from './whoop.ts'
import { deletedAtSource, planSourceDelete, type DeleteContext, type DeletePlan } from './sourceDelete.ts'

export type { DeleteContext, DeletePlan }

export const STRAVA_API       = 'https://www.strava.com/api/v3'
export const STRAVA_TOKEN_URL = 'https://www.strava.com/oauth/token'

/** Every stream channel activity_streams accepts, minus `breathing` (Strava
 *  has no such stream). Requested with key_by_type=true. */
export const ALL_STREAMS = 'time,distance,latlng,altitude,velocity_smooth,heartrate,cadence,watts,temp,moving,grade_smooth'

/** Must match the CHECK constraint on activity_streams.channel. Anything else
 *  Strava adds later is dropped rather than failing the insert. */
const VALID_CHANNELS = new Set([
  'time', 'distance', 'heartrate', 'cadence', 'watts', 'altitude',
  'velocity_smooth', 'latlng', 'temp', 'moving', 'grade_smooth', 'breathing',
])

/**
 * Strava sport_type → activity_types.id.
 * Mirrors the seeded provider_mappings in activity_types, extended with the
 * sport types Strava has added since (HIIT, Workout variants, racquet sports).
 * Unknown values fall through to 'other'.
 */
export const SPORT_TO_ACTIVITY_TYPE_ID: Record<string, string> = {
  // strength
  WeightTraining: 'strength_training',
  Workout:        'strength_training',
  Crossfit:       'strength_training',
  // running
  Run:        'run',
  TrailRun:   'run',
  VirtualRun: 'run',
  // cycling
  Ride:             'cycling',
  VirtualRide:      'cycling',
  MountainBikeRide: 'cycling',
  GravelRide:       'cycling',
  EBikeRide:        'cycling',
  EMountainBikeRide:'cycling',
  Velomobile:       'cycling',
  Handcycle:        'cycling',
  // swimming
  Swim:          'swimming',
  OpenWaterSwim: 'swimming',
  // mobility
  Yoga:       'yoga_mobility',
  Pilates:    'yoga_mobility',
  Stretching: 'yoga_mobility',
  // general cardio
  Walk:                          'cardio',
  Hike:                          'cardio',
  Elliptical:                    'cardio',
  StairStepper:                  'cardio',
  Rowing:                        'cardio',
  VirtualRow:                    'cardio',
  HighIntensityIntervalTraining: 'cardio',
  IceSkate:                      'cardio',
  RollerSki:                     'cardio',
  // sport
  Soccer:          'sport',
  Tennis:          'sport',
  Basketball:      'sport',
  Pickleball:      'sport',
  Racquetball:     'sport',
  Squash:          'sport',
  Badminton:       'sport',
  TableTennis:     'sport',
  Volleyball:      'sport',
  Golf:            'sport',
  Ski:             'sport',
  AlpineSki:       'sport',
  BackcountrySki:  'sport',
  NordicSki:       'sport',
  Snowboard:       'sport',
  Snowshoe:        'sport',
  Surfing:         'sport',
  Kayaking:        'sport',
  Canoeing:        'sport',
  StandUpPaddling: 'sport',
  Skateboard:      'sport',
  Sailing:         'sport',
  Wheelchair:      'sport',
  Windsurf:        'sport',
  Kitesurf:        'sport',
  RockClimbing:    'sport',
  InlineSkate:     'sport',
}

export function resolveActivityType(sportType: string | null | undefined): string {
  return (sportType && SPORT_TO_ACTIVITY_TYPE_ID[sportType]) || 'other'
}

/** Sport types never imported. Walks only: Apple Watch auto-detects them and
 *  files each as a workout, which Strava then mirrors. Hikes stay — they are
 *  intentional activity. Same rule as the Apple Health ingest had. */
const EXCLUDED_SPORTS = new Set(['Walk'])

export function isExcludedSport(sportType: string | null | undefined): boolean {
  return !!sportType && EXCLUDED_SPORTS.has(sportType)
}

export function sportTypeOf(a: { sport_type?: string | null; type?: string | null }): string {
  return a.sport_type ?? a.type ?? 'Workout'
}

// ── Types ────────────────────────────────────────────────────────────────────

type StreamChannel = { data: number[] }

/** /activities/{id}/streams?key_by_type=true — only what we read is typed. */
export interface StravaStreams {
  time?: StreamChannel
  heartrate?: StreamChannel
  [channel: string]: StreamChannel | undefined
}

/** Strava DetailedActivity / SummaryActivity. Extra keys are tolerated.
 *  Read the id with stravaIdOf, never `id` directly — see parseStravaJson. */
export interface StravaActivityRaw {
  /** A number while it fits; the exact digits (a string) once parseStravaJson
   *  meets one too large for a JS number. */
  id: number | string
  /** The same id as a string. Strava added it ahead of 64-bit ids. */
  id_str?: string | null
  name?: string | null
  type?: string | null
  sport_type?: string | null
  start_date?: string | null
  start_date_local?: string | null
  timezone?: string | null
  utc_offset?: number | null
  distance?: number | null
  moving_time?: number | null
  elapsed_time?: number | null
  total_elevation_gain?: number | null
  elev_high?: number | null
  elev_low?: number | null
  average_speed?: number | null
  max_speed?: number | null
  average_cadence?: number | null
  average_watts?: number | null
  max_watts?: number | null
  weighted_average_watts?: number | null
  kilojoules?: number | null
  average_heartrate?: number | null
  max_heartrate?: number | null
  calories?: number | null
  device_name?: string | null
  gear_id?: string | null
  description?: string | null
  trainer?: boolean
  commute?: boolean
  map?: { summary_polyline?: string | null; polyline?: string | null } | null
  start_latlng?: number[] | null
  end_latlng?: number[] | null
  location_city?: string | null
  location_state?: string | null
  location_country?: string | null
  visibility?: string | null
  has_heartrate?: boolean
  average_temp?: number | null
  perceived_exertion?: number | null
  [key: string]: unknown
}

// ── Identity ─────────────────────────────────────────────────────────────────
//
// Strava ids are STRINGS everywhere in this integration. From 2027-06-01
// Strava may issue activity and athlete ids past 2^53, the largest integer a
// JS number holds exactly (notice of 2026-11-21); a plain JSON.parse would
// round one to a neighbouring id — fetching the wrong activity, or none. The
// database already stores them as text (external_ids->>strava,
// user_integrations.athlete_id).

/** A Strava id as its decimal digits, or null when `v` isn't one. Accepts the
 *  string forms (id_str, or what parseStravaJson keeps) and a number only
 *  while it is exact. */
export function stravaIdFrom(v: unknown): string | null {
  if (typeof v === 'string') return /^[1-9]\d{0,19}$/.test(v) ? v : null
  if (typeof v === 'number') return Number.isSafeInteger(v) && v > 0 ? String(v) : null
  return null
}

/** An activity's (or athlete's) id: `id_str` when Strava sent it, else `id`. */
export function stravaIdOf(o: { id?: unknown; id_str?: unknown } | null | undefined): string | null {
  return stravaIdFrom(o?.id_str) ?? stravaIdFrom(o?.id)
}

/**
 * JSON.parse for Strava API responses and webhook bodies: an integer too large
 * for a JS number is kept as its exact source digits (a string) instead of
 * being rounded. Webhook events carry ids only as numbers (object_id,
 * owner_id; no _str twins announced), so `id_str` alone can't cover them.
 *
 * Uses the reviver's source-text context (V8 11.4+: Deno 2, Node 21+). On a
 * runtime without it the value passes through rounded and stravaIdFrom then
 * rejects it, so a too-large id fails loudly rather than becoming a wrong one.
 */
export function parseStravaJson(text: string): unknown {
  return JSON.parse(text, (_key, value, context?: { source?: string }) =>
    typeof value === 'number' && Number.isInteger(value) && !Number.isSafeInteger(value) &&
    typeof context?.source === 'string' && /^-?\d+$/.test(context.source)
      ? context.source
      : value,
  )
}

/** Deterministic activities.id for a NEW Strava row, so the webhook and the
 *  reconciler racing on the same activity coalesce into one row via
 *  upsert(on_conflict=id) instead of one of them tripping the unique index.
 *
 *  SHA-256 rather than the md5 the pre-removal code used: WebCrypto has no
 *  md5, and the old ids never need to be re-derived — existing rows are found
 *  by external_ids->>strava before any id is computed. Hashes the decimal
 *  digits, so ids that were numbers before ids went to strings keep the
 *  same uuid. */
export async function stravaActivityUuid(stravaId: string): Promise<string> {
  const bytes = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`activity-strava-${stravaId}`)),
  )
  const hex = Array.from(bytes.slice(0, 16), b => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

// ── HR zones ─────────────────────────────────────────────────────────────────

/** Strava streams carry parallel `time[]` (seconds from start) and
 *  `heartrate[]` arrays. Convert to the timestamped samples the shared zone
 *  math takes, so there is exactly one zone implementation in the codebase. */
export function streamsToHRSamples(streams: StravaStreams | null | undefined, startIso: string): HRSample[] {
  const time = streams?.time?.data
  const hr = streams?.heartrate?.data
  const startMs = new Date(startIso).getTime()
  if (!time?.length || !hr?.length || !Number.isFinite(startMs)) return []
  const n = Math.min(time.length, hr.length)
  const out: HRSample[] = []
  for (let i = 0; i < n; i++) {
    out.push({ t: new Date(startMs + time[i] * 1000).toISOString(), v: hr[i] })
  }
  return out
}

export function computeStravaZones(
  streams: StravaStreams | null | undefined,
  startIso: string,
  maxHR: number,
  zoneOverrides?: ZoneBoundary[] | null,
): HRZone[] | null {
  return computeZonesFromSamples(streamsToHRSamples(streams, startIso), maxHR, zoneOverrides)
}

// ── Row builders ─────────────────────────────────────────────────────────────

/** "(GMT-08:00) America/Los_Angeles" → "America/Los_Angeles". Postgres
 *  AT TIME ZONE only accepts the bare IANA name. */
export function ianaTimezone(tz: string | null | undefined): string | null {
  return tz ? tz.replace(/^\([^)]+\)\s*/, '') : null
}

/** Strava's start_date_local is wall-clock time labelled as UTC ("…Z"), so its
 *  first ten characters ARE the local date the activity felt like. */
export function localDateOf(a: Pick<StravaActivityRaw, 'start_date' | 'start_date_local'>): string {
  return (a.start_date_local ?? a.start_date ?? '').slice(0, 10)
}

export function endedAtOf(a: Pick<StravaActivityRaw, 'start_date' | 'elapsed_time'>): string | null {
  if (!a.start_date) return null
  const startMs = new Date(a.start_date).getTime()
  if (!Number.isFinite(startMs)) return null
  return new Date(startMs + Math.max(0, a.elapsed_time ?? 0) * 1000).toISOString()
}

/**
 * The `activities` columns Strava owns. Deliberately excludes id, user_id,
 * workout_id, external_ids, hr_zones and metadata — the caller decides those,
 * because an update must not unlink a workout, wipe tags' anchor, or clobber
 * zones computed earlier with nothing.
 */
export function buildActivityFields(a: StravaActivityRaw): Record<string, unknown> {
  const sport = sportTypeOf(a)
  return {
    provider:             'strava',
    activity_type_id:     resolveActivityType(sport),
    sport_type_raw:       sport,
    name:                 a.name                   ?? null,
    description:          a.description            ?? null,
    started_at:           a.start_date             ?? null,
    ended_at:             endedAtOf(a),
    local_date:           localDateOf(a),
    timezone:             ianaTimezone(a.timezone),
    utc_offset_s:         a.utc_offset             ?? null,
    duration_s:           a.moving_time            ?? 0,
    elapsed_s:            a.elapsed_time           ?? null,
    distance_m:           a.distance               ?? null,
    elevation_gain_m:     a.total_elevation_gain   ?? null,
    elev_high_m:          a.elev_high              ?? null,
    elev_low_m:           a.elev_low               ?? null,
    avg_speed_ms:         a.average_speed          ?? null,
    max_speed_ms:         a.max_speed              ?? null,
    avg_cadence:          a.average_cadence        ?? null,
    avg_power_w:          a.average_watts          ?? null,
    max_power_w:          a.max_watts              ?? null,
    weighted_avg_power_w: a.weighted_average_watts ?? null,
    kilojoules:           a.kilojoules             ?? null,
    calories:             a.calories               ?? null,
    avg_hr:               a.average_heartrate      ?? null,
    max_hr:               a.max_heartrate          ?? null,
    has_heartrate:        a.has_heartrate          ?? false,
    perceived_exertion:   a.perceived_exertion     ?? null,
    temperature_c:        a.average_temp           ?? null,
    is_indoor:            a.trainer                ?? false, // Strava conflates the two
    is_trainer:           a.trainer                ?? false,
    is_commute:           a.commute                ?? false,
    gear_id:              a.gear_id                ?? null,
    device_name:          a.device_name            ?? null,
    start_latlng:         a.start_latlng?.length ? a.start_latlng : null,
    end_latlng:           a.end_latlng?.length   ? a.end_latlng   : null,
    summary_polyline:     a.map?.summary_polyline  ?? null,
    polyline:             a.map?.polyline          ?? null,
    location_city:        a.location_city          ?? null,
    location_state:       a.location_state         ?? null,
    location_country:     a.location_country       ?? null,
    visibility:           a.visibility             ?? null,
    // Rare-use blobs, kept recoverable without widening the row.
    summary: {
      laps:             a.laps             ?? null,
      splits_metric:    a.splits_metric    ?? null,
      // Strava names the per-mile splits `splits_standard`, not
      // `splits_imperial`.
      splits_standard:  a.splits_standard  ?? null,
      best_efforts:     a.best_efforts     ?? null,
      segment_efforts:  a.segment_efforts  ?? null,
      available_zones:  a.available_zones  ?? null,
    },
    source:               'provider',
    synced_at:            new Date().toISOString(),
    updated_at:           new Date().toISOString(),
  }
}

/** One activity_streams row per channel; `data` keeps Strava's
 *  `{ data: [...] }` object so the client reads `streams[channel].data`. */
export function buildStreamRows(
  activityId: string,
  userId: string,
  streams: StravaStreams | null | undefined,
): Array<Record<string, unknown>> {
  if (!streams) return []
  const rows: Array<Record<string, unknown>> = []
  for (const [channel, value] of Object.entries(streams)) {
    if (!VALID_CHANNELS.has(channel) || !value) continue
    const arr = (value as { data?: unknown[] }).data
    rows.push({
      activity_id:  activityId,
      user_id:      userId,
      channel,
      data:         value,
      sample_count: Array.isArray(arr) ? arr.length : null,
    })
  }
  return rows
}

// ── Adopting rows from the retired providers ─────────────────────────────────

/** Start-time tolerance for recognising the same watch session delivered by
 *  another provider. Same value the Google Health dedupe used. */
export const ADOPT_TOLERANCE_S = 120

/** Only these providers' rows are ever adopted: the two stand-ins Strava
 *  replaced, Hevy (see HEVY_ADOPT_TOLERANCE_S) and Whoop (by overlap — see
 *  pickAdoptCandidate). A `manual` activity the user entered is theirs, not a
 *  copy. */
export const ADOPTABLE_PROVIDERS = ['apple_health', 'google_health', 'hevy', 'whoop']

/** A Hevy log (sets, no sensor data) and a watch recording of the same
 *  strength session start minutes apart — the user starts the two apps by
 *  hand. Same value as _shared/hevy HEVY_MATCH_TOLERANCE_S, which is the
 *  rule for the other order (Hevy arriving after Strava). Kept here as a
 *  literal rather than importing _shared/hevy. */
export const HEVY_ADOPT_TOLERANCE_S = 30 * 60

/** The window findAdoptCandidates reads; pickAdoptCandidate applies each
 *  provider's own tolerance inside it. */
export const ADOPT_QUERY_WINDOW_S = Math.max(ADOPT_TOLERANCE_S, HEVY_ADOPT_TOLERANCE_S)

export interface AdoptCandidate {
  id: string
  provider: string
  activity_type_id: string
  started_at: string
  /** Read for Whoop rows, which are matched by overlap. */
  ended_at?: string | null
  workout_id: string | null
  /** Soft-deleted by the user. Still adoptable — see pickAdoptCandidate. */
  deleted_at?: string | null
  /** Read for the source-delete marker (sourceDelete.ts deletedAtSource). */
  metadata?: Record<string, unknown> | null
}

/**
 * Older versions of the app stored workouts as apple_health and google_health
 * rows. Backfilling Strava over that time would otherwise create a second row
 * for every session. Instead the Strava activity ADOPTS the existing row: same
 * id — so its activity tags and planned-workout link survive — with Strava's
 * data, streams and GPS written onto it.
 *
 * Pick among ADOPTABLE_PROVIDERS rows starting within ±ADOPT_TOLERANCE_S:
 * prefer a live row over a soft-deleted one, then a row already linked to a
 * workout, then the same activity type, then the closest start. Type is a
 * preference rather than a filter because the providers' vocabularies
 * disagree at the edges (Apple's HIIT vs Strava's Workout).
 *
 * A soft-deleted row is adopted only when no live row matches, and it STAYS
 * deleted: the user removed that session, and the Strava copy must not bring
 * it back. Adopting it also records the Strava id, so later syncs see the
 * activity as stored instead of re-fetching it every night.
 *
 * Hevy rows follow their own rule: only a strength_training
 * Strava activity adopts one, within ±HEVY_ADOPT_TOLERANCE_S, and never a
 * soft-deleted one — a Hevy row is deleted when the Hevy LOG was deleted,
 * which says nothing about the session the watch recorded. Adopting keeps
 * the row's workout (with the Hevy sets) and its Hevy id; Strava's data
 * replaces the rest, and later Hevy syncs only touch the sets.
 *
 * Whoop rows match when the two recordings overlap by
 * MIN_OVERLAP of the shorter (whoop.ts — the same rule as Whoop arriving
 * second), whatever their types: Whoop's start is whole minutes and its
 * auto-detection can lag the watch. Live before deleted, like the stand-ins.
 * Adopting keeps metadata.whoop (Strava never writes metadata) and the Whoop
 * id; zones computed from Strava's HR stream replace Whoop's.
 *
 * A row deleted in the app that recorded it (a workout deleted in Whoop —
 * sourceDelete.ts deletedAtSource) is never adopted, like a deleted Hevy
 * row: that delete was about Whoop's recording, not the session, so the
 * watch's copy gets its own row instead of hiding under the deleted one.
 */
export function pickAdoptCandidate(
  candidates: AdoptCandidate[],
  startIso: string,
  activityTypeId: string,
  endIso: string | null = null,
): AdoptCandidate | null {
  const startMs = new Date(startIso).getTime()
  if (!Number.isFinite(startMs)) return null
  const eligible = candidates.filter(c => {
    if (!ADOPTABLE_PROVIDERS.includes(c.provider)) return false
    if (deletedAtSource(c)) return false
    const ms = new Date(c.started_at).getTime()
    if (!Number.isFinite(ms)) return false
    if (c.provider === 'hevy') {
      return activityTypeId === 'strength_training' && c.activity_type_id === 'strength_training' &&
        !c.deleted_at && Math.abs(ms - startMs) <= HEVY_ADOPT_TOLERANCE_S * 1000
    }
    if (c.provider === 'whoop') {
      return overlapRatio(startIso, endIso, c.started_at, c.ended_at ?? null) >= MIN_OVERLAP
    }
    return Math.abs(ms - startMs) <= ADOPT_TOLERANCE_S * 1000
  })
  if (eligible.length === 0) return null
  const score = (c: AdoptCandidate) =>
    (c.deleted_at ? 0 : 4) + (c.workout_id ? 2 : 0) + (c.activity_type_id === activityTypeId ? 1 : 0)
  return [...eligible].sort((a, b) => {
    const d = score(b) - score(a)
    if (d !== 0) return d
    return Math.abs(new Date(a.started_at).getTime() - startMs) -
           Math.abs(new Date(b.started_at).getTime() - startMs)
  })[0]
}

// ── Sync windows ─────────────────────────────────────────────────────────────

/** Nightly reconciler window. Strava retries a failed webhook delivery only
 *  briefly, so anything older than a day or two is recoverable ONLY by this
 *  pull; 14 days tolerates a two-week outage of the cron itself. */
export const RECONCILE_DAYS = 14

/** Window for the app's on-open sync: enough to catch a workout finished
 *  while the webhook was down, cheap enough (one list call when nothing is
 *  new) to run on every dashboard load. */
export const APP_SYNC_DAYS = 3

// ── Webhook liveness ─────────────────────────────────────────────────────────

/** How far back the nightly run looks for proof the webhook is delivering. */
export const WEBHOOK_LIVENESS_DAYS = 7

/** Events that can only exist if Strava POSTed to us and the path secret
 *  matched: each is logged after the athlete lookup, under a user_id. Any one
 *  of them proves delivery, whatever its outcome. webhook_unauthorized is
 *  deliberately absent — anyone can produce it. */
export const WEBHOOK_DELIVERY_KINDS = ['webhook_processed', 'webhook_skipped', 'webhook_error', 'webhook_invalid']

export interface LivenessEvent {
  kind: string
  payload: { mode?: unknown; inserted?: unknown } | null
}

/**
 * The phantom-subscription check: how many activities did a ROUTINE pull
 * (app-open or nightly) store in the window while the webhook delivered
 * nothing at all? Non-zero means push is silently dead, which can happen while
 * GET /push_subscriptions still looks healthy.
 *
 * Needs both halves. Any delivery event proves push is alive, so a pull that
 * merely beat the webhook by a few seconds (the webhook then logs
 * `unchanged`) never trips it. Backfills are excluded — inserts are their job.
 */
export function webhookSilentGap(events: LivenessEvent[]): number {
  if (events.some(e => WEBHOOK_DELIVERY_KINDS.includes(e.kind))) return 0
  let pulled = 0
  for (const e of events) {
    if (e.kind !== 'sync_ok' && e.kind !== 'sync_partial') continue
    if (e.payload?.mode !== 'app' && e.payload?.mode !== 'cron') continue
    pulled += Number(e.payload?.inserted) || 0
  }
  return pulled
}

// ── Webhook retry ────────────────────────────────────────────────────────────

/** How long a failed webhook delivery keeps being retried. */
export const WEBHOOK_RETRY_DAYS = 7

/** Per-run ceiling on retries; each costs two Strava calls (detail + streams). */
export const WEBHOOK_RETRY_MAX_PER_RUN = 10

export interface RetryEvent {
  kind: string
  payload: { object_id?: unknown; error?: unknown } | null
}

/**
 * Strava activity ids whose webhook delivery failed and that nothing has
 * fixed since, in order of first failure. `events` are this user's
 * webhook_error / webhook_processed / webhook_retried rows, OLDEST FIRST.
 *
 * A failure stays pending until a later webhook_processed (Strava delivered
 * again and it worked) or a webhook_retried without an error. Nothing else
 * recovers it: the webhook answers 200 before it works, so Strava never
 * redelivers, and the pull (syncWindow) skips every activity already stored —
 * it can only fill in a failed CREATE of an activity that starts inside its
 * window, never a failed UPDATE (an old route uploaded today would keep its
 * placeholder name and type).
 */
export function pendingWebhookRetries(events: RetryEvent[]): string[] {
  const pending = new Set<string>()
  for (const e of events) {
    // Rows logged before ids went to strings hold numbers; both forms agree.
    const id = stravaIdFrom(e.payload?.object_id)
    if (!id) continue
    if (e.kind === 'webhook_error') pending.add(id)
    else if (e.kind === 'webhook_processed') pending.delete(id)
    else if (e.kind === 'webhook_retried' && e.payload?.error == null) pending.delete(id)
  }
  return [...pending]
}

/** Unix seconds for Strava's `after` parameter. Accepts an ISO date or
 *  datetime; returns null for anything unparseable. */
export function toEpochSeconds(iso: string): number | null {
  const ms = new Date(iso).getTime()
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null
}

// ── Following a Strava-side delete ───────────────────────────────────────────

/** What a Strava-side delete may remove: sourceDelete.ts planSourceDelete,
 *  the rule Whoop's deletes follow too. */
export function planStravaDelete(c: DeleteContext): DeletePlan {
  return planSourceDelete('strava', c)
}
