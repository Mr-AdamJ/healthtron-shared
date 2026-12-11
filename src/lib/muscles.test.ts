import { describe, it, expect } from 'vitest'
import {
  BODY_MUSCLES, MUSCLE_AREAS, formatSets, periodRange, setsPerArea, setsPerMuscle, shadeFor,
  weekStartOf, weekStarts, weeklySetsPerMuscle, type ExerciseMuscles, type MuscleSet,
} from './muscles'

const muscles = new Map<string, ExerciseMuscles>([
  ['bench', { primary: 'chest', secondary: ['triceps', 'shoulders'] }],
  ['curl', { primary: 'biceps', secondary: ['forearms'] }],
  ['mystery', { primary: null, secondary: [] }],
])

const set = (exercise_id: string, local_date: string, set_type: string | null = null): MuscleSet => ({ exercise_id, local_date, set_type })

describe('muscle set counting', () => {
  it('counts primary 1, secondary ½, and skips warm-ups and untagged exercises', () => {
    const per = setsPerMuscle([
      set('bench', '2026-11-09'), set('bench', '2026-11-09'), set('bench', '2026-11-09', 'warmup'),
      set('curl', '2026-11-10', 'failure'), set('mystery', '2026-11-10'), set('unknown', '2026-11-10'),
    ], muscles)
    expect(Object.fromEntries(per)).toEqual({ chest: 2, triceps: 1, shoulders: 1, biceps: 1, forearms: 0.5 })
  })

  it('rolls muscles up into six areas that cover every body muscle once', () => {
    const all = MUSCLE_AREAS.flatMap(a => a.muscles)
    expect(new Set(all).size).toBe(all.length)
    expect([...all].sort()).toEqual([...BODY_MUSCLES].sort())
    const areas = setsPerArea(new Map([['chest', 3], ['lats', 2], ['traps', 0.5], ['biceps', 1]]))
    expect(Object.fromEntries(areas)).toEqual({ chest: 3, back: 2.5, shoulders: 0, arms: 1, legs: 0, core: 0 })
  })

  it('buckets sets into Monday weeks', () => {
    expect(weekStartOf('2026-11-09')).toBe('2026-11-09') // Monday
    expect(weekStartOf('2026-11-15')).toBe('2026-11-09') // Sunday
    expect(weekStarts('2026-11-14', 3)).toEqual(['2026-10-26', '2026-11-02', '2026-11-09'])
    const weekly = weeklySetsPerMuscle(
      [set('bench', '2026-11-03'), set('bench', '2026-11-14'), set('bench', '2026-10-01')],
      muscles, ['2026-11-02', '2026-11-09'])
    expect(weekly.get('chest')).toEqual([1, 1])
    expect(weekly.get('triceps')).toEqual([0.5, 0.5])
  })

  it('shades by average sets per week so every period reads on one scale', () => {
    expect(shadeFor(0, 7)).toBe(0)
    expect(shadeFor(0.5, 91)).toBe(1)
    expect(shadeFor(3, 7)).toBe(2)
    expect(shadeFor(12, 30)).toBe(1)   // 2.8 a week → still under 3
    expect(shadeFor(26, 30)).toBe(3)   // ~6.1 a week
    expect(shadeFor(130, 91)).toBe(4)  // 10 a week
  })

  it('formats half sets and computes period ranges', () => {
    expect(formatSets(7)).toBe('7')
    expect(formatSets(7.5)).toBe('7.5')
    expect(formatSets(0.49999)).toBe('0.5')
    expect(periodRange('2026-11-14', 7)).toEqual({ from: '2026-11-08', to: '2026-11-14', prevFrom: '2026-11-01', prevTo: '2026-11-07' })
  })
})
