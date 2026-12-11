import { describe, it, expect } from 'vitest'
import {
  buildActivityFields,
  buildStreamRows,
  computeStravaZones,
  endedAtOf,
  ianaTimezone,
  isExcludedSport,
  localDateOf,
  parseStravaJson,
  pickAdoptCandidate,
  resolveActivityType,
  stravaActivityUuid,
  stravaIdFrom,
  stravaIdOf,
  streamsToHRSamples,
  toEpochSeconds,
  pendingWebhookRetries,
  planStravaDelete,
  webhookSilentGap,
  ADOPT_TOLERANCE_S,
  HEVY_ADOPT_TOLERANCE_S,
  type AdoptCandidate,
  type DeleteContext,
  type StravaActivityRaw,
} from '../../supabase/functions/_shared/strava.ts'

describe('resolveActivityType', () => {
  it('maps Strava sport types onto the app vocabulary', () => {
    expect(resolveActivityType('WeightTraining')).toBe('strength_training')
    expect(resolveActivityType('Run')).toBe('run')
    expect(resolveActivityType('VirtualRide')).toBe('cycling')
    expect(resolveActivityType('HighIntensityIntervalTraining')).toBe('cardio')
    expect(resolveActivityType('Yoga')).toBe('yoga_mobility')
    expect(resolveActivityType('Pickleball')).toBe('sport')
  })
  it('falls back to other for unknown or missing types', () => {
    expect(resolveActivityType('Underwater Basket Weaving')).toBe('other')
    expect(resolveActivityType(null)).toBe('other')
  })
})

describe('isExcludedSport', () => {
  it('drops walks but keeps hikes', () => {
    expect(isExcludedSport('Walk')).toBe(true)
    expect(isExcludedSport('Hike')).toBe(false)
    expect(isExcludedSport('Run')).toBe(false)
    expect(isExcludedSport(undefined)).toBe(false)
  })
})

describe('dates', () => {
  const a = {
    start_date: '2026-07-14T02:30:00Z',       // 19:30 PDT on the 13th
    start_date_local: '2026-07-13T19:30:00Z', // wall clock, labelled Z
    elapsed_time: 3600,
  }
  it('takes the local date from start_date_local, not UTC', () => {
    expect(localDateOf(a)).toBe('2026-07-13')
  })
  it('derives ended_at from elapsed time', () => {
    expect(endedAtOf(a)).toBe('2026-07-14T03:30:00.000Z')
    expect(endedAtOf({ start_date: null, elapsed_time: 10 })).toBeNull()
  })
  it('strips the GMT prefix from Strava timezones', () => {
    expect(ianaTimezone('(GMT-08:00) America/Los_Angeles')).toBe('America/Los_Angeles')
    expect(ianaTimezone(null)).toBeNull()
  })
  it('parses backfill `after` values', () => {
    expect(toEpochSeconds('2026-07-01T00:00:00Z')).toBe(1782864000)
    expect(toEpochSeconds('nonsense')).toBeNull()
  })
})

describe('stravaActivityUuid', () => {
  it('is a deterministic, well-formed uuid', async () => {
    const a = await stravaActivityUuid('123456789')
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    expect(await stravaActivityUuid('123456789')).toBe(a)
    expect(await stravaActivityUuid('123456780')).not.toBe(a)
  })

  it('matches the uuid stored for an activity ingested while ids were numbers', async () => {
    // Computed once from the numeric id. If this changes, stored activities
    // would be imported a second time under a new id.
    expect(await stravaActivityUuid('10000000001')).toBe('ac8d8628-4e84-e7f7-ea45-a9081d094dae')
  })
})

// Strava may issue ids past 2^53 from 2027-06-01 (notice of 2026-11-21).
const BIG = '9007199254740993' // 2^53 + 1: JSON.parse alone rounds it to …992

describe('parseStravaJson', () => {
  it('keeps an integer too large for a JS number as its exact digits', () => {
    expect(JSON.parse(`{"id":${BIG}}`).id).toBe(9007199254740992)
    expect(parseStravaJson(`{"id":${BIG}}`)).toEqual({ id: BIG })
  })

  it('reaches ids nested in lists and webhook fields', () => {
    expect(parseStravaJson(`[{"id":${BIG},"athlete":{"id":${BIG}}}]`))
      .toEqual([{ id: BIG, athlete: { id: BIG } }])
    expect(parseStravaJson(`{"object_id":${BIG},"owner_id":12345,"aspect_type":"create"}`))
      .toEqual({ object_id: BIG, owner_id: 12345, aspect_type: 'create' })
  })

  it('leaves every other value as plain JSON.parse would', () => {
    const text = '{"id":10000000001,"distance":20000.5,"elev":-3,"big_float":1e21,"name":"9007199254740993","ok":true,"x":null}'
    expect(parseStravaJson(text)).toEqual(JSON.parse(text))
  })
})

describe('stravaIdFrom / stravaIdOf', () => {
  it('accepts exact numbers and digit strings, as strings', () => {
    expect(stravaIdFrom(10000000001)).toBe('10000000001')
    expect(stravaIdFrom('10000000001')).toBe('10000000001')
    expect(stravaIdFrom(BIG)).toBe(BIG)
    expect(stravaIdFrom('18446744073709551615')).toBe('18446744073709551615') // 2^64 − 1
  })

  it('rejects a rounded number rather than return a wrong id', () => {
    expect(stravaIdFrom(Number(BIG))).toBeNull()
  })

  it('rejects anything that is not a positive id', () => {
    for (const v of [0, -5, 1.5, NaN, '', '0', '012', '-5', 'abc', '1e5', null, undefined, {}]) {
      expect(stravaIdFrom(v)).toBeNull()
    }
  })

  it('prefers id_str, falling back to id', () => {
    expect(stravaIdOf({ id: Number(BIG), id_str: BIG })).toBe(BIG)
    expect(stravaIdOf({ id: 42 })).toBe('42')
    expect(stravaIdOf({ id: 42, id_str: null })).toBe('42')
    expect(stravaIdOf(null)).toBeNull()
  })
})

describe('buildActivityFields', () => {
  const raw: StravaActivityRaw = {
    id: 42,
    name: 'Evening Run',
    sport_type: 'Run',
    start_date: '2026-07-14T02:30:00Z',
    start_date_local: '2026-07-13T19:30:00Z',
    timezone: '(GMT-08:00) America/Los_Angeles',
    moving_time: 1800,
    elapsed_time: 1900,
    distance: 5000,
    average_heartrate: 150,
    map: { summary_polyline: 'abc' },
    start_latlng: [],
  }
  const f = buildActivityFields(raw)

  it('maps the core columns', () => {
    expect(f.provider).toBe('strava')
    expect(f.activity_type_id).toBe('run')
    expect(f.sport_type_raw).toBe('Run')
    expect(f.local_date).toBe('2026-07-13')
    expect(f.timezone).toBe('America/Los_Angeles')
    expect(f.duration_s).toBe(1800)
    expect(f.avg_hr).toBe(150)
    expect(f.summary_polyline).toBe('abc')
    expect(f.start_latlng).toBeNull() // empty array → null
  })

  it('never carries columns an update must not overwrite', () => {
    // workout_id: a null link is a deliberate user unlink.
    // external_ids / id: an adopted row keeps its identity and provenance.
    // hr_zones: only set when computed, so an HR-less copy can't erase them.
    for (const k of ['id', 'user_id', 'workout_id', 'external_ids', 'hr_zones', 'hr_zones_max_hr_snapshot', 'metadata']) {
      expect(f).not.toHaveProperty(k)
    }
  })

  it('falls back to type, then Workout, for the sport', () => {
    expect(buildActivityFields({ id: 1, type: 'Ride' }).sport_type_raw).toBe('Ride')
    expect(buildActivityFields({ id: 1 }).activity_type_id).toBe('strength_training')
  })
})

describe('buildStreamRows', () => {
  it('keeps only channels activity_streams accepts', () => {
    const rows = buildStreamRows('act', 'user', {
      time: { data: [0, 1, 2] },
      heartrate: { data: [100, 101, 102] },
      smo2: { data: [1] }, // not a valid channel
    })
    expect(rows.map(r => r.channel).sort()).toEqual(['heartrate', 'time'])
    expect(rows[0]).toMatchObject({ activity_id: 'act', user_id: 'user', sample_count: 3 })
  })
  it('handles missing streams', () => {
    expect(buildStreamRows('a', 'u', null)).toEqual([])
  })
})

// The zone math an earlier version used, kept verbatim so the shared
// implementation is held to the numbers already stored on older rows.
function legacyZones(time: number[], hr: number[], maxHR: number) {
  const zones = [
    { zone: 1, min: Math.round(maxHR * 0.50), max: Math.round(maxHR * 0.60) - 1, seconds: 0 },
    { zone: 2, min: Math.round(maxHR * 0.60), max: Math.round(maxHR * 0.70) - 1, seconds: 0 },
    { zone: 3, min: Math.round(maxHR * 0.70), max: Math.round(maxHR * 0.80) - 1, seconds: 0 },
    { zone: 4, min: Math.round(maxHR * 0.80), max: Math.round(maxHR * 0.90) - 1, seconds: 0 },
    { zone: 5, min: Math.round(maxHR * 0.90), max: -1, seconds: 0 },
  ]
  for (let i = 0; i < hr.length; i++) {
    const dt = i < time.length - 1 ? time[i + 1] - time[i] : 1
    if (hr[i] < zones[0].min) continue
    let assigned = false
    for (let z = 0; z < 4; z++) {
      if (hr[i] >= zones[z].min && hr[i] <= zones[z].max) { zones[z].seconds += dt; assigned = true; break }
    }
    if (!assigned) zones[4].seconds += dt
  }
  return zones
}

describe('computeStravaZones', () => {
  const start = '2026-07-14T02:30:00Z'

  it('matches the earlier zone math on a 1 Hz stream', () => {
    const n = 1800
    const time = Array.from({ length: n }, (_, i) => i)
    // Sweep 80 → 190 bpm so every zone (and below-zone-1) gets time.
    const hr = Array.from({ length: n }, (_, i) => Math.round(80 + (110 * i) / n))
    const shared = computeStravaZones({ time: { data: time }, heartrate: { data: hr } }, start, 185)
    expect(shared).toEqual(legacyZones(time, hr, 185))
  })

  it('returns null without heart-rate data', () => {
    expect(computeStravaZones({ time: { data: [0, 1] } }, start, 185)).toBeNull()
    expect(computeStravaZones(null, start, 185)).toBeNull()
  })

  it('converts stream offsets into timestamped samples', () => {
    const s = streamsToHRSamples({ time: { data: [0, 5] }, heartrate: { data: [120, 130] } }, start)
    expect(s).toEqual([
      { t: '2026-07-14T02:30:00.000Z', v: 120 },
      { t: '2026-07-14T02:30:05.000Z', v: 130 },
    ])
  })
})

describe('pickAdoptCandidate', () => {
  const start = '2026-07-14T02:30:00Z'
  const at = (offsetS: number) => new Date(new Date(start).getTime() + offsetS * 1000).toISOString()
  const cand = (o: Partial<AdoptCandidate>): AdoptCandidate => ({
    id: 'x', provider: 'apple_health', activity_type_id: 'run', started_at: start, workout_id: null, ...o,
  })

  it('adopts the retired provider row for the same session', () => {
    expect(pickAdoptCandidate([cand({ id: 'ah' })], start, 'run')?.id).toBe('ah')
  })

  it('only adopts rows from the retired providers', () => {
    expect(pickAdoptCandidate([cand({ provider: 'google_health', id: 'gh' })], start, 'run')?.id).toBe('gh')
    expect(pickAdoptCandidate([cand({ provider: 'strava' })], start, 'run')).toBeNull()
    expect(pickAdoptCandidate([cand({ provider: 'manual' })], start, 'run')).toBeNull()
  })

  it('ignores rows outside the tolerance', () => {
    expect(pickAdoptCandidate([cand({ started_at: at(ADOPT_TOLERANCE_S + 1) })], start, 'run')).toBeNull()
    expect(pickAdoptCandidate([cand({ started_at: at(-ADOPT_TOLERANCE_S) })], start, 'run')).not.toBeNull()
  })

  it('prefers a linked row, then a matching type, then the closest start', () => {
    const picked = pickAdoptCandidate([
      cand({ id: 'close-unlinked', started_at: at(1) }),
      cand({ id: 'linked', started_at: at(90), workout_id: 'w1' }),
    ], start, 'run')
    expect(picked?.id).toBe('linked')

    expect(pickAdoptCandidate([
      cand({ id: 'other-type', activity_type_id: 'cardio' }),
      cand({ id: 'same-type', started_at: at(30) }),
    ], start, 'run')?.id).toBe('same-type')

    expect(pickAdoptCandidate([
      cand({ id: 'far', started_at: at(60) }),
      cand({ id: 'near', started_at: at(-5) }),
    ], start, 'run')?.id).toBe('near')
  })

  it('prefers a live row, but adopts a deleted one rather than resurrect it', () => {
    expect(pickAdoptCandidate([
      cand({ id: 'deleted-linked', deleted_at: '2026-07-20T00:00:00Z', workout_id: 'w1' }),
      cand({ id: 'live', started_at: at(60) }),
    ], start, 'run')?.id).toBe('live')
    expect(pickAdoptCandidate([
      cand({ id: 'deleted', deleted_at: '2026-07-20T00:00:00Z' }),
    ], start, 'run')?.id).toBe('deleted')
  })

  it('still adopts across a type mismatch (vocabularies disagree at the edges)', () => {
    expect(pickAdoptCandidate([cand({ id: 'hiit', activity_type_id: 'cardio' })], start, 'strength_training')?.id).toBe('hiit')
  })

  describe('Hevy rows', () => {
    const hevy = (o: Partial<AdoptCandidate>) =>
      cand({ provider: 'hevy', activity_type_id: 'strength_training', id: 'hevy', ...o })

    it('a strength recording adopts the Hevy log of the same session, minutes apart', () => {
      expect(pickAdoptCandidate([hevy({ started_at: at(12 * 60) })], start, 'strength_training')?.id).toBe('hevy')
      expect(pickAdoptCandidate([hevy({ started_at: at(-HEVY_ADOPT_TOLERANCE_S) })], start, 'strength_training')?.id).toBe('hevy')
      expect(pickAdoptCandidate([hevy({ started_at: at(HEVY_ADOPT_TOLERANCE_S + 1) })], start, 'strength_training')).toBeNull()
    })

    it('only for strength on both sides', () => {
      expect(pickAdoptCandidate([hevy({})], start, 'run')).toBeNull()
      expect(pickAdoptCandidate([hevy({ activity_type_id: 'cardio' })], start, 'strength_training')).toBeNull()
    })

    it('never a deleted Hevy row: deleting the log says nothing about the recording', () => {
      expect(pickAdoptCandidate([hevy({ deleted_at: '2026-07-20T00:00:00Z' })], start, 'strength_training')).toBeNull()
    })

    it('keeps the ±120 s rule for the retired providers', () => {
      expect(pickAdoptCandidate([cand({ started_at: at(10 * 60) })], start, 'strength_training')).toBeNull()
    })
  })

  describe('Whoop rows', () => {
    // One ride, recorded by a watch (→ Strava) and by Whoop.
    const rideStart = '2026-01-18T16:58:30Z'
    const rideEnd = '2026-01-18T18:19:00Z'
    const whoop = (o: Partial<AdoptCandidate>) => cand({
      provider: 'whoop', activity_type_id: 'cycling', id: 'whoop',
      started_at: '2026-01-18T17:00:00.500Z', ended_at: '2026-01-18T18:20:00.750Z', ...o,
    })

    it('adopts the Whoop recording of the same session by overlap, past the ±120 s start rule', () => {
      expect(pickAdoptCandidate([whoop({})], rideStart, 'cycling', rideEnd)?.id).toBe('whoop')
      // Whoop detected the ride five minutes late: still most of it.
      expect(pickAdoptCandidate([whoop({ started_at: '2026-01-18T17:03:30Z' })], rideStart, 'cycling', rideEnd)?.id).toBe('whoop')
    })

    it('whatever Whoop called it (its generic "Activity" is other)', () => {
      expect(pickAdoptCandidate([whoop({ activity_type_id: 'other' })], rideStart, 'cycling', rideEnd)?.id).toBe('whoop')
    })

    it('not a Whoop workout that only brushes the recording', () => {
      expect(pickAdoptCandidate([whoop({ started_at: '2026-01-18T18:10:00Z', ended_at: '2026-01-18T19:30:00Z' })],
        rideStart, 'cycling', rideEnd)).toBeNull()
    })

    it('needs both ends: no end time, no overlap, no adoption', () => {
      expect(pickAdoptCandidate([whoop({})], rideStart, 'cycling', null)).toBeNull()
      expect(pickAdoptCandidate([whoop({ ended_at: null })], rideStart, 'cycling', rideEnd)).toBeNull()
    })

    it('prefers a live row; a deleted Whoop row is adopted and stays deleted', () => {
      expect(pickAdoptCandidate([
        whoop({ id: 'deleted', deleted_at: '2026-01-18T20:00:00Z' }),
        whoop({ id: 'live', started_at: '2026-01-18T17:25:00Z' }),
      ], rideStart, 'cycling', rideEnd)?.id).toBe('live')
      expect(pickAdoptCandidate([whoop({ id: 'deleted', deleted_at: '2026-01-18T20:00:00Z' })],
        rideStart, 'cycling', rideEnd)?.id).toBe('deleted')
    })

    it('never adopts a row deleted in Whoop: the watch copy gets its own row', () => {
      const deletedInWhoop = whoop({ deleted_at: '2026-01-18T20:00:00Z', metadata: { whoop: {}, source_deleted: 'whoop' } })
      expect(pickAdoptCandidate([deletedInWhoop], rideStart, 'cycling', rideEnd)).toBeNull()
      // Deleted by the user in HealthTRON (no marker) still hides the session.
      expect(pickAdoptCandidate([deletedInWhoop, whoop({ id: 'user-deleted', deleted_at: '2026-01-18T20:00:00Z' })],
        rideStart, 'cycling', rideEnd)?.id).toBe('user-deleted')
    })
  })
})

describe('webhookSilentGap', () => {
  const sync = (mode: string, inserted: number) => ({ kind: 'sync_ok', payload: { mode, inserted } })

  it('counts activities routine pulls stored while push delivered nothing', () => {
    expect(webhookSilentGap([sync('app', 1), sync('cron', 2), sync('cron', 0)])).toBe(3)
    expect(webhookSilentGap([{ kind: 'sync_partial', payload: { mode: 'app', inserted: 1 } }])).toBe(1)
  })

  it('is zero once ANY delivery proves the webhook alive', () => {
    // A pull that beat the webhook by seconds: the webhook still logs, as unchanged.
    for (const kind of ['webhook_processed', 'webhook_skipped', 'webhook_error', 'webhook_invalid']) {
      expect(webhookSilentGap([sync('app', 1), { kind, payload: null }])).toBe(0)
    }
  })

  it('ignores backfills — inserting is their job', () => {
    expect(webhookSilentGap([sync('backfill', 18)])).toBe(0)
  })

  it('does not count forgeable or unrelated events as delivery', () => {
    expect(webhookSilentGap([sync('cron', 1), { kind: 'webhook_unauthorized', payload: null }])).toBe(1)
  })

  it('tolerates missing payloads', () => {
    expect(webhookSilentGap([{ kind: 'sync_ok', payload: null }])).toBe(0)
  })
})

describe('pendingWebhookRetries', () => {
  const ev = (kind: string, payload: Record<string, unknown> | null) => ({ kind, payload })

  it('keeps a failed update pending even after its create was processed', () => {
    // The create was stored, then Strava answered both updates with a 500.
    expect(pendingWebhookRetries([
      ev('webhook_processed', { object_id: 10000000002, aspect_type: 'create' }),
      ev('webhook_error', { object_id: 10000000002, aspect_type: 'update', error: 'strava_detail_500' }),
      ev('webhook_error', { object_id: 10000000002, aspect_type: 'update', error: 'strava_detail_500' }),
    ])).toEqual(['10000000002'])
  })

  it('clears once Strava redelivers successfully', () => {
    expect(pendingWebhookRetries([
      ev('webhook_error', { object_id: 1, error: 'strava_detail_500' }),
      ev('webhook_processed', { object_id: 1, outcome: 'updated' }),
    ])).toEqual([])
  })

  it('clears on a successful retry, but not a failed one', () => {
    expect(pendingWebhookRetries([
      ev('webhook_error', { object_id: 1 }),
      ev('webhook_retried', { object_id: 1, outcome: 'updated' }),
      ev('webhook_error', { object_id: 2 }),
      ev('webhook_retried', { object_id: 2, error: 'strava_detail_500' }),
    ])).toEqual(['2'])
  })

  it('treats a rate-limited delivery as failed', () => {
    expect(pendingWebhookRetries([ev('webhook_error', { object_id: 3, reason: 'rate_limited' })])).toEqual(['3'])
  })

  it('ignores events without a usable object id, and lists each id once', () => {
    expect(pendingWebhookRetries([
      ev('webhook_error', { reason: 'STRAVA_WEBHOOK_SECRET not set' }),
      ev('webhook_error', null),
      ev('webhook_error', { object_id: 'abc' }),
      ev('webhook_error', { object_id: 5 }),
      ev('webhook_error', { object_id: 4 }),
      ev('webhook_error', { object_id: 5 }),
    ])).toEqual(['5', '4'])
  })

  it('treats rows logged as numbers and as strings as the same activity', () => {
    // Older rows hold numbers; later rows hold strings.
    expect(pendingWebhookRetries([
      ev('webhook_error', { object_id: 10000000001 }),
      ev('webhook_error', { object_id: BIG }),
      ev('webhook_retried', { object_id: '10000000001', outcome: 'updated' }),
    ])).toEqual([BIG])
  })
})

describe('planStravaDelete', () => {
  // A ride recorded by accident, deleted on Strava, with
  // only the workout the import created for it.
  const plain = (over: Partial<DeleteContext> = {}): DeleteContext => ({
    activity: { external_ids: { strava: '10000000003' }, metadata: {} },
    activityTags: 0,
    activityNotes: 0,
    workout: {
      source: 'imported', rpe: null, notes: null, metadata: {},
      fitness_plan_id: null, program_id: null, parent_workout_id: null,
    },
    workoutSets: 0,
    workoutTags: 0,
    workoutNotes: 0,
    otherActivities: 0,
    ...over,
  })
  const withWorkout = (w: Partial<NonNullable<DeleteContext['workout']>>) =>
    plain({ workout: { ...plain().workout!, ...w } })

  it('deletes a plain import and the workout made for it', () => {
    expect(planStravaDelete(plain())).toEqual({ action: 'delete', deleteWorkout: true })
  })

  it('deletes an unlinked activity without touching any workout', () => {
    expect(planStravaDelete(plain({ workout: null }))).toEqual({ action: 'delete', deleteWorkout: false })
  })

  it('keeps the workout when another live activity still backs it', () => {
    expect(planStravaDelete(plain({ otherActivities: 1 }))).toEqual({ action: 'delete', deleteWorkout: false })
  })

  it("keeps both when the activity completed the user's planned workout", () => {
    expect(planStravaDelete(withWorkout({ source: 'planned' }))).toEqual({ action: 'keep', reasons: ['planned_workout'] })
  })

  it('keeps both when sets were logged against the workout', () => {
    expect(planStravaDelete(plain({ workoutSets: 1 }))).toEqual({ action: 'keep', reasons: ['logged_sets'] })
  })

  it('keeps both when the row also holds another provider’s session', () => {
    const hevy = plain({ activity: { external_ids: { strava: '1', hevy: 'h1' }, metadata: {} } })
    expect(planStravaDelete(hevy)).toEqual({ action: 'keep', reasons: ['other_source:hevy'] })
    // Whoop strain lives in activities.metadata, which Strava never writes.
    const whoop = plain({ activity: { external_ids: { strava: '1' }, metadata: { whoop: { strain: 9 } } } })
    expect(planStravaDelete(whoop)).toEqual({ action: 'keep', reasons: ['activity_metadata'] })
  })

  it('keeps both when the user added anything, and names every reason', () => {
    const plan = planStravaDelete(plain({
      activityTags: 1,
      activityNotes: 1,
      workout: { ...plain().workout!, rpe: 7, notes: 'legs heavy', metadata: { hevy: {} }, fitness_plan_id: 'p1' },
      workoutTags: 1,
    }))
    expect(plan).toEqual({
      action: 'keep',
      reasons: ['activity_tags', 'activity_notes', 'workout_rpe', 'workout_notes', 'workout_tags', 'workout_metadata', 'plan_link'],
    })
  })

  it('treats blank workout notes as nothing added', () => {
    expect(planStravaDelete(withWorkout({ notes: '  ' }))).toEqual({ action: 'delete', deleteWorkout: true })
  })
})
