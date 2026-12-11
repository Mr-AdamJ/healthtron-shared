// This project's own Supabase keys, as the platform hands them to a function.
//
// Supabase is retiring its first kind of key (SUPABASE_SERVICE_ROLE_KEY and
// SUPABASE_ANON_KEY, long JWTs) in early 2027. The second kind (sb_secret_… and
// sb_publishable_…) arrives as a JSON object of named keys. Use the second kind,
// and the first only on an older project that hasn't made new keys yet: a
// retired key is still handed to the function, but no longer works.

declare const Deno: { env: { get(name: string): string | undefined } }

/** The "default" new-style key (or the first there is), else the old-style one. */
export function pickKey(newKeys: string | undefined, oldKey: string | undefined): string {
  try {
    const named = JSON.parse(newKeys || '{}') as Record<string, string>
    const key = named.default || Object.values(named)[0]
    if (key) return key
  } catch {
    // Not the JSON we expect: fall back to the old key.
  }
  return oldKey ?? ''
}

/** Full access to the database. Never send it to the browser. */
export const serviceKey = (): string =>
  pickKey(Deno.env.get('SUPABASE_SECRET_KEYS'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'))

/** The public key the app itself uses. */
export const publicKey = (): string =>
  pickKey(Deno.env.get('SUPABASE_PUBLISHABLE_KEYS'), Deno.env.get('SUPABASE_ANON_KEY'))

/** Headers for calling the project as the server. New-style keys aren't JWTs,
 *  so they go in `apikey` only: as a Bearer token they'd be refused. */
export function keyHeaders(key: string): Record<string, string> {
  return key.startsWith('sb_') ? { apikey: key } : { apikey: key, Authorization: `Bearer ${key}` }
}
