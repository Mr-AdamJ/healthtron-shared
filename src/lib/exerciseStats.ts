// Exercise and muscle data for the library + muscle charts (Insights).
//
//   fetchSetLog()           every completed set you've logged (date, exercise,
//                           set type) — the muscle charts and the library's
//                           "done N times" both come from this one read
//   fetchExerciseHistory()  one exercise's sets with weight and reps
//   summarizeHistory()      best set, est. 1RM, sessions — pure, tested
//
// Reads throw on error (like lib/insights) so a failure is never shown or
// cached as "nothing logged".

import { supabase, getUserId } from './supabase'
import { homeDaysAgo } from './dates'
import { STROKE_CATEGORY, isSwim, type ActivityForMuscles } from './activityMuscles'
import type { MuscleSet } from './muscles'

const LBS_PER_KG = 2.20462
const PAGE = 1000 // PostgREST's max rows per request

type EmbedDate = { local_date: string } | { local_date: string }[] | null
const readLocalDate = (e: EmbedDate): string => (Array.isArray(e) ? e[0]?.local_date : e?.local_date) ?? ''

/** A set counts once it has reps, a duration or a distance. */
const isDone = (r: { reps: number | null; duration_s: number | null; distance_m: number | null }) =>
  (r.reps ?? 0) > 0 || (r.duration_s ?? 0) > 0 || (r.distance_m ?? 0) > 0

let setLogCache: { at: number; userId: string; sets: MuscleSet[] } | null = null
const SET_LOG_TTL_MS = 60_000

/** Every completed set, oldest first. Cached for a minute so moving between
 *  the Insights screens doesn't re-read. */
export async function fetchSetLog(): Promise<MuscleSet[]> {
  const userId = await getUserId()
  if (!userId) return []
  if (setLogCache && setLogCache.userId === userId && Date.now() - setLogCache.at < SET_LOG_TTL_MS) return setLogCache.sets

  type Row = { exercise_id: string; set_type: string | null; reps: number | null; duration_s: number | null; distance_m: number | null; workouts: EmbedDate }
  const rows: Row[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from('workout_sets')
      .select('exercise_id, set_type:metadata->>set_type, reps, duration_s, distance_m, workouts!inner(local_date, user_id, deleted_at)')
      .eq('workouts.user_id', userId)
      .is('workouts.deleted_at', null)
      .order('id')
      .range(from, from + PAGE - 1)
    if (error) throw new Error(`Set log read failed: ${error.message}`)
    rows.push(...((data ?? []) as unknown as Row[]))
    if ((data ?? []).length < PAGE) break
  }
  const sets = rows
    .filter(isDone)
    .map(r => ({ exercise_id: r.exercise_id, local_date: readLocalDate(r.workouts), set_type: r.set_type }))
    .filter(s => s.local_date)
    .sort((a, b) => a.local_date.localeCompare(b.local_date))
  setLogCache = { at: Date.now(), userId, sets }
  return sets
}

/** Per exercise: sessions (distinct days), sets (warm-ups excluded) and the last day. */
export function usageByExercise(sets: MuscleSet[]): Map<string, { sessions: number; sets: number; last: string }> {
  const days = new Map<string, Set<string>>()
  const out = new Map<string, { sessions: number; sets: number; last: string }>()
  for (const s of sets) {
    const u = out.get(s.exercise_id) ?? { sessions: 0, sets: 0, last: '' }
    if (s.set_type !== 'warmup') u.sets += 1
    if (s.local_date > u.last) u.last = s.local_date
    const d = days.get(s.exercise_id) ?? new Set<string>()
    d.add(s.local_date)
    days.set(s.exercise_id, d)
    u.sessions = d.size
    out.set(s.exercise_id, u)
  }
  return out
}

// ── Activities (swims, rides, runs…) ─────────────────────────────────────────

let activityCache: { at: number; userId: string; activities: ActivityForMuscles[] } | null = null

/** Drop the cached activity list (after strokes are tagged on a swim). */
export function invalidateActivityLog(): void { activityCache = null }

/** Non-strength activities of the last ~6½ months (the charts' longest
 *  period and the one before it), with the strokes tagged on swims. */
export async function fetchActivityLog(days = 200): Promise<ActivityForMuscles[]> {
  const userId = await getUserId()
  if (!userId) return []
  if (activityCache && activityCache.userId === userId && Date.now() - activityCache.at < SET_LOG_TTL_MS) return activityCache.activities

  const { data, error } = await supabase
    .from('activities')
    .select('id, local_date, activity_type_id, sport_type_raw, duration_s, hr_zones')
    .eq('user_id', userId)
    .is('deleted_at', null)
    .gte('local_date', homeDaysAgo(days))
    .neq('activity_type_id', 'strength_training')
    .order('local_date')
  if (error) throw new Error(`Activity log read failed: ${error.message}`)
  const activities = (data ?? []) as ActivityForMuscles[]

  const swimIds = activities.filter(isSwim).map(a => a.id)
  if (swimIds.length) {
    const { data: tags, error: tagErr } = await supabase
      .from('tags')
      .select('entity_id, tag_key')
      .eq('user_id', userId)
      .eq('entity_type', 'activity')
      .eq('tag_category', STROKE_CATEGORY)
      .in('entity_id', swimIds)
    if (tagErr) throw new Error(`Stroke tags read failed: ${tagErr.message}`)
    const byId = new Map<string, string[]>()
    for (const t of (tags ?? []) as Array<{ entity_id: string; tag_key: string }>) {
      byId.set(t.entity_id, [...(byId.get(t.entity_id) ?? []), t.tag_key])
    }
    for (const a of activities) if (byId.has(a.id)) a.strokes = byId.get(a.id)
  }
  activityCache = { at: Date.now(), userId, activities }
  return activities
}

// ── One exercise ─────────────────────────────────────────────────────────────

export interface HistorySet {
  local_date: string
  workout_id: string
  set_number: number
  weight_lbs: number | null   // null = no weight logged; 0 = bodyweight
  reps: number | null
  duration_s: number | null
  distance_m: number | null
  set_type: string | null
}

export async function fetchExerciseHistory(exerciseId: string): Promise<HistorySet[]> {
  const userId = await getUserId()
  if (!userId) return []
  type Row = {
    workout_id: string; set_number: number; weight_kg: number | null; reps: number | null
    duration_s: number | null; distance_m: number | null; set_type: string | null; workouts: EmbedDate
  }
  const rows: Row[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from('workout_sets')
      .select('workout_id, set_number, weight_kg, reps, duration_s, distance_m, set_type:metadata->>set_type, workouts!inner(local_date, user_id, deleted_at)')
      .eq('exercise_id', exerciseId)
      .eq('workouts.user_id', userId)
      .is('workouts.deleted_at', null)
      .order('id')
      .range(from, from + PAGE - 1)
    if (error) throw new Error(`Exercise history read failed: ${error.message}`)
    rows.push(...((data ?? []) as unknown as Row[]))
    if ((data ?? []).length < PAGE) break
  }
  return rows
    .filter(isDone)
    .map(r => ({
      local_date: readLocalDate(r.workouts),
      workout_id: r.workout_id,
      set_number: r.set_number,
      weight_lbs: r.weight_kg == null ? null : Math.round(Number(r.weight_kg) * LBS_PER_KG * 10) / 10,
      reps: r.reps,
      duration_s: r.duration_s,
      distance_m: r.distance_m,
      set_type: r.set_type,
    }))
    .filter(s => s.local_date)
    .sort((a, b) => a.local_date.localeCompare(b.local_date) || a.workout_id.localeCompare(b.workout_id) || a.set_number - b.set_number)
}

/** Epley, the same estimate the Progression tile uses. */
export const est1RM = (lbs: number, reps: number) => lbs * (1 + reps / 30)

export interface HistorySession {
  local_date: string
  workout_id: string
  sets: HistorySet[]
  /** Best est. 1RM of the session's working sets (weighted exercises). */
  best1RM: number | null
  /** Most reps in one working set. */
  bestReps: number | null
  /** Σ weight × reps of working sets, lb. */
  volume: number
}

export interface HistorySummary {
  sessions: HistorySession[]          // newest first
  /** Weighted sets were logged (else bodyweight / reps or time only). */
  weighted: boolean
  heaviest: HistorySet | null
  best1RM: { value: number; set: HistorySet } | null
  bestVolumeSet: HistorySet | null
  mostReps: HistorySet | null
  workingSets: number
}

/** Sessions and records from an exercise's sets. Warm-ups show in the
 *  sessions but never count toward a record. */
export function summarizeHistory(sets: HistorySet[]): HistorySummary {
  const bySession = new Map<string, HistorySession>()
  for (const s of sets) {
    const key = `${s.local_date}|${s.workout_id}`
    const sess = bySession.get(key) ?? { local_date: s.local_date, workout_id: s.workout_id, sets: [], best1RM: null, bestReps: null, volume: 0 }
    sess.sets.push(s)
    bySession.set(key, sess)
  }
  const working = sets.filter(s => s.set_type !== 'warmup')
  const weightedSets = working.filter(s => (s.weight_lbs ?? 0) > 0 && (s.reps ?? 0) > 0)

  for (const sess of bySession.values()) {
    for (const s of sess.sets) {
      if (s.set_type === 'warmup') continue
      const w = s.weight_lbs ?? 0
      const r = s.reps ?? 0
      if (w > 0 && r > 0) {
        const e = est1RM(w, r)
        if (sess.best1RM == null || e > sess.best1RM) sess.best1RM = e
        sess.volume += w * r
      }
      if (r > 0 && (sess.bestReps == null || r > sess.bestReps)) sess.bestReps = r
    }
  }

  const maxBy = <T,>(xs: T[], f: (x: T) => number): T | null =>
    xs.reduce<T | null>((best, x) => (best == null || f(x) > f(best) ? x : best), null)

  const heaviest = maxBy(weightedSets, s => s.weight_lbs ?? 0)
  const best1RMSet = maxBy(weightedSets, s => est1RM(s.weight_lbs ?? 0, s.reps ?? 0))
  return {
    sessions: [...bySession.values()].sort((a, b) => b.local_date.localeCompare(a.local_date)),
    weighted: weightedSets.length > 0,
    heaviest,
    best1RM: best1RMSet ? { value: est1RM(best1RMSet.weight_lbs ?? 0, best1RMSet.reps ?? 0), set: best1RMSet } : null,
    bestVolumeSet: maxBy(weightedSets, s => (s.weight_lbs ?? 0) * (s.reps ?? 0)),
    mostReps: maxBy(working.filter(s => (s.reps ?? 0) > 0), s => s.reps ?? 0),
    workingSets: working.length,
  }
}

/** "135 lb × 8", "BW × 12", "45 s", "400 m". */
export function formatSet(s: Pick<HistorySet, 'weight_lbs' | 'reps' | 'duration_s' | 'distance_m'>): string {
  const lb = (n: number) => `${Number.isInteger(n) ? n : n.toFixed(1)} lb`
  if (s.reps != null && s.reps > 0) {
    if (s.weight_lbs != null && s.weight_lbs > 0) return `${lb(s.weight_lbs)} × ${s.reps}`
    return `BW × ${s.reps}`
  }
  const parts: string[] = []
  if (s.weight_lbs != null && s.weight_lbs > 0) parts.push(lb(s.weight_lbs))
  if (s.distance_m != null && s.distance_m > 0) parts.push(s.distance_m >= 1000 ? `${(s.distance_m / 1609.34).toFixed(2)} mi` : `${Math.round(s.distance_m)} m`)
  if (s.duration_s != null && s.duration_s > 0) {
    const m = Math.floor(s.duration_s / 60)
    const sec = s.duration_s % 60
    parts.push(m > 0 ? `${m}:${String(sec).padStart(2, '0')}` : `${sec} s`)
  }
  return parts.join(' · ')
}
