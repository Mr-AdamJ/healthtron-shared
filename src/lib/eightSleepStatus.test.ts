import { describe, it, expect } from 'vitest'
import { eightSleepAlertFrom, type EightSleepEventRow, type EightSleepNightRow } from './eightSleepStatus'

// Sunday 2026-09-27, 18:00 PDT.
const NOW = Date.parse('2026-09-28T01:00:00Z')
const hoursAgo = (h: number) => new Date(NOW - h * 3600_000).toISOString()
// Newest first, like the Dashboard query.
const ev = (kind: string, h: number, source = 'cron'): EightSleepEventRow => ({ kind, created_at: hoursAgo(h), payload: { source } })
const night = (day: string, sleepEnd: string | null): EightSleepNightRow => ({ day, sleep_end: sleepEnd, presence_end: null })

// This morning's night: ended 06:22 PDT, synced at 10:00 PDT.
const LAST_NIGHT = night('2026-09-27', '2026-09-27T13:22:00Z')
const SYNCED_THIS_MORNING = ev('sync_ok', 8)

describe('eightSleepAlertFrom', () => {
  it('stays quiet when last night arrived', () => {
    expect(eightSleepAlertFrom([SYNCED_THIS_MORNING], LAST_NIGHT, NOW)).toBeNull()
  })

  it('stays quiet before the first logged run (just deployed, or just connected)', () => {
    expect(eightSleepAlertFrom([], null, NOW)).toBeNull()
    expect(eightSleepAlertFrom([], LAST_NIGHT, NOW)).toBeNull()
  })

  it('asks for a reconnect when the sign-in expired', () => {
    expect(eightSleepAlertFrom([ev('sync_reconnect_required', 9), ev('sync_ok', 33)], LAST_NIGHT, NOW))
      .toMatch(/needs reconnecting/)
  })

  it('reports a failed sync until a later one succeeds', () => {
    expect(eightSleepAlertFrom([ev('sync_error', 9), ev('sync_ok', 33)], LAST_NIGHT, NOW)).toMatch(/sync failed/)
    expect(eightSleepAlertFrom([ev('sync_ok', 1), ev('sync_error', 9)], LAST_NIGHT, NOW)).toBeNull()
  })

  it('reports a nightly run that silently stopped', () => {
    expect(eightSleepAlertFrom([ev('sync_ok', 50)], LAST_NIGHT, NOW))
      .toBe("The nightly Eight Sleep sync hasn't run since Friday — it may have stopped.")
  })

  it("doesn't let app-open syncs hide a stopped nightly run", () => {
    // The app kept last night current, but the cron hasn't logged in 50h.
    const events = [ev('sync_ok', 2, 'app'), ev('sync_ok', 26, 'app'), ev('sync_ok', 50)]
    expect(eightSleepAlertFrom(events, LAST_NIGHT, NOW)).toMatch(/nightly Eight Sleep sync hasn't run since Friday/)
  })

  it('reports a nightly run that never ran, once app syncs span more than 36h', () => {
    expect(eightSleepAlertFrom([ev('sync_ok', 3, 'app'), ev('sync_ok', 40, 'app')], LAST_NIGHT, NOW))
      .toMatch(/hasn't run recently/)
    expect(eightSleepAlertFrom([ev('sync_ok', 3, 'app')], LAST_NIGHT, NOW)).toBeNull()
  })

  it('reports a failed app-open sync like a failed nightly one', () => {
    expect(eightSleepAlertFrom([ev('sync_error', 1, 'app'), ev('sync_ok', 9)], LAST_NIGHT, NOW)).toMatch(/sync failed/)
  })

  it('reports nights the Pod missed while the sync keeps running', () => {
    // Newest night ended Friday morning; Saturday's and Sunday's never came.
    const friday = night('2026-09-25', '2026-09-25T13:40:00Z')
    expect(eightSleepAlertFrom([SYNCED_THIS_MORNING], friday, NOW))
      .toBe("No new Eight Sleep night since Friday morning. If you've slept at home since, check that the Pod is online.")
  })

  it('tolerates the normal gap between waking and the morning sync', () => {
    // 09:59 PDT Monday, a late wake-up: the 07:00 sync ran before Monday's
    // night ended and the 10:00 one hasn't yet, so the newest is still
    // Sunday's, which ended ~27.5h earlier.
    const mondayMorning = Date.parse('2026-09-28T16:59:00Z')
    expect(eightSleepAlertFrom([SYNCED_THIS_MORNING], LAST_NIGHT, mondayMorning)).toBeNull()
  })

  it('uses the day key when the night has no end time', () => {
    expect(eightSleepAlertFrom([SYNCED_THIS_MORNING], night('2026-09-20', null), NOW))
      .toMatch(/since Sep 20\./)
  })

  it('puts a reported problem ahead of missing nights', () => {
    const old = night('2026-09-20', '2026-09-20T13:00:00Z')
    expect(eightSleepAlertFrom([ev('sync_reconnect_required', 9)], old, NOW)).toMatch(/needs reconnecting/)
  })
})
