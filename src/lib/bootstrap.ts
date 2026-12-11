import { supabase } from './supabase'
import type { Meal } from './meals'
import type { BackupEventRow } from './backupStatus'
import type { EightSleepEventRow, EightSleepNightRow } from './eightSleepStatus'
import type { StravaEventRow } from './strava'

/**
 * Everything the first screen reads on open, in one request (the
 * app_bootstrap database function).
 *
 * Before it, opening the app sent ~19 reads at once, and on a cold free-tier
 * backend every one of them took 22–25 s, while a lone request took ~1–1.7 s.
 * The backend splits its time across concurrent requests, so the number of
 * requests on open is what the user waits for.
 *
 * App.syncAll starts one bootstrap per sync and hands each store its slice
 * (`slice`), in the same synchronous block as each store's race snapshot.
 * The Dashboard takes its views' slices (`take`). A slice the call didn't
 * deliver resolves undefined, and that store or view reads for itself as it
 * did before.
 */

type Row = Record<string, unknown>

export interface BootstrapData {
  day: string
  week_start: string | null
  week_end: string | null
  plans_active: Row[]
  plans_completed: Row[]
  workouts: { id: string; status: string; skip_reason: string | null; planned_type: string; updated_at: string | null; started_at?: string | null }[]
  workout_sets: {
    workout_id: string
    exercise_id: string
    set_number: number
    weight_kg: number | null
    reps: number | null
    completed_at: string | null
    rpe?: number | null
    set_type?: string | null
    /** Since 20261115000000; see workoutStore's WorkoutSetRow. */
    source?: string | null
    exercise_name: string | null
  }[]
  integrations: { service: string; athlete_id: string | null }[]
  night: Row | null
  meals: Meal[]
  recent_activities: Row[]
  week: {
    sleep: { day: string; score: number | null }[]
    strength: { local_date: string | null }[]
    hr_zones: { hr_zones: unknown }[]
  } | null
  recent_nights: { day: string; score: number | null }[]
  recent_day_activities: Row[]
  deploy_event: { kind: string; created_at: string; payload: unknown } | null
  backup_events: BackupEventRow[]
  strava_events: StravaEventRow[]
  eight_sleep_events: EightSleepEventRow[]
  latest_night: EightSleepNightRow | null
}

export type BootstrapKey = keyof BootstrapData

export interface Bootstrap {
  /** The day the call read "today" as. */
  readonly day: string
  /** The plan week the call read, `${weekStart}_${weekEnd}`, or null. */
  readonly weekKey: string | null
  /** The data, or null once the call failed or timed out. Never rejects. */
  readonly data: Promise<BootstrapData | null>
  /** A store's slice: App.syncAll only, in the block that started the call. */
  slice<K extends BootstrapKey>(key: K): Promise<BootstrapData[K] | undefined>
  /**
   * A Dashboard view's slice. `request` names what the view is reading (its
   * date and tick); the bootstrap serves the first request each view makes
   * and repeats of that same request (React StrictMode runs effects twice),
   * within TAKE_WINDOW_MS of the call. Anything else — a re-read after a
   * tick, a different day — returns undefined and the view reads for itself.
   * The caller checks the request is for `day` / `weekKey`.
   */
  take<K extends BootstrapKey>(key: K, request: string): Promise<BootstrapData[K] | undefined> | undefined
}

/** Past this, the views fall back to their own reads; App's background
 *  syncs start regardless. */
export const BOOTSTRAP_TIMEOUT_MS = 15_000
/** How long after the call the Dashboard may still take a slice: its views
 *  ask as soon as the Bootstrap reaches them, and a later read must be fresh. */
export const TAKE_WINDOW_MS = 60_000

export interface BootstrapArgs {
  day: string
  weekStart: string | null
  weekEnd: string | null
  stravaKinds: string[]
  eightSleepKinds: string[]
}

export function startBootstrap(args: BootstrapArgs, now: () => number = Date.now): Bootstrap {
  const startedAt = now()
  const weekKey = args.weekStart && args.weekEnd ? `${args.weekStart}_${args.weekEnd}` : null

  const data: Promise<BootstrapData | null> = (async () => {
    let query = supabase.rpc('app_bootstrap', {
      p_day: args.day,
      p_week_start: weekKey ? args.weekStart : null,
      p_week_end: weekKey ? args.weekEnd : null,
      p_strava_kinds: args.stravaKinds,
      p_eight_sleep_kinds: args.eightSleepKinds,
    })
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      query = query.abortSignal(AbortSignal.timeout(BOOTSTRAP_TIMEOUT_MS))
    }
    const { data, error } = await query
    if (error) throw new Error(error.message)
    const d = data as BootstrapData | null
    // A different day than asked (never expected) would hand every view the
    // wrong date's rows.
    if (!d || d.day !== args.day) throw new Error('unexpected bootstrap response')
    return d
  })().catch(err => {
    console.warn('[bootstrap] failed; each view reads for itself:', err instanceof Error ? err.message : err)
    return null
  })

  const taken = new Map<BootstrapKey, string>()

  const slice = <K extends BootstrapKey>(key: K): Promise<BootstrapData[K] | undefined> =>
    data.then(d => (d ? d[key] : undefined))

  return {
    day: args.day,
    weekKey,
    data,
    slice,
    take(key, request) {
      if (now() - startedAt > TAKE_WINDOW_MS) return undefined
      const first = taken.get(key)
      if (first === undefined) taken.set(key, request)
      else if (first !== request) return undefined
      return slice(key)
    },
  }
}

/** A Dashboard view's read through the bootstrap: its slice when `boot`
 *  serves this request (see Bootstrap.take), else `read()`. */
export function readVia<K extends BootstrapKey>(
  boot: Bootstrap | null | undefined,
  key: K,
  request: string,
  read: () => PromiseLike<BootstrapData[K]>,
): Promise<BootstrapData[K]> {
  const taken = boot?.take(key, request)
  if (!taken) return Promise.resolve(read())
  return taken.then(v => (v !== undefined ? v : read()))
}
