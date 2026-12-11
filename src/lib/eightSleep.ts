import { supabase, ensureFreshSession, getUserId } from './supabase'
import { getHomeDateStr } from './dates'
import { isRecoveryWindow, recoveryFromRow, RECOVERY_COLUMNS, type RecoveryNight } from './recovery'

// Eight Sleep — the app's sleep source. All credential handling happens in
// the eight-sleep edge function; the browser never sees a token, and the
// password passes through exactly once, on connect.

export interface EightAccount {
  userId: string
  firstName: string | null
  side: string | null
  timeZone: string | null
  deviceCount: number
  sleepTrackingSince: string | null
  createdAt: string | null
}

export interface EightStatus {
  connected: boolean
  healthy?: boolean
  account?: EightAccount
  error?: string
  message?: string
}

async function call(body: Record<string, unknown>): Promise<EightStatus> {
  await ensureFreshSession()
  const { data, error } = await supabase.functions.invoke('eight-sleep', { body })
  if (error) {
    // Non-2xx: surface the function's own message, not supabase-js's generic one.
    let msg = error.message
    try {
      const ctx = (error as { context?: Response }).context
      const j = ctx ? await ctx.json() : null
      if (j?.message || j?.error) msg = j.message ?? j.error
    } catch { /* keep the generic message */ }
    throw new Error(msg)
  }
  return data as EightStatus
}

export function connectEightSleep(email: string, password: string): Promise<EightStatus> {
  return call({ action: 'connect', email, password })
}

/**
 * Right after a (re)connect: pull every night since the newest stored one.
 * sync-eight-sleep starts a routine window there (routineSyncStart), so this
 * fills an outage now instead of at the next app open or cron run. Returns
 * the nights stored, or null when the sync didn't run cleanly — never throws:
 * the connection itself already succeeded.
 */
export async function catchUpEightSleep(): Promise<number | null> {
  try {
    await ensureFreshSession()
    const { data, error } = await supabase.functions.invoke('sync-eight-sleep', { body: { days: 2 } })
    if (error || data?.status !== 'ok') return null
    return typeof data.nights === 'number' ? data.nights : 0
  } catch (err) {
    console.warn('[eight-sleep] catch-up failed:', err instanceof Error ? err.message : err)
    return null
  }
}

export function getEightSleepStatus(): Promise<EightStatus> {
  return call({ action: 'status' })
}

export async function disconnectEightSleep(): Promise<void> {
  const userId = await getUserId()
  if (!userId) return
  const { error } = await supabase
    .from('user_integrations')
    .delete()
    .eq('user_id', userId)
    .eq('service', 'eight_sleep')
  if (error) throw error
}

// ── Nightly data ─────────────────────────────────────────────────────────
// Eight Sleep is the app's only sleep source (Oura can still be collected in
// the background but is never displayed). `day` is
// the date the night ENDS on, so "last night" for a date D is day = D.

/** Eight Sleep's overall sleep score per night for a date range, keyed by
 *  YYYY-MM-DD. Nights the Pod didn't record are simply absent. */
export async function getEightSleepScores(startDate: string, endDate: string): Promise<Record<string, number>> {
  const { data, error } = await supabase
    .from('eight_sleep_nights')
    .select('day, score')
    .gte('day', startDate)
    .lte('day', endDate)
  if (error) throw new Error(`Eight Sleep read failed: ${error.message}`)
  return sleepScoresFrom(data ?? [])
}

/** `{ day, score }` rows keyed by day; nights without a score are left out. */
export function sleepScoresFrom(rows: { day: unknown; score: unknown }[]): Record<string, number> {
  const scores: Record<string, number> = {}
  for (const r of rows) {
    if (r.score != null) scores[r.day as string] = r.score as number
  }
  return scores
}

/** The sleep score for the night ending on `date`, or null if none. */
export async function getEightSleepScore(date: string): Promise<number | null> {
  const { data } = await supabase
    .from('eight_sleep_nights')
    .select('score')
    .eq('day', date)
    .maybeSingle()
  return (data?.score as number | null | undefined) ?? null
}

/** Everything captured about the night ending on `date` (the Dashboard's
 *  Recovery card), or null if the Pod didn't record it. `preread`: the
 *  app-open bootstrap's row for `date` (lib/bootstrap), null when there is
 *  none; when it resolves undefined, this reads the row itself. */
export async function getRecoveryNight(
  date: string,
  preread?: Promise<Record<string, unknown> | null | undefined>,
): Promise<RecoveryNight | null> {
  const pre = await preread
  if (pre !== undefined) return pre ? recoveryFromRow(pre) : null
  const { data, error } = await supabase
    .from('eight_sleep_nights')
    .select(RECOVERY_COLUMNS)
    .eq('day', date)
    .maybeSingle()
  if (error) throw new Error(`Eight Sleep read failed: ${error.message}`)
  return data ? recoveryFromRow(data as unknown as Record<string, unknown>) : null
}

// Once per minute at most, and only while last night hasn't arrived or the
// Recovery section shows a copy over an hour old: the scheduled pulls (07:00
// and 10:00 Pacific) cover the rest, and every call hits Eight Sleep's
// unofficial API and logs an integration_events row.
let _syncInflight: Promise<boolean> | null = null
let _lastSyncAt = 0

/** Eight Sleep revises a night after it ends (a score synced in the morning
 *  can be a few points higher by the afternoon), so while the Recovery
 *  section is up, a stored night this old is pulled again. */
export const RECOVERY_REFRESH_MS = 60 * 60 * 1000
/** A night still flagged incomplete (usually Eight Sleep finishing it right
 *  after you get up) is pulled again sooner, so the note clears quickly. */
export const INCOMPLETE_REFRESH_MS = 10 * 60 * 1000

/** What the app shows of a night, plus when it was pulled. A re-pull that
 *  changes none of the rest isn't news. */
const NIGHT_CHECK_COLUMNS =
  'score, quality_score, routine_score, sleep_duration_s, deep_s, rem_s, light_s, hr, hrv, respiratory_rate, ' +
  'presence_start, presence_end, sleep_start, sleep_end, incomplete, synced_at'

const nightSignature = (row: Record<string, unknown> | null): string =>
  JSON.stringify(row && { ...row, synced_at: undefined })

/** A fuller row (the bootstrap's night) cut down to NIGHT_CHECK_COLUMNS, in
 *  their order, so its signature compares equal to a fresh read's. */
export function toNightCheckRow(row: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!row) return null
  const out: Record<string, unknown> = {}
  for (const col of NIGHT_CHECK_COLUMNS.split(',').map(c => c.trim())) out[col] = row[col] ?? null
  return out
}

/** On app open, pull the last two nights if last night isn't stored yet, or
 *  if the Recovery section is showing a copy older than RECOVERY_REFRESH_MS.
 *  Resolves true when last night newly arrived or changed. Never throws.
 *  `before`: last night as the app-open bootstrap read it (null: not
 *  stored); when it resolves undefined, this reads it itself. */
export function syncEightSleepRecent(before?: Promise<Record<string, unknown> | null | undefined>): Promise<boolean> {
  if (_syncInflight) return _syncInflight
  if (Date.now() - _lastSyncAt < 60_000) return Promise.resolve(false)
  _lastSyncAt = Date.now()
  const today = getHomeDateStr()
  const readLastNight = async () => {
    const { data, error } = await supabase
      .from('eight_sleep_nights')
      .select(NIGHT_CHECK_COLUMNS)
      .eq('day', today)
      .maybeSingle()
    if (error) throw new Error(`Eight Sleep read failed: ${error.message}`)
    return data as Record<string, unknown> | null
  }
  _syncInflight = (async () => {
    const pre = await before
    const night = pre !== undefined ? toNightCheckRow(pre) : await readLastNight()
    if (night?.score != null) {
      const age = Date.now() - Date.parse(String(night.synced_at))
      const refreshMs = night.incomplete === true ? INCOMPLETE_REFRESH_MS : RECOVERY_REFRESH_MS
      if (!(age > refreshMs && isRecoveryWindow())) return false
    }
    await ensureFreshSession()
    const { data, error } = await supabase.functions.invoke('sync-eight-sleep', { body: { days: 2 } })
    if (error || data?.status !== 'ok') return false
    const after = await readLastNight()
    return after?.score != null && nightSignature(after) !== nightSignature(night)
  })()
    .catch(err => {
      console.warn('[eight-sleep] sync failed:', err instanceof Error ? err.message : err)
      return false
    })
    .finally(() => { _syncInflight = null })
  return _syncInflight
}
