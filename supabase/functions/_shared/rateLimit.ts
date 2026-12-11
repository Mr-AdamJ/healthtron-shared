// Shared per-user daily rate limit for AI endpoints (analyze-meal,
// analyze-meal-text). Check *before* calling the upstream provider and
// increment only on successful completion so transient failures don't burn
// quota.

// The real client type, from the same pinned version the callers import. A
// hand-written structural stand-in used to live here; checking the real client
// against it was both wrong (it declared Promise where supabase-js returns
// thenable builders) and too deep for tsc (TS2589), which is why CI once had
// to skip `deno check` for analyze-meal(-text). Type-only: no runtime import.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.117.2'

type ServiceClient = SupabaseClient

export const AI_DAILY_LIMIT = Number(Deno.env.get('AI_DAILY_LIMIT') ?? 50)

/** Returns true if the user is still within their daily quota. */
export async function checkAiQuota(
  service: ServiceClient,
  userId: string,
): Promise<boolean> {
  const today = new Date().toISOString().slice(0, 10)
  const { data, error } = await service
    .from('ai_usage')
    .select('count')
    .eq('user_id', userId)
    .eq('day', today)
    .maybeSingle()
  if (error) {
    // Fail open — quota bookkeeping should not break analysis if the DB is
    // briefly unreachable. The increment call will re-attempt logging.
    console.error('ai_usage check failed:', error.message)
    return true
  }
  return (data?.count ?? 0) < AI_DAILY_LIMIT
}

/** Atomically increment today's counter for the user. */
export async function incrementAiUsage(
  service: ServiceClient,
  userId: string,
): Promise<void> {
  const { error } = await service.rpc('increment_ai_usage', { p_user_id: userId })
  if (error) console.error('increment_ai_usage failed:', error.message)
}
