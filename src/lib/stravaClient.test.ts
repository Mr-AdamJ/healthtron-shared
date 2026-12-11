import { describe, it, expect, vi } from 'vitest'

// src/lib/strava.ts builds a Supabase client at import time; these tests only
// exercise its pure helpers, so stub the client out.
vi.mock('./supabase', () => ({ supabase: {}, getUserId: vi.fn(), ensureFreshSession: vi.fn() }))

import { activityCalories, buildActivitySummary, formatPace, hasStravaId, isPreviewActivity, needsHrStreams, stravaAlertFrom, type StravaEventRow } from './strava'
import { describeWhoopSync, formatStrain, zonesAreWhoops } from './whoop'

describe('formatPace', () => {
  it('carries a rounded-up 60 seconds into the minute', () => {
    // 1609.34 / 3.356 = 479.54 s/mi → 480 s → 8:00, never "7:60"
    expect(formatPace(3.356, 'Run')).toBe('8:00 /mi')
  })
  it('formats ordinary paces', () => {
    expect(formatPace(1609.34 / 425, 'Run')).toBe('7:05 /mi')
  })
  it('uses km/h for rides', () => {
    expect(formatPace(10, 'Ride')).toBe('36.0 km/h')
  })
})

describe('activityCalories', () => {
  it('prefers the provider-reported calories', () => {
    expect(activityCalories({ calories: 231.4, kilojoules: 305 })).toBe(231)
  })
  it('falls back to kilojoules of work taken 1:1 as kcal (Strava convention)', () => {
    expect(activityCalories({ calories: null, kilojoules: 612 })).toBe(612)
  })
  it('returns null when neither is known', () => {
    expect(activityCalories({ calories: null, kilojoules: null })).toBeNull()
    expect(activityCalories({ calories: 0, kilojoules: 0 })).toBeNull()
  })
  it('shows calories in the summary line even without a power meter', () => {
    const line = buildActivitySummary({
      id: '1', name: 'Morning Weight Training', sport_type: 'WeightTraining', start_date: '',
      distance_m: 0, moving_time_s: 26 * 60, calories: 180, kilojoules: null,
    })
    expect(line).toBe('26m · 180 cal')
  })
})

describe('stravaAlertFrom', () => {
  const NOW = Date.parse('2026-09-27T16:00:00Z')
  const hoursAgo = (h: number) => new Date(NOW - h * 3600_000).toISOString()
  // Newest first, like the Dashboard query.
  const ev = (kind: string, h: number): StravaEventRow => ({ kind, created_at: hoursAgo(h) })

  it('is quiet when everything is healthy', () => {
    expect(stravaAlertFrom([ev('webhook_processed', 2), ev('sync_ok', 10)], NOW)).toBeNull()
    expect(stravaAlertFrom([], NOW)).toBeNull()
  })

  it('reports a dead grant until something succeeds after it', () => {
    expect(stravaAlertFrom([ev('auth_expired', 3), ev('sync_ok', 30)], NOW)).toMatch(/reconnecting/)
    expect(stravaAlertFrom([ev('sync_ok', 1), ev('auth_expired', 3)], NOW)).toBeNull()
  })

  it('drops connection problems older than a week', () => {
    expect(stravaAlertFrom([ev('sync_error', 8 * 24)], NOW)).toBeNull()
  })

  it('keeps a silent-webhook alarm up even though a sync succeeded after it', () => {
    // The pull filling in for push is the symptom; it must not clear the alarm.
    const events = [ev('sync_ok', 1), ev('monitor_webhook_silent', 6), ev('sync_ok', 6.01)]
    expect(stravaAlertFrom(events, NOW)).toMatch(/gone quiet/)
  })

  it('clears the webhook alarm as soon as a real delivery arrives', () => {
    expect(stravaAlertFrom([ev('webhook_processed', 1), ev('monitor_webhook_silent', 6)], NOW)).toBeNull()
    expect(stravaAlertFrom([ev('webhook_skipped', 1), ev('monitor_subscription_missing', 6)], NOW)).toBeNull()
  })

  it('lets the webhook alarm lapse when the last nightly run stopped raising it', () => {
    expect(stravaAlertFrom([ev('monitor_webhook_silent', 30)], NOW)).toBeNull()
  })

  it('reports a missing subscription', () => {
    expect(stravaAlertFrom([ev('monitor_subscription_missing', 6)], NOW)).toMatch(/not registered/)
  })

  it('puts a connection problem ahead of a webhook problem', () => {
    const events = [ev('auth_expired', 1), ev('monitor_webhook_silent', 6)]
    expect(stravaAlertFrom(events, NOW)).toMatch(/reconnecting/)
  })
})

describe('needsHrStreams', () => {
  const zones = [{ zone: 1, min: 94, max: 112, seconds: 960 }]

  it('skips streams when the stored zones match the current max HR', () => {
    expect(needsHrStreams({ has_heartrate: true, hr_zones: zones, hr_zones_max_hr_snapshot: 185 }, 185)).toBe(false)
  })
  it('loads them when the zones were computed at a different max HR', () => {
    expect(needsHrStreams({ has_heartrate: true, hr_zones: zones, hr_zones_max_hr_snapshot: 190 }, 185)).toBe(true)
  })
  it('loads them when no zones are stored', () => {
    expect(needsHrStreams({ has_heartrate: true, hr_zones: null, hr_zones_max_hr_snapshot: null }, 185)).toBe(true)
    expect(needsHrStreams({ has_heartrate: true, hr_zones: [], hr_zones_max_hr_snapshot: 185 }, 185)).toBe(true)
  })
  it('never loads them for an activity without heart rate', () => {
    expect(needsHrStreams({ has_heartrate: false, hr_zones: null }, 185)).toBe(false)
  })
  it('not for Whoop’s own zones (no snapshot, nothing to recompute from)', () => {
    const whoopZones = [{ zone: 1, min: null, max: null, seconds: 600 }]
    expect(needsHrStreams({ has_heartrate: true, hr_zones: whoopZones, hr_zones_max_hr_snapshot: null, whoop: { strain: 8 } }, 185)).toBe(false)
    // A Strava recording Whoop also caught keeps the app's rule.
    expect(needsHrStreams({ has_heartrate: true, hr_zones: zones, hr_zones_max_hr_snapshot: 190, whoop: { strain: 8 } }, 185)).toBe(true)
  })
})

describe('Whoop on Activity Detail', () => {
  it('tells Whoop’s zones from the app’s', () => {
    const z = [{ zone: 1, min: null, max: null, seconds: 600 }]
    expect(zonesAreWhoops({ whoop: { strain: 8 }, hr_zones: z, hr_zones_max_hr: null })).toBe(true)
    expect(zonesAreWhoops({ whoop: { strain: 8 }, hr_zones: z, hr_zones_max_hr: 185 })).toBe(false)
    expect(zonesAreWhoops({ whoop: null, hr_zones: z, hr_zones_max_hr: null })).toBe(false)
    expect(zonesAreWhoops({ whoop: { strain: 8 }, hr_zones: [], hr_zones_max_hr: null })).toBe(false)
  })
  it('formats strain like the Whoop app', () => {
    expect(formatStrain(14.676489)).toBe('14.7')
    expect(formatStrain(4)).toBe('4.0')
    expect(formatStrain(null)).toBeNull()
    expect(formatStrain(undefined)).toBeNull()
  })
  it('sums up a sync', () => {
    const base = { since: '', listed: 0, inserted: 0, adopted: 0, attached: 0, updated: 0, unchanged: 0, pending: 0, excluded: 0, skipped: 0, deleted: 0, more: false, errors: [] }
    expect(describeWhoopSync(base)).toBe('Up to date.')
    expect(describeWhoopSync({ ...base, inserted: 2, attached: 1 }))
      .toBe('Synced: 2 new workouts, 1 added to a workout from another device.')
    expect(describeWhoopSync({ ...base, adopted: 1, pending: 1 }))
      .toBe('Synced: 1 matched to Hevy log. 1 workout still being scored by Whoop.')
  })
})

describe('hasStravaId / isPreviewActivity', () => {
  it('reads string ids exactly', () => {
    expect(hasStravaId({ id: '9007199254740993' })).toBe(true)
    expect(hasStravaId({ id: '' })).toBe(false)
    expect(isPreviewActivity({ id: '-1' })).toBe(true)
    expect(isPreviewActivity({ id: '10000000001' })).toBe(false)
  })

  it('still reads numeric ids from caches written before ids were strings', () => {
    const legacy = (id: number) => ({ id } as unknown as { id: string })
    expect(hasStravaId(legacy(10000000001))).toBe(true)
    expect(hasStravaId(legacy(0))).toBe(false)
    expect(isPreviewActivity(legacy(-3))).toBe(true)
    expect(isPreviewActivity(legacy(0))).toBe(false)
  })
})
