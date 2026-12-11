import { describe, it, expect, beforeEach, vi } from 'vitest'

// ── localStorage shim ─────────────────────────────────────────────────────
// Vitest 4 + Node 25 surfaces Node's experimental localStorage, which is
// missing methods workoutStore expects (clear, etc). Skip the environment
// dependency entirely — a Map-backed shim is all we need for this test and
// it makes intent explicit (no hidden jsdom globals).
beforeEach(() => {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, String(v)) },
    removeItem: (k: string) => { store.delete(k) },
    clear: () => { store.clear() },
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    get length() { return store.size },
  })
})

// ── Mocks must be hoisted ABOVE the workoutStore import ───────────────────
// Vitest hoists vi.mock() calls to the top of the file, but the mocked
// modules must be fully self-contained inside the factory (no closure
// references to outer variables, which haven't been initialized yet).

vi.mock('../lib/dates', () => ({
  getHomeDateStr: () => '2026-05-18',
  homeDaysAgo: () => '2026-02-17',
  getHomeDayName: () => 'Mon',
  getHomeTime: () => ({ hour: 10 }),
  toDateStr: (d: Date) => d.toISOString().slice(0, 10),
}))

vi.mock('../lib/exerciseLookup', () => ({
  findExercisesByNamesOrAliases: vi.fn().mockResolvedValue([]),
}))

// Fluent chain that returns { data: null, error: null } after a delay.
// All terminal methods (single/maybeSingle and the thenable shape used by
// list selects) honor the delay. Non-terminal chain methods return `self`.
vi.mock('../lib/supabase', () => {
  const DELAY_MS = 100
  const NULL_RESULT = { data: null, error: null }

  const makeFluent = (): unknown => {
    const fluent = {
      select: () => fluent,
      eq: () => fluent,
      is: () => fluent,
      order: () => fluent,
      limit: () => fluent,
      in: () => fluent,
      gte: () => fluent,
      lt: () => fluent,
      insert: () => Promise.resolve(NULL_RESULT),
      upsert: () => Promise.resolve(NULL_RESULT),
      update: () => Promise.resolve(NULL_RESULT),
      delete: () => Promise.resolve(NULL_RESULT),
      single: () => new Promise(r => setTimeout(() => r(NULL_RESULT), DELAY_MS)),
      maybeSingle: () => new Promise(r => setTimeout(() => r(NULL_RESULT), DELAY_MS)),
      // PostgrestFilterBuilder is thenable, so awaiting a non-terminated chain
      // resolves to { data, error }. workoutStore.syncFromSupabase relies on
      // this for the workout_sets and exercises selects.
      then: (onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) =>
        new Promise(r => setTimeout(() => r(NULL_RESULT), DELAY_MS)).then(onFulfilled, onRejected),
    }
    return fluent
  }

  return {
    supabase: { from: vi.fn(() => makeFluent()) },
    getUserId: vi.fn().mockResolvedValue('test-user'),
    ensureFreshSession: vi.fn().mockResolvedValue(undefined),
    ensureUser: vi.fn().mockResolvedValue({ id: 'test-user' }),
  }
})

// Import AFTER mocks. The two tests below SHARE this module instance, so
// workoutStore's module-level _cache carries over between them (only
// localStorage is fresh per test). Each test stays independent by writing the
// state it asserts on. A test that needs a cold cache should use
// vi.resetModules() and a dynamic import, as workoutStore.restore.test.ts does.
import { workoutStore } from './workoutStore'
import { supabase } from '../lib/supabase'

describe('workoutStore — sync race protection', () => {

  // Regression for a bug that lost logged strength sets.
  // The pre-fix syncFromSupabase captured `const state = { ...cached }` before
  // its async reads, then `writeCache(state)` at the end — clobbering any
  // sets the user typed during the await window. This test runs sync against
  // a mocked Supabase that delays maybeSingle by 100ms, types a weight in
  // that window, and asserts the weight survives. If the snapshot-then-write
  // pattern ever comes back (refactor, mistake, etc.), this test fails.
  // See the comment block above writeCache().
  it('preserves a weight typed during the sync await window', async () => {
    const planData = { sets: 3, reps: '10', rest: '60s', notes: '' }

    // Sync resolves in ~100ms (one mocked .maybeSingle())
    const syncPromise = workoutStore.sync()

    // Yield once so sync passes its synchronous prologue (userId await +
    // snapshot capture) and suspends on the first supabase query
    await Promise.resolve()
    await Promise.resolve()

    // Now type a weight — this lands in _cache during sync's await
    workoutStore.saveWeight('Pull-Up', 0, 135, planData)

    // Let sync finish; the merge at the end must read live _cache, not the
    // snapshot, or it'll wipe the value we just typed
    await syncPromise

    const state = workoutStore.getTodayState()
    expect(state.exerciseLogs['Pull-Up']?.weights_lbs?.[0]).toBe(135)
  })
})

describe('workoutStore — ensureTodayWorkout single-flight', () => {

  // Regression for the duplicate-planned-workout race (fixed 2026-06-10).
  // complete() fires persistWorkoutLog() and flushExerciseLogs() concurrently;
  // both resolve today's workouts row via ensureTodayWorkout. Pre-fix, both
  // ran select-then-insert in parallel, saw no existing row, and each
  // inserted one — status landed on one row, sets on the other (production
  // hit this on 2026-05-18 and 2026-06-08). The fix shares one in-flight
  // promise per (date, type); this test asserts exactly one INSERT reaches
  // the workouts table. The DB-side backstop (partial unique index
  // workouts_planned_uniq) is not exercised here.
  it('complete() inserts exactly one workouts row', async () => {
    let insertCount = 0
    const DELAY_MS = 50
    const makeTrackingFluent = (): unknown => {
      const fluent = {
        select: () => fluent,
        eq: () => fluent,
        is: () => fluent,
        order: () => fluent,
        limit: () => fluent,
        in: () => fluent,
        gte: () => fluent,
        lt: () => fluent,
        update: () => fluent,
        upsert: () => fluent,
        delete: () => fluent,
        insert: () => { insertCount++; return fluent },
        // No existing planned row — both racers see null and want to insert.
        maybeSingle: () => new Promise(r => setTimeout(() => r({ data: null, error: null }), DELAY_MS)),
        single: () => new Promise(r => setTimeout(() => r({ data: { id: 'workout-1' }, error: null }), DELAY_MS)),
        then: (onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) =>
          new Promise(r => setTimeout(() => r({ data: null, error: null }), DELAY_MS)).then(onFulfilled, onRejected),
      }
      return fluent
    }
    vi.mocked(supabase.from).mockImplementation(() => makeTrackingFluent() as never)

    const planData = { sets: 3, reps: '10', rest: '60s', notes: '' }
    // Ensure exerciseLogs is non-empty so flushExerciseLogs actually runs
    // (and therefore races persistWorkoutLog into ensureTodayWorkout).
    workoutStore.saveWeight('Pull-Up', 0, 135, planData)
    workoutStore.complete('Strength Training')

    // Both persistence paths are fire-and-forget; give them time to settle
    // (select 50ms → insert → single 50ms, plus follow-up writes).
    await new Promise(r => setTimeout(r, 400))

    expect(insertCount).toBe(1)
  })
})

describe('workoutStore — adopting the imported workout', () => {

  // Regression for 2026-09-27: a ride arrived from Strava before any planned
  // row existed, so ingest (findOrCreateWorkout) recorded it on its own
  // `imported` workout. Mark Complete then inserted a second, empty planned
  // row beside it. ensureTodayWorkout now turns the imported row into the
  // planned one instead. Skip must never do that: it would mark the ride's
  // workout as skipped.
  type Query = { source?: string; id?: string }
  let inserts: unknown[]
  let updates: Array<{ payload: Record<string, unknown>; q: Query }>

  beforeEach(() => {
    inserts = []
    updates = []
    const makeFluent = (): unknown => {
      const q: Query = {}
      const fluent = {
        select: () => fluent,
        eq: (col: string, val: unknown) => {
          if (col === 'source') q.source = String(val)
          if (col === 'id') q.id = String(val)
          return fluent
        },
        is: () => fluent,
        order: () => fluent,
        limit: () => fluent,
        in: () => fluent,
        gte: () => fluent,
        lt: () => fluent,
        upsert: () => fluent,
        delete: () => fluent,
        insert: (payload: unknown) => { inserts.push(payload); return fluent },
        update: (payload: Record<string, unknown>) => { updates.push({ payload, q }); return fluent },
        // No planned row today; ingest's imported row exists.
        maybeSingle: () => Promise.resolve({
          data: q.source === 'imported' ? { id: 'imported-1' } : null,
          error: null,
        }),
        single: () => Promise.resolve({ data: { id: 'new-planned' }, error: null }),
        then: (onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) =>
          Promise.resolve({ data: null, error: null }).then(onFulfilled, onRejected),
      }
      return fluent
    }
    vi.mocked(supabase.from).mockImplementation(() => makeFluent() as never)
  })

  it('complete() adopts the imported workout instead of inserting a twin', async () => {
    workoutStore.complete('Cycling')
    await new Promise(r => setTimeout(r, 50))

    expect(inserts).toHaveLength(0)
    const adopt = updates.find(u => u.payload.source === 'planned')
    expect(adopt?.q.id).toBe('imported-1')
    const status = updates.find(u => u.payload.status === 'completed')
    expect(status?.q.id).toBe('imported-1')
  })

  it('skip() inserts its own planned row and never adopts', async () => {
    workoutStore.skip('sick', 'Cycling')
    await new Promise(r => setTimeout(r, 50))

    expect(inserts).toHaveLength(1)
    expect(updates.some(u => u.payload.source === 'planned')).toBe(false)
    const status = updates.find(u => u.payload.status === 'skipped')
    expect(status?.q.id).toBe('new-planned')
  })
})
