/**
 * Safe localStorage helpers — handle quota errors, parse failures,
 * and environments where localStorage is unavailable (private browsing).
 */

/** Write to localStorage, silently ignoring quota or access errors. */
export function safeSetItem(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    // Quota exceeded or localStorage unavailable — continue without caching
  }
}

/** Read and parse JSON from localStorage. Returns null on any failure. */
export function safeGetJSON<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key)
    return raw ? JSON.parse(raw) as T : null
  } catch {
    return null
  }
}

/**
 * Remove all localStorage keys matching a prefix.
 * Used to prune date-keyed caches (e.g. meals per day).
 */
export function removeByPrefix(prefix: string): void {
  try {
    const keys: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key?.startsWith(prefix)) keys.push(key)
    }
    keys.forEach(k => localStorage.removeItem(k))
  } catch {
    // localStorage unavailable
  }
}
