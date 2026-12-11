// Shared Strava ingest machinery — used by every delivery path:
//
//   strava-webhook   push. Strava POSTs seconds after an activity is saved.
//   sync-strava      pull. Three callers, one code path:
//                      - the app on open (trailing APP_SYNC_DAYS)
//                      - the nightly cron reconciler (trailing RECONCILE_DAYS)
//                      - an explicit backfill ({ after }) from the connect screen
//
// Keeping the pull is not optional. Strava has been seen reporting a webhook
// healthy (GET /push_subscriptions) while silently not POSTing for weeks. A
// webhook cannot observe its own silence; the reconciler logs
// reconciler_filled_gap whenever it inserts something push should have
// delivered, which is the alarm for that.
//
// Talks to PostgREST directly (no supabase-js), the convention the ingest
// functions settled on — it keeps `deno check` runnable without npm, and
// _shared/workoutLink + _shared/hrZones already take this `rest` shape.

import {
  ALL_STREAMS,
  STRAVA_API,
  STRAVA_TOKEN_URL,
  buildActivityFields,
  buildStreamRows,
  computeStravaZones,
  isExcludedSport,
  parseStravaJson,
  pickAdoptCandidate,
  resolveActivityType,
  sportTypeOf,
  stravaActivityUuid,
  stravaIdOf,
  ADOPT_QUERY_WINDOW_S,
  ADOPTABLE_PROVIDERS,
  WEBHOOK_DELIVERY_KINDS,
  WEBHOOK_LIVENESS_DAYS,
  WEBHOOK_RETRY_DAYS,
  WEBHOOK_RETRY_MAX_PER_RUN,
  pendingWebhookRetries,
  planStravaDelete,
  webhookSilentGap,
  type AdoptCandidate,
  type DeleteContext,
  type LivenessEvent,
  type RetryEvent,
  type StravaActivityRaw,
  type StravaStreams,
} from './strava.ts'
import { getUserMaxHR, type ZoneBoundary } from './hrZones.ts'
import { SOURCE_DELETED_KEY, type DeleteSource } from './sourceDelete.ts'
import { findOrCreateWorkout } from './workoutLink.ts'
import { keyHeaders, serviceKey } from './keys.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = serviceKey()

export async function rest(
  path: string,
  method: string,
  body?: unknown,
  extraHeaders: Record<string, string> = {},
): Promise<{ status: number; data: unknown }> {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    method,
    headers: {
      ...keyHeaders(SERVICE_KEY),
      'Content-Type': 'application/json',
      ...extraHeaders,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let data: unknown = null
  try { data = text ? JSON.parse(text) : null } catch { data = text }
  return { status: res.status, data }
}

const ok = (status: number) => status >= 200 && status < 300

/** Best-effort observability row. Free-tier log retention rolls off within
 *  hours; integration_events is the only durable record of what happened. */
export async function logEvent(userId: string | null, kind: string, payload: unknown) {
  try {
    await rest('integration_events', 'POST', {
      provider: 'strava', kind, user_id: userId, payload,
    }, { Prefer: 'return=minimal' })
  } catch { /* logging must never fail an ingest */ }
}

/** Constant-time compare for shared secrets. */
export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  const enc = new TextEncoder()
  const bufA = enc.encode(a)
  const bufB = enc.encode(b)
  let mismatch = 0
  for (let i = 0; i < bufA.length; i++) mismatch |= bufA[i] ^ bufB[i]
  return mismatch === 0
}

// ── Integration rows ─────────────────────────────────────────────────────────

export interface Integration {
  user_id: string
  access_token: string | null
  refresh_token: string | null
  expires_at: string | null
  athlete_id: string | null
}

const INTEGRATION_COLUMNS = 'user_id,access_token,refresh_token,expires_at,athlete_id'

async function integrationsWhere(filter: string): Promise<Integration[]> {
  const res = await rest(`user_integrations?select=${INTEGRATION_COLUMNS}&service=eq.strava${filter}`, 'GET')
  return Array.isArray(res.data) ? res.data as Integration[] : []
}

export async function getIntegration(userId: string): Promise<Integration | null> {
  return (await integrationsWhere(`&user_id=eq.${userId}&limit=1`))[0] ?? null
}

/** Webhook events identify the athlete, not our user. */
export async function getIntegrationByAthlete(athleteId: string): Promise<Integration | null> {
  return (await integrationsWhere(`&athlete_id=eq.${encodeURIComponent(athleteId)}&limit=1`))[0] ?? null
}

export async function listIntegrations(): Promise<Integration[]> {
  return await integrationsWhere('')
}

export async function deleteIntegration(userId: string): Promise<void> {
  await rest(`user_integrations?user_id=eq.${userId}&service=eq.strava`, 'DELETE', undefined, { Prefer: 'return=minimal' })
}

// ── Errors ───────────────────────────────────────────────────────────────────

/** Strava's limits are per application: 100 read requests / 15 min and
 *  1,000 / day by default. Hitting one is expected during a backfill — the
 *  caller stops, reports progress, and resumes later. */
export class StravaRateLimited extends Error {
  constructor() { super('rate_limited') }
}

/** The grant is gone (athlete revoked access, or the refresh token is dead).
 *  Needs a reconnect, not a retry. */
export class StravaAuthRevoked extends Error {
  constructor(detail: string) { super(`auth_revoked: ${detail}`) }
}

// ── OAuth ────────────────────────────────────────────────────────────────────

async function exchangeRefreshToken(refreshToken: string): Promise<Response> {
  return await fetch(STRAVA_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id:     Deno.env.get('STRAVA_CLIENT_ID'),
      client_secret: Deno.env.get('STRAVA_CLIENT_SECRET'),
      grant_type:    'refresh_token',
      refresh_token: refreshToken,
    }),
  })
}

/**
 * A valid access token, refreshing when within five minutes of expiry.
 *
 * Strava ROTATES the refresh token on use. When the webhook and the app-open
 * sync refresh concurrently, the loser presents an already-spent token and
 * gets a 400. Before declaring the grant dead, re-read the row: the winner has
 * just stored a fresh pair (the fix from commit a0b2148, carried over).
 */
export async function getAccessToken(integ: Integration): Promise<string> {
  const skewMs = 5 * 60 * 1000
  if (integ.access_token && integ.expires_at &&
      new Date(integ.expires_at).getTime() - Date.now() > skewMs) {
    return integ.access_token
  }
  if (!integ.refresh_token) throw new StravaAuthRevoked('no_refresh_token')

  const res = await exchangeRefreshToken(integ.refresh_token)
  if (!res.ok) {
    const latest = await getIntegration(integ.user_id)
    if (latest?.access_token && latest.expires_at && new Date(latest.expires_at).getTime() > Date.now()) {
      Object.assign(integ, latest)
      return latest.access_token
    }
    if (res.status === 400 || res.status === 401) throw new StravaAuthRevoked(`refresh_${res.status}`)
    throw new Error(`token_refresh_failed: ${res.status}`)
  }

  const t = await res.json()
  const expiresAt = new Date(Number(t.expires_at) * 1000).toISOString()
  await rest(`user_integrations?user_id=eq.${integ.user_id}&service=eq.strava`, 'PATCH', {
    access_token:  t.access_token,
    refresh_token: t.refresh_token,
    expires_at:    expiresAt,
    updated_at:    new Date().toISOString(),
  }, { Prefer: 'return=minimal' })
  // Keep the caller's object current — a backfill ingests many activities with
  // the same Integration and must not refresh (and rotate) once per activity.
  integ.access_token = t.access_token
  integ.refresh_token = t.refresh_token
  integ.expires_at = expiresAt
  return t.access_token
}

// ── Strava API ───────────────────────────────────────────────────────────────

async function stravaGet(path: string, accessToken: string): Promise<Response> {
  const res = await fetch(`${STRAVA_API}${path}`, { headers: { Authorization: `Bearer ${accessToken}` } })
  if (res.status === 429) throw new StravaRateLimited()
  if (res.status === 401) throw new StravaAuthRevoked(`api_401 ${path.split('?')[0]}`)
  return res
}

/** A Strava response body, big ids intact (see parseStravaJson). */
async function stravaJson(res: Response): Promise<unknown> {
  return parseStravaJson(await res.text())
}

/** One page of the athlete's activities after `afterEpoch`. With `after`,
 *  Strava returns them oldest-first, which is the order a resumable backfill
 *  wants: each run picks up where the last one stopped. */
async function listActivities(accessToken: string, afterEpoch: number, page: number): Promise<StravaActivityRaw[]> {
  const res = await stravaGet(`/athlete/activities?after=${afterEpoch}&per_page=100&page=${page}`, accessToken)
  if (!res.ok) throw new Error(`strava_list_${res.status}`)
  const body = await stravaJson(res)
  return Array.isArray(body) ? body as StravaActivityRaw[] : []
}

// ── Ingest one activity ──────────────────────────────────────────────────────

export type IngestOutcome = 'inserted' | 'updated' | 'adopted' | 'excluded' | 'unchanged' | 'not_found'

interface Ctx {
  maxHR: number
  zoneOverrides: ZoneBoundary[] | null
}

async function loadCtx(userId: string): Promise<Ctx> {
  return await getUserMaxHR(rest, userId)
}

interface ExistingRow {
  id: string
  workout_id: string | null
  external_ids: Record<string, unknown> | null
}

async function findOwnRow(userId: string, stravaId: string): Promise<ExistingRow | null> {
  const res = await rest(
    `activities?select=id,workout_id,external_ids&user_id=eq.${userId}&provider=eq.strava` +
    `&external_ids->>strava=eq.${encodeURIComponent(stravaId)}&limit=1`,
    'GET',
  )
  return Array.isArray(res.data) && res.data.length > 0 ? (res.data as ExistingRow[])[0] : null
}

async function findAdoptCandidates(userId: string, startIso: string): Promise<Array<AdoptCandidate & { external_ids: Record<string, unknown> | null }>> {
  const startMs = new Date(startIso).getTime()
  if (!Number.isFinite(startMs)) return []
  const lo = new Date(startMs - ADOPT_QUERY_WINDOW_S * 1000).toISOString()
  const hi = new Date(startMs + ADOPT_QUERY_WINDOW_S * 1000).toISOString()
  const res = await rest(
    `activities?select=id,provider,activity_type_id,started_at,ended_at,workout_id,external_ids,metadata,deleted_at&user_id=eq.${userId}` +
    `&provider=in.(${ADOPTABLE_PROVIDERS.join(',')})&started_at=gte.${encodeURIComponent(lo)}&started_at=lte.${encodeURIComponent(hi)}`,
    'GET',
  )
  return Array.isArray(res.data) ? res.data as Array<AdoptCandidate & { external_ids: Record<string, unknown> | null }> : []
}

async function writeStreams(activityId: string, userId: string, streams: StravaStreams | null): Promise<string | null> {
  const rows = buildStreamRows(activityId, userId, streams)
  if (rows.length === 0) return null
  const res = await rest('activity_streams?on_conflict=activity_id,channel', 'POST', rows, {
    Prefer: 'resolution=merge-duplicates,return=minimal',
  })
  // Streams are a bonus (charts, GPS); never fail the activity over them.
  return ok(res.status) ? null : `streams ${res.status}: ${JSON.stringify(res.data).slice(0, 200)}`
}

/**
 * Fetch one activity (detail + streams) and store it.
 *
 * `force` re-fetches an activity already stored — the webhook's `update`
 * events (renamed, re-typed). Without it, a stored activity is skipped before
 * any Strava call, which is what keeps the reconciler and app-open sync cheap.
 */
export async function ingestActivity(
  integ: Integration,
  stravaId: string,
  opts: { force?: boolean; ctx?: Ctx; errors?: string[] } = {},
): Promise<IngestOutcome> {
  const userId = integ.user_id
  const own = await findOwnRow(userId, stravaId)
  if (own && !opts.force) return 'unchanged'

  const token = await getAccessToken(integ)
  const [detailRes, streamsRes] = await Promise.all([
    stravaGet(`/activities/${stravaId}`, token),
    stravaGet(`/activities/${stravaId}/streams?keys=${ALL_STREAMS}&key_by_type=true`, token),
  ])
  // 404: deleted on Strava, or made private to an app without read_all.
  if (detailRes.status === 404) return 'not_found'
  if (!detailRes.ok) throw new Error(`strava_detail_${detailRes.status}`)
  const a = await stravaJson(detailRes) as StravaActivityRaw
  const streams = streamsRes.ok ? await streamsRes.json() as StravaStreams : null

  if (isExcludedSport(sportTypeOf(a))) return 'excluded'
  if (!a.start_date) throw new Error(`no_start_date ${stravaId}`)

  const ctx = opts.ctx ?? await loadCtx(userId)
  const fields = buildActivityFields(a)
  const zones = computeStravaZones(streams, a.start_date, ctx.maxHR, ctx.zoneOverrides)
  // Only ever SET zones. An adopted Apple Health row may already carry zones
  // computed from its own samples; an HR-less Strava copy must not erase them.
  if (zones) {
    fields.hr_zones = zones
    fields.hr_zones_max_hr_snapshot = Math.round(ctx.maxHR)
  }
  const activityTypeId = resolveActivityType(sportTypeOf(a))
  const localDate = String(fields.local_date)
  const endedAt = String(fields.ended_at ?? a.start_date)

  let activityId: string
  let outcome: IngestOutcome

  if (own) {
    // Update. workout_id is left alone: a null there means the user unlinked
    // it on purpose, and Strava-side edits must not re-attach or move it.
    activityId = own.id
    const res = await rest(`activities?id=eq.${own.id}`, 'PATCH', fields, { Prefer: 'return=minimal' })
    if (!ok(res.status)) throw new Error(`update ${stravaId}: ${res.status} ${JSON.stringify(res.data).slice(0, 200)}`)
    outcome = 'updated'
    // An `imported` workout exists only for this activity (findOrCreateWorkout
    // step 2), so it follows the activity's type and day — otherwise a ride
    // first saved as a generic "Workout" stays a strength session. The
    // source filter leaves a planned workout (the user's plan) untouched.
    if (own.workout_id) {
      const wRes = await rest(`workouts?id=eq.${own.workout_id}&source=eq.imported`, 'PATCH', {
        planned_type: activityTypeId,
        local_date: localDate,
        started_at: a.start_date,
        ended_at: endedAt,
        updated_at: new Date().toISOString(),
      }, { Prefer: 'return=minimal' })
      if (!ok(wRes.status)) opts.errors?.push(`${stravaId} workout ${wRes.status}: ${JSON.stringify(wRes.data).slice(0, 200)}`)
    }
  } else {
    const candidate = pickAdoptCandidate(await findAdoptCandidates(userId, a.start_date), a.start_date, activityTypeId, endedAt)
    if (candidate) {
      // Same session, already stored by a retired provider. Take it over in
      // place — see pickAdoptCandidate. The old external id is kept alongside
      // Strava's so the row's provenance stays auditable.
      // A soft-deleted row keeps its deleted_at (PATCH never touches it) and
      // gets no workout created for it — the user removed that session.
      activityId = candidate.id
      const prior = (candidate as { external_ids?: Record<string, unknown> | null }).external_ids ?? {}
      const workoutId = candidate.workout_id ?? (candidate.deleted_at
        ? null
        : await findOrCreateWorkout(rest, userId, localDate, activityTypeId, a.start_date, endedAt))
      const res = await rest(`activities?id=eq.${candidate.id}`, 'PATCH', {
        ...fields,
        workout_id: workoutId,
        external_ids: { ...prior, strava: stravaId },
      }, { Prefer: 'return=minimal' })
      if (!ok(res.status)) throw new Error(`adopt ${stravaId}: ${res.status} ${JSON.stringify(res.data).slice(0, 200)}`)
      outcome = 'adopted'
      // A Whoop row is matched by overlap whatever its type (Whoop's generic
      // "Activity" is 'other'), so an imported workout made for it follows
      // Strava's type and times, as on the update path above. A planned
      // workout is the user's and is left alone.
      if (candidate.provider === 'whoop' && candidate.workout_id) {
        await rest(`workouts?id=eq.${candidate.workout_id}&source=eq.imported`, 'PATCH', {
          planned_type: activityTypeId,
          local_date: localDate,
          started_at: a.start_date,
          ended_at: endedAt,
          updated_at: new Date().toISOString(),
        }, { Prefer: 'return=minimal' })
      }
    } else {
      activityId = await stravaActivityUuid(stravaId)
      const workoutId = await findOrCreateWorkout(rest, userId, localDate, activityTypeId, a.start_date, endedAt)
      // Upsert on the deterministic id: if the webhook and a sync race on the
      // same new activity, the second write merges instead of failing on the
      // strava-id unique index.
      const res = await rest('activities?on_conflict=id', 'POST', {
        ...fields,
        id: activityId,
        user_id: userId,
        workout_id: workoutId,
        external_ids: { strava: stravaId },
      }, { Prefer: 'resolution=merge-duplicates,return=minimal' })
      if (!ok(res.status)) throw new Error(`insert ${stravaId}: ${res.status} ${JSON.stringify(res.data).slice(0, 200)}`)
      outcome = 'inserted'
    }
  }

  const streamErr = await writeStreams(activityId, userId, streams)
  if (streamErr) opts.errors?.push(`${stravaId} ${streamErr}`)
  return outcome
}

// ── Sync a window ────────────────────────────────────────────────────────────

export interface SyncResult {
  user_id: string
  listed: number
  inserted: number
  adopted: number
  updated: number
  excluded: number
  unchanged: number
  not_found: number
  /** True when the run stopped early (per-run cap, wall clock, or rate limit)
   *  with activities still unfetched. Re-running continues where it stopped:
   *  stored activities are skipped before any Strava call. */
  more: boolean
  rate_limited: boolean
  /** start_date of the newest activity handled — progress for a backfill UI. */
  through: string | null
  errors: string[]
}

/** Per-run ceiling on activities that need fetching. Each costs two Strava
 *  calls (detail + streams), so 30 stays well inside the 100-per-15-min read
 *  limit and the edge function's wall clock. */
const MAX_FETCHES_PER_RUN = 30
const WALL_CLOCK_BUDGET_MS = 110_000

export async function syncWindow(integ: Integration, afterEpoch: number): Promise<SyncResult> {
  const started = Date.now()
  const r: SyncResult = {
    user_id: integ.user_id, listed: 0, inserted: 0, adopted: 0, updated: 0, excluded: 0,
    unchanged: 0, not_found: 0, more: false, rate_limited: false, through: null, errors: [],
  }

  const token = await getAccessToken(integ)
  const ctx = await loadCtx(integ.user_id)

  // Everything already stored in the window, in one query, so the common case
  // (nothing new) costs a single Strava list call and no per-activity lookups.
  const storedRes = await rest(
    `activities?select=external_ids&user_id=eq.${integ.user_id}&provider=eq.strava` +
    `&started_at=gte.${encodeURIComponent(new Date((afterEpoch - 86400) * 1000).toISOString())}`,
    'GET',
  )
  const stored = new Set(
    (Array.isArray(storedRes.data) ? storedRes.data as Array<{ external_ids: Record<string, unknown> | null }> : [])
      .map(row => String(row.external_ids?.strava ?? '')).filter(Boolean),
  )

  let fetches = 0
  try {
    for (let page = 1; page <= 20; page++) {
      const list = await listActivities(token, afterEpoch, page)
      r.listed += list.length
      for (const s of list) {
        const id = stravaIdOf(s)
        if (!id) { r.errors.push(`bad id ${String(s.id).slice(0, 40)}`); continue }
        if (stored.has(id)) { r.unchanged++; r.through = s.start_date ?? r.through; continue }
        // Walks are dropped from the summary alone — no detail call spent.
        if (isExcludedSport(sportTypeOf(s))) { r.excluded++; r.through = s.start_date ?? r.through; continue }
        if (fetches >= MAX_FETCHES_PER_RUN || Date.now() - started > WALL_CLOCK_BUDGET_MS) {
          r.more = true
          return r
        }
        fetches++
        try {
          const outcome = await ingestActivity(integ, id, { ctx, errors: r.errors })
          r[outcome]++
          r.through = s.start_date ?? r.through
        } catch (e) {
          if (e instanceof StravaRateLimited || e instanceof StravaAuthRevoked) throw e
          r.errors.push(`${id}: ${String(e instanceof Error ? e.message : e).slice(0, 200)}`)
        }
      }
      if (list.length < 100) break
    }
  } catch (e) {
    if (e instanceof StravaRateLimited) {
      r.rate_limited = true
      r.more = true
      return r
    }
    throw e
  }
  return r
}

// ── Following a Strava-side delete ───────────────────────────────────────────

export type DeleteOutcome = 'deleted' | 'kept' | 'not_stored' | 'already_deleted'

export interface DeleteResult {
  outcome: DeleteOutcome
  /** 'deleted' only: the activity's imported workout went with it. */
  deleted_workout?: boolean
  /** 'kept' only: what hangs off the activity — see planStravaDelete. */
  kept_because?: string[]
}

/** 1 if the query matches any row, else 0. A failed read THROWS: reading
 *  "nothing attached" off an error would delete what it should have kept. */
async function anyRow(path: string): Promise<number> {
  const res = await rest(`${path}&limit=1`, 'GET')
  if (!ok(res.status) || !Array.isArray(res.data)) {
    throw new Error(`delete check ${path.split('?')[0]}: ${res.status}`)
  }
  return res.data.length > 0 ? 1 : 0
}

/** The stored activity a source app says it deleted. */
export interface DeleteTarget {
  id: string
  workout_id: string | null
  external_ids: Record<string, unknown> | null
  metadata: Record<string, unknown> | null
}

/** Everything that hangs off `act` — planSourceDelete's input — and the id of
 *  its live workout. A failed read throws (anyRow). */
export async function readDeleteContext(act: DeleteTarget): Promise<{ context: DeleteContext; workoutId: string | null }> {
  type WorkoutRow = NonNullable<DeleteContext['workout']> & { id: string }
  let workout: WorkoutRow | null = null
  if (act.workout_id) {
    const wRes = await rest(
      `workouts?select=id,source,rpe,notes,metadata,fitness_plan_id,program_id,parent_workout_id` +
      `&id=eq.${act.workout_id}&deleted_at=is.null`,
      'GET',
    )
    if (!ok(wRes.status) || !Array.isArray(wRes.data)) throw new Error(`delete workout lookup ${act.id}: ${wRes.status}`)
    workout = (wRes.data as WorkoutRow[])[0] ?? null
  }
  const wid = workout?.id ?? null

  const [activityTags, activityNotes, workoutSets, workoutTags, workoutNotes, otherActivities] = await Promise.all([
    anyRow(`tags?select=id&entity_id=eq.${act.id}`),
    anyRow(`notes?select=id&entity_id=eq.${act.id}&deleted_at=is.null`),
    wid ? anyRow(`workout_sets?select=id&workout_id=eq.${wid}`) : 0,
    wid ? anyRow(`tags?select=id&entity_id=eq.${wid}`) : 0,
    wid ? anyRow(`notes?select=id&entity_id=eq.${wid}&deleted_at=is.null`) : 0,
    wid ? anyRow(`activities?select=id&workout_id=eq.${wid}&deleted_at=is.null&id=neq.${act.id}`) : 0,
  ])
  return {
    context: {
      activity: { external_ids: act.external_ids, metadata: act.metadata },
      activityTags, activityNotes, workout, workoutSets, workoutTags, workoutNotes, otherActivities,
    },
    workoutId: wid,
  }
}

/**
 * Soft-delete an activity its source app deleted, marked with the source
 * (sourceDelete.ts deletedAtSource) so another device's recording of the
 * session isn't hidden under it; and its workout when the plan says so,
 * never a planned one.
 */
export async function softDeleteFromSource(
  act: DeleteTarget, source: DeleteSource, workoutId: string | null, deleteWorkout: boolean,
): Promise<void> {
  const now = new Date().toISOString()
  const aRes = await rest(`activities?id=eq.${act.id}&deleted_at=is.null`, 'PATCH', {
    deleted_at: now, updated_at: now,
    metadata: { ...(act.metadata ?? {}), [SOURCE_DELETED_KEY]: source },
  }, { Prefer: 'return=minimal' })
  if (!ok(aRes.status)) throw new Error(`delete ${act.id}: ${aRes.status} ${JSON.stringify(aRes.data).slice(0, 200)}`)
  if (deleteWorkout && workoutId) {
    // source filter again: never a planned workout, whatever was read before.
    const wDel = await rest(`workouts?id=eq.${workoutId}&source=eq.imported&deleted_at=is.null`, 'PATCH',
      { deleted_at: now, updated_at: now }, { Prefer: 'return=minimal' })
    if (!ok(wDel.status)) throw new Error(`delete workout ${workoutId}: ${wDel.status} ${JSON.stringify(wDel.data).slice(0, 200)}`)
  }
}

/**
 * Strava says this activity was deleted. Soft-delete the stored copy — and
 * its imported workout — when nothing else hangs off it; otherwise keep both
 * and say why. The rules are planStravaDelete's. Idempotent: Strava has sent
 * two delete events for one activity, and the second finds it already deleted.
 */
export async function followStravaDelete(userId: string, stravaId: string): Promise<DeleteResult> {
  const res = await rest(
    `activities?select=id,workout_id,external_ids,metadata,deleted_at&user_id=eq.${userId}&provider=eq.strava` +
    `&external_ids->>strava=eq.${encodeURIComponent(stravaId)}&limit=1`,
    'GET',
  )
  if (!ok(res.status) || !Array.isArray(res.data)) throw new Error(`delete lookup ${stravaId}: ${res.status}`)
  const act = (res.data as Array<DeleteTarget & { deleted_at: string | null }>)[0]
  if (!act) return { outcome: 'not_stored' }
  if (act.deleted_at) return { outcome: 'already_deleted' }

  const { context, workoutId } = await readDeleteContext(act)
  const plan = planStravaDelete(context)
  if (plan.action === 'keep') return { outcome: 'kept', kept_because: plan.reasons }
  await softDeleteFromSource(act, 'strava', workoutId, plan.deleteWorkout)
  return { outcome: 'deleted', deleted_workout: plan.deleteWorkout }
}

// ── Retrying failed webhook deliveries ───────────────────────────────────────

export interface RetrySummary {
  retried: number
  fixed: number
  failed: number
  /** Stopped early (per-run cap or rate limit); the next run continues. */
  more: boolean
}

/**
 * Re-ingest every activity whose webhook delivery failed in the last
 * WEBHOOK_RETRY_DAYS and is still unresolved (see pendingWebhookRetries).
 * Forced, because a failed update leaves a stale copy that the pull would
 * skip as already stored. Each attempt is logged as webhook_retried —
 * `{ object_id, outcome }` or `{ object_id, error }` — and a success is what
 * stops the next run retrying it. Deliberately not a WEBHOOK_DELIVERY_KIND:
 * a retry is a pull and proves nothing about push.
 */
export async function retryFailedWebhooks(integ: Integration): Promise<RetrySummary> {
  const s: RetrySummary = { retried: 0, fixed: 0, failed: 0, more: false }
  const since = new Date(Date.now() - WEBHOOK_RETRY_DAYS * 86400_000).toISOString()
  const res = await rest(
    `integration_events?select=kind,payload&provider=eq.strava&user_id=eq.${integ.user_id}` +
    `&kind=in.(webhook_error,webhook_processed,webhook_retried)&created_at=gte.${encodeURIComponent(since)}` +
    `&order=created_at.asc&limit=1000`,
    'GET',
  )
  if (!ok(res.status) || !Array.isArray(res.data)) return s
  const pending = pendingWebhookRetries(res.data as RetryEvent[])
  if (pending.length === 0) return s

  const ctx = await loadCtx(integ.user_id)
  for (const objectId of pending) {
    if (s.retried >= WEBHOOK_RETRY_MAX_PER_RUN) { s.more = true; break }
    s.retried++
    const errors: string[] = []
    try {
      const outcome = await ingestActivity(integ, objectId, { force: true, ctx, errors })
      // 404 = deleted on Strava (the app holds activity:read_all, so not a
      // privacy change). This is also how a failed DELETE delivery gets
      // retried: the re-fetch finds it gone, and the delete is followed here.
      const deleted = outcome === 'not_found' ? await followStravaDelete(integ.user_id, objectId) : null
      s.fixed++
      await logEvent(integ.user_id, 'webhook_retried', {
        object_id: objectId, outcome, errors: errors.slice(0, 5),
        ...(deleted ? { delete: deleted.outcome, deleted_workout: deleted.deleted_workout, kept_because: deleted.kept_because } : {}),
      })
    } catch (e) {
      if (e instanceof StravaAuthRevoked) throw e
      if (e instanceof StravaRateLimited) { s.retried--; s.more = true; break }
      s.failed++
      await logEvent(integ.user_id, 'webhook_retried', {
        object_id: objectId, error: String(e instanceof Error ? e.message : e).slice(0, 300),
      })
    }
  }
  return s
}

// ── Webhook liveness ─────────────────────────────────────────────────────────

/** Activities a routine pull stored over the last WEBHOOK_LIVENESS_DAYS while
 *  the webhook delivered nothing — see webhookSilentGap. Returns 0 when the
 *  events can't be read: an alarm must not fire on missing evidence. */
export async function countWebhookSilentGap(userId: string): Promise<number> {
  const since = new Date(Date.now() - WEBHOOK_LIVENESS_DAYS * 86400_000).toISOString()
  const kinds = ['sync_ok', 'sync_partial', ...WEBHOOK_DELIVERY_KINDS].join(',')
  const res = await rest(
    `integration_events?select=kind,payload&provider=eq.strava&user_id=eq.${userId}` +
    `&kind=in.(${kinds})&created_at=gte.${encodeURIComponent(since)}&limit=1000`,
    'GET',
  )
  if (!ok(res.status) || !Array.isArray(res.data)) return 0
  return webhookSilentGap(res.data as LivenessEvent[])
}

// ── Push subscription ────────────────────────────────────────────────────────

/** Is our webhook still registered with Strava? The phantom-subscription
 *  failure made this check necessary; it is NOT sufficient on its own (the
 *  subscription looked healthy throughout that outage), which is why the
 *  reconciler exists too. Returns null when it cannot tell. */
export async function checkPushSubscription(): Promise<{ present: boolean | null; detail?: unknown }> {
  const clientId = Deno.env.get('STRAVA_CLIENT_ID') ?? ''
  const clientSecret = Deno.env.get('STRAVA_CLIENT_SECRET') ?? ''
  if (!clientId || !clientSecret) return { present: null, detail: 'client credentials not set' }
  const res = await fetch(
    `${STRAVA_API}/push_subscriptions?client_id=${encodeURIComponent(clientId)}&client_secret=${encodeURIComponent(clientSecret)}`,
  )
  if (!res.ok) return { present: null, detail: `status ${res.status}` }
  const subs = await res.json() as Array<{ id: number; callback_url: string }>
  const host = SUPABASE_URL.replace(/^https?:\/\//, '')
  return {
    present: subs.some(s => s.callback_url.includes(host) && s.callback_url.includes('/strava-webhook')),
    // callback_url carries the path secret; log only the ids.
    detail: subs.map(s => s.id),
  }
}
