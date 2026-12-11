// Hevy — pure pieces of the strength-training ingest. No I/O and no Deno
// globals, so vitest can import it (src/lib/hevy.test.ts), like _shared/strava.
//
// Hevy's public API (https://api.hevyapp.com/docs, Pro accounts only) sends
// workouts as exercises → sets, weights always in kg, times in UTC with no
// time zone. It has no webhooks; /v1/workouts/events?since= lists every
// workout updated or deleted since a moment, which is what the sync polls.
//
// How a Hevy workout lands in HealthTRON (see _shared/hevyIngest.ts):
//   hevy_workouts        the raw workout, verbatim — the source of truth that
//                        everything below can be rebuilt from
//   activities           one strength_training row per session. provider
//                        'hevy', unless a Strava recording of the same session
//                        owns the row (then external_ids carries both ids)
//   workouts             the session's workout, via _shared/workoutLink
//   workout_sets         one row per Hevy set, source 'imported', tagged with
//                        metadata.hevy_workout_id so a re-sync replaces them
//   hevy_exercise_templates  Hevy exercise → HealthTRON exercises.id mapping

export const HEVY_API = 'https://api.hevyapp.com'

/** A Hevy log and a watch recording of the same session (Strava) start within
 *  this of each other. Wider than Strava's ±120 s Apple/Google tolerance: the
 *  user starts the two apps by hand, minutes apart. Two separate strength
 *  sessions inside half an hour is not a real pattern. */
export const HEVY_MATCH_TOLERANCE_S = 30 * 60

/** Hevy's API returns at most 10 workouts / events / routines per page. */
export const HEVY_PAGE_SIZE = 10

// ── Hevy API shapes (only the fields the ingest reads) ──────────────────────

export interface HevySet {
  index: number
  type?: string | null            // 'normal' | 'warmup' | 'failure' | 'dropset'
  weight_kg?: number | null
  reps?: number | null
  distance_meters?: number | null
  duration_seconds?: number | null
  rpe?: number | null
  custom_metric?: number | null
}

export interface HevyExercise {
  index: number
  title: string
  notes?: string | null
  exercise_template_id: string
  superset_id?: number | null
  sets: HevySet[]
}

export interface HevyWorkout {
  id: string
  title?: string | null
  routine_id?: string | null
  description?: string | null
  start_time: string
  end_time?: string | null
  updated_at?: string | null
  created_at?: string | null
  exercises: HevyExercise[]
}

export interface HevyTemplate {
  id: string
  title: string
  type?: string | null
  primary_muscle_group?: string | null
  secondary_muscle_groups?: string[] | null
  equipment?: string | null
  is_custom?: boolean | null
}

export type HevyEvent =
  | { type: 'updated'; workout: HevyWorkout }
  | { type: 'deleted'; id: string; deleted_at?: string | null }

// ── Ids and dates ────────────────────────────────────────────────────────────

/** Deterministic activities.id for a Hevy workout, the same construction as
 *  stravaActivityUuid: two syncs racing on one new workout upsert onto one
 *  row instead of failing on the hevy-id unique index. */
export async function hevyActivityUuid(hevyId: string): Promise<string> {
  const bytes = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`activity-hevy-${hevyId}`)),
  )
  const hex = Array.from(bytes.slice(0, 16), b => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

/** YYYY-MM-DD and UTC offset (seconds) of an instant in `tz`. */
export function dateAndOffset(iso: string, tz: string): { localDate: string; utcOffsetS: number } {
  const d = new Date(iso)
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(d).map(p => [p.type, p.value]),
  )
  const localDate = `${parts.year}-${parts.month}-${parts.day}`
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second)
  const utcOffsetS = Math.round((asUtc - Math.floor(d.getTime() / 1000) * 1000) / 1000)
  return { localDate, utcOffsetS }
}

/** Seconds between two ISO instants, or null. */
export function secondsBetween(a: string | null | undefined, b: string | null | undefined): number | null {
  if (!a || !b) return null
  const s = Math.round((Date.parse(b) - Date.parse(a)) / 1000)
  return Number.isFinite(s) && s >= 0 ? s : null
}

/**
 * The `since` to ask /v1/workouts/events for, derived from what is already
 * stored (never a separately saved cursor, so it can't drift from the data):
 * the newest update or deletion recorded in hevy_workouts, less a margin for
 * clock skew. Nothing stored → the epoch, which lists every workout ever
 * logged and doubles as the first-connect backfill.
 */
export function eventsSince(rows: Array<{ hevy_updated_at?: string | null; deleted_at?: string | null }>, marginS = 300): string {
  let newest = 0
  for (const r of rows) {
    for (const v of [r.hevy_updated_at, r.deleted_at]) {
      const ms = v ? Date.parse(v) : NaN
      if (Number.isFinite(ms) && ms > newest) newest = ms
    }
  }
  if (newest === 0) return '1970-01-01T00:00:00Z'
  return new Date(newest - marginS * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')
}

/** Order events oldest → newest so a run that stops early (time budget,
 *  error) has stored a contiguous prefix: eventsSince then resumes after the
 *  last stored event and never skips an older one. Hevy pages newest first. */
export function eventTime(e: HevyEvent): number {
  const v = e.type === 'updated' ? (e.workout.updated_at ?? e.workout.end_time ?? e.workout.start_time) : e.deleted_at
  const ms = v ? Date.parse(v) : NaN
  return Number.isFinite(ms) ? ms : 0
}

/** True when an event changes nothing already stored: the same update of a
 *  live workout (eventsSince's margin re-lists the newest one every run), or
 *  a deletion already recorded. Those are skipped, so an idle sync writes
 *  nothing and reports no change. */
export function isAlreadyStored(
  e: HevyEvent,
  stored: { hevy_updated_at: string | null; deleted_at: string | null } | undefined,
): boolean {
  if (!stored) return false
  if (e.type === 'deleted') return stored.deleted_at != null
  if (stored.deleted_at != null || !stored.hevy_updated_at || !e.workout.updated_at) return false
  return Date.parse(stored.hevy_updated_at) === Date.parse(e.workout.updated_at)
}

export function orderEvents(events: HevyEvent[]): HevyEvent[] {
  // A workout can appear more than once across pages (edited twice); only
  // its newest event matters.
  const latest = new Map<string, HevyEvent>()
  for (const e of events) {
    const id = e.type === 'updated' ? e.workout.id : e.id
    const prev = latest.get(id)
    if (!prev || eventTime(e) >= eventTime(prev)) latest.set(id, e)
  }
  return [...latest.values()].sort((a, b) => eventTime(a) - eventTime(b))
}

// ── Activity row ─────────────────────────────────────────────────────────────

/** activities columns for a Hevy-owned row (not id / user_id / workout_id /
 *  external_ids, which the ingest sets). Hevy sends no time zone, so a
 *  session is dated in `tz`, the person's home zone, like the app's own days. */
export function buildActivityFields(w: HevyWorkout, tz: string): Record<string, unknown> {
  const { localDate, utcOffsetS } = dateAndOffset(w.start_time, tz)
  const elapsed = secondsBetween(w.start_time, w.end_time) ?? 0
  return {
    provider: 'hevy',
    activity_type_id: 'strength_training',
    // Strava's vocabulary, so sportLabel() reads "Strength Training".
    sport_type_raw: 'WeightTraining',
    name: (w.title ?? '').trim() || 'Strength Training',
    description: (w.description ?? '').trim() || null,
    started_at: w.start_time,
    ended_at: w.end_time ?? null,
    local_date: localDate,
    timezone: tz,
    utc_offset_s: utcOffsetS,
    duration_s: elapsed,
    elapsed_s: elapsed,
    is_indoor: true,
    source: 'provider',
    summary: summarizeWorkout(w),
    synced_at: new Date().toISOString(),
  }
}

/** Small at-a-glance numbers kept on the activity row. The full workout stays
 *  in hevy_workouts.raw. Volume counts working sets only (not warm-ups). */
export function summarizeWorkout(w: HevyWorkout): Record<string, unknown> {
  let sets = 0
  let workingSets = 0
  let volumeKg = 0
  for (const ex of w.exercises ?? []) {
    for (const s of ex.sets ?? []) {
      sets++
      if (s.type === 'warmup') continue
      workingSets++
      if (s.weight_kg != null && s.reps != null) volumeKg += s.weight_kg * s.reps
    }
  }
  return {
    hevy: {
      exercises: (w.exercises ?? []).length,
      sets,
      working_sets: workingSets,
      volume_kg: Math.round(volumeKg * 10) / 10,
      routine_id: w.routine_id ?? null,
    },
  }
}

// ── Linking to a session another provider recorded ───────────────────────────

export interface LinkCandidate {
  id: string
  provider: string
  started_at: string
  workout_id: string | null
  external_ids?: Record<string, unknown> | null
}

/**
 * A live strength activity from another provider (a Strava/watch recording)
 * that is the same session as this Hevy workout: starts within
 * HEVY_MATCH_TOLERANCE_S, not already carrying a Hevy id. Closest start wins.
 * The caller pre-filters to strength_training rows that aren't deleted.
 */
export function pickLinkTarget(candidates: LinkCandidate[], hevyStartIso: string): LinkCandidate | null {
  const startMs = Date.parse(hevyStartIso)
  if (!Number.isFinite(startMs)) return null
  const eligible = candidates.filter(c => {
    if (c.provider === 'hevy') return false
    if (c.external_ids && typeof c.external_ids === 'object' && 'hevy' in c.external_ids) return false
    const ms = Date.parse(c.started_at)
    return Number.isFinite(ms) && Math.abs(ms - startMs) <= HEVY_MATCH_TOLERANCE_S * 1000
  })
  if (eligible.length === 0) return null
  return [...eligible].sort((a, b) =>
    Math.abs(Date.parse(a.started_at) - startMs) - Math.abs(Date.parse(b.started_at) - startMs))[0]
}

// ── Exercises ────────────────────────────────────────────────────────────────

export interface LibraryExercise {
  id: string
  name: string
  aliases?: string[] | null
}

/**
 * Hevy built-in template id → HealthTRON exercise id, for templates whose
 * names don't match the library exactly but are the same movement. Built-in
 * template ids are global in Hevy. Checked by hand. Equipment variants that
 * load differently (dumbbell vs barbell incline press, pec deck vs cable fly)
 * are deliberately NOT mapped: merging them would mix per-hand and bar weights
 * in one progression line, so they become their own exercise.
 */
export const HEVY_TEMPLATE_EXERCISE: Record<string, string> = {
  '79D0BB3A': 'barbell-bench-press',      // Bench Press (Barbell)
  'D04AC939': 'barbell-back-squat',       // Squat (Barbell)
  'C6272009': 'deadlift',                 // Deadlift (Barbell)
  '729237D1': 'pull-up',                  // Pull Up (Weighted) — weight = added load
  'E5988A0A': 'rear-delt-fly',            // Rear Delt Reverse Fly (Dumbbell)
  '9930DF71': 'dumbbell-shoulder-press',  // Seated Overhead Press (Dumbbell)
  'F1E57334': 'bent-over-dumbbell-row',   // Dumbbell Row (one arm)
}

const norm = (s: string) => s.toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ').trim()

/** Names a Hevy title could appear under in the library: as written, and
 *  Hevy's "Movement (Equipment)" turned around to "Equipment Movement"
 *  ("Bench Press (Dumbbell)" → "Dumbbell Bench Press"). */
export function titleVariants(title: string): string[] {
  const out = [norm(title)]
  const m = title.match(/^(.*?)\s*\(([^)]+)\)\s*$/)
  if (m) out.push(norm(`${m[2]} ${m[1]}`))
  return [...new Set(out.filter(Boolean))]
}

/** The library exercise a Hevy template is, or null: curated id first, then
 *  an exact (normalized) name or alias match on a title variant. Never a
 *  fuzzy or base-name match — see HEVY_TEMPLATE_EXERCISE on equipment. */
export function matchExercise(t: Pick<HevyTemplate, 'id' | 'title'>, library: LibraryExercise[]): string | null {
  const curated = HEVY_TEMPLATE_EXERCISE[t.id]
  if (curated && library.some(e => e.id === curated)) return curated
  const wanted = new Set(titleVariants(t.title))
  for (const e of library) {
    if (wanted.has(norm(e.name))) return e.id
    if ((e.aliases ?? []).some(a => wanted.has(norm(a)))) return e.id
  }
  return null
}

/** Hevy muscle group → the library's muscle_group vocabulary. */
const MUSCLE: Record<string, string> = {
  abdominals: 'core', shoulders: 'shoulders', biceps: 'biceps', triceps: 'triceps',
  forearms: 'forearms', quadriceps: 'quads', hamstrings: 'hamstrings_glutes',
  glutes: 'hamstrings_glutes', calves: 'calves', abductors: 'hips_lower_back',
  adductors: 'hips_lower_back', lats: 'back', upper_back: 'back', traps: 'back',
  lower_back: 'hips_lower_back', chest: 'chest', cardio: 'full_body',
  neck: 'shoulders', full_body: 'full_body', other: 'full_body',
}

/** Hevy exercise types whose sets carry reps with no load: bodyweight. The
 *  app logs those as weight 0. For
 *  bodyweight_weighted (e.g. "Pull Up (Weighted)"; not in Hevy's documented
 *  custom-type enum) the weight is ADDED load, so a
 *  set with none entered is a plain bodyweight set. */
export const BODYWEIGHT_TYPES = new Set(['bodyweight_reps', 'reps_only', 'bodyweight_assisted_reps', 'bodyweight_weighted'])

export function modalityFor(t: Pick<HevyTemplate, 'type' | 'primary_muscle_group'>): string {
  if (t.type === 'distance_duration' || t.primary_muscle_group === 'cardio') return 'cardio'
  if (t.type === 'duration' && t.primary_muscle_group !== 'abdominals') return 'other'
  return 'strength'
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48)
const tid8 = (id: string) => id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8).toLowerCase()

/** Hevy's muscle groups and equipment categories — exactly what the
 *  exercises table's CHECK constraints accept (20261114010000). */
export const HEVY_MUSCLES = [
  'abdominals', 'shoulders', 'biceps', 'triceps', 'forearms', 'quadriceps', 'hamstrings',
  'calves', 'glutes', 'abductors', 'adductors', 'lats', 'upper_back', 'traps', 'lower_back',
  'chest', 'cardio', 'neck', 'full_body', 'other',
] as const
export const HEVY_EQUIPMENT = [
  'none', 'barbell', 'dumbbell', 'kettlebell', 'machine', 'plate', 'resistance_band', 'suspension', 'other',
] as const

const MUSCLE_SET: ReadonlySet<string> = new Set(HEVY_MUSCLES)
const EQUIPMENT_SET: ReadonlySet<string> = new Set(HEVY_EQUIPMENT)

export interface CatalogColumns {
  primary_muscle: string | null
  secondary_muscles: string[]
  equipment: string | null
  exercise_type: string | null
}

/** The exercises catalog columns for a Hevy template. A muscle or equipment
 *  value outside Hevy's documented vocabulary is dropped rather than stored
 *  (the table's CHECK would reject the whole batch). */
export function catalogColumns(t: HevyTemplate): CatalogColumns {
  const primary = t.primary_muscle_group && MUSCLE_SET.has(t.primary_muscle_group) ? t.primary_muscle_group : null
  const secondary = [...new Set((t.secondary_muscle_groups ?? []).filter(m => MUSCLE_SET.has(m) && m !== primary))]
  return {
    primary_muscle: primary,
    secondary_muscles: secondary,
    equipment: t.equipment && EQUIPMENT_SET.has(t.equipment) ? t.equipment : null,
    exercise_type: t.type ?? null,
  }
}

function hevyMetadata(t: HevyTemplate): Record<string, unknown> {
  const metadata: Record<string, unknown> = {
    source: 'hevy',
    hevy_template_id: t.id,
    hevy_type: t.type ?? null,
    equipment: t.equipment ?? null,
    muscles_source: 'hevy',
  }
  if (t.type && BODYWEIGHT_TYPES.has(t.type)) metadata.default_loading = 'bodyweight'
  return metadata
}

/** A custom exercises row for one of the user's own Hevy exercises (or one
 *  Hevy can no longer return). The id carries the template id so two Hevy
 *  exercises with similar titles can never collide (same shape as the app's
 *  own `custom-<slug>-<suffix>`). */
export function customExerciseFor(t: HevyTemplate, userId: string): Record<string, unknown> {
  return {
    id: `hevy-${slug(t.title) || 'exercise'}-${tid8(t.id)}`,
    name: t.title,
    description: '',
    muscle_group: MUSCLE[t.primary_muscle_group ?? ''] ?? 'full_body',
    modality: modalityFor(t),
    is_custom: true,
    created_by: userId,
    aliases: [],
    metadata: hevyMetadata(t),
    ...catalogColumns(t),
  }
}

/** A shared-library exercises row for one of Hevy's built-in exercises,
 *  under a readable id ("Bench Press (Dumbbell)" → bench-press-dumbbell).
 *  `taken` is every id already in the table, deleted rows included; on a
 *  clash the template id is appended. */
export function libraryExerciseFor(t: HevyTemplate, taken: ReadonlySet<string>): Record<string, unknown> {
  const base = slug(t.title) || 'exercise'
  const id = taken.has(base) ? `${base}-${tid8(t.id)}` : base
  return {
    id,
    name: t.title,
    description: '',
    muscle_group: MUSCLE[t.primary_muscle_group ?? ''] ?? 'full_body',
    modality: modalityFor(t),
    is_custom: false,
    created_by: null,
    aliases: [],
    metadata: hevyMetadata(t),
    ...catalogColumns(t),
  }
}

/** The new exercises row for a template no library exercise matches: Hevy's
 *  own exercises join the shared library, the user's custom ones stay theirs. */
export function exerciseRowFor(t: HevyTemplate, userId: string, taken: ReadonlySet<string>): Record<string, unknown> {
  return t.is_custom ? customExerciseFor(t, userId) : libraryExerciseFor(t, taken)
}

// ── The whole Hevy library (sync-hevy { catalog: true }) ────────────────────

/** An exercises row as the catalog import reads it. */
export interface CatalogExercise extends LibraryExercise {
  muscle_group: string
  is_custom: boolean
  created_by: string | null
  primary_muscle: string | null
  secondary_muscles: string[] | null
  equipment: string | null
  exercise_type: string | null
  metadata: Record<string, unknown> | null
}

export interface CatalogPlan {
  /** New exercises rows (full rows). */
  inserts: Record<string, unknown>[]
  /** Existing rows to refresh, all with the same keys (PostgREST bulk upsert):
   *  id, name, muscle_group, is_custom, created_by, metadata + catalog columns. */
  updates: Record<string, unknown>[]
  /** Every template → the exercise it is. */
  mappings: Array<{ templateId: string; exerciseId: string }>
}

/**
 * What importing Hevy's whole exercise list changes. Per template:
 *   - already mapped (hevy_exercise_templates) → that exercise, never re-matched
 *   - else an exact library match (matchExercise) → that exercise
 *   - else a new row (exerciseRowFor)
 * A matched exercise takes the template's muscles and equipment only when
 * its own came from the seed migration (or it has none) — or it was made from
 * this very template; the first template to claim a seed row wins. A row an
 * earlier import made as custom for one of Hevy's BUILT-IN exercises moves
 * to the shared library. `library` and `taken` are not modified.
 */
export function planCatalog(
  templates: HevyTemplate[],
  library: CatalogExercise[],
  mapped: ReadonlyMap<string, string>,
  userId: string,
  taken: ReadonlySet<string>,
): CatalogPlan {
  const lib: CatalogExercise[] = library.map(e => ({ ...e, metadata: { ...(e.metadata ?? {}) } }))
  const byId = new Map(lib.map(e => [e.id, e]))
  const ids = new Set(taken)
  const plan: CatalogPlan = { inserts: [], updates: [], mappings: [] }
  const updated = new Map<string, Record<string, unknown>>()

  for (const t of templates) {
    if (!t?.id || typeof t.title !== 'string') continue
    let exerciseId = mapped.get(t.id) ?? matchExercise(t, lib)

    if (!exerciseId) {
      const row = exerciseRowFor(t, userId, ids)
      exerciseId = row.id as string
      ids.add(exerciseId)
      plan.inserts.push(row)
      const added: CatalogExercise = {
        id: exerciseId, name: t.title, aliases: [], muscle_group: row.muscle_group as string,
        is_custom: row.is_custom as boolean, created_by: row.created_by as string | null,
        primary_muscle: row.primary_muscle as string | null, secondary_muscles: row.secondary_muscles as string[],
        equipment: row.equipment as string | null, exercise_type: row.exercise_type as string | null,
        metadata: row.metadata as Record<string, unknown>,
      }
      lib.push(added)
      byId.set(exerciseId, added)
    } else {
      const ex = byId.get(exerciseId)
      if (ex) {
        const meta = ex.metadata ?? {}
        const src = meta.muscles_source
        const fromThis = meta.hevy_template_id === t.id
        const claim = src === 'seed' || (src == null && ex.primary_muscle == null) || (src === 'hevy' && fromThis)
        const promote = ex.is_custom && !t.is_custom && meta.source === 'hevy' && fromThis
        if (claim || promote) {
          if (claim) {
            Object.assign(ex, catalogColumns(t))
            ex.metadata = { ...meta, muscles_source: 'hevy', hevy_template_id: t.id }
          }
          if (promote) { ex.is_custom = false; ex.created_by = null }
          updated.set(ex.id, {
            id: ex.id, name: ex.name, muscle_group: ex.muscle_group,
            is_custom: ex.is_custom, created_by: ex.created_by, metadata: ex.metadata,
            primary_muscle: ex.primary_muscle, secondary_muscles: ex.secondary_muscles ?? [],
            equipment: ex.equipment, exercise_type: ex.exercise_type,
          })
        }
      }
    }
    plan.mappings.push({ templateId: t.id, exerciseId })
  }
  plan.updates = [...updated.values()]
  return plan
}

// ── Sets ─────────────────────────────────────────────────────────────────────

export interface TemplateInfo {
  exerciseId: string
  type: string | null
}

/**
 * workout_sets rows for one Hevy workout (no workout_id; the ingest adds it).
 *
 * set_number runs 1, 2, 3… per exercise across the whole workout — the
 * (workout_id, exercise_id, set_number) unique index means an exercise done
 * in two blocks, or two Hevy exercises mapped to one library exercise, must
 * keep counting. `startAfter` continues past sets already on the workout
 * that aren't Hevy's (logged in the app), so the two never collide.
 *
 * Loads: reps with no weight on a bodyweight-type exercise → 0 (the app's
 * "BW set" convention); an assisted exercise's weight is assistance, not
 * load, so it is stored as 0 with the assistance in metadata. A weighted
 * exercise with no weight entered stays null (an incomplete entry, which the
 * Insights queries skip).
 */
export function buildSetRows(
  w: HevyWorkout,
  templates: Map<string, TemplateInfo>,
  startAfter: Map<string, number> = new Map(),
): Array<Record<string, unknown>> {
  const counters = new Map(startAfter)
  const rows: Array<Record<string, unknown>> = []
  const completedAt = w.end_time ?? w.start_time
  const exercises = [...(w.exercises ?? [])].sort((a, b) => a.index - b.index)
  for (const ex of exercises) {
    const info = templates.get(ex.exercise_template_id)
    if (!info) continue
    const sets = [...(ex.sets ?? [])].sort((a, b) => a.index - b.index)
    sets.forEach((s, i) => {
      const n = (counters.get(info.exerciseId) ?? 0) + 1
      counters.set(info.exerciseId, n)
      const bodyweight = info.type != null && BODYWEIGHT_TYPES.has(info.type)
      const assisted = info.type === 'bodyweight_assisted_reps'
      let weight: number | null = s.weight_kg ?? null
      if (assisted) weight = s.reps != null || s.weight_kg != null ? 0 : null
      else if (weight == null && bodyweight && s.reps != null) weight = 0
      const metadata: Record<string, unknown> = {
        provider: 'hevy',
        hevy_workout_id: w.id,
        hevy_template_id: ex.exercise_template_id,
        exercise_title: ex.title,
        exercise_index: ex.index,
        set_index: s.index,
        set_type: s.type ?? 'normal',
      }
      if (ex.superset_id != null) metadata.superset_id = ex.superset_id
      if (s.custom_metric != null) metadata.custom_metric = s.custom_metric
      if (assisted && s.weight_kg != null) metadata.assist_kg = s.weight_kg
      if (i === 0 && ex.notes) metadata.exercise_notes = ex.notes
      rows.push({
        exercise_id: info.exerciseId,
        set_number: n,
        weight_kg: weight != null && weight >= 0 ? weight : null,
        reps: s.reps != null && s.reps >= 0 ? Math.round(s.reps) : null,
        duration_s: s.duration_seconds != null && s.duration_seconds >= 0 ? Math.round(s.duration_seconds) : null,
        distance_m: s.distance_meters != null && s.distance_meters >= 0 ? s.distance_meters : null,
        rpe: s.rpe != null && s.rpe >= 0 && s.rpe <= 10 ? s.rpe : null,
        completed_at: completedAt,
        source: 'imported',
        metadata,
      })
    })
  }
  return rows
}

/** Every exercise template a set of workouts or routines refers to. */
export function templateIdsOf(items: Array<{ exercises?: Array<{ exercise_template_id?: string | null }> | null }>): string[] {
  const ids = new Set<string>()
  for (const it of items) {
    for (const ex of it.exercises ?? []) if (ex.exercise_template_id) ids.add(ex.exercise_template_id)
  }
  return [...ids]
}

/** A template stand-in when Hevy can't return one (a custom exercise deleted
 *  after it was logged): the title the workout itself carries. */
export function templateFromWorkout(id: string, items: HevyWorkout[]): HevyTemplate {
  for (const w of items) {
    const ex = (w.exercises ?? []).find(e => e.exercise_template_id === id)
    if (ex) {
      const sets = ex.sets ?? []
      const hasWeight = sets.some(s => s.weight_kg != null)
      const hasReps = sets.some(s => s.reps != null)
      const type = hasWeight && hasReps ? 'weight_reps' : hasReps ? 'reps_only'
        : sets.some(s => s.distance_meters != null) ? 'distance_duration' : 'duration'
      return { id, title: ex.title, type, primary_muscle_group: null, equipment: null, is_custom: true }
    }
  }
  return { id, title: `Hevy exercise ${id}`, type: null, is_custom: true }
}

// ── Body measurements ────────────────────────────────────────────────────────

/** hevy_body_measurements columns from one Hevy entry. Hevy names the
 *  circumference fields without a unit for some (waist, hips, thighs…); all
 *  are centimetres, so the columns say so. */
export function bodyMeasurementRow(userId: string, m: Record<string, unknown>): Record<string, unknown> | null {
  const date = typeof m.date === 'string' ? m.date.slice(0, 10) : null
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null
  const n = (k: string) => (typeof m[k] === 'number' && Number.isFinite(m[k] as number) ? m[k] : null)
  return {
    user_id: userId,
    date,
    weight_kg: n('weight_kg'),
    lean_mass_kg: n('lean_mass_kg'),
    fat_percent: n('fat_percent'),
    neck_cm: n('neck_cm'),
    shoulder_cm: n('shoulder_cm'),
    chest_cm: n('chest_cm'),
    left_bicep_cm: n('left_bicep_cm'),
    right_bicep_cm: n('right_bicep_cm'),
    left_forearm_cm: n('left_forearm_cm'),
    right_forearm_cm: n('right_forearm_cm'),
    abdomen_cm: n('abdomen'),
    waist_cm: n('waist'),
    hips_cm: n('hips'),
    left_thigh_cm: n('left_thigh'),
    right_thigh_cm: n('right_thigh'),
    left_calf_cm: n('left_calf'),
    right_calf_cm: n('right_calf'),
    raw: m,
    synced_at: new Date().toISOString(),
  }
}
