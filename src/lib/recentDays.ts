import { safeGetJSON, safeSetItem } from './storage'
import type { StravaActivity } from './strava'

/**
 * The past-day view's sleep score and workout per day, kept on the device so
 * a day shows at once while it re-reads. Every app open stores the
 * bootstrap's last two weeks (lib/bootstrap); each past-day read tops it up.
 * Meals come from lib/meals' own per-day cache.
 *
 * A stored null is a real answer (no night recorded / no workout that day);
 * a missing field means the day hasn't been read.
 */

export interface RecentDay {
  sleep?: number | null
  workout?: StravaActivity | null
}

const KEY = 'healthtron_recent_days_v1'
/** Days kept on the device; older ones stay in memory for the session. */
const KEEP_DAYS = 21
/** Days back from today the bootstrap reads (app_bootstrap's p_day - 13). */
export const BOOTSTRAP_DAYS = 14

let mem: Record<string, RecentDay> | null = null

function all(): Record<string, RecentDay> {
  if (!mem) mem = safeGetJSON<Record<string, RecentDay>>(KEY) ?? {}
  return mem
}

function persist(days: Record<string, RecentDay>): void {
  const kept = Object.keys(days).sort().slice(-KEEP_DAYS)
  safeSetItem(KEY, JSON.stringify(Object.fromEntries(kept.map(d => [d, days[d]]))))
}

export function getRecentDay(date: string): RecentDay | undefined {
  return all()[date]
}

export function rememberRecentDay(date: string, part: RecentDay): void {
  const days = all()
  days[date] = { ...days[date], ...part }
  persist(days)
}

/** An `activities` row (the past-day columns) in the StravaActivity shape
 *  the past-day view renders; routed by the canonical activities.id. */
export function pastDayWorkoutFromRow(row: Record<string, unknown>): StravaActivity {
  const ext = (row.external_ids ?? {}) as { strava?: string }
  return {
    id: ext.strava ?? '',
    uid: row.id as string,
    name: (row.name as string | null) ?? '',
    sport_type: (row.sport_type_raw as string | null) ?? '',
    start_date: (row.started_at as string | null) ?? '',
    distance_m: (row.distance_m as number | null) ?? 0,
    moving_time_s: (row.duration_s as number | null) ?? 0,
  }
}

/** YYYY-MM-DD `n` days before `day`. */
function daysBefore(day: string, n: number): string {
  const d = new Date(day + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() - n)
  return d.toISOString().slice(0, 10)
}

/** Store the bootstrap's two weeks: every day in the window gets a sleep
 *  score and a workout, null where the read found none. */
export function storeRecentDays(
  day: string,
  nights: { day: string; score: number | null }[],
  activities: Record<string, unknown>[],
): void {
  const scores = new Map(nights.map(n => [n.day, n.score]))
  const workouts = new Map(activities.map(a => [a.local_date as string, a]))
  const days = all()
  for (let i = 0; i < BOOTSTRAP_DAYS; i++) {
    const date = daysBefore(day, i)
    const row = workouts.get(date)
    days[date] = {
      ...days[date],
      sleep: scores.get(date) ?? null,
      workout: row ? pastDayWorkoutFromRow(row) : null,
    }
  }
  persist(days)
}

/** Tests: forget the in-memory copy so the next read loads storage. */
export function _resetRecentDaysForTests(): void {
  mem = null
}
