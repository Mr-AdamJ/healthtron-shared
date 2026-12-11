import { createClient, type User } from '@supabase/supabase-js'
import { isPageAccount } from './accountData'

const url = import.meta.env.VITE_SUPABASE_URL as string
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string

export const supabase = createClient(url, key)

/**
 * Ensure the access token is fresh before calling edge functions.
 * PostgREST auto-retries on 401 with a refreshed token, but
 * supabase.functions.invoke does not — so we refresh proactively.
 *
 * Uses a singleton promise to prevent concurrent refreshSession() calls,
 * which would race on Supabase's refresh-token rotation and destroy the session.
 */
let _refreshPromise: Promise<void> | null = null

export async function ensureFreshSession(): Promise<void> {
  // If a refresh is already in flight, wait for it instead of starting another
  if (_refreshPromise) return _refreshPromise

  const { data: { session } } = await supabase.auth.getSession()
  if (!session) return

  // Only refresh if the token expires within 60 seconds
  const expiresAt = session.expires_at ?? 0
  if (expiresAt - Math.floor(Date.now() / 1000) >= 60) return

  _refreshPromise = supabase.auth.refreshSession()
    .then(({ error }) => {
      if (error) console.error('[auth] session refresh failed:', error.message)
    })
    .finally(() => { _refreshPromise = null })

  return _refreshPromise
}

/** Get the current user or throw. Use in any store/lib that requires auth.
 *
 *  Reads the stored session (getSession refreshes an expired token first)
 *  rather than calling auth.getUser(), which asks the auth server on every
 *  call. Up to a dozen callers ran on each app open, and each paid that round
 *  trip before its own query. The server check adds nothing here: every query
 *  is authorized by row-level security against the same JWT.
 *
 *  A session for another account than this page's data (it's about to
 *  reload, see lib/accountData) counts as signed out, here and in getUserId:
 *  nothing this page holds may be saved under it. */
export async function ensureUser(): Promise<User> {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.user || !isPageAccount(session.user.id)) throw new Error('Not authenticated')
  return session.user
}

/** Get the current session user ID or return null (for read-only fallbacks). */
export async function getUserId(): Promise<string | null> {
  const { data: { session } } = await supabase.auth.getSession()
  const id = session?.user?.id
  return id && isPageAccount(id) ? id : null
}
