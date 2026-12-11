// Whoop mapping — the pure half of the integration. The I/O
// half is ./whoopIngest.ts.
//
// Deno-free on purpose (no Deno.env, no fetch, no npm imports; crypto.subtle
// and btoa exist in Deno and Node alike) so Vitest can exercise it directly —
// see src/lib/whoop.test.ts. Same split as _shared/strava and _shared/hevy.
//
// Whoop can stand beside Strava: the band for lifting and swimming, say, and a
// watch (→ Strava) for rides. What Whoop's API gives per workout: sport, start/end,
// average and max heart rate, energy, strain, and time in each of Whoop's
// heart-rate zones. No GPS track, laps or heart-rate samples — so a
// Whoop-only row has no splits or HR chart, and its zones are Whoop's own
// (see whoopZones).

import { dateAndOffset } from './hevy.ts'
import { DEFAULT_ZONE } from './homeZone.ts'
import { deletedAtSource } from './sourceDelete.ts'
import { APP_ORIGIN } from './site.ts'

export const WHOOP_API = 'https://api.prod.whoop.com/developer'
export const WHOOP_AUTH_URL = 'https://api.prod.whoop.com/oauth/oauth2/auth'
export const WHOOP_TOKEN_URL = 'https://api.prod.whoop.com/oauth/oauth2/token'
/** `offline` is what returns a refresh token. Workouts only for now; recovery
 *  and sleep would need the user to connect again with more scopes. */
export const WHOOP_SCOPES = 'offline read:profile read:workout read:body_measurement'
/** Whoop's maximum page size for collections. */
export const WHOOP_PAGE_LIMIT = 25

// ── API shapes (only what the ingest reads) ─────────────────────────────────

export interface WhoopZoneDurations {
  zone_zero_milli?: number | null
  zone_one_milli?: number | null
  zone_two_milli?: number | null
  zone_three_milli?: number | null
  zone_four_milli?: number | null
  zone_five_milli?: number | null
}

export interface WhoopWorkoutScore {
  strain?: number | null
  average_heart_rate?: number | null
  max_heart_rate?: number | null
  kilojoule?: number | null
  percent_recorded?: number | null
  distance_meter?: number | null
  altitude_gain_meter?: number | null
  altitude_change_meter?: number | null
  zone_durations?: WhoopZoneDurations | null
}

export interface WhoopWorkout {
  id: string
  user_id?: number
  created_at?: string
  updated_at?: string
  start: string
  end: string
  /** "-08:00"; the wearer's offset at the time. */
  timezone_offset?: string | null
  sport_name?: string | null
  sport_id?: number | null
  /** SCORED | PENDING_SCORE | UNSCORABLE */
  score_state?: string | null
  score?: WhoopWorkoutScore | null
}

// ── Sports ───────────────────────────────────────────────────────────────────

interface SportInfo {
  /** Strava's sport_type for the same thing, stored as sport_type_raw so the
   *  app's labels, icons and muscle profiles (all keyed on Strava's
   *  vocabulary) work unchanged. null when Strava has no equivalent. */
  strava: string | null
  /** activities.activity_type_id */
  type: string
}

const s = (strava: string | null, type: string): SportInfo => ({ strava, type })

/**
 * Whoop sport_name (normalized, see normalizeSport) → Strava sport type +
 * activity type. Mapped here rather than through Strava's table so a Whoop
 * sport Strava lacks still gets the right activity type — and so Whoop's
 * generic "activity" doesn't become Strava's "Workout", which counts as
 * strength training. Anything unlisted imports as 'other'.
 */
export const WHOOP_SPORTS: Record<string, SportInfo> = {
  // strength
  'weightlifting':      s('WeightTraining', 'strength_training'),
  'powerlifting':       s('WeightTraining', 'strength_training'),
  'strength-trainer':   s('WeightTraining', 'strength_training'),
  'functional-fitness': s('Crossfit', 'strength_training'),
  'f45-training':       s('Crossfit', 'strength_training'),
  // swimming
  'swimming':           s('Swim', 'swimming'),
  // cycling
  'cycling':            s('Ride', 'cycling'),
  'mountain-biking':    s('MountainBikeRide', 'cycling'),
  'spin':               s('VirtualRide', 'cycling'),
  // running
  'running':            s('Run', 'run'),
  // mobility
  'yoga':               s('Yoga', 'yoga_mobility'),
  'hot-yoga':           s('Yoga', 'yoga_mobility'),
  'pilates':            s('Pilates', 'yoga_mobility'),
  'stretching':         s('Stretching', 'yoga_mobility'),
  'barre':              s(null, 'yoga_mobility'),
  'barre3':             s(null, 'yoga_mobility'),
  // cardio
  'walking':            s('Walk', 'cardio'),
  'hiking-rucking':     s('Hike', 'cardio'),
  'rowing':             s('Rowing', 'cardio'),
  'elliptical':         s('Elliptical', 'cardio'),
  'stairmaster':        s('StairStepper', 'cardio'),
  'stadium-steps':      s('StairStepper', 'cardio'),
  'hiit':               s('HighIntensityIntervalTraining', 'cardio'),
  'ice-skating':        s('IceSkate', 'cardio'),
  'assault-bike':       s(null, 'cardio'),
  'jumping-rope':       s(null, 'cardio'),
  'box-fitness':        s(null, 'cardio'),
  'climber':            s(null, 'cardio'),
  'dance':              s(null, 'cardio'),
  'triathlon':          s(null, 'cardio'),
  'duathlon':           s(null, 'cardio'),
  // sport
  'tennis':             s('Tennis', 'sport'),
  'pickleball':         s('Pickleball', 'sport'),
  'basketball':         s('Basketball', 'sport'),
  'soccer':             s('Soccer', 'sport'),
  'golf':               s('Golf', 'sport'),
  'squash':             s('Squash', 'sport'),
  'badminton':          s('Badminton', 'sport'),
  'table-tennis':       s('TableTennis', 'sport'),
  'volleyball':         s('Volleyball', 'sport'),
  'skiing':             s('AlpineSki', 'sport'),
  'cross-country-skiing': s('NordicSki', 'sport'),
  'snowboarding':       s('Snowboard', 'sport'),
  'surfing':            s('Surfing', 'sport'),
  'kayaking':           s('Kayaking', 'sport'),
  'paddleboarding':     s('StandUpPaddling', 'sport'),
  'rock-climbing':      s('RockClimbing', 'sport'),
  'inline-skating':     s('InlineSkate', 'sport'),
  'skateboarding':      s('Skateboard', 'sport'),
  'boxing':             s(null, 'sport'),
  'kickboxing':         s(null, 'sport'),
  'martial-arts':       s(null, 'sport'),
  'jiu-jitsu':          s(null, 'sport'),
  // Whoop's generic labels
  'activity':           s(null, 'other'),
  'other':              s(null, 'other'),
}

/** Never imported. Walks, as with Strava (Apple Watch and Whoop both
 *  auto-detect them), plus what Whoop lets you log for strain or recovery
 *  that isn't a workout. */
const EXCLUDED_SPORTS = new Set([
  'walking', 'dog-walking', 'stroller-walking',
  'meditation', 'sauna', 'ice-bath', 'massage-therapy', 'air-compression', 'percussive-massage',
  'cooking', 'cleaning', 'gaming', 'watching-sports', 'high-stress-work', 'public-speaking',
  'stage-performance', 'musical-performance', 'caddying', 'coaching', 'dedicated-parenting',
  'babywearing', 'toddlerwear', 'commuting', 'manual-labor', 'yard-work',
])

/** "Mountain Biking", "hiking/rucking" → "mountain-biking", "hiking-rucking". */
export function normalizeSport(name: string | null | undefined): string {
  return (name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'activity'
}

export function isExcludedWhoopSport(name: string | null | undefined): boolean {
  const key = normalizeSport(name)
  return EXCLUDED_SPORTS.has(key) || key.startsWith('operations')
}

const titleCase = (key: string) => key.split('-').map(w => w ? w[0].toUpperCase() + w.slice(1) : w).join(' ')

export interface ResolvedSport {
  key: string
  /** sport_type_raw: Strava's name when there is one, else a readable label. */
  raw: string
  activityTypeId: string
}

export function resolveWhoopSport(name: string | null | undefined): ResolvedSport {
  const key = normalizeSport(name)
  const info = WHOOP_SPORTS[key]
  return {
    key,
    raw: info?.strava ?? titleCase(key),
    activityTypeId: info?.type ?? 'other',
  }
}

/** What a Strava-style name ends in: "Morning Swim", "Lunch Weight Training". */
const NAME_NOUNS: Record<string, string> = {
  WeightTraining: 'Weight Training', Crossfit: 'CrossFit', Swim: 'Swim', Ride: 'Ride',
  MountainBikeRide: 'Mountain Bike Ride', VirtualRide: 'Spin', Run: 'Run', Hike: 'Hike',
  HighIntensityIntervalTraining: 'HIIT', StairStepper: 'Stair Stepper', AlpineSki: 'Ski',
  NordicSki: 'Nordic Ski', StandUpPaddling: 'Paddleboard', RockClimbing: 'Climb',
  InlineSkate: 'Inline Skate', IceSkate: 'Ice Skate', TableTennis: 'Table Tennis',
}

/** Strava's time-of-day naming, from the local hour. */
export function partOfDay(localHour: number): string {
  if (localHour < 4) return 'Night'
  if (localHour < 11) return 'Morning'
  if (localHour < 14) return 'Lunch'
  if (localHour < 17) return 'Afternoon'
  if (localHour < 21) return 'Evening'
  return 'Night'
}

// ── Time ─────────────────────────────────────────────────────────────────────

/** "-08:00" → -28800, "+05:30" → 19800, "Z" → 0; null when unparseable. */
export function parseOffset(tz: string | null | undefined): number | null {
  if (!tz) return null
  if (tz === 'Z') return 0
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(tz.trim())
  if (!m) return null
  const secs = Number(m[2]) * 3600 + Number(m[3]) * 60
  return m[1] === '-' ? -secs : secs
}

/** Local date, hour and UTC offset of the workout's start, in the offset
 *  Whoop recorded; in `tz`, the person's home zone, when it didn't record one. */
export function whoopLocalTime(w: Pick<WhoopWorkout, 'start' | 'timezone_offset'>, tz = DEFAULT_ZONE): { localDate: string; localHour: number; utcOffsetS: number } {
  const offset = parseOffset(w.timezone_offset)
  const ms = Date.parse(w.start)
  if (offset != null && Number.isFinite(ms)) {
    const local = new Date(ms + offset * 1000)
    return { localDate: local.toISOString().slice(0, 10), localHour: local.getUTCHours(), utcOffsetS: offset }
  }
  const { localDate, utcOffsetS } = dateAndOffset(w.start, tz)
  const hour = Number.isFinite(ms) ? new Date(ms + utcOffsetS * 1000).getUTCHours() : 12
  return { localDate, localHour: hour, utcOffsetS }
}

const secondsBetween = (a: string, b: string): number => {
  const s = Math.round((Date.parse(b) - Date.parse(a)) / 1000)
  return Number.isFinite(s) && s > 0 ? s : 0
}

// ── Scores ───────────────────────────────────────────────────────────────────

/** The score, only once Whoop has finished it. PENDING_SCORE workouts are
 *  skipped by the ingest (Whoop sends another update when scored);
 *  UNSCORABLE ones import with times only. */
export function scoreOf(w: Pick<WhoopWorkout, 'score_state' | 'score'>): WhoopWorkoutScore | null {
  return w.score_state === 'SCORED' && w.score ? w.score : null
}

/** Whoop reports energy in kJ (all energy over the workout, as Whoop
 *  estimates it); the app shows kcal. */
export const kilojouleToKcal = (kj: number): number => Math.round(kj / 4.184)

export interface StoredZone {
  zone: number
  /** null: these are Whoop's zone lines, whose bpm bounds the API doesn't give. */
  min: null
  max: null
  seconds: number
}

/**
 * Whoop's time in zones 1–5 in the shape activities.hr_zones holds, or null.
 * Zone 0 (below zone 1) is dropped — the app's zones don't count that time
 * either. These are WHOOP's zone lines (they can sit 10–20 bpm above the
 * app's), counted as they come. Stored with hr_zones_max_hr_snapshot null,
 * which is how
 * Activity Detail tells them from zones the app computed.
 */
export function whoopZones(score: WhoopWorkoutScore | null): StoredZone[] | null {
  const zd = score?.zone_durations
  if (!zd) return null
  const ms = [zd.zone_one_milli, zd.zone_two_milli, zd.zone_three_milli, zd.zone_four_milli, zd.zone_five_milli]
  const zones = ms.map((v, i) => ({ zone: i + 1, min: null, max: null, seconds: Math.round(Math.max(0, Number(v) || 0) / 1000) }))
  return zones.some(z => z.seconds > 0) ? zones : null
}

/** What metadata.whoop holds — Whoop's own numbers, kept whichever provider
 *  owns the row. Strava never writes `metadata`, so adopting or updating a
 *  row leaves this intact. */
export function whoopMeta(w: WhoopWorkout): Record<string, unknown> {
  const score = scoreOf(w)
  const zd = score?.zone_durations ?? null
  return {
    workout_id: w.id,
    sport_name: w.sport_name ?? null,
    sport_id: w.sport_id ?? null,
    score_state: w.score_state ?? null,
    strain: score?.strain ?? null,
    kilojoule: score?.kilojoule ?? null,
    calories: score?.kilojoule != null ? kilojouleToKcal(score.kilojoule) : null,
    avg_hr: score?.average_heart_rate ?? null,
    max_hr: score?.max_heart_rate ?? null,
    percent_recorded: score?.percent_recorded ?? null,
    zone_ms: zd ? {
      zero: zd.zone_zero_milli ?? 0, one: zd.zone_one_milli ?? 0, two: zd.zone_two_milli ?? 0,
      three: zd.zone_three_milli ?? 0, four: zd.zone_four_milli ?? 0, five: zd.zone_five_milli ?? 0,
    } : null,
    updated_at: w.updated_at ?? null,
  }
}

/**
 * The `activities` columns a Whoop-owned row takes from Whoop. Excludes id,
 * user_id, workout_id, external_ids, hr_zones and metadata — the ingest
 * decides those (see whoopIngest), as with Strava's buildActivityFields.
 */
export function buildWhoopActivityFields(w: WhoopWorkout, tz?: string): Record<string, unknown> {
  const sport = resolveWhoopSport(w.sport_name)
  const { localDate, localHour, utcOffsetS } = whoopLocalTime(w, tz)
  const score = scoreOf(w)
  const elapsed = secondsBetween(w.start, w.end)
  const now = new Date().toISOString()
  return {
    provider: 'whoop',
    activity_type_id: sport.activityTypeId,
    sport_type_raw: sport.raw,
    name: `${partOfDay(localHour)} ${NAME_NOUNS[sport.raw] ?? sport.raw}`,
    started_at: w.start,
    ended_at: w.end,
    local_date: localDate,
    utc_offset_s: utcOffsetS,
    // No moving time from a band: the whole workout counts.
    duration_s: elapsed,
    elapsed_s: elapsed,
    // Only when the Whoop app recorded the workout with phone GPS.
    distance_m: score?.distance_meter ?? null,
    elevation_gain_m: score?.altitude_gain_meter ?? null,
    avg_hr: score?.average_heart_rate ?? null,
    max_hr: score?.max_heart_rate ?? null,
    has_heartrate: score?.average_heart_rate != null,
    calories: score?.kilojoule != null ? kilojouleToKcal(score.kilojoule) : null,
    device_name: 'WHOOP',
    source: 'provider',
    synced_at: now,
    updated_at: now,
  }
}

/** Deterministic activities.id for a Whoop workout, like Strava's and Hevy's:
 *  a webhook and a sync racing on the same new workout upsert one row. */
export async function whoopActivityUuid(whoopId: string): Promise<string> {
  const bytes = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`activity-whoop-${whoopId}`)),
  )
  const hex = Array.from(bytes.slice(0, 16), b => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

// ── Same session, another device ─────────────────────────────────────────────

/** A Hevy log is started by hand, minutes from the band's detection — the
 *  same tolerance Strava uses for Hevy (HEVY_ADOPT_TOLERANCE_S). */
export const WHOOP_HEVY_TOLERANCE_S = 30 * 60
/** Two recordings are one session when they overlap by at least half of the
 *  shorter one. Start times alone don't work: Whoop's start is whole minutes
 *  and its detection can lag the watch by a minute or two. */
export const MIN_OVERLAP = 0.5

/** Overlap as a fraction of the shorter interval; 0 when either is empty or
 *  unparseable. */
export function overlapRatio(aStart: string, aEnd: string | null, bStart: string, bEnd: string | null): number {
  const a0 = Date.parse(aStart), a1 = aEnd ? Date.parse(aEnd) : NaN
  const b0 = Date.parse(bStart), b1 = bEnd ? Date.parse(bEnd) : NaN
  if (![a0, a1, b0, b1].every(Number.isFinite)) return 0
  const shorter = Math.min(a1 - a0, b1 - b0)
  if (shorter <= 0) return 0
  return Math.max(0, Math.min(a1, b1) - Math.max(a0, b0)) / shorter
}

export interface WhoopCandidate {
  id: string
  provider: string
  activity_type_id: string
  started_at: string
  ended_at: string | null
  elapsed_s?: number | null
  workout_id: string | null
  deleted_at: string | null
  external_ids: Record<string, unknown> | null
  /** Read for the source-delete marker (sourceDelete.ts deletedAtSource). */
  metadata?: Record<string, unknown> | null
}

/** adopt: the Whoop workout takes the row over (a Hevy log — sets, no sensor
 *  data). attach: another provider's recording stays in charge and Whoop's
 *  numbers ride along (external_ids.whoop + metadata.whoop). */
export type WhoopTargetMode = 'adopt' | 'attach'

const endOf = (c: WhoopCandidate): string | null => {
  if (c.ended_at) return c.ended_at
  const ms = Date.parse(c.started_at)
  return c.elapsed_s && Number.isFinite(ms) ? new Date(ms + c.elapsed_s * 1000).toISOString() : null
}

/**
 * The stored row a new Whoop workout belongs to, if any:
 *   - a Hevy row (strength ↔ strength, starts within WHOOP_HEVY_TOLERANCE_S
 *     or overlapping, never a deleted one) → adopt;
 *   - any other provider's row overlapping by MIN_OVERLAP → attach. A row
 *     the user deleted in HealthTRON counts too (attaching keeps the session
 *     deleted — the user removed it), but only when no live row matches.
 *     A row deleted in the app that recorded it (a ride deleted on Strava)
 *     never does: that delete was about Strava's copy, so Whoop's gets its
 *     own row — the same outcome as when Whoop's arrived first
 *     (sourceDelete.ts deletedAtSource).
 * Never another Whoop row, nor a row already carrying a Whoop id: two Whoop
 * workouts are two sessions.
 */
export function pickWhoopTarget(
  candidates: WhoopCandidate[],
  w: Pick<WhoopWorkout, 'start' | 'end'>,
  activityTypeId: string,
): { candidate: WhoopCandidate; mode: WhoopTargetMode } | null {
  const startMs = Date.parse(w.start)
  if (!Number.isFinite(startMs)) return null
  const scored: Array<{ candidate: WhoopCandidate; mode: WhoopTargetMode; overlap: number }> = []
  for (const c of candidates) {
    if (c.provider === 'whoop') continue
    if (deletedAtSource(c)) continue
    if (c.external_ids && typeof c.external_ids === 'object' && 'whoop' in c.external_ids) continue
    const overlap = overlapRatio(w.start, w.end, c.started_at, endOf(c))
    if (c.provider === 'hevy') {
      const near = Math.abs(Date.parse(c.started_at) - startMs) <= WHOOP_HEVY_TOLERANCE_S * 1000
      if (activityTypeId === 'strength_training' && c.activity_type_id === 'strength_training' &&
          !c.deleted_at && (near || overlap >= MIN_OVERLAP)) {
        scored.push({ candidate: c, mode: 'adopt', overlap })
      }
      continue
    }
    if (overlap >= MIN_OVERLAP) scored.push({ candidate: c, mode: 'attach', overlap })
  }
  if (scored.length === 0) return null
  scored.sort((a, b) => {
    const live = (a.candidate.deleted_at ? 1 : 0) - (b.candidate.deleted_at ? 1 : 0)
    if (live !== 0) return live
    if (b.overlap !== a.overlap) return b.overlap - a.overlap
    return Math.abs(Date.parse(a.candidate.started_at) - startMs) - Math.abs(Date.parse(b.candidate.started_at) - startMs)
  })
  const { candidate, mode } = scored[0]
  return { candidate, mode }
}

// ── OAuth ────────────────────────────────────────────────────────────────────

/** Where Whoop may send the browser back: the app's own origins. The token
 *  exchange must repeat the exact redirect_uri, and each must also be
 *  registered on the Whoop developer dashboard. */
export const WHOOP_REDIRECT_ORIGINS = [
  APP_ORIGIN,
  'http://localhost:5173',
  'http://localhost:5174',
]

export function isAllowedRedirect(uri: unknown): uri is string {
  return typeof uri === 'string' && WHOOP_REDIRECT_ORIGINS.includes(uri)
}

export interface StoredTokens {
  access_token: string
  /** null when Whoop didn't send one (it does with the `offline` scope). */
  refresh_token: string | null
  expires_at: string
}

/** A token endpoint response → what user_integrations stores, or null when
 *  it isn't one. Whoop sends expires_in (seconds), not an absolute time. */
export function parseTokenResponse(t: unknown, nowMs: number): StoredTokens | null {
  const r = t as Record<string, unknown> | null
  if (!r || typeof r.access_token !== 'string' || !r.access_token) return null
  const expiresIn = Number(r.expires_in)
  return {
    access_token: r.access_token,
    refresh_token: typeof r.refresh_token === 'string' && r.refresh_token ? r.refresh_token : null,
    expires_at: new Date(nowMs + (Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 3600) * 1000).toISOString(),
  }
}

// ── Webhook signature ────────────────────────────────────────────────────────

/** base64(HMAC-SHA256(timestamp + raw body)) keyed with the app's client
 *  secret — Whoop's X-WHOOP-Signature. */
export async function whoopSignature(secret: string, timestamp: string, rawBody: string): Promise<string> {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(timestamp + rawBody)))
  let bin = ''
  for (const b of mac) bin += String.fromCharCode(b)
  return btoa(bin)
}

/** How far X-WHOOP-Signature-Timestamp may be from now. Outside it, a
 *  correctly signed delivery is refused as a replay: someone who saw one
 *  POST could otherwise resend it forever, each copy spending a Whoop API
 *  call. A genuine delivery that late loses nothing — sync-whoop re-reads
 *  the window on app open and nightly. */
export const WHOOP_SIGNATURE_MAX_AGE_MS = 5 * 60_000

/** X-WHOOP-Signature-Timestamp as epoch ms, or null when it isn't one.
 *  Whoop sends epoch milliseconds; epoch seconds are read too. */
export function whoopTimestampMs(timestamp: string | null): number | null {
  const t = timestamp?.trim() ?? ''
  if (!/^\d{9,13}$/.test(t)) return null
  const n = Number(t)
  return n < 1e11 ? n * 1000 : n
}

/** A delivery is Whoop's when the signature matches AND the signed
 *  timestamp is within WHOOP_SIGNATURE_MAX_AGE_MS of `nowMs`. */
export async function verifyWhoopSignature(
  secret: string,
  timestamp: string | null,
  rawBody: string,
  signature: string | null,
  nowMs: number,
): Promise<boolean> {
  if (!secret || !timestamp || !signature) return false
  const sentMs = whoopTimestampMs(timestamp)
  if (sentMs == null || Math.abs(nowMs - sentMs) > WHOOP_SIGNATURE_MAX_AGE_MS) return false
  const expected = await whoopSignature(secret, timestamp, rawBody)
  if (expected.length !== signature.length) return false
  let diff = 0
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i)
  return diff === 0
}

// ── Sync windows ─────────────────────────────────────────────────────────────

/** App open: the last few days (the webhook normally delivered already). */
export const APP_SYNC_DAYS = 3
/** Nightly cron: two weeks, so a missed webhook or a week of the cron itself
 *  failing is still caught. */
export const RECONCILE_DAYS = 14
/** First connect / Sync now. */
export const IMPORT_DAYS = 30
export const MAX_IMPORT_DAYS = 365
