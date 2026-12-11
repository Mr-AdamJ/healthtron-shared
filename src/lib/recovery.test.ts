import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { installLocalStorage } from '../test/fakeSupabase'
import {
  recoveryFromRow, formatHm, formatClock, formatLocalTime, cToF,
  isRecoveryWindow, contributorTier, incompleteNote,
  stagePct, timeSleptRange,
} from './recovery'

// A made-up night in the shape of an eight_sleep_nights row.
const ROW = {
  day: '2026-05-20', score: 87, quality_score: 80, routine_score: 70,
  hr: '58.0', hr_baseline: '59.2', hrv: '45.0', hrv_baseline: '43.4', respiratory_rate: '14.2',
  sleep_duration_s: 28800, deep_s: 5400, rem_s: 7200, light_s: 16200,
  presence_start: '2026-05-20T05:00:00+00:00', presence_end: '2026-05-20T13:30:00+00:00',
  sleep_start: '2026-05-20T05:15:00+00:00', sleep_end: '2026-05-20T13:20:00+00:00',
  incomplete: false,
  raw: {
    tnt: 20, snoreDuration: 300, heavySnoreDuration: 0,
    sleepQualityScore: {
      total: 80, weight: 0.5, weighted: 40,
      deep: { current: 5400, average: 5000 },
      rem: { current: 7200, average: 7000 },
      respiratoryRate: { current: 14.2, average: 14 },
      sleepDurationSeconds: { current: 28800, average: 27000, score: 100, weight: 0.4, weighted: 40 },
    },
    sleepRoutineScore: {
      total: 70, weight: 0.1, weighted: 7,
      latencyAsleepSeconds: { current: 900, average: 1000.5 },
      latencyOutSeconds: { current: 600, average: 1200.4 },
      bedtimeConsistency: { current: '22:00:00', average: '22:30:06' },
      wakeupConsistency: { current: '06:20:00', average: '06:30:47' },
    },
    performanceWindows: {
      isAvailable: true,
      exerciseWindow: { exerciseWindowStart: '07:30:00', exerciseWindowEnd: '10:30:00' },
      cognitiveWindow: { cognitiveWindowStart: '07:30:00', cognitiveWindowEnd: '11:30:00' },
    },
    sessions: [{
      timeseries: {
        // 04:00 is before getting into bed (the bed pre-warming) — excluded.
        tempBedC: [['2026-05-20T04:00:00.000Z', 20.9], ['2026-05-20T06:00:00.000Z', 26], ['2026-05-20T07:00:00.000Z', 27]],
        tempRoomC: [['2026-05-20T06:00:00.000Z', 20], ['2026-05-20T07:00:00.000Z', 21]],
        shortAwakes: [['2026-05-20T05:20:00.000Z', 1], ['2026-05-20T06:45:00.000Z', 1], ['2026-05-20T10:50:00.000Z', 1]],
      },
    }],
  },
}

describe('recoveryFromRow', () => {
  it('reads last night: scores, timeline, stages, vitals vs usual', () => {
    const n = recoveryFromRow(ROW)
    expect(n).toMatchObject({
      day: '2026-05-20', incomplete: false,
      score: 87,
      timeSlept: { score: 100, weight: 0.4, points: 40 },
      quality: { score: 80, weight: 0.5, points: 40 },
      consistency: { score: 70, weight: 0.1, points: 7 },
      timeSleptS: 28800, napS: null,
      inBedAt: ROW.presence_start, asleepAt: ROW.sleep_start,
      wokeAt: ROW.sleep_end, outOfBedAt: ROW.presence_end,
      usualBedtime: '22:30:06', usualWake: '06:30:47',
      fellAsleepS: 900, gotUpS: 600,
      asleep: { value: 28800, usual: 27000 },
      deep: { value: 5400, usual: 5000 },
      rem: { value: 7200, usual: 7000 },
      lightS: 16200,
      restingHr: { value: 58, usual: 59.2 },
      hrv: { value: 45, usual: 43.4 },
      breathing: { value: 14.2, usual: 14 },
      tossAndTurns: 20, briefAwakenings: 3, snoringS: 300, heavySnoringS: 0,
      exerciseWindow: { start: '07:30:00', end: '10:30:00' },
      focusWindow: { start: '07:30:00', end: '11:30:00' },
    })
  })

  // Here weight × score gives 36.4 + 48.5 + 8.5 = 93.4, but Eight Sleep's
  // score is 95, the sum of its own rounded per-part points.
  it('takes each contributor\'s points from Eight Sleep, so they add up to the score', () => {
    const n = recoveryFromRow({
      day: '2026-05-22', score: 95, quality_score: 97, routine_score: 85,
      raw: {
        sleepQualityScore: { total: 97, weight: 0.5, weighted: 49, sleepDurationSeconds: { score: 91, weight: 0.4, weighted: 37 } },
        sleepRoutineScore: { total: 85, weight: 0.1, weighted: 9 },
      },
    })
    expect([n.timeSlept, n.quality, n.consistency].map(p => p?.score)).toEqual([91, 97, 85])
    expect(n.timeSlept!.points + n.quality!.points + n.consistency!.points).toBe(95)
  })

  it('falls back to the typed columns and 40 / 50 / 10 weights without raw', () => {
    const n = recoveryFromRow({ day: '2026-05-20', score: 70, quality_score: 80, routine_score: 60, raw: null })
    expect(n.timeSlept).toBeNull()
    expect(n.quality).toEqual({ score: 80, weight: 0.5, points: 40 })
    expect(n.consistency).toEqual({ score: 60, weight: 0.1, points: 6 })
  })

  it('caps a contributor at 100%', () => {
    const n = recoveryFromRow({ ...ROW, quality_score: 104 })
    expect(n.quality?.score).toBe(100)
  })

  it('derives time in bed and time awake from the presence window', () => {
    const n = recoveryFromRow(ROW)
    expect(n.inBedS).toBe(30600)            // 10:00 PM → 6:30 AM
    expect(n.awakeS).toBe(30600 - 28800)    // in bed, not asleep
  })

  it('averages temperatures over the time in bed only', () => {
    const n = recoveryFromRow(ROW)
    expect(n.bedTempC).toBe(26.5)
    expect(n.roomTempC).toBe(20.5)
  })

  // An overnight session plus a nap later in the day. Eight Sleep's top-level
  // stage durations and its time slept include the nap; the timeline and
  // sleepDuration are the night's.
  it('keeps a nap out of last night, but counts it in time slept', () => {
    const n = recoveryFromRow({
      day: '2026-05-21', score: 86, quality_score: 78, routine_score: 70,
      sleep_duration_s: 25200, deep_s: 4800, rem_s: 6300, light_s: 15900,
      presence_start: '2026-05-21T06:00:00.000Z', presence_end: '2026-05-21T13:30:00.000Z',
      raw: {
        mainSessionId: 'night',
        sleepQualityScore: { sleepDurationSeconds: { current: 27000, score: 100, weight: 0.4, weighted: 40 } },
        sessions: [
          {
            id: 'nap', ts: '2026-05-21T21:12:00.000Z',
            stages: [{ stage: 'awake', duration: 300 }, { stage: 'light', duration: 840 }, { stage: 'snooze', duration: 60 }],
            stageSummary: { deepDuration: 0, remDuration: 300, lightDuration: 1500, sleepDuration: 1800 },
            timeseries: { shortAwakes: [['2026-05-21T21:40:00Z', 4]] },
          },
          {
            id: 'night', ts: '2026-05-21T06:00:00.000Z',
            sleepStart: '2026-05-21T06:10:00.000Z', sleepEnd: '2026-05-21T13:20:00.000Z',
            stages: [{ stage: 'awake', duration: 360 }, { stage: 'light', duration: 570 }],
            stageSummary: { deepDuration: 4800, remDuration: 6000, lightDuration: 14400, sleepDuration: 25200 },
            timeseries: { shortAwakes: [['2026-05-21T07:00:00Z', 1], ['2026-05-21T09:00:00Z', 2]] },
          },
        ],
      },
    })
    expect(n.asleep?.value).toBe(25200)
    expect([n.deep?.value, n.rem?.value, n.lightS]).toEqual([4800, 6000, 14400])  // adds up to 25200
    expect(n.briefAwakenings).toBe(3)
    expect(n.timeSleptS).toBe(27000)
    expect(n.napS).toBe(1800)
    // Eight Sleep's Sleep card counts the nap in deep and REM.
    expect([n.dayDeepS, n.dayRemS]).toEqual([4800, 6300])
  })

  it('lists every session in time order for the chart, flagging the night', () => {
    const n = recoveryFromRow({
      day: '2026-05-21', score: 86,
      raw: {
        mainSessionId: 'night',
        sessions: [
          { id: 'nap', ts: '2026-05-21T21:12:00.000Z', stages: [{ stage: 'light', duration: 840 }, { stage: 'snooze', duration: 60 }],
            timeseries: { shortAwakes: [['2026-05-21T21:40:00Z', 1], ['2026-05-21T21:45:00Z', 0]] } },
          { id: 'night', ts: '2026-05-21T06:00:00.000Z', sleepStart: '2026-05-21T06:10:00.000Z',
            stages: [{ stage: 'awake', duration: 360 }, { stage: 'deep', duration: 0 }] },
          { id: 'no-timeline', ts: '2026-05-21T20:00:00.000Z' },
        ],
      },
    })
    expect(n.sessions.map(s => [s.start, s.main])).toEqual([
      ['2026-05-21T06:00:00.000Z', true],
      ['2026-05-21T21:12:00.000Z', false],
    ])
    expect(n.sessions[0].stages).toEqual([{ stage: 'awake', s: 360 }])   // zero-length dropped
    // A stage name we don't know keeps its time, as a gap.
    expect(n.sessions[1].stages).toEqual([{ stage: 'light', s: 840 }, { stage: 'out', s: 60 }])
    expect(n.sessions[1].briefAwakenings).toEqual(['2026-05-21T21:40:00Z'])
  })

  it('falls back to every session when Eight Sleep names no main one', () => {
    const split = {
      ...ROW,
      raw: {
        ...ROW.raw,
        sessions: [
          { timeseries: { shortAwakes: [['2026-05-20T05:00:00Z', 1]], tempBedC: [['2026-05-20T05:00:00Z', 26]] } },
          { timeseries: { shortAwakes: [['2026-05-20T11:00:00Z', 2]], tempBedC: [['2026-05-20T11:00:00Z', 28]] } },
        ],
      },
    }
    const n = recoveryFromRow(split)
    expect(n.briefAwakenings).toBe(3)
    expect(n.bedTempC).toBe(27)
  })

  it('degrades to nulls when raw is missing, instead of throwing', () => {
    const n = recoveryFromRow({ day: '2026-05-20', score: 70, incomplete: true, raw: null })
    expect(n).toMatchObject({
      score: 70, incomplete: true, timeSlept: null, quality: null, consistency: null,
      timeSleptS: null, napS: null, asleep: null, restingHr: null, tossAndTurns: null,
      briefAwakenings: null, bedTempC: null, exerciseWindow: null, inBedS: null, awakeS: null,
    })
  })

  it('drops the windows while Eight Sleep is still calibrating them', () => {
    const n = recoveryFromRow({ ...ROW, raw: { ...ROW.raw, performanceWindows: { ...ROW.raw.performanceWindows, isAvailable: false } } })
    expect(n.exerciseWindow).toBeNull()
    expect(n.focusWindow).toBeNull()
  })
})

describe('when the Recovery section shows', () => {
  beforeEach(() => {
    installLocalStorage()
    vi.useFakeTimers({ toFake: ['Date'] })
  })
  afterEach(() => { vi.useRealTimers() })

  it('opens at 2 AM Pacific and stays up the rest of the day', () => {
    vi.setSystemTime(new Date('2026-05-21T08:59:00Z'))   // 1:59 AM PDT
    expect(isRecoveryWindow()).toBe(false)
    vi.setSystemTime(new Date('2026-05-21T09:00:00Z'))   // 2:00 AM PDT
    expect(isRecoveryWindow()).toBe(true)
    vi.setSystemTime(new Date('2026-05-22T06:59:00Z'))   // 11:59 PM PDT
    expect(isRecoveryWindow()).toBe(true)
  })

})

describe('incompleteNote', () => {
  // The 7:00 cron pulled the night with a provisional out of bed of 6:55 AM
  // PST, and Eight Sleep flagged it incomplete.
  const outOfBedAt = '2026-01-18T14:55:00+00:00'
  const at = (syncedAt: string | null, incomplete = true) => ({ incomplete, syncedAt, outOfBedAt })
  const STILL_FINISHING = 'Synced at 7:00 AM, while Eight Sleep was still finishing last night. These numbers may change on the next sync.'

  it('says nothing about a complete night', () => {
    expect(incompleteNote(at('2026-01-18T15:00:05Z', false))).toBeNull()
  })

  it('gives the sync time, without claiming when you got up', () => {
    expect(incompleteNote(at('2026-01-18T15:00:05Z'))).toBe(STILL_FINISHING)
    expect(incompleteNote({ ...at('2026-01-18T15:00:05Z'), outOfBedAt: null })).toBe(STILL_FINISHING)
  })

  it('reads as a short night once the sync is hours after getting up', () => {
    expect(incompleteNote(at('2026-01-18T18:00:00Z'))).toBe(
      'As of 10:00 AM, Eight Sleep still marks last night incomplete, so these numbers may undercount.')
  })

  it('copes without a sync time (an old cached copy)', () => {
    expect(incompleteNote(at(null))).toBe('Eight Sleep marked last night incomplete, so these numbers may undercount.')
  })
})

describe('Sleep card targets', () => {
  it('gives deep and REM as a whole percent of time slept', () => {
    expect(stagePct(4800, 27000)).toBe(18)
    expect(stagePct(6300, 27000)).toBe(23)
    expect(stagePct(null, 27000)).toBeNull()
    expect(stagePct(4800, null)).toBeNull()
  })
  it('puts time slept in range at 6.5–9 hours', () => {
    expect(timeSleptRange(6.5 * 3600)).toBe('in')
    expect(timeSleptRange(27000)).toBe('in')
    expect(timeSleptRange(6.4 * 3600)).toBe('below')
    expect(timeSleptRange(9.1 * 3600)).toBe('above')
  })
})

describe('contributor tiers', () => {
  const at = (score: number) => contributorTier({ score, weight: 0.5, points: 40 })
  it('are good from 80%, fair from 60%, low below', () => {
    expect([at(100), at(80), at(79), at(60), at(59), at(0)]).toEqual(['good', 'good', 'fair', 'fair', 'low', 'low'])
  })
})

describe('recovery formatting', () => {
  it('formats durations', () => {
    expect(formatHm(28860)).toBe('8h 01m')
    expect(formatHm(3600)).toBe('1h 00m')
    expect(formatHm(810)).toBe('13m')        // whole minutes, cut down
    expect(formatHm(27050)).toBe('7h 30m')   // as Eight Sleep's app shows it
  })
  it('formats timestamps on the Pacific clock', () => {
    expect(formatClock('2026-05-20T05:15:00+00:00')).toBe('10:15 PM')
    expect(formatClock('2026-05-20T13:20:00+00:00')).toBe('6:20 AM')
  })
  it('formats local HH:MM:SS times', () => {
    expect(formatLocalTime('22:30:06')).toBe('10:30 PM')
    expect(formatLocalTime('06:30:47')).toBe('6:31 AM')   // nearest minute
    expect(formatLocalTime('23:59:45')).toBe('12:00 AM')
    expect(formatLocalTime('00:15:00')).toBe('12:15 AM')
    expect(formatLocalTime('12:00:00')).toBe('12:00 PM')
  })
  it('converts to Fahrenheit', () => {
    expect(cToF(26.5)).toBeCloseTo(79.7, 1)
  })
})
