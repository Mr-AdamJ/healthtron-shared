import { createClient } from 'npm:@supabase/supabase-js@2.117.2'
import { yesterday, dayAfter, dayBefore } from '../_shared/dates.ts'
import { serviceKey } from '../_shared/keys.ts'

const OURA_BASE = 'https://api.ouraring.com'

/** Constant-time string comparison to prevent timing attacks */
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  const encoder = new TextEncoder()
  const bufA = encoder.encode(a)
  const bufB = encoder.encode(b)
  let mismatch = 0
  for (let i = 0; i < bufA.length; i++) {
    mismatch |= bufA[i] ^ bufB[i]
  }
  return mismatch === 0
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') {
    return json({ error: 'method_not_allowed' }, 405)
  }

  // Inbound auth: dedicated CRON_SHARED_SECRET, not SUPABASE_SERVICE_ROLE_KEY.
  // Supabase can rotate its own keys, which would silently 401 this cron until
  // someone looked at net._http_response. The cron contract is owned by us and
  // lives in vault.decrypted_secrets 'cron_shared_secret'.
  const token = (req.headers.get('Authorization') ?? '').replace('Bearer ', '')
  const expected = Deno.env.get('CRON_SHARED_SECRET') ?? ''
  if (!token || !expected || !timingSafeEqual(token, expected)) {
    return json({ error: 'unauthorized' }, 401)
  }

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    serviceKey(),
  )

  // Yesterday plus the two days before it. The app doesn't show Oura data
  // (only collects it), so nothing else would notice a missed day: the run
  // re-checks a short trailing window to heal a failed night on its own.
  // Days already stored (sleep: already scored) are skipped without a call.
  const TRAILING_DAYS = 3
  const targetDates = [yesterday()]
  while (targetDates.length < TRAILING_DAYS) targetDates.unshift(dayBefore(targetDates[0]))

  // Get all users with an Oura token
  const { data: integrations, error: intErr } = await supabase
    .from('user_integrations')
    .select('user_id, access_token')
    .eq('service', 'oura')

  if (intErr) {
    console.error('sync-oura-nightly db error:', intErr.message)
    return json({ error: 'db_error', message: 'Internal error' }, 500)
  }
  if (!integrations?.length) return json({ synced: 0, message: 'No Oura users configured' })

  async function syncOneDay(user_id: string, access_token: string, targetDate: string) {
    let activityStatus = 'skipped'
    let sleepStatus = 'skipped'

    // ── Activity ──
    const { data: existingActivity } = await supabase
      .from('oura_daily_activity')
      .select('id')
      .eq('user_id', user_id)
      .eq('day', targetDate)
      .maybeSingle()

    if (existingActivity) {
      activityStatus = 'cached'
    } else {
      const nextDay = dayAfter(targetDate)
      const ouraRes = await fetch(
        `${OURA_BASE}/v2/usercollection/daily_activity?start_date=${targetDate}&end_date=${nextDay}`,
        { headers: { Authorization: `Bearer ${access_token}` } }
      )
      if (!ouraRes.ok) {
        activityStatus = `oura_${ouraRes.status}`
      } else {
        const { data: activities } = await ouraRes.json()
        if (!activities?.length) {
          activityStatus = 'no_data'
        } else {
          const a = activities[0]
          const { error: dbErr } = await supabase
            .from('oura_daily_activity')
            .upsert({
              user_id,
              day:                          a.day,
              oura_id:                      a.id,
              score:                        a.score,
              active_calories:              a.active_calories,
              total_calories:               a.total_calories,
              steps:                        a.steps,
              high_activity_met_minutes:    a.high_activity_met_minutes,
              medium_activity_met_minutes:  a.medium_activity_met_minutes,
              low_activity_met_minutes:     a.low_activity_met_minutes,
              sedentary_met_minutes:        a.sedentary_met_minutes,
              average_met_minutes:          a.average_met_minutes,
              synced_at:                    new Date().toISOString(),
            }, { onConflict: 'user_id,day' })
          activityStatus = dbErr ? 'db_error' : 'synced'
        }
      }
    }

    // ── Sleep ──
    // Only treat a row as cached if Oura has actually scored it. A row with
    // score=null means Oura hadn't finished scoring when we last synced, so
    // we should re-fetch and try to fill it in.
    const { data: existingSleep } = await supabase
      .from('oura_daily_sleep')
      .select('id, score')
      .eq('user_id', user_id)
      .eq('day', targetDate)
      .maybeSingle()

    if (existingSleep?.score != null) {
      sleepStatus = 'cached'
    } else {
      const sleepRes = await fetch(
        `${OURA_BASE}/v2/usercollection/daily_sleep?start_date=${targetDate}&end_date=${targetDate}`,
        { headers: { Authorization: `Bearer ${access_token}` } }
      )
      if (!sleepRes.ok) {
        sleepStatus = `oura_${sleepRes.status}`
      } else {
        const { data: sleeps } = await sleepRes.json()
        if (!sleeps?.length) {
          sleepStatus = 'no_data'
        } else {
          const s = sleeps[0]
          const { error: dbErr } = await supabase
            .from('oura_daily_sleep')
            .upsert({
              user_id,
              day:       s.day,
              oura_id:   s.id,
              score:     s.score,
              synced_at: new Date().toISOString(),
            }, { onConflict: 'user_id,day' })
          sleepStatus = dbErr ? 'db_error' : 'synced'
        }
      }
    }

    return { user_id, date: targetDate, activity: activityStatus, sleep: sleepStatus }
  }

  // Days in order per user (oldest first); users in parallel.
  async function syncOneUser(user_id: string, access_token: string) {
    const days = []
    for (const d of targetDates) {
      try {
        days.push(await syncOneDay(user_id, access_token, d))
      } catch {
        days.push({ user_id, date: d, activity: 'error', sleep: 'error' })
      }
    }
    return days
  }

  const results = (await Promise.all(
    integrations.map(({ user_id, access_token }) => syncOneUser(user_id, access_token))
  )).flat()

  const syncedCount = results.filter(r => r.activity === 'synced' || r.sleep === 'synced').length
  console.log(`sync-oura-nightly: ${targetDates.join(', ')} — ${syncedCount} user-days synced`)
  return json({ dates: targetDates, synced: syncedCount, results })
})

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}
