// Hevy ingest — the I/O half (pure pieces in ./hevy.ts). Used by sync-hevy
// (cron + app) and hevy (connect / status).
//
// Talks to PostgREST through stravaIngest's `rest` (service role), the
// convention every ingest uses: it keeps `deno check` free of npm, and
// _shared/workoutLink takes that shape.
//
// The API key lives in user_integrations.access_token (service 'hevy'),
// which the browser can't read (column grants, 20260926020000), exactly
// like the Strava and Eight Sleep tokens.

import {
  HEVY_API, HEVY_MATCH_TOLERANCE_S, HEVY_PAGE_SIZE,
  bodyMeasurementRow, buildActivityFields, buildSetRows, eventsSince, exerciseRowFor,
  hevyActivityUuid, isAlreadyStored, matchExercise, orderEvents, pickLinkTarget, planCatalog,
  templateFromWorkout, templateIdsOf,
  type CatalogExercise, type HevyEvent, type HevyTemplate, type HevyWorkout, type LibraryExercise,
  type LinkCandidate, type TemplateInfo,
} from './hevy.ts'
import { getHomeZone } from './homeZone.ts'
import { rest } from './stravaIngest.ts'
import { findOrCreateWorkout } from './workoutLink.ts'

const ok = (status: number) => status >= 200 && status < 300
const short = (data: unknown) => JSON.stringify(data).slice(0, 200)

export class HevyAuthError extends Error {
  constructor(public status: number) { super(`hevy_auth_${status}`) }
}

/** GET from Hevy's API. 401/403 → HevyAuthError (bad or revoked key). */
export async function hevyGet(path: string, apiKey: string): Promise<{ status: number; data: unknown }> {
  const res = await fetch(`${HEVY_API}${path}`, { headers: { 'api-key': apiKey, accept: 'application/json' } })
  if (res.status === 401 || res.status === 403) throw new HevyAuthError(res.status)
  const text = await res.text()
  let data: unknown = null
  try { data = text ? JSON.parse(text) : null } catch { data = text }
  return { status: res.status, data }
}

/** Every page of a paginated Hevy list, read under `key`. */
async function hevyAll<T>(path: string, key: string, apiKey: string, extra = '', pageSize = HEVY_PAGE_SIZE): Promise<T[]> {
  const out: T[] = []
  for (let page = 1; page <= 500; page++) {
    const res = await hevyGet(`${path}?page=${page}&pageSize=${pageSize}${extra}`, apiKey)
    // Hevy answers 404 for a page past the end of an empty list.
    if (res.status === 404) break
    if (!ok(res.status)) throw new Error(`hevy ${path} ${res.status}: ${short(res.data)}`)
    const body = res.data as Record<string, unknown>
    const items = Array.isArray(body?.[key]) ? body[key] as T[] : []
    out.push(...items)
    const pageCount = typeof body?.page_count === 'number' ? body.page_count : 0
    if (items.length === 0 || page >= pageCount) break
  }
  return out
}

export interface HevyAccount {
  id: string
  username: string | null
  name: string | null
  weight_unit: string | null
  is_pro: boolean | null
}

export async function hevyUserInfo(apiKey: string): Promise<HevyAccount | null> {
  const res = await hevyGet('/v1/user/info', apiKey)
  if (!ok(res.status)) return null
  const d = (res.data as { data?: Record<string, unknown> })?.data
  if (!d || typeof d.id !== 'string') return null
  return {
    id: d.id,
    username: typeof d.username === 'string' ? d.username : null,
    name: typeof d.name === 'string' ? d.name : null,
    weight_unit: typeof d.weight_unit === 'string' ? d.weight_unit : null,
    is_pro: typeof d.is_pro === 'boolean' ? d.is_pro : null,
  }
}

// ── Integration rows ─────────────────────────────────────────────────────────

export interface HevyIntegration { user_id: string; access_token: string | null; athlete_id: string | null }

export async function getHevyIntegration(userId: string): Promise<HevyIntegration | null> {
  const res = await rest(`user_integrations?select=user_id,access_token,athlete_id&service=eq.hevy&user_id=eq.${userId}&limit=1`, 'GET')
  const rows = Array.isArray(res.data) ? res.data as HevyIntegration[] : []
  return rows[0]?.access_token ? rows[0] : null
}

export async function listHevyIntegrations(): Promise<HevyIntegration[]> {
  const res = await rest('user_integrations?select=user_id,access_token,athlete_id&service=eq.hevy', 'GET')
  return (Array.isArray(res.data) ? res.data as HevyIntegration[] : []).filter(r => !!r.access_token)
}

export async function logHevyEvent(userId: string | null, kind: string, payload: unknown) {
  try {
    await rest('integration_events', 'POST', { provider: 'hevy', kind, user_id: userId, payload }, { Prefer: 'return=minimal' })
  } catch { /* logging must never fail a sync */ }
}

// ── Exercise templates → library exercises ──────────────────────────────────

/**
 * The library exercise for each template id, creating what's missing. A
 * template already in hevy_exercise_templates with an exercise_id is never
 * re-fetched or re-matched, so a mapping fixed by hand sticks.
 */
async function resolveTemplates(
  userId: string,
  apiKey: string,
  ids: string[],
  context: HevyWorkout[],
): Promise<Map<string, TemplateInfo>> {
  const out = new Map<string, TemplateInfo>()
  if (ids.length === 0) return out
  const inList = ids.map(id => `"${id.replace(/"/g, '')}"`).join(',')
  const known = await rest(
    `hevy_exercise_templates?select=id,type,exercise_id&user_id=eq.${userId}&id=in.(${encodeURIComponent(inList)})`, 'GET')
  if (!ok(known.status)) throw new Error(`templates read ${known.status}: ${short(known.data)}`)
  for (const r of known.data as Array<{ id: string; type: string | null; exercise_id: string | null }>) {
    if (r.exercise_id) out.set(r.id, { exerciseId: r.exercise_id, type: r.type })
  }
  const missing = ids.filter(id => !out.has(id))
  if (missing.length === 0) return out

  const [libRes, idsRes] = await Promise.all([
    rest(`exercises?select=id,name,aliases&deleted_at=is.null&or=(is_custom.eq.false,created_by.eq.${userId})`, 'GET'),
    rest('exercises?select=id', 'GET'),
  ])
  if (!ok(libRes.status)) throw new Error(`exercises read ${libRes.status}: ${short(libRes.data)}`)
  if (!ok(idsRes.status)) throw new Error(`exercise ids read ${idsRes.status}: ${short(idsRes.data)}`)
  const library = libRes.data as LibraryExercise[]
  // Every id in the table, deleted rows included, so a new row never lands on one.
  const taken = new Set((idsRes.data as Array<{ id: string }>).map(r => r.id))

  for (const id of missing) {
    const res = await hevyGet(`/v1/exercise_templates/${encodeURIComponent(id)}`, apiKey)
    let t: HevyTemplate
    let raw: unknown = null
    if (ok(res.status) && res.data && typeof (res.data as HevyTemplate).title === 'string') {
      t = res.data as HevyTemplate
      raw = res.data
    } else if (res.status === 404) {
      t = templateFromWorkout(id, context)
    } else {
      throw new Error(`hevy template ${id} ${res.status}: ${short(res.data)}`)
    }

    let exerciseId = matchExercise(t, library)
    if (!exerciseId) {
      const row = exerciseRowFor(t, userId, taken)
      const ins = await rest('exercises?on_conflict=id', 'POST', row, { Prefer: 'resolution=merge-duplicates,return=minimal' })
      if (!ok(ins.status)) throw new Error(`exercise insert ${row.id}: ${ins.status} ${short(ins.data)}`)
      exerciseId = row.id as string
      taken.add(exerciseId)
      library.push({ id: exerciseId, name: t.title, aliases: [] })
    }

    const up = await rest('hevy_exercise_templates?on_conflict=user_id,id', 'POST', {
      user_id: userId,
      id,
      title: t.title,
      type: t.type ?? null,
      primary_muscle_group: t.primary_muscle_group ?? null,
      secondary_muscle_groups: t.secondary_muscle_groups ?? [],
      equipment: t.equipment ?? null,
      is_custom: t.is_custom ?? false,
      exercise_id: exerciseId,
      raw,
      synced_at: new Date().toISOString(),
    }, { Prefer: 'resolution=merge-duplicates,return=minimal' })
    if (!ok(up.status)) throw new Error(`template upsert ${id}: ${up.status} ${short(up.data)}`)
    out.set(id, { exerciseId, type: t.type ?? null })
  }
  return out
}

// ── One workout ──────────────────────────────────────────────────────────────

export type HevyOutcome = 'inserted' | 'updated' | 'linked' | 'deleted' | 'skipped'

interface ActivityRow {
  id: string
  provider: string
  workout_id: string | null
  deleted_at: string | null
  external_ids: Record<string, unknown> | null
}

async function activityForHevy(userId: string, hevyId: string): Promise<ActivityRow | null> {
  const res = await rest(
    `activities?select=id,provider,workout_id,deleted_at,external_ids&user_id=eq.${userId}` +
    `&external_ids->>hevy=eq.${encodeURIComponent(hevyId)}&limit=1`, 'GET')
  return Array.isArray(res.data) && res.data.length > 0 ? (res.data as ActivityRow[])[0] : null
}

async function mergeWorkoutMeta(workoutId: string, hevy: Record<string, unknown> | null) {
  const res = await rest(`workouts?select=metadata&id=eq.${workoutId}`, 'GET')
  const prior = Array.isArray(res.data) && res.data[0] ? ((res.data[0] as { metadata: Record<string, unknown> | null }).metadata ?? {}) : {}
  const next = { ...prior }
  if (hevy) next.hevy = hevy
  else delete next.hevy
  const p = await rest(`workouts?id=eq.${workoutId}`, 'PATCH', { metadata: next, updated_at: new Date().toISOString() }, { Prefer: 'return=minimal' })
  if (!ok(p.status)) throw new Error(`workout meta ${workoutId}: ${p.status} ${short(p.data)}`)
}

/** Store one Hevy workout (an `updated` event). Idempotent: a re-run rewrites
 *  the same rows. */
export async function ingestWorkout(
  userId: string,
  w: HevyWorkout,
  templates: Map<string, TemplateInfo>,
  tz: string,
): Promise<HevyOutcome> {
  const fields = buildActivityFields(w, tz)
  const localDate = String(fields.local_date)
  const endedAt = w.end_time ?? w.start_time
  const existing = await activityForHevy(userId, w.id)

  let activityId: string | null
  let workoutId: string | null
  let outcome: HevyOutcome

  if (existing) {
    activityId = existing.id
    if (existing.deleted_at) {
      // Deleted in HealthTRON. Keep it deleted and its sets off the books;
      // the raw workout is still mirrored below.
      await upsertMirror(userId, w, existing.workout_id, existing.id)
      return 'skipped'
    }
    workoutId = existing.workout_id
    if (existing.provider === 'hevy') {
      const res = await rest(`activities?id=eq.${existing.id}`, 'PATCH', fields, { Prefer: 'return=minimal' })
      if (!ok(res.status)) throw new Error(`activity update ${w.id}: ${res.status} ${short(res.data)}`)
      // An imported workout exists only for this session: keep its day and
      // times in step (a planned one is the user's and is left alone).
      if (workoutId) {
        await rest(`workouts?id=eq.${workoutId}&source=eq.imported`, 'PATCH', {
          local_date: localDate, started_at: w.start_time, ended_at: endedAt, updated_at: new Date().toISOString(),
        }, { Prefer: 'return=minimal' })
      }
    }
    // Another provider (Strava) owns the row: its data wins; Hevy brings sets.
    if (!workoutId) {
      workoutId = await findOrCreateWorkout(rest, userId, localDate, 'strength_training', w.start_time, endedAt)
      if (workoutId) await rest(`activities?id=eq.${existing.id}`, 'PATCH', { workout_id: workoutId }, { Prefer: 'return=minimal' })
    }
    outcome = 'updated'
  } else {
    // The same session recorded by a watch (Strava) → attach to that row.
    const startMs = Date.parse(w.start_time)
    const lo = new Date(startMs - HEVY_MATCH_TOLERANCE_S * 1000).toISOString()
    const hi = new Date(startMs + HEVY_MATCH_TOLERANCE_S * 1000).toISOString()
    const cands = await rest(
      `activities?select=id,provider,started_at,workout_id,external_ids&user_id=eq.${userId}` +
      `&activity_type_id=eq.strength_training&deleted_at=is.null&provider=neq.hevy` +
      `&started_at=gte.${encodeURIComponent(lo)}&started_at=lte.${encodeURIComponent(hi)}`, 'GET')
    const target = pickLinkTarget(Array.isArray(cands.data) ? cands.data as LinkCandidate[] : [], w.start_time)
    if (target) {
      activityId = target.id
      workoutId = target.workout_id ?? await findOrCreateWorkout(rest, userId, localDate, 'strength_training', target.started_at, endedAt)
      const res = await rest(`activities?id=eq.${target.id}`, 'PATCH', {
        external_ids: { ...(target.external_ids ?? {}), hevy: w.id },
        workout_id: workoutId,
      }, { Prefer: 'return=minimal' })
      if (!ok(res.status)) throw new Error(`activity link ${w.id}: ${res.status} ${short(res.data)}`)
      outcome = 'linked'
    } else {
      activityId = await hevyActivityUuid(w.id)
      workoutId = await findOrCreateWorkout(rest, userId, localDate, 'strength_training', w.start_time, endedAt)
      const res = await rest('activities?on_conflict=id', 'POST', {
        ...fields, id: activityId, user_id: userId, workout_id: workoutId, external_ids: { hevy: w.id },
      }, { Prefer: 'resolution=merge-duplicates,return=minimal' })
      if (!ok(res.status)) throw new Error(`activity insert ${w.id}: ${res.status} ${short(res.data)}`)
      outcome = 'inserted'
    }
  }

  if (workoutId) {
    await replaceSets(workoutId, w, templates)
    await mergeWorkoutMeta(workoutId, {
      workout_id: w.id, title: w.title ?? null, description: w.description ?? null, routine_id: w.routine_id ?? null,
    })
  }
  await upsertMirror(userId, w, workoutId, activityId)
  return outcome
}

/** Swap this Hevy workout's sets for the current ones. Only rows tagged with
 *  its hevy_workout_id are touched — sets logged in the app stay. */
async function replaceSets(workoutId: string, w: HevyWorkout, templates: Map<string, TemplateInfo>) {
  const del = await rest(`workout_sets?metadata->>hevy_workout_id=eq.${encodeURIComponent(w.id)}`, 'DELETE', undefined, { Prefer: 'return=minimal' })
  if (!ok(del.status)) throw new Error(`sets delete ${w.id}: ${del.status} ${short(del.data)}`)

  const others = await rest(`workout_sets?select=exercise_id,set_number&workout_id=eq.${workoutId}`, 'GET')
  const startAfter = new Map<string, number>()
  for (const r of (Array.isArray(others.data) ? others.data : []) as Array<{ exercise_id: string; set_number: number }>) {
    startAfter.set(r.exercise_id, Math.max(startAfter.get(r.exercise_id) ?? 0, r.set_number))
  }
  const rows = buildSetRows(w, templates, startAfter).map(r => ({ ...r, workout_id: workoutId }))
  if (rows.length === 0) return
  const ins = await rest('workout_sets', 'POST', rows, { Prefer: 'return=minimal' })
  if (!ok(ins.status)) throw new Error(`sets insert ${w.id}: ${ins.status} ${short(ins.data)}`)
}

async function upsertMirror(userId: string, w: HevyWorkout, workoutId: string | null, activityId: string | null) {
  const res = await rest('hevy_workouts?on_conflict=id', 'POST', {
    id: w.id,
    user_id: userId,
    title: w.title ?? null,
    start_time: w.start_time,
    end_time: w.end_time ?? null,
    routine_id: w.routine_id ?? null,
    hevy_created_at: w.created_at ?? null,
    hevy_updated_at: w.updated_at ?? null,
    deleted_at: null,
    raw: w,
    workout_id: workoutId,
    activity_id: activityId,
    synced_at: new Date().toISOString(),
  }, { Prefer: 'resolution=merge-duplicates,return=minimal' })
  if (!ok(res.status)) throw new Error(`hevy_workouts upsert ${w.id}: ${res.status} ${short(res.data)}`)
}

/** A `deleted` event: take the Hevy workout back out of the canonical
 *  tables, keep its raw copy (marked deleted). */
export async function deleteWorkout(userId: string, hevyId: string, deletedAt: string | null): Promise<HevyOutcome> {
  const when = deletedAt ?? new Date().toISOString()
  const act = await activityForHevy(userId, hevyId)

  const del = await rest(`workout_sets?metadata->>hevy_workout_id=eq.${encodeURIComponent(hevyId)}`, 'DELETE', undefined, { Prefer: 'return=minimal' })
  if (!ok(del.status)) throw new Error(`sets delete ${hevyId}: ${del.status} ${short(del.data)}`)

  if (act) {
    if (act.provider === 'hevy') {
      if (!act.deleted_at) {
        const r = await rest(`activities?id=eq.${act.id}`, 'PATCH', { deleted_at: when }, { Prefer: 'return=minimal' })
        if (!ok(r.status)) throw new Error(`activity delete ${hevyId}: ${r.status} ${short(r.data)}`)
      }
    } else {
      // Strava's recording stays; it just no longer has a Hevy log.
      const ext = { ...(act.external_ids ?? {}) }
      delete ext.hevy
      await rest(`activities?id=eq.${act.id}`, 'PATCH', { external_ids: ext }, { Prefer: 'return=minimal' })
    }
    if (act.workout_id) {
      await mergeWorkoutMeta(act.workout_id, null)
      // An imported workout that existed only for this Hevy session goes too,
      // so the day doesn't keep a completed strength session with nothing in it.
      if (act.provider === 'hevy') {
        const [sets, acts] = await Promise.all([
          rest(`workout_sets?select=id&workout_id=eq.${act.workout_id}&limit=1`, 'GET'),
          rest(`activities?select=id&workout_id=eq.${act.workout_id}&deleted_at=is.null&limit=1`, 'GET'),
        ])
        const empty = (r: { data: unknown }) => Array.isArray(r.data) && r.data.length === 0
        if (empty(sets) && empty(acts)) {
          await rest(`workouts?id=eq.${act.workout_id}&source=eq.imported&deleted_at=is.null`, 'PATCH',
            { deleted_at: when, updated_at: new Date().toISOString() }, { Prefer: 'return=minimal' })
        }
      }
    }
  }

  const res = await rest('hevy_workouts?on_conflict=id', 'POST', {
    id: hevyId, user_id: userId, deleted_at: when, synced_at: new Date().toISOString(),
  }, { Prefer: 'resolution=merge-duplicates,return=minimal' })
  if (!ok(res.status)) throw new Error(`hevy_workouts tombstone ${hevyId}: ${res.status} ${short(res.data)}`)
  return 'deleted'
}

// ── Sync runs ────────────────────────────────────────────────────────────────

export interface HevySyncResult {
  user_id: string
  since: string
  events: number
  inserted: number
  updated: number
  linked: number
  deleted: number
  skipped: number
  /** Listed by Hevy but already stored as-is (see isAlreadyStored). */
  unchanged: number
  routines: number | null
  measurements: number | null
  /** Hevy's exercise library, when this run refreshed it (catalogDue). */
  catalog?: CatalogResult
  /** Stopped early (time budget); the next run continues from what's stored. */
  more: boolean
  errors: string[]
}

/** Workouts changed since what's stored, oldest first, stopping at the first
 *  failure or the time budget so the stored set stays a contiguous prefix
 *  (eventsSince resumes from it — see orderEvents). */
export async function syncWorkouts(integ: HevyIntegration, deadline: number): Promise<HevySyncResult> {
  const userId = integ.user_id
  const apiKey = integ.access_token!
  // The newest update and the newest deletion stored (two one-row reads).
  const [lastUpdate, lastDelete] = await Promise.all([
    rest(`hevy_workouts?select=hevy_updated_at&user_id=eq.${userId}&hevy_updated_at=not.is.null&order=hevy_updated_at.desc&limit=1`, 'GET'),
    rest(`hevy_workouts?select=deleted_at&user_id=eq.${userId}&deleted_at=not.is.null&order=deleted_at.desc&limit=1`, 'GET'),
  ])
  for (const r of [lastUpdate, lastDelete]) {
    if (!ok(r.status)) throw new Error(`hevy_workouts read ${r.status}: ${short(r.data)}`)
  }
  const since = eventsSince([
    ...(lastUpdate.data as Array<{ hevy_updated_at: string | null }>),
    ...(lastDelete.data as Array<{ deleted_at: string | null }>),
  ])

  const result: HevySyncResult = {
    user_id: userId, since, events: 0, inserted: 0, updated: 0, linked: 0, deleted: 0, skipped: 0, unchanged: 0,
    routines: null, measurements: null, more: false, errors: [],
  }

  const listed = orderEvents(await hevyAll<HevyEvent>('/v1/workouts/events', 'events', apiKey, `&since=${encodeURIComponent(since)}`))
  result.events = listed.length
  if (listed.length === 0) return result

  const ids = listed.map(e => `"${(e.type === 'updated' ? e.workout.id : e.id).replace(/"/g, '')}"`).join(',')
  const known = await rest(
    `hevy_workouts?select=id,hevy_updated_at,deleted_at&user_id=eq.${userId}&id=in.(${encodeURIComponent(ids)})`, 'GET')
  if (!ok(known.status)) throw new Error(`hevy_workouts read ${known.status}: ${short(known.data)}`)
  const storedById = new Map((known.data as Array<{ id: string; hevy_updated_at: string | null; deleted_at: string | null }>).map(r => [r.id, r]))
  const events = listed.filter(e => !isAlreadyStored(e, storedById.get(e.type === 'updated' ? e.workout.id : e.id)))
  result.unchanged = listed.length - events.length
  if (events.length === 0) return result

  const workouts = events.flatMap(e => e.type === 'updated' ? [e.workout] : [])
  const templates = await resolveTemplates(userId, apiKey, templateIdsOf(workouts), workouts)
  const tz = await getHomeZone(rest, userId)

  for (const e of events) {
    if (Date.now() > deadline) { result.more = true; break }
    const id = e.type === 'updated' ? e.workout.id : e.id
    try {
      const outcome = e.type === 'updated'
        ? await ingestWorkout(userId, e.workout, templates, tz)
        : await deleteWorkout(userId, e.id, e.deleted_at ?? null)
      result[outcome]++
    } catch (err) {
      result.errors.push(`${id}: ${err instanceof Error ? err.message : String(err)}`)
      result.more = true
      break
    }
  }
  return result
}

/** Mirror every routine (and its folder's name). Routines have no change
 *  feed, so this reads them all — a handful — and marks the ones Hevy no
 *  longer returns as deleted. Their exercises are mapped too, so the
 *  mapping is ready before a routine is first logged. */
export async function syncRoutines(integ: HevyIntegration): Promise<number> {
  const userId = integ.user_id
  const apiKey = integ.access_token!
  const [folders, routines] = await Promise.all([
    hevyAll<{ id: number; title: string }>('/v1/routine_folders', 'routine_folders', apiKey),
    hevyAll<HevyWorkout & { folder_id?: number | null }>('/v1/routines', 'routines', apiKey),
  ])
  const folderTitle = new Map(folders.map(f => [f.id, f.title]))
  const now = new Date().toISOString()
  if (routines.length > 0) {
    const rows = routines.map(r => ({
      id: r.id,
      user_id: userId,
      title: r.title ?? null,
      folder_id: r.folder_id ?? null,
      folder_title: r.folder_id != null ? folderTitle.get(r.folder_id) ?? null : null,
      hevy_created_at: r.created_at ?? null,
      hevy_updated_at: r.updated_at ?? null,
      deleted_at: null,
      raw: r,
      synced_at: now,
    }))
    const up = await rest('hevy_routines?on_conflict=id', 'POST', rows, { Prefer: 'resolution=merge-duplicates,return=minimal' })
    if (!ok(up.status)) throw new Error(`hevy_routines upsert ${up.status}: ${short(up.data)}`)
  }
  const keep = routines.map(r => `"${r.id.replace(/"/g, '')}"`).join(',')
  const gone = await rest(
    `hevy_routines?user_id=eq.${userId}&deleted_at=is.null${keep ? `&id=not.in.(${encodeURIComponent(keep)})` : ''}`,
    'PATCH', { deleted_at: now }, { Prefer: 'return=minimal' })
  if (!ok(gone.status)) throw new Error(`hevy_routines prune ${gone.status}: ${short(gone.data)}`)
  await resolveTemplates(userId, apiKey, templateIdsOf(routines), routines)
  return routines.length
}

/** Mirror every body measurement entry; drop the ones Hevy no longer has. */
export async function syncBodyMeasurements(integ: HevyIntegration): Promise<number> {
  const userId = integ.user_id
  const list = await hevyAll<Record<string, unknown>>('/v1/body_measurements', 'body_measurements', integ.access_token!)
  const rows = list.map(m => bodyMeasurementRow(userId, m)).filter((r): r is Record<string, unknown> => !!r)
  if (rows.length > 0) {
    const up = await rest('hevy_body_measurements?on_conflict=user_id,date', 'POST', rows, { Prefer: 'resolution=merge-duplicates,return=minimal' })
    if (!ok(up.status)) throw new Error(`hevy_body_measurements upsert ${up.status}: ${short(up.data)}`)
  }
  const keep = rows.map(r => r.date as string).join(',')
  const gone = await rest(
    `hevy_body_measurements?user_id=eq.${userId}${keep ? `&date=not.in.(${keep})` : ''}`,
    'DELETE', undefined, { Prefer: 'return=minimal' })
  if (!ok(gone.status)) throw new Error(`hevy_body_measurements prune ${gone.status}: ${short(gone.data)}`)
  return rows.length
}

// ── The whole exercise library ───────────────────────────────────────────────

export interface CatalogResult {
  templates: number
  created: number
  updated: number
}

/** Hevy's exercise list allows 100 per page (workouts and routines: 10). */
const TEMPLATE_PAGE_SIZE = 100
const CATALOG_CHUNK = 200
/** Hevy adds exercises now and then; the daily cron refreshes the list weekly. */
const CATALOG_MAX_AGE_MS = 7 * 86_400_000

/** True when the user's copy of Hevy's library is missing (fewer than 100
 *  templates stored — only the ones their workouts used) or a week old. */
export async function catalogDue(userId: string): Promise<boolean> {
  const res = await rest(
    `hevy_exercise_templates?select=synced_at&user_id=eq.${userId}&order=synced_at.asc&limit=100`, 'GET')
  if (!ok(res.status)) throw new Error(`templates read ${res.status}: ${short(res.data)}`)
  const rows = res.data as Array<{ synced_at: string }>
  if (rows.length < 100) return true
  return Date.now() - Date.parse(rows[0].synced_at) > CATALOG_MAX_AGE_MS
}

/**
 * Import Hevy's whole exercise library: every built-in exercise joins the
 * shared library (with its muscles and equipment), the user's custom Hevy
 * exercises become theirs, and each template is mapped so a later workout
 * import never fetches it again. See planCatalog for what an existing row
 * takes from Hevy. Re-running is harmless.
 */
export async function syncCatalog(integ: HevyIntegration): Promise<CatalogResult> {
  const userId = integ.user_id
  const templates = await hevyAll<HevyTemplate>(
    '/v1/exercise_templates', 'exercise_templates', integ.access_token!, '', TEMPLATE_PAGE_SIZE)
  if (templates.length === 0) return { templates: 0, created: 0, updated: 0 }

  const [libRes, idsRes, mapRes] = await Promise.all([
    rest('exercises?select=id,name,aliases,muscle_group,is_custom,created_by,primary_muscle,secondary_muscles,'
      + `equipment,exercise_type,metadata&deleted_at=is.null&or=(is_custom.eq.false,created_by.eq.${userId})`, 'GET'),
    rest('exercises?select=id', 'GET'),
    rest(`hevy_exercise_templates?select=id,exercise_id&user_id=eq.${userId}&exercise_id=not.is.null`, 'GET'),
  ])
  for (const [name, r] of [['exercises', libRes], ['exercise ids', idsRes], ['templates', mapRes]] as const) {
    if (!ok(r.status)) throw new Error(`${name} read ${r.status}: ${short(r.data)}`)
  }
  const mapped = new Map((mapRes.data as Array<{ id: string; exercise_id: string }>).map(r => [r.id, r.exercise_id]))
  const taken = new Set((idsRes.data as Array<{ id: string }>).map(r => r.id))
  const plan = planCatalog(templates, libRes.data as CatalogExercise[], mapped, userId, taken)

  const chunks = <T>(xs: T[]) => Array.from({ length: Math.ceil(xs.length / CATALOG_CHUNK) },
    (_, i) => xs.slice(i * CATALOG_CHUNK, (i + 1) * CATALOG_CHUNK))

  // New rows: a plain insert, so an id clash fails loudly instead of merging
  // into another exercise (planCatalog already steered around every id).
  for (const batch of chunks(plan.inserts)) {
    const r = await rest('exercises', 'POST', batch, { Prefer: 'return=minimal' })
    if (!ok(r.status)) throw new Error(`exercises insert ${r.status}: ${short(r.data)}`)
  }
  for (const batch of chunks(plan.updates)) {
    const r = await rest('exercises?on_conflict=id', 'POST', batch, { Prefer: 'resolution=merge-duplicates,return=minimal' })
    if (!ok(r.status)) throw new Error(`exercises update ${r.status}: ${short(r.data)}`)
  }

  const byId = new Map(templates.map(t => [t.id, t]))
  const now = new Date().toISOString()
  const mappingRows = plan.mappings.map(({ templateId, exerciseId }) => {
    const t = byId.get(templateId)!
    return {
      user_id: userId,
      id: templateId,
      title: t.title,
      type: t.type ?? null,
      primary_muscle_group: t.primary_muscle_group ?? null,
      secondary_muscle_groups: t.secondary_muscle_groups ?? [],
      equipment: t.equipment ?? null,
      is_custom: t.is_custom ?? false,
      exercise_id: exerciseId,
      raw: t,
      synced_at: now,
    }
  })
  for (const batch of chunks(mappingRows)) {
    const r = await rest('hevy_exercise_templates?on_conflict=user_id,id', 'POST', batch,
      { Prefer: 'resolution=merge-duplicates,return=minimal' })
    if (!ok(r.status)) throw new Error(`templates upsert ${r.status}: ${short(r.data)}`)
  }
  return { templates: templates.length, created: plan.inserts.length, updated: plan.updates.length }
}
