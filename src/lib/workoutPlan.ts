// ── Storage keys ──────────────────────────────────────────────────────
export const FP_KEY = 'healthtron_fitness_profile'
export const PLAN_KEY = 'healthtron_workout_plan'

/** Profile keys nothing uses any more, dropped wherever the profile is read
 *  or saved so a device's old copy can't write them back. equipmentPhotos
 *  (base64 JPEGs that every app open downloaded) belonged to an AI workout
 *  generator the app no longer has. */
const OBSOLETE_PROFILE_KEYS = ['equipmentPhotos']

export function withoutObsoleteProfileKeys<T extends Record<string, unknown>>(profile: T): T {
  const out = { ...profile }
  for (const k of OBSOLETE_PROFILE_KEYS) delete out[k]
  return out
}

// ── Types ─────────────────────────────────────────────────────────────

export interface FitnessProfile {
  schedule: Record<string, string>
}

export interface WorkoutExercise {
  name: string
  sets: number
  reps: string
  rest: string
  notes: string
  // Optional canonical id from the public.exercises library (or a user's
  // custom row). Absent for legacy rows and free-text entries that haven't
  // been registered as a custom exercise.
  exerciseId?: string
}

export interface WorkoutDay {
  day: string
  activityType: string
  summary: string
  warmup: string
  exercises: WorkoutExercise[]
  cooldown: string
}

export interface WorkoutPlan {
  weekStart: string       // YYYY-MM-DD (Monday)
  generatedAt: string     // ISO timestamp
  days: WorkoutDay[]
  weekNotes: string
}

// ── Defaults ──────────────────────────────────────────────────────────

const DEFAULTS: FitnessProfile = {
  schedule: {
    Monday: 'Rest', Tuesday: 'Rest', Wednesday: 'Rest', Thursday: 'Rest',
    Friday: 'Rest', Saturday: 'Rest', Sunday: 'Rest',
  },
}

// ── Persistence helpers ───────────────────────────────────────────────

function migrateSchedule(sched: Record<string, string>): Record<string, string> {
  const SHORT_TO_FULL: Record<string, string> = {
    Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday',
    Fri: 'Friday', Sat: 'Saturday', Sun: 'Sunday',
  }
  const result = { ...DEFAULTS.schedule }
  for (const [key, val] of Object.entries(sched)) {
    const fullDay = SHORT_TO_FULL[key] ?? key
    if (fullDay in result) {
      let v = val === 'Other' ? 'Cardio' : val
      if (v === 'Weights') v = 'Strength Training'
      result[fullDay] = v
    }
  }
  return result
}

export function loadProfile(): FitnessProfile {
  try {
    const raw = localStorage.getItem(FP_KEY)
    if (raw) {
      const parsed = withoutObsoleteProfileKeys(JSON.parse(raw))
      return {
        ...DEFAULTS,
        ...parsed,
        schedule: migrateSchedule(parsed.schedule ?? {}),
      }
    }
  } catch { /* corrupted */ }
  return { ...DEFAULTS, schedule: { ...DEFAULTS.schedule } }
}

export function loadWorkoutPlan(): WorkoutPlan | null {
  try {
    const raw = localStorage.getItem(PLAN_KEY)
    if (raw) {
      const plan = JSON.parse(raw) as WorkoutPlan
      // Trim exercise names at the boundary so stray whitespace can't cause
      // the last-session lookup (which is exact-match on name) to silently miss.
      for (const day of plan.days ?? []) {
        for (const ex of day.exercises ?? []) {
          if (typeof ex.name === 'string') ex.name = ex.name.trim()
        }
      }
      return plan
    }
  } catch { /* corrupted */ }
  return null
}

// Cache the parsed schedule keyed by the raw localStorage string so that
// calls on every render (from useTodayWorkout) don't re-parse JSON each time.
let _schedCache: { raw: string; schedule: Record<string, string> } | null = null

/** Get today's scheduled activity from the fitness profile */
export function getTodayScheduledActivity(dayName: string): string {
  try {
    const raw = localStorage.getItem(FP_KEY)
    if (!raw) return 'Rest'
    if (!_schedCache || _schedCache.raw !== raw) {
      const profile = JSON.parse(raw)
      _schedCache = { raw, schedule: profile.schedule ?? {} }
    }
    const val = _schedCache.schedule[dayName] ?? 'Rest'
    return val === 'Weights' ? 'Strength Training' : val
  } catch { /* ignore */ }
  return 'Rest'
}

// ── Day-swap override (Option 1: ephemeral, display-only) ──────────────
// Lets the user view/do a DIFFERENT day's planned workout today — e.g. pull
// Wednesday's legs forward to Monday — without mutating the stored schedule
// or plan. Scoped to a single date so it auto-expires at the next home-day
// rollover; it's a "just for today" decision, not a permanent reshuffle.
//
// Storage is unaffected by a swap: logged sets are filed by date + exercise_id
// in workout_sets regardless of which day's template was displayed (see
// workoutStore.persistExerciseSetsBatch), and the planned `workouts` row keys
// on the swapped-in activity type. The swap is purely a display source.
export const DAYSWAP_KEY = 'healthtron_workout_dayswap'

interface DaySwap {
  date: string        // YYYY-MM-DD at home the swap applies to
  sourceDay: string   // full day name whose plan to show instead (e.g. 'Wednesday')
}

/** Source day to display for `today`, or null when no (unexpired) swap is set. */
export function loadDaySwap(today: string): string | null {
  try {
    const raw = localStorage.getItem(DAYSWAP_KEY)
    if (!raw) return null
    const s = JSON.parse(raw) as DaySwap
    return s.date === today && s.sourceDay ? s.sourceDay : null
  } catch { return null }
}

/** Set (sourceDay) or clear (null) the day-swap for `today`. */
export function setDaySwap(today: string, sourceDay: string | null): void {
  try {
    if (sourceDay) {
      localStorage.setItem(DAYSWAP_KEY, JSON.stringify({ date: today, sourceDay }))
    } else {
      localStorage.removeItem(DAYSWAP_KEY)
    }
  } catch { /* storage disabled */ }
}

const DAY_ORDER = [
  'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday',
]

export interface SwappableDay {
  day: string        // full day name
  activity: string   // scheduled activity (already normalized, never 'Rest' here)
  label: string      // picker label, e.g. 'Wednesday · Legs'
}

/** A plan day a lift can start from. */
export interface LiftSource {
  day: string     // full day name
  label: string   // e.g. 'Wednesday · Lower Body'
}

/** Plan days with exercises (Mon→Sun, as the plan lists them), for a lift
 *  on a day whose own workout isn't strength. */
export function liftSources(days: WorkoutDay[]): LiftSource[] {
  return days
    .filter(d => (d.exercises ?? []).some(e => typeof e.name === 'string' && e.name.trim() !== ''))
    .map(d => ({ day: d.day, label: d.summary?.trim() ? `${d.day} · ${d.summary.trim()}` : d.day }))
}

/** Days (Mon→Sun) that have a non-Rest scheduled workout, with a short label
 *  for the swap picker. Uses the plan day's `summary` as the descriptor when
 *  present (e.g. 'Legs'), otherwise the activity type. */
export function getSwappableDays(): SwappableDay[] {
  const schedule = loadProfile().schedule
  const plan = loadWorkoutPlan()
  const out: SwappableDay[] = []
  for (const day of DAY_ORDER) {
    const activity = schedule[day] ?? 'Rest'
    if (activity === 'Rest') continue
    const wd = plan?.days.find(d => d.day === day)
    const desc = wd?.summary?.trim() ? wd.summary.trim() : activity
    out.push({ day, activity, label: `${day} · ${desc}` })
  }
  return out
}
