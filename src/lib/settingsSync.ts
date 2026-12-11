// Shared rules for settings kept in localStorage and in Supabase (personal
// info, macro targets, schedule, workout plan, bedtime items, journal
// questions). Two ways of losing them, and what prevents each:
//
// - A device that hasn't read the server's copy yet (a new phone) holds
//   blanks or defaults, and an edit there saved those over the real ones.
//   Nothing is uploaded until a loadedFlag is set, and SettingsGate keeps
//   the editing screens closed until then.
// - An edit whose upload failed was replaced by the server's older copy on
//   the next sync. Edits are recorded on disk until their upload lands;
//   applyServer keeps them and tells the store to send them again.

const UNSENT_KEY = 'healthtron_settings_unsent'

interface Edit {
  at: string
  /** The server's value when the edit was made. */
  base: unknown
}

/** The server's value of each setting as this page last knew it. */
const _server: Record<string, unknown> = {}

function readEdits(): Record<string, Edit> {
  try {
    return JSON.parse(localStorage.getItem(UNSENT_KEY) ?? '{}') ?? {}
  } catch { return {} }
}

function writeEdits(edits: Record<string, Edit>) {
  try {
    if (Object.keys(edits).length === 0) localStorage.removeItem(UNSENT_KEY)
    else localStorage.setItem(UNSENT_KEY, JSON.stringify(edits))
  } catch { /* full: the upload still goes out */ }
}

const isBlank = (v: unknown) => v == null || (typeof v === 'object' && Object.keys(v).length === 0)

/** Equal as JSON, whatever the key order (jsonb reorders keys). */
function sameJson(a: unknown, b: unknown): boolean {
  if (isBlank(a) && isBlank(b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return a === b
  const x = a as Record<string, unknown>
  const y = b as Record<string, unknown>
  return Array.isArray(a) === Array.isArray(b)
    && [...new Set([...Object.keys(x), ...Object.keys(y)])].every(k => sameJson(x[k], y[k]))
}

/** The user changed these localStorage keys. Call before uploading them. */
export function markEdited(keys: string[]) {
  const edits = readEdits()
  const at = new Date().toISOString()
  for (const key of keys) edits[key] = { at, base: key in edits ? edits[key].base : _server[key] ?? null }
  writeEdits(edits)
}

/** Which of `keys` have an edit the server hasn't got. */
export function unsentOf(keys: string[]): string[] {
  const edits = readEdits()
  return keys.filter(key => key in edits)
}

/** An upload landed; `sent` is each key's raw localStorage value as sent.
 *  One edited again since stays unsent. */
export function markSent(sent: Record<string, string>) {
  const edits = readEdits()
  for (const [key, raw] of Object.entries(sent)) {
    _server[key] = JSON.parse(raw)
    if (localStorage.getItem(key) === raw) delete edits[key]
  }
  writeEdits(edits)
}

export interface BeforeRead { raw: string | null; unsent: boolean }

/** Take before starting the read that applyServer gets. */
export function beforeRead(key: string): BeforeRead {
  return { raw: localStorage.getItem(key), unsent: unsentOf([key]).length > 0 }
}

/** Take in the server's copy of one setting. True when this device has an
 *  edit the server still needs: it's kept, and the caller sends it again. */
export function applyServer(key: string, before: BeforeRead, value: unknown, updatedAt?: string | null): boolean {
  const raw = localStorage.getItem(key)
  const edits = readEdits()
  const edit = raw === null ? undefined : edits[key]
  if (edit) {
    // Changed elsewhere after this edit (or the edit did land and only the
    // reply was lost): the server's copy is the newer one. updatedAt covers
    // the whole row, so on its own it doesn't say that this value changed.
    const serverNewer = !sameJson(value, edit.base) && !!updatedAt && Date.parse(updatedAt) >= Date.parse(edit.at)
    if (!serverNewer) return true
  } else if (raw !== before.raw || (before.unsent && !(key in edits))) {
    return false // saved while the read was out, so the read may be older
  }
  if (!isBlank(value)) localStorage.setItem(key, JSON.stringify(value))
  _server[key] = value
  if (key in edits) {
    delete edits[key]
    writeEdits(edits)
  }
  return false
}

/** Runs uploads one after another, so an older one can't land last. */
export function oneAtATime(): (upload: () => Promise<void>) => Promise<void> {
  let last: Promise<void> = Promise.resolve()
  return upload => (last = last.catch(() => {}).then(upload))
}

/** Whether this page has read the server's copy. Starts false. */
export interface LoadedFlag {
  get: () => boolean
  set: () => void
  subscribe: (fn: () => void) => () => void
}

export function loadedFlag(): LoadedFlag {
  let loaded = false
  const listeners = new Set<() => void>()
  return {
    get: () => loaded,
    set: () => {
      if (loaded) return
      loaded = true
      listeners.forEach(fn => fn())
    },
    subscribe: fn => {
      listeners.add(fn)
      return () => { listeners.delete(fn) }
    },
  }
}
