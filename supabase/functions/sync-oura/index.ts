import { createClient } from 'npm:@supabase/supabase-js@2.117.2'
import { yesterday, dayAfter } from '../_shared/dates.ts'
import { corsHeaders } from '../_shared/cors.ts'
import { publicKey, serviceKey } from '../_shared/keys.ts'

const OURA_BASE = 'https://api.ouraring.com'

Deno.serve(async (req: Request) => {
  const CORS = corsHeaders(req)
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  if (req.method !== 'POST') {
    return json({ error: 'Method not allowed' }, 405)
  }

  const authHeader = req.headers.get('Authorization')
  if (!authHeader) {
    return json({ error: 'unauthorized' }, 401)
  }

  // Build a Supabase client scoped to the calling user
  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    publicKey(),
    { global: { headers: { Authorization: authHeader } } }
  )

  const { data: { user }, error: authErr } = await supabase.auth.getUser()
  if (authErr || !user) return json({ error: 'unauthorized' }, 401)

  // Optional body: { date: 'YYYY-MM-DD' } — defaults to yesterday
  let body: { date?: string } = {}
  try { body = await req.json() } catch { /* no body is fine */ }

  const targetDate = body.date ?? yesterday()

  // Validate date format to prevent injection in downstream queries
  if (!/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) {
    return json({ error: 'invalid_date', message: 'Date must be YYYY-MM-DD' }, 400)
  }

  // Check cache — activity
  const { data: cachedActivity } = await supabase
    .from('oura_daily_activity')
    .select('*')
    .eq('user_id', user.id)
    .eq('day', targetDate)
    .maybeSingle()

  // Check cache — sleep (only treat as cached if score is not null)
  const { data: cachedSleepRow } = await supabase
    .from('oura_daily_sleep')
    .select('*')
    .eq('user_id', user.id)
    .eq('day', targetDate)
    .maybeSingle()

  const cachedSleep = cachedSleepRow?.score != null ? cachedSleepRow : null

  // If both are cached, return immediately
  if (cachedActivity && cachedSleep) {
    return json({ data: cachedActivity, sleep: cachedSleep, source: 'cache' })
  }

  // Get the user's Oura token. Service-role read: provider tokens are not
  // readable with a user JWT (column grants, migration 20260926020000) so
  // they never reach the browser. Scoped to the id getUser() just verified.
  const service = createClient(
    Deno.env.get('SUPABASE_URL')!,
    serviceKey(),
  )
  const { data: integration } = await service
    .from('user_integrations')
    .select('access_token')
    .eq('user_id', user.id)
    .eq('service', 'oura')
    .maybeSingle()

  if (!integration?.access_token) {
    return json({ error: 'no_oura_token', message: 'Connect your Oura account in Settings.' }, 404)
  }

  const token = integration.access_token
  let activityData = cachedActivity
  let sleepData = cachedSleep

  // Fetch activity if not cached
  // NOTE: Oura's daily_activity endpoint treats end_date as EXCLUSIVE,
  // so we must use targetDate+1 to get data for targetDate.
  if (!cachedActivity) {
    const nextDay = dayAfter(targetDate)
    const ouraRes = await fetch(
      `${OURA_BASE}/v2/usercollection/daily_activity?start_date=${targetDate}&end_date=${nextDay}`,
      { headers: { Authorization: `Bearer ${token}` } }
    )

    if (ouraRes.ok) {
      const { data: activities } = await ouraRes.json()
      if (activities?.length) {
        const a = activities[0]
        const row = {
          user_id:                      user.id,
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
        }
        const { data: upserted } = await supabase
          .from('oura_daily_activity')
          .upsert(row, { onConflict: 'user_id,day' })
          .select()
          .single()
        activityData = upserted
      }
    } else {
      console.error('oura activity api error:', ouraRes.status)
    }
  }

  // Fetch sleep if not cached
  if (!cachedSleep) {
    const sleepRes = await fetch(
      `${OURA_BASE}/v2/usercollection/daily_sleep?start_date=${targetDate}&end_date=${targetDate}`,
      { headers: { Authorization: `Bearer ${token}` } }
    )

    if (sleepRes.ok) {
      const { data: sleeps } = await sleepRes.json()
      if (sleeps?.length) {
        const s = sleeps[0]
        const sleepRow = {
          user_id:   user.id,
          day:       s.day,
          oura_id:   s.id,
          score:     s.score,
          synced_at: new Date().toISOString(),
        }
        const { data: upserted } = await supabase
          .from('oura_daily_sleep')
          .upsert(sleepRow, { onConflict: 'user_id,day' })
          .select()
          .single()
        sleepData = upserted
      }
    } else {
      console.error('oura sleep api error:', sleepRes.status)
    }
  }

  return json({ data: activityData, sleep: sleepData, source: 'oura' })
})
