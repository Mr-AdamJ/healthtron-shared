// Receives GitHub Actions outcomes and records them in integration_events, so
// the Dashboard can surface failures through the one channel the user
// actually checks daily; GitHub's and Vercel's failure emails are easy to
// miss. Two subjects:
//   deploy (default)  .github/workflows/verify-deploy.yml
//                     → provider='vercel', kind='deploy_ok' | 'deploy_failed'
//   backup            .github/workflows/backup.yml (nightly database backup)
//                     → provider='backup', kind='backup_ok' | 'backup_failed'
//
// Rows are written with the app user's id (single-user app) so the client can
// read them under integration_events' select-own RLS policy.

import { createClient } from 'npm:@supabase/supabase-js@2.117.2'
import { serviceKey } from '../_shared/keys.ts'

/** Constant-time string comparison to prevent timing attacks.
 *  Same local-copy pattern as sync-oura-nightly / strava-webhook. */
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  const enc = new TextEncoder()
  const bufA = enc.encode(a)
  const bufB = enc.encode(b)
  let mismatch = 0
  for (let i = 0; i < bufA.length; i++) mismatch |= bufA[i] ^ bufB[i]
  return mismatch === 0
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405)

  // Inbound auth: CRON_SHARED_SECRET (owned by us, survives Supabase managed
  // key rotations), never SUPABASE_SERVICE_ROLE_KEY. Same contract as
  // sync-oura-nightly / monitor-strava-health; the caller here is a GitHub
  // Actions workflow holding the secret as a repo secret.
  const token = (req.headers.get('Authorization') ?? '').replace('Bearer ', '')
  const expected = Deno.env.get('CRON_SHARED_SECRET') ?? ''
  if (!token || !expected || !timingSafeEqual(token, expected)) {
    return json({ error: 'unauthorized' }, 401)
  }

  let body: {
    subject?: unknown; status?: unknown; sha?: unknown; run_url?: unknown; reason?: unknown
    bytes?: unknown; tables?: unknown; rows?: unknown
  }
  try { body = await req.json() } catch { return json({ error: 'invalid_json' }, 400) }

  const subject = body.subject ?? 'deploy'
  if (subject !== 'deploy' && subject !== 'backup') {
    return json({ error: 'invalid_subject', message: "subject must be 'deploy' or 'backup'" }, 400)
  }
  if (body.status !== 'ok' && body.status !== 'failed') {
    return json({ error: 'invalid_status', message: "status must be 'ok' or 'failed'" }, 400)
  }
  const sha = typeof body.sha === 'string' && /^[0-9a-f]{7,40}$/.test(body.sha) ? body.sha : null
  const run_url = typeof body.run_url === 'string' ? body.run_url.slice(0, 500) : null
  const reason = typeof body.reason === 'string' ? body.reason.slice(0, 500) : null
  const count = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null)

  const service = createClient(
    Deno.env.get('SUPABASE_URL')!,
    serviceKey(),
  )

  // Attribute the event to the app user so the client's select-own RLS policy
  // lets the Dashboard read it. Single-user app: first user_settings row.
  const { data: settingsRow } = await service
    .from('user_settings')
    .select('user_id')
    .limit(1)
    .maybeSingle()

  const { error } = await service.from('integration_events').insert(
    subject === 'backup'
      ? {
          provider: 'backup',
          kind: `backup_${body.status}`,
          user_id: settingsRow?.user_id ?? null,
          payload: { run_url, reason, bytes: count(body.bytes), tables: count(body.tables), rows: count(body.rows) },
        }
      : {
          provider: 'vercel',
          kind: `deploy_${body.status}`,
          user_id: settingsRow?.user_id ?? null,
          payload: { sha, run_url, reason },
        },
  )
  if (error) {
    console.error('integration_events insert failed:', error.message)
    return json({ error: 'db_error' }, 500)
  }

  return json({ ok: true })
})
