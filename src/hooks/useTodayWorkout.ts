import { useState, useEffect, useCallback, useMemo } from 'react'
import { loadWorkoutPlan, getTodayScheduledActivity, loadDaySwap, setDaySwap, getSwappableDays, liftSources as planLiftSources, type WorkoutExercise, type WorkoutDay, type SwappableDay, type LiftSource } from '../lib/workoutPlan'
import { getHomeDayName } from '../lib/dates'
import { readLast, writeLast } from '../lib/lastValue'
import { liftExercises, type GymExercise } from '../lib/gymSession'
import { workoutStore, liftStatusOf, logHasData, STRENGTH, type AddedExercise, type ExerciseLogLocal, type LastSessionMap, type SaveState, type SetPatch } from '../store/workoutStore'

// ── Types ────────────────────────────────────────────────────────────────────

export type WorkoutStatus = 'rest' | 'ready' | 'done' | 'skipped'

/** Day-swap state + control (Option 1). When `activeDay` is set, the workout
 *  shown today is sourced from that day's plan instead of the real weekday's.
 *  Display-only — see lib/workoutPlan loadDaySwap for the storage rationale. */
export interface WorkoutSwap {
  realDay: string                 // the actual weekday at home (e.g. 'Monday')
  activeDay: string | null        // swapped-in source day, or null when not swapped
  options: SwappableDay[]         // other days that have a workout to pull from
  setDay: (day: string | null) => void
}

/** What gym mode needs: today's lift and its writes. The preview
 *  (`?preview=…`) supplies an in-memory one. */
export interface GymWorkout {
  type: string
  exercises: GymExercise[]
  workoutDay?: WorkoutDay
  logs: Record<string, ExerciseLogLocal>
  lastSession: LastSessionMap | null
  /** When gym mode started today's workout; null before Start. */
  startedAt: string | null
  saveState: SaveState

  start: () => void
  markDone: () => void
  // `baseLen` (optional) is the set count the UI is currently displaying —
  // e.g., a default sourced from the user's prior session. Passing it makes
  // the underlying log faithfully reflect the visible row count after the
  // action, so the next render doesn't shrink the display unexpectedly.
  /** Change a set (values, RPE, type, ticked) — saved as gym mode goes. */
  editSet: (exerciseName: string, setIdx: number, patch: SetPatch, baseLen?: number) => void
  addSet: (exerciseName: string, baseLen?: number) => void
  removeSet: (exerciseName: string, baseLen?: number) => void
  retrySaves: () => void
  /** Add an exercise from the library to today's lift. */
  addExercise: (exercise: AddedExercise) => void
  /** Take an added exercise back out while nothing is logged for it;
   *  false when it can't be. */
  removeExercise: (exerciseName: string) => boolean
  /** Only for a lift that isn't the day's own workout: undo it while
   *  nothing is logged (false when it can't be). */
  cancel?: () => boolean
}

/** A lift alongside a day whose workout isn't strength (a run, ride or
 *  rest day), started from On Deck. Saved on today's strength_training
 *  workout, apart from the day's own. */
export interface ExtraLift extends GymWorkout {
  /** none: not started · active: started or has sets · done: finished. */
  state: 'none' | 'active' | 'done'
  /** The plan day it started from; '' for a blank one; null when none. */
  from: string | null
  /** Plan days with exercises, to start from. */
  sources: LiftSource[]
  /** Start (or, before anything's logged, switch) from a plan day, or
   *  blank (null). */
  begin: (fromDay: string | null) => void
}

export interface TodayWorkout extends GymWorkout {
  status: WorkoutStatus
  isStrength: boolean
  swap: WorkoutSwap
  skip: (reason?: string) => void
  /** Null on a strength day (gym mode logs the day's own workout then). */
  extraLift: ExtraLift | null
}

// ── Hook ─────────────────────────────────────────────────────────────────────

export function useTodayWorkout(settingsTick: number, dateStr: string): TodayWorkout {
  // Force re-render when the store writes (skip, complete, saveWeight, sync)
  const [, setTick] = useState(0)
  useEffect(() => workoutStore.subscribe(() => setTick(t => t + 1)), [])

  // Self-heal: re-render when app comes back from background
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') setTick(t => t + 1)
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [])

  // ── Read current state ─────────────────────────────────────────────────
  const state = workoutStore.getTodayState()
  // Day-swap: if the user pulled another day's workout into today, resolve the
  // plan/schedule against that source day instead of the real weekday. The
  // override is scoped to `dateStr` so it expires at the next day rollover.
  const realDay = getHomeDayName()
  const swapDay = loadDaySwap(dateStr)
  const dayName = swapDay ?? realDay
  const activity = getTodayScheduledActivity(dayName)
  const isStrength = activity === STRENGTH

  // Skip/done only apply if they were for the CURRENT activity type.
  // If the user skips "Run" then edits the plan to "Strength Training",
  // the skip doesn't carry over. A strength day reads the lift's own
  // status (its workout row's), which a run or ride done the same day
  // can't overwrite.
  const liftStatus = liftStatusOf(state)
  const done = isStrength ? liftStatus === 'completed' : state.completed && state.completedActivity === activity
  const skipped = isStrength ? liftStatus === 'skipped' : state.skipped && state.skippedActivity === activity

  // ── Load plan + exercises ──────────────────────────────────────────────
  // Derived from the stored plan during render (a cheap localStorage read).
  // settingsTick and dateStr aren't read here: they're the signals that the
  // plan (a planner save) or the day may have changed.
  const planDays = useMemo(
    (): WorkoutDay[] => loadWorkoutPlan()?.days ?? [],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [settingsTick, dateStr],
  )
  const workoutDay = planDays.find(d => d.day === dayName)

  // A lift alongside a run, ride or rest day (On Deck's Strength Training
  // row): started from a plan day or blank, or found from sets logged today.
  const liftFrom = isStrength ? undefined : state.liftFrom
  const liftDay = liftFrom ? planDays.find(d => d.day === liftFrom) : undefined
  const anyLogged = Object.values(state.exerciseLogs).some(logHasData)
  const extraState: ExtraLift['state'] | null = isStrength ? null
    : liftStatus === 'completed' ? 'done'
    : liftFrom !== undefined || anyLogged ? 'active'
    : 'none'
  const liftSources = useMemo((): LiftSource[] => planLiftSources(planDays), [planDays])

  // Gym mode's exercises: the strength day's plan, or the extra lift's
  // (its plan day, or none), plus exercises added in gym mode and any with
  // sets logged today (see liftExercises). Recomputed when the plan, the
  // added list or which exercises have sets change, not on every set edit.
  const logs = state.exerciseLogs
  const added = state.addedExercises
  const loggedKey = Object.entries(logs)
    .filter(([, l]) => logHasData(l))
    .map(([name, l]) => `${name}\u0000${l.exercise_id ?? ''}`)
    .join('\u0001')
  const gymExercises = useMemo((): GymExercise[] => {
    if (isStrength) return skipped ? [] : liftExercises(workoutDay?.exercises ?? [], added, logs)
    if (extraState === 'none') return []
    return liftExercises(liftDay?.exercises ?? [], added, logs)
    // logs enter through loggedKey (which exercises have sets).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isStrength, skipped, workoutDay, liftDay, added, loggedKey, extraState])
  const exercises = gymExercises

  // ── Fetch last session (weights + reps) when exercises change ──────────
  // Key on name|id pairs so a plan reshuffle that swaps a free-text name for a
  // picker-pinned exerciseId still re-runs the lookup, while a recomputed
  // exercises array with the same identities doesn't. The result is stored
  // with the key it was fetched for, so it can never be shown for a
  // different exercise list. The last stored result for this day + list
  // shows at once (fetchLastSession reads only days before today, so it holds
  // all day); the fetch replaces it.
  const exerciseLookupKey = exercises.map(e => `${e.exerciseId ?? ''}:${e.name}`).join('|')
  const sessionCacheKey = `${dateStr}|${exerciseLookupKey}`
  const cachedSession = useMemo(
    () => exercises.length > 0 ? readLast<LastSessionMap>('last_session', sessionCacheKey) : undefined,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sessionCacheKey],
  )
  const [fetchedSession, setFetchedSession] = useState<{ key: string; data: LastSessionMap | null } | null>(null)
  const lastSession = fetchedSession?.key === exerciseLookupKey ? fetchedSession.data : (cachedSession ?? null)
  useEffect(() => {
    if (exercises.length === 0) return
    let cancelled = false
    const items = exercises.map(e => ({ name: e.name, exerciseId: e.exerciseId }))
    workoutStore.fetchLastSession(items)
      .then(data => {
        // null is also what a failed read returns; keep the stored copy then.
        if (data) writeLast('last_session', sessionCacheKey, data)
        if (!cancelled) setFetchedSession({ key: exerciseLookupKey, data })
      })
      .catch(console.error)
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exerciseLookupKey])

  // ── Actions ────────────────────────────────────────────────────────────

  // Plan-level sets/reps/rest are no longer user-editable; pass defaults so
  // the exercise_logs NOT NULL columns always have values.
  const planDataFor = useCallback((ex: WorkoutExercise): { sets: number; reps: string; rest: string; notes: string; exerciseId?: string } => ({
    sets: ex.sets || 3,
    reps: String(ex.reps || '10'),
    rest: ex.rest || '60s',
    notes: ex.notes || '',
    exerciseId: ex.exerciseId,
  }), [])

  const markDone = useCallback(() => {
    workoutStore.complete(activity)
  }, [activity])

  const skip = useCallback((reason?: string) => {
    workoutStore.skip(reason, activity)
  }, [activity])

  // Gym mode's writes. Gym mode only ever logs a lift, so they save on
  // today's strength_training workout, the day's own on a strength day and
  // the extra lift's otherwise (see workoutStore STRENGTH).
  const start = useCallback(() => {
    workoutStore.start(STRENGTH)
  }, [])

  const editSet = useCallback((exerciseName: string, setIdx: number, patch: SetPatch, baseLen?: number) => {
    const ex = exercises.find(e => e.name === exerciseName)
    if (!ex) return
    workoutStore.editSet(exerciseName, setIdx, patch, planDataFor(ex), { baseLen, activity: STRENGTH })
  }, [exercises, planDataFor])

  const retrySaves = useCallback(() => workoutStore.retrySaves(), [])

  const addSetAction = useCallback((exerciseName: string, baseLen?: number) => {
    const ex = exercises.find(e => e.name === exerciseName)
    if (!ex) return
    workoutStore.addSet(exerciseName, planDataFor(ex), baseLen)
  }, [exercises, planDataFor])

  const removeSetAction = useCallback((exerciseName: string, baseLen?: number) => {
    const ex = exercises.find(e => e.name === exerciseName)
    if (!ex) return
    workoutStore.removeSet(exerciseName, planDataFor(ex), baseLen, STRENGTH)
  }, [exercises, planDataFor])

  const addExercise = useCallback((exercise: AddedExercise) => workoutStore.addExercise(exercise), [])
  const removeExercise = useCallback((exerciseName: string) => workoutStore.removeAddedExercise(exerciseName), [])
  const completeLift = useCallback(() => workoutStore.completeLift(), [])
  const beginLift = useCallback((fromDay: string | null) => workoutStore.beginLift(fromDay), [])
  const cancelLift = useCallback(() => workoutStore.cancelLift(), [])

  // ── Day-swap control ───────────────────────────────────────────────────
  // Options recompute only when the plan/profile changes (settingsTick bumps
  // on those saves), so getSwappableDays() isn't re-parsing localStorage on
  // every render.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const swapOptions = useMemo(() => getSwappableDays(), [settingsTick])

  const setSwapDay = useCallback((day: string | null) => {
    // Selecting the real weekday (or null) clears the override; any other day
    // sets it. Then nudge subscribers so this hook re-reads loadDaySwap and the
    // exercise effect reloads the new day's plan.
    setDaySwap(dateStr, day && day !== realDay ? day : null)
    workoutStore.invalidate()
  }, [dateStr, realDay])

  // Nothing here matches a synced activity to today's planned workout:
  // activities are linked to their planned workout server-side at ingest
  // (_shared/workoutLink.ts findOrCreateWorkout). DashboardScreen looks up
  // today's activity of the on-deck type to show it on the card, and
  // workoutStore.ensureTodayWorkout adopts its imported workout on Mark
  // Complete.

  // ── Derived status ─────────────────────────────────────────────────────

  const status: WorkoutStatus =
    done ? 'done' :
    skipped ? 'skipped' :
    activity === 'Rest' ? 'rest' :
    'ready'

  const gym = {
    logs: state.exerciseLogs, lastSession,
    startedAt: state.startedAt || null,
    saveState: workoutStore.getSaveState(),
    start, editSet, retrySaves,
    addSet: addSetAction,
    removeSet: removeSetAction,
    addExercise, removeExercise,
  }

  const extraLift: ExtraLift | null = extraState === null ? null : {
    ...gym,
    type: STRENGTH,
    exercises,
    workoutDay: liftDay,
    markDone: completeLift,
    state: extraState,
    from: liftFrom ?? null,
    sources: liftSources,
    begin: beginLift,
    cancel: cancelLift,
  }

  return {
    ...gym,
    status, type: activity, isStrength,
    // A run or ride has no exercises; the lift alongside it has them.
    exercises: isStrength ? exercises : [],
    workoutDay,
    swap: { realDay, activeDay: swapDay, options: swapOptions, setDay: setSwapDay },
    markDone, skip,
    extraLift,
  }
}
