import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { fake, deferred, installLocalStorage, type FakeCall, type FakeResult } from '../test/fakeSupabase'

vi.mock('../lib/supabase', async () => (await import('../test/fakeSupabase')).supabaseModule)
vi.mock('../lib/exerciseLookup', () => ({
  lookUpExercises: async (names: string[]) =>
    names.map(n => ({ query_name: n, id: `ex-${n.toLowerCase()}`, name: n, aliases: null })),
}))

// Midday UTC: the same calendar date in UTC (CI) and Pacific.
const NOW = '2026-11-14T19:00:00Z'
const LIFT = 'Strength Training'
const BENCH = { sets: 3, reps: '8', rest: '90s', notes: '', exerciseId: 'ex-bench' }
const opts = { baseLen: 3, activity: LIFT }

async function loadStore() {
  vi.resetModules()
  return (await import('./workoutStore')).workoutStore
}

/** ensureTodayWorkout's lookup of today's planned row. */
const findPlanned = (c: FakeCall) =>
  c.table === 'workouts' && c.op === 'select' && c.filters['eq:source'] === 'planned' && 'limit:1' in c.filters

/** Today's row exists as w-1; every other request succeeds empty. */
function withTodaysRow(extra?: (c: FakeCall) => FakeResult | Promise<FakeResult> | undefined) {
  fake.respond(c => extra?.(c) ?? (findPlanned(c) ? { data: { id: 'w-1' }, error: null } : undefined))
}

const upserts = () => fake.callsTo('workout_sets', 'upsert')
const rows = (c: FakeCall) => c.values as Array<Record<string, unknown>>

/** Let the store's promise chains run (timers are fake, so no setTimeout). */
const settle = async () => { for (let i = 0; i < 100; i++) await Promise.resolve() }

beforeEach(() => {
  installLocalStorage()
  fake.reset()
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(new Date(NOW))
})

afterEach(() => {
  vi.useRealTimers()
})

describe('gym mode — saving each set as it’s ticked', () => {
  it('saves the exercise the moment a set is ticked, with its RPE, type and tick time', async () => {
    const store = await loadStore()
    withTodaysRow()

    store.editSet('Bench Press', 0, { weight: 95, reps: 10, type: 'warmup' }, BENCH, opts)
    store.editSet('Bench Press', 0, { rpe: 6 }, BENCH, opts)
    store.editSet('Bench Press', 0, { done: true }, BENCH, opts)
    await settle()

    expect(upserts()).toHaveLength(1)
    expect(rows(upserts()[0])).toEqual([expect.objectContaining({
      workout_id: 'w-1', exercise_id: 'ex-bench', set_number: 1,
      weight_kg: 43.09, reps: 10, rpe: 6,
      metadata: { set_type: 'warmup' },
      completed_at: '2026-11-14T19:00:00.000Z',
    })])
    expect(store.getTodayState().exerciseLogs['Bench Press']).toMatchObject({
      weights_lbs: [95, null, null], reps: [10, null, null], setsCompleted: [true, false, false],
    })
  })

  it('batches edits: one save shortly after typing stops', async () => {
    const store = await loadStore()
    withTodaysRow()

    for (const w of [1, 13, 135]) store.editSet('Bench Press', 0, { weight: w }, BENCH, opts)
    await settle()
    expect(upserts()).toHaveLength(0)
    expect(store.getSaveState().saving).toBe(true)

    await vi.advanceTimersByTimeAsync(1000)
    expect(upserts()).toHaveLength(1)
    expect(rows(upserts()[0])[0]).toMatchObject({ weight_kg: 61.24, completed_at: null, metadata: { set_type: 'normal' } })
    expect(store.getSaveState()).toEqual({ saving: false, failed: [] })
  })

  it('keeps the tick time when a ticked set is saved again', async () => {
    const store = await loadStore()
    withTodaysRow()

    store.editSet('Bench Press', 0, { weight: 95, reps: 10, done: true }, BENCH, opts)
    await settle()
    vi.setSystemTime(new Date('2026-11-14T19:05:00Z'))
    store.editSet('Bench Press', 0, { reps: 9 }, BENCH, opts)
    await vi.advanceTimersByTimeAsync(1000)

    expect(upserts()).toHaveLength(2)
    expect(rows(upserts()[1])[0]).toMatchObject({ reps: 9, completed_at: '2026-11-14T19:00:00.000Z' })
  })

  // A slow first save must not land after a newer one with older values:
  // saves of one exercise run one at a time, each reading the live log.
  it('sends the newest values last when the network is slow', async () => {
    const store = await loadStore()
    const gate = deferred<FakeResult>()
    let held = false
    withTodaysRow(c => {
      if (c.table === 'workout_sets' && c.op === 'upsert' && !held) { held = true; return gate.promise }
      return undefined
    })

    store.editSet('Bench Press', 0, { weight: 95, reps: 10, done: true }, BENCH, opts)
    await settle()
    store.editSet('Bench Press', 1, { weight: 100, reps: 8, done: true }, BENCH, opts)
    await settle()
    // The second save waits for the first.
    expect(upserts()).toHaveLength(1)

    gate.resolve({ data: null, error: null })
    await settle()
    expect(upserts()).toHaveLength(2)
    expect(rows(upserts()[1]).map(r => r.set_number)).toEqual([1, 2])
    expect(rows(upserts()[1])[1]).toMatchObject({ weight_kg: 45.36, reps: 8 })
  })

  it('reports a failed save and re-sends it on Retry', async () => {
    const store = await loadStore()
    let fail = true
    withTodaysRow(c => (c.table === 'workout_sets' && c.op === 'upsert' && fail
      ? { data: null, error: { message: 'offline' } } : undefined))

    store.editSet('Bench Press', 0, { weight: 95, reps: 10, done: true }, BENCH, opts)
    await settle()
    expect(store.getSaveState()).toEqual({ saving: false, failed: ['Bench Press'] })

    fail = false
    store.retrySaves()
    await settle()
    expect(upserts()).toHaveLength(2)
    expect(store.getSaveState()).toEqual({ saving: false, failed: [] })
  })

  it('removing a set deletes its saved row', async () => {
    const store = await loadStore()
    withTodaysRow()

    store.editSet('Bench Press', 0, { weight: 95, reps: 10, done: true }, BENCH, opts)
    store.editSet('Bench Press', 1, { weight: 95, reps: 10, done: true }, BENCH, opts)
    await settle()
    // Three rows on screen; remove the last two (the empty one, then set 2).
    store.removeSet('Bench Press', BENCH, 3, LIFT)
    store.removeSet('Bench Press', BENCH, 2, LIFT)
    await settle()

    const deletes = fake.callsTo('workout_sets', 'delete')
    expect(deletes.at(-1)?.filters).toMatchObject({ 'eq:workout_id': 'w-1', 'eq:exercise_id': 'ex-bench', 'gte:set_number': 2 })
  })

  it('a day-swap deletes the sets already saved', async () => {
    const store = await loadStore()
    withTodaysRow(c => (c.table === 'workouts' && c.op === 'select' && c.filters['eq:planned_type'] === 'strength_training' && !('limit:1' in c.filters)
      ? { data: [{ id: 'w-1' }], error: null } : undefined))

    store.editSet('Bench Press', 0, { weight: 95, reps: 10, done: true }, BENCH, opts)
    await settle()
    store.resetTodayLogs()
    await settle()

    expect(store.getTodayState().exerciseLogs).toEqual({})
    const del = fake.callsTo('workout_sets', 'delete').at(-1)
    expect(del?.filters).toMatchObject({ 'in:workout_id': ['w-1'], 'in:exercise_id': ['ex-bench'] })
  })

  it('Start stamps the time once, only on a row that is still just planned', async () => {
    const store = await loadStore()
    withTodaysRow()

    store.start(LIFT)
    await settle()
    vi.setSystemTime(new Date('2026-11-14T19:30:00Z'))
    store.start(LIFT)
    await settle()

    expect(store.getTodayState().startedAt).toBe('2026-11-14T19:00:00.000Z')
    const [first, second] = fake.callsTo('workouts', 'update')
    expect(first.values).toMatchObject({ started_at: '2026-11-14T19:00:00.000Z', status: 'in_progress' })
    expect(first.filters).toMatchObject({ 'eq:id': 'w-1', 'eq:status': 'planned', 'is:started_at': true })
    expect(second.values).toMatchObject({ started_at: '2026-11-14T19:00:00.000Z' })
  })
})

describe('gym mode — reopening the app', () => {
  const day = {
    date: '2026-11-14',
    rows: [{ id: 'w-1', status: 'in_progress', skip_reason: null, planned_type: 'strength_training', updated_at: NOW, started_at: '2026-11-14T18:30:00Z' }],
    sets: [
      { workout_id: 'w-1', exercise_id: 'ex-bench', set_number: 1, weight_kg: 20.41, reps: 12, completed_at: '2026-11-14T18:35:00Z', rpe: null, set_type: 'warmup', exercise_name: 'Bench Press' },
      { workout_id: 'w-1', exercise_id: 'ex-bench', set_number: 2, weight_kg: 43.09, reps: 10, completed_at: '2026-11-14T18:40:00Z', rpe: 8.5, set_type: 'normal', exercise_name: 'Bench Press' },
    ],
  }

  it('restores saved sets with their RPE, types and tick times, and the start time', async () => {
    const store = await loadStore()
    await store.sync(Promise.resolve(day))

    const s = store.getTodayState()
    expect(s.startedAt).toBe('2026-11-14T18:30:00Z')
    expect(s.completed).toBe(false)
    expect(s.exerciseLogs['Bench Press']).toMatchObject({
      weights_lbs: [45, 95], reps: [12, 10], setsCompleted: [true, true],
      rpe: [null, 8.5], setTypes: ['warmup', 'normal'],
      completedAt: ['2026-11-14T18:35:00Z', '2026-11-14T18:40:00Z'],
    })
  })

  it('keeps a Start tapped before the sync lands', async () => {
    const store = await loadStore()
    withTodaysRow()
    let land!: (v: typeof day) => void
    const syncing = store.sync(new Promise(r => { land = r }))
    store.start(LIFT)
    land({ ...day, rows: [{ ...day.rows[0], started_at: null as unknown as string }] })
    await syncing
    expect(store.getTodayState().startedAt).toBe('2026-11-14T19:00:00.000Z')
  })

  // Same guarantee as the 2026-05-15 regression test, for gym mode's write.
  it('keeps a set ticked while the sync is out', async () => {
    const store = await loadStore()
    withTodaysRow()
    let land!: (v: typeof day) => void
    const syncing = store.sync(new Promise(r => { land = r }))
    store.editSet('Squat', 0, { weight: 135, reps: 5, done: true }, { ...BENCH, exerciseId: 'ex-squat' }, opts)
    land({ ...day, sets: [] })
    await syncing
    expect(store.getTodayState().exerciseLogs['Squat']).toMatchObject({ weights_lbs: [135, null, null], setsCompleted: [true, false, false] })
  })
})

describe('gym mode — sets imported from Hevy on the same workout', () => {
  const hevySet = (n: number, kg: number, reps: number) => ({
    workout_id: 'w-1', exercise_id: 'ex-bench', set_number: n, weight_kg: kg, reps, completed_at: '2026-11-14T18:40:00Z',
    rpe: null, set_type: 'normal', source: 'imported', exercise_name: 'Bench Press',
  })
  const ownSet = (n: number, kg: number, reps: number) => ({ ...hevySet(n, kg, reps), source: 'user' })
  const dayWith = (sets: Array<ReturnType<typeof hevySet>>) => ({
    date: '2026-11-14',
    rows: [{ id: 'w-1', status: 'in_progress', skip_reason: null, planned_type: 'strength_training', updated_at: NOW, started_at: null }],
    sets,
  })
  const foreignRead = (c: FakeCall) => c.table === 'workout_sets' && c.op === 'select' && c.filters['neq:source'] === 'user'

  it('restores them marked as imported, and gym mode can’t change or remove them', async () => {
    const store = await loadStore()
    withTodaysRow()
    await store.sync(Promise.resolve(dayWith([ownSet(1, 43.09, 10), hevySet(2, 43.09, 9)])))

    const log = store.getTodayState().exerciseLogs['Bench Press']
    expect(log.importedSets).toEqual([false, true])
    expect(log.weights_lbs).toEqual([95, 95])

    store.editSet('Bench Press', 1, { reps: 12 }, BENCH, { baseLen: 2, activity: LIFT })
    store.editSet('Bench Press', 1, { done: false }, BENCH, { baseLen: 2, activity: LIFT })
    store.removeSet('Bench Press', BENCH, 2, LIFT)
    await vi.advanceTimersByTimeAsync(1000)

    expect(store.getTodayState().exerciseLogs['Bench Press']).toEqual(log)
    expect(upserts()).toHaveLength(0)
    expect(fake.callsTo('workout_sets', 'delete')).toHaveLength(0)
  })

  it('saving the user’s own sets never writes or deletes the imported ones', async () => {
    const store = await loadStore()
    withTodaysRow(c => (foreignRead(c) ? { data: [{ exercise_id: 'ex-bench', set_number: 2, source: 'imported' }], error: null } : undefined))
    await store.sync(Promise.resolve(dayWith([ownSet(1, 43.09, 10), hevySet(2, 43.09, 9)])))

    store.editSet('Bench Press', 0, { reps: 8 }, BENCH, { baseLen: 2, activity: LIFT })
    await vi.advanceTimersByTimeAsync(1000)

    expect(upserts()).toHaveLength(1)
    expect(rows(upserts()[0]).map(r => r.set_number)).toEqual([1])
    for (const d of fake.callsTo('workout_sets', 'delete')) expect(d.filters['eq:source']).toBe('user')
  })

  it('skips a set number Hevy took after the log was restored', async () => {
    const store = await loadStore()
    withTodaysRow(c => (foreignRead(c) ? { data: [{ exercise_id: 'ex-bench', set_number: 2, source: 'imported' }], error: null } : undefined))

    store.editSet('Bench Press', 0, { weight: 95, reps: 10, done: true }, BENCH, opts)
    store.editSet('Bench Press', 1, { weight: 95, reps: 10, done: true }, BENCH, opts)
    await settle()

    const last = upserts().at(-1)!
    expect(rows(last).map(r => r.set_number)).toEqual([1])
    const emptiedDeletes = fake.callsTo('workout_sets', 'delete').filter(d => 'in:set_number' in d.filters)
    for (const d of emptiedDeletes) expect(d.filters['in:set_number']).not.toContain(2)
    // Not saved, and gym mode says so (it used to report it saved).
    expect(store.getSaveState().failed).toEqual(['Bench Press'])
  })

  it('then the sync brings Hevy’s set in, moves the user’s past it and saves it there', async () => {
    const store = await loadStore()
    withTodaysRow(c => {
      if (foreignRead(c)) return { data: [{ exercise_id: 'ex-bench', set_number: 2, source: 'imported' }], error: null }
      if (c.table === 'workouts' && c.op === 'select' && !('limit:1' in c.filters)) return { data: dayWith([]).rows, error: null }
      if (c.table === 'workout_sets' && c.op === 'select') return { data: [hevySet(2, 43.09, 9)], error: null }
      if (c.table === 'exercises') return { data: [{ id: 'ex-bench', name: 'Bench Press' }], error: null }
      return undefined
    })

    store.editSet('Bench Press', 0, { weight: 95, reps: 10, done: true }, BENCH, opts)
    store.editSet('Bench Press', 1, { weight: 95, reps: 10, done: true }, BENCH, opts)
    await settle()
    await settle()

    expect(store.getTodayState().exerciseLogs['Bench Press']).toMatchObject({
      weights_lbs: [95, 95, 95], reps: [10, 9, 10], importedSets: [false, true],
    })
    expect(rows(upserts().at(-1)!).map(r => r.set_number)).toEqual([1, 3])
    expect(store.getSaveState().failed).toEqual([])
  })

  it('saves nothing when it can’t check for Hevy’s sets, and offers Retry', async () => {
    const store = await loadStore()
    withTodaysRow(c => (foreignRead(c) ? { data: null, error: { message: 'offline' } } : undefined))

    store.editSet('Bench Press', 0, { weight: 95, reps: 10, done: true }, BENCH, opts)
    await settle()

    expect(upserts()).toHaveLength(0)
    expect(store.getSaveState().failed).toEqual(['Bench Press'])
  })

  it('a day-swap deletes only this app’s saved sets', async () => {
    const store = await loadStore()
    withTodaysRow(c => (c.table === 'workouts' && c.op === 'select' && c.filters['eq:planned_type'] === 'strength_training' && !('limit:1' in c.filters)
      ? { data: [{ id: 'w-1' }], error: null } : undefined))

    store.editSet('Bench Press', 0, { weight: 95, reps: 10, done: true }, BENCH, opts)
    await settle()
    store.resetTodayLogs()
    await settle()

    const del = fake.callsTo('workout_sets', 'delete').at(-1)
    expect(del?.filters).toMatchObject({ 'in:workout_id': ['w-1'], 'in:exercise_id': ['ex-bench'], 'eq:source': 'user' })
  })

  it('a later sync brings Hevy’s new sets into a log being worked in, after the user’s', async () => {
    const store = await loadStore()
    withTodaysRow()
    store.editSet('Bench Press', 0, { weight: 95, reps: 10, done: true }, BENCH, { baseLen: 1, activity: LIFT })
    await settle()

    await store.sync(Promise.resolve(dayWith([ownSet(1, 43.09, 10), hevySet(2, 47.63, 8), hevySet(3, 47.63, 7)])))
    expect(store.getTodayState().exerciseLogs['Bench Press']).toMatchObject({
      weights_lbs: [95, 105, 105], reps: [10, 8, 7], setsCompleted: [true, true, true], importedSets: [false, true, true],
    })

    // Deleted in Hevy: its sets leave the log, the user's stays.
    await store.sync(Promise.resolve(dayWith([ownSet(1, 43.09, 10)])))
    const log = store.getTodayState().exerciseLogs['Bench Press']
    expect(log).toMatchObject({ weights_lbs: [95], reps: [10], setsCompleted: [true] })
    expect(log.importedSets).toBeUndefined()
  })

  it('moves a set the user filled past Hevy’s when Hevy’s lands on its slot, and saves it there', async () => {
    const store = await loadStore()
    withTodaysRow(c => (foreignRead(c) ? { data: [{ exercise_id: 'ex-bench', set_number: 2, source: 'imported' }], error: null } : undefined))
    store.editSet('Bench Press', 1, { weight: 100 }, BENCH, opts)

    await store.sync(Promise.resolve(dayWith([hevySet(2, 43.09, 9)])))
    const log = store.getTodayState().exerciseLogs['Bench Press']
    expect(log.weights_lbs).toEqual([null, 95, 100])
    expect(log.importedSets).toEqual([false, true])

    await settle()
    expect(rows(upserts().at(-1)!).map(r => [r.set_number, r.weight_kg])).toEqual([[3, 45.36]])
  })

  it('a failed read of the sets leaves the imported ones alone', async () => {
    const store = await loadStore()
    withTodaysRow(c => {
      if (c.table === 'workouts' && c.op === 'select' && !('limit:1' in c.filters)) return { data: dayWith([]).rows, error: null }
      if (c.table === 'workout_sets' && c.op === 'select') return { data: null, error: { message: 'timeout' } }
      return undefined
    })
    await store.sync(Promise.resolve(dayWith([hevySet(1, 43.09, 9)])))

    await expect(store.sync()).rejects.toThrow('workout_sets read failed')
    expect(store.getTodayState().exerciseLogs['Bench Press'].importedSets).toEqual([true])
  })

  it('an empty read leaves the imported sets alone', async () => {
    const store = await loadStore()
    withTodaysRow()
    await store.sync(Promise.resolve(dayWith([hevySet(1, 43.09, 9)])))
    await store.sync(Promise.resolve({ date: '2026-11-14', rows: [], sets: [] }))
    expect(store.getTodayState().exerciseLogs['Bench Press'].importedSets).toEqual([true])
  })
})
