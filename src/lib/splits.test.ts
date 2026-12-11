import { describe, it, expect } from 'vitest'
import { splitRows, lapRows, kmLabel, clock } from './splits'

// A made-up run, shaped as Strava's splits_metric.
const RUN_SPLITS = [
  { split: 1, distance: 1001.2, moving_time: 380, average_speed: 2.63, average_heartrate: 128.4, elevation_difference: -6.2 },
  { split: 2, distance: 999.4, moving_time: 390, average_speed: 2.56, average_heartrate: 145.6, elevation_difference: 4 },
  { split: 3, distance: 1000.8, moving_time: 372, average_speed: 2.69, average_heartrate: 155.1, elevation_difference: 8.5 },
  { split: 4, distance: 48.2, moving_time: 24, average_speed: 2.01, average_heartrate: 160.2, elevation_difference: -1.5 },
]

describe('splitRows', () => {
  it('gives one row per km for a short run, labeled by where it ends', () => {
    const rows = splitRows(RUN_SPLITS)!
    expect(rows.map(r => kmLabel(r.endKm))).toEqual(['1', '2', '3', '3.05'])
    expect(rows[0]).toMatchObject({ moving_s: 380, hr: 128.4, elevation_m: -6.2 })
    expect(rows[0].speed_ms).toBeCloseTo(1001.2 / 380)
  })

  it('shows nothing for a single split or none', () => {
    expect(splitRows(null)).toBeNull()
    expect(splitRows([RUN_SPLITS[0]])).toBeNull()
    expect(splitRows([])).toBeNull()
  })

  it('groups a long ride into at most 20 rows, time-weighting speed and heart rate', () => {
    const ride = Array.from({ length: 58 }, (_, i) => ({
      distance: 1003, moving_time: i % 3 === 1 ? 100 : 150, average_heartrate: i % 3 === 1 ? 150 : 120, elevation_difference: 2,
    }))
    const rows = splitRows(ride)!
    expect(rows).toHaveLength(20) // 3 km per row
    expect(rows.map(r => kmLabel(r.endKm)).slice(0, 3)).toEqual(['3', '6', '9']) // no "6.01" drift
    expect(rows[0].speed_ms).toBeCloseTo(3009 / 400)
    expect(rows[0].hr).toBeCloseTo((120 * 150 + 150 * 100 + 120 * 150) / 400)
    expect(rows[0].elevation_m).toBe(6)
    // The last row holds only the 1 km left over.
    expect(kmLabel(rows.at(-1)!.endKm)).toBe('58')
  })

  it('shows a 15 km ride one row per km', () => {
    const ride = Array.from({ length: 15 }, () => ({ distance: 1002, moving_time: 200 }))
    expect(splitRows(ride)!.map(r => kmLabel(r.endKm))).toEqual(
      Array.from({ length: 15 }, (_, i) => String(i + 1)),
    )
  })

  it('leaves heart rate and elevation empty when the device recorded none', () => {
    const rows = splitRows([{ distance: 1000, moving_time: 300 }, { distance: 1000, moving_time: 310 }])!
    expect(rows[0].hr).toBeNull()
    expect(rows[0].elevation_m).toBeNull()
  })
})

describe('lapRows', () => {
  it('shows nothing when the whole activity is one lap', () => {
    expect(lapRows([{ distance: 3049.6, moving_time: 1166, average_speed: 2.62 }])).toBeNull()
  })

  it('numbers laps and keeps Strava’s own average speed', () => {
    const rows = lapRows([
      { distance: 10000, moving_time: 1500, average_speed: 6.7, average_heartrate: 140, max_heartrate: 160 },
      { distance: 8000, moving_time: 1300, average_speed: 6.2 },
    ])!
    expect(rows.map(r => r.lap)).toEqual([1, 2])
    expect(rows[0]).toMatchObject({ speed_ms: 6.7, hr: 140, max_hr: 160 })
    expect(rows[1]).toMatchObject({ hr: null, max_hr: null })
  })
})

describe('formatting', () => {
  it('formats elapsed clock time', () => {
    expect(clock(380)).toBe('6:20')
    expect(clock(3730)).toBe('1:02:10')
  })
})
