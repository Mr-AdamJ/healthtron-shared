import { useMemo, useState } from 'react'
import type { GymWorkout } from './useTodayWorkout'
import { getPreviewWorkoutShape } from '../lib/previewMocks'
import { liftExercises } from '../lib/gymSession'
import { loadWorkoutPlan, type WorkoutExercise } from '../lib/workoutPlan'
import { applySetPatch, type AddedExercise, type ExerciseLogLocal, type PlanData } from '../store/workoutStore'

const SHAPE = getPreviewWorkoutShape('strength')!
const EXERCISES = SHAPE.exercises ?? []

// What the preview On Deck's Strength Training row last started (a plan
// day, or '' for blank). Unset: the strength preview's own plan. Read when
// gym mode opens; nothing is stored.
let previewLiftFrom: string | undefined

/** The preview On Deck's extra lift: open gym mode on this plan day, or
 *  blank (null). */
export function setPreviewLiftFrom(fromDay: string | null) {
  previewLiftFrom = fromDay ?? ''
}

function previewPlan(): WorkoutExercise[] {
  if (previewLiftFrom === undefined) return EXERCISES
  if (previewLiftFrom === '') return []
  return loadWorkoutPlan()?.days.find(d => d.day === previewLiftFrom)?.exercises ?? EXERCISES
}

/** `?preview=strength&hevy`: the first exercise opens with two sets logged
 *  in Hevy (read-only in gym mode). */
function previewHevyLogs(): Record<string, ExerciseLogLocal> {
  const first = EXERCISES[0]
  if (!first || typeof window === 'undefined' || !new URLSearchParams(window.location.search).has('hevy')) return {}
  const at = new Date().toISOString()
  return {
    [first.name]: {
      exercise_name: first.name, exercise_id: first.exerciseId,
      planned_sets: first.sets, planned_reps: first.reps, rest: first.rest, notes: first.notes,
      weights_lbs: [95, 95], reps: [10, 9], setsCompleted: [true, true], completedAt: [at, at],
      rpe: [null, null], setTypes: ['normal', 'normal'], importedSets: [true, true], completed: true,
    },
  }
}

/** Gym mode's preview workout (`?preview=…`): the strength preview's plan,
 *  or what the preview On Deck started, with logs and added exercises held
 *  in component state. Nothing is saved. */
export function usePreviewGymWorkout(): GymWorkout {
  const [plan] = useState(previewPlan)
  const [logs, setLogs] = useState<Record<string, ExerciseLogLocal>>(previewHevyLogs)
  const [added, setAdded] = useState<AddedExercise[]>([])
  const [startedAt, setStartedAt] = useState<string | null>(null)
  const exercises = useMemo(() => liftExercises(plan, added, logs), [plan, added, logs])

  const planFor = (name: string): PlanData => {
    const ex = exercises.find(e => e.name === name)
    return { sets: ex?.sets || 3, reps: ex?.reps || '10', rest: ex?.rest || '60s', notes: ex?.notes ?? '', exerciseId: ex?.exerciseId }
  }

  return {
    type: SHAPE.type,
    exercises,
    logs,
    lastSession: SHAPE.lastSession ?? null,
    startedAt,
    saveState: { saving: false, failed: [] },
    start: () => setStartedAt(s => s ?? new Date().toISOString()),
    markDone: () => {},
    retrySaves: () => {},
    editSet: (name, idx, patch, baseLen) =>
      setLogs(l => ({ ...l, [name]: applySetPatch(l[name], name, idx, patch, planFor(name), baseLen) })),
    addSet: (name, baseLen = 1) =>
      setLogs(l => ({ ...l, [name]: applySetPatch(l[name], name, baseLen, {}, planFor(name), baseLen + 1) })),
    removeSet: (name, baseLen = 1) =>
      setLogs(l => {
        const log = applySetPatch(l[name], name, 0, {}, planFor(name), baseLen)
        const len = Math.max(1, baseLen - 1)
        for (const arr of [log.weights_lbs, log.reps, log.setsCompleted, log.completedAt, log.rpe, log.setTypes]) {
          if (arr && arr.length > len) arr.length = len
        }
        log.completed = (log.setsCompleted ?? []).length > 0 && log.setsCompleted!.every(Boolean)
        return { ...l, [name]: log }
      }),
    addExercise: ex => setAdded(a => (a.some(x => x.name === ex.name) ? a : [...a, ex])),
    // Only a lift started from the preview On Deck's Strength Training row
    // (not the strength preview's own workout) can be cancelled.
    cancel: previewLiftFrom !== undefined ? () => true : undefined,
    removeExercise: name => {
      const log = logs[name]
      if (log && (log.weights_lbs.some(w => w != null) || log.reps.some(r => r != null))) return false
      setAdded(a => a.filter(x => x.name !== name))
      setLogs(l => {
        const { [name]: _dropped, ...rest } = l
        void _dropped
        return rest
      })
      return true
    },
  }
}
