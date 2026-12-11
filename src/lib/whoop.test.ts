import { describe, it, expect } from 'vitest'
import {
  MIN_OVERLAP,
  WHOOP_HEVY_TOLERANCE_S,
  buildWhoopActivityFields,
  isAllowedRedirect,
  isExcludedWhoopSport,
  kilojouleToKcal,
  normalizeSport,
  overlapRatio,
  parseOffset,
  parseTokenResponse,
  partOfDay,
  pickWhoopTarget,
  resolveWhoopSport,
  verifyWhoopSignature,
  WHOOP_SIGNATURE_MAX_AGE_MS,
  whoopTimestampMs,
  whoopActivityUuid,
  whoopLocalTime,
  whoopMeta,
  whoopSignature,
  whoopZones,
  type WhoopCandidate,
  type WhoopWorkout,
} from '../../supabase/functions/_shared/whoop.ts'
import { APP_ORIGIN } from '../../supabase/functions/_shared/site.ts'

// A made-up ride, shaped as Whoop's API returns one.
const ride: WhoopWorkout = {
  id: 'a1b2c3d4-1111-4222-8333-444455556666',
  user_id: 12345678,
  created_at: '2026-01-18T19:00:00.000Z',
  updated_at: '2026-01-18T19:30:00.000Z',
  start: '2026-01-18T17:00:00.500Z',
  end: '2026-01-18T18:20:00.750Z',
  timezone_offset: '-08:00',
  sport_name: 'mountain-biking',
  score_state: 'SCORED',
  score: {
    strain: 12.345678,
    average_heart_rate: 130,
    max_heart_rate: 160,
    kilojoule: 2500.5,
    percent_recorded: 1,
    distance_meter: null,
    altitude_gain_meter: null,
    altitude_change_meter: null,
    zone_durations: {
      zone_zero_milli: 300250,
      zone_one_milli: 1200400,
      zone_two_milli: 1500600,
      zone_three_milli: 1200450,
      zone_four_milli: 600100,
      zone_five_milli: 0,
    },
  },
  sport_id: 57,
}

const swim: WhoopWorkout = {
  ...ride,
  id: 'swim-1',
  sport_name: 'swimming',
  sport_id: 33,
  start: '2026-01-20T01:10:00.000Z',
  end: '2026-01-20T01:45:00.000Z',
}

describe('sports', () => {
  it('normalizes Whoop sport names', () => {
    expect(normalizeSport('Mountain Biking')).toBe('mountain-biking')
    expect(normalizeSport('hiking/rucking')).toBe('hiking-rucking')
    expect(normalizeSport(null)).toBe('activity')
  })

  it('maps to Strava’s vocabulary so labels, icons and muscle profiles work', () => {
    expect(resolveWhoopSport('swimming')).toEqual({ key: 'swimming', raw: 'Swim', activityTypeId: 'swimming' })
    expect(resolveWhoopSport('weightlifting')).toMatchObject({ raw: 'WeightTraining', activityTypeId: 'strength_training' })
    expect(resolveWhoopSport('mountain-biking')).toMatchObject({ raw: 'MountainBikeRide', activityTypeId: 'cycling' })
  })

  it('never turns Whoop’s generic activity into strength training', () => {
    expect(resolveWhoopSport('activity')).toMatchObject({ raw: 'Activity', activityTypeId: 'other' })
    expect(resolveWhoopSport('something-new')).toMatchObject({ raw: 'Something New', activityTypeId: 'other' })
  })

  it('skips walks and things that aren’t workouts', () => {
    for (const s of ['walking', 'dog-walking', 'sauna', 'meditation', 'operations-flying', 'ice-bath']) {
      expect(isExcludedWhoopSport(s)).toBe(true)
    }
    for (const s of ['swimming', 'weightlifting', 'hiking-rucking', 'activity']) {
      expect(isExcludedWhoopSport(s)).toBe(false)
    }
  })
})

describe('time', () => {
  it('parses Whoop offsets', () => {
    expect(parseOffset('-08:00')).toBe(-28800)
    expect(parseOffset('+05:30')).toBe(19800)
    expect(parseOffset('Z')).toBe(0)
    expect(parseOffset('nonsense')).toBeNull()
    expect(parseOffset(null)).toBeNull()
  })

  it('dates a workout in the offset Whoop recorded', () => {
    expect(whoopLocalTime(ride)).toEqual({ localDate: '2026-01-18', localHour: 9, utcOffsetS: -28800 })
    // 5:10 pm Pacific is already the 20th in UTC.
    expect(whoopLocalTime(swim).localDate).toBe('2026-01-19')
  })

  it('falls back to the home zone without an offset', () => {
    expect(whoopLocalTime({ start: swim.start, timezone_offset: null })).toMatchObject({ localDate: '2026-01-19', utcOffsetS: -28800 })
    expect(whoopLocalTime({ start: swim.start, timezone_offset: null }, 'Europe/London')).toMatchObject({ localDate: '2026-01-20', utcOffsetS: 0 })
  })

  it('names by time of day like Strava', () => {
    expect([3, 9, 12, 15, 19, 22].map(partOfDay)).toEqual(['Night', 'Morning', 'Lunch', 'Afternoon', 'Evening', 'Night'])
  })
})

describe('whoopZones', () => {
  it('keeps Whoop’s zones 1–5 as Whoop counted them, unbounded', () => {
    expect(whoopZones(ride.score!)).toEqual([
      { zone: 1, min: null, max: null, seconds: 1200 },
      { zone: 2, min: null, max: null, seconds: 1501 },
      { zone: 3, min: null, max: null, seconds: 1200 },
      { zone: 4, min: null, max: null, seconds: 600 },
      { zone: 5, min: null, max: null, seconds: 0 },
    ])
  })

  it('is null without zone time', () => {
    expect(whoopZones(null)).toBeNull()
    expect(whoopZones({ zone_durations: { zone_zero_milli: 5000 } })).toBeNull()
  })
})

describe('buildWhoopActivityFields', () => {
  it('stores the ride the way Strava rows are stored', () => {
    const f = buildWhoopActivityFields(ride)
    expect(f).toMatchObject({
      provider: 'whoop',
      activity_type_id: 'cycling',
      sport_type_raw: 'MountainBikeRide',
      name: 'Morning Mountain Bike Ride',
      started_at: ride.start,
      ended_at: ride.end,
      local_date: '2026-01-18',
      utc_offset_s: -28800,
      duration_s: 4800,
      elapsed_s: 4800,
      distance_m: null,
      avg_hr: 130,
      max_hr: 160,
      has_heartrate: true,
      calories: 598,
      device_name: 'WHOOP',
    })
    // The ingest owns these.
    for (const k of ['id', 'user_id', 'workout_id', 'external_ids', 'hr_zones', 'metadata']) expect(f).not.toHaveProperty(k)
  })

  it('a swim and a lift', () => {
    expect(buildWhoopActivityFields(swim)).toMatchObject({ sport_type_raw: 'Swim', activity_type_id: 'swimming', name: 'Evening Swim' })
    expect(buildWhoopActivityFields({ ...swim, sport_name: 'weightlifting' }))
      .toMatchObject({ sport_type_raw: 'WeightTraining', activity_type_id: 'strength_training', name: 'Evening Weight Training' })
  })

  it('an unscorable workout keeps its times but no heart rate', () => {
    const f = buildWhoopActivityFields({ ...swim, score_state: 'UNSCORABLE' })
    expect(f).toMatchObject({ avg_hr: null, max_hr: null, has_heartrate: false, calories: null, duration_s: 2100 })
  })

  it('converts kJ to kcal', () => {
    expect(kilojouleToKcal(2500.5)).toBe(598)
  })
})

describe('whoopMeta', () => {
  it('keeps Whoop’s own numbers, strain included', () => {
    expect(whoopMeta(ride)).toMatchObject({
      workout_id: ride.id, sport_name: 'mountain-biking', strain: 12.345678, calories: 598,
      avg_hr: 130, max_hr: 160, score_state: 'SCORED',
      zone_ms: { zero: 300250, one: 1200400, two: 1500600, three: 1200450, four: 600100, five: 0 },
    })
  })
})

describe('overlapRatio', () => {
  it('is the overlap as a share of the shorter recording', () => {
    expect(overlapRatio('2026-01-01T10:00:00Z', '2026-01-01T11:00:00Z', '2026-01-01T10:30:00Z', '2026-01-01T10:45:00Z')).toBe(1)
    expect(overlapRatio('2026-01-01T10:00:00Z', '2026-01-01T11:00:00Z', '2026-01-01T10:30:00Z', '2026-01-01T11:30:00Z')).toBe(0.5)
    expect(overlapRatio('2026-01-01T10:00:00Z', '2026-01-01T11:00:00Z', '2026-01-01T12:00:00Z', '2026-01-01T13:00:00Z')).toBe(0)
  })

  it('is 0 for missing or empty intervals', () => {
    expect(overlapRatio('2026-01-01T10:00:00Z', null, '2026-01-01T10:00:00Z', '2026-01-01T11:00:00Z')).toBe(0)
    expect(overlapRatio('2026-01-01T10:00:00Z', '2026-01-01T10:00:00Z', '2026-01-01T10:00:00Z', '2026-01-01T11:00:00Z')).toBe(0)
  })
})

describe('pickWhoopTarget', () => {
  const cand = (o: Partial<WhoopCandidate>): WhoopCandidate => ({
    id: 'x', provider: 'strava', activity_type_id: 'cycling',
    started_at: '2026-01-18T16:58:30Z', ended_at: '2026-01-18T18:19:00Z',
    workout_id: 'w', deleted_at: null, external_ids: { strava: '1' }, ...o,
  })

  it('attaches to the Apple Watch (Strava) recording of the same ride', () => {
    expect(pickWhoopTarget([cand({ id: 'strava-ride' })], ride, 'cycling')).toMatchObject({ mode: 'attach', candidate: { id: 'strava-ride' } })
  })

  it('works from elapsed time when a row has no end', () => {
    expect(pickWhoopTarget([cand({ ended_at: null, elapsed_s: 4830 })], ride, 'cycling')?.mode).toBe('attach')
    expect(pickWhoopTarget([cand({ ended_at: null })], ride, 'cycling')).toBeNull()
  })

  it('ignores rows that barely overlap', () => {
    expect(pickWhoopTarget([cand({ started_at: '2026-01-18T18:10:00Z', ended_at: '2026-01-18T19:30:00Z' })], ride, 'cycling')).toBeNull()
    expect(MIN_OVERLAP).toBe(0.5)
  })

  it('never merges two Whoop workouts, nor a row that already has a Whoop id', () => {
    expect(pickWhoopTarget([cand({ provider: 'whoop' })], ride, 'cycling')).toBeNull()
    expect(pickWhoopTarget([cand({ external_ids: { strava: '1', whoop: 'other' } })], ride, 'cycling')).toBeNull()
  })

  it('prefers a live row; attaches to a deleted one rather than bring the session back', () => {
    expect(pickWhoopTarget([
      cand({ id: 'deleted', deleted_at: '2026-01-18T20:00:00Z' }),
      cand({ id: 'live', started_at: '2026-01-18T17:30:00Z' }),
    ], ride, 'cycling')?.candidate.id).toBe('live')
    expect(pickWhoopTarget([cand({ id: 'deleted', deleted_at: '2026-01-18T20:00:00Z' })], ride, 'cycling')?.candidate.id).toBe('deleted')
  })

  it('never attaches to a ride deleted on Strava: Whoop keeps its own row', () => {
    // The order-independent rule: had Whoop arrived first, Strava would have
    // adopted its row and the Strava-side delete kept it (other_source:whoop).
    const deletedOnStrava = cand({ id: 'strava-deleted', deleted_at: '2026-01-18T20:00:00Z', metadata: { source_deleted: 'strava' } })
    expect(pickWhoopTarget([deletedOnStrava], ride, 'cycling')).toBeNull()
    expect(pickWhoopTarget([deletedOnStrava, cand({ id: 'user-deleted', deleted_at: '2026-01-18T20:00:00Z' })], ride, 'cycling')
      ?.candidate.id).toBe('user-deleted')
  })

  it('prefers the bigger overlap', () => {
    expect(pickWhoopTarget([
      cand({ id: 'half', started_at: '2026-01-18T17:30:00Z', ended_at: '2026-01-18T19:10:00Z' }),
      cand({ id: 'full' }),
    ], ride, 'cycling')?.candidate.id).toBe('full')
  })

  describe('Hevy logs', () => {
    const lift: WhoopWorkout = { ...swim, sport_name: 'weightlifting', start: '2026-01-21T01:00:00Z', end: '2026-01-21T01:40:00Z' }
    const hevy = (o: Partial<WhoopCandidate>) => cand({
      id: 'hevy', provider: 'hevy', activity_type_id: 'strength_training',
      started_at: '2026-01-21T01:12:00Z', ended_at: '2026-01-21T01:50:00Z', external_ids: { hevy: 'h1' }, ...o,
    })

    it('adopts the Hevy log of the same lift', () => {
      expect(pickWhoopTarget([hevy({})], lift, 'strength_training')).toMatchObject({ mode: 'adopt', candidate: { id: 'hevy' } })
    })

    it('within the Hevy tolerance even with no overlap (a log saved late)', () => {
      const near = new Date(Date.parse(lift.start) + WHOOP_HEVY_TOLERANCE_S * 1000).toISOString()
      expect(pickWhoopTarget([hevy({ started_at: near, ended_at: null })], lift, 'strength_training')?.mode).toBe('adopt')
      const far = new Date(Date.parse(lift.start) + (WHOOP_HEVY_TOLERANCE_S + 60) * 1000).toISOString()
      expect(pickWhoopTarget([hevy({ started_at: far, ended_at: null })], lift, 'strength_training')).toBeNull()
    })

    it('only strength to strength, and never a deleted log', () => {
      expect(pickWhoopTarget([hevy({})], lift, 'swimming')).toBeNull()
      expect(pickWhoopTarget([hevy({ deleted_at: '2026-01-21T02:00:00Z' })], lift, 'strength_training')).toBeNull()
    })
  })
})

describe('OAuth', () => {
  it('only sends Whoop back to the app’s own origins', () => {
    expect(isAllowedRedirect(APP_ORIGIN)).toBe(true)
    expect(isAllowedRedirect('http://localhost:5174')).toBe(true)
    expect(isAllowedRedirect('https://evil.example')).toBe(false)
    expect(isAllowedRedirect(APP_ORIGIN + '/')).toBe(false)
    expect(isAllowedRedirect(undefined)).toBe(false)
  })

  it('turns a token response into stored tokens', () => {
    const now = Date.parse('2026-01-18T20:00:00Z')
    expect(parseTokenResponse({ access_token: 'a', refresh_token: 'r', expires_in: 3600, scope: 'offline read:workout' }, now))
      .toEqual({ access_token: 'a', refresh_token: 'r', expires_at: '2026-01-18T21:00:00.000Z' })
    expect(parseTokenResponse({ access_token: 'a' }, now)).toEqual({ access_token: 'a', refresh_token: null, expires_at: '2026-01-18T21:00:00.000Z' })
    expect(parseTokenResponse({ error: 'invalid_grant' }, now)).toBeNull()
    expect(parseTokenResponse(null, now)).toBeNull()
  })
})

describe('webhook signature', () => {
  const secret = 'test-client-secret'
  const ts = '1731700000000'
  const now = Number(ts) + 2_000 // received two seconds after Whoop signed it
  const body = '{"user_id":12345678,"id":"a1b2c3d4-1111-4222-8333-444455556666","type":"workout.updated","trace_id":"t1"}'

  it('accepts Whoop’s signature over timestamp + body', async () => {
    const sig = await whoopSignature(secret, ts, body)
    expect(sig).toMatch(/^[A-Za-z0-9+/]+=*$/)
    expect(await verifyWhoopSignature(secret, ts, body, sig, now)).toBe(true)
  })

  it('refuses a changed body, timestamp, secret, or a missing header', async () => {
    const sig = await whoopSignature(secret, ts, body)
    expect(await verifyWhoopSignature(secret, ts, body.replace('updated', 'deleted'), sig, now)).toBe(false)
    expect(await verifyWhoopSignature(secret, '1731700000001', body, sig, now)).toBe(false)
    expect(await verifyWhoopSignature('other-secret', ts, body, sig, now)).toBe(false)
    expect(await verifyWhoopSignature(secret, null, body, sig, now)).toBe(false)
    expect(await verifyWhoopSignature(secret, ts, body, null, now)).toBe(false)
    expect(await verifyWhoopSignature('', ts, body, sig, now)).toBe(false)
  })

  it('refuses a correctly signed delivery replayed later', async () => {
    const sig = await whoopSignature(secret, ts, body)
    const sent = Number(ts)
    expect(await verifyWhoopSignature(secret, ts, body, sig, sent + WHOOP_SIGNATURE_MAX_AGE_MS)).toBe(true)
    expect(await verifyWhoopSignature(secret, ts, body, sig, sent + WHOOP_SIGNATURE_MAX_AGE_MS + 1)).toBe(false)
    expect(await verifyWhoopSignature(secret, ts, body, sig, sent + 86_400_000)).toBe(false)
    // A clock running ahead of ours, within the window, is fine.
    expect(await verifyWhoopSignature(secret, ts, body, sig, sent - 60_000)).toBe(true)
    expect(await verifyWhoopSignature(secret, ts, body, sig, sent - WHOOP_SIGNATURE_MAX_AGE_MS - 1)).toBe(false)
  })

  it('reads the timestamp in milliseconds, or seconds', async () => {
    expect(whoopTimestampMs('1731700000000')).toBe(1731700000000)
    expect(whoopTimestampMs('1731700000')).toBe(1731700000000)
    expect(whoopTimestampMs(' 1731700000000 ')).toBe(1731700000000)
    expect(whoopTimestampMs('2026-01-18T17:00:00Z')).toBeNull()
    expect(whoopTimestampMs('-1731700000')).toBeNull()
    expect(whoopTimestampMs('')).toBeNull()
    expect(whoopTimestampMs(null)).toBeNull()
    const secondsTs = '1731700000'
    const sig = await whoopSignature(secret, secondsTs, body)
    expect(await verifyWhoopSignature(secret, secondsTs, body, sig, now)).toBe(true)
  })
})

describe('whoopActivityUuid', () => {
  it('is deterministic and uuid-shaped', async () => {
    const a = await whoopActivityUuid(ride.id)
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    expect(await whoopActivityUuid(ride.id)).toBe(a)
    expect(await whoopActivityUuid('other')).not.toBe(a)
  })
})
