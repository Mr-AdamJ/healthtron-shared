// The promise under test: switching accounts never loses a value, and never
// shows one account's data to another — including when the app is killed
// between any two storage operations, or storage is nearly full.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

/** localStorage that can be full, and can die after N more writes (the app
 *  being killed: nothing after that point reaches the disk). */
function device() {
  const disk = new Map<string, string>()
  const limits = { capacity: Infinity, writesLeft: Infinity }
  const used = () => [...disk].reduce((n, [k, v]) => n + k.length + v.length, 0)
  const spend = () => {
    if (limits.writesLeft <= 0) throw new Error('killed')
    limits.writesLeft--
  }
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => disk.get(k) ?? null,
    setItem: (k: string, v: string) => {
      spend()
      const old = disk.has(k) ? k.length + disk.get(k)!.length : 0
      if (used() - old + k.length + v.length > limits.capacity) throw new Error('QuotaExceededError')
      disk.set(k, v)
    },
    removeItem: (k: string) => { spend(); disk.delete(k) },
    key: (i: number) => [...disk.keys()][i] ?? null,
    get length() { return disk.size },
  })
  return { disk, limits, used }
}

/** A fresh page load: module memory gone, then main.tsx's first step. */
async function loadPage() {
  vi.resetModules()
  const page = await import('./accountData')
  page.finishAccountSwitch()
  return page
}

/** Sign in, following the reload. Returns where it ended up. */
async function signIn(user: string) {
  const first = await loadPage()
  const r = first.checkAccount(user)
  return r === 'switch' ? (await loadPage()).checkAccount(user) : r
}

const ALEX: Record<string, string> = {
  healthtron_workout_today: 'unsaved sets'.repeat(20),
  healthtron_workout_rescue: 'yesterday, unsaved',
  healthtron_journal: 'journal'.repeat(50),
  healthtron_workout_plan: 'plan',
  healthtron_recent_foods: 'only on this device',
  morning_journal_setup: 'ticks',
  some_future_key: 'also kept',
}
const FRIEND: Record<string, string> = { healthtron_journal: 'friend journal', healthtron_workout_today: 'friend sets' }

let d: ReturnType<typeof device>
const live = () => Object.fromEntries([...d.disk].filter(([k]) => !k.startsWith('sb-') && !k.startsWith('account_')))
const fill = (data: Record<string, string>) => { for (const [k, v] of Object.entries(data)) d.disk.set(k, v) }

beforeEach(() => {
  d = device()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { vi.restoreAllMocks() })

describe('account switching', () => {
  it('claims existing data for the user already signed in, and changes none of it', async () => {
    fill(ALEX)
    expect(await signIn('alex')).toBe('ok')
    expect(live()).toEqual(ALEX)
  })

  it('touches nothing when the same user signs in again', async () => {
    fill(ALEX)
    await signIn('alex')
    const before = new Map(d.disk)
    expect(await signIn('alex')).toBe('ok')
    expect(d.disk).toEqual(before)
  })

  it('gives the other account an empty device, and each one everything back', async () => {
    fill(ALEX)
    d.disk.set('sb-ref-auth-token', 'session')
    await signIn('alex')
    expect(await signIn('friend')).toBe('ok')
    expect(live()).toEqual({})
    expect(d.disk.get('sb-ref-auth-token')).toBe('session')
    fill(FRIEND)
    expect(await signIn('alex')).toBe('ok')
    expect(live()).toEqual(ALEX)
    expect(await signIn('friend')).toBe('ok')
    expect(live()).toEqual(FRIEND)
  })

  it('includes what the closing page writes after the switch began', async () => {
    const page = await loadPage()
    page.checkAccount('alex')
    expect(page.checkAccount('friend')).toBe('switch')
    d.disk.set('healthtron_workout_today', 'last keystroke')
    await signIn('friend')
    expect(live()).toEqual({})
    await signIn('alex')
    expect(live()).toEqual({ healthtron_workout_today: 'last keystroke' })
  })

  it('refuses saves from a page whose data belongs to someone else', async () => {
    const page = await loadPage()
    page.checkAccount('alex')
    expect(page.isPageAccount('alex')).toBe(true)
    expect(page.isPageAccount('friend')).toBe(false)
    page.checkAccount('friend')
    expect(page.isPageAccount('friend')).toBe(false)
    // A fresh page goes by the owner on disk until its first session.
    expect((await import('./accountData')).isPageAccount('alex')).toBe(true)
  })

  it('a second tab left behind only reloads: the data is already in place', async () => {
    fill(ALEX)
    await signIn('alex')
    await signIn('friend')
    const behind = await loadPage()
    behind.checkAccount('friend')
    await signIn('alex')
    expect(behind.checkAccount('alex')).toBe('switch')
    expect(await signIn('alex')).toBe('ok')
    expect(live()).toEqual(ALEX)
  })

  it('loses nothing when the app is killed at any point, either way round', async () => {
    for (const [from, to, fromData, toData] of [
      ['alex', 'friend', ALEX, FRIEND], ['friend', 'alex', FRIEND, ALEX],
    ] as const) {
      let finished = false
      for (let n = 0; !finished; n++) {
        d = device()
        fill(toData)
        await signIn(to)
        await signIn(from)
        fill(fromData)

        const page = await loadPage()
        d.limits.writesLeft = n
        if (page.checkAccount(to) === 'switch') await loadPage()
        finished = d.limits.writesLeft > 0
        if (finished) expect(n).toBeGreaterThan(15)
        d.limits.writesLeft = Infinity

        // Whoever opens the app next finds their own data, complete.
        const disk = new Map(d.disk)
        expect(await signIn(to), `${to} after ${n} writes`).toBe('ok')
        expect(live()).toEqual(toData)
        expect(await signIn(from)).toBe('ok')
        expect(live()).toEqual(fromData)
        d.disk.clear()
        for (const [k, v] of disk) d.disk.set(k, v)
        expect(await signIn(from), `${from} after ${n} writes`).toBe('ok')
        expect(live()).toEqual(fromData)
        expect(await signIn(to)).toBe('ok')
        expect(live()).toEqual(toData)
      }
    }
  })

  it('loses nothing at any level of full storage: the switch happens whole or not at all', async () => {
    const seen = new Set<string>()
    for (let room = 0; room < 900; room++) {
      d = device()
      fill(ALEX)
      await signIn('alex')
      d.limits.capacity = d.used() + room
      const r = await signIn('friend')
      seen.add(r)
      expect(live(), `room ${room}`).toEqual(r === 'ok' ? {} : ALEX)
      if (r === 'ok') {
        // The friend fills whatever is left, to the brim or (odd rounds)
        // leaving a little.
        const spare = d.limits.capacity - d.used() - 'friend_fill'.length - (room % 2) * 400
        if (spare >= 0) d.disk.set('friend_fill', 'x'.repeat(spare))
        const back = await signIn('alex')
        seen.add(`back ${back}`)
        if (back !== 'ok') { d.limits.capacity = Infinity; await signIn('alex') }
      } else {
        expect(await signIn('alex')).toBe('ok')
      }
      expect(live(), `room ${room}, back`).toEqual(ALEX)
    }
    expect([...seen].sort()).toEqual(['back blocked', 'back ok', 'blocked', 'ok'])
  })

  it('works without localStorage', async () => {
    const fail = () => { throw new Error('denied') }
    vi.stubGlobal('localStorage', { getItem: fail, setItem: fail, removeItem: fail, key: fail, length: 0 })
    expect(await signIn('alex')).toBe('ok')
  })
})
