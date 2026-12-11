import { describe, it, expect, beforeEach, vi } from 'vitest'

const rpc = vi.hoisted(() => ({
  result: { data: null as unknown, error: null as { message: string } | null },
  calls: [] as { fn: string; args: Record<string, unknown> }[],
}))
vi.mock('./supabase', () => ({
  supabase: {
    rpc: (fn: string, args: Record<string, unknown>) => {
      rpc.calls.push({ fn, args })
      const q = {
        abortSignal: () => q,
        then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(rpc.result).then(ok, bad),
      }
      return q
    },
  },
}))

import { startBootstrap, readVia, TAKE_WINDOW_MS, type BootstrapArgs } from './bootstrap'

const ARGS: BootstrapArgs = {
  day: '2026-10-10', weekStart: '2026-10-05', weekEnd: '2026-10-11',
  stravaKinds: ['sync_ok'], eightSleepKinds: ['sync_ok'],
}
const DATA = { day: '2026-10-10', meals: [{ id: 'm1' }], night: null }

beforeEach(() => {
  rpc.calls = []
  rpc.result = { data: DATA, error: null }
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

describe('startBootstrap', () => {
  it('asks once, with the day, the plan week and the alert kinds', async () => {
    const b = startBootstrap(ARGS)
    await b.data
    expect(rpc.calls).toEqual([{ fn: 'app_bootstrap', args: {
      p_day: '2026-10-10', p_week_start: '2026-10-05', p_week_end: '2026-10-11',
      p_strava_kinds: ['sync_ok'], p_eight_sleep_kinds: ['sync_ok'],
    } }])
    expect(b.weekKey).toBe('2026-10-05_2026-10-11')
  })

  it('sends no week without a plan', async () => {
    const b = startBootstrap({ ...ARGS, weekStart: null, weekEnd: null })
    await b.data
    expect(rpc.calls[0].args).toMatchObject({ p_week_start: null, p_week_end: null })
    expect(b.weekKey).toBeNull()
  })

  it('hands a slice out, null slices included', async () => {
    const b = startBootstrap(ARGS)
    expect(await b.slice('meals')).toEqual([{ id: 'm1' }])
    expect(await b.slice('night')).toBeNull()
  })

  it('resolves every slice undefined when the call fails', async () => {
    rpc.result = { data: null, error: { message: 'timeout' } }
    const b = startBootstrap(ARGS)
    expect(await b.data).toBeNull()
    expect(await b.slice('meals')).toBeUndefined()
    expect(await b.slice('night')).toBeUndefined()
  })

  it('treats an answer for another day as a failure', async () => {
    rpc.result = { data: { ...DATA, day: '2026-10-09' }, error: null }
    expect(await startBootstrap(ARGS).data).toBeNull()
  })
})

describe('Bootstrap.take', () => {
  it('serves a view its first request and repeats of it, nothing else', async () => {
    const b = startBootstrap(ARGS)
    expect(await b.take('meals', '2026-10-10|0')).toEqual([{ id: 'm1' }])
    expect(await b.take('meals', '2026-10-10|0')).toEqual([{ id: 'm1' }]) // StrictMode re-run
    expect(b.take('meals', '2026-10-10|1')).toBeUndefined() // a re-read after a save
    expect(await b.take('night', '2026-10-10|0')).toBeNull() // each view on its own
  })

  it('stops serving once the window has passed', () => {
    let now = 1_000
    const b = startBootstrap(ARGS, () => now)
    now += TAKE_WINDOW_MS + 1
    expect(b.take('meals', '2026-10-10|0')).toBeUndefined()
  })
})

describe('readVia', () => {
  it('reads for itself without a bootstrap, or past one that failed', async () => {
    const read = vi.fn(async () => [{ kind: 'backup_ok', created_at: 'x' }])
    expect(await readVia(null, 'backup_events', '', read)).toHaveLength(1)
    rpc.result = { data: null, error: { message: 'down' } }
    expect(await readVia(startBootstrap(ARGS), 'backup_events', '', read)).toHaveLength(1)
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('reads nothing when the bootstrap delivered, even an empty or null slice', async () => {
    rpc.result = { data: { ...DATA, backup_events: [], latest_night: null }, error: null }
    const b = startBootstrap(ARGS)
    const read = vi.fn(async () => { throw new Error('should not read') })
    expect(await readVia(b, 'backup_events', '', read)).toEqual([])
    expect(await readVia(b, 'latest_night', '', read)).toBeNull()
    expect(read).not.toHaveBeenCalled()
  })
})
