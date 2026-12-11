import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { fake, installLocalStorage } from '../test/fakeSupabase'

vi.mock('../lib/supabase', async () => (await import('../test/fakeSupabase')).supabaseModule)
vi.mock('../lib/exerciseLookup', () => ({ findExercisesByNamesOrAliases: async () => [] }))

beforeEach(() => {
  installLocalStorage()
  fake.reset()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-14T19:00:00Z'))
})
afterEach(() => { vi.useRealTimers() })

describe('workoutStore.fetchLastSession', () => {
  it('reads every page, so the latest session isn’t cut off by the 1000-row cap', async () => {
    const { workoutStore } = await import('./workoutStore')
    // 1000 old Squat sets fill the first page; the latest Bench session is
    // only on the second.
    const old = Array.from({ length: 1000 }, (_, i) => ({
      exercise_id: 'ex-squat', set_number: (i % 5) + 1, weight_kg: 60, reps: 5, set_type: 'normal', workouts: { local_date: '2026-09-01' },
    }))
    const latest = [
      { exercise_id: 'ex-bench', set_number: 1, weight_kg: 43.09, reps: 10, set_type: 'normal', workouts: { local_date: '2026-11-12' } },
    ]
    fake.respond(c => {
      if (c.table === 'workout_sets') return { data: c.filters['range:0'] !== undefined ? old : latest, error: null }
      if (c.table === 'exercises') return { data: [{ id: 'ex-squat', name: 'Squat' }, { id: 'ex-bench', name: 'Bench Press' }], error: null }
      return undefined
    })

    const last = await workoutStore.fetchLastSession([
      { name: 'Squat', exerciseId: 'ex-squat' }, { name: 'Bench Press', exerciseId: 'ex-bench' },
    ])

    const pages = fake.callsTo('workout_sets', 'select')
    expect(pages).toHaveLength(2)
    expect(pages[1].filters).toMatchObject({ 'range:1000': 1999, 'order:id': true, 'in:exercise_id': ['ex-squat', 'ex-bench'] })
    expect(last?.['Bench Press']).toEqual({ weights: [95], reps: [10] })
    expect(last?.['Squat']?.reps).toEqual([5, 5, 5, 5, 5])
  })
})
