import { describe, it, expect, beforeEach } from 'vitest'
import { installLocalStorage } from '../test/fakeSupabase'
import { readLast, writeLast } from './lastValue'

beforeEach(() => { installLocalStorage() })

describe('lastValue', () => {
  it('returns the stored value only for the key it was stored with', () => {
    writeLast('recovery', '2026-09-29', { score: 88 })
    expect(readLast('recovery', '2026-09-29')).toEqual({ score: 88 })
    expect(readLast('recovery', '2026-09-28')).toBeUndefined()
  })

  it('keeps a stored null apart from a miss', () => {
    writeLast('recovery', '2026-09-29', null)
    expect(readLast('recovery', '2026-09-29')).toBeNull()
    expect(readLast('ondeck_activity', '2026-09-29')).toBeUndefined()
  })

  it('holds one entry per slot', () => {
    writeLast('recovery', '2026-09-28', 1)
    writeLast('recovery', '2026-09-29', 2)
    expect(readLast('recovery', '2026-09-28')).toBeUndefined()
    expect(readLast('recovery', '2026-09-29')).toBe(2)
  })
})
