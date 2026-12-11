// Whoop ingest — the I/O half (pure pieces in ./whoop.ts). Used by `whoop`
// (connect / status / disconnect), sync-whoop (cron + app open) and
// whoop-webhook (push).
//
// Talks to PostgREST through stravaIngest's `rest` (service role), the
// convention every ingest uses: it keeps `deno check` free of npm, and
// _shared/workoutLink takes that shape.
//
// Tokens live in user_integrations (service 'whoop'; athlete_id = Whoop's
// user id, which webhooks identify the user by). The browser can't read the
// token columns (column grants, 20260926020000).
//
// One Whoop workout → one row in activities, decided by ingestWhoopWorkout:
//   - already carrying this Whoop id → refresh it
//   - a Hevy log of the same lift → Whoop adopts it (keeps sets + title)
//   - another provider's recording of the same session (the Apple Watch via
//     Strava) → that row stays in charge; Whoop's numbers ride along
//   - otherwise → a new provider 'whoop' row, linked to the day's planned
//     workout of that type when there is one (workoutLink)
// Strava arriving after Whoop adopts the Whoop row (strava.ts
// pickAdoptCandidate); Hevy arriving after Whoop links to it (hevy.ts
// pickLinkTarget only skips Hevy's own rows).

import {
  WHOOP_API, WHOOP_HEVY_TOLERANCE_S, WHOOP_PAGE_LIMIT, WHOOP_TOKEN_URL,
  buildWhoopActivityFields, isExcludedWhoopSport, parseOffset, parseTokenResponse, pickWhoopTarget,
  resolveWhoopSport, scoreOf, whoopActivityUuid, whoopMeta, whoopZones,
  type WhoopCandidate, type WhoopWorkout,
} from './whoop.ts'
import { getHomeZone } from './homeZone.ts'
import { readDeleteContext, rest, softDeleteFromSource } from './stravaIngest.ts'
import { planSourceDelete } from './sourceDelete.ts'
import { findOrCreateWorkout } from './workoutLink.ts'

const ok = (status: number) => status >= 200 && status < 300
const short = (data: unknown) => JSON.stringify(data).slice(0, 200)

/** The grant is gone (revoked on Whoop's side, or the refresh token is
 *  dead). Needs a reconnect, not a retry. */
export class WhoopAuthError extends Error {
  constructor(detail: string) { super(`whoop_auth: ${detail}`) }
}

/** 100 requests a minute / 10,000 a day by default. */
export class WhoopRateLimited extends Error {
  constructor() { super('rate_limited') }
}

// ── Integration rows ─────────────────────────────────────────────────────────

export interface WhoopIntegration {
  user_id: string
  access_token: string | null
  refresh_token: string | null
  expires_at: string | null
  athlete_id: string | null
}

const INTEGRATION_COLUMNS = 'user_id,access_token,refresh_token,expires_at,athlete_id'

async function integrationsWhere(filter: string): Promise<WhoopIntegration[]> {
  const res = await rest(`user_integrations?select=${INTEGRATION_COLUMNS}&service=eq.whoop${filter}`, 'GET')
  return (Array.isArray(res.data) ? res.data as WhoopIntegration[] : []).filter(r => !!r.access_token)
}

export async function getWhoopIntegration(userId: string): Promise<WhoopIntegration | null> {
  return (await integrationsWhere(`&user_id=eq.${userId}&limit=1`))[0] ?? null
}

/** Webhooks name Whoop's user, not ours. */
export async function getWhoopIntegrationByWhoopUser(whoopUserId: string | number): Promise<WhoopIntegration | null> {
  return (await integrationsWhere(`&athlete_id=eq.${encodeURIComponent(String(whoopUserId))}&limit=1`))[0] ?? null
}

export async function listWhoopIntegrations(): Promise<WhoopIntegration[]> {
  return await integrationsWhere('')
}

export async function deleteWhoopIntegration(userId: string): Promise<void> {
  await rest(`user_integrations?user_id=eq.${userId}&service=eq.whoop`, 'DELETE', undefined, { Prefer: 'return=minimal' })
}

/** Best-effort observability row; integration_events is the only durable
 *  record (free-tier function logs keep almost nothing). */
export async function logWhoopEvent(userId: string | null, kind: string, payload: unknown) {
  try {
    await rest('integration_events', 'POST', { provider: 'whoop', kind, user_id: userId, payload }, { Prefer: 'return=minimal' })
  } catch { /* logging must never fail an ingest */ }
}

// ── OAuth ────────────────────────────────────────────────────────────────────

/** POST to Whoop's token endpoint (form-encoded, client secret server-side). */
export async function whoopTokenRequest(params: Record<string, string>): Promise<Response> {
  return await fetch(WHOOP_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: Deno.env.get('WHOOP_CLIENT_ID') ?? '',
      client_secret: Deno.env.get('WHOOP_CLIENT_SECRET') ?? '',
      ...params,
    }),
  })
}

/**
 * A valid access token, refreshing within five minutes of expiry (Whoop's
 * last an hour).
 *
 * Whoop rotates the refresh token on use, so when the webhook and an app-open
 * sync refresh at once, the loser presents a spent token and is refused.
 * Before calling the grant dead, re-read the row: the winner has just stored
 * a fresh pair (the same fix Strava's getAccessToken carries).
 */
export async function getWhoopAccessToken(integ: WhoopIntegration, force = false): Promise<string> {
  const skewMs = 5 * 60 * 1000
  if (!force && integ.access_token && integ.expires_at &&
      Date.parse(integ.expires_at) - Date.now() > skewMs) {
    return integ.access_token
  }
  if (!integ.refresh_token) throw new WhoopAuthError('no_refresh_token')

  const spent = integ.refresh_token
  const res = await whoopTokenRequest({ grant_type: 'refresh_token', refresh_token: spent, scope: 'offline' })
  if (!res.ok) {
    const latest = await getWhoopIntegration(integ.user_id)
    if (latest?.access_token && latest.refresh_token !== spent && latest.expires_at &&
        Date.parse(latest.expires_at) > Date.now()) {
      Object.assign(integ, latest)
      return latest.access_token
    }
    if (res.status === 400 || res.status === 401) throw new WhoopAuthError(`refresh_${res.status}`)
    throw new Error(`whoop_token_refresh_${res.status}`)
  }

  const t = parseTokenResponse(await res.json(), Date.now())
  if (!t) throw new Error('whoop_token_refresh_bad_payload')
  const refresh = t.refresh_token ?? spent
  const up = await rest(`user_integrations?user_id=eq.${integ.user_id}&service=eq.whoop`, 'PATCH', {
    access_token: t.access_token,
    refresh_token: refresh,
    expires_at: t.expires_at,
    updated_at: new Date().toISOString(),
  }, { Prefer: 'return=minimal' })
  if (!ok(up.status)) throw new Error(`whoop_token_store_${up.status}`)
  // Keep the caller's object current: a sync ingests many workouts with one
  // integration and must not refresh (and rotate) for each.
  integ.access_token = t.access_token
  integ.refresh_token = refresh
  integ.expires_at = t.expires_at
  return t.access_token
}

// ── Whoop API ────────────────────────────────────────────────────────────────

async function readBody(res: Response): Promise<unknown> {
  const text = await res.text()
  try { return text ? JSON.parse(text) : null } catch { return text }
}

/** GET with the user's token. A 401 refreshes once and retries (a token can
 *  be revoked before its expiry); a second 401 means the grant is gone. */
export async function whoopGet(integ: WhoopIntegration, path: string): Promise<{ status: number; data: unknown }> {
  let token = await getWhoopAccessToken(integ)
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(`${WHOOP_API}${path}`, { headers: { Authorization: `Bearer ${token}`, accept: 'application/json' } })
    if (res.status === 429) throw new WhoopRateLimited()
    if (res.status === 401) {
      await res.body?.cancel()
      if (attempt === 0) { token = await getWhoopAccessToken(integ, true); continue }
      throw new WhoopAuthError(`api_401 ${path.split('?')[0]}`)
    }
    return { status: res.status, data: await readBody(res) }
  }
  throw new WhoopAuthError('unreachable')
}

/** One workout, or null when Whoop no longer has it. */
export async function fetchWhoopWorkout(integ: WhoopIntegration, workoutId: string): Promise<WhoopWorkout | null> {
  const res = await whoopGet(integ, `/v2/activity/workout/${encodeURIComponent(workoutId)}`)
  if (res.status === 404) return null
  if (!ok(res.status)) throw new Error(`whoop workout ${workoutId} ${res.status}: ${short(res.data)}`)
  return res.data as WhoopWorkout
}

/** Every workout starting at or after `startIso`, oldest first. `complete`
 *  is false when the time budget ran out mid-listing. */
export async function listWhoopWorkouts(
  integ: WhoopIntegration,
  startIso: string,
  deadline: number,
): Promise<{ workouts: WhoopWorkout[]; complete: boolean }> {
  const out: WhoopWorkout[] = []
  let next: string | null = null
  for (let page = 0; page < 200; page++) {
    if (Date.now() > deadline) return { workouts: sortByStart(out), complete: false }
    const q = new URLSearchParams({ limit: String(WHOOP_PAGE_LIMIT), start: startIso })
    if (next) q.set('nextToken', next)
    const res = await whoopGet(integ, `/v2/activity/workout?${q}`)
    if (!ok(res.status)) throw new Error(`whoop list ${res.status}: ${short(res.data)}`)
    const body = res.data as { records?: WhoopWorkout[]; next_token?: string | null }
    out.push(...(Array.isArray(body?.records) ? body.records : []))
    next = body?.next_token || null
    if (!next) break
  }
  return { workouts: sortByStart(out), complete: true }
}

const sortByStart = (ws: WhoopWorkout[]) => [...ws].sort((a, b) => Date.parse(a.start) - Date.parse(b.start))

export interface WhoopProfile { user_id: number; first_name: string | null }

/** The basic profile for a raw access token (the connect step has no
 *  integration row yet). Email is deliberately not kept. */
export async function whoopProfile(accessToken: string): Promise<WhoopProfile | null> {
  const res = await fetch(`${WHOOP_API}/v2/user/profile/basic`, { headers: { Authorization: `Bearer ${accessToken}` } })
  if (!res.ok) { await res.body?.cancel(); return null }
  const d = await res.json() as Record<string, unknown>
  if (typeof d?.user_id !== 'number') return null
  return { user_id: d.user_id, first_name: typeof d.first_name === 'string' ? d.first_name : null }
}

// ── One workout ──────────────────────────────────────────────────────────────

export type WhoopOutcome =
  | 'inserted' | 'adopted' | 'attached' | 'updated'
  | 'unchanged' | 'pending' | 'excluded' | 'skipped' | 'deleted'

interface OwnRow {
  id: string
  provider: string
  workout_id: string | null
  deleted_at: string | null
  external_ids: Record<string, unknown> | null
  metadata: Record<string, unknown> | null
  avg_hr: number | null
  hr_zones: unknown
}

const ROW_COLUMNS = 'id,provider,workout_id,deleted_at,external_ids,metadata,avg_hr,hr_zones'

async function rowForWhoop(userId: string, whoopId: string): Promise<OwnRow | null> {
  const res = await rest(
    `activities?select=${ROW_COLUMNS}&user_id=eq.${userId}` +
    `&external_ids->>whoop=eq.${encodeURIComponent(whoopId)}&limit=1`, 'GET')
  if (!ok(res.status)) throw new Error(`activities read ${res.status}: ${short(res.data)}`)
  return Array.isArray(res.data) && res.data.length > 0 ? (res.data as OwnRow[])[0] : null
}

type Candidate = WhoopCandidate & { metadata: Record<string, unknown> | null; avg_hr: number | null; hr_zones: unknown }

/** Rows that could be the same session: starting up to six hours before the
 *  workout (a long session another device started earlier) through the Hevy
 *  tolerance after it. pickWhoopTarget decides. */
async function findCandidates(userId: string, w: WhoopWorkout): Promise<Candidate[]> {
  const lo = new Date(Date.parse(w.start) - 6 * 3600_000).toISOString()
  const hi = new Date(Math.max(Date.parse(w.end), Date.parse(w.start) + WHOOP_HEVY_TOLERANCE_S * 1000)).toISOString()
  const res = await rest(
    `activities?select=id,provider,activity_type_id,started_at,ended_at,elapsed_s,workout_id,deleted_at,external_ids,metadata,avg_hr,hr_zones` +
    `&user_id=eq.${userId}&started_at=gte.${encodeURIComponent(lo)}&started_at=lte.${encodeURIComponent(hi)}`, 'GET')
  if (!ok(res.status)) throw new Error(`candidates read ${res.status}: ${short(res.data)}`)
  return Array.isArray(res.data) ? res.data as Candidate[] : []
}

/** Fill heart rate on a row that has none from Whoop's (a recording made
 *  without a heart-rate sensor). Never overwrites what the row has. */
function hrFill(row: { avg_hr: number | null; hr_zones: unknown }, fields: Record<string, unknown>, zones: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (row.avg_hr == null && fields.avg_hr != null) {
    out.avg_hr = fields.avg_hr
    out.max_hr = fields.max_hr
    out.has_heartrate = true
  }
  if (!(Array.isArray(row.hr_zones) && row.hr_zones.length > 0) && zones) {
    out.hr_zones = zones
    out.hr_zones_max_hr_snapshot = null
  }
  return out
}

async function patchActivity(id: string, body: Record<string, unknown>, what: string) {
  const res = await rest(`activities?id=eq.${id}`, 'PATCH', body, { Prefer: 'return=minimal' })
  if (!ok(res.status)) throw new Error(`${what}: ${res.status} ${short(res.data)}`)
}

/**
 * Store one Whoop workout. Idempotent: a re-run rewrites the same rows.
 * PENDING_SCORE workouts wait (Whoop sends another update once scored).
 */
export async function ingestWhoopWorkout(userId: string, w: WhoopWorkout): Promise<WhoopOutcome> {
  if (!w?.id || !w.start || !w.end) throw new Error('whoop workout without id/start/end')
  if (w.score_state === 'PENDING_SCORE') return 'pending'

  const own = await rowForWhoop(userId, w.id)

  if (isExcludedWhoopSport(w.sport_name)) {
    // Re-typed as a walk (or sauna…) after it was imported: take it back out.
    if (own && !own.deleted_at) await removeWhoopFrom(own)
    await upsertMirror(userId, w, null)
    return 'excluded'
  }

  const sport = resolveWhoopSport(w.sport_name)
  // The home zone only matters when Whoop didn't record an offset.
  const tz = parseOffset(w.timezone_offset) == null ? await getHomeZone(rest, userId) : undefined
  const fields = buildWhoopActivityFields(w, tz)
  const zones = whoopZones(scoreOf(w))
  const meta = whoopMeta(w)
  const localDate = String(fields.local_date)

  let activityId: string
  let outcome: WhoopOutcome

  if (own) {
    activityId = own.id
    if (own.deleted_at) {
      // Deleted in HealthTRON: stays deleted. The raw workout is still mirrored.
      await upsertMirror(userId, w, own.id)
      return 'skipped'
    }
    const metadata = { ...(own.metadata ?? {}), whoop: meta }
    if (own.provider === 'whoop') {
      const body: Record<string, unknown> = { ...fields, metadata }
      // Adopted from a Hevy log: Hevy's title is the better name.
      if (own.external_ids && 'hevy' in own.external_ids) delete body.name
      if (zones) { body.hr_zones = zones; body.hr_zones_max_hr_snapshot = null }
      await patchActivity(own.id, body, `activity update ${w.id}`)
      // An imported workout exists only for this session: it follows the
      // workout's type and day (a planned one is the user's, left alone).
      if (own.workout_id) {
        await rest(`workouts?id=eq.${own.workout_id}&source=eq.imported`, 'PATCH', {
          planned_type: sport.activityTypeId, local_date: localDate,
          started_at: w.start, ended_at: w.end, updated_at: new Date().toISOString(),
        }, { Prefer: 'return=minimal' })
      }
    } else {
      // Another device's recording owns the row; refresh Whoop's numbers.
      await patchActivity(own.id, { metadata, ...hrFill(own, fields, zones) }, `activity whoop meta ${w.id}`)
    }
    outcome = 'updated'
  } else {
    const target = pickWhoopTarget(await findCandidates(userId, w), w, sport.activityTypeId)
    if (target?.mode === 'adopt') {
      // A Hevy log of this lift: Whoop's sensor data, Hevy's sets and title.
      const c = target.candidate as Candidate
      activityId = c.id
      const workoutId = c.workout_id ??
        await findOrCreateWorkout(rest, userId, localDate, sport.activityTypeId, w.start, w.end)
      const body: Record<string, unknown> = {
        ...fields,
        workout_id: workoutId,
        external_ids: { ...(c.external_ids ?? {}), whoop: w.id },
        metadata: { ...(c.metadata ?? {}), whoop: meta },
      }
      delete body.name
      if (zones) { body.hr_zones = zones; body.hr_zones_max_hr_snapshot = null }
      await patchActivity(c.id, body, `activity adopt ${w.id}`)
      outcome = 'adopted'
    } else if (target) {
      // The same session from another device (the Apple Watch via Strava):
      // its data stays — GPS, splits, zones from its HR stream — and Whoop's
      // strain and numbers ride along.
      const c = target.candidate as Candidate
      activityId = c.id
      await patchActivity(c.id, {
        external_ids: { ...(c.external_ids ?? {}), whoop: w.id },
        metadata: { ...(c.metadata ?? {}), whoop: meta },
        ...hrFill(c, fields, zones),
      }, `activity attach ${w.id}`)
      outcome = 'attached'
    } else {
      activityId = await whoopActivityUuid(w.id)
      const workoutId = await findOrCreateWorkout(rest, userId, localDate, sport.activityTypeId, w.start, w.end)
      // Upsert on the deterministic id: a webhook and a sync racing on the
      // same new workout merge instead of failing on the Whoop-id index.
      const res = await rest('activities?on_conflict=id', 'POST', {
        ...fields,
        id: activityId,
        user_id: userId,
        workout_id: workoutId,
        external_ids: { whoop: w.id },
        metadata: { whoop: meta },
        hr_zones: zones,
        hr_zones_max_hr_snapshot: null,
      }, { Prefer: 'resolution=merge-duplicates,return=minimal' })
      if (!ok(res.status)) throw new Error(`activity insert ${w.id}: ${res.status} ${short(res.data)}`)
      outcome = 'inserted'
    }
  }

  await upsertMirror(userId, w, activityId)
  return outcome
}

/** What taking a Whoop workout out did. 'kept': the row is the user's too
 *  (tags, notes, a planned workout…) — see planSourceDelete. */
export interface WhoopRemoval {
  outcome: 'deleted' | 'kept' | 'unattached' | 'returned_to_hevy'
  deleted_workout?: boolean
  kept_because?: string[]
}

/**
 * Take a Whoop workout back out of the canonical tables (deleted in Whoop, or
 * re-typed there as a walk). The same rule as a Strava-side delete
 * (planSourceDelete): a row the user added to stays, with Whoop's numbers.
 */
async function removeWhoopFrom(row: OwnRow): Promise<WhoopRemoval> {
  const ext = { ...(row.external_ids ?? {}) }
  delete ext.whoop
  const metadata = { ...(row.metadata ?? {}) }
  delete metadata.whoop

  if (row.provider !== 'whoop') {
    // Another device's recording stays; it just loses Whoop's numbers.
    await patchActivity(row.id, { external_ids: ext, metadata }, `activity unattach ${row.id}`)
    return { outcome: 'unattached' }
  }
  if ('hevy' in (row.external_ids ?? {})) {
    // It began as a Hevy log: hand it back to Hevy, without Whoop's sensor
    // data. The sets and the workout stay.
    await patchActivity(row.id, {
      provider: 'hevy', external_ids: ext, metadata, device_name: null,
      avg_hr: null, max_hr: null, has_heartrate: false, calories: null,
      distance_m: null, elevation_gain_m: null, hr_zones: null, hr_zones_max_hr_snapshot: null,
    }, `activity return to hevy ${row.id}`)
    return { outcome: 'returned_to_hevy' }
  }
  // A Whoop-only session. Its imported workout, made only for it, goes too
  // when nothing else is linked to it, so the day doesn't keep a completed
  // workout with nothing in it (as with Hevy).
  const { context, workoutId } = await readDeleteContext(row)
  const plan = planSourceDelete('whoop', context)
  if (plan.action === 'keep') return { outcome: 'kept', kept_because: plan.reasons }
  await softDeleteFromSource(row, 'whoop', workoutId, plan.deleteWorkout)
  return { outcome: 'deleted', deleted_workout: plan.deleteWorkout }
}

/** A workout deleted on Whoop (webhook workout.deleted, or gone on fetch). */
export async function deleteWhoopWorkout(userId: string, whoopId: string): Promise<WhoopRemoval | { outcome: 'not_stored' | 'already_deleted' }> {
  const when = new Date().toISOString()
  const own = await rowForWhoop(userId, whoopId)
  const removal = !own ? { outcome: 'not_stored' as const }
    : own.deleted_at ? { outcome: 'already_deleted' as const }
    : await removeWhoopFrom(own)
  const res = await rest('whoop_workouts?on_conflict=id', 'POST', {
    id: whoopId, user_id: userId, deleted_at: when, synced_at: when,
  }, { Prefer: 'resolution=merge-duplicates,return=minimal' })
  if (!ok(res.status)) throw new Error(`whoop_workouts tombstone ${whoopId}: ${res.status} ${short(res.data)}`)
  return removal
}

async function upsertMirror(userId: string, w: WhoopWorkout, activityId: string | null) {
  const res = await rest('whoop_workouts?on_conflict=id', 'POST', {
    id: w.id,
    user_id: userId,
    sport_name: w.sport_name ?? null,
    start_time: w.start,
    end_time: w.end,
    score_state: w.score_state ?? null,
    whoop_updated_at: w.updated_at ?? null,
    deleted_at: null,
    raw: w,
    activity_id: activityId,
    synced_at: new Date().toISOString(),
  }, { Prefer: 'resolution=merge-duplicates,return=minimal' })
  if (!ok(res.status)) throw new Error(`whoop_workouts upsert ${w.id}: ${res.status} ${short(res.data)}`)
}

// ── Sync a window ────────────────────────────────────────────────────────────

export interface WhoopSyncResult {
  user_id: string
  since: string
  listed: number
  inserted: number
  adopted: number
  attached: number
  updated: number
  /** Listed by Whoop but already stored as-is. */
  unchanged: number
  /** Not scored yet; the next update brings them. */
  pending: number
  /** Walks and other non-workouts. */
  excluded: number
  /** Deleted in HealthTRON, so left deleted. */
  skipped: number
  deleted: number
  /** Stopped early (time budget); the next run continues. */
  more: boolean
  errors: string[]
}

/**
 * Re-read every Whoop workout of the last `days` and store what changed.
 * Deletions are the webhook's job (workout.deleted): a workout merely
 * missing from one listing is not treated as deleted.
 */
export async function syncWhoopWindow(integ: WhoopIntegration, days: number, deadline: number): Promise<WhoopSyncResult> {
  const userId = integ.user_id
  const since = new Date(Date.now() - days * 86_400_000).toISOString()
  const result: WhoopSyncResult = {
    user_id: userId, since, listed: 0, inserted: 0, adopted: 0, attached: 0, updated: 0,
    unchanged: 0, pending: 0, excluded: 0, skipped: 0, deleted: 0, more: false, errors: [],
  }

  const { workouts, complete } = await listWhoopWorkouts(integ, since, deadline)
  result.listed = workouts.length
  result.more = !complete
  if (workouts.length === 0) return result

  const stored = await rest(
    `whoop_workouts?select=id,whoop_updated_at,score_state,deleted_at&user_id=eq.${userId}` +
    `&start_time=gte.${encodeURIComponent(new Date(Date.parse(since) - 86_400_000).toISOString())}`, 'GET')
  if (!ok(stored.status)) throw new Error(`whoop_workouts read ${stored.status}: ${short(stored.data)}`)
  const byId = new Map((stored.data as Array<{ id: string; whoop_updated_at: string | null; score_state: string | null; deleted_at: string | null }>)
    .map(r => [r.id, r]))

  for (const w of workouts) {
    if (Date.now() > deadline) { result.more = true; break }
    const prior = byId.get(w.id)
    if (prior && !prior.deleted_at && prior.whoop_updated_at && w.updated_at &&
        Date.parse(prior.whoop_updated_at) >= Date.parse(w.updated_at) && prior.score_state === (w.score_state ?? null)) {
      result.unchanged++
      continue
    }
    try {
      result[await ingestWhoopWorkout(userId, w)]++
    } catch (e) {
      if (e instanceof WhoopAuthError || e instanceof WhoopRateLimited) throw e
      // Workouts are independent (no change feed to keep contiguous), so one
      // failure doesn't stop the rest; the next run retries it.
      result.errors.push(`${w.id}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  return result
}
