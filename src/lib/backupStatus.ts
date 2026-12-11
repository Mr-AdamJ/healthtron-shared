// Nightly database backup health, for the Dashboard banner.
//
// .github/workflows/backup.yml reports every run through report-deploy into
// integration_events (provider='backup', kind='backup_ok' | 'backup_failed').
// Two failure shapes, and the second is the one that matters most:
//   1. a run failed — the workflow says so;
//   2. runs STOPPED — no event at all. GitHub can disable a scheduled
//      workflow, a secret can expire, a runner image can change; none of that
//      produces a failure report. Only the age of the last success shows it.

export interface BackupEventRow {
  kind: string
  created_at: string
}

const HOUR_MS = 60 * 60 * 1000
/** Nightly job: one missed night is noise, two is a pattern. */
const STALE_AFTER_MS = 48 * HOUR_MS
/** Beyond this a failure has either been dealt with or is covered by staleness. */
const FAILURE_VISIBLE_MS = 7 * 24 * HOUR_MS

/**
 * Banner message, or null. `events` are provider='backup' rows, NEWEST FIRST.
 * No events at all means backups were never set up — say nothing rather than
 * nag before the first run.
 */
export function backupAlertFrom(events: BackupEventRow[], now = Date.now()): string | null {
  if (events.length === 0) return null
  const age = (e: BackupEventRow) => now - new Date(e.created_at).getTime()

  const latest = events[0]
  if (latest.kind === 'backup_failed' && age(latest) <= FAILURE_VISIBLE_MS) {
    return 'The last nightly database backup failed — check the "Nightly database backup" run on GitHub.'
  }

  const lastOk = events.find(e => e.kind === 'backup_ok')
  if (!lastOk) return 'No database backup has succeeded yet — check the "Nightly database backup" run on GitHub.'
  if (age(lastOk) > STALE_AFTER_MS) {
    const days = Math.floor(age(lastOk) / (24 * HOUR_MS))
    return `No database backup in ${days} days — the nightly backup job may have stopped running.`
  }
  return null
}
