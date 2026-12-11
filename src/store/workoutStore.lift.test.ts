import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { deferred, fake, installLocalStorage, type FakeCall, type FakeResult } from '../test/fakeSupabase'

vi.mock('../lib/supabase', async () => (await import('../test/fakeSupabase')).supabaseModule)
vi.mock('../lib/exerciseLookup', () => ({
  lookUpExercises: async (names: string[]) =>
    names.map(n => ({ query_name: n, id: `ex-${n.toLowerCase().replace(/\W+/g, '-')}`, name: n, aliases: null })),
}))

// Midday UTC: the same calendar date in UTC (CI) and Pacific.
const NOW = '2026-11-14T19:00:00Z'
const NEXT_DAY = '2026-11-15T19:00:00Z'
const LIFT = 'Strength Training'
const BENCH = { sets: 3, reps: '8', rest: '90s', notes: '', exerciseId: 'ex-bench' }
const opts = { baseLen: 3, activity: LIFT }

async function loadStore() {
  vi.resetModules()
  return (await import('./workoutStore')).workoutStore
}

/** ensureTodayWorkout's lookup of a planned row: today's run is w-run and
 *  the lift w-lift, whatever the date. `extra` answers first. */
function withRows(extra?: (c: FakeCall) => FakeResult | undefined) {
  fake.respond((c: FakeCall) => {
    const answer = extra?.(c)
    if (answer) return answer
    if (c.table === 'workouts' && c.op === 'select' && c.filters['eq:source'] === 'planned' && 'limit:1' in c.filters) {
      return { data: { id: c.filters['eq:planned_type'] === 'strength_training' ? 'w-lift' : 'w-run' }, error: null }
    }
    return undefined
  })
}

const statusUpdates = (id: string) => fake.callsTo('workouts', 'update')
  .filter(c => c.filters['eq:id'] === id)
  .map(c => (c.values as Record<string, unknown>).status)
const upsertsTo = (id: string) => fake.callsTo('workout_sets', 'upsert')
  .filter(c => (c.values as Array<Record<string, unknown>>).every(r => r.workout_id === id))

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

describe('a lift alongside the day’s run', () => {
  it('finishing both keeps each one done, on its own workout', async () => {
    const store = await loadStore()
    withRows()

    store.complete('Run')
    store.completeLift()
    await settle()

    expect(store.getTodayState()).toMatchObject({ completed: true, completedActivity: 'Run', liftStatus: 'completed' })
    expect(statusUpdates('w-run')).toEqual(['completed'])
    expect(statusUpdates('w-lift')).toEqual(['completed'])
  })

  it('marking the run done neither moves the lift’s sets onto it nor drops a pending edit', async () => {
    const store = await loadStore()
    withRows()

    store.editSet('Bench Press', 0, { weight: 95, reps: 10, done: true }, BENCH, opts)
    await settle()
    store.editSet('Bench Press', 0, { weight: 100 }, BENCH, opts)   // saves after a short delay
    store.complete('Run')
    await settle()
    expect(upsertsTo('w-lift')).toHaveLength(1)

    vi.advanceTimersByTime(1000)
    await settle()

    expect(upsertsTo('w-run')).toHaveLength(0)
    const saved = upsertsTo('w-lift')
    expect(saved).toHaveLength(2)
    expect(saved[1].values).toEqual([expect.objectContaining({ exercise_id: 'ex-bench', set_number: 1, weight_kg: 45.36, reps: 10 })])
    expect(store.getTodayState().liftStatus).toBeUndefined()
  })

  it('saves sets left unsaved at midnight to the lift, even after the run was marked done', async () => {
    const store = await loadStore()
    withRows()

    store.saveWeight('Pull-Up', 0, 25, { sets: 3, reps: '8', rest: '', notes: '' })
    store.saveReps('Pull-Up', 0, 8, { sets: 3, reps: '8', rest: '', notes: '' })
    store.complete('Run')
    await settle()
    expect(fake.callsTo('workout_sets', 'upsert')).toHaveLength(0)

    vi.setSystemTime(new Date(NEXT_DAY))
    store.getTodayState()
    await settle()

    expect(upsertsTo('w-run')).toHaveLength(0)
    const [sets] = upsertsTo('w-lift')
    expect(sets.values).toEqual([expect.objectContaining({ exercise_id: 'ex-pull-up', set_number: 1, weight_kg: 11.34, reps: 8 })])
  })
})

describe('finishing the lift without a connection', () => {
  const failingSaves = (net: { offline: boolean }) => (c: FakeCall): FakeResult | undefined =>
    (c.table === 'workout_sets' && c.op === 'upsert' && net.offline ? { data: null, error: { message: 'offline' } } : undefined)
  const lastSaved = () => upsertsTo('w-lift').at(-1)!.values

  it('says Finish didn’t save, and Retry sends every set again', async () => {
    const store = await loadStore()
    const net = { offline: false }
    withRows(failingSaves(net))
    store.editSet('Bench Press', 0, { weight: 95, reps: 10, done: true }, BENCH, opts)
    await settle()

    net.offline = true
    store.editSet('Bench Press', 0, { reps: 12 }, BENCH, opts)   // waiting out the edit delay
    store.completeLift()
    await settle()
    expect(store.getSaveState()).toEqual({ saving: false, failed: ['Bench Press'] })
    expect(store.getTodayState().liftUnsaved).toBe(true)

    net.offline = false
    store.retrySaves()
    await settle()
    expect(lastSaved()).toEqual([expect.objectContaining({ set_number: 1, reps: 12 })])
    expect(store.getSaveState()).toEqual({ saving: false, failed: [] })
    expect(store.getTodayState().liftUnsaved).toBeUndefined()
  })

  it('a Finish that didn’t land goes again when the app next opens', async () => {
    let store = await loadStore()
    const net = { offline: true }
    withRows(failingSaves(net))
    store.editSet('Bench Press', 0, { weight: 95, reps: 10, done: true }, BENCH, opts)
    store.complete(LIFT)
    await settle()
    expect(store.getTodayState().liftUnsaved).toBe(true)

    net.offline = false
    store = await loadStore()   // the app closed and opened again
    store.getTodayState()
    await settle()
    expect(lastSaved()).toEqual([expect.objectContaining({ set_number: 1, reps: 10 })])
    expect(store.getTodayState().liftUnsaved).toBeUndefined()
  })

  it('past midnight, the rescue sends a finished lift that didn’t save', async () => {
    const store = await loadStore()
    const net = { offline: true }
    withRows(failingSaves(net))
    store.editSet('Bench Press', 0, { weight: 95, reps: 10, done: true }, BENCH, opts)
    store.completeLift()
    await settle()
    const tries = upsertsTo('w-lift').length

    net.offline = false
    vi.setSystemTime(new Date(NEXT_DAY))
    store.getTodayState()
    await settle()
    expect(upsertsTo('w-lift')).toHaveLength(tries + 1)
    expect(lastSaved()).toEqual([expect.objectContaining({ set_number: 1, reps: 10 })])
    expect(localStorage.getItem('healthtron_workout_rescue')).toBeNull()
  })

  it('a Finish that saves leaves nothing pending', async () => {
    const store = await loadStore()
    withRows()
    store.editSet('Bench Press', 0, { weight: 95, reps: 10, done: true }, BENCH, opts)
    store.completeLift()
    await settle()
    expect(store.getTodayState().liftUnsaved).toBeUndefined()
    expect(store.getSaveState()).toEqual({ saving: false, failed: [] })
  })
})

describe('reopening the app on a day with a run and a lift', () => {
  const run = { id: 'w-run', status: 'completed', skip_reason: null, planned_type: 'run', updated_at: '2026-11-14T15:00:00Z', started_at: '2026-11-14T14:00:00Z' }
  const lift = { id: 'w-lift', status: 'in_progress', skip_reason: null, planned_type: 'strength_training', updated_at: '2026-11-14T18:40:00Z', started_at: '2026-11-14T18:30:00Z' }
  const benchSet = { workout_id: 'w-lift', exercise_id: 'ex-bench', set_number: 1, weight_kg: 43.09, reps: 10, completed_at: '2026-11-14T18:35:00Z', rpe: null, set_type: 'normal', exercise_name: 'Bench Press' }

  it('restores the run as done and the lift in progress, with the lift’s sets and start time', async () => {
    const store = await loadStore()
    await store.sync(Promise.resolve({ date: '2026-11-14', rows: [run, lift], sets: [benchSet] }))

    const s = store.getTodayState()
    expect(s).toMatchObject({ completed: true, completedActivity: 'Run', liftStatus: 'in_progress', startedAt: '2026-11-14T18:30:00Z' })
    expect(s.exerciseLogs['Bench Press']).toMatchObject({ weights_lbs: [95], reps: [10], setsCompleted: [true] })
  })

  it('a lift finished after the run doesn’t take the run’s place', async () => {
    const store = await loadStore()
    const done = { ...lift, status: 'completed', updated_at: '2026-11-14T19:00:00Z' }
    await store.sync(Promise.resolve({ date: '2026-11-14', rows: [run, done], sets: [benchSet] }))

    expect(store.getTodayState()).toMatchObject({ completed: true, completedActivity: 'Run', liftStatus: 'completed' })
  })

  it('never takes gym mode’s start time from the run', async () => {
    const store = await loadStore()
    await store.sync(Promise.resolve({ date: '2026-11-14', rows: [run], sets: [] }))

    const s = store.getTodayState()
    expect(s.startedAt).toBeUndefined()
    expect(s.liftStatus).toBeUndefined()
  })

  it('an empty read leaves a finished lift finished', async () => {
    const store = await loadStore()
    withRows()
    store.completeLift()
    await settle()

    await store.sync(Promise.resolve({ date: '2026-11-14', rows: [], sets: [] }))

    expect(store.getTodayState().liftStatus).toBe('completed')
  })

  it('a strength day still reads as done or skipped from the lift’s row', async () => {
    const store = await loadStore()
    await store.sync(Promise.resolve({ date: '2026-11-14', rows: [{ ...lift, status: 'skipped', skip_reason: 'Sore' }], sets: [] }))

    expect(store.getTodayState()).toMatchObject({ skipped: true, skippedActivity: LIFT, liftStatus: 'skipped' })
  })
})

describe('starting a lift and adding exercises', () => {
  it('remembers which plan day the lift started from, or blank', async () => {
    const store = await loadStore()
    store.beginLift('Wednesday')
    expect(store.getTodayState().liftFrom).toBe('Wednesday')
    store.beginLift(null)
    expect(store.getTodayState().liftFrom).toBe('')
  })

  it('adds an exercise once, by name or library id', async () => {
    const store = await loadStore()
    store.addExercise({ name: 'Face Pull', exerciseId: 'ex-face' })
    store.addExercise({ name: 'Face Pull', exerciseId: 'ex-face' })
    store.addExercise({ name: 'Cable Face Pull', exerciseId: 'ex-face' })
    store.addExercise({ name: '  ' })

    expect(store.getTodayState().addedExercises).toEqual([{ name: 'Face Pull', exerciseId: 'ex-face' }])
  })

  it('takes an added exercise back out only while nothing is logged for it', async () => {
    const store = await loadStore()
    withRows()
    const plan = { sets: 3, reps: '10', rest: '60s', notes: '', exerciseId: 'ex-face' }
    store.addExercise({ name: 'Face Pull', exerciseId: 'ex-face' })
    store.editSet('Face Pull', 0, { weight: 30 }, plan, opts)

    expect(store.removeAddedExercise('Face Pull')).toBe(false)
    expect(store.removeAddedExercise('Bench Press')).toBe(false)   // not an added one

    store.editSet('Face Pull', 0, { weight: null }, plan, opts)
    expect(store.removeAddedExercise('Face Pull')).toBe(true)

    const s = store.getTodayState()
    expect(s.addedExercises).toEqual([])
    expect(s.exerciseLogs['Face Pull']).toBeUndefined()
  })

  it('a day swap that discards the sets drops the added exercises too', async () => {
    const store = await loadStore()
    withRows()
    store.addExercise({ name: 'Face Pull', exerciseId: 'ex-face' })
    store.resetTodayLogs()

    expect(store.getTodayState().addedExercises).toBeUndefined()
  })
})

describe('cancelling a lift started by mistake', () => {
  /** The lift's row for the cancel check, with `acts` activities on it.
   *  Once removed (deleted_at), reads no longer find it, as in the database. */
  function withLiftRow(row: { status: string } = { status: 'in_progress' }, acts: unknown[] = []) {
    let removed = false
    fake.respond((c: FakeCall) => {
      if (c.table === 'workouts' && c.op === 'update' && 'deleted_at' in (c.values as Record<string, unknown>)) removed = true
      if (c.table === 'workouts' && c.op === 'select' && c.filters['eq:source'] === 'planned') {
        if (removed) return { data: null, error: null }
        if ('limit:1' in c.filters) return { data: { id: 'w-lift' }, error: null }
        return { data: { id: 'w-lift', ...row }, error: null }
      }
      if (c.table === 'workouts' && c.op === 'insert') return { data: { id: 'w-new' }, error: null }
      if (c.table === 'workout_sets' && c.op === 'select') return { data: [], error: null }
      if (c.table === 'activities') return { data: acts, error: null }
      return undefined
    })
  }
  const removals = () => fake.callsTo('workouts', 'update')
    .filter(c => 'deleted_at' in (c.values as Record<string, unknown>))

  it('forgets the lift and removes the empty workout gym mode made for it', async () => {
    const store = await loadStore()
    withLiftRow()
    store.beginLift('Wednesday')
    store.addExercise({ name: 'Face Pull', exerciseId: 'ex-face' })
    store.start(LIFT)
    await settle()

    expect(store.cancelLift()).toBe(true)
    const s = store.getTodayState()
    expect(s.liftFrom).toBeUndefined()
    expect(s.addedExercises).toBeUndefined()
    expect(s.startedAt).toBeUndefined()
    await settle()

    const [removed] = removals()
    expect(removed.filters).toMatchObject({ 'eq:id': 'w-lift', 'in:status': ['planned', 'in_progress'] })
  })

  it('isn’t possible once anything is logged, or after Finish', async () => {
    const store = await loadStore()
    withLiftRow()
    store.beginLift(null)
    store.editSet('Bench Press', 0, { weight: 95 }, BENCH, opts)
    expect(store.cancelLift()).toBe(false)
    expect(store.getTodayState().liftFrom).toBe('')

    store.editSet('Bench Press', 0, { weight: null }, BENCH, opts)
    store.completeLift()
    expect(store.cancelLift()).toBe(false)
    await settle()
    expect(removals()).toHaveLength(0)
  })

  it('leaves a workout that has an activity on it (an adopted Strava or Hevy one)', async () => {
    const store = await loadStore()
    withLiftRow({ status: 'in_progress' }, [{ id: 'act-1' }])
    store.beginLift(null)

    expect(store.cancelLift()).toBe(true)
    await settle()
    expect(removals()).toHaveLength(0)
  })

  it('a save still pending can’t bring the workout back', async () => {
    const store = await loadStore()
    withLiftRow()
    store.beginLift(null)
    store.editSet('Bench Press', 0, { weight: 95 }, BENCH, opts)   // pending save
    store.editSet('Bench Press', 0, { weight: null }, BENCH, opts)

    expect(store.cancelLift()).toBe(true)
    await settle()
    expect(removals()).toHaveLength(1)
    vi.advanceTimersByTime(2000)
    await settle()

    expect(fake.callsTo('workout_sets', 'upsert')).toHaveLength(0)
    expect(fake.callsTo('workouts', 'insert')).toHaveLength(0)
  })

  it('waits for Start’s write, so a row it was still creating is removed too', async () => {
    const store = await loadStore()
    const insert = deferred<FakeResult>()
    let created = false
    fake.respond((c: FakeCall) => {
      if (c.table === 'workouts' && c.op === 'insert') return insert.promise.then(r => { created = true; return r })
      if (c.table === 'workouts' && c.op === 'select' && c.filters['eq:source'] === 'planned') {
        if (!created) return { data: null, error: null }
        return 'limit:1' in c.filters ? { data: { id: 'w-new' }, error: null } : { data: { id: 'w-new', status: 'in_progress' }, error: null }
      }
      if (c.table === 'workout_sets' || c.table === 'activities') return { data: [], error: null }
      return undefined
    })
    store.beginLift(null)
    store.start(LIFT)          // a slow connection: the row isn't there yet
    await settle()

    expect(store.cancelLift()).toBe(true)
    await settle()
    expect(removals()).toHaveLength(0)

    insert.resolve({ data: { id: 'w-new' }, error: null })
    await settle()
    expect(removals().map(c => c.filters['eq:id'])).toEqual(['w-new'])
  })

  it('a new lift starts its own clock; switching one keeps it', async () => {
    const store = await loadStore()
    withRows()
    // A start time a sync brought back after a cancel.
    await store.sync(Promise.resolve({ date: '2026-11-14', rows: [{ id: 'w-lift', status: 'in_progress', skip_reason: null, planned_type: 'strength_training', updated_at: NOW, started_at: '2026-11-14T18:00:00Z' }], sets: [] }))
    expect(store.getTodayState().startedAt).toBe('2026-11-14T18:00:00Z')

    store.beginLift('Monday')
    expect(store.getTodayState().startedAt).toBeUndefined()
    store.start(LIFT)
    store.beginLift('Friday')
    expect(store.getTodayState().startedAt).toBe('2026-11-14T19:00:00.000Z')
  })

  it('a start time cleared while a sync is out stays cleared', async () => {
    const store = await loadStore()
    withRows()
    store.beginLift(null)
    store.start(LIFT)
    let land!: (v: unknown) => void
    const syncing = store.sync(new Promise(r => { land = r }) as never)
    store.cancelLift()
    land({ date: '2026-11-14', rows: [{ id: 'w-lift', status: 'in_progress', skip_reason: null, planned_type: 'strength_training', updated_at: NOW, started_at: '2026-11-14T19:00:00.000Z' }], sets: [] })
    await syncing

    expect(store.getTodayState().startedAt).toBeUndefined()
  })
})
