// sync-eight-sleep — pull Eight Sleep nights into eight_sleep_nights.
//
//   nightly cron   x-cron-secret, {}            → every connected user, trailing TRAILING_DAYS
//   backfill       x-cron-secret, { from, to? } → every connected user, that range;
//                  from: 'all' starts at the account's sleepTracking.enabledSince
//   app            user JWT, { days? }          → the caller only, trailing N (≤ 60)
//
// Upserts on (user_id, day), so re-running any window is harmless — the
// trailing window is what heals a missed run or a night Eight Sleep finished
// processing late. The cron and app windows also reach back
// to the newest stored night (≤ GAP_FILL_MAX_DAYS), so the first good sync
// after an outage — a reconnect included — fills the whole gap.
//
// Backfills are resumable: chunks of TRENDS_CHUNK_DAYS run oldest → newest and
// stop at WALL_BUDGET_MS, returning { more: true, next_from } to resume from.

import { createClient } from 'npm:@supabase/supabase-js@2.117.2'
import { corsHeaders } from '../_shared/cors.ts'
import {
  TRENDS_CHUNK_DAYS, addDays, eightGet, fetchTrends, liveToken, nightRow, summarizeMe, todayIn,
} from '../_shared/eightSleep.ts'
import { routineSyncStart } from '../_shared/eightSleepRules.ts'
import { timingSafeEqual } from '../_shared/stravaIngest.ts'
import { serviceKey } from '../_shared/keys.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = serviceKey()
const TRAILING_DAYS = 7
const WALL_BUDGET_MS = 100_000
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/
const EARLIEST_PLAUSIBLE = '2015-01-01'

type UserResult = {
  user_id: string
  status: 'ok' | 'not_connected' | 'reconnect_required' | 'error'
  from?: string
  to?: string
  nights?: number
  more?: boolean
  next_from?: string
  error?: string
  /** reconnect_required: Eight Sleep's refusal code (invalid_grant…). */
  reason?: string
}

Deno.serve(async (req: Request) => {
  const started = Date.now()
  const CORS = corsHeaders(req)
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })

  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405)

  // CRON_SHARED_SECRET, never the service role key (auto-rotated by Supabase;
  // see sync-strava).
  const cronSecret = Deno.env.get('CRON_SHARED_SECRET') ?? ''
  const isCron = !!cronSecret && timingSafeEqual(req.headers.get('x-cron-secret') ?? '', cronSecret)

  let callerId: string | null = null
  if (!isCron) {
    const authHeader = req.headers.get('Authorization') ?? ''
    if (!authHeader.startsWith('Bearer ')) return json({ error: 'unauthorized' }, 401)
    const userRes = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { apikey: SERVICE_KEY, Authorization: authHeader },
    })
    if (!userRes.ok) return json({ error: 'unauthorized' }, 401)
    callerId = (await userRes.json())?.id ?? null
    if (!callerId) return json({ error: 'unauthorized' }, 401)
  }

  let body: { from?: unknown; to?: unknown; days?: unknown } = {}
  try { body = await req.json() } catch { /* empty body = trailing window */ }

  // Range requests are cron-secret only: they are the expensive path.
  const from = isCron && (body.from === 'all' || (typeof body.from === 'string' && DAY_RE.test(body.from))) ? body.from as string : null
  const to = isCron && typeof body.to === 'string' && DAY_RE.test(body.to) ? body.to : null
  const trailing = !isCron && typeof body.days === 'number' && body.days >= 1 && body.days <= 60
    ? Math.floor(body.days) : TRAILING_DAYS

  const db = createClient(SUPABASE_URL, SERVICE_KEY)

  let userIds: string[]
  if (callerId) {
    userIds = [callerId]
  } else {
    const { data, error } = await db.from('user_integrations').select('user_id').eq('service', 'eight_sleep')
    if (error) return json({ error: 'db_error' }, 500)
    userIds = (data ?? []).map((r: { user_id: string }) => r.user_id)
  }

  async function syncUser(userId: string): Promise<UserResult> {
    const live = await liveToken(db, userId)
    if (live === null) return { user_id: userId, status: 'not_connected' }
    if ('dead' in live) return { user_id: userId, status: 'reconnect_required', reason: live.reason }

    // /users/me every run: the device time zone can change (travel, moves)
    // and it defines what "day" means for the trends query.
    const me = await eightGet('/users/me', live.accessToken)
    const account = me.status === 200 ? summarizeMe(me.data) : null
    if (!account) throw new Error(`/users/me returned ${me.status}`)
    const tz = account.timeZone ?? 'UTC'
    const today = todayIn(tz)

    const end = to ?? today
    let start: string
    if (from === 'all') {
      // enabledSince can be the Unix epoch (seen live: 1970-01-01) — a
      // placeholder, and trends 400s on it. Take the later of it and the
      // account's creation date, ignoring anything before Eight Sleep existed.
      const candidates = [account.sleepTrackingSince, account.createdAt]
        .map((v) => v?.slice(0, 10))
        .filter((v): v is string => !!v && DAY_RE.test(v) && v >= EARLIEST_PLAUSIBLE)
      start = candidates.length ? candidates.sort().at(-1)! : addDays(end, -365)
    } else if (from) {
      start = from
    } else {
      const { data: last, error: lastErr } = await db.from('eight_sleep_nights')
        .select('day').eq('user_id', userId).order('day', { ascending: false }).limit(1).maybeSingle()
      if (lastErr) throw new Error(`eight_sleep_nights read failed: ${lastErr.message}`)
      start = routineSyncStart(end, trailing, (last as { day?: string } | null)?.day ?? null)
    }
    if (start > end) return { user_id: userId, status: 'ok', from: start, to: end, nights: 0 }

    let nights = 0
    let cursor = start
    while (cursor <= end) {
      if (Date.now() - started > WALL_BUDGET_MS) {
        return { user_id: userId, status: 'ok', from: start, to: end, nights, more: true, next_from: cursor }
      }
      const chunkEnd = addDays(cursor, TRENDS_CHUNK_DAYS - 1) < end ? addDays(cursor, TRENDS_CHUNK_DAYS - 1) : end
      const days = await fetchTrends(live.accessToken, account.userId, tz, cursor, chunkEnd)
      // Eight Sleep can return a placeholder for tonight before it has data;
      // only store nights that have a day key and a score or heart rate.
      const rows = days
        .filter((d) => typeof d.day === 'string' && DAY_RE.test(d.day as string))
        .map((d) => nightRow(userId, tz, d))
        .filter((r) => r.score !== null || r.hr !== null)
      if (rows.length) {
        const { error } = await db.from('eight_sleep_nights').upsert(rows, { onConflict: 'user_id,day' })
        if (error) throw new Error(`eight_sleep_nights upsert failed: ${error.message}`)
        nights += rows.length
      }
      cursor = addDays(chunkEnd, 1)
    }
    return { user_id: userId, status: 'ok', from: start, to: end, nights }
  }

  // One integration_events row per user per run: the Dashboard banner reads
  // these to tell a broken connection or a stopped cron from a night the Pod
  // simply didn't see (free-tier function logs keep almost nothing).
  const EVENT_KIND: Partial<Record<UserResult['status'], string>> = {
    ok: 'sync_ok', reconnect_required: 'sync_reconnect_required', error: 'sync_error',
  }
  async function record(r: UserResult) {
    const kind = EVENT_KIND[r.status]
    if (!kind) return
    const { error } = await db.from('integration_events').insert({
      provider: 'eight_sleep', kind, user_id: r.user_id,
      payload: {
        from: r.from, to: r.to, nights: r.nights, more: r.more, next_from: r.next_from, error: r.error,
        reason: r.reason,
        source: isCron ? 'cron' : 'app',
      },
    })
    if (error) console.error('sync-eight-sleep: integration_events insert failed:', error.message)
  }

  const results: UserResult[] = []
  for (const id of userIds) {
    let r: UserResult
    try {
      r = await syncUser(id)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      console.error('sync-eight-sleep:', id, msg)
      r = { user_id: id, status: 'error', error: msg }
    }
    results.push(r)
    await record(r)
  }

  // App callers get only their own summary, without the user id echo.
  if (callerId) {
    const r = results[0]
    return json({ status: r.status, nights: r.nights ?? 0, from: r.from, to: r.to })
  }
  return json({ users: results.length, results })
})
