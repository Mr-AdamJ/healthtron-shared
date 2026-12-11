import { describe, it, expect, beforeEach, vi } from 'vitest'
import { installLocalStorage } from '../test/fakeSupabase'

const reads = vi.hoisted(() => ({
  getEightSleepScores: vi.fn(async () => ({ '2026-09-22': 84 }) as Record<string, number>),
  getStravaStrengthDays: vi.fn(async () => new Set(['2026-09-23'])),
  getStravaHRZoneMinutes: vi.fn(async () => ({ highZoneMinutes: 12, lowZoneMinutes: 40 })),
}))
vi.mock('./eightSleep', () => ({ getEightSleepScores: reads.getEightSleepScores }))
vi.mock('./strava', () => ({
  getStravaStrengthDays: reads.getStravaStrengthDays,
  getStravaHRZoneMinutes: reads.getStravaHRZoneMinutes,
}))

const { fetchWeekData, loadWeekDataCache } = await import('./weekDataCache')

const WEEK = ['2026-09-21', '2026-09-27'] as const

beforeEach(() => { installLocalStorage() })

describe('fetchWeekData', () => {
  it('is complete, and cached, when every source reads', async () => {
    const r = await fetchWeekData(...WEEK)
    expect(r.complete).toBe(true)
    expect(r.errors).toEqual([])
    expect(loadWeekDataCache(...WEEK)?.sleepScores).toEqual({ '2026-09-22': 84 })
  })

  // A failed heart-rate read was swallowed as 0 minutes; a Roll right after
  // would have saved the week's zone goal as 0 for good.
  it('is incomplete when the heart-rate read fails, even with no error to show', async () => {
    reads.getStravaHRZoneMinutes.mockRejectedValueOnce(new Error('network down'))
    const r = await fetchWeekData(...WEEK)
    expect(r.complete).toBe(false)
    expect(r.errors).toEqual([])
  })

  it('reports a failed source and keeps the last good cache', async () => {
    await fetchWeekData(...WEEK)
    reads.getStravaStrengthDays.mockRejectedValueOnce(new Error('network down'))
    const r = await fetchWeekData(...WEEK)
    expect(r.complete).toBe(false)
    expect(r.errors).toEqual(['Strava'])
    expect([...loadWeekDataCache(...WEEK)!.strengthDays]).toEqual(['2026-09-23'])
  })
})
