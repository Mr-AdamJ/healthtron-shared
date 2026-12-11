// Each account's home time zone: what the app calls "today", and the day a
// workout belongs to when its source sends no time zone (Hevy). Saved in
// user_settings.tz; the app writes it at first-time setup and in Settings ›
// Personal Information. It's the person's home, not where the phone happens to
// be, so a trip doesn't split one evening across two days.
//
// Used by the app (src/lib/dates.ts) and the server functions.

/** The column's default, and what every account ran on before the setting. */
export const DEFAULT_ZONE = 'America/Los_Angeles'

/** `tz` when it's a zone this device knows, else null. */
export function validZone(tz: unknown): string | null {
  if (typeof tz !== 'string' || !tz) return null
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return tz
  } catch {
    return null
  }
}

/** The account's home zone, read over PostgREST. A failed read must never
 *  stop a workout from being stored, so it falls back to the default. */
export async function getHomeZone(
  rest: (path: string, method: string, body?: unknown) => Promise<{ status: number; data: unknown }>,
  userId: string,
): Promise<string> {
  try {
    const res = await rest(`user_settings?select=tz&user_id=eq.${userId}&limit=1`, 'GET', undefined)
    const rows = Array.isArray(res.data) ? res.data as Array<{ tz?: unknown }> : []
    return validZone(rows[0]?.tz) ?? DEFAULT_ZONE
  } catch {
    return DEFAULT_ZONE
  }
}
