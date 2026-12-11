import { describe, it, expect } from 'vitest'
import {
  MAX_SETS, activityKindLabel, activityMuscleSets, effectiveMinutes, profilesFor, workFromActivities,
  type ActivityForMuscles,
} from './activityMuscles'
import { sumWork, weeklyWork, workFromSets } from './muscles'

const zones = (...mins: number[]) => mins.map((m, i) => ({ zone: i + 1, seconds: m * 60 }))
const act = (over: Partial<ActivityForMuscles>): ActivityForMuscles => ({
  id: 'a', local_date: '2026-11-10', activity_type_id: 'cycling', sport_type_raw: 'Ride', duration_s: 3600, hr_zones: null, ...over,
})

describe('activities as muscle work', () => {
  it('weights minutes by heart-rate zone, or 0.75 without HR', () => {
    expect(effectiveMinutes({ duration_s: 3600, hr_zones: null })).toBe(45)
    expect(effectiveMinutes({ duration_s: 3600, hr_zones: zones(10, 20, 20, 10, 0) })).toBe(5 + 15 + 20 + 12.5)
    // All-zero zones (no HR recorded) fall back to moving time.
    expect(effectiveMinutes({ duration_s: 1200, hr_zones: zones(0, 0, 0, 0, 0) })).toBe(15)
  })

  it('counts a gravel ride on legs, with core and grip as secondary, capped', () => {
    const sets = activityMuscleSets(act({ sport_type_raw: 'GravelRide', duration_s: 2 * 3600, hr_zones: zones(30, 80, 10, 0, 0) }))
    // 15 + 60 + 10 = 85 effective min → 8.5 sets, capped at 6 for primaries; 4.25 secondary.
    expect(sets.get('quadriceps')).toBe(MAX_SETS)
    expect(sets.get('glutes')).toBe(MAX_SETS)
    expect(sets.get('forearms')).toBeCloseTo(4.25)
    expect(sets.has('chest')).toBe(false)
  })

  it('splits a swim across the strokes tagged, defaulting to freestyle', () => {
    const swim = act({ activity_type_id: 'swimming', sport_type_raw: 'Swim', duration_s: 40 * 60 }) // 30 eff. min
    const free = activityMuscleSets(swim)
    expect(free.get('lats')).toBe(3)
    expect(free.get('triceps')).toBe(1.5)
    expect(free.has('adductors')).toBe(false)

    const mixed = activityMuscleSets({ ...swim, strokes: ['stroke_freestyle', 'stroke_breaststroke'] })
    expect(mixed.get('lats')).toBeCloseTo(1.5 + 0.75)   // freestyle primary + breaststroke secondary
    expect(mixed.get('adductors')).toBe(1.5)              // breaststroke kick
    expect(profilesFor({ ...swim, strokes: ['stroke_kick', 'not_a_stroke'] }).map(p => p.share)).toEqual([1])
  })

  it('skips strength sessions, walks and unknown sports', () => {
    expect(activityMuscleSets(act({ activity_type_id: 'strength_training', sport_type_raw: 'WeightTraining' })).size).toBe(0)
    expect(activityMuscleSets(act({ activity_type_id: 'other', sport_type_raw: 'Walk' })).size).toBe(0)
    expect(activityMuscleSets(act({ activity_type_id: 'run', sport_type_raw: 'Running' })).get('calves')).toBe(4.5) // falls back to the type
  })

  it('labels where the sets came from', () => {
    expect(activityKindLabel({ activity_type_id: 'cycling', sport_type_raw: 'GravelRide' })).toBe('Gravel ride')
    expect(activityKindLabel({ activity_type_id: 'swimming', sport_type_raw: 'Swim' })).toBe('Swim')
    expect(activityKindLabel({ activity_type_id: 'other', sport_type_raw: 'StandUpPaddling' })).toBe('Stand Up Paddling')
  })

  it('combines with lifting by source, per period and per week', () => {
    const muscles = new Map([['bench', { primary: 'chest', secondary: ['triceps'] }]])
    const work = [
      ...workFromSets([{ exercise_id: 'bench', local_date: '2026-11-10' }], muscles),
      ...workFromActivities([act({ local_date: '2026-11-11', sport_type_raw: 'Swim', activity_type_id: 'swimming', duration_s: 40 * 60 })]),
    ]
    const sums = sumWork(work, '2026-11-09', '2026-11-15')
    expect(sums.get('chest')).toEqual({ lift: 1, activity: 1.5, total: 2.5 })
    expect(sums.get('triceps')).toEqual({ lift: 0.5, activity: 1.5, total: 2 })
    expect(sumWork(work, '2026-11-01', '2026-11-08').size).toBe(0)
    const weekly = weeklyWork(work, ['2026-11-02', '2026-11-09'])
    expect(weekly.get('lats')).toEqual({ lift: [0, 0], activity: [0, 3] })
  })
})
