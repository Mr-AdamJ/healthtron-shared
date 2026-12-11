import { describe, it, expect } from 'vitest'
import { formatClock, formatPrevious, gymProgress, gymRows, gymSummary, isBodyweight, libraryMatch, liftExercises, nextSetType, planReps, setCount, swapDiscardsLogs, tickValues } from './gymSession'
import { liftSources, type WorkoutDay } from './workoutPlan'
import type { ExerciseLogLocal } from '../store/workoutStore'
import type { LibraryExercise } from './exerciseLibrary'

const bench = { name: 'Bench Press', sets: 3, reps: '8', rest: '90s', notes: '' }
const last = { weights: [45, 95, 95], reps: [12, 10, 10], types: ['warmup' as const, null, null] }

const log = (over: Partial<ExerciseLogLocal> = {}): ExerciseLogLocal => ({
  exercise_name: 'Bench Press', planned_sets: 3, planned_reps: '8', rest: '90s',
  weights_lbs: [], reps: [], completed: false, notes: '', ...over,
})

const lib = (over: Partial<LibraryExercise> = {}): LibraryExercise => ({
  id: 'barbell-bench-press', name: 'Bench Press (Barbell)', description: '', muscleGroup: 'chest', isCustom: false,
  primaryMuscle: 'chest', secondaryMuscles: ['triceps'], equipment: 'barbell', exerciseType: 'weight_reps',
  modality: 'strength', aliases: ['Bench Press'], ...over,
})

describe('gym mode set table', () => {
  it('numbers working sets and letters the rest, carrying last session’s types', () => {
    const rows = gymRows(bench, undefined, last)
    expect(rows.map(r => r.label)).toEqual(['W', '1', '2'])
    expect(rows.map(r => r.previous)).toEqual(['45 × 12', '95 × 10', '95 × 10'])
    expect(rows[1]).toMatchObject({ weight: null, reps: null, hintWeight: 95, hintReps: 10, done: false })
  })

  it('today’s choices win over last session’s', () => {
    const rows = gymRows(bench, log({ weights_lbs: [50, 100, null], reps: [10, 8, null], setTypes: ['normal', 'dropset', null], setsCompleted: [true, false, false] }), last)
    expect(rows.map(r => r.label)).toEqual(['1', 'D', '3'])
    expect(rows[0]).toMatchObject({ weight: 50, reps: 10, done: true, type: 'normal' })
  })

  it('locks only the sets logged in Hevy', () => {
    const rows = gymRows(bench, log({ weights_lbs: [95, 95, null], reps: [10, 9, null], setsCompleted: [true, true, false], importedSets: [false, true] }), last)
    expect(rows.map(r => r.locked)).toEqual([false, true, false])
    expect(gymRows(bench, undefined, last).every(r => !r.locked)).toBe(true)
  })

  it('falls back to the plan for row count and reps', () => {
    const rows = gymRows(bench, undefined, undefined)
    expect(rows).toHaveLength(3)
    expect(rows[0]).toMatchObject({ previous: '—', hintWeight: null, hintReps: 8 })
    expect(planReps('8-10')).toBeNull()
    expect(planReps(12)).toBe(12)
  })

  it('counts rows: today’s, else last session’s, else the plan’s', () => {
    expect(setCount(bench, log({ weights_lbs: [1, 2, 3, 4] }), last)).toBe(4)
    expect(setCount(bench, undefined, { weights: [1, 2], reps: [1, 2] })).toBe(2)
    expect(setCount({ sets: 0 }, undefined, undefined)).toBe(1)
  })

  it('ticking an empty set uses last session, and 0 lb for bodyweight', () => {
    const [w, one] = gymRows(bench, undefined, last)
    expect(tickValues(one, false)).toEqual({ weight: 95, reps: 10 })
    expect(tickValues({ ...w, hintWeight: null }, true)).toEqual({ weight: 0, reps: 12 })
    expect(tickValues({ ...w, hintWeight: null, hintReps: null }, false)).toEqual({ weight: null, reps: null })
  })

  it('formats previous sets, bodyweight included', () => {
    expect(formatPrevious(0, 12)).toBe('BW × 12')
    expect(formatPrevious(null, 8)).toBe('— × 8')
    expect(formatPrevious(null, null)).toBe('—')
  })

  it('cycles set types', () => {
    expect(['normal', 'warmup', 'dropset', 'failure'].map(t => nextSetType(t as never))).toEqual(['warmup', 'dropset', 'failure', 'normal'])
  })
})

describe('gym mode progress and summary', () => {
  const logs = {
    'Bench Press': log({ weights_lbs: [45, 95, 100], reps: [12, 10, 8], setTypes: ['warmup', null, 'normal'], setsCompleted: [true, true, true] }),
    'Pull-Up': log({ exercise_name: 'Pull-Up', weights_lbs: [0], reps: [6], setsCompleted: [true] }),
  }
  const exercises = [bench, { ...bench, name: 'Pull-Up' }, { ...bench, name: 'Cable Fly' }]

  it('counts exercises and sets', () => {
    expect(gymProgress(exercises, logs, null)).toEqual({ exercisesStarted: 2, exercisesDone: 2, setsDone: 4, setsTotal: 7 })
  })

  it('leaves warm-ups out of working sets and volume', () => {
    expect(gymSummary(exercises, logs)).toEqual({
      workingSets: 3, warmups: 1, volume: 95 * 10 + 100 * 8,
      perExercise: [{ name: 'Bench Press', sets: 3 }, { name: 'Pull-Up', sets: 1 }],
    })
  })

  it('formats the clock', () => {
    expect(formatClock(245)).toBe('4:05')
    expect(formatClock(3729)).toBe('1:02:09')
    expect(formatClock(-5)).toBe('0:00')
  })
})

describe('gym mode library lookups', () => {
  it('matches by pinned id, then name, then alias', () => {
    const library = [lib(), lib({ id: 'pull-up', name: 'Pull Up', aliases: ['Pull-Up'], exerciseType: 'bodyweight_reps', equipment: 'none' })]
    expect(libraryMatch({ name: 'whatever', exerciseId: 'pull-up' }, library)?.id).toBe('pull-up')
    expect(libraryMatch({ name: 'bench press (barbell)' }, library)?.id).toBe('barbell-bench-press')
    expect(libraryMatch({ name: 'Bench Press' }, library)?.id).toBe('barbell-bench-press')
    expect(libraryMatch({ name: 'Zercher Squat' }, library)).toBeUndefined()
  })

  it('knows bodyweight exercises', () => {
    expect(isBodyweight(lib({ exerciseType: 'bodyweight_reps' }))).toBe(true)
    // Hevy's Chest Dip: reps only, filed under machine.
    expect(isBodyweight(lib({ exerciseType: 'reps_only', equipment: 'machine' }))).toBe(true)
    expect(isBodyweight(lib({ exerciseType: 'weight_reps', equipment: 'none' }))).toBe(true)
    expect(isBodyweight(lib())).toBe(false)
    expect(isBodyweight(undefined)).toBe(false)
  })
})

describe('gym mode exercise list', () => {
  const row = { name: 'Row', sets: 3, reps: '10', rest: '60s', notes: '', exerciseId: 'ex-row' }

  it('lists the plan, then added exercises, then any other exercise with sets today', () => {
    const list = liftExercises(
      [{ ...bench, exerciseId: 'ex-bench' }, { ...bench, name: '  ' }, row],
      [{ name: 'Face Pull', exerciseId: 'ex-face' }],
      {
        Dips: log({ exercise_name: 'Dips', exercise_id: 'ex-dips', weights_lbs: [0], reps: [12] }),
        Curl: log({ exercise_name: 'Curl', weights_lbs: [null], reps: [null] }),
      },
    )
    expect(list.map(e => e.name)).toEqual(['Bench Press', 'Row', 'Face Pull', 'Dips'])
    expect(list.map(e => !!e.added)).toEqual([false, false, true, false])
    expect(list[2]).toMatchObject({ exerciseId: 'ex-face', reps: '' })
    expect(list[3]).toMatchObject({ exerciseId: 'ex-dips' })
  })

  it('lists an exercise once, matched by name or library id', () => {
    const list = liftExercises(
      [row],
      [{ name: 'Seated Row', exerciseId: 'ex-row' }, { name: 'Row' }],
      { 'Cable Row': log({ exercise_name: 'Cable Row', exercise_id: 'ex-row', weights_lbs: [80], reps: [10] }) },
    )
    // The plan's row, under the name its sets were logged with (below); the
    // added 'Row' still counts as listed.
    expect(list.map(e => e.name)).toEqual(['Cable Row'])
  })

  // Rows look their log up by name: under the plan's name, sets restored
  // (or imported from Hevy) under the library's name showed empty.
  it('shows sets logged under another name for the same exercise on its row', () => {
    const logs: Record<string, ExerciseLogLocal> = {
      'Bench Press (Barbell)': log({ exercise_name: 'Bench Press (Barbell)', exercise_id: 'ex-bench', weights_lbs: [95], reps: [9], importedSets: [true] }),
    }
    const list = liftExercises([{ ...bench, exerciseId: 'ex-bench' }], [{ name: 'Fly', exerciseId: 'ex-bench' }], logs)
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ name: 'Bench Press (Barbell)', exerciseId: 'ex-bench', sets: 3, reps: '8' })
    expect(gymRows(list[0], logs[list[0].name], undefined)[0]).toMatchObject({ weight: 95, reps: 9, locked: true })

    const addedOnly = liftExercises([], [{ name: 'Bench', exerciseId: 'ex-bench' }], logs)
    expect(addedOnly.map(e => [e.name, e.added])).toEqual([['Bench Press (Barbell)', true]])
  })

  it('keeps the plan’s name when its own log has sets, or the other log has none', () => {
    const own = log({ exercise_id: 'ex-bench', weights_lbs: [100], reps: [8] })
    const other = log({ exercise_name: 'Bench Press (Barbell)', exercise_id: 'ex-bench', weights_lbs: [95], reps: [9] })
    expect(liftExercises([{ ...bench, exerciseId: 'ex-bench' }], undefined,
      { 'Bench Press': own, 'Bench Press (Barbell)': other }).map(e => e.name)).toEqual(['Bench Press'])
    expect(liftExercises([{ ...bench, exerciseId: 'ex-bench' }], undefined,
      { 'Bench Press (Barbell)': { ...other, weights_lbs: [null], reps: [null] } }).map(e => e.name)).toEqual(['Bench Press'])
    expect(liftExercises([bench], undefined, { 'Bench Press (Barbell)': other }).map(e => e.name))
      .toEqual(['Bench Press', 'Bench Press (Barbell)'])
  })

  it('a day swap discards only a strength day’s own sets', () => {
    const logs = { 'Bench Press': log({ weights_lbs: [95], reps: [10], setsCompleted: [true] }) }
    expect(swapDiscardsLogs(true, logs)).toBe(true)
    // A run, ride or rest day's logs are the lift done alongside it.
    expect(swapDiscardsLogs(false, logs)).toBe(false)
    expect(swapDiscardsLogs(true, { 'Bench Press': log({ weights_lbs: [null], reps: [null] }) })).toBe(false)
    expect(swapDiscardsLogs(true, { 'Bench Press': log({ setsCompleted: [true] }) })).toBe(true)
  })

  it('a blank lift is only what was added or logged', () => {
    expect(liftExercises([], undefined, {})).toEqual([])
    expect(liftExercises([], [{ name: 'Squat', exerciseId: 'ex-squat' }], {}).map(e => e.name)).toEqual(['Squat'])
  })

  it('offers plan days with exercises to start a lift from', () => {
    const day = (d: string, summary: string, names: string[]): WorkoutDay => ({
      day: d, activityType: names.length ? 'Strength Training' : 'Run', summary, warmup: '', cooldown: '',
      exercises: names.map(name => ({ name, sets: 3, reps: '10', rest: '', notes: '' })),
    })
    expect(liftSources([
      day('Monday', 'Upper Body Push', ['Push-Up']),
      day('Tuesday', 'Moderate', []),
      day('Wednesday', ' ', ['Squat']),
      day('Friday', 'Pull', ['']),
    ])).toEqual([
      { day: 'Monday', label: 'Monday · Upper Body Push' },
      { day: 'Wednesday', label: 'Wednesday' },
    ])
  })
})
