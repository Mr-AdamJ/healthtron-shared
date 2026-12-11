import { safeGetJSON, safeSetItem } from './storage'

/**
 * Last-known values for views that would otherwise start blank on every open
 * and fill in one by one as their fetches land (the Recovery card,
 * today's activity, the Insights tiles, …). The view shows the stored value
 * at once and replaces it when its fetch returns, then stores the new one.
 *
 * One entry per slot, stored with the key it was fetched for (a date, an
 * activity id, a date + type); a read for any other key misses, so a value
 * never shows against the wrong day. A miss is `undefined`; a stored `null`
 * is a real answer ("no night recorded"), not a miss.
 */
const PREFIX = 'healthtron_last_'

export function readLast<T>(slot: string, key = ''): T | undefined {
  const entry = safeGetJSON<{ key: string; value: T }>(PREFIX + slot)
  return entry && entry.key === key ? entry.value : undefined
}

export function writeLast<T>(slot: string, key: string, value: T): void {
  safeSetItem(PREFIX + slot, JSON.stringify({ key, value }))
}
