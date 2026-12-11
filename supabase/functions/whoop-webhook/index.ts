// whoop-webhook — PUSH delivery from Whoop (v2 webhooks).
//
// MUST be deployed with --no-verify-jwt: Whoop sends no Supabase JWT.
// Registered on the Whoop developer dashboard (app settings → Webhook URL,
// model version v2) as …/functions/v1/whoop-webhook.
//
// Auth: every delivery is signed. X-WHOOP-Signature is
// base64(HMAC-SHA256(X-WHOOP-Signature-Timestamp + raw body)) keyed with the
// app's client secret (whoop.ts verifyWhoopSignature). Unsigned or
// mis-signed POSTs are refused before anything else happens, and so is a
// signed one whose timestamp is over five minutes off (a replay).
//
// Payload: { user_id, id, type, trace_id }. workout.updated (also sent for a
// new workout, and again once Whoop finishes scoring it) → fetch + ingest;
// workout.deleted → take it back out. Sleep and recovery events are ignored —
// sleep comes from Eight Sleep.
//
// Whoop retries a non-2xx five times over about an hour, so the reply goes
// out first and the work runs after it (EdgeRuntime.waitUntil), as in
// strava-webhook. A failure is logged to integration_events; sync-whoop (app
// open, nightly) re-reads the window and picks up whatever it missed.

import { verifyWhoopSignature } from '../_shared/whoop.ts'
import {
  WhoopAuthError, WhoopRateLimited, deleteWhoopWorkout, fetchWhoopWorkout, getWhoopIntegrationByWhoopUser,
  ingestWhoopWorkout, logWhoopEvent, type WhoopIntegration,
} from '../_shared/whoopIngest.ts'

const UNAUTHORIZED_LOG_INTERVAL_MS = 10 * 60 * 1000
let lastUnauthorizedLogAt = 0
let suppressedUnauthorized = 0

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 })

  const startedAt = Date.now()
  const log = (kind: string, userId: string | null, extra: Record<string, unknown> = {}) =>
    logWhoopEvent(userId, kind, { ...extra, latency_ms: Date.now() - startedAt })

  const secret = Deno.env.get('WHOOP_CLIENT_SECRET') ?? ''
  const raw = await req.text()
  if (!secret) {
    // Refuse to run open: unsigned deliveries could spend the API budget.
    await log('webhook_error', null, { reason: 'WHOOP_CLIENT_SECRET not set' })
    return new Response('OK', { status: 200 })
  }
  const valid = await verifyWhoopSignature(
    secret,
    req.headers.get('X-WHOOP-Signature-Timestamp'),
    raw,
    req.headers.get('X-WHOOP-Signature'),
    startedAt,
  )
  if (!valid) {
    // Public endpoint: one row per interval (per isolate), not one per POST,
    // so a flood can't grow integration_events without bound.
    const now = Date.now()
    if (now - lastUnauthorizedLogAt >= UNAUTHORIZED_LOG_INTERVAL_MS) {
      lastUnauthorizedLogAt = now
      await log('webhook_unauthorized', null, { suppressed: suppressedUnauthorized })
      suppressedUnauthorized = 0
    } else {
      suppressedUnauthorized++
    }
    return new Response('Unauthorized', { status: 401 })
  }

  let e: Record<string, unknown>
  try { e = JSON.parse(raw) } catch {
    await log('webhook_invalid', null, { reason: 'malformed_json' })
    return new Response('OK', { status: 200 })
  }
  if ((typeof e?.user_id !== 'number' && typeof e?.user_id !== 'string') ||
      (typeof e?.id !== 'string' && typeof e?.id !== 'number') || typeof e?.type !== 'string') {
    await log('webhook_invalid', null, { reason: 'bad_shape' })
    return new Response('OK', { status: 200 })
  }
  const type = e.type as string
  const objectId = String(e.id)
  const traceId = typeof e.trace_id === 'string' ? e.trace_id : null

  const integ = await getWhoopIntegrationByWhoopUser(e.user_id as string | number)
  if (!integ) {
    await log('webhook_skipped', null, { reason: 'unknown_user', type, id: objectId, trace_id: traceId })
    return new Response('OK', { status: 200 })
  }
  if (type !== 'workout.updated' && type !== 'workout.deleted') {
    await log('webhook_skipped', integ.user_id, { type, id: objectId, trace_id: traceId })
    return new Response('OK', { status: 200 })
  }

  const work = processWorkout(integ, type, objectId, traceId, log)
  const runtime = (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime
  if (runtime?.waitUntil) runtime.waitUntil(work)
  else await work // local `supabase functions serve` / plain Deno
  return new Response('OK', { status: 200 })
})

async function processWorkout(
  integ: WhoopIntegration,
  type: string,
  workoutId: string,
  traceId: string | null,
  log: (kind: string, userId: string | null, extra?: Record<string, unknown>) => Promise<void>,
): Promise<void> {
  try {
    // A delete reports what it did, and why when it kept the row the user
    // added to (planSourceDelete).
    let result: Record<string, unknown>
    if (type === 'workout.deleted') {
      result = { ...await deleteWhoopWorkout(integ.user_id, workoutId) }
    } else {
      const w = await fetchWhoopWorkout(integ, workoutId)
      // Gone by the time we asked: deleted in between.
      result = w
        ? { outcome: await ingestWhoopWorkout(integ.user_id, w) }
        : { ...await deleteWhoopWorkout(integ.user_id, workoutId) }
    }
    await log('webhook_processed', integ.user_id, { type, id: workoutId, ...result, trace_id: traceId })
  } catch (err) {
    const msg = String(err instanceof Error ? err.message : err)
    if (err instanceof WhoopAuthError) {
      await log('auth_expired', integ.user_id, { type, id: workoutId, error: msg })
    } else if (err instanceof WhoopRateLimited) {
      await log('webhook_error', integ.user_id, { type, id: workoutId, reason: 'rate_limited' })
    } else {
      await log('webhook_error', integ.user_id, { type, id: workoutId, error: msg.slice(0, 300), trace_id: traceId })
    }
  }
}
