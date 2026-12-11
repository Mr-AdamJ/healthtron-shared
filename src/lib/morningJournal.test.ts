// Morning Journal: one shortcut, a new Apple Journal entry on every tap, the
// card hidden only for the day it was hidden, and nothing kept but that day
// and the setup ticks (on this phone).

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { installLocalStorage } from '../test/fakeSupabase'
import {
  HIDDEN_KEY, JOURNAL_URL, LEGACY_STARTED_KEY, SETUP_KEY,
  cardState, forgetStartedDay, hideUntilTomorrow, readSetup, shortcutUrl,
  show, snapshot, stateFor, subscribe, writeSetup,
} from './morningJournal'

let store: Map<string, string>
beforeEach(() => { store = installLocalStorage() })

describe('links', () => {
  it('encodes the shortcut name', () => {
    expect(shortcutUrl('Morning Journal')).toBe('shortcuts://run-shortcut?name=Morning%20Journal')
  })
  it('the card always runs Morning Journal: a new entry on every tap', () => {
    expect(JOURNAL_URL).toBe('shortcuts://run-shortcut?name=Morning%20Journal')
  })
})

describe('cardState', () => {
  it('is shown with nothing stored', () => {
    expect(cardState('2026-12-03', null)).toBe('shown')
  })
  it('is hidden only on the day it was hidden', () => {
    expect(cardState('2026-12-03', '2026-12-03')).toBe('hidden')
    expect(cardState('2026-12-04', '2026-12-03')).toBe('shown')
  })
})

describe('hide until tomorrow', () => {
  it('lasts the day; Show brings the card back', () => {
    hideUntilTomorrow('2026-12-03')
    expect(stateFor('2026-12-03')).toBe('hidden')
    expect(stateFor('2026-12-04')).toBe('shown')
    show()
    expect(stateFor('2026-12-03')).toBe('shown')
    expect(store.has(HIDDEN_KEY)).toBe(false)
  })

  it('ignores a stored value that is not a day', () => {
    store.set(HIDDEN_KEY, JSON.stringify({ day: '2026-12-03' }))
    expect(stateFor('2026-12-03')).toBe('shown')
    store.set(HIDDEN_KEY, 'not json')
    expect(stateFor('2026-12-03')).toBe('shown')
  })

  it('keeps only the day, nothing else', () => {
    store.clear()
    hideUntilTomorrow('2026-12-03')
    expect([...store.entries()]).toEqual([[HIDDEN_KEY, '"2026-12-03"']])
  })
})

describe('the two-shortcut version', () => {
  it('its last-tap day is forgotten', () => {
    store.set(LEGACY_STARTED_KEY, '"2026-12-03"')
    forgetStartedDay()
    expect(store.has(LEGACY_STARTED_KEY)).toBe(false)
  })
})

describe('setup ticks', () => {
  it('round-trips known steps and drops anything else', () => {
    writeSetup({ shortcuts: true, lock: false })
    expect(readSetup()).toEqual({ shortcuts: true })
    store.set(SETUP_KEY, JSON.stringify({ shortcuts: 'yes', ai: true, other: true }))
    expect(readSetup()).toEqual({ ai: true })
    store.set(SETUP_KEY, JSON.stringify([true]))
    expect(readSetup()).toEqual({})
  })
})

describe('subscribe', () => {
  it('tells listeners of every change, and the snapshot moves with it', () => {
    const fn = vi.fn()
    const off = subscribe(fn)
    const before = snapshot()
    hideUntilTomorrow('2026-12-03')
    const hidden = snapshot()
    show()
    writeSetup({ shortcuts: true })
    expect(fn).toHaveBeenCalledTimes(3)
    expect(hidden).not.toBe(before)
    expect(snapshot()).not.toBe(hidden)
    off()
    hideUntilTomorrow('2026-12-04')
    expect(fn).toHaveBeenCalledTimes(3)
  })
})
