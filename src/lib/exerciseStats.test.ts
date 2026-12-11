import { describe, it, expect, vi } from 'vitest'

vi.mock('./supabase', () => ({ supabase: {}, getUserId: async () => null }))

import { formatSet, summarizeHistory, usageByExercise, type HistorySet } from './exerciseStats'

const s = (local_date: string, workout_id: string, set_number: number, weight_lbs: number | null, reps: number | null, set_type: string | null = null): HistorySet =>
  ({ local_date, workout_id, set_number, weight_lbs, reps, duration_s: null, distance_m: null, set_type })

describe('exercise history', () => {
  const sets = [
    s('2026-11-02', 'w1', 1, 45, 10, 'warmup'),
    s('2026-11-02', 'w1', 2, 135, 8),
    s('2026-11-02', 'w1', 3, 145, 5),
    s('2026-11-09', 'w2', 1, 300, 1, 'warmup'), // a warm-up never sets a record
    s('2026-11-09', 'w2', 2, 140, 8),
    s('2026-11-09', 'w2', 3, 140, 9),
  ]

  it('finds records from working sets only', () => {
    const h = summarizeHistory(sets)
    expect(h.weighted).toBe(true)
    expect(h.heaviest).toMatchObject({ weight_lbs: 145, reps: 5 })
    expect(h.best1RM?.set).toMatchObject({ weight_lbs: 140, reps: 9 })
    expect(Math.round(h.best1RM!.value)).toBe(182)
    expect(h.bestVolumeSet).toMatchObject({ weight_lbs: 140, reps: 9 })
    expect(h.workingSets).toBe(4)
  })

  it('groups sessions newest first with their own bests', () => {
    const h = summarizeHistory(sets)
    expect(h.sessions.map(x => [x.local_date, x.sets.length, Math.round(x.best1RM!), x.volume])).toEqual([
      ['2026-11-09', 3, 182, 140 * 8 + 140 * 9],
      ['2026-11-02', 3, 171, 135 * 8 + 145 * 5],
    ])
  })

  it('handles bodyweight exercises by reps', () => {
    const h = summarizeHistory([s('2026-11-01', 'a', 1, 0, 12), s('2026-11-03', 'b', 1, 0, 15)])
    expect(h.weighted).toBe(false)
    expect(h.heaviest).toBeNull()
    expect(h.mostReps).toMatchObject({ reps: 15 })
    expect(h.sessions[0].bestReps).toBe(15)
  })

  it('counts usage per exercise', () => {
    const u = usageByExercise([
      { exercise_id: 'bench', local_date: '2026-11-02', set_type: 'warmup' },
      { exercise_id: 'bench', local_date: '2026-11-02' },
      { exercise_id: 'bench', local_date: '2026-11-09' },
    ])
    expect(u.get('bench')).toEqual({ sessions: 2, sets: 2, last: '2026-11-09' })
  })

  it('formats sets the way they were logged', () => {
    expect(formatSet({ weight_lbs: 87.5, reps: 8, duration_s: null, distance_m: null })).toBe('87.5 lb × 8')
    expect(formatSet({ weight_lbs: 0, reps: 12, duration_s: null, distance_m: null })).toBe('BW × 12')
    expect(formatSet({ weight_lbs: null, reps: null, duration_s: 95, distance_m: null })).toBe('1:35')
    expect(formatSet({ weight_lbs: null, reps: null, duration_s: 45, distance_m: 400 })).toBe('400 m · 45 s')
  })
})
