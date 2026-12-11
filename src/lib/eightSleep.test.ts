import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { fake, installLocalStorage } from '../test/fakeSupabase'

vi.mock('./supabase', async () => (await import('../test/fakeSupabase')).supabaseModule)

// syncEightSleepRecent keeps module state (an in-flight promise and a
// once-a-minute throttle), so each test loads a fresh copy.
async function load() {
  vi.resetModules()
  return import('./eightSleep')
}

const DAY = '2026-05-21'
const NOW = new Date('2026-05-21T20:30:00Z')            // 1:30 PM PDT
const HOURS_AGO = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString()

// Today's stored night, as the app-open check reads it. The morning sync
// stored 80; Eight Sleep raised it to 84 later that day.
const night = (score: number, syncedAt: string) => ({ score, quality_score: 78, routine_score: 70, synced_at: syncedAt })

let stored: Record<string, unknown> | null
let pulled: Record<string, unknown> | null
let invoke: ReturnType<typeof vi.fn>
const realInvoke = fake.client.functions.invoke

beforeEach(() => {
  installLocalStorage()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  fake.reset()
  fake.respond(c => (c.table === 'eight_sleep_nights' && c.filters['eq:day'] === DAY
    ? { data: stored, error: null } : undefined))
  // The edge function upserts what Eight Sleep has now.
  invoke = vi.fn(async () => { stored = pulled; return { data: { status: 'ok' }, error: null } })
  fake.client.functions.invoke = invoke as typeof fake.client.functions.invoke
})
afterEach(() => {
  vi.useRealTimers()
  fake.client.functions.invoke = realInvoke
})

describe('syncEightSleepRecent', () => {
  it('pulls last night when it isn\'t stored yet', async () => {
    stored = null
    pulled = night(80, NOW.toISOString())
    const { syncEightSleepRecent } = await load()
    expect(await syncEightSleepRecent()).toBe(true)
    expect(invoke).toHaveBeenCalledWith('sync-eight-sleep', { body: { days: 2 } })
  })

  it('leaves a copy under an hour old alone', async () => {
    stored = night(80, HOURS_AGO(0.5))
    const { syncEightSleepRecent } = await load()
    expect(await syncEightSleepRecent()).toBe(false)
    expect(invoke).not.toHaveBeenCalled()
  })

  it('re-pulls an hour-old copy while Recovery shows, and reports the revision', async () => {
    stored = night(80, HOURS_AGO(4))
    pulled = night(84, NOW.toISOString())
    const { syncEightSleepRecent } = await load()
    expect(await syncEightSleepRecent()).toBe(true)
    expect(invoke).toHaveBeenCalledOnce()
  })

  it('re-pulls but reports nothing when Eight Sleep has no change', async () => {
    stored = night(80, HOURS_AGO(4))
    pulled = night(80, NOW.toISOString())
    const { syncEightSleepRecent } = await load()
    expect(await syncEightSleepRecent()).toBe(false)
    expect(invoke).toHaveBeenCalledOnce()
  })

  it('re-pulls a night still flagged incomplete after 10 minutes, and reports it clearing', async () => {
    stored = { ...night(84, HOURS_AGO(0.2)), incomplete: true }    // 12 min old
    pulled = { ...night(84, NOW.toISOString()), incomplete: false }
    const { syncEightSleepRecent } = await load()
    expect(await syncEightSleepRecent()).toBe(true)
    expect(invoke).toHaveBeenCalledOnce()
  })

  it('leaves an incomplete copy under 10 minutes old alone', async () => {
    stored = { ...night(84, HOURS_AGO(0.1)), incomplete: true }    // 6 min old
    const { syncEightSleepRecent } = await load()
    expect(await syncEightSleepRecent()).toBe(false)
    expect(invoke).not.toHaveBeenCalled()
  })

  it('checks the night the bootstrap read instead of reading it again', async () => {
    const { syncEightSleepRecent } = await load()
    expect(await syncEightSleepRecent(Promise.resolve({ day: DAY, raw: {}, ...night(80, HOURS_AGO(0.5)) }))).toBe(false)
    expect(fake.calls).toEqual([])
    expect(invoke).not.toHaveBeenCalled()
  })

  it('pulls when the bootstrap found no night, and compares against nothing', async () => {
    pulled = night(80, NOW.toISOString())
    const { syncEightSleepRecent } = await load()
    expect(await syncEightSleepRecent(Promise.resolve(null))).toBe(true)
    expect(invoke).toHaveBeenCalledOnce()
  })

  it('reports no change when the re-pull matches the bootstrap\'s copy', async () => {
    // A re-read returns every checked column, in select order; the
    // bootstrap's row has more columns, in another order. Only the checked
    // ones count.
    const checked = (score: number, syncedAt: string) => ({
      score, quality_score: 78, routine_score: 70, sleep_duration_s: 27000, deep_s: 5400, rem_s: 6300,
      light_s: 15300, hr: 58, hrv: 45, respiratory_rate: 14.2, presence_start: '2026-05-21T06:00:00+00:00',
      presence_end: '2026-05-21T13:30:00+00:00', sleep_start: '2026-05-21T06:10:00+00:00',
      sleep_end: '2026-05-21T13:20:00+00:00', incomplete: false, synced_at: syncedAt,
    })
    const { score, ...rest } = checked(80, HOURS_AGO(4))
    const boot = { day: DAY, raw: { sessions: [] }, hr_baseline: 55, ...rest, score }
    pulled = checked(80, NOW.toISOString())
    const { syncEightSleepRecent } = await load()
    expect(await syncEightSleepRecent(Promise.resolve(boot))).toBe(false)
    expect(invoke).toHaveBeenCalledOnce()

    pulled = checked(84, NOW.toISOString())
    vi.setSystemTime(new Date(NOW.getTime() + 61_000)) // past the once-a-minute throttle
    expect(await syncEightSleepRecent(Promise.resolve(boot))).toBe(true)
  })

  it('doesn\'t call Eight Sleep when the stored night can\'t be read', async () => {
    fake.respond(() => ({ data: null, error: { message: 'network down' } }))
    const { syncEightSleepRecent } = await load()
    expect(await syncEightSleepRecent()).toBe(false)
    expect(invoke).not.toHaveBeenCalled()
  })
})

describe('catchUpEightSleep', () => {
  it('asks sync-eight-sleep for a routine window and reports nights stored', async () => {
    invoke.mockResolvedValueOnce({ data: { status: 'ok', nights: 6 }, error: null })
    const { catchUpEightSleep } = await load()
    await expect(catchUpEightSleep()).resolves.toBe(6)
    expect(invoke).toHaveBeenCalledWith('sync-eight-sleep', { body: { days: 2 } })
  })

  it('returns null instead of throwing when the sync fails', async () => {
    invoke.mockResolvedValueOnce({ data: { status: 'reconnect_required' }, error: null })
    const { catchUpEightSleep } = await load()
    await expect(catchUpEightSleep()).resolves.toBeNull()
    invoke.mockRejectedValueOnce(new Error('offline'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(catchUpEightSleep()).resolves.toBeNull()
    warn.mockRestore()
  })
})
