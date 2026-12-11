import { describe, it, expect } from 'vitest'
import {
  addDays,
  authErrorCode,
  refreshRefusalIsDead,
  routineSyncStart,
  GAP_FILL_MAX_DAYS,
} from '../../supabase/functions/_shared/eightSleepRules.ts'

describe('routineSyncStart', () => {
  const END = '2026-12-05'

  it('uses the trailing window when the newest night is inside it', () => {
    expect(routineSyncStart(END, 7, '2026-12-04')).toBe('2026-11-29')
    expect(routineSyncStart(END, 2, '2026-12-05')).toBe('2026-12-04')
  })

  it('uses the trailing window when nothing is stored yet', () => {
    expect(routineSyncStart(END, 7, null)).toBe('2026-11-29')
  })

  it('reaches back to the newest stored night after an outage', () => {
    // Last night stored 11-28, reconnected a week later.
    expect(routineSyncStart(END, 7, '2026-11-28')).toBe('2026-11-28')
    // The app's on-open sync asks for 2 days and still fills the gap.
    expect(routineSyncStart(END, 2, '2026-11-28')).toBe('2026-11-28')
  })

  it(`never reaches back more than ${GAP_FILL_MAX_DAYS} days`, () => {
    expect(routineSyncStart(END, 7, '2026-06-01')).toBe(addDays(END, -(GAP_FILL_MAX_DAYS - 1)))
    expect(routineSyncStart(END, 7, '2026-06-01')).toBe('2026-10-07')
  })
})

describe('authErrorCode', () => {
  it("reads Eight Sleep's error code", () => {
    expect(authErrorCode({ status: 400, code: 'BadRequest', error: 'invalid_grant' })).toBe('invalid_grant')
    expect(authErrorCode({ status: 401, code: 'Unauthorized', error: 'invalid_client' })).toBe('invalid_client')
  })

  it('returns nothing that is not a short code', () => {
    expect(authErrorCode(null)).toBeNull()
    expect(authErrorCode('invalid_grant')).toBeNull()
    expect(authErrorCode({ error: { message: 'x' } })).toBeNull()
    expect(authErrorCode({ error: 'Some Sentence With Spaces' })).toBeNull()
    expect(authErrorCode({ error: 'a'.repeat(41) })).toBeNull()
  })
})

describe('refreshRefusalIsDead', () => {
  it('invalid_grant means the session is over: reconnect', () => {
    expect(refreshRefusalIsDead(400, 'invalid_grant')).toBe(true)
  })

  it('invalid_client is the app’s credentials, not the user’s connection', () => {
    expect(refreshRefusalIsDead(401, 'invalid_client')).toBe(false)
  })

  it('a bare 400/401 still reads as dead; other statuses do not', () => {
    expect(refreshRefusalIsDead(400, null)).toBe(true)
    expect(refreshRefusalIsDead(401, null)).toBe(true)
    expect(refreshRefusalIsDead(500, null)).toBe(false)
  })
})
