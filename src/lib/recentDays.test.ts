import { describe, it, expect, beforeEach } from 'vitest'
import { installLocalStorage } from '../test/fakeSupabase'
import { getRecentDay, rememberRecentDay, storeRecentDays, _resetRecentDaysForTests, BOOTSTRAP_DAYS } from './recentDays'

beforeEach(() => {
  installLocalStorage()
  _resetRecentDaysForTests()
})

const ride = {
  local_date: '2026-10-08', id: 'act-1', external_ids: { strava: '987' }, name: 'Morning Ride',
  sport_type_raw: 'Ride', started_at: '2026-10-08T15:00:00+00:00', distance_m: 30000, duration_s: 3600,
}

describe('recentDays', () => {
  it('fills every day of the bootstrap window, null where there was nothing', () => {
    storeRecentDays('2026-10-10', [{ day: '2026-10-09', score: 84 }, { day: '2026-10-10', score: null }], [ride])
    expect(getRecentDay('2026-10-09')).toEqual({ sleep: 84, workout: null })
    expect(getRecentDay('2026-10-10')).toEqual({ sleep: null, workout: null })
    expect(getRecentDay('2026-10-08')?.workout).toMatchObject({ id: '987', uid: 'act-1', name: 'Morning Ride', sport_type: 'Ride', moving_time_s: 3600 })
    expect(getRecentDay('2026-09-27')).toEqual({ sleep: null, workout: null }) // the 14th day back
    expect(getRecentDay('2026-09-26')).toBeUndefined() // outside: never read
    expect(BOOTSTRAP_DAYS).toBe(14)
  })

  it('survives a reload', () => {
    rememberRecentDay('2026-10-01', { sleep: 77 })
    _resetRecentDaysForTests()
    expect(getRecentDay('2026-10-01')).toEqual({ sleep: 77 })
  })

  it('merges a past-day read into what is stored', () => {
    storeRecentDays('2026-10-10', [{ day: '2026-10-08', score: 80 }], [])
    rememberRecentDay('2026-10-08', { workout: null })
    expect(getRecentDay('2026-10-08')).toEqual({ sleep: 80, workout: null })
  })

  it('keeps three weeks on the device', () => {
    for (let d = 1; d <= 30; d++) rememberRecentDay(`2026-09-${String(d).padStart(2, '0')}`, { sleep: d })
    _resetRecentDaysForTests()
    expect(getRecentDay('2026-09-09')).toBeUndefined()
    expect(getRecentDay('2026-09-10')).toEqual({ sleep: 10 })
    expect(getRecentDay('2026-09-30')).toEqual({ sleep: 30 })
  })
})
