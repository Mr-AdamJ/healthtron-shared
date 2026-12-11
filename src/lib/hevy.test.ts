import { describe, it, expect } from 'vitest'
import {
  HEVY_MATCH_TOLERANCE_S,
  bodyMeasurementRow,
  buildActivityFields,
  buildSetRows,
  catalogColumns,
  customExerciseFor,
  dateAndOffset,
  libraryExerciseFor,
  eventsSince,
  hevyActivityUuid,
  isAlreadyStored,
  matchExercise,
  orderEvents,
  pickLinkTarget,
  planCatalog,
  summarizeWorkout,
  templateFromWorkout,
  templateIdsOf,
  titleVariants,
  type CatalogExercise,
  type HevyEvent,
  type HevyTemplate,
  type HevyWorkout,
  type LibraryExercise,
  type TemplateInfo,
} from '../../supabase/functions/_shared/hevy.ts'

const TZ = 'America/Los_Angeles'

// A made-up workout, shaped as Hevy's API returns one.
// Weights are Hevy's kg conversions of what was entered in lb.
const pushDay: HevyWorkout = {
  id: 'a1b2c3d4-1111-4222-8333-444455556666',
  title: 'Push Day',
  routine_id: null,
  description: '',
  start_time: '2026-01-14T00:30:00+00:00',
  end_time: '2026-01-14T00:46:40+00:00',
  updated_at: '2026-01-14T00:47:00.000Z',
  created_at: '2026-01-14T00:47:00.000Z',
  exercises: [
    { index: 0, title: 'Warm Up', notes: null, exercise_template_id: '79EF4E4F', superset_id: null,
      sets: [{ index: 0, type: 'normal', weight_kg: null, reps: null, distance_meters: null, duration_seconds: 300, rpe: null }] },
    { index: 1, title: 'Bench Press (Barbell)', notes: null, exercise_template_id: '79D0BB3A', superset_id: null,
      sets: [
        { index: 0, type: 'warmup', weight_kg: 20.41168092460379, reps: 10 },
        { index: 1, type: 'normal', weight_kg: 29.4835391, reps: 10 },
        { index: 2, type: 'normal', weight_kg: 38.5553973, reps: 8 },
      ] },
    { index: 3, title: 'Chest Dip', notes: 'Lean forward a little', exercise_template_id: '6FCD7755', superset_id: null,
      sets: [{ index: 0, type: 'normal', weight_kg: null, reps: 6 }, { index: 1, type: 'normal', weight_kg: null, reps: 5 }] },
  ],
}

const templates = new Map<string, TemplateInfo>([
  ['79EF4E4F', { exerciseId: 'hevy-warm-up-79ef4e4f', type: 'duration' }],
  ['79D0BB3A', { exerciseId: 'barbell-bench-press', type: 'weight_reps' }],
  ['6FCD7755', { exerciseId: 'chest-dip', type: 'bodyweight_reps' }],
])

describe('dateAndOffset', () => {
  it('dates a session by the day it happened on at home', () => {
    // 00:30 UTC on Jan 14 is 4:30 PM PST on Jan 13.
    expect(dateAndOffset(pushDay.start_time, TZ)).toEqual({ localDate: '2026-01-13', utcOffsetS: -8 * 3600 })
    expect(dateAndOffset('2026-07-14T02:30:00Z', TZ)).toEqual({ localDate: '2026-07-13', utcOffsetS: -7 * 3600 })
    expect(dateAndOffset(pushDay.start_time, 'Europe/London')).toEqual({ localDate: '2026-01-14', utcOffsetS: 0 })
    expect(dateAndOffset('2026-07-14T20:30:00Z', 'Asia/Kolkata')).toEqual({ localDate: '2026-07-15', utcOffsetS: 5.5 * 3600 })
  })
})

describe('buildActivityFields', () => {
  it('makes a strength_training row dated at home', () => {
    const f = buildActivityFields(pushDay, TZ)
    expect(f).toMatchObject({
      provider: 'hevy',
      activity_type_id: 'strength_training',
      sport_type_raw: 'WeightTraining',
      name: 'Push Day',
      description: null,
      local_date: '2026-01-13',
      duration_s: 1000,
      elapsed_s: 1000,
      timezone: 'America/Los_Angeles',
    })
  })

  it('falls back to a generic name for an untitled workout', () => {
    expect(buildActivityFields({ ...pushDay, title: '  ' }, TZ).name).toBe('Strength Training')
  })
})

describe('summarizeWorkout', () => {
  it('counts volume over working sets only', () => {
    const s = summarizeWorkout(pushDay).hevy as Record<string, number>
    expect(s.exercises).toBe(3)
    expect(s.sets).toBe(6)
    expect(s.working_sets).toBe(5)
    // 29.484×10 + 38.555×8 = 603.3 kg; the 20.4 kg warm-up is left out.
    expect(s.volume_kg).toBe(603.3)
  })
})

describe('buildSetRows', () => {
  const rows = buildSetRows(pushDay, templates)

  it('writes one row per set, numbered per exercise', () => {
    expect(rows).toHaveLength(6)
    expect(rows.filter(r => r.exercise_id === 'barbell-bench-press').map(r => r.set_number)).toEqual([1, 2, 3])
    expect(rows.every(r => r.source === 'imported' && r.completed_at === pushDay.end_time)).toBe(true)
  })

  it('keeps Hevy weights, logs bodyweight reps as weight 0, and duration-only sets with no load', () => {
    const bench = rows.filter(r => r.exercise_id === 'barbell-bench-press')
    expect(bench[2].weight_kg).toBeCloseTo(38.5554, 4)
    expect(rows.filter(r => r.exercise_id === 'chest-dip').map(r => [r.weight_kg, r.reps])).toEqual([[0, 6], [0, 5]])
    const warm = rows.find(r => r.exercise_id === 'hevy-warm-up-79ef4e4f')!
    expect([warm.weight_kg, warm.reps, warm.duration_s]).toEqual([null, null, 300])
  })

  it('tags every row so a re-sync can find and replace it', () => {
    const meta = rows[1].metadata as Record<string, unknown>
    expect(meta).toMatchObject({
      provider: 'hevy',
      hevy_workout_id: pushDay.id,
      hevy_template_id: '79D0BB3A',
      exercise_title: 'Bench Press (Barbell)',
      exercise_index: 1,
      set_type: 'warmup',
    })
    const dip = rows.find(r => r.exercise_id === 'chest-dip')!.metadata as Record<string, unknown>
    expect(dip.exercise_notes).toBe('Lean forward a little')
  })

  it('keeps counting when an exercise comes back later in the workout', () => {
    const twice: HevyWorkout = {
      ...pushDay,
      exercises: [
        pushDay.exercises[1],
        { ...pushDay.exercises[1], index: 5, sets: [{ index: 0, type: 'normal', weight_kg: 30, reps: 8 }] },
      ],
    }
    expect(buildSetRows(twice, templates).map(r => r.set_number)).toEqual([1, 2, 3, 4])
  })

  it('starts after sets already logged in the app on the same workout', () => {
    const r = buildSetRows(pushDay, templates, new Map([['barbell-bench-press', 2]]))
    expect(r.filter(x => x.exercise_id === 'barbell-bench-press').map(x => x.set_number)).toEqual([3, 4, 5])
  })

  it('treats a weighted-bodyweight set as added load, and none entered as bodyweight', () => {
    const pullups: HevyWorkout = {
      ...pushDay,
      exercises: [{ index: 0, title: 'Pull Up (Weighted)', exercise_template_id: '729237D1', sets: [
        { index: 0, type: 'normal', weight_kg: 10, reps: 5 },
        { index: 1, type: 'normal', weight_kg: null, reps: 6 },
      ] }],
    }
    const r = buildSetRows(pullups, new Map([['729237D1', { exerciseId: 'pull-up', type: 'bodyweight_weighted' }]]))
    expect(r.map(x => [x.weight_kg, x.reps])).toEqual([[10, 5], [0, 6]])
  })

  it('stores assistance as metadata, not load', () => {
    const assisted: HevyWorkout = {
      ...pushDay,
      exercises: [{ index: 0, title: 'Pull Up (Assisted)', exercise_template_id: 'A1', sets: [{ index: 0, type: 'normal', weight_kg: 20, reps: 8 }] }],
    }
    const [row] = buildSetRows(assisted, new Map([['A1', { exerciseId: 'pull-up', type: 'bodyweight_assisted_reps' }]]))
    expect(row.weight_kg).toBe(0)
    expect((row.metadata as Record<string, unknown>).assist_kg).toBe(20)
  })

  it('leaves a weighted exercise with no weight entered as null, and skips unmapped templates', () => {
    const partial: HevyWorkout = {
      ...pushDay,
      exercises: [
        { index: 0, title: 'Bench Press (Barbell)', exercise_template_id: '79D0BB3A', sets: [{ index: 0, type: 'normal', weight_kg: null, reps: 10 }] },
        { index: 1, title: 'Mystery', exercise_template_id: 'ZZZ', sets: [{ index: 0, type: 'normal', weight_kg: 10, reps: 10 }] },
      ],
    }
    const r = buildSetRows(partial, templates)
    expect(r).toHaveLength(1)
    expect(r[0].weight_kg).toBeNull()
  })
})

describe('exercise matching', () => {
  const library: LibraryExercise[] = [
    { id: 'barbell-bench-press', name: 'Barbell Bench Press' },
    { id: 'dumbbell-bench-press', name: 'Dumbbell Bench Press' },
    { id: 'incline-bench-press', name: 'Incline Bench Press' },
    { id: 'chest-dip', name: 'Chest Dip', aliases: ['Dips (Chest Focused)'] },
    { id: 'barbell-back-squat', name: 'Barbell Back Squat' },
    { id: 'face-pull', name: 'Face Pull' },
  ]

  it('turns "Movement (Equipment)" around', () => {
    expect(titleVariants('Bench Press (Dumbbell)')).toEqual(['bench press dumbbell', 'dumbbell bench press'])
  })

  it('matches exact names, aliases and reversed titles', () => {
    expect(matchExercise({ id: 'x', title: 'Chest Dip' }, library)).toBe('chest-dip')
    expect(matchExercise({ id: 'x', title: 'Dips (Chest Focused)' }, library)).toBe('chest-dip')
    expect(matchExercise({ id: 'x', title: 'Bench Press (Dumbbell)' }, library)).toBe('dumbbell-bench-press')
    expect(matchExercise({ id: 'x', title: 'face pull' }, library)).toBe('face-pull')
  })

  it('uses the curated map for same-movement names that differ', () => {
    expect(matchExercise({ id: 'D04AC939', title: 'Squat (Barbell)' }, library)).toBe('barbell-back-squat')
  })

  it('never merges equipment variants by base name', () => {
    expect(matchExercise({ id: '07B38369', title: 'Incline Bench Press (Dumbbell)' }, library)).toBeNull()
  })

  it('ignores a curated id whose exercise is missing from the library', () => {
    expect(matchExercise({ id: 'C6272009', title: 'Deadlift (Barbell)' }, library)).toBeNull()
  })

  it('builds a custom exercise for the rest', () => {
    const row = customExerciseFor({
      id: '07B38369', title: 'Incline Bench Press (Dumbbell)', type: 'weight_reps', primary_muscle_group: 'chest', equipment: 'dumbbell',
    }, 'user-1')
    expect(row).toMatchObject({
      id: 'hevy-incline-bench-press-dumbbell-07b38369',
      name: 'Incline Bench Press (Dumbbell)',
      muscle_group: 'chest',
      modality: 'strength',
      is_custom: true,
      created_by: 'user-1',
    })
    const dip = customExerciseFor({ id: 'B1', title: 'Ring Dip', type: 'bodyweight_reps', primary_muscle_group: 'triceps' }, 'u')
    expect((dip.metadata as Record<string, unknown>).default_loading).toBe('bodyweight')
    expect(customExerciseFor({ id: 'D8F7F851', title: 'Cycling', type: 'distance_duration', primary_muscle_group: 'cardio' }, 'u').modality).toBe('cardio')
    expect(customExerciseFor({ id: 'Q', title: 'Hamstring Thing', primary_muscle_group: 'hamstrings' }, 'u').muscle_group).toBe('hamstrings_glutes')
  })

  it('falls back to the title the workout carries when Hevy has no template', () => {
    const t = templateFromWorkout('6FCD7755', [pushDay])
    expect(t).toMatchObject({ title: 'Chest Dip', type: 'reps_only' })
    expect(templateIdsOf([pushDay])).toEqual(['79EF4E4F', '79D0BB3A', '6FCD7755'])
  })
})

describe('exercise catalog', () => {
  const seed = (id: string, name: string, extra: Partial<CatalogExercise> = {}): CatalogExercise => ({
    id, name, aliases: [], muscle_group: 'chest', is_custom: false, created_by: null,
    primary_muscle: 'chest', secondary_muscles: ['triceps'], equipment: 'barbell', exercise_type: 'weight_reps',
    metadata: { muscles_source: 'seed' }, ...extra,
  })
  const bench: HevyTemplate = {
    id: '79D0BB3A', title: 'Bench Press (Barbell)', type: 'weight_reps', primary_muscle_group: 'chest',
    secondary_muscle_groups: ['triceps', 'shoulders'], equipment: 'barbell', is_custom: false,
  }

  it('keeps catalog columns inside the table vocabulary', () => {
    expect(catalogColumns({ ...bench, secondary_muscle_groups: ['triceps', 'chest', 'wings', 'triceps'], equipment: 'cable' }))
      .toEqual({ primary_muscle: 'chest', secondary_muscles: ['triceps'], equipment: null, exercise_type: 'weight_reps' })
  })

  it('gives built-in exercises a readable library id, clash-proofed', () => {
    const t: HevyTemplate = { id: 'AB12CD34EF', title: 'Hammer Curl (Dumbbell)', primary_muscle_group: 'biceps', equipment: 'dumbbell' }
    expect(libraryExerciseFor(t, new Set())).toMatchObject({
      id: 'hammer-curl-dumbbell', is_custom: false, created_by: null, primary_muscle: 'biceps', equipment: 'dumbbell',
    })
    expect(libraryExerciseFor(t, new Set(['hammer-curl-dumbbell'])).id).toBe('hammer-curl-dumbbell-ab12cd34')
  })

  it('adds what is new, refreshes seed muscles, and maps every template', () => {
    const lib = [seed('barbell-bench-press', 'Barbell Bench Press')]
    const curl: HevyTemplate = { id: 'C1', title: 'Hammer Curl (Dumbbell)', primary_muscle_group: 'biceps', secondary_muscle_groups: ['forearms'], equipment: 'dumbbell', type: 'weight_reps', is_custom: false }
    const mine: HevyTemplate = { id: 'U-99', title: 'My Sled Push', primary_muscle_group: 'quadriceps', equipment: 'other', type: 'weight_duration', is_custom: true }
    const plan = planCatalog([bench, curl, mine], lib, new Map(), 'user-1', new Set(['barbell-bench-press']))

    expect(plan.inserts.map(r => [r.id, r.is_custom, r.created_by])).toEqual([
      ['hammer-curl-dumbbell', false, null],
      ['hevy-my-sled-push-u99', true, 'user-1'],
    ])
    expect(plan.updates).toEqual([{
      id: 'barbell-bench-press', name: 'Barbell Bench Press', muscle_group: 'chest', is_custom: false, created_by: null,
      metadata: { muscles_source: 'hevy', hevy_template_id: '79D0BB3A' },
      primary_muscle: 'chest', secondary_muscles: ['triceps', 'shoulders'], equipment: 'barbell', exercise_type: 'weight_reps',
    }])
    expect(plan.mappings).toEqual([
      { templateId: '79D0BB3A', exerciseId: 'barbell-bench-press' },
      { templateId: 'C1', exerciseId: 'hammer-curl-dumbbell' },
      { templateId: 'U-99', exerciseId: 'hevy-my-sled-push-u99' },
    ])
    // Inputs untouched.
    expect(lib[0].metadata).toEqual({ muscles_source: 'seed' })
  })

  it('never re-matches a mapped template, and lets only the first template claim a seed row', () => {
    const pull = seed('pull-up', 'Pull-Up', { primary_muscle: 'lats', secondary_muscles: [] })
    const plain: HevyTemplate = { id: 'P0', title: 'Pull Up', primary_muscle_group: 'lats', secondary_muscle_groups: ['biceps'], equipment: 'none', type: 'bodyweight_reps' }
    const weighted: HevyTemplate = { id: '729237D1', title: 'Pull Up (Weighted)', primary_muscle_group: 'lats', secondary_muscle_groups: ['upper_back'], equipment: 'machine', type: 'bodyweight_weighted' }
    const plan = planCatalog([plain, weighted], [pull], new Map([['729237D1', 'pull-up']]), 'u', new Set(['pull-up']))
    expect(plan.inserts).toEqual([])
    expect(plan.updates).toHaveLength(1)
    expect(plan.updates[0]).toMatchObject({ secondary_muscles: ['biceps'], equipment: 'none', metadata: { hevy_template_id: 'P0' } })
    expect(plan.mappings.map(m => m.exerciseId)).toEqual(['pull-up', 'pull-up'])
  })

  it('leaves hand-set muscles alone and moves an imported built-in to the library', () => {
    const manual = seed('barbell-bench-press', 'Barbell Bench Press', { metadata: { muscles_source: 'manual' } })
    const boxJump: CatalogExercise = {
      id: 'hevy-box-jump-56092dd1', name: 'Box Jump', aliases: [], muscle_group: 'quads', is_custom: true, created_by: 'u',
      primary_muscle: 'quadriceps', secondary_muscles: ['glutes'], equipment: 'other', exercise_type: 'reps_only',
      metadata: { source: 'hevy', hevy_template_id: '56092DD1', muscles_source: 'hevy' },
    }
    const jump: HevyTemplate = { id: '56092DD1', title: 'Box Jump', primary_muscle_group: 'quadriceps', secondary_muscle_groups: ['hamstrings', 'glutes', 'calves'], equipment: 'other', type: 'reps_only', is_custom: false }
    const plan = planCatalog([bench, jump], [manual, boxJump], new Map([['56092DD1', 'hevy-box-jump-56092dd1']]), 'u', new Set())
    expect(plan.updates.map(u => [u.id, u.is_custom, u.created_by, u.secondary_muscles])).toEqual([
      ['hevy-box-jump-56092dd1', false, null, ['hamstrings', 'glutes', 'calves']],
    ])
    expect(plan.mappings[0]).toEqual({ templateId: '79D0BB3A', exerciseId: 'barbell-bench-press' })
  })

  it('every row in a batch has the same keys (PostgREST bulk writes)', () => {
    const t1: HevyTemplate = { id: 'A1', title: 'Thing One', is_custom: false }
    const t2: HevyTemplate = { id: 'B2', title: 'Thing Two', is_custom: true, primary_muscle_group: 'chest' }
    const { inserts } = planCatalog([t1, t2], [], new Map(), 'u', new Set())
    expect(Object.keys(inserts[0]).sort()).toEqual(Object.keys(inserts[1]).sort())
  })
})

describe('change feed', () => {
  it('resumes from the newest stored update or deletion, less a margin', () => {
    expect(eventsSince([])).toBe('1970-01-01T00:00:00Z')
    expect(eventsSince([
      { hevy_updated_at: '2026-01-14T00:47:00.000Z', deleted_at: null },
      { hevy_updated_at: null, deleted_at: '2026-11-12T08:00:00Z' },
    ])).toBe('2026-11-12T07:55:00Z')
  })

  it('applies events oldest first, keeping only each workout’s newest', () => {
    const w = (id: string, updated: string): HevyEvent => ({ type: 'updated', workout: { ...pushDay, id, updated_at: updated } })
    const ordered = orderEvents([
      w('b', '2026-11-12T00:00:00Z'),
      { type: 'deleted', id: 'a', deleted_at: '2026-11-11T00:00:00Z' },
      w('a', '2026-11-10T00:00:00Z'),
      w('c', '2026-01-13T00:00:00Z'),
    ])
    expect(ordered.map(e => (e.type === 'updated' ? `u:${e.workout.id}` : `d:${e.id}`))).toEqual(['u:c', 'd:a', 'u:b'])
  })
})

describe('isAlreadyStored', () => {
  const upd: HevyEvent = { type: 'updated', workout: pushDay }
  it('skips the same update of a live workout and a deletion already recorded', () => {
    expect(isAlreadyStored(upd, { hevy_updated_at: '2026-01-14T00:47:00+00:00', deleted_at: null })).toBe(true)
    expect(isAlreadyStored({ type: 'deleted', id: 'x' }, { hevy_updated_at: null, deleted_at: '2026-11-11T00:00:00Z' })).toBe(true)
  })
  it('keeps new workouts, newer edits and new deletions', () => {
    expect(isAlreadyStored(upd, undefined)).toBe(false)
    expect(isAlreadyStored(upd, { hevy_updated_at: '2026-01-13T00:00:00Z', deleted_at: null })).toBe(false)
    expect(isAlreadyStored(upd, { hevy_updated_at: '2026-01-14T00:47:00.000Z', deleted_at: '2026-11-11T00:00:00Z' })).toBe(false)
    expect(isAlreadyStored({ type: 'deleted', id: 'x' }, { hevy_updated_at: '2026-11-10T00:00:00Z', deleted_at: null })).toBe(false)
  })
})

describe('pickLinkTarget', () => {
  const start = pushDay.start_time
  const at = (offsetS: number) => new Date(Date.parse(start) + offsetS * 1000).toISOString()

  it('links to the watch recording of the same session', () => {
    const t = pickLinkTarget([
      { id: 'far', provider: 'strava', started_at: at(25 * 60), workout_id: null },
      { id: 'near', provider: 'strava', started_at: at(-4 * 60), workout_id: 'w' },
    ], start)
    expect(t?.id).toBe('near')
  })

  it('skips Hevy rows, rows already carrying a Hevy id, and anything outside the window', () => {
    expect(pickLinkTarget([{ id: 'h', provider: 'hevy', started_at: start, workout_id: null }], start)).toBeNull()
    expect(pickLinkTarget([{ id: 's', provider: 'strava', started_at: start, workout_id: null, external_ids: { strava: '1', hevy: 'other' } }], start)).toBeNull()
    expect(pickLinkTarget([{ id: 's', provider: 'strava', started_at: at(HEVY_MATCH_TOLERANCE_S + 1), workout_id: null }], start)).toBeNull()
  })
})

describe('hevyActivityUuid', () => {
  it('is stable, uuid-shaped, and distinct from Strava’s namespace', async () => {
    const a = await hevyActivityUuid(pushDay.id)
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    expect(await hevyActivityUuid(pushDay.id)).toBe(a)
    expect(await hevyActivityUuid('other')).not.toBe(a)
  })
})

describe('bodyMeasurementRow', () => {
  it('maps Hevy’s fields, naming the centimetre ones', () => {
    const r = bodyMeasurementRow('u', { date: '2026-11-14', weight_kg: 70.5, waist: 80, left_thigh: 55, fat_percent: null })!
    expect(r).toMatchObject({ user_id: 'u', date: '2026-11-14', weight_kg: 70.5, waist_cm: 80, left_thigh_cm: 55, fat_percent: null })
    expect(bodyMeasurementRow('u', { weight_kg: 80 })).toBeNull()
  })
})
