// Keeps one account's on-device data away from another's, without ever
// deleting any of it.
//
// The stores cache to localStorage under keys that don't name a user, and
// some seed an empty account from that cache. So before a different account
// may use this device, the previous one's data has to be out of the way —
// on disk and in the stores' memory. A switch therefore takes a reload:
//
//   1. checkAccount (App's auth listener) sees a different user, leaves a
//      marker and says 'switch'. App reloads without rendering that user.
//   2. finishAccountSwitch (main.tsx, before the first render, so before any
//      store has read its cache) sets the old account's data aside under its
//      user id, and puts back whatever was set aside for the new one.
//
// ALL of it is set aside, not only what looks unsaved. Sets, journal edits
// and settings whose upload failed exist only here, and an emptied device is
// a danger to the server's copy too: persistUserSettings uploads the local
// plan, targets and personal info together, blank ones included.
//
// The rule every step follows: a value is removed from one key only once
// it's readable under the other. The app can be killed between any two
// steps; the marker makes the next open carry on.
//
// Signing out, or back in as the same user, touches nothing.

const OWNER_KEY = 'account_owner'
const SWITCH_KEY = 'account_switch_to'
const KEPT_PREFIX = 'account_kept_'

/** Not account data: Supabase's session, and this module's own keys. */
const SPARED_PREFIXES = ['sb-', 'account_']

/** The user this page has been running as: whose data the stores' memory
 *  holds. Never changes once set; a different user means a reload. */
let _pageUser: string | null = null
/** A switch was tried on this page load and couldn't be done. */
let _switchFailed = false

function readOwner(): string | null {
  try { return localStorage.getItem(OWNER_KEY) } catch { return null }
}

/** False when the session belongs to someone other than the data this page
 *  holds, in the moment before a switch reloads it. lib/supabase checks this
 *  wherever a store asks who's signed in, so a pending save can't go out
 *  under the wrong account. */
export function isPageAccount(userId: string): boolean {
  if (_pageUser !== null) return _pageUser === userId
  const owner = readOwner()
  return owner === null || owner === userId
}

/** Call with every session, before anything renders or syncs for it.
 *  'switch': reload and do nothing else. 'blocked': the data can't be moved
 *  out of the way (storage full), so this user can't come in. */
export function checkAccount(userId: string): 'ok' | 'switch' | 'blocked' {
  const owner = readOwner()
  // Part of their data is still set aside: running without it could upload
  // blanks over the server's copy. The next open tries again.
  if (_switchFailed && hasKept(userId)) return 'blocked'
  if (isPageAccount(userId) && (owner === null || owner === userId)) {
    _pageUser = userId
    // No owner yet (the first open with this check): the data is theirs.
    if (owner === null) {
      try { localStorage.setItem(OWNER_KEY, userId) } catch { /* unavailable */ }
    }
    return 'ok'
  }
  if (_switchFailed) return 'blocked'
  // Another tab already switched the disk over; only this page is behind.
  if (owner === userId) return 'switch'
  try {
    if (owner === null && _pageUser !== null) localStorage.setItem(OWNER_KEY, _pageUser)
    localStorage.setItem(SWITCH_KEY, userId)
    return 'switch'
  } catch {
    // Without the marker the reload would only end up back here.
    return 'blocked'
  }
}

/** Finish a switch checkAccount started. Call before the first render. */
export function finishAccountSwitch(): void {
  let to: string | null
  try { to = localStorage.getItem(SWITCH_KEY) } catch { return }
  if (!to) return
  try {
    const from = localStorage.getItem(OWNER_KEY)
    if (from && from !== to) {
      setAside(from)
      localStorage.setItem(OWNER_KEY, to)
    }
    putBack(to)
    localStorage.removeItem(SWITCH_KEY)
  } catch (err) {
    console.error('[account] switch failed:', err)
    _switchFailed = true
  }
}

function keysWhere(test: (key: string) => boolean): string[] {
  const keys: string[] = []
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)
    if (key !== null && test(key)) keys.push(key)
  }
  return keys
}

function hasKept(userId: string): boolean {
  try { return keysWhere(k => k.startsWith(`${KEPT_PREFIX}${userId}/`)).length > 0 } catch { return false }
}

/** Copy, check the copy, then remove the original. */
function move(from: string, to: string): void {
  const value = localStorage.getItem(from)
  if (value === null) return
  localStorage.setItem(to, value)
  if (localStorage.getItem(to) !== value) throw new Error(`could not copy ${from}`)
  localStorage.removeItem(from)
}

/** Move the live data under its owner's id: all of it, or none. */
function setAside(owner: string): void {
  const prefix = `${KEPT_PREFIX}${owner}/`
  const moved: string[] = []
  try {
    for (const key of keysWhere(k => !SPARED_PREFIXES.some(p => k.startsWith(p)))) {
      // Another tab finished this same switch: what's live now isn't theirs.
      if (localStorage.getItem(OWNER_KEY) !== owner) return
      move(key, prefix + key)
      moved.push(key)
    }
  } catch (err) {
    // No room for a second copy. Undo, so the owner finds everything where
    // it was. In reverse, each step has the room its move had.
    for (const key of moved.reverse()) move(prefix + key, key)
    localStorage.removeItem(SWITCH_KEY)
    throw err
  }
}

/** Put back what was set aside for `userId`. */
function putBack(userId: string): void {
  const prefix = `${KEPT_PREFIX}${userId}/`
  for (const kept of keysWhere(k => k.startsWith(prefix))) {
    const key = kept.slice(prefix.length)
    const live = localStorage.getItem(key)
    // Never over newer live data. (Equal: stopped halfway through this one.)
    if (live !== null && live !== localStorage.getItem(kept)) continue
    try {
      move(kept, key)
    } catch {
      // No room for two copies, and the owner has to get in: swap through
      // memory. The shorter key always fits where the longer one was.
      const value = localStorage.getItem(kept)
      if (value === null) continue
      localStorage.removeItem(kept)
      try {
        localStorage.setItem(key, value)
      } catch (err) {
        localStorage.setItem(kept, value)
        throw err
      }
    }
  }
}
