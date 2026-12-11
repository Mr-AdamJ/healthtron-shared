import { describe, it, expect } from 'vitest'
import { backupAlertFrom, type BackupEventRow } from './backupStatus'

const NOW = Date.parse('2026-09-28T16:00:00Z')
const hoursAgo = (h: number) => new Date(NOW - h * 3600_000).toISOString()
// Newest first, like the Dashboard query.
const ev = (kind: string, h: number): BackupEventRow => ({ kind, created_at: hoursAgo(h) })

describe('backupAlertFrom', () => {
  it('stays quiet before backups were ever set up', () => {
    expect(backupAlertFrom([], NOW)).toBeNull()
  })

  it('stays quiet after a recent success', () => {
    expect(backupAlertFrom([ev('backup_ok', 5), ev('backup_ok', 29)], NOW)).toBeNull()
  })

  it('reports a failed run', () => {
    expect(backupAlertFrom([ev('backup_failed', 5), ev('backup_ok', 29)], NOW)).toMatch(/failed/)
  })

  it('clears once a later run succeeds', () => {
    expect(backupAlertFrom([ev('backup_ok', 2), ev('backup_failed', 26)], NOW)).toBeNull()
  })

  it('reports runs that silently stopped — no failure event, just an old success', () => {
    expect(backupAlertFrom([ev('backup_ok', 72)], NOW)).toMatch(/No database backup in 3 days/)
  })

  it('tolerates one missed night', () => {
    expect(backupAlertFrom([ev('backup_ok', 40)], NOW)).toBeNull()
  })

  it('falls back to staleness once a failure is over a week old', () => {
    expect(backupAlertFrom([ev('backup_failed', 8 * 24), ev('backup_ok', 9 * 24)], NOW)).toMatch(/in 9 days/)
  })

  it('reports when every run so far has failed', () => {
    expect(backupAlertFrom([ev('backup_failed', 8 * 24)], NOW)).toMatch(/succeeded yet/)
  })
})
