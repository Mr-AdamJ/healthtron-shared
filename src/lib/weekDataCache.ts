import type { WeekRealData } from '../store/fitnessPlanStore'
import { getEightSleepScores, sleepScoresFrom } from './eightSleep'
import { getStravaStrengthDays, getStravaHRZoneMinutes, strengthDaysFrom, hrZoneMinutesFrom } from './strava'
import type { BootstrapData } from './bootstrap'
import { safeSetItem, safeGetJSON } from './storage'

// _v2: sleep scores switched from Oura to Eight Sleep; a v1 cache would show
// Oura's numbers until its 6-hour expiry.
const CACHE_KEY = 'healthtron_week_realdata_v2'

interface CachedWeekData {
  weekStart: string
  weekEnd: string
  sleepScores: Record<string, number>
  strengthDays: string[]  // Set can't be JSON-serialized
  hrZoneMinutes: { highZoneMinutes: number; lowZoneMinutes: number }
  updatedAt: number       // epoch ms
}

/** Read cached week data from localStorage (instant, synchronous).
 *  Any age: every caller shows it only until its fetchWeekData lands. (It
 *  used to expire after 6 hours, so a morning open showed the plan at 0%
 *  until the fetch returned.) */
export function loadWeekDataCache(weekStart: string, weekEnd: string): WeekRealData | null {
  const cached = safeGetJSON<CachedWeekData>(CACHE_KEY)
  if (!cached) return null
  if (cached.weekStart !== weekStart || cached.weekEnd !== weekEnd) return null
  return {
    sleepScores: cached.sleepScores,
    strengthDays: new Set(cached.strengthDays),
    hrZoneMinutes: cached.hrZoneMinutes,
  }
}

function writeCache(weekStart: string, weekEnd: string, data: WeekRealData) {
  const serializable: CachedWeekData = {
    weekStart,
    weekEnd,
    sleepScores: data.sleepScores,
    strengthDays: [...(data.strengthDays)],
    hrZoneMinutes: data.hrZoneMinutes ?? { highZoneMinutes: 0, lowZoneMinutes: 0 },
    updatedAt: Date.now(),
  }
  safeSetItem(CACHE_KEY, JSON.stringify(serializable))
}

/**
 * Deduplicate concurrent fetchWeekData calls.
 * Dashboard and FitnessPlanScreen may call simultaneously — only one fetch runs.
 */
/** `complete`: every source read cleanly. Only then is `data` written to the
 *  cache, and only then may it become a week's permanent goals snapshot (see
 *  FitnessPlanScreen). `errors` lists the failures worth showing the user. */
export interface WeekDataResult {
  data: WeekRealData
  errors: string[]
  complete: boolean
}

let _inflight: Promise<WeekDataResult> | null = null
let _inflightKey = ''

/** The app-open bootstrap's rows for a week (lib/bootstrap), summed the way
 *  the three separate reads below sum theirs. */
export function weekDataFromRows(week: NonNullable<BootstrapData['week']>): WeekRealData {
  return {
    sleepScores: sleepScoresFrom(week.sleep),
    strengthDays: strengthDaysFrom(week.strength),
    hrZoneMinutes: hrZoneMinutesFrom(week.hr_zones),
  }
}

/**
 * Fetch fresh week data from Supabase + edge functions, update cache.
 * Strava sync runs in parallel with DB queries (not blocking them).
 * `preread`: the app-open bootstrap's data for this week — one complete
 * read; when it resolves undefined, this reads the week itself.
 */
export async function fetchWeekData(
  weekStart: string,
  weekEnd: string,
  preread?: Promise<WeekRealData | undefined>,
): Promise<WeekDataResult> {
  const pre = await preread
  if (pre) {
    writeCache(weekStart, weekEnd, pre)
    return { data: pre, errors: [], complete: true }
  }
  const key = `${weekStart}_${weekEnd}`
  if (_inflight && _inflightKey === key) return _inflight

  _inflightKey = key
  _inflight = _doFetch(weekStart, weekEnd).finally(() => { _inflight = null })
  return _inflight
}

/** AbortError: "Lock was stolen by another request" surfaces from
 *  @supabase/gotrue-js when concurrent callers race on the navigator
 *  Web Lock that protects the auth session. The request itself can be
 *  retried; the error is transient and shouldn't be surfaced to the user
 *  as a "sync failed" state. */
function isTransientAuthLockError(err: unknown): boolean {
  if (!err) return false
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const e = err as any
  const name = e?.name ?? ''
  const msg = e?.message ?? String(err)
  return name === 'AbortError' || /Lock was stolen|aborted|timeout/i.test(msg)
}

/** Tag an error label as transient so the UI can filter it out. */
function classifyError(err: unknown, label: string): string {
  return isTransientAuthLockError(err) ? `${label}|transient` : label
}

async function _doFetch(
  weekStart: string,
  weekEnd: string,
): Promise<WeekDataResult> {
  const tagged: string[] = []
  let complete = true

  // The Strava pull is not awaited here: the webhook delivers within seconds,
  // and App's on-open sync-strava bumps activityTick when it stores anything,
  // which re-runs this fetch with the new rows.

  const [sleepScores, strengthDays, hrZoneMinutes] = await Promise.all([
    getEightSleepScores(weekStart, weekEnd).catch(err => { complete = false; tagged.push(classifyError(err, 'Eight Sleep')); return {} as Record<string, number> }),
    getStravaStrengthDays(weekStart, weekEnd).catch(err => { complete = false; tagged.push(classifyError(err, 'Strava')); return new Set<string>() }),
    // Not surfaced to the user (it never was), but it still makes the read
    // incomplete.
    getStravaHRZoneMinutes(weekStart, weekEnd).catch(() => { complete = false; return { highZoneMinutes: 0, lowZoneMinutes: 0 } }),
  ])

  const data: WeekRealData = { sleepScores, strengthDays, hrZoneMinutes }
  // A partial read would replace good cached numbers with zeros; keep the
  // cache as it was until a read succeeds.
  if (complete) writeCache(weekStart, weekEnd, data)

  // Drop transient auth-lock errors (they recover on the next sync) and
  // dedupe so "Strava sync" + "Strava" don't both render. Console-log the
  // transient ones so they remain visible during debugging.
  const transient = tagged.filter(t => t.endsWith('|transient'))
  if (transient.length) console.warn('[weekDataCache] transient auth-lock errors (suppressed):', transient.map(t => t.split('|')[0]))
  const errors = Array.from(new Set(tagged.filter(t => !t.endsWith('|transient'))))
  return { data, errors, complete }
}
