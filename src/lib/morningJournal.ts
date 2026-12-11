// Morning Journal: a card on Today that opens Apple Journal through one
// Shortcut the user makes once (Settings › Morning Journal):
//
//   Morning Journal  Open App › Journal, Create Journal Entry, then Nothing
//
// Every tap makes a new entry; more than one a day is fine. Create Journal
// Entry needs a message (the setup steps suggest "Today", with the current
// date as the title). Left blank, Shortcuts asks for the entry's text in a
// small box of its own instead. Filled in, Journal opens on the new entry and
// Edit starts writing; no Journal action opens an entry ready to type (seen on
// iOS 27). Ending the shortcut with Scripting › Nothing means it hands nothing
// back to the app that ran it, so iOS never asks to share its output; Nothing
// must be the last action.
//
// HealthTRON never sees what was written, or whether anything was. All it
// keeps is on this phone, in localStorage: the day the card was
// hidden, and the setup checklist's ticks. Nothing here goes to Supabase, and
// nothing reads journal content.

import { safeGetJSON, safeSetItem } from './storage'

export const HIDDEN_KEY = 'morning_journal_hidden'
export const SETUP_KEY = 'morning_journal_setup'
/** Where an earlier, two-shortcut version kept the day of the last tap. No
 *  longer used; forgetStartedDay() removes it. */
export const LEGACY_STARTED_KEY = 'morning_journal_started'

export const SHORTCUT = 'Morning Journal'

export type CardState = 'shown' | 'hidden'

const DAY = /^\d{4}-\d{2}-\d{2}$/

function readDay(key: string): string | null {
  const v = safeGetJSON<unknown>(key)
  return typeof v === 'string' && DAY.test(v) ? v : null
}

/** What the card shows on `today` (YYYY-MM-DD, at home). Hiding lasts only
 *  the day it was hidden on. */
export function cardState(today: string, hidden: string | null): CardState {
  return hidden === today ? 'hidden' : 'shown'
}

/** The link that runs a shortcut by name. Verified on iOS 27 from Safari and
 *  from the Home Screen app: one tap, no "Open in Shortcuts?" prompt. */
export function shortcutUrl(name: string): string {
  return `shortcuts://run-shortcut?name=${encodeURIComponent(name)}`
}

/** The card's one link: a new entry on every tap. */
export const JOURNAL_URL = shortcutUrl(SHORTCUT)

// A tiny store so the card and the setup screen agree without a reload (the
// settings drawer sits over a Today screen that stays mounted).
const listeners = new Set<() => void>()

export function subscribe(fn: () => void): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

function notify() {
  for (const fn of listeners) fn()
}

/** A primitive snapshot for useSyncExternalStore: it changes whenever the
 *  hidden day or the shortcut tick does. */
export function snapshot(): string {
  return `${readDay(HIDDEN_KEY) ?? ''}|${readSetup().shortcuts ? 1 : 0}`
}

export function stateFor(today: string): CardState {
  return cardState(today, readDay(HIDDEN_KEY))
}

/** Drop the last-tap day the two-shortcut version kept. */
export function forgetStartedDay(): void {
  try { localStorage.removeItem(LEGACY_STARTED_KEY) } catch { /* unavailable */ }
}

export function hideUntilTomorrow(today: string): void {
  safeSetItem(HIDDEN_KEY, JSON.stringify(today))
  notify()
}

export function show(): void {
  try { localStorage.removeItem(HIDDEN_KEY) } catch { /* unavailable */ }
  notify()
}

// One-time setup checklist. Ticks are the user's own note to self; nothing
// checks whether a step was really done.
export const SETUP_STEPS = [
  {
    id: 'shortcuts',
    title: 'Make the shortcut',
    body: 'In Shortcuts, make “Morning Journal”: Open App › Journal, then Create Journal Entry with a message such as “Today” (left blank, it asks for your text in a small box instead), then Nothing. The name must match exactly, and Nothing goes last.',
  },
  {
    id: 'lock',
    title: 'Lock Journal with Face ID',
    body: 'Settings › Apps › Journal › Lock Journal.',
  },
  {
    id: 'ai',
    title: 'Keep AI out',
    body: 'Leave Apple Intelligence off to be certain. Journaling Suggestions doesn’t read entries; turn it off too if you like.',
  },
  {
    id: 'export',
    title: 'Know where export lives',
    body: 'Settings › Apps › Journal › Export All Journal Entries saves a ZIP to Files.',
  },
] as const

export type SetupStepId = typeof SETUP_STEPS[number]['id']
export type SetupTicks = Partial<Record<SetupStepId, boolean>>

export function readSetup(): SetupTicks {
  const v = safeGetJSON<unknown>(SETUP_KEY)
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
  const ticks: SetupTicks = {}
  for (const { id } of SETUP_STEPS) {
    if ((v as Record<string, unknown>)[id] === true) ticks[id] = true
  }
  return ticks
}

export function writeSetup(ticks: SetupTicks): void {
  safeSetItem(SETUP_KEY, JSON.stringify(ticks))
  notify()
}
