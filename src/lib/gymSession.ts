// Gym mode's set table, worked out from today's log, last session and the
// plan. Pure, so the screen, the On Deck launcher and the preview agree.

import type { AddedExercise, ExerciseLogLocal, LastSession, SetType } from '../store/workoutStore'
import type { WorkoutExercise } from './workoutPlan'
import type { LibraryExercise } from './exerciseLibrary'

/** An exercise in gym mode. */
export interface GymExercise extends WorkoutExercise {
  /** Added in gym mode today, not from the plan. */
  added?: boolean
}

/** Any set has a weight, reps or a tick (same test as the store's). */
function hasData(log: ExerciseLogLocal): boolean {
  const n = Math.max(log.weights_lbs?.length ?? 0, log.reps?.length ?? 0, log.setsCompleted?.length ?? 0)
  for (let i = 0; i < n; i++) {
    if (log.weights_lbs?.[i] != null || log.reps?.[i] != null || log.setsCompleted?.[i] === true) return true
  }
  return false
}

/** Any exercise has a set with a weight, reps or a tick. */
export function anyLogged(logs: Record<string, ExerciseLogLocal>): boolean {
  return Object.values(logs).some(hasData)
}

/**
 * Whether switching today's plan day (On Deck's day menu) must discard the
 * sets logged so far: only on a strength day, whose sets would otherwise
 * show under the swapped-in day's plan. On a run, ride or rest day the logs
 * are the lift done alongside it, on its own workout, which the swap
 * doesn't touch.
 */
export function swapDiscardsLogs(isStrength: boolean, logs: Record<string, ExerciseLogLocal>): boolean {
  return isStrength && anyLogged(logs)
}

/**
 * Gym mode's exercises for today's lift: the plan day's (rows without a
 * name dropped), then the ones added in gym mode, then any exercise with
 * sets logged today that neither lists, so logged sets always show
 * (restored on another device, sets from Hevy, a plan edited after
 * logging). An exercise is listed once, matched by name or library id.
 *
 * Rows find their log by name (logs[name]). When the sets for a listed
 * exercise were logged under another name for the same library exercise
 * (restored under the library's name, or imported from Hevy) and none
 * under its own, the row takes the log's name: under the plan's name it
 * would show empty, and a set typed there would land on those sets'
 * numbers.
 */
export function liftExercises(
  plan: WorkoutExercise[],
  added: AddedExercise[] | undefined,
  logs: Record<string, ExerciseLogLocal>,
): GymExercise[] {
  const out: GymExercise[] = []
  const names = new Set<string>()
  const ids = new Set<string>()
  const listed = (name: string, id: string | undefined) => names.has(name) || (!!id && ids.has(id))
  const push = (e: GymExercise) => {
    out.push(e)
    names.add(e.name)
    if (e.exerciseId) ids.add(e.exerciseId)
  }
  const logNameFor = (name: string, id: string | undefined): string => {
    if (!id || (logs[name] && hasData(logs[name]))) return name
    for (const [key, log] of Object.entries(logs)) {
      if (key !== name && log.exercise_id === id && hasData(log) && !names.has(key)) return key
    }
    return name
  }
  for (const e of plan) {
    if (!e.name?.trim()) continue
    const name = logNameFor(e.name, e.exerciseId)
    push(name === e.name ? e : { ...e, name })
    names.add(e.name)   // under the log's name, the plan's stays taken
  }
  for (const a of added ?? []) {
    if (listed(a.name, a.exerciseId)) continue
    push({ name: logNameFor(a.name, a.exerciseId), exerciseId: a.exerciseId, sets: 3, reps: '', rest: '', notes: '', added: true })
  }
  for (const [name, log] of Object.entries(logs)) {
    if (!hasData(log) || listed(name, log.exercise_id)) continue
    push({ name, exerciseId: log.exercise_id, sets: 1, reps: '', rest: '', notes: '' })
  }
  return out
}

export interface GymRow {
  idx: number
  /** Today's type, else last session's for this row, else normal. */
  type: SetType
  /** Sets are numbered, warm-ups aside (as the exercise history counts
   *  them); W, D and F mark the other types. */
  label: string
  /** Last session's set in this row: "95 × 10", "BW × 12", or "—". */
  previous: string
  weight: number | null
  reps: number | null
  rpe: number | null
  done: boolean
  /** Logged in another app (Hevy): shown, but changed only there. */
  locked: boolean
  /** Shown greyed in an empty cell, and used when the set is ticked empty. */
  hintWeight: number | null
  hintReps: number | null
}

export const SET_TYPE_LABEL: Record<SetType, string> = { normal: '', warmup: 'W', dropset: 'D', failure: 'F' }
export const SET_TYPE_NAME: Record<SetType, string> = { normal: 'Normal', warmup: 'Warm-up', dropset: 'Drop set', failure: 'Failure' }
const CYCLE: SetType[] = ['normal', 'warmup', 'dropset', 'failure']
export const nextSetType = (t: SetType): SetType => CYCLE[(CYCLE.indexOf(t) + 1) % CYCLE.length]

/** RPE choices, with what each means in reps left in the tank. */
export const RPE_STEPS: Array<{ value: number; meaning: string }> = [
  { value: 6, meaning: '4+ reps left' },
  { value: 6.5, meaning: '3–4 reps left' },
  { value: 7, meaning: '3 reps left' },
  { value: 7.5, meaning: '2–3 reps left' },
  { value: 8, meaning: '2 reps left' },
  { value: 8.5, meaning: '1–2 reps left' },
  { value: 9, meaning: '1 rep left' },
  { value: 9.5, meaning: 'Maybe 1 rep left' },
  { value: 10, meaning: 'Nothing left' },
]
export const rpeMeaning = (v: number) => RPE_STEPS.find(s => s.value === v)?.meaning ?? ''

/** A plan's reps when they're one number ("8"), not a range ("8-10"). */
export function planReps(reps: string | number | undefined): number | null {
  const s = String(reps ?? '').trim()
  return /^\d+$/.test(s) ? Number(s) : null
}

/** Hevy's exercise types for moves done with your own body (Hevy files
 *  dips and pull-ups under "machine" equipment, so type is what counts). */
const BODYWEIGHT_TYPES = new Set(['reps_only', 'bodyweight_reps', 'bodyweight_weighted', 'bodyweight_assisted'])

/** Bodyweight exercises log 0 lb when no weight is added (the app's
 *  convention); their empty weight cell reads "BW". */
export function isBodyweight(lib: LibraryExercise | undefined): boolean {
  if (!lib) return false
  return BODYWEIGHT_TYPES.has(lib.exerciseType ?? '') || lib.equipment === 'none'
}

/** Rows on screen: today's once anything's logged, else as many as last
 *  session, else the plan's sets. Never fewer than one. */
export function setCount(ex: Pick<WorkoutExercise, 'sets'>, log: ExerciseLogLocal | undefined, last: LastSession | undefined): number {
  const todayLen = Math.max(log?.weights_lbs?.length ?? 0, log?.reps?.length ?? 0, log?.setsCompleted?.length ?? 0)
  const lastLen = Math.max(last?.weights?.length ?? 0, last?.reps?.length ?? 0)
  return Math.max(1, todayLen || lastLen || ex.sets || 0)
}

export function formatPrevious(weight: number | null | undefined, reps: number | null | undefined): string {
  if (weight == null && reps == null) return '—'
  const w = weight == null ? '—' : weight === 0 ? 'BW' : String(weight)
  return `${w} × ${reps ?? '—'}`
}

export function gymRows(ex: WorkoutExercise, log: ExerciseLogLocal | undefined, last: LastSession | undefined): GymRow[] {
  const n = setCount(ex, log, last)
  const rows: GymRow[] = []
  let working = 0
  for (let i = 0; i < n; i++) {
    const type = log?.setTypes?.[i] ?? last?.types?.[i] ?? 'normal'
    if (type !== 'warmup') working++
    rows.push({
      idx: i,
      type,
      label: type === 'normal' ? String(working) : SET_TYPE_LABEL[type],
      previous: formatPrevious(last?.weights?.[i], last?.reps?.[i]),
      weight: log?.weights_lbs?.[i] ?? null,
      reps: log?.reps?.[i] ?? null,
      rpe: log?.rpe?.[i] ?? null,
      done: log?.setsCompleted?.[i] ?? false,
      // Same test as workoutStore.isImportedSet (kept type-only here).
      locked: log?.importedSets?.[i] === true,
      hintWeight: last?.weights?.[i] ?? null,
      hintReps: last?.reps?.[i] ?? planReps(ex.reps),
    })
  }
  return rows
}

/** What ticking `row` saves: typed values, else the hints. Null reps means
 *  there's nothing to save yet — the screen asks for reps instead. */
export function tickValues(row: GymRow, bodyweight: boolean): { weight: number | null; reps: number | null } {
  return {
    weight: row.weight ?? row.hintWeight ?? (bodyweight ? 0 : null),
    reps: row.reps ?? row.hintReps,
  }
}

export interface GymProgress {
  exercisesStarted: number
  exercisesDone: number
  setsDone: number
  setsTotal: number
}

export function gymProgress(
  exercises: WorkoutExercise[],
  logs: Record<string, ExerciseLogLocal>,
  lastSession: Record<string, LastSession> | null,
): GymProgress {
  const p: GymProgress = { exercisesStarted: 0, exercisesDone: 0, setsDone: 0, setsTotal: 0 }
  for (const ex of exercises) {
    const log = logs[ex.name]
    const total = setCount(ex, log, lastSession?.[ex.name])
    const done = Math.min(total, (log?.setsCompleted ?? []).filter(Boolean).length)
    p.setsTotal += total
    p.setsDone += done
    if (done > 0) p.exercisesStarted++
    if (done === total) p.exercisesDone++
  }
  return p
}

export interface GymSummary {
  workingSets: number
  warmups: number
  /** Σ weight × reps of ticked working sets, lb. */
  volume: number
  perExercise: Array<{ name: string; sets: number }>
}

export function gymSummary(exercises: WorkoutExercise[], logs: Record<string, ExerciseLogLocal>): GymSummary {
  const s: GymSummary = { workingSets: 0, warmups: 0, volume: 0, perExercise: [] }
  for (const ex of exercises) {
    const log = logs[ex.name]
    if (!log) continue
    let sets = 0
    ;(log.setsCompleted ?? []).forEach((done, i) => {
      if (!done) return
      sets++
      if (log.setTypes?.[i] === 'warmup') { s.warmups++; return }
      s.workingSets++
      s.volume += (log.weights_lbs[i] ?? 0) * (log.reps[i] ?? 0)
    })
    if (sets > 0) s.perExercise.push({ name: ex.name, sets })
  }
  s.volume = Math.round(s.volume)
  return s
}

/** "4:05" under an hour, "1:02:09" past it. */
export function formatClock(totalSeconds: number): string {
  const t = Math.max(0, Math.floor(totalSeconds))
  const h = Math.floor(t / 3600)
  const m = Math.floor((t % 3600) / 60)
  const sec = String(t % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`
}

/** The library row for a plan exercise: its pinned id, else its name or an
 *  alias (case-insensitive). Undefined means its sets can't be saved. */
export function libraryMatch(ex: Pick<WorkoutExercise, 'name' | 'exerciseId'>, library: LibraryExercise[]): LibraryExercise | undefined {
  if (ex.exerciseId) {
    const byId = library.find(l => l.id === ex.exerciseId)
    if (byId) return byId
  }
  const name = ex.name.trim().toLowerCase()
  return library.find(l => l.name.toLowerCase() === name)
    ?? library.find(l => l.aliases.some(a => a.toLowerCase() === name))
}
