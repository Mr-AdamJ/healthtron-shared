import { supabase, ensureFreshSession, getUserId } from './supabase'

// Hevy — strength workouts logged in the Hevy app. The API key is handled
// only by the `hevy` edge function (stored server-side, never readable from
// the browser); data arrives through `sync-hevy`. See
// supabase/functions/_shared/hevy.ts for how a Hevy workout maps onto
// activities / workouts / workout_sets.

export interface HevyAccount {
  id: string
  username: string | null
  name: string | null
  weight_unit: string | null
  is_pro: boolean | null
}

export interface HevyStatus {
  connected: boolean
  healthy?: boolean
  account?: HevyAccount | null
  counts?: { workouts: number | null; routines: number | null; measurements: number | null }
  last_sync?: { kind: string; created_at: string; payload: Record<string, unknown> | null } | null
  error?: string
  message?: string
}

export interface HevySyncResult {
  since: string
  events: number
  inserted: number
  updated: number
  linked: number
  deleted: number
  skipped: number
  unchanged: number
  routines: number | null
  measurements: number | null
  more: boolean
  errors: string[]
}

async function invoke<T>(fn: string, body: Record<string, unknown>): Promise<T> {
  await ensureFreshSession()
  const { data, error } = await supabase.functions.invoke(fn, { body })
  if (error) {
    // Non-2xx: surface the function's own message / code, not supabase-js's.
    let msg = error.message
    try {
      const ctx = (error as { context?: Response }).context
      const j = ctx ? await ctx.json() : null
      if (j?.message || j?.error) msg = j.message ?? j.error
    } catch { /* keep the generic message */ }
    throw new Error(msg)
  }
  return data as T
}

export function connectHevy(apiKey: string): Promise<HevyStatus> {
  return invoke<HevyStatus>('hevy', { action: 'connect', api_key: apiKey })
}

export function getHevyStatus(): Promise<HevyStatus> {
  return invoke<HevyStatus>('hevy', { action: 'status' })
}

export async function disconnectHevy(): Promise<void> {
  const userId = await getUserId()
  if (!userId) return
  const { error } = await supabase
    .from('user_integrations')
    .delete()
    .eq('user_id', userId)
    .eq('service', 'hevy')
  if (error) throw error
}

/** True when a sync stored something the workout views should re-read. */
export function hevyChangedData(r: HevySyncResult | null): boolean {
  return !!r && r.inserted + r.updated + r.linked + r.deleted > 0
}

// One sync at a time and at most once a minute, like syncStravaActivities:
// the app-level sync and the Hevy screen can both ask.
let _inflight: Promise<HevySyncResult | null> | null = null
let _inflightFull = false
let _lastAt = 0
const MIN_INTERVAL_MS = 60_000

/** Pull what changed in Hevy. `full` adds body measurements (the screen's
 *  Sync now). Resolves null when throttled or not connected — never throws
 *  unless `full` (the screen shows the error). A full sync asked for while
 *  a plain one is running waits for it, then runs: the plain one would hand
 *  back no measurements and swallow errors. */
export function syncHevy(opts: { full?: boolean } = {}): Promise<HevySyncResult | null> {
  if (_inflight && (_inflightFull || !opts.full)) return _inflight
  if (_inflight) {
    // A full sync behind a plain one. If several stack up, the first to run
    // takes the slot and the rest join it.
    return _inflight.then(() => syncHevy(opts))
  }
  if (!opts.full && Date.now() - _lastAt < MIN_INTERVAL_MS) return Promise.resolve(null)
  _lastAt = Date.now()
  const run = invoke<HevySyncResult>('sync-hevy', opts.full ? { full: true } : {})
  _inflightFull = !!opts.full
  _inflight = (opts.full ? run : run.catch(err => {
    if (err instanceof Error && err.message !== 'not_connected') console.warn('[hevy] sync failed:', err.message)
    return null
  })).finally(() => { _inflight = null; _inflightFull = false })
  return _inflight
}

// ── Sets for Activity Detail ────────────────────────────────────────────────

export interface ExerciseSet {
  setNumber: number
  type: string               // 'normal' | 'warmup' | 'failure' | 'dropset'
  weightKg: number | null
  reps: number | null
  durationS: number | null
  distanceM: number | null
  rpe: number | null
}

export interface ExerciseBlock {
  key: string
  name: string
  notes: string | null
  supersetId: number | null
  sets: ExerciseSet[]
}

export interface WorkoutSets {
  /** The Hevy workout title, when the sets came from Hevy. */
  hevyTitle: string | null
  blocks: ExerciseBlock[]
}

interface SetRow {
  exercise_id: string
  set_number: number
  weight_kg: number | string | null
  reps: number | null
  duration_s: number | null
  distance_m: number | null
  rpe: number | string | null
  metadata: Record<string, unknown> | null
  exercises: { name: string } | null
}

const num = (v: number | string | null | undefined): number | null => {
  if (v == null) return null
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : null
}

/**
 * Group a workout's sets into exercise blocks in the order they were done:
 * Hevy's exercise order when the sets came from Hevy (an exercise done twice
 * stays two blocks), otherwise the order exercises first appear.
 */
export function groupSets(rows: SetRow[]): ExerciseBlock[] {
  const sorted = [...rows].sort((a, b) => {
    const ai = num(a.metadata?.exercise_index as number) ?? Number.MAX_SAFE_INTEGER
    const bi = num(b.metadata?.exercise_index as number) ?? Number.MAX_SAFE_INTEGER
    if (ai !== bi) return ai - bi
    if (a.exercise_id !== b.exercise_id) return a.exercise_id.localeCompare(b.exercise_id)
    return a.set_number - b.set_number
  })
  const blocks: ExerciseBlock[] = []
  const byKey = new Map<string, ExerciseBlock>()
  for (const r of sorted) {
    const idx = r.metadata?.exercise_index
    const key = idx != null ? `hevy:${idx}` : `ex:${r.exercise_id}`
    let block = byKey.get(key)
    if (!block) {
      block = {
        key,
        name: (r.metadata?.exercise_title as string | undefined) ?? r.exercises?.name ?? r.exercise_id,
        notes: (r.metadata?.exercise_notes as string | undefined) ?? null,
        supersetId: num(r.metadata?.superset_id as number),
        sets: [],
      }
      byKey.set(key, block)
      blocks.push(block)
    }
    block.sets.push({
      setNumber: r.set_number,
      type: (r.metadata?.set_type as string | undefined) ?? 'normal',
      weightKg: num(r.weight_kg),
      reps: r.reps,
      durationS: r.duration_s,
      distanceM: r.distance_m,
      rpe: num(r.rpe),
    })
  }
  for (const b of blocks) {
    b.sets.sort((x, y) => x.setNumber - y.setNumber)
  }
  return blocks
}

export async function getWorkoutSets(workoutId: string): Promise<WorkoutSets> {
  const [setsRes, workoutRes] = await Promise.all([
    supabase
      .from('workout_sets')
      .select('exercise_id, set_number, weight_kg, reps, duration_s, distance_m, rpe, metadata, exercises(name)')
      .eq('workout_id', workoutId),
    supabase.from('workouts').select('metadata').eq('id', workoutId).maybeSingle(),
  ])
  if (setsRes.error) throw new Error(`Sets read failed: ${setsRes.error.message}`)
  const hevy = (workoutRes.data?.metadata as { hevy?: { title?: string | null } } | null)?.hevy
  return {
    hevyTitle: hevy?.title ?? null,
    blocks: groupSets((setsRes.data ?? []) as unknown as SetRow[]),
  }
}

// ── Formatting ──────────────────────────────────────────────────────────────

const KG_TO_LB = 2.20462262

/** "55 lb", "47.5 lb" — Hevy stores kg converted from the lb the user
 *  entered, so rounding to the nearest 0.5 lb gives back what they typed. */
export function formatLb(kg: number): string {
  const lb = Math.round(kg * KG_TO_LB * 2) / 2
  return `${Number.isInteger(lb) ? lb : lb.toFixed(1)} lb`
}

export function formatSet(s: ExerciseSet): string {
  const parts: string[] = []
  if (s.reps != null) {
    if (s.weightKg != null && s.weightKg > 0) parts.push(`${formatLb(s.weightKg)} × ${s.reps}`)
    else if (s.weightKg === 0) parts.push(`BW × ${s.reps}`)
    else parts.push(`${s.reps} reps`)
  } else if (s.weightKg != null && s.weightKg > 0) {
    parts.push(formatLb(s.weightKg))
  }
  if (s.distanceM != null && s.distanceM > 0) {
    const mi = s.distanceM / 1609.344
    parts.push(mi >= 0.1 ? `${mi.toFixed(2)} mi` : `${Math.round(s.distanceM)} m`)
  }
  if (s.durationS != null && s.durationS > 0) {
    const m = Math.floor(s.durationS / 60)
    const sec = s.durationS % 60
    parts.push(`${m}:${String(sec).padStart(2, '0')}`)
  }
  if (s.rpe != null) parts.push(`RPE ${s.rpe}`)
  return parts.join(' · ') || '—'
}
