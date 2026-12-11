import { describe, it, expect, vi, beforeEach } from 'vitest'

// syncHevy's one-at-a-time rule, against a stubbed functions.invoke that the
// test resolves by hand.
const invoke = vi.fn()
vi.mock('./supabase', () => ({
  supabase: { functions: { invoke: (...a: unknown[]) => invoke(...a) } },
  getUserId: vi.fn(),
  ensureFreshSession: vi.fn(async () => {}),
}))

const result = (o: Record<string, unknown> = {}) => ({
  since: '', events: 0, inserted: 0, updated: 0, linked: 0, deleted: 0, skipped: 0, unchanged: 0,
  routines: 3, measurements: null, more: false, errors: [], ...o,
})

function gate() {
  let resolve!: (v: unknown) => void
  const promise = new Promise(r => { resolve = r })
  return { promise, resolve }
}

beforeEach(() => {
  invoke.mockReset()
  vi.resetModules()
})

describe('syncHevy', () => {
  it('Sync now during the app-open sync waits for it, then runs a full sync', async () => {
    const { syncHevy } = await import('./hevy')
    const plain = gate()
    invoke.mockImplementationOnce(() => plain.promise)
    invoke.mockImplementationOnce(async () => ({ data: result({ measurements: 1 }), error: null }))

    const appOpen = syncHevy()
    const syncNow = syncHevy({ full: true })
    await Promise.resolve()
    expect(invoke).toHaveBeenCalledTimes(1)

    plain.resolve({ data: result(), error: null })
    await expect(appOpen).resolves.toMatchObject({ measurements: null })
    await expect(syncNow).resolves.toMatchObject({ measurements: 1 })
    expect(invoke.mock.calls.map(c => (c[1] as { body: unknown }).body)).toEqual([{}, { full: true }])
  })

  it('Sync now still reports its own failure', async () => {
    const { syncHevy } = await import('./hevy')
    const plain = gate()
    invoke.mockImplementationOnce(() => plain.promise)
    invoke.mockImplementationOnce(async () => ({ data: null, error: { message: 'bad_key' } }))

    syncHevy()
    const syncNow = syncHevy({ full: true })
    plain.resolve({ data: null, error: { message: 'offline' } })
    await expect(syncNow).rejects.toThrow('bad_key')
  })

  it('a plain sync during a full one joins it; two plain ones share one request', async () => {
    const { syncHevy } = await import('./hevy')
    const full = gate()
    invoke.mockImplementationOnce(() => full.promise)

    const a = syncHevy({ full: true })
    const b = syncHevy()
    const c = syncHevy({ full: true })
    full.resolve({ data: result({ measurements: 2 }), error: null })
    await expect(Promise.all([a, b, c])).resolves.toEqual([
      expect.objectContaining({ measurements: 2 }), expect.objectContaining({ measurements: 2 }), expect.objectContaining({ measurements: 2 }),
    ])
    expect(invoke).toHaveBeenCalledTimes(1)
  })
})
