// Activities (swims, rides, runs, hikes…) as muscle work, so the muscle
// charts count more than lifting. Pure; lib/exerciseStats reads the data.
//
// Each sport has a muscle profile in Hevy's vocabulary (primary muscles count
// 1, secondary ½, like a lifting set). An activity is worth one "set" per
// MINUTES_PER_SET effective minutes, at most MAX_SETS per muscle:
//
//   effective minutes = Σ HR-zone minutes × ZONE_WEIGHT (easy minutes count
//                       less, hard ones more); without HR, moving time × 0.75
//
// So a 90-minute zone-2 gravel ride ≈ 6 sets of quads + glutes (the cap), a
// 30-minute freestyle swim ≈ 2–3 sets of lats + shoulders. Swims split their
// time evenly across the strokes tagged on them (Activity Detail → Strokes);
// untagged swims count as freestyle. These are estimates — endurance work
// is a lighter stimulus per minute than lifting, hence the cap.

import type { MuscleWork } from './muscles'

export const MINUTES_PER_SET = 10
export const MAX_SETS = 6
/** Weight per minute in HR zones 1–5. */
export const ZONE_WEIGHT = [0.5, 0.75, 1, 1.25, 1.5] as const
const NO_HR_WEIGHT = 0.75

export interface MuscleProfile { primary: string[]; secondary: string[]; rate?: number }

export const STROKES = [
  { key: 'stroke_freestyle', label: 'Freestyle' },
  { key: 'stroke_backstroke', label: 'Backstroke' },
  { key: 'stroke_breaststroke', label: 'Breaststroke' },
  { key: 'stroke_butterfly', label: 'Butterfly' },
  { key: 'stroke_kick', label: 'Kick' },
] as const
export const STROKE_CATEGORY = 'stroke'

const STROKE_PROFILES: Record<string, MuscleProfile> = {
  stroke_freestyle: { primary: ['lats', 'shoulders'], secondary: ['triceps', 'upper_back', 'chest', 'abdominals'] },
  stroke_backstroke: { primary: ['lats', 'shoulders'], secondary: ['upper_back', 'triceps', 'abdominals', 'lower_back'] },
  stroke_breaststroke: { primary: ['chest', 'quadriceps', 'adductors'], secondary: ['lats', 'shoulders', 'glutes', 'hamstrings'] },
  stroke_butterfly: { primary: ['shoulders', 'chest', 'lats'], secondary: ['abdominals', 'lower_back', 'triceps', 'upper_back'] },
  stroke_kick: { primary: ['quadriceps', 'glutes'], secondary: ['hamstrings', 'calves', 'abdominals'] },
}

const ROAD_RIDE: MuscleProfile = { primary: ['quadriceps', 'glutes'], secondary: ['hamstrings', 'calves'] }
const RUN: MuscleProfile = { primary: ['quadriceps', 'hamstrings', 'calves'], secondary: ['glutes', 'abdominals'] }

/** Strava sport_type → profile. Walks and strength sessions aren't here: walks
 *  are too light to count, and lifting counts its own sets. */
const SPORT_PROFILES: Record<string, MuscleProfile> = {
  Ride: ROAD_RIDE,
  VirtualRide: ROAD_RIDE,
  EBikeRide: { ...ROAD_RIDE, rate: 0.5 },
  GravelRide: { primary: ['quadriceps', 'glutes'], secondary: ['hamstrings', 'calves', 'abdominals', 'lower_back', 'forearms', 'shoulders'] },
  MountainBikeRide: { primary: ['quadriceps', 'glutes'], secondary: ['hamstrings', 'calves', 'abdominals', 'lower_back', 'forearms', 'shoulders', 'triceps'] },
  EMountainBikeRide: { primary: ['quadriceps', 'glutes'], secondary: ['hamstrings', 'abdominals', 'forearms', 'shoulders'], rate: 0.5 },
  Run: RUN,
  VirtualRun: RUN,
  TrailRun: { primary: ['quadriceps', 'hamstrings', 'calves'], secondary: ['glutes', 'abdominals', 'abductors', 'adductors'] },
  Hike: { primary: ['quadriceps', 'glutes'], secondary: ['calves', 'hamstrings'] },
  Rowing: { primary: ['lats', 'upper_back', 'quadriceps'], secondary: ['biceps', 'hamstrings', 'glutes', 'lower_back', 'abdominals'] },
  VirtualRow: { primary: ['lats', 'upper_back', 'quadriceps'], secondary: ['biceps', 'hamstrings', 'glutes', 'lower_back', 'abdominals'] },
  Kayaking: { primary: ['lats', 'shoulders'], secondary: ['upper_back', 'biceps', 'abdominals', 'forearms'] },
  StandUpPaddling: { primary: ['abdominals', 'lats'], secondary: ['shoulders', 'upper_back', 'quadriceps'] },
  Elliptical: { primary: ['quadriceps', 'glutes'], secondary: ['hamstrings', 'calves', 'shoulders'] },
  StairStepper: { primary: ['quadriceps', 'glutes'], secondary: ['calves', 'hamstrings'] },
  RockClimbing: { primary: ['lats', 'forearms'], secondary: ['biceps', 'upper_back', 'shoulders', 'abdominals'] },
  NordicSki: { primary: ['quadriceps', 'lats'], secondary: ['glutes', 'triceps', 'shoulders', 'abdominals'] },
  AlpineSki: { primary: ['quadriceps'], secondary: ['glutes', 'adductors', 'abdominals'], rate: 0.5 },
  Yoga: { primary: ['abdominals'], secondary: ['shoulders', 'hamstrings', 'glutes', 'lower_back'], rate: 0.5 },
  Pilates: { primary: ['abdominals'], secondary: ['glutes', 'lower_back', 'adductors'], rate: 0.75 },
}

/** activity_types.id → profile, when the sport string isn't one we know. */
const TYPE_PROFILES: Record<string, MuscleProfile> = {
  run: RUN,
  cycling: ROAD_RIDE,
  yoga_mobility: SPORT_PROFILES.Yoga,
}

export interface ActivityForMuscles {
  id: string
  local_date: string
  activity_type_id: string | null
  sport_type_raw: string | null
  duration_s: number | null
  hr_zones: Array<{ zone: number; seconds: number }> | null
  /** Stroke tag keys on a swim (STROKES). */
  strokes?: string[]
}

export const isSwim = (a: Pick<ActivityForMuscles, 'activity_type_id' | 'sport_type_raw'>) =>
  a.activity_type_id === 'swimming' || a.sport_type_raw === 'Swim'

/** The profile(s) for an activity with the share of its time each gets. */
export function profilesFor(a: ActivityForMuscles): Array<{ share: number; profile: MuscleProfile }> {
  if (a.activity_type_id === 'strength_training') return []
  if (isSwim(a)) {
    const strokes = (a.strokes ?? []).filter(s => STROKE_PROFILES[s])
    const keys = strokes.length ? strokes : ['stroke_freestyle']
    return keys.map(k => ({ share: 1 / keys.length, profile: STROKE_PROFILES[k] }))
  }
  const p = (a.sport_type_raw && SPORT_PROFILES[a.sport_type_raw]) || TYPE_PROFILES[a.activity_type_id ?? '']
  return p ? [{ share: 1, profile: p }] : []
}

export function effectiveMinutes(a: Pick<ActivityForMuscles, 'duration_s' | 'hr_zones'>): number {
  const zones = Array.isArray(a.hr_zones) ? a.hr_zones : []
  const zoned = zones.reduce((sum, z) => sum + (z && z.zone >= 1 && z.zone <= 5 ? z.seconds ?? 0 : 0), 0)
  if (zoned > 0) {
    return zones.reduce((sum, z) => (z && z.zone >= 1 && z.zone <= 5 ? sum + ((z.seconds ?? 0) / 60) * ZONE_WEIGHT[z.zone - 1] : sum), 0)
  }
  return ((a.duration_s ?? 0) / 60) * NO_HR_WEIGHT
}

/** Set-equivalents per muscle for one activity. */
export function activityMuscleSets(a: ActivityForMuscles): Map<string, number> {
  const out = new Map<string, number>()
  const minutes = effectiveMinutes(a)
  if (minutes <= 0) return out
  for (const { share, profile } of profilesFor(a)) {
    const sets = (minutes * share * (profile.rate ?? 1)) / MINUTES_PER_SET
    for (const m of profile.primary) out.set(m, (out.get(m) ?? 0) + sets)
    for (const m of profile.secondary) out.set(m, (out.get(m) ?? 0) + sets * 0.5)
  }
  for (const [m, n] of out) out.set(m, Math.min(MAX_SETS, n))
  return out
}

/** Short name for where an activity's sets came from ("Gravel ride"). */
export function activityKindLabel(a: Pick<ActivityForMuscles, 'activity_type_id' | 'sport_type_raw'>): string {
  if (isSwim(a)) return 'Swim'
  const s = a.sport_type_raw ?? ''
  const named: Record<string, string> = {
    GravelRide: 'Gravel ride', MountainBikeRide: 'Mountain bike', VirtualRide: 'Indoor ride', EBikeRide: 'E-bike',
    Ride: 'Ride', TrailRun: 'Trail run', VirtualRun: 'Treadmill run', Run: 'Run', Hike: 'Hike', Rowing: 'Row',
  }
  return named[s] ?? (s ? s.replace(/([a-z])([A-Z])/g, '$1 $2') : a.activity_type_id ?? 'Activity')
}

/** Activities as muscle work for the charts (lib/muscles MuscleWork). */
export function workFromActivities(activities: ActivityForMuscles[]): MuscleWork[] {
  const out: MuscleWork[] = []
  for (const a of activities) {
    for (const [muscle, amount] of activityMuscleSets(a)) {
      if (amount > 0) out.push({ local_date: a.local_date, muscle, amount, source: 'activity' })
    }
  }
  return out
}
