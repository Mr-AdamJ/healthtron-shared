import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { fake, deferred, flush, installLocalStorage, type FakeCall, type FakeResult } from '../test/fakeSupabase'
import { DEFAULT_JOURNAL_SETTINGS, type JournalSettings } from '../types/journalSettings'
import { emptyEntry, type JournalEntry } from '../types/journal'

vi.mock('../lib/supabase', async () => (await import('../test/fakeSupabase')).supabaseModule)

// Midday UTC so the calendar date is the same in UTC (CI) and Pacific (local).
const NOW = '2026-09-23T19:00:00Z'
const TODAY = '2026-09-23'

// A fresh module per test: journalStore memoizes the parsed cache at module
// scope, so localStorage seeded by one test must not be shadowed by another's.
async function loadStore() {
  vi.resetModules()
  return (await import('./journalStore')).journalStore
}

const isEntriesQuery = (c: FakeCall) => c.table === 'journal_entries' && c.op === 'select' && 'gte:date' in c.filters
const isDatesQuery = (c: FakeCall) => c.table === 'journal_entries' && c.op === 'select' && 'limit:2000' in c.filters

function row(date: string, savedAt: string, overrides: Record<string, unknown> = {}) {
  return {
    user_id: 'user-1', date, saved_at: savedAt,
    sleep_rating: 'Okay', sleep_location: null, sleep_ease: null,
    physical_symptoms: [], sleep_notes: '', bed_activities: [],
    digestion: null, alcohol: null, recharge: null, supplements: [],
    custom_fields: null, questions_presented: null,
    ...overrides,
  }
}

function entry(date: string, fields: Partial<JournalEntry> = {}): JournalEntry {
  return { ...emptyEntry(date), ...fields }
}

function seedCache(entries: Record<string, JournalEntry>) {
  localStorage.setItem('healthtron_journal', JSON.stringify(entries))
}

/** Serve a sync whose entries query is held until `release(rows)`. */
function holdSync(datesIndex: string[] = []) {
  const gate = deferred<FakeResult>()
  fake.respond(c => {
    if (isEntriesQuery(c)) return gate.promise
    if (isDatesQuery(c)) return { data: datesIndex.map(date => ({ date })), error: null }
    if (c.table === 'journal_column_registry') return { data: [], error: null }
    return undefined
  })
  return { release: (rows: unknown[]) => gate.resolve({ data: rows, error: null }) }
}

beforeEach(() => {
  installLocalStorage()
  fake.reset()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(NOW))
})

afterEach(() => {
  vi.useRealTimers()
})

describe('journalStore.sync — saves made while sync is reading', () => {
  it('keeps an answer saved during sync over the older server copy', async () => {
    const store = await loadStore()
    const held = holdSync([TODAY])

    const syncing = store.sync()
    await flush()

    // The user saves while sync's entries query is in flight.
    vi.setSystemTime(new Date('2026-09-23T19:00:05Z'))
    await store.save(entry(TODAY, { sleepRating: 'Great' }), DEFAULT_JOURNAL_SETTINGS)

    // Sync's read predates that save.
    held.release([row(TODAY, '2026-09-23T15:00:00Z', { sleep_rating: 'Poor' })])
    await syncing

    expect(store.get(TODAY)?.sleepRating).toBe('Great')
  })

  it('keeps an entry saved during sync that the server has not seen yet', async () => {
    const store = await loadStore()
    const held = holdSync()

    const syncing = store.sync()
    await flush()
    vi.setSystemTime(new Date('2026-09-23T19:00:05Z'))
    await store.save(entry(TODAY, { sleepRating: 'Good' }), DEFAULT_JOURNAL_SETTINGS)

    // The upsert hadn't landed when sync read: the server returns nothing
    // for today, which would otherwise count as a server-side delete.
    held.release([])
    await syncing

    expect(store.get(TODAY)?.sleepRating).toBe('Good')
    expect(store.hasEntry(TODAY)).toBe(true)
  })
})

describe('journalStore.sync — reconciling with the server', () => {
  it('takes the server copy when it is newer than the cached one', async () => {
    seedCache({ [TODAY]: entry(TODAY, { sleepRating: 'Poor', savedAt: '2026-09-23T08:00:00Z' }) })
    const store = await loadStore()
    const held = holdSync([TODAY])

    const syncing = store.sync()
    await flush()
    held.release([row(TODAY, '2026-09-23T09:00:00Z', { sleep_rating: 'Great' })])
    await syncing

    expect(store.get(TODAY)?.sleepRating).toBe('Great')
  })

  it('drops entries deleted on the server within 90 days, and keeps older ones', async () => {
    seedCache({
      '2026-09-20': entry('2026-09-20', { sleepRating: 'Okay', savedAt: '2026-09-20T08:00:00Z' }),
      '2026-05-01': entry('2026-05-01', { sleepRating: 'Good', savedAt: '2026-05-01T08:00:00Z' }),
    })
    const store = await loadStore()
    const held = holdSync(['2026-05-01'])

    const syncing = store.sync()
    await flush()
    held.release([]) // 09-20 is gone server-side; 05-01 is outside the sync window
    await syncing

    expect(store.get('2026-09-20')).toBeNull()
    expect(store.get('2026-05-01')?.sleepRating).toBe('Good')
    expect(store.allDates()).toEqual(['2026-05-01'])
  })
})

describe('journalStore — an upload that fails', () => {
  const UNSENT = 'healthtron_journal_unsent'
  const OLD = '2026-01-02' // outside the 90-day window

  /** A server holding saved_at by date; its own entries say 'Poor'. */
  function server(saved: Record<string, string> = {}) {
    const net = { offline: false, saved }
    const ratings: Record<string, string> = {}
    fake.respond(c => {
      if (net.offline) return { data: null, error: { message: 'Failed to fetch' } }
      if (c.table === 'journal_column_registry') return { data: [], error: null }
      if (isEntriesQuery(c)) return { data: Object.entries(saved).filter(([d]) => d >= '2026-06-25').map(([d, at]) => row(d, at, { sleep_rating: ratings[d] ?? 'Poor' })), error: null }
      if (isDatesQuery(c)) return { data: Object.keys(saved).map(date => ({ date })), error: null }
      if (c.op === 'select') {
        const at = saved[c.filters['eq:date'] as string]
        return { data: at ? { saved_at: at } : null, error: null }
      }
      const v = c.values as { date: string; saved_at: string; sleep_rating: string }
      ratings[v.date] = v.sleep_rating
      saved[v.date] = v.saved_at
      return undefined
    })
    return net
  }

  async function saveOffline(net: { offline: boolean }, date: string) {
    const store = await loadStore()
    net.offline = true
    await expect(store.save(entry(date, { sleepRating: 'Great' }), DEFAULT_JOURNAL_SETTINGS))
      .rejects.toThrow('Saved on this device but not uploaded yet')
    net.offline = false
    vi.setSystemTime(new Date('2026-09-23T20:00:00Z'))
  }

  it.each([TODAY, OLD])('survives the next sync and is sent again (%s)', async date => {
    const net = server()
    await saveOffline(net, date)
    const store = await loadStore() // the app closed and opened again
    await store.sync()

    expect(net.saved[date]).toBe('2026-09-23T19:00:00.000Z')
    expect(fake.callsTo('journal_entries', 'upsert').slice(-1)[0].values).toMatchObject({ date, sleep_rating: 'Great' })
    expect(store.get(date)?.sleepRating).toBe('Great')
    expect(store.allDates()).toContain(date)
    expect(localStorage.getItem(UNSENT)).toBeNull()
  })

  it('is kept by a sync when sending it fails again', async () => {
    const net = server({ [TODAY]: '2026-09-23T08:00:00Z' })
    await saveOffline(net, TODAY)
    const store = await loadStore()
    fake.respond(c => (c.op === 'upsert' ? { data: null, error: { message: 'timeout' } } : { data: [], error: null }))
    await store.sync()
    expect(store.get(TODAY)?.sleepRating).toBe('Great')
    expect(localStorage.getItem(UNSENT)).not.toBeNull()
  })

  it('gives way to a newer save from another device', async () => {
    const net = server()
    await saveOffline(net, TODAY)
    net.saved[TODAY] = '2026-09-23T19:30:00+00:00'
    const upserts = fake.callsTo('journal_entries', 'upsert').length
    const store = await loadStore()
    await store.sync()
    expect(fake.callsTo('journal_entries', 'upsert')).toHaveLength(upserts)
    expect(store.get(TODAY)?.sleepRating).toBe('Poor')
    expect(localStorage.getItem(UNSENT)).toBeNull()
  })

  it('is not pushed out by the 200-entry cap', async () => {
    seedCache(Object.fromEntries(Array.from({ length: 200 }, (_, i) => {
      const date = new Date(Date.UTC(2026, 8, 22 - i)).toISOString().slice(0, 10)
      return [date, entry(date, { savedAt: `${date}T08:00:00Z` })]
    })))
    const net = server()
    await saveOffline(net, OLD)
    expect(JSON.parse(localStorage.getItem('healthtron_journal')!)[OLD].sleepRating).toBe('Great')
  })

  it('a save made while a sync holds an older unsent copy is the one kept', async () => {
    const net = server()
    await saveOffline(net, TODAY)
    const store = await loadStore()
    const gate = deferred<FakeResult>()
    fake.respond(c => {
      if (isEntriesQuery(c)) return gate.promise
      if (c.op === 'upsert' && !net.offline) { net.offline = true; return { data: null, error: { message: 'timeout' } } }
      return { data: null, error: null }
    })
    const syncing = store.sync()
    for (let i = 0; i < 5; i++) await flush()
    await store.save(entry(TODAY, { sleepRating: 'Good' }), DEFAULT_JOURNAL_SETTINGS)
    gate.resolve({ data: [], error: null })
    await syncing
    expect(store.get(TODAY)?.sleepRating).toBe('Good')
  })

  it('uploads even when the device has no room', async () => {
    const net = server()
    const store = await loadStore()
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('QuotaExceededError') })
    await store.save(entry(TODAY, { sleepRating: 'Great' }), DEFAULT_JOURNAL_SETTINGS)
    expect(net.saved[TODAY]).toBeTruthy()
  })
})

describe('journalStore.save — where answers land', () => {
  const withCustomQuestion: JournalSettings = structuredClone(DEFAULT_JOURNAL_SETTINGS)
  withCustomQuestion.sections[0].questions.push({
    id: 'caffeine', label: 'Caffeine after noon?', type: 'single-select',
    options: ['Yes', 'No'], enabled: true,
  })

  // Regression for the stranded answers repaired on 2026-06-10: a save before
  // any sync had loaded the column registry routed promoted questions into
  // custom_fields, leaving their dedicated column NULL.
  it('writes a promoted answer to its own column even before the first sync', async () => {
    const store = await loadStore()
    fake.respond(c => c.table === 'journal_column_registry'
      ? { data: [{ question_id: 'caffeine', column_name: 'caffeine' }], error: null }
      : undefined)

    await store.save(entry(TODAY, { extras: { caffeine: 'Yes' } }), withCustomQuestion)

    const [upsert] = fake.callsTo('journal_entries', 'upsert')
    const values = upsert.values as Record<string, unknown>
    expect(values.caffeine).toBe('Yes')
    expect(values.custom_fields).toBeNull()
  })

  it("records 'none' for questions shown but unanswered, and null for hidden ones", async () => {
    const settings: JournalSettings = structuredClone(DEFAULT_JOURNAL_SETTINGS)
    const alcohol = settings.sections.flatMap(s => s.questions).find(q => q.id === 'alcohol')!
    alcohol.enabled = false
    const store = await loadStore()
    fake.respond(c => c.table === 'journal_column_registry' ? { data: [], error: null } : undefined)

    await store.save(entry(TODAY), settings)

    const values = fake.callsTo('journal_entries', 'upsert')[0].values as Record<string, unknown>
    expect(values.sleep_rating).toBe('none')
    expect(values.physical_symptoms).toEqual(['none'])
    expect(values.sleep_notes).toBe('none')
    expect(values.alcohol).toBeNull()
  })

  it("reads 'none' back as unanswered", async () => {
    const store = await loadStore()
    const held = holdSync([TODAY])
    const syncing = store.sync()
    await flush()
    held.release([row(TODAY, '2026-09-23T09:00:00Z', {
      sleep_rating: 'none', physical_symptoms: ['none'], sleep_notes: 'none',
      custom_fields: { caffeine: 'none', mood: 'Calm' },
    })])
    await syncing

    const e = store.get(TODAY)!
    expect(e.sleepRating).toBeUndefined()
    expect(e.physicalSymptoms).toEqual([])
    expect(e.sleepNotes).toBe('')
    expect(e.extras).toEqual({ mood: 'Calm' })
  })
})
