// Eight Sleep health, for the Dashboard banner.
//
// sync-eight-sleep records each nightly run per user in integration_events
// (provider='eight_sleep', kind='sync_ok' | 'sync_reconnect_required' |
// 'sync_error'). Three ways sleep data stops, told apart so the banner says
// what to do:
//   1. the run reports a problem — reconnect, or a failed sync;
//   2. the nightly run STOPPED — its newest event just gets old, without a
//      single error. Only cron runs count: the app's on-open sync also logs
//      events, and letting those stand in for a dead cron would hide the
//      outage;
//   3. runs succeed but bring no new night — the Pod didn't see one: a night
//      away, or the Pod offline.

import { homeZone } from './dates'

export interface EightSleepEventRow {
  kind: string
  created_at: string
  /** sync-eight-sleep's payload; `source` is 'cron' or 'app'. */
  payload?: { source?: string } | null
}

export interface EightSleepNightRow {
  day: string
  sleep_end: string | null
  presence_end: string | null
}

/** Every kind eightSleepAlertFrom reads — the Dashboard selects exactly these. */
export const EIGHT_SLEEP_EVENT_KINDS = ['sync_ok', 'sync_reconnect_required', 'sync_error']

const HOUR_MS = 60 * 60 * 1000
/** The sync runs daily at 07:00 and 10:00 Pacific, around a typical 06:30
 *  wake-up, so a healthy newest night is at most ~28h old; 36h means one was
 *  missed. */
const NO_NEW_NIGHT_MS = 36 * HOUR_MS
const NO_RUN_MS = 36 * HOUR_MS
/** Beyond this a problem report has been dealt with or is covered by staleness. */
const PROBLEM_VISIBLE_MS = 7 * 24 * HOUR_MS

/** When the night ended. Falls back to 14:00 UTC on its day key: close enough
 *  for the hours-long limits below. */
function nightEnd(n: EightSleepNightRow): number {
  const iso = n.sleep_end ?? n.presence_end ?? `${n.day}T14:00:00Z`
  return new Date(iso).getTime()
}

/** "Tuesday" (plus `suffix`, e.g. " morning") within the past 6 days, else "Sep 20". */
function when(ms: number, now: number, suffix = ''): string {
  const recent = now - ms < 6 * 24 * HOUR_MS
  const label = new Date(ms).toLocaleDateString('en-US', {
    ...(recent ? { weekday: 'long' } : { month: 'short', day: 'numeric' }),
    timeZone: homeZone(),
  })
  return recent ? label + suffix : label
}

/**
 * Banner message, or null. `events` are this user's provider='eight_sleep'
 * rows, NEWEST FIRST; `latestNight` is their newest eight_sleep_nights row.
 * Call only while Eight Sleep is connected.
 */
export function eightSleepAlertFrom(
  events: EightSleepEventRow[],
  latestNight: EightSleepNightRow | null,
  now = Date.now(),
): string | null {
  const latest = events[0]
  if (latest) {
    const age = now - new Date(latest.created_at).getTime()
    if (latest.kind === 'sync_reconnect_required' && age <= PROBLEM_VISIBLE_MS) {
      return 'Eight Sleep needs reconnecting — its sign-in expired, so sleep data has stopped arriving. Reconnect in Settings → Eight Sleep.'
    }
    if (latest.kind === 'sync_error' && age <= PROBLEM_VISIBLE_MS) {
      return 'The last Eight Sleep sync failed, so recent nights may be missing. The next nightly sync retries the past week.'
    }
  }

  // The nightly run, judged by cron events alone. With none in the window,
  // fall back to the oldest event: app syncs that long without a single cron
  // run mean the nightly job isn't running.
  const lastCron = events.find(e => e.payload?.source === 'cron')
  const reference = lastCron ?? events.at(-1)
  if (reference) {
    const at = new Date(reference.created_at).getTime()
    if (now - at > NO_RUN_MS) {
      return lastCron
        ? `The nightly Eight Sleep sync hasn't run since ${when(at, now)} — it may have stopped.`
        : "The nightly Eight Sleep sync hasn't run recently — it may have stopped."
    }
  }

  if (latestNight) {
    const ended = nightEnd(latestNight)
    if (now - ended > NO_NEW_NIGHT_MS) {
      return `No new Eight Sleep night since ${when(ended, now, ' morning')}. If you've slept at home since, check that the Pod is online.`
    }
  }
  return null
}
