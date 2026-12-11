import { supabase, getUserId } from '../lib/supabase'
import { getHomeDateStr, homeDaysAgo } from '../lib/dates'
import { findExercisesByNamesOrAliases, lookUpExercises } from '../lib/exerciseLookup'
import { selectAllPages } from '../lib/paging'

// ── Types ─────────────────────────────────────────────────────────────

/** Hevy's set types, stored as workout_sets.metadata.set_type. Warm-ups never
 *  count toward volume, records or muscle sets. */
export type SetType = 'normal' | 'warmup' | 'dropset' | 'failure'
export const SET_TYPES: readonly SetType[] = ['normal', 'warmup', 'dropset', 'failure']
export const asSetType = (t: unknown): SetType =>
  (SET_TYPES as readonly unknown[]).includes(t) ? t as SetType : 'normal'

export interface ExerciseLogLocal {
  exercise_name: string
  planned_sets: number
  planned_reps: string
  rest: string
  weights_lbs: (number | null)[]
  reps: (number | null)[]
  setsCompleted?: boolean[]
  /** When each set was ticked (gym mode); saved as completed_at. */
  completedAt?: (string | null)[]
  /** RPE 6–10 in half steps, per set; null = not rated. */
  rpe?: (number | null)[]
  /** Per set; null = not chosen (gym mode shows last session's type, and
   *  saves 'normal'). */
  setTypes?: (SetType | null)[]
  /** Per set; true = the row came from another app (Hevy), not from this
   *  one (workout_sets.source 'imported'). Gym mode shows it but can't
   *  change it, and saves never write or delete it. Absent = none. */
  importedSets?: boolean[]
  completed: boolean
  notes: string
  // Canonical id from public.exercises when the row was created from a
  // library pick (or a user's custom exercise). Optional — legacy rows and
  // free-text entries leave this unset.
  exercise_id?: string
}

/** The activity whose sets exerciseLogs hold: gym mode is the only writer
 *  of exerciseLogs, and it only logs strength. */
export const STRENGTH = 'Strength Training'

/** An exercise added in gym mode today, on top of the plan's. */
export interface AddedExercise {
  name: string
  exerciseId?: string
}

export interface DailyWorkoutState {
  date: string                                  // YYYY-MM-DD at home
  skipped: boolean
  skipReason: string
  skippedActivity: string                       // which activity was skipped
  completed: boolean
  completedActivity: string                     // which activity was completed
  exerciseLogs: Record<string, ExerciseLogLocal>
  /** ISO time gym mode started today's lift (workouts.started_at of
   *  today's strength_training row). */
  startedAt?: string
  /** Status of today's strength_training row ('planned', 'in_progress',
   *  'completed', 'skipped'); unset when there's none. The lift is tracked
   *  on its own because it can be done alongside the day's run or ride:
   *  completed/skipped above follow that other workout then. */
  liftStatus?: string
  /** A lift started from On Deck on a day whose workout isn't strength:
   *  the plan day it started from, '' for a blank one. Unset when none. */
  liftFrom?: string
  /** Exercises added in gym mode today. */
  addedExercises?: AddedExercise[]
  /** Finishing the lift sent its sets in one batch that hasn't landed yet
   *  (set before it goes out, cleared when it saves): Retry, coming back
   *  online, the next app open or the day's rescue sends it again. */
  liftUnsaved?: boolean
}

export type PlanData = { sets: number; reps: string; rest: string; notes: string; exerciseId?: string }

/** Fields of one set gym mode can change; undefined = leave as is. */
export interface SetPatch {
  weight?: number | null
  reps?: number | null
  rpe?: number | null
  type?: SetType
  done?: boolean
}

export type LastSession = { weights: (number | null)[]; reps: (number | null)[]; types?: (SetType | null)[] }
export type LastSessionMap = Record<string, LastSession>

// ── v2 helpers (Phase C cutover) ─────────────────────────────────────────

const LBS_PER_KG = 2.20462

/** Display string (legacy planned_type vocabulary) → v2 activity_types.id.
 *  Exported for lib/activityTags so the tag path and the workout path share
 *  one vocabulary mapping (they previously drifted as separate copies). */
export function activityTypeToTypeId(activity_type: string): string {
  switch (activity_type) {
    case 'Strength Training': return 'strength_training'
    case 'Run':               return 'run'
    case 'Cycling':           return 'cycling'
    case 'Swimming':          return 'swimming'
    case 'Yoga / Mobility':   return 'yoga_mobility'
    case 'Cardio':            return 'cardio'
    case 'Sport':             return 'sport'
    case 'Rest':              return 'rest'
    default:                  return 'other'
  }
}

/** v2 activity_types.id → display string (reverse of activityTypeToTypeId).
 *  Used by syncFromSupabase to translate the DB value back to the vocab the
 *  UI expects on state.completedActivity / state.skippedActivity. */
function typeIdToActivityType(type_id: string): string {
  switch (type_id) {
    case 'strength_training': return 'Strength Training'
    case 'run':               return 'Run'
    case 'cycling':           return 'Cycling'
    case 'swimming':          return 'Swimming'
    case 'yoga_mobility':     return 'Yoga / Mobility'
    case 'cardio':            return 'Cardio'
    case 'sport':             return 'Sport'
    case 'rest':              return 'Rest'
    default:                  return 'Other'
  }
}

/** Legacy workout_logs.status → v2 workouts.status enum value. */
function statusToV2(status: string): string {
  switch (status) {
    case 'pending':   return 'planned'
    case 'checked':   return 'in_progress'
    case 'completed': return 'completed'
    case 'skipped':   return 'skipped'
    default:          return 'planned'
  }
}

/** Get-or-create today's PLANNED workouts row (source='planned'). Returns
 *  its uuid, or null on auth / insert failure. The (user_id, local_date,
 *  planned_type, source='planned') tuple is enforced by the partial unique
 *  index `workouts_planned_uniq`.
 *
 *  Single-flight: complete() fires persistWorkoutLog and flushExerciseLogs
 *  concurrently and both land here. Without the memo they raced
 *  select-then-insert and created duplicate rows — status on one, sets on
 *  the other (this happened in production).
 *  Concurrent callers for the same (date, type) now share one promise; the
 *  unique index backstops writers this module can't see (another tab), and
 *  a 23505 from it means the row exists — re-select and use the winner. */
const _ensureInflight = new Map<string, Promise<string | null>>()

/** Exported for lib/activityTags (tag toggles lazily create today's row).
 *  Any code that get-or-creates a planned workouts row MUST come through
 *  here — a parallel select-then-insert implementation reintroduces the
 *  duplicate-row race this single-flight memo + 23505 handling closed.
 *
 *  `adoptImported` (default true): when there is no planned row yet but
 *  ingest already recorded today's activity of this type as its own
 *  `imported` workout (_shared/workoutLink.ts findOrCreateWorkout does that
 *  when the activity arrives before any planned row exists), turn that row
 *  into the planned one instead of inserting an empty twin beside it. Mark
 *  Complete, logged sets and tags then land on the workout the activity is
 *  linked to. Skip passes false: skipping must never mark a recorded
 *  activity's workout as skipped. */
export function ensureTodayWorkout(
  local_date: string,
  activity_type: string,
  { adoptImported = true }: { adoptImported?: boolean } = {},
): Promise<string | null> {
  const key = `${local_date}|${activityTypeToTypeId(activity_type)}|${adoptImported ? 'adopt' : 'new'}`
  const inflight = _ensureInflight.get(key)
  if (inflight) return inflight
  const p = ensureTodayWorkoutUnguarded(local_date, activity_type, adoptImported)
    .finally(() => { _ensureInflight.delete(key) })
  _ensureInflight.set(key, p)
  return p
}

async function ensureTodayWorkoutUnguarded(
  local_date: string,
  activity_type: string,
  adoptImported: boolean,
): Promise<string | null> {
  const userId = await getUserId()
  if (!userId) return null
  const planned_type = activityTypeToTypeId(activity_type)

  const findExisting = async (): Promise<string | null> => {
    const { data } = await supabase
      .from('workouts')
      .select('id')
      .eq('user_id', userId)
      .eq('local_date', local_date)
      .eq('planned_type', planned_type)
      .eq('source', 'planned')
      .is('deleted_at', null)
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle()
    return (data?.id as string | undefined) ?? null
  }

  const existing = await findExisting()
  if (existing) return existing

  if (adoptImported) {
    const { data: imported } = await supabase
      .from('workouts')
      .select('id')
      .eq('user_id', userId)
      .eq('local_date', local_date)
      .eq('planned_type', planned_type)
      .eq('source', 'imported')
      .is('deleted_at', null)
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle()
    const importedId = (imported?.id as string | undefined) ?? null
    if (importedId) {
      const { error: adoptErr } = await supabase
        .from('workouts')
        .update({ source: 'planned', updated_at: new Date().toISOString() })
        .eq('id', importedId)
      if (!adoptErr) return importedId
      // 23505: a planned row appeared meanwhile (another tab). Use it.
      if (adoptErr.code === '23505') return findExisting()
      // Any other failure: fall back to a fresh planned row, as before
      // adoption existed.
      console.error('ensureTodayWorkout adopt failed:', adoptErr.message)
    }
  }

  const { data: created, error } = await supabase
    .from('workouts')
    .insert({
      user_id: userId,
      local_date,
      planned_type,
      status: 'planned',
      source: 'planned',
    })
    .select('id')
    .single()

  if (error) {
    // 23505: a concurrent writer won the race against workouts_planned_uniq.
    // The row exists now — read it instead of failing the flush.
    if (error.code === '23505') return findExisting()
    console.error('ensureTodayWorkout insert failed:', error.message)
    return null
  }
  return (created?.id as string) ?? null
}

/** Resolve an in-memory exercise log to a canonical exercises.id. Uses
 *  log.exercise_id when set; otherwise delegates to the RPC helper which
 *  case-insensitively matches against name OR aliases. Returns null if
 *  nothing resolves — the caller should skip persisting that exercise with
 *  a warning. Throws when the lookup fails: the sets aren't saved yet. */
async function resolveExerciseId(log: ExerciseLogLocal): Promise<string | null> {
  if (log.exercise_id) return log.exercise_id
  const trimmed = log.exercise_name.trim()
  if (!trimmed) return null

  const rows = await lookUpExercises([trimmed])
  if (rows.length === 0) {
    console.warn(`[lookup-miss/resolve] "${trimmed}" matched neither exercises.name nor exercises.aliases`)
    return null
  }
  if (rows.length > 1) {
    console.warn(
      `[lookup-miss/resolve] "${trimmed}" matched ${rows.length} exercises — picking library row first (deterministic via RPC ordering):`,
      rows.map(r => r.id),
    )
  }
  return rows[0].id
}


// ── Internal state ────────────────────────────────────────────────────

const LS_KEY = 'healthtron_workout_today'

// Old keys for one-time migration
const OLD_SKIP_KEY = 'healthtron_workout_skip'
const OLD_COMPLETE_KEY = 'healthtron_workout_manual_complete'
const OLD_LOGS_KEY = 'healthtron_exercise_logs'

let _cache: DailyWorkoutState | null = null
const _listeners = new Set<() => void>()

// Event channel for exercises whose names didn't resolve against the
// exercises library during a flush (resolveExerciseId returned null). The
// UI subscribes via workoutStore.onUnresolvedExercises and surfaces a
// toast so the user knows those sets weren't saved.
const _unresolvedListeners = new Set<(names: string[]) => void>()
function emitUnresolved(names: string[]) {
  if (names.length === 0) return
  _unresolvedListeners.forEach(fn => fn(names))
}

// Microtask-debounce localStorage writes and subscriber notifies so a flurry
// of keystrokes (e.g. typing "135" into a weight cell) doesn't fan out into a
// JSON.stringify + notify per character. _cache is updated synchronously so
// any subsequent getTodayState() within the same tick sees the latest value;
// the disk write and listener fan-out land at the microtask boundary.
let _writeScheduled = false
let _notifyScheduled = false

function flushWrite() {
  _writeScheduled = false
  if (!_cache) return
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(_cache))
  } catch { /* quota or disabled */ }
}

function flushNotify() {
  _notifyScheduled = false
  _listeners.forEach(fn => fn())
}

function scheduleWrite() {
  if (_writeScheduled) return
  _writeScheduled = true
  queueMicrotask(flushWrite)
}

function scheduleNotify() {
  if (_notifyScheduled) return
  _notifyScheduled = true
  queueMicrotask(flushNotify)
}

// Safety net: if the tab is hidden or unloaded before the scheduled
// microtask fires, force the pending write to disk so the user doesn't lose
// the last keystroke. visibilitychange covers iOS backgrounding; pagehide
// covers tab/window close on Safari.
// Gym mode's debounced set saves go out at the same moments.
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden') return
    if (_writeScheduled) flushWrite()
    flushPendingSaves()
  })
}
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => {
    if (_writeScheduled) flushWrite()
    flushPendingSaves()
  })
  // Back online: re-send saves that failed.
  window.addEventListener('online', () => { workoutStore.retrySaves(); retryRescues() })
}

/** Clone an existing log (deep on arrays) or create a fresh one with plan defaults. */
function cloneOrCreate(existing: ExerciseLogLocal | undefined, exerciseName: string, planData: PlanData): ExerciseLogLocal {
  if (existing) {
    return {
      ...existing,
      weights_lbs: [...existing.weights_lbs],
      reps: existing.reps ? [...existing.reps] : [],
      setsCompleted: existing.setsCompleted ? [...existing.setsCompleted] : undefined,
      completedAt: existing.completedAt ? [...existing.completedAt] : undefined,
      rpe: existing.rpe ? [...existing.rpe] : undefined,
      setTypes: existing.setTypes ? [...existing.setTypes] : undefined,
      importedSets: existing.importedSets ? [...existing.importedSets] : undefined,
      // Backfill exercise_id from the plan if the existing log predates the
      // library link (e.g. logged yesterday as free-text, picked today).
      exercise_id: existing.exercise_id ?? planData.exerciseId,
    }
  }
  return {
    exercise_name: exerciseName,
    planned_sets: planData.sets,
    planned_reps: planData.reps,
    rest: planData.rest,
    weights_lbs: [],
    reps: [],
    completed: false,
    notes: planData.notes,
    exercise_id: planData.exerciseId,
  }
}

/** Grow every per-set array of `log` to at least `len` slots (in place). */
function padLog(log: ExerciseLogLocal, len: number) {
  const grow = <T,>(arr: T[], fill: T) => { while (arr.length < len) arr.push(fill) }
  grow(log.weights_lbs, null)
  grow(log.reps, null)
  grow(log.setsCompleted ??= [], false)
  grow(log.completedAt ??= [], null)
  grow(log.rpe ??= [], null)
  grow(log.setTypes ??= [], null)
}

/** A copy of `existing` (or a new log) with one set changed — gym mode's
 *  edit, shared with its preview. `baseLen`: the set count on screen. */
export function applySetPatch(
  existing: ExerciseLogLocal | undefined,
  exerciseName: string,
  setIdx: number,
  patch: SetPatch,
  planData: PlanData,
  baseLen?: number,
): ExerciseLogLocal {
  const log = cloneOrCreate(existing, exerciseName, planData)
  // Another app's set (Hevy) is shown, never changed here.
  if (isImportedSet(existing, setIdx)) return log
  padLog(log, Math.max(setIdx + 1, baseLen ?? 0))
  if (patch.weight !== undefined) log.weights_lbs[setIdx] = patch.weight
  if (patch.reps !== undefined) log.reps[setIdx] = patch.reps
  if (patch.rpe !== undefined) log.rpe![setIdx] = patch.rpe
  if (patch.type !== undefined) log.setTypes![setIdx] = patch.type
  if (patch.done !== undefined) {
    log.setsCompleted![setIdx] = patch.done
    log.completedAt![setIdx] = patch.done ? new Date().toISOString() : null
  }
  log.completed = log.setsCompleted!.length > 0 && log.setsCompleted!.every(Boolean)
  return log
}

/** Shrink every per-set array of `log` to at most `len` slots (in place). */
function trimLog(log: ExerciseLogLocal, len: number) {
  for (const arr of [log.weights_lbs, log.reps, log.setsCompleted, log.completedAt, log.rpe, log.setTypes, log.importedSets]) {
    if (arr && arr.length > len) arr.length = len
  }
}

/** Whether set `idx` of `log` came from another app (Hevy). */
export function isImportedSet(log: ExerciseLogLocal | undefined, idx: number): boolean {
  return log?.importedSets?.[idx] === true
}

/** Whether a slot holds anything the user put there. */
function slotHasData(log: ExerciseLogLocal, i: number): boolean {
  return log.weights_lbs[i] != null || log.reps[i] != null || log.setsCompleted?.[i] === true
}

/** One set's values across a log's per-set arrays. */
interface SetValues {
  weight: number | null
  reps: number | null
  done: boolean
  at: string | null
  rpe: number | null
  type: SetType | null
}

const EMPTY_SET: SetValues = { weight: null, reps: null, done: false, at: null, rpe: null, type: null }

function slotValues(log: ExerciseLogLocal, i: number): SetValues {
  return {
    weight: log.weights_lbs[i] ?? null,
    reps: log.reps[i] ?? null,
    done: log.setsCompleted?.[i] ?? false,
    at: log.completedAt?.[i] ?? null,
    rpe: log.rpe?.[i] ?? null,
    type: log.setTypes?.[i] ?? null,
  }
}

/** Write `v` into slot `i` of `log`, padding it (in place). */
function setSlot(log: ExerciseLogLocal, i: number, v: SetValues) {
  padLog(log, i + 1)
  log.weights_lbs[i] = v.weight
  log.reps[i] = v.reps
  log.setsCompleted![i] = v.done
  log.completedAt![i] = v.at
  log.rpe![i] = v.rpe
  log.setTypes![i] = v.type
}

/** Slots of `live` holding a set logged here on a number that `remote` says
 *  another app's set now holds: both apps logged that set number, or the
 *  other app's import took the row of a set saved from here. A save can't
 *  write it there (persistExerciseSetsBatch), so withServerImported moves
 *  it and the sync saves it again. */
export function displacedSlots(live: ExerciseLogLocal, remote: ExerciseLogLocal | undefined): number[] {
  return importedIndexes(remote).filter(i => !isImportedSet(live, i) && i < logLength(live) && slotHasData(live, i))
}

/**
 * `live` (the log gym mode is working in) with today's imported sets as the
 * server has them in `remote`. The sync keeps the user's own sets local-wins
 * (they may be mid-edit), but imported sets belong to the other app, so they
 * follow the server: new ones are copied in, ones that are gone are cleared
 * (and dropped when they were the last rows). Copying them in also keeps the
 * user's next set from taking a set number Hevy already holds. A set the
 * user filled on a slot an imported one lands on moves past the imported
 * sets (displacedSlots), so neither is lost. Null when nothing changes.
 */
export function withServerImported(live: ExerciseLogLocal, remote: ExerciseLogLocal | undefined): ExerciseLogLocal | null {
  const remoteImported = importedIndexes(remote)
  const liveImported = importedIndexes(live)
  if (remoteImported.length === 0 && liveImported.length === 0) return null

  const next = cloneOrCreate(live, live.exercise_name, { sets: live.planned_sets, reps: live.planned_reps, rest: live.rest, notes: live.notes })
  padLog(next, logLength(next))
  const displaced = displacedSlots(live, remote).map(i => slotValues(live, i))
  const imported = new Set<number>()
  const cleared = new Set<number>()
  for (const i of liveImported) {
    if (remoteImported.includes(i)) continue
    setSlot(next, i, EMPTY_SET)
    cleared.add(i)
  }
  for (const i of remoteImported) {
    setSlot(next, i, slotValues(remote!, i))
    imported.add(i)
    cleared.delete(i)
  }
  let end = logLength(next)
  while (end > 0 && cleared.has(end - 1)) end--
  trimLog(next, end)
  // Past the last imported set: the first empty slot (the set count on
  // screen leaves some), else a new one on the end.
  let at = remoteImported.length > 0 ? Math.max(...remoteImported) + 1 : 0
  for (const v of displaced) {
    while (at < logLength(next) && (imported.has(at) || slotHasData(next, at))) at++
    console.warn(`[workoutStore] "${live.exercise_name}": a set logged here moved to set ${at + 1}; another app's set holds its number`)
    setSlot(next, at, v)
    at++
  }
  next.importedSets = importedFlags(imported)
  if (!next.importedSets) delete next.importedSets
  next.completed = (next.setsCompleted?.length ?? 0) > 0 && next.setsCompleted!.every(Boolean)
  return JSON.stringify(next) === JSON.stringify(live) ? null : next
}

function logLength(l: ExerciseLogLocal): number {
  return Math.max(l.weights_lbs.length, l.reps.length, l.setsCompleted?.length ?? 0)
}

/** Any set of this log has a weight, reps or a tick. */
export function logHasData(l: ExerciseLogLocal | undefined): boolean {
  if (!l) return false
  for (let i = 0; i < logLength(l); i++) if (slotHasData(l, i)) return true
  return false
}

function importedIndexes(l: ExerciseLogLocal | undefined): number[] {
  const out: number[] = []
  l?.importedSets?.forEach((v, i) => { if (v === true) out.push(i) })
  return out
}

/** importedSets for these slots: false-filled, ending at the last imported
 *  slot (one shape for the same sets, so re-syncs compare equal). Undefined
 *  for none. */
function importedFlags(slots: Iterable<number>): boolean[] | undefined {
  const set = new Set(slots)
  if (set.size === 0) return undefined
  return Array.from({ length: Math.max(...set) + 1 }, (_, i) => set.has(i))
}

function notify() { scheduleNotify() }

function freshState(date: string): DailyWorkoutState {
  return {
    date,
    skipped: false,
    skipReason: '',
    skippedActivity: '',
    completed: false,
    completedActivity: '',
    exerciseLogs: {},
  }
}

// _cache is mutable across awaits. Every async function in this module (and
// any future one) must re-read _cache at the moment it's about to
// writeCache(next), NEVER capture a snapshot before an `await` and write it
// back at the end. That is how days of logged sets were once lost:
// syncFromSupabase did `const state = { ...cached }`, awaited a few Supabase
// reads, then `writeCache(state)`, wiping every set the user typed during the
// 100s-of-ms await window. If you find yourself writing
// `const x = { ..._cache }; await ...; writeCache(x)`,
// stop — use update() (which atomically applies a mutator against live
// _cache) or read live _cache immediately before writeCache.
function writeCache(state: DailyWorkoutState) {
  _cache = state
  scheduleWrite()
}

/** Load state from localStorage, migrating from old keys if needed */
function loadState(today: string): DailyWorkoutState {
  // Try new consolidated key
  try {
    const raw = localStorage.getItem(LS_KEY)
    if (raw) {
      const data = JSON.parse(raw) as DailyWorkoutState
      if (data.date === today) {
        // Older localStorage entries may still carry stravaActivityId; it's
        // simply ignored rather than migrated — nothing reads it any more.
        return data
      }
      // Cross-session rollover: the app started fresh and localStorage still
      // holds a prior day's state with typed sets that were never flushed
      // (the user closed the app mid-set, crossed midnight, and reopened).
      // Rescue those sets to Supabase before we drop the entry — rescueDay
      // keeps its own copy until the save lands. Not awaited, so app startup
      // isn't blocked on a network round-trip.
      if (hasUnflushedSets(data)) rescueDay(data)
    }
  } catch { /* corrupted */ }

  // Migrate from old keys (one-time)
  const state = freshState(today)
  let migrated = false

  try {
    const skipRaw = localStorage.getItem(OLD_SKIP_KEY)
    if (skipRaw) {
      const skip = JSON.parse(skipRaw) as { date: string; reason?: string }
      if (skip.date === today) {
        state.skipped = true
        state.skipReason = skip.reason ?? ''
      }
      localStorage.removeItem(OLD_SKIP_KEY)
      migrated = true
    }
  } catch { /* ignore */ }

  try {
    const completeRaw = localStorage.getItem(OLD_COMPLETE_KEY)
    if (completeRaw) {
      const complete = JSON.parse(completeRaw) as { date: string }
      if (complete.date === today) {
        state.completed = true
      }
      localStorage.removeItem(OLD_COMPLETE_KEY)
      migrated = true
    }
  } catch { /* ignore */ }

  try {
    const logsRaw = localStorage.getItem(OLD_LOGS_KEY)
    if (logsRaw) {
      const logs = JSON.parse(logsRaw) as { date: string; logs: Record<string, ExerciseLogLocal> }
      if (logs.date === today) {
        state.exerciseLogs = logs.logs
      }
      localStorage.removeItem(OLD_LOGS_KEY)
      migrated = true
    }
  } catch { /* ignore */ }

  if (migrated) {
    writeCache(state)
  }

  return state
}

function ensureCache(): DailyWorkoutState {
  const today = getHomeDateStr()
  if (_cache && _cache.date === today) return _cache
  // In-session date rollover (app was open across midnight). If the
  // outgoing cache holds typed sets that were never completed/skipped,
  // rescue them to Supabase before today's fresh empty cache overwrites
  // localStorage. Not awaited — we don't block the synchronous read — but
  // rescueDay keeps a copy on disk until the save lands.
  if (hasUnflushedSets(_cache)) {
    rescueDay(_cache!)
    // Clear the stale on-disk copy so loadState below doesn't re-detect
    // the same unflushed sets and double-fire the rescue. The rescue copy
    // now holds them, so dropping this one is safe.
    try { localStorage.removeItem(LS_KEY) } catch { /* disabled */ }
  }
  _cache = loadState(today)
  // First read of this session, or a new day: re-send rescues that failed,
  // and a finished lift whose batch didn't land before the app closed.
  retryRescues()
  if (_cache.liftUnsaved) saveFinishedLift()
  return _cache
}

/** Update state, write to localStorage, notify subscribers */
function update(fn: (state: DailyWorkoutState) => DailyWorkoutState) {
  const current = ensureCache()
  const next = fn(current)
  writeCache(next)
  notify()
}

// ── Supabase persistence (fire-and-forget) ────────────────────────────

async function persistWorkoutLog(
  day: string,
  fields: {
    activity_type: string
    status: string
    skip_reason?: string
    /** Legacy field — workout plan snapshots are no longer stored; per-set
     *  data is first-class in workout_sets. Accepted for call-site compat,
     *  ignored. */
    workout_plan?: unknown
  },
) {
  // Write to v2 `workouts` (one source='planned' row per day per
  // planned_type). The legacy workout_logs table is no longer written.
  const v2Status = statusToV2(fields.status)
  const workout_id = await ensureTodayWorkout(day, fields.activity_type, {
    adoptImported: v2Status !== 'skipped',
  })
  if (!workout_id) return

  const patch: Record<string, unknown> = {
    status: v2Status,
    updated_at: new Date().toISOString(),
  }
  if (fields.skip_reason !== undefined) {
    patch.skip_reason = fields.skip_reason || null
  } else if (v2Status !== 'skipped') {
    // Moving away from 'skipped' should clear any lingering skip_reason.
    patch.skip_reason = null
  }
  if (v2Status === 'completed') {
    patch.ended_at = new Date().toISOString()
  }

  const { error } = await supabase
    .from('workouts')
    .update(patch)
    .eq('id', workout_id)
  if (error) console.error('workouts update error:', error.message)
}

// Index of the last set with any data (weight or reps). -1 if all empty.
// Display-time padding can leave trailing nulls in the in-memory log; we
// don't want those leaking into the DB or back into a future lastSession.
function lastFilledSetIdx(weights: (number | null)[], reps: (number | null)[]): number {
  let idx = -1
  const maxLen = Math.max(weights.length, reps.length)
  for (let i = 0; i < maxLen; i++) {
    if (weights[i] != null || reps[i] != null) idx = i
  }
  return idx
}

/** How a save of exercise logs went. Saved in full only when nothing
 *  failed, collided or went unresolved. */
interface SaveResult {
  /** A read or write failed: which exercises' sets landed is unknown. */
  failed: boolean
  /** Exercises with a set the user logged on a set number another app's
   *  set (Hevy) holds: that set wasn't written. The next sync moves it to a
   *  free number and saves it (displacedSlots). */
  collided: string[]
  /** The set numbers other apps' sets hold, for each collided exercise. */
  taken?: Record<string, number[]>
  /** Exercises with sets but no match in the library: none were written. */
  unresolved?: string[]
}

/** Whether `name`'s sets didn't (all) land. */
const notSaved = (r: SaveResult, name: string) =>
  r.failed || r.collided.includes(name) || !!r.unresolved?.includes(name)

const savedInFull = (r: SaveResult) => !r.failed && r.collided.length === 0 && !r.unresolved?.length

// v2: per-set rows in workout_sets, not positional arrays on exercise_logs.
// Convert weights lbs → kg at write time (canonical kg storage); reads
// convert back for the UI which still uses the legacy in-memory shape.
// Gym mode shows "Not saved" unless the result is savedInFull.
async function persistExerciseSetsBatch(
  workout_id: string,
  logs: Record<string, ExerciseLogLocal>,
  quiet = false,
): Promise<SaveResult> {
  const userId = await getUserId()
  if (!userId) return { failed: true, collided: [] }
  let ok = true
  const collided = new Set<string>()
  const taken: Record<string, number[]> = {}

  // Pass 1: resolve exercise_id for each exercise (parallel)
  const resolved = await Promise.all(
    Object.entries(logs).map(async ([key, log]) => ({
      key,
      log,
      exercise_id: await resolveExerciseId(log),
    })),
  )

  // Rows another app wrote (Hevy, source 'imported') can share this workout
  // and exercise. This app never overwrites or deletes them: their slots are
  // skipped below (including any that arrived after the log was restored,
  // hence the read), and every delete is limited to source 'user'.
  const resolvedIds = Array.from(new Set(resolved.map(r => r.exercise_id).filter((id): id is string => id != null)))
  const foreign = new Map<string, Set<number>>()
  if (resolvedIds.length > 0) {
    const { data: foreignRows, error: foreignErr } = await supabase
      .from('workout_sets')
      .select('exercise_id, set_number, source')
      .eq('workout_id', workout_id)
      .in('exercise_id', resolvedIds)
      .neq('source', 'user')
    // Without this read there's no telling which slots are another app's,
    // so save nothing (gym mode offers Retry) rather than risk overwriting.
    if (foreignErr) { console.error('workout_sets read error:', foreignErr.message); return { failed: true, collided: [] } }
    for (const r of (foreignRows ?? []) as Array<{ exercise_id: string; set_number: number; source?: string | null }>) {
      if (typeof r.source !== 'string' || r.source === 'user') continue
      const nums = foreign.get(r.exercise_id) ?? new Set<number>()
      nums.add(r.set_number)
      foreign.set(r.exercise_id, nums)
    }
  }

  const setsToUpsert: Array<Record<string, unknown>> = []
  // For each exercise with sets, also clean up higher-numbered set rows
  // (user reduced their set count between flushes) and rows of slots the
  // user emptied since an earlier save.
  const trimLens = new Map<string, number>()
  const emptied = new Map<string, number[]>()
  // Exercises whose names didn't match the library — surfaced to the UI
  // after this batch so the user knows their typed sets weren't persisted.
  const unresolved: string[] = []
  const unresolvedKeys: string[] = []

  for (const { key, log, exercise_id } of resolved) {
    if (!exercise_id) {
      // Only flag exercises that actually had typed sets — an empty log
      // (no weights, no reps) means the user opened the row but didn't
      // enter anything, which isn't worth bothering them about.
      const hasTypedData = (log.weights_lbs ?? []).some(w => w != null)
        || (log.reps ?? []).some(r => r != null)
      if (hasTypedData) {
        unresolved.push(log.exercise_name)
        unresolvedKeys.push(key)
        console.warn(
          `[workoutStore] skipping sets for "${log.exercise_name}" — no matching exercises.id; ` +
          `pick from the library in Workout Planner to persist progression.`,
        )
      }
      continue
    }

    const trimLen = lastFilledSetIdx(log.weights_lbs, log.reps) + 1
    trimLens.set(exercise_id, trimLen)

    for (let i = 0; i < trimLen; i++) {
      if (isImportedSet(log, i) || foreign.get(exercise_id)?.has(i + 1)) {
        if (!isImportedSet(log, i) && slotHasData(log, i)) {
          console.warn(`[workoutStore] "${log.exercise_name}" set ${i + 1} not saved: another app's set holds that number`)
          collided.add(key)
          taken[key] = [...(foreign.get(exercise_id) ?? [])]
        }
        continue
      }
      const weight_lbs = log.weights_lbs[i]
      const reps_val = log.reps[i]
      // Skip a slot that's all-null; upsert only meaningful sets.
      if (weight_lbs == null && reps_val == null) {
        emptied.set(exercise_id, [...(emptied.get(exercise_id) ?? []), i + 1])
        continue
      }

      const weight_kg = weight_lbs == null
        ? null
        : Math.round((weight_lbs / LBS_PER_KG) * 100) / 100
      const completed = log.setsCompleted?.[i] ?? false
      const now = new Date().toISOString()

      // Every row carries the same keys: a bulk upsert fills a key missing
      // from one row with null, and metadata is NOT NULL.
      setsToUpsert.push({
        workout_id,
        exercise_id,
        set_number: i + 1,
        weight_kg,
        reps:         reps_val ?? null,
        rpe:          log.rpe?.[i] ?? null,
        completed_at: completed ? (log.completedAt?.[i] ?? now) : null,
        metadata:     { set_type: log.setTypes?.[i] ?? 'normal' },
        source:       'user',
        updated_at:   now,
      })
      // notes is intentionally omitted: log.notes carries the plan-default
      // (e.g. "60s rest"), not user observations, so writing it to every
      // set on every flush would clobber any future per-set note we add a
      // UI for. The plan template stays the source of truth for now.
    }
  }

  if (setsToUpsert.length > 0) {
    const { error } = await supabase
      .from('workout_sets')
      .upsert(setsToUpsert, { onConflict: 'workout_id,exercise_id,set_number' })
    if (error) { ok = false; console.error('workout_sets upsert error:', error.message) }
  }

  // Delete stale higher-numbered sets if the user shrunk their set count.
  // One DELETE per exercise — there's no batch-conditional-delete in PostgREST.
  // Only this app's own rows (see `foreign` above).
  for (const [exercise_id, trimLen] of trimLens) {
    const { error } = await supabase
      .from('workout_sets')
      .delete()
      .eq('workout_id', workout_id)
      .eq('exercise_id', exercise_id)
      .eq('source', 'user')
      .gte('set_number', trimLen + 1)
    if (error) { ok = false; console.error('workout_sets cleanup error:', error.message) }
  }
  for (const [exercise_id, numbers] of emptied) {
    const { error } = await supabase
      .from('workout_sets')
      .delete()
      .eq('workout_id', workout_id)
      .eq('exercise_id', exercise_id)
      .eq('source', 'user')
      .in('set_number', numbers)
    if (error) { ok = false; console.error('workout_sets cleanup error:', error.message) }
  }

  // Tell the UI about any typed sets that couldn't be persisted because
  // the exercise name didn't match the library. Fires after the upsert so
  // the toast appears alongside (not before) whatever did save.
  // `quiet`: a past day's retries, which already said so once.
  if (!quiet) emitUnresolved(unresolved)
  return { failed: !ok, collided: [...collided], taken, unresolved: unresolvedKeys }
}

/** The lift's status: its row's when known, else what the day's
 *  completed/skipped say about strength (a cache saved before liftStatus
 *  existed). Undefined = not completed or skipped as far as we know. */
export function liftStatusOf(state: DailyWorkoutState): string | undefined {
  if (state.liftStatus) return state.liftStatus
  if (state.completed && state.completedActivity === STRENGTH) return 'completed'
  if (state.skipped && state.skippedActivity === STRENGTH) return 'skipped'
  return undefined
}

// Push the given state's local exerciseLogs to Supabase under state.date,
// on that day's strength_training workout: only gym mode writes
// exerciseLogs, and it only logs strength, even on a day whose scheduled
// workout is a run or ride (the lift alongside it). Used by finishing the
// lift (saveFinishedLift) and the rollover rescue.
// No-ops if there are no sets to push.
// Not savedInFull when the save didn't go through (no workout row, a
// failed write, a set on another app's number, an exercise the library
// doesn't have), so the caller knows to keep its copy and try again.
async function flushExerciseLogsForDate(state: DailyWorkoutState, quiet = false): Promise<SaveResult> {
  if (Object.keys(state.exerciseLogs ?? {}).length === 0) return { failed: false, collided: [] }
  // Same skip rule as persistWorkoutLog — both must resolve the same row.
  const workout_id = await ensureTodayWorkout(state.date, STRENGTH, {
    adoptImported: liftStatusOf(state) !== 'skipped',
  })
  if (!workout_id) return { failed: true, collided: [] }
  return persistExerciseSetsBatch(workout_id, state.exerciseLogs, quiet)
}

// ── Rescuing a past day's unsaved sets ────────────────────────────────
// When the day turns over with sets typed but never saved (the rescue
// paths in loadState / ensureCache), today's empty state replaces the old
// one on disk. A copy of the old day waits here, by date, until its save
// lands, however long that takes: one that fails (offline at midnight) is
// re-sent on the next app start and when the connection comes back.

const RESCUE_KEY = 'healthtron_workout_rescue'
const _rescuesInFlight = new Set<string>()

function readRescues(): Record<string, DailyWorkoutState> {
  try {
    const raw = localStorage.getItem(RESCUE_KEY)
    const all = raw ? JSON.parse(raw) as Record<string, DailyWorkoutState> : {}
    return all && typeof all === 'object' ? all : {}
  } catch { return {} }
}

/** False when the disk had no room. */
function writeRescues(all: Record<string, DailyWorkoutState>): boolean {
  try {
    if (Object.keys(all).length === 0) localStorage.removeItem(RESCUE_KEY)
    else localStorage.setItem(RESCUE_KEY, JSON.stringify(all))
    return true
  } catch { return false }
}

/** Keep `state` (a past day) on disk and save it. */
function rescueDay(state: DailyWorkoutState) {
  const all = { ...readRescues(), [state.date]: state }
  if (!writeRescues(all)) {
    // Full. The day's own entry, which today's is about to replace, makes
    // room for this copy of it.
    try { localStorage.removeItem(LS_KEY) } catch { /* disabled */ }
    writeRescues(all)
  }
  runRescue(state.date, state).catch(console.error)
}

/** `first`: the state as it was just rescued, sent even if the disk had no
 *  room for its copy. */
async function runRescue(date: string, first?: DailyWorkoutState): Promise<void> {
  if (_rescuesInFlight.has(date)) return
  const state = first ?? readRescues()[date]
  if (!state) return
  _rescuesInFlight.add(date)
  let moved = false
  try {
    const r = await flushExerciseLogsForDate(state, !first)
    if (r.failed) return
    // What still isn't saved stays. A set on another app's number moves to a
    // free one, as the sync does for today, and goes again below. An
    // exercise the library doesn't have waits until it does.
    const left: Record<string, ExerciseLogLocal> = {}
    for (const [name, log] of Object.entries(state.exerciseLogs)) {
      if (r.collided.includes(name)) { left[name] = movedPast(log, r.taken?.[name] ?? []); moved = true }
      else if (r.unresolved?.includes(name)) left[name] = log
    }
    // Replace the copy that was sent — not a newer one written meanwhile.
    const { [date]: current, ...rest } = readRescues()
    if (current && JSON.stringify(current) !== JSON.stringify(state)) return
    writeRescues(Object.keys(left).length > 0 ? { ...rest, [date]: { ...state, exerciseLogs: left } } : rest)
  } finally {
    _rescuesInFlight.delete(date)
  }
  if (moved) await runRescue(date)
}

/** `log` with the sets logged here on `taken` set numbers (another app's)
 *  moved past them. */
function movedPast(log: ExerciseLogLocal, taken: number[]): ExerciseLogLocal {
  const theirs: ExerciseLogLocal = {
    ...log,
    weights_lbs: [], reps: [], setsCompleted: [], completedAt: [], rpe: [], setTypes: [],
    importedSets: importedFlags(taken.map(n => n - 1)),
  }
  return withServerImported(log, theirs) ?? log
}

function retryRescues() {
  for (const date of Object.keys(readRescues())) runRescue(date).catch(console.error)
}

// ── Saving as you go (gym mode) ───────────────────────────────────────
// Gym mode saves an exercise's sets as soon as one is ticked (and shortly
// after a ticked set is edited) instead of holding them in localStorage
// until Mark Done, a gap in which a whole workout can be lost.
//
// Saves for one exercise run one after another (a chain per exercise), and
// each reads the LIVE log when its turn comes, after its awaits: the last
// save to land always carries the latest values, however the network
// reorders requests. Nothing here writes _cache, so the snapshot rule above
// writeCache doesn't come into it.

const EDIT_SAVE_DELAY_MS = 800
const _saveTimers = new Map<string, ReturnType<typeof setTimeout>>()
const _pendingActivity = new Map<string, { date: string; name: string; activity: string }>()
const _saveChains = new Map<string, Promise<void>>()
const _failedSaves = new Map<string, { date: string; name: string; activity: string }>()
let _savesInFlight = 0

export interface SaveState {
  saving: boolean
  /** Exercises whose last save failed; Retry re-sends them. */
  failed: string[]
}

function saveKey(date: string, name: string) { return `${date}|${name}` }

function runExerciseSave(date: string, name: string, activity: string): Promise<void> {
  const key = saveKey(date, name)
  _savesInFlight++
  notify()
  const prev = _saveChains.get(key) ?? Promise.resolve()
  const run = prev.then(async () => {
    let ok = false
    let collided = false
    try {
      const workout_id = await ensureTodayWorkout(date, activity)
      const live = _cache
      const log = live && live.date === date ? live.exerciseLogs[name] : undefined
      // The day rolled over (the rescue saves it) or the log was discarded.
      if (!workout_id) ok = false
      else if (!log) ok = true
      else {
        const r = await persistExerciseSetsBatch(workout_id, { [name]: log })
        ok = savedInFull(r)
        collided = r.collided.length > 0
      }
    } catch (err) {
      console.error('set save failed:', err)
    }
    if (ok) _failedSaves.delete(key)
    else _failedSaves.set(key, { date, name, activity })
    // A set logged here sits on a number another app's set holds: the sync
    // brings that set in, moves this one past it and saves it again.
    if (collided && date === getHomeDateStr()) syncFromSupabase().catch(console.error)
  }).finally(() => {
    _savesInFlight--
    if (_saveChains.get(key) === run) _saveChains.delete(key)
    notify()
  })
  _saveChains.set(key, run)
  return run
}

/** Save one exercise's sets after `delayMs` (0 = now). A later call for the
 *  same exercise replaces a pending one. */
function scheduleExerciseSave(date: string, name: string, activity: string, delayMs: number) {
  const key = saveKey(date, name)
  const pending = _saveTimers.get(key)
  if (pending) clearTimeout(pending)
  _saveTimers.delete(key)
  if (delayMs <= 0) {
    _pendingActivity.delete(key)
    runExerciseSave(date, name, activity).catch(console.error)
    return
  }
  _saveTimers.set(key, setTimeout(() => {
    _saveTimers.delete(key)
    _pendingActivity.delete(key)
    runExerciseSave(date, name, activity).catch(console.error)
  }, delayMs))
  // Pending edits count as unsaved for the indicator.
  _pendingActivity.set(key, { date, name, activity })
  notify()
}

/** Send every pending (debounced) save now — before Mark Done, and when the
 *  app is backgrounded or closed. */
function flushPendingSaves(): Promise<void>[] {
  const runs: Promise<void>[] = []
  for (const [key, timer] of _saveTimers) {
    clearTimeout(timer)
    const p = _pendingActivity.get(key)
    if (p) runs.push(runExerciseSave(p.date, p.name, p.activity))
  }
  _saveTimers.clear()
  _pendingActivity.clear()
  return runs
}

function cancelPendingSaves() {
  for (const timer of _saveTimers.values()) clearTimeout(timer)
  _saveTimers.clear()
  _pendingActivity.clear()
}

/** Delete today's saved sets of these exercises (the day-swap discards
 *  them). Waits for in-flight saves first so none lands after the delete. */
async function discardSavedSets(date: string, logs: ExerciseLogLocal[]): Promise<void> {
  if (logs.length === 0) return
  await Promise.allSettled([..._saveChains.values()])
  const userId = await getUserId()
  if (!userId) return
  const ids = (await Promise.all(logs.map(resolveExerciseId))).filter((id): id is string => id != null)
  if (ids.length === 0) return
  const { data } = await supabase
    .from('workouts')
    .select('id')
    .eq('user_id', userId)
    .eq('local_date', date)
    .eq('planned_type', 'strength_training')
    .eq('source', 'planned')
    .is('deleted_at', null)
  const workoutIds = ((data ?? []) as { id: string }[]).map(r => r.id)
  if (workoutIds.length === 0) return
  // This app's own rows only: a set imported from Hevy is Hevy's to delete.
  const { error } = await supabase
    .from('workout_sets')
    .delete()
    .in('workout_id', workoutIds)
    .in('exercise_id', ids)
    .eq('source', 'user')
  if (error) console.error('discard saved sets failed:', error.message)
}

/** Remove the lift's workout for `date` when gym mode created it and
 *  nothing went on it: not finished or skipped, no sets from any app and
 *  no activity recorded on it (an adopted Strava or Hevy workout stays).
 *  Soft delete (deleted_at), which every read skips; a new lift that day
 *  gets a fresh row. Waits for in-flight saves so none lands after. */
async function discardEmptyLift(date: string): Promise<void> {
  // Start's write too: on a slow connection it can still be creating the
  // row, which would then land after the check below found none.
  await Promise.allSettled([..._saveChains.values(), ..._startWrites])
  const userId = await getUserId()
  if (!userId) return
  const { data: row, error } = await supabase
    .from('workouts')
    .select('id, status')
    .eq('user_id', userId)
    .eq('local_date', date)
    .eq('planned_type', activityTypeToTypeId(STRENGTH))
    .eq('source', 'planned')
    .is('deleted_at', null)
    .maybeSingle()
  if (error) { console.error('cancel lift: workout read failed:', error.message); return }
  const id = (row as { id?: string; status?: string } | null)?.id
  const status = (row as { status?: string } | null)?.status
  if (!id || (status !== 'planned' && status !== 'in_progress')) return
  const [sets, acts] = await Promise.all([
    supabase.from('workout_sets').select('id').eq('workout_id', id).limit(1),
    supabase.from('activities').select('id').eq('workout_id', id).limit(1),
  ])
  if (sets.error || acts.error) { console.error('cancel lift: check failed:', (sets.error ?? acts.error)?.message); return }
  if ((sets.data ?? []).length > 0 || (acts.data ?? []).length > 0) return
  const now = new Date().toISOString()
  const { error: delErr } = await supabase
    .from('workouts')
    .update({ deleted_at: now, updated_at: now })
    .eq('id', id)
    .in('status', ['planned', 'in_progress'])
  if (delErr) console.error('cancel lift: remove failed:', delErr.message)
}

/** Start's writes still going out (discardEmptyLift waits for them). */
const _startWrites = new Set<Promise<void>>()

/** Stamp today's workout as started (gym mode's Start): started_at and
 *  status 'in_progress', only on a row that's still just planned and not
 *  started — never over a completed or adopted activity's times. */
async function markStarted(date: string, activity: string, startedAt: string): Promise<void> {
  const workout_id = await ensureTodayWorkout(date, activity)
  if (!workout_id) return
  const { error } = await supabase
    .from('workouts')
    .update({ started_at: startedAt, status: 'in_progress', updated_at: new Date().toISOString() })
    .eq('id', workout_id)
    .eq('status', 'planned')
    .is('started_at', null)
  if (error) console.error('workouts start error:', error.message)
}

// ── Finishing the lift ────────────────────────────────────────────────
// Finish in gym mode (or Mark Done on a strength day) saves all of the
// lift's sets in one batch; its pending edits ride along, so their timers
// are dropped. The day carries liftUnsaved (on disk) from before the batch
// goes out until it lands. A batch that fails marks each exercise failed —
// gym mode's summary shows it and offers Retry — and goes again on Retry,
// when the connection comes back and on the next app open; past midnight
// the rescue sends it (hasUnflushedSets). Nothing else would: a finished
// lift's sets aren't saved again otherwise.

let _finishChain: Promise<void> | null = null

function saveFinishedLift(): void {
  const s = ensureCache()
  if (Object.keys(s.exerciseLogs).length === 0) return
  const date = s.date
  cancelPendingSaves()
  if (!s.liftUnsaved) update(cur => ({ ...cur, liftUnsaved: true }))
  _savesInFlight++
  notify()
  const run: Promise<void> = (_finishChain ?? Promise.resolve()).then(async () => {
    // The LIVE state when this batch's turn comes, so it sends the latest
    // values. Past midnight the day is the rescue's; a batch queued behind
    // one that landed has nothing left to send.
    const state = _cache
    if (!state || state.date !== date || !state.liftUnsaved) return
    let r: SaveResult = { failed: true, collided: [] }
    try {
      r = await flushExerciseLogsForDate(state)
    } catch (err) {
      console.error('finish save failed:', err)
    }
    for (const name of Object.keys(state.exerciseLogs)) {
      const key = saveKey(date, name)
      if (notSaved(r, name)) _failedSaves.set(key, { date, name, activity: STRENGTH })
      else _failedSaves.delete(key)
    }
    if (savedInFull(r)) clearLiftUnsaved(date)
    // As in runExerciseSave: the sync moves the set and saves it again.
    else if (r.collided.length > 0) syncFromSupabase().catch(console.error)
  }).finally(() => {
    _savesInFlight--
    if (_finishChain === run) _finishChain = null
    notify()
  })
  _finishChain = run
}

/** The finished lift's batch landed: drop liftUnsaved from the LIVE cache,
 *  read right before the write (see writeCache). */
function clearLiftUnsaved(date: string) {
  const live = _cache
  if (!live || live.date !== date || !live.liftUnsaved) return
  const { liftUnsaved: _sent, ...rest } = live
  void _sent
  writeCache(rest)
  notify()
}

// True when this state has typed exerciseLogs that have not been flushed
// by finishing or skipping the lift, or whose finishing batch hasn't
// landed. The rescue paths use this to decide whether to fire an
// out-of-band flush before dropping a stale cache entry.
// Only the lift's own status counts: a run marked done says nothing about
// the sets of a lift done alongside it.
function hasUnflushedSets(state: DailyWorkoutState | null | undefined): boolean {
  if (!state) return false
  const hasLogs = Object.keys(state.exerciseLogs ?? {}).length > 0
  if (state.liftUnsaved) return hasLogs
  const lift = liftStatusOf(state)
  if (lift === 'completed' || lift === 'skipped') return false
  return hasLogs
}

// ── Supabase sync (called on app startup) ─────────────────────────────

type WorkoutRow = {
  id: string; status: string; skip_reason: string | null; planned_type: string; updated_at: string | null
  /** Absent from a bootstrap read made before 20261114030000. */
  started_at?: string | null
}
type WorkoutSetRow = {
  workout_id: string
  exercise_id: string
  set_number: number
  weight_kg: number | null
  reps: number | null
  completed_at: string | null
  rpe?: number | null
  set_type?: string | null
  /** 'user' (this app) or 'imported' (Hevy). Absent from a bootstrap read
   *  made before 20261115000000, which restores as this app's. */
  source?: string | null
  /** null when the exercise row isn't readable: the id stands in. */
  exercise_name: string | null
}

/** Today's planned workout rows, and sets of them ordered by exercise_id
 *  then set_number, as read on app open: either by App's bootstrap
 *  (lib/bootstrap, every row's sets) or by readRemoteDay below (the active
 *  row's only). The sync uses the active row's. */
export interface RemoteWorkoutDay {
  date: string
  rows: WorkoutRow[]
  sets: WorkoutSetRow[]
}

/** The row the user is actually working in. Prefer completed; else the
 *  earliest non-skipped row (planned/in_progress); a day of only-skipped
 *  rows has no active workout. Per-status winners: latest updated_at wins
 *  within a status.
 *
 *  The completed and skipped rows (the day's completed/skipped) prefer a
 *  workout other than the lift: a lift done alongside a run or ride must
 *  not stand in for it. The lift has its own row (`liftRow`, at most one a
 *  day: workouts_planned_uniq), and the sets and start time come from it
 *  (`setsRow`) unless it was skipped. */
function pickRows(rows: WorkoutRow[]) {
  const latestOf = (rs: WorkoutRow[]): WorkoutRow | null =>
    rs.reduce<WorkoutRow | null>((best, r) =>
      !best || ((r.updated_at ?? '') > (best.updated_at ?? '')) ? r : best, null)
  const liftType = activityTypeToTypeId(STRENGTH)
  const others = rows.filter(r => r.planned_type !== liftType)
  const liftRow = rows.find(r => r.planned_type === liftType) ?? null
  const statusRow = (status: string): WorkoutRow | null =>
    latestOf(others.filter(r => r.status === status))
      ?? (liftRow?.status === status ? liftRow : null)
  const completedRow = statusRow('completed')
  const skippedRow = statusRow('skipped')
  const activeRow = latestOf(rows.filter(r => r.status === 'completed'))
    ?? rows.find(r => r.status !== 'skipped') ?? null
  const setsRow = liftRow && liftRow.status !== 'skipped' ? liftRow : activeRow
  return { completedRow, skippedRow, activeRow, liftRow, setsRow }
}

async function readRemoteDay(userId: string, date: string): Promise<RemoteWorkoutDay> {
  // Fetch ALL of today's planned rows, not just the earliest: ensureTodayWorkout
  // creates one row per (date, planned_type), so a day can legitimately hold
  // e.g. a skipped Run row AND a completed Strength row (skip, then plan edit
  // or day-swap, then complete). Restoring from a single earliest-created row
  // silently dropped the newer row's state on reload.
  //
  // Every read here throws on error, ending the sync with nothing merged: a
  // failed read looks like an empty one, and an empty sets read would pass
  // for "every imported set was deleted in Hevy".
  const { data: wRowsData, error: wErr } = await supabase
    .from('workouts')
    .select('id, status, skip_reason, planned_type, updated_at, started_at')
    .eq('user_id', userId)
    .eq('local_date', date)
    .eq('source', 'planned')
    .is('deleted_at', null)
    .order('created_at', { ascending: true })
  if (wErr) throw new Error(`workouts read failed: ${wErr.message}`)
  const rows = (wRowsData ?? []) as WorkoutRow[]

  const sets: WorkoutSetRow[] = []
  const workout_id = pickRows(rows).setsRow?.id ?? null
  if (workout_id) {
    const { data: setRows, error: setErr } = await supabase
      .from('workout_sets')
      .select('exercise_id, set_number, weight_kg, reps, completed_at, rpe, set_type:metadata->>set_type, source')
      .eq('workout_id', workout_id)
      .order('exercise_id', { ascending: true })
      .order('set_number', { ascending: true })
    if (setErr) throw new Error(`workout_sets read failed: ${setErr.message}`)

    if (setRows && setRows.length > 0) {
      const exerciseIds = Array.from(new Set(setRows.map(r => r.exercise_id as string)))
      const { data: exRows, error: exErr } = await supabase
        .from('exercises')
        .select('id, name')
        .in('id', exerciseIds)
      if (exErr) throw new Error(`exercises read failed: ${exErr.message}`)
      const idToName = new Map<string, string>(
        (exRows ?? []).map(r => [r.id as string, r.name as string]),
      )
      for (const row of setRows) {
        sets.push({
          workout_id,
          exercise_id: row.exercise_id as string,
          set_number: row.set_number as number,
          weight_kg: row.weight_kg as number | null,
          reps: row.reps as number | null,
          completed_at: row.completed_at as string | null,
          rpe: row.rpe == null ? null : Number(row.rpe),
          set_type: (row.set_type as string | null) ?? null,
          source: (row.source as string | null) ?? null,
          exercise_name: idToName.get(row.exercise_id as string) ?? null,
        })
      }
    }
  }
  return { date, rows, sets }
}

/** `read`: App's app-open bootstrap of today (lib/bootstrap), started in the
 *  same synchronous block as this call; when it resolves undefined (or for
 *  another day), this reads the rows itself. */
async function syncFromSupabase(read?: Promise<RemoteWorkoutDay | undefined>): Promise<void> {
  const date = getHomeDateStr()
  // `snapshot` is captured BEFORE the async reads so we can detect which
  // top-level fields the user mutated mid-sync (e.g. typed sets, tapped
  // Mark Done). At write time we'll preserve those local mutations and
  // only apply remote data to fields that didn't change. The shallow spread
  // freezes the field references; the original objects (cached.exerciseLogs
  // in particular) are immutable per the {...s, exerciseLogs: {...}} pattern
  // every update() callback uses. Taken before any await: App's bootstrap
  // read is already on its way, so a mutation made after it went out must
  // show up as one.
  const snapshot = ensureCache()
  if (snapshot.date !== date) return

  const userId = await getUserId()
  if (!userId) return

  // ── Async reads — no _cache mutation in this section ──────────────────
  // We collect remote data into plain locals, then merge atomically against
  // the LIVE _cache at the end. Earlier versions of this function mutated a
  // stale `{ ...snapshot }` copy and wrote it back via writeCache(state),
  // which clobbered any sets the user typed during these awaits — the
  // "local-wins" merge was against the stale snapshot's exerciseLogs, not
  // the live _cache.exerciseLogs.
  const pre = await read
  const remote = pre && pre.date === date ? pre : await readRemoteDay(userId, date)

  // completed and skipped restore independently — DailyWorkoutState tracks
  // both, and the hook resolves which applies by matching the activity type.
  // The lift's own status, sets and start time come from its row.
  const { completedRow, skippedRow, liftRow, setsRow } = pickRows(remote.rows)

  const remoteCompleted = completedRow != null
  const remoteCompletedActivity = completedRow ? typeIdToActivityType(completedRow.planned_type) : ''
  const remoteSkipped = skippedRow != null
  const remoteSkipReason = skippedRow ? (skippedRow.skip_reason ?? '') : ''
  const remoteSkippedActivity = skippedRow ? typeIdToActivityType(skippedRow.planned_type) : ''
  const remoteLiftStatus = liftRow?.status
  // Gym mode's clock: only the lift's start, never a run's or ride's.
  const remoteStartedAt = (liftRow && liftRow.status !== 'skipped' ? liftRow.started_at : null) ?? ''

  const remoteLogs: Record<string, ExerciseLogLocal> = {}
  // Slots holding another app's set (source 'imported'), per log name.
  const importedSlots = new Map<string, number[]>()
  const setRows = setsRow ? remote.sets.filter(r => r.workout_id === setsRow.id) : []
  for (const row of setRows) {
    const ex_id = row.exercise_id
    const name = row.exercise_name ?? ex_id
    if (!remoteLogs[name]) {
      remoteLogs[name] = {
        exercise_name: name,
        exercise_id:   ex_id,
        planned_sets:  0,
        planned_reps:  '',
        rest:          '',
        weights_lbs:   [],
        reps:          [],
        setsCompleted: [],
        completedAt:   [],
        rpe:           [],
        setTypes:      [],
        completed:     false,
        notes:         '',
      }
    }
    const log = remoteLogs[name]
    const setIdx = row.set_number - 1
    padLog(log, setIdx + 1)
    log.completedAt![setIdx] = row.completed_at
    log.rpe![setIdx] = row.rpe == null ? null : Number(row.rpe)
    log.setTypes![setIdx] = row.set_type == null ? null : asSetType(row.set_type)

    const w_kg = row.weight_kg
    log.weights_lbs[setIdx] = w_kg == null
      ? null
      : Math.round(w_kg * LBS_PER_KG * 10) / 10
    log.reps[setIdx] = row.reps
    log.setsCompleted![setIdx] = row.completed_at != null
    // Only an explicit other source: a row without one (an older bootstrap)
    // restores as this app's, as it always did.
    if (typeof row.source === 'string' && row.source !== 'user') {
      importedSlots.set(name, [...(importedSlots.get(name) ?? []), setIdx])
    }
  }

  for (const [name, log] of Object.entries(remoteLogs)) {
    log.completed = (log.setsCompleted?.length ?? 0) > 0
      && log.setsCompleted!.every(Boolean)
    const flags = importedFlags(importedSlots.get(name) ?? [])
    if (flags) log.importedSets = flags
  }

  // ── Atomic merge against the LIVE _cache ──────────────────────────────
  // The read of `_cache` and the call to `writeCache(next)` below run in a
  // single synchronous block — no other code can interleave. So anything
  // the user has done since `snapshot` (sets typed, Mark Done tapped) is
  // visible here as `live` and is preserved into `next`.
  const live = _cache
  if (!live || live.date !== date) return

  const next: DailyWorkoutState = { ...live }

  // Top-level fields. If the live value diverged from the snapshot during
  // sync, the user mutated it locally and we preserve `live`. Otherwise
  // remote (DB) is authoritative.
  if (live.completed === snapshot.completed) {
    next.completed = remoteCompleted
    next.completedActivity = remoteCompletedActivity
  }
  if (live.skipped === snapshot.skipped) {
    next.skipped = remoteSkipped
    next.skipReason = remoteSkipReason
    next.skippedActivity = remoteSkippedActivity
  }
  // A lift's status is only ever set by a row it has, so an empty read (a
  // failed one looks the same) leaves the local status alone.
  if (live.liftStatus === snapshot.liftStatus && remote.rows.length > 0) {
    if (remoteLiftStatus) next.liftStatus = remoteLiftStatus
    else delete next.liftStatus
  }
  // exerciseLogs: per-key local-wins. Start from `live` (preserving any
  // entries the user typed during sync), then fill in remote entries for
  // exercises the user hasn't touched locally. Indexing by exercise_id
  // (when present) catches the rename case where the same canonical library
  // exercise lives under a custom name locally vs the library name remotely.
  const mergedLogs: Record<string, ExerciseLogLocal> = { ...live.exerciseLogs }
  const liveNameById = new Map<string, string>()
  for (const [name, l] of Object.entries(live.exerciseLogs)) {
    if (l.exercise_id != null && !liveNameById.has(l.exercise_id)) liveNameById.set(l.exercise_id, name)
  }
  // An exercise the user has a log for keeps it (local-wins), except its
  // imported sets, which follow the server (withServerImported).
  const reconciled = new Set<string>()
  // Logs with a set moved past an imported one on its number: saved again
  // below, under the new number.
  const moved: string[] = []
  for (const [name, remoteLog] of Object.entries(remoteLogs)) {
    const liveName = mergedLogs[name] ? name
      : remoteLog.exercise_id ? liveNameById.get(remoteLog.exercise_id) : undefined
    if (liveName === undefined) { mergedLogs[name] = remoteLog; continue }
    reconciled.add(liveName)
    if (displacedSlots(mergedLogs[liveName], remoteLog).length > 0) moved.push(liveName)
    const withImported = withServerImported(mergedLogs[liveName], remoteLog)
    if (withImported) mergedLogs[liveName] = withImported
  }
  // Imported sets the server no longer has (deleted in Hevy) leave the logs
  // too — but only when today's workouts were read, not on an empty read.
  if (remote.rows.length > 0) {
    for (const [name, l] of Object.entries(mergedLogs)) {
      if (reconciled.has(name) || remoteLogs[name] === l) continue
      const withImported = withServerImported(l, undefined)
      if (withImported) mergedLogs[name] = withImported
    }
  }
  next.exerciseLogs = mergedLogs
  // Start time only ever goes from unset to set within a day: a local Start
  // wins (its write may not have landed yet); otherwise take the saved one.
  if (!live.startedAt && live.startedAt === snapshot.startedAt && remoteStartedAt) next.startedAt = remoteStartedAt

  // Skip cache write + notify if nothing actually changed — otherwise every
  // app-focus fires a render storm through all subscribers.
  if (JSON.stringify(next) === JSON.stringify(live)) return
  writeCache(next)
  notify()
  for (const name of moved) scheduleExerciseSave(date, name, STRENGTH, 0)
}

// ── Public store ──────────────────────────────────────────────────────

export const workoutStore = {
  // ── Reads ──────────────────────────────────────────────────────────

  getTodayState(): DailyWorkoutState {
    return ensureCache()
  },

  // ── Writes ─────────────────────────────────────────────────────────

  skip(reason?: string, activityType?: string) {
    const date = getHomeDateStr()
    update(s => ({
      ...s,
      skipped: true,
      skipReason: reason ?? '',
      skippedActivity: activityType ?? '',
      completed: false,
      completedActivity: '',
      ...(activityType === STRENGTH ? { liftStatus: 'skipped' } : {}),
    }))
    persistWorkoutLog(date, {
      activity_type: activityType ?? 'Unknown',
      status: 'skipped',
      skip_reason: reason ?? '',
    }).catch(console.error)
  },

  /** Mark the day's scheduled workout done (On Deck, or gym mode's Finish
   *  on a strength day). */
  complete(activityType?: string) {
    const date = getHomeDateStr()
    const isLift = activityType === STRENGTH
    update(s => ({
      ...s,
      completed: true,
      completedActivity: activityType ?? '',
      skipped: false,
      skipReason: '',
      skippedActivity: '',
      ...(isLift ? { liftStatus: 'completed' } : {}),
    }))
    persistWorkoutLog(date, {
      activity_type: activityType ?? 'Unknown',
      status: 'completed',
    }).catch(console.error)
    // exerciseLogs are the lift's. A run or ride marked done leaves them,
    // and the saves still pending for a lift alongside it, alone.
    if (!isLift) return
    // Upload all per-set data now that the user has finalized the workout,
    // pending edits included (saveFinishedLift).
    saveFinishedLift()
  },

  /** Gym mode's Finish for a lift done alongside the day's run, ride or
   *  rest day: completes today's strength_training row and saves its sets,
   *  without touching the day's completed/skipped (the other workout's). */
  completeLift() {
    const date = getHomeDateStr()
    update(s => ({ ...s, liftStatus: 'completed' }))
    persistWorkoutLog(date, { activity_type: STRENGTH, status: 'completed' }).catch(console.error)
    saveFinishedLift()
  },

  /** Start a lift on a day whose workout isn't strength (On Deck): from a
   *  plan day's exercises, or blank (null). Picking again before anything
   *  is logged switches it. */
  beginLift(fromDay: string | null) {
    update(s => {
      const next = { ...s, liftFrom: fromDay ?? '' }
      // A new lift (not a switch of one already started) starts its own
      // clock, whatever start time an earlier, cancelled one left behind.
      if (s.liftFrom === undefined && !Object.values(s.exerciseLogs).some(logHasData)) delete next.startedAt
      return next
    })
  },

  /** Undo a lift started by mistake on a day whose workout isn't strength,
   *  only while nothing is logged for it (no weight, reps or tick) and it
   *  isn't finished: forgets what it started from, its added exercises and
   *  its start time, and removes the empty workout gym mode created for it.
   *  Returns whether it was cancelled. */
  cancelLift(): boolean {
    const s = ensureCache()
    if (Object.values(s.exerciseLogs).some(logHasData)) return false
    if (liftStatusOf(s) === 'completed') return false
    // A pending save would re-create the workout after it's removed.
    cancelPendingSaves()
    update(cur => {
      const { liftFrom: _from, addedExercises: _added, startedAt: _started, liftStatus: _status, ...rest } = cur
      void _from; void _added; void _started; void _status
      return { ...rest, exerciseLogs: {} }
    })
    discardEmptyLift(s.date).catch(console.error)
    return true
  },

  /** Add an exercise to today's lift (gym mode). One already listed by the
   *  plan or added before is left as is. */
  addExercise(exercise: AddedExercise) {
    const name = exercise.name.trim()
    if (!name) return
    update(s => {
      const added = s.addedExercises ?? []
      if (added.some(a => a.name === name || (!!exercise.exerciseId && a.exerciseId === exercise.exerciseId))) return s
      const entry: AddedExercise = exercise.exerciseId ? { name, exerciseId: exercise.exerciseId } : { name }
      return { ...s, addedExercises: [...added, entry] }
    })
  },

  /** Take an added exercise back out, only while nothing is logged for it
   *  (no weight, reps or tick): logged sets may already be saved. Returns
   *  whether it was removed. */
  removeAddedExercise(name: string): boolean {
    const s = ensureCache()
    if (!(s.addedExercises ?? []).some(a => a.name === name)) return false
    if (logHasData(s.exerciseLogs[name])) return false
    update(cur => {
      const { [name]: _dropped, ...logs } = cur.exerciseLogs
      void _dropped
      return {
        ...cur,
        addedExercises: (cur.addedExercises ?? []).filter(a => a.name !== name),
        exerciseLogs: logs,
      }
    })
    return true
  },

  /** Gym mode's Start: stamps the start time locally (the clock) and on
   *  today's workout row. Starting again keeps the first time. */
  start(activityType: string) {
    const date = getHomeDateStr()
    const startedAt = ensureCache().startedAt || new Date().toISOString()
    update(s => (s.startedAt ? s : { ...s, startedAt }))
    const write = markStarted(date, activityType, startedAt).catch(console.error)
    _startWrites.add(write)
    void write.finally(() => { _startWrites.delete(write) })
  },

  /** Gym mode's one write: change any of a set's fields and save the
   *  exercise — at once when a set is ticked or unticked, shortly after for
   *  edits (typing a weight shouldn't send a request per keystroke).
   *  `baseLen` is the set count on screen (see saveWeight). */
  editSet(
    exerciseName: string,
    setIdx: number,
    patch: SetPatch,
    planData: PlanData,
    { baseLen, activity }: { baseLen?: number; activity: string },
  ) {
    // Another app's set (Hevy) stays as that app logged it.
    if (isImportedSet(ensureCache().exerciseLogs[exerciseName], setIdx)) return
    const date = getHomeDateStr()
    update(s => ({
      ...s,
      exerciseLogs: {
        ...s.exerciseLogs,
        [exerciseName]: applySetPatch(s.exerciseLogs[exerciseName], exerciseName, setIdx, patch, planData, baseLen),
      },
    }))
    scheduleExerciseSave(date, exerciseName, activity, patch.done !== undefined ? 0 : EDIT_SAVE_DELAY_MS)
  },

  /** Whether gym mode's saves are going out or failed. */
  getSaveState(): SaveState {
    return {
      saving: _savesInFlight > 0 || _saveTimers.size > 0,
      failed: [..._failedSaves.values()].map(f => f.name),
    }
  },

  /** Re-send every save that failed. A finished lift whose batch didn't
   *  land goes again as one batch, every exercise of it. */
  retrySaves() {
    const s = ensureCache()
    if (s.liftUnsaved) saveFinishedLift()
    for (const f of [..._failedSaves.values()]) {
      if (s.liftUnsaved && f.date === s.date) continue
      scheduleExerciseSave(f.date, f.name, f.activity, 0)
    }
  },

  // Linking an activity to its planned workout happens server-side at ingest
  // (_shared/workoutLink.ts findOrCreateWorkout). When the activity arrives
  // before any planned row exists, ensureTodayWorkout adopts the imported
  // workout ingest created for it — see its doc comment.

  saveWeight(
    exerciseName: string,
    setIdx: number,
    weight: number | null,
    planData: PlanData,
    setsCompleted?: boolean[],
    baseLen?: number,
  ) {
    update(s => {
      const log = cloneOrCreate(s.exerciseLogs[exerciseName], exerciseName, planData)

      // Pad to whichever is larger: the slot being written or the displayed
      // set count (so filling set 1 of N keeps the other N-1 rows visible).
      const targetLen = Math.max(setIdx + 1, baseLen ?? 0)
      while (log.weights_lbs.length < targetLen) log.weights_lbs.push(null)
      while (log.reps.length < targetLen) log.reps.push(null)
      log.weights_lbs[setIdx] = weight

      if (setsCompleted) {
        log.setsCompleted = setsCompleted
        log.completed = setsCompleted.every(Boolean)
      }

      return { ...s, exerciseLogs: { ...s.exerciseLogs, [exerciseName]: log } }
    })
  },

  saveReps(
    exerciseName: string,
    setIdx: number,
    reps: number | null,
    planData: PlanData,
    setsCompleted?: boolean[],
    baseLen?: number,
  ) {
    update(s => {
      const log = cloneOrCreate(s.exerciseLogs[exerciseName], exerciseName, planData)

      const targetLen = Math.max(setIdx + 1, baseLen ?? 0)
      while (log.reps.length < targetLen) log.reps.push(null)
      while (log.weights_lbs.length < targetLen) log.weights_lbs.push(null)
      log.reps[setIdx] = reps

      if (setsCompleted) {
        log.setsCompleted = setsCompleted
        log.completed = setsCompleted.every(Boolean)
      }

      return { ...s, exerciseLogs: { ...s.exerciseLogs, [exerciseName]: log } }
    })
  },

  /** Append one empty set slot to weights + reps (and setsCompleted if set). */
  addSet(exerciseName: string, planData: PlanData, baseLen?: number) {
    update(s => {
      const log = cloneOrCreate(s.exerciseLogs[exerciseName], exerciseName, planData)
      // Floor matches the UI's 1-set minimum and (when supplied) the
      // displayed set count, so adding from a lastSession-sourced default
      // of N grows to N+1 — not 2 — even when no weights have been entered.
      const currentLen = Math.max(
        1,
        baseLen ?? 0,
        log.weights_lbs.length,
        log.reps.length,
        log.setsCompleted?.length ?? 0,
      )
      const newLen = currentLen + 1
      while (log.weights_lbs.length < newLen) log.weights_lbs.push(null)
      while (log.reps.length < newLen) log.reps.push(null)
      if (log.setsCompleted) {
        while (log.setsCompleted.length < newLen) log.setsCompleted.push(false)
        // Newly-added set isn't done yet → exercise can't be complete.
        log.completed = log.setsCompleted.every(Boolean)
      }
      return { ...s, exerciseLogs: { ...s.exerciseLogs, [exerciseName]: log } }
    })
  },

  removeSet(exerciseName: string, planData: PlanData, baseLen?: number, activity?: string) {
    const existing = ensureCache().exerciseLogs[exerciseName]
    const currentLen = Math.max(
      baseLen ?? 0,
      existing?.weights_lbs?.length ?? 0,
      existing?.reps?.length ?? 0,
      existing?.setsCompleted?.length ?? 0,
    )
    if (currentLen <= 1) return
    // The last row is another app's set (Hevy): it's removed there, not here.
    if (isImportedSet(existing, currentLen - 1)) return

    update(s => {
      const log = cloneOrCreate(s.exerciseLogs[exerciseName], exerciseName, planData)
      const newLen = currentLen - 1
      // Pad first (the log may be shorter than baseLen if no weights have
      // been entered yet), then trim — both branches converge on newLen.
      while (log.weights_lbs.length < newLen) log.weights_lbs.push(null)
      while (log.reps.length < newLen) log.reps.push(null)
      while (log.weights_lbs.length > newLen) log.weights_lbs.pop()
      while (log.reps.length > newLen) log.reps.pop()
      trimLog(log, newLen)
      if (log.setsCompleted) {
        while (log.setsCompleted.length < newLen) log.setsCompleted.push(false)
        log.completed = log.setsCompleted.every(Boolean)
      }
      return { ...s, exerciseLogs: { ...s.exerciseLogs, [exerciseName]: log } }
    })
    // Gym mode saves as it goes, so the removed set's row goes too.
    if (activity) scheduleExerciseSave(getHomeDateStr(), exerciseName, activity, 0)
  },

  /** Discard today's exercise logs without touching completed/skipped
   *  status. Used when the user switches the day-swap to a different plan
   *  after logging sets, so the previous day's sets don't stay under today's
   *  swapped-in workout. Gym mode saves sets as it goes, so the ones already
   *  saved are deleted too. */
  resetTodayLogs() {
    const date = getHomeDateStr()
    const logs = Object.values(ensureCache().exerciseLogs)
    cancelPendingSaves()
    // Exercises added in gym mode go with the sets: the swapped-in day
    // starts from its own plan.
    update(s => {
      const { addedExercises: _added, ...rest } = s
      void _added
      return { ...rest, exerciseLogs: {} }
    })
    discardSavedSets(date, logs).catch(console.error)
  },

  // ── Async queries ──────────────────────────────────────────────────

  /**
   * Most recent prior session per exercise, looking back up to 90 days.
   * Returns positional arrays (nulls preserved) so the UI can align
   * weights and reps per set index.
   */
  async fetchLastSession(items?: Array<{ name: string; exerciseId?: string }>): Promise<LastSessionMap | null> {
    const userId = await getUserId()
    if (!userId) return null

    const today = getHomeDateStr()
    const windowStart = homeDaysAgo(90)

    // Optional id/name → id resolution. If the caller passed items, restrict
    // the query and remember their original display name for the result key.
    // Resolution order per item: pinned exerciseId > RPC name-or-alias match
    // (case-insensitive, see exerciseLookup.ts).
    let exerciseIdFilter: string[] | null = null
    const exIdToCallerName = new Map<string, string>()
    if (items && items.length > 0) {
      const unresolvedNames: string[] = []
      const pinnedIds: string[] = []
      for (const item of items) {
        if (item.exerciseId) {
          exIdToCallerName.set(item.exerciseId, item.name)
          pinnedIds.push(item.exerciseId)
        } else if (item.name) {
          unresolvedNames.push(item.name)
        }
      }

      // Run the name resolution + the pinned-id validation in parallel since
      // they're independent. The validation catches stale slugs (renamed or
      // deleted exercises whose old id still lives in someone's plan JSON)
      // before they silently render "—" in the Last column.
      const [rpcRows, pinnedValidation] = await Promise.all([
        unresolvedNames.length > 0
          ? findExercisesByNamesOrAliases(unresolvedNames)
          : Promise.resolve([]),
        pinnedIds.length > 0
          ? supabase.from('exercises').select('id').in('id', pinnedIds)
          : Promise.resolve({ data: [] as { id: string }[] }),
      ])

      if (unresolvedNames.length > 0) {
        const resolvedQueries = new Set<string>()
        for (const row of rpcRows) {
          // RPC's order guarantees library-first; first set() per id wins.
          if (!exIdToCallerName.has(row.id)) {
            exIdToCallerName.set(row.id, row.query_name)
          }
          resolvedQueries.add(row.query_name)
        }

        const stillUnresolved = unresolvedNames.filter(n => !resolvedQueries.has(n))
        if (stillUnresolved.length > 0) {
          console.warn(
            `[lookup-miss/fetch] ${stillUnresolved.length} of ${unresolvedNames.length} ` +
            `name(s) matched neither exercises.name nor exercises.aliases — ` +
            `Last column will be blank for these:`,
            stillUnresolved,
          )
        }
      }

      if (pinnedIds.length > 0) {
        const existingIds = new Set((pinnedValidation.data ?? []).map(r => r.id as string))
        const staleIds = pinnedIds.filter(id => !existingIds.has(id))
        if (staleIds.length > 0) {
          console.warn(
            `[lookup-miss/fetch] ${staleIds.length} pinned exerciseId(s) don't exist in exercises — ` +
            `Last column will be blank. Likely renamed/deleted slug(s):`,
            staleIds,
          )
          // Drop stale ids from the filter so we don't waste a workout_sets
          // slot querying for sets that can never exist.
          for (const id of staleIds) exIdToCallerName.delete(id)
        }
      }

      if (exIdToCallerName.size === 0) return null
      exerciseIdFilter = Array.from(exIdToCallerName.keys())
    }

    // Fetch per-set rows from v2 workout_sets, joined to workouts so we can
    // filter by user_id + local_date in one round trip. Paged: 90 days can
    // pass PostgREST's 1000-row cap (lib/paging).
    const { data, error } = await selectAllPages((from, to) => {
      let query = supabase
        .from('workout_sets')
        .select('exercise_id, set_number, weight_kg, reps, set_type:metadata->>set_type, workouts!inner(local_date, user_id, deleted_at)')
        .eq('workouts.user_id', userId)
        .is('workouts.deleted_at', null)
        .gte('workouts.local_date', windowStart)
        .lt('workouts.local_date', today)
      if (exerciseIdFilter) query = query.in('exercise_id', exerciseIdFilter)
      return query.order('id').range(from, to)
    })
    if (error || !data || data.length === 0) return null

    type Row = {
      exercise_id: string
      set_number: number
      weight_kg: number | null
      reps: number | null
      set_type?: string | null
      workouts: { local_date: string } | { local_date: string }[]
    }
    const rows = data as unknown as Row[]
    const localDate = (r: Row): string =>
      Array.isArray(r.workouts) ? (r.workouts[0]?.local_date ?? '') : (r.workouts?.local_date ?? '')

    // Group rows by exercise_id; for each, find the most-recent local_date and
    // collect all sets from that date. Lexical compare on YYYY-MM-DD is fine.
    const byExercise = new Map<string, Row[]>()
    for (const row of rows) {
      const list = byExercise.get(row.exercise_id)
      if (list) list.push(row)
      else byExercise.set(row.exercise_id, [row])
    }

    // Resolve display names for any exercise_ids the caller didn't pre-supply.
    const unresolved: string[] = []
    for (const id of byExercise.keys()) {
      if (!exIdToCallerName.has(id)) unresolved.push(id)
    }
    if (unresolved.length > 0) {
      const { data: nameRows } = await supabase
        .from('exercises')
        .select('id, name')
        .in('id', unresolved)
      for (const r of nameRows ?? []) {
        exIdToCallerName.set(r.id as string, r.name as string)
      }
    }

    const result: LastSessionMap = {}
    for (const [ex_id, exRows] of byExercise) {
      let latestDate = ''
      for (const r of exRows) {
        const d = localDate(r)
        if (d && d > latestDate) latestDate = d
      }
      const latestRows = exRows
        .filter(r => localDate(r) === latestDate)
        .sort((a, b) => a.set_number - b.set_number)

      if (latestRows.length === 0) continue

      const maxSet = latestRows[latestRows.length - 1].set_number
      const weights: (number | null)[] = new Array(maxSet).fill(null)
      const reps: (number | null)[] = new Array(maxSet).fill(null)
      const types: (SetType | null)[] = new Array(maxSet).fill(null)
      for (const r of latestRows) {
        const idx = r.set_number - 1
        weights[idx] = r.weight_kg == null
          ? null
          : Math.round(r.weight_kg * LBS_PER_KG * 10) / 10
        reps[idx] = r.reps
        types[idx] = r.set_type == null || r.set_type === 'normal' ? null : asSetType(r.set_type)
      }

      // Trim trailing all-null slots so the UI doesn't render ghost rows.
      const trimLen = lastFilledSetIdx(weights, reps) + 1
      if (trimLen === 0) continue

      const displayName = exIdToCallerName.get(ex_id)
      if (!displayName) continue
      result[displayName] = {
        weights: weights.slice(0, trimLen),
        reps: reps.slice(0, trimLen),
        ...(types.some(t => t != null) ? { types: types.slice(0, trimLen) } : {}),
      }
    }

    return Object.keys(result).length > 0 ? result : null
  },

  // ── Sync + subscription ────────────────────────────────────────────

  /** `read`: see syncFromSupabase. */
  async sync(read?: Promise<RemoteWorkoutDay | undefined>): Promise<void> {
    await syncFromSupabase(read)
  },

  subscribe(fn: () => void): () => void {
    _listeners.add(fn)
    return () => { _listeners.delete(fn) }
  },

  /** Subscribe to "exercise name didn't resolve" events from the most
   *  recent flush. UI uses this to surface a toast so the user knows
   *  their typed sets weren't saved. Returns an unsubscribe function. */
  onUnresolvedExercises(fn: (names: string[]) => void): () => void {
    _unresolvedListeners.add(fn)
    return () => { _unresolvedListeners.delete(fn) }
  },

  /** Signal that external data (workout plan) changed — triggers subscriber re-render */
  invalidate() {
    notify()
  },
}
