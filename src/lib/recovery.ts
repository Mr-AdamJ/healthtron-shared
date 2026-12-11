// Last night's recovery, read from one eight_sleep_nights row: the typed
// columns plus what only exists in `raw` (Eight Sleep's trends payload, see
// supabase/functions/_shared/eightSleep.ts). Pure, so it can be tested
// without a database. Shown in the Dashboard's Recovery card and the Sleep
// Report and Overnight Vitals screens behind it.
//
// Eight Sleep semantics: in sleepQualityScore / sleepRoutineScore,
// `<metric>.current` is the night's value and `<metric>.average` is the
// rolling BASELINE, which is what "usual" means here. `day` is the date the
// night ENDS on.
//
// The sleep score is three contributors, as in Eight Sleep's app (checked
// over four months of nights): time slept 40%
// (sleepQualityScore.sleepDurationSeconds), quality 50% (sleepQualityScore)
// and consistency 10% (sleepRoutineScore). Each carries its `score`/`total`
// (0–100), `weight`, and `weighted`, the whole points it adds; the three
// `weighted` sum to the score exactly, where weight × score can be off by 1.
//
// Sessions (checked the same way): `mainSessionId` names the overnight
// session, and the top-level times, sleepDuration and tnt are that session's.
// Any other session that day is a nap, which Eight Sleep still adds into the
// top-level stage durations and into the time slept behind the score. Last
// night's stages and awakenings therefore come from the main session's own
// stageSummary / timeseries, while time slept stays Eight Sleep's figure.

import { getHomeTime, homeClock } from './dates'

export interface VsUsual {
  value: number
  usual: number | null
}

/** A stage in a Pod session's timeline. `out` is out of bed; any stage name
 *  we don't know is kept as `out` too, so later stages stay on time. */
export type SleepStage = 'awake' | 'out' | 'light' | 'deep' | 'rem'

/** One Pod session, for the sleep chart. */
export interface SleepSession {
  /** The night's main session; any other session is a nap. */
  main: boolean
  /** ISO: when the stage timeline starts (getting into bed). */
  start: string
  sleepStart: string | null
  sleepEnd: string | null
  /** Back to back from `start`, in seconds. */
  stages: { stage: SleepStage; s: number }[]
  /** ISO times of the brief awakenings Eight Sleep marked. */
  briefAwakenings: string[]
}

/** One part of the sleep score. */
export interface ScoreContributor {
  /** 0–100: how the night did on this part. */
  score: number
  /** Share of the sleep score, 0–1. */
  weight: number
  /** Points it adds to the score. */
  points: number
}

export interface RecoveryNight {
  day: string
  /** Eight Sleep's own flag: the night isn't finished. Right after getting up
   *  that means still processing (it clears on a later pull); see
   *  incompleteNote. */
  incomplete: boolean
  /** When this copy was pulled from Eight Sleep (eight_sleep_nights.synced_at). */
  syncedAt: string | null
  score: number | null
  timeSlept: ScoreContributor | null
  quality: ScoreContributor | null
  consistency: ScoreContributor | null
  /** Time slept as Eight Sleep scores it: last night plus any nap that day. */
  timeSleptS: number | null
  /** Sleep in that day's other sessions (naps), or null when there were none. */
  napS: number | null
  /** Deep and REM for the whole day, naps included: Eight Sleep's Sleep card. */
  dayDeepS: number | null
  dayRemS: number | null
  /** Every Pod session that day, in time order. */
  sessions: SleepSession[]

  /** ISO timestamps. */
  inBedAt: string | null
  asleepAt: string | null
  wokeAt: string | null
  outOfBedAt: string | null
  /** Usual bedtime / wake time as local "HH:MM:SS". */
  usualBedtime: string | null
  usualWake: string | null
  /** Seconds from getting into bed to falling asleep, and from waking to getting up. */
  fellAsleepS: number | null
  gotUpS: number | null

  asleep: VsUsual | null
  inBedS: number | null
  deep: VsUsual | null
  rem: VsUsual | null
  lightS: number | null
  /** In bed but not asleep (falling asleep, waking in the night, lying in). */
  awakeS: number | null

  restingHr: VsUsual | null
  hrv: VsUsual | null
  breathing: VsUsual | null

  tossAndTurns: number | null
  briefAwakenings: number | null
  snoringS: number | null
  heavySnoringS: number | null

  /** Averages over the time in bed. */
  bedTempC: number | null
  roomTempC: number | null

  /** Eight Sleep's suggested windows for today, local "HH:MM:SS". */
  exerciseWindow: { start: string; end: string } | null
  focusWindow: { start: string; end: string } | null
}

/** The eight_sleep_nights columns recoveryFromRow reads. */
export const RECOVERY_COLUMNS =
  'day, score, quality_score, routine_score, hr, hr_baseline, hrv, hrv_baseline, respiratory_rate, ' +
  'sleep_duration_s, deep_s, rem_s, light_s, presence_start, presence_end, sleep_start, sleep_end, incomplete, raw, synced_at'

type Json = Record<string, unknown>

const obj = (v: unknown): Json | null =>
  v != null && typeof v === 'object' && !Array.isArray(v) ? v as Json : null
const num = (v: unknown): number | null => {
  const n = typeof v === 'string' ? Number(v) : v
  return typeof n === 'number' && Number.isFinite(n) ? n : null
}
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)

function vsUsual(value: unknown, usual: unknown): VsUsual | null {
  const v = num(value)
  return v == null ? null : { value: v, usual: num(usual) }
}

/** `{ current, average }` from a score component, or null. */
function metric(scoreGroup: Json | null, key: string): { current: unknown; average: unknown } | null {
  const m = obj(scoreGroup?.[key])
  return m ? { current: m.current, average: m.average } : null
}

type Point = [string, number]
function series(sessions: Json[], key: string): Point[] {
  const out: Point[] = []
  for (const s of sessions) {
    const arr = obj(s.timeseries)?.[key]
    if (!Array.isArray(arr)) continue
    for (const p of arr) {
      if (Array.isArray(p) && typeof p[0] === 'string' && num(p[1]) != null) out.push([p[0], num(p[1])!])
    }
  }
  return out
}

/** Mean of the readings taken between `from` and `to` (all of them if the
 *  window is unknown). Temperatures are logged hourly from before bedtime, so
 *  the first reading can be the bed still pre-warming. */
function meanWithin(points: Point[], from: string | null, to: string | null): number | null {
  const lo = from ? Date.parse(from) : -Infinity
  const hi = to ? Date.parse(to) : Infinity
  const inside = points.filter(([t]) => { const ms = Date.parse(t); return ms >= lo && ms <= hi })
  const use = inside.length > 0 ? inside : points
  if (use.length === 0) return null
  return use.reduce((s, [, v]) => s + v, 0) / use.length
}

/** A score contributor, or null when the night has no score for it. Weights
 *  default to Eight Sleep's 40 / 50 / 10 for rows without `raw`. */
function contributor(score: unknown, part: Json | null, defaultWeight: number): ScoreContributor | null {
  const s = num(score)
  if (s == null) return null
  const capped = Math.min(100, Math.max(0, s))
  const weight = num(part?.weight) ?? defaultWeight
  return { score: capped, weight, points: num(part?.weighted) ?? weight * capped }
}

const STAGES: readonly string[] = ['awake', 'out', 'light', 'deep', 'rem']

function sleepSession(s: Json, main: boolean): SleepSession | null {
  const start = str(s.ts)
  const stages = (Array.isArray(s.stages) ? s.stages : []).flatMap(v => {
    const st = obj(v)
    const sec = num(st?.duration)
    if (sec == null || sec <= 0) return []
    const stage = typeof st?.stage === 'string' && STAGES.includes(st.stage) ? st.stage as SleepStage : 'out'
    return [{ stage, s: sec }]
  })
  if (!start || stages.length === 0) return null
  return {
    main, start, sleepStart: str(s.sleepStart), sleepEnd: str(s.sleepEnd), stages,
    briefAwakenings: series([s], 'shortAwakes').filter(([, n]) => n > 0).map(([t]) => t),
  }
}

function timeWindow(pw: Json | null, key: string, startKey: string, endKey: string): { start: string; end: string } | null {
  const w = obj(pw?.[key])
  const start = str(w?.[startKey])
  const end = str(w?.[endKey])
  return start && end ? { start, end } : null
}

const secondsBetween = (a: string | null, b: string | null): number | null =>
  a && b ? Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 1000)) : null

export function recoveryFromRow(row: Json): RecoveryNight {
  const raw = obj(row.raw) ?? {}
  const quality = obj(raw.sleepQualityScore)
  const routine = obj(raw.sleepRoutineScore)
  const sessions = Array.isArray(raw.sessions) ? raw.sessions.map(obj).filter((s): s is Json => s !== null) : []
  // Last night is the main session. Without an id to match (not seen so far)
  // every session counts, as before naps were split out.
  const main = raw.mainSessionId != null
    ? sessions.find(s => String(s.id) === String(raw.mainSessionId)) ?? null
    : sessions.length === 1 ? sessions[0] : null
  const overnight = main ? [main] : sessions
  const mainStages = obj(main?.stageSummary)
  const napS = main
    ? sessions.filter(s => s !== main).reduce((sum, s) => sum + (num(obj(s.stageSummary)?.sleepDuration) ?? 0), 0)
    : 0

  const inBedAt = str(row.presence_start)
  const outOfBedAt = str(row.presence_end)
  const asleepAt = str(row.sleep_start)
  const wokeAt = str(row.sleep_end)
  const inBedS = secondsBetween(inBedAt, outOfBedAt)
  const asleepS = num(row.sleep_duration_s)

  const durationPart = obj(quality?.sleepDurationSeconds)
  const duration = metric(quality, 'sleepDurationSeconds')
  const deep = metric(quality, 'deep')
  const rem = metric(quality, 'rem')
  const breathing = metric(quality, 'respiratoryRate')
  const bedtime = metric(routine, 'bedtimeConsistency')
  const wake = metric(routine, 'wakeupConsistency')
  const shortAwakes = series(overnight, 'shortAwakes')
  const pw = obj(raw.performanceWindows)

  return {
    day: String(row.day ?? ''),
    incomplete: row.incomplete === true,
    syncedAt: str(row.synced_at),
    score: num(row.score),
    timeSlept: contributor(durationPart?.score, durationPart, 0.4),
    quality: contributor(row.quality_score ?? quality?.total, quality, 0.5),
    consistency: contributor(row.routine_score ?? routine?.total, routine, 0.1),
    timeSleptS: num(durationPart?.current) ?? asleepS,
    napS: napS > 0 ? napS : null,
    dayDeepS: num(row.deep_s),
    dayRemS: num(row.rem_s),
    sessions: sessions
      .flatMap(s => sleepSession(s, s === main) ?? [])
      .sort((a, b) => Date.parse(a.start) - Date.parse(b.start)),

    inBedAt, asleepAt, wokeAt, outOfBedAt,
    usualBedtime: str(bedtime?.average),
    usualWake: str(wake?.average),
    fellAsleepS: num(metric(routine, 'latencyAsleepSeconds')?.current),
    gotUpS: num(metric(routine, 'latencyOutSeconds')?.current),

    asleep: vsUsual(asleepS, duration?.average),
    inBedS,
    deep: vsUsual(num(mainStages?.deepDuration) ?? row.deep_s, deep?.average),
    rem: vsUsual(num(mainStages?.remDuration) ?? row.rem_s, rem?.average),
    lightS: num(mainStages?.lightDuration) ?? num(row.light_s),
    awakeS: inBedS != null && asleepS != null ? Math.max(0, inBedS - asleepS) : null,

    restingHr: vsUsual(row.hr, row.hr_baseline),
    hrv: vsUsual(row.hrv, row.hrv_baseline),
    breathing: vsUsual(row.respiratory_rate, breathing?.average),

    tossAndTurns: num(raw.tnt),
    briefAwakenings: shortAwakes.length > 0 ? shortAwakes.reduce((s, [, v]) => s + v, 0) : null,
    snoringS: num(raw.snoreDuration),
    heavySnoringS: num(raw.heavySnoreDuration),

    bedTempC: meanWithin(series(sessions, 'tempBedC'), inBedAt, outOfBedAt),
    roomTempC: meanWithin(series(sessions, 'tempRoomC'), inBedAt, outOfBedAt),

    exerciseWindow: pw?.isAvailable === false ? null
      : timeWindow(pw, 'exerciseWindow', 'exerciseWindowStart', 'exerciseWindowEnd'),
    focusWindow: pw?.isAvailable === false ? null
      : timeWindow(pw, 'cognitiveWindow', 'cognitiveWindowStart', 'cognitiveWindowEnd'),
  }
}

// ── When the section shows ───────────────────────────────────────────────
// From 2 AM (when bedtime mode ends) for the rest of the day, once
// last night has arrived. There's no Dismiss; the card's header chevron
// collapses it. While it's up,
// Eight Sleep may still revise the night, so the app-open sync keeps it fresh
// (lib/eightSleep).

export function isRecoveryWindow(): boolean {
  return getHomeTime().hour >= 2
}

// ── Contributor colors ───────────────────────────────────────────────────
// Eight Sleep's app marks each score contributor with a green or pink dot;
// its rule isn't in the data, so this is ours: good from 80%, which agreed
// with Eight Sleep's app where we compared them. The Sleep report tile colors
// the value itself, no dot, in three tiers: green from 80, orange from 60, red
// below — the 60 split is ours.

export const GOOD_CONTRIBUTOR_SCORE = 80
export const FAIR_CONTRIBUTOR_SCORE = 60

export type ContributorTier = 'good' | 'fair' | 'low'

export function contributorTier(c: ScoreContributor): ContributorTier {
  return c.score >= GOOD_CONTRIBUTOR_SCORE ? 'good' : c.score >= FAIR_CONTRIBUTOR_SCORE ? 'fair' : 'low'
}

// ── Sleep card targets ───────────────────────────────────────────────────
// As Eight Sleep's app shows them on its Sleep card: deep over
// 15% and REM over 20% of time slept, and time slept in range at 6.5–9 h.

export const DEEP_TARGET_PCT = 15
export const REM_TARGET_PCT = 20
export const TIME_SLEPT_RANGE_H = [6.5, 9] as const

/** A stage's share of time slept, as the whole percent the card shows. */
export function stagePct(stageS: number | null, timeSleptS: number | null): number | null {
  return stageS != null && timeSleptS ? Math.round((stageS / timeSleptS) * 100) : null
}

export function timeSleptRange(timeSleptS: number): 'below' | 'in' | 'above' {
  const h = timeSleptS / 3600
  return h < TIME_SLEPT_RANGE_H[0] ? 'below' : h > TIME_SLEPT_RANGE_H[1] ? 'above' : 'in'
}

// ── Formatting ───────────────────────────────────────────────────────────

/** 27000 → "7h 30m"; 810 → "13m". Whole minutes, cut down like Eight Sleep's
 *  app does (27050 s shows there as "7h 30m"), so the two read the same. */
export function formatHm(seconds: number): string {
  const m = Math.floor(seconds / 60)
  const h = Math.floor(m / 60)
  return h > 0 ? `${h}h ${String(m % 60).padStart(2, '0')}m` : `${m}m`
}

/** A night pulled this soon after its (provisional) out-of-bed time and
 *  flagged incomplete is most likely still being finished by Eight Sleep,
 *  not a short night: an incomplete copy's out-of-bed time is just the last
 *  data in, and a pull an hour later comes back complete with a later one. */
export const STILL_FINISHING_S = 2 * 60 * 60

/** The amber note over an incomplete night, saying when it was synced so
 *  it still makes sense when read later. null when the night is complete.
 *  An unfinished night's out-of-bed time can still move, so the note doesn't
 *  claim when you got up. */
export function incompleteNote(night: Pick<RecoveryNight, 'incomplete' | 'syncedAt' | 'outOfBedAt'>): string | null {
  if (!night.incomplete) return null
  if (!night.syncedAt) return 'Eight Sleep marked last night incomplete, so these numbers may undercount.'
  const at = formatClock(night.syncedAt)
  const afterS = night.outOfBedAt
    ? (Date.parse(night.syncedAt) - Date.parse(night.outOfBedAt)) / 1000
    : null
  if (afterS != null && afterS >= STILL_FINISHING_S) {
    return `As of ${at}, Eight Sleep still marks last night incomplete, so these numbers may undercount.`
  }
  return `Synced at ${at}, while Eight Sleep was still finishing last night. These numbers may change on the next sync.`
}

/** ISO timestamp → "9:20 PM" at home (the app's clock everywhere). */
export const formatClock = homeClock

/** Local "HH:MM:SS" → "9:52 PM", rounded to the nearest minute. */
export function formatLocalTime(hms: string): string {
  const [h, m, sec = 0] = hms.split(':').map(Number)
  if (!Number.isFinite(h) || !Number.isFinite(m)) return hms
  const total = (h * 60 + m + (sec >= 30 ? 1 : 0)) % (24 * 60)
  const hh = Math.floor(total / 60)
  const h12 = hh % 12 === 0 ? 12 : hh % 12
  return `${h12}:${String(total % 60).padStart(2, '0')} ${hh < 12 ? 'AM' : 'PM'}`
}

export const cToF = (c: number): number => c * 9 / 5 + 32
