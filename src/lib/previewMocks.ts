import type { StravaActivityDetail } from './strava'
import { getMaxHR } from './hrZones'

/** URL flag (`?preview=…`) drives a synthetic OnDeck workout state for design
 *  review. Each mode renders the OnDeck card as if the user has that activity
 *  scheduled today; the `-matched` suffix also injects a mock matched Strava
 *  activity so the "Matched from Strava" / full StravaActivityCards path
 *  exercises without a real recording.
 *
 *  `strava-matched` is preserved as a backward-compatible alias for
 *  `run-matched` since earlier docs referenced that flag.
 */
export type PreviewMode =
  | 'strava-matched'
  | 'run' | 'run-matched'
  | 'cycling' | 'cycling-matched'
  | 'swimming' | 'swimming-matched'
  | 'yoga' | 'yoga-matched'
  | 'cardio' | 'cardio-matched'
  | 'sport' | 'sport-matched'
  | 'strength' | 'strength-matched'

const PREVIEW_MODES: ReadonlySet<string> = new Set([
  'strava-matched',
  'run', 'run-matched',
  'cycling', 'cycling-matched',
  'swimming', 'swimming-matched',
  'yoga', 'yoga-matched',
  'cardio', 'cardio-matched',
  'sport', 'sport-matched',
  'strength', 'strength-matched',
])

export function asPreviewMode(value: string | null): PreviewMode | null {
  return value && PREVIEW_MODES.has(value) ? (value as PreviewMode) : null
}

export function isStrengthPreview(mode: PreviewMode | null): boolean {
  return mode === 'strength' || mode === 'strength-matched'
}

export interface PreviewWorkoutShape {
  type: string
  isStrength: boolean
  exercises?: { name: string; sets: number; reps: string; rest: string; notes: string; exerciseId?: string }[]
  lastSession?: Record<string, { weights: (number | null)[]; reps: (number | null)[]; types?: ('warmup' | null)[] }>
  stravaActivityId?: number
}

// Library ids so gym mode's preview finds muscles and past bests.
const STRENGTH_EXERCISES = [
  { name: 'Back Squat',   sets: 3, reps: '5', rest: '90s', notes: '', exerciseId: 'barbell-back-squat' },
  { name: 'Bench Press',  sets: 3, reps: '5', rest: '90s', notes: 'Pause the first rep', exerciseId: 'barbell-bench-press' },
  { name: 'Barbell Row',  sets: 3, reps: '8', rest: '60s', notes: '', exerciseId: 'bent-over-barbell-row' },
  { name: 'Chest Dip',    sets: 3, reps: '8-12', rest: '60s', notes: '', exerciseId: 'chest-dip' },
]

const STRENGTH_LAST_SESSION = {
  'Back Squat':   { weights: [135, 185, 185, 185], reps: [5, 5, 5, 4], types: ['warmup' as const, null, null, null] },
  'Bench Press':  { weights: [135, 135, 135], reps: [5, 5, 5] },
  'Barbell Row':  { weights: [115, 115, 115], reps: [8, 8, 7] },
  'Chest Dip':    { weights: [0, 0, 0], reps: [12, 10, 9] },
}

/** Workout overrides for each mode — type/strength flag + (for strength) the
 *  exercise list and last-session prior values. Action callbacks are added
 *  by the caller because they wrap the live workout object. */
export function getPreviewWorkoutShape(mode: PreviewMode | null): PreviewWorkoutShape | null {
  if (!mode) return null
  switch (mode) {
    case 'strava-matched':
    case 'run':
    case 'run-matched':
      return { type: 'Run', isStrength: false, stravaActivityId: mode === 'run' ? undefined : -1 }
    case 'cycling':
    case 'cycling-matched':
      return { type: 'Cycling', isStrength: false, stravaActivityId: mode === 'cycling' ? undefined : -3 }
    case 'swimming':
    case 'swimming-matched':
      return { type: 'Swimming', isStrength: false, stravaActivityId: mode === 'swimming' ? undefined : -4 }
    case 'yoga':
    case 'yoga-matched':
      return { type: 'Yoga / Mobility', isStrength: false, stravaActivityId: mode === 'yoga' ? undefined : -5 }
    case 'cardio':
    case 'cardio-matched':
      return { type: 'Cardio', isStrength: false, stravaActivityId: mode === 'cardio' ? undefined : -6 }
    case 'sport':
    case 'sport-matched':
      return { type: 'Sport', isStrength: false, stravaActivityId: mode === 'sport' ? undefined : -7 }
    case 'strength':
    case 'strength-matched':
      return {
        type: 'Strength Training',
        isStrength: true,
        exercises: STRENGTH_EXERCISES,
        lastSession: STRENGTH_LAST_SESSION,
        stravaActivityId: mode === 'strength' ? undefined : -2,
      }
  }
}

interface DetailSeed {
  id: string
  name: string
  sport_type: string
  distance_m: number
  moving_time_s: number
  elapsed_time_s: number
  total_elevation_gain_m: number
  average_heartrate: number | null
  max_heartrate: number | null
  calories: number | null
  kilojoules: number | null
  has_heartrate: boolean
  average_speed_ms: number | null
  hr_zones?: { zone: number; min: number; max: number; seconds: number }[] | null
}

const RUN_DETAIL: DetailSeed = {
  id: '-1', name: 'Morning Run', sport_type: 'Run',
  distance_m: 3200, moving_time_s: 1200, elapsed_time_s: 1320,
  total_elevation_gain_m: 39,
  average_heartrate: 140, max_heartrate: 163,
  calories: 246, kilojoules: 1030, has_heartrate: true,
  average_speed_ms: 1609.34 / 604,                // 10:04 /mi
  hr_zones: [
    { zone: 1, min: 0, max: 0, seconds: 30 },
    { zone: 2, min: 0, max: 0, seconds: 240 },
    { zone: 3, min: 0, max: 0, seconds: 720 },
    { zone: 4, min: 0, max: 0, seconds: 300 },
    { zone: 5, min: 0, max: 0, seconds: 0 },
  ],
}

const CYCLING_DETAIL: DetailSeed = {
  id: '-3', name: 'Evening Ride', sport_type: 'Ride',
  distance_m: 25000, moving_time_s: 3900, elapsed_time_s: 4200,
  total_elevation_gain_m: 220,
  average_heartrate: 132, max_heartrate: 158,
  calories: 480, kilojoules: 2010, has_heartrate: true,
  average_speed_ms: 25000 / 3900,
  hr_zones: [
    { zone: 1, min: 0, max: 0, seconds: 180 },
    { zone: 2, min: 0, max: 0, seconds: 1200 },
    { zone: 3, min: 0, max: 0, seconds: 1800 },
    { zone: 4, min: 0, max: 0, seconds: 600 },
    { zone: 5, min: 0, max: 0, seconds: 120 },
  ],
}

const SWIMMING_DETAIL: DetailSeed = {
  id: '-4', name: 'Pool Session', sport_type: 'Swim',
  distance_m: 1500, moving_time_s: 1920, elapsed_time_s: 2100,
  total_elevation_gain_m: 0,
  average_heartrate: null, max_heartrate: null,
  calories: 280, kilojoules: 1170, has_heartrate: false,
  average_speed_ms: 1500 / 1920,
  hr_zones: null,
}

const YOGA_DETAIL: DetailSeed = {
  id: '-5', name: 'Yoga Flow', sport_type: 'Yoga',
  distance_m: 0, moving_time_s: 2100, elapsed_time_s: 2100,
  total_elevation_gain_m: 0,
  average_heartrate: 95, max_heartrate: 118,
  calories: 142, kilojoules: 595, has_heartrate: true,
  average_speed_ms: null,
  hr_zones: null,
}

const CARDIO_DETAIL: DetailSeed = {
  id: '-6', name: 'Trail Hike', sport_type: 'Hike',
  distance_m: 6000, moving_time_s: 4500, elapsed_time_s: 5100,
  total_elevation_gain_m: 310,
  average_heartrate: 110, max_heartrate: 138,
  calories: 380, kilojoules: 1590, has_heartrate: true,
  average_speed_ms: 6000 / 4500,
  hr_zones: [
    { zone: 1, min: 0, max: 0, seconds: 1200 },
    { zone: 2, min: 0, max: 0, seconds: 2400 },
    { zone: 3, min: 0, max: 0, seconds: 800 },
    { zone: 4, min: 0, max: 0, seconds: 100 },
    { zone: 5, min: 0, max: 0, seconds: 0 },
  ],
}

const SPORT_DETAIL: DetailSeed = {
  id: '-7', name: 'Tennis Match', sport_type: 'Tennis',
  distance_m: 0, moving_time_s: 5400, elapsed_time_s: 5700,
  total_elevation_gain_m: 0,
  average_heartrate: 128, max_heartrate: 168,
  calories: 520, kilojoules: 2178, has_heartrate: true,
  average_speed_ms: null,
  hr_zones: [
    { zone: 1, min: 0, max: 0, seconds: 600 },
    { zone: 2, min: 0, max: 0, seconds: 1500 },
    { zone: 3, min: 0, max: 0, seconds: 2400 },
    { zone: 4, min: 0, max: 0, seconds: 800 },
    { zone: 5, min: 0, max: 0, seconds: 100 },
  ],
}

const STRENGTH_DETAIL: DetailSeed = {
  id: '-2', name: 'Pull Day', sport_type: 'WeightTraining',
  distance_m: 0, moving_time_s: 2700, elapsed_time_s: 3300,
  total_elevation_gain_m: 0,
  average_heartrate: 118, max_heartrate: 152,
  calories: 312, kilojoules: 1306, has_heartrate: true,
  average_speed_ms: null,
  hr_zones: [
    { zone: 1, min: 0, max: 0, seconds: 1500 },
    { zone: 2, min: 0, max: 0, seconds: 900 },
    { zone: 3, min: 0, max: 0, seconds: 240 },
    { zone: 4, min: 0, max: 0, seconds: 60 },
    { zone: 5, min: 0, max: 0, seconds: 0 },
  ],
}

function seedToDetail(seed: DetailSeed): StravaActivityDetail {
  const nowIso = new Date().toISOString()
  // Mock zones use synthetic min/max — getMaxHR() must match `hr_zones_max_hr`
  // for <HRZoneSummary> to accept the precomputed seconds.
  return {
    ...seed,
    start_date: nowIso,
    start_date_local: nowIso,
    average_cadence: null,
    hr_zones: seed.hr_zones ?? null,
    hr_zones_max_hr: seed.hr_zones ? getMaxHR() : null,
    streams: null,
  }
}

/** `&whoop` beside a `-matched` mode: the matched workout as a Whoop-only
 *  recording — Whoop's own zones (no bpm bounds, no max-HR snapshot), its
 *  strain and calories, no Strava id. */
function asWhoopOnly(d: StravaActivityDetail): StravaActivityDetail {
  const total = (d.hr_zones ?? []).reduce((s, z) => s + z.seconds, 0) || d.moving_time_s
  const shares = [0.3, 0.3, 0.25, 0.1, 0]
  return {
    ...d,
    id: '',
    average_heartrate: 130,
    max_heartrate: 160,
    calories: 600,
    hr_zones: shares.map((p, i) => ({ zone: i + 1, min: null as unknown as number, max: null as unknown as number, seconds: Math.round(total * p) })),
    hr_zones_max_hr: null,
    whoop: { strain: 12.345678, calories: 600, avg_hr: 130, max_hr: 160 },
  }
}

/** Build the mock matched StravaActivityDetail for the given mode, or null
 *  when the mode is unmatched. */
export function getPreviewMatchedDetail(mode: PreviewMode | null): StravaActivityDetail | null {
  const d = matchedDetail(mode)
  const whoop = typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('whoop')
  return d && whoop ? asWhoopOnly(d) : d
}

function matchedDetail(mode: PreviewMode | null): StravaActivityDetail | null {
  if (!mode) return null
  switch (mode) {
    case 'strava-matched':
    case 'run-matched':       return seedToDetail(RUN_DETAIL)
    case 'cycling-matched':   return seedToDetail(CYCLING_DETAIL)
    case 'swimming-matched':  return seedToDetail(SWIMMING_DETAIL)
    case 'yoga-matched':      return seedToDetail(YOGA_DETAIL)
    case 'cardio-matched':    return seedToDetail(CARDIO_DETAIL)
    case 'sport-matched':     return seedToDetail(SPORT_DETAIL)
    case 'strength-matched':  return seedToDetail(STRENGTH_DETAIL)
    default:                  return null
  }
}
