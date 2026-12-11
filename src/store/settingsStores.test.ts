// Sync-race tests for the three localStorage-backed stores: journal settings,
// bedtime routine, and the user_settings bundle (personal info, macro
// targets, fitness profile, workout plan). All three snapshot localStorage
// before their read and skip the writeback when the user saved in between —
// without that, a sync overlapping a Save puts back the pre-save server copy.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { fake, deferred, flush, installLocalStorage, type FakeResult } from '../test/fakeSupabase'
import { DEFAULT_JOURNAL_SETTINGS } from '../types/journalSettings'

vi.mock('../lib/supabase', async () => (await import('../test/fakeSupabase')).supabaseModule)

beforeEach(() => {
  installLocalStorage()
  fake.reset()
})

afterEach(() => {
  vi.useRealTimers()
})

/** Hold every read of `table` open until the returned gate is resolved. */
function holdReads(table: string) {
  const gate = deferred<FakeResult>()
  fake.respond(c => (c.table === table && c.op === 'select' ? gate.promise : undefined))
  return gate
}

describe('settingsStore.sync', () => {
  const renamed = () => {
    const s = structuredClone(DEFAULT_JOURNAL_SETTINGS)
    s.sections[0].label = 'Renamed while syncing'
    return s
  }

  it('keeps settings saved during sync', async () => {
    const { settingsStore } = await import('./settingsStore')
    const gate = holdReads('journal_settings')

    const syncing = settingsStore.sync()
    await flush()
    settingsStore.saveSettings(renamed())
    gate.resolve({ data: { settings: DEFAULT_JOURNAL_SETTINGS }, error: null })
    await syncing

    expect(settingsStore.getSettings().sections[0].label).toBe('Renamed while syncing')
  })

  it('takes the server settings when nothing was saved meanwhile', async () => {
    const { settingsStore } = await import('./settingsStore')
    fake.respond(c => c.table === 'journal_settings' && c.op === 'select'
      ? { data: { settings: renamed() }, error: null }
      : undefined)

    await settingsStore.sync()

    expect(settingsStore.getSettings().sections[0].label).toBe('Renamed while syncing')
  })

  it('seeds the server from this device when it has no settings yet', async () => {
    const { settingsStore } = await import('./settingsStore')
    localStorage.setItem('healthtron_journal_settings', JSON.stringify(renamed()))

    await settingsStore.sync()

    const [seed] = fake.callsTo('journal_settings', 'upsert')
    expect((seed.values as { settings: typeof DEFAULT_JOURNAL_SETTINGS }).settings.sections[0].label)
      .toBe('Renamed while syncing')
  })
})

describe('bedtimeStore', () => {
  const items = (label: string) => [{ id: 'bt_1', label, enabled: true }]

  it('keeps routine items edited during sync', async () => {
    const { bedtimeStore } = await import('./bedtimeStore')
    const gate = holdReads('user_settings')

    const syncing = bedtimeStore.sync()
    await flush()
    bedtimeStore.saveItems(items('Edited while syncing'))
    gate.resolve({ data: { bedtime_items: items('Server copy') }, error: null })
    await syncing

    expect(bedtimeStore.getItems()[0].label).toBe('Edited while syncing')
  })

  it('takes the server items when nothing was edited meanwhile', async () => {
    const { bedtimeStore } = await import('./bedtimeStore')
    fake.respond(c => c.table === 'user_settings' && c.op === 'select'
      ? { data: { bedtime_items: items('Server copy') }, error: null }
      : undefined)

    await bedtimeStore.sync()

    expect(bedtimeStore.getItems()[0].label).toBe('Server copy')
  })

  it("keeps tonight's checklist until 2am Pacific, then starts fresh", async () => {
    const { bedtimeStore } = await import('./bedtimeStore')
    vi.useFakeTimers({ toFake: ['Date'] })

    vi.setSystemTime(new Date('2026-09-24T05:30:00Z')) // Wed 22:30 PDT
    bedtimeStore.toggleChecked('Reading')

    vi.setSystemTime(new Date('2026-09-24T08:30:00Z')) // Thu 01:30 PDT — same night
    expect(bedtimeStore.getChecked()).toEqual(['Reading'])

    vi.setSystemTime(new Date('2026-09-24T09:30:00Z')) // Thu 02:30 PDT — new day
    expect(bedtimeStore.getChecked()).toEqual([])
  })
})

describe('syncUserSettings', () => {
  it('keeps a key saved during sync and still applies the others', async () => {
    const { syncUserSettings } = await import('./macroStore')
    localStorage.setItem('healthtron_personal_info', JSON.stringify({ weightLbs: '150' }))
    localStorage.setItem('healthtron_macro_targets', JSON.stringify({ protein: '150' }))
    const gate = holdReads('user_settings')

    const syncing = syncUserSettings()
    await flush()
    // The user saves Personal Info while sync is reading.
    localStorage.setItem('healthtron_personal_info', JSON.stringify({ weightLbs: '155' }))
    gate.resolve({
      data: {
        personal_info: { weightLbs: '148' },
        macro_targets: { protein: '170' },
        fitness_profile: {},
        workout_plan: {},
      },
      error: null,
    })
    await syncing

    expect(JSON.parse(localStorage.getItem('healthtron_personal_info')!)).toEqual({ weightLbs: '155' })
    expect(JSON.parse(localStorage.getItem('healthtron_macro_targets')!)).toEqual({ protein: '170' })
  })
})

/** A server row for user_settings that updates apply to. */
function serverRow(data: Record<string, unknown>) {
  const net = { offline: false, data }
  fake.respond(c => {
    if (net.offline) return { data: null, error: { message: 'Failed to fetch' } }
    if (c.table !== 'user_settings') return undefined
    if (c.op === 'select') return { data: structuredClone(net.data), error: null }
    if (c.op === 'update') Object.assign(net.data, structuredClone(c.values))
    return undefined
  })
  return net
}

const PI = 'healthtron_personal_info'
const local = (key: string) => JSON.parse(localStorage.getItem(key) ?? 'null')

// A fresh module is a fresh app open; localStorage stays.
async function openApp() {
  vi.resetModules()
  return { ...(await import('./macroStore')), ...(await import('./bedtimeStore')), ...(await import('./settingsStore')) }
}

describe('persistUserSettings', () => {
  it('never sends the retired equipment photos back up from an old local copy', async () => {
    const { persistUserSettings, syncUserSettings } = await openApp()
    await syncUserSettings()
    localStorage.setItem('healthtron_fitness_profile', JSON.stringify({
      schedule: { Monday: 'Run' }, equipmentPhotos: ['/9j/4AAQ…'],
    }))
    await persistUserSettings('fitness_profile')
    const [saved] = fake.callsTo('user_settings', 'update')
    expect((saved.values as { fitness_profile: unknown }).fitness_profile).toEqual({ schedule: { Monday: 'Run' } })
  })

  it('sends only the columns named', async () => {
    serverRow({ personal_info: { weightLbs: '150' }, workout_plan: { days: [1] } })
    const { persistUserSettings, syncUserSettings } = await openApp()
    await syncUserSettings()
    localStorage.setItem(PI, JSON.stringify({ weightLbs: '155' }))
    await persistUserSettings('personal_info')
    expect(Object.keys(fake.callsTo('user_settings', 'update')[0].values as object)).toEqual(['personal_info', 'updated_at'])
  })
})

describe('a device that hasn’t loaded the settings yet', () => {
  it('uploads nothing, and then takes the server’s', async () => {
    const real = { personal_info: { weightLbs: '150' }, bedtime_items: [{ id: 'b', label: 'Mine', enabled: true }] }
    const net = serverRow(structuredClone(real))
    net.offline = true
    const app = await openApp()
    await app.syncUserSettings()
    await app.bedtimeStore.sync()
    expect([app.userSettingsLoaded.get(), app.bedtimeLoaded.get()]).toEqual([false, false])
    net.offline = false

    localStorage.setItem(PI, JSON.stringify({ weightLbs: '' }))
    await app.persistUserSettings('personal_info', 'workout_plan')
    app.bedtimeStore.saveItems([])
    app.settingsStore.saveSettings(DEFAULT_JOURNAL_SETTINGS)
    for (let i = 0; i < 5; i++) await flush()
    expect(fake.calls.filter(c => c.op !== 'select')).toEqual([])

    await app.syncUserSettings()
    await app.bedtimeStore.sync()
    expect(local(PI)).toEqual(real.personal_info)
    expect(app.bedtimeStore.getItems()).toEqual(real.bedtime_items)
    expect([app.userSettingsLoaded.get(), app.bedtimeLoaded.get()]).toEqual([true, true])
  })

  it('counts a read that could not create the missing row as not loaded', async () => {
    fake.respond(c => (c.op === 'upsert' ? { data: null, error: { message: 'row-level security' } } : undefined))
    const { syncUserSettings, userSettingsLoaded } = await openApp()
    await syncUserSettings()
    expect(userSettingsLoaded.get()).toBe(false)
  })
})

describe('a settings edit whose upload failed', () => {
  /** Edit personal info offline at 12:00, then open the app again. */
  async function editedOffline() {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-09-23T10:00:00Z'))
    const net = serverRow({ personal_info: { weightLbs: '150', goal: 'recomp' }, updated_at: '2026-09-01T00:00:00Z' })
    const app = await openApp()
    await app.syncUserSettings()
    net.offline = true
    vi.setSystemTime(new Date('2026-09-23T12:00:00Z'))
    localStorage.setItem(PI, JSON.stringify({ weightLbs: '155', goal: 'recomp' }))
    await app.persistUserSettings('personal_info')
    net.offline = false
    vi.setSystemTime(new Date('2026-09-24T12:00:00Z'))
    return net
  }

  it('is kept by the next sync and sent again', async () => {
    const net = await editedOffline()
    const app = await openApp()
    await app.syncUserSettings()
    for (let i = 0; i < 5; i++) await flush()
    expect(local(PI).weightLbs).toBe('155')
    expect(net.data.personal_info).toEqual({ weightLbs: '155', goal: 'recomp' })
    expect(localStorage.getItem('healthtron_settings_unsent')).toBeNull()
  })

  it('is still sent after another setting changed (jsonb reorders keys)', async () => {
    const net = await editedOffline()
    Object.assign(net.data, { personal_info: { goal: 'recomp', weightLbs: '150' }, macro_targets: { protein: '170' }, updated_at: '2026-09-23T18:00:00Z' })
    const app = await openApp()
    await app.syncUserSettings()
    for (let i = 0; i < 5; i++) await flush()
    expect((net.data.personal_info as { weightLbs: string }).weightLbs).toBe('155')
    expect(net.data.macro_targets).toEqual({ protein: '170' })
  })

  it('gives way to a newer edit from another device', async () => {
    const net = await editedOffline()
    Object.assign(net.data, { personal_info: { weightLbs: '148' }, updated_at: '2026-09-23T18:00:00Z' })
    const app = await openApp()
    await app.syncUserSettings()
    for (let i = 0; i < 5; i++) await flush()
    expect(local(PI)).toEqual({ weightLbs: '148' })
    expect(net.data.personal_info).toEqual({ weightLbs: '148' })
  })

  it('works the same for bedtime items and journal questions', async () => {
    const changed = structuredClone(DEFAULT_JOURNAL_SETTINGS)
    changed.sections[0].label = 'Mine'
    const items = [{ id: 'b', label: 'Mine', enabled: true }]
    const net = { offline: false }
    const onServer: Record<string, unknown> = { bedtime_items: [{ id: 'b', label: 'Old', enabled: true }], settings: DEFAULT_JOURNAL_SETTINGS, updated_at: '2026-09-01T00:00:00Z' }
    fake.respond(c => {
      if (net.offline) return { data: null, error: { message: 'Failed to fetch' } }
      if (c.op === 'select') return { data: structuredClone(onServer), error: null }
      Object.assign(onServer, structuredClone(c.values))
      return undefined
    })
    let app = await openApp()
    await Promise.all([app.bedtimeStore.sync(), app.settingsStore.sync()])
    net.offline = true
    app.bedtimeStore.saveItems(items)
    app.settingsStore.saveSettings(changed)
    for (let i = 0; i < 5; i++) await flush()
    net.offline = false

    app = await openApp()
    await Promise.all([app.bedtimeStore.sync(), app.settingsStore.sync()])
    expect(app.bedtimeStore.getItems()).toEqual(items)
    expect(app.settingsStore.getSettings().sections[0].label).toBe('Mine')
    expect(onServer).toMatchObject({ bedtime_items: items, settings: changed })
  })
})
