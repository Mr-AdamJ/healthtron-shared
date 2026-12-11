import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { fake, deferred, flush, installLocalStorage, type FakeCall, type FakeResult } from '../test/fakeSupabase'
import type { PlanSelections, PlanGoal, DailyMetricGoal } from '../types/fitnessPlan'

vi.mock('../lib/supabase', async () => (await import('../test/fakeSupabase')).supabaseModule)
// Hoisted so a test can make one read fail (mockRejectedValueOnce).
const strava = vi.hoisted(() => ({
  getStravaStrengthDays: vi.fn(async () => new Set<string>()),
  getStravaHRZoneMinutes: vi.fn(async () => ({ highZoneMinutes: 0, lowZoneMinutes: 0 })),
}))
vi.mock('../lib/strava', () => strava)

// Wednesday, midday UTC — the same calendar date in UTC (CI) and Pacific.
// The current plan week is Mon 2026-09-21 … Sun 2026-09-27.
const NOW = '2026-09-23T19:00:00Z'
const KEY = 'healthtron_fitness_plan'

const SELECTIONS: PlanSelections = {
  metrics: [{ id: 'm1', name: 'Sleep Score', value: '', unit: '', progress: 0, color: '', hasTarget: true }],
  behaviors: [{ id: 'b1', name: 'No screens after 10' }],
  activities: [{ id: 'a1', name: 'Any Strength Training', trackDays: true }],
}

function plan(weekStart: string, weekEnd: string, overrides: Record<string, unknown> = {}) {
  return {
    selections: SELECTIONS, targets: { m1: 80 },
    weekStart, weekEnd, weekNumber: 5, status: 'active', history: [],
    ...overrides,
  }
}

function dbRow(weekStart: string, weekEnd: string, status: string, overrides: Record<string, unknown> = {}) {
  return {
    user_id: 'user-1', week_start: weekStart, week_end: weekEnd, week_number: 5,
    selected_metrics: SELECTIONS.metrics, selected_behaviors: SELECTIONS.behaviors,
    selected_activities: SELECTIONS.activities, targets: { m1: 80 },
    status, goals_snapshot: null,
    ...overrides,
  }
}

async function loadModule() {
  vi.resetModules()
  return await import('./fitnessPlanStore')
}

const plansQuery = (c: FakeCall, status?: string) =>
  c.table === 'fitness_plans' && c.op === 'select' && (status === undefined || c.filters['eq:status'] === status)

beforeEach(() => {
  installLocalStorage()
  fake.reset()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(NOW))
})

afterEach(() => {
  vi.useRealTimers()
})

describe('fitnessPlanStore.sync — edits made while sync is reading', () => {
  it('keeps a target changed during sync instead of the older server copy', async () => {
    localStorage.setItem(KEY, JSON.stringify(plan('2026-09-21', '2026-09-27')))
    const { fitnessPlanStore } = await loadModule()
    const gate = deferred<FakeResult>()
    fake.respond(c => plansQuery(c, 'active') ? gate.promise : plansQuery(c) ? { data: [], error: null } : undefined)

    const syncing = fitnessPlanStore.sync()
    await flush()
    fitnessPlanStore.updateTargets({ m1: 90 })
    gate.resolve({ data: [dbRow('2026-09-21', '2026-09-27', 'active')], error: null })
    await syncing

    expect(fitnessPlanStore.getTargets().m1).toBe(90)
  })

  it('takes the server plan when nothing changed locally', async () => {
    localStorage.setItem(KEY, JSON.stringify(plan('2026-09-21', '2026-09-27')))
    const { fitnessPlanStore } = await loadModule()
    fake.respond(c => plansQuery(c, 'active')
      ? { data: [dbRow('2026-09-21', '2026-09-27', 'active', { targets: { m1: 85 } })], error: null }
      : plansQuery(c) ? { data: [], error: null } : undefined)

    await fitnessPlanStore.sync()

    expect(fitnessPlanStore.getTargets().m1).toBe(85)
  })
})

describe('fitnessPlanStore.sync — from the app-open bootstrap', () => {
  it('takes the plan from it without reading the table', async () => {
    localStorage.setItem(KEY, JSON.stringify(plan('2026-09-21', '2026-09-27')))
    const { fitnessPlanStore } = await loadModule()
    await fitnessPlanStore.sync(Promise.resolve({
      active: [dbRow('2026-09-21', '2026-09-27', 'active', { targets: { m1: 85 } })],
      completed: [dbRow('2026-09-14', '2026-09-20', 'completed', { week_number: 4 }), dbRow('2026-09-07', '2026-09-13', 'completed', { week_number: 3 })],
    }))

    expect(fake.calls.filter(c => plansQuery(c))).toEqual([])
    expect(fitnessPlanStore.getTargets().m1).toBe(85)
    // Fetched newest first; history is oldest first.
    expect(fitnessPlanStore.getPlan()?.history.map(h => h.weekNumber)).toEqual([3, 4])
  })

  it('keeps a target changed while the bootstrap is out', async () => {
    localStorage.setItem(KEY, JSON.stringify(plan('2026-09-21', '2026-09-27')))
    const { fitnessPlanStore } = await loadModule()
    const gate = deferred<{ active: unknown[]; completed: unknown[] }>()
    const syncing = fitnessPlanStore.sync(gate.promise)
    fitnessPlanStore.updateTargets({ m1: 90 })
    gate.resolve({ active: [dbRow('2026-09-21', '2026-09-27', 'active')], completed: [] })
    await syncing
    expect(fitnessPlanStore.getTargets().m1).toBe(90)
  })

  it('reads the table itself when the bootstrap failed', async () => {
    localStorage.setItem(KEY, JSON.stringify(plan('2026-09-21', '2026-09-27')))
    const { fitnessPlanStore } = await loadModule()
    fake.respond(c => plansQuery(c) ? { data: [], error: null } : undefined)
    await fitnessPlanStore.sync(Promise.resolve(undefined))
    expect(fake.calls.filter(c => plansQuery(c))).toHaveLength(2)
  })
})

describe('fitnessPlanStore.loadFullHistory', () => {
  it('does not overwrite a week rolled while history was loading', async () => {
    localStorage.setItem(KEY, JSON.stringify(plan('2026-09-14', '2026-09-20')))
    const { fitnessPlanStore } = await loadModule()
    const gate = deferred<FakeResult>()
    fake.respond(c => plansQuery(c, 'completed') ? gate.promise : undefined)

    const loading = fitnessPlanStore.loadFullHistory()
    await flush()
    fitnessPlanStore.rollToNextWeek([], 0)
    gate.resolve({ data: [], error: null }) // read before the roll landed
    await loading

    const after = fitnessPlanStore.getPlan()!
    expect(after.weekStart).toBe('2026-09-21')
    expect(after.history.map(h => h.weekNumber)).toEqual([5])
  })
})

describe('fitnessPlanStore.autoRollIfStale', () => {
  // Regression for the blank-history bug found 2026-05-26: the roll wrote
  // goals_snapshot [] (read as "done, nothing happened") and jumped straight
  // to the current week, so skipped weeks never got a row at all.
  it('bridges every skipped week and leaves their goals for backfill', async () => {
    localStorage.setItem(KEY, JSON.stringify(plan('2026-08-31', '2026-09-06')))
    const { fitnessPlanStore } = await loadModule()

    expect(fitnessPlanStore.autoRollIfStale()).toBe(true)
    await flush()

    const after = fitnessPlanStore.getPlan()!
    expect(after.weekStart).toBe('2026-09-21')
    expect(after.weekEnd).toBe('2026-09-27')
    expect(after.weekNumber).toBe(8)
    expect(after.history.map(h => h.weekNumber)).toEqual([5, 6, 7])

    // The rolled-from week is completed without a snapshot (null, not []).
    const [complete] = fake.callsTo('fitness_plans', 'update')
    expect(complete.filters['eq:week_start']).toBe('2026-08-31')
    expect(complete.values).toEqual({ status: 'completed' })

    // Skipped weeks get completed rows that never overwrite an existing one.
    const upserts = fake.callsTo('fitness_plans', 'upsert')
    const bridged = upserts.filter(c => (c.values as { status: string }).status === 'completed')
    expect(bridged.map(c => (c.values as { week_start: string }).week_start)).toEqual(['2026-09-07', '2026-09-14'])
    for (const c of bridged) expect(c.options).toMatchObject({ ignoreDuplicates: true })

    // The new active week is saved without touching goals_snapshot.
    const active = upserts.find(c => (c.values as { status: string }).status === 'active')!
    expect((active.values as { week_start: string }).week_start).toBe('2026-09-21')
    expect(active.values).not.toHaveProperty('goals_snapshot')
  })

  it('does nothing within a day of the week ending', async () => {
    vi.setSystemTime(new Date('2026-09-21T19:00:00Z')) // Monday after a Sun 09-20 week end
    localStorage.setItem(KEY, JSON.stringify(plan('2026-09-14', '2026-09-20')))
    const { fitnessPlanStore } = await loadModule()

    expect(fitnessPlanStore.autoRollIfStale()).toBe(false)
    expect(fake.calls).toHaveLength(0)
  })
})

describe('fitnessPlanStore — week completion', () => {
  it('saves the goals captured at a manual roll as the week snapshot', async () => {
    localStorage.setItem(KEY, JSON.stringify(plan('2026-09-21', '2026-09-27')))
    const { fitnessPlanStore } = await loadModule()
    const goals: PlanGoal[] = [{
      id: 'b1', type: 'habit', title: 'No screens after 10', daysTarget: 5, daysMet: 3, daily: [],
    }]

    fitnessPlanStore.rollToNextWeek(goals, 60)
    await flush()

    const [complete] = fake.callsTo('fitness_plans', 'update')
    expect(complete.values).toEqual({ status: 'completed', goals_snapshot: goals })
  })

  it('rebuilds a missing snapshot from stored Eight Sleep data', async () => {
    localStorage.setItem(KEY, JSON.stringify(plan('2026-09-21', '2026-09-27')))
    const { fitnessPlanStore } = await loadModule()
    const completed = dbRow('2026-09-14', '2026-09-20', 'completed')
    fake.respond(c => {
      if (plansQuery(c)) return { data: [completed], error: null }
      if (c.table === 'eight_sleep_nights') {
        return { data: [{ day: '2026-09-15', score: 86 }, { day: '2026-09-16', score: 71 }], error: null }
      }
      return undefined
    })

    await fitnessPlanStore.backfillHistoricalGoals()

    const [update] = fake.callsTo('fitness_plans', 'update')
    expect(update.filters['eq:week_start']).toBe('2026-09-14')
    const sleep = (update.values as { goals_snapshot: PlanGoal[] }).goals_snapshot
      .find(g => g.id === 'm1') as DailyMetricGoal
    expect(sleep.daily.slice(0, 3)).toEqual([
      { day: 'Mon', value: null, met: null },
      { day: 'Tue', value: 86, met: true },
      { day: 'Wed', value: 71, met: false },
    ])
    expect(sleep.daysMet).toBe(1)
  })
})

describe('fitnessPlanStore.backfillHistoricalGoals — one read', () => {
  it('reads the weeks once and caches every completed week as history', async () => {
    localStorage.setItem(KEY, JSON.stringify(plan('2026-09-21', '2026-09-27')))
    const { fitnessPlanStore } = await loadModule()
    const snap: PlanGoal[] = []
    const weeks = [
      dbRow('2026-09-07', '2026-09-13', 'completed', { week_number: 3, goals_snapshot: snap }),
      dbRow('2026-09-14', '2026-09-20', 'completed', { week_number: 4 }),
      dbRow('2026-09-21', '2026-09-27', 'active'),
    ]
    fake.respond(c => plansQuery(c) ? { data: weeks, error: null } : undefined)

    await fitnessPlanStore.backfillHistoricalGoals()

    expect(fake.callsTo('fitness_plans', 'select')).toHaveLength(1)
    expect(fitnessPlanStore.getPlan()!.history.map(h => h.weekNumber)).toEqual([3, 4])
  })

  it('does not overwrite a week rolled while it was working', async () => {
    localStorage.setItem(KEY, JSON.stringify(plan('2026-09-14', '2026-09-20')))
    const { fitnessPlanStore } = await loadModule()
    const gate = deferred<FakeResult>()
    fake.respond(c => plansQuery(c) ? gate.promise : undefined)

    const running = fitnessPlanStore.backfillHistoricalGoals()
    await flush()
    fitnessPlanStore.rollToNextWeek([], 0)
    gate.resolve({ data: [], error: null }) // read before the roll landed
    await running

    const after = fitnessPlanStore.getPlan()!
    expect(after.weekStart).toBe('2026-09-21')
    expect(after.history.map(h => h.weekNumber)).toEqual([5])
  })
})

describe('fitnessPlanStore — Roll / Adjust without a complete read of the week', () => {
  // The week of 2026-09-21 was rolled on the Monday after it ended. The
  // Fitness Plan screen had loaded the NEW week's data, so the snapshot was
  // built from dates outside the week and saved blank — permanently, since
  // backfill only fills a missing snapshot. Now a roll without a complete
  // read of the ending week saves none, and backfill builds it instead.
  it('saves no snapshot, and backfill then builds it from the stored data', async () => {
    localStorage.setItem(KEY, JSON.stringify(plan('2026-09-14', '2026-09-20')))
    const { fitnessPlanStore, weekSnapshotGoals } = await loadModule()

    const goals = weekSnapshotGoals(SELECTIONS, { m1: 80 }, 5, '2026-09-14', null)
    expect(goals).toEqual([])
    fitnessPlanStore.rollToNextWeek(goals, 0)
    await flush()

    const [complete] = fake.callsTo('fitness_plans', 'update')
    expect(complete.filters['eq:week_start']).toBe('2026-09-14')
    expect(complete.values).toEqual({ status: 'completed' })

    fake.calls.length = 0
    fake.respond(c => {
      if (plansQuery(c)) return { data: [dbRow('2026-09-14', '2026-09-20', 'completed')], error: null }
      if (c.table === 'eight_sleep_nights') return { data: [{ day: '2026-09-15', score: 86 }], error: null }
      return undefined
    })
    await fitnessPlanStore.backfillHistoricalGoals()

    const [filled] = fake.callsTo('fitness_plans', 'update')
    const sleep = (filled.values as { goals_snapshot: PlanGoal[] }).goals_snapshot
      .find(g => g.id === 'm1') as DailyMetricGoal
    expect(sleep.daily[1]).toEqual({ day: 'Tue', value: 86, met: true })
  })

  it('builds the snapshot from a complete read of that week', async () => {
    const { weekSnapshotGoals } = await loadModule()
    const data = {
      sleepScores: { '2026-09-15': 86 },
      strengthDays: new Set(['2026-09-16']),
      hrZoneMinutes: { highZoneMinutes: 12, lowZoneMinutes: 40 },
    }

    const goals = weekSnapshotGoals(SELECTIONS, { m1: 80 }, 5, '2026-09-14', data)

    const sleep = goals.find(g => g.id === 'm1') as DailyMetricGoal
    expect(sleep.daily[1]).toEqual({ day: 'Tue', value: 86, met: true })
    const strength = goals.find(g => g.id === 'a1') as { daysMet: number }
    expect(strength.daysMet).toBe(1)
  })
})

describe('fitnessPlanStore.backfillHistoricalGoals — failed reads', () => {
  // A snapshot is permanent once written, so one built while the sleep read
  // failed would show the week's sleep goal as blank forever.
  it('leaves the week for the next run when the sleep read fails', async () => {
    localStorage.setItem(KEY, JSON.stringify(plan('2026-09-21', '2026-09-27')))
    const { fitnessPlanStore } = await loadModule()
    fake.respond(c => {
      if (plansQuery(c)) return { data: [dbRow('2026-09-14', '2026-09-20', 'completed')], error: null }
      if (c.table === 'eight_sleep_nights') return { data: null, error: { message: 'network down' } }
      return undefined
    })

    await fitnessPlanStore.backfillHistoricalGoals()

    expect(fake.callsTo('fitness_plans', 'update')).toHaveLength(0)
  })

  it('leaves the week for the next run when the strength read fails', async () => {
    localStorage.setItem(KEY, JSON.stringify(plan('2026-09-21', '2026-09-27')))
    const { fitnessPlanStore } = await loadModule()
    strava.getStravaStrengthDays.mockRejectedValueOnce(new Error('network down'))
    fake.respond(c => {
      if (plansQuery(c)) return { data: [dbRow('2026-09-14', '2026-09-20', 'completed')], error: null }
      if (c.table === 'eight_sleep_nights') return { data: [], error: null }
      return undefined
    })

    await fitnessPlanStore.backfillHistoricalGoals()

    expect(fake.callsTo('fitness_plans', 'update')).toHaveLength(0)
  })
})

describe('generateGoals', () => {
  // Backfilled snapshots are permanent, so a goal with no data source must
  // show as untracked rather than simulated (fabricated values were removed
  // 2026-06-10).
  it('never invents values for goals without a data source', async () => {
    const { generateGoals } = await loadModule()
    const goals = generateGoals(
      { ...SELECTIONS, activities: [{ id: 'a2', name: 'Yoga' }] },
      7, 42, {}, undefined, '2026-09-14',
    )

    const sleep = goals.find(g => g.id === 'm1') as DailyMetricGoal
    expect(sleep.daily.every(d => d.value === null && d.met === null)).toBe(true)
    expect(goals.find(g => g.id === 'b1')).toMatchObject({ daysMet: 0 })
    expect(goals.find(g => g.id === 'a2')).toMatchObject({ currentMinutes: 0 })
  })
})

describe('calcProgress', () => {
  const sleep = (daysMet: number, daysTarget = 7): PlanGoal =>
    ({ id: 'm1', type: 'daily_metric', title: 'Sleep', target: 80, daysTarget, daysMet, daily: [], description: '' })
  const zones = (currentMinutes: number, targetMinutes = 10): PlanGoal =>
    ({ id: 'b1', type: 'cumulative', title: 'HR 4-5', targetValue: '', targetMinutes, currentValue: '', currentMinutes, activities: [], description: '' })
  const strength = (daysMet: number, daysTarget = 3): PlanGoal =>
    ({ id: 'a1', type: 'activity_days', title: 'Strength', daysTarget, daysMet, daily: [], description: '' })

  // Regression for the week of 2026-09-21: pooling raw units let 14 surplus
  // HR-zone minutes pay for a missed night and two missed sessions → 100%.
  it('averages each goal on its own: overachieving one cannot cover another', async () => {
    const { calcProgress } = await loadModule()
    expect(calcProgress([sleep(6), zones(24), strength(1)])).toBe(73)
  })

  it('is 100 only when every goal is met', async () => {
    const { calcProgress } = await loadModule()
    expect(calcProgress([sleep(7), zones(24), strength(3)])).toBe(100)
    // 99 met goals and one at 90% average 99.9% — rounds to 100 — but one
    // goal is unfinished.
    const almost = [...Array.from({ length: 99 }, () => zones(10)), zones(9)]
    expect(calcProgress(almost)).toBe(99)
  })

  it('adapts to however many goals the plan has — each counts 1/N', async () => {
    const { calcProgress } = await loadModule()
    expect(calcProgress([strength(1)])).toBe(33)                          // one goal
    expect(calcProgress([sleep(7), strength(1)])).toBe(67)                // two: (1 + 1/3) / 2
    expect(calcProgress([                                                 // five
      sleep(6), zones(24), strength(1), zones(5), sleep(7),
    ])).toBe(74)                                                          // (6/7 + 1 + 1/3 + 1/2 + 1) / 5
  })

  it('weighs goals equally whatever their units', async () => {
    const { calcProgress } = await loadModule()
    // Half the minutes goal and none of a 1-day goal → 25, not 60/121.
    expect(calcProgress([zones(60, 120), strength(0, 1)])).toBe(25)
  })

  it('ignores goals without a target, and is 0 with nothing to measure', async () => {
    const { calcProgress } = await loadModule()
    expect(calcProgress([sleep(3, 6), strength(0, 0)])).toBe(50)
    expect(calcProgress([strength(0, 0)])).toBe(0)
    expect(calcProgress([])).toBe(0)
  })
})
