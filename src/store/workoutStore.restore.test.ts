import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { fake, flush, installLocalStorage, type FakeCall } from '../test/fakeSupabase'

vi.mock('../lib/supabase', async () => (await import('../test/fakeSupabase')).supabaseModule)
vi.mock('../lib/exerciseLookup', () => ({
  lookUpExercises: async (names: string[]) => {
    if (lookup.down) throw new Error('Failed to fetch')
    return names.filter(n => !lookup.unknown.includes(n))
      .map(n => ({ query_name: n, id: n === 'Pull-Up' ? 'ex-pullup' : `ex-${n}`, name: n, aliases: null }))
  },
}))

const lookup = vi.hoisted(() => ({ down: false, unknown: [] as string[] }))

// Midday UTC: the same calendar date in UTC (CI) and Pacific.
const DAY1 = '2026-09-23T19:00:00Z'
const DAY2 = '2026-09-24T19:00:00Z'
const PLAN = { sets: 3, reps: '8', rest: '90s', notes: '' }

async function loadStore() {
  vi.resetModules()
  return (await import('./workoutStore')).workoutStore
}

const todaysWorkouts = (c: FakeCall) => c.table === 'workouts' && c.op === 'select' && 'eq:local_date' in c.filters

beforeEach(() => {
  installLocalStorage()
  fake.reset()
  Object.assign(lookup, { down: false, unknown: [] })
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(DAY1))
})

afterEach(() => {
  vi.useRealTimers()
})

describe('workoutStore.sync — restoring a day with several workouts', () => {
  // Restoring from only the earliest
  // planned row would drop a later row's state, e.g. a skipped run followed by
  // a completed lift.
  it('restores a skipped run and a completed lift together, with the lift’s sets', async () => {
    const store = await loadStore()
    fake.respond(c => {
      if (todaysWorkouts(c)) {
        return {
          data: [
            { id: 'w-run', status: 'skipped', skip_reason: 'Sore calves', planned_type: 'run', updated_at: '2026-09-23T14:00:00Z' },
            { id: 'w-lift', status: 'completed', skip_reason: null, planned_type: 'strength_training', updated_at: '2026-09-23T17:00:00Z' },
          ],
          error: null,
        }
      }
      if (c.table === 'workout_sets') {
        return c.filters['eq:workout_id'] === 'w-lift'
          ? { data: [{ exercise_id: 'ex-pullup', set_number: 1, weight_kg: 11.34, reps: 8, completed_at: '2026-09-23T16:50:00Z' }], error: null }
          : { data: [], error: null }
      }
      if (c.table === 'exercises') return { data: [{ id: 'ex-pullup', name: 'Weighted Pull-Up' }], error: null }
      return undefined
    })

    await store.sync()

    const s = store.getTodayState()
    expect(s).toMatchObject({
      completed: true, completedActivity: 'Strength Training',
      skipped: true, skippedActivity: 'Run', skipReason: 'Sore calves',
    })
    expect(s.exerciseLogs['Weighted Pull-Up']).toMatchObject({ weights_lbs: [25], reps: [8], completed: true })
  })
})

describe('workoutStore — sets typed but never marked done', () => {
  it('saves them to the right day when the date rolls over at midnight', async () => {
    const store = await loadStore()
    fake.respond(c => {
      if (c.table === 'workouts' && c.op === 'insert') return { data: { id: 'w-day1' }, error: null }
      return undefined
    })

    store.saveWeight('Pull-Up', 0, 25, PLAN)
    store.saveReps('Pull-Up', 0, 8, PLAN)

    // Next day, first read of the store: the rescue fires before today's
    // empty state replaces yesterday's on disk.
    vi.setSystemTime(new Date(DAY2))
    const today = store.getTodayState()
    for (let i = 0; i < 5; i++) await flush()

    expect(today.date).toBe('2026-09-24')
    expect(today.exerciseLogs).toEqual({})

    const [created] = fake.callsTo('workouts', 'insert')
    expect(created.values).toMatchObject({ local_date: '2026-09-23', planned_type: 'strength_training' })
    const [sets] = fake.callsTo('workout_sets', 'upsert')
    expect(sets.values).toEqual([expect.objectContaining({
      workout_id: 'w-day1', exercise_id: 'ex-pullup', set_number: 1, weight_kg: 11.34, reps: 8,
    })])
  })
})

describe('workoutStore — a midnight rescue that fails', () => {
  const RESCUE_KEY = 'healthtron_workout_rescue'

  it('keeps the old day’s sets on disk and saves them on the next app start', async () => {
    const disk = installLocalStorage()
    let store = await loadStore()
    // Offline: the workout row can't be created, so nothing saves.
    fake.respond(c => (c.table === 'workouts' && c.op === 'insert' ? { data: null, error: { message: 'Failed to fetch' } } : undefined))

    store.saveWeight('Pull-Up', 0, 25, PLAN)
    store.saveReps('Pull-Up', 0, 8, PLAN)
    vi.setSystemTime(new Date(DAY2))
    store.getTodayState()
    for (let i = 0; i < 5; i++) await flush()

    expect(fake.callsTo('workout_sets', 'upsert')).toHaveLength(0)
    const kept = JSON.parse(disk.get(RESCUE_KEY) ?? '{}')
    expect(Object.keys(kept)).toEqual(['2026-09-23'])
    expect(kept['2026-09-23'].exerciseLogs['Pull-Up']).toMatchObject({ weights_lbs: [25], reps: [8] })

    // Back online; the app opens again.
    fake.respond(c => (c.table === 'workouts' && c.op === 'insert' ? { data: { id: 'w-day1' }, error: null } : undefined))
    store = await loadStore()
    store.getTodayState()
    for (let i = 0; i < 5; i++) await flush()

    const [created] = fake.callsTo('workouts', 'insert').slice(-1)
    expect(created.values).toMatchObject({ local_date: '2026-09-23', planned_type: 'strength_training' })
    const [sets] = fake.callsTo('workout_sets', 'upsert')
    expect(sets.values).toEqual([expect.objectContaining({ workout_id: 'w-day1', set_number: 1, weight_kg: 11.34, reps: 8 })])
    expect(disk.has(RESCUE_KEY)).toBe(false)
  })

  it('clears the copy once the first try saves', async () => {
    const disk = installLocalStorage()
    const store = await loadStore()
    fake.respond(c => (c.table === 'workouts' && c.op === 'insert' ? { data: { id: 'w-day1' }, error: null } : undefined))

    store.saveWeight('Pull-Up', 0, 25, PLAN)
    vi.setSystemTime(new Date(DAY2))
    store.getTodayState()
    for (let i = 0; i < 5; i++) await flush()

    expect(fake.callsTo('workout_sets', 'upsert')).toHaveLength(1)
    expect(disk.has(RESCUE_KEY)).toBe(false)
  })

  const log = (name: string, weights_lbs: number[]) => ({
    exercise_name: name, planned_sets: 3, planned_reps: '8', rest: '', weights_lbs,
    reps: weights_lbs.map(() => 8), completed: false, notes: '',
  })
  const keep = (disk: Map<string, string>, ...logs: ReturnType<typeof log>[]) => disk.set(RESCUE_KEY, JSON.stringify({
    '2026-09-01': {
      date: '2026-09-01', skipped: false, skipReason: '', skippedActivity: '', completed: false, completedActivity: '',
      exerciseLogs: Object.fromEntries(logs.map(l => [l.exercise_name, l])),
    },
  }))
  const kept = (disk: Map<string, string>) =>
    Object.keys(JSON.parse(disk.get(RESCUE_KEY) ?? '{}')['2026-09-01']?.exerciseLogs ?? {})
  const online = (c: FakeCall) => (c.table === 'workouts' && c.op === 'insert' ? { data: { id: 'w-old' }, error: null } : undefined)
  async function open() {
    const store = await loadStore()
    store.getTodayState()
    for (let i = 0; i < 10; i++) await flush()
  }

  it('keeps a rescue however old it is, and saves it when it can', async () => {
    const disk = installLocalStorage()
    keep(disk, log('Pull-Up', [25]))
    fake.respond(c => (c.table === 'workouts' && c.op === 'insert' ? { data: null, error: { message: 'Failed to fetch' } } : undefined))
    await open()
    expect(kept(disk)).toEqual(['Pull-Up'])

    fake.respond(online)
    await open()
    expect(fake.callsTo('workout_sets', 'upsert')).toHaveLength(1)
    expect(disk.has(RESCUE_KEY)).toBe(false)
  })

  it('keeps the sets when the exercise lookup fails', async () => {
    const disk = installLocalStorage()
    keep(disk, log('Pull-Up', [25]))
    fake.respond(online)
    lookup.down = true
    await open()
    expect(kept(disk)).toEqual(['Pull-Up'])
  })

  it('keeps only the exercise the library doesn’t have, until it does', async () => {
    const disk = installLocalStorage()
    keep(disk, log('Pull-Up', [25]), log('Zercher', [95]))
    fake.respond(online)
    lookup.unknown = ['Zercher']
    await open()
    expect(kept(disk)).toEqual(['Zercher'])

    lookup.unknown = []
    await open()
    expect(fake.callsTo('workout_sets', 'upsert').slice(-1)[0].values)
      .toEqual([expect.objectContaining({ exercise_id: 'ex-Zercher', set_number: 1 })])
    expect(disk.has(RESCUE_KEY)).toBe(false)
  })

  it('moves a set off a number Hevy’s set holds, and saves it', async () => {
    const disk = installLocalStorage()
    keep(disk, log('Pull-Up', [25, 30]))
    fake.respond(c => c.table === 'workout_sets' && c.op === 'select'
      ? { data: [{ exercise_id: 'ex-pullup', set_number: 1, source: 'imported' }], error: null }
      : online(c))
    await open()

    const sets = fake.callsTo('workout_sets', 'upsert').slice(-1)[0].values as { set_number: number; weight_kg: number }[]
    expect(sets.map(x => [x.set_number, x.weight_kg])).toEqual([[2, 13.61], [3, 11.34]])
    expect(disk.has(RESCUE_KEY)).toBe(false)
  })

  it('still sends and keeps the sets when the disk is full', async () => {
    const disk = installLocalStorage()
    keep(disk, log('Pull-Up', [25]))
    const day = JSON.parse(disk.get(RESCUE_KEY)!)['2026-09-01']
    disk.delete(RESCUE_KEY)
    disk.set('healthtron_workout_today', JSON.stringify(day))
    // Room for one copy of the day, not two.
    const setItem = localStorage.setItem.bind(localStorage)
    vi.spyOn(localStorage, 'setItem').mockImplementation((k, v) => {
      if (k === RESCUE_KEY && disk.has('healthtron_workout_today')) throw new Error('QuotaExceededError')
      setItem(k, v)
    })
    lookup.down = true
    fake.respond(online)
    await open()
    expect(kept(disk)).toEqual(['Pull-Up'])
  })
})

describe('workoutStore.sync — from the app-open bootstrap', () => {
  const lifted = {
    date: '2026-09-23',
    rows: [
      { id: 'w-run', status: 'skipped', skip_reason: 'Sore calves', planned_type: 'run', updated_at: '2026-09-23T14:00:00Z' },
      { id: 'w-lift', status: 'completed', skip_reason: null, planned_type: 'strength_training', updated_at: '2026-09-23T17:00:00Z' },
    ],
    // Every row's sets: only the active (completed) row's are restored.
    sets: [
      { workout_id: 'w-lift', exercise_id: 'ex-pullup', set_number: 1, weight_kg: 11.34, reps: 8, completed_at: '2026-09-23T16:50:00Z', exercise_name: 'Weighted Pull-Up' },
      { workout_id: 'w-run', exercise_id: 'ex-squat', set_number: 1, weight_kg: 50, reps: 5, completed_at: null, exercise_name: 'Squat' },
    ],
  }

  it('restores the day from it without reading anything itself', async () => {
    const store = await loadStore()
    await store.sync(Promise.resolve(lifted))

    expect(fake.calls).toEqual([])
    const s = store.getTodayState()
    expect(s).toMatchObject({
      completed: true, completedActivity: 'Strength Training',
      skipped: true, skippedActivity: 'Run', skipReason: 'Sore calves',
    })
    expect(Object.keys(s.exerciseLogs)).toEqual(['Weighted Pull-Up'])
    expect(s.exerciseLogs['Weighted Pull-Up']).toMatchObject({ weights_lbs: [25], reps: [8], completed: true })
  })

  it('names a set by its exercise id when the exercise row is unreadable', async () => {
    const store = await loadStore()
    await store.sync(Promise.resolve({ ...lifted, sets: [{ ...lifted.sets[0], exercise_name: null }] }))
    expect(Object.keys(store.getTodayState().exerciseLogs)).toEqual(['ex-pullup'])
  })

  it('reads the day itself when the bootstrap failed or read another day', async () => {
    for (const pre of [undefined, { ...lifted, date: '2026-09-22' }]) {
      const store = await loadStore()
      fake.reset()
      await store.sync(Promise.resolve(pre))
      expect(fake.calls.filter(todaysWorkouts)).toHaveLength(1)
    }
  })

  // The bootstrap goes out before the store's sync is even called, so the
  // race snapshot must be taken at the call, before any await: Mark Done
  // tapped while the bootstrap is out (which still says "planned") has to
  // survive the merge. With the snapshot after the userId await, as it was,
  // the snapshot already holds the tap and the stale remote overwrites it.
  it('keeps a Mark Done tapped while the bootstrap is out', async () => {
    const store = await loadStore()
    let land!: (v: typeof lifted) => void
    const syncing = store.sync(new Promise(r => { land = r }))
    store.complete('Strength Training')
    land({ ...lifted, rows: [{ ...lifted.rows[1], status: 'planned' }], sets: [] })
    await syncing
    expect(store.getTodayState()).toMatchObject({ completed: true, completedActivity: 'Strength Training' })
  })
})
