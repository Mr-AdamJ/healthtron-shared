import { describe, it, expect, vi } from 'vitest'

// src/lib/hevy.ts builds on the Supabase client; these tests only exercise its
// pure helpers, so stub the client out.
vi.mock('./supabase', () => ({ supabase: {}, getUserId: vi.fn(), ensureFreshSession: vi.fn() }))

import { formatLb, formatSet, groupSets, hevyChangedData, type ExerciseSet } from './hevy'

const set = (o: Partial<ExerciseSet>): ExerciseSet => ({
  setNumber: 1, type: 'normal', weightKg: null, reps: null, durationS: null, distanceM: null, rpe: null, ...o,
})

describe('formatLb', () => {
  it('gives back the pounds the user entered in Hevy', () => {
    expect(formatLb(29.4835391)).toBe('65 lb')
    expect(formatLb(38.5553973)).toBe('85 lb')
    expect(formatLb(21.54566)).toBe('47.5 lb')
  })
})

describe('formatSet', () => {
  it('formats weighted, bodyweight, duration and distance sets', () => {
    expect(formatSet(set({ weightKg: 29.4835, reps: 10 }))).toBe('65 lb × 10')
    expect(formatSet(set({ weightKg: 0, reps: 3 }))).toBe('BW × 3')
    expect(formatSet(set({ reps: 10 }))).toBe('10 reps')
    expect(formatSet(set({ durationS: 300 }))).toBe('5:00')
    expect(formatSet(set({ distanceM: 1609.344, durationS: 600 }))).toBe('1.00 mi · 10:00')
    expect(formatSet(set({ weightKg: 40, reps: 5, rpe: 8.5 }))).toBe('88 lb × 5 · RPE 8.5')
    expect(formatSet(set({}))).toBe('—')
  })
})

describe('groupSets', () => {
  const row = (exercise_id: string, set_number: number, meta: Record<string, unknown> | null, name = exercise_id) => ({
    exercise_id, set_number, weight_kg: '20.5', reps: 10, duration_s: null, distance_m: null, rpe: null,
    metadata: meta, exercises: { name },
  })

  it('keeps Hevy’s exercise order and splits an exercise done twice into two blocks', () => {
    const blocks = groupSets([
      row('barbell-bench-press', 4, { exercise_index: 3, exercise_title: 'Bench Press (Barbell)', set_type: 'normal' }),
      row('chest-dip', 1, { exercise_index: 2, exercise_title: 'Chest Dip' }),
      row('barbell-bench-press', 2, { exercise_index: 1, exercise_title: 'Bench Press (Barbell)', set_type: 'normal' }),
      row('barbell-bench-press', 1, { exercise_index: 1, exercise_title: 'Bench Press (Barbell)', set_type: 'warmup', exercise_notes: 'Ramp' }),
    ])
    expect(blocks.map(b => [b.name, b.sets.length])).toEqual([
      ['Bench Press (Barbell)', 2], ['Chest Dip', 1], ['Bench Press (Barbell)', 1],
    ])
    expect(blocks[0].sets[0]).toMatchObject({ type: 'warmup', weightKg: 20.5 })
    expect(blocks[0].notes).toBe('Ramp')
  })

  it('groups sets logged in the app by exercise, using the library name', () => {
    const blocks = groupSets([
      row('squat', 2, null, 'Barbell Back Squat'),
      row('squat', 1, null, 'Barbell Back Squat'),
    ])
    expect(blocks).toHaveLength(1)
    expect(blocks[0].name).toBe('Barbell Back Squat')
    expect(blocks[0].sets.map(s => s.setNumber)).toEqual([1, 2])
  })
})

describe('hevyChangedData', () => {
  it('is true only when a sync stored something', () => {
    const base = { since: '', events: 0, inserted: 0, updated: 0, linked: 0, deleted: 0, skipped: 0, unchanged: 0, routines: null, measurements: null, more: false, errors: [] }
    expect(hevyChangedData(null)).toBe(false)
    expect(hevyChangedData(base)).toBe(false)
    expect(hevyChangedData({ ...base, skipped: 2 })).toBe(false)
    expect(hevyChangedData({ ...base, linked: 1 })).toBe(true)
  })
})
