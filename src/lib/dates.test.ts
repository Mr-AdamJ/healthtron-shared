import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { getHomeDateStr, getHomeDayName, getHomeTime, homeClock, homeDaysAgo, homeOffsetMs, homeToday, homeZone, deviceZone, toDateStr, zoneCity, TZ_KEY } from './dates'
import { DEFAULT_ZONE, getHomeZone, validZone } from '../../supabase/functions/_shared/homeZone.ts'
import { installLocalStorage } from '../test/fakeSupabase'

const live = (zone: string) => localStorage.setItem(TZ_KEY, JSON.stringify(zone))

beforeEach(() => {
  installLocalStorage()
  vi.useFakeTimers({ toFake: ['Date'] })
})
afterEach(() => { vi.useRealTimers() })

describe('today', () => {
  it('is the day at home, wherever home is', () => {
    vi.setSystemTime(new Date('2026-12-11T07:30:00Z')) // Thu night in LA, Fri morning in London
    const day = (zone: string) => { live(zone); return [getHomeDateStr(), getHomeDayName(), toDateStr(homeToday()), homeDaysAgo(1)] }
    expect(day('America/Los_Angeles')).toEqual(['2026-12-10', 'Thursday', '2026-12-10', '2026-12-09'])
    expect(day('America/New_York')).toEqual(['2026-12-11', 'Friday', '2026-12-11', '2026-12-10'])
    expect(day('Europe/London')).toEqual(['2026-12-11', 'Friday', '2026-12-11', '2026-12-10'])
    expect(day('Australia/Sydney')).toEqual(['2026-12-11', 'Friday', '2026-12-11', '2026-12-10'])
  })

  it('reads midnight as hour 0, not 24', () => {
    vi.setSystemTime(new Date('2026-12-11T08:15:00Z'))
    expect(getHomeTime()).toEqual({ hour: 0, minute: 15 })
  })

  it('shows clock times at home', () => {
    live('Asia/Kolkata')
    expect(homeClock('2026-12-11T01:00:00Z').replace(/\s/g, ' ')).toBe('6:30 AM')
    expect(homeOffsetMs(Date.parse('2026-12-11T01:00:00Z'))).toBe(5.5 * 3_600_000)
    live('America/Los_Angeles')
    expect(homeOffsetMs(Date.parse('2026-07-11T01:00:30Z'))).toBe(-7 * 3_600_000)
  })
})

describe('homeZone before the account’s zone has been read', () => {
  beforeEach(() => localStorage.removeItem(TZ_KEY))

  it('stays Pacific where the app was already in use', () => {
    localStorage.setItem('healthtron_personal_info', '{"goal":"recomp"}')
    expect(homeZone()).toBe('America/Los_Angeles')
  })

  it('is the device’s own for someone new', () => {
    expect(homeZone()).toBe(deviceZone())
  })

  it('is the default when the saved one makes no sense', () => {
    live('Mars/Olympus_Mons')
    expect(homeZone()).toBe(DEFAULT_ZONE)
    localStorage.setItem(TZ_KEY, 'not json')
    expect(homeZone()).toBe(DEFAULT_ZONE)
  })
})

describe('the server’s copy', () => {
  const answering = (data: unknown) => async () => ({ status: 200, data })

  it('reads the account’s zone, or falls back', async () => {
    expect(await getHomeZone(answering([{ tz: 'Europe/London' }]), 'u')).toBe('Europe/London')
    expect(await getHomeZone(answering([]), 'u')).toBe(DEFAULT_ZONE)
    expect(await getHomeZone(answering([{ tz: 'nonsense' }]), 'u')).toBe(DEFAULT_ZONE)
    expect(await getHomeZone(async () => { throw new Error('down') }, 'u')).toBe(DEFAULT_ZONE)
  })

  it('knows a zone when it sees one', () => {
    expect([validZone('Asia/Tokyo'), validZone(''), validZone(null), validZone(7)]).toEqual(['Asia/Tokyo', null, null, null])
    expect(zoneCity('America/Argentina/Buenos_Aires')).toBe('Buenos Aires')
  })
})
