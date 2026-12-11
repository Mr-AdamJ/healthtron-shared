// Muscles — the vocabulary every exercise is tagged with (Hevy's: see
// 20261114010000_exercise_catalog.sql) and the set counting behind the
// muscle charts. Pure; the data comes from lib/exerciseStats.
//
// Counting rule (Hevy's convention): a set counts 1 for the exercise's
// primary muscle and ½ for each secondary muscle. Warm-up sets don't count.

export const MUSCLE_LABELS: Record<string, string> = {
  chest: 'Chest',
  shoulders: 'Shoulders',
  biceps: 'Biceps',
  triceps: 'Triceps',
  forearms: 'Forearms',
  abdominals: 'Abs',
  lats: 'Lats',
  upper_back: 'Upper back',
  traps: 'Traps',
  lower_back: 'Lower back',
  glutes: 'Glutes',
  quadriceps: 'Quads',
  hamstrings: 'Hamstrings',
  adductors: 'Adductors',
  abductors: 'Abductors',
  calves: 'Calves',
  neck: 'Neck',
  full_body: 'Full body',
  cardio: 'Cardio',
  other: 'Other',
}

/** The muscles drawn on the body map, in display order. */
export const BODY_MUSCLES = [
  'chest', 'shoulders', 'biceps', 'triceps', 'forearms', 'abdominals',
  'lats', 'upper_back', 'traps', 'lower_back',
  'glutes', 'quadriceps', 'hamstrings', 'adductors', 'abductors', 'calves', 'neck',
] as const

/** Muscle filter options (the library screen): body muscles, then full body + cardio. */
export const FILTER_MUSCLES = [...BODY_MUSCLES, 'full_body', 'cardio', 'other'] as const

/** Six areas for the balance chart. Every body muscle belongs to exactly one. */
export const MUSCLE_AREAS: Array<{ id: string; label: string; muscles: string[] }> = [
  { id: 'chest', label: 'Chest', muscles: ['chest'] },
  { id: 'back', label: 'Back', muscles: ['lats', 'upper_back', 'traps', 'lower_back', 'neck'] },
  { id: 'shoulders', label: 'Shoulders', muscles: ['shoulders'] },
  { id: 'arms', label: 'Arms', muscles: ['biceps', 'triceps', 'forearms'] },
  { id: 'legs', label: 'Legs', muscles: ['quadriceps', 'hamstrings', 'glutes', 'calves', 'adductors', 'abductors'] },
  { id: 'core', label: 'Core', muscles: ['abdominals'] },
]

export const EQUIPMENT_LABELS: Record<string, string> = {
  none: 'Bodyweight',
  barbell: 'Barbell',
  dumbbell: 'Dumbbell',
  kettlebell: 'Kettlebell',
  machine: 'Machine',
  plate: 'Plate',
  resistance_band: 'Band',
  suspension: 'Suspension',
  other: 'Other',
}

export const SECONDARY_WEIGHT = 0.5

export const muscleLabel = (m: string | null | undefined) => (m ? MUSCLE_LABELS[m] ?? m : 'Untagged')
export const equipmentLabel = (e: string | null | undefined) => (e ? EQUIPMENT_LABELS[e] ?? e : '')

export interface ExerciseMuscles {
  primary: string | null
  secondary: string[]
}

/** One logged set, as the muscle charts need it. */
export interface MuscleSet {
  exercise_id: string
  local_date: string        // YYYY-MM-DD, at home
  set_type?: string | null  // Hevy's: 'warmup' | 'normal' | 'failure' | 'dropset'
}

export const isWarmup = (s: Pick<MuscleSet, 'set_type'>) => s.set_type === 'warmup'

/** Sets per muscle for the given sets (warm-ups skipped; primary 1, secondary ½).
 *  Exercises with no muscles (untagged custom ones) count nowhere. */
export function setsPerMuscle(sets: MuscleSet[], muscles: ReadonlyMap<string, ExerciseMuscles>): Map<string, number> {
  const out = new Map<string, number>()
  const add = (m: string, n: number) => out.set(m, (out.get(m) ?? 0) + n)
  for (const s of sets) {
    if (isWarmup(s)) continue
    const ex = muscles.get(s.exercise_id)
    if (!ex?.primary) continue
    add(ex.primary, 1)
    for (const m of ex.secondary) if (m !== ex.primary) add(m, SECONDARY_WEIGHT)
  }
  return out
}

/** Sets per area (MUSCLE_AREAS) from sets per muscle. */
export function setsPerArea(perMuscle: ReadonlyMap<string, number>): Map<string, number> {
  return new Map(MUSCLE_AREAS.map(a => [a.id, a.muscles.reduce((sum, m) => sum + (perMuscle.get(m) ?? 0), 0)]))
}

/** Monday (YYYY-MM-DD) of the week a date falls in. */
export function weekStartOf(date: string): string {
  const d = new Date(`${date}T12:00:00Z`)
  const dow = (d.getUTCDay() + 6) % 7
  d.setUTCDate(d.getUTCDate() - dow)
  return d.toISOString().slice(0, 10)
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/** The `count` week starts ending with the week of `today`, oldest first. */
export function weekStarts(today: string, count: number): string[] {
  const last = weekStartOf(today)
  return Array.from({ length: count }, (_, i) => addDays(last, -7 * (count - 1 - i)))
}

/** For each muscle, its sets in each of the given weeks (same order). */
export function weeklySetsPerMuscle(
  sets: MuscleSet[],
  muscles: ReadonlyMap<string, ExerciseMuscles>,
  weeks: string[],
): Map<string, number[]> {
  const index = new Map(weeks.map((w, i) => [w, i]))
  const out = new Map<string, number[]>()
  for (const s of sets) {
    const i = index.get(weekStartOf(s.local_date))
    if (i === undefined) continue
    for (const [m, n] of setsPerMuscle([s], muscles)) {
      const row = out.get(m) ?? weeks.map(() => 0)
      row[i] += n
      out.set(m, row)
    }
  }
  return out
}

/** A period of the charts, in home dates (inclusive). */
export interface Period {
  id: '7d' | '30d' | '3m'
  label: string
  days: number
}

export const PERIODS: Period[] = [
  { id: '7d', label: '7 days', days: 7 },
  { id: '30d', label: '30 days', days: 30 },
  { id: '3m', label: '3 months', days: 91 },
]

/** [from, to] for the period ending today, and the same length just before. */
export function periodRange(today: string, days: number): { from: string; to: string; prevFrom: string; prevTo: string } {
  const from = addDays(today, -(days - 1))
  return { from, to: today, prevFrom: addDays(from, -days), prevTo: addDays(from, -1) }
}

export const inRange = (date: string, from: string, to: string) => date >= from && date <= to

/**
 * Body-map shade (0 = untrained … 4) for a muscle, from its average sets per
 * week over the period, so 7 days and 3 months read on the same scale. The
 * steps follow common weekly-volume guidance: 10+ hard sets a week is a full
 * dose for most muscles.
 */
export const SHADE_STEPS = [
  { min: 0, label: '<3' },
  { min: 3, label: '3–5' },
  { min: 6, label: '6–9' },
  { min: 10, label: '10+' },
] as const

export function shadeFor(setsInPeriod: number, days: number): number {
  if (!(setsInPeriod > 0)) return 0
  const perWeek = setsInPeriod / (days / 7)
  let shade = 1
  SHADE_STEPS.forEach((s, i) => { if (perWeek >= s.min) shade = i + 1 })
  return shade
}

/** "12", "7.5" — sets can be halves (secondary muscles). */
export function formatSets(n: number): string {
  const r = Math.round(n * 2) / 2
  return Number.isInteger(r) ? String(r) : r.toFixed(1)
}

// ── Lifting + activities together ────────────────────────────────────────────

/** Where a muscle's sets came from: logged lifting sets, or activities
 *  (lib/activityMuscles) counted as set-equivalents. */
export type WorkSource = 'lift' | 'activity'

export interface MuscleWork {
  local_date: string
  muscle: string
  amount: number
  source: WorkSource
}

/** Lifting sets as muscle work (same rule as setsPerMuscle). */
export function workFromSets(sets: MuscleSet[], muscles: ReadonlyMap<string, ExerciseMuscles>): MuscleWork[] {
  const out: MuscleWork[] = []
  for (const s of sets) {
    for (const [muscle, amount] of setsPerMuscle([s], muscles)) {
      out.push({ local_date: s.local_date, muscle, amount, source: 'lift' })
    }
  }
  return out
}

export interface MuscleTotal { lift: number; activity: number; total: number }

/** Per muscle, the work in [from, to], split by source. */
export function sumWork(work: MuscleWork[], from: string, to: string): Map<string, MuscleTotal> {
  const out = new Map<string, MuscleTotal>()
  for (const w of work) {
    if (!inRange(w.local_date, from, to)) continue
    const t = out.get(w.muscle) ?? { lift: 0, activity: 0, total: 0 }
    t[w.source] += w.amount
    t.total += w.amount
    out.set(w.muscle, t)
  }
  return out
}

export const totalsOf = (sums: ReadonlyMap<string, MuscleTotal>) =>
  new Map([...sums].map(([m, t]) => [m, t.total]))

/** Per muscle, each week's work by source (weeks as from weekStarts). */
export function weeklyWork(work: MuscleWork[], weeks: string[]): Map<string, { lift: number[]; activity: number[] }> {
  const index = new Map(weeks.map((w, i) => [w, i]))
  const out = new Map<string, { lift: number[]; activity: number[] }>()
  for (const w of work) {
    const i = index.get(weekStartOf(w.local_date))
    if (i === undefined) continue
    const row = out.get(w.muscle) ?? { lift: weeks.map(() => 0), activity: weeks.map(() => 0) }
    row[w.source][i] += w.amount
    out.set(w.muscle, row)
  }
  return out
}
