import { describe, it, expect, beforeEach, vi } from 'vitest'
import { fake, flush, installLocalStorage } from '../test/fakeSupabase'

vi.mock('../lib/supabase', async () => (await import('../test/fakeSupabase')).supabaseModule)

const ZONE_KEY = 'healthtron_time_zone'

/** A page that has just read `row` from user_settings (null: no row yet). */
async function opened(row: Record<string, unknown> | null) {
  vi.resetModules()
  fake.respond(c => (c.table === 'user_settings' && c.op === 'select' ? { data: row, error: null } : undefined))
  const macro = await import('./macroStore')
  const personal = await import('./personalInfo')
  await macro.syncUserSettings()
  return { ...macro, ...personal }
}

const uploads = () => fake.callsTo('user_settings', 'update').map(c => c.values as Record<string, unknown>)

beforeEach(() => {
  installLocalStorage()
  localStorage.removeItem(ZONE_KEY)
  fake.reset()
})

describe('who gets the first-time setup', () => {
  it('an account with no row, or a blank one', async () => {
    expect((await opened(null)).isNewPerson()).toBe(true)
    expect((await opened({ personal_info: {}, tz: 'America/Los_Angeles' })).isNewPerson()).toBe(true)
    expect((await opened({ personal_info: null, tz: 'America/Los_Angeles' })).isNewPerson()).toBe(true)
  })

  it('not an account that already has details, even on a new phone', async () => {
    const app = await opened({ personal_info: { goal: 'recomp' }, tz: 'America/Los_Angeles' })
    expect(app.isNewPerson()).toBe(false)
    expect(app.showsMorningJournal()).toBe(true)
    expect(localStorage.getItem(ZONE_KEY)).toBe('"America/Los_Angeles"')
    expect(uploads()).toEqual([])
  })
})

describe('finishSetup', () => {
  it('saves the details and the time zone in one upload', async () => {
    const app = await opened({ personal_info: {}, tz: 'America/Los_Angeles' })
    app.finishSetup('Europe/London', { ...app.PERSONAL_DEFAULTS, firstName: 'Sam', morningJournal: true })
    await flush()
    expect(uploads()).toEqual([expect.objectContaining({
      tz: 'Europe/London',
      personal_info: expect.objectContaining({ firstName: 'Sam', morningJournal: true, setupDone: true }),
    })])
    expect(app.isNewPerson()).toBe(false)
  })

  it('a skip still saves the time zone, and never asks again', async () => {
    const app = await opened(null)
    app.finishSetup('Asia/Tokyo', null)
    await flush()
    expect(uploads()).toEqual([expect.objectContaining({
      tz: 'Asia/Tokyo', personal_info: expect.objectContaining({ setupDone: true, morningJournal: false }),
    })])
    expect(app.isNewPerson()).toBe(false)
    expect(app.showsMorningJournal()).toBe(false)
  })
})

describe('changing details later', () => {
  it('keeps what this version doesn’t know about', async () => {
    const app = await opened({ personal_info: { goal: 'recomp', somethingNewer: 1 }, tz: 'America/Los_Angeles' })
    app.savePersonalInfo({ ...app.loadPersonalInfo(), morningJournal: false })
    await flush()
    expect(uploads()).toEqual([expect.objectContaining({
      personal_info: expect.objectContaining({ goal: 'recomp', somethingNewer: 1, morningJournal: false }),
    })])
    expect(uploads()[0]).not.toHaveProperty('tz')
  })
})
