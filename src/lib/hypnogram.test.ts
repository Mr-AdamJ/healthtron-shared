import { describe, it, expect } from 'vitest'
import { chartLayout, sessionRange } from './hypnogram'
import type { SleepSession, SleepStage } from './recovery'

// A made-up night: in bed 11:05 PM, asleep 11:11 PM, awake 6:35 AM, timeline
// ends 6:50 AM.
const STAGES: [SleepStage, number][] = [
  ['awake', 360], ['light', 900], ['deep', 1200], ['light', 600], ['rem', 900], ['light', 1200], ['deep', 1500],
  ['light', 900], ['rem', 1200], ['light', 1800], ['deep', 900], ['light', 1500], ['rem', 1500], ['light', 1800],
  ['deep', 1200], ['light', 2400], ['rem', 1800], ['light', 2400], ['rem', 1500], ['light', 1440],
  ['awake', 300], ['out', 120], ['awake', 300], ['out', 60], ['awake', 120],
]
const NIGHT: SleepSession = {
  main: true,
  start: '2026-05-20T06:05:00.000Z',
  sleepStart: '2026-05-20T06:11:00.000Z',
  sleepEnd: '2026-05-20T13:35:00.000Z',
  stages: STAGES.map(([stage, s]) => ({ stage, s })),
  briefAwakenings: ['2026-05-20T10:00:00.000Z', '2026-05-20T11:30:00.000Z', '2026-05-20T12:45:00.000Z'],
}
const TOTAL = 27900

// A nap that afternoon, 2:12 PM in bed.
const NAP: SleepSession = {
  main: false,
  start: '2026-05-20T21:12:00.000Z',
  sleepStart: '2026-05-20T21:17:00.000Z',
  sleepEnd: '2026-05-20T22:12:00.000Z',
  stages: ([['awake', 300], ['light', 900], ['out', 120], ['light', 180], ['out', 900], ['light', 900], ['rem', 300], ['awake', 60]] as [SleepStage, number][])
    .map(([stage, s]) => ({ stage, s })),
  briefAwakenings: [],
}

describe('chartLayout', () => {
  it('spans the session from getting into bed to the end of its timeline', () => {
    const l = chartLayout(NIGHT)!
    expect(l.blocks[0]).toEqual({ stage: 'awake', from: 0, to: 360 / TOTAL, joined: false })
    expect(l.blocks.at(-1)!.to).toBe(1)
  })

  it('puts each stretch where it happened', () => {
    const l = chartLayout(NIGHT)!
    // The first deep stretch, 11:26 to 11:46 PM.
    expect(l.blocks[2]).toEqual({ stage: 'deep', from: 1260 / TOTAL, to: 2460 / TOTAL, joined: true })
    // The last deep stretch, 3:36 to 3:56 AM.
    const deep = l.blocks.filter(b => b.stage === 'deep')
    expect(deep).toHaveLength(4)
    expect(deep[3].from * TOTAL).toBeCloseTo(16260)
    expect(deep[3].to * TOTAL).toBeCloseTo(17460)
  })

  it('leaves time out of bed empty, and doesn\'t join across it', () => {
    const l = chartLayout(NIGHT)!
    expect(l.blocks).toHaveLength(STAGES.length - 2)        // two 'out' stretches
    expect(l.blocks.filter(b => !b.joined)).toHaveLength(3) // the first, and one after each 'out'
  })

  it('marks 1, 3 and 5 AM, as Eight Sleep does', () => {
    const l = chartLayout(NIGHT)!
    expect(l.marks.map(m => m.label)).toEqual(['1:00 AM', '3:00 AM', '5:00 AM'])
    expect(l.marks[0].at).toBeCloseTo(6900 / TOTAL)
  })

  it('places the brief awakenings at 3:00, 4:30 and 5:45 AM', () => {
    const l = chartLayout(NIGHT)!
    expect(l.briefAwakenings.map(f => Math.round(f * TOTAL))).toEqual([14100, 19500, 24000])
  })

  it('marks the half hours on a short nap', () => {
    expect(chartLayout(NAP)!.marks.map(m => m.label)).toEqual(['2:30 PM'])
  })

  it('draws nothing for a session without a timeline', () => {
    expect(chartLayout({ ...NIGHT, stages: [] })).toBeNull()
  })
})

describe('sessionRange', () => {
  it('reads like Eight Sleep\'s session label', () => {
    expect(sessionRange(NIGHT)).toBe('11:11–6:35 AM')
    expect(sessionRange(NAP)).toBe('2:17–3:12 PM')
  })
})
